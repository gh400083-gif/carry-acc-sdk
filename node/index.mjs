import crypto from 'node:crypto'

export const DEFAULT_BASE_URL = 'https://carry-acc.cloud'
export const DEFAULT_TIMEOUT_MS = 15_000
export const SDK_VERSION = '1.1.0'

/**
 * Exact HTTP headers sent by Carry Acc customer webhooks.
 * Verified against server/customerWebhookPg.ts.
 */
export const WEBHOOK_HEADERS = Object.freeze({
  event: 'X-Carry-Event',
  timestamp: 'X-Carry-Timestamp',
  signature: 'X-Carry-Signature',
})

/**
 * Supported webhook event types emitted by Carry Acc.
 */
export const WEBHOOK_EVENTS = Object.freeze([
  'smm.order.completed',
  'smm.order.refunded',
  'proxy.order.delivered',
  'proxy.order.expiring',
  'webhook.test',
])

const HEX_SIGNATURE_RE = /^sha256=([0-9a-fA-F]{64})$/
const UNIX_SECONDS_RE = /^\d+$/

/**
 * Error raised when the Carry Acc Open API returns an error envelope,
 * an unexpected HTTP failure, or a transport/timeout failure.
 */
export class CarryAccApiError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number; code?: string; retryAfter?: number | null; body?: unknown; cause?: unknown }} [details]
   */
  constructor(message, details = {}) {
    super(message, details.cause !== undefined ? { cause: details.cause } : undefined)
    this.name = 'CarryAccApiError'
    this.status = typeof details.status === 'number' ? details.status : 0
    this.code = typeof details.code === 'string' && details.code ? details.code : 'api_error'
    this.retryAfter = typeof details.retryAfter === 'number' && Number.isFinite(details.retryAfter)
      ? details.retryAfter
      : null
    this.body = details.body ?? null
  }
}

/**
 * Error raised when webhook signature verification or JSON payload parsing fails.
 */
export class CarryAccWebhookError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   */
  constructor(message, code = 'invalid_webhook_signature') {
    super(message)
    this.name = 'CarryAccWebhookError'
    this.code = code
  }
}

/**
 * Generate a compliant Idempotency-Key (8–128 chars) for POST /api/v1/smm/order/create.
 * For safe retries after network timeouts, store and reuse the same key and request payload.
 *
 * @param {string} [prefix='smm']
 * @returns {string}
 */
export function generateIdempotencyKey(prefix = 'smm') {
  const cleanPrefix = String(prefix || 'smm')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 32) || 'smm'
  return `${cleanPrefix}_${crypto.randomUUID()}`
}

/**
 * Normalize a raw webhook body into a UTF-8 string without re-serializing JSON.
 *
 * @param {string | Buffer | Uint8Array} rawBody
 * @returns {string}
 */
function rawBodyToUtf8(rawBody) {
  if (typeof rawBody === 'string') return rawBody
  if (Buffer.isBuffer(rawBody)) return rawBody.toString('utf8')
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength).toString('utf8')
  throw new TypeError('rawBody must be a string, Buffer, or Uint8Array.')
}

/**
 * Case-insensitive header lookup supporting plain Node headers objects and Web Headers.
 *
 * @param {Record<string, string | string[] | undefined> | Headers | undefined} headers
 * @param {string} name
 * @returns {string | undefined}
 */
function readHeader(headers, name) {
  if (!headers) return undefined
  if (typeof headers.get === 'function') {
    const value = headers.get(name)
    return value == null ? undefined : value
  }
  const target = name.toLowerCase()
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(val)) return val[0]
      return val == null ? undefined : String(val)
    }
  }
  return undefined
}

/**
 * Compute the Carry Acc `X-Carry-Signature` header value (`sha256=<hex>`).
 * Signing input matches server/customerWebhookPg.ts: `${timestamp}.${rawBody}`.
 *
 * @param {string} secret Customer webhook signing secret (e.g. `whsec_...`)
 * @param {string | number} timestamp Unix timestamp in seconds (value of `X-Carry-Timestamp`)
 * @param {string | Buffer | Uint8Array} rawBody Exact raw request body bytes/string
 * @returns {string} Header value formatted as `sha256=<64-char-hex>`
 */
