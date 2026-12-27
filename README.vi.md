# Carry Acc Open API SDK & Bộ Công Cụ Dành Cho Lập Trình Viên

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Open API v1.1.0](https://img.shields.io/badge/Open%20API-v1.1.0-10b981.svg)](https://carry-acc.cloud/api-docs)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](./node)
[![Python >= 3.9](https://img.shields.io/badge/Python-%3E%3D3.9-3776AB.svg)](./python)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-f59e0b.svg)](#cấu-trúc-thư-mục)

[English](./README.md) | [简体中文](./README.zh-CN.md) | **Tiếng Việt**

Bộ SDK Node.js và Python **không phụ thuộc thư viện ngoài (zero-dependency)** chuẩn production cho [Carry Acc Open API v1.1.0](https://carry-acc.cloud/api-docs), tích hợp sẵn xác thực chữ ký Webhook HMAC-SHA256 và mẫu Telegram Bot chạy ngay.

Tự động hóa kiểm tra số dư USD, đặt đơn & theo dõi [dịch vụ SMM](https://carry-acc.cloud/smm), đồng bộ danh sách & thông tin đăng nhập [Proxy Mạng Xã Hội / Static ISP](https://carry-acc.cloud/proxy/social-media), cùng thông báo Webhook thời gian thực.

---

## Cấu Trúc Thư Mục

```text
carry-acc-sdk/
├── node/                    # @carry-acc/sdk — SDK Node.js >= 20 ESM zero-dependency + TypeScript types
├── python/                  # carry_acc — SDK Python >= 3.9 zero-dependency (chỉ dùng urllib + hmac chuẩn)
├── examples/
│   └── telegram-bot/        # Mẫu Telegram Bot long-polling chạy trên Node.js 20+ không cần cài package
├── README.md                # Tài liệu tiếng Anh
├── README.zh-CN.md          # Tài liệu tiếng Trung giản thể
├── README.vi.md             # Tài liệu tiếng Việt
└── LICENSE                  # Giấy phép MIT
```

---

## Hướng Dẫn Nhanh

### Node.js (`@carry-acc/sdk`, Node >= 20)

```js
import { CarryAccClient, CarryAccApiError } from './node/index.mjs'

const client = new CarryAccClient({
  apiKey: process.env.CARRY_API_KEY, // Lấy tại Account -> Open API
  timeoutMs: 15_000,
})

// 1. Kiểm tra số dư USD
const balance = await client.getBalance()
console.log(`Số dư: $${balance.balance} ${balance.currency}`)

// 2. Tìm kiếm dịch vụ SMM
const catalog = await client.listSmmServices({
  platform: 'telegram',
  group: 'members',
  per_page: 20,
  sort: 'price_low',
})

// 3. Tạo đơn SMM với Idempotency-Key cố định (8–128 ký tự)
try {
  const order = await client.createSmmOrder(
    {
      service_id: catalog.items[0].service_id,
      link: 'https://t.me/your_public_channel',
      quantity: 1000,
    },
    { idempotencyKey: 'smm-order-2026-001' },
  )
  console.log('Mã đơn:', order.code, 'Trạng thái:', order.status, 'Số dư mới:', order.balance.balance)
} catch (err) {
  if (err instanceof CarryAccApiError) {
    console.error(`Lỗi API ${err.status} [${err.code}]: ${err.message}`)
  }
}

// 4. Lấy danh sách đơn proxy & thông tin proxy đã bàn giao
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

# 1. Kiểm tra số dư USD
balance = client.get_balance()
print(f"Số dư: ${balance['balance']} {balance['currency']}")

# 2. Lọc dịch vụ SMM
catalog = client.list_smm_services(
    platform="telegram",
    group="members",
    per_page=20,
    sort="price_low",
)

# 3. Đặt đơn SMM an toàn với Idempotency-Key (8–128 ký tự)
try:
    order = client.create_smm_order(
        service_id=catalog["items"][0]["service_id"],
        link="https://t.me/your_public_channel",
        quantity=1000,
        idempotency_key="smm-order-2026-001",
    )
    print("Mã đơn:", order["code"], "Trạng thái:", order["status"])
except CarryAccApiError as exc:
    print(f"Lỗi API {exc.status} [{exc.code}]: {exc.message}")

# 4. Kiểm tra danh mục proxy & đơn hàng proxy
proxy_services = client.list_proxy_services()
proxy_orders = client.list_proxy_orders(limit=10)
if proxy_orders["items"]:
    detail = client.get_proxy_order(proxy_orders["items"][0]["code"])
    print("Proxy credentials:\n", detail["delivery_text"])
```

---

## Bảng Toàn Bộ Endpoint Open API v1.1.0

Base URL: `https://carry-acc.cloud/api/v1`  
Xác thực: `Authorization: Bearer <CARRY_API_KEY>`

| Nhóm | Phương thức | Endpoint | Phương thức Node.js | Phương thức Python | Mô tả |
| --- | --- | --- | --- | --- | --- |
| **Tài khoản** | `GET` | `/api/v1/user/balance` | `getBalance()` | `get_balance()` | Tra cứu số dư USD của tài khoản sở hữu API Key |
| **SMM** | `GET` | `/api/v1/smm/service/list` | `listSmmServices(params)` | `list_smm_services(...)` | Lọc theo `platform`, `category`, `group`, `search`, `max_average_minutes`, `service_option`, `sort`, `page`, `per_page` (12–80), `language` |
| **SMM** | `GET` | `/api/v1/smm/service/view/:id` | `getSmmService(id, opts)` | `get_smm_service(id, language=...)` | Xem giá `rate_per_1000`, giới hạn `min`/`max` và mô tả dịch vụ |
| **SMM** | `POST` | `/api/v1/smm/order/create` | `createSmmOrder(input, opts)` | `create_smm_order(...)` | Bắt buộc header `Idempotency-Key` (8–128 ký tự). Trả về HTTP `201` (có `order_no`) hoặc `202` (đã ghi nhận, dùng `code` để kiểm tra) |
| **SMM** | `GET` | `/api/v1/smm/order/status/:code` | `getSmmOrderStatus(code)` | `get_smm_order_status(code)` | Tra cứu nhanh trạng thái, `start_count` và `remains` |
| **SMM** | `GET` | `/api/v1/smm/order/view/:code` | `getSmmOrder(code)` | `get_smm_order(code)` | Xem chi tiết đơn SMM, link mục tiêu, chi phí và thời gian |
| **Proxy** | `GET` | `/api/v1/proxy/services` | `listProxyServices()` | `list_proxy_services()` | Liệt kê danh mục proxy, giao thức (`HTTP`/`SOCKS5`), đơn vị tính phí |
| **Proxy** | `GET` | `/api/v1/proxy/orders` | `listProxyOrders({ limit })` | `list_proxy_orders(limit=...)` | Danh sách đơn proxy của tài khoản (`limit` 1–50, mới nhất trước) |
| **Proxy** | `GET` | `/api/v1/proxy/order/status/:code` | `getProxyOrderStatus(code)` | `get_proxy_order_status(code)` | Kiểm tra trạng thái thanh toán, bàn giao và `credential_count` |
| **Proxy** | `GET` | `/api/v1/proxy/order/view/:code` | `getProxyOrder(code)` | `get_proxy_order(code)` | Lấy chi tiết đơn proxy và chuỗi thông tin proxy `delivery_text` |

---

## Xác Thực Webhook HMAC-SHA256

Cấu hình URL Webhook HTTPS trong **Carry Acc Account → Open API** để nhận thông báo đẩy tức thì mà không cần polling liên tục.

### Header & Quy Tắc Ký

| Header | Ví dụ | Mô tả |
| --- | --- | --- |
| `User-Agent` | `CarryAcc-Webhook/1.0` | Định danh hệ thống gửi Webhook |
| `X-Carry-Event` | `proxy.order.delivered` | Tên sự kiện Webhook |
| `X-Carry-Timestamp` | `1700000000` | Thời gian Unix tính bằng giây (dạng chuỗi) |
| `X-Carry-Signature` | `sha256=<64-ký-tự-hex>` | `HMAC-SHA256(secret, "<X-Carry-Timestamp>.<raw_body>")` |

**Các sự kiện hỗ trợ:** `smm.order.completed`, `smm.order.refunded`, `proxy.order.delivered`, `proxy.order.expiring`, `webhook.test`

### Xác thực trên Node.js

```js
import { verifyAndParseWebhook } from './node/index.mjs'

// Truyền đúng raw body UTF-8 (Buffer hoặc string), không serialize lại JSON!
const event = verifyAndParseWebhook({
  rawBody,
  headers: req.headers,
  secret: process.env.CARRY_WEBHOOK_SECRET,
  toleranceSeconds: 300,
})
console.log('Sự kiện hợp lệ:', event.event, event.data)
```

### Xác thực trên Python

```python
from carry_acc import verify_and_parse_webhook

# Truyền đúng bytes raw body ban đầu từ request!
event = verify_and_parse_webhook(
    raw_body=request.body,
    secret=os.environ["CARRY_WEBHOOK_SECRET"],
    headers=request.headers,
    tolerance_seconds=300,
)
print("Sự kiện hợp lệ:", event["event"], event["data"])
```

---

## Mẫu Telegram Bot Khởi Tạo Nhanh

Chạy Telegram Bot không phụ thuộc thư viện ngoài trên Node.js 20+ để xem số dư, tìm dịch vụ SMM, đặt đơn an toàn và lấy thông tin proxy ngay trên Telegram:

```bash
cd examples/telegram-bot
cp .env.example .env
# Điền TELEGRAM_BOT_TOKEN, CARRY_API_KEY và TELEGRAM_ALLOWED_CHAT_IDS vào .env
node --env-file=.env bot.mjs
```

Các lệnh hỗ trợ: `/start`, `/balance`, `/services <query>`, `/order <code_or_smm>`, `/proxy <code_or_list>`. Xem thêm tại [examples/telegram-bot/README.md](./examples/telegram-bot/README.md).

---

## Chạy Kiểm Thử Tự Động

```bash
# Kiểm thử Node.js SDK (Node >= 20)
node --test node/test.mjs

# Kiểm thử Python SDK (Python >= 3.9)
python3 -m unittest discover -s python/tests -v
```

---

## Sản Phẩm, Công Cụ Miễn Phí & Đối Tác Carry Acc

- **Tài liệu Open API & OpenAPI Spec:** https://carry-acc.cloud/api-docs
- **Proxy Mạng Xã Hội & Static ISP:** https://carry-acc.cloud/proxy/social-media
- **Dịch vụ SMM & Tăng Trưởng Mạng Xã Hội:** https://carry-acc.cloud/smm
- **Công cụ Chuyển Đổi Định Dạng Proxy Miễn Phí:** https://carry-acc.cloud/tools/proxy-converter
- **Công cụ Kiểm Tra IP Miễn Phí:** https://carry-acc.cloud/tools/ip-check
- **Chương trình Đối Tác & Reseller:** https://carry-acc.cloud/partner

---

## Giấy Phép

[MIT License](./LICENSE) © 2026 Carry Acc.
