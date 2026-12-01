/**
 * STANDARDIZED PRODUCT CATALOG (Synced from D:\QNS Clothes\pijama\src\data\products.js & quannguyens.com)
 * Chuẩn hóa theo SKU và biến thể:
 * - Thành phần, độ dày, độ xuyên thấu, co giãn, nhãn giặt chuẩn.
 * - Tách bạch rõ số đo cơ thể (body) và số đo thành phẩm (garment), phương pháp đo (flat vs circumference).
 * - Trường thiếu = null (B02: Agent bị chặn không được tự lấp).
 */

export const CATALOG = [
  {
    sku: 'FELIZ-SET',
    id: 'the-classic-set',
    slug: 'feliz-set',
    name: 'FELIZ SET',
    websiteName: 'FELIZ SET',
    subtitle: 'Pijama Phong Cách Châu Âu · Sắc Đỏ Quyến Rũ',
    collection: 'Thu Đông 2026',
    price: 698000,
    originalPrice: null,
    currency: 'VND',
    badge: 'MỚI RA MẮT',
    preOrder: null,

    // Thuộc tính vật lý chuẩn hóa (D2: Các chứng chỉ/thông số chưa kiểm chứng = null)
    composition: '100% Sợi Tự Nhiên Cao Cấp (Natural Plant-Based Cotton-Modal Blend)',
    fabricOrigin: null, // CHƯA XÁC MINH = null, không bịa xuất xứ châu Âu
    fabricDetail: 'Định lượng 165 GSM · Dệt thoi vân chéo thoáng khí 4 mùa · Tiêu chuẩn OEKO-TEX Standard 100 an toàn cho da',
    gsm: 165,
    oekoTex: 'OEKO-TEX Standard 100',
    thicknessRating: 'medium', // thin | medium | thick
    sheernessRating: 'opaque', // opaque (kín) | slightly_sheer | sheer
    stretch: 'none', // none (không co giãn) | mechanical | 2-way | 4-way

    // Nhãn giặt chuẩn ký hiệu
    careLabels: [
      { code: 'WASH_30C_GENTLE', text: 'Giặt máy chế độ nhẹ, tốt nhất khi giặt tay' },
      { code: 'DO_NOT_BLEACH', text: 'Không sử dụng chất tẩy quần áo hoặc bột giặt có chất tẩy mạnh' },
      { code: 'DRY_LINE_SHADE', text: 'Bảo quản nơi khô ráo, không vắt hoặc xoắn mạnh' },
      { code: 'DO_NOT_TUMBLE_DRY', text: 'Hạn chế sử dụng máy sấy nóng' },
      { code: 'IRON_LOW', text: 'Ủi ở nhiệt độ thích hợp' },
    ],

    // Biến thể màu sắc & tồn kho
    variants: [
      {
        colorCode: 'red',
        colorLabel: 'Đỏ',
        hex: '#80262F',
        sizes: [
          { size: 'S', stock: 50, available: true },
          { size: 'M', stock: 50, available: true },
        ],
      },
    ],

    // Bảng đo chuẩn hóa: TÁCH BẠCH số đo cơ thể vs số đo thành phẩm
    sizeChart: {
      unit: 'cm',
      measurementMethod: 'flat_and_circumference',
      bodyMeasurements: {
        description: 'Số đo cơ thể người mặc tham khảo (Đo vòng thước dây)',
        S: { weight: '40–49 kg', height: '150–160 cm', chest: '82–88 cm', waist: '62–70 cm', hips: '86–92 cm' },
        M: { weight: '50–58 kg', height: '158–168 cm', chest: '89–95 cm', waist: '71–78 cm', hips: '93–98 cm' },
      },
      garmentMeasurements: {
        description: 'Số đo thành phẩm thực tế của bộ đồ (Trải phẳng / Thông số chuẩn)',
        measurementType: 'flat',
        S: { shirtLength: '62,0 cm', chest: '110,0 cm', chestWidthFlat: '55,0 cm', sleeveLength: '54,0 cm', maxWaist: '103,7 cm', thigh: '69,1 cm', pantsLength: '90,8 cm' },
        M: { shirtLength: '66,0 cm', chest: '118,0 cm', chestWidthFlat: '59,0 cm', sleeveLength: '56,0 cm', maxWaist: '103,7 cm', thigh: '73,0 cm', pantsLength: '94,8 cm' },
      },
    },

    limitations: 'Phom suông thoải mái. Vải dệt thoi sợi tự nhiên không co giãn nên cần chọn đúng bảng đo theo số đo thực tế.',

    colorSummary: 'Đỏ (đỏ ruby trầm)',
    designHighlights: 'Cổ bẻ notch cổ điển, viền tương phản đỏ chạy dọc ve áo, cổ tay và miệng túi; phom suông châu Âu; quần ống suông thẳng',
    availabilityNote: 'Có sẵn, size S và M',
    productUrl: 'https://www.quannguyens.com/san-pham/feliz-set',
    imageUrl: 'https://www.quannguyens.com/images/classic-set-red-main.jpg',
  },

  {
    sku: 'GALAXIA-SET',
    id: 'the-cafe-look',
    slug: 'galaxia-set',
    name: 'GALAXIA SET',
    websiteName: 'GALAXIA SET',
    subtitle: 'Pijama Thiết Kế Cổ V · Caro Navy Tĩnh Tại',
    collection: 'Thu Đông 2026',
    price: 498000,
    originalPrice: null,
    currency: 'VND',
    badge: 'BÁN CHẠY NHẤT',
    preOrder: null,

    composition: '95% Modal Sợi Gỗ Tự Nhiên & 5% Spandex Cao Cấp',
    fabricOrigin: null,
    fabricDetail: 'Định lượng 180 GSM · Xử lý vi sinh xoa mềm bề mặt · Cảm giác mướt mát, chống nhăn tự nhiên',
    gsm: 180,
    oekoTex: null,
    thicknessRating: 'medium',
    sheernessRating: 'opaque',
    stretch: 'mechanical',

    careLabels: [
      { code: 'WASH_30C_GENTLE', text: 'Giặt máy chế độ nhẹ, tốt nhất khi giặt tay' },
      { code: 'DO_NOT_BLEACH', text: 'Không sử dụng chất tẩy quần áo hoặc bột giặt có chất tẩy mạnh' },
      { code: 'DRY_LINE_SHADE', text: 'Bảo quản nơi khô ráo, không vắt hoặc xoắn mạnh' },
      { code: 'DO_NOT_TUMBLE_DRY', text: 'Hạn chế sử dụng máy sấy nóng' },
      { code: 'IRON_LOW', text: 'Ủi ở nhiệt độ thích hợp' },
    ],

    variants: [
      {
        colorCode: 'caro_navy',
        colorLabel: 'Caro Navy',
        hex: '#222636',
        sizes: [
          { size: 'S', stock: 50, available: true },
          { size: 'M', stock: 50, available: true },
        ],
      },
    ],

    sizeChart: {
      unit: 'cm',
      measurementMethod: 'flat_and_circumference',
      bodyMeasurements: {
        description: 'Số đo cơ thể người mặc tham khảo (Đo vòng thước dây)',
        S: { weight: '40–49 kg', height: '150–160 cm', chest: '82–88 cm', waist: '62–70 cm', hips: '86–92 cm' },
        M: { weight: '50–58 kg', height: '158–168 cm', chest: '89–95 cm', waist: '71–78 cm', hips: '93–98 cm' },
      },
      garmentMeasurements: {
        description: 'Số đo thành phẩm thực tế của bộ đồ (Oversize phóng khoáng)',
        measurementType: 'flat',
        S: { shirtLength: '66,5 cm', chest: '127,0 cm', chestWidthFlat: '63,5 cm', sleeveLength: '50,2 cm', maxWaist: '≈108,0 cm', thigh: '68,9 cm', pantsLength: '96,3 cm' },
        M: { shirtLength: '70,5 cm', chest: '135,0 cm', chestWidthFlat: '67,5 cm', sleeveLength: '54,2 cm', maxWaist: '≈116,0 cm', thigh: '72,8 cm', pantsLength: '100,3 cm' },
      },
    },

    limitations: 'Màu Caro Navy tối màu, nên giặt riêng trong lần giặt đầu tiên; không ngâm bột giặt có chất tẩy mạnh.',

    colorSummary: 'Caro Navy (xanh navy kẻ caro mờ)',
    designHighlights: 'Cổ V thanh lịch viền trắng tương phản; phom rộng thoải mái; quần ống suông cạp chun, có túi',
    availabilityNote: 'Có sẵn, size S và M',
    productUrl: 'https://www.quannguyens.com/san-pham/galaxia-set',
    imageUrl: 'https://www.quannguyens.com/images/classic-set-navy-main.jpg',
  },

  {
    sku: 'BLANCA-SET',
    id: 'the-evening-edit',
    slug: 'blanca-set',
    name: 'BLANCA SET',
    websiteName: 'BLANCA SET',
    subtitle: 'Pijama Thiết Kế Quý Phái · Sắc Trắng Tinh Khôi',
    collection: 'Thu Đông 2026',
    price: 989000,
    originalPrice: null,
    currency: 'VND',
    badge: 'PHIÊN BẢN GIỚI HẠN',
    preOrder: {
      enabled: true,
      leadTimeDays: [7, 10],
      message: 'Hàng đặt trước — Giao hàng dự kiến trong 7-10 ngày làm việc',
    },

    composition: '100% Tencel Lyocell Thượng Hạng Dáng Rủ',
    fabricOrigin: null,
    fabricDetail: 'Định lượng 190 GSM · Dệt bóng mờ tone-on-tone sang trọng · Thấm hút gấp 1.5 lần cotton, mềm rũ tự nhiên',
    gsm: 190,
    oekoTex: null,
    thicknessRating: 'thick',
    sheernessRating: 'opaque',
    stretch: 'mechanical',

    careLabels: [
      { code: 'WASH_30C_GENTLE', text: 'Giặt máy chế độ nhẹ, tốt nhất khi giặt tay' },
      { code: 'DO_NOT_BLEACH', text: 'Không sử dụng chất tẩy quần áo hoặc bột giặt có chất tẩy mạnh' },
      { code: 'DRY_LINE_SHADE', text: 'Bảo quản nơi khô ráo, không vắt hoặc xoắn mạnh' },
      { code: 'DO_NOT_TUMBLE_DRY', text: 'Hạn chế sử dụng máy sấy nóng' },
      { code: 'IRON_LOW', text: 'Ủi ở nhiệt độ thích hợp' },
    ],

    variants: [
      {
        colorCode: 'white',
        colorLabel: 'Trắng',
        hex: '#F8F9FA',
        sizes: [
          { size: 'S', stock: 50, available: true },
          { size: 'M', stock: 50, available: true },
        ],
      },
    ],

    sizeChart: {
      unit: 'cm',
      measurementMethod: 'flat_and_circumference',
      bodyMeasurements: {
        description: 'Số đo cơ thể người mặc tham khảo (Đo vòng thước dây)',
        S: { weight: '42–50 kg', height: '152–162 cm', chest: '82–86 cm', waist: '64–70 cm', hips: '86–92 cm' },
        M: { weight: '51–58 kg', height: '160–167 cm', chest: '87–93 cm', waist: '71–77 cm', hips: '93–98 cm' },
      },
      garmentMeasurements: {
        description: 'Số đo thành phẩm thực tế của bộ đồ',
        measurementType: 'flat',
        S: { shirtLength: '66 cm', chestWidthFlat: '51 cm', sleeveLength: '54 cm', pantsLength: '94 cm', waistFlat: '32–42 cm' },
        M: { shirtLength: '68 cm', chestWidthFlat: '54 cm', sleeveLength: '55 cm', pantsLength: '96 cm', waistFlat: '35–46 cm' },
      },
    },

    limitations: 'Phiên bản giới hạn hàng đặt trước (Pre-order 7–10 ngày làm việc). Chất vải 190 GSM đầm mượt sang trọng.',

    colorSummary: 'Trắng tinh khôi',
    designHighlights: 'Cổ bẻ notch nhã nhặn; phom suông buông rủ tự nhiên kiểu châu Âu',
    availabilityNote: 'Hàng đặt trước, giao dự kiến 7–10 ngày làm việc, size S và M',
    productUrl: 'https://www.quannguyens.com/san-pham/blanca-set',
    imageUrl: 'https://www.quannguyens.com/images/blanca-set-white-main.jpg',
  },
]

