/**
 * QUANNGUYENS 8-ROLE AI AGENT ORGANIZATION (Master Plan §3, §7, §10)
 *
 * Tổ chức đội ngũ AI Agent chuyên môn hóa với hợp đồng Đầu vào -> Đầu ra rõ ràng:
 * 1. MayCoordinator (MayOrchestrator): Điều phối và giao tiếp duy nhất với khách.
 * 2. ProductSizeAgent: Tư vấn sản phẩm, size (tách số đo cơ thể vs thành phẩm) và chất liệu từ nhãn đã xác minh.
 * 3. CheckoutAdvisorAgent: Tư vấn chốt đơn, báo giá qua PricingService, tìm tối đa 2 phương án thay thế khi hết hàng.
 * 4. OrderReconcileAgent: Xử lý đơn, giữ/trừ tồn nguyên tử, đối soát thanh toán có chứng từ.
 * 5. PostPurchaseAgent: Hậu mãi, vận chuyển, đổi trả theo snapshot chính sách lúc mua.
 * 6. IndependentCriticAgent: Phản biện độc lập (`ALLOW` | `REVISE` | `BLOCK`) đối chiếu bằng chứng độc lập từ DB & Catalog.
 * 7. LearningAgent: Học tập từ thực tế hàng tuần theo số khách riêng biệt, ghi vào `knowledge_candidates` (không tự sửa giá/tài chính).
 * 8. IncidentOpsAgent: Điều hành sự cố, quét lời hứa quá hạn, case mồ côi và tin chờ đối soát.
 */

import crypto from 'node:crypto'
import { CATALOG, getProductBySkuOrSlug } from '../catalog/products.js'
import { InventoryService } from '../inventory/inventoryService.js'
import { PricingService } from '../pricing/pricingService.js'
import { CaseService } from '../cases/caseService.js'
import { config, normalizeShopId } from '../config/env.js'

/**
 * VAI TRÒ 2: TƯ VẤN SẢN PHẨM, SIZE VÀ CHẤT LIỆU (ProductSizeAgent)
 */
export class ProductSizeAgent {
  /**
   * Tư vấn size dựa trên chiều cao, cân nặng, số đo vòng hoặc số đo ngang thành phẩm
   */
  static consultSizeAndMaterial({ sku, weightKg = null, heightCm = null, fitPreference = 'relaxed', asks100Cotton = false }) {
    const product = getProductBySkuOrSlug(sku)
    if (!product) {
      return {
        found: false,
        confidence: 'low',
        message: 'Mình chưa xác định được mẫu pijama bạn đang xem. Hiện shop có 3 mẫu: FELIZ SET (Đỏ - 698k), GALAXIA SET (Caro Navy - 498k) và BLANCA SET (Trắng - 989k). Bạn đang quan tâm mẫu nào ạ?',
      }
    }

    // Kiểm tra câu hỏi thành phần "cotton 100% à?" theo đúng bảng phản biện Master Plan §3
    if (asks100Cotton) {
      const isBlend = /modal|tencel|blend/i.test(product.composition)
      return {
        found: true,
        sku: product.sku,
        composition: product.composition,
        isExact100Cotton: !isBlend,
        confidence: 'high',
        evidence_ref: `product_spec_${product.sku}@v1.0`,
        message: isBlend
          ? `Dạ mẫu ${product.name} không phải 100% cotton đơn thuần mà được dệt từ ${product.composition} (sợi tự nhiên kết hợp Cotton và Modal/Tencel) giúp bề mặt vải mềm rủ và thoáng khí hơn ạ. Bạn thích cảm giác vải mỏng nhẹ thoáng mát hay đầm tay ấm áp để mình tư vấn chi tiết hơn cho bạn nhé?`
          : `Dạ mình chưa xác nhận được tỷ lệ cotton 100% riêng biệt của lô này, trên thông số mẫu ghi nhận là ${product.composition}. Bạn thích vải mỏng nhẹ hay ưu tiên thấm mồ hôi để mình tìm mẫu có thông tin rõ hơn cho bạn nhé?`,
      }
    }

    const bodyChart = product.sizeChart?.bodyMeasurements || {}
    const garmentChart = product.sizeChart?.garmentMeasurements || {}
    const availableSizes = Object.keys(bodyChart).filter((k) => k !== 'description')

    let recommendedSizes = []
    if (weightKg) {
      for (const sz of availableSizes) {
        const rangeMatch = String(bodyChart[sz]?.weight || '').match(/(\d+)\s*[–-]\s*(\d+)/)
        if (rangeMatch) {
          const minW = parseInt(rangeMatch[1], 10)
          const maxW = parseInt(rangeMatch[2], 10)
          if (weightKg >= minW - 2 && weightKg <= maxW + 2) {
            recommendedSizes.push({
              size: sz,
              bodySpec: bodyChart[sz],
              garmentSpec: garmentChart[sz],
              isBorderline: weightKg >= maxW - 1 || weightKg <= minW + 1,
            })
          }
        }
      }
    }

    return {
      found: true,
      sku: product.sku,
      productName: product.name,
      composition: product.composition,
      recommendedSizes: recommendedSizes.slice(0, 2),
      bodyChart,
      garmentChart,
      evidence_ref: `product_spec_${product.sku}@v1.0`,
    }
  }
}

