/**
 * 外壳：侧栏 + 页面区。路由见 lib/router.ts；没登录时整页显示「需要登录」。
 * 页面区（main）默认可滚动（pb-10）；课堂、练习和错题本是整页高度（flex 列、不滚动，页面自己分栏滚动）。
 * 模拟冲刺的考场（#/c/<id>/mock?m=…&exam=1）全屏：不要侧栏、课程页头和页面边距，只有卷面、倒计时、答题卡。
 */
import { lazy, Suspense, useEffect } from 'react'
import { rememberLaunch, useNeedLogin } from './api/client'
import { getLaunch } from './api/launch'
import { reloadCourses, useCourse } from './api/store'
import CourseHeader from './components/shell/CourseHeader'
import AfterExamBanner from './components/afterexam/AfterExamBanner'
import ErrorBoundary from './components/shell/ErrorBoundary'
import NeedLogin from './components/shell/NeedLogin'
import Sidebar from './components/shell/Sidebar'
import { Button } from './components/ui/button'
import { Toaster } from './components/ui/sonner'
import { Empty, ErrorState, Loading } from './components/ui/states'
import { type LearnMode, LEARN_MODES, type Route, link, navigate, routeKey, useRoute } from './lib/router'

// 各页面按需加载（主包只留外壳）
const Home = lazy(() => import('./pages/Home'))
const Learn = lazy(() => import('./pages/Learn'))
const Lesson = lazy(() => import('./pages/Lesson'))
const Mock = lazy(() => import('./pages/Mock'))
const Mistakes = lazy(() => import('./pages/Mistakes'))
const NewCourse = lazy(() => import('./pages/NewCourse'))
const Pack = lazy(() => import('./pages/Pack'))
const Plan = lazy(() => import('./pages/Plan'))
const Points = lazy(() => import('./pages/Points'))
const Settings = lazy(() => import('./pages/Settings'))
const Sources = lazy(() => import('./pages/Sources'))
const Sheet = lazy(() => import('./pages/Sheet'))
const OnePage = lazy(() => import('./pages/OnePage'))
const AfterExam = lazy(() => import('./pages/AfterExam'))
const FirstSteps = lazy(() => import('./pages/FirstSteps'))
const ExamRetest = lazy(() => import('./pages/ExamRetest'))

/** 模拟冲刺的考场：全屏 */
function isExam(r: Route): boolean {
  return r.page === 'course' && r.tab === 'mock' && !!r.query.exam && !!r.query.m
}

function isFullHeight(r: Route): boolean {
  if (r.page === 'course') return r.tab === 'learn' || r.tab === 'lesson' || isExam(r)
  if (r.page === 'mistakes') return true
  return false
}

function NotFound() {
  return <Empty title="没有这个页面" action={<Button onPress={() => navigate(link.home())}>回到今天</Button>} />
}

function CourseRoute({ route }: { route: Extract<Route, { page: 'course' }> }) {
  const { course, error, notFound } = useCourse(route.courseId)
  if (!course) {
    if (notFound) return <Empty title="这门课不存在" action={<Button onPress={() => navigate(link.home())}>回到今天</Button>} />
    if (error) return <ErrorState error={error} onRetry={() => void reloadCourses()} />
    return <Loading />
  }
  const mode = (LEARN_MODES as readonly string[]).includes(route.query.mode ?? '') ? (route.query.mode as LearnMode) : undefined
  if (isExam(route))
    return (
      <ErrorBoundary key={routeKey(route)}>
        <Suspense fallback={<Loading className="flex-1" />}>
          <Mock course={course} mockId={route.query.m} exam />
        </Suspense>
      </ErrorBoundary>
    )
  return (
    <>
      <CourseHeader course={course} tab={route.tab} />
      {route.tab !== 'first-steps' && route.tab !== 'retest' && <AfterExamBanner courseId={course.id} tab={route.tab} />}
      <ErrorBoundary key={routeKey(route)}>
        <Suspense fallback={<Loading className={route.tab === 'learn' || route.tab === 'lesson' ? 'flex-1' : undefined} />}>
        {route.tab === 'lesson' && <Lesson course={course} lessonId={route.query.l || undefined} />}
        {route.tab === 'learn' && <Learn course={course} pointId={route.query.point || undefined} mode={mode} />}
        {route.tab === 'points' && <Points course={course} />}
        {route.tab === 'sources' && <Sources course={course} />}
        {route.tab === 'pack' && <Pack course={course} />}
        {route.tab === 'sheet' && <Sheet course={course} />}
        {route.tab === 'onepage' && <OnePage course={course} />}
        {route.tab === 'afterexam' && <AfterExam course={course} />}
        {route.tab === 'first-steps' && <FirstSteps course={course} />}
        {route.tab === 'retest' && <ExamRetest course={course} />}
        {route.tab === 'mock' && !route.query.m && (
          <div className="mx-auto mb-3 max-w-[960px] text-right">
            <a className="text-sm underline underline-offset-4" href={link.firstSteps(course.id)}>必考题「第一步」快看</a>
          </div>
        )}
        {route.tab === 'mock' && <Mock course={course} mockId={route.query.m || undefined} />}
        </Suspense>
      </ErrorBoundary>
    </>
  )
}

function Page({ route }: { route: Route }) {
  switch (route.page) {
    case 'home':
      return <Home />
    case 'new':
      return <NewCourse />
    case 'course':
      return <CourseRoute route={route} />
    case 'plan':
      return <Plan />
    case 'mistakes':
      return <Mistakes courseId={route.query.course || undefined} questionId={route.query.q || undefined} questionCourseId={route.query.qc || undefined} />
    case 'settings':
      return <Settings />
    default:
      return <NotFound />
  }
}

export default function App() {
  const needLogin = useNeedLogin()
  const route = useRoute()
  const key = routeKey(route)

  // 启动方式先记下来：服务关掉以后「连不上」的提示要按它说（便携版说再双击「启动」）
  useEffect(() => {
    getLaunch().then(
      (r) => rememberLaunch(r.launch),
      () => {},
    )
  }, [])

  if (needLogin) return <NeedLogin />
  const exam = isExam(route)

  return (
    <div className="flex h-screen flex-col print:block print:h-auto">
      <div className="flex min-h-0 flex-1 print:block">
        {!exam && <Sidebar route={route} />}
        <main
          key={key}
          className={`min-w-0 flex-1 print:overflow-visible print:p-0 ${exam ? 'flex flex-col overflow-hidden' : isFullHeight(route) ? 'flex flex-col overflow-hidden px-8 pt-6 pb-6' : 'overflow-auto px-8 pt-6 pb-10'}`}
        >
          <ErrorBoundary key={key}>
            <Suspense fallback={<Loading className={isFullHeight(route) ? 'flex-1' : undefined} />}>
              <Page route={route} />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      <Toaster />
    </div>
  )
}