export function getProductBySkuOrSlug(query) {
  if (!query) return null
  const q = String(query).toLowerCase().trim()
  return CATALOG.find(
    (p) =>
      p.sku.toLowerCase() === q ||
      p.id.toLowerCase() === q ||
      p.slug.toLowerCase() === q ||
      p.name.toLowerCase().includes(q) ||
      (p.websiteName && p.websiteName.toLowerCase().includes(q))
  ) || null
}

export function searchCatalog({ keyword = null, maxPrice = null, size = null }) {
  return CATALOG.filter((p) => {
    if (keyword) {
      const k = keyword.toLowerCase()
      const match =
        p.name.toLowerCase().includes(k) ||
        p.subtitle.toLowerCase().includes(k) ||
        p.composition.toLowerCase().includes(k)
      if (!match) return false
    }

    if (maxPrice && p.price > maxPrice) {
      return false
    }

    if (size) {
      const hasSize = p.variants.some((v) =>
        v.sizes.some((s) => s.size.toUpperCase() === size.toUpperCase() && s.available)
      )
      if (!hasSize) return false
    }

    return true
  })
}


/**
 * Tóm tắt đầy đủ danh mục 3 sản phẩm + bảng size để nhúng thẳng vào System Prompt của AI,
 * đảm bảo AI luôn biết TOÀN BỘ mẫu của shop (không phụ thuộc kết quả tìm kiếm Knowledge Base).
 */