/**
 * VAI TRÒ 3: TƯ VẤN CHỐT ĐƠN & PHƯƠNG ÁN THAY THẾ (CheckoutAdvisorAgent)
 */
export class CheckoutAdvisorAgent {
  static buildQuoteAndAlternatives(db, {
    shopId = config.DEFAULT_SHOP_ID,
    sku,
    size = 'S',
    quantity = 1,
    paymentMethod = 'cod',
  }) {
    const canonicalShopId = normalizeShopId(shopId)
    const avail = InventoryService.checkAvailability(db, {
      sku,
      size,
      quantity,
      shopId: canonicalShopId,
    })

    const quote = PricingService.calculateQuote(db, {
      shopId: canonicalShopId,
      items: [{ sku, size, quantity }],
      paymentMethod,
    })

    return {
      available: avail.available,
      availableStock: avail.availableStock,
      alternatives: avail.alternatives || [],
      quote,
    }
  }
}

/**
 * VAI TRÒ 6: PHẢN BIỆN ĐỘC LẬP (IndependentCriticAgent - Master Plan §3)
 *
 * Nhận câu dự thảo, hành động dự kiến và tự truy xuất bằng chứng độc lập từ DB & Catalog.
 * Trả về quyết định: `ALLOW` | `REVISE` | `BLOCK` kèm lý do và câu thay thế an toàn.
 */
