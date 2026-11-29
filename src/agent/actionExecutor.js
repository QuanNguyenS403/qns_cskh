/**
 * AUTHORIZED ACTION EXECUTOR (Master Plan §1 Decision 3, §2 P0 Row 15 & 47, §3)
 *
 * Kết nối trực tiếp các quyết định của May (opt_out, OPEN_CASE, promise_proposals, memory_proposals, PII vault)
 * với cơ sở dữ liệu giao dịch TRƯỚC KHI gửi phản hồi cho khách hàng:
 * - Mọi thông báo "đã tắt quảng cáo" bắt buộc phải có bản ghi `REVOKED` trong bảng `consents` và hủy job chờ.
 * - Mọi thông báo "đã mở phiếu hỗ trợ" bắt buộc phải sinh bản ghi `cases` có dịch vụ chịu trách nhiệm (`owner_role`).
 * - Mọi lời hẹn thời gian cụ thể bắt buộc phải có bản ghi `promises` kèm `due_at`.
 * - Lưu tách thông tin cá nhân (SĐT, tên, địa chỉ) vào `customer_pii_vault`.
 */

import { config, normalizeShopId } from '../config/env.js'
import { LifecycleEngine } from '../lifecycle/lifecycleEngine.js'
import { CaseService } from '../cases/caseService.js'

export class ActionExecutor {
  /**
   * Thực thi các hành động nghiệp vụ đã được cấp quyền trong lượt hội thoại
   */
  static execute(db, {
    tenantId = config.DEFAULT_TENANT_ID,
    shopId = config.DEFAULT_SHOP_ID,
    channel = 'web',
    senderId = 'anonymous',
    rawText = '',
    intentCodes = [],
    nextStep = 'INFORM',
    actionProposals = [],
    promiseProposals = [],
    memoryProposals = [],
    handoff = { required: false, reason_code: null, priority: 'P2' },
    evidenceRefs = [],
    conversationState = {},
  }) {
    const canonicalShopId = normalizeShopId(shopId)
    const executed = {
      optOutRecord: null,
      createdCase: null,
      createdPromises: [],
      savedMemories: [],
      piiVaultSaved: false,
      addedEvidenceRefs: [],
    }

    if (!db) return executed

    // 1. Thực thi Opt-Out thật vào bảng consents & hủy lịch gửi (Master Plan §1 Decision 3)
    if (intentCodes.includes('opt_out')) {
      try {
        const optOutRes = LifecycleEngine.handleOptOut(db, {
          tenantId,
          shopId: canonicalShopId,
          customerId: senderId,
          channel,
          scope: 'marketing',
        })
        executed.optOutRecord = optOutRes
        if (optOutRes.consent_id) {
          executed.addedEvidenceRefs.push(`consent:${optOutRes.consent_id}`)
        }
        if (optOutRes.evidence_ref) {
          executed.addedEvidenceRefs.push(optOutRes.evidence_ref)
        }
      } catch (err) {
        console.warn('⚠️ [ACTION EXECUTOR OPT-OUT ERROR]:', err.message)
      }
    }

    // 2. Mở hồ sơ hỗ trợ (Case) thật trong DB khi nextStep === 'OPEN_CASE' hoặc handoff.required === true (Master Plan §2 P0 Row 47)
    if (nextStep === 'OPEN_CASE' || handoff?.required) {
      try {
        let issueType = 'GENERAL_ESCALATION'
        if (intentCodes.includes('missing_item_complaint')) issueType = 'WRONG_ITEM'
        else if (intentCodes.includes('defective_complaint')) issueType = 'DEFECTIVE_PRODUCT'
        else if (intentCodes.includes('delivery_dispute')) issueType = 'DELIVERY_DISPUTE'
        else if (intentCodes.includes('complaint_threat') || intentCodes.includes('complaint_escalation')) issueType = 'CUSTOMER_COMPLAINT'

        const caseRes = CaseService.createCase(db, {
          tenantId,
          shopId: canonicalShopId,
          orderId: conversationState.activeOrderId || null,
          customerId: senderId,
          issueType,
          summary: `[${channel}] ${handoff?.reason_code || nextStep}: ${String(rawText || '').slice(0, 160)}`,
          priority: handoff?.priority || 'P2',
          ownerRole: 'cs_resolution_service',
          ownerId: 'service_incident_controller',
        })
        executed.createdCase = caseRes
        if (caseRes.evidence_ref) {
          executed.addedEvidenceRefs.push(caseRes.evidence_ref)
        }
      } catch (err) {
        console.warn('⚠️ [ACTION EXECUTOR CREATE CASE ERROR]:', err.message)
      }
    }

    // 3. Ghi nhận mọi lời hứa cập nhật (Promises) vào bảng promises (Master Plan §2 P0 Row 47, Gate B13)
    if (Array.isArray(promiseProposals) && promiseProposals.length > 0) {
      for (const p of promiseProposals) {
        try {
          const promRes = CaseService.createPromise(db, {
            tenantId,
            shopId: canonicalShopId,
            caseId: executed.createdCase?.case_id || null,
            orderId: conversationState.activeOrderId || null,
            customerId: senderId,
            promiseText: p.text || 'Cập nhật tiến độ xử lý cho khách hàng',
            dueAt: p.due_at || new Date(Date.now() + 15 * 60 * 1000).toISOString(),
            ownerRole: p.owner || 'cs_resolution_service',
          })
          executed.createdPromises.push(promRes)
          if (promRes.evidence_ref) {
            executed.addedEvidenceRefs.push(promRes.evidence_ref)
          }
        } catch (err) {
          console.warn('⚠️ [ACTION EXECUTOR PROMISE ERROR]:', err.message)
        }
      }
    }

    // 4. Lưu thông tin PII vào kho tách biệt customer_pii_vault (Master Plan §2 P1 Row 56, §5)
    const phoneMatch = String(rawText || '').match(/(?:(?:\+84|0)(?:3|5|7|8|9)\d{8})\b/)
    if (phoneMatch && !conversationState.isPublicSurface) {
      try {
        const cleanPhone = phoneMatch[0].replace(/^\+84/, '0')
        const now = new Date().toISOString()
        db.prepare(`
          INSERT INTO customer_pii_vault (
            customer_id, shop_id, full_name, phone_normalized, shipping_address, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(customer_id) DO UPDATE SET
            phone_normalized = excluded.phone_normalized,
            full_name = COALESCE(excluded.full_name, customer_pii_vault.full_name),
            updated_at = excluded.updated_at
        `).run(
          senderId,
          canonicalShopId,
          conversationState.customerName || null,
          cleanPhone,
          conversationState.shippingAddress || null,
          now
        )
        executed.piiVaultSaved = true
      } catch {}
    }

    return executed
  }
}
