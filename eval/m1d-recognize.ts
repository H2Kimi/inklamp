/** 本目录的调用记录作为花费基准，转写明细只落入 .data。 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { vision } from '@exam/core'
import { loadDotEnv, ROOT_DIR } from '../server/src/config.ts'
import { openDb } from '../server/src/db.ts'
import { llmFromEnv, trackLlm } from '../server/src/llm.ts'
import { totalLlmCost } from '../server/src/repo.ts'
import { prepareImages, variants } from './m1d-images.ts'

const args = new Map<string, string | undefined>(process.argv.slice(2).map((s) => {
  const [key, value] = s.replace(/^--/, '').split('=')
  return [key, value]
}))
const dataDir = resolve(process.env.DATA_DIR ?? '')
if (!dataDir.startsWith(join(ROOT_DIR, '.data', 'm1d-')) || dataDir === join(ROOT_DIR, '.data', 'm1d-base')) {
  throw new Error('DATA_DIR 要指向自己的 .data/m1d-* 副本')
}
const imageDir = join(dataDir, 'eval-images')
const images = prepareImages(imageDir)
if (!args.has('prepare')) {
  const budget = Number(process.env.LLM_BUDGET_YUAN)
  if (!(budget > 0 && budget <= 0.4)) throw new Error('先查询已有花费，并显式设置本目录累计上限 LLM_BUDGET_YUAN')
  loadDotEnv()
  if (new URL(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').origin !== 'https://api.deepseek.com') {
    throw new Error('评测只连接 DeepSeek 官方接口')
  }
  const db = openDb(join(dataDir, 'app.db'))
  const detail = join(dataDir, 'transcripts')
  mkdirSync(detail, { recursive: true, mode: 0o700 })
  const initial = totalLlmCost(db)
  const { client } = llmFromEnv(process.env, dataDir, initial)
  if (!client) throw new Error('没有配置模型 Key')
  const llm = trackLlm(client, db, { now: () => new Date() })
  const papers = args.get('papers')?.split(',').map(Number) ?? [1, 2, 3]
  const pages = args.get('pages')?.split(',').map(Number) ?? [1, 2, 3]
  const kinds = args.get('variants')?.split(',') ?? variants
  const passes = (args.get('passes')?.split(',').map(Number) ?? [1]) as vision.VisionPass[]
  const maxTokens = Number(args.get('max-tokens') ?? 1536)
  if (!Number.isInteger(maxTokens) || maxTokens < 512 || maxTokens > 4096 || passes.some((p) => p !== 1 && p !== 2)) {
    throw new Error('轮次只能为 1 或 2，max-tokens 应为 512 至 4096')
  }
  const selected = images.filter((x) => papers.includes(x.paper) && pages.includes(x.page) && kinds.includes(x.variant))
  let failures = 0
  try {
    for (const image of selected) {
      for (const pass of passes) {
        const key = `${image.paper}-${image.page}-${image.variant}-${pass}`
        const path = join(detail, key + '.json')
        try {
          if (!args.has('replay')) {
            try { readFileSync(path); continue } catch { /* 继续缺失的页 */ }
          }
          const t0 = performance.now()
          const jpeg = readFileSync(image.path)
          const result = await llm.chatJson({ ...vision.visionRequest(jpeg, pass), maxTokens })
          const ms = Math.round(performance.now() - t0)
          writeFileSync(path, JSON.stringify({ ...image, ...vision.jpegSize(jpeg), pass, result, ms }), { mode: 0o600 })
          console.log(key, result.cached ? '缓存' : '真实调用', result.usage.promptTokens, result.usage.completionTokens, result.costYuan.toFixed(6), ms)
        } catch (e) {
          failures++
          const err = e as Error
          writeFileSync(path + '.error', err.message.replaceAll(process.env.DEEPSEEK_API_KEY || '\0', '[已隐藏]'), { mode: 0o600 })
          console.log(key, err.name, '失败')
          if (err.name === 'BudgetExceededError' || err.name === 'LlmHttpError') throw new Error('评测提前停止，详见私有明细')
        }
      }
    }
  } finally {
    console.log('本次增量（元）', (totalLlmCost(db) - initial).toFixed(6), '失败数', failures, '数据目录', dataDir.split(sep).at(-1))
    db.close()
  }
} else console.log('已生成变体', images.length)
