import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import crypto from 'node:crypto'

import {
  CarryAccClient,
  CarryAccApiError,
  CarryAccWebhookError,
  WEBHOOK_HEADERS,
  WEBHOOK_EVENTS,
  generateIdempotencyKey,
  signWebhookPayload,
  verifyWebhookSignature,
  verifyAndParseWebhook,
} from './index.mjs'

const TEST_API_KEY = 'cacc_live_test_key_1234567890'

const SAMPLE_SMM_SERVICE = {
  service_id: 76,
  platform: 'telegram',
  category: 'Telegram Members',
  name: 'Telegram Members',
  name_original: 'Telegram Members',
  type: 'Default',
  rate_per_1000: 0.64,
  currency: 'USD',
  min: 500,
  max: 20000,
  refill: false,
  cancel: true,
  dripfeed: false,
  average_time: '2 hours',
  description: 'Use a public Telegram channel URL.',
}

const SAMPLE_SMM_ORDER_STATUS = {
  id: '42',
  order_no: '42',
  code: 'PGSMM1700000000000DEMO1',
  status: 'processing',
  start_count: null,
  remains: 1000,
}

const SAMPLE_SMM_ORDER = {
  ...SAMPLE_SMM_ORDER_STATUS,
  service_id: 76,
  service_name: 'Telegram Members',
  platform: 'telegram',
  link: 'https://t.me/your_public_channel',
  quantity: 1000,
  cost: 0.64,
  currency: 'USD',
  created_at: 1700000000,
  updated_at: 1700000000,
}

const SAMPLE_PROXY_SERVICE = {
  id: 'static-isp',
  name: 'Static Residential (ISP)',
  protocol_types: ['HTTP', 'SOCKS5'],
  billing_unit: 'ip',
  renewable: true,
}

const SAMPLE_PROXY_ORDER_STATUS = {
  code: 'PGPROXY1700000000000DEMO1',
  status: 'delivered',
  payment_status: 'paid',
  credential_count: 2,
  delivered_at: 1700000600,
}

const SAMPLE_PROXY_ORDER = {
  ...SAMPLE_PROXY_ORDER_STATUS,
  platform: 'social-media',
  country: 'us',
  protocol: 'HTTP',
  period_days: 30,
  quantity: 2,
  cost: 7.5,
  currency: 'USD',
  delivery_text: '198.51.100.10:8080:user1:pass1',
  created_at: 1700000000,
  updated_at: 1700000600,
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const raw = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(raw),
    ...extraHeaders,
  })
  res.end(raw)
}