export function signWebhookPayload(secret, timestamp, rawBody) {
  if (typeof secret !== 'string' || !secret) {
    throw new TypeError('Webhook secret must be a non-empty string.')
  }
  const ts = String(timestamp ?? '').trim()
  if (!UNIX_SECONDS_RE.test(ts)) {
    throw new TypeError('Webhook timestamp must be a Unix timestamp in seconds.')
  }
  const bodyText = rawBodyToUtf8(rawBody)
  const hex = crypto.createHmac('sha256', secret).update(`${ts}.${bodyText}`, 'utf8').digest('hex')
  return `sha256=${hex}`
}

/**
 * Verify an incoming Carry Acc webhook request using constant-time HMAC-SHA256 comparison
 * and optional timestamp replay protection.
 *
 * @param {{
 *   rawBody?: string | Buffer | Uint8Array,
 *   payload?: string | Buffer | Uint8Array,
 *   secret: string,
 *   signature?: string,
 *   timestamp?: string | number,
 *   headers?: Record<string, string | string[] | undefined> | Headers,
 *   toleranceSeconds?: number | null,
 *   now?: number
 * }} options
 * @returns {boolean}
 */
export function verifyWebhookSignature(options = {}) {
  try {
    const {
      secret,
      headers,
      toleranceSeconds = 300,
      now = Math.floor(Date.now() / 1000),
    } = options || {}

    const bodyInput = options.rawBody !== undefined ? options.rawBody : options.payload
    if (bodyInput === undefined || bodyInput === null) return false
    if (typeof secret !== 'string' || !secret) return false

    const rawSignature = options.signature !== undefined
      ? String(options.signature)
      : readHeader(headers, WEBHOOK_HEADERS.signature)
    const rawTimestamp = options.timestamp !== undefined
      ? String(options.timestamp)
      : readHeader(headers, WEBHOOK_HEADERS.timestamp)

    if (!rawSignature || !rawTimestamp) return false

    const ts = rawTimestamp.trim()
    if (!UNIX_SECONDS_RE.test(ts)) return false

    if (toleranceSeconds !== null && toleranceSeconds !== undefined && toleranceSeconds > 0) {
      const tsSeconds = Number(ts)
      const nowSeconds = Number(now)
      if (!Number.isFinite(tsSeconds) || !Number.isFinite(nowSeconds)) return false
      if (Math.abs(nowSeconds - tsSeconds) > toleranceSeconds) return false
    }

    const match = HEX_SIGNATURE_RE.exec(rawSignature.trim())
    if (!match) return false

    const bodyText = rawBodyToUtf8(bodyInput)
    const expectedDigest = crypto
      .createHmac('sha256', secret)
      .update(`${ts}.${bodyText}`, 'utf8')
      .digest()
    const providedDigest = Buffer.from(match[1], 'hex')

    if (expectedDigest.length !== providedDigest.length) return false
    return crypto.timingSafeEqual(expectedDigest, providedDigest)
  } catch {
    return false
  }
}

/**
 * Verify a Carry Acc webhook signature and parse its JSON payload (`{ event, timestamp, data }`).
 * Throws `CarryAccWebhookError` if verification fails or the body is not valid JSON.
 *
 * @param {{
 *   rawBody?: string | Buffer | Uint8Array,
 *   payload?: string | Buffer | Uint8Array,
 *   secret: string,
 *   signature?: string,
 *   timestamp?: string | number,
 *   headers?: Record<string, string | string[] | undefined> | Headers,
 *   toleranceSeconds?: number | null,
 *   now?: number
 * }} options
 * @returns {{ event: string; timestamp: number; data: Record<string, unknown> }}
 */
export function verifyAndParseWebhook(options = {}) {
  if (!verifyWebhookSignature(options)) {
    throw new CarryAccWebhookError('Invalid Carry Acc webhook signature or expired timestamp.', 'invalid_webhook_signature')
  }
  const bodyInput = options.rawBody !== undefined ? options.rawBody : options.payload
  const bodyText = rawBodyToUtf8(bodyInput)
  let parsed
  try {
    parsed = JSON.parse(bodyText)
  } catch {
    throw new CarryAccWebhookError('Webhook body is not valid JSON.', 'invalid_webhook_payload')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CarryAccWebhookError('Webhook payload must be a JSON object.', 'invalid_webhook_payload')
  }
  const headerEvent = readHeader(options.headers, WEBHOOK_HEADERS.event)
  if (headerEvent && parsed.event && String(parsed.event) !== headerEvent.trim()) {
    throw new CarryAccWebhookError('X-Carry-Event header does not match payload event.', 'webhook_event_mismatch')
  }
  return parsed
}

