/**
 * 校验模型输出（纯函数）。不合格的整体抛错（客户端带着原因让模型重试）；出题时单道不合格的丢掉，
 * 程序核对不过的计算题不收。
 */
import { createHash } from 'node:crypto'
import { mock } from '@exam/core'
import type { AnswerSpec, ResponseType } from '@exam/core'

export interface GenQuestion {
  v: 1
  /** gen:<题干哈希前 16 位> */
  id: string
  pointId: string
  response: ResponseType
  /** 出题时的分值 */
  score: number
  stem: string
  options?: string[]
  /** 选择题的字母 / 判断题的对错 / 填空的值 / 大题的最终结果 */
  answer: string
  alternatives?: string[]
  reference?: string
  rubric?: mock.RubricItem[]
  solution: string
  /** 程序核对过（check 算出来和 answer 对得上，题干里写着同样的矩阵） */
  verified?: { spec?: AnswerSpec; blank?: string; content: string; kind: mock.CheckKind }
}

export interface GenKey {
  v: 1
  questionId: string
  answer: string
  alternatives?: string[]
  reference?: string
  rubric?: mock.RubricItem[]
  brief?: string
}

const str = (x: unknown, max: number): string | null => (typeof x === 'string' && x.trim() !== '' && x.length <= max ? x.trim() : null)

/** 题干规范化后的哈希：同一道题（只差空格、标点）算重复 */
export function stemKey(stem: string): string {
  return stem.normalize('NFKC').replace(/[\s$，,。.、；;：:（）()]/g, '').toLowerCase()
}

export function genId(stem: string): string {
  return `gen:${createHash('sha256').update(stemKey(stem)).digest('hex').slice(0, 16)}`
}

function rubricOf(raw: unknown, score: number): mock.RubricItem[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 6) return null
  const items: mock.RubricItem[] = []
  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>
    const text = str(o.text, 200)
    const s = Number(o.score)
    if (!text || !Number.isFinite(s) || s <= 0) return null
    items.push({ text, score: s })
  }
  return mock.scaleRubric(items, score)
}

const LETTERS = 'ABCDEFGH'

/** 「A」「A,C」「AC」→ ['A','C']；超出选项个数返回 null */
function letters(answer: string, n: number): string[] | null {
  const ls = mock.matchChoice([], { text: answer }).normalized.split('').filter(Boolean)
  if (!ls.length || ls.some((l) => LETTERS.indexOf(l) < 0 || LETTERS.indexOf(l) >= n)) return null
  return ls
}

const TF = (s: string): '对' | '错' | null => (/^(对|正确|√|T|true)$/i.test(s.trim()) ? '对' : /^(错|错误|×|F|false)$/i.test(s.trim()) ? '错' : null)

/**
 * 出题的校验：返回合格的题（最多 count 道）；一道都不合格时抛错（带原因，让模型重试）。
 * existing：已有题目的 stemKey（往年题、出过的题），重复的不收。
 */
export function makeGenValidator(req: { pointId: string; response: ResponseType; count: number; score: number; existing: ReadonlySet<string> }) {
  return (raw: unknown): GenQuestion[] => {
    const list = (raw as { questions?: unknown } | null)?.questions
    if (!Array.isArray(list) || list.length === 0) throw new Error('要输出 {"questions":[…]}，至少一道题')
    const out: GenQuestion[] = []
    const reasons: string[] = []
    const seen = new Set(req.existing)
    const kind = mock.kindOf(req.response)
    list.forEach((item, i) => {
      const o = (item ?? {}) as Record<string, unknown>
      const why = (s: string) => reasons.push(`第 ${i + 1} 道${s}`)
      const stem = str(o.stem, 2000)
      if (!stem || stem.length < 6) return why('题干太短或没写')
      const k = stemKey(stem)
      if (seen.has(k)) return why('和已有的题重复')
      const solution = str(o.solution, 1500) ?? ''
      const q: GenQuestion = { v: 1, id: genId(stem), pointId: req.pointId, response: req.response, score: req.score, stem, answer: '', solution }
      if (req.response === 'true_false') {
        const tf = TF(String(o.answer ?? ''))
        if (!tf) return why('判断题的答案要写「对」或「错」')
        q.options = ['对', '错']
        q.answer = tf === '对' ? 'A' : 'B'
      } else if (kind === 'choice') {
        const opts = Array.isArray(o.options) ? o.options.map((x) => str(x, 400)) : []
        if (opts.length < 3 || opts.length > 6 || opts.some((x) => !x)) return why('选项要 4 个、都不能空')
        const ls = letters(String(o.answer ?? ''), opts.length)
        if (!ls) return why('答案字母不在选项里')
        if (req.response === 'choice_single' && ls.length !== 1) return why('单选题只能有一个答案')
        if (req.response === 'choice_multi' && ls.length < 2) return why('多选题至少两个答案')
        if (new Set(opts.map((x) => stemKey(x!))).size !== opts.length) return why('有重复的选项')
        q.options = opts as string[]
        q.answer = ls.join(',')
      } else {
        const answer = str(o.answer, kind === 'blank' ? 120 : 1500)
        if (!answer) return why('没写答案')
        q.answer = answer
        const alts = Array.isArray(o.alternatives) ? o.alternatives.map((x) => str(x, 120)).filter((x): x is string => !!x).slice(0, 5) : []
        if (alts.length) q.alternatives = alts
        if (kind === 'blank' && !/_{2,}|（\s*）|\(\s*\)/.test(stem)) return why('填空题题干里要有 ____')
        if (kind === 'calc' || kind === 'text') {
          const reference = str(o.reference, 4000)
          const rubric = rubricOf(o.rubric, req.score)
          if (!reference || !rubric) return why('大题要写 reference 和 2–5 条 rubric')
          q.reference = reference
          q.rubric = rubric
        }
      }
      // 能算的题：程序核对（check 写了就必须核对通过）
      if (o.check != null && (kind === 'calc' || kind === 'blank')) {
        if (!mock.isCheckSpec(o.check)) return why('check 写得不对')
        const r = mock.runCheck(o.check)
        if (!r) return why('check 里的量算不出唯一结果')
        if (!mock.claimMatches(r, q.answer)) return why(`答案和程序算的不一样（程序算出 ${r.blank ?? JSON.stringify(r.spec)}）`)
        if (!mock.stemHasMatrices(stem, o.check)) return why('check 里的矩阵和题干里的对不上')
        q.verified = { ...(r.spec ? { spec: r.spec } : {}), ...(r.blank ? { blank: r.blank } : {}), content: r.content, kind: o.check.kind }
      }
      seen.add(k)
      if (out.length < req.count) out.push(q)
    })
    if (out.length === 0) throw new Error(`没有一道合格：${reasons.slice(0, 4).join('；')}`)
    return out
  }
}

