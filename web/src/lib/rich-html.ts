/**
 * 公式、高亮、加粗 → HTML（纯函数，Rich 组件和单测共用）。
 */
import katex from 'katex'

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** $$…$$（独立公式）和 $…$（行内公式）；前面是反斜杠的 \$ 不算 */
const MATH = /((?<!\\)\$\$(?:\\[\s\S]|[^$\\]|\$(?!\$))+\$\$|(?<!\\)\$(?:\\[\s\S]|[^$\\])+\$)/g

/** 公式占位符（私用区字符）；正文里本来就有的这两个字符先去掉 */
const PH_OPEN = '\uE000'
const PH_CLOSE = '\uE001'
const PH_CHARS = /[\uE000\uE001]/g

/** 资料转成文字后，公式和句号之间有时会多出空格或换行。 */
const MATH_PUNCT = /([（《「『“‘(]*)\uE000(\d+)\uE001(?:\s*([．，。、；：！？）》」』”’,.;:!?)…]+))?/g

/**
 * 文本里 $…$ / $$…$$ 渲染为公式，==…== 渲染为高亮，**…** 渲染为加粗。
 * 公式先换成占位符，高亮和加粗按整段文字配对，最后再换回公式：「**矩阵 $A$ 可逆**」这种加粗里带公式的也能配上，
 * 公式里的 ** 和 == 也不会被当成记号。
 */
export function renderRich(s: string) {
  const math: { html: string; display: boolean }[] = []
  const text = s
    .split(MATH)
    .map((p, i) => {
      if (i % 2 === 0) return esc(p.replace(PH_CHARS, ''))
      const display = p.startsWith('$$')
      const d = display ? 2 : 1
      math.push({ html: katex.renderToString(p.slice(d, -d), { throwOnError: false, displayMode: display, trust: false }), display })
      return `${PH_OPEN}${math.length - 1}${PH_CLOSE}`
    })
    .join('')
  return text
    .replace(/==(.+?)==/g, '<mark>$1</mark>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(MATH_PUNCT, (_, lead: string, n: string, tail = '') => {
      const m = math[Number(n)]
      if (!m) return lead + tail
      if (!lead && !tail) return m.html
      if (m.display) return `<span class="math-line">${lead}${m.html}${tail}</span>`
      return `<span class="math-phrase">${lead}${m.html}${tail}</span>`
    })
}
