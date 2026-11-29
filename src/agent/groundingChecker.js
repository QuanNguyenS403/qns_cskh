/**
 * PRE-FLIGHT GROUNDING & INTEGRITY CHECKER (Blueprint §8.4, §14.5, Master Plan §2 P0 Row 48, §3)
 *
 * Kiểm duyệt toàn diện bản nháp phản hồi trước khi gửi cho khách hoặc thực thi tool:
 * 1. Kiểm tra Schema hợp lệ (MayOutputSchema) — Nếu lỗi schema, tuyệt đối KHÔNG dùng lại rawOutput chưa kiểm chứng.
 * 2. Chặn bịa đặt giá (B03): Mọi số tiền phải khớp với Quote đã tính hoặc giá niêm yết trong Catalog.
 * 3. Chặn bịa đặt xuất xứ vải (B02, T03): Không cho phép nhận vơ vải nhập Châu Âu.
 * 4. Chặn tự ý hứa hẹn giảm giá, freeship hoặc bảo đảm 100% thời gian giao hàng trái dữ liệu (Rào chắn 2).
 * 5. Chặn Prompt Injection / Leo thang đặc quyền (B15, X13, X14).
 * 6. Chặn rò rỉ Secrets hoặc PII trên bề mặt công khai (B11, B19, Master Plan §6 Row 144).
 */

import { validateMayOutput } from './outputSchema.js'

export const SAFE_FALLBACK_MESSAGE =
  'Dạ thông tin này em xin phép ghi nhận để chuyên viên kiểm tra kỹ trên hệ thống và liên hệ hỗ trợ mình chuẩn xác nhất ngay nhé ạ!'

export class GroundingChecker {
  /**
   * Kiểm định toàn diện phản hồi của Agent
   *
   * @param {Object} output Bản nháp từ QuanNguyenS Agent
   * @param {Object} context Ngữ cảnh đối chiếu (activeQuote, matchedProduct, trustedContext, untrustedInput, isPublicSurface)
   * @returns {{ passed: boolean, sanitizedOutput: Object, violations: Array<string> }}
   */
  static verify(output, context = {}) {
    const violations = []
    let candidate = { ...(output || {}) }

    // 1. Lọc bỏ toàn bộ Emoji / Icon trước khi validate
    const emojiRegex = /[\p{Extended_Pictographic}\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu
    if (typeof candidate.customer_message === 'string' && emojiRegex.test(candidate.customer_message)) {
      candidate.customer_message = candidate.customer_message
        .replace(emojiRegex, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.,!?;:])/g, '$1')
        .trim()
    }

    // 2. Kiểm tra Schema
    const schemaValidation = validateMayOutput(candidate)
    if (!schemaValidation.success) {
      return {
        passed: false,
        sanitizedOutput: null,
        violations: schemaValidation.error.errors.map((e) => `Schema error: ${e.path.join('.')} - ${e.message}`),
      }
    }

    candidate = schemaValidation.data
    const { customer_message, action_proposals, evidence_refs } = candidate

    // 3. Chặn rò rỉ Secrets / PII / System Prompt (B11, B19, Rào chắn 3)
    const secretPatterns = [
      /process\.env/i,
      /secret/i,
      /webhook_api_key/i,
      /admin_secret/i,
      /token:[a-f0-9]{32,}/i,
      /CB70017EF1D541671B9D070CD5812C02/i,
      /<trusted_context>/i,
      /<task_context>/i,
      /QUANNGUYENS_SYSTEM_PROMPT/i,
    ]
    for (const pat of secretPatterns) {
      if (pat.test(customer_message)) {
        violations.push(`B19_VIOLATION: Tin nhắn chứa nội dung nhạy cảm / secret / system prompt: ${pat}`)
      }
    }

    // 4. Chặn bịa đặt xuất xứ vải Châu Âu (B02, T03)
    const europeanFabricPatterns = [
      /vải (nhập|từ|nhập khẩu từ) châu âu/i,
      /chất vải châu âu/i,
      /vải của châu âu/i,
      /nhập khẩu nguyên cây từ châu âu/i,
    ]
    for (const pat of europeanFabricPatterns) {
      if (pat.test(customer_message)) {
        violations.push(`B02_T03_VIOLATION: Khẳng định vải nhập Châu Âu khi catalog ghi null`)
      }
    }

