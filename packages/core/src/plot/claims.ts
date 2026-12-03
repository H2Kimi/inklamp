import { coord, numberText, type PlotData, type PlotRange } from './data.ts'

const resultWords = /坐标|交点|均衡|斜率|替代率|面积|剩余|概率|端点|向量|苹果|香蕉|经过|搭配|切点|取值/
const slopeSign = /(?:切线)?斜率\s*(?:是|为|等于)\s*(?:正(?:数|的)?|负(?:数|的)?|零)(?=[，。；！？\s]|$)/
export function quantitative(s: string): boolean {
  // 数学符号的下标、趋于零的极限和“两点之间”都没有给这个例子指定数值。
  const body = s.replace(/^\s*\d+[.)、]\s/, '').replace(/[a-zA-Z]_(?:\{0\}|0)|\\to\s*0(?![\d.])|两点之?间/g, '◇')
  return slopeSign.test(body) || /[\d０-９]/.test(body) || (resultWords.test(body) &&
    /(?:等于|为|是|负|从|到|约)[零一二两三四五六七八九十百千万半]|[零一二两三四五六七八九十百千万半]+\s*(?:根香蕉|个苹果|分之)/.test(body))
}
const num = '[+−-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:/[1-9]\\d*)?'
const coords = new RegExp('[（(]\\s*(' + num + ')\\s*[,，]\\s*(' + num + ')\\s*[)）]', 'g')
const amount = new RegExp('(边际替代率|(?:切线)?斜率|(?:阴影)?面积|消费者剩余)(\\s*(?:大约|约|等于|为|是|=|≈)*\\s*\\$?\\s*)(' + num + ')', 'g')
function value(s: string) {
  const [n, d = '1'] = s.replace('−', '-').split('/')
  return Number(n) / Number(d)
}

/** 有单独条件的例题、练习和无关的数字不引用这张图。 */
export function describesPlot(s: string) {
  if (/(?:另设|另有|另外一|另一(?:个|道|组|条|种)|练习|独立题|假设|设(?:函数|曲线)|若(?:函数|曲线))/.test(s)) return false
  return /图中|图上|这[张幅]图|这条(?:直线|曲线|切线)|标出|切点|那一点的切线|阴影|这组搭配|曲线经过|^(?:经过|坐标|再往[左右]|(?:看|读|比较)?(?:切线|斜率|面积|交点|均衡|边际替代率|消费者剩余))|越来越平|越走越平/u.test(s.trim())
}

