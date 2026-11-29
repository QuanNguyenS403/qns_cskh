import { BrowserManager } from './browserManager.js'
import { MetaBusinessSuiteAgent } from './metaBusinessSuiteAgent.js'
import { config } from '../config/env.js'
import { killSwitch } from '../config/killSwitch.js'
import { alertNotifier } from '../security/alertNotifier.js'
import fs from 'node:fs'
import path from 'node:path'

/**
 * AutoPilotService - Dịch vụ điều phối tự động hóa 24/7 chạy nền
 * Tích hợp Circuit Breaker tự động phục hồi (Auto-Recovery Half-Open -> Running)
 * khi trình duyệt gặp sự cố đóng tab / crash.
 */
export class AutoPilotService {
  constructor(options = {}) {
    this.pollIntervalMs = options.pollIntervalMs || config.PLAYWRIGHT_POLL_INTERVAL_MS || 6000
    this.autoReply = options.autoReply !== undefined ? options.autoReply : config.PLAYWRIGHT_AUTO_REPLY
    this.maxRepliesPerHour = options.maxRepliesPerHour || 120
    this.stateFilePath = options.stateFilePath !== undefined ? options.stateFilePath : path.resolve(process.cwd(), 'data/autopilot_state.json')

    this.browserManager = new BrowserManager(options)
    this.metaAgent = new MetaBusinessSuiteAgent(options)

    this.state = 'STOPPED' // STOPPED | STARTING | RUNNING | PAUSED | WAITING_FOR_VERIFICATION | ERROR
    this.timer = null
    this.isCycleRunning = false

    this.stats = {
      startTime: null,
      totalCycles: 0,
      totalRepliesSent: 0,
      lastCycleAt: null,
      lastRepliedAt: null,
      lastCustomerProcessed: null,
      consecutiveErrors: 0,
      lastError: null,
    }

    this.hourlyReplyTimestamps = []
    this.checkedSnippets = new Map()
    this.consecutiveNotLoggedIn = 0
  }

  /**
   * Lưu trạng thái tiến trình ra file để chia sẻ giữa Server API và Worker PM2
   */
  saveState() {
    if (!this.stateFilePath) return
    try {
      const stateData = {
        service: 'Playwright Meta Business Suite Auto-Pilot',
        state: this.state,
        autoReply: this.autoReply,
        pollIntervalMs: this.pollIntervalMs,
        browserReady: this.browserManager.isReady(),
        pid: process.pid,
        killSwitch: {
          globalStopped: killSwitch.isGlobalStopped(),
          playwrightBlocked: !killSwitch.isChannelAllowed('playwright'),
        },
        stats: { ...this.stats },
        rateLimit: {
          sentInLastHour: this.hourlyReplyTimestamps.length,
          maxPerHour: this.maxRepliesPerHour,
        },
        activeAlert: alertNotifier.getActiveAlert(),
        updatedAt: new Date().toISOString(),
      }
      fs.writeFileSync(this.stateFilePath, JSON.stringify(stateData, null, 2), 'utf8')
    } catch {}
  }

  canSendRateLimit() {
    const now = Date.now()
    const oneHourAgo = now - 3600000
    this.hourlyReplyTimestamps = this.hourlyReplyTimestamps.filter((t) => t > oneHourAgo)
    return this.hourlyReplyTimestamps.length < this.maxRepliesPerHour
  }

  recordReplySent() {
    this.hourlyReplyTimestamps.push(Date.now())
    this.stats.totalRepliesSent++
    this.stats.lastRepliedAt = new Date().toISOString()
  }

