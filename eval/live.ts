// 现场调用使用产品客户端组装请求。课堂老师、学生、裁判可以各选自己的连接。
import { llm } from '@exam/core'
import { existsSync } from 'node:fs'
import { MODEL, MAX_OUTPUT } from './tape.ts'

export const LIMIT = 0.5
export type Provider = 'openai' | 'deepseek'
export interface Selection { provider: Provider; model: string }
export const flash: Selection = { provider: 'deepseek', model: MODEL }
export const sol: Selection = { provider: 'openai', model: 'gpt-6.2-sol' }
export const astra: Selection = { provider: 'openai', model: 'gpt-6.2-astra' }
export const terra: Selection = { provider: 'openai', model: 'gpt-6.1-terra' }
const inputUsd = new Map([[astra.model, 8], [sol.model, 2], [terra.model, 1]])

/**
 * 中转站：只用于 DeepSeek 系列型号，必须同时设置 EVAL_RELAY_BASE_URL 和 EVAL_RELAY_API_KEY 才启用。
 * 中转站的实际扣费以它自己的账单为准；这里按官方 deepseek-flash 的价目估算，只用来卡评测预算。
 */
export function liveRelay(env: NodeJS.ProcessEnv = process.env): { key: string; base: URL } | undefined {
  const url = env.EVAL_RELAY_BASE_URL?.trim()
  const key = env.EVAL_RELAY_API_KEY?.trim()
  if (!url && !key) return undefined
  if (!url || !key) throw new Error('中转站要同时设置 EVAL_RELAY_BASE_URL 和 EVAL_RELAY_API_KEY')
  const base = new URL(url)
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('中转站地址只能是不带凭证和参数的 https 地址')
  return { key, base }
}

// 标准短上下文单价。以运营商返回的缓存读写用量结算，人民币换算沿用仓库口径。
export function livePrice(s: Selection): llm.ModelPrice {
  if (s.provider === 'deepseek' && s.model === MODEL) return llm.DEFAULT_PRICES[MODEL]
  if (s.provider === 'deepseek' && s.model.startsWith('deepseek-') && liveRelay()) return llm.DEFAULT_PRICES[MODEL]
  if (s.provider === 'openai') {
    const rate = inputUsd.get(s.model)
    if (rate) {
      const unit = rate * llm.USD_TO_CNY
      return { inputMiss: unit, inputHit: unit * 0.05, inputWrite: unit * 1.25, inputWrite1h: unit * 2.5, output: unit * 5 }
    }
    if (llm.hasKnownPrice(s.provider, s.model)) return llm.modelPrice(s.provider, s.model, 0)
  }
  throw new Error('所选录制型号缺少计价依据')
}

export function selectModel(provider: string | undefined, model: string | undefined, fallback = flash): Selection {
  const p = provider || fallback.provider
  if (p !== 'openai' && p !== 'deepseek') throw new Error('请选择 OpenAI 或 DeepSeek')
  const s = { provider: p, model: model || (p === fallback.provider ? fallback.model : p === 'openai' ? sol.model : MODEL) } as Selection
  livePrice(s)
  return s
}

export function liveConnection(s: Selection) {
  const env = new URL('../.env', import.meta.url)
  if (existsSync(env)) process.loadEnvFile(env)
  const relay = s.provider === 'deepseek' ? liveRelay() : undefined
  if (relay) return relay
  const key = (s.provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.DEEPSEEK_API_KEY)?.trim()
  if (!key) throw new Error(`现场录制需要先设置 ${llm.PROVIDERS[s.provider].name} 密钥`)
  const official = new URL(llm.PROVIDERS[s.provider].baseUrl)
  const base = s.provider === 'deepseek' ? new URL(process.env.DEEPSEEK_BASE_URL || official) : official
  if (base.origin !== official.origin || base.username || base.password || base.search || base.hash) throw new Error('现场录制只连接服务商官方地址')
  return { key, base }
}

export function worstCharge(body: string, s: Selection, maxOutput: number) {
  const req = JSON.parse(body)
  const max = req.max_completion_tokens ?? req.max_tokens
  if (req.model !== s.model || !Number.isSafeInteger(max) || max <= 0 || max > maxOutput) throw new Error('录制请求超出已计价的模型或输出范围')
  const price = livePrice(s)
  return ((Buffer.byteLength(body) + 512) * Math.max(price.inputMiss, price.inputWrite1h ?? 0) + max * price.output) / 1e6
}

export function guardCharge(spent: number, body: string, limit = LIMIT, selection = flash) {
  if (spent + worstCharge(body, selection, MAX_OUTPUT) > limit) throw new Error(`下一次请求可能超过本次录制的 ${limit.toFixed(2)} 元上限`)
}

export function liveClient(cacheDir: string, limit: number, selection: Selection, connection: ReturnType<typeof liveConnection>,
  send: typeof fetch, maxOutput = MAX_OUTPUT, budget = llm.createLlmBudget(limit)) {
  const { key, base } = connection
  const { provider, model } = selection
  const client = llm.createLlmClient({
    apiKey: key, baseUrl: base.href, provider, defaultModel: model, cacheDir, budget, prices: { [model]: livePrice(selection) },
    thinking: 'disabled', jsonMode: true, maxHttpRetries: 0, maxValidationRetries: 0, timeoutMs: 90_000,
    fetchImpl(url, init) {
      const worst = worstCharge(String(init?.body), selection, maxOutput)
      if (budget.spentYuan() + worst > limit) throw new Error(`下一次请求可能超过本次录制的 ${limit.toFixed(2)} 元上限`)
      return send(url, { ...init, redirect: 'error' })
    },
  })
  return { client, spent: budget.spentYuan }
}

export function openLive(cacheDir: string, limit = LIMIT, selection = selectModel(process.env.EVAL_PROVIDER, process.env.EVAL_MODEL),
  send: typeof fetch = fetch, maxOutput = MAX_OUTPUT, budget?: llm.LlmBudget) {
  const cap = Number(process.env.EVAL_BUDGET_YUAN ?? limit)
  if (!(cap > 0)) throw new Error('本次录制额度须为正数')
  const { key, base } = liveConnection(selection)
  const balance = async () => {
    const { provider } = selection
    if (provider !== 'deepseek') return undefined
    const r = await fetch(new URL('/user/balance', base), {
      headers: { Authorization: 'Bearer ' + key }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
    })
    if (!r.ok) throw new Error(`余额查询失败（${r.status}）`)
    const data = await r.json() as { balance_infos?: { currency: string; total_balance: string }[] }
    const total = data.balance_infos?.find(b => b.currency === 'CNY')?.total_balance
    if (!total?.trim() || !Number.isFinite(Number(total))) throw new Error('余额回复缺少人民币金额')
    return Number(total)
  }
  return { ...liveClient(cacheDir, Math.min(limit, cap), selection, { key, base }, send, maxOutput, budget), balance, selection, redact: (s: string) => llm.maskKey(s, key) }
}
