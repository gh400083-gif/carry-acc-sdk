export declare const DEFAULT_BASE_URL: 'https://carry-acc.cloud'
export declare const DEFAULT_TIMEOUT_MS: 15000
export declare const SDK_VERSION: string

export declare const WEBHOOK_HEADERS: Readonly<{
  event: 'X-Carry-Event'
  timestamp: 'X-Carry-Timestamp'
  signature: 'X-Carry-Signature'
}>

export type WebhookEventName =
  | 'smm.order.completed'
  | 'smm.order.refunded'
  | 'proxy.order.delivered'
  | 'proxy.order.expiring'
  | 'webhook.test'

export declare const WEBHOOK_EVENTS: readonly WebhookEventName[]

export type ApiLanguage = 'en' | 'zh'
export type UsdCurrency = 'USD'

export type SmmServiceGroup =
  | 'members'
  | 'views'
  | 'reactions'
  | 'premium'
  | 'comments'
  | 'bot_start'

export type SmmServiceOption =
  | 'all'
  | 'refill'
  | 'cancel'
  | 'dripfeed'
  | 'subscription'

export type SmmServiceSort =
  | 'price_low'
  | 'price_high'
  | 'fastest'
  | 'max_quantity'

export type SmmOrderStatus =
  | 'pending'
  | 'processing'
  | 'in_progress'
  | 'completed'
  | 'partial'
  | 'canceled'
  | 'failed'

export interface Balance {
  balance: number
  currency: UsdCurrency
}

export interface SmmService {
  service_id: number
  platform: string
  category: string
  name: string
  name_original: string
  type: string
  rate_per_1000: number
  currency: UsdCurrency
  min: number
  max: number
  refill: boolean
  cancel: boolean
  dripfeed: boolean
  average_time: string
  description: string
}

export interface SmmServiceListMeta {
  total: number
  page: number
  perPage: number
  pages: number
  serviceCount: number
  categoryCount: number
  updatedAt: number | null
}

export interface SmmServiceList {
  items: SmmService[]
  platforms: Array<{ platform: string; serviceCount: number }>
  groups: Array<{ key: string; labelZh: string; labelEn: string; serviceCount: number }>
  _meta: SmmServiceListMeta
}

export interface SmmOrderProgress {
  id: string | null
  order_no: string | null
  code: string
  status: SmmOrderStatus
  start_count: number | null
  remains: number | null
}

export interface SmmOrder extends SmmOrderProgress {
  service_id: number
  service_name: string
  platform: string
  link: string
  quantity: number
  cost: number
  currency: UsdCurrency
  created_at: number
  updated_at: number
}

export interface SmmCreatedOrder extends SmmOrder {
  balance: Balance
}

export interface ProxyService {
  id: string
  name: string
  protocol_types: string[]
  billing_unit: string
  renewable: boolean
}

export interface ProxyServiceList {
  items: ProxyService[]
}

export interface ProxyOrderStatus {
  code: string
  status: string
  payment_status: string
  credential_count: number
  delivered_at: number | null
}

export interface ProxyOrder extends ProxyOrderStatus {
  platform: string
  country: string
  protocol: string
  period_days: number
  quantity: number
  cost: number
  currency: UsdCurrency
  delivery_text: string
  created_at: number
  updated_at: number
}

export interface ProxyOrderList {
  items: ProxyOrder[]
  total: number
}

export interface CarryAccClientOptions {
  apiKey: string
  baseUrl?: string
  timeoutMs?: number
  language?: ApiLanguage
  userAgent?: string
  fetch?: typeof fetch
}

export interface RequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
  headers?: Record<string, string>
}

export interface ListSmmServicesParams {
  platform?: string
  category?: string
  group?: SmmServiceGroup
  search?: string
  max_average_minutes?: number
  maxAverageMinutes?: number
  service_option?: SmmServiceOption
  serviceOption?: SmmServiceOption
  sort?: SmmServiceSort
  page?: number
  per_page?: number
  perPage?: number
  language?: ApiLanguage
}

export interface GetSmmServiceOptions extends RequestOptions {
  language?: ApiLanguage
}

export interface CreateSmmOrderInput {
  service_id?: number
  serviceId?: number
  link: string
  quantity: number
  language?: ApiLanguage
  idempotencyKey?: string
  idempotency_key?: string
}

export interface CreateSmmOrderOptions extends RequestOptions {
  idempotencyKey?: string
  language?: ApiLanguage
}

export interface ListProxyOrdersParams {
  limit?: number
}

export interface VerifyWebhookOptions {
  rawBody?: string | Buffer | Uint8Array
  payload?: string | Buffer | Uint8Array
  secret: string
  signature?: string
  timestamp?: string | number
  headers?: Record<string, string | string[] | undefined> | Headers
  toleranceSeconds?: number | null
  now?: number
}

export interface WebhookPayload<T = Record<string, unknown>> {
  event: WebhookEventName | string
  timestamp: number
  data: T
}

export declare class CarryAccApiError extends Error {
  readonly status: number
  readonly code: string
  readonly retryAfter: number | null
  readonly body: unknown
  constructor(
    message: string,
    details?: {
      status?: number
      code?: string
      retryAfter?: number | null
      body?: unknown
      cause?: unknown
    },
  )
}

export declare class CarryAccWebhookError extends Error {
  readonly code: string
  constructor(message: string, code?: string)
}

export declare function generateIdempotencyKey(prefix?: string): string

export declare function signWebhookPayload(
  secret: string,
  timestamp: string | number,
  rawBody: string | Buffer | Uint8Array,
): string

export declare function verifyWebhookSignature(options: VerifyWebhookOptions): boolean

export declare function verifyAndParseWebhook<T = Record<string, unknown>>(
  options: VerifyWebhookOptions,
): WebhookPayload<T>

export declare class CarryAccClient {
  readonly apiKey: string
  readonly baseUrl: string
  readonly timeoutMs: number
  readonly language?: ApiLanguage
  readonly userAgent: string

  constructor(options: CarryAccClientOptions)

  request<T = unknown>(
    method: 'GET' | 'POST',
    path: string,
    options?: RequestOptions & {
      query?: Record<string, string | number | boolean | undefined | null>
      body?: Record<string, unknown>
    },
  ): Promise<T>

  getBalance(options?: RequestOptions): Promise<Balance>
  listSmmServices(params?: ListSmmServicesParams, options?: RequestOptions): Promise<SmmServiceList>
  getSmmService(serviceId: number, options?: GetSmmServiceOptions): Promise<SmmService>
  createSmmOrder(input: CreateSmmOrderInput, options?: CreateSmmOrderOptions): Promise<SmmCreatedOrder>
  getSmmOrderStatus(code: string | number, options?: RequestOptions): Promise<SmmOrderProgress>
  getSmmOrder(code: string | number, options?: RequestOptions): Promise<SmmOrder>
  listProxyServices(options?: RequestOptions): Promise<ProxyServiceList>
  listProxyOrders(params?: ListProxyOrdersParams, options?: RequestOptions): Promise<ProxyOrderList>
  getProxyOrderStatus(code: string, options?: RequestOptions): Promise<ProxyOrderStatus>
  getProxyOrder(code: string, options?: RequestOptions): Promise<ProxyOrder>
}

export default CarryAccClient
