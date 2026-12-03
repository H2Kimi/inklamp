/**
 * hash 路由。
 *
 *   #/                         首页
 *   #/new                      建课 / 导入课程包
 *   #/c/<courseId>[/<tab>]     课程：lesson（默认，课堂 ?l=<lessonId>）| learn | points | sources | pack | sheet（自测单）| onepage（一页纸）| afterexam（考后回忆）
 *                              | mock（冲刺，?m=<模拟卷 id>，&exam=1 是全屏考场）
 *   #/plan                     计划
 *   #/mistakes                 错题本（?course=&q=&qc=，qc 是选中那道题的课程）
 *   #/settings                 设置（?back= 接好 AI 后回到哪一页，?model=vision 直接展开看图模型）
 *
 * 用法：
 *   const route = useRoute()                       // 当前路由（含 query）
 *   <a href={link.learn(id, { point, mode: 'teach' })}>…</a>
 *   navigate(link.points(id))                      // 跳转（加一条历史）
 *   setQuery({ point: pid, mode: 'practice' })     // 只改当前页的查询参数，默认 replace
 */
import { useMemo, useSyncExternalStore } from 'react'

export const COURSE_TABS = ['lesson', 'learn', 'points', 'sources', 'pack', 'mock', 'sheet', 'onepage', 'afterexam', 'first-steps', 'retest'] as const
export type CourseTab = (typeof COURSE_TABS)[number]

export const LEARN_MODES = ['teach', 'pretest', 'practice', 'review'] as const
export type LearnMode = (typeof LEARN_MODES)[number]

export type Query = Record<string, string>

export type Route =
  | { page: 'home'; query: Query }
  | { page: 'new'; query: Query }
  | { page: 'course'; courseId: string; tab: CourseTab; query: Query }
  | { page: 'plan'; query: Query }
  | { page: 'mistakes'; query: Query }
  | { page: 'settings'; query: Query }
  | { page: 'notFound'; query: Query }

type QueryInput = Record<string, string | number | boolean | null | undefined>

const enc = encodeURIComponent

function qs(q?: QueryInput): string {
  if (!q) return ''
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** 解析 location.hash（带不带 # 都行） */
export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, '')
  const qi = raw.indexOf('?')
  const path = qi >= 0 ? raw.slice(0, qi) : raw
  const query: Query = Object.fromEntries(new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : ''))
  const seg = path.split('/').filter(Boolean).map(safeDecode)

  if (seg.length === 0) return { page: 'home', query }
  const [head, a, b] = seg
  if (seg.length === 1) {
    if (head === 'new' || head === 'plan' || head === 'mistakes' || head === 'settings') return { page: head, query }
  }
  if (head === 'c' && a && seg.length <= 3) {
    const tab = (b ?? 'lesson') as CourseTab
    if (COURSE_TABS.includes(tab)) return { page: 'course', courseId: a, tab, query }
  }
  return { page: 'notFound', query }
}

/** 拼链接（返回以 # 开头的 href） */
export const link = {
  home: () => '#/',
  newCourse: () => '#/new',
  course: (courseId: string, tab: CourseTab = 'lesson', query?: QueryInput) => `#/c/${enc(courseId)}/${tab}${qs(query)}`,
  lesson: (courseId: string, q?: { l?: string }) => link.course(courseId, 'lesson', q),
  learn: (courseId: string, q?: { point?: string; mode?: LearnMode }) => link.course(courseId, 'learn', q),
  points: (courseId: string) => link.course(courseId, 'points'),
  sources: (courseId: string) => link.course(courseId, 'sources'),
  pack: (courseId: string) => link.course(courseId, 'pack'),
  sheet: (courseId: string) => link.course(courseId, 'sheet'),
  firstSteps: (courseId: string) => link.course(courseId, 'first-steps'),
  retest: (courseId: string) => link.course(courseId, 'retest'),
  onepage: (courseId: string) => link.course(courseId, 'onepage'),
  /** 考后回忆与转补考（M2-H） */
  afterExam: (courseId: string) => link.course(courseId, 'afterexam'),
  /** 冲刺：m 是模拟卷（草稿、成绩单），exam 是全屏考场 */
  mock: (courseId: string, q?: { m?: string; exam?: boolean }) => link.course(courseId, 'mock', q ? { m: q.m, exam: q.exam ? 1 : undefined } : undefined),
  plan: () => '#/plan',
  mistakes: (q?: { course?: string; q?: string; qc?: string }) => `#/mistakes${qs(q)}`,
  /** back：保存好 Key 以后回到哪一页（「先接上 AI」带上）；model=vision：直接展开看图模型 */
  settings: (q?: { back?: string; model?: 'vision' }) => `#/settings${qs(q)}`,
}

/**
 * 「先接上 AI」：去设置页接 AI，接好以后回到现在这一页（审查 1-1）。按下按钮时再算，拿到的是当时的页面。
 * vision：要换一个能看图的模型（直接展开设置里的看图模型）。
 */
export function connectAiHref(opts?: { vision?: boolean }): string {
  const here = typeof window === 'undefined' ? '' : window.location.hash
  return link.settings({ back: safeBack(here) ?? undefined, model: opts?.vision ? 'vision' : undefined })
}

/** 设置页 ?back= 里的地址：只认站内的 #/ 开头，而且不是设置页自己 */
export function safeBack(back: string | undefined | null): string | null {
  if (!back || !back.startsWith('#/') || back.startsWith('#/settings') || back.length > 600) return null
  return back
}

function emitHashChange(oldURL: string) {
  window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }))
}

/** 跳转到某个 href（link.* 的返回值）。replace = 不新增历史记录 */
export function navigate(href: string, opts?: { replace?: boolean }) {
  const target = href.startsWith('#') ? href : `#${href}`
  if (window.location.hash === target || (target === '#/' && window.location.hash === '')) return
  if (opts?.replace) {
    const old = window.location.href
    window.history.replaceState(window.history.state, '', target)
    emitHashChange(old)
  } else {
    window.location.hash = target
  }
}

/** 改当前路由的查询参数（值为 null / undefined / '' 的键删掉）。默认 replace，不新增历史 */
export function setQuery(patch: QueryInput, opts?: { replace?: boolean }) {
  const raw = window.location.hash.replace(/^#/, '')
  const qi = raw.indexOf('?')
  const path = (qi >= 0 ? raw.slice(0, qi) : raw) || '/'
  const cur: QueryInput = Object.fromEntries(new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : ''))
  navigate(`#${path}${qs({ ...cur, ...patch })}`, { replace: opts?.replace ?? true })
}

/** 同一个页面（不含 query）的标识，用来决定什么时候重置滚动位置 */
export function routeKey(r: Route): string {
  switch (r.page) {
    case 'course':
      return `course:${r.courseId}:${r.tab}`
    default:
      return r.page
  }
}

function subscribe(cb: () => void) {
  window.addEventListener('hashchange', cb)
  return () => window.removeEventListener('hashchange', cb)
}

const snapshot = () => window.location.hash

/** 当前路由；hash 变化时重渲染 */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, snapshot, snapshot)
  return useMemo(() => parseHash(hash), [hash])
}