describe('CarryAccClient (Open API v1.1.0)', () => {
  let server
  let baseUrl
  const recordedRequests = []

  before(async () => {
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      const rawBody = await readRequestBody(req)
      const parsedBody = rawBody ? JSON.parse(rawBody) : null

      recordedRequests.push({
        method: req.method,
        pathname: url.pathname,
        searchParams: Object.fromEntries(url.searchParams.entries()),
        headers: req.headers,
        body: parsedBody,
      })

      // Special slow endpoint for timeout testing
      if (url.pathname === '/api/v1/user/balance' && req.headers['x-test-slow'] === '1') {
        setTimeout(() => {
          if (!res.writableEnded) {
            sendJson(res, 200, { success: true, data: { balance: 1, currency: 'USD' } })
          }
        }, 250)
        return
      }

      // Special non-JSON gateway failure test
      if (url.pathname === '/api/v1/user/balance' && req.headers['x-test-bad-gateway'] === '1') {
        res.writeHead(502, { 'Content-Type': 'text/plain' })
        res.end('Bad Gateway')
        return
      }

      // Enforce Bearer auth
      const auth = req.headers.authorization || ''
      if (!auth.startsWith('Bearer ')) {
        return sendJson(res, 401, {
          success: false,
          error: { code: 'api_key_missing', message: 'Bearer API key is required.' },
        })
      }
      if (auth !== `Bearer ${TEST_API_KEY}`) {
        return sendJson(res, 401, {
          success: false,
          error: { code: 'api_key_invalid', message: 'API key is invalid or disabled.' },
        })
      }

      // Rate limit test trigger
      if (req.headers['x-test-rate-limit'] === '1') {
        return sendJson(
          res,
          429,
          { success: false, error: { code: 'rate_limited', message: 'Too many requests. Please retry later.' } },
          { 'Retry-After': '30' },
        )
      }

      // 1. GET /api/v1/user/balance
      if (req.method === 'GET' && url.pathname === '/api/v1/user/balance') {
        return sendJson(res, 200, { success: true, data: { balance: 142.75, currency: 'USD' } })
      }

      // 2. GET /api/v1/smm/service/list
      if (req.method === 'GET' && url.pathname === '/api/v1/smm/service/list') {
        return sendJson(res, 200, {
          success: true,
          data: {
            items: [SAMPLE_SMM_SERVICE],
            platforms: [{ platform: 'telegram', serviceCount: 1 }],
            groups: [{ key: 'members', labelZh: '成员增长', labelEn: 'Members', serviceCount: 1 }],
            _meta: {
              total: 1,
              page: Number(url.searchParams.get('page') || 1),
              perPage: Number(url.searchParams.get('per_page') || 40),
              pages: 1,
              serviceCount: 1,
              categoryCount: 1,
              updatedAt: 1700000000000,
            },
          },
        })
      }

      // 3. GET /api/v1/smm/service/view/:id
      if (req.method === 'GET' && url.pathname === '/api/v1/smm/service/view/76') {
        return sendJson(res, 200, { success: true, data: SAMPLE_SMM_SERVICE })
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/smm/service/view/999999') {
        return sendJson(res, 404, {
          success: false,
          error: { code: 'service_not_found', message: 'SMM service is not available.' },
        })
      }

      // 4. POST /api/v1/smm/order/create
      if (req.method === 'POST' && url.pathname === '/api/v1/smm/order/create') {
        const key = String(req.headers['idempotency-key'] || '').trim()
        if (!key) {
          return sendJson(res, 400, {
            success: false,
            error: { code: 'idempotency_key_required', message: 'Idempotency-Key is required for safe SMM order retries.' },
          })
        }
        if (key.length < 8 || key.length > 128) {
          return sendJson(res, 400, {
            success: false,
            error: { code: 'idempotency_key_invalid', message: 'Idempotency-Key must contain 8 to 128 characters.' },
          })
        }
        if (parsedBody?.quantity === 999999) {
          return sendJson(res, 402, {
            success: false,
            error: { code: 'insufficient_balance', message: 'Insufficient balance. Need 0.64 USD more.' },
          })
        }
        if (key === 'pending-order-202-key') {
          return sendJson(res, 202, {
            success: true,
            data: {
              ...SAMPLE_SMM_ORDER,
              id: null,
              order_no: null,
              status: 'pending',
              remains: null,
              balance: { balance: 142.11, currency: 'USD' },
            },
          })
        }
        return sendJson(res, 201, {
          success: true,
          data: {
            ...SAMPLE_SMM_ORDER,
            balance: { balance: 142.11, currency: 'USD' },
          },
        })
      }

      // 5. GET /api/v1/smm/order/status/:code
      if (req.method === 'GET' && url.pathname === `/api/v1/smm/order/status/${SAMPLE_SMM_ORDER_STATUS.code}`) {
        return sendJson(res, 200, { success: true, data: SAMPLE_SMM_ORDER_STATUS })
      }

      // 6. GET /api/v1/smm/order/view/:code
      if (req.method === 'GET' && url.pathname === `/api/v1/smm/order/view/${SAMPLE_SMM_ORDER_STATUS.code}`) {
        return sendJson(res, 200, { success: true, data: SAMPLE_SMM_ORDER })
      }

      // 7. GET /api/v1/proxy/services
      if (req.method === 'GET' && url.pathname === '/api/v1/proxy/services') {
        return sendJson(res, 200, { success: true, data: { items: [SAMPLE_PROXY_SERVICE] } })
      }

      // 8. GET /api/v1/proxy/orders
      if (req.method === 'GET' && url.pathname === '/api/v1/proxy/orders') {
        return sendJson(res, 200, { success: true, data: { items: [SAMPLE_PROXY_ORDER], total: 1 } })
      }

      // 9. GET /api/v1/proxy/order/status/:code
      if (req.method === 'GET' && url.pathname === `/api/v1/proxy/order/status/${SAMPLE_PROXY_ORDER_STATUS.code}`) {
        return sendJson(res, 200, { success: true, data: SAMPLE_PROXY_ORDER_STATUS })
      }

      // 10. GET /api/v1/proxy/order/view/:code
      if (req.method === 'GET' && url.pathname === `/api/v1/proxy/order/view/${SAMPLE_PROXY_ORDER_STATUS.code}`) {
        return sendJson(res, 200, { success: true, data: SAMPLE_PROXY_ORDER })
      }

      return sendJson(res, 404, {
        success: false,
        error: { code: 'order_not_found', message: 'Not found.' },
      })
    })

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    baseUrl = `http://127.0.0.1:${port}`
  })

  after(async () => {
    await new Promise((resolve) => server.close(resolve))
  })

  it('normalizes baseUrl with or without trailing /api/v1', async () => {
    const clientA = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl: `${baseUrl}/api/v1/` })
    const balance = await clientA.getBalance()
    assert.deepEqual(balance, { balance: 142.75, currency: 'USD' })
    assert.equal(recordedRequests.at(-1).pathname, '/api/v1/user/balance')
    assert.equal(recordedRequests.at(-1).headers.authorization, `Bearer ${TEST_API_KEY}`)
  })

  it('1. GET /api/v1/user/balance', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const res = await client.getBalance()
    assert.equal(res.balance, 142.75)
    assert.equal(res.currency, 'USD')
  })

  it('2. GET /api/v1/smm/service/list with query filters', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const res = await client.listSmmServices({
      platform: 'telegram',
      group: 'members',
      search: 'Telegram',
      maxAverageMinutes: 120,
      serviceOption: 'cancel',
      sort: 'price_low',
      page: 2,
      perPage: 20,
      language: 'zh',
    })
    assert.equal(res.items.length, 1)
    assert.equal(res.items[0].service_id, 76)
    const last = recordedRequests.at(-1)
    assert.equal(last.pathname, '/api/v1/smm/service/list')
    assert.deepEqual(last.searchParams, {
      platform: 'telegram',
      group: 'members',
      search: 'Telegram',
      max_average_minutes: '120',
      service_option: 'cancel',
      sort: 'price_low',
      page: '2',
      per_page: '20',
      language: 'zh',
    })
  })

  it('3. GET /api/v1/smm/service/view/:id', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const svc = await client.getSmmService(76, { language: 'en' })
    assert.equal(svc.service_id, 76)
    assert.equal(svc.rate_per_1000, 0.64)
    assert.equal(recordedRequests.at(-1).pathname, '/api/v1/smm/service/view/76')
    assert.equal(recordedRequests.at(-1).searchParams.language, 'en')
  })

  it('4. POST /api/v1/smm/order/create (HTTP 201 with explicit key & HTTP 202 with pending status & auto key)', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })

    // Explicit Idempotency-Key -> HTTP 201
    const created = await client.createSmmOrder(
      { service_id: 76, link: 'https://t.me/your_public_channel', quantity: 1000 },
      { idempotencyKey: 'smm-order-2026-001' },
    )
    assert.equal(created.code, 'PGSMM1700000000000DEMO1')
    assert.equal(created.balance.balance, 142.11)
    const req201 = recordedRequests.at(-1)
    assert.equal(req201.method, 'POST')
    assert.equal(req201.pathname, '/api/v1/smm/order/create')
    assert.equal(req201.headers['idempotency-key'], 'smm-order-2026-001')
    assert.deepEqual(req201.body, {
      service_id: 76,
      link: 'https://t.me/your_public_channel',
      quantity: 1000,
    })

    // HTTP 202 pending order (no numeric id yet)
    const pending = await client.createSmmOrder(
      { serviceId: 76, link: 'https://t.me/your_public_channel', quantity: 1000 },
      { idempotencyKey: 'pending-order-202-key' },
    )
    assert.equal(pending.id, null)
    assert.equal(pending.status, 'pending')

    // Auto-generated Idempotency-Key
    await client.createSmmOrder({ service_id: 76, link: 'https://t.me/your_public_channel', quantity: 1000 })
    const autoKey = recordedRequests.at(-1).headers['idempotency-key']
    assert.ok(autoKey && autoKey.length >= 8 && autoKey.length <= 128)
  })

  it('rejects invalid Idempotency-Key client-side', () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    assert.throws(
      () => client.createSmmOrder(
        { service_id: 76, link: 'https://t.me/your_public_channel', quantity: 1000 },
        { idempotencyKey: 'short' },
      ),
      (err) => err instanceof CarryAccApiError && err.code === 'idempotency_key_invalid' && err.status === 400,
    )
  })

  it('5. GET /api/v1/smm/order/status/:code', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const status = await client.getSmmOrderStatus(SAMPLE_SMM_ORDER_STATUS.code)
    assert.equal(status.status, 'processing')
    assert.equal(status.remains, 1000)
    assert.equal(recordedRequests.at(-1).pathname, `/api/v1/smm/order/status/${SAMPLE_SMM_ORDER_STATUS.code}`)
  })

  it('6. GET /api/v1/smm/order/view/:code', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const order = await client.getSmmOrder(SAMPLE_SMM_ORDER_STATUS.code)
    assert.equal(order.cost, 0.64)
    assert.equal(order.link, 'https://t.me/your_public_channel')
    assert.equal(recordedRequests.at(-1).pathname, `/api/v1/smm/order/view/${SAMPLE_SMM_ORDER_STATUS.code}`)
  })

  it('7. GET /api/v1/proxy/services', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const res = await client.listProxyServices()
    assert.equal(res.items.length, 1)
    assert.equal(res.items[0].id, 'static-isp')
    assert.deepEqual(res.items[0].protocol_types, ['HTTP', 'SOCKS5'])
    assert.equal(recordedRequests.at(-1).pathname, '/api/v1/proxy/services')
  })

  it('8. GET /api/v1/proxy/orders with limit', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const res = await client.listProxyOrders({ limit: 15 })
    assert.equal(res.total, 1)
    assert.equal(res.items[0].code, SAMPLE_PROXY_ORDER_STATUS.code)
    assert.equal(recordedRequests.at(-1).pathname, '/api/v1/proxy/orders')
    assert.equal(recordedRequests.at(-1).searchParams.limit, '15')
  })

  it('9. GET /api/v1/proxy/order/status/:code', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const status = await client.getProxyOrderStatus(SAMPLE_PROXY_ORDER_STATUS.code)
    assert.equal(status.status, 'delivered')
    assert.equal(status.credential_count, 2)
    assert.equal(recordedRequests.at(-1).pathname, `/api/v1/proxy/order/status/${SAMPLE_PROXY_ORDER_STATUS.code}`)
  })

  it('10. GET /api/v1/proxy/order/view/:code', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    const order = await client.getProxyOrder(SAMPLE_PROXY_ORDER_STATUS.code)
    assert.equal(order.delivery_text, '198.51.100.10:8080:user1:pass1')
    assert.equal(order.country, 'us')
    assert.equal(recordedRequests.at(-1).pathname, `/api/v1/proxy/order/view/${SAMPLE_PROXY_ORDER_STATUS.code}`)
  })

  it('surfaces CarryAccApiError for 401, 402, 404, 429 (with Retry-After), and 502', async () => {
    const badAuthClient = new CarryAccClient({ apiKey: 'cacc_live_wrong', baseUrl })
    await assert.rejects(
      () => badAuthClient.getBalance(),
      (err) => err instanceof CarryAccApiError && err.status === 401 && err.code === 'api_key_invalid',
    )

    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl })
    await assert.rejects(
      () => client.createSmmOrder(
        { service_id: 76, link: 'https://t.me/test', quantity: 999999 },
        { idempotencyKey: 'insufficient-bal-key' },
      ),
      (err) => err instanceof CarryAccApiError && err.status === 402 && err.code === 'insufficient_balance',
    )

    await assert.rejects(
      () => client.getSmmService(999999),
      (err) => err instanceof CarryAccApiError && err.status === 404 && err.code === 'service_not_found',
    )

    await assert.rejects(
      () => client.getBalance({ headers: { 'x-test-rate-limit': '1' } }),
      (err) => err instanceof CarryAccApiError && err.status === 429 && err.code === 'rate_limited' && err.retryAfter === 30,
    )

    await assert.rejects(
      () => client.getBalance({ headers: { 'x-test-bad-gateway': '1' } }),
      (err) => err instanceof CarryAccApiError && err.status === 502 && err.code === 'http_502',
    )
  })

  it('aborts with CarryAccApiError(request_timeout) on timeout', async () => {
    const client = new CarryAccClient({ apiKey: TEST_API_KEY, baseUrl, timeoutMs: 40 })
    await assert.rejects(
      () => client.getBalance({ headers: { 'x-test-slow': '1' } }),
      (err) => err instanceof CarryAccApiError && err.code === 'request_timeout' && err.status === 0,
    )
  })
})

