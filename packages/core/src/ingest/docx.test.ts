/**
 * 金标准测试：fixtures/private/linear-algebra/docx 下 3 套卷（由 papers.json 人工转录生成）。
 * 统计公式还原率（规范化后比较）、题目文字完整性、卷头信息。fixtures 不在仓库里时跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseFile, normalizeLatex, listFormulas, extractFormulas } from './index.ts'
import type { SourceDoc } from '../types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const FIX = join(ROOT, 'fixtures/private/linear-algebra')
const HAS_FIX = existsSync(join(FIX, 'papers.json'))
const skip = HAS_FIX ? false : '没有私有 fixtures'

interface GoldQuestion {
  no: number
  stem: string
  options?: string[]
  score: number
}
interface GoldPaper {
  id: string
  file: string
  school: string
  term: string
  title: string
  paperCode: string
  form: string | null
  minutes: number | null
  total: number
  sections: { head: string; note: string; kind: string; questions: GoldQuestion[] }[]
}

function loadGold(): GoldPaper[] {
  return (JSON.parse(readFileSync(join(FIX, 'papers.json'), 'utf8')) as { papers: GoldPaper[] }).papers
}

/** 金标准里按出现顺序的公式：题干，再选项 */
function goldFormulas(p: GoldPaper): string[] {
  const out: string[] = []
  for (const s of p.sections)
    for (const q of s.questions) {
      out.push(...extractFormulas(q.stem))
      for (const o of q.options ?? []) out.push(...extractFormulas(o))
    }
  return out
}

/** 文字骨架：公式换成 §，去掉填空/括号占位和空白，用来比较题目文字 */
function skeleton(s: string): string {
  let t = s
  for (const f of extractFormulas(s)) t = t.replace(`$${f}$`, '§')
  return t
    .replace(/\$\$[\s\S]*?\$\$/g, '§')
    .replace(/\{blank\}|\{paren\}/g, '')
    .replace(/_{2,}/g, '')
    .replace(/（\s*）/g, '')
    .replace(/[\s　]/g, '')
}

const parsed = new Map<string, { doc: SourceDoc; ms: number }>()

async function parseGold(p: GoldPaper) {
  const hit = parsed.get(p.id)
  if (hit) return hit
  const buf = readFileSync(join(FIX, 'docx', p.file))
  const t0 = performance.now()
  const doc = await parseFile(buf, p.file, { role: 'past_paper' })
  const ms = performance.now() - t0
  const v = { doc, ms }
  parsed.set(p.id, v)
  return v
}

test('docx 金标准：公式还原率 ≥ 90%', { skip }, async (t) => {
  let total = 0
  let ok = 0
  let inOrder = 0
  const lines: string[] = []
  for (const p of loadGold()) {
    const { doc, ms } = await parseGold(p)
    assert.equal(doc.kind, 'docx')
    const got = listFormulas(doc.blocks).map(normalizeLatex)
    const want = goldFormulas(p).map(normalizeLatex)
    // 多重集合匹配：每个金标准公式在解析结果里找一个相同的
    const pool = new Map<string, number>()
    for (const g of got) pool.set(g, (pool.get(g) ?? 0) + 1)
    let paperOk = 0
    const misses: string[] = []
    for (const w of want) {
      const n = pool.get(w) ?? 0
      if (n > 0) {
        pool.set(w, n - 1)
        paperOk++
      } else misses.push(w)
    }
    const order = want.filter((w, i) => got[i] === w).length
    total += want.length
    ok += paperOk
    inOrder += order
    lines.push(`${p.id}: 金标准 ${want.length} 个，解析出 ${got.length} 个，匹配 ${paperOk}，按位置一致 ${order}，耗时 ${ms.toFixed(0)}ms`)
    for (const m of misses.slice(0, 5)) lines.push(`  未匹配：${m}`)
    assert.ok(paperOk / want.length >= 0.85, `${p.id} 还原率过低：${paperOk}/${want.length}`)
  }
  for (const l of lines) t.diagnostic(l)
  t.diagnostic(`合计：${ok}/${total} = ${((ok / total) * 100).toFixed(1)}%（按位置一致 ${inOrder}/${total}）`)
  assert.ok(ok / total >= 0.9, `公式还原率 ${ok}/${total}`)
})

test('docx 金标准：大题标题、题干和选项文字完整出现', { skip }, async (t) => {
  for (const p of loadGold()) {
    const { doc } = await parseGold(p)
    const all = doc.blocks.map((b) => skeleton(b.text)).join('')
    const headings = doc.blocks.filter((b) => b.kind === 'heading').map((b) => b.text)
    const missing: string[] = []
    for (const s of p.sections) {
      assert.ok(
        headings.some((h) => h.includes(s.head) && h.includes(s.note)),
        `${p.id} 缺大题标题：${s.head}${s.note}`,
      )
      for (const q of s.questions) {
        for (const line of q.stem.split('\n')) {
          const sk = skeleton(line)
          if (sk && !all.includes(sk)) missing.push(`${s.head} ${q.no}：${sk}`)
        }
        for (const o of q.options ?? []) {
          const sk = skeleton(o)
          if (sk && !all.includes(sk)) missing.push(`${s.head} ${q.no} 选项：${sk}`)
        }
      }
    }
    for (const m of missing) t.diagnostic(`${p.id} 缺：${m}`)
    assert.deepEqual(missing, [], `${p.id} 有题目文字没出现`)
    // 题号保留（只有一道题的大题原卷不写题号）
    const qCount = p.sections.reduce((n, s) => n + (s.questions.length > 1 ? s.questions.length : 0), 0)
    const numbered = doc.blocks.filter((b) => /^\d+．/.test(b.text)).length
    assert.equal(numbered, qCount, `${p.id} 题号段落数`)
  }
})

test('docx 金标准：卷头信息（readExamHeader）', { skip }, async () => {
  for (const p of loadGold()) {
    const { doc } = await parseGold(p)
    const h = doc.header ?? {}
    assert.equal(h.school, p.school.replace(/考试试卷$/, ''))
    const years = /(\d{4})～(\d{4})/.exec(p.term) as RegExpExecArray
    assert.equal(h.term, `${years[1]}-${years[2]}学年第一学期`)
    assert.equal(h.title, p.title)
    assert.equal(h.paperCode, p.paperCode)
    assert.equal(h.form, p.form ?? undefined)
    assert.equal(h.minutes, p.minutes ?? undefined)
    assert.equal(h.totalScore, p.total)
  }
})

test('docx 金标准：块结构与页面', { skip }, async () => {
  for (const p of loadGold()) {
    const { doc } = await parseGold(p)
    assert.equal(doc.id.length, 64)
    assert.equal(doc.role, 'past_paper')
    // 生成的 docx 没有分页标记：全部在第 1 页
    assert.equal(doc.pages.length, 1)
    const page = doc.pages[0]
    assert.equal(page.garbled, false)
    assert.equal(page.needsVision, false)
    assert.ok(page.charCount > 500)
    // 块 id 唯一且格式正确
    const ids = new Set(doc.blocks.map((b) => b.id))
    assert.equal(ids.size, doc.blocks.length)
    for (const b of doc.blocks) assert.match(b.id, new RegExp(`^${doc.id}:1:\\d+$`))
    // 卷头的分数表是表格块，填空横线保留
    assert.ok(doc.blocks.some((b) => b.kind === 'table' && b.text.includes('核查人签名')))
    assert.ok(doc.blocks.some((b) => b.text.includes('______________')))
    assert.deepEqual(doc.warnings, [])
  }
})
