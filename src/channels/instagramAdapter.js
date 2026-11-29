import { config } from '../config/env.js'
import { canSendGate } from './canSend.js'
import { auditLogger } from '../security/auditLogger.js'

export class InstagramAdapter {
  constructor(accessToken = config.INSTAGRAM_ACCESS_TOKEN || config.META_PAGE_ACCESS_TOKEN) {
    this.token = accessToken
    this.graphApiUrl = 'https://graph.facebook.com/v21.0/me/messages'
  }

  /**
   * Phân tích tin nhắn Instagram Direct (Hỗ trợ cả tin nhắn chữ VÀ tin chỉ có ảnh/attachment - Master Plan §2 P0, §4)
   */
  parseInboundEvent(messagingItem) {
    const senderId = messagingItem.sender?.id
    const recipientId = messagingItem.recipient?.id
    const timestamp = messagingItem.timestamp || Date.now()
    const message = messagingItem.message

    if (!message || message.is_echo) {
      return null
    }

    if (config.INSTAGRAM_ACCOUNT_ID && String(senderId) === String(config.INSTAGRAM_ACCOUNT_ID)) {
      return null
    }

    const attachments = Array.isArray(message.attachments) ? message.attachments : []
    const rawText = (message.text || '').trim()
    const hasImageAttachment = attachments.some((a) => a.type === 'image' || a.payload?.url)
    const normalizedText = rawText || (attachments.length > 0 ? '[KHÁCH GỬI ẢNH ĐÍNH KÈM]' : '')

    if (!normalizedText) {
      return null
    }

    return {
      channel: 'instagram',
      surfaceType: 'instagram_dm',
      isPublicSurface: false,
      channelSenderId: senderId,
      channelRecipientId: recipientId,
      messageId: message.mid || `ig_mid_${timestamp}`,
      text: normalizedText,
      rawText,
      hasImageAttachment,
      attachments,
      occurredAt: new Date(timestamp).toISOString(),
    }
  }

  /**
   * Phân tích bình luận trên bài viết / Reel Instagram (Master Plan §2 P0, §4)
   */
  parseCommentEvent(changeValue) {
    if (!changeValue || (!changeValue.id && !changeValue.comment_id)) {
      return null
    }

    const senderId = changeValue.from?.id
    if (config.INSTAGRAM_ACCOUNT_ID && String(senderId) === String(config.INSTAGRAM_ACCOUNT_ID)) {
      return null
    }

    const commentId = String(changeValue.id || changeValue.comment_id)
    const mediaId = changeValue.media?.id ? String(changeValue.media.id) : null
    const text = (changeValue.text || '').trim()
    if (!text) return null

    return {
      channel: 'instagram',
      surfaceType: 'instagram_comment',
      isPublicSurface: true,
      channelSenderId: String(senderId || commentId),
      senderUsername: changeValue.from?.username || null,
      commentId,
      postId: mediaId,
      messageId: commentId,
      text,
      occurredAt: new Date().toISOString(),
    }
  }

  async sendMessage({
    recipientId,
    text,
    messageType = 'support',
    lastCustomerInteractionAt = null,
    fetchImpl = globalThis.fetch,
  }) {
    // 1. Kiểm tra Cổng can_send Runtime (Instagram không mượn quy tắc Messenger Tag ngoài 24h - B12)
    const canSendCheck = canSendGate.evaluate({
      customerId: recipientId,
      channel: 'instagram',
      messageType,
      metaMessageTag: null,
      lastCustomerInteractionAt,
    })

    if (canSendCheck.decision !== 'ALLOW') {
      console.warn(`⛔ [INSTAGRAM BLOCKED] can_send từ chối: ${canSendCheck.reasonCode} - ${canSendCheck.message}`)
      return {
        sent: false,
        decision: canSendCheck.decision,
        reason: canSendCheck.reasonCode,
        message: canSendCheck.message,
      }
    }

    const body = {
      recipient: { id: String(recipientId).trim() },
      message: { text },
    }

    if (!this.token) {
      if (config.NODE_ENV === 'production') {
        console.error('🚨 [INSTAGRAM ERROR] INSTAGRAM_ACCESS_TOKEN chưa cấu hình trong môi trường Production. Không thể gửi tin nhắn.')
        return {
          sent: false,
          error: 'INSTAGRAM_ACCESS_TOKEN not configured in production',
          errorCode: 'TOKEN_MISSING',
        }
      }
      return {
        sent: true,
        mock: true,
        providerMessageId: `mock_ig_mid_${Date.now()}`,
      }
    }

    try {
      const response = await fetchImpl(this.graphApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify(body),
      })

      const data = await response.json()

      if (!response.ok) {
        console.error('🚨 [INSTAGRAM API ERROR]:', data)
        return {
          sent: false,
          error: data.error?.message || 'Instagram API error',
          errorCode: data.error?.code,
        }
      }

      auditLogger.logAction({
        actorType: 'AI_AGENT',
        actorId: 'quannguyens',
        actionName: 'INSTAGRAM_MESSAGE_SENT',
        targetEntityType: 'customer',
        targetEntityId: recipientId,
        inputPayload: { text },
        resultStatus: 'SUCCEEDED',
        evidenceRef: data.message_id,
      })

      return {
        sent: true,
        providerMessageId: data.message_id,
      }
    } catch (err) {
      console.error('🚨 [INSTAGRAM NETWORK ERROR]:', err.message)
      return { sent: false, networkAmbiguous: true, error: err.message }
    }
  }
}

export const instagramAdapter = new InstagramAdapter()
