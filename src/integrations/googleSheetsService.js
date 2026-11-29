/**
 * GOOGLE SHEETS LIVE SYNC & POST-DELIVERY CARE SERVICE (Master Plan §2 P1 Row 55)
 *
 * Chức năng:
 * 1. Tiếp nhận Webhook từ Google Apps Script khi chủ shop xác nhận "ĐÃ GIAO / ĐÃ NHẬN" trên Google Sheet.
 * 2. Đưa dòng dữ liệu ngoại nhập vào khu đệm `sheet_import_buffer` theo khóa ổn định (`sheet_row_key`) để đối soát,
 *    gắn nhãn rõ các dòng ngoại nhập chưa có giá trị đơn (`ZERO_TOTAL_EXTERNAL_IMPORT`) để không làm sai lệch doanh thu thật.
 * 3. Không dùng emoji trong tin nhắn gửi khách và chỉ đánh dấu trạng thái gửi thành công khi adapter thực sự gửi được.
 */

import { config, normalizeShopId } from '../config/env.js'
import { messengerAdapter } from '../channels/messengerAdapter.js'
import { instagramAdapter } from '../channels/instagramAdapter.js'
import { zaloAdapter } from '../channels/zaloAdapter.js'
import { googleServiceAccount } from './googleServiceAccount.js'
import { auditLogger } from '../security/auditLogger.js'

export function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
  if (lines.length === 0) return []

  const parseRow = (line) => {
    const row = []
    let inQuotes = false
    let current = ''

    for (let i = 0; i < line.length; i++) {
      const char = line[i]
      if (char === '"' || char === "'") {
        if (inQuotes && line[i + 1] === char) {
          current += char
          i++
        } else {
          inQuotes = !inQuotes
        }
      } else if (char === ',' && !inQuotes) {
        row.push(current.trim())
        current = ''
      } else {
        current += char
      }
    }
    row.push(current.trim())
    return row
  }

  const rawHeaders = parseRow(lines[0])
  const headers = rawHeaders.map((h) => h.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim())

  const results = []
  for (let i = 1; i < lines.length; i++) {
    const rowValues = parseRow(lines[i])
    if (rowValues.length === 0 || (rowValues.length === 1 && !rowValues[0])) continue

    const obj = {}
    headers.forEach((h, idx) => {
      obj[h] = rowValues[idx] || ''
    })
    results.push({ ...obj, _raw: rowValues })
  }

  return results
}

/**
 * Tạo nội dung tin nhắn chăm sóc khách hàng sau khi nhận hàng thành công (Không chứa emoji)
 */
export function buildPostDeliveryMessage({ customerName = 'bạn', orderId, itemsSummary = '' }) {
  const greeting = customerName && customerName !== 'bạn' && customerName !== 'Khách hàng'
    ? `Dạ QuanNguyenS chào ${customerName} ạ! `
    : `Dạ QuanNguyenS chào bạn ạ! `

  const itemPart = itemsSummary ? ` gồm ${itemsSummary}` : ''
  const orderPart = orderId ? ` (đơn hàng #${orderId})` : ''

  return (
    `${greeting}QuanNguyenS thấy kiện hàng của mình${itemPart}${orderPart} đã được giao thành công tới tay mình rồi ạ.\n\n` +
    `QuanNguyenS nhắn để hỏi thăm xem kiện hàng tới nơi có nguyên vẹn không ạ? Bạn đã mở ra mặc thử đồ chưa, phom dáng mặc lên người có vừa vặn và thoải mái như ý bạn không ạ?\n\n` +
    `Nếu có bất kỳ điểm nào bạn chưa ưng ý cần đổi size, hoặc cần QuanNguyenS hướng dẫn cách giặt ủi và bảo quản để giữ cho trang phục luôn bền đẹp, bạn cứ nhắn QuanNguyenS để được hỗ trợ ngay bất cứ lúc nào nhé ạ!`
  )
}

export class GoogleSheetsService {
  /**
   * Ghi dòng dữ liệu Sheet vào khu đệm đối soát `sheet_import_buffer` (Master Plan §2 P1 Row 55)
   */
  static bufferSheetRow(db, { orderId, rawRow, totalAmount = 0, reconcileStatus = 'BUFFERED' }) {
    if (!db || !orderId) return
    const cleanOrderId = String(orderId).trim().toUpperCase()
    const rowKey = `sheet_row:${cleanOrderId}`
    const now = new Date().toISOString()
    const discrepancyNote = totalAmount <= 0 ? 'ZERO_TOTAL_EXTERNAL_IMPORT' : null

    try {
      db.prepare(`
        INSERT INTO sheet_import_buffer (
          id, sheet_row_key, order_id, raw_row_json, reconcile_status, discrepancy_note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(sheet_row_key) DO UPDATE SET
          raw_row_json = excluded.raw_row_json,
          reconcile_status = excluded.reconcile_status,
          discrepancy_note = excluded.discrepancy_note,
          updated_at = excluded.updated_at
      `).run(
        `SBUF-${cleanOrderId}`,
        rowKey,
        cleanOrderId,
        JSON.stringify(rawRow || {}),
        reconcileStatus,
        discrepancyNote,
        now,
        now
      )
    } catch {}
  }

