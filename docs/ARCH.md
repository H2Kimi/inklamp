# 开发约定与模块契约（M0 + M1 地基）

本文件规定代码怎么组织、各模块对外暴露什么，让几个人（或代理）能并行开发。

## 仓库结构

```
packages/core/src/
  types.ts          共用类型（契约）。只加不改，改了在本文末尾「契约变更」记一笔
  index.ts          汇总导出
  ingest/           资料解析：docx / pptx / pdf / txt / md / 图片 / 老格式
  math/             有理数线代内核、答案核算、母题变式生成
  llm/              OpenAI 兼容客户端：缓存、校验重试、用量与花费上限
  extract/          逐题提取、归并考点、统计分层、学生修正覆盖层
  learner/          掌握度模型（FSRS + 考试日）、排程、预计卷面分、学习入口
server/src/         本地后端：SQLite、接口、后台任务、安全、课程包
web/                前端（Vite + React + shadcn/ui，独立 node_modules，不在 workspaces 里）
eval/               评测脚本与报告（reports/ 下）
fixtures/private/   真实试卷等，只留本地，已在 .gitignore
```

## 通用约定

- **运行时**：Node 24，直接运行 `.ts`（类型擦除）。只用可擦除语法：不要 `enum`、`namespace`、构造函数参数属性；相对导入写全扩展名 `./foo.ts`；类型导入用 `import type`。
- **测试**：`node:test` + `node:assert/strict`，测试文件和源码放一起，命名 `*.test.ts`。根目录 `npm test` 跑全部，`npm run typecheck` 做类型检查（tsc 7）。单个模块：`node --test "packages/core/src/math/**/*.test.ts"`（Node 24 下直接传目录会被当成模块入口，报 MODULE_NOT_FOUND，必须写 glob）。`eval/` 下的测试不在 `npm test` 里，单独跑 `node --test "eval/**/*.test.ts"`。
- **依赖**：已装好 jszip、fast-xml-parser、unpdf、zod（core），hono、@hono/node-server（server），typescript、@types/node（根）。**开发期间不要运行 `npm install`**（几个人同时装会把 lockfile 搞坏）。缺依赖就先不用，在报告里写明。不要引入需要本地编译的原生模块。
- **git**：只读命令可以用（status/diff/log）；不要 commit、checkout、stash、reset。统一由协调者提交。
- **写文件范围**：只改自己负责的目录（见下）。需要改 `types.ts` 时只加可选字段或新类型，并在本文末尾记录。
- **中文**：注释、报告、用户可见文字用中文；标识符用英文。
- **模型 Key**：在根目录 `.env`（`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`）。读取用 `process.loadEnvFile?.()` 或 `node --env-file`。**不要把 Key 打印、写进日志或报告。**
- **花费**：账户余额有限。开发期间所有真实模型调用合计不超过 **¥3**；一律走缓存（同样的输入第二次不花钱）；花费以调用前后 `GET /user/balance` 的差额为准。
- **可用模型**：`deepseek-flash`（V4.1-Flash，支持图片输入，便宜，默认用它）、`deepseek-v4-pro`（更强，只在必要时用）。接口是 OpenAI 兼容的 `/chat/completions`。

## 模块契约

### ingest（`packages/core/src/ingest/`）

```ts
parseFile(buf: Uint8Array, fileName: string, opts?: { role?: SourceRole }): Promise<SourceDoc>
sha256Hex(buf: Uint8Array): string
ommlToLatex(ommlXml: string): string            // 一个 <m:oMath> 片段 → LaTeX（不带 $）
detectGarbled(text: string): boolean
readExamHeader(text: string): ExamHeader         // 从卷头文字读考试形式、时长、学年等
convertLegacyOffice(path: string, outDir: string): Promise<string | null>  // 有 soffice 就转，没有返回 null
```

- docx：读 `word/document.xml`，段落 → Block；`m:oMath`/`m:oMathPara` 转 LaTeX，至少支持分式、上下标、根式、定界符、矩阵/行列式（`m:d` 包 `m:m` 时按括号输出 `pmatrix`/`vmatrix`/`bmatrix`）、求和积分、重音、函数名、常见 Unicode 符号到 LaTeX 命令的映射。
- pptx：按 `ppt/presentation.xml` 的 `p:sldIdLst` 顺序取幻灯片（不是文件名顺序），读每页文字和备注；页内 OMML 公式同样转 LaTeX；图片记为 `image` 块。
- pdf：unpdf 逐页取文字；按字数和乱码判断 `needsVision`。暂不做页面渲染成图片。
- 老格式 `.ppt/.doc`：`kind = 'legacy_office'`，写 warning；有 soffice 时可转换。
- 金标准：`fixtures/private/linear-algebra/docx/*.docx` 是从 `papers.json`（人工转录）生成的，解析结果应能还原出 `papers.json` 里的题干和公式。

### math（`packages/core/src/math/`）

```ts
type Q = { n: bigint; d: bigint }                // 约分后的有理数，d > 0
q(x: Rational | number | bigint): Q;  qs(x: Q): Rational
det(M: Q[][]): Q
rref(M: Q[][]): { R: Q[][]; pivots: number[]; rank: number }
inverse(M: Q[][]): Q[][] | null
solveLeft(A: Q[][], B: Q[][]): Q[][] | null        // 解 AX = B
cofactorRowCombination(D: Q[][], row: number, coeffs: Q[]): Q   // Σ k_j A_{row,j}
nullspace(A: Q[][]): Q[][]
charPoly(M: Q[][]): Q[];  rationalEigenvalues(M: Q[][]): Q[]
toLatexMatrix(M: Q[][], env?: 'pmatrix' | 'vmatrix' | 'bmatrix'): string
parseMatrixInput(s: string): Q[][]               // 接受 "1,0;0,0;2,1"、换行分隔、或 LaTeX 矩阵
verifyAnswer(spec: AnswerSpec, input: string): { ok: boolean; normalized: string; reason?: string }
// 母题变式（同一 seed 结果相同；答案由代码算出，不靠模型）
variantMatrixEquation(seed: number): { stem: string; answer: AnswerSpec; params: object }
variantMaxIndependentSet(seed: number): { stem: string; answer: AnswerSpec; params: object }
variantCofactorCombination(seed: number): { stem: string; answer: AnswerSpec; params: object }
```

已知答案（用来写测试）：2024–25 卷 D 的行列式为 −282；把第 3 行换成 (4,−1,2,0) 得 33，误换第 3 列得 123；三套卷矩阵方程的 X 分别为 [[1,7],[0,11],[1,−8]]、[[23,13],[40,23],[13,8]]、[[0,−1],[1,8],[0,−3]]；2024–25 极大无关组为 α1,α2,α4，α3=−α1−α2，α5=α1+α2+α4。

### llm（`packages/core/src/llm/`）

```ts
createLlmClient(opts: {
  apiKey: string; baseUrl: string; defaultModel?: string
  cacheDir: string            // 例：.data/cache/llm
  budgetYuan?: number         // 本进程累计花费上限，超出抛 BudgetExceededError
  fetchImpl?: typeof fetch    // 测试时注入假实现
}): LlmClient
```

缓存键 = sha256(step + promptVersion + model + system + user)。校验失败把错误原因追加给模型重试，最多 2 次。处理 429/5xx 退避重试；401/402 直接报错。记录每次用量。单元测试全部用假 fetch，不花钱。

### extract（`packages/core/src/extract/`）

```ts
extractPaper(llm: LlmClient, input: { sourceId: string; fileName: string; text: string; header?: ExamHeader }): Promise<Paper>
mergePoints(llm: LlmClient, papers: Paper[], opts?: { outlineText?: string; existing?: ExamPoint[] }):
  Promise<{ points: ExamPoint[]; assignment: Record<string, string> }>   // questionId → pointId
computeStats(points: ExamPoint[], papers: Paper[]): ExamPoint[]         // 纯代码：出现次数、分值、题型、分层
tierFor(stats: ExamPointStats, outlineFlag?: 'must' | 'exclude'): Tier
applyOverrides(points: ExamPoint[], assignment: Record<string, string>, overrides: Override[]):
  { points: ExamPoint[]; assignment: Record<string, string> }
```

分层规则（先这样，写成可配置）：划重点说不考 → none；划重点说必考 → must；所有卷都出现 → must；出现在至少一半的卷 → key；出现过 → low；从没出现 → none。考频和分值由代码算，模型只负责提取和归类。加入新卷子时，已有考点的 ID 不能变（新题先尝试挂到已有考点）。

### learner（`packages/core/src/learner/`）

```ts
initMastery(p: { pointId: string; courseId: string; w: number; examAt: string; base: Base }): MasteryState
retrievability(s: MasteryState, at: Date): number
onAttempt(s: MasteryState, a: Attempt, now: Date): { state: MasteryState; followUps: { kind: 'retest_today' | 'check_prereq' | 'park'; at?: string }[] }
probAtExam(s: MasteryState): number
forecast(courseId: string, states: MasteryState[]): ScoreForecast
planDay(input: {
  date: string; budgetMin: number
  courses: { id: string; examAt: string; weight?: number; passOnly?: boolean }[]
  states: MasteryState[]; bedtime?: string
}): DayPlan
entryFor(base: Base): 'teach_first' | 'choose' | 'pretest_first'
```

规则见 PLAN.md 3.5–3.7：只有作答更新记忆；猜对算未稳；很有把握却答错要当天复测；计算失误不重置概念记忆；当天错 2 次暂停到次日；连对 3 次且至少隔 2 小时才进复习；增益 = w × 考试时记得的概率提升 ÷ 时间；剩余 ≤3 天先取舍并给出放弃清单和预计少几分。

### server（`server/src/`，第二阶段）

Hono + `@hono/node-server`，`node:sqlite`，数据在仓库根 `.data/`（`app.db` + `files/` + `cache/`，目录 0700、库文件 0600）。只监听 127.0.0.1；校验 Host、Origin；页面不发凭证，启动时（和 `npm run link`）在终端打印一次性登录链接，打开后才下发 HttpOnly、SameSite=Strict 的会话 cookie（M1-A 起，见下方契约变更）。后台任务存表、可续跑，进度用 SSE 推。课程包导出导入（jszip）。接口清单由实现者在 `server/README.md` 里写清。

## 契约变更

（有改动在这里按「日期 · 模块 · 改了什么」记录）

### 2026-12-03 · M3-X 考前 24 小时

- 首页和排程共用 `learner/exam-eve.ts` 的本地时间窗。只有日期时覆盖前一日和考试日，有时刻时覆盖开考前实际经过的 24 小时，右端点进入考后。未确定的补考日期继续按未定处理。
- 服务端给排程提供生效的 `mustCount`。窗口内只安排复测和 `first_steps`。速览项属于整门课，`pointId` 为空、`gain` 为零。它占当天预算，逐日上课和做题的预估只统计原有学习动作，浏览不会改变掌握度。
- 新的只读课程接口 `exam-eve` 提供三行数量和用时，`first-steps` 按生效必考点返回同一道题的题干、步骤和答案。认得母题用固定种子核算，否则只读有依据的往年题解，缺失返回 `example: null`。首页和冲刺页共用 `#/c/<id>/first-steps`，考前复测走 `#/c/<id>/retest`。详见[实现与走查](M3X.md)。

### 2026-12-03 · M3-W 课堂开场原题与段末过关

课程表可预览本课的往年原题。开课时把原卷题号、所属考点、题面、出处和核对依据一并存入会话，重开优先沿用仍然合格的原题。只有学生上传的往年卷参加选择。公开的 `anchor` 只含 `stem` 和 `source`，旧会话兼容字段缺省。

课堂提示词升为 `lesson-turn-v13`。有开场原题的会话先核对整轮，再发正文。末段使用原卷题号判分，卷面评分要点可用于有原文证据的主观题评阅。已公开讲过解法时使用同母题的新数字。题卡可标记 `original` 或 `variant`，下课结果的 `anchorSolved` 只认有效整题作答。未完成的题沿用课堂复测。[选题、实测与费用](M3W.md)

### 2026-12-03 · M3-V 新功能要在 e2e 里加一步

改动学生操作、页面路由或跨模块的数据交接时，在 `e2e/journey.test.ts` 的相应位置加一步，或补上已有步骤的断言。用真实登录和请求留下作答、进度或文件，再从学生下一步会打开的页面或接口读回。页面检查要等到有实际内容，失败要能指出卡在哪一步、学生看到了什么。

走查只用公开或自编资料。新模型步骤在 `e2e/fake-model.ts` 登记正式提示词及版本，复用本机的兼容服务。CI 要求 Chrome 实际运行。桌面出包还要从包内完成登录、导入公共课和第一轮讲解。运行方法和破坏实验见[主流程走查记录](M3V.md)。

### 2026-12-03 · M3-S 模拟课堂讲解的事实核对

- 模拟课堂下课后，`sim_facts` / `讲解事实-1` 以 `gpt-6.2-astra` 审完每一轮新正文。核对依据为本课目标和分段计划、程序算好的例题及步骤、已展示的图数据和会话保存的资料摘录。评测从临时课堂库内读取摘录，模拟学生仍只接收课堂展示的内容。
- 机器报告每次会话新增 `facts: { turn, quote, reason, correction, severity }[]`。严重程度为「错误」或「可疑」，仅前者计入 `counts.facts`，同一轮至多计一次。十个人设均以零事实错误为门槛。统计保留所有旧项命中，基线可用 `reviewedLeaks` 逐字登记已复核的泄题证据。
- 课堂老师与模型学生默认用 Sol，两种审稿共用 Astra。角色、所选型号、输入和输出上限随调用指纹核对，录制共用 `EVAL_BUDGET` 和本地缓存。四科校准回放纳入根测试。盲审标准、现场数字、原话复核及费用见[讲解事实核对报告](M3S.md)。

### 2026-12-03 · M3-U 课堂核对标记和判分来源

课堂回合完成时，老师正文附带 `verified: { start, end, reason }[]`。位置是最终 `turn.text` 的 UTF-16 半开区间，包含公式定界符。依据来自本段例题、刚讲评的原题、已核对的口答算式，或本轮图数据。制图改写在生成文字时记录位置，删题面、加进度提示后按原位置投影。旧回合读作空数组。

学生回合的 `check.source` 和老师回合的 `meta.source` 区分程序核算与老师判定。新字段存入原有回合的元数据。私有算式留在题目状态，判分来源在公开回执上组装，供老师续讲的历史和录制指纹继续使用原格式。[规则与复核记录](M3U.md)

### 2026-12-03 · M3-O 全课程课堂走查

课堂回合提示词升级到 `lesson-turn-v11`。模型生成的数值口答与单步在分配题号前核对题面或私有算式。识记段的网页先听讲解，再以 `next` 单独出题。图旁独立题保留自己的条件。当前待答题、未展示的小步和新题判据决定哪些内容可以发送。

网页每次点击使用独立的 `Idempotency-Key`，重发取原回执。课堂库在学生回合的元数据里存提交编号和当时的公开进度，沿用原表。暂缓与生成下一段分两步落库。小结连续三次校验失败时，从已过关段的标题和目标写回。旧课程包和没有提交编号的客户端仍可用。[走查与实测](M3O.md)

### 2026-12-01 · M0 收尾（全部只增不减，老调用方式照常可用）

**types.ts**
- `AnswerSpec` 新增 `{ type: 'independent_set'; vectors: Rational[][]; value?: string }`：极大无关组＋表示式，任意一组正确的极大无关组配正确表示式都算对；`value` 是一种标准写法（展示用）。`variantMaxIndependentSet` 的答案改为这种类型（原来是固定主元列的 `text`）。

**ingest**
- `convertLegacyOffice(path, outDir, opts?: { timeoutMs?; sofficePath?; target? })`，第三个参数可选。
- 契约外多导出：`detectKind`、`analyzeGarbled`、`findSoffice`、`normalizeLatex`、`extractFormulas`、`listFormulas`、`unicodeMathToLatex`、`eqFieldToLatex`。
- 块的约定：`order` 每页从 1 开始；heading 的 text 不带 `#`（`SourcePage.text` 里才有 Markdown 标记）；image 块 text 为 `![alt](包内路径)`；填空横线写 `____`；MathType 写 `[公式]` 并给 warning；表格写 Markdown 表格（公式里的 `|` 换成 `\vert`）；备注 `kind='notes'`、`from='notes'`；整段只有公式的段落 `kind='formula'`、`from='omml'`、text 为 `$$…$$`。
- `parseFile` 遇到损坏、不支持、压缩炸弹（单个部件解压超过 20 MB、读过的部件合计超过 100 MB、条目超过 1 万个）都不抛异常，返回空的 pages/blocks 加 warning；只有 role 未填或为 `past_paper` 时填 header。
- 建议（未改 types.ts）：给 `SourcePage` 加 `mathHeavy?: boolean`，让 extract 把公式被拉平的 PDF 页送视觉识别。

**math**
- `cofactorRowCombination` 的 row 从 0 开始；`charPoly` 返回 det(λE−M) 从最高次到常数项的系数（首项 1）；`rationalEigenvalues` 按重数重复、升序；`nullspace` 返回向量列表（自由变量依次取 1），只有零解时返回 `[]`；`solveLeft` 只在解唯一时返回 X。
- `q()` 额外接受 Q 对象和表达式字符串（如 `"\frac{1}{2}"`）。分子或分母超过 8192 位（约 2466 位十进制）抛 `RangeError('数太大…')`。
- 变式返回 `Variant<P>`，`params` 有具体接口（`MatrixEquationParams` / `MaxIndependentSetParams` / `CofactorCombinationParams`），只含 number 和 string，带 `family`、`seed`、`answerContent`；代数余子式变式的行号字段 `rowNo` 从 1 开始。
- 契约外导出：`verifyIndependentSet`、`parseLinearRelations` / `formatLinearRelations`、`parseVectorList`、`extractLatexMatrices`、`createRng`，以及 Q 运算和矩阵工具函数。

**llm**
- 缓存键在设置了 `thinking` 时把它也算进去：sha256(JSON[step, promptVersion, model, system, user, thinking?])。
- `createLlmClient` 返回 `LlmClientExt`（多 `usage()`、`spentYuan()`）；选项新增 `prices / fallbackPrice / thinking / jsonMode / maxTokens / maxValidationRetries / maxHttpRetries / backoffBaseMs / timeoutMs / sleep / onUsage / log / initialSpentYuan`。
- `budgetYuan` 改为**累计**上限：`initialSpentYuan`（之前已花的钱）+ 本进程花费。每次请求前按「输入估算 + max_tokens 用满的输出」预留，不再只预留输入。
- 调用失败抛出的错误上带 `costYuan`（失败前已经花掉的钱）。
- 建议（未改 types.ts）：`LlmJsonRequest` 加 `thinking?: 'disabled'|'enabled'|'low'|'high'|'max'`；现在用 llm 模块的 `ChatJsonRequest` 扩展。

**extract**
- `extractPaper(llm, input, opts?: { stepSuffix?; thinking?; model?; maxTokens? })`；`Paper.id = sourceId`；卷头没写总分时 `scoreCheck.expected` 取各大题「共 x 分」之和。
- 提取提示词里**不再放文件名**（promptVersion 升到 `extract-paper-v2`），缓存键不随文件名变；学年、期末/补考看不出时由代码用文件名兜底。
- `mergePoints` 的 opts 增加 `stepSuffix / thinking / model / stemChars / samples`；返回值多一个 `outline: Record<pointId, 'must'|'exclude'>`（本次模型根据划重点给的标记）。落库时只写这里的标记，不要从 `points[].outlineFlag` 读（那里可能是调用方传进来的、已应用学生修正的标记）。`papers` 应传课程里的全部卷子。
- `computeStats / tierFor` 增加可选参数 `rules`（`mustRatio=1, keyRatio=0.5`）；`applyOverrides` 增加可选参数 `papers`（传了就按卷子重算统计）和 `rules`。**不传 papers 时合并后的出现卷数只是下界，分层可能偏低**；需要准确分层就传 papers（server 一直传）。
- `applyOverrides` 的 merge：划重点标记只继承「必考」，不再继承「不考」。

