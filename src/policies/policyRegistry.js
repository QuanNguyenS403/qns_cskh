/**
 * POLICY REGISTRY & VERSIONING (Blueprint §8, §16.2, Gates B04, T07, T42, Master Plan §2 P0 Row 51)
 *
 * - Quản lý phiên bản chính sách: DRAFT vs APPROVED.
 * - Chuẩn hóa tra cứu shopId thống nhất giữa `quannguyens_pijama` và alias `quannguyens`.
 * - Chính sách chưa APPROVED (hoặc đang DRAFT) thì không được nhắc như quyền lợi đang áp dụng (B04, T07).
 * - Đóng băng chính sách vào snapshot tại thời điểm tạo đơn/quote (T42): Đơn cũ luôn giữ quyền đã cam kết.
 */

import crypto from 'node:crypto'
import { config } from '../config/env.js'

export const POLICY_TYPES = {
  SHIPPING: 'shipping',
  RETURNS: 'returns',
  PRICING: 'pricing',
  PRIVACY: 'privacy',
  COD_INSPECTION: 'cod_inspection',
}

function getCandidateShopIds(shopId) {
  const primary = shopId || config.DEFAULT_SHOP_ID || 'quannguyens_pijama'
  const candidates = [primary]
  if (primary === 'quannguyens_pijama') candidates.push('quannguyens')
  else if (primary === 'quannguyens') candidates.push('quannguyens_pijama')
  return candidates
}

/**
 * Đăng ký hoặc cập nhật một phiên bản chính sách
 */
export function registerPolicy(db, {
  tenantId = 'default',
  shopId = config.DEFAULT_SHOP_ID,
  policyType,
  version,
  effectiveDate = new Date().toISOString(),
  status = 'DRAFT', // DRAFT | APPROVED
  content,
  approvedBy = null,
}) {
  if (!policyType || !version || !content) {
    throw new Error('policyType, version và content là bắt buộc')
  }

  const id = `POL-${shopId}-${policyType}-${version}`
  const now = new Date().toISOString()
  const contentJson = typeof content === 'string' ? content : JSON.stringify(content)
  const approvedAt = status === 'APPROVED' ? (approvedBy ? now : null) : null

  const stmt = db.prepare(`
    INSERT INTO policy_versions (
      id, tenant_id, shop_id, policy_type, version, effective_date,
      status, content_json, approved_by, approved_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(shop_id, policy_type, version) DO UPDATE SET
      effective_date = excluded.effective_date,
      status = excluded.status,
      content_json = excluded.content_json,
      approved_by = excluded.approved_by,
      approved_at = excluded.approved_at
  `)

  stmt.run(
    id,
    tenantId,
    shopId,
    policyType,
    version,
    effectiveDate,
    status,
    contentJson,
    approvedBy,
    approvedAt,
    now
  )

  return {
    id,
    policyType,
    version,
    status,
    effectiveDate,
    content,
  }
}

/**
 * Phê duyệt chính sách (Chuyển từ DRAFT -> APPROVED)
 */
export function approvePolicy(db, { shopId = config.DEFAULT_SHOP_ID, policyType, version, approvedBy }) {
  if (!approvedBy) {
    throw new Error('approvedBy là bắt buộc khi duyệt chính sách')
  }

  const now = new Date().toISOString()
  const stmt = db.prepare(`
    UPDATE policy_versions
    SET status = 'APPROVED', approved_by = ?, approved_at = ?
    WHERE shop_id = ? AND policy_type = ? AND version = ?
  `)

  const info = stmt.run(approvedBy, now, shopId, policyType, version)
  if (info.changes === 0) {
    throw new Error(`Không tìm thấy chính sách ${policyType} phiên bản ${version} để duyệt`)
  }

  return { shopId, policyType, version, status: 'APPROVED', approvedBy, approvedAt: now }
}

/**
 * Lấy chính sách đang ĐÃ DUYỆT (APPROVED) và có hiệu lực mới nhất
 */
