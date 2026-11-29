import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function purgeWorkspaceAndDbGarbage(dbPath = path.resolve(process.cwd(), 'data/cskh.db')) {
  const garbageFiles = [
    'sheet_data.csv',
    'data/test_r1_storage.db',
    'data/test_r1_storage.db-wal',
    'data/test_r1_storage.db-shm',
    'data/test_suite_runtime.db',
    'data/test_suite_runtime.db-wal',
    'data/test_suite_runtime.db-shm',
    'data/sheet_0_K__To_n.json',
    'data/sheet_136838725_M_u_Lookbook.json',
    'data/sheet_1422899477_telegram_bot_2.json',
    'data/sheet_602344476_KOL_KOC.json',
  ]

  const removedFiles = []
  for (const rel of garbageFiles) {
    const full = path.resolve(process.cwd(), rel)
    if (fs.existsSync(full)) {
      try {
        fs.unlinkSync(full)
        removedFiles.push(rel)
      } catch {}
    }
  }

  let purgedStats = {}
  if (fs.existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath)
    db.exec('PRAGMA foreign_keys = OFF;')

    const delPayments = db.prepare(`
      DELETE FROM payments
      WHERE order_id LIKE 'QNS-SEC-%'
         OR order_id LIKE 'QNS-REPRO-%'
         OR order_id LIKE 'QNS-ADV-%'
         OR order_id LIKE 'QNS-TEST-%'
         OR transaction_id LIKE 'SEC_TEST_%'
         OR transaction_id LIKE 'TX-SHEET-QNS-REPRO-%'
    `).run()

    const delShipments = db.prepare(`
      DELETE FROM shipments
      WHERE order_id LIKE 'QNS-SEC-%'
         OR order_id LIKE 'QNS-REPRO-%'
         OR order_id LIKE 'QNS-ADV-%'
         OR order_id LIKE 'QNS-TEST-%'
    `).run()

    const delOrders = db.prepare(`
      DELETE FROM orders
      WHERE order_id LIKE 'QNS-SEC-%'
         OR order_id LIKE 'QNS-REPRO-%'
         OR order_id LIKE 'QNS-ADV-%'
         OR order_id LIKE 'QNS-TEST-%'
         OR customer_name = 'Test Customer'
         OR (source = 'google_sheet' AND total = 0 AND customer_name = 'Khách hàng')
    `).run()

    const delEvents = db.prepare(`
      DELETE FROM events
      WHERE event_id LIKE 'SEC_TEST_%'
         OR event_id LIKE 'mid.unique_test_%'
         OR entity_id LIKE 'bc_%'
         OR entity_id LIKE 'ig_user_%'
         OR entity_id LIKE 'mc_sub_%'
         OR entity_id LIKE 'ig_paused_test'
    `).run()

    const delOutbox = db.prepare(`
      DELETE FROM outbox
      WHERE idempotency_key LIKE '%QNS-REPRO-%'
         OR idempotency_key LIKE '%QNS-TEST-%'
    `).run()

    const delJobs = db.prepare(`
      DELETE FROM jobs
      WHERE business_key LIKE '%QNS-REPRO-%'
         OR business_key LIKE '%QNS-TEST-%'
    `).run()

    const delAudits = db.prepare(`
      DELETE FROM action_audits
      WHERE target_entity_id LIKE 'QNS-SEC-%'
         OR target_entity_id LIKE 'QNS-REPRO-%'
         OR target_entity_id LIKE 'QNS-ADV-%'
         OR target_entity_id LIKE 'QNS-TEST-%'
         OR target_entity_id LIKE 'SEC_TEST_%'
         OR target_entity_id = 'action:test_sec_action'
         OR target_entity_id = 'action:refund'
    `).run()

    const delMessages = db.prepare(`
      DELETE FROM messages
      WHERE conversation_id IN (
        SELECT id FROM conversations
        WHERE channel_conversation_id LIKE 'bc_%'
           OR channel_conversation_id LIKE 'ig_user_%'
           OR channel_conversation_id LIKE 'mc_sub_%'
           OR channel_conversation_id LIKE 'ig_paused_test'
      )
    `).run()

    const delConvs = db.prepare(`
      DELETE FROM conversations
      WHERE channel_conversation_id LIKE 'bc_%'
         OR channel_conversation_id LIKE 'ig_user_%'
         OR channel_conversation_id LIKE 'mc_sub_%'
         OR channel_conversation_id LIKE 'ig_paused_test'
    `).run()

    // Chuẩn hóa shop_id thống nhất về quannguyens_pijama
    db.prepare(`DELETE FROM policy_versions WHERE shop_id = 'quannguyens'`).run()
    db.prepare(`UPDATE orders SET shop_id = 'quannguyens_pijama' WHERE shop_id = 'quannguyens'`).run()
    db.prepare(`UPDATE conversations SET shop_id = 'quannguyens_pijama' WHERE shop_id = 'quannguyens'`).run()

    db.exec('PRAGMA foreign_keys = ON;')
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    db.exec('VACUUM;')
    db.close()

    purgedStats = {
      orders: delOrders.changes,
      payments: delPayments.changes,
      shipments: delShipments.changes,
      events: delEvents.changes,
      outbox: delOutbox.changes,
      jobs: delJobs.changes,
      audits: delAudits.changes,
      messages: delMessages.changes,
      conversations: delConvs.changes,
    }
  }

  return { removedFiles, purgedStats }
}

if (process.argv[1] && process.argv[1].endsWith('purge_garbage.js')) {
  const res = purgeWorkspaceAndDbGarbage()
  console.log('✅ [PURGE GARBAGE COMPLETED]:', JSON.stringify(res, null, 2))
}
