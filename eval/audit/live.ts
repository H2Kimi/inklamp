import { appendFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { llm, tutor } from '@exam/core'
import { liveConnection, livePrice, selectModel, sol } from '../live.ts'
import { diskCheck } from '../walk/meter.ts'

export const work = resolve(import.meta.dirname, '../../.data/m3t')
/** 只向选好的 OpenAI 型号发请求；账本仅含用量，失败重试的计费也计入。 */
export function auditLive(role: 'author' | 'reviewer' | 'teacher', cacheOnly = false) {
  const selection = role === 'reviewer' ? { provider: 'openai' as const, model: tutor.AUDIT_MODEL } : selectModel(process.env.EVAL_PROVIDER, process.env.EVAL_MODEL, sol)
  if (selection.provider !== 'openai' || role !== 'reviewer' && selection.model !== sol.model) throw new Error('本轮课堂和起草请使用指定的 GPT 老师')
  const { key, base } = cacheOnly ? { key: 'offline-cache', base: new URL(llm.PROVIDERS.openai.baseUrl) } : liveConnection(selection)
  mkdirSync(work, { recursive: true })
  return llm.createLlmClient({ apiKey: key, provider: 'openai', baseUrl: base.href, defaultModel: selection.model,
    ...(cacheOnly && { budgetYuan: 0 }),
    cacheDir: join(work, 'cache'), prices: { [selection.model]: livePrice(selection) }, jsonMode: true,
    fetchImpl: (url, init) => {
      diskCheck(work)
      if (new URL(String(url)).origin !== base.origin || JSON.parse(String(init?.body)).model !== selection.model) throw new Error('模型或连接与本轮设置不一致')
      return fetch(url, { ...init, redirect: 'error' })
    },
    onUsage: ({ step, model, requests, cached, promptTokens, completionTokens, cachedPromptTokens, costYuan, ok }) => {
      if (!cached) appendFileSync(join(work, 'usage.jsonl'), JSON.stringify({ role, step, model, requests, promptTokens, completionTokens, cachedPromptTokens, costYuan, ok }) + '\n')
    },
  })
}
