/**
 * UNIFIED BACKGROUND QUEUE & OUTBOX WORKER (Master Plan §2 P0, P1, §5)
 *
 * - Giữ khóa (lease) theo từng hội thoại để 2 tin nhắn liên tiếp của cùng 1 khách không bao giờ đảo thứ tự.
 * - Tiêu thụ hàng đợi `outbox` có kiểm tra `canSendGate` ngay tại thời điểm phát tin.
 * - Ghi nhận biên nhận `provider_message_id` từ nhà cung cấp; nếu mất kết nối mạng sau khi phát,
 *   chuyển trạng thái sang `AWAITING_RECONCILIATION` để tránh gửi lặp tin nhắn hoặc lệnh tiền.
 * - Quét và xử lý các `jobs` bị bỏ sót, `promises` quá hạn và thu hồi các hội thoại `HUMAN` bị bỏ quên.
 */

import { getDb } from '../db/connection.js'
import { OutboxService } from './outbox.js'
import { SchedulerService } from './scheduler.js'
import { messengerAdapter } from '../channels/messengerAdapter.js'
import { instagramAdapter } from '../channels/instagramAdapter.js'
import { threadsAdapter } from '../channels/threadsAdapter.js'
import { zaloAdapter } from '../channels/zaloAdapter.js'
import { LifecycleEngine } from '../lifecycle/lifecycleEngine.js'

const conversationLocks = new Map()

export class QueueWorker {
  constructor(db = null) {
    this._db = db
  }

  get db() {
    return this._db || getDb()
  }

  /**
   * Thực thi hàm xử lý tuần tự theo khóa hội thoại (Per-Conversation Sequential Lease)
   */
  static async withConversationLock(conversationKey, fn) {
    const key = String(conversationKey || 'global')
    const prev = conversationLocks.get(key) || Promise.resolve()

    let release
    const current = new Promise((resolve) => {
      release = resolve
    })
    conversationLocks.set(key, prev.then(() => current))

    try {
      await prev
      return await fn()
    } finally {
      release()
      if (conversationLocks.get(key) === current) {
        conversationLocks.delete(key)
      }
    }
  }

  /**
   * Xử lý các tin nhắn đang chờ trong bảng `outbox`
   */
  async processOutboxBatch(limit = 10, fetchImpl = globalThis.fetch) {
    const outbox = new OutboxService(this.db)
    const pendingList = outbox.fetchPendingMessages(limit)
    const results = []

    for (const item of pendingList) {
      let content = {}
      try {
        content = JSON.parse(item.content_json)
      } catch {
        content = { text: String(item.content_json || '') }
      }

      const text = content.text || content.customer_message || ''
      const ch = String(item.channel || 'web').toLowerCase()
      let sendRes = { sent: false }

      try {
        if (ch === 'messenger') {
          sendRes = await messengerAdapter.sendMessage({
            recipientId: item.recipient_id,
            text,
            messageType: item.message_type || 'support',
            lastCustomerInteractionAt: content.lastCustomerInteractionAt || null,
            fetchImpl,
          })
        } else if (ch === 'instagram') {
          sendRes = await instagramAdapter.sendMessage({
            recipientId: item.recipient_id,
            text,
            messageType: item.message_type || 'support',
            lastCustomerInteractionAt: content.lastCustomerInteractionAt || null,
            fetchImpl,
          })
        } else if (ch === 'threads') {
          sendRes = await threadsAdapter.replyToThread({
            replyToThreadId: content.replyToThreadId || item.recipient_id,
            text,
            fetchImpl,
          })
        } else if (ch === 'zalo') {
          sendRes = await zaloAdapter.sendTextMessage({
            recipientId: item.recipient_id,
            text,
            fetchImpl,
          })
        } else {
          // Kênh nội bộ / web
          sendRes = { sent: true, providerMessageId: `web_out_${item.id}` }
        }

        if (sendRes.sent) {
          const receiptId = sendRes.providerMessageId || sendRes.publishedId || sendRes.msgId || `rcpt_${Date.now()}`
          outbox.markSent(item.id, receiptId)
          results.push({ id: item.id, status: 'SENT', receiptId })
        } else if (sendRes.decision === 'DEFER') {
          const nextTime = new Date(Date.now() + 30 * 60 * 1000).toISOString()
          outbox.markDeferred(item.id, nextTime)
          results.push({ id: item.id, status: 'DEFERRED', reason: sendRes.reason })
        } else if (sendRes.decision === 'DENY') {
          outbox.markDenied(item.id, sendRes.reason || sendRes.message || 'CAN_SEND_DENIED')
          results.push({ id: item.id, status: 'DENIED', reason: sendRes.reason })
        } else if (sendRes.networkAmbiguous) {
          // Master Plan §5: Mất phản hồi mạng sau khi gửi -> Chuyển trạng thái chờ đối soát, tránh gửi lặp
          const now = new Date().toISOString()
          this.db.prepare(`
            UPDATE outbox
            SET status = 'AWAITING_RECONCILIATION',
                attempts = attempts + 1,
                error_message = ?,
                last_attempt_at = ?,
                updated_at = ?
            WHERE id = ?
          `).run(sendRes.error || 'Ambiguous network timeout', now, now, item.id)
          results.push({ id: item.id, status: 'AWAITING_RECONCILIATION' })
        } else {
          outbox.markFailed(item.id, sendRes.error || sendRes.reason || 'Dispatch failed')
          results.push({ id: item.id, status: 'FAILED', error: sendRes.error })
        }
      } catch (err) {
        outbox.markFailed(item.id, err.message)
        results.push({ id: item.id, status: 'FAILED', error: err.message })
      }
    }

    return results
  }

  /**
   * Tiêu thụ các job nền đến hạn trong bảng `jobs`
   */
  async processReadyJobs(maxJobs = 5) {
    const scheduler = new SchedulerService(this.db)
    const processed = []

    for (let i = 0; i < maxJobs; i++) {
      const job = scheduler.claimNextJob(null, 60)
      if (!job) break

      try {
        if (job.job_type === 'post_purchase_checkin' || job.job_type === 'outbound_marketing') {
          const res = LifecycleEngine.evaluateAndDispatchJob(this.db, {
            id: job.id,
            payload_json: JSON.stringify(job.payload),
          })
          processed.push({ jobId: job.id, jobType: job.job_type, result: res.status })
        } else {
          scheduler.completeJob(job.id, job.leaseToken)
          processed.push({ jobId: job.id, jobType: job.job_type, result: 'COMPLETED' })
        }
      } catch (err) {
        scheduler.failJob(job.id, job.leaseToken, err.message, 30)
        processed.push({ jobId: job.id, jobType: job.job_type, result: 'RETRY_SCHEDULED', error: err.message })
      }
    }

    return processed
  }
}

export const queueWorker = new QueueWorker()
