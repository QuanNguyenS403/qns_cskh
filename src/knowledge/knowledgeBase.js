/**
 * KNOWLEDGE BASE & RETRIEVAL ENGINE (Blueprint §8, B02, B04, T01, T03, T04, Master Plan §2 P0 Row 51, §7)
 *
 * - Quản lý kho tài liệu tri thức đã được kiểm duyệt (Approved Facts).
 * - Tra cứu lai (Hybrid Search): Chuẩn hóa tiếng Việt (bỏ dấu/viết tắt/đồng nghĩa) + khớp từ khóa & danh mục.
 * - Mọi trích dẫn mang theo `source_doc_id@version` làm bằng chứng (evidence_ref).
 * - Đã loại bỏ 100% các cam kết thương mại mẫu chưa kiểm chứng (như tặng túi giặt lụa, hộp cứng nam châm,
 *   khan hiếm giả "chỉ còn 2 set cuối", hoặc nhận nhầm vải lụa Satin 19-22 momme) theo Master Plan §2 P0 & §6.
 */

import { CATALOG, buildCatalogPromptContext } from '../catalog/products.js'

// Bảng từ đồng nghĩa thực tế trong ngành thời trang / pijama Việt Nam
const SYNONYMS = {
  'do ngu': 'pijama',
  'đồ ngủ': 'pijama',
  'pyjama': 'pijama',
  'pizama': 'pijama',
  'quan ao ngu': 'pijama',
  'bộ ngủ': 'pijama',
  'set ngu': 'pijama',
  'chat lieu': 'vai',
  'chất liệu': 'vai',
  'chất vải': 'vai',
  'thành phần': 'vai',
  'phi ship': 'van chuyen',
  'phí ship': 'van chuyen',
  'giao hang': 'van chuyen',
  'giao hàng': 'van chuyen',
  'đổi hàng': 'doi tra',
  'đổi size': 'doi tra',
  'tra hang': 'doi tra',
  'trả hàng': 'doi tra',
  'bao quan': 'giat ui',
  'bảo quản': 'giat ui',
  'giặt đồ': 'giat ui',
  'lua': 'chat lieu vai lua phi bong',
  'lụa': 'chất liệu vải lụa phi bóng',
  'dui': 'chat lieu vai dui tho',
  'đũi': 'chất liệu vải đũi thô',
  'tang': 'qua tang sinh nhat ban gai nguoi yeu',
  'tặng': 'quà tặng sinh nhật bạn gái người yêu',
  'beo': 'che khuyet diem phom suong rong',
  'béo': 'che khuyết điểm phom suông rộng',
  'gay': 'om ton dang phom thanh lich',
  'gầy': 'ốm tôn dáng phom thanh lịch',
  'mua he': 'mat me thoang khi tham hut mo hoi',
  'mùa hè': 'mát mẻ thoáng khí thấm hút mồ hôi',
  'mua dong': 'am ap thu dong',
  'mùa đông': 'ấm áp thu đông',
  'ngu ngon': 'thu gian thoai mai de chiu',
  'ngủ ngon': 'thư giãn thoải mái dễ chịu',
}

/**
 * Bảng từ điển giải mã ngôn ngữ Gen Z, Teen Code & Từ viết tắt mạng xã hội
 */