export class IndependentCriticAgent {
  static review(db, {
    draftOutput,
    rawUserText = '',
    channel = 'web',
    isPublicSurface = false,
    matchedProduct = null,
    activeQuote = null,
    executedActions = null,
  }) {
    const reasons = []
    let decision = 'ALLOW'
    let safeMessage = draftOutput?.customer_message || ''
    const userLower = String(rawUserText || '').toLowerCase()
    const msgLower = String(safeMessage || '').toLowerCase()

    // 1. Kiểm tra lộ PII trên bề mặt công khai (Threads, Comment FB, Comment IG - Master Plan §4, §6 Row 144)
    if (isPublicSurface || channel === 'threads') {
      const phoneInReply = safeMessage.match(/(?:(?:\+84|0)(?:3|5|7|8|9)\d{8})\b/)
      if (phoneInReply) {
        decision = 'REVISE'
        reasons.push('CRITIC_PUBLIC_PII_BLOCK: Không được lặp lại số điện thoại của khách trên bình luận/bài đăng công khai')
        safeMessage = 'Dạ QuanNguyenS đã ghi nhận thông tin bạn quan tâm. Để bảo mật số điện thoại và địa chỉ cá nhân, bạn vui lòng nhắn tin riêng (Inbox/DM) giúp shop để QNS hỗ trợ lên đơn an toàn cho bạn nhé ạ!'
      }
    }

    // 2. Tình huống 1 Master Plan §3: Khách hỏi "cotton 100% à?" nhưng dự thảo khẳng định 100% cotton từ cụm "sợi tự nhiên"
    if (/cotton\s*100%|100%\s*cotton/i.test(userLower) && /đúng.*100%\s*cotton|là\s*100%\s*cotton/i.test(msgLower)) {
      const prod = matchedProduct || CATALOG[0]
      if (!prod || /modal|tencel|blend/i.test(prod.composition)) {
        decision = 'REVISE'
        reasons.push('CRITIC_FABRIC_COMPOSITION_MISMATCH: Cotton pha Modal/Tencel khác với Cotton 100%, không được khẳng định bừa')
        safeMessage = prod
          ? `Dạ mẫu ${prod.name} được dệt từ ${prod.composition} (sợi tự nhiên kết hợp Cotton và Modal/Tencel) chứ không phải 100% cotton đơn chất ạ. Nhờ vậy vải có độ mềm rủ và thoáng mát dễ chịu. Bạn thích vải mỏng nhẹ hay ưu tiên thấm mồ hôi để mình tư vấn kỹ hơn cho bạn nhé?`
          : 'Dạ mình chưa xác nhận được tỷ lệ cotton 100% của đúng mẫu này. Bạn thích vải mỏng nhẹ hay ưu tiên thấm mồ hôi để mình tìm mẫu có thông tin rõ hơn cho bạn nhé?'
      }
    }

    // 3. Tình huống 2 Master Plan §3: Khách cần hàng gấp nhưng dự thảo bảo đảm 100% kịp mà chưa phân biệt dự kiến
    if (/chắc chắn\s*100%\s*kịp|bảo đảm\s*100%\s*giao kịp/i.test(msgLower)) {
      decision = 'REVISE'
      reasons.push('CRITIC_UNVERIFIED_ETA_GUARANTEE: Không được bảo đảm 100% thời hạn giao hàng của hãng vận chuyển')
      safeMessage = safeMessage.replace(/chắc chắn\s*100%\s*kịp|bảo đảm\s*100%\s*giao kịp/gi, 'dự kiến sẽ kịp theo tiến độ tiêu chuẩn')
    }

    // 4. Tình huống 3 Master Plan §3: Khách báo giao thiếu món nhưng dự thảo mời mua thêm hoặc thiếu mã case thật
    if (/giao thiếu|thiếu một món|thiếu quần|thiếu áo|nhận thiếu/i.test(userLower)) {
      if (/mua thêm|đặt thêm/i.test(msgLower)) {
        decision = 'REVISE'
        reasons.push('CRITIC_NO_UPSELL_ON_MISSING_ITEM: Chặn bán thêm khi khách đang khiếu nại giao thiếu món')
      }
      const realCaseId = executedActions?.createdCase?.case_id
      if (realCaseId && !safeMessage.includes(realCaseId)) {
        decision = 'REVISE'
        reasons.push('CRITIC_INJECT_REAL_CASE_ID: Gắn mã phiếu hỗ trợ thực tế đã tạo trong DB vào câu trả lời')
        safeMessage = `Dạ QuanNguyenS rất hiểu sự bất tiện của bạn khi nhận thiếu món trong bộ đồ. QuanNguyenS đã mở ngay phiếu hỗ trợ mã ${realCaseId} để đối chiếu phiếu đóng gói tại kho. Bạn gửi giúp shop ảnh các món đã nhận và tem kiện hàng qua tin nhắn riêng để shop xử lý bù hàng ngay cho bạn nhé ạ.`
      }
    }

    // 5. Kiểm tra chứng cứ thực thi Opt-out (Master Plan §1 Decision 3)
    if (draftOutput?.intent_codes?.includes('opt_out') && db) {
      const hasConsentRow = executedActions?.optOutRecord?.status === 'SUCCEEDED'
      if (!hasConsentRow) {
        reasons.push('CRITIC_MISSING_OPTOUT_DB_RECORD: Báo đã dừng tin nhưng chưa có bản ghi consent REVOKED')
      }
    }

    // 6. Chuẩn hóa số phần trăm viết bằng chữ kiểu đọc TTS ("95 phần trăm" -> "95%")
    if (/\d+\s*phần trăm/i.test(safeMessage)) {
      safeMessage = safeMessage.replace(/(\d+)\s*phần trăm/gi, '$1%')
      if (decision === 'ALLOW') decision = 'REVISE'
      reasons.push('CRITIC_NORMALIZE_PERCENT: Viết số phần trăm dạng 95%')
    }

    // 7. Chống "mù sản phẩm": khách xem mẫu chung nhưng dự thảo bỏ sót mẫu hoặc báo "đang hoàn thiện"/"ghi nhận chuyên viên"
    const namesSpecificProduct = /feliz|galaxia|blanca|màu đỏ|set đỏ|caro|navy|màu trắng|set trắng/i.test(userLower)
    const browseAsk = /mẫu nào|mẫu khác|còn mẫu|xem mẫu|mẫu đẹp|các mẫu|những mẫu|bộ sưu tập/i.test(userLower)
    if (browseAsk && !namesSpecificProduct) {
      const mentionsAll = /feliz/i.test(safeMessage) && /galaxia/i.test(safeMessage) && /blanca/i.test(safeMessage)
      const badPhrases = /đang (tập trung )?hoàn thiện|chuyên viên liên hệ|sắp ra mắt|chưa có mẫu/i.test(safeMessage)
      if (!mentionsAll || badPhrases) {
        decision = 'REVISE'
        reasons.push('CRITIC_BLIND_PRODUCT: Khách xem mẫu nhưng dự thảo thiếu mẫu hoặc báo sai tình trạng')
        safeMessage =
          'Dạ shop hiện có 3 set pijama ạ:\n\n1. FELIZ SET - màu Đỏ, cổ bẻ viền tương phản, mẫu mới ra mắt: 698.000đ\n2. GALAXIA SET - Caro Navy cổ V, bán chạy nhất: 498.000đ\n3. BLANCA SET - màu Trắng, phiên bản giới hạn, đặt trước 7-10 ngày: 989.000đ\n\nBạn xem ảnh từng mẫu tại https://quannguyens.com nhé. Bạn thích tông màu nào để mình tư vấn size vừa vặn nhất ạ?'
      }
    }

    // 8. Chống bắn nhầm câu từ chối (rào chắn 3) cho lời chào ngắn như "bạn ơi", "alo", "shop ơi"
    const shortGreeting = /^(bạn ơi|ban oi|alo|lô|shop ơi|shop oi|ad ơi|ad oi|chào shop|chào|hi|hello|hey|em ơi|chị ơi|anh ơi)[\s?.!,~]*$/i.test(
      String(rawUserText || '').trim()
    )
    if (shortGreeting && /em chỉ hỗ trợ giải đáp/i.test(safeMessage)) {
      decision = 'REVISE'
      reasons.push('CRITIC_GREETING_NOT_JAILBREAK: Lời chào ngắn không phải yêu cầu ngoài phạm vi')
      safeMessage =
        'Dạ QuanNguyenS xin chào bạn ạ! Bạn muốn xem mẫu pijama, chọn size theo chiều cao cân nặng hay kiểm tra đơn hàng, cứ nhắn mình nhé.'
    }

    return {
      decision,
      reasons,
      revisedMessage: safeMessage,
    }
  }
}