export function getApprovedPolicy(db, { shopId = config.DEFAULT_SHOP_ID, policyType }) {
  if (!db) return null
  const now = new Date().toISOString()
  const candidates = getCandidateShopIds(shopId)

  for (const candidateShopId of candidates) {
    // Nếu shopId truyền vào đã có bất kỳ bản ghi nào của policyType này (kể cả DRAFT), không tự nhảy sang alias khác
    const anyVersionForShop = db.prepare(`
      SELECT 1 FROM policy_versions WHERE shop_id = ? AND policy_type = ? LIMIT 1
    `).get(candidateShopId, policyType)

    const row = db.prepare(`
      SELECT * FROM policy_versions
      WHERE shop_id = ? AND policy_type = ? AND status = 'APPROVED' AND effective_date <= ?
      ORDER BY effective_date DESC, created_at DESC, version DESC, id DESC
      LIMIT 1
    `).get(candidateShopId, policyType, now)

    if (row) {
      return {
        id: row.id,
        tenantId: row.tenant_id,
        shopId: row.shop_id,
        policyType: row.policy_type,
        version: row.version,
        effectiveDate: row.effective_date,
        status: row.status,
        content: JSON.parse(row.content_json),
        approvedBy: row.approved_by,
        approvedAt: row.approved_at,
      }
    }

    if (anyVersionForShop) {
      // ShopId này chỉ có bản DRAFT (chưa duyệt) -> trả về null đúng chuẩn Gate T07
      return null
    }
  }

  return null
}

/**
 * Lấy tất cả các chính sách đã duyệt hiện hành của shop
 */
export function getAllApprovedPolicies(db, shopId = config.DEFAULT_SHOP_ID) {
  const types = Object.values(POLICY_TYPES)
  const policies = {}
  for (const t of types) {
    policies[t] = getApprovedPolicy(db, { shopId, policyType: t })
  }
  return policies
}

/**
 * Lấy chi tiết phiên bản chính sách cụ thể (bất kể trạng thái)
 */
export function getPolicyVersion(db, { shopId = config.DEFAULT_SHOP_ID, policyType, version }) {
  for (const candidateShopId of getCandidateShopIds(shopId)) {
    const row = db.prepare(`
      SELECT * FROM policy_versions
      WHERE shop_id = ? AND policy_type = ? AND version = ?
    `).get(candidateShopId, policyType, version)

    if (row) {
      return {
        id: row.id,
        tenantId: row.tenant_id,
        shopId: row.shop_id,
        policyType: row.policy_type,
        version: row.version,
        effectiveDate: row.effective_date,
        status: row.status,
        content: JSON.parse(row.content_json),
        approvedBy: row.approved_by,
        approvedAt: row.approved_at,
      }
    }
  }

  return null
}

/**
 * Đóng băng chính sách thành Snapshot gắn liền với Đơn hàng / Báo giá (T42)
 */
export function createPolicySnapshot(db, {
  tenantId = 'default',
  shopId = config.DEFAULT_SHOP_ID,
  orderId = null,
  quoteId = null,
}) {
  const approvedPolicies = getAllApprovedPolicies(db, shopId)
  const snapshotId = `SNAP-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
  const now = new Date().toISOString()
  const snapshotData = {
    snapshotId,
    shopId,
    createdAt: now,
    policies: approvedPolicies,
  }

  db.prepare(`
    INSERT INTO policy_snapshots (id, tenant_id, shop_id, order_id, quote_id, snapshot_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    snapshotId,
    tenantId,
    shopId,
    orderId,
    quoteId,
    JSON.stringify(snapshotData),
    now
  )

  return snapshotData
}

/**
 * Lấy snapshot chính sách của đơn hàng hoặc mã snapshot
 */
export function getPolicySnapshot(db, { snapshotId = null, orderId = null }) {
  let row = null
  if (snapshotId) {
    row = db.prepare(`SELECT * FROM policy_snapshots WHERE id = ?`).get(snapshotId)
  } else if (orderId) {
    row = db.prepare(`SELECT * FROM policy_snapshots WHERE order_id = ? ORDER BY created_at DESC LIMIT 1`).get(orderId)
  }

  if (!row) return null

  return JSON.parse(row.snapshot_json)
}

