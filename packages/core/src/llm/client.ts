/**
 * OpenAI 兼容与 Anthropic Messages 客户端。
 * - 文件缓存含服务商、地址、协议、模型、提示词版本、消息及思考设置。
 * - 从回复里取 JSON（兼容 ```json 包裹），validate 失败把原因追加给模型重试，最多 2 次
 * - 429 / 5xx / 网络错误退避重试；400/401/402/403 等直接报错
 * - 记录每次用量，按单价估算花费；budgetYuan 是累计花费上限（本进程花费 + initialSpentYuan）。
 *   每次请求前按「输入估算 + min(max_tokens, RESERVE_OUTPUT_TOKENS) 的输出」预留，用结算量更新已花金额（多退少补；
 *   上限只在发请求前检查，一次请求实际用得比预留多时，累计花费可能略超上限）。
 * - 调用失败抛出的错误上带 costYuan（失败前已经花掉的钱），方便调用方记账。
 * - chatStream：流式文字（课堂、助教）。缓存键规则同 chatJson（user 换成消息列表）；命中缓存时把整段按小块回放、不花钱；
 *   预算预留、失败计费、onUsage 同 chatJson；只在收到第一个字之前重试，之后断开就报错（带已收到的文字和估算花费）。
 */
import type { LlmClient, LlmContentPart, LlmJsonRequest, LlmJsonResult } from '../types.ts'
import { FileCache, sha256 } from './cache.ts'
import { extractJson } from './json.ts'
import { DEFAULT_PRICES, FALLBACK_PRICE, RESERVE_OUTPUT_TOKENS, costYuan, roughTokens, yuanText, type ModelPrice } from './pricing.ts'
import { type ChatMessage, type DetailedUsage, type Protocol, readCompletion, readCompletionEvent, wireHeaders, wireMessages } from './protocol.ts'
import { type ProviderId, isLocalProvider, modelPreset, modelPrice, providerPreset } from './providers.ts'
import { readSse } from './sse.ts'

/**
 * 思考模式。DeepSeek 在 /chat/completions 上：
 * - 'disabled' → thinking: { type: 'disabled' }
 * - 'enabled'  → thinking: { type: 'enabled' }
 * - 'low' | 'high' | 'max' → thinking 开 + reasoning_effort
 * 不设置就不发这些字段（走服务端默认；deepseek-flash 默认开思考、effort=high）。
 */
export type ThinkingMode = 'disabled' | 'enabled' | 'low' | 'high' | 'max'

/** 在共用的 LlmJsonRequest 上加了可选的思考模式 */
export interface ChatJsonRequest<T> extends LlmJsonRequest<T> {
  thinking?: ThinkingMode
  /** 连接测试每次都要读取模型当下的回答。 */
  noCache?: boolean
  /** 业务步骤需要异步复核时使用；命中缓存时也运行同一个校验。 */
  validateAsync?: (raw: unknown) => Promise<T>
}

export interface UsageRecord {
  at: string
  step: string
  model: string
  provider?: ProviderId
  cached: boolean
  /** 本次调用（含校验重试）的请求次数；命中缓存为 0 */
  requests: number
  promptTokens: number
  completionTokens: number
  cachedPromptTokens: number
  cacheWriteTokens?: number
  cacheWrite1hTokens?: number
  reasoningTokens: number
  costYuan: number
  ms: number
  ok: boolean
  error?: string
  /** 流式调用：从发请求到收到第一个字的毫秒数（命中缓存时为回放第一块的时间） */
  firstTokenMs?: number
}

/** 流式调用的一条消息（system 单独传） */
export type ChatStreamMessage = { role: ChatMessage['role']; content: string }

export interface ChatStreamRequest<Message extends ChatMessage = ChatStreamMessage> {
  step: string
  promptVersion: string
  system: string
  /** system 之后的多轮消息，最后一条应是 user。进缓存键（同 chatJson 的 user） */
  messages: Message[]
  model?: string
  temperature?: number
  maxTokens?: number
  thinking?: ThinkingMode
  /** 课堂可在已验证的中转型号上显式发送 DeepSeek 开关。其他请求沿用连接预设。 */
  useDeepSeekRelayThinking?: boolean
  /** 每收到一段正文回调一次；命中缓存时按小块回放 */
  onDelta?: (text: string) => void
  /** 调用方取消（例如浏览器断开）：中止请求，不重试 */
  signal?: AbortSignal
  /** 不读也不写缓存 */
  noCache?: boolean
}

export interface ChatStreamResult {
  text: string
  usage: DetailedUsage
  cached: boolean
  costYuan: number
  /** stop | length | …；命中缓存时为 stop */
  finishReason: string
  /** 从发请求到第一个字的毫秒数；一个字都没有时为 null */
  firstTokenMs: number | null
  ms: number
}

/** 能流式调用的客户端（server 用 'chatStream' in client 判断） */
export interface LlmStreamClient {
  chatStream(req: ChatStreamRequest): Promise<ChatStreamResult>
}