/**
 * Normalize baseUrl so callers can pass either `https://carry-acc.cloud`
 * or `https://carry-acc.cloud/api/v1` without duplicating `/api/v1`.
 *
 * @param {string} baseUrl
 * @returns {string}
 */
function normalizeBaseUrl(baseUrl) {
  let clean = String(baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  if (clean.endsWith('/api/v1')) {
    clean = clean.slice(0, -'/api/v1'.length)
  }
  if (!clean) {
    throw new TypeError('baseUrl must be a valid URL.')
  }
  return clean
}

/**
 * Validate non-empty order code or numeric order number for path parameters.
 *
 * @param {string | number} code
 * @returns {string}
 */
function normalizeOrderCode(code) {
  const clean = String(code ?? '').trim()
  if (!clean) {
    throw new CarryAccApiError('Order code must be a non-empty string.', {
      status: 400,
      code: 'invalid_request',
    })
  }
  return clean
}

/**
 * Validate positive integer service ID.
 *
 * @param {number | string} serviceId
 * @returns {number}
 */
function normalizeServiceId(serviceId) {
  const id = Number(serviceId)
  if (!Number.isInteger(id) || id <= 0) {
    throw new CarryAccApiError('service_id must be a positive integer.', {
      status: 400,
      code: 'invalid_service_id',
    })
  }
  return id
}

/**
 * Validate and normalize an Idempotency-Key (8 to 128 chars after trimming).
 *
 * @param {string} key
 * @returns {string}
 */
function normalizeIdempotencyKey(key) {
  const trimmed = String(key ?? '').trim()
  if (!trimmed) {
    throw new CarryAccApiError('Idempotency-Key is required for safe SMM order retries.', {
      status: 400,
      code: 'idempotency_key_required',
    })
  }
  if (trimmed.length < 8 || trimmed.length > 128) {
    throw new CarryAccApiError('Idempotency-Key must contain 8 to 128 characters.', {
      status: 400,
      code: 'idempotency_key_invalid',
    })
  }
  return trimmed
}

/**
 * Parse Retry-After header seconds when present.
 *
 * @param {string | null} headerValue
 * @returns {number | null}
 */
function parseRetryAfter(headerValue) {
  if (!headerValue) return null
  const numeric = Number(headerValue.trim())
  if (Number.isFinite(numeric) && numeric >= 0) return numeric
  const dateMs = Date.parse(headerValue)
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000))
  }
  return null
}

/**
 * Official zero-dependency client for the Carry Acc Open API v1.1.0.
 */