/** 配答案的校验：每道题都要有，选择题字母在选项里，大题有参考答案和要点 */
export function makeKeyValidator(qs: { ref: string; questionId: string; response: ResponseType; score: number; options?: string[] }[]) {
  return (raw: unknown): GenKey[] => {
    const list = (raw as { keys?: unknown } | null)?.keys
    if (!Array.isArray(list)) throw new Error('要输出 {"keys":[…]}')
    const byRef = new Map<string, Record<string, unknown>>()
    for (const k of list) {
      const o = (k ?? {}) as Record<string, unknown>
      if (typeof o.ref === 'string') byRef.set(o.ref.trim().toUpperCase(), o)
    }
    return qs.map((q) => {
      const o = byRef.get(q.ref.toUpperCase())
      if (!o) throw new Error(`缺 ${q.ref} 的答案`)
      const kind = mock.kindOf(q.response)
      const key: GenKey = { v: 1, questionId: q.questionId, answer: '' }
      const brief = str(o.brief, 600)
      if (brief) key.brief = brief
      if (q.response === 'true_false' && !q.options?.length) {
        const tf = TF(String(o.answer ?? ''))
        if (!tf) throw new Error(`${q.ref} 判断题的答案要写「对」或「错」`)
        key.answer = tf
      } else if (kind === 'choice') {
        const ls = letters(String(o.answer ?? ''), q.options?.length || 4)
        if (!ls) throw new Error(`${q.ref} 的答案字母不在选项里`)
        key.answer = ls.join(',')
      } else {
        const answer = str(o.answer, kind === 'blank' ? 120 : 1500)
        if (!answer) throw new Error(`${q.ref} 没写答案`)
        key.answer = answer
        const alts = Array.isArray(o.alternatives) ? o.alternatives.map((x) => str(x, 120)).filter((x): x is string => !!x).slice(0, 5) : []
        if (alts.length) key.alternatives = alts
        if (kind === 'calc' || kind === 'text') {
          const reference = str(o.reference, 4000)
          const rubric = rubricOf(o.rubric, q.score)
          if (!reference || !rubric) throw new Error(`${q.ref} 要写 reference 和 2–5 条 rubric`)
          key.reference = reference
          key.rubric = rubric
        }
      }
      return key
    })
  }
}

export interface GradeOutput {
  awards: { got: number; evidence: string | null; note?: string }[]
  comment: string
}

/** 判分的校验：每条要点都有分（数字），证据是字符串或 null。证据是不是学生原文由 settleRubric 再查 */
export function makeGradeValidator(rubricLen: number) {
  return (raw: unknown): GradeOutput => {
    const o = (raw ?? {}) as Record<string, unknown>
    if (!Array.isArray(o.points)) throw new Error('要输出 {"points":[…],"comment":"…"}')
    const awards: GradeOutput['awards'] = Array.from({ length: rubricLen }, () => ({ got: 0, evidence: null }))
    const seen = new Set<number>()
    for (const p of o.points) {
      const x = (p ?? {}) as Record<string, unknown>
      const i = Number(x.i)
      const got = Number(x.got)
      if (!Number.isInteger(i) || i < 1 || i > rubricLen) throw new Error(`要点编号 ${String(x.i)} 不对，只有 1 到 ${rubricLen}`)
      if (!Number.isFinite(got) || got < 0) throw new Error(`第 ${i} 条的分数不对`)
      const evidence = typeof x.evidence === 'string' && x.evidence.trim() ? x.evidence.trim().slice(0, 300) : null
      const note = typeof x.note === 'string' && x.note.trim() ? x.note.trim().slice(0, 200) : undefined
      awards[i - 1] = { got, evidence, ...(note ? { note } : {}) }
      seen.add(i)
    }
    if (seen.size < rubricLen) throw new Error(`要点要逐条写，一共 ${rubricLen} 条`)
    const comment = typeof o.comment === 'string' ? o.comment.trim().slice(0, 200) : ''
    return { awards, comment }
  }
}
