/**
 * 示例课的答案和回放修订：把 scripts/sample-papers.ts 里人工写好、程序核过的答案写进示例课程包的题目里，
 * 没接 AI 时「看答案和思路」、模拟冲刺判分、自测单的典型题都能直接用（不调模型、不花钱）。
 *
 *   node scripts/sample-answers.ts          改写 server/assets/sample-linear-algebra.cpack（可以重跑，结果一样）
 *
 * scripts/sample-course.ts 导出示例包时也调 patchSamplePack，重新生成的包同样带答案。
 * 题目按「试卷年份 + 大题顺序 + 小题号」对回 sample-papers.ts（示例卷是自编的，分析出来的结构和原卷一致）。
 * 答案的写法：
 * - 选择：choice（选项字母）；填空：text（原样的答案，矩阵的填空按数值判）；
 * - 计算：最后结果是一个数或一个矩阵的，写成 scalar / matrix（程序判分）；其余（通解、二次型）只带答案原文，学生对照自评。
 * 来源：选择、填空是 teacher（人工写的，能用程序核的在 sample-papers.test.ts 里核过）；计算题是 code_verified（math 内核算的）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { math } from '../packages/core/src/index.ts'
import type { Answer, AnswerSpec, ResponseType } from '../packages/core/src/index.ts'
import { SAMPLE_REPLAY_FILE } from '../server/src/sample/replay.ts'
import { SAMPLE_PAPERS, type SampleQuestion } from './sample-papers.ts'

const ROOT = new URL('..', import.meta.url).pathname
export const SAMPLE_PACK = join(ROOT, 'server', 'assets', 'sample-linear-algebra.cpack')

/** 按试卷年份（2022-2023）、大题标题（「一、单项选择题」）、小题号找示例卷里的原题 */
export function sampleQuestion(year: string | undefined, section: string, no: number): SampleQuestion | undefined {
  if (!year) return undefined
  const paper = SAMPLE_PAPERS.find((p) => p.fileName.includes(year))
  const head = section.trim().slice(0, 2)
  const sec = paper?.sections.find((s) => s.title.slice(0, 2) === head)
  return sec?.questions[no - 1]
}

const plain = (s: string) => s.replace(/\$/g, '').trim()

/** 示例题的答案 → 题目的 answer 字段（见文件头） */
export function answerFor(sq: SampleQuestion, response: ResponseType): Answer {
  const content = sq.answer.trim()
  if (response === 'choice_single' || response === 'choice_multi' || response === 'true_false') {
    const keys = [...plain(content).toUpperCase()].filter((c) => /[A-H]/.test(c))
    return { content, spec: { type: 'choice', keys }, source: 'teacher', confidence: 1 }
  }
  if (response === 'blank') return { content, spec: { type: 'text', value: content }, source: 'teacher', confidence: 1 }
  let spec: AnswerSpec | undefined
  const last = content.slice(content.lastIndexOf('=') + 1)
  if (/\\begin\{[pb]matrix\}/.test(last)) {
    try {
      spec = { type: 'matrix', rows: math.toRationalMatrix(math.parseMatrixInput(last)) }
    } catch {
      spec = undefined
    }
  } else if (content.includes('=') && !/[（(]/.test(last)) {
    try {
      spec = { type: 'scalar', value: math.qs(math.parseScalarInput(plain(last))) }
    } catch {
      spec = undefined
    }
  }
  return { content, ...(spec ? { spec } : {}), source: 'code_verified', confidence: 1 }
}

/** 第 1 课回放里那句前后矛盾的话（先说「算对了」，后说写错了）：改成先说方法对、再指出符号错 */
const REPLAY_FIXES: [string, string][] = [
  ['算对了，$1\\times5-2\\times3=5-6=-1$。你最后写的是 1，符号漏了：$5-6$ 是 $-1$，不是 $1$。',
    '方法对了，最后一步符号错了：$1\\times5-2\\times3=5-6=-1$，不是 $1$。'],
]

/** 改写示例包：题目带上答案、manifest 写上分析依据、回放改掉前后矛盾的那句。其余文件原样保留 */
export async function patchSamplePack(bytes: Uint8Array): Promise<{ bytes: Uint8Array; answered: number; total: number }> {
  const src = await JSZip.loadAsync(bytes)
  const papers = new Map<string, { year?: string }>()
  for (const line of (await src.file('papers.jsonl')!.async('string')).split('\n').filter(Boolean)) {
    const p = JSON.parse(line) as { id: string; year?: string }
    papers.set(p.id, p)
  }
  let answered = 0
  let total = 0
  const zip = new JSZip()
  for (const name of Object.keys(src.files).sort()) {
    let text = await src.file(name)!.async('string')
    if (name === 'questions.jsonl') {
      text = text.split('\n').filter(Boolean).map((line) => {
        const q = JSON.parse(line) as { paperId: string; section: string; no: number; response: ResponseType; answer?: Answer }
        total++
        const sq = sampleQuestion(papers.get(q.paperId)?.year, q.section, q.no)
        if (!sq) return line
        answered++
        return JSON.stringify({ ...q, answer: answerFor(sq, q.response) })
      }).join('\n') + '\n'
    } else if (name === 'manifest.json') {
      const m = JSON.parse(text)
      m.basis = 'papers'
      text = JSON.stringify(m, null, 2)
    } else if (name === SAMPLE_REPLAY_FILE) {
      for (const [from, to] of REPLAY_FIXES) text = text.split(JSON.stringify(from).slice(1, -1)).join(JSON.stringify(to).slice(1, -1))
    }
    zip.file(name, text)
  }
  const out = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } })
  return { bytes: out, answered, total }
}

if (import.meta.main) {
  const r = await patchSamplePack(new Uint8Array(readFileSync(SAMPLE_PACK)))
  if (r.answered !== r.total) throw new Error(`有 ${r.total - r.answered} 道题对不回示例卷，没写`)
  writeFileSync(SAMPLE_PACK, r.bytes)
  console.log(`示例包：${r.answered}/${r.total} 道题带上答案，${(r.bytes.byteLength / 1024).toFixed(1)} KB`)
}