export class CarryAccClient {
  /**
   * @param {{
   *   apiKey: string,
   *   baseUrl?: string,
   *   timeoutMs?: number,
   *   language?: 'en' | 'zh',
   *   userAgent?: string,
   *   fetch?: typeof fetch
   * }} options
   */
  constructor(options = {}) {
    const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : ''
    if (!apiKey) {
      throw new TypeError('CarryAccClient requires a non-empty apiKey.')
    }
    this.apiKey = apiKey
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL)
    this.timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS
    this.language = options.language === 'zh' || options.language === 'en' ? options.language : undefined
    this.userAgent = options.userAgent || `carry-acc-node-sdk/${SDK_VERSION}`
    this._fetch = options.fetch || globalThis.fetch
    if (typeof this._fetch !== 'function') {
      throw new TypeError('A fetch implementation is required (Node.js >= 20 provides global fetch).')
    }
  }

  /**
   * Execute an authenticated request against `/api/v1/...`.
   *
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {{
   *   query?: Record<string, string | number | boolean | undefined | null>,
   *   body?: Record<string, unknown>,
   *   headers?: Record<string, string>,
   *   timeoutMs?: number,
   *   signal?: AbortSignal
   * }} [options]
   * @returns {Promise<any>}
   */
  async request(method, path, options = {}) {
    const url = new URL(`${this.baseUrl}/api/v1${path}`)
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined && value !== null && value !== '') {
          url.searchParams.set(key, String(value))
        }
      }
    }

    const headers = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      'User-Agent': this.userAgent,
      ...(options.headers || {}),
    }

    let bodyString
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      bodyString = JSON.stringify(options.body)
    }

    const effectiveTimeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : this.timeoutMs

    const timeoutController = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      timeoutController.abort()
    }, effectiveTimeoutMs)

    let signal = timeoutController.signal
    if (options.signal) {
      if (typeof AbortSignal.any === 'function') {
        signal = AbortSignal.any([options.signal, timeoutController.signal])
      } else {
        const onExternalAbort = () => timeoutController.abort()
        if (options.signal.aborted) {
          timeoutController.abort()
        } else {
          options.signal.addEventListener('abort', onExternalAbort, { once: true })
        }
      }
    }

    let response
    try {
      response = await this._fetch(url, {
        method,
        headers,
        body: bodyString,
        signal,
      })
    } catch (error) {
      if (timedOut) {
        throw new CarryAccApiError(`Request to ${path} timed out after ${effectiveTimeoutMs}ms.`, {
          status: 0,
          code: 'request_timeout',
          cause: error,
        })
      }
      if (options.signal?.aborted) {
        throw new CarryAccApiError(`Request to ${path} was aborted.`, {
          status: 0,
          code: 'request_aborted',
          cause: error,
        })
      }
      throw new CarryAccApiError(error instanceof Error ? error.message : String(error), {
        status: 0,
        code: 'network_error',
        cause: error,
      })
    } finally {
      clearTimeout(timer)
    }

    const rawText = await response.text()
    let parsed = null
    if (rawText) {
      try {
        parsed = JSON.parse(rawText)
      } catch {
        parsed = null
      }
    }

    const retryAfter = parseRetryAfter(response.headers.get('retry-after'))

    if (!response.ok || (parsed && parsed.success === false)) {
      const apiErr = parsed && typeof parsed === 'object' && parsed.error && typeof parsed.error === 'object'
        ? parsed.error
        : null
      const code = typeof apiErr?.code === 'string' && apiErr.code
        ? apiErr.code
        : `http_${response.status}`
      const message = typeof apiErr?.message === 'string' && apiErr.message
        ? apiErr.message
        : rawText.trim().slice(0, 240) || `HTTP ${response.status} error`
      throw new CarryAccApiError(message, {
        status: response.status,
        code,
        retryAfter,
        body: parsed ?? rawText,
      })
    }

    if (!parsed || typeof parsed !== 'object' || parsed.success !== true || !('data' in parsed)) {
      throw new CarryAccApiError('Unexpected response format from Carry Acc API.', {
        status: response.status,
        code: 'invalid_response',
        body: parsed ?? rawText,
      })
    }

    return parsed.data
  }

  /**
   * 1. GET /api/v1/user/balance
   * Check the USD balance of the account that owns the API key.
   */
  getBalance(options = {}) {
    return this.request('GET', '/user/balance', options)
  }

  /**
   * 2. GET /api/v1/smm/service/list
   * List available SMM services with filtering, sorting, and pagination.
   *
   * @param {{
   *   platform?: string,
   *   category?: string,
   *   group?: 'members' | 'views' | 'reactions' | 'premium' | 'comments' | 'bot_start',
   *   search?: string,
   *   max_average_minutes?: number,
   *   maxAverageMinutes?: number,
   *   service_option?: 'all' | 'refill' | 'cancel' | 'dripfeed' | 'subscription',
   *   serviceOption?: 'all' | 'refill' | 'cancel' | 'dripfeed' | 'subscription',
   *   sort?: 'price_low' | 'price_high' | 'fastest' | 'max_quantity',
   *   page?: number,
   *   per_page?: number,
   *   perPage?: number,
   *   language?: 'en' | 'zh'
   * }} [params]
   */
  listSmmServices(params = {}, options = {}) {
    const query = {
      platform: params.platform,
      category: params.category,
      group: params.group,
      search: params.search,
      max_average_minutes: params.max_average_minutes ?? params.maxAverageMinutes,
      service_option: params.service_option ?? params.serviceOption,
      sort: params.sort,
      page: params.page,
      per_page: params.per_page ?? params.perPage,
      language: params.language ?? this.language,
    }
    return this.request('GET', '/smm/service/list', { ...options, query })
  }

  /**
   * 3. GET /api/v1/smm/service/view/:id
   * Fetch pricing, quantity limits, and target link requirements for a single SMM service.
   */
  getSmmService(serviceId, options = {}) {
    const id = normalizeServiceId(serviceId)
    const language = options.language ?? this.language
    return this.request('GET', `/smm/service/view/${id}`, {
      ...options,
      query: language ? { language } : undefined,
    })
  }

  /**
   * 4. POST /api/v1/smm/order/create
   * Place an SMM order paid from your USD wallet balance.
   * Sends a required `Idempotency-Key` header (8–128 chars). Pass a stable key across retries.
   * Returns HTTP 201 (assigned numeric order number) or HTTP 202 (recorded; poll with `code`).
   */
  createSmmOrder(input, options = {}) {
    if (!input || typeof input !== 'object') {
      throw new CarryAccApiError('Order payload must be an object.', {
        status: 400,
        code: 'invalid_request',
      })
    }
    const serviceId = normalizeServiceId(input.service_id ?? input.serviceId)
    const link = typeof input.link === 'string' ? input.link.trim() : ''
    if (!link) {
      throw new CarryAccApiError('link must be a non-empty target URL.', {
        status: 400,
        code: 'invalid_request',
      })
    }
    const quantity = Number(input.quantity)
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new CarryAccApiError('quantity must be a positive integer.', {
        status: 400,
        code: 'invalid_request',
      })
    }

    const explicitKey = options.idempotencyKey ?? input.idempotencyKey ?? input.idempotency_key
    const idempotencyKey = explicitKey !== undefined
      ? normalizeIdempotencyKey(explicitKey)
      : generateIdempotencyKey('smm')

    const language = input.language ?? options.language ?? this.language
    const body = {
      service_id: serviceId,
      link,
      quantity,
      ...(language ? { language } : {}),
    }

    return this.request('POST', '/smm/order/create', {
      ...options,
      headers: {
        ...(options.headers || {}),
        'Idempotency-Key': idempotencyKey,
      },
      body,
    })
  }

  /**
   * 5. GET /api/v1/smm/order/status/:code
   * Lightweight status poll returning status, start_count, and remains by order code or numeric order number.
   */
  getSmmOrderStatus(code, options = {}) {
    const clean = normalizeOrderCode(code)
    return this.request('GET', `/smm/order/status/${encodeURIComponent(clean)}`, options)
  }

  /**
   * 6. GET /api/v1/smm/order/view/:code
   * Retrieve full SMM order metadata, target link, cost, and progress by order code or numeric order number.
   */
  getSmmOrder(code, options = {}) {
    const clean = normalizeOrderCode(code)
    return this.request('GET', `/smm/order/view/${encodeURIComponent(clean)}`, options)
  }

  /**
   * 7. GET /api/v1/proxy/services
   * List available proxy categories, supported protocols, and billing units.
   */
  listProxyServices(options = {}) {
    return this.request('GET', '/proxy/services', options)
  }

  /**
   * 8. GET /api/v1/proxy/orders
   * List proxy orders owned by the authenticated account (limit 1–50, newest first).
   */
  listProxyOrders(params = {}, options = {}) {
    const query = params.limit !== undefined ? { limit: params.limit } : undefined
    return this.request('GET', '/proxy/orders', { ...options, query })
  }

  /**
   * 9. GET /api/v1/proxy/order/status/:code
   * Check payment status, delivery status, and delivered credential count for a proxy order.
   */
  getProxyOrderStatus(code, options = {}) {
    const clean = normalizeOrderCode(code)
    return this.request('GET', `/proxy/order/status/${encodeURIComponent(clean)}`, options)
  }

  /**
   * 10. GET /api/v1/proxy/order/view/:code
   * Retrieve full proxy order metadata and delivered proxy credentials (`delivery_text`).
   */
  getProxyOrder(code, options = {}) {
    const clean = normalizeOrderCode(code)
    return this.request('GET', `/proxy/order/view/${encodeURIComponent(clean)}`, options)
  }
}

export default CarryAccClient
