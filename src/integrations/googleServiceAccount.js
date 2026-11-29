/**
 * GOOGLE SERVICE ACCOUNT CONNECTOR FOR GOOGLE SHEETS API V4
 *
 * Xác thực bảo mật RS256 JWT thuần 100% bằng native node:crypto,
 * không phụ thuộc thư viện ngoài, không cần Google Sheet phải công khai.
 *
 * Nâng cấp chống lỗi mạng & HTTP 401/fetch failed:
 * 1. Bắt buộc ưu tiên IPv4 (`dns.setDefaultResultOrder('ipv4first')`) để tránh lỗi `fetch failed` do timeout IPv6 trên Windows.
 * 2. Cơ chế tự động Retry 3 lần với Exponential Backoff + Jitter và Timeout 15s cho cả OAuth2 Token & Sheets API.
 * 3. Tự động làm mới (refresh) cachedToken ngay khi gặp HTTP 401.
 */

import crypto from 'node:crypto'
import dns from 'node:dns'
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../config/env.js'

try {
  dns.setDefaultResultOrder('ipv4first')
} catch {}

/**
 * Fetch kiên cường có Timeout + Exponential Backoff Retry khi gặp lỗi mạng tạm thời (`fetch failed`, 429, 502, 503, 504)
 */
async function fetchWithRetry(url, options = {}, {
  fetchImpl = globalThis.fetch,
  retries = 3,
  baseDelayMs = 1200,
  timeoutMs = 15000,
} = {}) {
  let lastError = null

  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    if (timer && typeof timer.unref === 'function') timer.unref()

    try {
      const response = await fetchImpl(url, {
        ...options,
        signal: options.signal || controller.signal,
      })
      clearTimeout(timer)

      // Nếu Google API trả 429 hoặc 5xx tạm thời -> chờ backoff rồi thử lại
      if ((response.status === 429 || response.status >= 500) && attempt < retries) {
        const delay = baseDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 400)
        await new Promise((r) => setTimeout(r, delay))
        continue
      }

      return response
    } catch (err) {
      clearTimeout(timer)
      lastError = err
      if (attempt < retries) {
        const delay = baseDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 400)
        await new Promise((r) => setTimeout(r, delay))
      }
    }
  }

  throw lastError || new Error('Network request failed after retries')
}

export class GoogleServiceAccount {
  constructor() {
    this.cachedToken = null
    this.tokenExpiresAt = 0
  }

