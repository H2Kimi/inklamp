/**
 * 中文短文本的相似度：规范化 → 字二元组 → 覆盖率。
 * 用在分段标题 / 关键词对视频标题、分 P 标题、章节名的匹配上。纯函数，不依赖分词库。
 */

/** 虚词：去掉后再切二元组，避免「的定」「式与」这种无意义的组合抬高相似度 */
const FUNCTION_CHARS = /[的与和及之了]/g

/** 标题里常见的、和内容无关的词（课程名另外传） */
export const DEFAULT_STOP_PHRASES = [
  '零基础', '基础篇', '提高篇', '强化篇', '考研数学', '考研', '期末', '速成', '不挂科', '全集', '合集', '系列',
  '精讲', '教学视频', '视频', '课程', '讲解', '老师', '专升本', '大学', '持续更新', '更新中', '高清', '完整版',
]

/** 去掉 HTML 标签（搜索结果标题里有 <em class="keyword">） */
export function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e] ?? '')
}

/** 去掉开头的编号：「1.3 」「P5 」「第三节 」「2.4-」「（二）」等 */
export function stripNumbering(s: string): string {
  let t = s.trim()
  for (let i = 0; i < 3; i++) {
    const before = t
    t = t
      .replace(/^[(（【\[]?\s*[0-9一二三四五六七八九十百]+\s*[)）】\]]\s*/, '')
      .replace(/^[Pp]\s*\d+\s*[.、:：\-_\s]*/, '')
      .replace(/^第\s*[0-9一二三四五六七八九十百零]+\s*[章节讲课集回部分篇练期]\s*[.、:：\-_\s]*/, '')
      // 「1.3n阶」：多级编号直接接正文（先试这个，免得被下一条按「1.」切开）
      .replace(/^\d+(\s*[.．]\s*\d+)+(?=[^\d.．\s\-_～~、:：])/, '')
      .replace(/^\d+(\s*[.．\-_～~]\s*\d+)*\s*[.、:：\-_\s]+(?=\S)/, '')
      .trim()
    if (t === before) break
  }
  return t
}

function baseNormalize(s: string): string {
  return stripTags(s)
    .normalize('NFKC')
    .toLowerCase()
    // 括号里的一两个字是补充说明（「按行（列）展开」「矩阵的秩（一）」），去掉后前后才能连成词
    .replace(/[(（[【][^()（）[\]【】]{1,3}[)）\]】]/g, '')
}

/** 规范化：全角转半角、转小写、去标点和空白、去虚词（打分用） */
export function normalize(s: string): string {
  return baseNormalize(s)
    .replace(FUNCTION_CHARS, '')
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim()
}

/**
 * 轻规范化：只去「的」，和 / 及 / 跟统一成「与」，其余虚词保留，标点和空白全去掉。
 * 判断「命中词」用它：「代数余子式之和」不能因为去掉虚词就算命中「代数余子式」。
 */