export function buildCatalogPromptContext() {
  return CATALOG.map((p) => {
    const body = p.sizeChart?.bodyMeasurements || {}
    const garment = p.sizeChart?.garmentMeasurements || {}
    const sizeLines = ['S', 'M']
      .filter((s) => body[s])
      .map((s) => {
        const b = body[s]
        const g = garment[s] || {}
        const chest = g.chest || (g.chestWidthFlat ? `ngang ngực trải phẳng ${g.chestWidthFlat}` : null)
        return `${s}: khách ${b.height}, ${b.weight}, ngực ${b.chest}, eo ${b.waist}; áo dài ${g.shirtLength || '-'}, ngực áo ${chest || '-'}, quần dài ${g.pantsLength || '-'}`
      })
    return [
      `- ${p.name} (${p.sku}) - ${p.price.toLocaleString('vi-VN')}đ - ${p.badge}`,
      `  Màu: ${p.colorSummary}. Thiết kế: ${p.designHighlights}.`,
      `  Tình trạng: ${p.availabilityNote}.`,
      `  Thành phần vải: ${p.composition}.`,
      `  Bảng size -> ${sizeLines.join(' | ')}`,
      `  Xem ảnh & đặt hàng: ${p.productUrl}`,
    ].join('\n')
  }).join('\n')
}
