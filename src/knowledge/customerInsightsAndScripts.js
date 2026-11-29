/**
 * KHO TRI THỨC TIẾNG NÓI KHÁCH HÀNG (INSIGHTS) & KỊCH BẢN CSKH ĐÃ CHUẨN HÓA (Master Plan §2 P0 Row 51, §6, §7)
 *
 * Tất cả các insight tâm lý và kịch bản giao tiếp trong tệp này đã được rà soát,
 * loại bỏ hoàn toàn các thông tin mẫu sai lệch (như lụa Satin 19-22 momme, mút ngực tháo rời,
 * tặng túi giặt/hộp cứng nam châm, hoặc tạo khan hiếm giả) để đồng nhất 100% với
 * danh mục 3 SKU sợi tự nhiên và chính sách đã duyệt của QuanNguyenS.
 */

export const CUSTOMER_INSIGHTS = [
  {
    id: 'ins_01',
    category: 'Câu hỏi thắc mắc',
    topic: 'Chất liệu sợi tự nhiên & Độ thoáng mát',
    question: 'Bộ này là vải gì shop ơi? Mặc ngủ có bị nóng bí như vải phi bóng không?',
    psychology: 'E dè, sợ mua phải hàng pha nilon nóng bức',
    solution: 'Giải thích rõ sản phẩm không phải lụa phi bóng hay đũi thô mà sử dụng sợi tự nhiên (Cotton-Modal, Modal-Tencel) thoáng khí, thấm hút mồ hôi nhẹ nhàng.',
    evidence_ref: 'fabric_origin_transparency@v1.0',
  },
  {
    id: 'ins_02',
    category: 'Câu hỏi thắc mắc',
    topic: 'Độ kín đáo & Lịch sự khi mặc ở nhà (Ready-to-Open-Door)',
    question: 'Áo mặc ở nhà có lịch sự kín đáo khi nhà có khách hoặc ra nhận đồ shipper không?',
    psychology: 'Cần sự chỉn chu, kín đáo khi sinh hoạt tại nhà',
    solution: 'Tư vấn thiết kế phom suông Châu Âu cổ bẻ thanh lịch cùng độ dày vải kín đáo (opaque), giúp tự tin mở cửa đón shipper hay tiếp khách mà không xuề xòa.',
    evidence_ref: 'brand_identity@v1.0',
  },
  {
    id: 'ins_03',
    category: 'Câu hỏi thắc mắc',
    topic: 'Giặt máy & Bảo quản sợi tự nhiên',
    question: 'Đồ này có giặt máy được không shop? Phơi sấy thế nào cho bền?',
    psychology: 'Bận rộn, cần hướng dẫn giặt bảo quản rõ ràng từ nhãn giặt',
    solution: 'Hướng dẫn theo đúng nhãn giặt: giặt tay hoặc giặt máy chế độ nhẹ (Delicate) nước mát tối đa 30°C, không dùng thuốc tẩy mạnh, phơi bóng râm và không sấy nhiệt cao.',
    evidence_ref: 'care_guide_standard@v1.0',
  },
  {
    id: 'ins_04',
    category: 'Câu hỏi thắc mắc',
    topic: 'Tư vấn chọn size sát biên & Độ dài quần',
    question: 'Mình thích mặc form rộng nhưng sợ quần bị dài thì chọn size nào?',
    psychology: 'Sợ mặc chật ngực hoặc ống quần quá dài chạm gót',
    solution: 'Tách rõ số đo cơ thể và số đo ngang thành phẩm. Mời khách đo chiều dài từ cạp đến gấu của chiếc quần đang mặc vừa ở nhà để đối chiếu chính xác từng cm giữa hai size.',
    evidence_ref: 'size_consultation_standard@v1.0',
  },
  {
    id: 'ins_05',
    category: 'Chính sách hậu mãi',
    topic: 'Đổi size 7 ngày & Bảo hành lỗi sản xuất qua Viettel Post',
    question: 'Nhận hàng mặc không vừa hoặc bị lỗi chỉ đường may thì đổi thế nào?',
    psychology: 'Lo ngại rủi ro mua hàng online không được hỗ trợ sau mua',
    solution: 'Khách được đồng kiểm ngoại quan khi nhận, hỗ trợ đổi size trong 7 ngày khi còn nguyên tem mác. Nếu có lỗi sản xuất (vải/đường may), shop chịu 100% phí ship 2 chiều khi hoàn qua Viettel Post.',
    evidence_ref: 'returns_and_defects_policy@v1.0',
  },
]

export const CSKH_VERIFIED_SCRIPTS = [
  {
    id: 'scr_01',
    scenario: 'ask_100_percent_cotton',
    guideline: 'Không suy diễn 100% cotton từ cụm sợi tự nhiên. Tra đúng thành phần từng SKU (Cotton-Modal hoặc Modal-Tencel).',
    approvedReplyTemplate:
      'Dạ mẫu này được dệt từ sợi tự nhiên kết hợp (Cotton và Modal/Tencel) chứ không phải 100% cotton đơn chất ạ. Bạn thích cảm giác vải mỏng nhẹ thoáng mát hay ưu tiên thấm mồ hôi để mình tư vấn mẫu phù hợp nhất cho bạn nhé?',
  },
  {
    id: 'scr_02',
    scenario: 'ask_urgent_delivery_eta',
    guideline: 'Phân biệt rõ thời gian giao dự kiến với cam kết bảo đảm. Hỏi quận/huyện/tỉnh nhận hàng.',
    approvedReplyTemplate:
      'Dạ thời gian giao hàng dự kiến qua Viettel Post là 1–2 ngày làm việc tại Hà Nội/TP.HCM và 2–4 ngày làm việc đối với các tỉnh thành khác. Bạn cho mình xin quận/huyện nhận hàng để mình kiểm tra tiến độ dự kiến giúp bạn quyết định nhé ạ.',
  },
  {
    id: 'scr_03',
    scenario: 'report_missing_item',
    guideline: 'Chặn bán thêm khi khách báo giao thiếu món. Mở phiếu hỗ trợ có mã thực và xin ảnh kiện hàng trong DM.',
    approvedReplyTemplate:
      'Dạ QuanNguyenS rất hiểu bạn đang lo lắng khi thiếu một món trong bộ đồ. Mình đã mở ngay phiếu hỗ trợ để kiểm tra phiếu đóng gói tại kho. Bạn gửi giúp mình ảnh các món đã nhận qua tin nhắn riêng nhé ạ.',
  },
]
