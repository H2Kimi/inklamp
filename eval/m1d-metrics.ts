/** 识别与归并的金标准对照。只输出汇总数字，逐题计算留在进程内。 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { extract, ingest, vision } from '@exam/core'
import type { Paper } from '@exam/core'
import { ROOT_DIR } from '../server/src/config.ts'
import { loadAssignment, loadPapers } from '../server/src/repo.ts'
import { fixtureRoot } from './m1d-images.ts'
import { comparePartitions, greedyMatch, mean } from './metrics.ts'

interface GoldQuestion { no: number; stem: string; score: number; options?: string[] }
interface GoldPaper { id: string; total: number; sections: { head: string; kind: string; questions: GoldQuestion[] }[] }
interface Transcript {
  paper: number
  page: number
  pass: vision.VisionPass
  variant: string
  width: number
  height: number
  result: { data: vision.VisionTranscript; costYuan: number; cached: boolean }
  ms: number
}
interface Located { stem: string; pages: Set<number> }
interface Accuracy {
  charCorrect: number
  charCount: number
  charRate: number
  cellsCorrect: number
  cells: number
  formulasCorrect: number
  formulas: number
}

const sectionNumbers = '一二三四五六七八九十'
const sectionNo = (s: string) => sectionNumbers.indexOf(s.trim()[0] ?? '〇') + 1
const keyOf = (section: number, q: number) => `${section}:${q}`

/** 按卷面题号切分，保留跨页续文。选择题的选项不计入题干准确率。 */
function locate(texts: { page: number; text: string }[], paper: GoldPaper): Map<string, Located> {
  const picked = new Map<string, { lines: string[]; pages: Set<number> }>()
  let section = 0
  let current: string | undefined
  let options = false
  const append = (line: string, page: number) => {
    if (!current || !line) return
    picked.get(current)!.lines.push(line)
    picked.get(current)!.pages.add(page)
  }
  const begin = (no: number, page: number) => {
    const key = keyOf(section, no)
    if (picked.has(key)) return false
    current = key
    options = false
    picked.set(key, { lines: [], pages: new Set([page]) })
    return true
  }
  for (const { page, text } of texts) {
    for (const raw of text.split('\n')) {
      const line = raw.replace(/^\s*#{1,6}\s*/, '').replace(/\*\*/g, '').trim().normalize('NFKC')
      if (!line || /^[-—_\s]{2,}$/.test(line) || /^\|/.test(line)
        || /^第\s*\d+\s*页|^共\s*\d+\s*页|^得分|^阅卷人|^专业班级|^考试试卷/.test(line)) continue
      if (/^[一二三四五六七八九十][、.]/.test(line)) {
        section = sectionNo(line)
        current = undefined
        options = false
        continue
      }
      const target = paper.sections[section - 1]
      if (!target) continue
      const number = /^(\d{1,2})[.、]\s*(?!\d)/.exec(line)
      if (number && target.questions.some((q) => q.no === Number(number[1])) && begin(Number(number[1]), page)) {
        append(line.slice(number[0].length), page)
        continue
      }
      if (target.kind === 'choice') {
        const optAt = /(?:^|\s)(?:\(\s*[A-H]\s*\)|[A-H][.、:])/.exec(line)?.index
        if (optAt !== undefined) {
          if (!options && optAt > 0) append(line.slice(0, optAt), page)
          options = true
          continue
        }
      }
      if (!current && target.questions.length === 1 && !/^[(_-]/.test(line)) begin(target.questions[0].no, page)
      if (!options) append(line, page)
    }
  }
  return new Map([...picked].map(([key, value]) => [key, {
    stem: value.lines.join('\n').replace(/^\s*\((?:本题)?\s*\d+\s*分\)\s*/, '').trim(), pages: value.pages,
  }]))
}

function formulasIn(text: string): string[] {
  try { return vision.splitVisionText(text).flatMap((p) => p.formula === undefined ? [] : [p.formula]) } catch { return [] }
}

function normalized(text: string): string[] {
  let value = text
  try {
    value = vision.splitVisionText(text).map((p) => p.formula === undefined ? text.slice(p.start, p.end) : vision.formulaTokens(p.formula).join('')).join('')
  } catch {
    /* 有原始公式定界符丢失时，按原有字符评分。 */
  }
  return Array.from(extract.normalizeStem(value.replace(/\*\*/g, '').replaceAll('−', '-')))
}

function editDistance(a: string[], b: string[]): number {
  let previous = Uint32Array.from({ length: b.length + 1 }, (_, i) => i)
  let current = new Uint32Array(b.length + 1)
  for (const [i, value] of a.entries()) {
    current[0] = i + 1
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + +(value !== b[j - 1]))
    const spare = previous
    previous = current
    current = spare
  }
  return previous[b.length]
}

const greek = /^\\(?:alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega)$/
const environment = /\\(begin|end)\s*\{([a-zA-Z*]+)\}/g
const font = /\\(?:text|mathrm|textrm|mathbf|mathit|boldsymbol|bm)\s*\{([^{}]*)\}/g
const canonical = (latex: string) => vision.formulaTokens(latex).join(' ')

/** 比对显式结构记号，变量、希腊字母和纯数用占位；矩阵值另逐格计数。 */
function formulaShape(latex: string): string {
  const env: string[] = []
  const prepared = latex.replace(font, '$1').replace(environment, (_, edge: string, name: string) => {
    env.push(edge + ':' + name)
    return '#'
  })
  let i = 0
  const tokens = vision.formulaTokens(prepared)
  return tokens.map((token, j) => {
    if (token === '#') return env[i++]
    if (/^[a-zA-Z\d]$/.test(token)) return /^\d$/.test(token) && /^\d$/.test(tokens[j - 1] ?? '') ? '' : '值'
    return greek.test(token) ? '值' : token
  }).filter(Boolean).join(' ')
}

function score(gold: string, pred: string): Accuracy {
  const expected = normalized(gold)
  const actual = normalized(pred)
  const charCorrect = Math.max(0, expected.length - editDistance(expected, actual))
  const gs = formulasIn(gold)
  const ps = formulasIn(pred)
  let cellsCorrect = 0
  let cells = 0
  const gm = gs.flatMap(vision.visionMatrices)
  const pm = ps.flatMap(vision.visionMatrices)
  gm.forEach((matrix, m) => {
    matrix.rows.forEach((row, r) => row.forEach((cell, c) => {
      const value = pm[m]?.rows[r]?.[c]
      cells++
      if (value !== undefined && canonical(cell) === canonical(value)) cellsCorrect++
    }))
  })
  const shapes = new Uint16Array(ps.length + 1)
  const predictedShapes = ps.map(formulaShape)
  for (const expectedShape of gs.map(formulaShape)) {
    let diagonal = 0
    for (const [i, shape] of predictedShapes.entries()) {
      const top = shapes[i + 1]
      shapes[i + 1] = expectedShape === shape ? diagonal + 1 : Math.max(shapes[i], top)
      diagonal = top
    }
  }
  return {
    charCorrect, charCount: expected.length, charRate: expected.length ? charCorrect / expected.length : +!actual.length,
    cellsCorrect, cells, formulasCorrect: shapes[ps.length], formulas: gs.length,
  }
}

const gold = (JSON.parse(readFileSync(join(fixtureRoot, 'papers.json'), 'utf8')) as { papers: GoldPaper[] }).papers
const goldPoints = (JSON.parse(readFileSync(join(fixtureRoot, 'gold-points.json'), 'utf8')) as {
  gold: Record<string, Record<string, Record<string, string>>>
}).gold

function questionsOf(paper: GoldPaper) {
  return paper.sections.flatMap((s, i) => s.questions.map((q, j) => ({ ...q, key: keyOf(i + 1, q.no), point: goldPoints[paper.id][s.head][String(j)] })))
}

function summarize(rows: Accuracy[]) {
  const total = (field: keyof Accuracy) => rows.reduce((sum, row) => sum + row[field], 0)
  return {
    questions: rows.length, charMacro: mean(rows.map((q) => q.charRate)),
    charMicro: [total('charCorrect'), total('charCount')], cells: [total('cellsCorrect'), total('cells')],
    formulas: [total('formulasCorrect'), total('formulas')],
  }
}

function pipeline(
  papers: Paper[], assignment: Record<string, string>, pointCount: number,
  goldIndex: (p: Paper, i: number) => number,
) {
  const predicted: string[] = []
  const expected: string[] = []
  const rows: Accuracy[] = []
  let scores = 0
  let matched = 0
  let assigned = 0
  const volumes = papers.map((p, i) => {
    const reference = gold[goldIndex(p, i)]
    assert.ok(reference)
    const qs = questionsOf(reference)
    const map = new Map(p.questions.map((q) => [keyOf(sectionNo(q.section), q.no), q]))
    // 题号一致时按卷面排版对齐，缺少题号时用题干二元组并排除已匹配项。
    const numbered = qs.map((q) => map.get(q.key))
    const known = new Set(numbered.filter(Boolean))
    const remaining = p.questions.filter((q) => !known.has(q))
    const fallback = greedyMatch(qs.filter((_, j) => !numbered[j]).map((q) => q.stem), remaining.map((q) => q.stem))
    let miss = 0
    for (const [j, q] of qs.entries()) {
      const pred = numbered[j] ?? remaining[fallback.match[miss++]]
      rows.push(score(q.stem, pred?.stem ?? ''))
      if (!pred) continue
      matched++
      if (pred.score === q.score) scores++
      if (assignment[pred.id]) {
        assigned++
        predicted.push(assignment[pred.id])
        assert.ok(q.point)
        expected.push(q.point)
      }
    }
    return { questions: p.questions.length, expectedQuestions: qs.length, score: p.scoreCheck.actual, expectedScore: reference.total }
  })
  return { volumes, matched, scores, assigned, points: pointCount, ...comparePartitions(predicted, expected), accuracy: summarize(rows) }
}

function latencies(calls: { ms: number; costYuan: number }[]) {
  const ordered = calls.map((r) => r.ms).sort((a, b) => a - b)
  const percentile = (p: number) => ordered[Math.max(0, Math.ceil(p * ordered.length) - 1)]
  return { pages: ordered.length, perPageYuan: mean(calls.map((r) => r.costYuan)), perPageMs: mean(ordered), p50Ms: percentile(0.5), p95Ms: percentile(0.95) }
}

const dataDir = resolve(process.env.DATA_DIR ?? '')
if (!dataDir.startsWith(join(ROOT_DIR, '.data', 'm1d-'))) throw new Error('DATA_DIR 要指向本轮的评测目录')
const detail = join(dataDir, 'transcripts')
const transcripts = readdirSync(detail).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(join(detail, n), 'utf8')) as Transcript)
const aggregate: Record<string, unknown> = {}

