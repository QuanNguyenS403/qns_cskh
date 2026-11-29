/**
 * INVENTORY & ATOMIC STOCK LEDGER SERVICE (Blueprint §10.2, §11.2, Master Plan §1 Decision 2, §2 P0, §5)
 *
 * - Sổ kho nguyên tử theo biến thể (shop_id + sku + color_code + size) trong bảng `stock_balance` và `stock_movements`.
 * - Khi giữ hàng (reserveStock): giảm `available`, tăng `reserved`.
 * - Khi chốt đơn (consumeReservation): trừ `on_hand` thực tế và giải phóng `reserved` trong cùng giao dịch,
 *   đảm bảo tồn khả dụng `10 -> giữ 1 (9) -> chốt 1 (9)` không bao giờ bật ngược lại về 10!
 * - Khi khách hủy hoặc hết hạn TTL (releaseReservation): trả lại `available` về mức trước khi giữ.
 * - Khi biến thể hết hàng: tự động tìm tối đa 2 phương án thay thế có thật trong kho.
 */

import crypto from 'node:crypto'
import { CATALOG, getProductBySkuOrSlug } from '../catalog/products.js'
import { normalizeShopId } from '../config/env.js'

export class InventoryService {
  /**
   * Đảm bảo bảng stock_balance đã được khởi tạo từ CATALOG cho sản phẩm
   */
  static ensureLedgerSeeded(db, product, shopId = 'quannguyens_pijama') {
    if (!db || !product) return
    const canonicalShopId = normalizeShopId(shopId)
    const now = new Date().toISOString()

    try {
      const hasTable = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='stock_balance'`).get()
      if (!hasTable) return

      for (const variant of product.variants || []) {
        const colorCode = variant.colorCode || 'default'
        for (const s of variant.sizes || []) {
          const sizeKey = s.size.toUpperCase()
          const existing = db.prepare(`
            SELECT on_hand FROM stock_balance
            WHERE shop_id = ? AND sku = ? AND color_code = ? AND size = ?
          `).get(canonicalShopId, product.sku, colorCode, sizeKey)

          if (!existing) {
            const initialOnHand = s.stock || 0
            db.prepare(`
              INSERT INTO stock_balance (
                shop_id, sku, color_code, size, on_hand, reserved, available, updated_at
              ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)
            `).run(canonicalShopId, product.sku, colorCode, sizeKey, initialOnHand, initialOnHand, now)
          }
        }
      }
    } catch {}
  }

  /**
   * Tìm tối đa 2 phương án thay thế còn tồn thật khi biến thể khách chọn vừa hết hàng (Master Plan §9 Đợt 2)
   */
  static findAlternativeOptions(db, { sku, size = null, shopId = 'quannguyens_pijama' }) {
    const alternatives = []
    const currentProduct = getProductBySkuOrSlug(sku)

    // 1. Ưu tiên các size khác còn hàng của cùng mẫu hoặc mẫu khác cùng size
    for (const p of CATALOG) {
      this.ensureLedgerSeeded(db, p, shopId)
      for (const v of p.variants || []) {
        for (const s of v.sizes || []) {
          const isSameVariant = currentProduct && p.sku === currentProduct.sku && (!size || s.size.toUpperCase() === size.toUpperCase())
          if (isSameVariant) continue

          // Ưu tiên cùng size ở mẫu khác hoặc size liền kề ở cùng mẫu
          const check = this._computeVariantNumbers(db, {
            product: p,
            size: s.size,
            colorCode: v.colorCode,
            shopId,
          })
          if (check.availableStock > 0) {
            alternatives.push({
              sku: p.sku,
              name: p.name,
              colorCode: v.colorCode,
              colorLabel: v.colorLabel,
              size: s.size,
              price: p.price,
              availableStock: check.availableStock,
              reason: currentProduct && p.sku === currentProduct.sku
                ? `Cùng mẫu ${p.name}, size ${s.size} (còn ${check.availableStock} bộ)`
                : `Mẫu ${p.name} (${v.colorLabel}) size ${s.size} (còn ${check.availableStock} bộ)`,
            })
          }
        }
      }
    }

    // Sắp xếp ưu tiên cùng size khách cần trước, sau đó cùng mẫu
    alternatives.sort((a, b) => {
      const aSameSize = size && a.size.toUpperCase() === size.toUpperCase() ? 1 : 0
      const bSameSize = size && b.size.toUpperCase() === size.toUpperCase() ? 1 : 0
      if (aSameSize !== bSameSize) return bSameSize - aSameSize
      const aSameSku = currentProduct && a.sku === currentProduct.sku ? 1 : 0
      const bSameSku = currentProduct && b.sku === currentProduct.sku ? 1 : 0
      return bSameSku - aSameSku
    })

    return alternatives.slice(0, 2)
  }

  /**
   * Tính toán tồn thực (on_hand), đang giữ (reserved) và khả dụng (available) từ sổ kho
   */
  static _computeVariantNumbers(db, { product, size = null, colorCode = null, shopId = 'quannguyens_pijama' }) {
    const canonicalShopId = normalizeShopId(shopId)
    let onHandStock = 0
    let variantFound = false

    const hasLedgerTable = Boolean(
      db && db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='stock_balance'`).get()
    )