  /**
   * Xử lý xác nhận đơn hàng thành công từ Google Sheet (Webhook hoặc Poller)
   */
  static async handleDeliveryConfirmation(db, {
    orderId,
    customerName = 'Khách hàng',
    customerPhone = '',
    items = '',
    channel = 'messenger',
    channelSenderId = '',
    carrier = 'Viettel Post',
    trackingCode = '',
    confirmedBy = 'chủ shop',
    totalAmount = 0,
  }) {
    if (!orderId) {
      return { status: 'REJECTED', error: 'Thiếu mã đơn hàng (orderId)' }
    }

    const cleanOrderId = String(orderId).trim().toUpperCase()
    const canonicalShopId = normalizeShopId(config.DEFAULT_SHOP_ID)
    const now = new Date().toISOString()
    const businessKey = `checkin:${cleanOrderId}`

    // 1. Kiểm tra chống gửi trùng (Idempotent B06)
    const existingJob = db.prepare(`SELECT * FROM jobs WHERE business_key = ?`).get(businessKey)
    if (existingJob && existingJob.status === 'COMPLETED') {
      return {
        status: 'DUPLICATE',
        message: `Đơn hàng ${cleanOrderId} đã được QuanNguyenS gửi tin nhắn chăm sóc sau nhận hàng trước đó.`,
        completed_at: existingJob.updated_at,
      }
    }

    // 2. Lưu vào khu đệm sheet_import_buffer
    this.bufferSheetRow(db, {
      orderId: cleanOrderId,
      rawRow: { orderId: cleanOrderId, customerName, customerPhone, items, channel, carrier, trackingCode, confirmedBy },
      totalAmount,
      reconcileStatus: 'DELIVERY_CONFIRMED',
    })

    // 3. Cập nhật hoặc ghi nhận đơn hàng trong Database
    const existingOrder = db.prepare(`SELECT * FROM orders WHERE order_id = ?`).get(cleanOrderId)
    if (existingOrder) {
      db.prepare(`
        UPDATE orders
        SET status = 'DELIVERED', updated_at = ?
        WHERE order_id = ?
      `).run(now, cleanOrderId)
    } else if (confirmedBy && confirmedBy.includes('google_sheet_poller')) {
      db.prepare(`
        INSERT INTO orders (
          order_id, tenant_id, shop_id, customer_id, customer_name, customer_phone,
          customer_email, shipping_address, items_json, subtotal, shipping_fee,
          discount, total, currency, status, payment_status, source,
          policy_version_id, version, created_at, updated_at
        ) VALUES (?, ?, ?, null, ?, ?, null, 'Google Sheet', ?, ?, 0, 0, ?, 'VND', 'DELIVERED', 'UNPAID', 'google_sheet', null, 1, ?, ?)
      `).run(
        cleanOrderId,
        config.DEFAULT_TENANT_ID,
        canonicalShopId,
        customerName || 'Khách hàng',
        customerPhone || '',
        JSON.stringify([{ name: items || 'Sản phẩm QuanNguyenS', quantity: 1 }]),
        Math.max(0, Number(totalAmount) || 0),
        Math.max(0, Number(totalAmount) || 0),
        now,
        now
      )
    } else {
      console.warn(`⚠️ [GOOGLE SHEETS] Từ chối cập nhật: Đơn hàng ${cleanOrderId} không tồn tại trong hệ thống (H12/C4/D1). Không tạo đơn hàng ma 0đ.`)
      return {
        status: 'REJECTED',
        error_code: 'ORDER_NOT_FOUND',
        error: `Không tìm thấy đơn hàng ${cleanOrderId} trong hệ thống CSKH`,
      }
    }

    // 4. Cập nhật hoặc tạo vận đơn trong bảng shipments
    const existingShipment = db.prepare(`SELECT * FROM shipments WHERE order_id = ?`).get(cleanOrderId)
    if (existingShipment) {
      db.prepare(`
        UPDATE shipments
        SET status = 'DELIVERED', delivered_at = ?, updated_at = ?
        WHERE order_id = ?
      `).run(now, now, cleanOrderId)
    } else {
      const shipmentId = `SHIP-${cleanOrderId}`
      db.prepare(`
        INSERT INTO shipments (
          id, tenant_id, shop_id, order_id, carrier, tracking_code, status, delivered_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'DELIVERED', ?, ?, ?)
      `).run(shipmentId, config.DEFAULT_TENANT_ID, canonicalShopId, cleanOrderId, carrier, trackingCode || cleanOrderId, now, now, now)
    }

    // 5. Soạn tin nhắn chăm sóc tinh tế
    const careText = buildPostDeliveryMessage({
      customerName,
      orderId: cleanOrderId,
      itemsSummary: items,
    })

    // 6. Gửi tin nhắn chăm sóc qua kênh tương ứng
    let dispatchResult = { sent: false, channel: channel.toLowerCase(), reason: 'NO_ACTIVE_RECIPIENT_ID' }
    const ch = channel.toLowerCase()

    if (channelSenderId) {
      if (ch === 'messenger') {
        dispatchResult = await messengerAdapter.sendMessage({
          recipientId: channelSenderId,
          text: careText,
          messageType: 'support',
          lastCustomerInteractionAt: new Date().toISOString(),
        })
      } else if (ch === 'instagram') {
        dispatchResult = await instagramAdapter.sendMessage({
          recipientId: channelSenderId,
          text: careText,
          messageType: 'support',
          lastCustomerInteractionAt: new Date().toISOString(),
        })
      } else if (ch === 'zalo') {
        dispatchResult = await zaloAdapter.sendTextMessage({
          recipientId: channelSenderId,
          text: careText,
        })
      }
    }

    // 7. Lưu vào hàng đợi outbox (Master Plan §2 P0: phân biệt rõ SENT và PENDING)
    const outboxId = `OUT-${Date.now()}-${cleanOrderId}`
    db.prepare(`
      INSERT INTO outbox (
        id, tenant_id, shop_id, channel, recipient_id, message_type, content_json,
        idempotency_key, status, provider_message_id, eligible_after, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'support', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(idempotency_key) DO UPDATE SET
        status = excluded.status,
        provider_message_id = COALESCE(excluded.provider_message_id, outbox.provider_message_id),
        updated_at = excluded.updated_at
    `).run(
      outboxId,
      config.DEFAULT_TENANT_ID,
      canonicalShopId,
      ch,
      channelSenderId || customerPhone || cleanOrderId,
      JSON.stringify({ text: careText }),
      `outbox:checkin:${cleanOrderId}`,
      dispatchResult.sent ? 'SENT' : 'PENDING',
      dispatchResult.providerMessageId || dispatchResult.msgId || null,
      now,
      new Date(Date.now() + 86400000).toISOString(),
      now,
      now
    )

    // 8. Ghi nhận Job trong bảng jobs
    const jobId = `JOB-CHECKIN-${cleanOrderId}`
    db.prepare(`
      INSERT INTO jobs (
        id, business_key, job_type, payload_json, status, eligible_after, created_at, updated_at
      ) VALUES (?, ?, 'post_delivery_care', ?, 'COMPLETED', ?, ?, ?)
      ON CONFLICT(business_key) DO UPDATE SET
        status = 'COMPLETED',
        updated_at = excluded.updated_at
    `).run(
      jobId,
      businessKey,
      JSON.stringify({ orderId: cleanOrderId, customerName, channel, channelSenderId, careText, dispatchResult }),
      now,
      now,
      now
    )

    // 9. Ghi Audit Log hành động nghiệp vụ
    auditLogger.logAction(db, {
      actorType: 'AI_AGENT',
      actorId: 'quannguyens',
      actionName: 'POST_DELIVERY_CARE_SENT',
      targetEntityType: 'order',
      targetEntityId: cleanOrderId,
      inputPayload: { orderId: cleanOrderId, customerName, channel, confirmedBy },
      resultStatus: dispatchResult.sent ? 'SUCCEEDED' : 'QUEUED_IN_OUTBOX',
      evidenceRef: `job:${jobId}`,
    })

    return {
      status: 'SUCCEEDED',
      orderId: cleanOrderId,
      customerName,
      channel: ch,
      dispatched: dispatchResult.sent,
      messagePreview: careText,
      timestamp: now,
    }
  }

