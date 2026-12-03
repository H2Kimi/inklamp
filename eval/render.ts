/**
 * 把人工转录的金标准 papers.json 渲染成「接近从 docx 读出来」的纯文字，作为 extractPaper 的输入。
 * 版式仿常见的期末试卷 Word：卷头、得分统计表、大题标题 + 说明、
 * 每个大题后的「得分」小表、题号「1．」、选项「（A）…」、填空横线、选择题空括号；公式写成 $LaTeX$。
 * 这一轮先不依赖 ingest 模块（它在并行开发）。
 */

export interface FixtureQuestion {
  no: number
  stem: string
  options?: string[]
  score: number
}

export interface FixtureSection {
  head: string
  note: string
  kind: 'choice' | 'blank' | 'calc' | 'proof' | string
  questions: FixtureQuestion[]
}

export interface FixturePaper {
  id: string
  file: string
  school: string
  term: string
  title: string
  paperCode: string
  form: string | null
  minutes: number | null
  total: number
  sections: FixtureSection[]
}

const FW = '\u3000' // 全角空格
const NBSP = '\u00a0'
const BLANK = '_'.repeat(14)
const PAREN = '（' + NBSP.repeat(8) + '）'

function inline(markup: string): string {
  return markup.replaceAll('{blank}', BLANK).replaceAll('{paren}', PAREN)
}

/** 选项排版：短选项一行 4 个、中等一行 2 个、长的一行 1 个（和 Word 里按列数排版的效果一样，用制表符隔开） */
function renderOptions(opts: string[]): string[] {
  const labels = 'ABCDEFGH'
  const visible = (s: string) => s.replace(/\$/g, '').length
  const maxLen = Math.max(...opts.map(visible))
  const cols = maxLen <= 10 ? 4 : maxLen <= 24 ? 2 : 1
  const lines: string[] = []
  for (let i = 0; i < opts.length; i += cols) {
    lines.push(
      opts
        .slice(i, i + cols)
        .map((o, j) => `（${labels[i + j]}）${inline(o)}`)
        .join('\t'),
    )
  }
  return lines
}

export function renderPaperText(p: FixturePaper): string {
  const out: string[] = []
  out.push(p.school)
  out.push(p.term)
  out.push(p.title)
  out.push(`课程代码：${FW.repeat(5)}${FW}试卷编号：${FW}${p.paperCode}${FW}${FW}命题日期：${FW.repeat(3)}年${FW.repeat(2)}月${FW.repeat(2)}日`)
  // 原卷有的栏没填（金标准里是 null），留空格
  const minutes = p.minutes ? String(p.minutes) : FW.repeat(2)
  const form = p.form || FW.repeat(4)
  out.push(`答题时限：${FW}${minutes}${FW}分钟${FW}考试形式：${FW}${form}${FW}`)
  out.push(`专业班级：${FW.repeat(7)}${FW}姓名：${FW.repeat(5)}${FW}学号：${FW.repeat(7)}`)
  const nums = ['一', '二', '三', '四', '五', '六'].slice(0, p.sections.length)
  out.push(`| 题号 | ${nums.join(' | ')} | 总分 | 核查人签名 |`)
  out.push(`| 得分 |${' |'.repeat(nums.length + 2)}`)
  out.push(`| 阅卷教师 |${' |'.repeat(nums.length + 2)}`)
  out.push('')
  for (const sec of p.sections) {
    out.push(`${sec.head}${sec.note}`)
    out.push('| 得分 |  |')
    out.push('')
    for (const q of sec.questions) {
      const stemLines = inline(q.stem).split('\n')
      out.push(`${q.no}．\t${stemLines[0]}`)
      for (const l of stemLines.slice(1)) out.push(l)
      if (q.options?.length) out.push(...renderOptions(q.options))
      out.push('')
    }
  }
  return out.join('\n').trim() + '\n'
}