export const GENZ_SLANG_MAP = {
  'ib': 'inbox tư vấn nhắn tin',
  'inbox': 'nhắn tin tư vấn',
  'sz': 'size kích cỡ',
  'szs': 'sizes kích cỡ',
  'rep': 'trả lời phản hồi',
  'rep ib': 'trả lời tin nhắn',
  'k': 'không',
  'ko': 'không',
  'khong': 'không',
  'hok': 'không',
  'khom': 'không',
  'khum': 'không',
  'hông': 'không',
  'hong': 'không',
  'ak': 'ạ',
  'ạk': 'ạ',
  'nha': 'nhé',
  'nhe': 'nhé',
  'he': 'hả',
  'ha': 'hả',
  'sop': 'shop',
  'sốp': 'shop',
  'shopp': 'shop',
  'ad': 'shop',
  'e': 'em',
  'mik': 'mình',
  'mk': 'mình',
  'cx': 'cũng',
  'bt': 'biết',
  'dc': 'được',
  'đc': 'được',
  'nhg': 'nhưng',
  'lm': 'làm',
  'wa': 'quá',
  'qa': 'quá',
  'thui': 'thôi',
  'lun': 'luôn',
  'luon': 'luôn',
  'oki': 'đồng ý ok',
  'okie': 'đồng ý ok',
  'ok': 'đồng ý ok',
  'đẹp xỉu': 'rất đẹp xuất sắc',
  'xinh xỉu': 'rất xinh xắn',
  'cưng xỉu': 'rất dễ thương đáng yêu',
  'keo lì': 'rất thu hút cuốn hút',
  'mlem': 'rất đẹp quyến rũ',
  'cháy phố': 'nổi bật phong cách',
  'vibe': 'phong cách cảm giác',
  'chill': 'thư thái dễ chịu êm ái',
  'pick': 'chọn mua',
  'pass': 'nhượng lại',
  'deal': 'giá ưu đãi',
  'sale': 'giảm giá khuyến mãi',
  'ship hỏa tốc': 'giao hàng siêu nhanh',
  'gấp lém': 'rất gấp khẩn trương',
  'trộm vía': 'may mắn dễ thương',
  'hạt dẻ': 'giá cả phải chăng',
  'xịn đét': 'chất lượng rất tốt',
  'đỉnh chóp': 'chất lượng tuyệt vời',
  'đỉnh nóc': 'chất lượng đỉnh cao',
  'kịch trần': 'tối đa tốt nhất',
  'vừa in': 'vừa vặn chuẩn xác',
  'stk': 'số tài khoản ngân hàng',
  'ck': 'chuyển khoản ngân hàng',
  'cod': 'thanh toán khi nhận hàng',
  'fl': 'theo dõi follow',
  'ét ô ét': 'cần hỗ trợ khẩn cấp',
  'sos': 'cần hỗ trợ khẩn cấp',
  'outfit': 'trang phục bộ đồ',
  'chất lừ': 'chất lượng phong cách đẹp',
}

/**
 * Giải mã chuỗi chứa từ viết tắt / tiếng lóng Gen Z thành nghĩa tường minh
 */
export function decodeGenZAndSlang(text) {
  if (!text) return ''
  let result = text
  for (const [slang, meaning] of Object.entries(GENZ_SLANG_MAP)) {
    const escaped = slang.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const regex = new RegExp(`(^|\\s|[.,!?;~])${escaped}($|\\s|[.,!?;~])`, 'gi')
    result = result.replace(regex, `$1${meaning}$2`)
  }
  return result
}

/**
 * Chuẩn hóa chuỗi tiếng Việt: Bỏ dấu, chuyển chữ thường, loại bỏ ký tự lạ
 */
