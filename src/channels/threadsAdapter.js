import { config, isTestRuntime } from '../config/env.js'
import { canSendGate } from './canSend.js'
import { auditLogger } from '../security/auditLogger.js'

export class ThreadsAdapter {
  constructor(accessToken = config.THREADS_ACCESS_TOKEN, userId = config.THREADS_USER_ID) {
    this.token = accessToken
    this.userId = userId
    this.threadsApiUrl = 'https://graph.threads.net/v1.0'
  }

  /**
   * Phân tích sự kiện mention / reply từ Threads Webhook (Master Plan §2 P0, §4)
   * Hỗ trợ đầy đủ cả mẫu chính thức của Meta (`field: 'replies' | 'mentions'`) và mẫu cũ (`field: 'threads'`)
   */
  parseInboundEvent(eventItem, fieldType = 'replies') {
    if (!eventItem || typeof eventItem !== 'object') return null

    // Cấu trúc webhook chính thức của Meta Threads có thể đặt dữ liệu trong value hoặc root
    const target = eventItem.value && typeof eventItem.value === 'object' ? eventItem.value : eventItem
    const replyId = target.id || target.thread_id || null
    const rootPostId = target.root_post?.id || target.replied_to?.id || target.thread_id || replyId
    const text = target.text || ''
    const authorId = target.author_id || target.sender_id || target.from?.id || target.username || 'threads_user'
    const username = target.username || target.from?.username || null
    const timestamp = target.timestamp || Date.now()

    // Chặn bot tự trả lời bài/reply của chính tài khoản shop
    if (this.userId && String(authorId) === String(this.userId)) {
      return null
    }
    if (target.is_self_reply || target.is_echo) {
      return null
    }

    return {
      channel: 'threads',
      surfaceType: fieldType === 'mentions' ? 'threads_mention' : 'threads_reply',
      isPublicSurface: true,
      channelSenderId: String(authorId),
      senderUsername: username,
      channelConversationId: String(rootPostId || replyId || authorId),
      replyToThreadId: String(replyId || rootPostId || authorId),
      rootPostId: rootPostId ? String(rootPostId) : null,
      messageId: replyId ? String(replyId) : `threads_${Date.now()}`,
      text,
      occurredAt: new Date(timestamp).toISOString(),
    }
  }

  /**
   * Trả lời (Reply) một bài viết hoặc thread của khách hàng trên Threads
   */
  async replyToThread({
    replyToThreadId,
    text,
    fetchImpl = globalThis.fetch,
  }) {
    const targetThreadId = replyToThreadId
    if (!targetThreadId) {
      return { sent: false, errorCode: 'MISSING_TARGET_THREAD_ID', error: 'Thiếu ID bài viết/reply trên Threads để phản hồi' }
    }

    const canSendCheck = canSendGate.evaluate({
      customerId: targetThreadId,
      channel: 'threads',
      messageType: 'support',
    })

    if (canSendCheck.decision !== 'ALLOW') {
      return { sent: false, reason: canSendCheck.reasonCode, message: canSendCheck.message }
    }

    const isCustomMockFetch = fetchImpl && fetchImpl !== globalThis.fetch

    // Master Plan §2 P0: Thiếu token ở đường chạy thật phải trả trạng thái chưa gửi (TOKEN_MISSING), không báo giả thành công
    if ((!this.token || !this.userId) && !isCustomMockFetch) {
      if (config.NODE_ENV === 'production' && !isTestRuntime) {
        console.error('🚨 [THREADS ERROR] THREADS_ACCESS_TOKEN hoặc THREADS_USER_ID chưa cấu hình ở Production.')
        return {
          sent: false,
          status: 'UNSENT_TOKEN_MISSING',
          errorCode: 'TOKEN_MISSING',
          error: 'THREADS_ACCESS_TOKEN or THREADS_USER_ID not configured in production',
        }
      }
      return {
        sent: true,
        mock: true,
        publishedId: `mock_threads_${Date.now()}`,
      }
    }

    const effectiveUserId = this.userId || 'me'

    try {
      // Bước 1: Tạo Container cho Reply (Dùng Authorization header thay vì query string)
      const containerRes = await fetchImpl(`${this.threadsApiUrl}/${effectiveUserId}/threads`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify({
          media_type: 'TEXT',
          text,
          reply_to_id: targetThreadId,
        }),
      })

      const containerData = await containerRes.json()
      if (!containerRes.ok || !containerData.id) {
        return { sent: false, error: containerData.error?.message || 'Lỗi tạo Threads Container' }
      }

      // Bước 2: Xuất bản Container
      const publishRes = await fetchImpl(`${this.threadsApiUrl}/${effectiveUserId}/threads_publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify({
          creation_id: containerData.id,
        }),
      })

      const publishData = await publishRes.json()
      if (!publishRes.ok || !publishData.id) {
        return { sent: false, error: publishData.error?.message || 'Lỗi xuất bản Threads Reply' }
      }

      auditLogger.logAction({
        actorType: 'AI_AGENT',
        actorId: 'quannguyens',
        actionName: 'THREADS_REPLY_PUBLISHED',
        targetEntityType: 'thread',
        targetEntityId: targetThreadId,
        inputPayload: { text, containerId: containerData.id },
        resultStatus: 'SUCCEEDED',
        evidenceRef: publishData.id,
      })

      return {
        sent: true,
        containerId: containerData.id,
        publishedId: publishData.id,
      }
    } catch (err) {
      console.error('🚨 [THREADS NETWORK ERROR]:', err.message)
      return { sent: false, error: err.message }
    }
  }

  /**
   * Alias tương thích với server.js (`replyToPost` -> `replyToThread`)
   */
  async replyToPost({ postId, replyToThreadId, text, fetchImpl = globalThis.fetch }) {
    return this.replyToThread({
      replyToThreadId: replyToThreadId || postId,
      text,
      fetchImpl,
    })
  }
}

export const threadsAdapter = new ThreadsAdapter()