export interface CreateLlmClientOptions {
  apiKey?: string
  baseUrl: string
  defaultModel?: string
  provider?: ProviderId
  protocol?: Protocol
  /** Anthropic 流式课堂和助教可标记稳定前缀，默认关闭。 */
  promptCache?: boolean
  cacheDir: string
  /** 累计花费上限（元），超出抛 BudgetExceededError。累计 = initialSpentYuan + 本进程花费 */
  budgetYuan?: number
  /** 之前已经花掉的钱（元），例如从调用记录表里汇总；让上限跨进程有效 */
  initialSpentYuan?: number
  /** 让连接测试与正在运行的模型共用同一份额度。 */
  budget?: LlmBudget
  fetchImpl?: typeof fetch
  /** 单价表（元 / 百万 tokens），按模型名查；默认 DeepSeek 峰时价 */
  prices?: Record<string, ModelPrice>
  /** 不在单价表里的模型用这个价 */
  fallbackPrice?: ModelPrice
  /** 请求默认的思考模式（单个请求可覆盖） */
  thinking?: ThinkingMode
  /** 是否发 response_format: json_object（默认 true；不支持的服务商可关） */
  jsonMode?: boolean
  /** 默认 max_tokens（单个请求 maxTokens 可覆盖），默认 16384 */
  maxTokens?: number
  /** 校验失败的最多重试次数，默认 2 */
  maxValidationRetries?: number
  /** 429/5xx/网络错误的最多重试次数，默认 4 */
  maxHttpRetries?: number
  /** 退避基数（毫秒），默认 1000，按 2^n 增长，上限 30 秒 */
  backoffBaseMs?: number
  /** 单次请求超时（毫秒），默认 300000 */
  timeoutMs?: number
  /** 测试时注入，替代真实等待 */
  sleep?: (ms: number) => Promise<void>
  /** 流式：两段数据之间最长等多久（毫秒），默认 60000；超过算断开 */
  streamIdleMs?: number
  /** 流式命中缓存时回放：每块字数（默认 24）和块间隔（毫秒，默认 12；测试设 0） */
  replayChunkChars?: number
  replayDelayMs?: number
  /** 每次 chatJson / chatStream 结束（成功或失败）回调一条用量记录 */
  onUsage?: (r: UsageRecord) => void
  /** 调试日志（重试、截断等）；不会包含 Key */
  log?: (msg: string) => void
}

export interface LlmClientExt extends LlmClient, LlmStreamClient {
  chatJson<T>(req: ChatJsonRequest<T>): Promise<LlmJsonResult<T> & { usage: DetailedUsage }>
  chatStream(req: ChatStreamRequest<ChatMessage>): Promise<ChatStreamResult>
  /** 本进程到目前为止的用量记录 */
  usage(): UsageRecord[]
  /** 累计估算花费（元，含 initialSpentYuan），不含缓存命中 */
  spentYuan(): number
}

/** 额度不够时给学生看的话（课堂、助教、分析、识别统一用这一句） */
export function budgetMessage(spent: number, budget: number): string {
  return `这次要用的额度不够（已花 ${yuanText(spent)} / 上限 ${yuanText(budget)}）`
}

/** 判断一段错误文字是不是额度不够（任务表里只存了文字；也认 M2 之前的「花费上限已到」） */
export function isBudgetMessage(text: string | null | undefined): boolean {
  return !!text && (text.includes('这次要用的额度不够') || text.includes('花费上限已到'))
}

export class BudgetExceededError extends Error {
  spentYuan: number
  budgetYuan: number
  /** 这次请求要预留的额度（元）；不知道时为 0 */
  neededYuan: number
  constructor(spent: number, budget: number, needed = 0) {
    super(budgetMessage(spent, budget))
    this.name = 'BudgetExceededError'
    this.spentYuan = spent
    this.budgetYuan = budget
    this.neededYuan = needed
  }
}

export class LlmHttpError extends Error {
  status: number
  retryable: boolean
  retryAfterMs?: number
  constructor(status: number, message: string, retryable: boolean) {
    super(message)
    this.name = 'LlmHttpError'
    this.status = status
    this.retryable = retryable
  }
}

export class LlmValidationError extends Error {
  attempts: number
  reasons: string[]
  constructor(step: string, reasons: string[]) {
    super(`${step}：模型输出 ${reasons.length} 次都没通过校验，最后一次原因：${reasons[reasons.length - 1]}`)
    this.name = 'LlmValidationError'
    this.attempts = reasons.length
    this.reasons = reasons
  }
}

/** 流式调用中途断开（已经收到过文字，不再重试）。partialText 是断开前收到的正文 */
export class LlmStreamError extends Error {
  partialText: string
  constructor(message: string, partialText: string) {
    super(message)
    this.name = 'LlmStreamError'
    this.partialText = partialText
  }
}

