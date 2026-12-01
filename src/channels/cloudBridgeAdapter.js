import crypto from 'node:crypto'
import { config } from '../config/env.js'
import { killSwitch } from '../config/killSwitch.js'
import { alertNotifier } from '../security/alertNotifier.js'
import { MayOrchestrator } from '../agent/mayOrchestrator.js'
import { QueueWorker } from '../queue/worker.js'
import { getDb } from '../db/connection.js'

/**
 * Bộ nhớ đệm chống lặp ngắn hạn: cùng 1 khách + cùng 1 nội dung trong 12 giây (Botcake retry / bấm nhanh)
 * chỉ được trả lời đúng 1 lần.
 */
const BRIDGE_DEDUP_TTL_MS = 12000
const RECENT_BRIDGE_REQUESTS = new Map()

export function clearBridgeDedupCache() {
  RECENT_BRIDGE_REQUESTS.clear()
}

function isDuplicateBridgeRequest(channel, senderId, text) {
  const now = Date.now()
  for (const [k, ts] of RECENT_BRIDGE_REQUESTS) {
    if (now - ts > BRIDGE_DEDUP_TTL_MS) RECENT_BRIDGE_REQUESTS.delete(k)
  }
  const key = `${channel}:${senderId}:${String(text).trim().toLowerCase().replace(/\s+/g, ' ')}`
  if (RECENT_BRIDGE_REQUESTS.has(key)) return true
  RECENT_BRIDGE_REQUESTS.set(key, now)
  return false
}

/**
 * CLOUD BRIDGE ADAPTER (Botcake / AhaChat / Fchat / ManyChat -> Render Cloud 24/7)
 *
 * Đã chuẩn hóa theo Master Plan §2 P0 Row 51 & §4:
 * - Loại bỏ 100% emoji và các cụm từ tâng bốc chất vải chưa kiểm chứng trong lời chào và fallback.
 * - Tôn trọng tuyệt đối Kill Switch và quyền gửi của kênh.
 */

const VIETQR_URL_REGEX = /https:\/\/img\.vietqr\.io\/image\/[^\s)"'<>]+/i

export function splitIntoMessageBubbles(text, maxLen = 1850) {
  const clean = String(text || '').trim()
  if (!clean) return []
  if (clean.length <= maxLen) return [clean]

  const bubbles = []
  let remaining = clean
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n\n', maxLen)
    if (splitIdx <= 0) {
      splitIdx = remaining.lastIndexOf('\n', maxLen)
    }
    if (splitIdx <= 0) {
      splitIdx = remaining.lastIndexOf('. ', maxLen)
      if (splitIdx > 0) splitIdx += 1
    }
    if (splitIdx <= 0) {
      splitIdx = remaining.lastIndexOf(' ', maxLen)
    }
    if (splitIdx <= 0) {
      splitIdx = maxLen
    }
    bubbles.push(remaining.slice(0, splitIdx).trim())
    remaining = remaining.slice(splitIdx).trim()
  }
  if (remaining) bubbles.push(remaining)
  return bubbles
}