  /**
   * Tự động quét (Poll) Google Sheet định kỳ
   */
  static async pollGoogleSheet(db) {
    let rows = []
    let fetchMethod = 'CSV Export'
    const targetRange = config.GOOGLE_SHEET_RANGE || 'A1:Z1000'
    const canonicalShopId = normalizeShopId(config.DEFAULT_SHOP_ID)

    const saResult = await googleServiceAccount.fetchSheetRows({ sheetId: config.GOOGLE_SHEET_ID, range: targetRange })
    if (saResult.success && Array.isArray(saResult.rows)) {
      rows = saResult.rows
      fetchMethod = `Service Account API (${saResult.clientEmail})`
    } else if (saResult.isTransientNetwork) {
      // Đã có Service Account nhưng mạng gián đoạn tạm thời -> Chờ chu kỳ poll kế tiếp, KHÔNG gọi link CSV không xác thực (tránh báo giả HTTP 401 Riêng tư)
      return {
        status: 'TRANSIENT_NETWORK_RETRY',
        reason: saResult.error,
        clientEmail: saResult.clientEmail,
      }
    } else if (saResult.httpStatus === 403 || saResult.httpStatus === 401) {
      return {
        status: 'PERMISSION_REQUIRED',
        httpStatus: saResult.httpStatus,
        clientEmail: saResult.clientEmail,
        error: saResult.error,
      }
    } else {
      let csvUrl = config.GOOGLE_SHEET_CSV_URL
      if (!csvUrl && config.GOOGLE_SHEET_ID) {
        csvUrl = `https://docs.google.com/spreadsheets/d/${config.GOOGLE_SHEET_ID}/export?format=csv`
      }

      if (!csvUrl) {
        return { status: 'SKIPPED', reason: 'Chưa cấu hình GOOGLE_SHEET_ID hoặc Google Service Account' }
      }

      try {
        const response = await globalThis.fetch(csvUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) QuanNguyenS-CSKH-Poller/1.0',
          },
        })

