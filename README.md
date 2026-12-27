# Carry Acc Open API SDK & Developer Kit

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Open API v1.1.0](https://img.shields.io/badge/Open%20API-v1.1.0-10b981.svg)](https://carry-acc.cloud/api-docs)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](./node)
[![Python >= 3.9](https://img.shields.io/badge/Python-%3E%3D3.9-3776AB.svg)](./python)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-f59e0b.svg)](#repository-structure)

**English** | [简体中文](./README.zh-CN.md) | [Tiếng Việt](./README.vi.md)

Production-grade, **zero-dependency** Node.js and Python SDKs for the [Carry Acc Open API v1.1.0](https://carry-acc.cloud/api-docs), complete with HMAC-SHA256 webhook verification and a ready-to-run Telegram Bot starter.

Automate wallet balance monitoring, [SMM service](https://carry-acc.cloud/smm) ordering & status polling, [Social Media / ISP Proxy](https://carry-acc.cloud/proxy/social-media) credential syncing, and instant webhook notifications without pulling in heavy runtime dependencies.

---

## Repository Structure

```text
carry-acc-sdk/
├── node/                    # @carry-acc/sdk — Zero-dependency ESM Node.js >= 20 SDK + TypeScript types
├── python/                  # carry_acc — Zero-dependency Python >= 3.9 SDK (urllib + hmac stdlib)
├── examples/
│   └── telegram-bot/        # Zero-dependency Node.js 20+ Telegram Bot long-polling starter
├── README.md                # English documentation
├── README.zh-CN.md          # Simplified Chinese documentation
├── README.vi.md             # Vietnamese documentation
└── LICENSE                  # MIT License
```

---

## Quickstart

### Node.js (`@carry-acc/sdk`, Node >= 20)

```js
import { CarryAccClient, CarryAccApiError, verifyWebhookSignature } from './node/index.mjs'

const client = new CarryAccClient({
  apiKey: process.env.CARRY_API_KEY, // Bearer key from Account -> Open API
  timeoutMs: 15_000,
})

// 1. Check USD wallet balance
const balance = await client.getBalance()
console.log(`Balance: $${balance.balance} ${balance.currency}`)

// 2. Search SMM services
const catalog = await client.listSmmServices({
  platform: 'telegram',
  group: 'members',
  per_page: 20,
  sort: 'price_low',
})

// 3. Create an SMM order with a stable Idempotency-Key (8–128 chars)
try {
  const order = await client.createSmmOrder(
    {
      service_id: catalog.items[0].service_id,
      link: 'https://t.me/your_public_channel',
      quantity: 1000,
    },
    { idempotencyKey: 'smm-order-2026-001' },
  )
  console.log('Created SMM order:', order.code, 'status:', order.status, 'new balance:', order.balance.balance)
} catch (err) {
  if (err instanceof CarryAccApiError) {
    console.error(`API error ${err.status} [${err.code}]: ${err.message}`)
  }
}

// 4. Sync proxy orders & delivered credentials
const proxyOrders = await client.listProxyOrders({ limit: 10 })
if (proxyOrders.items.length > 0) {
  const detail = await client.getProxyOrder(proxyOrders.items[0].code)
  console.log('Proxy credentials:\n', detail.delivery_text)
}
```

### Python (`carry_acc`, Python >= 3.9)

```python
import os
from carry_acc import CarryAccClient, CarryAccApiError

client = CarryAccClient(
    api_key=os.environ["CARRY_API_KEY"],
    timeout=15.0,
)

# 1. Check USD wallet balance
balance = client.get_balance()
print(f"Balance: ${balance['balance']} {balance['currency']}")

# 2. Search SMM services
catalog = client.list_smm_services(
    platform="telegram",
    group="members",
    per_page=20,
    sort="price_low",
)

# 3. Create an SMM order with a stable Idempotency-Key (8–128 chars)
try:
    order = client.create_smm_order(
        service_id=catalog["items"][0]["service_id"],
        link="https://t.me/your_public_channel",
        quantity=1000,
        idempotency_key="smm-order-2026-001",
    )
    print("Order code:", order["code"], "status:", order["status"])
except CarryAccApiError as exc:
    print(f"API error {exc.status} [{exc.code}]: {exc.message}")

# 4. Inspect proxy categories & orders
proxy_services = client.list_proxy_services()
proxy_orders = client.list_proxy_orders(limit=10)
if proxy_orders["items"]:
    detail = client.get_proxy_order(proxy_orders["items"][0]["code"])
    print("Credentials:\n", detail["delivery_text"])
```

---

## Complete Open API v1.1.0 Endpoint Reference

Base URL: `https://carry-acc.cloud/api/v1`  
Authentication: `Authorization: Bearer <CARRY_API_KEY>`

| Category | Method | Endpoint | Node.js Method | Python Method | Notes |
| --- | --- | --- | --- | --- | --- |
| **Account** | `GET` | `/api/v1/user/balance` | `getBalance()` | `get_balance()` | Returns USD balance `{ balance, currency }` |
| **SMM** | `GET` | `/api/v1/smm/service/list` | `listSmmServices(params)` | `list_smm_services(...)` | Filter by `platform`, `category`, `group`, `search`, `max_average_minutes`, `service_option`, `sort`, `page`, `per_page` (12–80), `language` |
| **SMM** | `GET` | `/api/v1/smm/service/view/:id` | `getSmmService(id, opts)` | `get_smm_service(id, language=...)` | Pricing (`rate_per_1000`), `min`/`max`, and target description |
| **SMM** | `POST` | `/api/v1/smm/order/create` | `createSmmOrder(input, opts)` | `create_smm_order(...)` | Requires `Idempotency-Key` header (8–128 chars). Returns HTTP `201` (assigned `order_no`) or `202` (pending; poll with `code`) |
| **SMM** | `GET` | `/api/v1/smm/order/status/:code` | `getSmmOrderStatus(code)` | `get_smm_order_status(code)` | Lightweight status, `start_count`, and `remains` |
| **SMM** | `GET` | `/api/v1/smm/order/view/:code` | `getSmmOrder(code)` | `get_smm_order(code)` | Full SMM order metadata, target link, cost, and timestamps |
| **Proxy** | `GET` | `/api/v1/proxy/services` | `listProxyServices()` | `list_proxy_services()` | Available proxy categories, `protocol_types`, `billing_unit`, `renewable` |
| **Proxy** | `GET` | `/api/v1/proxy/orders` | `listProxyOrders({ limit })` | `list_proxy_orders(limit=...)` | Account proxy orders (`limit` 1–50, newest first) |
| **Proxy** | `GET` | `/api/v1/proxy/order/status/:code` | `getProxyOrderStatus(code)` | `get_proxy_order_status(code)` | Payment status, delivery status, and `credential_count` |
| **Proxy** | `GET` | `/api/v1/proxy/order/view/:code` | `getProxyOrder(code)` | `get_proxy_order(code)` | Full proxy order metadata and delivered `delivery_text` credentials |

---

## HMAC-SHA256 Webhooks

Configure your HTTPS webhook endpoint in **Carry Acc Account → Open API** to receive instant push notifications without polling.

### Delivery Headers & Format

| Header | Example Value | Description |
| --- | --- | --- |
| `User-Agent` | `CarryAcc-Webhook/1.0` | Webhook dispatcher identifier |
| `X-Carry-Event` | `proxy.order.delivered` | Event name |
| `X-Carry-Timestamp` | `1700000000` | Unix timestamp in seconds (string) |
| `X-Carry-Signature` | `sha256=<64-char-hex>` | `HMAC-SHA256(secret, "<X-Carry-Timestamp>.<raw_body>")` |

**Supported Events:** `smm.order.completed`, `smm.order.refunded`, `proxy.order.delivered`, `proxy.order.expiring`, `webhook.test`

**JSON Body Envelope:**
```json
{
  "event": "proxy.order.delivered",
  "timestamp": 1700000000,
  "data": { "...": "..." }
}
```

### Verify Webhooks in Node.js

```js
import { verifyAndParseWebhook } from './node/index.mjs'

// Pass the exact raw UTF-8 request body (Buffer or string) — never re-serialized JSON!
const event = verifyAndParseWebhook({
  rawBody,
  headers: req.headers,
  secret: process.env.CARRY_WEBHOOK_SECRET, // whsec_...
  toleranceSeconds: 300,
})
console.log('Verified webhook event:', event.event, event.data)
```

### Verify Webhooks in Python

```python
from carry_acc import verify_and_parse_webhook

# Pass the exact raw request bytes — never re-serialized JSON!
event = verify_and_parse_webhook(
    raw_body=request.body,
    secret=os.environ["CARRY_WEBHOOK_SECRET"],  # whsec_...
    headers=request.headers,
    tolerance_seconds=300,
)
print("Verified webhook event:", event["event"], event["data"])
```

---

## Telegram Bot Starter

Launch a zero-dependency Telegram bot to monitor balances, browse SMM services, create idempotent SMM orders, and pull proxy credentials right from Telegram:

```bash
cd examples/telegram-bot
cp .env.example .env
# Edit .env with TELEGRAM_BOT_TOKEN, CARRY_API_KEY, and TELEGRAM_ALLOWED_CHAT_IDS
node --env-file=.env bot.mjs
```

Supported commands: `/start`, `/balance`, `/services <query>`, `/order <code_or_smm>`, `/proxy <code_or_list>`. See [examples/telegram-bot/README.md](./examples/telegram-bot/README.md) for full details.

---

## Running Tests

Both test suites use local mock HTTP servers with zero external dependencies:

```bash
# Node.js SDK tests (Node >= 20)
node --test node/test.mjs

# Python SDK tests (Python >= 3.9)
python3 -m unittest discover -s python/tests -v
```

---

## Carry Acc Products, Free Tools & Partner Links

- **Open API Documentation & OpenAPI Spec:** https://carry-acc.cloud/api-docs
- **Social Media & Static ISP Proxies:** https://carry-acc.cloud/proxy/social-media
- **SMM Panel & Growth Services:** https://carry-acc.cloud/smm
- **Free Proxy Format Converter:** https://carry-acc.cloud/tools/proxy-converter
- **Free IP Check & Purity Tool:** https://carry-acc.cloud/tools/ip-check
- **Partner & Reseller Program:** https://carry-acc.cloud/partner

---

## License

[MIT License](./LICENSE) © 2026 Carry Acc.