interface CompletionOut {
  content: string
  finishReason: string
  usage: DetailedUsage
  reasoningTokens: number
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export interface LlmBudget {
  reserve(estimate: number): (actual: number) => void
  spentYuan(): number
  /** 当前上限（元）；没有上限为 undefined */
  limitYuan?(): number | undefined
  /** 改上限（设置页「调高上限」），立即对之后的请求生效 */
  setLimit?(limit: number | undefined): void
}

export function createLlmBudget(limit?: number, initialSpentYuan = 0): LlmBudget {
  let spent = Math.max(0, initialSpentYuan)
  let reserved = 0
  return {
    reserve(estimate) {
      if (limit !== undefined && (limit === 0 || spent + reserved + estimate > limit)) {
        throw new BudgetExceededError(spent, limit, estimate)
      }
      reserved += estimate
      return (actual) => {
        spent += actual
        reserved -= estimate
      }
    },
    spentYuan: () => spent,
    limitYuan: () => limit,
    setLimit(next) {
      limit = next
    },
  }
}

export interface CacheScope {
  provider: ProviderId
  protocol: Protocol
  baseUrl: string
}

/**
 * 缓存键里的连接范围：不同服务商、地址的同名型号不共用缓存。
 * DeepSeek 不带范围，键和 M1 一样：从 M1 升级上来重新接上 Key 后，以前分析过的卷子、识别过的页照样命中缓存。
 */
export function cacheScope(provider: ProviderId | undefined, protocol: Protocol, baseUrl: string): CacheScope | undefined {
  if (!provider || provider === 'deepseek') return undefined
  return { provider, protocol, baseUrl: baseUrl.replace(/\/+$/, '') }
}

/** 实际发给服务商的思考设置：只有 DeepSeek（Chat Completions）发，其他服务商按预设关掉，不进缓存键 */
export function wireThinking(provider: ProviderId, protocol: Protocol, requested?: ThinkingMode, fallback?: ThinkingMode): ThinkingMode | undefined {
  return providerPreset(provider).thinking === 'deepseek' && protocol === 'openai' ? requested ?? fallback : undefined
}

/** 目前仅这个中转型号经过课堂实测，不能由名称前缀推断其他模型的协议。 */
export function supportsDeepSeekRelayThinking(provider: ProviderId | undefined, protocol: Protocol | undefined, model: string) {
  return provider === 'custom' && protocol === 'openai' && model === 'deepseek-v4.1-flash-1017'
}

/** 一个连接（客户端的设置）：用来在客户端外面算出和客户端一模一样的缓存键 */
export interface CacheConnection {
  /** 不传：旧的 DeepSeek 客户端（键里不带范围） */
  provider?: ProviderId
  protocol?: Protocol
  baseUrl: string
  /** 客户端的默认思考设置（CreateLlmClientOptions.thinking） */
  thinking?: ThinkingMode
}

/**
 * chatJson 的缓存键（照片识别报价用它预先查缓存）。model 是实际发出去的型号（看图时是看图模型）。
 * 和 createLlmClient 里的算法是同一份。
 */
export function jsonCacheKey(conn: CacheConnection, req: Pick<ChatJsonRequest<unknown>, 'step' | 'promptVersion' | 'system' | 'user' | 'thinking'>, model: string): string {
  const provider = conn.provider ?? 'deepseek'
  const protocol = conn.protocol ?? providerPreset(provider).protocol
  return completionCacheKey(req, model, req.user, wireThinking(provider, protocol, req.thinking, conn.thinking), cacheScope(conn.provider, protocol, conn.baseUrl))
}

export function completionCacheKey(
  req: Pick<ChatJsonRequest<unknown>, 'step' | 'promptVersion' | 'system'>,
  model: string, user: string | LlmContentPart[] | ChatMessage[], thinking?: ThinkingMode, scope?: CacheScope, cacheSystem = false,
): string {
  return sha256(JSON.stringify({
    step: req.step, promptVersion: req.promptVersion, model, system: req.system, user,
    ...(thinking && { thinking }), ...(scope && { scope }), ...(cacheSystem && { cacheSystem }),
  }))
}

export function createLlmClient(opts: CreateLlmClientOptions): LlmClientExt {
  const local = isLocalProvider(opts.provider)
  const apiKey = local ? '' : opts.apiKey ?? ''
  if (!local && !apiKey) throw new Error('缺少模型 Key')
  if (!opts.baseUrl) throw new Error('缺少模型服务地址')
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  const cache = new FileCache(opts.cacheDir)
  const fallbackPrice = opts.fallbackPrice ?? FALLBACK_PRICE
  const provider = opts.provider ?? 'deepseek'
  const preset = providerPreset(provider)
  const defaultModel = opts.defaultModel ?? preset.model
  const protocol = opts.protocol ?? preset.protocol
  const maxValRetries = opts.maxValidationRetries ?? 2
  const maxHttpRetries = opts.maxHttpRetries ?? 4
  const backoffBase = opts.backoffBaseMs ?? 1000
  const timeoutMs = opts.timeoutMs ?? 300_000
  const sleep = opts.sleep ?? defaultSleep
  const log = opts.log ?? (() => {})
  const baseUrl = opts.baseUrl.replace(/\/+$/, '')
  const url = `${baseUrl}/${protocol === 'anthropic' ? 'messages' : 'chat/completions'}`
  const headers = wireHeaders(protocol, apiKey)
  const scope = cacheScope(opts.provider, protocol, baseUrl)
  const budget = opts.budget ?? createLlmBudget(opts.budgetYuan, opts.initialSpentYuan)
  const redact = (text: string) => maskKey(text, apiKey)
  const effectiveThinking = (thinking?: ThinkingMode) => wireThinking(provider, protocol, thinking, opts.thinking)

  const records: UsageRecord[] = []
  const priceOf = (model: string, input: number): ModelPrice => {
    if (opts.prices && Object.hasOwn(opts.prices, model)) return opts.prices[model]
    if (!opts.provider && Object.hasOwn(DEFAULT_PRICES, model)) return DEFAULT_PRICES[model]
    return modelPrice(provider, model, input, fallbackPrice)
  }

  function record(r: UsageRecord) {
    records.push(r)
    opts.onUsage?.(r)
  }

  /** 按输入估算和 min(max_tokens, RESERVE_OUTPUT_TOKENS) 的输出预留（见文件头） */
  function reserve(model: string, input: number, maxOutput: number, cacheSystem = false) {
    if (local) return () => {}
    const price = priceOf(model, input)
    const inputPrice = cacheSystem ? Math.max(price.inputMiss, price.inputWrite ?? 0) : price.inputMiss
    return budget.reserve((input * inputPrice + Math.min(maxOutput, RESERVE_OUTPUT_TOKENS) * price.output) / 1e6)
  }

  function requestBody(model: string, system: string, messages: ChatMessage[], stream: boolean, maxTokens: number,
    temperature: number | undefined, thinking: ThinkingMode | undefined, cacheSystem = false): Record<string, unknown> {
    const rules = modelPreset(provider, model)
    // OpenAI 官方的 GPT-5 及以后、o 系列：只收 max_completion_tokens，温度只能用默认值（传 0.4 会 400）
    const modern = protocol === 'openai' && provider === 'openai' && isModernOpenAiModel(model)
    const body: Record<string, unknown> = { model, ...wireMessages(protocol, system, messages, cacheSystem), stream, ...(modern ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }) }
    if (temperature !== undefined && !rules?.omitTemperature && !modern) body.temperature = temperature
    Object.assign(body, rules?.requestDefaults)
    if (protocol === 'openai') {
      if (stream && preset.streamUsage === 'request') body.stream_options = { include_usage: true }
      if (!stream && (opts.jsonMode ?? (opts.provider ? rules?.jsonMode : true))) body.response_format = { type: 'json_object' }
      applyThinking(body, thinking)
    }
    return body
  }

