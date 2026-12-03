/**
 * 建课、资料、识别给学生看的文字和小算法（纯函数，没有组件和运行时依赖，web/tests/course.test.ts 测它）。
 * labels.ts 整体再导出，页面从 labels 引。
 */
import type { Job, Source } from '../../api/types.ts'

const roleOf = (s: Source) => s.role ?? 'notes'

/** 出现最多的值 */
function mostCommon(xs: string[]): string | undefined {
  const m = new Map<string, number>()
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
  let best: string | undefined
  let n = 0
  for (const [k, v] of m) if (v > n) [best, n] = [k, v]
  return best
}


export const isUsableSource = (s: Source): boolean =>
  s.pageCount > 0 && s.kind !== 'legacy_office' && s.kind !== 'unsupported'

export const isUsablePaper = (s: Source): boolean => roleOf(s) === 'past_paper' && isUsableSource(s)

/** 往年卷、行内公式可能缺失的资料和没有文字可读的资料可先识别。 */
export const needsRecognition = (s: Source): boolean =>
  !s.visionTextOnly && (s.kind === 'pdf' || s.kind === 'image') && s.visionPages > 0
  && (isUsablePaper(s) || s.charCount === 0 || s.warnings.some(w => w.includes('文字里夹着小图')))

/** 读出来的「课程名」本身是考试字眼（「期末」「试卷」）时不算 */
const plausible = (name?: string) => (name && !/^(?:期末|期中|补考|重修|考试|试卷|试题|真题|往年|复习|照片|扫描)/.test(name) ? name : undefined)

/** 从卷子标题读课程名：「《线性代数》期末考试试卷」→「线性代数」 */
export function courseNameFromTitle(title?: string): string | undefined {
  if (!title) return undefined
  const quoted = /《([^》]{1,40})》/.exec(title)
  if (quoted) return quoted[1].trim()
  const m = /^(?:\d{4}[^\u4e00-\u9fa5]*\d{0,4}\s*学年[^\s]*?学期)?\s*([\u4e00-\u9fa5A-Za-z（）()]{2,30}?)\s*(?:课程)?(?:期末|期中|补考|重修|考试|试卷|试题)/.exec(title)
  return plausible(m?.[1])
}

/** 从文件名猜课程名：「线性代数期末试卷_2023-2024….docx」→「线性代数」；猜不出返回 undefined */
export function courseNameFromFile(fileName: string): string | undefined {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/^\d{4}\s*(?:年)?\s*[-—–~～至]?\s*(?:\d{4})?\s*(?:学年度?)?\s*(?:第[一二12]学期|[上下春秋]学期)?/, '')
    .replace(/^[\s_\-—–（）()]+/, '')
  const m = /^([\u4e00-\u9fa5A-Za-z]{2,20}?)[\s_]*(?:课程)?(?:期末|期中|补考|重修|考试|试卷|试题|真题|往年|复习|课件|教材|讲义|笔记|习题|作业)/.exec(base)
  return plausible(m?.[1])
}

/** 往年卷的卷头里读到的课程名（取最多的那个） */
export function courseNameFromSources(sources: Source[]): string | undefined {
  return mostCommon(sources.filter((s) => roleOf(s) === 'past_paper').map((s) => courseNameFromTitle(s.header?.title)).filter((x): x is string => !!x))
}

/** 金额：往上取到分；0 写「不花钱」 */
export function yuanText(y: number): string {
  if (!(y > 0)) return '不花钱'
  return `约 ¥${(Math.max(0.01, Math.ceil(y * 100) / 100)).toFixed(2)}`
}

/**
 * 资料行、预览卡上的「识别这 N 页（约 ¥x）」。每页多少钱按现在选的看图模型算（GET /api/llm/model 的 visionYuanPerPage，
 * 后端给了才写价钱；不再用固定的 ¥0.008）。准的报价（算上缓存、公式页认两遍）在点开的弹窗里。
 */
export function recognizeLabel(pages: number, perPage?: number | null): string {
  return perPage && perPage > 0 ? `识别这 ${pages} 页（${yuanText(pages * perPage)}）` : `识别这 ${pages} 页`
}

