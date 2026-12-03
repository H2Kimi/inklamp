/** 用空白 JPEG 测量同一提示下尺寸与输入 token 的关系。 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { vision } from '@exam/core'
import { loadDotEnv, ROOT_DIR } from '../server/src/config.ts'
import { openDb } from '../server/src/db.ts'
import { llmFromEnv, trackLlm } from '../server/src/llm.ts'
import { totalLlmCost } from '../server/src/repo.ts'

const dir = resolve(process.env.DATA_DIR ?? '')
const budget = Number(process.env.LLM_BUDGET_YUAN)
if (!dir.startsWith(join(ROOT_DIR, '.data', 'm1d-')) || dir.endsWith('m1d-base') || !(budget > 0 && budget <= 0.4)) {
  throw new Error('先查询累计花费，为自己的评测副本设置 DATA_DIR 和 LLM_BUDGET_YUAN')
}
loadDotEnv()
if (new URL(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').origin !== 'https://api.deepseek.com') {
  throw new Error('评测只连接 DeepSeek 官方接口')
}
const db = openDb(join(dir, 'app.db'))
const { client } = llmFromEnv(process.env, dir, totalLlmCost(db))
if (!client) throw new Error('没有配置模型 Key')
const llm = trackLlm(client, db, { now: () => new Date() })
const images = join(dir, 'calibration')
mkdirSync(images, { recursive: true, mode: 0o700 })
const imageEnv = { ...process.env }
delete imageEnv.DEEPSEEK_API_KEY
try {
  for (const [w, h] of [[400, 400], [700, 1000], [1000, 1400], [1300, 1850]]) {
    const size = `${w}x${h}`
    const path = join(images, size)
    if (existsSync(path + '.json')) continue
    execFileSync('convert', ['-size', size, 'xc:white', 'jpeg:' + path], { env: imageEnv, stdio: 'pipe' })
    const { usage, costYuan } = await llm.chatJson({ ...vision.visionRequest(readFileSync(path), 1), step: 'm1d_vision_calibration', maxTokens: 192 })
    writeFileSync(path + '.json', JSON.stringify({ w, h, usage, costYuan }), { mode: 0o600 })
    console.log(w, h, usage.promptTokens, usage.completionTokens, costYuan.toFixed(6))
  }
} catch (e) {
  console.log('校准中断', (e as Error).name)
  process.exitCode = 1
} finally {
  console.log('本目录累计（元）', totalLlmCost(db).toFixed(8))
  db.close()
}