  async function postOnce(body: Record<string, unknown>, inputEstimate: number): Promise<CompletionOut> {
    let res: Response
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers,
        redirect: 'error',
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (e) {
      throw new LlmHttpError(0, `无法连接模型服务：${redact(messageOf(e))}`, true)
    }
    const text = await res.text().catch(() => '')
    if (!res.ok) throw httpError(res.status, text, redact, res.headers.get('retry-after'))
    let data: any
    try {
      data = JSON.parse(text)
    } catch {
      throw new LlmHttpError(res.status, '模型服务的回复格式不对，请稍后再试', true)
    }
    if (data?.error) throw httpError(res.status, text, redact)
    const out = readCompletion(protocol, data)
    if (!out) throw new LlmHttpError(res.status, '模型服务的回复没有内容，请稍后再试', true)
    const content = redact(out.content)
    const u = out.counts
    return {
      content,
      finishReason: out.finishReason ?? '',
      usage: {
        promptTokens: u?.promptTokens ?? (opts.provider ? inputEstimate : 0),
        completionTokens: u?.completionTokens ?? (opts.provider ? roughTokens(content) : 0),
        cachedPromptTokens: u?.cachedPromptTokens ?? 0,
        ...(u?.cacheWriteTokens !== undefined && { cacheWriteTokens: u.cacheWriteTokens }),
        ...(u?.cacheWrite1hTokens !== undefined && { cacheWrite1hTokens: u.cacheWrite1hTokens }),
        model: redact(out.model || String(body.model)),
      },
      reasoningTokens: u?.reasoningTokens ?? 0,
    }
  }

