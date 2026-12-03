/**
 * 侧栏：今天、计划、错题本；课程列表（/api/courses）；新建课程；设置；AI 接上没有。
 * 能收起成只有图标的窄栏（审查 11-4）：点左上角的按钮切换，选过就记住（localStorage）。
 * shadcn 试点：用 shadcn 的 Sidebar（collapsible="icon"）；它自带 Ctrl/⌘+B 切换。
 * 没选过时：窗口窄于 1400，并且在三栏的页面（课堂、练习、错题本）才默认收起；首页、建课、设置照常展开，新用户先看到文字。
 */
import { Book, BookOpen, Calendar, Gear, House, Plus } from '@gravity-ui/icons'
import { type CSSProperties, type ReactNode, useState, useSyncExternalStore } from 'react'
import { useAttemptsVersion } from '../../api/attempts'
import { useApi } from '../../api/hooks'
import { listMistakes } from '../../api/index'
import { providerName, useModelStatus } from '../../api/modelStore'
import { useCourses } from '../../api/store'
import type { Course } from '../../api/types'
import { type Route, link, routeKey } from '../../lib/router'
import { APP_NAME } from '../../lib/brand'
import { examWhen } from '../afterexam/rate'
import { showSampleMark } from '../../api/sample'
import { PublicTag } from '../public-courses/PublicMark'
import { UpdateNotice } from '../settings/UpdateCard'
import {
  Sidebar as SidebarRoot, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuBadge,
  SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarSelection, SidebarSelectionSlot, SidebarSeparator, SidebarTrigger,
} from '../ui/sidebar'
import OfflineEntry from '../offline/OfflineEntry'

/** 窗口宽度小于它时，三栏页的侧栏默认收起（1280、1366 宽的笔记本上给内容让位） */
const WIDE_QUERY = '(min-width: 1400px)'
const PREF_KEY = 'ecw.sidebar'
type Pref = 'open' | 'closed'

function readPref(): Pref | null {
  try {
    const v = localStorage.getItem(PREF_KEY)
    return v === 'open' || v === 'closed' ? v : null
  } catch {
    return null
  }
}

function writePref(v: Pref) {
  try {
    localStorage.setItem(PREF_KEY, v)
  } catch {
    /* 存不了就只管这一次 */
  }
}

function subscribeWide(cb: () => void) {
  const mq = window.matchMedia(WIDE_QUERY)
  mq.addEventListener('change', cb)
  return () => mq.removeEventListener('change', cb)
}
const wideNow = () => window.matchMedia(WIDE_QUERY).matches

/** 三栏、整页高度的页面：课堂、练习、错题本 */
const isWorkPage = (r: Route) => (r.page === 'course' && (r.tab === 'lesson' || r.tab === 'learn')) || r.page === 'mistakes'

/** [收起了没有, 设成收起 / 展开]：学生自己选过就按选的，没选过按窗口宽度和页面 */
function useCollapsed(route: Route): [boolean, (collapsed: boolean) => void] {
  const wide = useSyncExternalStore(subscribeWide, wideNow, () => true)
  const [pref, setPref] = useState<Pref | null>(readPref)
  const collapsed = pref ? pref === 'closed' : !wide && isWorkPage(route)
  const set = (c: boolean) => {
    const next: Pref = c ? 'closed' : 'open'
    setPref(next)
    writePref(next)
  }
  return [collapsed, set]
}

/** 一项导航；rail = 收起时的窄栏：只放图标，名字放进悬停提示和 aria-label */
function NavLink({ href, on, rail, label, badge, children }: { href: string; on: boolean; rail: boolean; label: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <SidebarMenuItem>
      <SidebarSelectionSlot />
      <SidebarMenuButton
        href={href} isActive={on} aria-current={on ? 'page' : undefined} aria-label={rail ? label : undefined} tooltip={label}
        className="relative data-active:border-transparent data-active:bg-transparent data-active:font-normal peer-not-empty/selection:bg-transparent! peer-not-empty/selection:font-medium! peer-data-departing/selection:font-medium!"
      >
        {children}
      </SidebarMenuButton>
      {badge}
    </SidebarMenuItem>
  )
}

/**
 * 课程名右边只放一个灰字（审查：两个标记会把课程名挤没）：离考试几天 / 今天 / 已考；
 * 转了补考、日期还不知道的写「补考」（估的日期不当成倒计时）；没有日期的示例课写「示例」（课程名里已经有「示例」就不写）
 */
function courseMark(c: Course): string | null {
  const w = examWhen(c, c.examAt)
  const n = w.days
  if (n !== null) return n > 0 ? `${n} 天` : n === 0 ? '今天' : '已考'
  if (w.makeup) return '补考'
  return showSampleMark(c) ? '示例' : null
}

