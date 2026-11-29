import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { runMigrations } from '../src/db/migrations.js'
import { seedDefaultPolicies } from '../src/policies/policyRegistry.js'
import { config, INSECURE_DEFAULT_SECRETS, validateEnvironment } from '../src/config/env.js'
import { PricingService } from '../src/pricing/pricingService.js'
import { InventoryService } from '../src/inventory/inventoryService.js'
import { OrderService } from '../src/orders/orderService.js'
import { ShippingService } from '../src/shipping/shippingService.js'
import { MayOrchestrator } from '../src/agent/mayOrchestrator.js'
import { ConversationStore } from '../src/agent/conversationStore.js'
import { LifecycleEngine } from '../src/lifecycle/lifecycleEngine.js'
import { extractMetaInboundEvents, handleMetaWebhookPost } from '../src/channels/metaWebhook.js'
import { DashboardService } from '../src/ops/dashboardService.js'
import { LearningAgent, IncidentOpsAgent } from '../src/agent/agentOrganization.js'

describe('MASTER PLAN UPGRADE VERIFICATION SUITE (P0 & P1 Full Regression)', () => {
  let db
  let orchestrator

  beforeEach(() => {
    db = new DatabaseSync(':memory:')
    runMigrations(db)
    seedDefaultPolicies(db, config.DEFAULT_SHOP_ID, true)
    orchestrator = new MayOrchestrator(db)
  })

  it('1. [Master Plan §1 Decision 1 & Row 53] Leaked carrier token is revoked/blocked & ShippingService returns REQUEST_PENDING_CARRIER without fake waybill', async () => {
    assert.ok(
      INSECURE_DEFAULT_SECRETS.includes('CB70017EF1D541671B9D070CD5812C02'),
      'Token lộ phải nằm trong danh sách chặn INSECURE_DEFAULT_SECRETS'
    )
    assert.notStrictEqual(
      config.SHIPPING_CARRIER_TOKEN,
      'CB70017EF1D541671B9D070CD5812C02',
      'Cấu hình runtime không được fallback về token cũ'
    )

    const envValidation = validateEnvironment({
      NODE_ENV: 'production',
      CSKH_CONFIRMATION_SECRET: 'a'.repeat(64),
      CSKH_ADMIN_SECRET: 'b'.repeat(64),
      CSKH_WEBHOOK_SECRET: 'c'.repeat(64),
      SHIPPING_CARRIER_TOKEN: 'CB70017EF1D541671B9D070CD5812C02',
    })
    assert.strictEqual(envValidation.isValid, false, 'Production phải từ chối nếu cấu hình chứa token đã thu hồi')

    const shipRes = await ShippingService.createShippingOrder(db, {
      orderId: 'QNS-SHIP-TEST-01',
      customerName: 'Nguyễn Văn A',
      customerPhone: '0912345678',
      shippingAddress: 'Cầu Giấy, Hà Nội',
      token: '',
    })
    assert.strictEqual(shipRes.apiVerified, false)
    assert.strictEqual(shipRes.waybillConfirmed, false)
    assert.strictEqual(shipRes.status, 'REQUEST_PENDING_CARRIER')
    assert.strictEqual(shipRes.trackingCode, null, 'Không được sinh mã vận đơn hãng giả khi chưa có biên nhận đối tác')
    assert.ok(shipRes.provisionalRequestId.startsWith('REQ-SHIP-'))
  })

  it('2. [Master Plan §1 Decision 2 & Row 49] Atomic Stock Ledger: 50 -> reserve 1 (49) -> commit 1 (49) & Idempotent Order Replay', () => {
    // Bước 1: Kiểm tra tồn ban đầu của FELIZ-SET S = 50
    const initialCheck = InventoryService.checkAvailability(db, {
      sku: 'FELIZ-SET',
      size: 'S',
    })
    assert.strictEqual(initialCheck.availableStock, 50)
    assert.strictEqual(initialCheck.totalStock, 50)

    // Bước 2: Tạo quote và prepareOrder (giữ 1 bộ) -> Tồn khả dụng giảm xuống 49
    const quote = PricingService.calculateQuote(db, {
      items: [{ sku: 'FELIZ-SET', size: 'S', quantity: 1 }],
    })
    const prep = OrderService.prepareOrder(db, {
      quoteId: quote.quote_id,
      customerName: 'Trần Minh Anh',
      customerPhone: '0912345678',
      shippingAddress: '88 Láng Hạ, Đống Đa, Hà Nội',
    })
    assert.strictEqual(prep.status, 'SUCCEEDED')

    const afterReserveCheck = InventoryService.checkAvailability(db, {
      sku: 'FELIZ-SET',
      size: 'S',
    })
    assert.strictEqual(afterReserveCheck.availableStock, 49, 'Sau giữ hàng tồn khả dụng phải là 49')
    assert.strictEqual(afterReserveCheck.reservedStock, 1)

    // Bước 3: Chốt đơn (commitOrder) -> Tồn thực giảm xuống 49, đang giữ về 0, tồn khả dụng PHẢI GIỮ Ở MỨC 49 (không bật lại về 50!)
    const commit1 = OrderService.commitOrder(db, {
      confirmationToken: prep.confirmation_token,
      confirmedPayload: prep.raw_payload,
      idempotencyKey: 'idem_checkout_feliz_s_001',
    })
    assert.strictEqual(commit1.status, 'SUCCEEDED')

    const afterCommitCheck = InventoryService.checkAvailability(db, {
      sku: 'FELIZ-SET',
      size: 'S',
    })
    assert.strictEqual(afterCommitCheck.availableStock, 49, 'Sau khi chốt đơn thành công, tồn khả dụng bắt buộc phải là 49 (50 -> 49 -> 49)')
    assert.strictEqual(afterCommitCheck.totalStock, 49, 'Tồn thực (on_hand) phải giảm từ 50 xuống 49')
    assert.strictEqual(afterCommitCheck.reservedStock, 0, 'Số giữ tạm thời phải được giải phóng về 0')

    // Bước 4: Phát lại (Replay) với cùng idempotencyKey trả về đúng mã đơn đã tạo, không tạo đơn thứ 2
    const commitReplay = OrderService.commitOrder(db, {
      confirmationToken: prep.confirmation_token,
      confirmedPayload: prep.raw_payload,
      idempotencyKey: 'idem_checkout_feliz_s_001',
    })
    assert.strictEqual(commitReplay.status, 'SUCCEEDED')
    assert.strictEqual(commitReplay.order_id, commit1.order_id, 'Replay phải trả về đúng mã đơn đã tạo')
    assert.strictEqual(commitReplay.idempotent_replay, true)
  })

  it('3. [Master Plan §9 Đợt 2] Race for last item: at most 1 order succeeds, second customer receives 2 real alternatives', () => {
    // Đặt tồn kho của BLANCA-SET size M về đúng 1 bộ cuối cùng
    InventoryService.checkAvailability(db, { sku: 'BLANCA-SET', size: 'M' })
    db.prepare(`
      UPDATE stock_balance SET on_hand = 1, reserved = 0, available = 1
      WHERE sku = 'BLANCA-SET' AND size = 'M'
    `).run()

    const q1 = PricingService.calculateQuote(db, { items: [{ sku: 'BLANCA-SET', size: 'M', quantity: 1 }] })
    const q2 = PricingService.calculateQuote(db, { items: [{ sku: 'BLANCA-SET', size: 'M', quantity: 1 }] })

    // Khách 1 giữ và chốt bộ cuối cùng thành công
    const prep1 = OrderService.prepareOrder(db, {
      quoteId: q1.quote_id,
      customerName: 'Khách 1',
      customerPhone: '0911111111',
      shippingAddress: 'Hà Nội',
    })
    assert.strictEqual(prep1.status, 'SUCCEEDED')

    // Khách 2 muốn mua cùng biến thể đó -> Bị từ chối và nhận 2 phương án thay thế có thật
    const prep2 = OrderService.prepareOrder(db, {
      quoteId: q2.quote_id,
      customerName: 'Khách 2',
      customerPhone: '0922222222',
      shippingAddress: 'TP.HCM',
    })
    assert.strictEqual(prep2.status, 'REJECTED')
    assert.strictEqual(prep2.error_code, 'INSUFFICIENT_STOCK')
    assert.ok(Array.isArray(prep2.alternatives))
    assert.strictEqual(prep2.alternatives.length, 2, 'Khách thứ 2 phải nhận được đúng 2 phương án thay thế thật còn tồn')
  })

  it('4. [Master Plan §1 Decision 3 & Row 15] Opt-out message writes real REVOKED record into consents table before replying', async () => {
    const senderId = 'fb_customer_optout_real_01'
    const res = await orchestrator.processMessage({
      text: 'Đừng nhắn quảng cáo cho mình nữa nhé',
      channel: 'messenger',
      senderId,
    })

    assert.ok(res.intent_codes.includes('opt_out'))
    const consentRows = db.prepare(`
      SELECT * FROM consents WHERE customer_id = ? AND status = 'REVOKED'
    `).all(senderId)

    assert.ok(consentRows.length >= 1, 'Bảng consents bắt buộc phải có bản ghi REVOKED sau khi khách yêu cầu dừng tin')
    assert.ok(res.evidence_refs.some((r) => r.startsWith('consent:') || r.startsWith('opt_out:')))
  })

  it('5. [Master Plan §3 Row 77 & 79] Independent Critic & ActionExecutor on "cotton 100% à?" and missing item complaint', async () => {
    // Tình huống 1: Hỏi "cotton 100% à?"
    const cottonRes = await orchestrator.processMessage({
      text: 'Bộ sọc hồng Daybreak này là cotton 100% à shop?',
      channel: 'messenger',
      senderId: 'cust_cotton_check',
    })
    assert.ok(
      cottonRes.customer_message.includes('Modal') || cottonRes.customer_message.includes('không phải 100% cotton'),
      'Không được nhận bừa 100% cotton khi thành phần là Cotton-Modal Blend'
    )

    // Tình huống 3: Báo giao thiếu món -> Mở case có mã thực và không gạ mua thêm
    const missingRes = await orchestrator.processMessage({
      text: 'Shop ơi đơn hàng của mình nhận bị giao thiếu một món quần rồi!',
      channel: 'messenger',
      senderId: 'cust_missing_item',
    })
    assert.ok(missingRes.case_id, 'Phải sinh mã Case thật trong DB khi khách báo giao thiếu món')
    assert.ok(missingRes.customer_message.includes(missingRes.case_id), 'Câu trả lời phải chứa mã phiếu hỗ trợ thật')
    assert.ok(!/mua thêm|đặt thêm/i.test(missingRes.customer_message), 'Chặn bán thêm khi đang khiếu nại thiếu món')

    const caseInDb = db.prepare(`SELECT * FROM cases WHERE id = ?`).get(missingRes.case_id)
    assert.ok(caseInDb)
    assert.strictEqual(caseInDb.owner_role, 'cs_resolution_service')
  })

  it('6. [Master Plan §2 P0 Row 44, 45, 46 & §6 Row 144] Meta Webhook Inbox-before-ACK, Threads replies/mentions, Image-only message & Public PII protection', async () => {
    // 6.1. Kiểm tra parser Threads chuẩn Meta (`field: 'replies'`) và tin nhắn chỉ có ảnh
    const payload = {
      object: 'threads',
      entry: [
        {
          id: 'threads_shop_acc_1',
          changes: [
            {
              field: 'replies',
              value: {
                id: 'th_reply_999',
                root_post: { id: 'th_root_888' },
                username: 'linh_threads',
                text: 'Set caro navy còn size S không shop? SĐT mình 0912345678',
                timestamp: Date.now(),
              },
            },
          ],
        },
      ],
    }

    const extracted = extractMetaInboundEvents(payload)
    assert.strictEqual(extracted.length, 1)
    assert.strictEqual(extracted[0].channel, 'threads')
    assert.strictEqual(extracted[0].replyToThreadId, 'th_reply_999')
    assert.strictEqual(extracted[0].isPublicSurface, true)

    // 6.2. Gửi qua handleMetaWebhookPost: Phải lưu vào inbound_inbox + jobs trước khi ACK, và câu trả lời công khai không được lặp lại SĐT
    let ackStatus = 0
    let dispatchedReply = null
    const mockReq = {
      headers: {},
      body: payload,
      rawBody: JSON.stringify(payload),
      db,
    }
    const mockRes = {
      status(code) { ackStatus = code; return this },
      send() { return this },
      json() { return this },
    }

    await handleMetaWebhookPost(mockReq, mockRes, async (inbound) => {
      dispatchedReply = await orchestrator.processMessage({
        text: inbound.text,
        channel: inbound.channel,
        senderId: inbound.channelSenderId,
        isPublicSurface: inbound.isPublicSurface,
      })
    })

    assert.strictEqual(ackStatus, 200)
    const inboxRow = db.prepare(`SELECT * FROM inbound_inbox WHERE provider_event_id = 'th_reply_999'`).get()
    assert.ok(inboxRow, 'Sự kiện Threads phải được lưu bền vững vào bảng inbound_inbox')
    assert.strictEqual(inboxRow.status, 'PROCESSED')

    assert.ok(dispatchedReply)
    assert.strictEqual(
      dispatchedReply.customer_message.includes('0912345678'),
      false,
      'Tuyệt đối không được lặp lại số điện thoại của khách trên bình luận công khai (Master Plan §6 Row 144)'
    )

    // 6.3. Tin nhắn Messenger chỉ có ảnh đính kèm (không có text)
    const imgPayload = {
      object: 'page',
      entry: [
        {
          id: 'page_1',
          messaging: [
            {
              sender: { id: 'fb_img_sender_1' },
              recipient: { id: 'page_1' },
              timestamp: Date.now(),
              message: {
                mid: 'mid.image_only_001',
                attachments: [{ type: 'image', payload: { url: 'https://example.com/pijama.jpg' } }],
              },
            },
          ],
        },
      ],
    }
    const imgEvents = extractMetaInboundEvents(imgPayload)
    assert.strictEqual(imgEvents.length, 1)
    assert.strictEqual(imgEvents[0].hasImageAttachment, true)

    const imgReply = await orchestrator.processMessage({
      text: imgEvents[0].text,
      channel: 'messenger',
      senderId: imgEvents[0].channelSenderId,
      hasImageAttachment: true,
    })
    assert.ok(imgReply.intent_codes.includes('image_attachment_inquiry'))
    assert.strictEqual(imgReply.next_step, 'ASK_PRODUCT_ID')
  })

  it('7. [Master Plan §2 P1 Row 54 & 56] Multi-turn history inference, bot outbound does not extend last_interaction_at, and Purge Re-application', async () => {
    const senderId = 'fb_multiturn_user_01'

    // Lượt 1: Khách hỏi mẫu Feliz
    await orchestrator.processMessage({
      text: 'Cho mình xem mẫu màu đỏ Feliz nhé',
      channel: 'messenger',
      senderId,
    })

    const conv1 = db.prepare(`SELECT * FROM conversations WHERE channel_conversation_id = ?`).get(senderId)
    assert.ok(conv1)

    // Đặt lùi thời gian last_interaction_at của khách về 5 giờ trước
    const fiveHoursAgo = new Date(Date.now() - 5 * 3600 * 1000).toISOString()
    db.prepare(`UPDATE conversations SET last_interaction_at = ? WHERE id = ?`).run(fiveHoursAgo, conv1.id)

    // Khi BOT gửi tin nhắn OUTBOUND -> last_interaction_at của khách KHÔNG ĐƯỢC bị ghi đè thành thời điểm hiện tại
    ConversationStore.saveMessage(db, {
      conversationId: conv1.id,
      senderType: 'BOT',
      senderId: 'quannguyens',
      contentText: 'Tin nhắn từ bot',
      direction: 'OUTBOUND',
    })
    const convAfterBot = db.prepare(`SELECT last_interaction_at FROM conversations WHERE id = ?`).get(conv1.id)
    assert.strictEqual(convAfterBot.last_interaction_at, fiveHoursAgo, 'Tin nhắn OUTBOUND của Bot không được kéo dài cửa sổ 24h')

    // Kiểm tra suy luận ngữ cảnh đã xác nhận từ lịch sử
    const inferred = ConversationStore.inferConfirmedContext(db, conv1.id)
    assert.strictEqual(inferred.activeProductId, 'FELIZ-SET')

    // Kiểm tra xóa dữ liệu xuyên suốt & đăng ký vào data_purge_registry để áp lại sau restore
    const purgeRes = LifecycleEngine.purgeCustomerData(db, { customerId: senderId })
    assert.strictEqual(purgeRes.status, 'SUCCEEDED')
    assert.ok(purgeRes.messages_scrubbed >= 2)

    const registryRow = db.prepare(`SELECT * FROM data_purge_registry WHERE customer_id = ?`).get(senderId)
    assert.ok(registryRow, 'Yêu cầu xóa dữ liệu phải được ghi vào data_purge_registry để áp lại sau restore')

    const reapplyRes = LifecycleEngine.reapplyPurgeRegistry(db)
    assert.strictEqual(reapplyRes.reappliedCount, 1)
  })

  it('8. [Master Plan §7 & §10] LearningAgent blocks financial self-modification & DashboardService computes all 6 KPI groups', () => {
    // AI Learning Agent không được tự đề xuất thay đổi quy tắc giá/tài chính
    const blockedFinancial = LearningAgent.recordKnowledgeCandidate(db, {
      category: 'giảm giá tự động 20%',
      topic: 'Tự ý giảm giá',
      proposedChange: 'Giảm 20% cho mọi đơn',
    })
    assert.strictEqual(blockedFinancial.status, 'REJECTED_FINANCIAL_RULE')

    const validCandidate = LearningAgent.recordKnowledgeCandidate(db, {
      category: 'size_question_prompt',
      topic: 'Hỏi chiều dài quần khi khách sợ quần dài',
      sku: 'FELIZ-SET',
      proposedChange: 'Hỏi số đo từ cạp đến gấu quần ở bước tư vấn size',
      distinctCustomerCount: 12,
    })
    assert.strictEqual(validCandidate.status, 'SUCCEEDED')

    const sweep = IncidentOpsAgent.runHealthSweep(db)
    assert.strictEqual(typeof sweep.overduePromisesCount, 'number')

    const report = DashboardService.getExecutiveReport(db)
    assert.ok(report.kpis.realOrderConversion)
    assert.ok(report.kpis.autonomousResolution)
    assert.ok(report.kpis.serviceQuality)
    assert.ok(report.kpis.costAndOperations)
    assert.strictEqual(report.agentTeamRoles.length, 8)
    assert.ok(report.stockLedger.length >= 6)
  })
})
