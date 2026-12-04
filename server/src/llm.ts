/** 解析模型设置、创建客户端，并把调用用量写进现有的 llm_calls 表。 */
import { join } from 'node:path'
import { llm as llmMod } from '@exam/core'
import type { LlmClient, LlmJsonRequest, LlmJsonResult, LlmUsage } from '@exam/core'
import { wireHeaders } from '@exam/core/llm/protocol.ts'
import type { Db } from './db.ts'
import { type BudgetSource, budgetSetting } from './budget.ts'
import { ApiError } from './errors.ts'
import { insertLlmCall } from './repo.ts'
import { effectiveView } from './analysis.ts'
import { listGen } from './qgen/store.ts'

export interface LlmEnvInfo {
  configured: boolean
  model: string
  budgetYuan: number
  /** 上限从哪来：environment 是环境变量（设置页改不了）、saved 是设置页改过的、default 是默认 ¥2 */
  budgetSource?: BudgetSource
  /** 当前服务商（没配 Key 时没有） */
  provider?: llmMod.ProviderId
}

export interface ModelSettings {
  provider: llmMod.ProviderId
  protocol: llmMod.Protocol
  baseUrl: string
  model: string
  visionModel: string | null
  promptCache: boolean
}

export interface ModelCredential extends ModelSettings {
  key: string
  legacyDeepSeek?: true
}

type SettingsInput = { [K in keyof ModelSettings]?: unknown }

function modelName(value: unknown, key: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,199}$/.test(value.trim()) || value.includes(key)) {
    throw new ApiError(400, '请按服务商网站填写模型名称。')
  }
  return value.trim()
}

/**
 * 连接地址：去掉结尾的 /messages、/chat/completions（客户端自己拼）。
 * guessV1：中转站只给了域名（路径为空）时补成 /v1——官方 SDK 和常见客户端都按这个习惯拼（ANTHROPIC_BASE_URL=https://xxx
 * 实际请求 https://xxx/v1/messages；new-api、one-api 一类给的「接口地址」也不带 /v1）。学生填的是完整接口
 * （https://xxx/chat/completions）时照他填的，不补。读已经保存的设置时不猜（保存的就是当时测通的地址）。
 */
function modelAddress(value: unknown, protocol: llmMod.Protocol, key: string, guessV1 = false): URL {
  try {
    if (typeof value !== 'string' || value.length > 1024 || value.includes(key)) throw new Error()
    const url = new URL(value.trim())
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) throw new Error()
    const suffix = protocol === 'anthropic' ? /\/messages$/ : /\/chat\/completions$/
    const path = url.pathname.replace(/\/+$/, '')
    url.pathname = path === '' && guessV1 ? '/v1' : path.replace(suffix, '') || '/'
    if (decodeURIComponent(url.pathname).includes(key)) throw new Error()
    return url
  } catch {
    throw new ApiError(400, '请填写服务商给出的安全连接地址。')
  }
}

function providerAddress(provider: llmMod.ProviderId, url: URL): boolean {
  if (provider === 'custom') return true
  if (url.origin === new URL(llmMod.providerPreset(provider).baseUrl).origin) return true
  return provider === 'qwen' && url.protocol === 'https:' && url.port === '' && (
    url.hostname === 'dashscope-intl.aliyuncs.com'
    || /^[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1|us-east-1|ap-northeast-1)\.maas\.aliyuncs\.com$/.test(url.hostname)
  )
}