**learner**
- `MasteryState` 之外的扩展字段定义在 `learner/mastery.ts` 的 `LearnerExtra`：`base / prior / lastContactAt / taughtAt / spacedOk / wrongDay / wrongToday / slips / secLog / newDay / touchDay / touchesToday`。**存储时必须原样保存整个对象**，否则「当天答错 2 次暂停」「连对里至少隔 2 小时」「每天新学上限」「同一考点当天检索次数」会失效。
- `onAttempt(s, a, now, opts?: { slowSec?; w? })`；新增 `onTaught(s, now)`。
- 冷做（预测试）答对且有把握：跳过讲解，进 learning、连对记 1，之后照常「连对 3 次且至少隔 2 小时」才进 review（原来直接进 review）。冷做很有把握却答错：发 `retest_today`（原来不发）；仍不扣分、不计当天答错。
- `forecast(courseId, states, opts?: { totalScore? })`：结果限制在 0 到卷面总分（传了用它，不传用 Σw），不再硬截 100。
- `planDay` 输入新增 `startTime? / now? / courses[].passLine?（默认 60）/ courses[].newCap? / recent?: { courseId, minutes, endAt }`；输出是 `DayPlan` 的超集（`items[].start`、`horizons`）。同一天重排时，新学上限和检索次数从状态里的 `newDay / touchDay / touchesToday` 接着数，连续 50 分钟从 `recent` 接着算。

**server**
- `LLM_BUDGET_YUAN` 改为这个数据目录累计的上限（启动时从 `llm_calls` 汇总已花的钱），重启不再重置；失败调用的花费也记进 `llm_calls`。
- `GET /api/plan` 的及格线按卷面总分 × 0.6 传给排程；预计分按卷面总分截断。
- 安全边界：token + Origin 只防浏览器里的跨站页面。能读数据目录的同用户进程本来就能读到 `.data/app.db` 和 `.env` 里的 Key，不在防护范围内；**同机其他系统用户、本机其他端口的 Web 服务**能拿到 token（任何不带 cookie 的页面请求都会下发同一个 token，cookie 也不按端口隔离），目前不防。要防需要改成启动时打印一次性登录链接，和前端一起做（见 DEV-REPORT-M0「下一步」）。

### 2026-12-01 · M1-A（前端接真实接口 + 归并粒度 + 一次性登录链接；全部只增不减，types.ts 没改）

**math**
- 新导出 `VARIANT_FAMILIES`（每项 `{ family, label, keywords: RegExp[], make(seed) }`）、`variantFamily(id)`、`familiesIn(text)`，类型 `VariantFamily`、`VariantFamilyId`。母题清单（含中文名 label）只在这里维护一份，后端的 `/api/math/variants` 和练习数据的 `variants` 都从这里取；`matrix_equation` 的 label 统一为「矩阵方程」。
- `familiesIn` 按考点名、别名、题干里的中文关键词匹配母题；不认识的课程返回空数组（不只认线代）。

**extract**
- `mergePoints` 的 opts 新增 `granularity?: { remedy?: 'split'|'resample'|'off'; maxResamples?; shareLimit? } | false`，**默认开启**（等于 `{ remedy: 'split' }`）。模型第一次结果出来后，代码按卷面结构做粒度检查（同一套卷两道以上大题落进同一个考点；单个考点卷面分占比超过 20% 且含两道以上大题；考点数低于 max(总题数/4, 0.6×单卷题数)）；触发时对可疑考点做一次定向拆分（只在原考点内部拆），惩罚分更低才采用，拆分失败沿用原结果，不让归并失败。增量加卷（传了 `existing`）只检查这次新建的考点。`false` 等于以前的行为（只调一次）。
- `MergeResult` 新增 `calls: MergeCall[]`（本次全部模型调用：step、kind、cached、costYuan、usage）和 `granularity?: GranularityReport`（scope、range、before、remedy、candidates、chosen、final、error?）。
- 新的模型步骤：定向拆分 `merge_split[:后缀]`（promptVersion `merge-split-v1`，`PROMPT_VERSIONS.merge_split`，课程包 manifest 的 promptVersions 因此多一项）；换采样 `merge_points[:后缀]#g2`、`#g3`。`merge_points` 仍是 `merge-points-v4`，提示词一字未改，已有缓存照常命中。
- 新导出：`checkGranularity`、`estimatePointRange`、`largeQuestionIds`、`LONG_RESPONSES`、`DEFAULT_SHARE_LIMIT`、`applySplit`、`buildSplitUser`、`makeSplitValidator`、`buildMergeUser`，类型 `GranularityOptions`、`GranularityReport`、`MergeCall`、`GranularityCheck`、`GranularityCheckOptions`、`GranularityIssue`、`GranularityQuestion`、`PointRange`、`SplitGroup`。

**server**
- 登录改成一次性链接：页面和静态文件不再下发 token；`/api/*` 没有有效 cookie 返回 401 `{ error, needLogin: true }`。`GET /login?code=&next=`（不在 /api 下）：码有效 → 删码、下发 `ecw_token`（HttpOnly、SameSite=Strict、Path=/、Max-Age 30 天）、302 到 next（只接受站内路径）；码无效 → 401 中文说明页，但已登录时直接 302。`HEAD /login` 405、不消耗码。`POST /api/logout` 清这个浏览器的 cookie（不换会话 token）。
- 根目录脚本：`npm start`（= `node server/src/main.ts`，托管 web/dist，打印登录链接）、`npm run link`（往 `DATA_DIR` 的库里写新登录码并打印链接，服务运行中也能用）、`npm run dev:server`（= `node server/src/dev.ts`，默认 `EXTRA_ORIGINS=http://127.0.0.1:5173,http://localhost:5173`、`PUBLIC_URL=http://127.0.0.1:5173`）。新环境变量 `PUBLIC_URL`（只接受 `http://127.0.0.1:端口` / `http://localhost:端口`）。
- 新接口：`GET /api/courses/:id/points/:pid/practice`（考点、入口方式、学习状态、按题去重的往年题带 occurrences 和作答统计、可出的变式母题；被合并掉的考点 404 带 `mergedInto`）；`GET /api/mistakes?courseId=&status=`（跨课程错题本，`{ items, counts }`）。`POST /api/courses/:id/attempts` 可带 `input`（≤ 2000 字），GET attempts 也返回它；变式题 questionId 写 `variant:<family>:<seed>`、必须带 pointId。
- 数据库迁移（只追加）：第 2 条建 `login_codes`（只存 sha256 和过期时间）；第 3 条给 `attempts` 加 `input` 列并建索引 `attempts_by_question`。`schemaVersion` = 3。
- 收尾补充：数据目录建成 0700、`app.db`（含 -wal、-shm）收紧成 0600，已有的宽松权限启动时也收紧（库里明文存着会话 token，`files/` 下是原件）。修正（overrides）指向不存在的考点 / 题目时，400 的报错不再带内部 id，考点刚被合并时说明合并到哪了。课程包 `inspect` / `import` 的 `counts` 新增 `effectivePoints`（按包里修正重放后的考点数）。分析任务的 `merge` 步骤结果新增 `granularity`（触发过粒度检查的批次），触发时任务日志打一行说明。
- `Course.counts.points` 仍是基础层条数（不含修正），显示生效考点数用 `GET /points`。

**web**（`web/src/api/` 是唯一的数据层，页面不直接 fetch）
- 路由另加：`#/new?course=<id>`（接着做建好的课）、`#/new?from=pack`（导入课程包）、`#/mistakes?q=<questionId>&qc=<courseId>`（题目 id 按题干哈希，同一套卷在两门课里 id 相同，选题要连课程一起记）；练习页没带 `?point=` 时把默认考点写进地址固定下来。
- 计划页的「今天可学小时数 / 睡觉时间」存在 localStorage（`ecw.plan.budgetMin`、`ecw.plan.bedtime`），由 `lib/planPrefs.ts` 读写；首页、练习页请求计划时用 `planQuery()` 带上同样的值。
- 计划动作的文字只在 `components/course/labels.ts` 的 `ACTION` 里维护一份：teach 叫「看怎么考」（本轮没有讲解）。


### 2026-12-01 · M1-B（课堂、记忆、错题本助教、B 站片段、整合；全部只增不减）

**types.ts**
- 只加了一个可选字段：`Attempt.confidenceDefault?: true`（学生没选把握，`confidence` 是程序补的默认值；掌握度照常按 `confidence` 算，界面不显示把握）。验收后修复时加的，见本节末尾。
- 课堂、记忆、助教的类型放在 `tutor/types.ts`（`tutor` 命名空间内部用，不进公共契约）：`Syllabus / SyllabusChapter / SyllabusLesson / LessonPlan / LessonSegment / MemoryCandidate / SelectedMemory / RecapItem / LessonMeta / HistoryTurn / Excerpt` 等。
- `MemoryCandidate.kind` 多一种 `clip_view`（看过的片段效果，代码现算、只读）；`RecapItem` 多可选 `clipId`（有问题的前置课的首选片段，server 读会话时现算）。

**core 导出**
- `index.ts` 新增 `export * as tutor`、`export * as video`。
- `PROMPT_VERSIONS` 新增：`clip_rank`、`syllabus: 'syllabus-v1'`、`lesson_plan: 'lesson-plan-v2'`、`lesson_turn`、`lesson_finish: 'lesson-finish-v3'`、`tutor_turn: 'tutor-turn-v3'`（以代码为准；验收后 `lesson_turn` 升到 v5、`clip_rank` 升到 v2，见本节末尾）。课程包 manifest 的 `promptVersions` 因此多这几项。

**llm**
- 新增流式调用 `chatStream(req: ChatStreamRequest): Promise<ChatStreamResult>`（`createLlmClient` 返回的客户端实现 `LlmStreamClient`），以及 `LlmStreamError`（收到字之后断开，带 `partialText`）、`readSse`、类型 `ChatStreamMessage / ChatStreamRequest / ChatStreamResult / LlmStreamClient`。
- 流式的缓存键 = sha256(step, promptVersion, model, system, **messages**, thinking?)（chatJson 的键不变，仍用 user）；只缓存 `finish_reason = stop` 的完整回复，命中时按小块回放、不花钱。只在收到第一个字之前重试。预算预留、失败计费同 chatJson。
- `createLlmClient` 选项新增 `streamIdleMs`（两段数据间隔上限，默认 60 秒）、`replayChunkChars`、`replayDelayMs`（缓存回放的块大小和间隔）。`UsageRecord` 多可选 `firstTokenMs`。
- DeepSeek 流式实测：usage 和 `finish_reason` 在同一块里，字段同非流式（`prompt_cache_hit_tokens` 等），`readSse` 两种写法都认。细节见 `packages/core/src/llm/README.md`。

**math**
- 新增 `steps.ts`：`exampleSteps(family, seed)`（换数题的关键中间结果：行列式、逆矩阵或行最简形、主元列等）、`exampleStepsText`、`exampleFactsText`、`stemSteps(题干)`（三个母题写法的往年题由代码从题干算答案，认不出返回 null），以及 `matrixEquationCore / matrixEquationSteps`、`independentSetCore / independentSetSteps`、`cofactorCore / cofactorSteps`，类型 `ExampleSteps / StepFact / CofactorCore / IndependentSetCore / MatrixEquationSteps`。

**tutor**（新模块，全是纯函数）
- 课程表：`buildSyllabusUser`、`makeSyllabusValidator`（考点覆盖、编号存在、前置只指向前面、基础课 ≤ 40%、课数区间、课名不重复）、`finalizeSyllabus`、`carryOverIds`（重排沿用 id：同名或 pointIds 重合 ≥ 一半）、`syllabusLessons`、`pointsHash`（生效考点指纹：id、名字、分层、题目归属）、`prereqDepths`、`lessonRange`。
- 分段计划：`buildPlanUser`、`makePlanValidator`、`assignFamilies`（只有 steps 段按 `familiesIn` 判断母题）、`toLessonPlan`。
- 记忆：`selectMemories`（打分取前 8 条、≤ 1200 字、编 m1…mN）、`scoreMemory`、`keywordHits`、`memoryLine`、`memoryKindLabel`；开场回顾 `buildRecap`、`recapLine`。
- 每一轮：`LESSON_SYSTEM`、`buildLessonContext`、`renderAction`、`buildTurnMessages`、`trimHistory`、`historyMetaLine`；META：`MetaSplitter`（流里切掉 `@@META` 之后的部分）、`parseMeta`、`splitMeta`、`EMPTY_META`。
- 下课：`buildFinishUser`、`makeFinishValidator`；错题本助教：`TUTOR_SYSTEM`、`buildTutorContext`、`renderTutorMessage`、`TUTOR_QUICK_TEXT`、`MODEL_ANSWER_NOTE`。

**video**（新模块，B 站片段的纯算法）
- 文字匹配 `relevance / normalize / stripNumbering / courseAliases / numeralConflict …`；分 P 和章节 `matchPages`、`locateChapter`、`meaningfulPart`；字幕 `parseSubtitleBody`、`segmentTerms`、`subtitleWindow`；排序 `rankCandidates`、`DEFAULT_RANK_WEIGHTS`、`pickTop`、`upEffectScores`、`durationFit`、`popularityScore`；理由 `templateReason`；链接白名单 `playerUrl / webUrl / searchUrl / isBvid / BVID_RE`；模型重排 `clipRankRequest / CLIP_RANK_SYSTEM`。

**server**
- `ApiError(status, message, extra?)`：`extra` 合进错误响应（`app.onError` 带上），课堂和助教没 Key 时 503 `{ error, needKey: true }`，超预算 402 / SSE error `{ error, budget: true }`。
- 数据库迁移第 4 条（课堂、记忆、助教：`syllabus`、`lesson_plans`、`lesson_status`、`lesson_sessions`、`lesson_turns`、`lesson_log`、`memory_fact`、`open_question`、`lesson_questions`、`tutor_threads`、`tutor_messages`）、第 5 条（视频：`bili_cache`、`clips`、`clip_views`、`clip_searches`）。`schemaVersion` = 5。
- 新接口（形状见 `server/README.md`「课堂」「课堂记忆」「错题本助教」「B 站片段」）：课程表 / 课的状态 / 开课 / 会话 / 每一轮（SSE）/ 下课、记忆的增删改查、助教对话（SSE）、找片段 / 片段列表 / 隐藏 / 观看、B 站登录 cookie 设置（只回 `{ configured }`）。作答接口认 `lesson:…` 课堂题；错题本条目多 `lesson` 字段。
- 新环境变量 `BILI_INTERVAL_MS`（B 站请求间隔，默认 1100、不低于 1000）、`CLIP_PREFETCH`（默认开，`0` 关掉课堂的后台预取）；`ServerConfig` 多 `clipPrefetch`（测试的 `testConfig` 默认关）。
- 整合（课堂 × 片段 × 记忆 × 课程包 × 计划）：
  - 开课后后台给这节课找片段，找完再给开场回顾里有问题的前置课找；下课后后台给下一节课生成分段计划（还没有的话）并找片段。同一节课的分段计划同时只生成一次（预取和开课撞上时开课等预取的结果）。`lessons/prefetch.ts` 的 `backgroundIdle(ctx)` 给测试等后台任务。
  - 记忆候选多「看过的片段效果」（`clip_view:<观看 id>`，观看后 2 小时内这一段考点的复测对错，同一片段只留最近一次，没复测的不算）；`GET /memory` 多 `clipViews` 组；`clip_view:…` 和 `mastery:…` 一样不能改、不能删（400）。片段效果按现在的考点 id 算（考点被合并过时顺着合并找，`bili/store.ts` 的 `pointResolver`）。
  - `SessionPayload.recap.items[]` 多可选 `clipId`；新接口 `GET /api/clips/:id` → `{ clip }`。
  - 片段列表同一段的顺序改成读时现排（`orderSegmentClips`）：看完还错的 UP 主排最后，课程包的在前，搜来的按综合分（UP 主效果换成现在的）；`Clip` 多可选 `upEffect`、`upEffectAtRank`（找片段时存进 data）。`rank` 含义不变（找片段时的名次）。
  - 课程包多三个文件 `syllabus.json`（带 `pointsHash`）、`lesson_plans.jsonl`、`clips.jsonl`，导出只在课程表没过期时带；导入时 zod 逐行校验 + 结构检查（不合格整包 400），考点指纹一致才导入（`origin: 'pack'`，分段计划的母题由代码重新判断）。`PackCounts` 多 `lessons / plans / clips`。`formatVersion` 仍是 1，旧包照常导入。
  - 课程对象多 `currentLesson: { id, no, title } | null`（首页「继续上课」）；`GET /api/plan` 的 teach 项多 `lessonId / lessonNo / lessonTitle`；练习数据多 `lesson: { id, no, title } | null`。

**验收后的修复（三条线合并之后，后端）**：只加字段，已有字段的含义没变（下面注明的除外）。
- 模型客户端：`model-key.ts` 热切换用的客户端补上 `chatStream`（换 Key 时等旧请求结算的逻辑 JSON 和流式共用 `withClient`）；合并后 `npm start` / 便携包里课堂和助教一律 503 的问题由此修好。`llmFromEnv` 屏蔽 Key 的那层只对非 2xx 读全文，2xx 边读边屏蔽（`redactStream`，Key 被切在两块之间也能换掉），流式回复照样逐段到达；读到一半断开的错误原样交给 core（按「回复到一半断开」处理并记账，不再当成没连上去重试）。
- 提示文字：`NEED_KEY_MESSAGE` 改成「需要模型 Key：到设置页填写」；401 按 Key 来源提示（设置页保存的「到设置页重新填写」，环境变量的说明改环境变量后重启，`errors.ts` 的 `invalidKeyMessage`、`model-key.ts` 的 `modelKeySource`）；识别和分析缺 Key 的报错也指向设置页。`withModel`、`streamErrorMessage`、`sseRun` 多一个可选的 `ctx` 参数。
- 下课：一轮都没上就下课时不调模型、不写记忆、不 onTaught、不预取下一节，课的状态恢复成开课前的（`SessionState.statusBefore`，旧会话没有就不动）。有对话时 onTaught 只算段落指针走到过的段的考点（`session.ts` 的 `taughtPointIds`；走到最后一段或 `end` 时是整节课）。**含义变化**：`FinishWritten.taughtPointIds` 以前总是本课全部考点课考点。`SessionPayload.finish` 改成按现在的记忆显示（改过的显示新内容，删掉的不显示，`log` 删了为 null）。
- 检查题：同一道题交过一次（正确答案已经发给前端）以后再交只记作答（novel false，不动掌握度）。没传 `confidence` 时作答带 `confidenceDefault: true`；错题本 `MistakeAttempt` 多可选 `confidenceDefault`（旧数据里课堂上模型判错的 `lesson:` 题也算）。
- 记忆：`misconception` 只在 `answer / check / ask` 轮记，其余动作的降成 `preference`（提示词也写明「没听懂」不是误解）。core `tutor` 新增 `clipMath`（只在公式外截，截到公式里整段去掉，没闭合的去掉）、`repairMath`、`mathBalanced`；下课写回（要点上限从 80 字放到 160）、META 的 remember / openQuestion / 选项、记忆选择、`lessons/common.ts` 的 `clip` 都改用它；读 `lesson_log`、`memory_fact`、`open_question` 时去掉库里旧的半截公式。
- 提示词：`lesson-turn-v5`（「下一段」的方括号写要进入的段，正文让模型直接从那一段讲起；`misconception` 的用法）；`clip-rank-v2`（候选放进 `<候选>` 数据块、声明其中的要求一律忽略，第三方文字过 `sanitizeMaterial`；理由去掉链接、联系方式和长串号码，video 模块的 `cleanReason`）。
- 片段：讲别的课的候选相关度减半（`video.topicContext / topicConflict`；`LessonTarget` 多 `otherTerms`；`SEARCH_VERSION` 3，旧结果下次排队时重找）。课程包导入时按包里的分段计划给片段回填 `pointIds`（`importPackClips` 多可选参数 `pointIdsOf`），`POST /clips/:id/view` 遇到没考点的旧导入片段按分段计划现补。
- 课程包：`vision-pages.jsonl` 只导出角色为往年卷的资料（笔记、课件、提纲的识别文字不进包）；`pack.ts` 头注释和 `server/README.md` 写明包里有往年卷的识别文字。

