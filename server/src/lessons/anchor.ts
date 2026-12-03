/** 开场和结课共用同一份原卷快照。只能从本课实际上传的往年卷取题。 */
import { math, mock, type AnswerSpec, type Paper, type Question, type ResponseType } from '@exam/core'
import { givenAnswer, type EffectiveView } from '../analysis.ts'
import { type Db } from '../db.ts'
import { listSources } from '../repo.ts'
import { revealsIndex, revealsKey, revealsShortTerm, stemStatesAnswer } from './leaks.ts'

export interface OpeningQuestion { stem: string; source: string }
export interface LessonAnchor extends OpeningQuestion {
  questionId: string
  pointId: string
  answer: AnswerSpec
  reference: string
  family?: math.VariantFamilyId
  byReference?: true
  facts: math.StepFact[]
  rubric?: { response: ResponseType; score: number; items: mock.RubricItem[]; required: number[] }
}

export function openingQuestion({ stem, source }: LessonAnchor): OpeningQuestion { return { stem, source } }

export function uploadedPapers(db: Db, courseId: string, view: EffectiveView) {
  if (!view.examPapers.length) return []
  const uploads = new Set(listSources(db, courseId).filter(s => s.role === 'past_paper').map(s => s.id))
  return view.examPapers.filter(p => uploads.has(p.sourceId) && !p.sourceRole && p.kind !== 'mock')
}

function paperSource(p: Paper, q: Question) {
  // 只取卷面上的年份、卷别和题号。文件名、学校名不进入出处。
  const year = p.year?.match(/(?:19|20)\d{2}(?:\s*[-–—至/]\s*(?:19|20)?\d{2})?/)?.[0]
  const kind = ({ final: '期末卷', makeup: '补考卷', midterm: '期中卷', unknown: '往年卷', mock: '模拟卷' })[p.kind]
  const code = p.code?.match(/^(?:\d{1,2}[-－])?([A-D])(?:卷)?$/i)?.[1].toUpperCase()
  const repeatedNo = p.questions.some(other => other.section !== q.section && other.no === q.no)
  const section = repeatedNo && q.section.match(/^\s*([一二三四五六七八九十]+)[、．.]/)?.[1]
  const number = (section ? '第' + section + '大题 ' : '') + '第 ' + q.no + ' 题'
  return [year, kind + (code ? ' ' + code : ''), number].filter(Boolean).join(' ') + (q.score > 0 ? ' · ' + q.score + ' 分' : '')
}

const choiceResponse = (q: Question) => ['choice_single', 'choice_multi', 'true_false'].includes(q.response)

function trustedKey(q: Question): AnswerSpec | undefined {
  const content = givenAnswer(q)
  if (!content) return
  const conclusion = /(?:^|\n)(?:最终答案|参考答案|答案)\s*[:：]\s*([^\n]+)$/.exec(content)
  const single = (conclusion?.[1] ?? content).trim().replace(/^\$([\s\S]+)\$$/, '$1').replace(/[。.．]$/, '').trim()
  const spec = q.answer?.spec
  if (choiceResponse(q)) {
    const letters = /^[A-Z](?:[、,，\s]*[A-Z])*$/i.test(single)
    const keys = spec?.type === 'choice' ? spec.keys : letters ? single.toUpperCase().match(/[A-Z]/g) : [single]
    if (!keys?.length) return
    if (spec?.type === 'choice' && (letters || /^(对|错|正确|错误)$/.test(single)) && !math.verifyAnswer(spec, single).ok) return
    if (q.response === 'true_false' && keys.length === 1 && /^(?:正确|错误|对|错|√|×|T|F)$/i.test(keys[0])) return { type: 'choice', keys }
    if (q.response !== 'choice_multi' && keys.length !== 1 || !keys.every(k => /^[A-Z]$/.test(k) && !!q.options?.[k.charCodeAt(0) - 65])) return
    return { type: 'choice', keys }
  }
  if (spec && spec.type !== 'choice') {
    // 自由论述没有唯一短答案，逐字相等不能据以判错。
    if (spec.type === 'text') return q.response === 'blank' && spec.value.trim() && spec.value.length <= 80 ? spec : undefined
    if (spec.type === 'scalar') {
      const expected = math.tryParseRational(spec.value), printed = math.tryParseRational(single)
      return expected && (!printed || math.qEq(expected, printed)) ? spec : undefined
    }
    const rows = spec.type === 'matrix' ? spec.rows : spec.vectors
    return rows[0]?.length && rows.every(r => r.length === rows[0].length && r.every(n => math.tryParseRational(n))) ? spec : undefined
  }
  if (!['blank', 'math_steps', 'short_text'].includes(q.response)) return
  // 只取能独立核对的最终值。拒绝从解答中随手拿最后一个数字。
  const result = single.replace(/^[a-zA-Z]\s*=\s*/, '')
  if (/^\\begin\{[pb]?matrix\}[\s\S]+\\end\{[pb]?matrix\}$/.test(result)) {
    try { return { type: 'matrix', rows: math.parseMatrixInput(result).map(row => row.map(math.qs)) } } catch { return }
  }
  try { return { type: 'scalar', value: math.qs(math.q(result)) } } catch { /* 术语填空保留短答案。 */ }
  if (q.response === 'blank' && /^[\p{Script=Han}a-zA-Z]{1,20}$/u.test(single)) return { type: 'text', value: single }
}