/** guessV1：这是学生刚填的中转站地址（见 modelAddress），不是读已经保存的 */
export function modelSettings(input: SettingsInput, key: string, legacyDeepSeek = false, guessV1 = false): ModelSettings {
  if (llmMod.isLocalProvider(input.provider)) {
    const { provider } = input
    const preset = llmMod.providerPreset(provider)
    if (key || (input.baseUrl !== undefined && input.baseUrl !== preset.baseUrl)
      || (input.protocol !== undefined && input.protocol !== preset.protocol)) {
      throw new ApiError(400, '请用「找本机模型」选择电脑上的模型。')
    }
    if (!llmMod.localModelName(provider, input.model)) throw new ApiError(400, '请先选择本机模型。')
    const vision = input.visionModel === '' || input.visionModel === undefined ? null : input.visionModel
    if (vision !== null && !llmMod.localModelName(provider, vision)) throw new ApiError(400, '请检查本机看图模型的名称。')
    return { provider, protocol: preset.protocol, baseUrl: preset.baseUrl, model: input.model, visionModel: vision, promptCache: false }
  }
  const detected = llmMod.identifyModelKey(key).provider
  const provider = input.provider ?? detected
  if (!llmMod.isProviderId(provider)) throw new ApiError(400, '请先选择拿到 Key 的网站。')
  if (detected && detected !== provider && provider !== 'custom') throw new ApiError(400, '这个 Key 看起来来自另一家，请核对来源。')
  const preset = llmMod.providerPreset(provider)
  const protocol = input.protocol ?? (provider === 'custom' ? undefined : preset.protocol)
  if (protocol !== 'openai' && protocol !== 'anthropic') throw new ApiError(400, '请选择连接方式。')
  if (provider !== 'custom' && protocol !== preset.protocol) throw new ApiError(400, '请选择这家服务商支持的连接方式。')
  const url = modelAddress(input.baseUrl ?? preset.baseUrl, protocol, key, guessV1 && provider === 'custom')
  if (!(legacyDeepSeek && provider === 'deepseek') && !providerAddress(provider, url)) {
    throw new ApiError(400, '这个地址不属于已选服务商。使用中转站时请选择「其他 / 中转站」。')
  }
  const model = modelName(input.model ?? preset.model, key)
  const rawVision = input.visionModel === undefined ? preset.visionModel : input.visionModel
  const visionModel = rawVision === null || rawVision === '' ? null : modelName(rawVision, key)
  if (visionModel && llmMod.modelPreset(provider, visionModel)?.vision === false) {
    throw new ApiError(400, '所填模型不支持图片，请换一个看图模型。')
  }
  if (input.promptCache !== undefined && typeof input.promptCache !== 'boolean') throw new ApiError(400, '请检查前缀缓存设置。')
  return {
    provider, protocol, baseUrl: url.href.replace(/\/+$/, ''), model, visionModel,
    promptCache: protocol === 'anthropic' && input.promptCache === true,
  }
}

/** 列新连接的型号时，学生还没有选文字模型。官方服务仍使用预设的地址校验。 */
export function modelListConnection({ provider, protocol, baseUrl }: SettingsInput, key: string): Pick<ModelCredential, 'protocol' | 'baseUrl' | 'key'> {
  if (provider !== 'custom') return { ...modelSettings({ provider, protocol, baseUrl }, key), key }
  if (protocol !== 'openai' && protocol !== 'anthropic') throw new ApiError(400, '请选择连接方式。')
  const address = modelAddress(baseUrl, protocol, key, true)
  return { protocol, baseUrl: address.href.replace(/\/+$/, ''), key }
}

function modelListRank(name: string): number {
  const specialized = /embed|rerank|moderation|whisper|transcrib|transcript|stable-diffusion|text-to-(?:image|speech|video)/i
  const media = /(?:^|[-/_.:])(?:tts|stt|asr|dall-?e|flux|image|imagen|imagegen|midjourney|sdxl|seedream|seedance|cogview|sora|veo|bge)(?:$|[-/_.:\d])/i
  if (specialized.test(name) || media.test(name)) return 2
  return /deepseek|gpt|claude|qwen|glm|kimi|moonshot|gemini|doubao/i.test(name) ? 0 : 1
}

function unavailableModelList() {
  return new ApiError(400, '这个中转站不提供模型列表，请手填模型名。')
}

/** 先检查声明的长度，再按实际收到的解压字节计数，分块响应也受同一上限约束。 */
async function readModelPage(response: Response, remaining: number) {
  if (response.status === 401 || response.status === 403) throw new ApiError(400, 'Key 不对或没有权限，请核对后再试。')
  if ([404, 405, 501].includes(response.status)) throw unavailableModelList()
  if (response.status === 429) throw new ApiError(429, '请求太频繁，请稍后再试。')
  if (response.status >= 300 && response.status < 500) throw new ApiError(400, '这个地址不对，请检查连接地址。')
  if (!response.ok) throw new ApiError(502, '连不上模型服务，请稍后再试。')
  const mime = response.headers.get('content-type')?.split(';')[0].trim()
  if (!/^application\/(?:[\w.+-]+\+)?json$/i.test(mime ?? '') || !response.body) throw unavailableModelList()
  const tooLarge = () => new ApiError(502, '模型列表太大，请手填模型名。')
  if (Number(response.headers.get('content-length')) > remaining) throw tooLarge()
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > remaining) throw tooLarge()
    chunks.push(chunk)
  }
  let page
  try { page = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) } catch { throw unavailableModelList() }
  if (!Array.isArray(page?.data)) throw unavailableModelList()
  return { page, bytes }
}