**web**（课堂、错题本助教、识别的前端，含验收后的修复）
- 路由：课堂 `#/c/<courseId>/lesson?l=<lessonId>`，没带 `l` 时进课程表的 `current` 并写进地址。错题本 `#/mistakes?q=&qc=` 的右栏是这道题的助教对话。首页「继续上课」、计划页「上课 · 第 n 课」、练习页「去上这节课」都跳到课堂。
- 接口文件：`api/lesson.ts`（课程表、开课 / 会话 / 每一轮 SSE / 下课、课堂记忆、B 站片段，含 `getLessonClip`；名字带 Lesson / Memory / Clip 前缀）、`api/tutor.ts`（助教 SSE、B 站登录设置、课程表摘要 `getSyllabusBrief`）、`api/vision.ts`（识别）。都从 `api/index.ts` 再导出，SSE 走 `api/stream.ts` 的 `streamPost`。`api/client.ts` 的 `request()` 只解析 JSON，不按路径改写数据。
- 组件：`components/lesson/`（课堂三栏；`labels.ts` 放纯函数：记忆种类的中文、回答还是提问、会话键、下课卡片对照记忆现值、记忆条数）、`components/tutor/`（助教；`TutorText` 是课堂和助教共用的模型正文渲染，分块在 `blocks.ts`）、`components/course/`（识别报价、核对、合并照片；`MdTable` 显示 Markdown 表格）。
- 渲染：`lib/rich.tsx` 的 `Rich` 只管渲染，HTML 由 `lib/rich-html.ts` 生成。公式先换成占位符，`**加粗**` 和 `==高亮==` 按整段配对（加粗里可以带公式）；`$$…$$` 按 displayMode 渲染，不在运算符处断行；行内公式和紧挨着的标点包在一起不断行。业务标记不进 `Rich`：未核对的题由 `QuestionCard` 和考点抽屉按 `unreviewed` 字段显示「未核对」标签（M1-D 一节说的「共用 `Rich` 渲染未核对标记」作废，`lib/vision-mark.ts` 已删）。
- 本机存储：课堂会话 id 存在 `localStorage` 的 `ecw.lesson.session.<courseId>.<lessonId>`。导入的课程沿用包里的课 id，所以键要带课程；取回的会话 `courseId` 对不上就不用。旧键 `ecw.lesson.session.<lessonId>` 只在会话属于这门课时搬到新键。
- 开场回顾的「回看片段」按 `recap.items[].clipId` 取（`GET /api/clips/:id`，`hidden` 的不显示）。开课前的回顾是前端现拼的，没有 clipId，不给按钮。开课后还没有 clipId 时盯着那节课的片段状态（每 4 秒，最多 3 分钟），找完重取会话；「换一个」之后也重取会话。
- 记忆：`clip_view` 显示为「看过的片段」，「全部记忆」里是只读的一组；「清空」按钮只看能改能删的条数。下课卡片按 id 对照 `GET /memory` 的现值：改过的显示新文字，删掉的不显示。作答记录带 `confidenceDefault` 时不显示把握。
- 识别任务每做完一步（`useJobEvents` 的 `onStep`），资料页和建课页就重取页列表和资料行。
- 测试：`web/tests/*.test.ts`，在 `web/` 下 `npm test`（`node --test`）。只测纯函数：`rich-html`、`tutor/blocks`、`lesson/labels`、`md-table`、`vision-images` 的 `uploadRowNames`。被测模块只能有类型导入或带 `.ts` 后缀的相对导入。

### 2026-12-01 · M1-D（照片与扫描件识别）

**core**

- `SourcePage` 增加可选 `mathHeavy` 与 `vision`，`Question` 增加可选 `unreviewed`。PDF 根据断行矩阵、游离上下标与数学符号密度设置 `mathHeavy`。扫描、乱码、公式密集的 PDF 页和照片可进入识别。
- `@exam/core` 新增 `vision` 命名空间，负责校验转写、公式与矩阵比对、页面图尺寸和 `SourceDoc` 写入。识别块用 `from: 'vision'` 与 `confidence`。分歧位于 `VisionDifference`，范围用 UTF-16 下标，矩阵行列从 1 起。
- `PROMPT_VERSIONS` 追加 `vision_page` 与 `vision_page#2`。固定 `deepseek-flash`，关闭思考。页面图的 SHA-256 随请求进入缓存键，提示版本与两遍独立提示也进入缓存键。

**server**