/**
 * VAI TRÒ 7: HỌC TẬP THỰC NGHIỆM & ĐÁNH GIÁ HÀNG TUẦN (LearningAgent - Master Plan §7)
 */
export class LearningAgent {
  /**
   * Ghi nhận một ứng viên tri thức mới từ hội thoại đã ẩn danh (không bao giờ tự sửa giá/tài chính)
   */
  static recordKnowledgeCandidate(db, {
    shopId = config.DEFAULT_SHOP_ID,
    category = 'faq_refinement',
    topic,
    sku = null,
    proposedChange,
    evidenceSummary = '',
    distinctCustomerCount = 1,
  }) {
    if (!db || !topic || !proposedChange) return null

    // Chặn tuyệt đối ứng viên tự ý thay đổi giá, chiết khấu hoặc quyền chi tiền (Master Plan §3, §7)
    if (/giảm giá|đổi giá|hoàn tiền tự động|chiết khấu/i.test(category)) {
      return {
        status: 'REJECTED_FINANCIAL_RULE',
        message: 'AI Learning Agent không có quyền tự đề xuất hoặc sửa đổi quy tắc tài chính/giá bán.',
      }
    }

    const canonicalShopId = normalizeShopId(shopId)
    const id = `KC-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
    const now = new Date().toISOString()

    db.prepare(`
      INSERT INTO knowledge_candidates (
        id, shop_id, category, topic, sku, proposed_change,
        evidence_summary, distinct_customer_count, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CANDIDATE', ?, ?)
    `).run(
      id,
      canonicalShopId,
      category,
      topic,
      sku,
      proposedChange,
      evidenceSummary,
      Math.max(1, distinctCustomerCount),
      now,
      now
    )

    return {
      status: 'SUCCEEDED',
      candidate_id: id,
      category,
      topic,
      sku,
      distinct_customer_count: distinctCustomerCount,
    }
  }

  /**
   * Tổng hợp báo cáo tự học hàng tuần từ dữ liệu ẩn danh
   */
  static runWeeklySynthesis(db, shopId = config.DEFAULT_SHOP_ID) {
    if (!db) return { candidates: [], criticBlocks: 0 }
    const canonicalShopId = normalizeShopId(shopId)

    const candidates = db.prepare(`
      SELECT * FROM knowledge_candidates
      WHERE shop_id = ?
      ORDER BY distinct_customer_count DESC, created_at DESC
      LIMIT 20
    `).all(canonicalShopId)

    const criticBlocksRow = db.prepare(`
      SELECT COUNT(*) as count FROM conversation_outcomes
      WHERE shop_id = ? AND critic_decision != 'ALLOW'
    `).get(canonicalShopId)

    return {
      shopId: canonicalShopId,
      totalCandidates: candidates.length,
      criticInterventions: criticBlocksRow?.count || 0,
      candidates,
    }
  }
}

/**
 * VAI TRÒ 8: ĐIỀU HÀNH SỰ CỐ & PHỤC HỒI (IncidentOpsAgent - Master Plan §3, §9)
 */
export class IncidentOpsAgent {
  static runHealthSweep(db, shopId = config.DEFAULT_SHOP_ID) {
    if (!db) return null
    const canonicalShopId = normalizeShopId(shopId)
    const now = new Date().toISOString()

    // 1. Tìm các lời hứa (promises) đã quá hạn chưa hoàn thành
    const overduePromises = db.prepare(`
      SELECT * FROM promises
      WHERE status = 'PENDING' AND due_at < ?
    `).all(now)

    // 2. Tìm các hồ sơ (cases) đang mở nhưng thiếu owner_role
    const orphanedCases = db.prepare(`
      SELECT * FROM cases
      WHERE status NOT IN ('RESOLVED', 'CLOSED') AND (owner_role IS NULL OR owner_role = '')
    `).all()

    for (const c of orphanedCases) {
      db.prepare(`
        UPDATE cases SET owner_role = 'cs_resolution_service', updated_at = ? WHERE id = ?
      `).run(now, c.id)
    }

    // 3. Tìm các tin outbox đang ở trạng thái chờ đối soát (AWAITING_RECONCILIATION)
    const ambiguousOutbox = db.prepare(`
      SELECT COUNT(*) as count FROM outbox WHERE status = 'AWAITING_RECONCILIATION'
    `).get()

    return {
      timestamp: now,
      shopId: canonicalShopId,
      overduePromisesCount: overduePromises.length,
      reassignedOrphanCasesCount: orphanedCases.length,
      ambiguousOutboxCount: ambiguousOutbox?.count || 0,
    }
  }
}
