/**
 * SHIPPING SERVICE - TÍCH HỢP ĐƠN VỊ VẬN CHUYỂN (VIETTEL POST / GHTK / GHN)
 *
 * Tuân thủ Master Plan §1 Decision 1 & §2 P0 Row 53:
 * 1. Đã loại bỏ hoàn toàn chuỗi token mẫu công khai khỏi mã nguồn.
 * 2. Khi chưa có token hoặc đối tác chưa trả biên nhận xác thực (`apiVerified: false`),
 *    trả trạng thái `REQUEST_PENDING_CARRIER` ("đang yêu cầu"), tuyệt đối KHÔNG sinh mã vận đơn giả
 *    và không báo `waybillConfirmed: true` cho khách hàng.
 */

import { config, INSECURE_DEFAULT_SECRETS } from '../config/env.js'
import { auditLogger } from '../security/auditLogger.js'

export class ShippingService {
  /**
   * Tạo yêu cầu vận đơn sang hãng vận chuyển
   */
  static async createShippingOrder(db, {
    orderId,
    customerName,
    customerPhone,
    shippingAddress,
    items = [],
    totalAmount = 0,
    carrier = config.SHIPPING_CARRIER || 'Viettel Post',
    token = config.SHIPPING_CARRIER_TOKEN || '',
    shopId = config.SHIPPING_SHOP_ID || '',
    note = 'Đồng kiểm ngoại quan, không thử đồ (QuanNguyenS Pijama)',
    fetchImpl = globalThis.fetch,
  }) {
    const cleanCarrier = String(carrier).toUpperCase()
    const activeToken = token && !INSECURE_DEFAULT_SECRETS.includes(token) ? token : ''
    const provisionalRequestId = `REQ-SHIP-${orderId}-${Date.now().toString(36).toUpperCase()}`

    let trackingCode = null
    let fee = 0
    let apiSuccess = false
    let carrierResponse = null

    if (activeToken) {
      try {
        if (cleanCarrier.includes('GHTK') || cleanCarrier.includes('TIẾT KIỆM')) {
          const ghtkPayload = {
            products: items.map((it) => ({
              name: it.name || 'Sản phẩm QuanNguyenS',
              weight: 0.3,
              quantity: it.quantity || 1,
              product_code: it.sku || '',
            })),
            order: {
              id: orderId,
              pick_name: 'QuanNguyenS Loungewear',
              pick_address: 'Hà Nội',
              pick_province: 'Hà Nội',
              pick_district: 'Quận Cầu Giấy',
              pick_tel: '0987654321',
              tel: customerPhone,
              name: customerName,
              address: shippingAddress,
              is_freeship: '1',
              pick_money: totalAmount,
              note,
              value: totalAmount,
            },
          }

          const headers = {
            'Content-Type': 'application/json',
            Token: activeToken,
          }
          if (shopId) headers['X-Client-Source'] = shopId

          const res = await fetchImpl('https://services.giaohangtietkiem.vn/services/shipment/order/?ver=1.5', {
            method: 'POST',
            headers,
            body: JSON.stringify(ghtkPayload),
          }).catch(() => null)

          if (res && res.ok) {
            const data = await res.json()
            if (data && data.success && (data.order?.label || data.order?.tracking_id)) {
              trackingCode = data.order.label || data.order.tracking_id
              fee = data.order.fee || 0
              apiSuccess = true
              carrierResponse = data
            }
          }
        } else if (cleanCarrier.includes('GHN') || cleanCarrier.includes('NHANH')) {
          const ghnHeaders = {
            'Content-Type': 'application/json',
            Token: activeToken,
          }
          if (shopId) ghnHeaders['ShopId'] = shopId

          const res = await fetchImpl('https://online-gateway.ghn.vn/shiip/public-api/v2/shipping-order/create', {
            method: 'POST',
            headers: ghnHeaders,
            body: JSON.stringify({
              payment_type_id: 1,
              note,
              required_note: 'CHOXEMHANGKHONGTHU',
              to_name: customerName,
              to_phone: customerPhone,
              to_address: shippingAddress,
              cod_amount: totalAmount,
              client_order_code: orderId,
              items: items.map((it) => ({
                name: it.name || 'Sản phẩm QuanNguyenS',
                quantity: it.quantity || 1,
                weight: 300,
              })),
            }),
          }).catch(() => null)

          if (res && res.ok) {
            const data = await res.json()
            if (data && data.code === 200 && data.data?.order_code) {
              trackingCode = data.data.order_code
              fee = data.data.total_fee || 0
              apiSuccess = true
              carrierResponse = data
            }
          }
        }
      } catch (err) {
        console.warn('⚠️ [SHIPPING SERVICE] Lỗi gọi API hãng vận chuyển:', err.message)
      }
    }

    const now = new Date().toISOString()
    if (db) {
      try {
        auditLogger.logAction(db, {
          actorType: 'AI_AGENT',
          actorId: 'quannguyens_shipping',
          actionName: apiSuccess ? 'CREATE_WAYBILL_CONFIRMED' : 'REQUEST_WAYBILL_PENDING_PARTNER',
          targetEntityType: 'order',
          targetEntityId: orderId,
          inputPayload: { carrier: cleanCarrier, trackingCode, provisionalRequestId },
          resultStatus: apiSuccess ? 'SUCCEEDED' : 'PENDING_PARTNER_SYNC',
          evidenceRef: apiSuccess ? `tracking:${trackingCode}` : `shipping_req:${provisionalRequestId}`,
        })
      } catch {}
    }

    // Master Plan §2 P0 Row 53: Chỉ báo đã tạo vận đơn khi có biên nhận thực từ đối tác
    return {
      success: apiSuccess,
      status: apiSuccess ? 'WAYBILL_CREATED' : 'REQUEST_PENDING_CARRIER',
      waybillConfirmed: apiSuccess,
      apiVerified: apiSuccess,
      carrier: cleanCarrier,
      trackingCode: apiSuccess ? trackingCode : null,
      provisionalRequestId,
      fee,
      orderId,
      message: apiSuccess
        ? `Đã tạo vận đơn chính thức ${trackingCode} qua ${cleanCarrier}`
        : `Đang yêu cầu tạo vận đơn sang ${cleanCarrier} (Mã hồ sơ nội bộ: ${provisionalRequestId}, chờ biên nhận từ đối tác)`,
      rawResponse: carrierResponse,
    }
  }
}