- 迁移只追加第 6 条，为页面保存 `math_heavy`，并从旧 PDF 的提示补齐这一标记。新增 `vision_pages` 与资料级状态。页图、识别底稿和学生覆盖层由数据库分开保存。页改稿使用 `revision` 检查并发更新。
- 识别是资料页独立任务，复用任务存表、SSE、取消与续跑。学生先确认报价，再调用模型。分析沿用生效的页面文字，识别或改稿会触发该卷重新提取。题目出处能定位时记录相应识别块，无法定位时保守关联该卷识别页。核对状态由当前页状态即时计算。
- 课程包格式版本仍为 1，公开层增加可选 `vision-pages.jsonl`。包里保存识别页生效文字和确认状态。原件、页图、未采用的转写和比对差异存于本地。接口见 [server/README.md](../server/README.md#照片扫描件与公式页识别m1-d)。

**web**

- `web/src/api/vision.ts` 统一封装识别接口。图片由浏览器依 EXIF 解码并导出 JPEG，PDF 用现有 `unpdf/pdfjs` 在浏览器画布上按需渲染。资料页和建课页共用照片排序、报价和核对界面。
- 双识别默认关闭，报价时可勾选「公式页识别两次」。分歧沿用第一次的底稿，核对时可采用任一版或手改。考点和练习共用 `Rich` 渲染未核对标记。评测见 [M1-D 视觉识别评测](../eval/reports/m1d-vision.md)。

### 2026-12-01 · M1-E（便携包、模型 Key、升级备份）

- 根目录 `npm run build:win` 和 `npm run build:linux` 生成 `dist/` 下的 x64 ZIP。便携入口在 `packaging/portable.ts`，用包内 Node 24 启动。Windows 默认数据目录为 `%LOCALAPPDATA%\复习台`，Linux 用 `$XDG_DATA_HOME/复习台` 或 `~/.local/share/复习台`。可用 `DATA_DIR` 覆盖，端口占用时由系统分配，Host / Origin 和登录链接使用实际监听的端口。
- 以规范化的数据目录区分实例。Windows 用命名管道，Linux 用抽象 Unix 套接字。再次启动通过 IPC 确认运行实例并获得端口，往同一数据库写入新的登录码。源码启动入口 `npm start` 和 `npm run dev:server` 继续打印链接，仍支持 `npm run link`。
- `GET /api/llm/key`、`POST /api/llm/key`、`DELETE /api/llm/key` 和 `POST /api/llm/key/test` 使用原有登录和 Origin 校验。环境变量和 `.env` 的 Key 优先，设置保存的 Key 读写 `DATA_DIR/secrets.json`。更换 Key 会在旧客户端的在途请求结算后按需创建客户端，累计花费沿用。余额查询单独访问 `/user/balance`。完整响应见 [后端接口](../server/README.md#模型-key)。
- `openDb` 对有待迁移的旧库先做一致快照，再用单个事务执行全部迁移。旧库备份在 `DATA_DIR/backups/`，保留五份。迁移失败回滚，库比程序新时拒绝打开。本轮没有增加迁移。
- `npm run build:mac` 生成 Apple 芯片的 `mac-arm64` 和 Intel 的 `mac-x64` ZIP。`启动.command` 用包内官方 Node 启动，数据目录默认 `~/Library/Application Support/复习台/`（0700），用 `open` 打开登录链接。
- macOS IPC 默认用数据目录的 `.instance.sock`（0600）。路径超过 103 个 UTF-8 字节时，使用 `/tmp/exam-cram-<用户 ID>/`（0700）和规范化数据目录的 SHA-256 生成短路径。实例持有独立的 `.instance-lock.db`（0600）写锁，进程终止时系统释放锁。持锁进程确认旧套接字无人监听后再删除并绑定。

### 2026-12-02 · M2-A（任意模型 Key、B 站扫码登录）

**线 A · 任意模型 Key。** Core 新增十家服务商和中转站注册表，兼容 Chat Completions 和 Anthropic Messages。后者分别解析首尾用量与缓存读写，可为课堂、助教标记稳定前缀。文字与看图可用不同型号，工作台的思考设置只应用于 DeepSeek，其他预设按官方说明关闭或降到最低档。新版客户端的本地缓存键带服务商、协议和连接地址，切换连接与测试连接共用同一个累计预算。新调用在 `llm_calls.model` 写 `provider:model`，保留旧行和表结构。按 `LLM_API_KEY`、`DEEPSEEK_API_KEY`、本机保存的配置取 Key，读旧 `deepseekApiKey`，保存后使用 `secrets.json` v2。设置页和首页复用模型卡片，识别格式时仅访问本机，格式不明确时由学生先选服务商再测试，保存须提供这组设置的测试凭据。课堂、助教、资料页需要 Key 时提供设置入口。识别任务用所选看图模型计费，旧照片报价仍按 DeepSeek 和旧缓存估算。[后端接口](../server/README.md#模型-key)

**线 B · B 站扫码登录**

- 本机设置新增 `POST /api/settings/bili/qr` 和 `POST /api/settings/bili/qr/poll`。账号状态在原 `configured` 上增补 `status`、已登录时的 `nickname` 和 `relocating`。退出沿用 `DELETE /api/settings/bili`，开发用 `PUT` 保留。扫码后本机只保存 SESSDATA。失效时删除凭证并在原 `meta` 表记过期状态。本轮无数据库迁移。
- 设置页挂载 `BiliCard`，课堂「视频」在推荐只到集时提供行内扫码入口。成功后沿用现有 B 站限速和字幕窗口算法，原地更新可见的整集片段。课程包沿用原格式，只带位置和推荐信息。接口、上游格式和验收方式见 [后端接口](../server/README.md#b-站扫码登录m2-a)。


### 2026-12-02 · M2-B 学习流程（课堂检查、没上完、按课程表排计划；全部只增不减，types.ts 没改）

**learner**
- `LearnerExtra` 多可选 `examCap`：答错的那次作答让「考试时记得」上升时，把答错前的值记成上限，`probAtExam` 取较小的；下一次答对去掉。`forecast` 跟着它。
- 新增 `memoryStatus(s, now)` → `'unlearned' | 'solid' | 'fading'` 和 `MEMORY_STATUS_TEXT`（还没学 / 记得牢 / 快忘了），`LEARNER_DEFAULTS.solidRecall = 0.9`。
- `PlanCourse` 多可选 `lessons: PlanLesson[]`（`{ id, pointIds, minutes }`，还没上完的课按顺序）：给了就按课程表走，新学只按课的顺序一节一节上（`TimedPlanItem` 多可选 `lessonId`，`pointId` 是这节课第一个考点，基础课为空串），没上过课的考点不单独排；不给时行为不变。
- 新增 `planOutlook(input, maxDays = 60)` → `OutlookDay[]`：到考试前每天的安排（照计划做完、做对往后推的预估）。

**tutor**
- `StudentAction` 多 `skip`；`ActionInput` 多可选 `gateAsk`、`gateAnswer`、`resumed`；`LessonContextInput` 多可选 `resume`。提示词 `lesson-turn-v6`、`lesson-finish-v4`。
- 新增 `wrapBareMath`（没写 `$` 的 LaTeX 补上），`repairMath` 和 `clipMath` 都先过它。开场回顾里没上完的前置课 `note` 为「没上完」。

**server**
- 新配置 `autoSyllabus`（环境变量 `AUTO_SYLLABUS=0` 关掉，测试的 `testConfig` 默认关）：分析任务最后一步 `syllabus`「排课程表」（`JobRunner.syllabusHook`，app.ts 装上；`lessons/syllabus.ts` 的 `syllabusAfterAnalysis`）。
- 课堂：会话状态多 `gates / fullKeys / resume`；接口 `session.gate / progress / resumed`、老师轮 `gateFor`、`LessonView.minutes / progress`；`next` 先检查、`skip` 跳过；没上完的课状态留在 `doing`，下次只讲剩下的段（`lessons/progress.ts`）。形状见 `server/README.md`「课堂」。
- 计划：0 基础的课按课程表走；`GET /api/plan/outlook`；`GET /forecast` 的 `points[]` 多 `memory / memoryText`。

**web**
- 课堂侧栏默认收起（顶上「老师记得你」「视频」两个开关），记忆栏只读、最多 3 条；开课按钮在开场卡片里带时长；每段末尾的检查（「不会，先跳过」）；下课时说还剩几段。首页只给一个「下一步」；计划页「今天能学 / 几点开始 / 几点睡」、「隔一会儿再练一遍」、折叠的「到考试前每天的安排」（`api/plan.ts`）。

### 2026-12-02 · M2-B 全局、建课与资料、练习与错题（后端部分；全部只增不减，types.ts 没改，没有数据库迁移）

**全局与启动**
- `server/src/login.ts`：`startupLoginLink(db, config, now, launch = 'source')` 加第 4 个参数，便携版传 `'portable'`（只存在进程内存里，按数据库连接区分）。新导出 `LaunchMode`、`launchMode(db)`、`launchInfo(db)`、`loginFailedHtml(launch)`；`LOGIN_FAILED_HTML` 保留，等于 source 版。
- 新路由 `GET /login/launch` → `{ launch: 'portable' | 'source' }`：不在 `/api` 下，不要 cookie，`no-store`，照样经过 Host 校验。
- `packaging/portable.ts` 的终端文字、`packaging/guide-*.txt`（三份学生说明，`scripts/student-guide.test.ts` 核对和 `docs/INSTALL-*.md` 开头的 5 步一字不差）。

**建课与资料**
- 新接口 `GET /api/courses/:id/analyze/quote` → `{ papers, expectedYuan, seconds, needsModel }`（`analysis.ts` 的 `analyzeQuote`，不调模型）。
- 识别：`GET {source}/vision/quote` 多可选 `pages=1,3`；`POST {source}/vision/start` 多可选 `pages`（要和报价时一致，进报价签名；不传时签名和以前一样）。
- `jobs.ts`：三个步骤 label 改成「读卷子：文件名 / 找出考点 / 算出哪些必考」（key 不变），扫描件跳过的原因、重启中断和停下的提示文字改成人话。
- `packages/core/src/ingest` 给学生看的警告原文改成人话（测试关心的关键词都保留）。

**练习与错题**
- 新模块 `server/src/solutions.ts`：往年题「答案和思路」。程序算得出的（换数题、`math.stemSteps` 认得出的往年题）现算；其余模型写一份，存进 `meta` 表（键 `solution:<courseId>:<sha256(qid) 前 32 位>`），同一门课同一道题只生成一次。接口 `GET / POST /api/courses/:id/questions/:qid/solution`（POST 是 SSE：`delta… → done { solution } | error`）。
- 新接口 `GET /api/courses/:id/practice/status` → `{ memory: { pointId: 'unlearned' | 'solid' | 'fading' } }`；练习数据的 `state` 多 `memory`（`learner.memoryStatus`）。

### 2026-12-02 · M2 合并后补（后端：花费上限、报价、缓存键、中转站地址、验收发现的问题；只增字段不改含义，没有数据库迁移）

**llm（core）**
- `FALLBACK_PRICE` 从输入 ¥60 / 输出 ¥200 每百万降到 ¥20 / ¥100（预设里最贵的一档 Kimi K3，写缓存 ¥25 / ¥40）。`modelPrice(provider, model, input)` 对 `custom` 和 `openrouter` 先按型号名去各家预设里找（`gpt-4o-mini`、`openai/gpt-4o-mini`、`anthropic/claude-haiku-5-5`），其他服务商只认自己的预设。新增 `hasKnownPrice(provider, model)`。
- 预留：每次请求按「输入估算 + min(max_tokens, `RESERVE_OUTPUT_TOKENS` = 4096) 的输出」预留（原来按 max_tokens 用满），结算多退少补。
- `BudgetExceededError` 的文字改成「这次要用的额度不够（已花 ¥x / 上限 ¥y）」（`budgetMessage(spent, budget)`、金额格式 `yuanText`），多 `neededYuan`。`isBudgetMessage(text)` 认新旧两种文字。
- `LlmBudget` 多可选的 `limitYuan()`、`setLimit(limit)`（`createLlmBudget` 实现了），上限在运行中可改。
- 缓存键：新增 `cacheScope(provider, protocol, baseUrl)`（DeepSeek 返回 undefined，键和 M1 一样）、`wireThinking(provider, protocol, requested, fallback)`、`jsonCacheKey(conn, req, model)`（客户端外面算出和客户端一样的键）。M2-A 期间写下的 DeepSeek 缓存（带范围）不再命中，只在开发数据目录里有。

**learner / tutor（core）**
- 新增 `learner.onViewed(s, now)`：同 `onTaught` 进学习轮，但不记 `taughtAt`（只看了往年题考法）。`planDay` 按课程表走时，没有作答记忆、也没有 `taughtAt` 的考点只跟着它那节课学（不再要求阶段是 unseen / pretested / dropped）。
- `FinishInput.segments[]` 多可选 `status: 'answered' | 'skipped' | 'open'`；`lesson-finish-v5` 的要点改成 `{ seg, text }`，给了状态时 `makeFinishValidator` 只留答过检查的段（可以是空数组），输出类型 `FinishOutput.summary: string[]` 不变。
- `lesson-turn-v7`：每轮末尾写明「这一轮只讲「段标题」这一段的内容」，检查题只考这一段已经讲过的；资料出处过 `sanitizeMaterial`。
- `tutor-turn-v4`：`TUTOR_SYSTEM`「直接讲」先用最短标准解法做完再说错在哪；错因以学生选的为准；学生没写字时 remember 写 null；`TutorQuestionInput` 多可选 `reference`（练习页的 AI 解答，放进 `<资料>` 块）；新导出 `answerForTutor(input)`（矩阵答案写成 LaTeX 并注明几行几列）；「来源」过 `sanitizeMaterial`。

**server**
- 新模块 `budget.ts`：上限优先级 `LLM_BUDGET_YUAN` → 设置页存的（`meta` 表 `llm_budget_yuan`）→ 默认 ¥2。新接口 `GET / PUT /api/llm/budget`。额度不够的错误统一带 `{ budget: true, spentYuan, budgetYuan, budgetEditable, neededYuan? }`（`budgetErrorExtra`、`budgetApiError`），`JobView`、步骤和任务事件多 `budget?: true`。
- `LlmEnvInfo` 多可选 `budgetSource`、`provider`；`llmInfo(env, configured, model, { db?, provider? })`。`/api/health` 的 `llm` 多 `provider?`、`providerName?`、`budgetEditable`；`/api/llm/usage` 多 `groups`；`/api/llm/model` 多 `providerName`、`priceEstimated`、`visionYuanPerPage`。
- `modelSettings(input, key, legacyDeepSeek, guessV1 = false)`：设置页新填和环境变量的中转站地址只有域名时补 `/v1`；读已保存的设置不猜。
- `model-key.ts` 新导出 `currentModelSettings(ctx)`（不含 Key）和 `modelHealth(ctx)`；新模块 `vision-price.ts`（`visionPageCost`、`visionYuanPerPage`）。
- 报价：`analyzeQuote(db, courseId, price)` 的 `price` 可以是按输入取价的函数（`QuotePrice`），路由按当前服务商和型号取价；识别报价按看图模型的单价、用 `jsonCacheKey` 查缓存，服务商、地址、看图模型进报价签名。
- `lessons/progress.ts`：`mergeGates(sessions, plan?)`、`lessonCoverage(db, courseId, lessonId, plan?)`、`courseCoverage(db, courseId, plans?)` 给了当前分段计划时只认同一段（标题、目标、考点一样）的检查结果。
- `DELETE /api/courses/:id` 在同一事务里调 `deleteCourseSolutions`（改成按前缀比较）；新导出 `readStoredSolution`，错题本助教用它当参考。助教学生没写字的一轮不写 remember。
- `POST /api/courses/:id/points/:pid/taught` 改用 `learner.onViewed`（响应形状不变，`state.taughtAt` 只在听过课时有）。分析和识别没接上模型时的 400 多 `needKey: true`。

### 2026-12-02 · M2 合并后补（前端：第一次用、接 AI、花费上限、连不上时的说法、验收发现的问题；不改接口，只读后端新加的字段）

**共用的状态和工具**
- `web/src/api/modelStore.ts`：「AI 接上没有」全站一份（`useModelStatus()` → `status / ready / test / providers`，`reloadModelStatus()`、`setModelStatus(status, test?)`、`setModelTest()`、`providerName()`）。侧栏、首页三步、建课和资料页底栏、识别弹窗、课堂、练习和错题本的助教都看它；设置页保存、清除、「测一下」直接写进来，侧栏不用刷新。服务商名字优先用 `/api/llm/model` 的 `providerName`。
- `lib/router.ts`：`link.settings({ back?, model?: 'vision' })`；`connectAiHref({ vision? })`（按下时的页面作 `back`）；`safeBack(back)` 只认 `#/` 开头、不是设置页、600 字以内。`api/model.ts` 去掉 `VISION_SETTINGS_HREF`。设置页保存成功后 1.2 秒回到 `back`（「现在回去」可以立即回）。
- `components/settings/ConnectAi.tsx`：`ConnectAiButton`，全站统一写「先接上 AI」，模型看不了图写「换个能看图的模型」。
- `api/model-errors.ts`（`api/model.ts` 再导出）：`modelKeyRequired` 改成包含匹配（任务失败原因前面带步骤名），新增 `modelVisionRequired`；都先看错误响应的 `needKey` / `needVision`。
- `api/budget.ts`：`getBudget()` / `setBudget()` 对应 `GET / PUT /api/llm/budget`（老后端 404 时只读，上限取 `/api/health`）；`budgetError(err)` 认 `budget: true` 或文字里的「花费上限 / 额度不够」，带回 `spentYuan / budgetYuan / budgetEditable`。`components/settings/RaiseBudget.tsx`：`BudgetDialog`、`RaiseBudgetButton`（调好后 `onRaised`，例如重试刚才那一轮、接着分析）。`components/settings/usage.ts`：`usageRows`（按 `bySteps` 归成读卷子 / 上课 / 助教 / 照片识别 / 看答案 / 其他，`past_solution` 单独算「看答案」，所以没用 `/api/llm/usage` 的 `groups`）、`suggestBudget`。
- `api/client.ts`：`RequestOptions.method` 多 `PUT`；`rememberLaunch(mode)`（App 启动时取一次 `/login/launch`）、`offlineMessage()`（便携版「复习台已经关了：回到解压出来的文件夹，再双击「启动」」，源码启动照旧）、`isOffline(e)`（含按需加载的代码文件取不到）。`stream.ts`、`tutor.ts` 共用它。`ErrorBoundary` 不再显示英文原文：代码文件取不到时先问 `/login/launch`，服务还在说「复习台更新过了」，不在说 `offlineMessage()`，按钮是整页重新打开。
- `lib/ime.ts`：`imeComposing(e)`（`isComposing || keyCode === 229`），课堂输入框、检查题、答案输入、矩阵格子、改记忆、改考点名、助教输入都用它。

**页面**
- 首页：没有课程时是三步引导（接上 AI → 把往年卷拖进来 → 跟着课程表上课、做题），第 1 步里直接放 `KeyCard firstUse bare`；有课程但没接上 AI 时顶上一张「先接上 AI」。没上完的课（课程表摘要 `status: 'doing'`）在首页「下一步」和计划页写「接着上课」（`course/labels.ts` 的 `lessonActionLabel`；首页的课程表摘要改成所有分析过的课都取）。
- `KeyCard`：Key 框是 `type="text"` 加 `.key-mask`（`-webkit-text-security: disc`），不在 `<form>` 里，带 `data-1p-ignore / data-lpignore`；连上（测试返回 `verification`）就自动保存，没有单独的「保存」；「清除」要确认；去哪拿 Key 先推荐 DeepSeek 并写「一门课大约花 ¥1」，其余收进「其他网站」；`priceEstimated` 时说明花费是估的。新属性 `bare`、`onSaved`。
- 设置：「花费」只写「已花 ¥x / 上限 ¥y [改]」（`editable` 才有「改」），明细折叠在「花在哪了」，不再有调用次数、缓存、token；「本机」去掉 LibreOffice，`npm run link` 只在 `launch === 'source'` 时出现。
- 建课 / 资料：没接上 AI 时底栏主按钮就是「先接上 AI」；`RecognizeDialog` 先看 `useModelStatus`，没接上或看不了图时不准备页面、不报价，直接给引导；额度不够时「调高上限」后重新报价。资料行、预览卡的「识别这 N 页」按 `/api/llm/model` 的 `visionYuanPerPage` 写价钱，没有就不写（`student.ts` 的 `recognizeLabel`，去掉 `VISION_YUAN_PER_PAGE`）。`AnalysisCard` 按失败那一步的原因、`a.resume / a.recognize / a.start` 的报错给「先接上 AI」「换个能看图的模型」「调高上限」（读 `JobView / JobStepView.budget`），建课页（`resumeHere=false`）也给。
- 课堂：会话开着、没接上 AI 时底部一直是「上课要先接上 AI」（不管上没上第一轮）；needKey 不再在开场卡片和对话里写红字；判「部分对」用中性的一横；正文「联系前面」指向本节课自己时写「接着上次这节课」（`refText(kind, lessonNo, currentNo)`）；正在上的这节课在课程表上不标「没上完」。
- 视频：片段卡只写「UP 主 · 这一集的标题」和「整集 64 分钟 / 2:20–4:29」（`clipHeadline`），关键词不显示，模型写的理由收在「为什么推荐」，模板理由不显示；`PRECISION_LABEL.page` 改「整集」；同一集整集视频不在几段里重复（`pickSegmentClips`，都重复时写「和第 n 段是同一集」）；「播放」弹大窗口（开场回顾里的「回看片段」仍就地播放）；扫码按钮改「有字幕的视频能标出从哪看到哪」，登录后还剩整集的写一句没有字幕。
- 错题本：课程名只在多门课时写、给最小宽度；「换数题」统一成「换数字」；作答记录的错用空心圈，不用红点。传了往年卷还没分析的课，课堂页写「往年卷已经传好了，还没分析 [去开始分析]」。

### 2026-12-02 · 改名 Inklamp

- 产品名改为 **Inklamp**（中文副名暂用「灯下」）。后端和便携包的名字在 `packaging/product.ts` 的 `PRODUCT_NAME`，前端在 `web/src/lib/brand.ts` 的 `APP_NAME`，别处不要写死。根 `package.json` 的 name 改为 `inklamp`；内部工作区包名 `@exam/*` 不变。
- 便携版数据目录改为 ASCII 的 `Inklamp`（Windows `%LOCALAPPDATA%\Inklamp`、macOS `~/Library/Application Support/Inklamp`、Linux `$XDG_DATA_HOME/Inklamp`）。`resolvePortableDataDir`：新目录不存在、旧名（`LEGACY_PRODUCT_NAMES`，即「复习台」）目录存在时整个改名过去；改名失败继续用旧目录；设了 `DATA_DIR` 不迁移。
- 便携包和 App 的文件名改为 `Inklamp-<版本>-…`。

### 2026-12-02 · M2-I（math 新增线代与概率母题）

- `VARIANT_FAMILIES` 新增 `determinant`、`inverse_matrix`、`matrix_rank`、`linear_system`、`eigenpairs`、`vector_dependence`、`classical_probability`、`conditional_probability`、`total_probability`、`bayes`、`discrete_distribution`、`binomial_distribution`、`poisson_distribution`。`VariantFamilyId` 由清单推导。新增母题的 `make(seed)` 保留 `params.answerContent`，并返回 `explanation.facts` 和 `explanation.steps` 供 `exampleSteps` 使用。
- 行列式与矩阵秩使用 `scalar`，含参数秩题的标量是使秩为 2 的参数值。逆矩阵使用 `matrix`，按位置逐项比较。它们照常精确核算有理数。
- `AnswerSpec` 的复合答案沿用 `text`，`value` 是带中文标题的 Markdown 标准答案，可通过现有 JSON 接口传输。线性方程组接受无解、唯一解、特解加基础解系或向量参数式。无穷多解以仿射解集相同为准。特征值与特征向量按特征值配对，接受任意顺序和对应非零有理倍数。线性相关性接受「相关」「线性独立」等同义写法。
- 概率、分布列各项、期望和方差的计算采用精确有理数，核对时容许绝对误差至多 `1/20000`（四舍五入至小数点后四位的最大误差）。概率接受百分数。分布列支持按取值配对或按题干的取值顺序填概率，期望与方差须标明。泊松题要求保留 $e$，精确比较有理系数与整数指数，支持分式、负指数、`exp` 和阶乘。
- `stemSteps` 从题干推算往年题的范围仍为矩阵方程、极大无关组和代数余子式组合。新增母题的课堂例题与检查题按 `family` 和 `seed` 生成。

### 2026-12-02 · M2-F（示例课：不传资料、不填 Key 也能先试；只增不减，types.ts 没改，没有数据库迁移）

**server**
- 新模块 `server/src/sample/`：`index.ts`（`SAMPLE_PACK_PATH`、`importSample`、`findSampleCourse`、`sampleMark`、`sampleReplay`、`cleanupOrphanReplays`、`readSampleReplay`）、`replay.ts`（回放记录 `SampleReplaySchema`、`replayFromSession` 录、`replayPayload` 放）、`routes.ts`（`sampleRoutes`，`app.ts` 只加了挂载行）。
- 新接口 `GET /api/sample`、`POST /api/sample`、`GET /api/courses/:id/sample/replay`，形状见 `server/README.md`「示例课」。导入复用 `importPack`；回放只读、不调模型，形状同 `SessionPayload` 加 `replay: true`。
- 示例标记：课程的 `pack`（`courses.pack_json`，课程包 manifest）多 `sample: { id, version, lessonId }`，课程对象原样带出（`course.pack.sample`）。`PackManifestSchema` 会去掉未知字段，学生导入的课程包带不进这个标记；`PackManifest` 类型没改，读的地方自己断言。
- `meta` 表新键 `sample_replay:<课程 id>`（回放记录 JSON）。删课接口没改，留下的记录在下次 `GET / POST /api/sample` 时清掉。
- 示例课程包多一个文件 `sample-replay.json`，`readPack` 只读白名单里的文件，所以普通导入忽略它；`formatVersion` 仍是 1。

**资源与脚本**
- `server/assets/sample-linear-algebra.cpack`（约 17 KB，全部自编，许可「本项目自编，随项目许可发布」）。**便携包和 App 要把 `server/assets/` 带上**，放在和 `server/src/` 同级（按 `import.meta.dirname` 的相对路径找）；没带上时 `GET /api/sample` 返回 `available: false`，首页不给入口。
- `scripts/sample-papers.ts`（三套示例卷：母题生成器出的计算题 + math 内核算答案的计算题 + 手写的选择填空，答案在 `sample-papers.test.ts` 里核）、`scripts/sample-course.ts`（起真实后端走分析、排课、上第 1 课并录下、生成全部分段计划、导出并加上回放；`--fresh` 保留模型缓存，提示词和卷子不变时整套走缓存、¥0）。

**web**
- 新目录 `web/src/components/sample/`：`sample.ts`（接口和 `sampleMark / isSampleCourse / replayLessonId`；示例课的接口放在这里，没进 `web/src/api/`）、`SampleEntry.tsx`（首页没有课程时的「先看看示例课」）、`SampleMark.tsx`（页头 `SampleChip`、侧栏 `SampleTag`）、`SampleReplay.tsx`（回放：复用 `Opening`、`TutorTurn`、`StudentBubble`、`CheckAnswerBubble`、`EditableItem` 只读，底部「接上 AI 后就能这样上你自己的课」+ `ConnectAiButton`）。
- 挂载点：`pages/Home.tsx` 空状态多一行 `<SampleEntry />`；`pages/Lesson.tsx` 在入口处分支：示例课录了回放的那节课还没上过（`status === 'todo'`）且没接上 AI 时放 `SampleReplay`，AI 状态还没取到时先转圈；`shell/Sidebar.tsx`、`shell/CourseHeader.tsx` 各加一个标记。

### 2026-12-02 · M2-G（自测单与一页纸；全部只增不减，types.ts 没改，没有数据库迁移）

**core**
- 新模块 `packages/core/src/sheets/`（纯函数），**不从 `index.ts` 汇总导出**（这条线不改 core 的 index.ts），用 `@exam/core/sheets/index.ts` 引（`package.json` 的 `exports["./*"]` 本来就允许）。合并后想放进 `index.ts` 的话加一行 `export * as sheets from './sheets/index.ts'` 即可，名字不冲突。
  - 提示词与校验：`SELF_TEST_SYSTEM / buildSelfTestUser / makeSelfTestValidator`、`ONE_PAGE_SYSTEM / buildOnePageUser / makeOnePageValidator / onePageTarget`、共用的 `buildSheetUser / pointLine / refToId`（考点 P1… 指代，资料进 `<资料>` 块并过 `tutor.sanitizeMaterial`）、`cleanLine / cleanLines`（去列表符号、emoji，修半截公式，公式外截短）。
  - 分组与排序：`sheetTargets`（必考、重点）、`layoutOrder`、`sortItemsInPoint`、`itemPriority / dropRanks`（删减名次：分层权重 ×（每卷分值 + 1）×（1 + 错误率）× imp）。
  - 典型题：`pickExample`（有答案优先、题干不太长优先，再按卷数、分值、年份）、`shortAnswer`（AI 解答最后一行「答案：」）、`exampleSeed`（换数题 seed 按课程、考点、母题固定）。
  - 其他：`parseExamForm / EXAM_FORM_TEXT`（闭卷 / 半开卷 / 开卷）、`openBookIndex / shortSourceName`（开卷索引，代码按词找页码）、自评 `markAttempt / remarkAction / sheetQuestionId`。类型 `SheetPointInput / SheetInput / SelfTestGroupDraft / OnePageItemDraft / OnePageKind / ExamForm / SelfMark / StoredMark` 等都在 `sheets/types.ts`。
- `PROMPT_VERSIONS` 新增 `self_test: 'self-test-v1'`、`one_page: 'one-page-v2'`（课程包 manifest 的 promptVersions 因此多两项）。存下的内容带 promptVersion，升版本后算过期、下次打开重写一次。

**server**
- 新接口（形状见 `server/README.md`「自测单与一页纸」）：`GET / POST /api/courses/:id/sheet`、`GET …/sheet/status`、`POST …/sheet/marks`、`GET / POST /api/courses/:id/onepage`、`PUT …/onepage/form`。`app.ts` 只加了挂载行。
- 内容存 `meta` 表：`sheets:selftest:<courseId>`、`sheets:onepage:<courseId>`、`sheets:marks:<courseId>`、`sheets:form:<courseId>`。删课路由没改：挂路由时 `pruneOrphanSheets` 清掉已经没有课程的键；`sheets/store.ts` 的 `deleteCourseSheets(db, courseId)` 留给合并后接进删课事务。
- 新的作答写法：自测单「会 / 不会」记成 `questionId: 'sheet:<pointId>'`、`grader: 'self'`、`confidence: 'maybe'`、`confidenceDefault: true` 的作答（走 `lessons/common.ts` 的 `recordAttempt`，规则同练习页自评）。错题本只收有题干的题，自然跳过它；掌握度、计划、「做过 n 次」都照算。
- 模型步骤 `self_test`、`one_page`（JSON，关闭思考，进 `llm_calls`，usage 分组算「其他」）。

**web**
- 路由：`COURSE_TABS` 加 `sheet`、`onepage`（`#/c/<id>/sheet?view=print`、`#/c/<id>/onepage`），`link.sheet / link.onepage`。`CourseHeader` 的「⋯」加「自测单」「一页纸」两项，`App.tsx` 加两个按需加载的页面。
- 首页「下一步」加一个候选（`components/sheets/nextStep.ts` 的 `useSheetStep`）：离考试 3 天以内、今天还没标完自测单的课 →「做一遍自测单」，排在计划第一项前面；`Home.tsx` 只加了 import 和两行。
- `api/sheets.ts`（`api/index.ts` 再导出）；页面 `pages/Sheet.tsx`、`pages/OnePage.tsx`；组件 `components/sheets/`：打印版先在看不见的地方按栏宽量每块的高度（`useMeasure`），再用纯函数分栏、分页（`layout.ts`：`fillColumns / minColumnHeight / paginateSheet / fitOnePage / droppedHint`），纸用 mm 定尺寸（A4、`@page { margin: 0 }`，打印时去掉 body 的最小宽度）。一页纸先从大到小试字号，最小一档还放不下才按 `rank` 删。
- 测试：`web/tests/sheets.test.ts`（填栏、分页、删到放得下）。

### 2026-12-02 · M2-D · 用课程资料建课

- `SourceRole` 增加 `exercises`（习题）和 `textbook`（教材）。上传省略 `role` 时依次按文件名、内容和第一页轻量模型结果判断。模型结果沿用本地缓存。仍无法确定的用 `notes`。照片可等识别首页后再判断，学生手动选过的类型优先。
- 新增 `AnalysisBasis = 'papers' | 'materials'`。课程响应多 `basis` 和 `materialsSparse`，分析报价和分析任务带本次依据。依据、资料指纹及照片待判状态存 `meta`，沿用现有数据库版本。旧课程只要已经有往年卷结果就视作 `papers`，尚未分析的课程返回 `null`。
- `ExamPoint` 增加可选的 `description`、`materialRefs`、`priorityWeight` 和 `fromMaterials`。`materialRefs` 保存资料指纹、页码、类型和分层信号，课件及教材出处同时留在 `slideRefs`。材料权重按必考、重点、了解、不考取 3、2、1、0 并归一化，供掌握度和排程使用。资料课程的首页、练习页和计划页显示掌握进度。
- 习题和往年卷共用题目、题目归属和作答存储。习题在 `papers` 表以 `kind = 'exercises'` 标记，读为 `Paper.sourceRole = 'exercises'`；题目查询及考点出处带同一标记。算往年考频、分值和考试信息时只取往年卷。材料题的标识另加固定前缀保留旧题标识，避免同一道题混用分值。
- `ingest.materialChunks`、`materialChapters` 保留原页码和章节顺序。分析任务的 `material:<sourceId>` 读候选或习题，步骤接口只返回数量。`stats` 在同一事务更新分层、依据和掌握度。自动排课把原章节顺序和知识点位置交给排课模型，沿用既有课号及进度匹配规则。

### 2026-12-02 · M2-C 桌面 App

- `server/src/main.ts --inklamp-desktop` 是桌面外壳专用入口。通过私有父子进程通道传递 `{ type: 'ready', port, code }`、`{ type: 'failed', reason }` 和 `'stop'`，详见 [后端启动协议](../server/README.md#桌面外壳启动协议)。App 与便携版沿用同一套公开 HTTP 接口，`/login/launch` 均返回 `portable`。源码启动和便携版继续使用原来的启动命令。
- App 和便携版共用 `packaging/data-dir.ts` 的目录查找和迁移，也共用数据目录的运行锁。`acquireInstance` 的 `exclusive` 模式在已有实时占用时直接返回空。App 自身再用 Electron 单实例锁唤起已有窗口。
- App 使用持久会话，首次在后台完成一次性登录，重开时先尝试续用。关闭主窗口会退出桌面进程，并等待后端关闭数据库。桌面设置和日志在系统应用数据中的 `Inklamp Desktop` 目录。
- 桌面构建命令为 `npm run build:app:win` 和 `npm run build:app:mac`，输出在 `dist/app/`。便携发行包继续输出在 `dist/`。两种构建复用生产依赖筛选、前端产物和锁文件，桌面版使用 Electron 内置 Node。

### 2026-12-02 · M2-H 考后回忆与转补考（只增不减，types.ts 没改）

**core**
- 新模块 `afterexam/`（纯函数，没有进 `index.ts`，用子路径 `@exam/core/afterexam/index.ts` 引；前端只引 `afterexam/recall.ts` 的类型）：
  - 回忆：`RecallMark = 'hit' | 'miss' | 'unsure'`、`RecallPointMark`（考点 id、名字、当时的分层、标记、`from?: 'mark' | 'text'`）、`hitRate(marks, extra?, points?, predicted?)` → `HitRate`（每层 `predicted / hit / miss / unsure`、`extra`、`marked`）、`hitRateText`（「预测的必考 12 个，考了 10 个；重点 8 个，考了 5 个；有 3 道题不在考点里」）、`predictedOf`、`recallDue`（「考完了？」何时出现，见 server/README）、`termLabel`（「2026–2027 学年第一学期」：9–2 月第一学期、3–8 月第二学期）、`recallTitle`、`examMonth`，常量 `RECALL_WINDOW_DAYS = 60`、`DEFAULT_EXAM_MINUTES = 120`。
  - 补充文字对考点：`recallMatchRequest(courseName, notes, points)`（步骤 `recall_match`，promptVersion `recall-match-v1`，**不进 `extract.PROMPT_VERSIONS`**，所以课程包 manifest 的 `promptVersions` 不变；考点用 P1…Pn 给模型、校验时换回 id；学生原话放 `<回忆>` 数据块并声明其中要求一律忽略；不指定型号、关思考）、`buildMatchUser`、`makeMatchValidator`，`RECALL_NOTES_MAX = 3000`、`RECALL_ITEMS_MAX = 30`。
  - 转补考：`recallBoost(own, pack[])`（自己期末回忆「考了」× 1.5；课程包每份 +0.15、封顶 1.3；取较大的）、`assumedMakeupDate(now)`（补考日期不知道时 + 28 天）、`clampBoost`、`addDaysKey`。
  - 课程包：`PackRecall`、`toPackRecall`、`RECALL_PACK_FILE = 'recalls.jsonl'`、`RECALL_PACK_MAX = 20`。
- `learner.PlanCourse` 多可选 `boost?: Record<pointId, number>`：只乘在「增益 ÷ 分钟」上决定先排谁、取舍时先留谁（限制在 1–3），不改 `items[].gain`、预计分、「只求及格」够不够的判断和 `dropped[].expectedLoss`。按课程表走时课的先后不变（只比不同课程之间先上哪门）。不给或给 `{}` 时结果和以前逐项相同（`afterexam/afterexam.test.ts` 断言）。

**server**
- 数据库迁移：新增一条，建 `exam_recalls`、`course_makeup`（SQL 在 `src/afterexam/migration.ts`，`db.ts` 的 `MIGRATIONS` 末尾挂一行）。本分支里它跟在第 6 条后面；**合并时排在第 9 条**（第 7 条 M2-E、第 8 条 M2-D），只建新表、和第 7、8 条互不依赖。`vision.test.ts` 的「迁移 6」测试改成不写死总条数。
- 新接口（`src/routes/afterexam.ts`，形状见 server/README「考后回忆与转补考」）：`GET /api/afterexam`、`GET /api/courses/:id/afterexam`、`PUT …/afterexam/recall`、`POST …/recall/match`、`POST …/recall/items/:i`、`POST …/photo/quote`、`POST …/photo/read`（multipart，`app.ts` 的上传大小放宽规则多一行）、`POST / DELETE …/afterexam/makeup`。
- 转补考不加课程字段：课程上的 `examAt` 改成补考日期（不知道时先按 28 天后排）、`passOnly` 打开，原来的期末日期、先估的日期、转之前的 `passOnly` 记在 `course_makeup`；`Course` 对象和 `GET /api/courses` 没变，前端用 `GET /api/afterexam` 的 `makeup` 判断。
- 计划：`routes/learn.ts` 的 `planSetup` 里每门课多一行 `planBoost(ctx, co)`（`src/afterexam/service.ts`），给 `PlanCourse.boost`。
- 课程包：公开层多可选 `recalls.jsonl`（`pack.ts` 读、写、导入各一处挂载，逻辑在 `src/afterexam/pack.ts`）；`formatVersion` 仍是 1，旧包照常导入；`PackCounts` 多可选 `recalls`（包里有回忆时才有，所以旧测试的 `deepEqual(counts, …)` 不受影响）。
- 回忆时「加进考点」的新考点写进基础层（`origin: 'student'`，没有往年题）并记一条 `set_tier → key` 修正：考点指纹变了，课程表会显示「考点有变化 · 重新排课」（同学生改考点）。

**web**
- 路由：`COURSE_TABS` 多 `afterexam`（`#/c/<id>/afterexam`，`link.afterExam(id)`）；课程「⋯」多「考后回忆」。
- 新页面 `pages/AfterExam.tsx`、组件 `components/afterexam/`（`MarkList` 三态标记、`NotesCard` 补充文字 / 拍照 / 新考点、`RateCard` 命中率和估分、`MakeupCard` + `MakeupDialog`、`AfterExamBanner` 课程页顶部提示、`HomeRecall` 首页提示、`rate.ts` 纯函数）、接口 `api/afterexam.ts`（含全站一份的摘要 `useAfterExamBriefs / useAfterExamBrief / reloadAfterExam`，课程列表变了自动重取）。
- `App.tsx` 课程页头下挂 `AfterExamBanner`；`CourseHeader` 转了补考的课日期写「补考 · 2月27日」/「补考日期还不知道」（点了去考后回忆页），日期没定时不显示倒计时；首页「考试」卡片考完没记时写提示（代替预计分），转了补考写「补考 · 日期」。

### 2026-12-02 · M2-E 模拟冲刺（出模拟卷、考场、判分、复盘；types.ts 没改，迁移第 7 条）

**core**
- 新命名空间 `mock`（`index.ts` 加 `export * as mock`），全是纯函数，类型只在命名空间里（`MockLength`、`Blueprint`、`AssemblePoint` / `AssembleCandidate` / `AssembledItem`、`ItemKey`、`MockAnswer`、`ItemGrade`、`ExamClock`、`MockReport` 等）：
  - 卷子结构 `blueprintFor(papers, length, pointTypes)`（照最近一套往年卷；没有往年卷时常见结构 100 分 120 分钟）、`sectionsOfPaper`、`scaleSections`、`kindOf`（choice / blank / calc / text）、`compatible`（题型能不能互相顶）。
  - 组卷 `assembleMock(input)`：分层权重 × 薄弱程度 × 题型 × 分值相近（`sizeFit`）× 有现成题，同一考点重复大幅降权；题源优先级 换数题 > 没做过的往年原题 > 没做过的习题 > 存下的 AI 题 > 做过的旧题 > `generate`（要 AI 新出）；`recent` 里的不出。
  - 判分 `gradeItem`（program：`verifyAnswer`；match：`matchChoice` / `matchBlank`；rubric：等 AI 或自评）、`settleRubric`（证据必须是学生原文，否则这条归零）、`scaleRubric`、`studentScore`、`isCorrect`（得分到满分 8 成算做对）。
  - 程序核对 AI 出的计算题 `runCheck` / `claimMatches` / `stemHasMatrices`，`CHECK_KINDS`：det、rank、inverse、product、solve、nullspace、nullity、eigenvalues。
  - 计时 `newClock / startClock / pauseClock / resumeClock / stopClock / settleClock / pauseStats`（超过 `AUTO_PAUSE_SEC` = 120 秒没收到保存就从最后一次保存起自动暂停）；成绩单 `buildReport`、`scoreDelta`。
- `PROMPT_VERSIONS` 加 `mock_question: 'mock-question-v2'`、`mock_key: 'mock-key-v2'`、`mock_grade: 'mock-grade-v2'`（课程包 manifest 的 promptVersions 因此多这三项）。提示词在 `server/src/qgen/prompts.ts`。

**server**
- 数据库迁移第 7 条：`qgen_questions`（AI 出的题）、`qgen_keys`（AI 给往年原题配的答案）、`mock_papers`、`mock_items`，都随课程级联删除。`schemaVersion` = 7。`vision.test.ts` 里「迁移 6 续迁」的断言改成跑到最新一条（原来写死 6）。
- 新路由 `routes/mock.ts`（app.ts 挂一行），接口见 `server/README.md`「模拟冲刺」。新模块 `mock/**`、`qgen/**`。
- 作答记录：程序判的 grader `cas`、直接比对 `exact`（交卷时记、更新掌握度）；AI 判的 `llm`（只记作答，学生确认或改分后才更新掌握度，作答行的 `correct` 跟着改）；自评 `self`。没答的不记。`confidence` 一律 `maybe` + `confidenceDefault`。
- AI 出的题 id `gen:<题干哈希前 16 位>`。为了让错题本、助教、「看答案和思路」认它，在三个文件里各加了一个分支（都调 `qgen/resolve.ts`）：`routes/mistakes.ts`（`MistakeItem` 多可选 `generated: { verified }`，出处 `code` 写「AI 出的题」）、`lessons/tutor.ts` 的 `resolveQuestion`（来源写「模拟卷里 AI 出的题…」，程序核对过的当程序答案）、`solutions.ts` 的 `resolveTarget`（出题时已存好「答案和思路」，读存下的，不再调模型）。
- 出题时往 `meta` 存一份 `solution:<courseId>:<hash>`（沿用 `solutions.ts` 的 StoredSolution 格式，删课时一起删）。
- 课程包：AI 出的题这一轮没有放进课程包（`pack.ts` 不在本线范围），模拟卷记录和作答也不进。

**web**
- 路由：课程标签多 `mock`（「冲刺」，`COURSE_TABS` 和 `CourseHeader` 的 TABS 各加一项）；`#/c/<id>/mock?m=<mockId>` 是草稿或成绩单，`&exam=1` 是全屏考场（`App.tsx` 的 `isExam`：不要侧栏、课程页头和页面边距）。`link.mock(courseId, { m?, exam? })`。
- 首页「下一步」：`GET /api/mock/next` 有结果时优先（做到一半的「接着做」，离考试 7 天以内「做一套模拟卷」），`components/mock/next.ts` 的 `mockNextStep`。
- 新文件：`api/mock.ts`（`api/index.ts` 再导出）、`pages/Mock.tsx`、`components/mock/`（`ExamRoom` 考场、`ItemInput` 答题输入、`Review` 逐题复盘、`Report` 成绩单和走势、`labels.ts`、`next.ts`）。复用练习页的 `MatrixInput`、`QuestionBody`、`SolutionView`（看答案和思路）、`TutorPane`（让助教讲，在抽屉里）。

### 2026-12-02 · 七线合并后验收修复（前端；不改接口含义，只读后端新加的字段）

- 练习页：只有 `basis: 'materials'` 的课用 `MaterialPractice`；有往年卷的课即使考点下挂了资料习题也用 `PointPane`（试一题 / 讲解 / 练习 / 复习、往年考情、预计分变化、让助教讲都在）。`PointPane` 新属性 `exerciseIds`；大题名是「资料习题」或在 `exerciseIds` 里的题出处写「资料习题」、不写分值，题目列表标题按内容写「往年题」「资料习题」「往年题和习题」。
- 考场（`ExamRoom`）：`save()` 返回 `Promise<{ status, clock } | null>`，同一时间只发一个，存完还有改动就再排一次；离开考场、`pagehide`、切到后台时把没存的用 `keepalive` 发出去（`RequestOptions.keepalive`、`saveMockAnswers(id, body, { keepalive })`），浏览器里还有没存上的改动时 `beforeunload` 提示（`launchModeNow() === 'desktop'` 时不拦）。页面的表走完先对一次表：后端说暂停着就显示暂停，后端还剩超过 10 秒就按后端的表接着走，都不是才 `submit({ timeUp: true })`；交卷被拒时认 409 + `{ status, clock }`（`api/mock.ts` 的 `timeUpRefused`，没有这个形状的 409 按普通错误显示）。暂停遮罩盖住整块卷面（卷面 `invisible`），有「离开考场」；剩余时间按分钟往下取，和页头一致；`pauseText` 写「共不到 1 分钟」。
- 考试日期：`components/afterexam/rate.ts` 新 `examWhen(brief, examAt)` → `{ line, short, days, makeup }`（去掉 `makeupDateLine`），首页考试卡片、计划页考试卡片、侧栏、自测单和一页纸的页眉共用：补考日期还不知道时写「补考 · 日期还不知道」、不给天数，侧栏写「补考」。侧栏课程名右边只放一个灰字（天数 / 今天 / 已考 / 补考，没有日期的示例课写「示例」）。
- 示例课：接口挪到 `web/src/api/sample.ts`（原 `components/sample/sample.ts`），加 `showSampleMark(course)`（课程名里已经有「示例」就不另加标签）。首页：有自己的课时「下一步」不推示例课，今天的任务和考试卡片里示例课排最后，考试卡片里写「示例课 · 用不到可以在课程页的「⋯」里删掉」；考试卡片顶上 `SampleLink`「看示例课」（`GET /api/sample` 的 `courseId` 为空才显示，删了能再导入）。接上 AI 后示例课第 1 课没上过时照样放回放，底部「自己上这节课」（`SampleReplay` 新属性 `onOwnLesson`）。
- 冲刺页：`GET /courses/:id/mocks` 的 `draft` 显示成「刚出的卷，还没开始」（不要了 / 换一套 / 去开始），「换一套」出新卷后删掉旧草稿（草稿页同样）；选的卷子长度记在 localStorage `ecw.mock.length`。成绩单「各考点」和 `TierChip` 新属性 `materials`（低一层写「了解」）。复盘填空的「也认」每个写法都按公式画。
- 只有资料的课：考后回忆的分层和收起标题写「了解」「不考」（`tierGroup(t, materials)`），右栏写「了解级的考了 N 个」「说不考的考了 N 个」；`rateLines(rate, { materials, added })` 的「有 N 道题不在原来的考点里，已加进 k 个新考点」（`extra` 含义不变，和后端一致）。各处「往年卷」说法改成资料：冲刺、考后回忆、课堂（「正在分析资料」「资料已经传好了，还没分析」）、建课 / 资料页、课程名占位「读到课程名会自动填」、接 AI 卡片、课程包（往年卷的题和资料习题分开数，0 套往年卷不提往年卷）。
- 分析：`useAnalysis` 开始或接着一个任务时 `reloadCourses()`（`activeJobId` 跟着变）；课堂页分析中每 3 秒连课程一起重取。建课页还没放资料时右栏是「分析完会得到」三行说明。
- 设置「花在哪了」：`usageRows` 归成 分析资料（含 classify_source、extract_material、extract_exercises、merge_material、syllabus）/ 上课 / 助教 / 模拟卷 / 自测单和一页纸 / 照片识别 / 看答案 / 考后回忆 / 其他。
- 启动方式：`LaunchMode` 多 `'desktop'`（前端已认，后端 `GET /login/launch` 要在桌面 App 里返回它）：需要登录页写「关掉 Inklamp 再重新打开」，设置页「退出后，关掉 Inklamp 再重新打开就能登录」，连不上时「Inklamp 已经关了：重新打开 Inklamp 就行」。`client.ts` 新 `launchModeNow()`。

### 2026-12-02 · M2-C 到 M2-I 七线合并时的接线（后端；协调者在 0a959cf、a3c94a2 里做的，补记）

- 数据库迁移：第 7 条模拟冲刺（`qgen_questions`、`qgen_keys`、`mock_papers`、`mock_items`），第 8 条考后回忆（`exam_recalls`、`course_makeup`），都随课程级联删除；M2-D 没加迁移。`schemaVersion` = 8。
- 打包：`scripts/build-portable.ts` 的 `runtimeFiles` 把 `server/assets/`（示例课程包）整个带上，放在和 `server/src/` 同级（`sample/index.ts` 按相对路径找）；`package-files.test.ts` 查示例包在包里。
- 删课（`DELETE /api/courses/:id`）：同一个事务里删课程、AI 解答（`deleteCourseSolutions`）、自测单和一页纸（`deleteCourseSheets`）；模拟卷、AI 出的题、考后回忆在各自的表里随课程级联删除。
- 新母题让「行列式」「特征值」等考点也能出换数题：`math.test.ts`、`practice.test.ts` 的断言跟着改；自测单「往年题没有程序答案」的路径改用经济学卷子测。

### 2026-12-02 · 七线合并后验收修复（后端；只加字段，不改已有字段的含义，没有数据库迁移）

**types.ts（只加）**
- `MaterialRef.signal` 多 `'low'`（划重点写「了解、不单独出题」）。`PackManifest` 多可选 `basis: AnalysisBasis`。

**math（core）**
- `VerifyResult` 多可选 `unreadable: true`：读不懂写法（标量、矩阵、向量组解析失败，文字答案的结构解析失败），不是数值不对。
- `structured-answers`：分布列认 `EX`、`DX`、「分布列」后不带冒号；特征对认「特征值 …，对应特征向量 …」两串按顺序配对；方程组通解认「通解」后不带冒号、末尾「k1,k2 为任意常数」。
- 母题识别：`matrix_rank` 的「求…秩」要求秩前面有矩阵或记号（`$A$`、`A`），排除「要求秩序」「追求秩序」，并认「求下列矩阵的秩」；`vector_dependence` 的单独考点名「线性相关（性）」要带「向量」（统计里指相关分析），「线性无关」「线性相关与线性无关」照认。
- 线代母题的分步（逆矩阵、方程组、秩、相关性）逐列写出行变换（换行、倍乘、倍加）和每步之后的矩阵；新导出 `variants-linear.ts` 的 `rowReductionSteps(M, cols?)`（不进 `math` 的导出清单）。步数超过 5 步时中间合成一句。
- 全概率、贝叶斯母题的次品率改成 1%–8% 的百分数（原来 1/10–1/2），同一 seed 出的题变了，快照跟着改。

**mock（core）**
- `matchBlank` 返回 `BlankMatch`（多可选 `unsure`、`reason`）：参考答案是矩阵的按数值比；集合式（`isSetExpr`）按 `normalizeSetExpr` 规范后比，比不上标 `unsure`。新导出 `blankMatrix`、`isSetExpr`、`normalizeSetExpr`。
- `gradeItem`：程序核对 `unreadable` 的、比对 `unsure` 的返回 `pending_self`（`by: 'self'`，带 `reason`），不再直接 0 分；矩阵格子作答在比对填空时按 `cellsText` 读。
- `assembleMock`：填空题位没有现成题时，用答案是一个数或一个概率的母题出换数题（`blankFamily(family)`，按母题的答案类型判断）。
- `clock.overdueSec(clock, now)`：过了截止时间多少秒。

**learner（core）**
- `PlanCourse.noPractice?: string[]`：这些考点只排一次「上课」（`teach`），不排练习、复习、先试一题。`LEARNER_DEFAULTS.solidStreak = 2`：「记得牢」要连对 2 次或已进复习轮（原来 1 次）。

**extract（core）**
- 划重点的信号由代码按原文判（`outlineSignal(partText, point, mark)`、`outlineLevel(text)`）：名字、别名或逐字的 mark 在原文那一句里时，按那句或上面最近的小标题里写的层级给 `must` / `exclude` / `low` / `emphasis`；只在原文里找不到时，模型的引用像「不考」就不给信号，其余给 `emphasis`。原来没对上原文一律 `must`。提示词 `extract-material-v2`（要求把层级原话逐字抄进 mark），缓存不再命中。
- `materialTier`：划重点有 `low` 时最多排到「了解」（课件讲得多、习题多也不升）。`mergeMaterialRefs` 同一页的信号按 不考 > 必考 > 了解 > 重点 取。
- `mergeMaterialPoints(llm, candidates, existing, { outlineAnchors })`：`outlineAnchors: false`（按往年卷分析时）划重点里和旧点名字对不上的条目也交给模型按意思归并，不再自成一组。

**tutor（core）**
- `LessonContextInput.basis?`、新导出 `byMaterials(x)`：按资料估计的课，本课考点写「名字（按资料估计｜必考 / 重点 / 了解）」，不写卷数和每卷分值；资料块说明和「程序核算」标题不说往年题。不传 `basis` 时考点都是 0 套卷就按资料写。

**server**
- `analysis.ts`：`effectiveView` 拆出纯函数 `computeView(ViewInput)`（课程包导入前的预览用同一套算法）和 `liveMaterialRefs`；新 `weightsOf(points)`：还考、但分值算出来是 0 的考点按同层中位数兜底（`syncMastery`、组卷用）；`questionSource(paper, q)`（资料习题写「资料里的习题」，课堂摘录、助教、答案和思路、自测单共用）；`givenAnswer(q)`（题目自带的答案）。
- 课程包：`PackSourceSchema`、拍照上传的 `role` 用全部六种类型（`schemas.RoleSchema` 现在就是 `extract.sourceRoleSchema`）；`papers.jsonl` 带习题（`kind: 'exercises'`）；`PackPointSchema` 多 `description`、`materialRefs`、`fromMaterials`（`priorityWeight` 不进包）；导出 `manifest.basis`，导入时 `saveAnalysis({ basis, sourceStamp: '' })`；导出的资料出处只带还算数的，按资料分析时出处全失效、也没习题的模型考点不导出。`PackCounts.papers` 只数往年卷，多可选 `exercises`。
- 分析：`AnalysisRecord` 多可选 `outlineSources`（每份划重点的指纹，`repo.outlineSourceStamps`）；划重点变了时只有以前用过的划重点删了或改了才清基础层的 `outlineFlag`。`stats` 步骤结果多可选 `outlineUnmatched: [{ name, signal }]`。
- 课堂：`SessionPayload.excerpts: [{ ref, source }]`（示例课回放也有；`SampleReplaySchema` 多可选 `excerpts`，旧包放的时候按这节课的往年题现算）。`slideSnippets` 也找教材，出处写文件名加页码（整份一页的文字资料写最近的小节标题）。课堂上下文传 `basis`。
- 答案和思路：`Solution` 多 `{ by: 'answer', answer, steps: [], text }`（题目自带答案，不调模型）；自测单 `ExampleView.answer.by` 多 `'answer'`；错题本助教没有存下的 AI 解答时用题目自带的答案当参考。
- 模拟冲刺：`setItemScore` 只在这套卷正在 AI 判分时拒绝 `pending_ai` 的打分，其余按自评记；`inputFor(kind, key, options, response, family?, stem?)` 按母题给写法例子（`labels.familyInputHint`、`SET_HINT`），矩阵答案的填空给矩阵格子（`matrixBlankShape(stem)` 按题干推）；开考后配好答案不再改输入方式；`ownKey` 对只有答案原文的题：填空直接比对、大题自评（不用 AI 配答案）；没有往年卷时考点能换数就按有计算题出卷；`saveAnswers` 和交卷在截止后 `TIME_UP_GRACE_SEC` = 10 秒内先存带来的作答再结算（`writeLateAnswers`）。
- 计划：`unpracticeable(points)`（practice.ts）给 `PlanCourse.noPractice`；有自己的课时跨课程计划和 `nextMock` 不排示例课（`sampleMark`）。
- 课程：`courseView` 多 `makeup: { examAt, known, finalExamAt } | null`（`afterexam.makeupOf`）。
- 启动方式：`LaunchMode` 多 `'desktop'`，桌面 App（`packaging/app/server.ts`）启动时记成它，`GET /login/launch` 返回 `{ launch: 'desktop' }`，失败页说「关掉 Inklamp 再重新打开」。已发的安装包要重新构建才带上。
- 示例课程包：`scripts/sample-answers.ts` 给 48 道往年题写上示例卷的答案（选择、填空、结果是数或矩阵的计算题带判法，其余只带原文），manifest 写 `basis: 'papers'`，第 1 课回放第 4 轮改掉前后矛盾的话；`scripts/sample-course.ts` 导出时同样调用。
- 提示文字：没有考点时说「先在资料页点『开始分析』」，不再让学生找往年卷。
- 考后回忆：命中率文字「有 N 道题不在原来的考点里」（和前端一致，`extra` 含义不变）。

### 2026-12-02 · M2-K（math 新增高数母题）

- `VARIANT_FAMILIES` 新增 `derivative`（求导）、`indefinite_integral`（不定积分）、`definite_integral`（定积分）、`limit`（函数极限）、`first_order_ode`（一阶微分方程）。生成器保留 `params.answerContent`、`explanation.facts` 和 `explanation.steps`，课堂例题与检查题按 `family` 和 `seed` 生成。
- 五类 `AnswerSpec` 均沿用 `{ type: 'text', value: string }`。`value` 以中文题型标题标识核对规则，并包含可展示的 Markdown 和 LaTeX。求导题携带适用范围，不定积分题携带被积函数与适用范围，微分方程题携带方程与适用的初值。`params.answerContent` 只含标准结果。
- `parseCalculusExpression` 读取四则、乘方、常见初等函数、简单 LaTeX、全角符号和隐式乘法。求导题的标准答案用 `mathjs` 符号求导生成，核对时在题设范围内按标准答案派生的种子取点。判定阈值为 `5e-7 + 1e-8 * max(abs(作答值), abs(标准值))`。定积分和有限极限以精确形式展示，作答按有限实数比较。
- 不定积分对学生的答案求导后与被积函数逐点比较。省略任意常数仍可判对，此时 `verifyAnswer` 同时返回 `ok: true` 和 `reason: '别忘了 +C'`。一阶微分方程对显式 `y(x)` 代回方程并核对给定初值，通解支持一个线性出现的任意实常数。

### 2026-12-02 · M2-L 拍照作答判分（纸上做大题，拍照让 AI 按步骤给分；只增不减，types.ts 没改，迁移第 9 条）

**core**
- 新模块 `photo-grade/`（纯函数），**不从 `index.ts` 汇总导出**，用 `@exam/core/photo-grade/index.ts` 引：
  - 提示词与校验：`PHOTO_RUBRIC_SYSTEM / buildRubricUser / makeRubricValidator`（没有要点的题配参考答案和 2–5 条要点，最后一条是最终答案；给了参考解答时按它拆）、`PHOTO_GRADE_SYSTEM / buildPhotoGradeUser / makePhotoGradeValidator`（逐条给分并引学生原文、第一处错 `firstError { quote, why }`、学生的最终答案 `final`、哪条是最终答案 `finalItem`）。学生解答放进 `<学生解答>` 数据块（`cleanStudentText`：去掉冒充数据块边界的标签和 `@@META`，保留换行，≤ 6000 字），题目、参考答案、要点过 `tutor.sanitizeMaterial`。
  - `programRubric(ex, max)`：程序答案（`math.exampleSteps` / `stemSteps` 的分步）列要点，去掉验算，最后一条「最终答案」占 4 成（`splitScore`、`groupSteps`，步骤多时相邻的并成至多 4 条）。
  - `settlePhotoGrade({ rubric, output, student, max, spec? })` → `PhotoGradeResult`：证据对不上学生原文的这条归零（复用 `mock.settleRubric`），写给阅卷人的话（`instructionLike`）不算证据；第一处错的原文找不到只留「错在哪」；有 `spec` 时 `checkFinal`（`math.verifyAnswer`）核对最终答案，和 AI 给最终答案那一条的结论不一样时以程序为准（`program.overrode`、`aiGot`）；程序说不对时 `correct` 为假。`tidyMath` / `tidyResult`：说明里不在矩阵环境里的 `&` 改成逗号（否则公式渲染报错）。
  - 报价估算 `gradeTokens`、`rubricTokens`（单价由 server 给）；`joinTranscripts`（几张照片的字拼起来）。
- `PROMPT_VERSIONS` 加 `photo_rubric: 'photo-rubric-v1'`、`photo_grade: 'photo-grade-v1'`（课程包 manifest 的 promptVersions 因此多两项）。

**server**
- 数据库迁移第 9 条（`src/photo-grade/migration.ts`，`db.ts` 的 `MIGRATIONS` 末尾挂一行）：`photo_grades`（随课程删；`mock_id` 引用 `mock_papers`，随模拟卷删）、`photo_grade_images`（随记录删；学生删照片后 `jpeg` 置空）。本分支里它跟在第 8 条（M2-H）后面；**合并时如果别的线也加了迁移，排在它们后面即可**（只建新表，只依赖第 7 条的 `mock_papers`）。
- 新接口（`src/routes/photo-grade.ts`，形状见 server/README「拍照作答判分」）：`GET / POST /api/courses/:id/photo-grades`、`GET …/:gid`、`GET …/:gid/images/:n`、`POST …/:gid/grade`、`POST …/:gid/regrade`、`POST …/:gid/confirm`、`DELETE …/:gid/images`、`DELETE …/:gid`。`app.ts` 加了挂载行和上传大小放宽一行（`POST …/photo-grades` 是 multipart）。
- 判分：识别复用 `vision.recognizePage`（步骤 `vision_page`，同一套缓存键）→ 要点（程序列的 / 模拟卷的判法 / AI 出题带的 / `qgen_keys` 存的；都没有时 `photo_rubric` 配一份存进 `qgen_keys`，存的 JSON 比 `GenKey` 多一个 `finalIndex`（类型没改，模拟冲刺读时忽略），模拟冲刺以后也直接用）→ `photo_grade` → 程序核对。新的模型步骤 `photo_rubric`、`photo_grade`（JSON，记进 `llm_calls`，usage 分组算「其他」）。
- 作答：判完记一次（grader `llm`、`confidenceDefault`、`input` 是识别出的字），不动掌握度、判错的进错题本；改字再判改同一条作答；学生确认后才 `learner.onAttempt`。模拟卷里的题（`src/photo-grade/mock.ts`，只读写 `mock_items` / `mock_papers` 的现有字段，没改 `mock/**`）：考场里附照片记成「在纸上做」，交卷后判完写进这道题的成绩（`status 'ai'`），确认走 `mock/grading.ts` 的 `setItemScore`。
- 照片、识别出的字不进课程包（`pack.ts` 没动，测试核对过），不写日志；删照片时同时删识别结果的本机缓存。

**web**
- 新文件：`api/photo.ts`（没进 `api/index.ts`，组件直接引）、`components/photo/`（`PhotoGrade` 练习页和错题本复测的拍照交、`ExamPhotos` 考场里附照片、`MockPhotoGrade` 复盘里报价和判、`PhotoResult` 得分 / 第一处错 / 程序核对 / 逐条给分、`Transcript` 识别出的解答和改字再判、`PhotoPick` 缩略图、`usePhotoPicker` 选照片（`photoToJpeg`）、`PhotoError`、`labels.ts`）。
- 挂载：`learn/AnswerPanel.tsx`（作答区「拍照交」：选择题、课堂题不给；确认后按 `POST /attempts` 的结果进「记下之后」，上面留着判分结果）——练习页和错题本复测共用它；`mock/ExamRoom.tsx`（大题下面「拍照交」）；`mock/Review.tsx`（`ReviewCard` 多可选 `photo: { mockId, onPayload }`，`pages/Mock.tsx` 传一行；逐条给分的证据、说明、评语改成按公式渲染）；`learn/MistakeDetail.tsx`（多行带公式的「我的答案」按公式渲染、占整行）；`learn/labels.ts` 的 `GRADER_LABEL.llm` 由「课堂上老师判」改成「AI 判」（拍照判、模拟卷 AI 判的作答也是 llm）。

### 2026-12-02 · M2-J 手机扫码刷题（同一个 Wi-Fi；types.ts 没改，没有数据库迁移）

**server**
- 新模块 `server/src/mobile/`（`controller.ts`、`phone-app.ts`、`routes.ts`、`net.ts`、`rate.ts`、`index.ts`）。`app.ts` 只加两行：`api.route('/', mobileRoutes(ctx))`，`close()` 里先 `closePhone(ctx)`。`main.ts`、`packaging/**` 没改：源码启动、便携版、桌面外壳停服务都调 `AppHandle.close()`，局域网服务随之立即停止。
- 「主服务只监听 127.0.0.1」不变。学生点「手机刷题」（`POST /api/mobile/start`）后，另起一个只在本机私网 IPv4 地址上监听的 HTTP 服务（端口随机，几个地址共用），只挂手机版页面（`/m/`、`/assets/*`）、配对和放行清单 `PHONE_ROUTES` 里的 11 个刷题接口（和电脑端同路径、同一套路由代码、同一个库），电脑端其余接口一个都不挂。对端不是私网地址（10/8、172.16/12、192.168/16、169.254/16）连接即断；Host、Origin 按监听地址校验；限速。
- 电脑端新接口 `GET /api/mobile`、`POST /api/mobile/start`、`PUT /api/mobile/enabled`、`DELETE /api/mobile/phones[/:id]`；局域网服务上的 `POST /api/phone/pair`、`GET /api/phone/me`、`POST /api/phone/logout`。形状和安全边界见 `server/README.md`「手机刷题（M2-J）」。
- 配对码（32 字节、5 分钟、一次性）和手机会话（cookie `inklamp_phone`，32 字节、绑定手机地址、2 小时不用或 12 小时失效、最多 4 台）都只在内存里；`meta` 表只多一个键 `mobile_enabled`（默认没有 = 关）。电脑端会话 token 不进局域网服务。
- 手机上的作答和电脑上一样记：往年题 `grader: 'self'`，换数题 `grader: 'cas'`，都是 `confidence: 'maybe'`（手机上不问把握，同电脑上不选）；自测单照旧记 `sheet:<pointId>`。

**web**
- `App.tsx`：路径是 `/m` 或 `/m/…` 时进手机版（按需加载 `web/src/mobile/PhoneApp`），原来的外壳改名 `DesktopApp`，行为不变。
- 新接口文件 `web/src/api/mobile.ts`（没从 `api/index.ts` 再导出）。手机版在 `web/src/mobile/`：路由在 `#` 后面（`#/`、`#/mistakes`、`#/sheet`、`#/practice?c=&p=&m=`、`#/retest?c=&q=`、`#/sheet/<课程>`），扫码进来的 `#p=<配对码>` 先取走并从地址栏、历史记录里抹掉。复用 `QuestionBody`、`MatrixInput`、`VerifyCompare`、`RecordedSummary`、`SolutionBody`、`TutorText`、`Rich`、`learn/labels` 和 `api/` 里的函数，没改它们。手机版去掉电脑版 body 的最小宽度、深色跟系统、输入框 16px。
- 电脑端：侧栏设置上面一行「手机刷题」（`mobile/desk/PhoneEntry`，二维码弹窗按需加载 `qrcode-generator`）；设置页加一张卡片（`mobile/desk/PhoneCard`，开关）。状态全站一份（`mobile/desk/store.ts`）。

### 2026-12-02 · M2-M 公共课基础包（只增不减，types.ts 没改，没有数据库迁移）

**资源与脚本**
- `server/assets/public-courses/<id>.cpack`：四门全部自编的公共课（`calculus-1` 高等数学（上）、`linear-algebra` 线性代数、`probability` 概率论与数理统计、`modern-history` 中国近现代史纲要），许可「本项目自编，随项目许可发布」。每个包是普通课程包的公开层（`readPack` 照常校验）加一个 `public-course.json`（`server/src/public-courses/format.ts` 的 `PublicCourseFileSchema`：章节、分层和纯文字说明、每道题的答案和思路、按要点判分的参考答案和评分要点、每道题的核对方式、两套模拟卷的试卷 id）。便携包和 App 已经整个带上 `server/assets/`，不用改打包脚本。
- `scripts/public-courses/`：手写大纲（`courses/*.ts`，章 → 课 → 知识点，分层按常见考法估计）、出题和核对（`draft.ts`：模型起草、独立作答、判断是否同一结果、史实逐条核对；`numeric.ts`：mathjs 数值核对；线代用 core `mock.runCheck` 按矩阵重算）、生成（`build.ts`，见 `eval/reports/m2m-public-courses.md`）、测试（`content.test.ts`）。`scripts/tsconfig.json` 只 include 顶层 `./*.ts`，所以 `scripts/public-courses/` 不在 `npm run typecheck` 里（本线不能改 tsconfig；合并时建议改成 `./**/*.ts`，现在用临时 tsconfig 检查过，没有错误）。

**server**
- 新模块 `server/src/public-courses/`：`index.ts`（`PUBLIC_DIR`、`publicCatalog`、`importPublicCourse`、`publicMark`、`findPublicCourse`、`readPublicFile`、`reconcileTeacherTiers`）、`format.ts`、`routes.ts`（`publicCourseRoutes`）、`hooks.ts`（`publicCourseHooks`）。`app.ts` 只加了三行：两个 import、`api.route('/', publicCourseRoutes(ctx))`、`publicCourseHooks(ctx)`（放在装 `syllabusHook` 那一行后面）。
- 新接口 `GET /api/public-courses`、`POST /api/public-courses/:id/import`，形状见 `server/README.md`「公共课包」。
- 导入不走 `importPack`（它会把题存成往年卷、分层按考频）：自己写库，题按资料习题存（`papers.kind = 'exercises'`，没有资料行），课程依据记为 `materials`（`meta` 表 `analysis:<id>`），必考和了解各记一条 `set_tier` 修正（M2-D 的资料分层里习题不少于 2 道就至少是重点，「了解」只能靠修正表达），答案和思路写进 `meta`（`solutions.ts` 的格式），评分要点写进 `qgen_keys`，课程表和分段计划以 `origin: 'pack'` 写入、考点指纹按导入后的生效视图现算。课程标记 `course.pack.publicCourse = { id, version, name, note, tierSeqs }`（`PackManifest` 类型没改，读的地方自己断言，同 M2-F 的 `sample`）。
- 和老师资料合并：`publicCourseHooks` 在 `JobRunner.syllabusHook` 外面包一层（只在已经装了 hook 时包，`AUTO_SYLLABUS=0` 时分析步骤不变），排课前调 `reconcileTeacherTiers`：老师资料给了必考 / 不考 / 重点信号的知识点，撤掉包里记的那条分层修正。

**web**
- 新目录 `web/src/components/public-courses/`：`api.ts`（接口、`publicMark`、`statsText`；接口放这里，没进 `web/src/api/`，同示例课）、`PublicCourses.tsx`（`PublicEntry` 首页没有课程时的「从公共课开始」、`FromPublic` 建课页 `#/new?from=public`、`PublicCourseList`、`PUBLIC_HREF`）、`PublicImportDialog.tsx`（看章节，填课程名、考试日期、基础，复用 `CourseInfoCard bare`，导入后进课堂页）、`PublicMark.tsx`（页头 `PublicChip`「公共课包」，悬停用 title 显示说明；侧栏 `PublicTag`「公共课」）。
- 挂载点：`pages/Home.tsx` 空状态在 `<SampleEntry />` 后面多一行 `<PublicEntry />`；`pages/NewCourse.tsx` 多 `from === 'public'` 的分支和底栏一个「从公共课开始」按钮（只在还没建课时）；`shell/Sidebar.tsx`、`shell/CourseHeader.tsx` 各加一个标记。

### 2026-12-02 · M2-R 公开评测集与回放回归

- 八个公开步骤由 `eval/run.ts` 调用现有提取、课堂、助教、判分和视觉模块。数据及逐项许可在 `eval/datasets/`，只依赖随仓库发布的样本。
- 根目录 `npm run eval:replay` 使用 `eval/recordings/<步骤>.json`，重新构建当前请求、校验原回复并计算指标。版本、系统提示词、消息、图片指纹或调用序列变了，回放失败并提示重录。回放费用为零。
- `npm run eval:record` 供维护者现场录制，单次累计上限 ¥0.50。两种模式都支持 `-- --step <步骤>`。录制按步骤写入，基线数值在 `eval/baseline.json` 独立审查，容差和指标方向在 `eval/config.ts`。
- 现场报告为 `eval/reports/<日期>.md` 和同名机器报告，回放文件名带 `.replay`。公开评测的单元测试已由根目录 `npm test` 的现有匹配规则收录，CI 也运行评测类型检查与完整回放。详见 [M2-R 报告](M2R.md)。

### 2026-12-02 · M2-T 手机离线练习包

- 电脑主服务新增 `POST /api/courses/:id/offline/export` 和 `POST /api/courses/:id/offline/import`。前者返回一个可直接在浏览器打开的 HTML 附件，后者接收手机复制的成绩文字。局域网手机服务沿用自己的放行清单。请求与响应见 [后端说明](../server/README.md#手机离线练习包m2-t)。
- 导出按生效考点和题目归属取题。当天范围复用桌面跨课程计划与手机可刷的动作，错题范围复用待复测和顽固状态。换数题用母题和种子预先计算答案与步骤。往年题优先读程序解、已有答案或已存参考解。自测组沿用 `sheet:<pointId>`。待补答案、待归类的题只供练习。
- 手机和电脑复核共用 `offline/grading.ts` 及数学内核。成绩文字格式为 `INK1`。电脑在 `meta` 的 `offline:signing:v1` 保存独立签发密钥。包中只有可选作答结果的签发凭据。凭据绑定签发批次、课程、考点、题目、当时的程序答案、对错、把握和错因。
- 一份包的每道题共用一个稳定的 `offline:…` 作答主键。导入在同一事务内检查凭据、当前归属和答案，写 `attempts`、完整掌握度状态及适用的自测标记。同一段重贴、部分重叠、同时导入都可以重试。原始作答时间保留在历史里，掌握度的接触时间保持单调。数据库沿用现有表。
- 桌面侧栏在设置上方挂「离线练习包」（原先挂在「手机刷题」下，12-03 手机刷题已移除）。普通 Vite 构建会把阅读器打成 `web/dist/assets/inklamp-reader-*.js`。导出时将它整体内联，源码模式首次导出时在内存构建。便携版和 Electron 使用相同的已构建资源。构建与实测见 [M2-T 报告](M2T.md)。

### 2026-12-02 · M2-P 高等数学（下）母题

- `VARIANT_FAMILIES` 在 M2-K 末尾依次追加 `partial_derivative`、`total_differential`、`gradient`、`directional_derivative`、`double_integral`、`positive_series`、`alternating_series`、`power_series_interval`、`power_series_sum`、`lagrange_extrema`、`second_order_ode`。每项通过 `make(seed)` 生成题干、`answer`、`params.answerContent` 和 `explanation`。课堂从 `exampleSteps` 取得同题的中间结果和步骤。
- 11 类答案都用 `AnswerSpec` 的 `text` 分支。中文标题标明核对规则，和函数答案另带适用区间，二阶方程答案另带原方程及适用的初值。现有取题和判分路由可直接传输这些数据。
- 偏导和梯度对二元函数多点取值，全微分同时独立取 `dx`、`dy`，和函数在题设区间内取点。表达式沿用 M2-K 的实数核对阈值。二重积分展示精确值。二阶方程对学生的解求两次导数并回代，通解检查两个任意常数所对应的初始状态是否线性无关。
- 正项级数判收敛或发散，交错级数判绝对收敛、条件收敛或发散。幂级数核对半径、端点和开闭，不等式与区间可互换。条件极值逐一核对极值点与该点的函数值。学生填写示例和合并时的清单见 [M2-P 报告](M2P.md)。

### 2026-12-02 · M2-Q（math 新增大学物理上母题）

- `VARIANT_FAMILIES` 在高数之后追加 26 类物理母题。本分支共 47 类，编号、匹配正反例和分组见 [M2Q.md](M2Q.md)。`variantFamily(id).make(seed)`、练习题标识和课堂 `exampleSteps` 沿用既有契约。各生成器也由 `math` 以 `variant…` 名导出。
- 物理题返回可读的 `text` 答案。例如 `物理量：动生电动势 ε=1.76 V；感应电流 I=220 mA`。指定位数时标题形如 `物理量（2位有效数字）`。题干列出每项指定单位，`params.answerContent` 供展示，`explanation.facts`、`explanation.steps` 来自同一次物理计算。
- `verifyAnswer` 逐项换算后按参考值比较，默认相对误差不超过 1%，零值须等于零。指定位数时按题目单位将两边舍入到该位数。写等价单位可判对；省写时按该项指定单位理解，答对返回 `ok: true, reason: '记得写单位'`。量纲错误返回 `ok: false` 和具体物理量的单位提示。数值与单位通过既有出题、判题和程序讲解接口传递。

### 2026-12-02 · M2-S 完整备份与恢复

- 设置页的完整备份格式为 `.inklamp-backup` 第 1 版。头部包含程序及迁移版本、课程数、UTC 创建时间、条目长度和整包 SHA-256。上限为 1 GiB，直接存储原始字节。
- `server/src/backup/` 负责 SQLite 一致快照、去凭证、原件及模型结果缓存的读写、旧库暂存迁移、事务替换和中断回滚。照片判分及识别页图随库迁移。学习型 `meta` 与浏览器学习偏好按清单带走。
- 新增本机路由 `/api/backup/{export,inspect,restore,preferences}` 和 `DELETE /api/backup/preview/:id`。检查只建立十分钟预览。确认前在 `DATA_DIR/backups/` 保存当前学习数据，自动完整备份保留最近五份。
- 恢复后作废旧的浏览器登录、一次性登录码及手机配对。启动器继续使用本机密钥校验自己的实例，客户端须保留重新登录时下发的全部会话凭证。恢复过的桌面版在新端口登录后可取回学习偏好。
- 沿用便携版、桌面外壳已经解析的数据目录，本线没有新增迁移和依赖。

### 2026-12-02 · M2-U 遗留问题验收

- 模拟卷的 `POST /api/mocks/:mid/submit` 收到 `timeUp: true` 时以服务器计时。运行中剩余超过 10 秒，或已暂停，返回 409 和当前 `status`、`clock`。运行中剩余 10 秒以内可按超时提交，已提交时重试返回原成绩单。空题在复盘记零分，错题本只收实际作答后的错误。
- 桌面子进程以 `desktop` 启动，无需登录的 `GET /login/launch` 返回 `{ launch: 'desktop' }`。桌面和便携启动器共用本机首选端口策略，默认 3170，支持 `PORT`。被占用时退到空闲端口。页面偏好按实际端口保存。
- 格式版本 1 的同学课程包可带 `generated-questions.jsonl`，每行标 `source: 'ai'`。有这些题时 `counts.generated` 单独计数。导入恢复可复用的题、解答和评分要点，程序核对标记须经本机重算。旧包继续可导入。带 `public-course.json` 的包在普通预览和导入入口均返回 400，引导走专用入口。
- 公共课导入标记新增可选 `mockPaperIds`。卷面优先用学生的往年卷，其次用公共课模拟卷，其余资料课用常见题型。历史接口用 `fromPublicMock`、卷头用 `from.publicMock` 表示包内模拟卷。公共课考点页显示 `course.pack.publicCourse.note`。仅有可用资料且全部是笔记或未定类型时，按资料建的课才标 `materialsSparse`。
- `solution.by === 'answer'` 带 `source: 'teacher' | 'textbook' | 'code_verified'`。公共课保留包中完整思路。考后回忆用 `hitRateText(rate, basis)` 按分析依据写命中情况。页面用课程对象的 `makeup.known` 判断能否展示补考倒计时。
- 用量接口和设置页共用 `packages/core/src/llm/usage-groups.ts` 的用途表。照片判题和评分要点归照片识别。模拟冲刺、自测单、一页纸、考后回忆、公共课各自计数。本轮没有数据库迁移。

### 2026-12-02 · M3-E 计算机与会计的可核算步骤题

- `packages/core/src/steps/` 提供 33 类母题，在 `VARIANT_FAMILIES` 的物理题之后追加。网络 3 类、计算机组成与数字逻辑 4 类、操作系统 8 类、数据结构 11 类、关系数据库 3 类、会计 4 类。生成器经 `math` 导出，`make(seed)` 和 `exampleSteps(family, seed)` 均读取同一道题的参数、标准写法、课堂中间结果和讲解。
- 沿用 `AnswerSpec` 的 `text` 分支。`answer.value` 以 `步骤题·` 开头，含中文核对规则和标准结果，多解题按需附带核对所用的题设。`params.answerContent` 是学生可直接填写的示例。传输、存储和离线回导须保留完整的 `answer`。网络布局检查边界和重叠，安全序列模拟资源释放，逻辑式检查全部输入组合，最短路径和生成树允许并列解，会计分录逐方向、逐科目对账。
- 沿用 `GET /api/math/variants/:family?seed=`、`POST /api/math/verify` 和课程内的程序讲解入口。过程题的 `explanation.facts` 和 `explanation.steps` 含逐次访问、执行时段、排序趟次或距离表。母题编号、33 条输入提示及实测结果见 [M3-E 报告](M3E.md)。

### 2026-12-02 · M3-B 公共课基础包第二批

- 公共课目录增加 `calculus-2`（高等数学（下））和 `physics-1`（大学物理（上）），共六门。两个新包均为第 1 版，随 `server/assets/public-courses/` 分发。现有导入响应直接返回章节、课、考点、题和分段计划数量。
- 两包使用现有母题标识登记 11 类高数、26 类物理换数题。包中保留生成种子和判分用的 `answer.spec`。程序核过的原题在给学生看的 `answer.content` 首段写结果，后面写步骤。导入器继续保存每道题的完整解答和按要点判分的参考。
- 生成器支持 `--cache-only`，第二批按门保存回复缓存及累计支出。高数复核底稿把独立算式绑定到题干和选项的指纹，换题要同时更新复核。课程范围、学生入口和重建命令见 [M3-B 说明](M3B.md)。

### 2026-12-02 · M3-C 程序设计题「跑用例」

- `@exam/core/code/index.ts` 提供独立的 `CODE_FAMILIES`、`makeCodeVariant(language, family, seed)`、`resolveCodeQuestion(id)` 和 `sameOutput`。题号为 `code:<c|python>:<family>:<seed>`。程序设计课显式选母题，数学课继续使用原有注册表。对外题面和服务端参考源码分别存放。
- 新增 `GET /api/code/families`，以及 `POST /api/code/variant`、`/api/code/run`、`/api/code/grade`。读输出、填空、函数和整段程序均由本地 Wasm 实际执行。C 使用 WCC，Python 使用 MicroPython。编译和逐组执行在受限工作线程中完成，每组重建内存和输入输出。
- 内置题提交可带 `record`。使用已有 `grader: 'cas'` 和 `recordAttempt`，按提交编号幂等记作答及掌握度。试跑、自拟用例和遇到未支持特性的作答不入账。现有表结构和共用 `Attempt` 类型均沿用。接口和接入示例见[后端说明](../server/README.md#程序设计练习m3-c)，选型和验证见 [M3-C 报告](M3C.md)。

### 2026-12-02 · M3-D 本机模型、按步骤分工和版本提醒

- 新预设 `ollama`、`lmstudio`、`llamacpp` 均免密钥。设置页按固定回环地址发现型号，连接测试多返回 `classroomReady`。存为主模型时使用现有 `secrets.json` v2，`masked` 返回空字符串。云端和旧版设置继续使用原有格式。
- 混合开关与选中的本机型号存在 `meta` 的 `llm.hybrid`。默认关闭，已接云端时可启用。`classify_source` 和两个新的去重步骤 `dedup_points`、`dedup_questions` 使用本机型号。主模型继续负责归并、出题、课堂、助教和判分。子步骤沿用课程与任务编号，`llm_calls.model` 沿用 `服务商:型号`，本机费用为零。
- 便携版与桌面版在共用后端启动时检查发布清单。更新偏好存在 `meta` 的 `updates.enabled`，可随时关闭。读取本机状态不触发外部请求。默认的发布渠道是已配置项目的 GitHub Releases，没有仓库或清单地址时保持离线。接口、配置和验收记录见 [M3D.md](M3D.md)。

### 2026-12-02 · M3-A0（桌面组件与主题地基）

- 桌面外壳、首页、课堂和设置使用 shadcn/ui 的 React Aria Vega 预设。全站采用浅色暖纸墨蓝、深色暖暗琥珀，色值在 `web/src/themes/mono/theme.css`。系统外观的变化同时更新桌面、手机和浮层。普通主按钮用中性 `--primary`，强调动作用 `Button variant="brand"`，关键数字用 `text-brand`。使用位置见 [M3-A 约定](M3A.md)。
- `--muted` 表示弱底色，辅助文字用 `--muted-foreground`。`--accent` 表示中性悬停底。旧页面直接使用新的工具类，Vite 只在 HeroUI 组件样式层翻译依赖内部含义相反的引用。弹层和页面共用根主题，移除页面上的 `data-ui` 标记。
- 公共入口在 `web/src/components/ui/`。数字和分段日期输入、表格行选与键盘导航采用 React Aria。度量使用 Meter，全局提示通过 `lib/notify.ts` 调用 sonner，图标统一取自 Gravity。`components/ui.tsx`、`components/states.tsx`、`components/kit/` 的原导出保留转发，已有页面可按组迁移。
- 首页考试卡沿用课程、预测和课程表的现有响应。课程页头和侧栏读取公共课标记，侧栏可打开离线练习包，课堂同时展示判对与判错时返回的原因。截图、字段用法、键盘实测与合并注意事项见 [M3-A0 报告](M3A0.md)。

### 2026-12-02 · M3-H 课堂过关、拆步和复测

- 开课、恢复、回合、下课的 HTTP 路径沿用原约定。课堂按段持久化五种状态。客户端读 `gate.phase` 获取真实状态，旧 `gate.status` 保留映射。只有 `passed` 增加 `progress.answered`，暂缓和补救段显示在 `progress.unpassed`。打开旧会话时，将有明确判对记录的段视作已过关。
- 课堂提示词升为 `lesson-turn-v10`。程序负责题号、判对、推进、幂等和计费。题卡只公开会话内编号，真实种子、固定答案和后续小题保存在服务端。例题仍可公开查解。课堂先用 `plotReply` 收完整围栏，按程序核算值复核正文、选项和记忆；整轮校验、提交后发出图形。老师历史及下课材料里的图均经 `plotHistory` 转成图注。
- `math.splitVariant(family, seed)` 返回题面与同一母题中间结果构成的有序单步题，使用已有 `AnswerSpec`。课堂和练习共用 `onAttempt`。掌握度扩展 `lessonWrong` 与 `lessonRetestOn`，排程优先安排到期复测。作废保留课堂操作记录并撤回该题对考点的影响。新字段沿用既有数据库的对象存储。
- 模拟学生按当前题号提交，逐轮核对 `done.session.gate.phase` 和刷新结果。只有明确暂缓且留下待补记录才允许学生跨过未通过的段。字段示例见 [后端课堂接口](../server/README.md#课堂)，验证记录见 [M3-H 报告](M3H.md)。

### 2026-12-02 · M3-F Word 公式对象与 PDF 行内公式图片

- Word 的嵌入公式在本机转为行内 LaTeX 或独立公式块。MTEF v3/v5 走复合文档的原生流，Ribbit 取嵌入的公式正文。独立对象块使用 `from: 'text'`。部分可读与完全缺失分别写入 `warnings`，完全缺失保留原位 `[公式]`。
- 带文字层的 PDF 若有疑似行内公式小图，在已有的 `SourcePage` 上同时置 `needsVision` 和 `mathHeavy`，并在资料提示中列出页码。识别前原文字可读，浏览器按现有待识别页准备页图。报价、识别、核对及课程包继续使用已有契约。
- 同一课程重传旧 PDF 可补算行内图片标记。已识别的底稿和学生改稿保留。按页识别仍需学生确认；具体格式、费用和样本见 [M3-F 报告](M3F.md)。

### 2026-12-02 · M3-G 课堂和错题助教插图

- 模型在 Markdown 的行首 `plot` 围栏内指定函数、等值线、取点、切线、交点、阴影、离散分布或向量。`packages/core/src/plot/compute.ts` 的 `computePlot(unknown)` 校验后返回 `{ data, warnings }`，不合法时抛错。算式走 M2-K 受限解析器。坐标、斜率、面积和可读图注都在服务端产生。
- 两个对话入口先切分 `@@META`，再由 `PlotStream` 缓存围栏和需要核对的数量句。校验成功后在原 `delta.text` 里一次发送标准三行 `plot` 围栏，中间是一行以 `{"plotVersion":1,` 开头的成品数据。`turn.text`、`message.text` 和历史查询保存或返回同一份正文。失败的图记原因并略过，后续课文继续发送。
- 新一轮模型历史、课堂错题摘录、下课总结通过 `plotHistory` 将成品换成图注。前端只在 `web/src/lib/rich.tsx` 挂载按需加载的 SVG。旧对话沿原有正文路径展示。提示词版本为 `lesson-turn-v8`、`tutor-turn-v5`。本次沿用现有表和 HTTP 路由。[绘图规格和验收报告](M3G.md)

### 2026-12-02 · M3-I 微观经济学计算母题

- `packages/core/src/econ/` 在可核算步骤题后注册 25 类微观母题。标识使用 `econ_` 前缀，生成器由 `math` 导出。`make(seed)` 保留 `params.answerContent`，新增有序的 `params.answerParts`，每项为 `{ key, label, kind, value }`。`exampleSteps(family, seed)` 读取同题的中间结果和中文步骤。
- 继续使用 `GET /api/math/variants/:family` 和 `POST /api/math/verify`。核对随题传回的 `type: 'text'` 标准答案，微观题的整体结果附 `parts: { key, label, ok, normalized, reason? }[]`。字段名可省，具名可换序，漏项保留原位置。类型化调用可用 `math.verifyEconText(value, input)` 和 `math.EconGrade`。程序讲解和整题作答沿用现有入口。
- 需求价格弹性按绝对值核对，收入和交叉弹性按符号核对。价格效应题采用新价格下保持原有效用的希克斯补偿。需求、成本和扩展线按有理式等价核对。母题编号、输入提示、教材出处和实测数字见 [M3-I 报告](M3I.md)。

### 2026-12-02 · M3-J 模拟学生课堂回归

- `npm run eval:record` 和 `npm run eval:replay` 同时运行公开八步和模拟课堂。可用 `--suite public` 或 `--suite sim` 单选，原有 `--step` 继续用于公开八步。模拟课堂单独录制上限为 1.50 元，回放零费用。
- `eval/sim/adapter.ts` 把真实课堂的导入、动作、事件流、刷新和下课转换成逐轮观察。模拟学生只读老师展示的内容。录制保存老师、学生、裁判的回复和请求指纹，回放在独立数据库与随机本机端口上执行当前引擎。
- 门槛按人设与检查项逐格比较。报告保留带会话、轮号的原文，CI 重复回放并逐字节核对机器报告。M3-H 合并时先核对适配层的过关与题卡状态，再用当前基线审查回归。[运行方式与基线](M3J.md)

### 2026-12-02 · M3-A 建课、资料识别与课程包

- 建课、资料、课程包以及资料课练习使用桌面公共 UI。建课和课程包导入共用考试日期、未知日期和基础选择控件，分别保留各自的课程名长度限制和日期范围。识别报价、照片排序和逐页校对共用 React Aria 弹层，任务进度对读屏器保留 `progressbar` 语义。
- 上传、识别接续分析、考点跳转及 `.cpack` 导入导出沿用现有接口。41 个状态的截图、键盘实测、年份快选与公共预算输入框的协调事项见 [M3-A 建课组报告](M3A-A.md)。

### 2026-12-02 · M3-A B 组（练习、错题本、助教和拍照判分）

- 练习和错题复测共用 `components/learn/AnswerPanel.tsx`。换数题的「核对」使用 `Button variant="brand"`。答案对照、作答结果和矩阵输入保留既有导出，手机练习继续复用。错题以课程和题号联合定位，保留了跨课筛选和复测后选下一题的规则。
- 助教的多行输入使用公共 `InputGroupTextarea`。回车发送，Shift+回车换行，组字时的回车留给输入法。助教回复继续由 `components/tutor/store.ts` 按课程和题号保存，流式显示沿用原有的贴底逻辑。
- 练习判分和模拟卷复盘共用照片缩略图、识别文字和判分反馈。练习确认分数用公共 `NumberField`，每次调整半分。逐文件清单、前后对照图和跨组事项见 [B 组验收报告](M3A-B.md)。

### 2026-12-02 · M3-A C 组（考点、计划与模拟考场）

- 考点表格通过公共 React Aria Table 做行选择和方向键导航。改名时暂停表格导航，合并和「挪到…」沿用原有修正记录接口。考点详情和复盘助教共用基于公共 Sheet 的右拖收起手势。
- 计划的小时数使用公共 NumberField，起止时间沿用 24 小时分段输入。考场顶栏和最终确认框的「交卷」使用品牌色。答题卡、备卷进度、估分和成绩图表使用中性色。
- 模拟卷沿用原有备卷事件、保存与交卷顺序、服务器时钟和判分接口。桌面组件的接入说明、公共件缺口、键盘回归及前后对照见 [M3-A C 组报告](M3A-C.md)。

### 2026-12-02 · M3-A-D 考后回忆、复习用纸和课程入口

- 考后回忆的估分、命中率和补考日期分别使用公共 `NumberField`、`Meter` 和 `DatePicker`。公共课导入复用 `CourseInfoForm`。两个弹窗把关闭按钮放在内容开头，保留首个 Tab 的落点和关闭后的焦点归还。
- 自测单与一页纸共用生成状态、旧内容提示和打印开关。预览和打印均按同一栏宽测量题目与公式，`useMeasure` 的测量层在打印时保持纸外隐藏，`layout.ts` 继续按实测高度分栏、分页。
- 首页的示例课入口和课堂回放已接入地基。公共课列表、导入弹窗和课标也使用同一套组件。浏览器实测、打印页数和两项公共组件差异见 [M3-A-D 报告](M3A-D.md)。

### 2026-12-02 · M3-A-E 手机刷题

- 电脑侧栏和设置卡片共用 `mobile/desk/PhoneDialog.tsx`。二维码弹窗使用公共 Dialog 和 Collapsible，沿用打开时启动、每 2.5 秒查看连接、续码和断开的流程。
- `/m/` 的今天、练习、错题复测和自测单使用 `components/ui/` 的按钮、卡片、输入框、单选切换和状态组件。往年题自评、换数题核对、矩阵输入、答案渲染与自测标记仍使用原有数据接口。手机端只有已填写答案的换数题「核对」使用品牌色。
- 交互、截图规格、公共组件协作事项及运行环境限制见 [M3-A-E 验收记录](M3A-E.md)。

### 2026-12-02 · M3-A-F 桌面外壳、设置与离线练习包

- 外壳的未登录页、页面错误兜底、找不到的页面与课程直接使用 `components/ui`。全局提示由 sonner 承载，React Aria 的中文 I18nProvider 位于应用入口。
- 设置中的完整备份用 AlertDialog 明确确认，默认聚焦「取消」。本机模型和版本检查沿用原请求、验证凭据及开关状态。旧页面的 `settings/ConnectAi` 入口适配尺寸和变体后转发至公共按钮。
- 侧栏沿用 OfflineEntry。离线弹窗使用 Dialog、原生选择框和多行输入，导出及成绩回导继续使用同一套 API 和文件格式。公共样式的收尾依赖、键盘验证和截图见 [M3-A-F 报告](M3A-F.md)。

### 2026-12-02 · M3-A-Z 前端主题与公共组件收尾

- 桌面与手机的 Tailwind 语义色、边框、圆角和深色变体统一由 `web/src/themes/mono/` 提供。前端组件从 `components/ui/` 直接引用，构建与运行依赖均已移除 HeroUI。
- 日期框默认从表头选月和年份，独立考点列表与两行错题列表共用 `SelectItem`，花费上限输入复用全站组字判断。练习与模拟卷复盘以最新判分结果填入分数，学生手动改分后保留其输入，并以评分标准的满分封顶。
- 基线、逐项迁移计数、全站明暗对照、键盘流程和生产体积见 [M3-A-Z 验收报告](M3A-Z.md)。

### 2026-12-02 · M3-K 课堂复习路线

- `learner.studySchedule(input)` 返回同一条跨课时间线的当天计划、每日展望和分课程路线。课程表的 `prereqs` 进入排程。零基础按整节课组合挑选，已有基础按考点组合挑选，前置先试题。相对当前日期临近或学习时间已紧张的考试先占可行时段。考试当天只复测。
- `PlanCourse` 接受可空考试日期、完整 `lessons`、`byPoint` 与每卷平均分 `paperScores`。路线的 `selectedScore / heldScore` 按卷面考点去重；原计划的 `expectedLoss` 继续表示预计少拿的分。展望的 `pretests` 包含在 `newPoints` 中。
- 课堂从 `GET /api/courses/:id/route` 取得原课程表和在全局预算内排出的本课路线。没有考试日期时只有顺序。M3-H 的未过关和暂缓保留进行状态并安排复测。`PATCH /api/courses/:id/route/:lid` 按 `wanted` 设置个人选课意愿，数据库末尾追加 `route_wanted`。合并多条新迁移时保留已发布的迁移顺序。
- 接口字段见[后端文档](../server/README.md#课堂复习路线m3-k)。截止日期回归、实测分配、预览差异和截图见[M3-K 验收记录](M3K.md)。

### 2026-12-03 · M3-L 按学生基础补排基础课

- 排课提示词升为 `syllabus-v2`。模型先按题型列工具和前置概念，再依据 `base` 排基础课，基础课最多占总课数的 40%。新生成的表按直接、间接前置把基础课放到首次使用前。重排按课型匹配旧标识及学习状态，课号随新顺序编排。
- `makeSyllabusValidator(input, pointRefs, onBasicRetry?)` 对 0 基础、超过一半生效考点含 `math_steps` 且没有基础课的合格草稿提醒一次。手动排课用回调发送独立可缓存的复排请求，按资料章节自动排课沿用模型客户端的校验重试。复排仍有 0 节基础课时记日志并接受，考点覆盖、课时上限和前置校验每轮生效。
- 原有排课入口继续使用 `regenerate: true`。提示词版本不参与已保存课程表的考点指纹，同一组考点的旧表在学生点「重新排课」后更新。两门课的完整课名、前置与费用见 [M3-L 验收记录](M3L.md)。

### 2026-12-03 · M3-N 课堂与错题助教的讲解问题

- 第 10 条迁移追加 `explanation_flags`。课程、来源种类、对话编号和消息序号构成主键。首次标记保存回复与位置快照，重复写入仅更新备注。删课级联清理。
- 老师回复按生成时的用量回执保存提示词版本、服务商及型号，含缓存命中。来源元数据与消息同事务提交。程序回执、旧消息和示例课程包回放分别标明来源。课堂、助教的历史读取和教学进度仍走原有路径。
- 已保存的老师消息及完成事件增加 `flag`。设置页提供 Markdown 和版本为 1 的 JSON 附件。接口约定、旧库取值和实测分别见 [后端说明](../server/README.md#讲解问题m3-n) 和 [M3-N 报告](M3N.md)。

### 2026-12-03 · M3-M 六门公共课走查

- `eval/walk/run.ts` 在六个独立后端执行课堂全流程。老师经后端环境设置选服务商，学生和卡死复核裁判各有独立的模型设置。现场评测复用产品的模型客户端，OpenAI 新型号的输出上限和温度由同一处决定。
- 走查按课、节、段记录学生可见首字、老师首字、失败与重试、绘图和下课结果。第二轮所有角色和重试共用持久化的 5 元预留账本。会话全文保存在本机，仓库摘要只带数字、短摘和复现步骤。运行命令、统计口径和实测结果见 [全课程走查](M3M.md)。

### 2026-12-03 · M3-R 课堂复习路线重排

- 课堂左栏用课的 `id` 作为 `data-flip`。要学意愿保存成功、跳过状态或课堂进度刷新、路线与章节互切时，同一课行从当前画面平移到新位置。复测按日期匹配，组标题在各自的位置淡出、淡入。
- 排程与接口沿用 M3-K。取得新路线后才提交意愿变更的界面。重排期间真实控件保持可操作，减弱动态效果使用 150 毫秒透明度过渡。共用工具的调用、滚动坐标和实测见[复习路线重排](MOTION-4.md)。

### 界面连续性动画（2026-12-03，第 1–4 条）

- 规范要点和本项目做法：[MOTION.md](MOTION.md)。
- 时长曲线只用 web/src/themes/mono/motion.css 的变量（--motion-pill / menu / panel / list / stagger / fade，ease-emphasized / ease-standard）；桌面取手机 2/3，触屏用手机时长，键盘触发 ×0.7，减弱动态效果统一 150ms 只淡入淡出。
- 动画只用 web/src/lib/motion.ts：选中胶囊 animatePill（标签、分段控件、侧栏共用；拉长时圆角反向补偿、长距离移动描边淡出）、列表重排 flip（按 data-flip 键对应，translateOnly 用于文字行）、页面级 transition（View Transitions，不支持时直接更新）。新组件要加过渡时复用这三个，不要另写时长或曲线。
- 不变量：静止画面和改造前一致；动画中途再操作从当前帧接管、不锁输入；点击热区和键盘焦点留在真实控件上；调整窗口大小不加动画。

### 2026-12-03 · M3-T 讲解核对与公共课审定稿

- `tutor.auditExplanation(client, text, context)` 先复算具名数值和唯一对应的图上读数，再用 `gpt-6.2-astra` 对正文逐句核对。结果保留原文、理由、正确说法及依据不足的定位。核对提示词为 `explanation-audit-v1`。
- 迁移 11 为 `explanation_flags` 追加核对结果和处理批次凭据，新增随课程级联删除的 `lesson_scripts`。从设置页手动触发，全机只审待核对的标记。课堂和助教的旧回复继续可读，附件与老师消息的 `audit` 为可选字段。
- 六个自编课程包增加可选的 `lesson-scripts.json`。上课按课段目标指纹取通过的稿，复算其母题数据摘要，在新会话中保存底稿快照。课堂使用 `lesson-turn-v12`，底稿使用 `lesson-script-v1`。合并新增迁移时按最终序号顺延，模拟课堂录制与 M3-S 一并核对。[接口及包格式](../server/README.md#讲解核对与公共课审定稿m3-t) · [验收与费用](M3T.md)

### 2026-12-03 · 移除手机刷题（M2-J 局域网扫码）

- 删除 `server/src/mobile/`、`web/src/mobile/`、`web/src/api/mobile.ts`，以及 `app.ts` 的挂载、备份恢复前停局域网服务、侧栏和设置页的入口。主服务只监听 `127.0.0.1`，不再有任何局域网监听。
- 原因：要求电脑开着、两边同一网络（校园网常开客户端隔离），手机上只能刷题；独立的手机网页版又要托管前端，开源项目不做。
- 保留离线练习包（`server/src/offline/`、`web/offline/`）：单个 HTML 文件、断网可用、不依赖任何服务。`qrcode-generator` 还给 B 站扫码登录用，依赖保留。
- 旧库里 `meta.mobile_enabled` 这一行无害，不做迁移。上面 M2-J、M3-A-E 两节是历史记录。


### 2026-12-04 · M4-A 已发布版本的升级契约

- 每次发布从打包所用的提交运行正式服务，保存一份已实际学习的资料目录、一份完整备份和一份课程包。升级测试按发行目录发现样本，先读旧库各表行数，再用当前代码核对学生界面所取的学习记录。只有跨数据库版本才在 `backups/` 留迁移前快照，重开同一份库不重复迁移。
- 换机备份携带离线练习的验分密钥、课堂时间和当天排程取舍。模型凭证、登录会话和一次性登录码仍由本机管理。恢复 0.1.0 的备份时可从浏览器偏好还原课堂作息；已由 0.1.0 导出并省略的验分密钥只能从原资料目录取回。
- 桌面版和便携版共同解析资料目录。默认新旧目录并存时，优先打开已有的 Inklamp 数据库；只有「复习台」里有库时，直接继续使用旧目录。Windows 覆盖安装会清理上一版的离线阅读器，卸载默认保留资料，也会保护程序目录内已存在的学习库。[首个发行样本](../server/test-fixtures/releases/0.1.0/README.md)

### 2026-12-04 · M4-B 首次归并稳定性评测契约

- `node eval/merge-stability-eval.ts` 使用产品的首次归并入口，按 `EVAL_PROVIDER`、`EVAL_MODEL` 选择模型。默认用 OpenAI 分别分析线代 33 题 10 次、49 题 5 次、近代史 42 题 5 次。每次使用独立步骤后缀。
- 逐题完整对齐后，每个题集、每种配置分别计算考点数极差、金标指标、重复之间的 ARI 和同组对 F1。退出码 0 表示所选样本达标，1 表示指标或补救失败，2 表示运行中断。明细写入 `.data/m4b/` 的独立批次目录。门槛及现场证据见 [M4-B](M4B.md)。

### 2026-12-04 · M4-C 首次归并共识

- `extract.mergePoints(client, papers, { firstMergeSamples: 3 })` 对首次归并独立采样，按题对共现和跨作答方式的方法词证据聚类。设为 1 时使用单次结果。省略时沿用原 `samples` 配置，产品默认为 1。课程已有考点时继续走增量路径。归并与拆分提示词分别为 `merge-points-v4`、`merge-split-v1`。
- 首轮有多份有效回复时只用有效份数计算多数，一份有效时直接采用，全失败时抛出原错误。粒度检查与补救在首轮结果确定后执行。`MergeResult.calls` 按调用顺序返回，失败条目增加可选 `failed: true`，记录客户端已知费用。
- 分析接口和持久化任务选项可传 `firstMergeSamples: 1 | 3 | 5`，任务日志列出各批归并调用和有效回复数。独立历史回包的比较、单次默认依据及现场验收命令见 [M4-C](M4C.md)。

### 2026-12-04 · M4-E 桌面版发布与签名契约

- 公开仓库的发行标签须为 `v` 加 `PACKAGE_VERSION`，指向 `main` 历史中的提交。手动运行使用同一标签，或使用正好位于该标签的 `main`。托管运行机生成 Windows x64 安装器、Mac Intel 和 Apple 芯片版 ZIP。完整 SHA-256 清单取自最终下载文件。工作流只创建草稿，正式发布由维护者确认。
- `node scripts/build-app.ts win prepare <新目录>` 生成程序暂存树及 `unsigned/Inklamp.exe`、`unsigned/卸载.exe`。第一次 NSIS 编译用 `!uninstfinalize` 导出卸载原件。SignPath 分两次按 GitHub 构建产物编号受理请求。第一次返回的两个文件放进同一工作目录的 `signed/`。`win installer <目录> signed` 封装指定主程序并把指定卸载程序交回 NSIS，第二次请求签署安装器。缺配置用 `unsigned`。签名、封装或验签出错时中止。Windows 运行机实际安装后逐一核对两个原件的哈希，签名版还检查三个程序的发布者和签名有效性。
- 阶段目录一次只用于一个版本和一种签名状态。压缩逐文件释放暂存空间，完整载荷与卸载原件一起就绪后可重试 NSIS。中途压缩失败须换新目录重新准备。原有 `npm run build:app:win`、`npm run build:app:mac` 和产物名沿用。Mac 也可按 `mac x64`、`mac arm64` 单独构建。`INKLAMP_BUILD_TEMP`、`INKLAMP_BUILD_OUTPUT` 可指定暂存与输出目录，默认仍为 `.data/packaging` 和 `dist/app`。[发布流程](../CONTRIBUTING.md#发布桌面版) · [代码签名政策](../CODE_SIGNING_POLICY.md)

### 2026-12-04 · M4-F 中转站模型目录

- 已登录的本机页面可调用 `POST /api/llm/models`，用待连接或本机已保存的凭据获取 `{ models: string[] }`。目录和连接测试共用地址规则，省略 Key 时须匹配原服务商、协议和地址。列型号不发对话，也不写入模型设置或用量表。
- 设置页与首次接入卡片共用文字、看图型号选择。中转站和 OpenRouter 由学生点「获取模型列表」，两栏共用这次结果。换连接后须重新获取。目录失败可以手填，最终型号通过已有的「接上」流程验证并保存。接口约束与实测见 [M4-F](M4F.md)。

### 2026-12-04 · M4-D 首次归并的过细复核

- 分析接口新增可选布尔字段 `firstMergeStudy`、`unanimousConcepts`、`firstMergeFine`，与 `firstMergeSamples` 一起随分析任务保存，只在首批没有已有考点时生效。教学目标提示词采用独立版本 `merge-points-study-v1`。全票规则允许至少三份有效回复全票同意的识记、阐释题跨题型取共识。定向合并在共识和原有拆分之后，至多调用一次 `merge_join` 复核相近的小考点。
- 定向合并使用 `merge-join-v1`。候选限于有证据的整对考点。校验允许模型弃权，拒绝越界、重叠、与无关考点重名的合并。候选须降低冻结题对清单上的总惩罚，且保住大题、卷面分和考点数下限。失败时仍返回最近一次成功的分组。
- `MergeResult.calls` 按发起次序记录 `kind: 'join'` 和已知费用。`granularity.fine` 记录复核前的考点数、上限、候选对、原分、候选分、采用分和合并对数。`granularity.before`、`chosen`、`candidates` 继续描述粗粒度阶段，`final` 对应最终归属。任务步骤中的 `chosen` 可为 `join` 或 `split+join`。默认与验收数字见 [M4-D](M4D.md)。

### 2026-12-04 · M4-H 首次归并的跨模型复测

- `eval/merge-fine-live.ts` 接受官方 `gpt-6.2-sol` 或经 `EVAL_RELAY_BASE_URL`、`EVAL_RELAY_API_KEY` 选择的 DeepSeek 型号。DeepSeek 批次写入 `.data/m4h/`，按官方 flash 单价累计，`--prior` 与 `--resume` 的已用金额一并计入 ¥8 上限。GPT 沿用 `.data/m4d/` 和 ¥27 上限。
- 新批次在 `connection.json` 记录服务商、请求型号和实际基础地址。每个批次独占一个缓存目录，续跑先核对这三个值，再按产品请求指纹恢复成功或失败的采样。无连接记录的旧批次按当时唯一允许的官方 GPT 连接读取。`--verify` 只读批次及题集，无需配置密钥。[复测结果与默认值](M4H.md)

### 2026-12-04 · M4-G 课堂出题思考与走查额度

- 课堂需要模型生成整题或拆步时，在支持 DeepSeek 思考协议的连接上发送 `thinking.type=enabled`。单次截断重写可把输出额度从 6144 提到 12288。普通讲解、提示和程序出题继续用原配置。自定义 Chat Completions 连接仅对本次实测的 `deepseek-v4.1-flash-1017` 显式使用该协议。缓存按最终发出的思考参数区分，学生端沿用现有课堂事件。
- 拆步按学生实际看到的顺序防泄题。数值与日期在分配题号之前核对，短日期不再作为减法算式验分。走查可用 `WALK_QUESTION_MODE` 比较关思考、整轮思考和独立出题，后者的讲解和题稿分别按 `lesson-explanation-v1`、`lesson-question-v3` 计量。
- `WALK_ROUND_BUDGET_YUAN` 覆盖对应轮次的共享额度，DeepSeek 轮默认仍是 5 元。`WALK_OPENAI_BUDGET_YUAN` 为同一账本中的 GPT 老师、学生和裁判设置合计额度。中转课程按返回用量结算，未返回用量的请求保留预留金额。[实测与发布判断](M4G.md)
- 服务商以 401、402、403 拒绝请求时，走查记录为评测受限。续跑从该人设中断处恢复，已判定的课堂泄题或段内卡死仍保留。真实账户拒绝预扣和本地费用预留分别记录。
