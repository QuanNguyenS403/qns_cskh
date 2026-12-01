import crypto from 'crypto'
import { config, normalizeShopId } from '../config/env.js'

/**
 * CONVERSATION & MESSAGE STORAGE MANAGER (Phase R1 & Master Plan §2 P1 Row 54)
 * Quản lý phiên hội thoại bền vững (Durable Conversations) và lịch sử tin nhắn (Messages) trong SQLite.
 * Đảm bảo:
 * 1. Lưu trữ và nạp lịch sử đa lượt tin cậy qua các lần khởi động lại máy chủ.
 * 2. Chỉ cập nhật `last_interaction_at` khi khách hàng thực sự gửi tin (INBOUND CUSTOMER),
 *    tuyệt đối KHÔNG để tin nhắn của Bot hoặc job nền kéo dài nhầm cửa sổ 24h của Meta!
 * 3. Hỗ trợ thu hồi tự động các hội thoại `HUMAN` bị bỏ quên quá hạn về `BOT` kèm mở Case dịch vụ.
 */

export class ConversationStore {
  /**
   * Lấy hoặc khởi tạo phiên hội thoại bền vững cho khách hàng trên kênh
   */
  static getOrCreateConversation(db, {
    channel = 'web',
    channelSenderId = 'anonymous',
    tenantId = config.DEFAULT_TENANT_ID,
    shopId = config.DEFAULT_SHOP_ID,
    customerId = null,
  }) {
    if (!db) throw new Error('Database instance is required for ConversationStore')

    const cleanChannel = String(channel).toLowerCase()
    const cleanSenderId = String(channelSenderId)
    const canonicalShopId = normalizeShopId(shopId)

    // 1. Tìm phiên hội thoại hiện có theo UNIQUE(channel, channel_conversation_id)
    const existing = db.prepare(`
      SELECT * FROM conversations
      WHERE channel = ? AND channel_conversation_id = ?
    `).get(cleanChannel, cleanSenderId)

    if (existing) {
      return existing
    }

    // 2. Tạo phiên mới nếu chưa tồn tại
    const now = new Date().toISOString()
    const conversationId = `conv_${cleanChannel}_${cleanSenderId}_${Date.now().toString(36)}`

    try {
      db.prepare(`
        INSERT INTO conversations (
          id, tenant_id, shop_id, channel, channel_conversation_id,
          customer_id, conversation_owner, status, last_interaction_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'BOT', 'ACTIVE', ?, ?, ?)
      `).run(
        conversationId,
        tenantId,
        canonicalShopId,
        cleanChannel,
        cleanSenderId,
        customerId,
        now,
        now,
        now
      )

      return db.prepare(`SELECT * FROM conversations WHERE id = ?`).get(conversationId)
    } catch (err) {
      const raceRow = db.prepare(`
        SELECT * FROM conversations
        WHERE channel = ? AND channel_conversation_id = ?
      `).get(cleanChannel, cleanSenderId)
      if (raceRow) return raceRow
      throw err
    }
  }