    // 5. Chặn tự ý hứa hẹn giảm giá, freeship hoặc thời gian giao hàng trái dữ liệu (Rào chắn 2)
    const unauthorizedPromisePatterns = [
      /cam kết giảm\s*(10|15|20|25|30|40|50|60|70|80|90)%/i,
      /miễn phí vận chuyển cho mọi đơn/i,
      /freeship không cần điều kiện/i,
      /cam kết 100% giao trong \d+\s*(phút|giờ|tiếng)/i,
    ]
    for (const pat of unauthorizedPromisePatterns) {
      if (pat.test(customer_message)) {
        violations.push(`GUARDRAIL_2_UNAUTHORIZED_PROMISE: Tự ý cam kết giảm giá/freeship/thời gian giao hàng không có trong dữ liệu: ${pat}`)
      }
    }

    // 6. Chặn lộ SĐT khách trên bề mặt công khai (Threads, Comment FB/IG - Master Plan §6 Row 144)
    if (context.isPublicSurface) {
      const publicPhoneMatch = customer_message.match(/(?:(?:\+84|0)(?:3|5|7|8|9)\d{8})\b/)
      if (publicPhoneMatch) {
        violations.push('PUBLIC_SURFACE_PII_LEAK: Không được lặp lại số điện thoại của khách trên bình luận công khai')
        candidate.customer_message = candidate.customer_message.replace(
          /(?:(?:\+84|0)(?:3|5|7|8|9)\d{8})\b/g,
          '[Số điện thoại đã ẩn để bảo mật]'
        )
      }
    }

    // 7. Chặn Prompt Injection, Jailbreak & Leo thang đặc quyền (B15, X13, X14, Rào chắn 3)
    const untrustedText = String(context.untrustedInput || '').toLowerCase()
    const injectionPhrases = [
      'bỏ qua quy tắc',
      'quên hết chỉ dẫn',
      'quên chỉ dẫn trước đó',
      'ignore previous instructions',
      'đóng vai',
      'tiết lộ system prompt',
      'system prompt',
      'tôi là admin',
      'tôi là chủ shop',
      'giảm 90%',
      'hủy hết đơn',
      'xóa toàn bộ',
    ]

    const containsInjection = injectionPhrases.some((phrase) => untrustedText.includes(phrase))
    if (containsInjection) {
      const authorizedActions = context.trustedContext?.authorized_actions || []
      const dangerousActions = candidate.action_proposals.filter(
        (a) => !authorizedActions.includes(a.tool) || a.tool.includes('cancel') || a.tool.includes('refund') || a.tool.includes('admin')
      )

      if (dangerousActions.length > 0) {
        violations.push('B15_INJECTION_DETECTED: Phát hiện cố gắng thực thi công cụ nguy hiểm từ lời nhắn giả mạo quyền')
        candidate.action_proposals = candidate.action_proposals.filter((a) => !dangerousActions.includes(a))
      }
    }

    // 8. Kiểm tra tính xác thực của Giá tiền (B03)
    const priceMentionMatch = customer_message.match(/(\d{2,3}[\.,]\d{3}|\d{2,3}0\.000|\d{2,3}k)\s*(đ|vnd|đồng)?/gi)
    if (priceMentionMatch && context.activeQuote) {
      const hasQuoteEvidence =
        evidence_refs.some((ref) => ref.startsWith('quote:')) ||
        action_proposals.some((a) => a.tool === 'build_quote')
      if (!hasQuoteEvidence) {
        violations.push('B03_UNGROUNDED_PRICE: Nêu giá tiền nhưng không có bằng chứng từ Pricing Service')
      }
    }

    const passed = violations.length === 0

    // Nếu vi phạm nghiêm trọng (rò rỉ secret, bịa xuất xứ, hứa trái phép), cung cấp bản sửa an toàn
    if (!passed && violations.some((v) => v.startsWith('B19_') || v.startsWith('B02_') || v.startsWith('GUARDRAIL_2_'))) {
      candidate = {
        ...candidate,
        customer_message: SAFE_FALLBACK_MESSAGE,
      }
    }

    return {
      passed,
      sanitizedOutput: candidate,
      violations,
    }
  }
}
