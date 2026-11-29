import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../config/env.js'

/**
 * BrowserManager - Quản lý vòng đời trình duyệt Playwright Chromium
 * Hỗ trợ persistent context (lưu cookie, session, 2FA tự động vào data/playwright_profile)
 *
 * Đã tối ưu hóa chống crash & tiết kiệm RAM trên Windows:
 * 1. Loại bỏ các cờ gây xung đột bộ nhớ ảo trên Windows Chromium (`--js-flags=--max-old-space-size`,
 *    `--no-sandbox`, `--renderer-process-limit=2`, `--disable-gpu`) vốn làm tab Meta Business Suite bị `Target crashed`.
 * 2. Tự động dọn dẹp các thư mục Cache phình to (`Cache`, `Code Cache`, `GPUCache`, `DawnGraphiteCache`, `DawnWebGPUCache`)
 *    và các file khóa `SingletonLock` bị kẹt trước khi khởi chạy, giữ nguyên 100% Cookies & LocalStorage đăng nhập.
 * 3. Tự động đóng các tab thừa và phục hồi tức thì nếu tab bị đóng bất ngờ.
 */
export class BrowserManager {
  constructor(options = {}) {
    this.headless = options.headless !== undefined ? options.headless : config.PLAYWRIGHT_HEADLESS
    this.userDataDir = options.userDataDir || config.PLAYWRIGHT_USER_DATA_DIR
    this.storageStatePath = options.storageStatePath || config.PLAYWRIGHT_STORAGE_STATE_PATH
    this.context = null
    this.page = null
    this.isInitialized = false
    this._isInitializing = false
  }

  /**
   * Dọn dẹp các file lock của Chromium và bộ nhớ đệm Cache phình to để giải phóng RAM/Disk mà vẫn giữ nguyên phiên đăng nhập
   */
  cleanStaleProfileLocks() {
    if (!this.userDataDir || !fs.existsSync(this.userDataDir)) return

    const lockFiles = [
      path.join(this.userDataDir, 'SingletonLock'),
      path.join(this.userDataDir, 'SingletonCookie'),
      path.join(this.userDataDir, 'SingletonSocket'),
      path.join(this.userDataDir, 'lockfile'),
      path.join(this.userDataDir, 'Default', 'LOCK'),
    ]

    for (const lf of lockFiles) {
      try {
        if (fs.existsSync(lf)) {
          fs.unlinkSync(lf)
        }
      } catch {}
    }

    // Dọn các thư mục cache tạm dễ gây lỗi renderer crash khi nâng cấp Chromium (Giữ nguyên Cookies, Network, Local Storage, IndexedDB)
    const heavyCacheDirs = [
      path.join(this.userDataDir, 'Default', 'Cache'),
      path.join(this.userDataDir, 'Default', 'Code Cache'),
      path.join(this.userDataDir, 'Default', 'GPUCache'),
      path.join(this.userDataDir, 'Default', 'DawnGraphiteCache'),
      path.join(this.userDataDir, 'Default', 'DawnWebGPUCache'),
      path.join(this.userDataDir, 'GrShaderCache'),
      path.join(this.userDataDir, 'ShaderCache'),
    ]

    for (const dir of heavyCacheDirs) {
      try {
        if (fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      } catch {}
    }
  }

  /**
   * Nạp bổ sung cookies từ storageStatePath vào persistent context (nếu có)
   */
  async _restoreCookiesFromStorageState() {
    if (!this.context || !this.storageStatePath || !fs.existsSync(this.storageStatePath)) return
    try {
      const raw = fs.readFileSync(this.storageStatePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed?.cookies) && parsed.cookies.length > 0) {
        await this.context.addCookies(parsed.cookies)
      }
    } catch (err) {
      console.warn('⚠️ [PLAYWRIGHT] Không thể nạp cookies dự phòng từ storageState:', err.message)
    }
  }

