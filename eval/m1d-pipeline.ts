/** 同样的逐题提取、归并分别走识别页、PDF 文字层和 docx。明细只写本地数据目录。 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { extract, ingest, vision } from '@exam/core'
import type { Paper } from '@exam/core'
import { loadDotEnv, ROOT_DIR } from '../server/src/config.ts'
import { openDb } from '../server/src/db.ts'
import { llmFromEnv, trackLlm } from '../server/src/llm.ts'
import { totalLlmCost } from '../server/src/repo.ts'
import { fixtureRoot } from './m1d-images.ts'

const dataDir = resolve(process.env.DATA_DIR ?? '')
if (!dataDir.startsWith(join(ROOT_DIR, '.data', 'm1d-')) || dataDir === join(ROOT_DIR, '.data', 'm1d-base')) {
  throw new Error('DATA_DIR 要指向自己的 .data/m1d-* 副本')
}
const budget = Number(process.env.LLM_BUDGET_YUAN)
if (!(budget > 0 && budget <= 0.4)) throw new Error('先查询已有花费，并显式设置本目录累计上限 LLM_BUDGET_YUAN')
const modes = process.argv.slice(2)
if (!modes.every((m) => ['vision', 'pdf', 'docx'].includes(m))) throw new Error('评测路径应是 vision、pdf 或 docx')
loadDotEnv()
if (new URL(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').origin !== 'https://api.deepseek.com') {
  throw new Error('评测只连接 DeepSeek 官方接口')
}
const db = openDb(join(dataDir, 'app.db'))
const initial = totalLlmCost(db)
const { client } = llmFromEnv(process.env, dataDir, initial)
if (!client) throw new Error('没有配置模型 Key')
const llm = trackLlm(client, db, { now: () => new Date() })
try {
  for (const mode of modes.length ? modes : ['vision', 'pdf', 'docx']) {
    const out = join(dataDir, `pipeline-${mode}.json`)
    if (existsSync(out)) continue
    const t0 = performance.now()
    const spent = totalLlmCost(db)
    const ext = mode === 'docx' ? 'docx' : 'pdf'
    const dir = join(fixtureRoot, ext)
    const files = readdirSync(dir).filter((f) => f.endsWith('.' + ext)).sort()
    const papers: Paper[] = []
    for (const [i, fileName] of files.entries()) {
      const doc = await ingest.parseFile(readFileSync(join(dir, fileName)), fileName)
      if (mode === 'vision') {
        let header = {}
        for (const p of doc.pages) {
          const detail = JSON.parse(readFileSync(join(dataDir, 'transcripts', `${i + 1}-${p.page}-clean-1.json`), 'utf8')) as {
            result: { data: vision.VisionTranscript }
          }
          vision.applyVisionPage(doc, p.page, detail.result.data.text)
          header = { ...detail.result.data.header, ...header }
        }
        doc.header = { ...doc.header, ...header }
      }
      papers.push(await extract.extractPaper(llm, {
        sourceId: doc.id, fileName, text: doc.pages.map((p) => p.text).join('\n\n'), header: doc.header,
      }, { maxTokens: 7000 }))
      console.log(mode, i + 1, '提取题数', papers.at(-1)!.questions.length)
    }
    const merged = await extract.mergePoints(llm, papers)
    const detail = { mode, papers, ...merged, ms: Math.round(performance.now() - t0), costYuan: totalLlmCost(db) - spent }
    writeFileSync(out, JSON.stringify(detail), { mode: 0o600 })
    console.log(mode, '考点数', merged.points.length, '小计', detail.costYuan.toFixed(6))
  }
} catch (e) {
  console.log('链路评测失败', (e as Error).name)
  process.exitCode = 1
} finally {
  console.log('本次增量（元）', (totalLlmCost(db) - initial).toFixed(6))
  db.close()
}
