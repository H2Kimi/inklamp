# web：前端

Vite + React 19，全站使用 shadcn/ui（React Aria 底座、Vega 风格），组件在 `src/components/ui/`，配色在 `src/themes/mono/`（浅色暖纸墨蓝、深色暖暗琥珀）。独立的 `node_modules`，不在根 workspaces 里。**不要 `npm install`**。

```bash
cd web
npm run dev          # Vite（只监听 127.0.0.1:5173）；/api 和 /login 代理到 http://127.0.0.1:${API_PORT:-3170}
npm run build        # tsc -b && vite build（产物 dist/ 由后端托管）
npx oxlint           # 只允许一条旧警告：lib/rich.tsx
```

## 联调

最省事（随机端口、临时库、互不干扰，几个人可以同时开）：

```bash
node web/scripts/e2e-env.mjs <你的临时目录>   # 在后台跑；打印 VITE= / API= / DATA_DIR=，结束进程就一起关
```

它把 `.data/e2e-m0`（两门线代课 + 模型缓存）复制到 `<临时目录>/data`，起后端（`LLM_BUDGET_YUAN=0.2`、`EXTRA_ORIGINS` / `PUBLIC_URL` 指向 Vite）和 Vite（`--bypass-lock`：Vite 8 默认一个项目只许一个开发服务器）。登录链接里的码不打印。

playwright 里登录（不打印 token）：

```js
import { chromium } from 'playwright-core'
import { sessionCookie } from './web/scripts/e2e-env.mjs'
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await context.addCookies([sessionCookie(DATA_DIR)])
const page = await context.newPage()
await page.goto(`${VITE}/#/c/<courseId>/points`, { waitUntil: 'networkidle' })
```

真实使用时：根目录 `npm run dev:server` + `web/ npm run dev`，打开终端里的登录链接。截图有真题内容，只存临时目录。

## 目录与归属

```
src/
  App.tsx                外壳：路由 → 页面；需要登录整页；全局提示（sonner）
  api/
    client.ts            fetch 封装、ApiError、需要登录状态
    index.ts             每个接口一个函数（也 re-export 全部类型）
    types.ts             响应类型；领域类型 import type 自 packages/core/src/types.ts
    hooks.ts             useApi / useAction / useJobEvents
    store.ts             课程列表：useCourses / useCourse / reloadCourses
  lib/
    router.ts            hash 路由：useRoute / link.* / navigate / setQuery
    date.ts              本地时区的日期工具（倒计时、格式化）
    notify.ts            notifyError / notify（全局提示）
    rich.tsx             公式渲染 <Rich>（题干一律用它）
  components/
    ui.tsx               小部件：PageHeader、ActionBar、TierChip、Tag、Hits、StatusDot、PredictedScore、Coverage
    states.tsx           Loading / ErrorState / Empty
    shell/               侧栏、课程页头、需要登录、ErrorBoundary（外壳负责人）
    PackImport.tsx       从课程包导入（课程包负责人实现；建课页用）
  pages/
    Home.tsx  Plan.tsx  Mistakes.tsx  Settings.tsx  NewCourse.tsx
    Learn.tsx  Points.tsx  Sources.tsx  Pack.tsx      课程四个标签
```

页面负责人只改自己的页面文件（可以在 `pages/` 下加自己的子目录放组件）；要改 `api/`、`lib/`、`components/ui.tsx`、`components/shell/` 时找外壳负责人或在报告里写明。

## 路由（`lib/router.ts`）

| hash | 页面 | 组件和 props |
|---|---|---|
| `#/` | 首页 | `Home()` |
| `#/new` | 建课 / 导入课程包 | `NewCourse()` |
| `#/c/<id>`、`#/c/<id>/learn?point=&mode=` | 练习 | `Learn({ course, pointId?, mode? })` |
| `#/c/<id>/points` | 考点 | `Points({ course })` |
| `#/c/<id>/sources` | 资料 | `Sources({ course })` |
| `#/c/<id>/pack` | 课程包 | `Pack({ course })` |
| `#/plan` | 计划 | `Plan()` |
| `#/mistakes?course=&q=` | 错题本 | `Mistakes({ courseId?, questionId? })` |
| `#/settings` | 设置 | `Settings()`（底部保留 `<DemoLinks />`） |

```ts
const route = useRoute()                         // { page, courseId?, tab?, name?, query }
<a href={link.learn(id, { point, mode: 'teach' })}>…</a>
navigate(link.points(id))                        // 加一条历史；{ replace: true } 不加
setQuery({ point: pid, mode: 'practice' })       // 只改当前查询参数（默认 replace）；值为 null 删掉
link.home() / newCourse() / course(id, tab?, query?) / learn / points / sources / pack / plan() / mistakes({ course, q }) / settings()
```