describe('HMAC-SHA256 Webhook verification (matches server/customerWebhookPg.ts)', () => {
  const secret = 'whsec_0123456789abcdef0123456789abcdef0123456789abcdef'
  const timestamp = '1700000000'
  const payloadObj = {
    event: 'proxy.order.delivered',
    timestamp: 1700000000,
    data: { code: 'PGPROXY1700000000000DEMO1', credential_count: 2 },
  }
  const rawBody = JSON.stringify(payloadObj)

  it('produces identical HMAC-SHA256 signature as server/customerWebhookPg.ts', () => {
    const expectedHex = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
    const sig = signWebhookPayload(secret, timestamp, rawBody)
    assert.equal(sig, `sha256=${expectedHex}`)
    assert.equal(WEBHOOK_HEADERS.event, 'X-Carry-Event')
    assert.equal(WEBHOOK_HEADERS.timestamp, 'X-Carry-Timestamp')
    assert.equal(WEBHOOK_HEADERS.signature, 'X-Carry-Signature')
    assert.ok(WEBHOOK_EVENTS.includes('proxy.order.delivered'))
    assert.ok(WEBHOOK_EVENTS.includes('smm.order.completed'))
  })

  it('verifies valid signature with explicit parameters, headers object, and Buffer body', () => {
    const signature = signWebhookPayload(secret, timestamp, rawBody)

    assert.equal(
      verifyWebhookSignature({ rawBody, secret, signature, timestamp, now: 1700000100 }),
      true,
    )
    assert.equal(
      verifyWebhookSignature({
        rawBody: Buffer.from(rawBody, 'utf8'),
        secret,
        headers: {
          'x-carry-event': 'proxy.order.delivered',
          'x-carry-timestamp': timestamp,
          'x-carry-signature': signature,
        },
        now: 1700000050,
      }),
      true,
    )

    const parsed = verifyAndParseWebhook({
      rawBody,
      secret,
      headers: {
        'X-Carry-Event': 'proxy.order.delivered',
        'X-Carry-Timestamp': timestamp,
        'X-Carry-Signature': signature,
      },
      now: 1700000010,
    })
    assert.deepEqual(parsed, payloadObj)
  })

  it('rejects wrong secret, tampered payload, missing prefix, or stale timestamp', () => {
    const signature = signWebhookPayload(secret, timestamp, rawBody)

    // Wrong secret
    assert.equal(
      verifyWebhookSignature({ rawBody, secret: 'whsec_wrong', signature, timestamp, now: 1700000010 }),
      false,
    )
    // Tampered body
    assert.equal(
      verifyWebhookSignature({ rawBody: rawBody + ' ', secret, signature, timestamp, now: 1700000010 }),
      false,
    )
    // Missing sha256= prefix
    assert.equal(
      verifyWebhookSignature({ rawBody, secret, signature: signature.replace(/^sha256=/, ''), timestamp, now: 1700000010 }),
      false,
    )
    // Stale timestamp (> 300s)
    assert.equal(
      verifyWebhookSignature({ rawBody, secret, signature, timestamp, toleranceSeconds: 300, now: 1700000500 }),
      false,
    )
    // Tolerance disabled accepts older timestamp if HMAC matches
    assert.equal(
      verifyWebhookSignature({ rawBody, secret, signature, timestamp, toleranceSeconds: 0, now: 1800000000 }),
      true,
    )
    // verifyAndParseWebhook throws CarryAccWebhookError
    assert.throws(
      () => verifyAndParseWebhook({ rawBody, secret: 'whsec_wrong', signature, timestamp, now: 1700000010 }),
      (err) => err instanceof CarryAccWebhookError && err.code === 'invalid_webhook_signature',
    )
  })

  it('generates valid idempotency keys', () => {
    const key = generateIdempotencyKey('bot')
    assert.ok(key.startsWith('bot_'))
    assert.ok(key.length >= 8 && key.length <= 128)
  })
})