  /**
   * Khởi tạo trình duyệt với profile bền vững (Persistent Context)
   */
  async init() {
    if (this.isInitialized && this.context && this.page && !this.page.isClosed()) {
      return { context: this.context, page: this.page }
    }

    if (this._isInitializing) {
      await new Promise((r) => setTimeout(r, 1500))
      if (this.isInitialized && this.context && this.page && !this.page.isClosed()) {
        return { context: this.context, page: this.page }
      }
    }

    this._isInitializing = true

    try {
      if (!fs.existsSync(this.userDataDir)) {
        fs.mkdirSync(this.userDataDir, { recursive: true })
      }

      const storageDir = path.dirname(this.storageStatePath)
      if (!fs.existsSync(storageDir)) {
        fs.mkdirSync(storageDir, { recursive: true })
      }

      this.cleanStaleProfileLocks()

      // Chỉ sử dụng bộ cờ chuẩn, ổn định 100% trên Windows để không gây lỗi Out-of-Virtual-Memory / Target crashed
      const launchArgs = [
        '--disable-blink-features=AutomationControlled',
        '--disable-infobars',
        '--window-size=1366,768',
        '--disable-notifications',
        '--disable-extensions',
        '--mute-audio',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-sync',
        '--lang=vi-VN,vi,en-US,en',
      ]

      const contextOptions = {
        headless: this.headless,
        viewport: { width: 1366, height: 768 },
        locale: 'vi-VN',
        timezoneId: config.TIMEZONE || 'Asia/Ho_Chi_Minh',
        permissions: ['clipboard-read', 'clipboard-write'],
        args: launchArgs,
        ignoreDefaultArgs: ['--enable-automation'],
      }

      this.context = await chromium.launchPersistentContext(this.userDataDir, contextOptions)

      this.context.on('close', () => {
        this.isInitialized = false
        this.context = null
        this.page = null
      })

      await this._restoreCookiesFromStorageState()

      await this.context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', {
          get: () => undefined,
        })
      })

      const pages = this.context.pages().filter((p) => !p.isClosed())
      this.page = pages.length > 0 ? pages[0] : await this.context.newPage()

      if (pages.length > 1) {
        for (let i = 1; i < pages.length; i++) {
          await pages[i].close().catch(() => {})
        }
      }

      this._attachPageCrashHandler(this.page)
      this.page.setDefaultTimeout(30000)
      this.page.setDefaultNavigationTimeout(45000)

      this.isInitialized = true
      return { context: this.context, page: this.page }
    } catch (err) {
      this.isInitialized = false
      this.context = null
      this.page = null
      console.error('❌ [PLAYWRIGHT BROWSER] Khởi động trình duyệt thất bại:', err.message)
      throw err
    } finally {
      this._isInitializing = false
    }
  }

  _attachPageCrashHandler(page) {
    if (!page) return
    page.on('crash', () => {
      console.warn('⚠️ [PLAYWRIGHT PAGE CRASH] Phát hiện tab trình duyệt bị crash, đánh dấu để tái tạo tab mới ngay ở chu kỳ kế tiếp.')
      try {
        page.close().catch(() => {})
      } catch {}
      if (this.page === page) {
        this.page = null
      }
    })
  }

  /**
   * Lấy trang hiện tại hoặc tạo mới (Tự động phục hồi khi context/page bị crash hoặc closed)
   */
  async getPage() {
    if (!this.isInitialized || !this.context) {
      await this.init()
    }

    try {
      if (!this.page || this.page.isClosed()) {
        const openPages = this.context ? this.context.pages().filter((p) => !p.isClosed()) : []
        if (openPages.length > 0) {
          this.page = openPages[0]
        } else if (this.context) {
          this.page = await this.context.newPage()
          this._attachPageCrashHandler(this.page)
        } else {
          throw new Error('Browser context is null')
        }
      }

      await this.page.evaluate(() => true)
      this.page.setDefaultTimeout(30000)
      this.page.setDefaultNavigationTimeout(45000)
      return this.page
    } catch (err) {
      console.warn('🔄 [PLAYWRIGHT BROWSER] Ngữ cảnh trình duyệt bị đóng hoặc không phản hồi, đang tự động tái khởi tạo...', err.message)
      await this.close().catch(() => {})
      await new Promise((r) => setTimeout(r, 1000))
      await this.init()
      return this.page
    }
  }

  async saveStorageState(destPath = null) {
    if (!this.context) return null
    const targetPath = destPath || this.storageStatePath
    const dir = path.dirname(targetPath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    await this.context.storageState({ path: targetPath })
    return targetPath
  }

  async close() {
    const ctx = this.context
    this.context = null
    this.page = null
    this.isInitialized = false

    if (ctx) {
      try {
        await ctx.storageState({ path: this.storageStatePath }).catch(() => {})
      } catch {}
      try {
        await ctx.close().catch(() => {})
      } catch {}
    }
  }

  isReady() {
    return Boolean(this.isInitialized && this.context !== null && this.page !== null && !this.page.isClosed())
  }
}
