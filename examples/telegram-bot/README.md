# Carry Acc Telegram Bot Starter (Zero-Dependency Node.js 20+)

A production-ready Telegram Bot starter powered by the **Carry Acc Open API v1.1.0** (`../../node/index.mjs`) and native Node.js 20+ `fetch` long-polling — **zero `npm install` required**.

## Features

- Check USD wallet balance (`/balance`)
- Search and inspect SMM services (`/services <query>`, `/services view <id>`)
- Track or place idempotent SMM orders (`/order <code>`, `/order <service_id> <link> <quantity>`)
  - Uses deterministic `Idempotency-Key: tgbot_<chatId>_<messageId>` so duplicate Telegram deliveries never double-charge
- List proxy categories, recent proxy orders, and inspect delivered proxy credentials (`/proxy`, `/proxy services`, `/proxy <code>`)
- Optional `TELEGRAM_ALLOWED_CHAT_IDS` allowlist to restrict wallet access to your own ops/reseller chats

## Quickstart

1. Create a bot via [@BotFather](https://t.me/BotFather) and copy your `TELEGRAM_BOT_TOKEN`.
2. Generate your `CARRY_API_KEY` from **Carry Acc Account → Open API** ([API Docs](https://carry-acc.cloud/api-docs)).
3. Copy `.env.example` to `.env` and fill in your credentials:

```bash
cd examples/telegram-bot
cp .env.example .env
```

4. Start the bot with Node.js 20.6+ (native `--env-file` support, zero dependencies):

```bash
node --env-file=.env bot.mjs
```

## Supported Commands

| Command | API Endpoint Used | Description |
| --- | --- | --- |
| `/start` | — | Show command help & Carry Acc links |
| `/balance` | `GET /api/v1/user/balance` | Check current USD balance |
| `/services <query>` | `GET /api/v1/smm/service/list` | Search SMM services by keyword (sorted lowest price first) |
| `/services view <id>` | `GET /api/v1/smm/service/view/:id` | Show detailed pricing, limits, and description |
| `/order <code>` | `GET /api/v1/smm/order/view/:code` | Look up SMM order status, start count, and remains |
| `/order status <code>` | `GET /api/v1/smm/order/status/:code` | Lightweight SMM order status check |
| `/order <service_id> <link> <qty>` | `POST /api/v1/smm/order/create` | Submit an idempotent SMM order using wallet balance |
| `/proxy` or `/proxy list` | `GET /api/v1/proxy/orders` | List your 10 most recent proxy orders |
| `/proxy services` | `GET /api/v1/proxy/services` | List available proxy categories & protocols |
| `/proxy status <code>` | `GET /api/v1/proxy/order/status/:code` | Lightweight proxy order delivery check |
| `/proxy <code>` | `GET /api/v1/proxy/order/view/:code` | Fetch full proxy order metadata and delivered credentials |

## Security Tip

Always set `TELEGRAM_ALLOWED_CHAT_IDS` in `.env` when running a bot connected to a live balance API key so unauthorized Telegram users cannot query your credentials or spend your wallet balance.

## Useful Links

- [Carry Acc Open API Documentation](https://carry-acc.cloud/api-docs)
- [SMM Services Catalog](https://carry-acc.cloud/smm)
- [Social Media & ISP Proxies](https://carry-acc.cloud/proxy/social-media)
- [Proxy Format Converter](https://carry-acc.cloud/tools/proxy-converter)
- [IP Check Tool](https://carry-acc.cloud/tools/ip-check)
- [Reseller & Partner Program](https://carry-acc.cloud/partner)