export function extractCloudBridgeInput(req, defaultPlatform = 'auto') {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const query = req.query && typeof req.query === 'object' ? req.query : {}
  const sub = body.subscriber || body.customer || body.user || body.data || {}

  const rawText =
    body.message ??
    body.text ??
    body.last_input_text ??
    body.last_user_freeform_input ??
    body.user_input ??
    body.content ??
    body.query ??
    sub.last_input_text ??
    sub.last_message ??
    sub.text ??
    query.message ??
    query.text ??
    query.last_input_text ??
    query.q ??
    ''

  const fallbackIpId = crypto
    .createHash('sha1')
    .update(String(req.ip || req.headers['x-forwarded-for'] || 'guest'))
    .digest('hex')
    .slice(0, 12)

  const rawSenderId =
    body.senderId ??
    body.sender_id ??
    body.psid ??
    body.subscriber_id ??
    body.user_id ??
    body.customer_id ??
    body.id ??
    sub.id ??
    sub.psid ??
    sub.subscriber_id ??
    query.senderId ??
    query.sender_id ??
    query.psid ??
    query.subscriber_id ??
    query.id ??
    `cloud_${fallbackIpId}`

  const combinedFirstLast = [body.first_name || sub.first_name, body.last_name || sub.last_name]
    .filter(Boolean)
    .join(' ')
    .trim()

  const rawName =
    body.customerName ??
    body.customer_name ??
    body.full_name ??
    body.name ??
    (combinedFirstLast || null) ??
    sub.full_name ??
    sub.name ??
    query.customerName ??
    query.customer_name ??
    query.full_name ??
    query.name ??
    null

  const rawChannel = String(
    body.channel ?? body.platform ?? body.source ?? sub.channel ?? sub.platform ?? query.channel ?? query.platform ?? 'messenger'
  )
    .trim()
    .toLowerCase()

  let channel = 'messenger'
  if (rawChannel.includes('insta') || rawChannel === 'ig') {
    channel = 'instagram'
  } else if (rawChannel.includes('zalo')) {
    channel = 'zalo'
  } else if (rawChannel.includes('thread')) {
    channel = 'threads'
  }

  const requestedFormat = String(query.format || body.format || defaultPlatform || 'universal')
    .trim()
    .toLowerCase()

  return {
    text: String(rawText || '').trim(),
    senderId: String(rawSenderId).trim(),
    customerName: rawName ? String(rawName).trim() : null,
    channel,
    format: requestedFormat,
  }
}

export function formatCloudBridgeResponse({ replyText, format = 'universal', agentResponse = null }) {
  if (!replyText) {
    if (format === 'manychat') {
      return { version: 'v2', content: { messages: [] } }
    }
    return {
      success: true,
      suppressed: true,
      reply_text: '',
      customer_message: '',
      messages: [],
      version: 'v2',
      content: { messages: [] },
    }
  }

  const textBubbles = splitIntoMessageBubbles(replyText)
  const qrMatch = replyText.match(VIETQR_URL_REGEX)
  const qrImageUrl = qrMatch ? qrMatch[0] : null

  const standardMessages = textBubbles.map((t) => ({ text: t }))
  if (qrImageUrl) {
    standardMessages.push({
      attachment: {
        type: 'image',
        payload: { url: qrImageUrl, is_reusable: true },
      },
    })
  }

  const manychatMessages = textBubbles.map((t) => ({ type: 'text', text: t }))
  if (qrImageUrl) {
    manychatMessages.push({ type: 'image', url: qrImageUrl })
  }

  if (format === 'manychat') {
    return {
      version: 'v2',
      content: {
        messages: manychatMessages,
      },
    }
  }

  if (format === 'ahachat') {
    return {
      messages: standardMessages,
    }
  }

  return {
    success: true,
    messages: standardMessages,
    reply_text: replyText,
    ai_reply: replyText,
    customer_message: replyText,
    qr_image_url: qrImageUrl,
    handoff_required: Boolean(agentResponse?.handoff?.required),
    handoff_priority: agentResponse?.handoff?.priority || 'P2',
    conversation_id: agentResponse?.conversation_id || null,
    version: 'v2',
    content: {
      messages: manychatMessages,
    },
  }
}