/** 现在用的模型看不了图片时的说法（预览卡、识别弹窗共用）；suggested 是这家能看图的型号 */
export function visionHint(suggested: string | null | undefined): string {
  return suggested ? `现在用的模型看不了图片，可以在设置里换成 ${suggested}` : '现在用的模型看不了图片，到设置里选一个能看图的模型'
}

/** 时长：不到一分钟写「不到 1 分钟」，否则按分钟往上取 */
export function etaText(seconds: number): string {
  if (seconds < 60) return '不到 1 分钟'
  return `约 ${Math.ceil(seconds / 60)} 分钟`
}

/** 还没做完的步骤大约还要多久（秒）：读一份卷 12 秒、识别一页 5 秒、找考点 8 秒、其余 6 秒 */
export function remainingSeconds(job: Job): number {
  return job.steps.reduce((n, st) => {
    if (st.status !== 'pending' && st.status !== 'running') return n
    const each = st.key.startsWith('extract:') ? 12 : st.key.startsWith('vision:') ? 5 : st.key === 'merge' ? 8 : st.key === 'stats' ? 1 : 6
    return n + (st.status === 'running' ? each / 2 : each)
  }, 0)
}

/**
 * 资料上的提示换成人话：老数据库里存的是上传时的原文（「文字层」「LibreOffice」这类），这里统一改写；
 * 返回 null 的不显示（学生不用管，或者资料行上已经有「识别」按钮了）。
 */
export function studentWarning(w: string, s: Pick<Source, 'kind' | 'visionPages'>): string | null {
  const recognizable = s.kind === 'pdf' || s.kind === 'image'
  // 能识别的资料：旁边有「识别这 N 页」按钮，这里只用一句话说为什么；识别完就不再提
  if (recognizable && /视觉识别|看图识别|看图重读|文字层|乱码|扫描件|几乎没有文字|公式较多/.test(w)) {
    if (s.visionPages === 0 || s.kind === 'image') return null
    if (w.includes('文字里夹着小图')) return w
    if (/公式较多/.test(w)) return '公式多，直接读可能读错，建议识别'
    return '有的页读不出字，要识别后才能分析'
  }
  if (/GB18030|UTF-8/.test(w)) return null
  if (/隐藏幻灯片/.test(w)) return null
  const old = /^\.(\w+) 是老格式，不能直接解析/.exec(w)
  if (old) {
    const slides = /^(ppt|pps|pot|dps)$/.test(old[1])
    return `这是旧版 ${slides ? 'PPT' : 'Word'} 文件（.${old[1]}），读不了。用 ${slides ? 'PowerPoint' : 'Word'} 或 WPS 打开 → 另存为 → 选「.${slides ? 'pptx' : 'docx'}」，再传一次`
  }
  if (/LibreOffice 转成/.test(w)) return '原件是旧版格式，已经自动转成新格式再读，排版和公式可能有出入'
  if (/^不支持的文件类型/.test(w)) return '读不了这种文件。请传 Word、PDF、PPT 或照片'
  if (/MathType|公式编辑器/.test(w)) {
    const n = /有 (\d+) 个/.exec(w)?.[1]
    const message = `有${n ? ` ${n} 个` : '些'}公式没读出来，已在原处标为「[公式]」`
    return s.kind === 'docx' ? message + '。在新课程里导入原 Word 可以重新读取' : message
  }
  if (/EQ 域/.test(w)) return w.replace(/EQ 域公式，已按常见写法转换，可能不完整/, '老式公式，读出来可能不完整')
  const oldPictures = s.kind === 'docx' && /^有 (\d+) 张图片.*另存为 PDF/.exec(w)
  if (oldPictures) return `有 ${oldPictures[1]} 张图片，图片里的字读不到`
  if (/图片里的内容需要视觉识别/.test(w)) return w.replace(/图片里的内容需要视觉识别/, '图片里的字读不到')
  if (/压缩炸弹/.test(w)) return '文件解压后太大，读不了'
  if (/^文件解析失败/.test(w)) return '文件打不开，可能坏了。换一份再传'
  return w
}