function pageItems(runs: Transcript[], paper: number) {
  return runs.filter((r) => r.paper === paper).sort((a, b) => a.page - b.page)
    .map((r) => ({ page: r.page, text: r.result.data.text }))
}

for (const variant of ['clean', 'phone-a', 'browser-scan']) {
  const sample = transcripts.filter((r) => r.variant === variant && r.pass === 1)
  const rows: Accuracy[] = []
  let located = 0
  for (const [i, paper] of gold.entries()) {
    const pages = pageItems(sample, i + 1)
    if (pages.length !== 3) continue
    const picked = locate(pages, paper)
    for (const q of questionsOf(paper)) {
      const item = picked.get(q.key)
      if (item?.stem) located++
      rows.push(score(q.stem, item?.stem ?? ''))
    }
  }
  aggregate[variant] = { located, ...summarize(rows), ...latencies(sample.map((r) => ({ costYuan: r.result.costYuan, ms: r.ms }))) }
}

const firstRuns = transcripts.filter((r) => r.pass === 1)
const pairs = transcripts.filter((r) => r.pass === 2).flatMap((second) => {
  const first = firstRuns.find((r) => r.paper === second.paper && r.page === second.page && r.variant === second.variant)
  return first ? [{ first, second }] : []
})
const firstScores: Accuracy[] = []
const secondScores: Accuracy[] = []
const oracle: Accuracy[] = []
const kinds: Record<string, number> = {}
for (const { first, second } of pairs) {
  for (const { kind } of vision.compareVisionText(first.result.data.text, second.result.data.text)) kinds[kind] = (kinds[kind] ?? 0) + 1
}
for (const [i, paper] of gold.entries()) {
  // 补齐相邻页用于辨认题号。只对所有题干页均实测双识别的题计分。
  const fallback = firstRuns.filter((r) => r.variant === 'phone-a' && r.paper === i + 1)
  const both = pairs.filter((p) => p.first.paper === i + 1)
  if (!both.length) continue
  const indexes = new Set(both.map(({ first }) => first.page))
  const first = locate(pageItems(fallback.map((r) => both.find((p) => p.first.page === r.page)?.first ?? r), i + 1), paper)
  const second = locate(pageItems(fallback.map((r) => both.find((p) => p.second.page === r.page)?.second ?? r), i + 1), paper)
  for (const q of questionsOf(paper)) {
    const a = first.get(q.key)
    const b = second.get(q.key)
    const pages = new Set([...(a?.pages ?? []), ...(b?.pages ?? [])])
    if (!pages.size || [...pages].some((p) => !indexes.has(p))) continue
    const x = score(q.stem, a?.stem ?? '')
    const y = score(q.stem, b?.stem ?? '')
    firstScores.push(x)
    secondScores.push(y)
    oracle.push({
      ...x, charCorrect: Math.max(x.charCorrect, y.charCorrect), charRate: Math.max(x.charRate, y.charRate),
      cellsCorrect: Math.max(x.cellsCorrect, y.cellsCorrect), formulasCorrect: Math.max(x.formulasCorrect, y.formulasCorrect),
    })
  }
}
aggregate.paired = {
  pages: pairs.length, diffs: kinds, first: summarize(firstScores), second: summarize(secondScores), oracle: summarize(oracle),
  singleCost: latencies(pairs.map(({ first }) => ({ ms: first.ms, costYuan: first.result.costYuan }))),
  doubleCost: latencies(pairs.map(({ first, second }) => ({ ms: first.ms + second.ms, costYuan: first.result.costYuan + second.result.costYuan }))),
}

