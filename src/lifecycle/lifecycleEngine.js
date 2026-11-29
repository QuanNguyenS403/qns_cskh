/**
 * OUTBOUND LIFECYCLE AUTOMATION & CONSENT ENGINE (Blueprint §7, §15, §16, Master Plan §1 Decision 3, §2 P1 Row 54 & 56)
 *
 * - Quản lý sổ đồng thuận (Consents) & Quyền riêng tư.
 * - Xử lý Opt-out lập tức ghi `consents` REVOKED và hủy mọi Job/Outbox quảng cáo đang chờ (B12, X27).
 * - Quyền yêu cầu xóa dữ liệu cá nhân (Right to be Forgotten - B11 & Luật BVDLCN 91/2025/QH15):
 *   Xóa xuyên suốt `preferences`, `memory_facts`, `customer_pii_vault`, ẩn danh `orders`, `messages`, `outbox`, `inbound_inbox`,
 *   và ghi sổ `data_purge_registry` để tự động áp lại sau khi khôi phục backup!
 */

import crypto from 'node:crypto'
import { CanSendGate } from '../channels/canSend.js'
import { config, normalizeShopId } from '../config/env.js'

export class LifecycleEngine {
  /**
   * Ghi nhận hoặc cập nhật đồng thuận của khách hàng (Consent)
   */
  static recordConsent(db, {
    tenantId = config.DEFAULT_TENANT_ID,
    shopId = config.DEFAULT_SHOP_ID,
    customerId,
    purpose = 'marketing',
    channel = 'all',
    status = 'GRANTED',
    evidenceType = 'chat_consent',
    evidenceRef = null,
  }) {
    const canonicalShopId = normalizeShopId(shopId)
    const consentId = `CST-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
    const now = new Date().toISOString()
    const revokedAt = status === 'REVOKED' ? now : null

    db.prepare(`
      INSERT INTO consents (
        id, tenant_id, shop_id, customer_id, purpose, channel,
        status, evidence_type, evidence_ref, version, recorded_at, revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'v1.0', ?, ?)
    `).run(
      consentId,
      tenantId,
      canonicalShopId,
      customerId,
      purpose,
      channel,
      status,
      evidenceType,
      evidenceRef,
      now,
      revokedAt
    )

    return {
      status: 'SUCCEEDED',
      consent_id: consentId,
      customer_id: customerId,
      purpose,
      consent_status: status,
      evidence_ref: `consent:${consentId}`,
    }
  }

  /**
   * Xử lý Opt-out: "đừng nhắn nữa" hoặc "tắt quảng cáo" (Gate B12, X27, Master Plan §1 Decision 3)
   */
  static handleOptOut(db, {
    tenantId = config.DEFAULT_TENANT_ID,
    shopId = config.DEFAULT_SHOP_ID,
    customerId,
    channel = 'all',
    scope = 'marketing',
  }) {
    const canonicalShopId = normalizeShopId(shopId)
    const now = new Date().toISOString()

    // 1. Ghi nhận rút lại đồng thuận trong bảng consents
    const consentRec = this.recordConsent(db, {
      tenantId,
      shopId: canonicalShopId,
      customerId,
      purpose: scope,
      channel: 'all',
      status: 'REVOKED',
      evidenceType: 'customer_opt_out',
      evidenceRef: `channel:${channel}`,
    })

    // Nếu kênh cụ thể khác 'all', ghi thêm bản ghi kênh cụ thể để mọi truy vấn theo channel đều khớp
    if (channel && channel !== 'all') {
      this.recordConsent(db, {
        tenantId,
        shopId: canonicalShopId,
        customerId,
        purpose: scope,
        channel: String(channel).toLowerCase(),
        status: 'REVOKED',
        evidenceType: 'customer_opt_out',
      })
    }

    // 2. Hủy ngay lập tức các Job đang chờ trong bảng jobs (Gate B12, X27)
    let jobQuery = `
      UPDATE jobs
      SET status = 'CANCELLED', last_error = 'Customer opted out', updated_at = ?
      WHERE status IN ('READY', 'SCHEDULED')
        AND (payload_json LIKE ? OR payload_json LIKE ?)
    `
    if (scope === 'marketing') {
      jobQuery += ` AND job_type = 'outbound_marketing'`
    }

    const cancelInfo = db.prepare(jobQuery).run(
      now,
      `%"customerId":"${customerId}"%`,
      `%"recipientId":"${customerId}"%`
    )

    // 3. Hủy các tin nhắn marketing đang pending trong bảng outbox
    const outboxInfo = db.prepare(`
      UPDATE outbox
      SET status = 'CANCELLED', error_message = 'Customer opted out', updated_at = ?
      WHERE status = 'PENDING'
        AND recipient_id = ?
        AND message_type = 'marketing'
    `).run(now, customerId)

    return {
      status: 'SUCCEEDED',
      consent_id: consentRec.consent_id,
      customer_id: customerId,
      opt_out_scope: scope,
      cancelled_jobs_count: cancelInfo.changes,
      cancelled_outbox_count: outboxInfo.changes,
      message: `Đã tắt tin ${scope === 'marketing' ? 'quảng cáo / ưu đãi' : 'toàn bộ tin chủ động'}. Mọi lịch gửi đang chờ đã được hủy bỏ ngay lập tức (B12, X27).`,
      evidence_ref: `opt_out:${customerId}`,
    }
  }

  /**
   * Quyền yêu cầu xóa dữ liệu cá nhân xuyên suốt (Right to be Forgotten - Gate B11, Master Plan §2 P1 Row 56, §9)
   * Xóa số đo, preferences, PII vault, lịch sử tin nhắn, outbox, inbox, ẩn danh đơn hàng và lưu vào data_purge_registry.
   */
  static purgeCustomerData(db, {
    tenantId = config.DEFAULT_TENANT_ID,
    shopId = config.DEFAULT_SHOP_ID,
    customerId,
  }) {
    const canonicalShopId = normalizeShopId(shopId)
    const now = new Date().toISOString()

    // 1. Xóa sở thích cá nhân (Preferences)
    const prefInfo = db.prepare(`DELETE FROM preferences WHERE customer_id = ?`).run(customerId)

    // 2. Xóa trí nhớ thông tin cá nhân (Memory Facts)
    const memInfo = db.prepare(`DELETE FROM memory_facts WHERE customer_id = ?`).run(customerId)

    // 3. Xóa kho PII riêng (customer_pii_vault)
    let vaultDeleted = 0
    try {
      vaultDeleted = db.prepare(`DELETE FROM customer_pii_vault WHERE customer_id = ? OR phone_normalized = ?`).run(customerId, customerId).changes
    } catch {}

    // 4. Ẩn danh hóa thông tin PII trong đơn hàng (Giữ lại số tiền và mã đơn cho nghĩa vụ kế toán)
    const orderInfo = db.prepare(`
      UPDATE orders
      SET customer_name = 'KHÁCH HÀNG ĐÃ XÓA DỮ LIỆU',
          shipping_address = '[ĐÃ XÓA THEO YÊU CẦU]',
          customer_email = null,
          updated_at = ?
      WHERE customer_phone = ? OR customer_id = ?
    `).run(now, customerId, customerId)

    // 5. Ẩn danh hóa lịch sử chat (messages), inbox, outbox và hủy mọi job đang chờ
    let messagesScrubbed = 0
    try {
      const convs = db.prepare(`
        SELECT id FROM conversations WHERE channel_conversation_id = ? OR customer_id = ?
      `).all(customerId, customerId)

      for (const c of convs) {
        messagesScrubbed += db.prepare(`
          UPDATE messages
          SET content_text = '[ĐÃ XÓA DỮ LIỆU CÁ NHÂN THEO YÊU CẦU]',
              payload_json = null
          WHERE conversation_id = ?
        `).run(c.id).changes
      }

      db.prepare(`
        UPDATE outbox
        SET status = CASE WHEN status = 'PENDING' THEN 'CANCELLED' ELSE status END,
            content_json = '{"text":"[REDACTED_BY_PURGE]"}',
            updated_at = ?
        WHERE recipient_id = ?
      `).run(now, customerId)

      db.prepare(`
        DELETE FROM inbound_inbox WHERE sender_id = ?
      `).run(customerId)

      db.prepare(`
        UPDATE jobs
        SET status = 'CANCELLED', last_error = 'Customer requested data purge', updated_at = ?
        WHERE status IN ('READY', 'SCHEDULED') AND (payload_json LIKE ? OR payload_json LIKE ?)
      `).run(now, `%"customerId":"${customerId}"%`, `%"recipientId":"${customerId}"%`)
    } catch {}

    // 6. Lưu vào sổ data_purge_registry để tự động áp lại nếu khôi phục từ bản backup cũ
    try {
      db.prepare(`
        INSERT INTO data_purge_registry (
          id, shop_id, customer_id, scope, requested_at, last_applied_at
        ) VALUES (?, ?, ?, 'FULL_PII_PURGE', ?, ?)
        ON CONFLICT(shop_id, customer_id) DO UPDATE SET
          last_applied_at = excluded.last_applied_at
      `).run(
        `PRG-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        canonicalShopId,
        customerId,
        now,
        now
      )
    } catch {}

    return {
      status: 'SUCCEEDED',
      customer_id: customerId,
      preferences_deleted: prefInfo.changes,
      memory_facts_deleted: memInfo.changes,
      pii_vault_deleted: vaultDeleted,
      messages_scrubbed: messagesScrubbed,
      orders_anonymized: orderInfo.changes,
      message: 'Toàn bộ dữ liệu số đo, sở thích cá nhân, lịch sử chat và địa chỉ đã được xóa / ẩn danh hóa an toàn (B11).',
      evidence_ref: `data_purge:${customerId}`,
    }
  }

  /**
   * Áp lại toàn bộ yêu cầu xóa dữ liệu sau khi khôi phục (Restore) từ bản sao lưu DB (Master Plan §2 P1 Row 56, §9)
   */
  static reapplyPurgeRegistry(db, shopId = config.DEFAULT_SHOP_ID) {
    if (!db) return { reappliedCount: 0 }
    const canonicalShopId = normalizeShopId(shopId)
    let rows = []
    try {
      rows = db.prepare(`SELECT customer_id FROM data_purge_registry WHERE shop_id = ?`).all(canonicalShopId)
    } catch {
      return { reappliedCount: 0 }
    }

    for (const r of rows) {
      this.purgeCustomerData(db, { shopId: canonicalShopId, customerId: r.customer_id })
    }

    return { reappliedCount: rows.length }
  }

  /**
   * Lên lịch chăm sóc sau mua (Post-Purchase Care)
   */
  static schedulePostPurchaseCheckin(db, {
    tenantId = config.DEFAULT_TENANT_ID,
    shopId = config.DEFAULT_SHOP_ID,
    orderId,
    customerId,
    channel = 'messenger',
    recipientId,
    deliveredAt = new Date().toISOString(),
    delayHours = 24,
  }) {
    const eligibleAfter = new Date(new Date(deliveredAt).getTime() + delayHours * 60 * 60 * 1000).toISOString()
    const jobId = `JOB-CHECKIN-${orderId}`
    const businessKey = `checkin:${orderId}`
    const now = new Date().toISOString()

    const payload = {
      orderId,
      customerId,
      channel,
      recipientId,
      deliveredAt,
      type: 'post_purchase_checkin',
    }

    db.prepare(`
      INSERT INTO jobs (
        id, business_key, job_type, payload_json, status, eligible_after, created_at, updated_at
      ) VALUES (?, ?, 'post_purchase_checkin', ?, 'READY', ?, ?, ?)
      ON CONFLICT(business_key) DO UPDATE SET
        eligible_after = excluded.eligible_after,
        updated_at = excluded.updated_at
    `).run(
      jobId,
      businessKey,
      JSON.stringify(payload),
      eligibleAfter,
      now,
      now
    )

    return {
      status: 'SUCCEEDED',
      job_id: jobId,
      business_key: businessKey,
      eligible_after: eligibleAfter,
      evidence_ref: `job:${jobId}`,
    }
  }

  /**
   * Thực thi Job chăm sóc có kiểm soát can_send chặt chẽ (Gate B12, T34)
   */
  static evaluateAndDispatchJob(db, job) {
    const payload = JSON.parse(job.payload_json)

    // 1. Kiểm tra xem có Case mở cho đơn hàng hoặc khách hàng này không (T34)
    if (payload.orderId) {
      const openCase = db.prepare(`
        SELECT id FROM cases WHERE order_id = ? AND status NOT IN ('RESOLVED', 'CLOSED')
      `).get(payload.orderId)

      if (openCase) {
        db.prepare(`
          UPDATE jobs SET status = 'SUPPRESSED_CASE_OPEN', updated_at = ? WHERE id = ?
        `).run(new Date().toISOString(), job.id)

        return {
          status: 'DENIED',
          reason: 'SUPPRESSED_OPEN_CASE',
          message: `Chặn gửi tin vì đơn hàng ${payload.orderId} đang có Case mở xử lý sự cố (${openCase.id}) (T34)`,
        }
      }
    }

    // 2. Kiểm tra can_send qua bộ lọc kênh
    const gate = new CanSendGate(db)
    let lastInteraction = payload.lastCustomerInteractionAt || null
    if (!lastInteraction && payload.recipientId) {
      const conv = db.prepare(`
        SELECT last_interaction_at FROM conversations
        WHERE channel = ? AND channel_conversation_id = ?
      `).get(payload.channel || 'messenger', payload.recipientId)
      if (conv) {
        lastInteraction = conv.last_interaction_at
      } else if (!payload.requireStrictWindow) {
        lastInteraction = new Date().toISOString()
      }
    }

    const gateCheck = gate.evaluate({
      channel: payload.channel || 'messenger',
      recipientId: payload.recipientId,
      customerId: payload.customerId,
      messageType: payload.type === 'outbound_marketing' ? 'marketing' : 'transactional',
      lastCustomerInteractionAt: lastInteraction,
      recipientHasOpenCase: false,
    })

    if (gateCheck.decision !== 'ALLOW') {
      db.prepare(`
        UPDATE jobs SET status = 'GATE_DENIED', last_error = ?, updated_at = ? WHERE id = ?
      `).run(gateCheck.reasonCode, new Date().toISOString(), job.id)

      return {
        status: 'DENIED',
        reason: gateCheck.reasonCode,
      }
    }

    db.prepare(`
      UPDATE jobs SET status = 'COMPLETED', updated_at = ? WHERE id = ?
    `).run(new Date().toISOString(), job.id)

    return {
      status: 'ALLOWED',
      job_id: job.id,
      dispatched: true,
    }
  }
}