export function createCloudBridgeHandler(defaultFormat = 'universal') {
  return async function handleCloudBridgeRequest(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')

    if (config.CLOUD_BRIDGE_TOKEN) {
      const authHeader = String(req.headers['authorization'] || '')
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim()
      const suppliedToken = String(
        bearer || req.headers['x-bridge-token'] || req.query?.token || req.body?.token || ''
      ).trim()

      const expectedBuf = Buffer.from(config.CLOUD_BRIDGE_TOKEN)
      const suppliedBuf = Buffer.from(suppliedToken)
      if (expectedBuf.length !== suppliedBuf.length || !crypto.timingSafeEqual(expectedBuf, suppliedBuf)) {
        return res.status(401).json({
          success: false,
          error: 'Unauthorized Cloud Bridge token',
          messages: [],
        })
      }
    }

    const input = extractCloudBridgeInput(req, defaultFormat)

    if (killSwitch.isGlobalStopped() || !killSwitch.isChannelAllowed(input.channel)) {
      return res.status(200).json(
        formatCloudBridgeResponse({
          replyText: null,
          format: input.format,
        })
      )
    }

    if (!input.text) {
      const welcome = input.customerName
        ? `Dạ QuanNguyenS xin chào ${input.customerName} ạ! Bạn muốn xem mẫu pijama, chọn size hay kiểm tra đơn hàng, cứ nhắn mình nhé.`
        : `Dạ QuanNguyenS xin chào bạn ạ! Bạn muốn xem mẫu pijama, chọn size hay kiểm tra đơn hàng, cứ nhắn mình nhé.`

      return res.status(200).json(
        formatCloudBridgeResponse({
          replyText: welcome,
          format: input.format,
        })
      )
    }

    // Chống trả lời trùng khi Botcake retry hoặc khách gửi lặp cùng nội dung trong vài giây
    if (isDuplicateBridgeRequest(input.channel, input.senderId, input.text)) {
      return res.status(200).json(
        formatCloudBridgeResponse({
          replyText: null,
          format: input.format,
        })
      )
    }

    try {
      const db = getDb()
      const orchestrator = new MayOrchestrator(db)
      const conversationState = {}
      if (input.customerName) {
        conversationState.customerName = input.customerName
      }

      const agentResponse = await QueueWorker.withConversationLock(
        `bridge:${input.channel}:${input.senderId}`,
        () =>
          orchestrator.processMessage({
            text: input.text,
            channel: input.channel,
            senderId: input.senderId,
            conversationState,
            isCopilot: false,
          })
      )

      if (agentResponse?.handoff?.required && agentResponse.handoff.reason_code !== 'HUMAN_ACTIVE') {
        alertNotifier
          .sendCriticalAlert({
            code: `HANDOFF_${input.channel}_${input.senderId}`,
            title: `Khách hàng ${input.customerName || input.senderId} (${input.channel}) cần Chủ shop hỗ trợ`,
            message: `Lý do: ${agentResponse.handoff.reason_code || 'ESCALATION'} (Mức ${agentResponse.handoff.priority}). Nội dung khách nhắn: "${input.text.slice(0, 180)}"`,
            details: {
              channel: input.channel,
              senderId: input.senderId,
              customerName: input.customerName,
              handoff: agentResponse.handoff,
            },
          })
          .catch(() => {})
      }

      if (agentResponse?.suppressed || !agentResponse?.customer_message) {
        return res.status(200).json(
          formatCloudBridgeResponse({
            replyText: null,
            format: input.format,
            agentResponse,
          })
        )
      }

      return res.status(200).json(
        formatCloudBridgeResponse({
          replyText: agentResponse.customer_message,
          format: input.format,
          agentResponse,
        })
      )
    } catch (err) {
      console.error(`🚨 [CLOUD BRIDGE ERROR - ${input.channel}]:`, err.message)
      alertNotifier
        .sendCriticalAlert({
          code: 'CLOUD_BRIDGE_RUNTIME_ERROR',
          title: 'Lỗi xử lý tin nhắn trên Cloud Bridge',
          message: err.message,
          details: { channel: input.channel, senderId: input.senderId },
        })
        .catch(() => {})

      const fallbackText =
        'Dạ QuanNguyenS đã nhận được tin nhắn của bạn rồi ạ! Hiện đường truyền hệ thống đang bận trong giây lát, bạn chờ một chút hoặc nhắn lại giúp QuanNguyenS ngay nhé ạ.'

      return res.status(200).json(
        formatCloudBridgeResponse({
          replyText: fallbackText,
          format: input.format,
        })
      )
    }
  }
}
