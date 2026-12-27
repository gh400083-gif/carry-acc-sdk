import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CarryAccClient, CarryAccApiError } from '../../node/index.mjs'

const TELEGRAM_API_BASE = 'https://api.telegram.org'
const MAX_MESSAGE_CHARS = 3900

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function truncateText(text, maxLen = MAX_MESSAGE_CHARS) {
  const str = String(text || '')
  if (str.length <= maxLen) return str
  return `${str.slice(0, maxLen - 20)}\n\n... (truncated)`
}

function parseAllowedChatIds(raw) {
  if (!raw || !raw.trim()) return null
  const ids = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return ids.length ? new Set(ids) : null
}

function formatApiError(error) {
  if (error instanceof CarryAccApiError) {
    const retryNote = error.retryAfter ? ` (retry after ${error.retryAfter}s)` : ''
    return `<b>API Error</b> [${escapeHtml(error.code)}]: ${escapeHtml(error.message)}${escapeHtml(retryNote)}`
  }
  return `<b>Unexpected Error</b>: ${escapeHtml(error instanceof Error ? error.message : String(error))}`
}

function helpMessage() {
  return [
    '<b>Carry Acc Open API Bot</b>',
    '',
    '<b>Commands:</b>',
    '• <code>/balance</code> — Check USD wallet balance',
    '• <code>/services &lt;query&gt;</code> — Search SMM services (e.g. <code>/services telegram</code>)',
    '• <code>/services view &lt;id&gt;</code> — View single SMM service details',
    '• <code>/order &lt;code&gt;</code> — Check SMM order details &amp; progress',
    '• <code>/order &lt;service_id&gt; &lt;link&gt; &lt;qty&gt;</code> — Create an SMM order (idempotent)',
    '• <code>/proxy</code> or <code>/proxy list</code> — List recent proxy orders',
    '• <code>/proxy services</code> — List available proxy categories',
    '• <code>/proxy &lt;code&gt;</code> — View proxy order &amp; delivered credentials',
    '',
    '<b>Carry Acc Resources:</b>',
    '• API Docs: https://carry-acc.cloud/api-docs',
    '• SMM Panel: https://carry-acc.cloud/smm',
    '• Social Media Proxies: https://carry-acc.cloud/proxy/social-media',
    '• Proxy Format Converter: https://carry-acc.cloud/tools/proxy-converter',
    '• IP Check Tool: https://carry-acc.cloud/tools/ip-check',
  ].join('\n')
}

/**
 * Pure command router so handlers can be tested or reused with webhooks as well as long-polling.
 *
 * @param {string} rawText
 * @param {{ client: CarryAccClient; chatId: string | number; messageId: string | number }} ctx
 * @returns {Promise<string | null>}
 */