    for (const v of product.variants) {
      if (colorCode && v.colorCode !== colorCode) continue

      for (const s of v.sizes) {
        if (size && s.size.toUpperCase() !== size.toUpperCase()) continue
        variantFound = true

        if (hasLedgerTable) {
          const row = db.prepare(`
            SELECT on_hand FROM stock_balance
            WHERE shop_id = ? AND sku = ? AND color_code = ? AND size = ?
          `).get(canonicalShopId, product.sku, v.colorCode || 'default', s.size.toUpperCase())

          onHandStock += row ? row.on_hand : (s.stock || 0)
        } else {
          onHandStock += s.stock || 0
        }
      }
    }

    const now = new Date().toISOString()
    const reservationKey = size ? `${product.sku}:${size.toUpperCase()}` : product.sku

    // Tự động hết hạn các reservation đã quá TTL
    if (db) {
      try {
        db.prepare(`
          UPDATE reservations
          SET status = 'EXPIRED', updated_at = ?
          WHERE sku = ? AND status = 'ACTIVE' AND expires_at <= ?
        `).run(now, reservationKey, now)
      } catch {}
    }

    let reservedStock = 0
    if (db) {
      const reservedRow = size
        ? db.prepare(`
            SELECT SUM(quantity) as total_reserved
            FROM reservations
            WHERE sku = ? AND status = 'ACTIVE' AND expires_at > ?
          `).get(reservationKey, now)
        : db.prepare(`
            SELECT SUM(quantity) as total_reserved
            FROM reservations
            WHERE (sku = ? OR sku LIKE ?) AND status = 'ACTIVE' AND expires_at > ?
          `).get(product.sku, `${product.sku}:%`, now)

      reservedStock = reservedRow?.total_reserved || 0
    }