/** 只读型号目录。翻页始终使用原端点，整次获取共用超时和大小上限。 */
export async function fetchModelList(connection: Pick<ModelCredential, 'protocol' | 'baseUrl' | 'key'>, send: typeof fetch, requestSignal?: AbortSignal) {
  const { protocol, baseUrl, key } = connection
  const url = new URL(baseUrl + '/models')
  const timeout = AbortSignal.timeout(10_000)
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout
  const headers = { ...wireHeaders(protocol, key), Accept: 'application/json' }
  const names = new Set<string>()
  const cursors = new Set<string>()
  let remaining = 4 * 1024 * 1024
  try {
    for (;;) {
      const response = await send(url, { method: 'GET', headers, redirect: 'manual', credentials: 'omit', signal })
      const { page, bytes } = await readModelPage(response, remaining).finally(() => response.body?.cancel().catch(() => {}))
      remaining -= bytes
      for (const row of page.data) {
        try { names.add(modelName(row?.id, key)) } catch { /* 略过接上时无法使用的名称和回显的凭据。 */ }
      }
      if (protocol !== 'anthropic' || page.has_more !== true) break
      const cursor = page.last_id
      if (typeof cursor !== 'string' || !names.has(cursor) || cursors.has(cursor) || cursors.size >= 63) throw unavailableModelList()
      cursors.add(cursor)
      url.searchParams.set('after_id', cursor)
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, timeout.aborted ? '获取模型列表超时，请再试一次。' : '连不上模型服务，请检查地址和网络。')
  }
  if (!names.size) throw unavailableModelList()
  const order = new Intl.Collator('en', { numeric: true })
  return [...names].sort((a, b) => modelListRank(a) - modelListRank(b) || order.compare(a, b))
}

export function legacyCredential(key: string, env: NodeJS.ProcessEnv): ModelCredential {
  return {
    ...modelSettings({
      provider: 'deepseek', baseUrl: env.DEEPSEEK_BASE_URL?.trim() || undefined,
      model: env.LLM_MODEL?.trim() || undefined, visionModel: env.LLM_VISION_MODEL?.trim() || undefined,
    }, key, true),
    key, legacyDeepSeek: true,
  }
}

export function environmentCredential(env: NodeJS.ProcessEnv): ModelCredential | undefined {
  if (llmMod.isLocalProvider(env.LLM_PROVIDER)) {
    return { ...modelSettings({ provider: env.LLM_PROVIDER, model: env.LLM_MODEL, baseUrl: env.LLM_BASE_URL,
      protocol: env.LLM_PROTOCOL, visionModel: env.LLM_VISION_MODEL }, ''), key: '' }
  }
  const generic = env.LLM_API_KEY?.trim()
  const legacy = env.DEEPSEEK_API_KEY?.trim()
  if (!generic && !legacy) return undefined
  const key = llmMod.normalizeModelKey(generic || legacy)
  if (!key) throw new ApiError(400, '启动设置里的模型 Key 格式不对，请检查后重启 Inklamp。')
  if (!generic) return legacyCredential(key, env)
  const provider = env.LLM_PROVIDER?.trim() || undefined
  const settings = modelSettings({
    provider, protocol: env.LLM_PROTOCOL?.trim() || (provider === 'custom' ? 'openai' : undefined),
    baseUrl: env.LLM_BASE_URL?.trim() || undefined, model: env.LLM_MODEL?.trim() || undefined,
    visionModel: env.LLM_VISION_MODEL === undefined ? undefined : env.LLM_VISION_MODEL.trim(),
  }, key, false, true)
  return { ...settings, key }
}

