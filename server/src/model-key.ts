import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { llm as llmMod } from '@exam/core'
import type { LlmContentPart, LlmJsonRequest } from '@exam/core'
import { type BudgetStatus, budgetApiError, budgetSetting, budgetStatus, parseBudgetInput, writeBudget } from './budget.ts'
import type { AppContext } from './context.ts'
import { ApiError, needKey } from './errors.ts'
import { type CallContext, type ModelCredential, type ModelSettings, type RoutedClient, environmentCredential, fetchModelList, legacyCredential, llmForCredential, llmInfo, modelListConnection, modelSettings, reviewGenerated, trackLlm, trackedStream } from './llm.ts'
import { getMeta, setMeta, totalLlmCost } from './repo.ts'
import { configureUpdates } from './update/service.ts'
import { visionYuanPerPage } from './vision-price.ts'

export type ModelKeyStatus = { source: 'environment' | 'saved'; masked: string } | { source: 'none' }

function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function requireKey(value: unknown): string {
  const key = llmMod.normalizeModelKey(value)
  if (!key) throw new ApiError(400, 'Key 格式不对，请重新复制完整的 Key。')
  return key
}

export function modelKeyStore(dataDir: string, env: NodeJS.ProcessEnv) {
  const file = join(dataDir, 'secrets.json')
  const fromEnv = environmentCredential(env)
  let document: Record<string, unknown> = {}
  let saved: ModelCredential | undefined
  if (!fromEnv) {
    try {
      const content = readFileSync(file, 'utf8')
      if (process.platform !== 'win32') chmodSync(file, 0o600)
      document = objectOf(JSON.parse(content))
      const model = objectOf(document.model)
      if (document.version === 2 && Object.hasOwn(document, 'model')) {
        const key = llmMod.isLocalProvider(model.provider) ? '' : requireKey(model.key)
        const legacyDeepSeek = model.legacyDeepSeek === true
        saved = { ...modelSettings(model, key, legacyDeepSeek), key, ...(legacyDeepSeek && { legacyDeepSeek: true as const }) }
      } else if (Object.hasOwn(document, 'deepseekApiKey')) {
        saved = legacyCredential(requireKey(document.deepseekApiKey), env)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[server] 读取保存的模型 Key 失败。请在设置页重新保存。')
      }
    }
  }

  const credential = () => fromEnv ?? saved

  function status(): ModelKeyStatus {
    const active = credential()
    if (!active) return { source: 'none' }
    const key = active.key
    if (!key) return { source: fromEnv ? 'environment' : 'saved', masked: '' }
    const prefix = key.startsWith('sk-') && key.length >= 10 ? 'sk-' : ''
    return { source: fromEnv ? 'environment' : 'saved', masked: `${prefix}…${key.length >= 12 ? key.slice(-4) : ''}` }
  }

  function requireWritable(): void {
    if (fromEnv) throw new ApiError(409, '请修改启动设置里的模型 Key，再重启 Inklamp。')
  }

  function write(next: Record<string, unknown>): void {
    const partial = `${file}.${randomBytes(8).toString('hex')}.tmp`
    try {
      writeFileSync(partial, JSON.stringify(next), { mode: 0o600, flag: 'wx' })
      renameSync(partial, file)
      document = next
    } finally {
      try { rmSync(partial, { force: true }) } catch { /* 保留原来的错误 */ }
    }
  }

  function restOfDocument() {
    const rest = { ...document }
    delete rest.version
    delete rest.model
    delete rest.deepseekApiKey
    return rest
  }

  function saveCredential(next: ModelCredential): void {
    requireWritable()
    try {
      write({ ...restOfDocument(), version: 2, model: llmMod.isLocalProvider(next.provider) ? publicSettings(next) : next })
      saved = next
    } catch {
      throw new ApiError(500, '保存 Key 失败，请检查数据目录的写入权限和剩余空间。')
    }
  }

  return {
    status, credential, requireWritable, saveCredential,
    key: () => credential()?.key,
    /** 旧接口只用于 DeepSeek，保留它的请求和响应格式。 */
    save(input: unknown): void {
      requireWritable()
      saveCredential(legacyCredential(requireKey(input), env))
    },
    clear(): void {
      requireWritable()
      try {
        const rest = restOfDocument()
        if (Object.keys(rest).length > 0) write(rest)
        else {
          rmSync(file, { force: true })
          document = {}
        }
        saved = undefined
      } catch {
        throw new ApiError(500, '清除 Key 失败，请检查数据目录的写入权限。')
      }
    },
  }
}

