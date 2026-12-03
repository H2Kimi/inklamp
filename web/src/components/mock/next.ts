/**
 * 首页「下一步」里的模拟卷：做到一半的接着做（随时）；离考试 7 天以内、最近两天没交过卷时做一套（后端 GET /api/mock/next 判断）。
 */
import type { MockNext } from '../../api/mock'
import { link } from '../../lib/router'
import { LENGTH_NAME, minutesText } from './labels'

export interface MockStep {
  course: string
  title: string
  meta: string
  verb: string
  href: string
}

export function mockNextStep(n: MockNext | null | undefined): MockStep | null {
  if (!n) return null
  if (n.kind === 'resume') {
    return { course: n.courseName, title: `模拟卷 · ${LENGTH_NAME[n.length]}`, meta: `还没交卷 · 还剩 ${minutesText(n.remainingSec)}`, verb: '接着做', href: link.mock(n.courseId, { m: n.mockId, exam: true }) }
  }
  return {
    course: n.courseName,
    title: '做一套模拟卷',
    meta: n.daysLeft === 0 ? '今天考试 · 限时做一套，看看能拿几分' : `还有 ${n.daysLeft} 天考试 · 限时做一套，看看能拿几分`,
    verb: '去出卷',
    href: link.mock(n.courseId),
  }
}
