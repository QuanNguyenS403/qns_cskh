import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import crypto from 'node:crypto'
import { fileURLToPath } from 'url'
import path from 'path'
import { config, isTestRuntime, normalizeShopId } from './config/env.js'
import { getDb } from './db/connection.js'
import { runMigrations } from './db/migrations.js'
import { killSwitch } from './config/killSwitch.js'
import { handleMetaWebhookGet, handleMetaWebhookPost } from './channels/metaWebhook.js'
import { messengerAdapter } from './channels/messengerAdapter.js'
import { instagramAdapter } from './channels/instagramAdapter.js'
import { threadsAdapter } from './channels/threadsAdapter.js'
import { zaloAdapter } from './channels/zaloAdapter.js'
import { GoogleSheetsService } from './integrations/googleSheetsService.js'
import { eventGateway } from './events/eventGateway.js'
import { createRateLimiter } from './security/rateLimiter.js'
import { redactSensitiveData } from './security/auditLogger.js'
import { PricingService } from './pricing/pricingService.js'
import { CATALOG, getProductBySkuOrSlug, searchCatalog } from './catalog/products.js'
import { seedDefaultPolicies, getAllApprovedPolicies } from './policies/policyRegistry.js'
import { OrderService } from './orders/orderService.js'
import { InventoryService } from './inventory/inventoryService.js'
import { MayOrchestrator } from './agent/mayOrchestrator.js'
import { createCloudBridgeHandler } from './channels/cloudBridgeAdapter.js'
import { autoPilotService } from './automation/autoPilotService.js'
import { QueueWorker, queueWorker } from './queue/worker.js'
import { OutboxService } from './queue/outbox.js'
import { DashboardService } from './ops/dashboardService.js'
import { IncidentOpsAgent, LearningAgent } from './agent/agentOrganization.js'
import { LifecycleEngine } from './lifecycle/lifecycleEngine.js'
import { backupDatabase } from '../scripts/backup_db.js'

export function timingSafeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

export function extractBearerToken(req) {
  const authHeader = req.headers['authorization'] || ''
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim()
  }
  if (authHeader.startsWith('ApiKey ') || authHeader.startsWith('Apikey ')) {
    return authHeader.slice(7).trim()
  }
  return authHeader.trim()
}

const app = express()

app.use(helmet({
  contentSecurityPolicy: false,
}))
app.use(cors({
  origin: (origin, callback) => {
    if (
      !origin ||
      config.NODE_ENV !== 'production' ||
      config.CORS_ORIGIN.includes(origin) ||
      origin.startsWith('chrome-extension://') ||
      origin.includes('facebook.com') ||
      origin.includes('instagram.com') ||
      origin.includes('botcake.io') ||
      origin.includes('pancake.vn') ||
      origin.includes('ahachat.com') ||
      origin.includes('manychat.com')
    ) {
      callback(null, true)
    } else {
      callback(new Error('Blocked by CORS policy'))
    }
  },
  credentials: true,
}))
app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = buf.toString()
  }
}))

// Rate Limiters
const webhookLimiter = createRateLimiter({ windowMs: 60000, max: 120, message: 'Too many webhook requests' })
const apiLimiter = createRateLimiter({ windowMs: 60000, max: 60, message: 'Rate limit exceeded' })
const copilotLimiter = createRateLimiter({ windowMs: 60000, max: 1200, message: 'Co-Pilot rate limit exceeded' })

// ── Health & Readiness ──────────────────────────────────────
app.get('/livez', (req, res) => res.json({ status: 'alive', time: new Date().toISOString() }))
app.get('/api/ping', (req, res) => {
  res.json({ pong: true, uptime: Math.floor(process.uptime()), time: new Date().toISOString() })
})

app.get('/readyz', (req, res) => {
  try {
    const db = getDb()
    db.prepare('SELECT 1').get()
    return res.json({ status: 'ready', db: 'connected', time: new Date().toISOString() })
  } catch (err) {
    return res.status(503).json({ status: 'not_ready', error: err.message })
  }
})

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'QuanNguyenS AI CSKH Action Gateway',
    version: '2.0.0',
    shopId: config.DEFAULT_SHOP_ID,
    model: config.GEMINI_MODEL,
    killSwitch: killSwitch.getStatus(),
    timezone: config.TIMEZONE,
    timestamp: new Date().toISOString(),
  })
})