    const availableStock = Math.max(0, onHandStock - reservedStock)
    return { variantFound, onHandStock, reservedStock, availableStock }
  }

  /**
   * Kiểm tra số lượng tồn kho khả dụng thực tế
   */
  static checkAvailability(db, {
    sku,
    size = null,
    colorCode = null,
    quantity = 1,
    shopId = 'quannguyens_pijama',
  }) {
    const product = getProductBySkuOrSlug(sku)
    if (!product) {
      return {
        status: 'REJECTED',
        error_code: 'PRODUCT_NOT_FOUND',
        available: false,
        availableStock: 0,
        message: `Sản phẩm ${sku} không tồn tại trong danh mục`,
      }
    }

    this.ensureLedgerSeeded(db, product, shopId)

    const { variantFound, onHandStock, reservedStock, availableStock } = this._computeVariantNumbers(db, {
      product,
      size,
      colorCode,
      shopId,
    })

    if (!variantFound && (size || colorCode)) {
      const alternatives = this.findAlternativeOptions(db, { sku: product.sku, size, shopId })
      return {
        status: 'SUCCEEDED',
        available: false,
        availableStock: 0,
        totalStock: 0,
        reservedStock: 0,
        alternatives,
        message: `Biến thể size ${size || ''} màu ${colorCode || ''} hiện không có sẵn`,
      }
    }

    const isAvailable = availableStock >= quantity
    const alternatives = !isAvailable ? this.findAlternativeOptions(db, { sku: product.sku, size, shopId }) : []

    return {
      status: 'SUCCEEDED',
      sku: product.sku,
      size,
      colorCode,
      available: isAvailable,
      availableStock,
      totalStock: onHandStock,
      reservedStock,
      requestedQuantity: quantity,
      alternatives,
      message: isAvailable
        ? `Còn ${availableStock} sản phẩm khả dụng`
        : `Chỉ còn ${availableStock} sản phẩm khả dụng (yêu cầu ${quantity})`,
    }
  }

  /**
   * Giữ hàng có thời hạn (Atomic Reservation)
   */
  static reserveStock(db, {
    tenantId = 'quannguyens_corp',
    shopId = 'quannguyens_pijama',
    sku,
    size = null,
    colorCode = null,
    quantity = 1,
    ttlMinutes = 15,
  }) {
    const canonicalShopId = normalizeShopId(shopId)
    const check = this.checkAvailability(db, { sku, size, colorCode, quantity, shopId: canonicalShopId })
    if (!check.available) {
      return {
        status: 'REJECTED',
        error_code: 'INSUFFICIENT_STOCK',
        availableStock: check.availableStock,
        alternatives: check.alternatives || [],
        message: `Không đủ hàng để giữ. Hiện khả dụng: ${check.availableStock}, yêu cầu: ${quantity}`,
      }
    }

    const product = getProductBySkuOrSlug(check.sku)
    const resolvedColor = colorCode || product?.variants?.[0]?.colorCode || 'default'
    const resolvedSize = (size || product?.variants?.[0]?.sizes?.[0]?.size || 'S').toUpperCase()
    const reservationKey = size ? `${check.sku}:${resolvedSize}` : `${check.sku}:${resolvedSize}`
    const reservationId = `RES-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
    const now = new Date()
    const nowIso = now.toISOString()
    const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000).toISOString()

    db.prepare(`
      INSERT INTO reservations (
        id, reservation_id, tenant_id, shop_id, sku, quantity,
        status, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
    `).run(
      reservationId,
      reservationId,
      tenantId,
      canonicalShopId,
      size ? reservationKey : check.sku,
      quantity,
      expiresAt,
      nowIso,
      nowIso
    )

    // Cập nhật sổ kho stock_balance & ghi nhận stock_movements
    try {
      db.prepare(`
        UPDATE stock_balance
        SET reserved = reserved + ?,
            available = MAX(0, on_hand - (reserved + ?)),
            updated_at = ?
        WHERE shop_id = ? AND sku = ? AND color_code = ? AND size = ?
      `).run(quantity, quantity, nowIso, canonicalShopId, check.sku, resolvedColor, resolvedSize)

      db.prepare(`
        INSERT INTO stock_movements (
          id, shop_id, sku, color_code, size, movement_type, quantity_delta, reference_type, reference_id, created_at
        ) VALUES (?, ?, ?, ?, ?, 'RESERVE_HOLD', ?, 'reservation', ?, ?)
      `).run(
        `MOV-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        canonicalShopId,
        check.sku,
        resolvedColor,
        resolvedSize,
        -quantity,
        reservationId,
        nowIso
      )
    } catch {}

    return {
      status: 'SUCCEEDED',
      reservation_id: reservationId,
      sku: check.sku,
      size: resolvedSize,
      colorCode: resolvedColor,
      quantity,
      expires_at: expiresAt,
      ttl_minutes: ttlMinutes,
      evidence_ref: `reservation:${reservationId}`,
    }
  }

  /**
   * Tiêu thụ phiếu giữ hàng VÀ trừ tồn thực (on_hand) nguyên tử khi chốt đơn thành công
   * Đảm bảo: Ban đầu 10 -> Giữ 1 (Khả dụng 9) -> Chốt đơn 1 (Tồn thực 9, Đang giữ 0, Khả dụng 9)
   */
  static consumeReservation(db, reservationId, orderId) {
    const now = new Date().toISOString()
    const resRow = db.prepare(`
      SELECT * FROM reservations WHERE reservation_id = ? AND status = 'ACTIVE'
    `).get(reservationId)

    if (!resRow) {
      return false
    }

    const info = db.prepare(`
      UPDATE reservations
      SET status = 'CONSUMED', order_id = ?, updated_at = ?
      WHERE reservation_id = ? AND status = 'ACTIVE'
    `).run(orderId, now, reservationId)

    if (info.changes > 0) {
      const [rawSku, rawSize] = String(resRow.sku).split(':')
      const product = getProductBySkuOrSlug(rawSku)
      if (product) {
        const canonicalShopId = normalizeShopId(resRow.shop_id)
        this.ensureLedgerSeeded(db, product, canonicalShopId)
        const targetColor = product.variants?.[0]?.colorCode || 'default'
        const targetSize = (rawSize || product.variants?.[0]?.sizes?.[0]?.size || 'S').toUpperCase()
        const qty = resRow.quantity || 1

        try {
          db.prepare(`
            UPDATE stock_balance
            SET on_hand = MAX(0, on_hand - ?),
                reserved = MAX(0, reserved - ?),
                available = MAX(0, (on_hand - ?) - MAX(0, reserved - ?)),
                updated_at = ?
            WHERE shop_id = ? AND sku = ? AND color_code = ? AND size = ?
          `).run(qty, qty, qty, qty, now, canonicalShopId, product.sku, targetColor, targetSize)

          db.prepare(`
            INSERT INTO stock_movements (
              id, shop_id, sku, color_code, size, movement_type, quantity_delta, reference_type, reference_id, created_at
            ) VALUES (?, ?, ?, ?, ?, 'SALE_COMMIT', ?, 'order', ?, ?)
          `).run(
            `MOV-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            canonicalShopId,
            product.sku,
            targetColor,
            targetSize,
            -qty,
            orderId || reservationId,
            now
          )
        } catch {}
      }
      return true
    }

    return false
  }

  /**
   * Giải phóng phiếu giữ hàng khi khách hủy hoặc hết hạn
   */
  static releaseReservation(db, reservationId) {
    const now = new Date().toISOString()
    const resRow = db.prepare(`
      SELECT * FROM reservations WHERE reservation_id = ? AND status = 'ACTIVE'
    `).get(reservationId)

    const info = db.prepare(`
      UPDATE reservations
      SET status = 'RELEASED', updated_at = ?
      WHERE reservation_id = ? AND status = 'ACTIVE'
    `).run(now, reservationId)

    if (info.changes > 0 && resRow) {
      const [rawSku, rawSize] = String(resRow.sku).split(':')
      const product = getProductBySkuOrSlug(rawSku)
      if (product) {
        const canonicalShopId = normalizeShopId(resRow.shop_id)
        const targetColor = product.variants?.[0]?.colorCode || 'default'
        const targetSize = (rawSize || product.variants?.[0]?.sizes?.[0]?.size || 'S').toUpperCase()
        const qty = resRow.quantity || 1
        try {
          db.prepare(`
            UPDATE stock_balance
            SET reserved = MAX(0, reserved - ?),
                available = MAX(0, on_hand - MAX(0, reserved - ?)),
                updated_at = ?
            WHERE shop_id = ? AND sku = ? AND color_code = ? AND size = ?
          `).run(qty, qty, now, canonicalShopId, product.sku, targetColor, targetSize)

          db.prepare(`
            INSERT INTO stock_movements (
              id, shop_id, sku, color_code, size, movement_type, quantity_delta, reference_type, reference_id, created_at
            ) VALUES (?, ?, ?, ?, ?, 'RESERVE_RELEASE', ?, 'reservation', ?, ?)
          `).run(
            `MOV-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            canonicalShopId,
            product.sku,
            targetColor,
            targetSize,
            qty,
            reservationId,
            now
          )
        } catch {}
      }
    }

    return info.changes > 0
  }
}
