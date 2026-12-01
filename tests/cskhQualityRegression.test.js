import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { runMigrations } from '../src/db/migrations.js'
import { seedDefaultPolicies } from '../src/policies/policyRegistry.js'
import { MayOrchestrator } from '../src/agent/mayOrchestrator.js'
import { IndependentCriticAgent } from '../src/agent/agentOrganization.js'
import { buildSystemPrompt } from '../src/agent/systemPrompt.js'
import { OutboxService } from '../src/queue/outbox.js'
import { QueueWorker } from '../src/queue/worker.js'
import { ConversationStore } from '../src/agent/conversationStore.js'
import { createCloudBridgeHandler, clearBridgeDedupCache } from '../src/channels/cloudBridgeAdapter.js'

function freshDb() {
  const db = new DatabaseSync(':memory:')
  runMigrations(db)
  seedDefaultPolicies(db, 'quannguyens', true)
  return db
}

describe('CSKH Quality Regression (lỗi từ ảnh chụp khách hàng 30/11/2026)', () => {
  let db
  let orchestrator

  beforeEach(() => {
    db = freshDb()
    orchestrator = new MayOrchestrator(db)
  })

  describe('1. Chống gửi trùng (Outbox atomic claim)', () => {
    it('claimMessageById chỉ cho đúng 1 bên chiếm quyền gửi', () => {
      const outbox = new OutboxService(db)
      const enq = outbox.enqueueMessage({
        channel: 'web',
        recipientId: 'u1',
        messageType: 'support',
        content: { text: 'xin chào' },
        idempotencyKey: 'k-claim-1',
      })
      assert.equal(outbox.claimMessageById(enq.id), true)
      assert.equal(outbox.claimMessageById(enq.id), false)
    })

    it('processOutboxBatch không gửi lại tin đã bị luồng gửi trực tiếp chiếm', async () => {
      const outbox = new OutboxService(db)
      const enq = outbox.enqueueMessage({
        channel: 'web',
        recipientId: 'u2',
        messageType: 'support',
        content: { text: 'xin chào' },
        idempotencyKey: 'k-claim-2',
      })
      assert.equal(outbox.claimMessageById(enq.id), true)

      const worker = new QueueWorker(db)
      const first = await worker.processOutboxBatch(10)
      assert.equal(first.length, 0, 'Worker không được gửi dòng đã DISPATCHING')

      const second = outbox.enqueueMessage({
        channel: 'web',
        recipientId: 'u3',
        messageType: 'support',
        content: { text: 'tin 2' },
        idempotencyKey: 'k-claim-3',
      })
      const r1 = await worker.processOutboxBatch(10)
      const r2 = await worker.processOutboxBatch(10)
      assert.equal(r1.filter((x) => x.id === second.id).length, 1)
      assert.equal(r2.filter((x) => x.id === second.id).length, 0, 'Một dòng outbox chỉ được gửi đúng 1 lần')
    })
  })

  describe('2. Cloud Bridge chống trả lời trùng', () => {
    it('Cùng khách + cùng nội dung trong vài giây chỉ trả lời 1 lần', async () => {
      clearBridgeDedupCache()
      const handler = createCloudBridgeHandler('universal')
      const makeRes = () => {
        const res = { statusCode: 200, body: null, headers: {} }
        res.setHeader = (k, v) => { res.headers[k] = v }
        res.status = (c) => { res.statusCode = c; return res }
        res.json = (b) => { res.body = b; return res }
        return res
      }
      const makeReq = () => ({
        body: { psid: 'dedup_user_001', text: 'bạn ơi', platform: 'messenger' },
        query: {},
        headers: {},
        ip: '127.0.0.1',
      })

      const r1 = makeRes()
      await handler(makeReq(), r1)
      assert.ok(r1.body.messages.length >= 1)

      const r2 = makeRes()
      await handler(makeReq(), r2)
      assert.equal(r2.body.messages.length, 0, 'Request lặp phải bị chặn, không gửi tin thứ 2')
      clearBridgeDedupCache()
    })
  })

  describe('3. System Prompt luôn có đủ danh mục & bảng size', () => {
    it('buildSystemPrompt chứa 3 mẫu, giá, link và bảng size S/M', () => {
      const prompt = buildSystemPrompt({ trustedContext: {}, taskContext: {} })
      for (const name of ['FELIZ SET', 'GALAXIA SET', 'BLANCA SET']) {
        assert.ok(prompt.includes(name), `Thiếu ${name}`)
      }
      for (const price of ['698.000', '498.000', '989.000']) {
        assert.ok(prompt.includes(price), `Thiếu giá ${price}`)
      }
      assert.ok(prompt.includes('quannguyens.com/san-pham/'))
      assert.ok(/Bảng size/.test(prompt))
      assert.ok(prompt.includes('S:') && prompt.includes('M:'))
      assert.ok(!/Daybreak|Stillwater|Hearth/.test(prompt), 'Không còn tên sản phẩm cũ')
    })
  })

  describe('4. Kịch bản từ ảnh chụp khách hàng', () => {
    it('"bạn ơi" -> chào gọn, không dính câu từ chối rào chắn 3', async () => {
      const res = await orchestrator.processMessage({ text: 'bạn ơi', channel: 'messenger', senderId: 'shot_1' })
      assert.ok(!/em chỉ hỗ trợ giải đáp/.test(res.customer_message))
      assert.ok(res.customer_message.includes('QuanNguyenS'))
    })

    it('"hãy cho mình xem những mẫu nào đẹp..." -> đủ 3 set + giá', async () => {
      const res = await orchestrator.processMessage({
        text: 'hãy cho mình xem những mẫu nào đẹp tại shop mình nha',
        channel: 'messenger',
        senderId: 'shot_2',
      })
      for (const k of ['FELIZ SET', 'GALAXIA SET', 'BLANCA SET', '698.000', '498.000', '989.000']) {
        assert.ok(res.customer_message.includes(k), `Thiếu ${k}`)
      }
    })

    it('"còn mẫu nào nữa không" sau khi bot đã giới thiệu GALAXIA -> vẫn đủ 3 set, không báo "đang hoàn thiện"', async () => {
      const sender = 'shot_3'
      const conv = ConversationStore.getOrCreateConversation(db, { channel: 'messenger', channelSenderId: sender })
      ConversationStore.saveMessage(db, {
        conversationId: conv.id, senderType: 'CUSTOMER', senderId: sender, contentText: 'xem mẫu galaxia', direction: 'INBOUND',
      })
      ConversationStore.saveMessage(db, {
        conversationId: conv.id, senderType: 'BOT', senderId: 'quannguyens',
        contentText: 'Dạ mẫu GALAXIA SET caro navy đang được yêu thích ạ', direction: 'OUTBOUND',
      })
      const res = await orchestrator.processMessage({ text: 'còn mẫu nào nữa không', channel: 'messenger', senderId: sender })
      for (const k of ['FELIZ SET', 'GALAXIA SET', 'BLANCA SET']) {
        assert.ok(res.customer_message.includes(k), `Thiếu ${k}`)
      }
      assert.ok(!/đang (tập trung )?hoàn thiện|chuyên viên/.test(res.customer_message))
    })

    it('Hỏi size theo chiều cao, cân nặng khi chưa có số đo -> không bị đẩy chuyên viên', async () => {
      const res = await orchestrator.processMessage({
        text: 'Tư vấn chọn size theo chiều cao, cân nặng',
        channel: 'messenger',
        senderId: 'shot_4',
      })
      assert.ok(!/chuyên viên liên hệ/.test(res.customer_message))
      assert.ok(res.customer_message.length > 20)
    })

    it('"mình cao 1m62 nặng 54kg" -> tư vấn đúng size M từ bảng size', async () => {
      const res = await orchestrator.processMessage({
        text: 'mình cao 1m62 nặng 54kg mặc size nào vậy shop',
        channel: 'messenger',
        senderId: 'shot_5',
      })
      assert.ok(/size M/.test(res.customer_message), res.customer_message)
      assert.ok(!/size S\b/.test(res.customer_message.replace(/size S \(/g, '')) || /size M/.test(res.customer_message))
      assert.ok(res.customer_message.includes('cm'))
    })
  })

  describe('6. LLM không bao giờ để lộ JSON thô cho khách', () => {
    it('Gemini trả về mảng JSON -> lấy customer_message, không gửi nguyên mảng', async () => {
      const { LLMClient } = await import('../src/agent/llmClient.js')
      const client = new LLMClient()
      client.apiKey = 'test-key'
      const arrayReply = JSON.stringify([{ customer_message: 'Dạ bạn mặc size M là vừa ạ.', language: 'vi' }])
      const fetchImpl = async () => ({
        ok: true,
        json: async () => ({ candidates: [{ content: { parts: [{ text: arrayReply }] } }] }),
      })
      const out = await client.generateResponse({ systemPrompt: 'x', userMessage: 'y', fetchImpl })
      assert.equal(out.customer_message, 'Dạ bạn mặc size M là vừa ạ.')
    })
  })

  describe('5. Critic Agent', () => {
    it('Chuẩn hóa "95 phần trăm" -> "95%"', () => {
      const r = IndependentCriticAgent.review(db, {
        draftOutput: { customer_message: 'Vải gồm 95 phần trăm modal và 5 phần trăm spandex', intent_codes: [] },
        rawUserText: 'vải gì vậy shop',
      })
      assert.ok(r.revisedMessage.includes('95%') && r.revisedMessage.includes('5%'))
      assert.ok(!/phần trăm/.test(r.revisedMessage))
    })

    it('Sửa lỗi "mù sản phẩm" khi chỉ nhắc GALAXIA và báo đang hoàn thiện', () => {
      const r = IndependentCriticAgent.review(db, {
        draftOutput: {
          customer_message: 'Dạ hiện tại bộ sưu tập đang hoàn thiện mẫu GALAXIA SET ạ',
          intent_codes: [],
        },
        rawUserText: 'còn mẫu nào nữa không',
      })
      assert.equal(r.decision, 'REVISE')
      for (const k of ['FELIZ SET', 'GALAXIA SET', 'BLANCA SET']) assert.ok(r.revisedMessage.includes(k))
    })

    it('Chặn câu rào chắn 3 khi khách chỉ chào ngắn', () => {
      const r = IndependentCriticAgent.review(db, {
        draftOutput: {
          customer_message: 'Dạ em chỉ hỗ trợ giải đáp các thông tin về sản phẩm và dịch vụ của shop ạ.',
          intent_codes: [],
        },
        rawUserText: 'bạn ơi',
      })
      assert.equal(r.decision, 'REVISE')
      assert.ok(!/em chỉ hỗ trợ giải đáp/.test(r.revisedMessage))
    })
  })
})