function trustedRubric(q: Question): LessonAnchor['rubric'] {
  const reference = givenAnswer(q), points = q.grading.points
  if (!reference || /^(?:略|见(?:课本|教材|附件)|答案略|自行作答)[。.]?$/.test(reference) || reference.length > 1450 || q.stem.length > 1450 || !(q.score > 0) ||
    !['short_text', 'math_steps', 'proof', 'essay'].includes(q.response) || !points?.length || points.length > 8 ||
    points.some(p => !p.text.trim() || p.text.length > 150 || !Number.isFinite(p.weight) || p.weight <= 0)) return
  const items = mock.scaleRubric(points.map(p => ({ text: p.text, score: p.weight })), q.score)
  if (items.some(p => p.score <= 0)) return
  return { response: q.response, score: q.score, items, required: points.flatMap((p, i) => p.required ? [i] : []) }
}

/** 解题内核能读出条件，还须确认卷面问的就是它算的那个量。 */
export function computedOriginal(stem: string) {
  const ex = math.stemSteps(stem)
  if (!ex) return
  const question = stem.replace(/[\s$]/g, '').replace(/[。．.？！?！]+$/, '')
  if (ex.family === 'matrix_equation' && !/(?:求(?:出|解)?(?:矩阵)?X|解(?:此|该)?(?:矩阵)?方程)$/.test(question)) return
  if (ex.family === 'cofactor_combination' && !/(?:求|计算)(?:出)?[+-]?\d*A_\{?\d\}?\{?\d\}?(?:[+-]\d*A_\{?\d\}?\{?\d\}?)*(?:的值)?$/.test(question)) return
  if (ex.family === 'max_independent_set' && !(question.includes('极大无关组') && /表示(?:其余|其他|其它)向量$/.test(question))) return
  return ex
}