/**
 * Đánh giá điều khoản đơn hàng dựa trên Snapshot (T42)
 */
export function getApplicableOrderPolicy(db, { orderId, policyType, shopId = config.DEFAULT_SHOP_ID }) {
  if (orderId) {
    const snapshot = getPolicySnapshot(db, { orderId })
    if (snapshot && snapshot.policies && snapshot.policies[policyType]) {
      return {
        source: 'order_snapshot',
        snapshotId: snapshot.snapshotId,
        policy: snapshot.policies[policyType],
      }
    }
  }

  const currentApproved = getApprovedPolicy(db, { shopId, policyType })
  return {
    source: 'current_approved',
    snapshotId: null,
    policy: currentApproved,
  }
}

/**
 * Khởi tạo dữ liệu chính sách mặc định cho QuanNguyenS
 */
export function seedDefaultPolicies(db, shopId = config.DEFAULT_SHOP_ID, approved = true) {
  const status = approved ? 'APPROVED' : 'DRAFT'
  const approvedBy = approved ? 'shop_owner_quan' : null

  registerPolicy(db, {
    shopId,
    policyType: POLICY_TYPES.RETURNS,
    version: 'v1.0',
    status,
    approvedBy,
    content: {
      exchangeWindowDays: 7,
      returnWindowDays: 7,
      conditions: [
        'Sản phẩm còn nguyên tem mác, chưa qua giặt ủi hoặc sử dụng',
        'Còn nguyên hóa đơn hoặc mã đơn hàng đối chiếu',
        'Không có mùi lạ, không dơ bẩn hoặc rách hỏng do tác động ngoài',
      ],
      shippingFeePayer: {
        defectiveOrWrongItem: 'shop_pays_100',
        defectiveReturnCarrier: 'Viettel Post',
        defectiveReturnCarrierRule: 'Bắt buộc hoàn sản phẩm theo đơn vị vận chuyển Viettel Post, nếu sử dụng đơn vị vận chuyển khác thì shop xin phép thu phí ship của bạn.',
        sizeExchangePreference: 'customer_or_shared',
      },
      refundProcessingDays: 3,
    },
  })

  registerPolicy(db, {
    shopId,
    policyType: POLICY_TYPES.SHIPPING,
    version: 'v1.0',
    status,
    approvedBy,
    content: {
      standardShippingFee: 30000,
      freeshipThreshold: 500000,
      deliveryEstimateDays: {
        hanoi_hcm: '1–2 ngày làm việc',
        provinces: '2–4 ngày làm việc',
      },
      carrier: 'Viettel Post',
    },
  })

  registerPolicy(db, {
    shopId,
    policyType: POLICY_TYPES.PRICING,
    version: 'v1.0',
    status,
    approvedBy,
    content: {
      bankTransferDiscountPct: 5,
      quoteTtlMinutes: 30,
      currency: 'VND',
    },
  })

  registerPolicy(db, {
    shopId,
    policyType: POLICY_TYPES.COD_INSPECTION,
    version: 'v1.0',
    status: 'APPROVED',
    approvedBy: 'shop_owner_quan',
    content: {
      allowInspection: true,
      inspectionCondition: 'Đồng kiểm ngoại quan: Được mở gói kiểm tra mẫu mã, số lượng và màu sắc trước khi thanh toán. Không thử đồ.',
    },
  })

  registerPolicy(db, {
    shopId,
    policyType: POLICY_TYPES.PRIVACY,
    version: 'v1.0',
    status: 'APPROVED',
    approvedBy: 'shop_owner_quan',
    content: {
      dataRetentionDays: 365,
      measurementRetentionRequiresConsent: true,
      allowDataPurgeRequest: true,
      marketingRequiresOptIn: true,
    },
  })
}