  /**
   * Khởi chạy hoặc Khôi phục vòng lặp tự động hóa (Reset Circuit Breaker nếu đang PAUSED/ERROR)
   */
  async start() {
    if (this.state === 'RUNNING' || this.state === 'STARTING') {
      console.log('ℹ️ [AUTOPILOT] Dịch vụ đã đang chạy hoặc đang khởi động.')
      return this.getStatus()
    }

    this.state = 'STARTING'
    this.stats.consecutiveErrors = 0
    this.stats.lastError = null
    console.log('🚀 [AUTOPILOT] Đang khởi động Playwright Auto-Pilot Service & Reset Circuit Breaker...')

    try {
      await this.browserManager.close().catch(() => {})
      await this.browserManager.init()
      const page = await this.browserManager.getPage()
      await this.metaAgent.navigateToInbox(page)

      const loginCheck = await this.metaAgent.checkLoginStatus(page)
      if (loginCheck.isCheckpoint) {
        this.state = 'WAITING_FOR_VERIFICATION'
        await alertNotifier.sendCriticalAlert({
          code: 'META_CHECKPOINT_REQUIRED',
          title: 'Meta yêu cầu Xác minh danh tính / Checkpoint',
          message: `AI đã tự động đóng băng thao tác an toàn tại ${loginCheck.currentUrl}. Vui lòng mở trình duyệt xác minh để AI tự chạy tiếp.`,
          details: loginCheck,
        })
      } else if (!loginCheck.isLoggedIn) {
        console.warn('⚠️ [AUTOPILOT CẢNH BÁO]:', loginCheck.reason)
        console.warn('👉 Hãy chạy "npm run playwright:login" nếu cần đăng nhập lại tài khoản Meta.')
        this.state = 'RUNNING'
        alertNotifier.clearAlert('AUTOPILOT_SYSTEM_ERROR')
      } else {
        this.state = 'RUNNING'
        alertNotifier.clearAlert()
      }

      this.stats.startTime = new Date().toISOString()
      this.stats.consecutiveErrors = 0
      this.saveState()

      this.scheduleNextCycle(1000)
      console.log(`✅ [AUTOPILOT] Đã kích hoạt chạy nền liên tục (Trạng thái: ${this.state}, Tần suất quét: ${this.pollIntervalMs}ms).`)

      return this.getStatus()
    } catch (err) {
      this.state = 'ERROR'
      this.stats.lastError = err.message
      this.saveState()
      console.error('❌ [AUTOPILOT FATAL ERROR] Không thể khởi động AutoPilot:', err.message)
      throw err
    }
  }

  scheduleNextCycle(delayMs = null) {
    if (this.state !== 'RUNNING' && this.state !== 'WAITING_FOR_VERIFICATION') return

    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }

    if (this.state === 'WAITING_FOR_VERIFICATION') {
      this.timer = setTimeout(async () => {
        try {
          await this.runCycle()
        } catch (err) {
          console.warn('⚠️ [CHỜ XÁC MINH] Thăm dò trạng thái Meta:', err.message)
        } finally {
          if (this.state === 'WAITING_FOR_VERIFICATION' || this.state === 'RUNNING') {
            this.scheduleNextCycle()
          }
        }
      }, 25000)
      return
    }

    const baseDelay = delayMs !== null ? delayMs : this.pollIntervalMs
    const jitter = Math.floor(Math.random() * 3000) - 1500
    const delay = Math.max(4500, baseDelay + jitter)