export function lightNormalize(s: string): string {
  return baseNormalize(s)
    .replace(/的/g, '')
    .replace(/[和及跟]/g, '与')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

export interface PreparedText {
  /** 轻规范化、去掉停用短语（无空格） */
  light: string
  /** 规范化、去掉停用短语（空格是断点） */
  norm: string
  grams: Set<string>
}

/** 预处理一段文本（标题、字幕行）：去编号、规范化、去掉停用短语、切二元组 */
export function prepareText(s: string, stop: readonly string[] = []): PreparedText {
  const raw = stripNumbering(stripTags(s))
  const norm = removePhrases(normalize(raw), stop).replace(/\s+/g, ' ').trim()
  let light = lightNormalize(raw)
  for (const p of stop) {
    const n = lightNormalize(p)
    if (n.length >= 2) light = light.split(n).join('|')
  }
  return { light, norm, grams: bigrams(norm) }
}

/** 从文本里删掉若干短语（课程名、通用词），删除处留空格作为二元组的断点 */
export function removePhrases(s: string, phrases: readonly string[]): string {
  let t = s
  for (const p of phrases) {
    const n = normalize(p).replace(/\s+/g, '')
    if (n.length >= 2) t = t.split(n).join(' ')
  }
  return t
}

/** 单元：一个汉字一个单元，连续的字母数字算一个单元；空格是断点 */
export function units(normalized: string): string[][] {
  const runs: string[][] = []
  for (const part of normalized.split(/\s+/)) {
    if (!part) continue
    const us = part.match(/[a-z0-9]+|[^a-z0-9]/gu) ?? []
    if (us.length) runs.push(us)
  }
  return runs
}

/** 字二元组集合（单个单元的片段也收进去，保证「秩」这种单字词能匹配） */
export function bigrams(normalized: string): Set<string> {
  const out = new Set<string>()
  for (const run of units(normalized)) {
    if (run.length === 1) {
      out.add(run[0])
      continue
    }
    for (let i = 0; i + 1 < run.length; i++) out.add(`${run[i]}|${run[i + 1]}`)
  }
  return out
}

/** a 的二元组有多少比例出现在 b 里（a 为空时 0） */
export function containment(a: Set<string>, b: Set<string>): number {
  if (a.size === 0) return 0
  let n = 0
  for (const x of a) if (b.has(x)) n++
  return n / a.size
}

/** Dice 系数 */
export function dice(a: Set<string>, b: Set<string>): number {
  if (a.size + b.size === 0) return 0
  let n = 0
  for (const x of a) if (b.has(x)) n++
  return (2 * n) / (a.size + b.size)
}

/** 课程名的常见简称：四个汉字的取第 1、3 个字（线性代数 → 线代，高等数学 → 高数） */
export function courseAliases(courseName: string): string[] {
  const n = normalize(courseName).replace(/\s+/g, '')
  const out = [courseName]
  if (/^\p{Script=Han}{4}$/u.test(n)) out.push(n[0] + n[2])
  return out
}

export interface TextMatchOptions {
  /** 两边都要删掉的短语（课程名、通用词）；不传用 DEFAULT_STOP_PHRASES */
  stop?: readonly string[]
}

export interface SegmentLike {
  title: string
  keywords?: readonly string[]
}

export interface Relevance {
  /** 0–1 */
  score: number
  titleScore: number
  keywordScore: number
  /** 命中的关键词（原样） */
  hits: string[]
}

/**
 * 关键词和文本的匹配：exact = 规范化后是子串；fuzzy = 长词（三个二元组以上）的二元组覆盖率 ≥ 0.75（中间插了字、换了虚词）。
 * fuzzy 只用来打分，不当成「命中词」显示给学生。
 */
export function keywordMatch(keyword: string, text: string | PreparedText): 'exact' | 'fuzzy' | null {
  const t = typeof text === 'string' ? prepareText(text) : text
  const kl = lightNormalize(keyword)
  if (kl.length >= 1 && t.light.includes(kl)) return 'exact'
  const k = normalize(keyword).replace(/\s+/g, '')
  if (!k) return null
  if (t.norm.replace(/\s+/g, '').includes(k)) return 'fuzzy'
  const kg = bigrams(k)
  if (kg.size >= 3 && containment(kg, t.grams) >= 0.75) return 'fuzzy'
  return null
}

/** 一个关键词是否出现在文本里（exact 或 fuzzy） */
export function keywordIn(keyword: string, text: string | PreparedText): boolean {
  return keywordMatch(keyword, text) !== null
}

/**
 * 一段（标题 + 关键词）和一段文本（视频标题、分 P 标题、章节名）的相关度。
 * 标题部分取「段标题二元组在文本里的覆盖率」和「文本二元组在段标题里的覆盖率」的调和平均（短文本两头都看）；
 * 关键词部分取命中个数 / min(关键词数, 3)（近似命中算半个）。两者加权，没有关键词时只看标题。
 */
export function relevance(seg: SegmentLike, text: string, opts: TextMatchOptions = {}): Relevance {
  const stop = opts.stop ?? DEFAULT_STOP_PHRASES
  const t = prepareText(text, stop)
  const s = prepareText(seg.title, stop)
  const fwd = containment(s.grams, t.grams)
  const rev = containment(t.grams, s.grams)
  const titleScore = fwd + rev > 0 ? (2 * fwd * rev) / (fwd + rev) : 0
  const kws = uniqueKeywords(seg.keywords ?? [], stop)
  const hits: string[] = []
  let kwWeight = 0
  for (const k of kws) {
    const m = keywordMatch(k, t)
    if (m === 'exact') {
      hits.push(k)
      kwWeight += 1
    } else if (m === 'fuzzy') kwWeight += 0.5
  }
  // 段标题本身短（≤ 6 个字）且整个出现在文本里，也算命中一次
  const titleNorm = s.norm.replace(/\s+/g, '')
  const titleHit = titleNorm.length >= 2 && titleNorm.length <= 6 && s.light.length >= 2 && t.light.includes(s.light)
  let keywordScore = kws.length ? Math.min(1, kwWeight / Math.min(kws.length, 3)) : 0
  if (titleHit) keywordScore = Math.max(keywordScore, 0.67)
  let score = kws.length || titleHit ? 0.55 * Math.max(titleScore, titleHit ? 0.8 : 0) + 0.45 * keywordScore : titleScore
  // 数字修饰冲突（这一段讲「四阶」，文本是「二阶」）：分数减半
  const segAll = new Set([...s.grams, ...kws.flatMap((k) => [...bigrams(normalize(k))])])
  if (numeralConflict(segAll, t.grams)) score *= 0.5
  return { score: round3(score), titleScore: round3(titleScore), keywordScore: round3(keywordScore), hits }
}

const NUMERAL = /^([一二三四五六七八九十两]|n|\d+)$/

/**
 * 「数字 + 同一个字」的二元组（二|阶、四|阶、n|阶、2|类）：同一个字后面，段里和文本里都有数字修饰、但一个都对不上，算冲突。
 * 文本「二阶三阶行列式」对段「二阶行列式」不冲突（有一个对上了）。
 */
export function numeralConflict(segGrams: Set<string>, textGrams: Set<string>): boolean {
  const byHead = (grams: Set<string>) => {
    const m = new Map<string, Set<string>>()
    for (const g of grams) {
      const [a, b] = g.split('|')
      if (b === undefined || !NUMERAL.test(a)) continue
      if (!m.has(b)) m.set(b, new Set())
      m.get(b)!.add(a)
    }
    return m
  }
  const sm = byHead(segGrams)
  const tm = byHead(textGrams)
  for (const [head, nums] of tm) {
    const segNums = sm.get(head)
    if (segNums && ![...nums].some((n) => segNums.has(n))) return true
  }
  return false
}

/** 关键词去重：去掉空的、和停用词相同的、被更长关键词包含且意思重复的不去（「行列式」和「行列式的性质」都留） */
export function uniqueKeywords(keywords: readonly string[], stop: readonly string[] = []): string[] {
  const stopNorm = new Set(stop.map((s) => normalize(s).replace(/\s+/g, '')))
  const seen = new Set<string>()
  const out: string[] = []
  for (const k of keywords) {
    if (typeof k !== 'string') continue
    const n = normalize(k).replace(/\s+/g, '')
    if (n.length === 0 || stopNorm.has(n) || seen.has(n)) continue
    seen.add(n)
    out.push(k.trim())
  }
  return out
}

export function round3(x: number): number {
  return Math.round(x * 1000) / 1000
}

/* ============================== 别的课的话题 ============================== */

/**
 * 判断候选是不是在讲别的课：「换一个」实测换上了「初等行变换法求逆矩阵」给「用初等变换求秩」这一段，
 * 只因为命中了「初等行变换」这个几节课都用的词。
 * - distinctive：这一段自己的词（段标题、关键词）里，别的课的标题和关键词都没用到的。命中一个就不算冲突。
 * - others：别的课的标题和关键词，去掉不到 3 个字的、这节课自己的文字里出现过的、包含这节课关键词的
 *   （「求逆矩阵」包含「逆矩阵」时，对讲逆矩阵的课不算别的话题）。
 */
export interface TopicContext {
  distinctive: string[]
  others: string[]
}

export function topicContext(
  seg: { title: string; keywords: readonly string[] },
  own: { texts: readonly string[]; keywords: readonly string[] },
  otherTerms: readonly string[],
  stop: readonly string[] = DEFAULT_STOP_PHRASES,
): TopicContext {
  const L = (s: string) => lightNormalize(s)
  const stopSet = new Set(stop.map(L))
  const ownTexts = [seg.title, ...seg.keywords, ...own.texts, ...own.keywords].map(L).filter((s) => s.length > 0)
  const ownKeys = [...seg.keywords, ...own.keywords].map(L).filter((s) => s.length >= 2 && !stopSet.has(s))
  const others: string[] = []
  const seen = new Set<string>()
  for (const t of otherTerms) {
    const n = L(t)
    if (n.length < 3 || stopSet.has(n) || seen.has(n)) continue
    seen.add(n)
    if (ownTexts.some((o) => o.includes(n)) || ownKeys.some((k) => n.includes(k))) continue
    others.push(t.trim())
  }
  const otherNorm = otherTerms.map(L).filter((s) => s.length > 0)
  const distinctive = uniqueKeywords([seg.title, ...seg.keywords], stop).filter((k) => {
    const n = L(k)
    return n.length >= 2 && !otherNorm.some((o) => o.includes(n))
  })
  return { distinctive, others }
}

/** 文本里有别的课的词、又没命中这一段自己独有的词时，返回那个词；否则 null */
export function topicConflict(ctx: TopicContext, text: string | PreparedText, stop: readonly string[] = DEFAULT_STOP_PHRASES): string | null {
  if (ctx.others.length === 0) return null
  const t = typeof text === 'string' ? prepareText(text, stop) : text
  if (ctx.distinctive.some((k) => keywordMatch(k, t) === 'exact')) return null
  return ctx.others.find((o) => keywordMatch(o, t) === 'exact') ?? null
}