export async function handleCommand(rawText, ctx) {
  const text = String(rawText || '').trim()
  if (!text.startsWith('/')) return null

  const parts = text.split(/\s+/)
  const command = parts[0].split('@')[0].toLowerCase()
  const args = parts.slice(1)
  const { client, chatId, messageId } = ctx

  try {
    if (command === '/start' || command === '/help') {
      return helpMessage()
    }

    if (command === '/balance') {
      const data = await client.getBalance()
      return `<b>Carry Acc Balance</b>\nBalance: <code>$${Number(data.balance).toFixed(4)} ${escapeHtml(data.currency)}</code>`
    }

    if (command === '/services') {
      if (args[0]?.toLowerCase() === 'view' && args[1]) {
        const svc = await client.getSmmService(Number(args[1]))
        return [
          `<b>SMM Service #${escapeHtml(svc.service_id)}</b>`,
          `Name: ${escapeHtml(svc.name)}`,
          `Platform: <code>${escapeHtml(svc.platform)}</code> | Category: ${escapeHtml(svc.category)}`,
          `Rate / 1,000: <code>$${escapeHtml(svc.rate_per_1000)} ${escapeHtml(svc.currency)}</code>`,
          `Quantity: <code>${escapeHtml(svc.min)}</code> – <code>${escapeHtml(svc.max)}</code>`,
          `Average Time: ${escapeHtml(svc.average_time || 'N/A')}`,
          `Refill: ${svc.refill ? 'Yes' : 'No'} | Cancel: ${svc.cancel ? 'Yes' : 'No'}`,
          svc.description ? `\n${escapeHtml(svc.description)}` : '',
        ].filter(Boolean).join('\n')
      }

      const query = args.join(' ').trim()
      const result = await client.listSmmServices({
        search: query || undefined,
        per_page: 12,
        sort: 'price_low',
      })

      if (!result.items.length) {
        return `No SMM services matched <code>${escapeHtml(query)}</code>.`
      }

      const lines = result.items.slice(0, 10).map((svc) => (
        `• <code>#${escapeHtml(svc.service_id)}</code> [${escapeHtml(svc.platform)}] ${escapeHtml(svc.name)}\n`
        + `  <code>$${escapeHtml(svc.rate_per_1000)}/1k</code> | min ${escapeHtml(svc.min)} – max ${escapeHtml(svc.max)}`
      ))

      return truncateText([
        `<b>SMM Services${query ? ` (${escapeHtml(query)})` : ''}</b>`,
        `Showing ${lines.length} of ${escapeHtml(result._meta.total)} matching services:`,
        '',
        ...lines,
        '',
        'Inspect details: <code>/services view &lt;id&gt;</code>',
      ].join('\n'))
    }

    if (command === '/order') {
      if (!args.length) {
        return [
          '<b>Usage:</b>',
          '• Check order: <code>/order PGSMM1700000000000DEMO1</code>',
          '• Quick status: <code>/order status PGSMM1700000000000DEMO1</code>',
          '• Create order: <code>/order 76 https://t.me/your_channel 1000</code>',
        ].join('\n')
      }

      if (args[0].toLowerCase() === 'status' && args[1]) {
        const st = await client.getSmmOrderStatus(args[1])
        return [
          `<b>SMM Order Status</b>`,
          `Code: <code>${escapeHtml(st.code)}</code>`,
          `Order No: <code>${escapeHtml(st.order_no ?? 'pending')}</code>`,
          `Status: <code>${escapeHtml(st.status)}</code>`,
          `Start Count: <code>${escapeHtml(st.start_count ?? 'N/A')}</code> | Remains: <code>${escapeHtml(st.remains ?? 'N/A')}</code>`,
        ].join('\n')
      }

      if (args.length === 1) {
        const order = await client.getSmmOrder(args[0])
        return [
          `<b>SMM Order Details</b>`,
          `Code: <code>${escapeHtml(order.code)}</code>`,
          `Order No: <code>${escapeHtml(order.order_no ?? 'pending')}</code>`,
          `Service: #${escapeHtml(order.service_id)} ${escapeHtml(order.service_name)} (${escapeHtml(order.platform)})`,
          `Target: ${escapeHtml(order.link)}`,
          `Quantity: <code>${escapeHtml(order.quantity)}</code> | Cost: <code>$${escapeHtml(order.cost)} ${escapeHtml(order.currency)}</code>`,
          `Status: <code>${escapeHtml(order.status)}</code>`,
          `Start: <code>${escapeHtml(order.start_count ?? 'N/A')}</code> | Remains: <code>${escapeHtml(order.remains ?? 'N/A')}</code>`,
        ].join('\n')
      }

      if (args.length >= 3) {
        const serviceId = Number(args[0])
        const link = args[1]
        const quantity = Number(args[2])
        // Deterministic per Telegram message so duplicate update deliveries stay idempotent.
        const idempotencyKey = `tgbot_${chatId}_${messageId}`
        const created = await client.createSmmOrder(
          { service_id: serviceId, link, quantity },
          { idempotencyKey },
        )
        return [
          `<b>SMM Order Created</b>`,
          `Code: <code>${escapeHtml(created.code)}</code>`,
          `Order No: <code>${escapeHtml(created.order_no ?? 'pending (HTTP 202)')}</code>`,
          `Service: #${escapeHtml(created.service_id)} ${escapeHtml(created.service_name)}`,
          `Quantity: <code>${escapeHtml(created.quantity)}</code> | Cost: <code>$${escapeHtml(created.cost)} ${escapeHtml(created.currency)}</code>`,
          `Status: <code>${escapeHtml(created.status)}</code>`,
          `Remaining Balance: <code>$${Number(created.balance.balance).toFixed(4)} ${escapeHtml(created.balance.currency)}</code>`,
        ].join('\n')
      }

      return 'Invalid <code>/order</code> arguments. Send <code>/order</code> for usage examples.'
    }

    if (command === '/proxy') {
      const sub = (args[0] || 'list').trim()
      const lowerSub = sub.toLowerCase()

      if (lowerSub === 'services') {
        const res = await client.listProxyServices()
        if (!res.items.length) return 'No proxy categories currently listed.'
        const lines = res.items.map((svc) => (
          `• <b>${escapeHtml(svc.name)}</b> (<code>${escapeHtml(svc.id)}</code>)\n`
          + `  Protocols: ${escapeHtml(svc.protocol_types.join(', '))} | Billing: ${escapeHtml(svc.billing_unit)} | Renewable: ${svc.renewable ? 'Yes' : 'No'}`
        ))
        return truncateText(['<b>Carry Acc Proxy Categories</b>', '', ...lines].join('\n'))
      }

      if (lowerSub === 'list') {
        const res = await client.listProxyOrders({ limit: 10 })
        if (!res.items.length) {
          return 'No proxy orders found for this API key.\nBrowse proxies: https://carry-acc.cloud/proxy/social-media'
        }
        const lines = res.items.map((order) => (
          `• <code>${escapeHtml(order.code)}</code> [${escapeHtml(order.status)}]\n`
          + `  ${escapeHtml(order.country.toUpperCase())} | ${escapeHtml(order.protocol)} | qty ${escapeHtml(order.quantity)} | creds ${escapeHtml(order.credential_count)} | $${escapeHtml(order.cost)}`
        ))
        return truncateText([
          `<b>Recent Proxy Orders (${escapeHtml(res.total)})</b>`,
          '',
          ...lines,
          '',
          'Inspect credentials: <code>/proxy &lt;code&gt;</code>',
        ].join('\n'))
      }

      if (lowerSub === 'status' && args[1]) {
        const st = await client.getProxyOrderStatus(args[1])
        return [
          `<b>Proxy Order Status</b>`,
          `Code: <code>${escapeHtml(st.code)}</code>`,
          `Status: <code>${escapeHtml(st.status)}</code> | Payment: <code>${escapeHtml(st.payment_status)}</code>`,
          `Credentials Delivered: <code>${escapeHtml(st.credential_count)}</code>`,
        ].join('\n')
      }

      const order = await client.getProxyOrder(sub)
      const credLines = order.delivery_text
        ? order.delivery_text.split(/\r?\n/).filter(Boolean)
        : []
      const preview = credLines.length
        ? `\n\n<b>Credentials (${credLines.length}):</b>\n<pre>${escapeHtml(credLines.slice(0, 20).join('\n'))}</pre>`
        : '\n\nNo visible credentials delivered yet.'

      return truncateText([
        `<b>Proxy Order Details</b>`,
        `Code: <code>${escapeHtml(order.code)}</code>`,
        `Status: <code>${escapeHtml(order.status)}</code> | Payment: <code>${escapeHtml(order.payment_status)}</code>`,
        `Region: <code>${escapeHtml(order.country.toUpperCase())}</code> | Protocol: <code>${escapeHtml(order.protocol)}</code> | Period: ${escapeHtml(order.period_days)}d`,
        `Quantity: <code>${escapeHtml(order.quantity)}</code> | Cost: <code>$${escapeHtml(order.cost)} ${escapeHtml(order.currency)}</code>`,
        preview,
      ].join('\n'))
    }

    return null
  } catch (error) {
    return formatApiError(error)
  }
}

