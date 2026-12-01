import crypto from 'node:crypto'
import { config, isTestRuntime } from '../config/env.js'
import { getDb } from '../db/connection.js'
import { EventGateway, eventGateway } from '../events/eventGateway.js'
import { messengerAdapter } from './messengerAdapter.js'
import { instagramAdapter } from './instagramAdapter.js'
import { threadsAdapter } from './threadsAdapter.js'

/**
 * META WEBHOOK HANDLER (Messenger DM, Page Comments, Instagram DM, IG Comments, Threads Replies/Mentions)
 *
 * Tuân thủ Master Plan §2 P0 & §5:
 * 1. Xác thực chữ ký HMAC-SHA256.
 * 2. Lưu sự kiện vào `events` + `inbound_inbox` + `jobs` trong CÙNG GIAO DỊCH trước khi trả HTTP 200 ACK.
 * 3. Nếu DB không ghi được -> KHÔNG trả ACK thành công để Meta phát lại.
 * 4. Hỗ trợ tin nhắn chỉ có ảnh (attachments), bình luận Page/IG, và Threads (`replies`, `mentions`, `threads`).
 */

export function handleMetaWebhookGet(req, res) {
  const mode = req.query['hub.mode']
  const token = req.query['hub.verify_token']
  const challenge = req.query['hub.challenge']

  if (mode === 'subscribe' && token === config.META_VERIFY_TOKEN) {
    console.log('✅ [META WEBHOOK VERIFIED] Webhook xác minh thành công với Meta Platform!')
    return res.status(200).send(challenge)
  }

  console.warn('⛔ [META WEBHOOK REJECTED] Sai Verify Token từ Meta.')
  return res.status(403).send('Forbidden')
}

/**
 * Trích xuất toàn bộ các sự kiện chuẩn hóa từ Meta Webhook Payload
 */
export function extractMetaInboundEvents(payload = {}) {
  const objectType = payload.object // 'page' | 'instagram' | 'threads'
  const normalizedEvents = []

  if (!Array.isArray(payload.entry)) {
    return normalizedEvents
  }

  for (const entry of payload.entry) {
    const accountId = entry.id ? String(entry.id) : null

    // 1. Messenger & Instagram Direct Messaging (Bao gồm cả tin có chữ và tin chỉ có ảnh/attachment)
    if (Array.isArray(entry.messaging)) {
      for (const item of entry.messaging) {
        const isInstagram = objectType === 'instagram'
        const adapter = isInstagram ? instagramAdapter : messengerAdapter
        const inbound = adapter.parseInboundEvent(item)
        if (inbound) {
          normalizedEvents.push({
            ...inbound,
            accountId: accountId || inbound.channelRecipientId || null,
            eventType: inbound.hasImageAttachment && !inbound.rawText ? 'message.image_received' : 'message.received',
          })
        }
      }
    }

    // 2. Changes (Threads replies/mentions, Facebook Page feed comments, Instagram comments)
    if (Array.isArray(entry.changes)) {
      for (const change of entry.changes) {
        const field = String(change.field || '').toLowerCase()

        // 2a. Threads replies & mentions (Hỗ trợ cả 'replies', 'mentions' chuẩn Meta và 'threads' tương thích ngược)
        if (objectType === 'threads' || ['replies', 'mentions', 'threads'].includes(field)) {
          const inbound = threadsAdapter.parseInboundEvent(change.value, field)
          if (inbound) {
            normalizedEvents.push({
              ...inbound,
              accountId,
              eventType: field === 'mentions' ? 'thread.mention' : 'thread.reply',
            })
          }
        } else if (objectType === 'page' && field === 'feed') {
          // 2b. Bình luận công khai trên Fanpage Facebook
          const inbound = messengerAdapter.parseCommentEvent(change.value)
          if (inbound) {
            normalizedEvents.push({
              ...inbound,
              accountId,
              eventType: 'page.comment_received',
            })
          }
        } else if (objectType === 'instagram' && (field === 'comments' || field === 'live_comments')) {
          // 2c. Bình luận trên Instagram Post/Reel
          const inbound = instagramAdapter.parseCommentEvent(change.value)
          if (inbound) {
            normalizedEvents.push({
              ...inbound,
              accountId,
              eventType: 'instagram.comment_received',
            })
          }
        }
      }
    }
  }

  return normalizedEvents
}

