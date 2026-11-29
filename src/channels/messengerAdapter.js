import { config } from '../config/env.js'
import { canSendGate } from './canSend.js'
import { auditLogger } from '../security/auditLogger.js'

export class MessengerAdapter {
  constructor(pageAccessToken = config.META_PAGE_ACCESS_TOKEN) {
    this.token = pageAccessToken
    this.graphApiUrl = 'https://graph.facebook.com/v21.0/me/messages'
  }

  /**
   * Phân tích tin nhắn gửi đến từ Meta Webhook Payload (Hỗ trợ cả tin nhắn chữ VÀ tin chỉ có ảnh/attachment - Master Plan §2 P0)
   */
  parseInboundEvent(messagingItem) {
    const senderId = messagingItem.sender?.id
    const recipientId = messagingItem.recipient?.id
    const timestamp = messagingItem.timestamp || Date.now()
    const message = messagingItem.message

    if (!message || message.is_echo) {
      return null // Bỏ qua echo hoặc delivery receipt
    }

    // Chặn tự phản hồi chính Page của shop
    if (config.META_PAGE_ID && String(senderId) === String(config.META_PAGE_ID)) {
      return null
    }

    const attachments = Array.isArray(message.attachments) ? message.attachments : []
    const rawText = (message.text || '').trim()
    const hasImageAttachment = attachments.some((a) => a.type === 'image' || a.payload?.url)
    const normalizedText = rawText || (attachments.length > 0 ? '[KHÁCH GỬI ẢNH ĐÍNH KÈM]' : '')

    if (!normalizedText && !message.quick_reply?.payload) {
      return null
    }

    return {
      channel: 'messenger',
      surfaceType: 'messenger_dm',
      isPublicSurface: false,
      channelSenderId: senderId,
      channelRecipientId: recipientId,
      messageId: message.mid || `fb_mid_${timestamp}`,
      text: normalizedText,
      rawText,
      hasImageAttachment,
      quickReplyPayload: message.quick_reply?.payload || null,
      attachments,
      occurredAt: new Date(timestamp).toISOString(),
    }
  }

  /**
   * Phân tích bình luận trên bài viết Fanpage Facebook (Master Plan §2 P0, §4)
   */
  parseCommentEvent(changeValue) {
    if (!changeValue || changeValue.item !== 'comment' || changeValue.verb === 'remove') {
      return null
    }

    const senderId = changeValue.from?.id
    const pageId = config.META_PAGE_ID
    // Không trả lời comment của chính Page
    if (pageId && String(senderId) === String(pageId)) {
      return null
    }

    const commentId = changeValue.comment_id || changeValue.id
    const postId = changeValue.post_id || null
    const text = (changeValue.message || '').trim()
    if (!commentId || !text) return null

    const createdTime = changeValue.created_time
      ? (changeValue.created_time < 1e12 ? changeValue.created_time * 1000 : changeValue.created_time)
      : Date.now()

    return {
      channel: 'messenger',
      surfaceType: 'facebook_comment',
      isPublicSurface: true,
      channelSenderId: String(senderId || commentId),
      senderName: changeValue.from?.name || null,
      commentId: String(commentId),
      postId: postId ? String(postId) : null,
      messageId: String(commentId),
      text,
      occurredAt: new Date(createdTime).toISOString(),
    }
  }

  /**
   * Gửi tin nhắn qua Facebook Messenger Graph API
   */
  async sendMessage({
    recipientId,
    text,
    messageType = 'support',
    metaMessageTag = null,
    lastCustomerInteractionAt = null,
    fetchImpl = globalThis.fetch,
  }) {
    // 1. Kiểm tra Cổng can_send Runtime bắt buộc
    const canSendCheck = canSendGate.evaluate({
      customerId: recipientId,
      channel: 'messenger',
      messageType,
      metaMessageTag,
      lastCustomerInteractionAt,
    })

    if (canSendCheck.decision !== 'ALLOW') {
      console.warn(`⛔ [MESSENGER BLOCKED] can_send từ chối: ${canSendCheck.reasonCode} - ${canSendCheck.message}`)
      return {
        sent: false,
        decision: canSendCheck.decision,
        reason: canSendCheck.reasonCode,
        message: canSendCheck.message,
      }
    }

    // 2. Chuẩn bị payload chuẩn Meta Graph API v21.0
    const body = {
      recipient: { id: String(recipientId).trim() },
      message: { text },
      messaging_type: metaMessageTag ? 'MESSAGE_TAG' : 'RESPONSE',
    }

    if (metaMessageTag) {
      body.tag = metaMessageTag
    }

    if (!this.token) {
      if (config.NODE_ENV === 'production') {
        console.error('🚨 [MESSENGER ERROR] META_PAGE_ACCESS_TOKEN chưa cấu hình trong môi trường Production. Không thể gửi tin nhắn.')
        return {
          sent: false,
          error: 'META_PAGE_ACCESS_TOKEN not configured in production',
          errorCode: 'TOKEN_MISSING',
        }
      }
      return {
        sent: true,
        mock: true,
        providerMessageId: `mock_mid_${Date.now()}`,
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
        console.error('🚨 [MESSENGER API ERROR]:', data)
        return {
          sent: false,
          error: data.error?.message || 'Meta API returned non-200',
          errorCode: data.error?.code,
        }
      }

      auditLogger.logAction({
        actorType: 'AI_AGENT',
        actorId: 'quannguyens',
        actionName: 'MESSENGER_MESSAGE_SENT',
        targetEntityType: 'customer',
        targetEntityId: recipientId,
        inputPayload: { text, metaMessageTag },
        resultStatus: 'SUCCEEDED',
        evidenceRef: data.message_id,
      })

      return {
        sent: true,
        providerMessageId: data.message_id,
      }
    } catch (err) {
      console.error('🚨 [MESSENGER NETWORK ERROR]:', err.message)
      return {
        sent: false,
        networkAmbiguous: true,
        error: err.message,
      }
    }
  }
}

export const messengerAdapter = new MessengerAdapter()