interface BalanceResult {
  available: boolean
  balances: { currency: 'CNY' | 'USD'; total: string }[]
  limitRemainingUsd?: number
  classroomReady?: boolean
}

const available = (): BalanceResult => ({ available: true, balances: [] })
const insufficient = (): BalanceResult => ({ available: false, balances: [] })
const BALANCE_PATHS = { deepseek: '/user/balance', kimi: '/v1/users/me/balance', openrouter: '/api/v1/key' } as const

function connectionError(status: number, local = false): ApiError {
  if (local && (status === 401 || status === 403)) return new ApiError(400, '这个本机服务要求验证，请检查它的访问设置。')
  if (local && (status === 0 || status >= 500)) return new ApiError(502, '没连上本机模型，请打开对应的软件再试。')
  if (status === 401 || status === 403) return new ApiError(400, 'Key 无效或没有权限，请核对来源后重新复制。')
  if (status === 429) return new ApiError(429, '连接太频繁，请稍后再试。')
  if (status === 400 || status === 404 || status === 422) return new ApiError(400, '模型暂不可用，请核对模型名称和连接地址。')
  return new ApiError(502, '连不上模型服务，请检查网络后重试。')
}

/** 2026-12-02 查阅：DeepSeek 与 Kimi 的账户余额，以及 OpenRouter 的单 Key 剩余额度。 */
// https://api-docs.deepseek.com/api/get-user-balance/
// https://platform.kimi.com/docs/api/balance
// https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key
async function checkBalance(credential: ModelCredential, send: typeof fetch): Promise<BalanceResult> {
  const provider = credential.provider
  if (provider !== 'deepseek' && provider !== 'kimi' && provider !== 'openrouter') return available()
  let response: Response
  try {
    response = await send(new URL(BALANCE_PATHS[provider], credential.baseUrl), {
      method: 'GET', headers: { Authorization: `Bearer ${credential.key}` }, redirect: 'error', signal: AbortSignal.timeout(8_000),
    })
  } catch {
    throw connectionError(0)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 402) return insufficient()
    throw connectionError(response.status)
  }
  const data = objectOf(await response.json().catch(() => null))
  if (provider === 'kimi') {
    const total = objectOf(data.data).available_balance
    if (typeof total === 'number' && Number.isFinite(total) && !String(total).includes(credential.key)) {
      return { available: total > 0, balances: [{ currency: 'CNY', total: String(total) }] }
    }
  } else if (provider === 'openrouter') {
    const limit = objectOf(data.data).limit_remaining
    if (limit === null) return available()
    if (typeof limit === 'number' && Number.isFinite(limit) && !String(limit).includes(credential.key)) return { ...available(), limitRemainingUsd: limit }
  } else if (typeof data.is_available === 'boolean' && Array.isArray(data.balance_infos)) {
    const balances: BalanceResult['balances'] = []
    for (const item of data.balance_infos) {
      const { currency, total_balance: total } = objectOf(item)
      if ((currency === 'CNY' || currency === 'USD') && typeof total === 'string' && /^-?\d{1,16}(\.\d{1,8})?$/.test(total) && !total.includes(credential.key)) {
        balances.push({ currency, total })
      }
    }
    return { available: data.is_available, balances }
  }
  throw new ApiError(502, '余额暂时查不到，请稍后再试。')
}

function publicSettings({ provider, protocol, baseUrl, model, visionModel, promptCache }: ModelCredential): ModelSettings {
  return { provider, protocol, baseUrl, model, visionModel, promptCache }
}