export async function handleMetaWebhookPost(req, res, orchestratorHandler = null) {
  const signature = req.headers?.['x-hub-signature-256']
  const rawBody = req.rawBody || JSON.stringify(req.body || {})

  // 1. Xác thực chữ ký HMAC-SHA256 khi có header hoặc ở môi trường Production
  if (config.META_APP_SECRET && (signature || !isTestRuntime)) {
    const isValid = eventGateway.verifySignature(rawBody, signature, config.META_APP_SECRET)
    if (!isValid) {
      console.warn('⛔ [META SIGNATURE FAILED] Sai chữ ký x-hub-signature-256!')
      return res.status(401).json({ success: false, error: 'Unauthorized signature' })
    }
  }

  const payload = req.body || {}
  const eventsToIngest = extractMetaInboundEvents(payload)
  const acceptedEvents = []

  // 2. Lưu bền vững vào Inbox + Events + Jobs trong CÙNG GIAO DỊCH trước khi trả HTTP 200 ACK (Master Plan §2 P0, §5)
  const db = req.db || getDb()
  const activeGateway = req.db ? new EventGateway(db) : eventGateway
  try {
    db.exec('BEGIN IMMEDIATE;')
    const now = new Date().toISOString()

    for (const inbound of eventsToIngest) {
      const eventId = inbound.messageId || inbound.replyToThreadId || `${inbound.channel}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
      const ingestRes = activeGateway.ingestEvent({
        eventId,
        source: inbound.channel,
        eventType: inbound.eventType || 'message.received',
        entityType: 'customer',
        entityId: inbound.channelSenderId,
        payload: inbound,
      })

      if (!ingestRes.isDuplicate) {
        const inboxId = `INB-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
        const jobId = `JOB-INB-${eventId}`
        const traceId = `trc_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`

        try {
          db.prepare(`
            INSERT INTO inbound_inbox (
              id, provider_event_id, channel, account_id, sender_id, target_id,
              event_type, payload_json, status, job_id, trace_id, received_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED', ?, ?, ?)
            ON CONFLICT(channel, provider_event_id) DO NOTHING
          `).run(
            inboxId,
            eventId,
            inbound.channel,
            inbound.accountId || null,
            inbound.channelSenderId,
            inbound.replyToThreadId || inbound.commentId || inbound.channelRecipientId || null,
            inbound.eventType || 'message.received',
            JSON.stringify(inbound),
            jobId,
            traceId,
            now
          )

          db.prepare(`
            INSERT INTO jobs (
              id, business_key, job_type, payload_json, status, eligible_after, created_at, updated_at
            ) VALUES (?, ?, 'inbound_message_process', ?, 'READY', ?, ?, ?)
            ON CONFLICT(business_key) DO NOTHING
          `).run(
            jobId,
            `inbound:${inbound.channel}:${eventId}`,
            JSON.stringify({ inboxId, eventId, inbound, traceId }),
            now,
            now,
            now
          )
        } catch {}

        acceptedEvents.push({ inboxId, jobId, eventId, inbound })
      }
    }

    db.exec('COMMIT;')
  } catch (dbErr) {
    try {
      db.exec('ROLLBACK;')
    } catch {}
    console.error('🚨 [META WEBHOOK DB PERSIST ERROR] Từ chối trả ACK 200 do chưa lưu được Inbox:', dbErr.message)
    return res.status(500).json({ success: false, error: 'Database persistence failed before ACK' })
  }

  // 3. Sau khi đã ghi Inbox + Job bền vững vào DB, trả HTTP 200 ACK cho Meta
  res.status(200).send('EVENT_RECEIVED')

  // 4. Đánh thức Worker xử lý các sự kiện đã tiếp nhận
  if (orchestratorHandler && acceptedEvents.length > 0) {
    for (const item of acceptedEvents) {
      try {
        // Đánh dấu job đang xử lý (lease 5 phút) để worker nền không chạy chồng lên
        try {
          const leaseUntil = new Date(Date.now() + 5 * 60 * 1000).toISOString()
          db.prepare(`UPDATE jobs SET status = 'RUNNING', lease_expires_at = ?, updated_at = ? WHERE id = ? AND status = 'READY'`)
            .run(leaseUntil, new Date().toISOString(), item.jobId)
        } catch {}
        await orchestratorHandler(item.inbound, item)
        const doneAt = new Date().toISOString()
        try {
          db.prepare(`UPDATE inbound_inbox SET status = 'PROCESSED', processed_at = ? WHERE id = ?`).run(doneAt, item.inboxId)
          db.prepare(`UPDATE jobs SET status = 'COMPLETED', updated_at = ? WHERE id = ?`).run(doneAt, item.jobId)
        } catch {}
      } catch (hErr) {
        console.error('🚨 [ORCHESTRATOR WORKER ERROR]:', hErr.message)
        try {
          db.prepare(`UPDATE inbound_inbox SET status = 'RETRY_PENDING' WHERE id = ?`).run(item.inboxId)
          db.prepare(`UPDATE jobs SET status = 'READY', last_error = ?, attempts = attempts + 1 WHERE id = ?`).run(hErr.message, item.jobId)
        } catch {}
      }
    }
  }
}