  /** 带退避重试的单次请求 */
  async function post(body: Record<string, unknown>, inputEstimate: number, onAttempt: () => void): Promise<CompletionOut> {
    for (let attempt = 0; ; attempt++) {
      try {
        onAttempt()
        return await postOnce(body, inputEstimate)
      } catch (e) {
        const err = e as LlmHttpError & { retryAfterMs?: number }
        if (!(err instanceof LlmHttpError) || !err.retryable || attempt >= maxHttpRetries) throw err
        const backoff = Math.min(30_000, backoffBase * 2 ** attempt) * (0.75 + Math.random() * 0.5)
        const wait = err.retryAfterMs !== undefined ? Math.min(60_000, Math.max(err.retryAfterMs, backoff)) : backoff
        log(`请求失败（${err.message}），${Math.round(wait)}ms 后第 ${attempt + 1} 次重试`)
        await sleep(wait)
      }
    }
  }

  async function chatJson<T>(req: ChatJsonRequest<T>): Promise<LlmJsonResult<T> & { usage: DetailedUsage }> {
    const model = req.model ?? defaultModel
    const thinking = effectiveThinking(req.thinking)
    const key = completionCacheKey(req, model, req.user, thinking, scope)
    const t0 = Date.now()

    const validate = req.validateAsync ?? req.validate
    // 1. 缓存
    const hit = req.noCache ? null : await cache.get(key)
    if (hit) {
      try {
        const data = await validate(safeRaw(hit.raw, apiKey))
        record({
          at: new Date().toISOString(), step: req.step, model, provider: opts.provider, cached: true, requests: 0,
          promptTokens: hit.usage.promptTokens, completionTokens: hit.usage.completionTokens,
          cachedPromptTokens: hit.usage.cachedPromptTokens ?? 0, reasoningTokens: 0,
          ...cacheWrites(hit.usage),
          costYuan: 0, ms: Date.now() - t0, ok: true,
        })
        return { data, usage: { ...hit.usage, ...(opts.provider && { provider }) }, cached: true, costYuan: 0 }
      } catch (e) {
        log(`缓存命中但没通过当前校验（${redact(messageOf(e))}），重新请求`)
      }
    }

    // 2. 真实请求
    const messages: ChatMessage[] = [{ role: 'user', content: req.user }]
    const maxOutput = modelPreset(provider, model)?.maxOutput ?? 131072
    let maxTokens = Math.min(maxOutput, req.maxTokens ?? opts.maxTokens ?? 16384)
    const total = { promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0, reasoningTokens: 0, cacheWriteTokens: 0, cacheWrite1hTokens: 0 }
    let reportedCacheWrites = false
    let reportedCacheWrite1h = false
    let callCost = 0
    let requests = 0
    const reasons: string[] = []
    let respModel = model

    const writeCounts = () => ({
      ...(reportedCacheWrites && { cacheWriteTokens: total.cacheWriteTokens }),
      ...(reportedCacheWrite1h && { cacheWrite1hTokens: total.cacheWrite1hTokens }),
    })
    const totalUsage = (): DetailedUsage => ({
      promptTokens: total.promptTokens, completionTokens: total.completionTokens, cachedPromptTokens: total.cachedPromptTokens,
      model: respModel, ...(opts.provider && { provider }), ...writeCounts(),
    })
    const finish = (ok: boolean, error?: string) =>
      record({
        at: new Date().toISOString(), step: req.step, ...totalUsage(), provider: opts.provider, cached: false, requests,
        cachedPromptTokens: total.cachedPromptTokens, reasoningTokens: total.reasoningTokens, costYuan: callCost, ms: Date.now() - t0, ok, error,
      })

    try {
      for (let round = 0; round <= maxValRetries; round++) {
        // 每次请求前都查预算（重试的那几次也算钱）。输出按 min(max_tokens, RESERVE_OUTPUT_TOKENS) 预留
        const body = requestBody(model, req.system, messages, false, maxTokens, req.temperature, thinking)
        const input = estimateInput(req.system, messages, opts.provider !== undefined && provider !== 'deepseek' ? 4096 : 1100)
        const settle = reserve(model, input, maxTokens)
        let out: CompletionOut
        let c = 0
        try {
          out = await post(body, input, () => { requests++ })
          c = costYuan(out.usage, priceOf(model, out.usage.promptTokens))
        } finally {
          settle(c)
        }
        respModel = out.usage.model || model
        callCost += c
        total.promptTokens += out.usage.promptTokens
        total.completionTokens += out.usage.completionTokens
        total.cachedPromptTokens += out.usage.cachedPromptTokens ?? 0
        total.cacheWriteTokens += out.usage.cacheWriteTokens ?? 0
        total.cacheWrite1hTokens += out.usage.cacheWrite1hTokens ?? 0
        reportedCacheWrites ||= out.usage.cacheWriteTokens !== undefined
        reportedCacheWrite1h ||= out.usage.cacheWrite1hTokens !== undefined
        total.reasoningTokens += out.reasoningTokens

        let reason: string
        try {
          if (out.finishReason === 'length') {
            throw new Error(`输出被截断（上限 ${maxTokens}），请精简后完整输出`)
          }
          const raw = safeRaw(extractJson(out.content), apiKey)
          const data = await validate(raw)
          const usage = totalUsage()
          if (!req.noCache) await cache.set({
            key, step: req.step, promptVersion: req.promptVersion, model,
            createdAt: new Date().toISOString(), raw, usage, costYuan: callCost,
          }).catch(() => log('模型结果缓存保存失败'))
          finish(true)
          return { data, usage, cached: false, costYuan: callCost }
        } catch (e) {
          reason = redact(messageOf(e))
        }
        reasons.push(reason)
        if (round === maxValRetries) break
        log(`${req.step} 第 ${round + 1} 次输出没通过校验：${reason.slice(0, 300)}`)
        if (out.finishReason === 'length') {
          // 截断时放大输出上限再试；不把半截内容塞回去（浪费输入）
          maxTokens = Math.min(maxTokens * 2, maxOutput)
        } else if (out.content) {
          messages.push({ role: 'assistant', content: out.content.slice(0, 60_000) })
        }
        messages.push({
          role: 'user',
          content: `上一次的输出不符合要求：${reason.slice(0, 2000)}\n请改正后重新输出完整的 JSON（只输出 JSON）。`,
        })
      }
      throw new LlmValidationError(req.step, reasons)
    } catch (e) {
      finish(false, redact(messageOf(e)))
      // 失败前已经花掉的钱（校验重试几次都没过、重试中途超预算等），调用方记账用
      annotateError(e, model, callCost)
      throw e
    }
  }

