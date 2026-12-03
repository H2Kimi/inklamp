/**
 * 拍照交的说法和小算法（纯函数）。
 */
import type { ReviewItem } from '../../api/mock'
import type { PhotoGradeResult, PhotoQuote } from '../../api/photo'

export const MAX_PHOTOS = 3

/** 「约 ¥0.02」「不到 1 分钱」（往上取到分） */
export function yuanText(x: number): string {
  if (x <= 0) return '不花钱'
  if (x < 0.01) return '不到 1 分钱'
  return `约 ¥${(Math.ceil(x * 100) / 100).toFixed(2)}`
}

/** 报价那一行：「判这道题约 ¥0.02」 */
export function quoteLine(q: PhotoQuote): string {
  return `判这道题${yuanText(q.expectedYuan)}`
}

/** 分数：整数不带小数点，半分写 .5 */
export const fmt = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1))

/** 能不能拍照交：选择题、课堂题不行 */
export function photoAllowed(t: { kind: 'past'; id: string; options?: string[] } | { kind: 'variant' }): boolean {
  if (t.kind === 'variant') return true
  return !t.id.startsWith('lesson:') && !(t.options && t.options.length > 0)
}

/** 程序核对那一句；没核对时为 null */
export function programText(r: PhotoGradeResult): string | null {
  const p = r.program
  if (!p || p.ok === null) return null
  if (p.overrode) {
    return p.ok
      ? `最终答案程序核对过，是对的。AI 原来给这一条 ${fmt(p.aiGot ?? 0)} 分，按程序给满。`
      : `最终答案程序核对过，不对${p.reason ? `（${p.reason}）` : ''}。AI 原来给这一条 ${fmt(p.aiGot ?? 0)} 分，按程序算 0 分。`
  }
  return p.ok ? '最终答案程序核对过，是对的。' : `最终答案程序核对过，不对${p.reason ? `（${p.reason}）` : ''}。`
}

/** 浏览器里选的文件：只要图片，最多 3 张 */
export function pickImages(files: FileList | File[] | null, have = 0): File[] {
  if (!files) return []
  return [...files].filter((f) => f.type.startsWith('image/') || /\.(?:jpe?g|png|webp|heic|heif)$/i.test(f.name)).slice(0, Math.max(0, MAX_PHOTOS - have))
}

/** 模拟卷里这道题的分还能不能按照片判：要写过程的大题，等自评的、AI 判了等确认的、没答的 */
export function mockPhotoOpen(it: ReviewItem): boolean {
  const g = it.grade
  if (it.input.type !== 'essay' || !it.questionId || !g) return false
  return g.status === 'pending_self' || g.status === 'ai' || (g.status === 'final' && g.by === 'none')
}
