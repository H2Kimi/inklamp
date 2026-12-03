/**
 * 从卷头文字读考试信息：学校、学年学期、标题、闭卷/开卷、考试时长、总分、卷号。
 * 输入可以是 docx 解析出的 Markdown，也可以是 PDF 文字层（字和数字之间常被插入空格）。
 * 读不到的字段留空，不猜。
 */
import type { ExamHeader } from '../types.ts'

const CN_DIGIT: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }

/** 标签后面的值：允许冒号和空白，值到下一个空白/标签为止 */
function labeled(lines: string[], labels: string, valueRe: string): string | undefined {
  const re = new RegExp(`(?:${labels})\\s*[:：]?\\s*(${valueRe})`)
  for (const line of lines) {
    const m = re.exec(line)
    if (m) return m[1]
  }
  return undefined
}

/** 规整一行：全角空格、制表符、Markdown 标记、表格竖线都换成普通空格 */
function cleanLine(s: string): string {
  return s
    .replace(/^#+\s*/, '')
    .replace(/[|\t　 ]/g, ' ')
    .replace(/_{2,}|＿{2,}/g, ' ') // 填空横线
    .replace(/\$+/g, '')
    .replace(/ {2,}/g, ' ')
    .trim()
}

function normalizeTerm(y1: string, y2: string | undefined, rest: string | undefined): string {
  let term = y2 ? `${y1}-${y2}学年` : `${y1}学年`
  if (rest) {
    const r = rest.replace(/\s+/g, '')
    const m = /第([一二12])学期/.exec(r)
    if (m) term += `第${m[1] === '1' ? '一' : m[1] === '2' ? '二' : m[1]}学期`
    else if (/上学期/.test(r)) term += '第一学期'
    else if (/下学期/.test(r)) term += '第二学期'
    else if (/秋/.test(r)) term += '秋季学期'
    else if (/春/.test(r)) term += '春季学期'
    else if (/夏/.test(r)) term += '夏季学期'
  }
  return term
}

export function readExamHeader(text: string): ExamHeader {
  const header: ExamHeader = {}
  const allLines = text.split(/\r?\n/).map(cleanLine).filter(Boolean)
  // 卷头只看前面一段：最多 30 行、且在第一个大题标题之前
  const headLines: string[] = []
  for (const line of allLines) {
    if (headLines.length >= 30) break
    if (/^[一二三四五六七八九十]+\s*[、.．]/.test(line) && /题/.test(line)) break
    headLines.push(line)
  }
  const head = headLines.join('\n')

  // 学校：XX大学 / XX学院 / XX大学XX学院
  for (const line of headLines.slice(0, 12)) {
    if (line.length > 60) continue
    const m = /([一-龥]{2,20}?(?:大学|学院|学校|中学))((?:[一-龥]{1,12}?(?:学院|分校|校区)))?/.exec(line)
    if (!m) continue
    // 排除「学院：____」这种填空标签
    const after = line.slice((m.index ?? 0) + m[0].length).trimStart()
    if (/^[:：]/.test(after)) continue
    if (/^(?:考试|期末|期中|课程|本)/.test(m[1])) continue
    header.school = m[1] + (m[2] ?? '')
    break
  }

  // 学年学期
  const termM = /(\d{4})\s*(?:年)?\s*[-－～~—–至到_]\s*(\d{4})\s*学年(?:度)?\s*([^\n]{0,8})/.exec(head)
  if (termM) header.term = normalizeTerm(termM[1], termM[2], termM[3])
  else {
    const t2 = /(\d{4})\s*年?\s*(春季|秋季|夏季|春|秋)\s*学期/.exec(head)
    if (t2) header.term = `${t2[1]}年${t2[2].replace(/季$/, '')}季学期`
  }

  // 标题：优先带书名号的行，其次含「试卷/试题/考试」且不是学校那一行
  const school = header.school
  const isSchoolLine = (l: string) => !!school && l.startsWith(school) && l.length - school.length <= 6
  const titleLine =
    headLines.find((l) => /《[^》]+》/.test(l) && /(试卷|试题|考试|测验|考查)/.test(l) && l.length <= 60) ??
    headLines.find((l) => /(期末|期中|补考|重修|考试|测验)/.test(l) && /(试卷|试题)/.test(l) && l.length <= 60 && !isSchoolLine(l))
  if (titleLine) header.title = titleLine.replace(/\s+/g, '')

  // 考试形式
  const formLabeled = labeled(headLines, '考试形式|考试方式|考核方式|考试类型', '(?:半开卷|开卷|闭卷)(?:笔试|机试|口试)?')
  if (formLabeled) header.form = formLabeled.replace(/\s+/g, '')
  else {
    // 「闭卷☑ 开卷□」这种勾选
    const checked = /(半开卷|开卷|闭卷)\s*[☑✓✔√■●]|[☑✓✔√■●]\s*(半开卷|开卷|闭卷)/.exec(head)
    if (checked) header.form = checked[1] ?? checked[2]
    else {
      const forms = new Set(head.match(/半开卷|开卷|闭卷/g) ?? [])
      if (forms.size === 1) {
        const m = /(半开卷|开卷|闭卷)\s*(笔试|机试|考试)?/.exec(head)
        if (m) header.form = m[1] + (m[2] && m[2] !== '考试' ? m[2] : '')
      }
    }
  }

  // 时长
  const minM = /(?:答题时限|考试时间|考试时长|答题时间|时间|时限|用时)\s*[:：]?\s*(\d{2,3})\s*分钟/.exec(head) ?? /(\d{2,3})\s*分钟/.exec(head)
  if (minM) {
    const v = Number(minM[1])
    if (v >= 20 && v <= 300) header.minutes = v
  } else {
    const hourM = /(?:考试时间|考试时长|时间|时限)\s*[:：]?\s*(\d(?:\.\d)?|[一二三四两半])\s*(?:个)?小时/.exec(head)
    if (hourM) {
      const raw = hourM[1]
      const v = raw === '两' ? 2 : raw === '半' ? 0.5 : CN_DIGIT[raw] ?? Number(raw)
      if (v > 0 && v <= 5) header.minutes = Math.round(v * 60)
    }
  }

  // 总分：明写的「满分/总分 N 分」优先，否则把各大题「共 N 分」加起来
  const totalM = /(?:满分|总分|试卷总分|卷面总分|全卷满分|卷面分)\s*[:：为]?\s*(\d{2,3})\s*分/.exec(text.slice(0, 4000))
  if (totalM) header.totalScore = Number(totalM[1])
  else {
    let sum = 0
    let sections = 0
    for (const line of allLines) {
      if (!/^[一二三四五六七八九十]+\s*[、.．]/.test(line)) continue
      const m = /共\s*(\d{1,3})\s*分/.exec(line)
      if (m) {
        sum += Number(m[1])
        sections++
      }
    }
    if (sections >= 2 && sum > 0 && sum <= 300) header.totalScore = sum
  }

  // 卷号
  const code = labeled(headLines, '试卷编号|试卷代号|试卷号|卷号|试卷类型|卷别|卷型', '[A-Za-z0-9][A-Za-z0-9\\-－_]*')
  if (code) header.paperCode = code.replace(/－/g, '-')
  else {
    const ab = /[（(]\s*([ABCD])\s*[)）]\s*卷|([ABCD])\s*卷/.exec(head)
    if (ab) header.paperCode = ab[1] ?? ab[2]
  }

  return header
}