        if (!response.ok) {
          return { status: 'ERROR', httpStatus: response.status }
        }

        const csvText = await response.text()
        if (csvText.startsWith('<!DOCTYPE html') || csvText.includes('<html')) {
          return { status: 'RESTRICTED', error: 'Requires Service Account permission or Anyone with link can view' }
        }

        rows = parseCsv(csvText)
      } catch (err) {
        return { status: 'ERROR', error: err.message }
      }
    }

    let processedCount = 0

    for (const row of rows) {
      const orderId = row['ma đon'] || row['ma don'] || row['ma don hang'] || row['order id'] || row['order_id'] || row['ma'] || ''
      if (!orderId) continue

      const cleanOrderId = String(orderId).trim().toUpperCase()
      const statusRaw = row['trang thai đh'] || row['trang thai dh'] || row['trang thai'] || row['status'] || row['tinh trang'] || ''
      const status = statusRaw.toUpperCase()
      const customerName = row['ten khach'] || row['ten'] || row['khach hang'] || row['customer'] || row['ho ten'] || row['nguoi nhan'] || 'Khách hàng'
      const customerPhone = row['so đien thoai'] || row['so dien thoai'] || row['sdt'] || row['phone'] || row['dien thoai'] || ''
      const items = (row['ten san pham'] ? (row['ten san pham'] + (row['bien the'] ? ' - ' + row['bien the'] : '')) : '') || row['san pham'] || row['items'] || row['don hang'] || row['hang'] || ''
      const channel = (row['nguon'] || row['kenh'] || row['channel'] || 'messenger').toLowerCase()
      const channelSenderId = row['id kenh'] || row['sender id'] || row['sender_id'] || row['id_khach'] || row['facebook_id'] || ''
      const trackingCode = row['ma van đon'] || row['ma van don'] || row['tracking'] || row['van don'] || ''
      const carrier = row['đon vi van chuyen'] || row['don vi van chuyen'] || row['carrier'] || row['dvvc'] || 'Viettel Post'
      const address = row['dia chi'] || row['đia chi'] || row['address'] || row['noi nhan'] || 'Google Sheet'
      const totalAmount = parseInt(String(row['tong tien'] || row['tong'] || row['thanh tien'] || row['gia tri'] || '0').replace(/\D/g, ''), 10) || 0

      // Đưa vào khu đệm sheet_import_buffer trước khi đối chiếu
      this.bufferSheetRow(db, {
        orderId: cleanOrderId,
        rawRow: row,
        totalAmount,
        reconcileStatus: 'POLLED',
      })

      const paymentStatusRaw = (
        row['tt'] ||
        row['thanh toan'] ||
        row['trang thai tt'] ||
        row['bien dong so du'] ||
        row['chuyen khoan'] ||
        row['da thanh toan'] ||
        ''
      ).trim()

      const isPaidOnSheet =
        !/unpaid|chưa|chua|pending|awaiting|claimed/i.test(paymentStatusRaw) &&
        /\bpaid\b|^paid$|đã tt|da tt|đã thanh toán|da thanh toan|đã nhận|da nhan|đã ck|\bck\b|thành công|thanh toan roi/i.test(
          paymentStatusRaw
        )

      const isDelivered = /ĐÃ GIAO|DA GIAO|ĐÃ NHẬN|DA NHAN|GIAO THÀNH CÔNG|GIAO THANH CONG|DELIVERED|THÀNH CÔNG/i.test(status)

      const now = new Date().toISOString()
      const existingOrder = db.prepare(`SELECT * FROM orders WHERE order_id = ?`).get(cleanOrderId)
      const orderDbStatus = isDelivered ? 'DELIVERED' : (status.includes('GIAO') || status.includes('ĐANG') ? 'SHIPPING' : (existingOrder ? existingOrder.status : 'CONFIRMED'))
      const orderPaymentStatus = isPaidOnSheet ? 'PAID' : (existingOrder ? existingOrder.payment_status : 'UNPAID')

      // Chỉ đồng bộ vào bảng orders khi đơn đã tồn tại hoặc có thông tin khách thật (không tạo đơn ma tổng 0 tên 'Khách hàng')
      if (!existingOrder && (totalAmount > 0 || (customerName && customerName !== 'Khách hàng'))) {
        db.prepare(`
          INSERT INTO orders (
            order_id, tenant_id, shop_id, customer_id, customer_name, customer_phone,
            customer_email, shipping_address, items_json, subtotal, shipping_fee,
            discount, total, currency, status, payment_status, source,
            policy_version_id, version, created_at, updated_at
          ) VALUES (?, ?, ?, null, ?, ?, null, ?, ?, ?, 0, 0, ?, 'VND', ?, ?, 'google_sheet', null, 1, ?, ?)
        `).run(
          cleanOrderId,
          config.DEFAULT_TENANT_ID,
          canonicalShopId,
          customerName,
          customerPhone,
          address,
          JSON.stringify([{ name: items || 'Sản phẩm QuanNguyenS', quantity: 1 }]),
          totalAmount,
          totalAmount,
          orderDbStatus,
          orderPaymentStatus,
          now,
          now
        )
      } else if (existingOrder) {
        const needStatusUpdate = existingOrder.status !== orderDbStatus
        const needPhoneUpdate = !existingOrder.customer_phone && customerPhone
        const needPaymentUpdate = existingOrder.payment_status !== 'PAID' && isPaidOnSheet

        if (needStatusUpdate || needPhoneUpdate || needPaymentUpdate) {
          db.prepare(`
            UPDATE orders
            SET status = ?,
                payment_status = ?,
                customer_phone = COALESCE(NULLIF(customer_phone, ''), ?),
                updated_at = ?
            WHERE order_id = ?
          `).run(orderDbStatus, orderPaymentStatus, customerPhone, now, cleanOrderId)
        }
      }

      if (isDelivered) {
        const businessKey = `checkin:${cleanOrderId}`
        const existingJob = db.prepare(`SELECT id FROM jobs WHERE business_key = ?`).get(businessKey)
        if (!existingJob) {
          await this.handleDeliveryConfirmation(db, {
            orderId: cleanOrderId,
            customerName,
            customerPhone,
            items,
            channel,
            channelSenderId,
            carrier,
            trackingCode,
            totalAmount,
            confirmedBy: `google_sheet_poller (${fetchMethod})`,
          })
          processedCount++
        }
      }
    }

    return { status: 'SUCCEEDED', fetchMethod, rowsScanned: rows.length, processedCount }
  }

  static startPoller(db, intervalMs = config.GOOGLE_SHEET_POLL_INTERVAL_MS) {
    const creds = googleServiceAccount.getCredentials()

    if (!config.GOOGLE_SHEET_CSV_URL && !config.GOOGLE_SHEET_ID && !creds) {
      return null
    }

    const initialTimer = setTimeout(() => {
      this.pollGoogleSheet(db).catch((e) => console.error('Poller initial run error:', e.message))
    }, 5000)
    if (initialTimer && typeof initialTimer.unref === 'function') {
      initialTimer.unref()
    }

    const timerId = setInterval(() => {
      this.pollGoogleSheet(db).catch((e) => console.error('Poller tick error:', e.message))
    }, intervalMs)
    if (timerId && typeof timerId.unref === 'function') {
      timerId.unref()
    }

    return timerId
  }
}