换页面（不含 query）时 `<main>` 重新挂载、滚动回顶；只改 query 不会重挂载，页面自己响应 props 变化。

## 外壳约定

- 课程页由外壳取课程（`useCourse`）并画页头（名字、考试日期、倒计时、基础、四个标签），页面拿到的 `course` 一定存在；课程不存在、加载中、出错外壳都处理了。
- `<main>` 默认 `overflow-auto px-8 pt-6 pb-10`；**练习和错题本**是整页高度（`flex flex-col overflow-hidden pb-6`），页面根元素用 `min-h-0 flex-1`，内部自己分栏滚动。
- 建课、导入、改课程名 / 考试时间 / 基础、删课、分析完成后调 `reloadCourses()`，侧栏和页头跟着更新。
- 侧栏错题本数字 = pending + stuck，每次换页面自动重取。
- 每个页面都要有加载中、空、出错三种状态：用 `components/states.tsx`。
- 页面渲染崩了只换掉页面区（ErrorBoundary），侧栏还能用。

## 数据层

```ts
import { getPoints, addOverrides, type PointView } from '../api'   // 函数和类型都从 api/index 拿

// 读：依赖变了自动重取并取消上一次；deps 变化的那一帧 data 就是 undefined，不会闪旧数据
const { data, error, loading, reload, setData } = useApi((signal) => getPoints(course.id, signal), [course.id])
// enabled: false 时不请求：useApi((s) => getPointPractice(id, pid!, s), [id, pid], { enabled: !!pid })

// 写：出错自动弹全局提示（silent: true 不弹，自己显示 act.error）；run 不会 reject，出错返回 undefined
const act = useAction((ops: Override[]) => addOverrides(course.id, ops), { onSuccess: (p) => setData(p) })
<Button isPending={act.pending} onPress={() => act.run([{ op: 'rename', pointId, name }])}>保存</Button>

// 分析进度：先 SSE，断线退回每 1.5 秒轮询；结束后自动关闭并取一次最终全貌，onDone 只调一次
const { job, logs, via, done, error } = useJobEvents(jobId, { onDone: () => { reload(); void reloadCourses() } })
```

- 错误一律是 `ApiError`：`message`（后端的中文 error，直接给用户看）、`status`（0 = 连不上服务）、`data`（原始 JSON，例如练习接口的 `mergedInto`）。
- 任意接口 401 → 整页「需要登录」，页面不用管。
- 没人接住的 Promise 错误也会弹全局提示；自己想提示用 `notifyError(e)`。
- 时间都按本地时区显示：`lib/date.ts` 的 `formatDay`、`formatDateTime`、`daysUntil`、`examCountdown`、`todayStr`。考试日期可能是 `null`（还不知道）。

接口函数（`api/index.ts`，GET 的最后一个参数是 `AbortSignal`）：

| 分组 | 函数 |
|---|---|
| 系统 | `getHealth()`、`getLlmUsage(courseId?)`、`logout()` |
| 课程 | `listCourses()`、`createCourse(body)`、`getCourse(id) → { course, latestJob }`、`updateCourse(id, patch)`、`deleteCourse(id)` |
| 资料 | `uploadSources(id, files, role?) → { sources, errors }`、`listSources(id)`、`getSource(id, sid) → { source, pages }`、`setSourceRole(id, sid, role)`、`deleteSource(id, sid)` |
| 任务 | `startAnalyze(id, { reextract? }) → Job`、`listJobs(id)`、`getJob(jobId)`、`resumeJob(jobId)`、`cancelJob(jobId)`、`jobEventsUrl(jobId)` |
| 考点 | `getPoints(id) → PointsPayload`、`listOverrides(id)`、`addOverrides(id, op \| op[]) → PointsPayload & { seqs }`、`deleteOverride(id, seq) → PointsPayload` |
| 试卷题目 | `listPapers(id)`、`listQuestions(id, { paperId?, pointId? })` |
| 学习 | `getPointPractice(id, pid) → PracticePayload`、`submitAttempt(id, AttemptInput) → AttemptResult`、`listAttempts(id, limit?)`、`markTaught(id, pid)`、`getMastery(id)`、`getForecast(id)`、`getPlan(PlanQuery?) → DayPlanView`、`listMistakes({ courseId?, status? }) → { items, counts }` |
| 核算变式 | `verifyAnswer(spec, input)`、`listVariantFamilies()`、`getVariant(family, seed?)`、`variantQuestionId(family, seed)` |
| 课程包 | `packUrl(id)`、`fetchPack(id) → { blob, fileName }`、`downloadPack(id)`、`inspectPack(file) → { manifest, counts }`、`importPack(file, { name?, examAt?, base? }) → { course, counts }` |

响应形状的细节见 `api/types.ts` 和 `server/README.md`。