  /**
   * Lưu một tin nhắn (Inbound hoặc Outbound) vào bảng messages
   * Master Plan §2 P1 Row 54: Chỉ cập nhật `last_interaction_at` khi khách gửi (INBOUND CUSTOMER).
   */
  static saveMessage(db, {
    conversationId,
    senderType = 'CUSTOMER', // CUSTOMER | BOT | HUMAN | SYSTEM
    senderId = null,
    contentText = '',
    payloadJson = null,
    direction = 'INBOUND', // INBOUND | OUTBOUND
    providerMessageId = null,
    createdAt = new Date().toISOString(),
  }) {
    if (!db) throw new Error('Database instance is required')
    if (!conversationId) throw new Error('conversationId is required to save message')

    const messageId = `msg_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`
    const payloadStr = payloadJson ? (typeof payloadJson === 'string' ? payloadJson : JSON.stringify(payloadJson)) : null

    db.prepare(`
      INSERT INTO messages (
        id, conversation_id, sender_type, sender_id,
        content_text, payload_json, direction, provider_message_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      messageId,
      conversationId,
      senderType,
      senderId ? String(senderId) : null,
      String(contentText || ''),
      payloadStr,
      direction,
      providerMessageId ? String(providerMessageId) : null,
      createdAt
    )

    // Chỉ cập nhật mốc tương tác khách hàng (last_interaction_at) khi là tin INBOUND từ CUSTOMER
    if (direction === 'INBOUND' && senderType === 'CUSTOMER') {
      db.prepare(`
        UPDATE conversations
        SET last_interaction_at = ?, updated_at = ?
        WHERE id = ?
      `).run(createdAt, createdAt, conversationId)
    } else {
      db.prepare(`
        UPDATE conversations
        SET updated_at = ?
        WHERE id = ?
      `).run(createdAt, conversationId)
    }

    return {
      id: messageId,
      conversationId,
      senderType,
      contentText,
      direction,
      createdAt,
    }
  }

  /**
   * Lấy lịch sử hội thoại gần nhất để cung cấp ngữ cảnh cho QuanNguyenS AI (LLM / Logic)
   */
  static getRecentMessages(db, conversationId, limit = 20) {
    if (!db || !conversationId) return []

    const rows = db.prepare(`
      SELECT id, conversation_id, sender_type, sender_id, content_text,
             payload_json, direction, provider_message_id, created_at
      FROM messages
      WHERE conversation_id = ?
      ORDER BY created_at ASC
    `).all(conversationId)

    const trimmed = rows.slice(-limit)

    return trimmed.map((row) => ({
      id: row.id,
      role: row.sender_type === 'CUSTOMER' ? 'user' : (row.sender_type === 'BOT' ? 'model' : 'assistant'),
      senderType: row.sender_type,
      senderId: row.sender_id,
      text: row.content_text,
      payloadJson: row.payload_json,
      direction: row.direction,
      providerMessageId: row.provider_message_id,
      createdAt: row.created_at,
    }))
  }

  /**
   * Trích xuất trạng thái hội thoại đã xác nhận từ lịch sử tin nhắn (activeProductId, số đo, SĐT)
   * Giúp khách không phải lặp lại mẫu/size ở các lượt chat tiếp theo trên Messenger/IG (Master Plan §2 P1 Row 54)
   */
  static inferConfirmedContext(db, conversationId) {
    const recent = this.getRecentMessages(db, conversationId, 8)
    let activeProductId = null

    for (const msg of recent) {
      const t = String(msg.text || '').toLowerCase()
      const found = new Set()
      if (/feliz|màu đỏ|sắc đỏ|set đỏ|classic/i.test(t)) found.add('FELIZ-SET')
      if (/galaxia|caro navy|cafe|navy/i.test(t)) found.add('GALAXIA-SET')
      if (/blanca|màu trắng|sắc trắng|set trắng|evening/i.test(t)) found.add('BLANCA-SET')

      if (found.size === 0) continue
      // Tin của Bot liệt kê nhiều mẫu (giới thiệu danh mục) không được coi là khách đã chốt 1 mẫu cụ thể
      if (msg.senderType !== 'CUSTOMER' && found.size > 1) continue
      // Khách nhắc nhiều mẫu cùng lúc: lấy mẫu theo thứ tự ưu tiên cũ
      activeProductId = [...found][0]
    }

    return {
      activeProductId,
      history: recent.map((m) => ({ role: m.role, text: m.text })),
    }
  }

  /**
   * Cập nhật quyền sở hữu phiên hội thoại (Chuyển giao cho Nhân viên / Handoff)
   */
  static setConversationOwner(db, conversationId, owner = 'BOT', reason = '') {
    if (!db || !conversationId) return null
    const validOwner = owner === 'HUMAN' ? 'HUMAN' : 'BOT'
    const now = new Date().toISOString()

    db.prepare(`
      UPDATE conversations
      SET conversation_owner = ?, updated_at = ?
      WHERE id = ?
    `).run(validOwner, now, conversationId)

    return { conversationId, conversationOwner: validOwner, reason, updatedAt: now }
  }

  /**
   * Kiểm tra xem phiên hội thoại có đang do con người (Chủ shop/CSKH) tiếp quản không
   */
  static isHumanControlled(db, conversationId) {
    if (!db || !conversationId) return false
    const conv = db.prepare(`SELECT conversation_owner FROM conversations WHERE id = ?`).get(conversationId)
    return conv && conv.conversation_owner === 'HUMAN'
  }

  /**
   * Thu hồi các hội thoại chuyển HUMAN nhưng quá hạn không có người trực về lại BOT xử lý (Master Plan §2 P0 Row 47)
   */
  static reclaimStaleHumanConversations(db, maxIdleMinutes = 120) {
    if (!db) return 0
    const cutoff = new Date(Date.now() - maxIdleMinutes * 60 * 1000).toISOString()
    const now = new Date().toISOString()
    const info = db.prepare(`
      UPDATE conversations
      SET conversation_owner = 'BOT', updated_at = ?
      WHERE conversation_owner = 'HUMAN' AND updated_at < ?
    `).run(now, cutoff)
    return info.changes
  }
}
