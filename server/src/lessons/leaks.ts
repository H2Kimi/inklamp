/** 所有课堂题共用的答案、短术语和行列位置检查。 */
const conclusion = /(?:[=＝]|还剩|剩下?|答案[为是：:]|结果[为是：:]|等于)\s*\$?\s*([−-]?\d+(?:[./]\d+)?)/gu
const continued = /^\s*(?:[$}]\s*)*(?:[\d.\/²³¹⁰⁴-⁹⁻⁺^+−\-×·⋅*÷=＝(（]|\\(?:times|cdot|div|frac|sqrt)|[a-zA-Zπ](?![a-zA-Z]))/u
function conclusions(text: string) {
  const t = text.replace(/\\(?:d|t)?frac\{(-?\d+)\}\{(\d+)\}/g, '$1/$2')
  return [...t.matchAll(conclusion)].filter(m => !continued.test(t.slice(m.index + m[0].length)))
    .map(m => m[1].replace('−', '-'))
}

/** 短数值只认结论位置；连续列举的一部分也可能恰好等于答案。 */
export function revealsKey(text: string, key: string) {
  if (key.length < 4) return /^[−-]?\d+(?:[./]\d+)?$/.test(key) && conclusions(text).includes(key.replace('−', '-'))
  text = text.replace(/\\(?:d|t)?frac\{(-?\d+)\}\{(\d+)\}/g, '$1/$2')
  if (!text.includes(key)) return false
  if (!/^[-\d]+(?:[,，][-\d]+)+$/.test(key)) return true
  return [...text.matchAll(new RegExp(key, 'g'))].some(m =>
    !/[\d,，]/.test(text[m.index - 1] ?? '') && !/[\d,，]/.test(text[m.index + key.length] ?? ''))
}

/**
 * 1–3 个字的文字答案（「行」「列」「正」「奇函数」这类）：讲解里有「…是 / 叫 / 称为 + 答案」，
 * 而且紧挨着的前文和题干说的是同一件事（共用至少两个字的词，例如「横着看是行」和「横着排成的一条叫行还是列」），算泄题。
 * 12-03 模拟学生发现：老师刚说「横着看是行」，单步题就问「横着排成的一条叫行还是列」，旧规则对短文字答案不检查。
 */
export function revealsShortTerm(text: string, key: string, stem: string): boolean {
  if (!key || key.length > 3 || /^[−-]?\d/.test(key)) return false
  const plainStem = stem.replace(/\s+/g, '')
  const marker = new RegExp(`(?:是|为|叫做?|称为|就是|即)\\s*「?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{Script=Han}\\w])`, 'gu')
  for (const m of text.matchAll(marker)) {
    const before = text.slice(Math.max(0, m.index - 12), m.index).replace(/\s+/g, '')
    for (let i = 0; i + 2 <= before.length; i++) {
      const word = before.slice(i, i + 2)
      if (/^\p{Script=Han}{2}$/u.test(word) && plainStem.includes(word)) return true
    }
  }
  return false
}

/**
 * 问「划掉哪一行 / 第几列」这类位置的题：讲解里已经说了「第 1 行」（或「第一行」），算泄题。
 * 12-03 模拟学生发现：补救讲解说「找第 1 行、第 2 列的余子式，就把这一整行和这一整列划掉」，
 * 紧接着单步题问「应划掉哪一整行」，答案正是 1；旧规则只认「是 1」「= 1」这类结论句式。
 */
export function revealsIndex(text: string, key: string, stem: string): boolean {
  const kind = /(?:哪一?\s*整?|第几)\s*(行|列)/.exec(stem)?.[1]
  const n = /^第?\s*([1-9])\s*[行列]?$/.exec(key.trim())?.[1]
  if (!kind || !n) return false
  const cn = '一二三四五六七八九'[Number(n) - 1]
  return new RegExp(`第\\s*(?:${n}|${cn})(?!\\d)\\s*(?:整)?${kind}`).test(text)
}

export function concludedValues(text: string): string[] {
  return [...new Set(conclusions(text))].slice(0, 12)
}

/** 题面自己写出了答案（「正确答案是…」）。只查题面：老师讲解原题时说「正确答案是 2」是应该的，不算新题泄题 */
export function stemStatesAnswer(stem: string): boolean {
  return /(?:标准答案|正确答案|参考答案)\s*[:：为是]/.test(stem)
}