const pdfDir = join(fixtureRoot, 'pdf')
const native = await Promise.all(readdirSync(pdfDir).filter((n) => n.endsWith('.pdf')).sort().map(async (file) => {
  const doc = await ingest.parseFile(readFileSync(join(pdfDir, file)), file)
  return doc.pages
}))
aggregate.mathHeavy = [native.flat().filter((p) => p.mathHeavy).length, native.flat().length]
for (const mode of ['vision', 'pdf', 'docx']) {
  const path = join(dataDir, `pipeline-${mode}.json`)
  if (!existsSync(path)) continue
  const r = JSON.parse(readFileSync(path, 'utf8')) as { papers: Paper[]; assignment: Record<string, string>; points: unknown[]; costYuan: number; ms: number }
  aggregate[`pipeline-${mode}`] = { ...pipeline(r.papers, r.assignment, r.points.length, (_, i) => i), costYuan: r.costYuan, ms: r.ms }
}

const browserArg = process.argv[2]
if (browserArg) {
  const dir = resolve(browserArg)
  assert.ok(dir.startsWith(join(ROOT_DIR, '.data', 'm1d-')))
  const { courseId, phoneId, scanId } = JSON.parse(readFileSync(join(dir, 'browser-course.json'), 'utf8'))
  const db = new DatabaseSync(join(dir, 'app.db'), { readOnly: true })
  try {
    const points = db.prepare('SELECT count(*) AS n FROM points WHERE course_id = ?').get(courseId)
    const papers = loadPapers(db, courseId)
    aggregate.browser = pipeline(papers, loadAssignment(db, courseId), Number(points?.n), (p) => p.sourceId === phoneId ? 0 : p.sourceId === scanId ? 1 : -1)
  } finally {
    db.close()
  }
}
console.log(JSON.stringify(aggregate, null, 2))