// ── EXECUTIVE DASHBOARD (Master Plan §10) ───────────────────
app.get('/dashboard', (req, res) => {
  try {
    const db = getDb()
    const html = DashboardService.renderHtmlDashboard(db)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.send(html)
  } catch (err) {
    return res.status(500).send(`Dashboard Error: ${err.message}`)
  }
})

app.get('/api/dashboard', (req, res) => {
  try {
    const db = getDb()
    return res.json({ success: true, ...DashboardService.getExecutiveReport(db) })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

// ── CATALOG & PRICING API (Blueprint §8, §9) ─────────────────
app.get('/api/catalog', (req, res) => {
  const { keyword, maxPrice, size } = req.query
  const results = searchCatalog({
    keyword: keyword || null,
    maxPrice: maxPrice ? parseInt(maxPrice, 10) : null,
    size: size || null,
  })
  return res.json({ success: true, count: results.length, products: results })
})

app.get('/api/catalog/:sku', (req, res) => {
  const product = getProductBySkuOrSlug(req.params.sku)
  if (!product) {
    return res.status(404).json({ success: false, error: 'Product not found' })
  }
  const db = getDb()
  const availability = InventoryService.checkAvailability(db, { sku: product.sku })
  return res.json({ success: true, product, stockLedger: availability })
})

app.post('/api/quote', (req, res) => {
  try {
    const db = getDb()
    const { items, paymentMethod, shippingProvince, promoCode } = req.body || {}
    const quoteEnvelope = PricingService.calculateQuote(db, {
      shopId: config.DEFAULT_SHOP_ID,
      items,
      paymentMethod,
      shippingProvince,
      promoCode,
    })

    if (quoteEnvelope.status === 'REJECTED') {
      return res.status(400).json({ success: false, ...quoteEnvelope })
    }

    return res.json({ success: true, ...quoteEnvelope })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

app.get('/api/quote/:quoteId', (req, res) => {
  const db = getDb()
  const result = PricingService.getQuote(db, req.params.quoteId)
  if (!result || result.status === 'REJECTED') {
    return res.status(404).json({ success: false, ...result })
  }
  return res.json({ success: true, ...result })
})

app.get('/api/policies', (req, res) => {
  const db = getDb()
  const policies = getAllApprovedPolicies(db, config.DEFAULT_SHOP_ID)
  return res.json({ success: true, shopId: config.DEFAULT_SHOP_ID, policies })
})

// ── ORDERS & TRANSACTIONAL API (Blueprint §10, §11, §12) ─────
app.post('/api/orders/prepare', apiLimiter, (req, res) => {
  try {
    const db = getDb()
    const result = OrderService.prepareOrder(db, req.body || {})
    if (result.status === 'REJECTED') {
      return res.status(400).json({ success: false, ...result })
    }
    return res.json({ success: true, ...result })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

app.post('/api/orders/commit', apiLimiter, (req, res) => {
  try {
    const db = getDb()
    const result = OrderService.commitOrder(db, req.body || {})
    if (result.status === 'REJECTED') {
      return res.status(400).json({ success: false, ...result })
    }
    return res.json({ success: true, ...result })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

app.get('/api/orders/status', apiLimiter, (req, res) => {
  try {
    const db = getDb()
    const { orderId, phone } = req.query
    const result = OrderService.getOrder(db, { orderId, customerPhone: phone })
    if (result.status === 'REJECTED') {
      const statusCode = result.error_code === 'FORBIDDEN_OBJECT_ACCESS' ? 403 : 400
      return res.status(statusCode).json({ success: false, ...result })
    }
    return res.json({ success: true, ...result })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

app.post('/api/payment/generate-qr', apiLimiter, (req, res) => {
  try {
    const db = getDb()
    const { orderId } = req.body || {}
    const result = OrderService.createPaymentRequest(db, { orderId })
    if (result.status === 'REJECTED') {
      return res.status(400).json({ success: false, ...result })
    }
    return res.json({ success: true, ...result })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

// ── QUANNGUYENS AI CSKH INTERACTION API (Blueprint §4, Phase 2, Co-Pilot RPA) ──────
app.post('/api/chat', copilotLimiter, async (req, res) => {
  try {
    const db = getDb()
    const orchestrator = new MayOrchestrator(db)
    const {
      message,
      channel = 'copilot',
      senderId = 'copilot_agent',
      conversationState = {},
      isCopilot = true,
      customerName = null,
      history = [],
      isPublicSurface = false,
      hasImageAttachment = false,
    } = req.body || {}

    if (!message || typeof message !== 'string') {
      return res.status(400).json({ success: false, error: 'Tham số message là bắt buộc' })
    }

    if (customerName) {
      conversationState.customerName = customerName
    }
    if (Array.isArray(history) && history.length > 0) {
      conversationState.history = history
    }

    const response = await QueueWorker.withConversationLock(`${channel}:${senderId}`, () =>
      orchestrator.processMessage({
        text: message,
        channel,
        senderId,
        conversationState,
        isCopilot,
        isPublicSurface,
        hasImageAttachment,
      })
    )

    return res.json({ success: true, ...response })
  } catch (err) {
    console.error('Lỗi xử lý chat QuanNguyenS:', err.message)
    return res.status(500).json({ success: false, error: err.message })
  }
})

// ── CLOUD 0Đ BRIDGE (Botcake / AhaChat / Fchat / ManyChat -> Render 24/7) ──
const universalBridgeHandler = createCloudBridgeHandler('universal')
const ahachatBridgeHandler = createCloudBridgeHandler('ahachat')
const manychatBridgeHandler = createCloudBridgeHandler('manychat')

app.all('/api/webhook/cloud-bridge', copilotLimiter, universalBridgeHandler)
app.all('/api/webhook/botcake', copilotLimiter, universalBridgeHandler)
app.all('/api/webhook/ahachat', copilotLimiter, ahachatBridgeHandler)
app.all('/api/webhook/manychat', copilotLimiter, manychatBridgeHandler)

// ── META PLATFORM WEBHOOK (Messenger, Instagram, Threads - Master Plan §2 P0, §4, §5) ──
app.get('/api/webhook/meta', handleMetaWebhookGet)
app.post('/api/webhook/meta', webhookLimiter, async (req, res) => {
  await handleMetaWebhookPost(req, res, async (inboundMessage, inboxMeta) => {
    const safeTextLog = redactSensitiveData(inboundMessage.text || '')
    console.log(`📩 [INBOUND OMNICHANNEL] Kênh ${inboundMessage.channel} (${inboundMessage.surfaceType || 'dm'}): "${safeTextLog}"`)

    const db = getDb()
    const outbox = new OutboxService(db)
    const lockKey = `${inboundMessage.channel}:${inboundMessage.channelConversationId || inboundMessage.channelSenderId}`

    await QueueWorker.withConversationLock(lockKey, async () => {
      const orchestrator = new MayOrchestrator(db)
      const agentResponse = await orchestrator.processMessage({
        text: inboundMessage.text,
        channel: inboundMessage.channel,
        senderId: inboundMessage.channelSenderId,
        providerMessageId: inboundMessage.messageId,
        isPublicSurface: Boolean(inboundMessage.isPublicSurface),
        hasImageAttachment: Boolean(inboundMessage.hasImageAttachment),
        conversationState: {
          surfaceType: inboundMessage.surfaceType,
          isPublicSurface: Boolean(inboundMessage.isPublicSurface),
        },
      })

      if (!agentResponse || !agentResponse.customer_message) {
        return
      }

      // Chống 2 bot cùng trả lời: ở production, DM Messenger/Instagram do Botcake (Cloud Bridge) phụ trách duy nhất.
      const isDirectMessageSurface =
        inboundMessage.surfaceType === 'messenger_dm' || inboundMessage.surfaceType === 'instagram_dm'
      if (!config.META_DIRECT_REPLY_ENABLED && !isTestRuntime && isDirectMessageSurface) {
        console.log('ℹ️ [META DIRECT REPLY DISABLED] Đã ghi nhận tin, nhường Botcake Cloud Bridge trả lời để tránh gửi trùng.')
        return
      }

      const lastCustomerInteractionAt = inboundMessage.occurredAt || new Date().toISOString()
      const replyTargetId = inboundMessage.replyToThreadId || inboundMessage.channelConversationId || inboundMessage.channelSenderId
      const outboxKey = `meta_out:${inboundMessage.channel}:${inboundMessage.messageId || Date.now()}`

      // Lưu vào Outbox trước khi phát tin (Master Plan §2 P0 Row 44, §5)
      const enqueued = outbox.enqueueMessage({
        channel: inboundMessage.channel,
        recipientId: replyTargetId,
        messageType: 'support',
        content: {
          text: agentResponse.customer_message,
          replyToThreadId: replyTargetId,
          lastCustomerInteractionAt,
        },
        idempotencyKey: outboxKey,
      })

      // Chiếm quyền gửi nguyên tử: nếu trùng hoặc worker nền đã chiếm trước thì KHÔNG gửi lần nữa
      if (enqueued.isDuplicate || !outbox.claimMessageById(enqueued.id)) {
        return
      }

      let sendRes = { sent: false }
      if (inboundMessage.channel === 'messenger') {
        sendRes = await messengerAdapter.sendMessage({
          recipientId: inboundMessage.channelSenderId,
          text: agentResponse.customer_message,
          lastCustomerInteractionAt,
        })
      } else if (inboundMessage.channel === 'instagram') {
        sendRes = await instagramAdapter.sendMessage({
          recipientId: inboundMessage.channelSenderId,
          text: agentResponse.customer_message,
          lastCustomerInteractionAt,
        })
      } else if (inboundMessage.channel === 'threads') {
        // Master Plan §2 P0 Row 45: Gọi đúng replyToThread với ID nội dung bài/reply
        sendRes = await threadsAdapter.replyToThread({
          replyToThreadId: replyTargetId,
          text: agentResponse.customer_message,
        })
      }

      if (sendRes.sent) {
        outbox.markSent(enqueued.id, sendRes.providerMessageId || sendRes.publishedId || null)
      } else if (sendRes.decision === 'DENY') {
        outbox.markDenied(enqueued.id, sendRes.reason || sendRes.message || 'CAN_SEND_DENIED')
      } else if (sendRes.error) {
        outbox.markFailed(enqueued.id, sendRes.error)
      }
    })
  })
})

// ── ZALO OA PLATFORM WEBHOOK ─────────────────────────────────
app.get('/api/webhook/zalo', (req, res) => {
  return res.send(req.query.challenge || 'OK')
})

app.post('/api/webhook/zalo', webhookLimiter, async (req, res) => {
  try {
    if (config.ZALO_SECRET_KEY) {
      const signature = req.headers['x-zevent-signature'] || req.headers['mac'] || ''
      const rawBody = req.rawBody || JSON.stringify(req.body)
      const isValid = eventGateway.verifySignature(rawBody, signature, config.ZALO_SECRET_KEY)
      if (!isValid) {
        return res.status(401).json({ success: false, error: 'Unauthorized Zalo Webhook signature' })
      }
    }

    const inbound = zaloAdapter.parseInboundEvent(req.body)
    if (!inbound) {
      return res.json({ success: true, ignored: true })
    }

    const ingestRes = eventGateway.ingestEvent({
      eventId: inbound.messageId,
      source: 'zalo',
      eventType: 'message.received',
      entityType: 'customer',
      entityId: inbound.channelSenderId,
      payload: inbound,
    })

    if (ingestRes.isDuplicate) {
      return res.json({ success: true, message: 'Duplicate Zalo event ignored' })
    }

    console.log(`📩 [INBOUND ZALO OA]: "${redactSensitiveData(inbound.text)}"`)
    const db = getDb()
    const orchestrator = new MayOrchestrator(db)
    const agentResponse = await orchestrator.processMessage({
      text: inbound.text,
      channel: 'zalo',
      senderId: inbound.channelSenderId,
      providerMessageId: inbound.messageId,
    })

    if (agentResponse.customer_message) {
      await zaloAdapter.sendTextMessage({
        recipientId: inbound.channelSenderId,
        text: agentResponse.customer_message,
      })
    }

    return res.json({ success: true, status: 'PROCESSED' })
  } catch (err) {
    console.error('❌ [ZALO WEBHOOK ERROR]:', err.message)
    return res.status(500).json({ success: false, error: 'Lỗi xử lý Zalo webhook' })
  }
})

// ── SEPAY / BANK PAYMENT WEBHOOK (C1, B08, T13) ──────────────
app.post('/api/webhook/sepay', webhookLimiter, async (req, res) => {
  try {
    const rawAuth = extractBearerToken(req) || req.headers['x-api-key'] || ''
    const expectedSecret = config.SEPAY_WEBHOOK_API_KEY

    if (!expectedSecret || !timingSafeCompare(rawAuth, expectedSecret)) {
      return res.status(401).json({ success: false, error: 'Unauthorized payment webhook' })
    }

    const payload = req.body || {}
    const rawTxId = payload.id || payload.referenceCode
    if (!rawTxId) {
      return res.status(400).json({ success: false, error: 'Thiếu mã giao dịch thanh toán bắt buộc (id/referenceCode)' })
    }
    const txId = String(rawTxId)

    const isOutbound = payload.transferType === 'out' || (payload.amountOut && Number(payload.amountOut) > 0 && !payload.amountIn)
    if (isOutbound) {
      return res.status(400).json({ success: false, error: 'Giao dịch chuyển tiền đi không thể đối soát thanh toán đơn hàng' })
    }

    const targetAccount = String(payload.accountNumber || payload.subAccount || '').trim()
    if (targetAccount && config.VIETQR_ACCOUNT_NO && targetAccount !== String(config.VIETQR_ACCOUNT_NO).trim()) {
      return res.status(400).json({ success: false, error: 'Tài khoản nhận giao dịch không khớp với cấu hình của shop' })
    }

    const ingestRes = eventGateway.ingestEvent({
      eventId: txId,
      source: 'sepay',
      eventType: 'payment.received',
      entityType: 'payment',
      entityId: txId,
      payload,
    })

    if (ingestRes.isDuplicate) {
      return res.json({ success: true, message: 'Giao dịch đã được ghi nhận trước đó (Idempotent)' })
    }

    const content = String(payload.content || payload.description || '')
    const orderMatch = content.match(/QNS[- ]?[A-Z0-9]{6}[- ]?[A-Z0-9]{4}/i)
    let orderId = payload.orderId || null
    if (!orderId && orderMatch) {
      orderId = orderMatch[0].replace(/\s+/g, '-').toUpperCase()
    }

    const db = getDb()
    const reconcileRes = OrderService.reconcilePayment(db, {
      orderId,
      gateway: 'sepay',
      transactionId: txId,
      amount: payload.amountIn || payload.transferAmount || payload.amount || 0,
      targetAccount,
      rawPayload: payload,
    })

    return res.json({ success: true, message: 'Đã tiếp nhận và đối soát giao dịch', eventId: txId, reconcile: reconcileRes })
  } catch (err) {
    console.error('SePay webhook error:', err.message)
    return res.status(500).json({ success: false, error: 'Lỗi xử lý webhook thanh toán' })
  }
})

// ── GOOGLE SHEETS LIVE ORDER CONFIRMATION WEBHOOK (C3) ───────
app.post('/api/webhook/google-sheets', webhookLimiter, async (req, res) => {
  try {
    const rawSecret = extractBearerToken(req) || req.headers['x-sheets-secret'] || req.body?.secret || ''
    const expectedSecret = config.GOOGLE_SHEET_WEBHOOK_SECRET

    if (!expectedSecret || !timingSafeCompare(rawSecret, expectedSecret)) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Sai hoặc thiếu Google Sheet Webhook Secret' })
    }

    const {
      orderId,
      customerName,
      customerPhone,
      items,
      channel = 'messenger',
      channelSenderId,
      carrier = 'Viettel Post',
      trackingCode,
      confirmedBy = 'Chủ shop (Google Sheet)',
    } = req.body || {}

    if (!orderId) {
      return res.status(400).json({ success: false, error: 'Thiếu mã đơn hàng (orderId)' })
    }

    const db = getDb()
    const result = await GoogleSheetsService.handleDeliveryConfirmation(db, {
      orderId,
      customerName,
      customerPhone,
      items,
      channel,
      channelSenderId,
      carrier,
      trackingCode,
      confirmedBy,
    })

    if (result.status === 'REJECTED' && result.error_code === 'ORDER_NOT_FOUND') {
      return res.status(404).json({ success: false, ...result })
    }

    return res.json({ success: true, ...result })
  } catch (err) {
    console.error('❌ [GOOGLE SHEETS WEBHOOK ERROR]:', err.message)
    return res.status(500).json({ success: false, error: 'Lỗi xử lý webhook Google Sheets' })
  }
})

// ── ADMIN CONTROL & GOVERNANCE API (C2: Auth Header + Durable SQLite) ──
function verifyAdmin(req) {
  const token = extractBearerToken(req) || req.headers['x-admin-secret'] || (req.body && req.body.secret) || ''
  if (!config.ADMIN_SECRET || !token) return false
  return timingSafeCompare(token, config.ADMIN_SECRET)
}

app.get('/api/admin/killswitch', (req, res) => {
  if (!verifyAdmin(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Admin Secret required' })
  }
  return res.json(killSwitch.getStatus())
})

app.post('/api/admin/killswitch', (req, res) => {
  if (!verifyAdmin(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Invalid Admin Secret' })
  }

  const { level, target, state, reason } = req.body || {}
  if (level === 'global') {
    killSwitch.setGlobalKill(state, reason)
  } else if (level === 'action') {
    killSwitch.setActionState(target, state, reason)
  } else if (level === 'channel') {
    killSwitch.setChannelState(target, state, reason)
  } else {
    return res.status(400).json({ success: false, error: 'Level phải là global, action, hoặc channel' })
  }

  return res.json({ success: true, status: killSwitch.getStatus() })
})

app.get('/api/admin/dashboard', (req, res) => {
  if (!verifyAdmin(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Admin Secret required' })
  }
  const db = getDb()
  return res.json({ success: true, ...DashboardService.getExecutiveReport(db) })
})

app.post('/api/admin/worker/tick', async (req, res) => {
  if (!verifyAdmin(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Admin Secret required' })
  }
  const db = getDb()
  const outboxResults = await queueWorker.processOutboxBatch(10)
  const jobResults = await queueWorker.processReadyJobs(5)
  const incidentSweep = IncidentOpsAgent.runHealthSweep(db)
  return res.json({
    success: true,
    outboxProcessed: outboxResults,
    jobsProcessed: jobResults,
    incidentSweep,
  })
})

app.get('/api/admin/learning/synthesis', (req, res) => {
  if (!verifyAdmin(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Admin Secret required' })
  }
  const db = getDb()
  return res.json({ success: true, ...LearningAgent.runWeeklySynthesis(db) })
})

// ── PLAYWRIGHT RPA & AUTOPILOT CONTROL API ──────────────────
function verifyAutomationAuth(req) {
  if (isTestRuntime && !req.headers['authorization'] && !req.headers['x-admin-secret']) {
    return true
  }
  return verifyAdmin(req)
}

app.get('/api/automation/status', (req, res) => {
  return res.json({ success: true, ...autoPilotService.getStatus() })
})

app.post('/api/automation/start', async (req, res) => {
  if (!verifyAutomationAuth(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Admin Secret required' })
  }
  try {
    const status = await autoPilotService.start()
    return res.json({ success: true, message: 'Đã kích hoạt tự động hóa Playwright', status })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

app.post('/api/automation/stop', async (req, res) => {
  if (!verifyAutomationAuth(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Admin Secret required' })
  }
  try {
    const status = await autoPilotService.stop()
    return res.json({ success: true, message: 'Đã dừng tự động hóa Playwright', status })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

app.post('/api/automation/pause', (req, res) => {
  if (!verifyAutomationAuth(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Admin Secret required' })
  }
  const status = autoPilotService.pause()
  return res.json({ success: true, message: 'Đã tạm dừng tự động hóa Playwright', status })
})

app.post('/api/automation/cycle', async (req, res) => {
  if (!verifyAutomationAuth(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Admin Secret required' })
  }
  try {
    const { dryRun = false } = req.body || {}
    const result = await autoPilotService.runCycle({ dryRun })
    return res.json({ success: true, ...result })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message })
  }
})

// Khởi tạo Database Migration, Sổ Tồn Kho, Chính sách & Worker nền khi khởi chạy
try {
  const db = getDb()
  runMigrations(db)
  killSwitch.init(db)
  seedDefaultPolicies(db, normalizeShopId(config.DEFAULT_SHOP_ID), true)
  for (const prod of CATALOG) {
    InventoryService.ensureLedgerSeeded(db, prod, normalizeShopId(config.DEFAULT_SHOP_ID))
  }
  LifecycleEngine.reapplyPurgeRegistry(db, normalizeShopId(config.DEFAULT_SHOP_ID))

  if (!isTestRuntime) {
    if (config.GOOGLE_SHEET_AUTO_SYNC) {
      GoogleSheetsService.startPoller(db)
    }

    // Worker nền định kỳ quét Outbox, Jobs & Sự cố mỗi 15 giây (Master Plan §2 P1 Row 55)
    const workerInterval = setInterval(async () => {
      try {
        await queueWorker.processOutboxBatch(10)
        await queueWorker.processReadyJobs(5)
        IncidentOpsAgent.runHealthSweep(db)
      } catch (wErr) {
        console.error('⚠️ [BACKGROUND WORKER TICK ERROR]:', wErr.message)
      }
    }, 15000)
    if (workerInterval && typeof workerInterval.unref === 'function') {
      workerInterval.unref()
    }

    const backupInterval = setInterval(() => {
      try {
        backupDatabase()
      } catch (err) {
        console.error('🚨 [AUTO BACKUP ERROR]:', err.message)
      }
    }, 24 * 60 * 60 * 1000)
    if (backupInterval && typeof backupInterval.unref === 'function') {
      backupInterval.unref()
    }
  }
  console.log('✅ [CSKH DB] Cơ sở dữ liệu, Sổ tồn kho, Migration v4 & Chính sách đã sẵn sàng.')
} catch (e) {
  console.error('🚨 [FATAL STARTUP ERROR] Khởi tạo DB/Migration thất bại:', e.message)
  if (!process.env.SUPPRESS_STARTUP_EXIT) {
    process.exit(1)
  }
}

const isMain =
  Boolean(process.env.pm_id) ||
  Boolean(process.env.PM2_HOME) ||
  (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) ||
  (process.argv[1] && process.argv[1].endsWith('server.js'))

if (isMain) {
  app.listen(config.PORT, '0.0.0.0', () => {
    console.log(`\n======================================================`)
    console.log(`🤖 QUANNGUYENS AI CSKH PRODUCTION GATEWAY v2.0`)
    console.log(`   Base URL:       http://localhost:${config.PORT}`)
    console.log(`   Dashboard:      http://localhost:${config.PORT}/dashboard`)
    console.log(`   Health Check:   http://localhost:${config.PORT}/api/health`)
    console.log(`   Chat API:       http://localhost:${config.PORT}/api/chat`)
    console.log(`   Meta Webhook:   http://localhost:${config.PORT}/api/webhook/meta`)
    console.log(`   Zalo Webhook:   http://localhost:${config.PORT}/api/webhook/zalo`)
    console.log(`   Sheets Webhook: http://localhost:${config.PORT}/api/webhook/google-sheets`)
    console.log(`   SePay Webhook:  http://localhost:${config.PORT}/api/webhook/sepay`)
    console.log(`   Environment:    ${config.NODE_ENV.toUpperCase()}`)
    console.log(`   Outbound:       ${config.OUTBOUND_ENABLED ? 'ENABLED (24/7 Automation)' : 'STANDBY'}`)
    console.log(`======================================================\n`)
  })
}

export default app