export function selectAnchor(papers: Paper[], view: EffectiveView, pointIds: string[], previousId?: string): LessonAnchor | undefined {
  const wanted = new Set(pointIds)
  const freq = new Map(view.points.filter(p => p.tier !== 'none').map(p => [p.id, p.stats.papersHit]))
  const ranked = papers.filter(p => !p.sourceRole && p.kind !== 'mock').flatMap(p => p.questions.map(q => ({ p, q, point: view.assignment[q.id] })))
    .filter(({ q, point }) => wanted.has(point) && freq.has(point) && !q.unreviewed && q.stimulus !== 'figure' && q.stimulus !== 'audio' && q.stem.trim() && !q.parts?.length &&
      !/\[公式\]|!\[|(?:参考答案|参考解答|答案解析)\s*[:：]/.test(q.stem) && !stemStatesAnswer(q.stem))
    .sort((a, b) => Number(b.q.id === previousId) - Number(a.q.id === previousId) ||
      freq.get(b.point)! - freq.get(a.point)! || b.q.score - a.q.score ||
      (b.p.year ?? '').localeCompare(a.p.year ?? '', 'zh', { numeric: true }) || a.q.no - b.q.no || a.q.id.localeCompare(b.q.id))
  let referenceCandidate: LessonAnchor | undefined
  for (const { q, p, point } of ranked) {
    const ex = (q.response === 'math_steps' || q.response === 'blank') && computedOriginal(q.stem)
    const key = trustedKey(q)
    if (ex && key && !answerKeys(ex.answer).some(s => math.verifyAnswer(key, s).ok)) continue
    const rubric = !ex && !key ? trustedRubric(q) : undefined
    const answer = ex ? ex.answer : key ?? (rubric ? { type: 'text' as const, value: givenAnswer(q)! } : undefined)
    if (!answer) continue
    const family = ex ? ex.family : !rubric && math.variantFamily(q.familyId ?? '')?.family
    const options = q.options?.map((o, i) => String.fromCharCode(65 + i) + '. ' + o) ?? []
    if (options.some(o => stemStatesAnswer(o) || /\[公式\]|!\[/.test(o))) continue
    // 选项文字和参考解中明确算出的等式也不能在课中提前公布。
    const facts = ex ? ex.facts : referenceFacts(q, answer)
    const candidate = { questionId: q.id, pointId: point, stem: [q.stem, ...options].join('\n\n'), source: paperSource(p, q),
      answer, reference: ex ? ex.answerContent : givenAnswer(q)!, facts, ...(!ex ? { byReference: true as const } : {}),
      ...(family ? { family } : {}), ...(rubric ? { rubric } : {}) }
    if (ex || q.id === previousId) return candidate
    referenceCandidate ??= candidate
  }
  return referenceCandidate
}

function referenceFacts(q: Question, answer: AnswerSpec): math.StepFact[] {
  const facts = answer.type === 'choice' ? answer.keys.flatMap(k => {
    const value = q.options?.[k.charCodeAt(0) - 65]
    return value ? [{ name: '选项', value }] : []
  }) : []
  for (const point of q.grading.points ?? []) {
    for (const value of [point.text, ...(point.keywords ?? [])]) if (value.trim()) facts.push({ name: '评分要点', value: value.trim() })
  }
  for (const m of (givenAnswer(q) ?? '').matchAll(/([^\s=$，。]{1,30})\s*=\s*(\\(?:d|t)?frac\{-?\d+\}\{\d+\}|[-−]?\d+(?:\.\d+|\/\d+)?)(?=\s*[$，。；,;\n]|$)/g)) {
    facts.push({ name: m[1], value: m[2] })
  }
  return facts
}

function normalized(text: string): string {
  return text.normalize('NFKC').replace(/[−－]/g, '-').replace(/\\(?:d|t)?frac\s*\{(-?\d+)\}\s*\{(\d+)\}/g, '$1/$2')
    .replace(/\\(?:left|right|displaystyle)|\$|\s/g, '').replace(/\\alpha|α/g, 'α')
    .replace(/\\begin\{[pbv]?matrix\}([\s\S]*?)\\end\{[pbv]?matrix\}/g,
      (_, rows: string) => '[' + rows.replace(/\\\\/g, ';').replace(/&/g, ',') + ']')
    .replace(/\[\[([-+\d./,\]\[]+)\]\]/g, (_, rows: string) => '[' + rows.replace(/\],\[/g, ';') + ']')
    .replace(/_\{(\d+)\}/g, '_$1').replace(/([αAa])_(\d+)/g, '$1$2').replace(/、/g, ',')
}

function matrices(text: string) {
  return normalized(text).match(/\[[-+\d.,/;]+\]/g) ?? []
}

/** 一个完整的原卷矩阵或整道原文已经足以识别原题；只谈通用解法仍可正常讲课。 */
function repeatedCondition(stem: string, text: string) {
  const body = normalized(text)
  const original = stem.split('\n\nA. ')[0]
  const question = normalized(original)
  const matrix = matrices(original).find(m => body.includes(m))
  if (matrix) return matrix
  if (question && body.includes(question)) return original
  // 即使没抄整个矩阵，只拿原卷指定的方程或余子式组合演算也已用掉原题。
  return [...original.matchAll(/\$([^$\n]+)\$/g)].find(([, formula]) => {
    const value = normalized(formula)
    return value.length >= 6 && /\d/.test(value) && /[=+*/-]/.test(value) && body.includes(value)
  })?.[1]
}

export function answerKeys(answer: AnswerSpec): string[] {
  switch (answer.type) {
    case 'scalar': case 'text': return [answer.value]
    case 'choice': return [answer.keys.join('')]
    case 'matrix': return [answer.rows.map(r => r.join(',')).join(';'), math.toLatexMatrix(math.toQMatrix(answer.rows))]
    case 'vector_set': return [answer.vectors.map(v => v.join(',')).join(';')]
    case 'independent_set': return [answer.value ?? math.formatLinearRelations(math.independentSetCore(answer.vectors))]
  }
}

const resultNumber = /(?:[=＝]|答案(?:应?为|就是|是|[:：])?|结果(?:应?为|就是|是|[:：])?|等于|得(?:到|数是)?|算出|为|是|还剩|剩下)(-?\d+(?:[./]\d+)?%?)(?![\d./+*^×÷-])/g
const cnDigits = '零一二三四五六七八九'
function decimalWords(word: string) {
  let n = 0, digit = 0
  for (const c of word.replace('负', '').replace(/两/g, '二')) {
    const unit = ({ 十: 10, 百: 100, 千: 1000 })[c as '十' | '百' | '千']
    if (unit) { n += (digit || 1) * unit; digit = 0 } else digit = cnDigits.indexOf(c)
  }
  return String((word.startsWith('负') ? -1 : 1) * (n + digit))
}

/** 检查即将公开的文字；返回的命中值只用于老师重写，不发给学生。 */
export function anchorLeak(anchor: LessonAnchor, text: string): string | undefined {
  if (!text) return
  const condition = repeatedCondition(anchor.stem, text)
  if (condition) return condition
  const plain = normalized(text).replace(/(?<=[=:是为得余剩])负?[零一二两三四五六七八九十百千]+/g, decimalWords)
  if (anchor.answer.type === 'choice') {
    for (const m of plain.matchAll(/(?:应?选(?:项|择)?|答案(?:是|为|:))([A-Za-z](?:[,和及]?[A-Za-z])*)(?![A-Za-z])/g)) {
      if (math.verifyAnswer(anchor.answer, m[1]).ok) return anchor.answer.keys.join('、')
    }
  }
  const conclusions = [...plain.matchAll(resultNumber)].map(m => m[1])
  // 多位数直接报出来也是泄题，例如「记住 184 就行」。行列编号等短数仍须出现在结论位置。
  const literals: string[] = plain.match(/(?<![\d./])-?\d{2,}(?:[./]\d+)?(?![\d./])/g) ?? []
  const bare = /^(?:[「“])?(-?\d+(?:[./]\d+)?%?)[」”。.!！]?$/.exec(plain)?.[1]
  if (bare) conclusions.push(bare)
  const keys = new Set([...answerKeys(anchor.answer), ...anchor.facts.map(f => f.value)])
  const row = anchor.facts.find(f => f.name === '行号')?.value.match(/^第\s*([1-9])\s*行/)?.[1]
  if (row && new RegExp('(?:替换|换掉|换的?是|应换|要换|沿着?)(?:的?是)?第(?:' + row + '|' + cnDigits[Number(row)] + ')行').test(plain)) return '第 ' + row + ' 行'
  for (const raw of keys) {
    const value = normalized(raw)
    const key = /^负?[零一二两三四五六七八九十百千]+$/.test(value) ? decimalWords(value) : value
    if (!key) continue
    if (/^-?\d+(?:[./]\d+)?$/.test(key)) {
      if (literals.includes(key) || conclusions.some(v => {
        try { return math.qEq(math.q(v.replace('%', '/100')), math.q(key)) } catch { return false }
      }) || revealsKey(plain, key) || revealsIndex(plain, key, anchor.stem)) return raw
    } else if ((key.length >= 4 && plain.includes(key)) || revealsShortTerm(text, key, anchor.stem) || revealsIndex(text, key, anchor.stem) ||
      plain === key || (key.length <= 3 && ['选', '应选', '答案是', '答案为', '答案:', '结果为', '结果是', '正确的选项是'].some(prefix => plain.includes(prefix + key)))) return raw
  }
  return undefined
}

/** 原卷没有 seed。拆步直接取从原卷题干复算的事实。 */
export function anchorSteps(anchor: LessonAnchor): math.TeachingStep[] {
  const steps: math.TeachingStep[] = []
  for (const f of anchor.facts) {
    if (anchor.family === 'cofactor_combination' && /^A_\{\d\d\}$/.test(f.name) && steps.length < 2) {
      steps.push({ stem: '只求这个位置的代数余子式 $' + f.name + '$。', answer: { type: 'scalar', value: math.qs(math.q(f.value)) } })
    } else if (anchor.family === 'matrix_equation' && /^A(?:[-+]\d*E)?$/.test(f.name) || anchor.family === 'max_independent_set' && f.name === '行最简形') {
      steps.push({ stem: '先写出' + (f.name === '行最简形' ? '向量按列排成的矩阵的行最简形' : '移项后的系数矩阵') + '。',
        answer: { type: 'matrix', rows: math.parseMatrixInput(f.value).map(row => row.map(math.qs)) } })
    } else if (anchor.family === 'matrix_equation' && /^\|.*\|$/.test(f.name) || f.name === '秩') {
      steps.push({ stem: f.name === '秩' ? '这个向量组的秩是多少？' : '移项后的系数矩阵的行列式是多少？', answer: { type: 'scalar', value: math.qs(math.q(f.value)) } })
    }
  }
  return steps
}