  /* ============================== 流式 ============================== */

  const idleMs = opts.streamIdleMs ?? 60_000
  const replayChars = Math.max(1, opts.replayChunkChars ?? 24)
  const replayDelay = opts.replayDelayMs ?? 12

  async function chatStream(req: ChatStreamRequest<ChatMessage>): Promise<ChatStreamResult> {
    const model = req.model ?? defaultModel
    const thinking = req.useDeepSeekRelayThinking && supportsDeepSeekRelayThinking(provider, protocol, model)
      ? req.thinking : effectiveThinking(req.thinking)
    const cacheSystem = protocol === 'anthropic' && !!opts.promptCache && (req.step === 'lesson_turn' || req.step === 'tutor_turn')
    const key = completionCacheKey(req, model, req.messages, thinking, scope, cacheSystem)
    const t0 = Date.now()
    const onDelta = req.onDelta ?? (() => {})

    // 1. 缓存：整段按小块回放，不花钱
    const hit = req.noCache ? null : await cache.get(key)
    const hitText = hit && typeof (hit.raw as { text?: unknown })?.text === 'string' ? redact((hit.raw as { text: string }).text) : null
    if (hit && hitText !== null) {
      let first: number | null = null
      const chars = Array.from(hitText)
      for (let i = 0; i < chars.length; i += replayChars) {
        if (req.signal?.aborted) throw abortError()
        if (i > 0 && replayDelay > 0) await sleep(replayDelay)
        if (first === null) first = Date.now() - t0
        onDelta(chars.slice(i, i + replayChars).join(''))
      }
      const ms = Date.now() - t0
      record({
        at: new Date().toISOString(), step: req.step, model, provider: opts.provider, cached: true, requests: 0,
        promptTokens: hit.usage.promptTokens, completionTokens: hit.usage.completionTokens,
        cachedPromptTokens: hit.usage.cachedPromptTokens ?? 0, reasoningTokens: 0,
        ...cacheWrites(hit.usage),
        costYuan: 0, ms, ok: true, ...(first !== null ? { firstTokenMs: first } : {}),
      })
      return { text: hitText, usage: { ...hit.usage, ...(opts.provider && { provider }) }, cached: true, costYuan: 0, finishReason: 'stop', firstTokenMs: first, ms }
    }

    // 2. 真实请求
    const inputTokensEst = estimateInput(req.system, req.messages, opts.provider !== undefined && provider !== 'deepseek' ? 4096 : 1100)
    const maxOutput = modelPreset(provider, model)?.maxOutput ?? 131072
    const maxTokens = Math.min(maxOutput, req.maxTokens ?? opts.maxTokens ?? 16384)
    const body = requestBody(model, req.system, req.messages, true, maxTokens, req.temperature, thinking, cacheSystem)

    let requests = 0
    let callCost = 0
    let text = ''
    let firstTokenMs: number | null = null
    let respModel = model
    let usage: DetailedUsage = { promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0, model }
    let reasoningTokens = 0

    const finish = (ok: boolean, error?: string) =>
      record({
        at: new Date().toISOString(), step: req.step, model: respModel, provider: opts.provider, cached: false, requests,
        promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
        cachedPromptTokens: usage.cachedPromptTokens ?? 0, reasoningTokens,
        ...cacheWrites(usage),
        costYuan: callCost, ms: Date.now() - t0, ok, error, ...(firstTokenMs !== null ? { firstTokenMs } : {}),
      })

    try {
      for (let attempt = 0; ; attempt++) {
        if (req.signal?.aborted) throw abortError()
        const settle = reserve(model, inputTokensEst, maxTokens, cacheSystem)
        let started = false // HTTP 200、流已开始（服务端可能已经按输入计费）
        let receivedText = false
        let done = false
        let finishReason = ''
        let counts: Partial<Omit<DetailedUsage, 'model' | 'provider'>> = {}
        reasoningTokens = 0
        respModel = model
        const redactor = streamRedactor(apiKey)
        const delta = (part: string) => {
          if (!part) return
          if (firstTokenMs === null) firstTokenMs = Date.now() - t0
          text += part
          onDelta(part)
        }
        const charge = (complete: boolean) => {
          // 没收到用量时按输入和实际收到的正文估算。中断时服务端可能已经扣费。
          usage = {
            ...counts,
            promptTokens: counts.promptTokens ?? inputTokensEst,
            completionTokens: complete ? counts.completionTokens ?? roughTokens(text) : Math.max(counts.completionTokens ?? 0, roughTokens(text)),
            cachedPromptTokens: counts.cachedPromptTokens ?? 0, model: respModel, ...(opts.provider && { provider }),
          }
          const cost = costYuan(usage, priceOf(model, usage.promptTokens))
          callCost += cost
          return cost
        }
        try {
          requests++
          const ctl = new AbortController()
          let idle: ReturnType<typeof setTimeout> | undefined
          const bump = () => {
            if (idle) clearTimeout(idle)
            idle = setTimeout(() => ctl.abort(new Error(`超过 ${Math.round(idleMs / 1000)} 秒没有收到数据`)), idleMs)
          }
          const signals = [ctl.signal, AbortSignal.timeout(timeoutMs)]
          if (req.signal) signals.push(req.signal)
          const signal = AbortSignal.any(signals)
          try {
            bump()
            let res: Response
            try {
              res = await fetchImpl(url, {
                method: 'POST',
                headers: { ...headers, Accept: 'text/event-stream' },
                redirect: 'error',
                body: JSON.stringify(body),
                signal,
              })
            } catch (e) {
              if (req.signal?.aborted) throw abortError()
              throw new LlmHttpError(0, `无法连接模型服务：${redact(messageOf(e))}`, true)
            }
            if (!res.ok) {
              const t = await res.text().catch(() => '')
              throw httpError(res.status, t, redact, res.headers.get('retry-after'))
            }
            if (!res.body) throw new LlmHttpError(res.status, '响应没有内容', true)
            started = true
            await readSse(res.body, (data) => {
              bump()
              if (protocol === 'openai' && data.trim() === '[DONE]') {
                done = true
                return 'stop'
              }
              let event: any
              try {
                event = JSON.parse(data)
              } catch {
                throw new LlmHttpError(res.status, '模型服务的回复格式不对，请稍后再试', true)
              }
              if (event?.error) throw httpError(res.status, data, redact)
              const out = readCompletionEvent(protocol, event, counts)
              if (out.model) respModel = redact(out.model)
              if (out.content) {
                receivedText = true
                delta(redactor.push(out.content))
              }
              if (out.finishReason) finishReason = out.finishReason
              if (out.counts) {
                const { reasoningTokens: reported, ...reportedCounts } = out.counts
                counts = { ...counts, ...reportedCounts }
                reasoningTokens = reported ?? reasoningTokens
              }
              if (out.done) {
                done = true
                return 'stop'
              }
            })
          } finally {
            if (idle) clearTimeout(idle)
          }
          if (!done && !(protocol === 'openai' && finishReason)) {
            // 没收到结束标记就断了
            throw new LlmHttpError(0, '流没有正常结束', true)
          }
          delta(redactor.finish())
        } catch (e) {
          settle(started ? charge(false) : 0)
          if (req.signal?.aborted) throw abortError()
          if (receivedText && (!(e instanceof LlmHttpError) || (e.status !== 401 && e.status !== 402 && e.status !== 403 && e.status !== 429))) {
            // 已经收到过文字：不重试（前端已经显示了一半）
            throw new LlmStreamError(`回复到一半断开了：${redact(messageOf(e))}`, text)
          }
          // 读流时的网络错误、空闲超时、总超时：都算可以重试的网络错误
          const err = (e instanceof LlmHttpError ? e : new LlmHttpError(0, `网络错误：${redact(messageOf(e))}`, true)) as LlmHttpError & {
            retryAfterMs?: number
          }
          if (receivedText || !err.retryable || attempt >= maxHttpRetries) throw err
          const backoff = Math.min(30_000, backoffBase * 2 ** attempt) * (0.75 + Math.random() * 0.5)
          const wait = err.retryAfterMs !== undefined ? Math.min(60_000, Math.max(err.retryAfterMs, backoff)) : backoff
          log(`${req.step} 流式请求在第一个字之前失败（${err.message}），${Math.round(wait)}ms 后第 ${attempt + 1} 次重试`)
          await sleep(wait)
          continue
        }
        settle(charge(true))
        if (finishReason === 'stop' && !req.noCache && text !== '') {
          await cache.set({
            key, step: req.step, promptVersion: req.promptVersion, model,
            createdAt: new Date().toISOString(), raw: { text }, usage, costYuan: callCost,
          }).catch(() => log('模型结果缓存保存失败'))
        }
        finish(true)
        return { text, usage, cached: false, costYuan: callCost, finishReason: finishReason || 'stop', firstTokenMs, ms: Date.now() - t0 }
      }
    } catch (e) {
      finish(false, redact(messageOf(e)))
      annotateError(e, model, callCost)
      throw e
    }
  }

