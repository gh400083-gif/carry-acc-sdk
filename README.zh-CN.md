# Carry Acc Open API SDK 与开发者工具包

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Open API v1.1.0](https://img.shields.io/badge/Open%20API-v1.1.0-10b981.svg)](https://carry-acc.cloud/api-docs)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](./node)
[![Python >= 3.9](https://img.shields.io/badge/Python-%3E%3D3.9-3776AB.svg)](./python)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-f59e0b.svg)](#目录结构)

[English](./README.md) | **简体中文** | [Tiếng Việt](./README.vi.md)

面向生产环境的 **零依赖** Node.js 与 Python SDK，完整适配 [Carry Acc Open API v1.1.0](https://carry-acc.cloud/api-docs)，内置 HMAC-SHA256 Webhook 验签工具与开箱即用的 Telegram Bot 模板。

无需安装繁重的第三方运行依赖，即可快速实现美元余额监控、[SMM 社媒增长服务](https://carry-acc.cloud/smm) 查询与幂等下单、[社媒 / 静态住宅 ISP 代理](https://carry-acc.cloud/proxy/social-media) 订单与凭据同步，以及实时 Webhook 回调验签。

---

## 目录结构

```text
carry-acc-sdk/
├── node/                    # @carry-acc/sdk — 零依赖 Node.js >= 20 ESM SDK + TypeScript 类型定义
├── python/                  # carry_acc — 零依赖 Python >= 3.9 SDK（仅使用标准库 urllib + hmac）
├── examples/
│   └── telegram-bot/        # 零依赖 Node.js 20+ Telegram Bot 长轮询启动模板
├── README.md                # 英文文档
├── README.zh-CN.md          # 简体中文文档
├── README.vi.md             # 越南语文档
└── LICENSE                  # MIT 开源协议
```

---

## 快速开始

### Node.js（`@carry-acc/sdk`，Node >= 20）

```js
import { CarryAccClient, CarryAccApiError } from './node/index.mjs'

const client = new CarryAccClient({
  apiKey: process.env.CARRY_API_KEY, // 前往 客户中心 -> Open API 获取
  timeoutMs: 15_000,
})

// 1. 查询美元账户余额
const balance = await client.getBalance()
console.log(`当前余额: $${balance.balance} ${balance.currency}`)

// 2. 筛选 SMM 服务目录
const catalog = await client.listSmmServices({
  platform: 'telegram',
  group: 'members',
  per_page: 20,
  sort: 'price_low',
  language: 'zh',
})

// 3. 使用余额提交 SMM 订单（必须携带 8–128 字符的 Idempotency-Key）
try {
  const order = await client.createSmmOrder(
    {
      service_id: catalog.items[0].service_id,
      link: 'https://t.me/your_public_channel',
      quantity: 1000,
    },
    { idempotencyKey: 'smm-order-2026-001' },
  )
  console.log('下单成功:', order.code, '状态:', order.status, '扣款后余额:', order.balance.balance)
} catch (err) {
  if (err instanceof CarryAccApiError) {
    console.error(`API 错误 ${err.status} [${err.code}]: ${err.message}`)
  }
}

// 4. 拉取代理订单与已交付凭据
const proxyOrders = await client.listProxyOrders({ limit: 10 })
if (proxyOrders.items.length > 0) {
  const detail = await client.getProxyOrder(proxyOrders.items[0].code)
  console.log('代理凭据:\n', detail.delivery_text)
}
```

### Python（`carry_acc`，Python >= 3.9）

```python
import os
from carry_acc import CarryAccClient, CarryAccApiError

client = CarryAccClient(
    api_key=os.environ["CARRY_API_KEY"],
    timeout=15.0,
)

# 1. 查询美元余额
balance = client.get_balance()
print(f"当前余额: ${balance['balance']} {balance['currency']}")

# 2. 筛选 SMM 服务目录
catalog = client.list_smm_services(
    platform="telegram",
    group="members",
    per_page=20,
    sort="price_low",
    language="zh",
)

# 3. 余额下单（超时重试请复用同一个 Idempotency-Key 和参数）
try:
    order = client.create_smm_order(
        service_id=catalog["items"][0]["service_id"],
        link="https://t.me/your_public_channel",
        quantity=1000,
        idempotency_key="smm-order-2026-001",
    )
    print("订单编码:", order["code"], "状态:", order["status"])
except CarryAccApiError as exc:
    print(f"API 错误 {exc.status} [{exc.code}]: {exc.message}")

# 4. 查询代理目录与订单凭据
proxy_services = client.list_proxy_services()
proxy_orders = client.list_proxy_orders(limit=10)
if proxy_orders["items"]:
    detail = client.get_proxy_order(proxy_orders["items"][0]["code"])
    print("代理凭据:\n", detail["delivery_text"])
```

---

## Open API v1.1.0 全量接口一览

接口基础地址：`https://carry-acc.cloud/api/v1`  
鉴权方式：`Authorization: Bearer <CARRY_API_KEY>`

| 分类 | 方法 | 接口路径 | Node.js 方法 | Python 方法 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **账户** | `GET` | `/api/v1/user/balance` | `getBalance()` | `get_balance()` | 查询当前 API Key 所属账户美元余额 |
| **SMM** | `GET` | `/api/v1/smm/service/list` | `listSmmServices(params)` | `list_smm_services(...)` | 支持 `platform`、`category`、`group`、`search`、`max_average_minutes`、`service_option`、`sort`、`page`、`per_page`（12–80）、`language` |
| **SMM** | `GET` | `/api/v1/smm/service/view/:id` | `getSmmService(id, opts)` | `get_smm_service(id, language=...)` | 查询单个服务千次报价 `rate_per_1000`、最小/最大数量及链接要求 |
| **SMM** | `POST` | `/api/v1/smm/order/create` | `createSmmOrder(input, opts)` | `create_smm_order(...)` | 必传 `Idempotency-Key` 请求头（8–128 字符）；返回 HTTP `201`（含数字订单号）或 `202`（已建单待分配，请凭 `code` 轮询） |
| **SMM** | `GET` | `/api/v1/smm/order/status/:code` | `getSmmOrderStatus(code)` | `get_smm_order_status(code)` | 轻量查询处理状态、`start_count` 与 `remains` |
| **SMM** | `GET` | `/api/v1/smm/order/view/:code` | `getSmmOrder(code)` | `get_smm_order(code)` | 查询完整订单服务信息、目标链接、费用与时间戳 |
| **代理** | `GET` | `/api/v1/proxy/services` | `listProxyServices()` | `list_proxy_services()` | 查询在售代理品类、支持协议、计费单位与续费能力 |
| **代理** | `GET` | `/api/v1/proxy/orders` | `listProxyOrders({ limit })` | `list_proxy_orders(limit=...)` | 列出当前账户代理订单（`limit` 1–50，按创建时间倒序） |
| **代理** | `GET` | `/api/v1/proxy/order/status/:code` | `getProxyOrderStatus(code)` | `get_proxy_order_status(code)` | 轻量查询支付状态、交付状态与可用凭据数量 `credential_count` |
| **代理** | `GET` | `/api/v1/proxy/order/view/:code` | `getProxyOrder(code)` | `get_proxy_order(code)` | 获取代理订单详情与已交付凭据文本 `delivery_text` |

---

## HMAC-SHA256 Webhook 实时推送与验签

前往 **Carry Acc 客户中心 → Open API** 配置 HTTPS Webhook 地址与密钥（`whsec_...`），即可在订单完成或代理交付时接收实时推送。

### 回调请求头与签名规则

| 请求头 | 示例值 | 说明 |
| --- | --- | --- |
| `User-Agent` | `CarryAcc-Webhook/1.0` | Carry Acc Webhook 推送标识 |
| `X-Carry-Event` | `proxy.order.delivered` | 回调事件名 |
| `X-Carry-Timestamp` | `1700000000` | 秒级 Unix 时间戳字符串 |
| `X-Carry-Signature` | `sha256=<64位十六进制>` | `HMAC-SHA256(secret, "<X-Carry-Timestamp>.<原始请求体>")` |

**支持事件：** `smm.order.completed`、`smm.order.refunded`、`proxy.order.delivered`、`proxy.order.expiring`、`webhook.test`

### Node.js 验签示例

```js
import { verifyAndParseWebhook } from './node/index.mjs'

// 请务必传入原始 UTF-8 请求体（Buffer 或字符串），切勿先 JSON.parse 再序列化！
const event = verifyAndParseWebhook({
  rawBody,
  headers: req.headers,
  secret: process.env.CARRY_WEBHOOK_SECRET,
  toleranceSeconds: 300,
})
console.log('已验签事件:', event.event, event.data)
```

### Python 验签示例

```python
from carry_acc import verify_and_parse_webhook

# 请务必传入原始字节串，切勿先反序列化后再重新 dumps！
event = verify_and_parse_webhook(
    raw_body=request.body,
    secret=os.environ["CARRY_WEBHOOK_SECRET"],
    headers=request.headers,
    tolerance_seconds=300,
)
print("已验签事件:", event["event"], event["data"])
```

---

## Telegram Bot 机器人模板

无需 `npm install`，直接基于 Node.js 20+ 运行零依赖 Telegram Bot，随时查余额、搜服务、幂等下单与拉取代理凭据：

```bash
cd examples/telegram-bot
cp .env.example .env
# 在 .env 中填入 TELEGRAM_BOT_TOKEN、CARRY_API_KEY 与 TELEGRAM_ALLOWED_CHAT_IDS
node --env-file=.env bot.mjs
```

支持指令：`/start`、`/balance`、`/services <query>`、`/order <code_or_smm>`、`/proxy <code_or_list>`。完整说明见 [examples/telegram-bot/README.md](./examples/telegram-bot/README.md)。

---

## 运行自动化测试

```bash
# Node.js SDK 单元测试（Node >= 20）
node --test node/test.mjs

# Python SDK 单元测试（Python >= 3.9）
python3 -m unittest discover -s python/tests -v
```

---

## Carry Acc 产品、免费工具与合作计划

- **Open API 文档与接口调试：** https://carry-acc.cloud/api-docs
- **社媒与静态住宅 ISP 代理：** https://carry-acc.cloud/proxy/social-media
- **SMM 社媒增长面板：** https://carry-acc.cloud/smm
- **免费代理格式转换工具：** https://carry-acc.cloud/tools/proxy-converter
- **免费 IP 纯净度检测工具：** https://carry-acc.cloud/tools/ip-check
- **代理商与合作伙伴计划：** https://carry-acc.cloud/partner

---

## 开源协议

[MIT License](./LICENSE) © 2026 Carry Acc.