  /**
   * Nạp thông tin tài khoản dịch vụ (Client Email & Private Key)
   */
  getCredentials() {
    const possiblePaths = [
      config.GOOGLE_SERVICE_ACCOUNT_KEY_PATH,
      path.resolve(process.cwd(), 'credentials/google-service-account.json'),
      path.resolve(process.cwd(), 'google-service-account.json'),
      path.resolve(process.cwd(), 'service-account.json'),
    ].filter(Boolean)

    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        try {
          const raw = fs.readFileSync(p, 'utf8')
          const json = JSON.parse(raw)
          if (json.client_email && json.private_key) {
            return {
              clientEmail: json.client_email,
              privateKey: json.private_key,
              projectId: json.project_id || '',
              source: `file:${p}`,
            }
          }
        } catch (e) {
          console.warn(`⚠️ [SERVICE ACCOUNT] Không đọc được file ${p}: ${e.message}`)
        }
      }
    }

    if (config.GOOGLE_SERVICE_ACCOUNT_JSON) {
      try {
        let content = config.GOOGLE_SERVICE_ACCOUNT_JSON.trim()
        if (!content.startsWith('{')) {
          content = Buffer.from(content, 'base64').toString('utf8')
        }
        const json = JSON.parse(content)
        if (json.client_email && json.private_key) {
          return {
            clientEmail: json.client_email,
            privateKey: json.private_key,
            projectId: json.project_id || '',
            source: 'env:GOOGLE_SERVICE_ACCOUNT_JSON',
          }
        }
      } catch (e) {
        console.warn(`⚠️ [SERVICE ACCOUNT] Lỗi phân tích GOOGLE_SERVICE_ACCOUNT_JSON: ${e.message}`)
      }
    }

    if (config.GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL && config.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
      let key = config.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY
      if (key.includes('\\n')) {
        key = key.replace(/\\n/g, '\n')
      }
      return {
        clientEmail: config.GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL.trim(),
        privateKey: key.trim(),
        projectId: '',
        source: 'env:GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL',
      }
    }

    return null
  }

  /**
   * Tạo JWT và lấy OAuth2 Access Token từ Google Identity API (RFC 7523) có Retry tự động
   */
  async getAccessToken(fetchImpl = globalThis.fetch, { forceRefresh = false } = {}) {
    if (!forceRefresh && this.cachedToken && this.tokenExpiresAt > Date.now() + 120000) {
      return this.cachedToken
    }

    const creds = this.getCredentials()
    if (!creds) {
      return null
    }

    const nowSec = Math.floor(Date.now() / 1000)
    const expSec = nowSec + 3600

    const header = { alg: 'RS256', typ: 'JWT' }
    const claims = {
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      exp: expSec,
      iat: nowSec,
    }

    const base64UrlEncode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url')
    const unsignedToken = `${base64UrlEncode(header)}.${base64UrlEncode(claims)}`

    const signer = crypto.createSign('RSA-SHA256')
    signer.update(unsignedToken)
    let signature = ''
    try {
      signature = signer.sign(creds.privateKey, 'base64url')
    } catch (err) {
      console.error(`🚨 [SERVICE ACCOUNT KEY ERROR] Private Key không hợp lệ: ${err.message}`)
      return null
    }

    const assertion = `${unsignedToken}.${signature}`

    try {
      const response = await fetchWithRetry(
        'https://oauth2.googleapis.com/token',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
          }),
        },
        { fetchImpl, retries: 3, baseDelayMs: 1200, timeoutMs: 15000 }
      )

      if (!response.ok) {
        const errText = await response.text()
        console.error(`🚨 [GOOGLE OAUTH2 TOKEN ERROR HTTP ${response.status}]:`, errText)
        return null
      }

      const data = await response.json()
      this.cachedToken = data.access_token
      this.tokenExpiresAt = Date.now() + (data.expires_in || 3600) * 1000
      return this.cachedToken
    } catch (err) {
      console.warn(`⚠️ [GOOGLE OAUTH2 TRANSIENT NETWORK] Mất kết nối tạm thời khi lấy token (${err.message}). Sẽ tự động thử lại ở chu kỳ kế tiếp.`)
      return null
    }
  }

  /**
   * Đọc dữ liệu các dòng trên Google Sheet qua Google Sheets API v4 có Retry & Tự làm mới Token
   */
  async fetchSheetRows({
    sheetId = config.GOOGLE_SHEET_ID,
    range = config.GOOGLE_SHEET_RANGE || 'A1:Z500',
    fetchImpl = globalThis.fetch,
    _retriedAuth = false,
  } = {}) {
    if (!sheetId) {
      return { success: false, reason: 'MISSING_SHEET_ID', error: 'Chưa cấu hình GOOGLE_SHEET_ID' }
    }

    const creds = this.getCredentials()
    if (!creds) {
      return { success: false, reason: 'NO_SERVICE_ACCOUNT', error: 'Chưa cấu hình Google Service Account credentials' }
    }

    const token = await this.getAccessToken(fetchImpl, { forceRefresh: _retriedAuth })
    if (!token) {
      return {
        success: false,
        reason: 'TRANSIENT_AUTH_NETWORK_ERROR',
        isTransientNetwork: true,
        error: 'Tạm thời chưa lấy được OAuth2 token do kết nối mạng, sẽ thử lại ở chu kỳ sau',
        clientEmail: creds.clientEmail,
      }
    }

    try {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(range)}`
      const response = await fetchWithRetry(
        url,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
        },
        { fetchImpl, retries: 3, baseDelayMs: 1200, timeoutMs: 15000 }
      )

      if (!response.ok) {
        // Nếu token hết hạn sớm (HTTP 401), xóa cache và tự động xin lại token mới 1 lần
        if (response.status === 401 && !_retriedAuth) {
          this.cachedToken = null
          this.tokenExpiresAt = 0
          return this.fetchSheetRows({ sheetId, range, fetchImpl, _retriedAuth: true })
        }

        // Nếu tên tab (range có chứa '!') không khớp, tự động đọc sheet đầu tiên A1:Z1000
        if (response.status === 400 && range.includes('!')) {
          return this.fetchSheetRows({ sheetId, range: 'A1:Z1000', fetchImpl, _retriedAuth })
        }

        const errorData = await response.json().catch(() => ({}))
        const errorMessage = errorData.error?.message || `HTTP ${response.status}`

        if (response.status === 403) {
          console.warn(`\n⚠️ [GOOGLE SHEETS 403 PERMISSION DENIED] Sheet ID ${sheetId} chưa cấp quyền Xem cho Service Account: ${creds.clientEmail}\n`)
        }

        return {
          success: false,
          httpStatus: response.status,
          error: errorMessage,
          clientEmail: creds.clientEmail,
        }
      }

      const data = await response.json()
      const rawRows = data.values || []

      if (rawRows.length <= 1) {
        return { success: true, count: 0, rows: [], clientEmail: creds.clientEmail }
      }

      const rawHeaders = rawRows[0]
      const headers = rawHeaders.map((h) =>
        String(h || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .trim()
      )

      const parsedRows = []
      for (let i = 1; i < rawRows.length; i++) {
        const rowVals = rawRows[i]
        if (!rowVals || rowVals.length === 0) continue

        const rowObj = {}
        headers.forEach((header, idx) => {
          rowObj[header] = String(rowVals[idx] || '').trim()
        })
        parsedRows.push({ ...rowObj, _raw: rowVals, _rowIndex: i + 1 })
      }

      return {
        success: true,
        count: parsedRows.length,
        rows: parsedRows,
        clientEmail: creds.clientEmail,
      }
    } catch (err) {
      console.warn(`⚠️ [GOOGLE SHEETS TRANSIENT NETWORK] Kết nối Google Sheets gián đoạn tạm thời (${err.message}). Sẽ tự động retry ở chu kỳ poll tiếp theo.`)
      return {
        success: false,
        isTransientNetwork: true,
        error: err.message,
        clientEmail: creds.clientEmail,
      }
    }
  }
}

export const googleServiceAccount = new GoogleServiceAccount()