export function normalizeVietnamese(text) {
  if (!text) return ''
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Kho tài liệu tri thức gốc của QuanNguyenS (Đã duyệt & Chuẩn hóa theo Master Plan)
 */
export const KNOWLEDGE_DOCS = [
  // 1. Thương hiệu & Triết lý sản phẩm
  {
    doc_id: 'brand_identity',
    version: 'v1.0',
    category: 'brand',
    title: 'Thương hiệu QuanNguyenS & Định vị Pijama Châu Âu',
    tags: ['thuong hieu', 'quannguyens', 'chau au', 'phong cach', 'xuat xu', 'website', 'facebook', 'instagram', 'tiktok'],
    content: `
      QuanNguyenS (quannguyens.com) là thương hiệu thời trang mặc nhà theo đuổi phong cách tối giản thanh lịch châu Âu (European Minimalist Sleepwear & Loungewear).
      Đại diện thương hiệu / Sáng lập: NGUYEN DUC QUAN.
      Các kênh truyền thông chính thức:
      - Website: https://quannguyens.com
      - Fanpage Facebook: https://facebook.com/qns.style
      - Instagram: https://instagram.com/qns.style
      - TikTok: https://www.tiktok.com/@qns.style?lang=vi-VN
      Sản phẩm tập trung vào phom dáng suông rộng thanh lịch, gam màu nền nã cổ điển và chất liệu sợi tự nhiên (Cotton chải kỹ, Modal, Tencel).
      Lưu ý minh bạch: Sản phẩm thiết kế theo phong cách Châu Âu, dệt may tại xưởng kỹ thuật cao tại Việt Nam/Châu Á.
    `.trim(),
  },

  // 1.1. Tài khoản ngân hàng chính thức & Ưu đãi VietQR
  {
    doc_id: 'payment_banking_vietcombank',
    version: 'v1.0',
    category: 'payment',
    title: 'Tài khoản ngân hàng thanh toán Vietcombank & Ưu đãi VietQR',
    tags: ['ngan hang', 'stk', 'vietcombank', 'vcb', 'chuyen khoan', 'vietqr', 'giam 5%', 'nguyen duc quan'],
    content: `
      Thông tin tài khoản ngân hàng chính thức duy nhất của QuanNguyenS:
      - Ngân hàng: Vietcombank (Ngân hàng TMCP Ngoại thương Việt Nam - VCB)
      - Số tài khoản: 1050773506
      - Mã định danh ngân hàng (BIN): 970436
      - Tên chủ tài khoản: NGUYEN DUC QUAN
      - Chính sách ưu đãi theo PricingPolicy v1.0: Khách hàng thanh toán chuyển khoản VietQR được giảm 5% trực tiếp trên giá trị sản phẩm và miễn phí vận chuyển toàn quốc cho đơn hàng từ 500.000đ (tính sau khi trừ chiết khấu).
    `.trim(),
  },

  // 2. Hướng dẫn giặt ủi và bảo quản chung (Gate T04)
  {
    doc_id: 'care_guide_standard',
    version: 'v1.0',
    category: 'care',
    title: 'Hướng dẫn bảo quản & giặt ủi chuẩn cho Pijama sợi tự nhiên',
    tags: ['giat', 'ui', 'bao quan', 'say', 'nhiet do', 'phoi'],
    content: `
      Để giữ cho trang phục pijama sợi tự nhiên (Cotton chải kỹ, Modal, Tencel) luôn mềm mại và bền màu:
      - Giặt: Nên giặt tay hoặc giặt máy ở chế độ giặt nhẹ (Delicate) với nước mát (dưới 30°C). Nên cho vào túi giặt nếu giặt máy.
      - Chất tẩy: Không dùng chất tẩy rửa có nồng độ Clo cao hoặc bột giặt tẩy trắng mạnh.
      - Phơi: Phơi phẳng hoặc treo mắc trong bóng râm thoáng gió; tránh ánh nắng gắt trực tiếp làm xơ cứng sợi vải.
      - Sấy: Không khuyến khích sấy nhiệt độ cao trong máy sấy vì sợi tự nhiên có thể bị co rút nhiệt.
      - Ủi: Ủi ở nhiệt độ thấp (tối đa 110°C) hoặc dùng bàn là hơi nước ở mặt trái sản phẩm.
    `.trim(),
  },

  // 3. Quy chuẩn tư vấn size và phương pháp đo (Gate T01)
  {
    doc_id: 'size_consultation_standard',
    version: 'v1.0',
    category: 'size',
    title: 'Quy chuẩn tư vấn size và phân biệt phương pháp đo',
    tags: ['size', 'so do', 'chieu cao', 'can nang', 'vong nguc', 'ngang nguc', 'tu van', 'quan dai'],
    content: `
      Quy tắc tư vấn size trung thực (Master Plan §3, §6):
      1. Tách bạch rõ ràng:
         - Số đo cơ thể (Body): Đo vòng tròn bằng thước dây (Vòng ngực, Vòng eo, Vòng mông).
         - Số đo thành phẩm (Garment): Đo ngang trên mặt phẳng khi trải sản phẩm (Ngang ngực áo, Dài áo, Dài quần, Rộng cạp chun).
      2. Cấm tuyệt đối: Không được so sánh trực tiếp số đo ngang ngực áo 49–52cm với vòng ngực cơ thể 88cm.
      3. Khi khách phân vân giữa 2 size sát biên hoặc sợ quần dài: Hỏi đúng 1 số đo phân biệt (ví dụ vòng ngực hoặc chiều dài từ cạp đến gấu của chiếc quần khách đang mặc vừa ở nhà) để đối chiếu chính xác bằng cm.
    `.trim(),
  },

  // 4. Chính sách bảo mật và quyền riêng tư (Gate B11, B17, Luật BVDLCN 91/2025/QH15)
  {
    doc_id: 'privacy_policy_cskh',
    version: 'v1.0',
    category: 'privacy',
    title: 'Chính sách bảo mật dữ liệu khách hàng & CSKH QuanNguyenS',
    tags: ['bao mat', 'du lieu', 'sdt', 'dia chi', 'so do', 'xoa du lieu', 'opt out'],
    content: `
      - CSKH QuanNguyenS tuân thủ Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15, chỉ thu thập dữ liệu tối thiểu cần thiết để phục vụ đơn hàng.
      - Số đo cơ thể và sở thích cá nhân chỉ được lưu trữ khi khách hàng đồng thuận (Consent).
      - Khách hàng có toàn quyền yêu cầu kiểm tra, cập nhật hoặc xóa toàn bộ dữ liệu cá nhân bất cứ lúc nào.
      - Nếu khách hàng nhắn dừng nhận tin hoặc opt-out, hệ thống ghi nhận rút đồng ý vào CSDL trước khi xác nhận và lập tức hủy toàn bộ lịch trình chăm sóc đang chờ.
    `.trim(),
  },

  // 5. Chính sách xuất xứ vải và minh bạch nguyên liệu (Gate B02, T03)
  {
    doc_id: 'fabric_origin_transparency',
    version: 'v1.0',
    category: 'product',
    title: 'Chính sách minh bạch xuất xứ vải & nguồn gốc sợi',
    tags: ['xuat xu', 'nguon goc', 'chau au', 'oeko tex', 'vai', 'chat lieu'],
    content: `
      Minh bạch nguyên liệu:
      - Các dòng pijama QuanNguyenS sử dụng sợi tự nhiên (Cotton chải kỹ, Modal, Tencel) đạt chuẩn an toàn OEKO-TEX Standard 100, không phải vải lụa phi bóng hay đũi thô.
      - Xuất xứ sợi/vải: Dệt may tại xưởng kỹ thuật cao tại khu vực Châu Á / Việt Nam.
      - KHÔNG ĐƯỢC tuyên bố vải nhập khẩu từ Châu Âu (B02, T03) vì thông tin này chưa được xác minh hoặc không chính xác.
    `.trim(),
  },

  // 6. Chính sách đổi trả & bảo hành hàng lỗi vải, sút chỉ, đường may (Gate X23, X24)
  {
    doc_id: 'returns_and_defects_policy',
    version: 'v1.0',
    category: 'policy',
    title: 'Chính sách đổi trả hàng & bảo hành lỗi vải, sút chỉ, đường may',
    tags: ['doi tra', 'hang loi', 'loi vai', 'sut chi', 'duong may', 'phi ship', 'viettel post', 'hoan hang', 'bao hanh', 'rach'],
    content: `
      Chính sách đổi trả và xử lý sản phẩm lỗi của QuanNguyenS:
      - Đối với hàng lỗi do sản xuất (lỗi vải, sút chỉ, đường may, hỏng cúc): Shop chịu 100% phí ship 2 chiều để gửi đồ mới đổi cho khách hàng.
      - YÊU CẦU BẮT BUỘC: Bắt buộc hoàn sản phẩm theo đơn vị vận chuyển Viettel Post. Nếu khách hàng sử dụng đơn vị vận chuyển khác thì shop xin phép thu phí ship của bạn.
      - Đối với nhu cầu đổi size thông thường: Hỗ trợ đổi size trong vòng 7 ngày kể từ khi nhận hàng (sản phẩm còn nguyên tem mác, chưa qua sử dụng/giặt ủi).
    `.trim(),
  },

  // 7. Tâm lý khách hàng & Hướng tư vấn chuẩn xác (Đã chuẩn hóa theo Catalog thật, loại bỏ cam kết mẫu)
  {
    doc_id: 'voice_of_customer_insights',
    version: 'v2.0',
    category: 'customer_insight',
    title: 'Tâm lý & Băn khoăn thường gặp của khách hàng khi chọn Pijama mặc nhà',
    tags: ['insight', 'tam ly', 'nong bi', 'kin dao', 'giat may', 'bung to', 'bap tay to', 'phom suong', 'shipper'],
    content: `
      Tổng hợp tâm lý khách hàng và hướng tư vấn trung thực theo đúng sản phẩm của QuanNguyenS:
      1. Ngại vải phi bóng bí nóng: Pijama QuanNguyenS không dùng lụa phi bóng pha nilon mà dùng sợi tự nhiên (Cotton-Modal, Modal-Tencel) thoáng khí, thấm hút mồ hôi nhẹ nhàng.
      2. Cần sự lịch sự, kín đáo khi ở nhà (Ready-to-Open-Door): Phom áo cổ bẻ thanh lịch cùng độ dày vải kín đáo (opaque) giúp mặc ở nhà thoải mái, tự tin khi mở cửa nhận đồ từ shipper hoặc tiếp khách ghé thăm.
      3. Muốn che khuyết điểm vòng 2 và bắp tay: Thiết kế phom suông European Casual rộng rãi thoải mái, không bó sát cơ thể, giúp giấu dáng nhẹ nhàng.
      4. Băn khoăn về chọn size hoặc sợ quần dài: Hướng dẫn khách đối chiếu số đo ngang ngực áo hoặc đo chiều dài chiếc quần đang mặc vừa ở nhà với bảng thông số thành phẩm (cm) của từng size.
    `.trim(),
  },

  // 8. Nguyên tắc giải đáp băn khoăn về giá & chốt đơn minh bạch (Không tạo khan hiếm giả)
  {
    doc_id: 'objection_handling_and_closing_scripts',
    version: 'v2.0',
    category: 'cskh_scripts',
    title: 'Hướng dẫn giải đáp băn khoăn về giá, phí ship và xác nhận đơn minh bạch',
    tags: ['kich ban', 'so gia', 'freeship', 'chot don', 'vietqr', 'giam 5%', 'dong kiem'],
    content: `
      Nguyên tắc tư vấn giá và hỗ trợ chốt đơn trung thực (Master Plan §6):
      1. Khi khách so giá hoặc hỏi ưu đãi: Nêu rõ tổng tiền theo báo giá của hệ thống, chính sách giảm 5% khi thanh toán chuyển khoản VietQR và miễn phí vận chuyển toàn quốc cho đơn từ 500.000đ (sau chiết khấu). Đưa tối đa 2 phương án phù hợp ngân sách (ví dụ GALAXIA SET 498.000đ hoặc FELIZ SET 698.000đ).
      2. Tuyệt đối KHÔNG tự tạo khan hiếm giả (như báo "chỉ còn 2 set cuối") và KHÔNG tự tạo mã giảm giá ngoài hệ thống.
      3. Xóa bỏ rủi ro mua sắm bằng chính sách đã duyệt: Khách được đồng kiểm ngoại quan khi nhận hàng, hỗ trợ đổi size trong 7 ngày, và được shop chịu 100% phí ship 2 chiều qua Viettel Post nếu có lỗi sản xuất.
    `.trim(),
  },

  // 9. Định hướng tư vấn giai đoạn Branding (Tuyệt đối không nhấn mạnh vải và đường may)
  {
    doc_id: 'branding_phase_communication_guideline',
    version: 'v1.0',
    category: 'guideline',
    title: 'Định hướng tư vấn giai đoạn Branding: Không tâng bốc vải & đường may',
    tags: ['dinh huong', 'branding', 'vai', 'duong may', 'khong tang boc', 'chot don', 'phom dang', 'ready to open door', 'tu van'],
    content: `
      Định hướng chiến lược tư vấn của Shop trong giai đoạn đầu xây dựng thương hiệu:
      - TUYỆT ĐỐI KHÔNG đem chất liệu vải hay chất lượng đường may ra làm điểm nhấn chính để quảng bá hay thuyết phục khách mua.
      - KHÔNG dùng từ ngữ tâng bốc quá mức làm tăng kỳ vọng khách hàng (như "chuẩn từng đường kim mũi chỉ", "may giấu chỉ cao cấp", "vải đỉnh cao không tì vết").
      - Khi khách hỏi về vải: Trả lời ngắn gọn, trung thực, chừng mực theo đúng thông số SKU, sau đó hướng sự chú ý sang phom dáng suông Châu Âu, tính tiện dụng mặc nhà lịch sự, gam màu tôn da và chính sách đồng kiểm / đổi trả an tâm.
    `.trim(),
  },
]

export class KnowledgeBase {
  /**
   * Tìm kiếm tài liệu tri thức (Hybrid Search)
   */
  static search({ query, category = null, sku = null, limit = 3 }) {
    if (!query && !sku && !category) return []

    const decodedQuery = decodeGenZAndSlang(query || '')
    const normalizedQuery = normalizeVietnamese(query || '')
    const normalizedDecodedQuery = normalizeVietnamese(decodedQuery)

    const queryTokens = normalizedQuery.split(' ').filter((t) => t.length > 1)
    const decodedTokens = normalizedDecodedQuery.split(' ').filter((t) => t.length > 1)

    const expandedTokens = new Set([...queryTokens, ...decodedTokens])
    for (const [key, replacement] of Object.entries(SYNONYMS)) {
      const normKey = normalizeVietnamese(key)
      if (normalizedQuery.includes(normKey) || normalizedDecodedQuery.includes(normKey)) {
        normalizeVietnamese(replacement).split(' ').forEach((t) => expandedTokens.add(t))
      }
    }

    const allDocs = [...KNOWLEDGE_DOCS]

    allDocs.push({
      doc_id: 'catalog_overview_all_products',
      version: 'v1.0',
      category: 'product',
      title: 'Tổng quan toàn bộ mẫu pijama QuanNguyenS: giá, màu, tình trạng, bảng size S M',
      tags: ['mau', 'xem mau', 'dep', 'pijama', 'bo suu tap', 'con mau nao', 'san pham', 'gia', 'size', 'feliz', 'galaxia', 'blanca', 'chieu cao', 'can nang'],
      content: buildCatalogPromptContext(),
    })

    for (const p of CATALOG) {
      allDocs.push({
        doc_id: `product_spec_${p.sku}`,
        version: 'v1.0',
        category: 'product',
        title: `${p.name} - ${p.subtitle}`,
        sku: p.sku,
        tags: [p.sku.toLowerCase(), p.name.toLowerCase(), p.slug, 'vai', 'thong so', 'gia', 'mau', 'pijama', 'size', 'san pham'],
        content: `
          Sản phẩm: ${p.name} (${p.sku})
          Mô tả: ${p.subtitle}
          Màu: ${p.colorSummary}. Thiết kế: ${p.designHighlights}
          Tình trạng: ${p.availabilityNote}
          Giá niêm yết: ${p.price.toLocaleString('vi-VN')} VND
          Thành phần: ${p.composition}
          Xuất xứ vải: ${p.fabricOrigin ? p.fabricOrigin : 'Chưa công bố chi tiết nguồn dệt; sợi tự nhiên chuẩn OEKO-TEX Standard 100'}
          Chi tiết vải: ${p.fabricDetail}
          Độ dày: ${p.thicknessRating} · Độ xuyên thấu: ${p.sheernessRating} · Co giãn: ${p.stretch}
          Giới hạn vật lý: ${p.limitations}
          Nhãn giặt: ${p.careLabels.map((c) => c.text).join('; ')}
          Bảng size cơ thể: S ${JSON.stringify(p.sizeChart.bodyMeasurements.S)}; M ${JSON.stringify(p.sizeChart.bodyMeasurements.M)}
          Số đo thành phẩm: S ${JSON.stringify(p.sizeChart.garmentMeasurements.S)}; M ${JSON.stringify(p.sizeChart.garmentMeasurements.M)}
          Link xem ảnh: ${p.productUrl}
        `.trim(),
      })
    }

    const scoredDocs = allDocs
      .filter((doc) => {
        if (category && doc.category !== category) return false
        if (sku && doc.sku && doc.sku !== sku) return false
        return true
      })
      .map((doc) => {
        const docText = normalizeVietnamese(`${doc.title} ${doc.tags.join(' ')} ${doc.content}`)
        let score = 0

        if (sku && doc.sku === sku) {
          score += 10
        }

        for (const token of expandedTokens) {
          if (token.length <= 2) {
            const wordRegex = new RegExp(`\\b${token}\\b`, 'i')
            if (wordRegex.test(docText)) {
              score += 1.5
            }
          } else if (docText.includes(token)) {
            score += 1.5
          }
          if (normalizeVietnamese(doc.title).includes(token)) {
            score += 3
          }
        }

        return {
          doc_id: doc.doc_id,
          version: doc.version,
          evidence_ref: `${doc.doc_id}@${doc.version}`,
          category: doc.category,
          title: doc.title,
          content: doc.content,
          score,
        }
      })
      .filter((d) => d.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)

    return scoredDocs
  }

  static getDocById(docId) {
    const doc = KNOWLEDGE_DOCS.find((d) => d.doc_id === docId)
    if (!doc) return null
    return {
      ...doc,
      evidence_ref: `${doc.doc_id}@${doc.version}`,
    }
  }
}
