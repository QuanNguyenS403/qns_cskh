---
name: botcake-cskh-ops
description: >-
  Use this skill when configuring, auditing, or updating Botcake.io automations
  (Default Reply, Welcome Message, Ice Breakers, Persistent Menu, Comment Auto-Reply,
  Story Mention, and E-commerce Catalog) for QuanNguyenS Fanpage and Instagram @qns.style.
---

# Botcake.io CSKH Operations Runbook (QuanNguyenS)

## 1. Biến hệ thống thực tế trên Botcake.io
- Dùng đúng token từ bộ chọn `{}` của Botcake khi cấu hình JSON API (`POST https://cskh-2m9m.onrender.com/api/webhook/botcake`):
  - `{{psid}}`
  - `{{user_full_name}}` (thay vì `{{full_name}}`)
  - `{{last_text_input}}` (thay vì `{{last_input_text}}`)
- `platform`: `"messenger"` cho Fanpage QuanNguyenS (`1213047995235499`), `"instagram"` cho `@qns.style` (`igo_17841435718022746`).

## 2. Ràng buộc giao diện & thứ tự thao tác bắt buộc
1. **Ưu tiên Default Reply:** Thanh trên cùng phải giữ ở trạng thái `Ưu tiên tin nhắn mặc định` (tắt Botcake AI nội bộ) và tần suất gửi là `Gửi không giới hạn · Gửi ngay lập tức`.
2. **Menu chính (Persistent Menu) trên Facebook:** Bắt buộc bật `Bật nút "Bắt đầu"` trong `Cấu hình (/settings)` trước khi xuất bản Menu chính (nếu không sẽ lỗi `(#100)`).
3. **Câu hỏi thường gặp (Ice Breakers):** Tối đa **45 ký tự/câu**; gắn hành động `Gửi tin nhắn · Tin nhắn mặc định` để đẩy thẳng về Render AI.
4. **Bình luận (Facebook & Instagram):** Bật `Tự động trả lời bình luận` và `Tự động nhắn tin từ bình luận`, nhưng giữ `AI trả lời bình luận` & `AI nhắn tin inbox` ở trạng thái **OFF** để không xung đột với Render AI.

## 3. Nguồn chuẩn danh mục sản phẩm (Read-Only)
- Khi cập nhật catalog hoặc nội dung tư vấn, luôn đối chiếu **chỉ đọc** từ `D:\QNS Clothes\pijama\src\data\products.js` và `https://quannguyens.com/` (tuyệt đối không sửa file trong `D:\QNS Clothes`):
  - **FELIZ SET** (`FELIZ-SET`) — 698.000đ
  - **GALAXIA SET** (`GALAXIA-SET`) — 498.000đ
  - **BLANCA SET** (`BLANCA-SET`) — 989.000đ