async function telegramRequest(token, method, payload, timeoutMs = 35_000) {
  const response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const data = await response.json()
  if (!response.ok || !data.ok) {
    throw new Error(`Telegram API ${method} failed: ${data.description || response.status}`)
  }
  return data.result
}

async function startPolling() {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim()
  const carryApiKey = process.env.CARRY_API_KEY?.trim()
  const baseUrl = process.env.CARRY_API_BASE_URL?.trim() || 'https://carry-acc.cloud'
  const pollTimeoutSeconds = Math.max(5, Math.min(50, Number(process.env.POLL_TIMEOUT_SECONDS || 25) || 25))
  const allowedChatIds = parseAllowedChatIds(process.env.TELEGRAM_ALLOWED_CHAT_IDS)

  if (!botToken) {
    console.error('Missing TELEGRAM_BOT_TOKEN environment variable.')
    process.exit(1)
  }
  if (!carryApiKey) {
    console.error('Missing CARRY_API_KEY environment variable.')
    process.exit(1)
  }

  const client = new CarryAccClient({ apiKey: carryApiKey, baseUrl })
  let running = true
  let offset = 0

  const stop = (signal) => {
    console.log(`Received ${signal}, shutting down Carry Acc Telegram bot...`)
    running = false
  }
  process.on('SIGINT', () => stop('SIGINT'))
  process.on('SIGTERM', () => stop('SIGTERM'))

  const me = await telegramRequest(botToken, 'getMe', {}, 15_000)
  console.log(`Carry Acc Telegram bot started as @${me.username} (API base: ${client.baseUrl})`)

  while (running) {
    try {
      const updates = await telegramRequest(
        botToken,
        'getUpdates',
        {
          offset,
          timeout: pollTimeoutSeconds,
          allowed_updates: ['message'],
        },
        (pollTimeoutSeconds + 10) * 1000,
      )

      for (const update of updates) {
        offset = update.update_id + 1
        const msg = update.message
        if (!msg?.text || !msg?.chat?.id) continue

        const chatId = String(msg.chat.id)
        if (allowedChatIds && !allowedChatIds.has(chatId)) {
          await telegramRequest(botToken, 'sendMessage', {
            chat_id: chatId,
            text: 'Unauthorized chat. Add your chat ID to TELEGRAM_ALLOWED_CHAT_IDS.',
          })
          continue
        }

        const reply = await handleCommand(msg.text, {
          client,
          chatId,
          messageId: msg.message_id,
        })
        if (!reply) continue

        await telegramRequest(botToken, 'sendMessage', {
          chat_id: chatId,
          text: reply,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        })
      }
    } catch (error) {
      if (!running) break
      console.error('Polling error:', error instanceof Error ? error.message : String(error))
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
if (isMain) {
  startPolling().catch((error) => {
    console.error('Fatal startup error:', error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