function hasImage(content: string | LlmContentPart[]): boolean {
  return Array.isArray(content) && content.some((part) => part.type === 'image')
}

function configuredVision(credential: ModelCredential): string {
  if (credential.visionModel) return credential.visionModel
  const suggested = llmMod.providerPreset(credential.provider).visionModel
  throw new ApiError(400, suggested ? `当前模型不能识别图片，可以在设置里换成 ${suggested}。` : '当前模型不能识别图片，请在设置里填写看图模型。', {
    needVision: true,
  })
}

function createKeyService(ctx: AppContext, env: NodeJS.ProcessEnv, send: typeof fetch) {
  const store = modelKeyStore(ctx.config.dataDir, env)
  const spentBefore = totalLlmCost(ctx.db)
  const budget = llmMod.createLlmBudget(budgetSetting(env, ctx.db).budgetYuan, spentBefore)
  let current: { credential: ModelCredential; client: llmMod.LlmClientExt } | undefined
  const pending = new Set<Promise<unknown>>()
  const hybridKey = 'llm.hybrid'
  let hybrid: { enabled: boolean; selection: llmMod.LocalModel | null } = { enabled: false, selection: null }
  let cheap: llmMod.LlmClientExt | undefined
  try {
    const saved = JSON.parse(getMeta(ctx.db, hybridKey) ?? 'null')
    if (llmMod.isLocalProvider(saved?.selection?.provider) && llmMod.localModelName(saved.selection.provider, saved.selection.model)) {
      hybrid = { enabled: saved.enabled === true, selection: { provider: saved.selection.provider, model: saved.selection.model } }
    }
  } catch { /* 老数据或损坏的设置按关闭处理。 */ }

  function cloudPrimary() {
    const active = store.credential()
    return !!active && !llmMod.isLocalProvider(active.provider)
  }

  function hybridStatus() {
    return { ...hybrid, enabled: hybrid.enabled && cloudPrimary() }
  }

  function releaseOldClient(): void {
    if (current && pending.size === 0 && current.credential !== store.credential()) current = undefined
  }

  /** 换设置时让已开始的请求结算，同一配置下的请求仍可并行。 */
  async function withClient<R>(fn: (client: llmMod.LlmClientExt, credential: ModelCredential) => Promise<R>): Promise<R> {
    for (;;) {
      const credential = store.credential()
      if (!credential) needKey()
      if (current && current.credential !== credential) {
        await Promise.allSettled(pending)
        releaseOldClient()
        continue
      }
      current ??= { credential, client: llmForCredential(credential, ctx.config.dataDir, budget, send) }
      const call = fn(current.client, credential)
      pending.add(call)
      try {
        return await call
      } catch (error) {
        if (error instanceof llmMod.LlmHttpError && (!credential.legacyDeepSeek || store.status().source === 'environment')) {
          const source = store.status().source
          const local = llmMod.isLocalProvider(credential.provider)
          const invalid = !local && (error.status === 401 || error.status === 403)
          const message = invalid && source === 'environment'
            ? '模型 Key 无效，请检查启动设置后重启 Inklamp。'
            : error.status === 402 && !local ? '模型余额不足，请到服务商网站充值后重试。' : connectionError(error.status, local).message
          throw Object.assign(new ApiError(502, message, invalid && source !== 'environment' ? { needKey: true } : undefined), {
            costYuan: (error as { costYuan?: number }).costYuan, llmProvider: credential.provider,
            llmModel: (error as { llmModel?: string }).llmModel ?? credential.model,
          })
        }
        throw error
      } finally {
        pending.delete(call)
        releaseOldClient()
      }
    }
  }

  async function routeJson<T>(req: LlmJsonRequest<T>, context: CallContext = { now: ctx.now }) {
    const selection = hybrid.selection
    const mixed = selection && hybrid.enabled && cloudPrimary() && typeof req.user === 'string'
    if (mixed) {
      cheap ??= llmForCredential({ ...modelSettings(selection, ''), key: '' }, ctx.config.dataDir, budget, send, true)
      if (req.step === 'classify_source' || req.step === 'dedup_points' || req.step === 'dedup_questions') {
        return cheap.chatJson({ ...req, model: selection.model })
      }
    }
    const local = mixed && cheap ? trackLlm(cheap, ctx.db, context) : undefined
    return withClient(async (client, credential) => {
      if (hasImage(req.user)) return client.chatJson({ ...req, model: configuredVision(credential) })
      let request: llmMod.ChatJsonRequest<T> = req
      if (local && (req.step === 'merge_material' || /^merge_points(?:$|[:#])/.test(req.step))) {
        request = await llmMod.preparePointMerge(local, req)
      } else if (local && req.step === 'mock_question') {
        request = reviewGenerated(local, req, ctx.db, context.courseId)
      }
      return client.chatJson(request)
    })
  }

  const live: RoutedClient & llmMod.LlmStreamClient = {
    chatJson: routeJson, chatJsonInContext: routeJson,
    chatStream(request: llmMod.ChatStreamRequest<llmMod.ChatMessage>) {
      return withClient((client, credential) => client.chatStream(
        request.messages.some(({ content }) => hasImage(content)) ? { ...request, model: configuredVision(credential) } : request,
      ))
    },
  }

  function updateClient(): ModelKeyStatus {
    releaseOldClient()
    const credential = store.credential()
    const info = llmInfo(env, !!credential, credential?.model, { db: ctx.db, ...(credential && { provider: credential.provider }) })
    if (!credential) delete ctx.llmInfo.provider
    Object.assign(ctx.llmInfo, info)
    budget.setLimit?.(info.budgetYuan)
    ctx.setLlm(credential ? live : null)
    return store.status()
  }

  function draft(input: unknown): ModelCredential {
    const body = objectOf(input)
    if (llmMod.isLocalProvider(body.provider)) {
      if (Object.hasOwn(body, 'key')) throw new ApiError(400, '本机模型无需填写 Key。')
      return { ...modelSettings(body, ''), key: '' }
    }
    if (Object.hasOwn(body, 'key')) {
      const key = requireKey(body.key)
      return { ...modelSettings(body, key, false, true), key }
    }
    const saved = store.credential()
    if (!saved) throw new ApiError(400, '请先粘贴模型 Key。')
    if (!saved.key && body.provider !== undefined && body.provider !== saved.provider) throw new ApiError(400, '请先粘贴云端模型的 Key。')
    // 只改了型号时地址照保存的用；学生改了地址才按新填的猜 /v1
    const guessV1 = typeof body.baseUrl === 'string' && body.baseUrl.trim().replace(/\/+$/, '') !== saved.baseUrl
    const settings = modelSettings({ ...publicSettings(saved), ...body }, saved.key, saved.legacyDeepSeek, guessV1)
    if (settings.provider !== saved.provider || settings.baseUrl !== saved.baseUrl || settings.protocol !== saved.protocol) {
      throw new ApiError(400, '更换服务商或连接地址时，请重新粘贴 Key。')
    }
    return { ...settings, key: saved.key, legacyDeepSeek: saved.legacyDeepSeek }
  }

  function signature(credential: ModelCredential, expires: string): Buffer {
    return createHmac('sha256', ctx.token).update(JSON.stringify([expires, publicSettings(credential), credential.key])).digest()
  }

  function verify(credential: ModelCredential, input: unknown) {
    const proof = typeof input === 'string' && /^(\d{13})\.([0-9a-f]{64})$/.exec(input)
    if (!proof || Number(proof[1]) < Date.now() || !timingSafeEqual(signature(credential, proof[1]), Buffer.from(proof[2], 'hex'))) {
      throw new ApiError(409, '请先测一下这组设置，再保存。')
    }
  }

  function setHybrid(input: unknown) {
    const body = objectOf(input)
    if (typeof body.enabled !== 'boolean') throw new ApiError(400, '请选择是否使用本机模型。')
    let selection = hybrid.selection
    if (body.enabled) {
      if (!cloudPrimary()) throw new ApiError(409, '请先接上一个云端模型，用来上课和判分。')
      if (body.provider !== undefined || body.model !== undefined) {
        if (!llmMod.isLocalProvider(body.provider)) throw new ApiError(400, '请选择本机模型。')
        const credential = draft(body)
        verify(credential, body.verification)
        selection = { provider: body.provider, model: credential.model }
      }
      if (!selection) throw new ApiError(409, '先找本机模型，再测一下。')
    }
    const next = { enabled: body.enabled, selection }
    setMeta(ctx.db, hybridKey, JSON.stringify(next))
    hybrid = next
    cheap = undefined
    return hybridStatus()
  }

  async function check(credential: ModelCredential): Promise<BalanceResult> {
    // DeepSeek 的默认连接只查余额，不会触发计费。切换文字模型时再测试实际调用。
    const preset = llmMod.providerPreset(credential.provider)
    if (credential.provider === 'deepseek' && credential.model === preset.model) return checkBalance(credential, send)
    const balance = credential.provider === 'kimi'
      ? await checkBalance(credential, send).catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 400) throw e
          return available()
        })
      : available()
    if (!balance.available) return balance
    try {
      const probe = llmForCredential(credential, ctx.config.dataDir, budget, send, true)
      await trackedStream(probe, ctx.db, { now: ctx.now }, {
        step: '连接测试', promptVersion: 'model-connection-v1', system: '请简短回答。',
        messages: [{ role: 'user', content: '只回答：可以。' }], maxTokens: 64, noCache: true,
      })
      if (llmMod.isLocalProvider(credential.provider)) {
        const quiz: llmMod.ChatJsonRequest<unknown> = {
          step: '本机课堂小测', promptVersion: 'local-classroom-v1', noCache: true, maxTokens: 192, temperature: 0,
          system: '按要求写一道课堂检查题，只输出 JSON 对象。',
          user: '讲加法。title 写「加法」，checks 是一个数组，里面放一道 2 加 2 的题，question 写题干，answer 写字符串 "4"。',
          validate(raw) {
            const { title, checks } = objectOf(raw)
            if (title !== '加法' || !Array.isArray(checks) || checks.length !== 1
              || typeof checks[0]?.question !== 'string' || !checks[0].question.trim() || checks[0].answer !== '4') {
              throw new Error('课堂小测的回答不完整。')
            }
            return raw
          },
        }
        const classroomReady = await trackLlm(probe, ctx.db, { now: ctx.now }).chatJson(quiz).then(() => true, () => false)
        return { ...balance, classroomReady }
      }
    } catch (error) {
      if (error instanceof llmMod.BudgetExceededError) throw budgetApiError(ctx, error)
      if (error instanceof llmMod.LlmHttpError) {
        if (error.status === 402) return insufficient()
        throw connectionError(error.status, llmMod.isLocalProvider(credential.provider))
      }
      throw new ApiError(502, '测试中断了，请稍后再试。')
    }
    if (credential.provider === 'deepseek' || credential.provider === 'openrouter') {
      return checkBalance(credential, send).catch(() => available())
    }
    return balance
  }

  function details() {
    const status = store.status()
    const credential = store.credential()
    if (!credential) return { source: 'none' as const }
    const { provider, model, visionModel } = credential
    return {
      ...status, ...publicSettings(credential), suggestedVisionModel: llmMod.providerPreset(provider).visionModel,
      providerName: llmMod.providerPreset(provider).name,
      // 价格表里没有这个型号（中转站、陌生型号）：花费按兜底价估，设置页提示「价格按估算」
      priceEstimated: provider === 'custom' || !llmMod.hasKnownPrice(provider, model) || (!!visionModel && !llmMod.hasKnownPrice(provider, visionModel)),
      // 照片识别典型一页大约多少钱（按看图模型；不能看图时为 null）
      visionYuanPerPage: visionModel ? visionYuanPerPage({ provider, visionModel }) : null,
    }
  }

  function budgetInfo(): BudgetStatus {
    return budgetStatus(ctx, env)
  }

  /** 设置页改上限：存进数据目录（环境变量设的改不了），立即生效 */
  function setBudget(input: unknown): BudgetStatus {
    if (budgetSetting(env).source === 'environment') throw new ApiError(409, '花费上限写在启动设置里，要在那里改，改完重启 Inklamp。')
    const yuan = parseBudgetInput(input)
    writeBudget(ctx.db, yuan)
    updateClient()
    return budgetInfo()
  }

  updateClient()
  return {
    spentBefore, details, status: store.status, budget: budgetInfo, setBudget, hybridStatus, setHybrid,
    discover: () => llmMod.discoverLocalModels(send),
    listModels(input: unknown, signal?: AbortSignal) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, '请检查连接设置。')
      const body = objectOf(input)
      if (llmMod.isLocalProvider(body.provider)) throw new ApiError(400, '请用「找本机模型」选择电脑上的模型。')
      const connection = Object.hasOwn(body, 'key')
        ? modelListConnection(body, requireKey(body.key))
        : draft(body)
      if (!connection.key) throw new ApiError(400, '请先粘贴模型 Key。')
      return fetchModelList(connection, send, signal)
    },
    /** 当前连接（不含 Key），报价用 */
    settings: (): ModelSettings | undefined => {
      const credential = store.credential()
      return credential ? publicSettings(credential) : undefined
    },
    save(key: unknown): ModelKeyStatus {
      store.save(key)
      return updateClient()
    },
    clear(): ModelKeyStatus {
      store.clear()
      return updateClient()
    },
    test(): Promise<BalanceResult> {
      const credential = store.credential()
      if (!credential) throw new ApiError(400, '请先保存模型 Key。')
      return credential.provider === 'deepseek' ? checkBalance(credential, send) : check(credential)
    },
    identify(input: unknown) {
      return llmMod.identifyModelKey(requireKey(input))
    },
    async testDraft(input: unknown) {
      const body = objectOf(input)
      if (Object.keys(body).length > 0 && !llmMod.isLocalProvider(body.provider)) store.requireWritable()
      const credential = draft(body)
      const result = await check(credential)
      if (!result.available || Object.keys(body).length === 0) return result
      const expires = String(Date.now() + 5 * 60_000)
      return { ...result, verification: `${expires}.${signature(credential, expires).toString('hex')}` }
    },
    saveDraft(input: unknown) {
      store.requireWritable()
      const body = objectOf(input)
      const credential = draft(body)
      verify(credential, body.verification)
      store.saveCredential(credential)
      updateClient()
      return details()
    },
  }
}