    this.timer = setTimeout(async () => {
      try {
        await this.runCycle()
      } catch (err) {
        console.error('❌ [AUTOPILOT CYCLE ERROR]:', err.message)
      } finally {
        if (this.state === 'RUNNING' || this.state === 'WAITING_FOR_VERIFICATION') {
          this.scheduleNextCycle()
        }
      }
    }, delay)
  }

  /**
   * Thực thi một chu kỳ quét và trả lời tin nhắn
   */
  async runCycle(options = {}) {
    if (this.isCycleRunning) {
      return { skipped: true, reason: 'PREVIOUS_CYCLE_STILL_RUNNING' }
    }

    if (killSwitch.isGlobalStopped() || !killSwitch.isChannelAllowed('playwright')) {
      return { skipped: true, reason: 'KILL_SWITCH_ACTIVE' }
    }

    this.isCycleRunning = true
    this.stats.totalCycles++
    this.stats.lastCycleAt = new Date().toISOString()

    if (this.stats.totalCycles === 1 || this.stats.totalCycles % 20 === 0) {
      console.log(
        `💓 [AUTOPILOT VẬN HÀNH 24/7] Chu kỳ #${this.stats.totalCycles} (${new Date().toLocaleTimeString('vi-VN')}): Đang tích cực giám sát Hộp thư Meta... Trạng thái: ${this.state}`
      )
    }

    try {
      const page = await this.browserManager.getPage()
      await this.metaAgent.navigateToInbox(page)

      const loginCheck = await this.metaAgent.checkLoginStatus(page)

      if (loginCheck.isCheckpoint) {
        this.state = 'WAITING_FOR_VERIFICATION'
        this.saveState()

        await alertNotifier.sendCriticalAlert({
          code: 'META_CHECKPOINT_REQUIRED',
          title: 'Meta yêu cầu Xác minh danh tính / Checkpoint',
          message: `AI đã tự động đóng băng toàn bộ thao tác tại ${loginCheck.currentUrl}. Vui lòng mở trình duyệt xác minh để AI tự động tiếp tục.`,
          details: loginCheck,
        })
        return { skipped: true, reason: 'WAITING_FOR_HUMAN_VERIFICATION', details: loginCheck }
      }

      if (this.state === 'WAITING_FOR_VERIFICATION' && loginCheck.isLoggedIn) {
        console.log('\n🎉 [XÁC MINH META THÀNH CÔNG] Đã nhận diện phiên đăng nhập hợp lệ trở lại!')
        this.state = 'RUNNING'
        this.stats.consecutiveErrors = 0
        this.consecutiveNotLoggedIn = 0
        alertNotifier.clearAlert()
        this.saveState()
      }

      if (!loginCheck.isLoggedIn) {
        this.consecutiveNotLoggedIn++
        if (this.consecutiveNotLoggedIn >= 4 && String(loginCheck.currentUrl || '').toLowerCase().includes('login')) {
          await alertNotifier.sendCriticalAlert({
            code: 'META_SESSION_EXPIRED',
            title: 'Phiên đăng nhập Meta Business Suite đã hết hạn',
            message: 'Tài khoản Meta đã bị đăng xuất. Vui lòng chạy "npm run playwright:login" để đăng nhập lại.',
            details: loginCheck,
          })
        }
        // Trình duyệt vẫn mở bình thường, reset consecutiveErrors để không kích hoạt nhầm Circuit Breaker
        this.stats.consecutiveErrors = 0
        this.stats.lastError = null
        alertNotifier.clearAlert('AUTOPILOT_SYSTEM_ERROR')
        this.saveState()
        return { skipped: true, reason: 'NOT_LOGGED_IN', details: loginCheck }
      }

      this.consecutiveNotLoggedIn = 0
      alertNotifier.clearAlert()

      let processedCurrent = null
      if (this.canSendRateLimit()) {
        processedCurrent = await this.metaAgent.processCurrentConversation(page, {
          dryRun: !this.autoReply || options.dryRun,
        })

        if (processedCurrent && processedCurrent.success && !processedCurrent.dryRun) {
          this.recordReplySent()
          this.stats.lastCustomerProcessed = processedCurrent.customerName
        }
      }

      const conversationList = await this.metaAgent.scanConversationList(page)
      const nowMs = Date.now()
      const pendingList = conversationList.filter((c) => {
        if (c.isUnread) return true
        if (!c.awaitingReply) return false
        const key = `${c.customerName || c.index}::${c.previewLine || c.snippet}`
        const lastChecked = this.checkedSnippets.get(key)
        return !lastChecked || nowMs - lastChecked > 300000
      })

      if (pendingList.length > 0 && this.canSendRateLimit()) {
        const target = pendingList.find((c) => c.isUnread) || pendingList[0]
        const key = `${target.customerName || target.index}::${target.previewLine || target.snippet}`
        this.checkedSnippets.set(key, nowMs)
        if (this.checkedSnippets.size > 300) {
          const firstKey = this.checkedSnippets.keys().next().value
          this.checkedSnippets.delete(firstKey)
        }

        await this.metaAgent.selectConversationByIndex(page, target.index, target.selector || null)
        await page.waitForTimeout(1500)

        const processedUnread = await this.metaAgent.processCurrentConversation(page, {
          dryRun: !this.autoReply || options.dryRun,
        })

        if (processedUnread && processedUnread.success && !processedUnread.dryRun) {
          this.recordReplySent()
          this.stats.lastCustomerProcessed = processedUnread.customerName
        }
      }

      this.stats.consecutiveErrors = 0
      this.stats.lastError = null
      this.saveState()
      return {
        success: true,
        processedCurrent,
        unreadCount: pendingList.length,
        totalConversationsScanned: conversationList.length,
        timestamp: new Date().toISOString(),
      }
    } catch (err) {
      this.stats.consecutiveErrors++
      this.stats.lastError = err.message
      this.saveState()
      console.error(`⚠️ [AUTOPILOT LỖI CHU KỲ #${this.stats.totalCycles} (Liên tiếp: ${this.stats.consecutiveErrors})]:`, err.message)

      // TỰ PHỤC HỒI NGAY LẬP TỨC KHI TAB/BROWSER BỊ ĐÓNG HOẶC ĐẠT 2 LỖI LIÊN TIẾP
      const isClosedError = /closed|crashed|disconnected|target/i.test(err.message)
      if (isClosedError || this.stats.consecutiveErrors >= 2) {
        console.warn('🔄 [AUTOPILOT SELF-HEALING] Đang dọn lock và khởi tạo lại trình duyệt Chromium sạch...')
        try {
          await this.browserManager.close().catch(() => {})
          this.browserManager.cleanStaleProfileLocks()
          await new Promise((r) => setTimeout(r, 2500))
          await this.browserManager.init()
          this.stats.consecutiveErrors = 0
          this.stats.lastError = null
          alertNotifier.clearAlert('AUTOPILOT_SYSTEM_ERROR')
          this.saveState()
          console.log('✅ [AUTOPILOT SELF-HEALING] Đã tái khởi động trình duyệt Chromium thành công và xóa lỗi Circuit Breaker!')
        } catch (recoverErr) {
          console.error('❌ [AUTOPILOT SELF-HEALING] Lỗi tái khởi động:', recoverErr.message)
          if (this.stats.consecutiveErrors >= 5) {
            // Chuyển sang PAUSED tạm thời nhưng đặt hẹn giờ tự động thử phục hồi sau 60 giây (Half-Open Circuit Breaker)
            this.state = 'PAUSED'
            this.saveState()
            const autoResumeTimer = setTimeout(() => {
              if (this.state === 'PAUSED') {
                console.log('🔄 [CIRCUIT BREAKER HALF-OPEN] Tự động thử khôi phục lại AutoPilot sau thời gian nghỉ...')
                this.start().catch(() => {})
              }
            }, 60000)
            if (autoResumeTimer && typeof autoResumeTimer.unref === 'function') {
              autoResumeTimer.unref()
            }
          }
        }
      }

      return { success: false, error: err.message }
    } finally {
      this.isCycleRunning = false
    }
  }

  pause() {
    this.state = 'PAUSED'
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.saveState()
    console.log('⏸️ [AUTOPILOT] Đã tạm dừng dịch vụ.')
    return this.getStatus()
  }

  async stop() {
    this.state = 'STOPPED'
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.saveState()
    await this.browserManager.close().catch(() => {})
    console.log('🛑 [AUTOPILOT] Đã dừng hoàn toàn dịch vụ và giải phóng trình duyệt.')
    return this.getStatus()
  }

  getStatus() {
    if (this.stateFilePath && this.state === 'STOPPED' && fs.existsSync(this.stateFilePath)) {
      try {
        const fileContent = fs.readFileSync(this.stateFilePath, 'utf8')
        const fileState = JSON.parse(fileContent)
        const updatedMs = new Date(fileState.updatedAt).getTime()
        if (Date.now() - updatedMs < 30000) {
          return { ...fileState, isLiveWorker: true }
        }
      } catch {}
    }

    return {
      service: 'Playwright Meta Business Suite Auto-Pilot',
      state: this.state,
      autoReply: this.autoReply,
      pollIntervalMs: this.pollIntervalMs,
      browserReady: this.browserManager.isReady(),
      pid: process.pid,
      killSwitch: {
        globalStopped: killSwitch.isGlobalStopped(),
        playwrightBlocked: !killSwitch.isChannelAllowed('playwright'),
      },
      stats: { ...this.stats },
      rateLimit: {
        sentInLastHour: this.hourlyReplyTimestamps.length,
        maxPerHour: this.maxRepliesPerHour,
      },
    }
  }
}

export const autoPilotService = new AutoPilotService()