function MistakeCount({ route }: { route: Route }) {
  // 每次换页面、每记下一次作答都重取（错题本里复测后数字马上变）；接口不可用时不显示
  const attempts = useAttemptsVersion()
  const { data } = useApi((s) => listMistakes({}, s), [routeKey(route), attempts])
  // 重取期间 data 是 undefined：沿用上一次的数字，不闪
  const [last, setLast] = useState(0)
  const fresh = data ? (data.counts.pending ?? 0) + (data.counts.stuck ?? 0) : null
  if (fresh !== null && fresh !== last) setLast(fresh)
  const n = fresh ?? last
  return n > 0 ? <SidebarMenuBadge className="font-normal text-muted-foreground">{n}</SidebarMenuBadge> : null
}

/** 左下角：AI 接上没有（和设置页共用 api/modelStore，保存、清除后马上变）。服务商写实际接的那家；测过用不了写「用不了」 */
function ModelStatus({ rail }: { rail: boolean }) {
  const store = useModelStatus()
  if (!store.status) return null
  const ok = store.ready && store.test !== 'failed'
  const name = providerName(store) ?? 'AI'
  const text = !store.ready ? '还没接上 AI' : store.test === 'failed' ? `${name} · 用不了` : `${name} · 已接上`
  const dot = <i className={`size-1.5 flex-none rounded-full ${ok ? 'bg-primary' : 'bg-foreground/30'}`} />
  if (rail) {
    return (
      <div className="flex justify-center pt-2 pb-1" title={text} role="img" aria-label={text}>
        {dot}
      </div>
    )
  }
  return (
    <div className="flex items-center gap-2 px-2 pt-1 text-xs text-muted-foreground">
      {dot}
      {text}
    </div>
  )
}

export default function Sidebar({ route }: { route: Route }) {
  const { courses, error, reload } = useCourses()
  const courseId = route.page === 'course' ? route.courseId : null
  const [rail, setRail] = useCollapsed(route)

  return (
    <SidebarProvider
      open={!rail}
      onOpenChange={(open) => setRail(!open)}
      className="no-print min-h-0 w-auto flex-none"
      style={{ '--sidebar-width': '232px' } as CSSProperties}
    >
      <SidebarRoot collapsible="icon" className="static h-full">
        <SidebarSelection />
        <SidebarHeader className="flex-row items-center justify-between pt-3">
          {!rail && (
            <a href={link.home()} className="px-2 text-[15px] font-semibold tracking-[0.02em]">
              {APP_NAME}
            </a>
          )}
          <SidebarTrigger className="text-muted-foreground aria-expanded:not-hover:bg-transparent aria-expanded:not-hover:text-muted-foreground" aria-label={rail ? '展开侧栏' : '收起侧栏'} aria-expanded={!rail} />
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarMenu>
              <NavLink href={link.home()} on={route.page === 'home'} rail={rail} label="今天">
                <House />
                <span>今天</span>
              </NavLink>
              <NavLink href={link.plan()} on={route.page === 'plan'} rail={rail} label="计划">
                <Calendar />
                <span>计划</span>
              </NavLink>
              <NavLink href={link.mistakes()} on={route.page === 'mistakes'} rail={rail} label="错题本" badge={!rail && <MistakeCount route={route} />}>
                <BookOpen />
                <span>错题本</span>
              </NavLink>
            </SidebarMenu>
          </SidebarGroup>
          {rail && <SidebarSeparator />}
          <SidebarGroup>
            <SidebarGroupLabel>课程</SidebarGroupLabel>
            <SidebarMenu aria-label="课程">
              {courses?.map((c) => {
                const mark = courseMark(c)
                return (
                  <NavLink key={c.id} href={link.course(c.id)} on={c.id === courseId} rail={rail} label={mark ? `${c.name}（${mark}）` : c.name}>
                    {rail ? (
                      <span className="w-4 text-center text-[13px] leading-none" aria-hidden>
                        {Array.from(c.name.trim())[0] ?? '课'}
                      </span>
                    ) : (
                      <Book />
                    )}
                    <span className="min-w-0 flex-1 truncate" title={c.name}>
                      {c.name}
                    </span>
                    {!rail && <PublicTag course={c} />}
                    {mark && <span className="flex-none text-xs whitespace-nowrap text-muted-foreground tabular-nums">{mark}</span>}
                  </NavLink>
                )
              })}
              {error && !courses && (
                <SidebarMenuItem>
                  <SidebarMenuButton className="text-xs text-destructive" tooltip="课程列表没取到，点这里重试" onPress={() => void reload()}>
                    {rail ? '重试' : '课程列表没取到，点这里重试'}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              <NavLink href={link.newCourse()} on={route.page === 'new'} rail={rail} label="新建课程">
                <Plus />
                <span>新建课程</span>
              </NavLink>
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter className="gap-0 pb-3">
          <SidebarMenu>
            <SidebarMenuItem><OfflineEntry rail={rail} /></SidebarMenuItem>
            <NavLink href={link.settings()} on={route.page === 'settings'} rail={rail} label="设置">
              <Gear />
              <span>设置</span>
            </NavLink>
          </SidebarMenu>
          <ModelStatus rail={rail} />
          <UpdateNotice rail={rail} />
        </SidebarFooter>
      </SidebarRoot>
    </SidebarProvider>
  )
}