/**
 * 上限：环境变量 LLM_BUDGET_YUAN 优先（0 表示只走缓存，空值和无效值不算），其次设置页存在数据目录里的，最后默认 ¥2（见 budget.ts）。
 */
export function llmInfo(
  env: NodeJS.ProcessEnv, configured: boolean, model = llmMod.PROVIDERS.deepseek.model,
  opts: { db?: Db; provider?: llmMod.ProviderId } = {},
): LlmEnvInfo {
  const { budgetYuan, source } = budgetSetting(env, opts.db)
  return { configured, model, budgetYuan, budgetSource: source, ...(opts.provider && { provider: opts.provider }) }
}

export function llmForCredential(credential: ModelCredential, dataDir: string, budget: llmMod.LlmBudget, send: typeof fetch, shortCall = false) {
  const local = llmMod.isLocalProvider(credential.provider)
  const shortTimeout = local ? 60_000 : 10_000
  return llmMod.createLlmClient({
    apiKey: credential.key, baseUrl: credential.baseUrl, provider: credential.provider, protocol: credential.protocol,
    defaultModel: credential.model, promptCache: credential.promptCache,
    cacheDir: join(dataDir, 'cache', 'llm'), budget,
    thinking: 'disabled',
    ...(local && { maxHttpRetries: 0 }),
    ...(shortCall && { maxHttpRetries: 0, maxValidationRetries: 0, timeoutMs: shortTimeout, streamIdleMs: shortTimeout }),
    fetchImpl: async (input, init) => {
      try {
        return await send(input, init)
      } catch {
        throw new Error('请检查网络和模型服务地址后重试')
      }
    },
  })
}

export function llmFromEnv(
  env: NodeJS.ProcessEnv,
  dataDir: string,
  initialSpentYuan = 0,
  options: { storedKey?: string; fetchImpl?: typeof fetch } = {},
): { client: llmMod.LlmClientExt | null; info: LlmEnvInfo } {
  const credential = environmentCredential(env) ?? (options.storedKey && legacyCredential(options.storedKey, env))
  const info = llmInfo(env, !!credential, credential ? credential.model : undefined)
  return {
    client: credential ? llmForCredential(credential, dataDir, llmMod.createLlmBudget(info.budgetYuan, initialSpentYuan), options.fetchImpl ?? fetch) : null,
    info,
  }
}

function usageModel({ model, provider }: LlmUsage & { provider?: llmMod.ProviderId }): string {
  // 沿用现有列，保留旧行的写法；新行用第一个冒号分隔两部分。
  return provider ? `${provider}:${model}` : model
}

function failedModel(error: unknown, fallback?: string): string | undefined {
  const meta = error as { llmProvider?: llmMod.ProviderId; llmModel?: string } | null
  return meta?.llmProvider && meta.llmModel ? usageModel({ provider: meta.llmProvider, model: meta.llmModel, promptTokens: 0, completionTokens: 0 }) : fallback
}

export interface CallContext { courseId?: string; jobId?: string; now: () => Date }
export interface RoutedClient extends LlmClient {
  chatJsonInContext?<T>(req: LlmJsonRequest<T>, context: CallContext): Promise<LlmJsonResult<T>>
}

function questionText(q: { stem: string; options?: string[] }) {
  return [q.stem, ...(q.options ?? [])].join('\n')
}

/** 出题仍用主模型的校验和重试；本机只看同考点的新旧题干和选项。 */
export function reviewGenerated<T>(local: LlmClient, req: LlmJsonRequest<T>, db: Db, courseId?: string): llmMod.ChatJsonRequest<T> {
  return { ...req, validateAsync: async (raw) => {
    const data = req.validate(raw)
    if (!Array.isArray(data) || !data.length || !data.every((q) => typeof q?.stem === 'string')) return data
    const prior: string[] = []
    const pointId = data[0].pointId
    if (courseId && typeof pointId === 'string') {
      const view = effectiveView(db, courseId)
      const ids = new Set(view.points.find((p) => p.id === pointId)?.questionIds)
      for (const paper of view.papers) for (const q of paper.questions) if (ids.has(q.id)) prior.push(questionText(q))
      prior.push(...listGen(db, courseId, pointId).map(({ q }) => questionText(q)))
    }
    const dup = await llmMod.repeatedQuestions(local, prior, data.map(questionText))
    if (!dup.size) return data
    const fresh = data.filter((_, i) => !dup.has(i))
    if (!fresh.length) throw new Error('这些题和已有题目重复，请换条件或换角度重新出题。')
    return fresh as T
  } }
}