const services = new WeakMap<AppContext, ReturnType<typeof createKeyService>>()

export function configureModelKey(ctx: AppContext, env: NodeJS.ProcessEnv = process.env, send: typeof fetch = fetch) {
  const service = createKeyService(ctx, env, send)
  services.set(ctx, service)
  configureUpdates(ctx, env, send)
  return service
}

/** 当前模型连接（不含 Key）；没配置模型或没有装上设置服务（测试）时为 undefined。报价用 */
export function currentModelSettings(ctx: AppContext): ModelSettings | undefined {
  return services.get(ctx)?.settings()
}

/** /api/health 里给侧栏用的模型状态：服务商名字（按实际保存的设置，不写死 DeepSeek）和上限能不能改 */
export function modelHealth(ctx: AppContext): { provider?: llmMod.ProviderId; providerName?: string; budgetEditable: boolean } {
  const settings = currentModelSettings(ctx)
  return {
    ...(settings && { provider: settings.provider, providerName: llmMod.providerPreset(settings.provider).name }),
    budgetEditable: ctx.llmInfo.budgetSource !== 'environment',
  }
}

/** Key 来源供课堂和助教的错误提示使用。 */
export function modelKeySource(ctx: AppContext): ModelKeyStatus['source'] | undefined {
  return services.get(ctx)?.status().source
}

export function modelKeyService(ctx: AppContext) {
  const service = services.get(ctx)
  if (!service) throw new ApiError(503, '模型设置暂不可用，请重新启动 Inklamp。')
  return service
}