  return {
    chatJson,
    chatStream,
    usage: () => records.slice(),
    spentYuan: budget.spentYuan,
  }

  function annotateError(error: unknown, model: string, cost: number) {
    if (!error || typeof error !== 'object') return
    Object.assign(error, { costYuan: cost, ...(opts.provider && { llmProvider: provider, llmModel: model }) })
  }
}

function abortError(): Error {
  const e = new Error('请求已取消')
  e.name = 'AbortError'
  return e
}

function applyThinking(body: Record<string, unknown>, mode: ThinkingMode | undefined) {
  if (!mode) return
  if (mode === 'disabled') body.thinking = { type: 'disabled' }
  else {
    body.thinking = { type: 'enabled' }
    if (mode !== 'enabled') body.reasoning_effort = mode
  }
}

function estimateInput(system: string, messages: ChatMessage[], imageTokens: number): number {
  return messages.reduce((count, { content }) => count + (typeof content === 'string' ? roughTokens(content)
    : content.reduce((sum, part) => sum + (part.type === 'text' ? roughTokens(part.text) : imageTokens), 0)), roughTokens(system))
}

function cacheWrites(usage: DetailedUsage) {
  return {
    ...(usage.cacheWriteTokens !== undefined && { cacheWriteTokens: usage.cacheWriteTokens }),
    ...(usage.cacheWrite1hTokens !== undefined && { cacheWrite1hTokens: usage.cacheWrite1hTokens }),
  }
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
const KEY_MASK = '[已隐藏]'

export function maskKey(text: string, key: string): string {
  return key.length >= 8 ? text.replaceAll(key, KEY_MASK) : text
}

function safeRaw(raw: unknown, key: string): unknown {
  const str = JSON.stringify(raw)
  if (str === undefined) return raw
  const safe = maskKey(str, key)
  return safe === str ? raw : JSON.parse(safe)
}

/** 等到能区分完整 Key 和普通文字才往下传，覆盖跨流式事件拼起来的回显。 */
function streamRedactor(key: string) {
  let pending = ''
  return {
    push(piece: string): string {
      if (key.length < 8) return piece
      const text = maskKey(pending + piece, key)
      const maxTail = Math.min(key.length - 1, text.length)
      let keep = maxTail
      while (keep > 0 && !text.endsWith(key.slice(0, keep))) keep--
      pending = text.slice(text.length - keep)
      return text.slice(0, text.length - keep)
    },
    finish: () => pending,
  }
}

/** 余额不足的服务商有时使用 400 或 429。统一成 402，避免对余额和无效 Key 重试。 */
function httpError(status: number, text: string, redact: (text: string) => string, retryAfter?: string | null): LlmHttpError {
  let message = text
  let code: unknown
  try {
    const data = JSON.parse(text)
    const detail = data?.error?.message ?? data?.message
    if (typeof detail === 'string') message = detail
    code = data?.error?.code ?? data?.error?.type ?? data?.code
  } catch {}
  if (status === 200 && typeof code === 'number' && code >= 400 && code <= 599) status = code
  const hint = `${String(code)} ${message}`
  if (/insufficient[_\s-]*(credits|quota|funds|balance)|exceeded_current_quota|balance_not_enough|accountarrears|billing_error|credit balance is too low|余额不足|欠费/i.test(hint)) status = 402
  if (status === 200) {
    if (code === 'authentication_error') status = 401
    else if (code === 'permission_error') status = 403
    else if (code === 'rate_limit_error') status = 429
    else status = 502
  }
  const err = new LlmHttpError(status, `模型服务（${status}）：${redact(message).slice(0, 300)}`, status === 408 || status === 429 || status >= 500)
  const seconds = Number(retryAfter)
  if (Number.isFinite(seconds) && seconds > 0) err.retryAfterMs = seconds * 1000
  return err
}

/** OpenAI 官方新一代模型（gpt-5、gpt-6…、o3 这类）：请求参数和老模型不同 */
export function isModernOpenAiModel(model: string): boolean {
  return /^(?:gpt-(?:[5-9]|\d{2,})|o\d)/.test(model)
}