/** 子步骤沿用同一门课和任务，每次调用各记一条。 */
export function trackLlm(inner: RoutedClient, db: Db, ctx: CallContext): LlmClient {
  return {
    async chatJson<T>(req: LlmJsonRequest<T>) {
      const t0 = performance.now()
      const at = ctx.now().toISOString()
      try {
        const r = await (inner.chatJsonInContext ? inner.chatJsonInContext(req, ctx) : inner.chatJson(req))
        safeInsert(db, {
          at,
          courseId: ctx.courseId,
          jobId: ctx.jobId,
          step: req.step,
          model: usageModel(r.usage),
          cached: r.cached,
          ok: true,
          promptTokens: r.usage.promptTokens,
          completionTokens: r.usage.completionTokens,
          cachedPromptTokens: r.usage.cachedPromptTokens ?? 0,
          costYuan: r.costYuan,
          ms: performance.now() - t0,
        })
        return r
      } catch (e) {
        const spent = Number((e as { costYuan?: unknown } | null)?.costYuan)
        safeInsert(db, {
          at,
          courseId: ctx.courseId,
          jobId: ctx.jobId,
          step: req.step,
          model: failedModel(e, req.model),
          cached: false,
          ok: false,
          promptTokens: 0,
          completionTokens: 0,
          cachedPromptTokens: 0,
          // 失败的调用也可能已经花了钱（校验重试几次都没过）：照样记账，跨进程的上限要算上它
          costYuan: Number.isFinite(spent) && spent > 0 ? spent : 0,
          ms: performance.now() - t0,
          error: e instanceof Error ? e.message.slice(0, 500) : String(e).slice(0, 500),
        })
        throw e
      }
    },
  }
}

function safeInsert(db: Db, r: Parameters<typeof insertLlmCall>[1]): void {
  try {
    insertLlmCall(db, r)
  } catch {
    /* 记录失败不影响主流程（例如数据库已关闭） */
  }
}

/* ============================== 流式（课堂、助教） ============================== */

export type StreamRequest = llmMod.ChatStreamRequest
export type StreamResult = llmMod.ChatStreamResult

/** 能流式调用的客户端；没有 chatStream（旧的假模型等）返回 null */
export function streamCapable(c: LlmClient | null): (LlmClient & llmMod.LlmStreamClient) | null {
  return c && typeof (c as Partial<llmMod.LlmStreamClient>).chatStream === 'function' ? (c as LlmClient & llmMod.LlmStreamClient) : null
}

/** 流式调用一次，并把这次调用（成功或失败）记进 llm_calls。失败时错误上的 costYuan 照样记账 */
export async function trackedStream(
  client: llmMod.LlmStreamClient,
  db: Db,
  ctx: { courseId?: string; now: () => Date },
  req: StreamRequest,
): Promise<StreamResult> {
  const t0 = performance.now()
  const at = ctx.now().toISOString()
  try {
    const r = await client.chatStream(req)
    safeInsert(db, {
      at,
      courseId: ctx.courseId,
      step: req.step,
      model: usageModel(r.usage),
      cached: r.cached,
      ok: true,
      promptTokens: r.usage.promptTokens,
      completionTokens: r.usage.completionTokens,
      cachedPromptTokens: r.usage.cachedPromptTokens ?? 0,
      costYuan: r.costYuan,
      ms: performance.now() - t0,
    })
    return r
  } catch (e) {
    const spent = Number((e as { costYuan?: unknown } | null)?.costYuan)
    safeInsert(db, {
      at,
      courseId: ctx.courseId,
      step: req.step,
      model: failedModel(e, req.model),
      cached: false,
      ok: false,
      promptTokens: 0,
      completionTokens: 0,
      cachedPromptTokens: 0,
      costYuan: Number.isFinite(spent) && spent > 0 ? spent : 0,
      ms: performance.now() - t0,
      error: e instanceof Error ? e.message.slice(0, 500) : String(e).slice(0, 500),
    })
    throw e
  }
}