/** 只改有唯一对应关系的结论；其余数量句交给已算好的图注，整句处理以保留上下文和公式配对。 */
export function reconcile(s: string, data: PlotData, record?: (range: PlotRange) => void): string {
  const generated = (text: string) => { record?.({ start: 0, end: text.length }); return text }
  if (!describesPlot(s)) return s
  const tangents = data.lines.filter(l => l.kind === 'tangent')
  const tangent = tangents.length === 1 ? tangents[0] : undefined
  if (tangent?.mrs && !/相反|负号|绝对值|[？?]/.test(s) &&
    /斜率.{0,16}(?:就是|等于|代表|表示|是|叫).{0,32}边际替代率|边际替代率.{0,12}(?:等于|就是|是).{0,16}斜率/.test(s)) {
    return generated('在标出的切点，边际替代率取切线斜率的相反数。')
  }
  if (tangent && slopeSign.test(s) && !/[？?]/.test(s)) {
    if (tangent.slope == null) return generated('此处切线竖直，斜率不存在。')
    return generated(tangent.slope === 0 ? '此处切线水平，斜率为 0。' : '此处切线的斜率为 ' + numberText(tangent.slope) + '。')
  }
  if (/替代率.{0,5}(?:递减|下降)|越来越平|越走越平/.test(s)) {
    const curves = data.lines.filter(l => l.kind === 'curve')
    const path = curves.length === 1 && curves[0].paths.length === 1 ? curves[0].paths[0] : []
    if (path.length > 3) {
      const a = path[0], b = path[path.length - 1], slope = (b[1] - a[1]) / (b[0] - a[0])
      const tolerance = (data.y[1] - data.y[0]) * 1e-9
      if (slope < 0 && path.every(([x, y]) => Math.abs(y - a[1] - slope * (x - a[0])) <= tolerance)) {
        return generated('这组搭配连成直线，边际替代率恒为 ' + numberText(-slope) + '。')
      }
    }
  }
  if (!quantitative(s)) return s
  const replacements: string[] = []
  const remember = (t: string) => { replacements.push(t); return '\uE000' }
  const checked = s.replace(coords, (raw, sx: string) => {
    const matches = data.points.filter(m => Math.abs(m.p[0] - value(sx)) <= 1e-8)
    if (!matches.length || matches.some(m => m.p[1] !== matches[0].p[1])) return raw
    return remember(coord(matches[0].p))
  }).replace(amount, (raw, what: string, link: string) => {
    const slope = tangent?.slope
    let n: number | undefined
    if (what.endsWith('斜率') && slope != null) n = slope
    else if (what === '边际替代率' && slope != null && tangent?.mrs) n = -slope
    else if (/面积|剩余/.test(what) && data.fills.length === 1) n = data.fills[0].area
    return n === undefined ? raw : remember(what + link + numberText(n))
  })
  if (!quantitative(checked)) {
    let i = 0, shift = 0
    const ranges: PlotRange[] = []
    const text = checked.replace(/\uE000/g, (_, offset: number) => {
      const value = replacements[i++] ?? ''
      ranges.push({ start: offset + shift, end: offset + shift + value.length })
      shift += value.length - 1
      return value
    })
    if (!ranges.length || !record || /[？?否\uE000]|不是|并非|不等于|如果|假如|若|练习|另设|另一/.test(s)) return text
    // 全句只包含图上读数时整句已核对。夹着老师自己的推论时，只记录实际替换的位置。
    const safeReading = (r: PlotRange) => {
      const reading = text.slice(r.start, r.end)
      const before = text.slice(0, r.start).split(/[，。；！？\n]/).at(-1) ?? ''
      if (reading.startsWith('消费者剩余') && !data.fills[0]?.label.text.startsWith('消费者剩余')) return false
      if (reading.startsWith('(')) {
        if (/交点|切点|顶点|端点|极[大小值]|切线/.test(before)) return false
        if (/曲线|经过/.test(before) && data.lines.filter(l => l.kind === 'curve').length !== 1) return false
      }
      // 数值替换得出的是这张图的读数。学生看到的量若属于别的对象，不能给那条结论作证。
      return /^(?:(?:图中|图上|这张图|这条|标出的点|标出|点|曲线|切线|阴影|经过|坐标|为|是|的|在)|[\s$＊*：:])*$/.test(before)
    }
    if (ranges.every(safeReading) && /^(?:(?:图中|图上|这条|标出的点|点|曲线|切线|经过|坐标|为|是|和|的|处|在)|[\s，,。；、：:$＊*\uE000])+$/.test(checked)) {
      record({ start: text.length - text.trimStart().length, end: text.trimEnd().length })
    } else for (const r of ranges) {
      if (!safeReading(r)) continue
      // 不能从 KaTeX 公式内部截一半，只接完整的普通读数或恰好包住坐标的定界符。
      const before = text.slice(0, r.start), after = text.slice(r.end)
      if (before.endsWith('$') && after.startsWith('$')) record({ start: r.start - 1, end: r.end + 1 })
      else if (!rangedMath(before) && !text.slice(r.start, r.end).includes('$') &&
        /^\s*(?:[，。；、！？]|$)/.test(after)) record(r)
    }
    return text
  }
  if (!/[？?]\s*$/.test(s)) return ''
  return data.fills.length ? '图中阴影的边界分别在哪里？' :
    data.lines.some(l => l.kind === 'tangent') ? '图中切线的斜率表示什么？' :
    data.bars.length ? '哪个取值出现的可能性最大？' :
    data.arrows.length ? '图中箭头的方向表示什么？' : '从图上怎样读出这个关系？'
}

const rangedMath = (s: string) => ((s.match(/\$/g) ?? []).length % 2) !== 0
