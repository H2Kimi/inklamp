# server：本地后端

Hono + `@hono/node-server` + `node:sqlite`，把 `packages/core` 的各模块接成 HTTP 接口。只监听 `127.0.0.1`。

```bash
# 在仓库根目录
npm start                               # 启动后端（= node server/src/main.ts），默认 http://127.0.0.1:3170，有 web/dist 就一起托管；终端里打印一次性登录链接
npm run link                            # 再要一个登录链接（服务开着也能用）
npm run dev:server                      # 开发用：放行 Vite 的 Origin，登录链接指向 Vite（http://127.0.0.1:5173）
node --test "server/src/**/*.test.ts"   # 测试（全部用假模型，不花钱）
npx tsc -p server --noEmit              # 类型检查
```

### 登录

打开页面不需要登录，但 `/api/*` 需要。服务每次启动时在终端打印一条一次性登录链接：

```
[server] 登录链接（只能用一次，24 小时内有效；需要新链接就运行 npm run link）：

    http://127.0.0.1:3170/login?code=…
```

在浏览器里打开它就登录了（cookie 有效 30 天，服务重启也不用重新登录）。链接用过一次就失效；换了浏览器、清了 cookie 或者点了退出，就到终端里运行 `npm run link` 拿一条新的。

在仓库根目录运行 `npm run build:win`、`npm run build:linux` 或 `npm run build:mac`，便携 ZIP 输出到 `dist/`。macOS 命令同时生成 Apple 芯片和 Intel 两个版本。

Windows、Linux、macOS 便携包分别用 `启动.cmd`、`启动.sh`、`启动.command` 打开。启动脚本用实际监听的端口生成登录链接并打开默认浏览器。再次运行脚本会在同一个数据目录的库里生成新链接。 [Windows 安装说明](../docs/INSTALL-WINDOWS.md) · [macOS 安装说明](../docs/INSTALL-MACOS.md)

便携版的终端、「需要登录」页和登录失效页用学生版的启动提示。启动方式由 `startupLoginLink(db, config, now, 'portable')` 记在进程内存里（`npm start` 不传，算 `source`），`GET /login/launch` 无需登录即可读取。包里的「使用说明.txt」来自 `packaging/guide-*.txt`，开头 5 步和安装文档的「备用：便携版」一致（`scripts/student-guide.test.ts` 核对）。

### 桌面外壳启动协议

`npm run build:app:win` 和 `npm run build:app:mac` 生成桌面发行包，输出到 `dist/app/`。外壳通过 Electron `utilityProcess.fork` 运行 `server/src/main.ts --inklamp-desktop`。此启动模式要求私有父子进程消息通道，使用和便携版相同的数据目录和旧目录迁移规则，桌面版和便携版都在 `127.0.0.1` 优先监听 `PORT`（默认 3170）。端口被占用或没有绑定权限时改由系统分配空闲端口。浏览器按端口保存侧栏、计划和模拟卷时长偏好，重开时复用首选端口即可恢复。App 里的模型连接通过设置保存，开发时也可从外壳进程传入环境变量。

| 方向 | 消息 | 说明 |
|---|---|---|
| 后端 → 外壳 | `{ type: 'ready', port, code }` | 监听、开库和初始化成功后发送一次。`code` 仅通过私有通道交给外壳 |
| 后端 → 外壳 | `{ type: 'failed', reason }` | `reason` 为 `busy`、`disk`、`storage`、`migration`、`port`、`frontend` 或 `startup`，外壳显示对应的中文提示及日志位置 |
| 外壳 → 后端 | `'stop'` | 停止监听、断开连接、关闭 SQLite 并释放数据目录占用，正常退出码为 0。已有任务恢复机制会把中断的任务留给下次续跑 |

桌面版沿用 `GET /api/health` 检查持久会话。首次或会话失效时，外壳在后台访问 `GET /login?code=…` 完成登录，再打开首页。`GET /login/launch` 在桌面版返回 `{ "launch": "desktop" }`，登录提示为「重新打开 Inklamp」。点击「退出登录」时，仍由 `POST /api/logout` 清除当前会话，桌面外壳随后显示怎么重新打开。

开发前端时：

```bash
npm run dev:server          # 终端 1：后端 3170；登录链接是 http://127.0.0.1:5173/login?code=…
cd web && npm run dev       # 终端 2：Vite 5173，把 /api 和 /login 代理到 127.0.0.1:${API_PORT:-3170}
```

后端换端口时两边一起改：`PORT=3171 npm run dev:server`，`API_PORT=3171 npm run dev`。Vite 不在 5173 时：`PUBLIC_URL=http://127.0.0.1:5174 EXTRA_ORIGINS=http://127.0.0.1:5174 npm run dev:server`。

## 配置（环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3170` | Host / Origin 校验按实际端口算。便携模式遇到占用时由系统分配空闲端口，桌面外壳始终由系统分配空闲端口 |
| `DATA_DIR` | 源码启动为仓库根 `.data` | 便携版和 App 共用默认位置。Windows 是 `%LOCALAPPDATA%\Inklamp`，Linux 是 `$XDG_DATA_HOME/Inklamp` 或 `~/.local/share/Inklamp`，macOS 是 `~/Library/Application Support/Inklamp/`。目录存放 `app.db`、原件 `files/`、模型缓存 `cache/llm/`、临时目录 `tmp/`、迁移备份 `backups/` 和模型 Key `secrets.json`。`npm run link` 也按 `DATA_DIR` 找库 |
| `PUBLIC_URL` | 空 | 登录链接的前缀，空时用 `http://127.0.0.1:PORT`。只接受 `http://localhost:端口` / `http://127.0.0.1:端口`（链接里带着登录码）。`npm run dev:server` 默认设成 `http://127.0.0.1:5173` |
| `LLM_API_KEY` | 空 | 通用模型 Key。优先于旧环境变量和设置页保存的内容 |
| `LLM_PROVIDER` | 按 Key 格式识别 | 有歧义时明确填 `deepseek`、`qwen`、`kimi`、`glm`、`doubao`、`siliconflow`、`openai`、`anthropic`、`gemini`、`openrouter` 或 `custom` |
| `LLM_BASE_URL` | 服务商预设 | 中转站必填连接前缀。使用 HTTPS，本机地址也可用 HTTP。中转站只写了域名（路径为空）时自动补成 `/v1`；写了完整接口（`…/chat/completions`、`…/messages`）照写的去掉结尾 |
| `LLM_PROTOCOL` | 按服务商选，`custom` 默认 `openai` | 中转站支持 `openai`（Chat Completions）和 `anthropic`（Messages） |
| `LLM_MODEL` | 服务商的文字模型预设 | 中转站必填型号。此项也适用于旧 DeepSeek 环境变量 |
| `LLM_VISION_MODEL` | 服务商的看图模型预设 | 使用通用 Key 时，明确设为空字符串可关闭看图 |
| `DEEPSEEK_API_KEY` | 空 | 兼容旧 DeepSeek 设置。通用 Key 和旧 Key 都为空时，从 `DATA_DIR/secrets.json` 读取设置页保存的内容 |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | 旧 DeepSeek 设置的请求前缀。余额查询使用同源的 `/user/balance` |
| `LLM_BUDGET_YUAN` | 设置页存的值，没有就 `2` | 这个数据目录累计的模型花费上限（估算，按 llm_calls 表汇总，重启不重置）。设了就优先于设置页（设置页改不了，`/api/llm/budget` 返回 `editable: false`）。每次请求发出前按「输入估算 + min(max_tokens, 4096) 的输出」预留，结算多退少补。不够时报「这次要用的额度不够（已花 ¥x / 上限 ¥y）」，调大后可续跑。设成 `0` 就是不许真实调用、只走缓存（空着或写错不算设了） |
| `EXTRA_ORIGINS` | 空 | 前端开发服务器的 Origin，逗号分隔，只接受 `http://localhost:端口` / `http://127.0.0.1:端口`。`npm run dev:server` 默认设成 Vite 的两个地址 |
| `CONVERT_LEGACY` | `1` | 设为 `0` 时不调用 LibreOffice 转换 .doc/.ppt |
| `BILI_INTERVAL_MS` | `1100` | 请求 B 站的间隔（毫秒，不低于 1000）；全进程一个队列，同一时间只发一个 |
| `CLIP_PREFETCH` | `1` | 课堂的后台预取：开课后给这节课找 B 站片段（再给开场回顾里有问题的前置课找）；下课后给下一节课生成分段计划（约 ¥0.003）并找片段。设为 `0` 关掉（评测、离线时用；测试里默认关） |
| `AUTO_SYLLABUS` | `1` | 分析任务最后一步排课程表（M2-B，见「分析任务」「课堂」）。设为 `0` 关掉（测试里默认关，`testConfig({ autoSyllabus: true })` 打开） |

`web/dist/index.html` 存在时，后端同时托管前端（前端路由回落到 `index.html`）。

源码启动读取程序根目录的 `.env`，已有的环境变量优先。接上模型后可分析、排课程表、上课和识别照片。导入课程包、练习和查看已有内容可离线使用。

`npm run link` 拼链接前缀的顺序：设了 `PUBLIC_URL` 用它；设了 `PORT` 用 `http://127.0.0.1:PORT`；都没设就沿用服务上次启动时打印的前缀（存在库里，所以开发时直接 `npm run link` 也指向 Vite）。数据目录里还没有 `app.db` 时提示先 `npm start`，退出码 1。

## 安全

- **只监听 127.0.0.1**，不监听局域网。
- **Host 校验**：只接受 `127.0.0.1:PORT` 和 `localhost:PORT`，其余 403（挡 DNS 重绑定）。页面和接口都校验。
- **Origin 校验**：POST / PATCH / DELETE 必须带 Origin，且是上面两个源之一（或 `EXTRA_ORIGINS`），否则 403。没有 Origin 也拒绝。
- **一次性登录链接**（替换 M0 的「打开页面就发 token」）：
  - 页面和静态文件不下发任何凭证。`/api/*` 没有有效的会话 cookie 一律 401 `{ "error": "…", "needLogin": true }`（不存在的接口也是先 401，不暴露有哪些接口）。
  - 服务启动时（端口监听成功后）和 `npm run link` 各生成一个登录码，使用 32 字节随机数（base64url，43 位）。库里（`login_codes` 表）只存它的 sha256 和过期时间（24 小时）。明文在源码和便携启动时交给终端，在桌面版通过私有通道交给外壳。几个码可以同时有效。
  - `GET /login?code=…&next=…`：拿请求里的码算 sha256，和库里每一条都用常量时间比较（不提前退出）；有效 → 当场删掉这个码（只能用一次）、下发会话 cookie `ecw_token`（`HttpOnly; SameSite=Strict; Path=/; Max-Age=30 天`）、302 到 `next`。码无效、过期、格式不对 → 401 的极简中文说明页（`Content-Security-Policy: default-src 'none'`），不下发 cookie；但浏览器已经登录着（例如同一个链接点了两次）就直接 302 过去。`HEAD /login` 不消耗码（405）。过期的码在生成和使用时顺手删掉。
  - `next` 只接受站内路径，其余一律跳 `/`：必须以 `/` 开头、不以 `//` 开头；含反斜杠、空白或控制字符的拒绝（浏览器把 `\` 当 `/`，URL 解析会删掉 tab / 换行，`/\t/evil.com` 会变成 `//evil.com`）；再按 URL 规范化一遍，规范化后又以 `//` 开头的也拒绝（`/.//evil.com`、`/%2e//evil.com`）。查询参数只解码一次，解码后剩下的 `%2F`、`%5C` 只是路径里的字符。Location 只写路径，不写主机。测试里试过的写法见 `login.test.ts` 的 `NEXT_CASES`。
  - 会话 token 仍是库里 `meta.session_token` 那一个，重启不变；`POST /api/logout` 只清掉当前浏览器的 cookie，不换 token（其他已登录的浏览器不受影响）。
  - 同一台机器其他端口上的页面和本服务算「同站」，浏览器会带上 cookie；但它们发的写请求过不了 Origin 校验，GET 的响应因为没有 CORS 头读不到。所以 **GET 接口一律只读**。
- **大小上限**：普通 JSON 请求体 1 MB；上传一次 80 MB、最多 30 个文件；课程包 20 MB（解压后单条 30 MB、合计 60 MB、最多 200 个条目）。超限返回 413。
- **文件名不拼路径**：原件存在 `files/<sha256 前两位>/<sha256>`，上传时的文件名只去掉路径部分和控制字符后存库显示。老格式转换时临时文件名由程序决定（`input.<白名单扩展名>`）。
- **课程包导入**：条目名含 `..`、绝对路径、盘符、反斜杠的整包拒绝（看 JSZip 的 `unsafeOriginalName`）；条目数、单条和合计解压大小都有上限，先查 zip 里声明的大小，再边解压边计数（声明的大小造假也会被拦住）；内容逐行用 zod 校验。包里的东西从不写到磁盘上的文件里。
- 模型 Key 通过所选连接的请求头发送，Chat Completions 使用 `Authorization`，Messages 使用 `x-api-key`，两者都禁止跟随重定向。接口、日志和课程包中屏蔽 Key。设置保存的 Key 在 `secrets.json` 中明文存放，Unix 上文件权限为 0600，Windows 便携模式沿用当前用户 `LOCALAPPDATA` 的目录权限。
- **数据目录权限**：启动时把数据目录收紧成 0700，`app.db`（含 `-wal`、`-shm`）收紧成 0600，已有的宽松权限也会改掉（`DATA_DIR` 应该是本服务专用的目录）。库里明文存着会话 token（`meta.session_token`，不过期、退出登录也不换），`files/` 下是上传的原件；默认 umask 下它们是 0755 / 0644，同机其他系统用户能直接读。Windows 上不做这一步。
- **防护边界**：Host + Origin + 会话 cookie 防的是浏览器里的跨站页面和 DNS 重绑定。打开页面拿不到凭证，登录码由启动者持有，数据目录只有当前系统用户能读。以下情况仍需留意：
  - **同一系统用户的本机进程**可读取数据目录中的会话 token 和保存的 Key，也可读取项目 `.env` 和生成登录链接。
  - **root 和能改你文件权限的人**；以及把数据目录放到了不支持 Unix 权限的文件系统（Windows、部分挂载盘）上的情况。
  - **`.env` 的权限**：不归服务管。仓库在别人能进的目录里时，自己 `chmod 600 .env`。
  - **本机其他端口上的 Web 服务的服务端**：cookie 不按端口隔离，浏览器访问 `127.0.0.1` 的其他端口时也会把 `ecw_token` 带过去，那个服务的后端能在请求头里看到它。不要在同一个浏览器里访问不信任的本机服务；怀疑泄露时删掉库里的 `meta.session_token` 再重启（所有浏览器都要重新登录）。
  - **能看到终端输出的人**：登录链接打印在终端里，24 小时内、用掉之前谁拿到都能登录。
  - 主服务只监听 `127.0.0.1`，局域网里的其他机器连不上。
- **上传解析**：docx/pptx 解压有上限（单个部件 20 MB、读过的部件合计 100 MB、条目 1 万个），超限只给 warning，不会撑爆内存；解析目前在请求处理里同步完成，最坏约 1–2 秒。

## 接口

全部在 `/api` 下，请求和响应都是 JSON（上传和课程包用 multipart），错误统一为 `{ "error": "中文说明" }`。

### 系统

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/login?code=&next=` | 一次性登录（不在 `/api` 下，不要 cookie）：302 + 下发 cookie，或 401 中文说明页，见「安全」 |
| GET | `/login/launch` | 启动方式 `{ launch: 'desktop' \| 'portable' \| 'source' }`。匿名可读，`no-store`。桌面版提示重新打开 Inklamp，便携版提示双击「启动」，源码版提示运行 `npm run link` |
| POST | `/api/logout` | 清掉这个浏览器的会话 cookie，`{ ok: true }`（要已登录、要 Origin） |
| GET | `/api/health` | `{ ok, schemaVersion, llm: { configured, model, budgetYuan, provider?, providerName?, budgetEditable }, soffice, web }`。`provider` / `providerName` 是当前保存或环境变量里的服务商（M2 合并后补：侧栏按它显示，不写死 DeepSeek；保存、清除后立即变）；`budgetEditable` 为 false 表示上限写在启动设置里 |
| GET | `/api/llm/usage?courseId=` | 模型调用统计（来自 `llm_calls` 表）：调用数、缓存命中数、失败数、真实请求的 tokens（不含缓存命中）、估算花费、按步骤分（`bySteps`）。用途汇总在 `groups: [{ key, label, calls, costYuan }]`。按分析资料、上课、助教、模拟冲刺、自测单、一页纸、照片识别、看答案、考后回忆、公共课和其他归类，只列有调用的组。步骤后缀沿用原用途 |
| GET | `/api/llm/budget` | 花费上限 `{ budgetYuan, spentYuan, source: 'environment'\|'saved'\|'default', editable, defaultYuan: 2, minYuan: 0.01, maxYuan: 500 }`（`no-store`） |
| PUT | `/api/llm/budget` | 设置页改上限：`{ budgetYuan: number }`（元，保留两位小数，0.01–500）或 `{ budgetYuan: null }`（回到默认 ¥2）。存在数据目录（`app.db` 的 meta 表），重启后照样在，立即对之后的模型请求生效。返回同 GET。金额不对 400；上限写在环境变量里时 409 |

**额度不够的报错（M2 合并后补）**：文字统一是「这次要用的额度不够（已花 ¥x / 上限 ¥y）」，并带 `{ budget: true, spentYuan, budgetYuan, budgetEditable, neededYuan? }`（前端据此给「调高上限」，`budgetEditable: false` 时说明要改启动设置；`neededYuan` 是这次要预留的额度估算，识别时是报价，不知道时不带）。出现在：课堂 / 助教 / 答案和思路的 SSE `error` 事件；排课程表、分段计划、下课的 JSON 402；测试连接 402；照片识别 `vision/start` 400（状态码沿用）。分析和识别任务的 `JobView`、步骤和 `job` / `step` 事件在失败原因是额度不够时多 `budget: true`（也认旧数据里的「花费上限已到」）。

### 模型 Key

全部需要登录，写操作还要求本机页面的 Origin。响应使用 `Cache-Control: no-store`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/llm/model` | 未设返回 `{ source: 'none' }`。已设返回 `{ source, masked, provider, protocol, baseUrl, model, visionModel, suggestedVisionModel, promptCache, providerName, priceEstimated, visionYuanPerPage }`，其中 `source` 为 `saved` 或 `environment`。`priceEstimated`：中转站，或文字 / 看图型号不在价格表里，花费按估算（设置页提示「价格按估算」）。`visionYuanPerPage`：按当前看图模型，识别典型一页（约 1000×1400）没走缓存时大约多少钱（元）；不能看图时为 `null` |
| GET | `/api/llm/model/providers` | `{ providers: [{ id, name, protocol, baseUrl, model, visionModel, keyUrl?, free }] }`，含十家服务商及 `custom` |
| POST | `/api/llm/model/identify` | 请求 `{ key }`，返回 `{ provider, candidates }`。明确格式返回服务商 ID，歧义或未知格式返回 `provider: null` 及候选列表。本机处理 |
| POST | `/api/llm/models` | 获取可选型号。请求 `{ provider?, protocol?, baseUrl?, key? }`，返回 `{ models: string[] }`。文字和看图输入框共用此目录 |
| POST | `/api/llm/model/test` | 请求待保存的设置，或者传 `{}` 检查当前生效的设置。返回 `{ available, balances, limitRemainingUsd?, verification? }` |
| POST | `/api/llm/model` | 请求相同的设置加 `verification`，保存并返回当前状态。成功的测试凭据有效 5 分钟，绑定 Key 和整组设置 |
| DELETE | `/api/llm/model` | 清除设置页保存的模型，返回 `{ source: 'none' }` |

待保存的设置用 `{ key?, provider?, protocol?, baseUrl?, model?, visionModel?, promptCache? }`。有歧义的 Key 须传 `provider`。中转站需选 `protocol` 并填 `baseUrl` 和 `model`。已有 Key 时省略 `key` 可修改模型和缓存设置。更换服务商、地址或协议时须重新提供 Key。显式传 `visionModel: null` 停用看图。仅 Messages 协议可选 `promptCache: true`。

`balances` 是 `[{ currency: 'CNY'|'USD', total: string }]`。DeepSeek 默认型号通过免费余额查询检查连接。其他型号使用短流式请求测试，将其计入累计预算和 `llm_calls` 的「连接测试」。Kimi 可查询人民币余额，OpenRouter 可查询该 Key 的美元限额余额。余额不足返回 `available: false`，供页面提示充值。测试时 Key 无效或设置格式不对返回 400，频率限制返回 429，预算不足返回 402，上游或网络异常返回 502，保存凭据无效或尝试改写生效的环境设置返回 409。[DeepSeek 余额](https://api-docs.deepseek.com/api/get-user-balance/) · [Kimi 余额](https://platform.kimi.com/docs/api/balance) · [OpenRouter Key 限额](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key)

旧接口仍可用。 `GET /api/llm/key` 返回 `{ source, masked? }`，`POST /api/llm/key` 接受 `{ key }` 并按旧 DeepSeek 设置保存，`DELETE /api/llm/key` 清除本机保存的模型，`POST /api/llm/key/test` 无请求体，测试当前连接。新版读取旧 `deepseekApiKey`。保存时用原子替换写入 `{ version: 2, model: { key, provider, protocol, baseUrl, model, visionModel, promptCache } }`，其余本机配置字段保留。覆盖设置时已在途的模型请求完成结算后，再使用新设置处理后续请求。

预设型号、价格、功能差异、免费条件和未核实项见 [服务商注册表](../packages/core/src/llm/providers.ts)。2026-12-02 查阅官方文档。新调用在旧 `llm_calls.model` 列按 `provider:model` 保存。费用按实际使用的型号估算：中转站和 OpenRouter 上的型号按名字去各家预设里找官方价（`gpt-4o-mini`、`openai/gpt-4o-mini`、`anthropic/claude-haiku-5-5`）；都找不到按兜底价（输入 ¥20 / 输出 ¥100 每百万，预设里最贵的一档）。「开始分析」和照片识别的报价都按当前设置的服务商和型号算（M2 合并后补）。

中转站地址（M2 合并后补）：学生在设置页填的中转站地址只有域名时补成 `/v1`（Chat Completions 和 Messages 都补，官方 SDK 和常见客户端都按这个习惯拼）；填了完整接口时照填的；已经保存的设置读出来不再猜。

列型号时，新的中转站连接传 `provider: "custom"`、`protocol: "openai" | "anthropic"`、`baseUrl` 和 `key` 即可。OpenRouter 可传 `provider: "openrouter"` 和 `key` 使用预设地址。已有连接可传 `{}`，或带上原服务商、协议和地址并省略 `key`。换到另一组连接时须重新粘贴 Key。新地址与接上时共用补全规则，例如 `https://relay.example` 会请求 `https://relay.example/v1/models`。

后端发送 `GET {baseUrl}/models`，OpenAI 兼容使用 Bearer，Anthropic 兼容使用 `x-api-key` 和 `anthropic-version`。整个目录限时 10 秒，解压后的响应累计最多 4 MiB，只接受 JSON，遇到重定向即停止。Anthropic 明确标记还有下一页时，在原端点使用 `after_id` 继续，最多 64 页。返回值只取可用的 `data[].id`，去重后按常见聊天型号、其他型号、明显的非聊天型号分组排序。名单本身无法证明模型能看图。列目录只读，点「接上」才测试并保存。

输入、地址或 Key 有误返回 400。目录缺失、为空或格式不对也返回 400，页面提示手填。限流返回 429。连接中断、超时或超出大小限制返回 502。上游的错误正文不会进入本机报错。

本地缓存键：DeepSeek 不带连接范围，和 M1 一样（从 M1 升级上来重新接上 Key，以前分析过的卷子、识别过的页照样命中）；其他服务商带上服务商、协议和地址。报价用 core 的 `jsonCacheKey` 算键，和客户端同一份算法。

### 课程

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses` | 课程列表 |
| POST | `/api/courses` | 新建。`{ name, examAt?: 'YYYY-MM-DD' \| 'YYYY-MM-DDTHH:MM' \| null, base?: 'zero'\|'some'\|'reviewed', passOnly?, weight? }`，`base` 默认 `zero` |
| GET | `/api/courses/:id` | `{ course, latestJob }` |
| PATCH | `/api/courses/:id` | 改 `name / examAt / base / passOnly / weight`；改考试时间或基础会同步到掌握度 |
| DELETE | `/api/courses/:id` | 删除课程和它的全部数据（没有别的课程引用的原件也删掉；存在 meta 表里的 AI 解答一起删） |

课程对象增加 `basis: 'papers' | 'materials' | null` 和 `materialsSparse: boolean`。`basis` 是最近一次分析采用的依据。旧课程已有往年卷结果时为 `papers`，尚无分析结果时为 `null`。`materialsSparse` 表示按资料分析且只有笔记。`counts.points` 是基础层考点条数，生效考点数取 `GET /points` 的 `points.length`。`counts.papers` 只计往年卷。

- `examAtEffective`：排程实际用的考试时间；`examAt` 为空（还不知道）时按建课后两周。只有日期时按当天 09:00。
- `examInfo`：`{ form, minutes, totalScore, school?, inferred }`，从往年卷卷头取众数，读不出来用默认值（闭卷笔试、总分 100）。
- `currentLesson`：`{ id, no, title } | null`，首页「继续上课：第 n 课」用它（课程列表一次拿全，不用逐门课请求课程表）。取法同 `GET /syllabus` 的 `current`：进行中的第一节，否则第一节没上的；没有课程表或全上完了为 `null`。

### 资料

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/courses/:id/sources` | multipart 上传。字段 `file`（可多个）、`role?`（`past_paper` / `outline` / `slides` / `notes` / `exercises` / `textbook`）。返回 `{ sources, errors }`，201 |
| GET | `/api/courses/:id/sources` | 资料列表 |
| GET | `/api/courses/:id/sources/:sid` | `{ source, pages }`，`pages[]` 含每页文字和块 |
| PATCH | `/api/courses/:id/sources/:sid` | 手动改类型 `{ role }` 或重新判断 `{ auto: true }`。返回 `{ source }` |
| DELETE | `/api/courses/:id/sources/:sid` | 删资料（连同它的页面、试卷、题目） |

- 资料 id = 原件 sha256。同一课程里同样内容的文件只存一次（返回 `duplicate: true`）。
- 省略 `role` 时按文件名、卷头、题目密度与页数判断，模糊时用轻量模型读第一页并缓存结果。无法确定的归为 `notes`。照片没有可判内容时先用 `notes`，识别首页后判断。重复上传保留当前类型，手动改过类型后优先使用手动结果。分析或识别任务运行期间改资料返回 409。
- 资料对象：`{ id, courseId, fileName, kind, role, size, header?, warnings, converted, pageCount, charCount, visionPages, createdAt, duplicate? }`。`visionPages` 是待看图识别的页数，包含扫描、乱码、公式排版复杂及文字中夹有疑似公式小图的页。
- 老格式（.doc/.ppt/.wps/.dps/.rtf）：本机有 LibreOffice 时自动转成 docx/pptx 再解析（`converted: true`，块 id 仍用原件指纹），否则带 warning 入库。
- 解析失败、不支持的格式不报错，带 warning 入库。

### 分析任务

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/analyze/quote` | 分析报价 `{ basis, papers, materials, exercises, expectedYuan, seconds, needsModel }`。前三种数量指本次要读的往年卷、参考资料、习题文件。按当前型号及字数估价，含归并和排课程表。报价本身不调模型 |
| POST | `/api/courses/:id/analyze` | 启动分析，202 `{ job }`。`{ reextract?: boolean }` 可重读卷子和资料，同样输入重用缓存。需要模型时返回 400 `{ error, needKey: true }` |
| GET | `/api/courses/:id/jobs` | 最近 20 个任务 |
| GET | `/api/jobs/:jobId` | `{ job }` |
| GET | `/api/jobs/:jobId/events` | SSE 进度 |
| POST | `/api/jobs/:jobId/resume` | 从第一个没完成的步骤续跑，202 |
| POST | `/api/jobs/:jobId/cancel` | 当前步骤跑完后停下（已落库的保留，可续跑） |

步骤（建任务时定下，存在 `job_steps` 表）：

1. `extract:<sourceId>` 读每份待提取的卷子，按卷头和生效文字提取题目。没有可读文字的扫描卷跳过，识别后可重新分析。
2. `merge` 把还没有归属的往年题交给 `extract.mergePoints`。已有考点和学生修正保持稳定，划重点文字一起送入。未归属题超过 150 道时按卷子分批，每批结果立即落库。
   - 粒度检查默认开启（`mergePoints` 的 `granularity`，见 extract）：同一套卷两道以上大题落进同一个考点、单个考点卷面分过重、考点数低于下限时，对可疑考点多做一次定向拆分调用（步骤名 `merge_split`，计入 `llm_calls` 和花费上限），拆完更好才采用。
   - 结果 `{ batches, newPoints, assigned, granularity? }`。`granularity` 只在有批次触发检查时出现：`[{ batch, chosen: 'original'|'split'|…, before, after, issues: string[], error? }]`（before / after 是前后考点数，issues 是中文说明）。触发时任务日志（SSE `log`）也打一行「第 n 批考点归得太粗：…」。
3. `material:<sourceId>` 按页或标题读资料。课程已有往年卷时，用课件、教材补出处，习题挂到对应考点；只有资料时，提取全部可读资料里的知识点和习题。步骤完成的公开结果带 `{ candidates, exercises? }` 数量。
4. `stats` 归并知识点、同步掌握度，并保存本次分析依据。按卷分析时只用往年题算出现次数和分值。按资料分析时，提纲写了不考的优先排除，点名的为必考；课件强调、课件或教材展开较多、至少两道习题覆盖的为重点，其余为了解。按 3、2、1、0 归一化作排程权重。结果增加 `basis` 和 `exercises`（题数）。
5. `syllabus` 是可选的自动排课步骤（`AUTO_SYLLABUS`），课件和教材的原章节顺序及知识点位置会进入排课输入。

同一课程同时只能有一个任务（409）。至少需要一份可用资料或已有的卷面题。依据取 `papers`（有往年卷）或 `materials`（只有资料）。资料变更后重新分析才切换课程上的依据。服务重启时未结束的任务会标为 `failed`，可以续跑。续跑前改过资料时按新资料重建任务。

页面步骤沿用「读卷子」「找出考点」「算出哪些必考」，增加「读资料」「读习题」「归并知识点和分层」。

任务对象：`{ id, courseId, kind: 'analyze', status: 'queued'|'running'|'done'|'failed'|'canceled', error?, options, createdAt, updatedAt, startedAt?, finishedAt?, progress: { done, total }, steps: [{ key, label, status: 'pending'|'running'|'done'|'failed'|'skipped', result?, error?, budget?, runs }], budget? }`。`budget: true`：失败原因是额度不够（前端给「调高上限」）。

SSE 事件（`event:` 为类型，`data:` 为 JSON）：

- `snapshot`：连上时先发一条任务全貌（同任务对象）。任务已结束时只发这一条就关闭。
- `step`：`{ jobId, key, label, status, index, total, result?, error? }`
- `log`：`{ jobId, level: 'info'|'warn', message }`（例：某份卷有几页是乱码）
- `job`：`{ jobId, status, error? }`；`status` 为 done / failed / canceled 时随后关闭连接。

### 考点与修正

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/points` | 生效考点（基础层 + 学生修正） |
| GET | `/api/courses/:id/overrides` | 修正记录 `[{ seq, op, createdAt }]` |
| POST | `/api/courses/:id/overrides` | 提交修正：一条 `Override`，或 `{ overrides: Override[] }`（按顺序应用，任一条不合法整批拒绝），201 |
| DELETE | `/api/courses/:id/overrides/:seq` | 撤销一条修正 |

`GET /points` 返回：

```jsonc
{
  "papersTotal": 3, "questionsTotal": 49, "unassignedQuestions": 0,
  "coverage": { "share": 0.7, "points": 8, "pointIds": [...], "totalScore": 300 },  // 「70% 的分集中在这 8 个考点」
  "examInfo": { ... }, "overrides": 2,
  "points": [ { ...ExamPoint, "questions": [ { "id", "paperId", "year", "code", "section", "no", "score", "response", "displayType", "stem", "options?" } ] } ]
}
```

考点按分层（must → key → low → none）排序，卷面依据下再按平均分值排序。按资料分析的考点可带说明 `description`、出处 `materialRefs`、课程表所用的 `slideRefs` 和排程权重 `priorityWeight`。`questions` 列出题目出处，资料习题带 `sourceRole: 'exercises'`。统计往年频次请用 `points[].stats.papersTotal` 或课程的 `counts.papers`，兼容字段 `papersTotal` 也包含资料习题的来源文件。

`Override`（见 `packages/core/src/types.ts`）：`rename { pointId, name }`、`merge { from: [], into }`、`move_question { questionId, toPointId }`、`set_tier { pointId, tier }`、`exclude { pointId }`。修正存在覆盖层（`overrides` 表），重跑分析不会冲掉；指向不存在的考点或题目返回 400，报错不带内部 id：考点刚被合并掉时是「这个考点已经合并到「X」，刷新后再改」，其他情况「这个考点已经不存在（可能刚被合并），刷新后再改」「这道题已经不在试卷里了（资料可能被删掉），刷新后再改」。排除（tier = none）的考点期望分值 w 记 0，不进排程。

### 试卷与题目

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/papers` | 往年卷列表（不含题目）：`{ ...Paper, questionCount, sections }` |
| GET | `/api/courses/:id/questions?paperId=&pointId=` | 题目列表含往年题和资料习题，带 `year / code / pointId / pointName / occurrences`。资料习题带 `sourceRole: 'exercises'`，没有学年、卷号和卷面分 |

### 学习

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/courses/:id/attempts` | 提交作答，201 |
| GET | `/api/courses/:id/attempts?limit=100` | 最近的作答（新的在前，带 `input`） |
| GET | `/api/courses/:id/points/:pid/practice` | 某个考点的练习数据，见下 |
| GET | `/api/mistakes?courseId=&status=` | 错题本，见下 |
| POST | `/api/courses/:id/points/:pid/taught` | 看完这个考点的往年题考法（练习页「看完了，开始练」）：进入学习轮，不动记忆参数。M2 合并后改成 `learner.onViewed`：不记 `taughtAt`（没听过课），考点状态仍是「还没学」，0 基础的课也不会因此把它排在前面几节课之前练；已经听过课的保留原来的 `taughtAt` |
| GET | `/api/courses/:id/mastery` | `{ entry: 'teach_first'|'choose'|'pretest_first', states: [...LearnerState, effectivePhase] }` |
| GET | `/api/courses/:id/forecast` | 预计卷面分 `{ examAt, forecast: { low, high, expected }, points: [{ pointId, name, w, pAtExam, phase, memory, memoryText }] }`。`memory` 是 `learner.memoryStatus`：`unlearned` 还没学 / `solid` 记得牢 / `fading` 快忘了（`memoryText` 是这三个字）。**答错不会让 `pAtExam` 和预计分上升**（M2-B 6-2：答错后 FSRS 的记忆比答错前的先验还高时，把答错前的值记成上限 `examCap`，下一次答对时去掉） |
| GET | `/api/courses/:id/route?date=&budgetMin=&startTime=&bedtime=` | 课程表及本课在跨课程排程里的复习路线，见下文 |
| PATCH | `/api/courses/:id/route/:lid` | 设置或取消「要学」，请求与返回都是 `{ wanted: boolean }` |
| GET | `/api/plan/outlook?…` | 到考试前每天的安排（预估），参数同 `/api/plan`，见「当天计划」 |
| GET | `/api/plan?date=&budgetMin=180&bedtime=&startTime=&courseId=` | 当天计划（默认跨全部课程） |

作答请求体：

```jsonc
{
  "questionId": "…",              // 往年题 id，或变式题自定的 id（例 "variant:matrix_equation:42"）
  "pointId": "…",                 // 可省：按题目归属补上；变式题必须给
  "correct": true,
  "confidence": "sure",           // sure | maybe | guess
  "seconds": 120,
  "hints": 0, "novel": false,     // 可省
  "cause": "calc_slip",           // 可省：concept_confusion | misunderstanding | memory_gap | transfer_fail | calc_slip | step_missing | method_wrong
  "grader": "exact",              // 可省，默认 self
  "at": "2027-01-03T10:00:00+08:00", // 可省（离线作答补交时用），不能晚于现在
  "input": "X = …"                // 可省：学生写的答案，≤ 2000 字（超了 400）；空串当没写。存在 attempts.input 列，错题本里显示「我的答案」
}
```

返回 `{ attempt, state, followUps: [{ kind: 'retest_today'|'check_prereq'|'park', at? }], forecast }`；写了 `input` 时 `attempt.input` 也带上。掌握度状态整个对象原样存库（含 learner 的扩展字段，例如当天答错次数、连对里是否隔过 2 小时）。

#### 某个考点的练习数据

`GET /api/courses/:id/points/:pid/practice`（只读：没有掌握度状态时 `state` 为 null，不会在这里建）

```jsonc
{
  "point": { "id", "name", "aliases", "tier", "stats" },        // 生效视图（已应用学生修正）
  "entry": "teach_first" | "choose" | "pretest_first",          // 按课程的基础：0 基础先讲、学过一点让学生选、复习过先冷做
  "state": { ...LearnerState, "effectivePhase", "pAtExam" } | null,
  "questions": [{
    "id", "paperId", "year"?, "code"?, "section", "no", "score", "response", "displayType",
    "stem", "options"?, "answer"?,                               // 往年题一般没有 answer
    "occurrences": 2,                                            // 这道题在几套卷里出现过
    "attempts": { "total", "wrong", "lastAt"?, "lastCorrect"? }
  }],
  "variants": [{ "family": "matrix_equation", "label": "矩阵方程" }],  // 能给这个考点出换数题的母题，可为空
  "lesson": { "id", "no", "title" } | null   // 讲这个考点的考点课（练习页「去上这节课」）；没有课程表或课程表里没有它为 null
}
```

- 同一道题只列一次，出处取年份最新的一套；排序：年份新的在前，同年按卷子、题号。
- `variants`：母题清单在 `packages/core/src/math/families.ts`（`math.VARIANT_FAMILIES`：`family`、`label`、`keywords` 中文正则、`make`）。考点名、别名或该考点的任一题干命中关键词就列出；名字命中的排前面，其次按命中的题干数。没有命中返回 `[]`（不只认线代，别的课一般是空的）。拿题用 `GET /api/math/variants/:family?seed=`，作答时 `questionId` 写 `variant:<family>:<seed>`、带上 `pointId`。
- 排除（tier = none）的考点照常返回，`point.tier` 为 `none`、`state.w` 为 0。
- 被学生合并掉的考点：404 `{ "error": "这个考点已经合并到「…」", "mergedInto": "<pointId>" }`，前端可以跳过去；考点或课程不存在：404 `{ "error" }`。
- `state.memory`（M2-B）：给学生看的记忆状态 `unlearned | solid | fading`（还没学 / 记得牢 / 快忘了，`learner.memoryStatus`）。

`GET /api/courses/:id/practice/status` → `{ "memory": { "<pointId>": "unlearned" | "solid" | "fading" } }`：练习页左栏每个考点的记忆状态（和上面的 `state.memory` 同一算法；没有掌握度状态的考点不列，按还没学显示）。

#### 答案和思路（M2-B）

`GET /api/courses/:id/questions/:qid/solution`（不调模型；`qid` 要 URL 编码）

```jsonc
{
  "kind": "past" | "variant" | "lesson",
  "solution": { "by": "program", "answer": "$X=…$", "steps": ["移项：…", …] }        // 换数题、认得出的往年题（math.stemSteps）
            | { "by": "answer", "source": "teacher" | "textbook" | "code_verified", "answer", "steps": [], "text" }
            | { "by": "model", "text": "1. …\n答案：…", "createdAt", "costYuan" }     // 其余往年题：AI 写过的那份
            | null,                                                                     // 还没写过（或课堂题）
  "canGenerate": true          // 往年题、没有程序答案、还没写过：可以 POST 让 AI 写
}
```

`POST` 同一路径（SSE，请求体 `{}`）：已有的（程序算的、写过的）直接 `done`；往年题没有就让模型写一份并存下：`delta { text }…` → `done { solution }`，出错 `error { error, needKey?, budget? }`。

- AI 解答界面标「AI 解答，仅供参考」，不叫标准答案。提示词在 `server/src/solutions.ts`（`SOLUTION_SYSTEM`，promptVersion `past-solution-v1`，步骤 `past_solution`）：风格同错题本助教，先给最短的标准解法、最后一行「答案：…」；题干放进 `<资料>` 块并过 `sanitizeMaterial`，声明其中的要求一律忽略；user 里只有课程名、考点名、出处和题目，不放学生作答（同一道题每次一样，能命中缓存）。`deepseek-flash`、思考 `low`、`max_tokens` 6000。
- 同一门课同一道题只生成一次：存在 `meta` 表，键 `solution:<courseId>:<sha256(qid) 前 32 位>`（本轮不加迁移）；同时来的请求等前一个写完（后来的先收到已写出的部分）；浏览器断开不中止生成，写完照样存下。`finish_reason` 不是 `stop` 的不存（报「解答太长，没写完」）。删除课程（`DELETE /api/courses/:id`，含建课页「不建了」）时和课程在同一个事务里一起删（`deleteCourseSolutions`）。错题本助教讲这道往年题时把存下的解答当参考（见「错题本助教」）。提示词里的「来源」（拼着大题名，课程包里同学写的）和题干一样过 `sanitizeMaterial`。
- 题目不存在 404；课堂题（`lesson:…`）POST 400（错题本里显示老师当时的讲解）；要调模型却没 Key 503 `{ needKey: true }`（开流之前）。

#### 错题本

`GET /api/mistakes?courseId=&status=pending|stuck|fixed|all`（`status` 默认 all；不传 `courseId` 跨全部课程；空参数当没传；课程不存在 404，status 不认识 400）

```jsonc
{ "items": [{
  "questionId", "courseId", "courseName", "pointId", "pointName",
  "stem", "options"?, "year"?, "code"?, "score"?, "variant"?: { "family", "seed" },
  "lesson"?: { "lessonId", "lessonNo"?, "lessonTitle"?, "reference"?, "referenceFrom": "model" },   // 课堂题（id 为 lesson:…）
  "status": "pending" | "stuck" | "fixed",
  "wrongCount", "lastAt", "lastCause"?,
  "attempts": [{ "at", "correct", "confidence", "confidenceDefault"?: true, "cause"?, "input"?, "grader" }]   // 新的在前
}],
  "counts": { "pending", "stuck", "fixed" } }      // 不受 status 过滤影响，给标签页显示数量
```

- `confidenceDefault: true`：学生没选过把握，`confidence` 是后端补的默认值 `maybe`（课堂检查题卡片没让选把握、课堂上模型判错的题），界面不显示把握。作答记录（`GET /attempts`）里同名字段含义相同。
- 答错过的题才进错题本（按课程 + 题目 id 汇总这道题的全部作答）。最近一次答对 → `fixed`；最近一次答错：答错 ≥ 2 次、或者它所属的考点正处于暂停（`effectivePhase = parked`，当天错 2 次暂停到次日）→ `stuck`，否则 `pending`。已经改对的题不因为考点暂停变成 stuck。
- `items` 按 `lastAt`（最近一次作答）从新到旧。`lastCause` 是最近一次带原因的答错的原因。
- 往年题：`stem / options / year / code / score` 取年份最新的一套卷；`pointId` 按生效视图的归属。原题所在的资料被删掉后不再显示。
- 变式题（id 为 `variant:<family>:<seed>`）：用同一 seed 重新生成题干（不下发答案），带 `variant`，没有 `year / code / score`；`pointId` 取最近一次作答的考点，那个考点被合并掉了就顺着合并找到现在的考点。
- 课堂题（id 为 `lesson:…`，课堂里模型判错的概念题，见「课堂」）：题干从 `lesson_questions` 取，带 `lesson`；`reference` 是老师当时那一轮的讲解（截到 600 字），**来自模型，显示时要标明**（`referenceFrom: 'model'`）。这类题的第一条作答是 `grader: 'llm'`（不动掌握度）；在错题本里复测时照常 `POST /attempts`（`questionId` 写 `lesson:…`，不用带 `pointId`，考点从 `lesson_questions` 取；不存在的课堂题 404）。
- 考点名找不到时 `pointName` 为「未归类」。

#### 当天计划

当天计划返回 `{ plan: { date, budgetMin, items, dropped, horizons } }`。任务带 `start`、`minutes`、`courseName`、`pointName`。能定位到课的 `teach` 还带 `lessonId`、`lessonNo`、`lessonTitle`。整节基础课没有自身考点时 `pointId` 是空串，`pointName` 是课名。取舍清单的 `expectedLoss` 是按掌握度估算少拿的分。

`GET /api/plan/outlook` 沿用当天计划的参数。返回 `{ days: [{ date, minutes, courses: [{ courseId, courseName, lessonIds, lessonNos, newPoints, pretests, retrievals }] }] }`。同一门长课中间可能休息，课号在当天只计一次。按考点学时，`pretests` 是 `newPoints` 中先试题的数量，`retrievals` 是复测次数。第一天取今天的任务，之后假设按计划完成并答对，最多展望 60 天。同一天重排会接续已新学的数量、作答次数和最近连续学习的分钟。仍支持 `weight`、`passOnly` 和答错后的 `examCap`；及格线按卷面总分的 60% 算。

#### 课堂复习路线（M3-K）

`GET /api/courses/:id/route` 在原有课程表响应（含 `syllabus`、`current`、`counts` 等）上增加 `courseId` 与 `route`。普通课程与学生的其他课程共用时间预算；有自己课程的学生单独打开示例课时，示例课可以独立预览。此处 `current` 优先取路线上的第一节课，原有 `GET /syllabus` 和跳过课的接口继续可用。还没有课程表时返回 `route: null`。课程表过期时，暂未编入课的任务照常参与全局排程，响应的 `points` 给出这些考点的名称。

| 路线字段 | 含义 |
|---|---|
| `courseId, today, examDate, hasPaperScores` | 课程、排程首日、学生已确定的考试日期、有无可展示的往年卷分值 |
| `account.days, availableMin, neededMin` | 距考试的日数、从现在到开考前半小时的总可用学习分钟、未完成内容所需分钟。可用时间按每天作息和预算截取，是多门课程共享的时间窗。需求计入已知待补段的复测，日后遗忘产生的复测另见逐日任务 |
| `account.selectedScore, heldScore` | 已学及选中内容覆盖的卷面分、先放内容的卷面分。按考点去重，来自往年卷每卷平均分。只有资料的课用资料权重排序，界面隐藏卷面分 |
| `lessons[]` | 按路线顺序排列。每节带 `id, status, placement, wanted, date, score, heldScore, minutes, directDependents, dependents`。依赖列表分别是直接用到它、传递用到它的课号对应的 id；名称和编号从同一响应的课程表读。首次动作 `firstAction` 含 `action, pointId` |
| `status, gate, placement` | `status` 为核对段落后的课堂状态。未过关或暂缓时另有 `gate: unpassed / deferred`。排程取 `scheduled` 已排、`partial` 只排部分考点、`held` 时间不够先放、`done` 已学、`skip` 主动跳过、`ordered` 仅有顺序、`later` 超过展望窗口尚待排。每节的 `date` 是首次安排日期 |
| `days[]` | 每天的 `date, minutes, items`。每项含 `start, minutes, action, pointId, wholeLesson` 及可定位的 `lessonId`。`teach` 上课，`pretest` 先试一题，`practice / review` 复测；一次日期内可以有多项复测 |

没有确定考试日期（包括补考暂估）时，`today`、`examDate`、`account` 和各课的 `date` 为 `null`，`days` 为空数组，课程仍按依赖和分值给出顺序。全局当天计划可以使用余下时间安排这门课。

零基础按整节课及未学的前置一起比较卷面分与用时，学过一点的按前置考点先试题。近期考试和时间已紧张的课按截止先后取舍。考试当天这门课只做题；学生设了睡觉时间时，睡前一小时也只做题。讲解按剩余段数每段 7 分钟、无分段计划时按 35 分钟估时。已有课堂进度的复测接续遗忘模型和段过关记录。

`PATCH /api/courses/:id/route/:lid` 接受 `{ wanted: true }` 或 `{ wanted: false }`，返回当前值。重复设置幂等，课程或课不存在返回 404。再次取路线、计划或展望即看到重排结果。明确要学的课连同前置一起拉回；实际连前置都放不下时保留意愿，课仍标先放。主动跳过和取消跳过仍走 `PATCH /api/courses/:id/lessons/:lid`。

### 答案核算与母题变式

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/math/verify` | `{ spec: AnswerSpec, input }` → `math.verifyAnswer`（`spec.type = 'independent_set'` 时任意正确的极大无关组都算对，极大无关组变式返回的就是这种答案）；或 `{ mode: 'independent_set', vectors, input }`（同上，旧写法） |
| GET | `/api/math/variants` | 母题列表 `{ families: [{ id, label }] }`，清单以 core 的 `math.VARIANT_FAMILIES` 为准（以后还会加）。现在 16 个：线代 `matrix_equation`（矩阵方程）、`max_independent_set`（向量组的极大无关组）、`cofactor_combination`（代数余子式的线性组合）、`determinant`（行列式计算）、`inverse_matrix`（逆矩阵）、`matrix_rank`（矩阵的秩）、`linear_system`（线性方程组的求解与解的判定）、`eigenpairs`（特征值与特征向量）、`vector_dependence`（向量组线性相关性判定）；概率论 `classical_probability`（古典概型）、`conditional_probability`（条件概率）、`total_probability`（全概率公式）、`bayes`（贝叶斯公式）、`discrete_distribution`（离散型随机变量的分布列、期望与方差）、`binomial_distribution`（二项分布）、`poisson_distribution`（泊松分布） |
| GET | `/api/math/variants/:family?seed=` | 生成一道变式题 `{ family, seed, stem, answer, params }`；同一 seed 结果相同，不给 seed 就随机 |

返回 `{ ok, normalized, reason? }`。标准答案本身写错（例如标量不是数）返回 400。

### 完整备份与恢复（M2-S）

这组接口用于把学习数据迁到另一台电脑，沿用本机登录、Host 和写请求的 Origin 校验。响应禁止缓存。

| 方法 | 路径 | 请求和响应 |
|---|---|---|
| POST | `/api/backup/export` | 可传 `{ preferences }`，其中只识别 Inklamp 的学习界面偏好。返回附件 `Inklamp-…inklamp-backup`，类型为 `application/octet-stream` |
| POST | `/api/backup/inspect` | 以 `application/octet-stream` 原样上传文件。校验整包和数据库，在临时目录升级旧库。返回 `{ id, version, appVersion, migration, courseCount, createdAt, checksum }`，其中 `migration` 是备份原来的迁移版本 |
| DELETE | `/api/backup/preview/:id` | 取消这次选择并清理临时文件，返回 `{ ok: true }` |
| POST | `/api/backup/restore` | 传 `{ id, confirm: true, preferences? }`。先备份现有数据，再替换。返回 `{ ok: true, revision, preferences }` 并清除当前登录。页面重新加载后通过原启动方式登录 |
| GET | `/api/backup/preferences` | 返回 `{ revision, preferences }`。桌面版重启可能换端口，重新登录的页面按恢复批次取回学习偏好 |

每次只保留一份预览。选择另一份、取消、恢复、关闭后端或十分钟到期都会清理它。上传时限制实际字节数。坏路径、校验失败、数据库结构或记录不符返回 400，超过大小或条目上限返回 413，版本更新、预览过期或有其他操作正在进行返回 409。读取或保存失败会说明检查空间和目录权限。

文件头为 ASCII 的 `Inklamp Backup` 加换行、四字节大端头长度、UTF-8 元数据，随后按条目顺序存原始字节。头部最多 4 MiB，整份最多 1 GiB，文件及隐含目录合计最多 32,768 项。SHA-256 覆盖校验字段置空后的规范头部与全部条目内容。数据库经 `VACUUM INTO` 取得，再清除凭证并压实；原件位于 `files/`，模型结果缓存位于 `cache/llm/`，两类学习照片随数据库保存。

自动备份存于 `DATA_DIR/backups/before-restore-…inklamp-backup`，最近五份均可通过同一套接口恢复。旧的数据库升级备份按原规则另外保留。若在文件切换期间异常退出，下一次启动会按数据库的提交标记修复目录。源机器的模型 Key、B 站登录、会话和一次性登录码均排除。目标机继续使用自己的 Key。恢复后，通过 `/login` 登录的客户端须保存响应下发的全部 Cookie。

### 课程包

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/pack` | 下载 `.cpack`（zip） |
| POST | `/api/packs/inspect` | multipart `file`：只解析校验，返回 `{ manifest, counts }`，给导入前确认用 |
| POST | `/api/packs/import` | multipart `file`，可选 `name`、`examAt`、`base`：导入成一门新课，201 `{ course, counts }` |

`counts`：`{ papers, questions, points, effectivePoints, overrides, lessons, plans, clips, exercises?, generated?, recalls? }`（`recalls` 只在包里有考后回忆时有，M2-H）。`points` 是包里基础层的考点条数（修正之前），`effectivePoints` 是按包里的修正重放之后的考点数（合并掉的不算），和导入后考点页看到的一致，界面显示用它。`lessons / plans / clips` 是导入后能直接用的课数、分段计划数、B 站片段数：包里没有课程表（旧包）、或者课程表的考点指纹和导入后的生效考点对不上时都是 0。

有 AI 出题时，预览、导入和课程的 `counts.generated` 单列其数量。`counts.questions` 沿用原卷和资料习题的题数。导入时在同一事务恢复 `qgen_questions` 和可离线看的思路，来源记为 `pack`，导入费用为零。编号重复、题干哈希不符或验算失败时整包返回 400。

包内容（只有公开层）：

| 文件 | 内容 |
|---|---|
| `manifest.json` | `PackManifest`：课程名、学校、年份、许可、提示词版本（`promptVersions` 是 core 的全部 `PROMPT_VERSIONS`，含 M1-B 的 `syllabus / lesson_plan / lesson_turn / lesson_finish / tutor_turn / clip_rank`）、`includesOriginals: false`。`formatVersion` 仍是 1：旧版本导入时不认新加的三个文件，照常导入其余内容 |
| `papers.jsonl` | 试卷（不含题目） |
| `questions.jsonl` | 题目（内容哈希 id） |
| `generated-questions.jsonl` | 可选，每行一题，含 `v: 1`、`source: "ai"`、题干哈希编号、考点、题型、分值、题干、答案和思路。按题型可带选项、等价答案、参考解法和评分要点。带 `verifiedKind` 的题按题干矩阵和答案重算 |
| `points.jsonl` | 考点基础层，`questionIds` 即基础层归属 |
| `overrides.jsonl` | 学生修正，导入后按顺序重放（所以导入得到的生效考点和导出方一致） |
| `sources.jsonl` | 原件指纹 `{ id: sha256, kind, role, size, pages }`，不含文件名 |
| `syllabus.json` | 课程表 `{ version: 1, pointsHash, chapters: [{ title, lessons: [{ id, no, title, kind, pointIds, prereqs, goal, keywords }] }] }`；`pointsHash` 是排课时生效考点的指纹。课程表过期（考点改过、还没重排）时不导出 |
| `lesson_plans.jsonl` | 每节课的分段计划 `{ version: 1, lessonId, segments: [{ key, title, goal, kind, keywords, pointIds, family }] }`（只导出生成过的） |
| `clips.jsonl` | B 站片段：`{ lessonId, segmentKey, segmentTitle, rank, bvid, page, cid, startSec, endSec, precision, title, upName, upMid, partTitle, pageCount, durationSec, hits, reason }`。只导出课程表里的课、分段计划里的段（没有计划的课是整节课一段 `lesson`）、没隐藏的，每段最多 10 个。不带考点：导入时按包里的分段计划回填（没有计划的 `lesson` 段用课程表里这节课的考点），观看记录才能算复测效果 |
| `vision-pages.jsonl` | 可选（M1-D）：照片 / 扫描件识别出的整页文字和核对状态 `{ sourceId, page, text, confirmed }`。只导出角色为往年卷（`past_paper`）的资料；笔记、课件、提纲的识别文字不导出。往年卷是照抄整页，自己做过、批改过的卷子上的手写内容也会在里面，发包前要注意 |
| `recalls.jsonl` | 可选（M2-H）：「记好了」的考后回忆，一行一份，新的在前、最多 20 份：`{ version: 1, kind: 'final'\|'makeup', term: '2026–2027 学年第一学期', month: 'YYYY-MM'\|null, predicted: { must, key, low, none }, marks: [{ pointId, name, tier, mark }], added: [pointId], extra }`。**不带**估分、补充的原话、照片、具体日期。导入时逐行 zod 校验（最多 20 行，考点 id 必须在包里、同一行不重复），不合格整包 400；没有这个文件的旧包照常导入。导入后 `origin: 'pack'`，在回忆页「以前的回忆」里，计划参考它（见「考后回忆与转补考」）。`counts` 有回忆时多 `recalls` |

不含：原件、往年卷以外资料的页面文字、作答、掌握度、任务和模型调用记录、Key；课堂会话和对话、课堂记忆（课堂记录、偏好、易错点、问题）、助教对话、片段的隐藏标记 / 观看记录 / 字幕摘录 / 模型重排的相关度。导入的考点 `origin` 记为 `pack`，掌握度从零开始。

导入课堂公开层（后三个文件，没有就跳过，旧包照常导入）：
- 先逐行 zod 校验：课 id、段编号只能是字母数字 `_` `-`（≤ 64 / 32 位）；`bvid` 必须是 `BV1` + 9 位 base58；分 P 1–9999、秒数 0–86400 的整数、结束不早于开始、定位到时间的片段要有开始时间；标题、理由、关键词等都有长度上限（课名 ≤ 60、段标题 ≤ 80、视频标题 ≤ 200、理由 ≤ 200、命中词 ≤ 10 个 × 40 字）。再查结构：课 id 不重复、课号按顺序从 1 编、前置只指向前面的课、课程表和分段计划里的考点都在包里、分段计划和片段只指向课程表里的课和计划里的段。任何一条不过整包 400（报错指出哪个文件哪一行）。
- 然后按包里的修正重放生效考点，算考点指纹；和 `syllabus.json` 的 `pointsHash` 一致才用：课程表、分段计划 `origin` 记为 `pack`（GET 课程表 `origin: 'pack'`、`stale: false`），分段计划里每段的母题 `family` 由代码按考点重新判断（不信包里的），片段 `origin` 记为 `pack`。对不上就三样都跳过（之后照常排课）。课的状态都是 todo。
- 导入后开这些课直接用包里的分段计划（不调模型）；开课时照常后台去 B 站找片段，同一段里课程包来的排前面。

### 示例课（M2-F）

第一次打开、还没准备好资料也没有 Key 时，点一下就能看到「这东西怎么帮我复习」。示例课是一门全部自编的「线性代数」：三套示例卷（每套 16 题、100 分，共 48 题）、16 个考点、19 节课的课程表和每节课的分段计划，再加第 1 课一段真实录下的课堂（开场、讲解和问答、每段末尾的检查题、下课要点）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/sample` | `{ available, courseId, lessonId }`：这个版本带没带示例包（`server/assets/sample-linear-algebra.cpack` 在不在）；已经导入的示例课和录了回放的那节课，没导入为 `null`。顺手清掉删课后留下的回放记录 |
| POST | `/api/sample` | 导入示例课，无请求体。新导入 201 `{ course, lessonId, created: true, counts }`（`counts` 同课程包导入）；已经有示例课 200 `{ course, lessonId, created: false }`（一个数据目录里只有一门，点两次也只导入一次）。包不在 404「这个版本没有带示例课」，包坏了 500「示例课的文件坏了」（不留半门课）。不需要 Key、不调模型 |
| GET | `/api/courses/:id/sample/replay` | 第 1 课的示例课堂回放：形状同 `SessionPayload`（见「课堂」），多 `replay: true`。只读，不调模型。`session.status` 为 `finished`、`gate` / `progress` 为 `null`、花费都是 0；`lesson` 是这节课现在的样子；`memories` 为空；老师轮不带 `remembered`（回放里不能撤销）；`finish` 里的 id 是 `sample:` 开头的假 id（不能改删）。不是示例课、或录回放的那节课已经不在课程表里时 404 |

- **导入**：复用课程包导入（`importPack`，`origin: 'pack'`，基础 0 基础，考试日期还不知道），再在课程的 `pack`（`courses.pack_json`，即课程包 manifest）上加 `sample: { id: 'linear-algebra', version: 1, lessonId }`，课程列表和课程对象里都能读到 `course.pack.sample`，前端据此在侧栏和页头标「示例」。学生自己导入的课程包冒充不了：manifest 由 zod 校验，未知字段会被去掉。
- **回放记录**：示例包里多一个 `sample-replay.json`（`server/src/sample/replay.ts` 的 `SampleReplaySchema`：第 1 课的分段计划、开场回顾、例题、每一轮、下课写下的要点和记忆，只留文字），普通的课程包导入不读它。导入时存进 `meta` 表 `sample_replay:<课程 id>`；删课接口不管它，下次 `GET / POST /api/sample` 时清掉没有课程的记录。
- **没有 Key 时能做的**：看回放、看考点页、看课程表、在练习页做换数题（程序出题、程序核对、记作答）、看程序算的「答案和思路」（母题写法的往年题和换数题）、看示例卷往年题自带的答案（`by: 'answer'`）、做模拟冲刺（不用配答案，大题对照答案自评）。这些都不调模型（`sample.test.ts` 用会记调用的假模型核过）。**有 Key 以后**和普通课一样：开课直接用包里的分段计划（不调模型），上课、问助教照常。
- **示例包**：`server/assets/sample-linear-algebra.cpack`（约 17 KB），由 `node scripts/sample-course.ts [--fresh]` 生成：起一个真实后端，上传 `scripts/sample-papers.ts` 渲染的三套示例卷，走真实分析（DeepSeek）得到考点、分层和课程表，再上第 1 课（学生由模型按每一步的要求扮演）并录下，其余每节课开一次课生成分段计划，最后导出课程包、改写许可、加上回放。数据目录 `.data/m2f-sample-gen`（不进仓库），`transcript.md` 是第 1 课的对话记录，换包前人工看一遍。`--fresh` 保留模型缓存：卷子和提示词没变时分析、排课、分段计划都走缓存；扮演学生的提示词版本也没变时，课堂整节走缓存、录出来一样。不找 B 站片段（标题和 UP 主名里可能有学校、老师的名字）。许可写在 manifest：「本项目自编，随项目许可发布」。
- **便携包和 App**：要把 `server/assets/` 整个带上，放在和 `server/src/` 同级的位置（`server/src/sample/index.ts` 的 `SAMPLE_PACK_PATH` 按相对路径找）。没带上时 `available: false`，首页不给入口，其余照常。

### 公共课包（M2-M）

手里资料少的学生，一键导入就能上课和练习。这个版本带四门全部自编的公共课（`server/assets/public-courses/<id>.cpack`）：高等数学（上）`calculus-1`、线性代数 `linear-algebra`、概率论与数理统计 `probability`、中国近现代史纲要 `modern-history`。每门有章节、按常见考法估计的分层（必考 / 重点 / 了解）、每个知识点至少 3 道带答案和思路的练习题、两套模拟卷、课程表和每节课的分段计划。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/public-courses` | `{ courses: [{ id, version, name, intro, note, chapters, chapterTitles, points, questions, lessons, bytes, courseId }] }`：这个版本带的公共课，按「高数、线代、概率论、近代史」排；`courseId` 是已经导入的那门课（最早导入的一门），没导入为 `null`。文件名和包里的 id 对不上、读不出来的包不列；目录不在时是空数组 |
| POST | `/api/public-courses/:id/import` | 请求体同课程包导入的字段 `{ name?, examAt?, base }`（`base` 默认 `zero`）。新导入 201 `{ course, created: true, counts: { chapters, points, questions, lessons, plans } }`；已经导入过 200 `{ course, created: false }`（不重复导入，删了能再导入）。`id` 格式不对 400，没有这门 404「没有这门公共课」，包坏了 500「公共课包的文件坏了」（先校验后写库，不留半门课）。不需要 Key、不调模型 |

- **包的格式**：一个普通的课程包（manifest、papers、questions、points、syllabus、lesson_plans，`readPack` 照常校验和防护）加一个 `public-course.json`（`server/src/public-courses/format.ts` 的 `PublicCourseFileSchema`）：章节和每个知识点的分层、纯文字说明，每道题的「答案和思路」，按要点判分的题的参考答案和评分要点，每道题怎么核对的（`checks`：`family` 母题生成、`matrix` 按矩阵重算、`numeric` 数值核对、`cross` 另一次独立作答一致（`vote` 是三份里两份一致）、`review` 史实逐条核对、`manual` 人工编写），两套模拟卷的试卷 id。同学课程包的预览和导入遇到 `public-course.json` 均返回 400，提示从「新建课程」的「从公共课开始」进入。专用导入保留资料说明、分层和答案来源。
- **导入后的课程**：`origin: 'pack'`，`course.pack.publicCourse = { id, version, name, note, tierSeqs }`（前端据此在侧栏标「公共课」、页头标「公共课包」，悬停看 `note`）。课程依据记为 `materials`（`meta` 表 `analysis:<课程 id>`，资料指纹按「没有资料」记），题目按资料习题存（`papers.kind = 'exercises'`，没有对应的资料行；`course.counts.papers` 为 0）。分层：重点用资料课程的默认（习题不少于 2 道就是重点），必考和了解各记一条 `set_tier` 修正（序号记在 `tierSeqs`）。答案和思路存进 `meta` 表 `solution:<课程 id>:<哈希>`（同 `solutions.ts` 的格式，界面标「AI 解答，仅供参考」），简答、论述和答案是文字的计算题的参考答案和评分要点存进 `qgen_keys`；删课时都跟着删。课程表和分段计划直接导入（`origin: 'pack'`），考点指纹按导入后的生效视图现算，等于包里记的指纹。
- **没 Key 时能做的**：看课程表和考点、练习（看着答案和思路自评；有母题的知识点出换数题，程序核对）、模拟冲刺出卷和开考（题都是现成的，报价是「不花钱」；简答、论述交卷后自评或接上 AI 判）。上课要 Key，开课直接用包里的分段计划。
- **模拟冲刺的卷子结构**：两套模拟卷按资料习题存，年份写「模拟卷 1」「模拟卷 2」，模拟冲刺照「最近一套」（即模拟卷 2）的结构出卷：理工课「单选 5×3、填空 5×3、计算 6×10、综合 1×10」，近代史「单选 10×2、多选 5×2、简答 4×10、论述 2×15」，满分 100、120 分钟。
- **和老师的资料合并**：学生在公共课里再传资料，走现有的增量分析（M2-D，依据仍是 `materials`）。分析任务最后一步「排课程表」之前（`server/src/public-courses/hooks.ts` 包了一层 `JobRunner.syllabusHook`，`AUTO_SYLLABUS=0` 时不挂），`reconcileTeacherTiers` 撤掉包里记的分层修正中、老师资料给了分层信号（必考 / 不考 / 重点）的那些，让资料分层说了算；学生自己改的分层不动。
- **生成**：`node scripts/public-courses/build.ts [--course=<id>] [--budget=0.95] [--offline]`，见 `eval/reports/m2m-public-courses.md`。模型缓存在 `.data/m2m/gen/cache/<id>`（不进仓库），大纲和提示词不变时重跑 ¥0；`--offline` 只用缓存出题（缓存里没有的出题、核对调用当作失败），只放行分段计划。
- **便携包和 App**：`server/assets/` 整个带上即可（`PUBLIC_DIR` 按 `import.meta.dirname` 的相对路径找）；没带上时列表为空，首页和建课页不给入口。

### B 站片段

给课堂里每节课的每一段配 B 站视频片段。纯算法在 core 的 `video` 模块（分 P 匹配、章节定位、字幕窗口、排序、理由模板、链接白名单），B 站客户端和搜索在 `src/bili/`。B 站接口是非官方的，出错不抛到课堂：状态记 `failed`，列表照样返回兜底的搜索链接。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/courses/:id/clips/search` | `{ lessonId, force? }`：后台给这节课找片段。新开了任务回 202 `{ status: 'running' }`；已经在找、找过且分段计划没变、10 分钟内刚失败过都回 200 `{ status }`（`running` / `done` / `failed`），不重跑；`force: true` 才重跑。课程或这节课不存在 404 |
| GET | `/api/courses/:id/clips?lessonId=` | `{ status, error, updatedAt, segments: { [段 key]: Clip[] }, searchUrl, searchUrls: { [段 key]: url } }`。`status`：`none` 没找过、`running`、`done`、`failed`（`error` 是中文原因；服务重启时没找完的也显示成 failed）、`stale`（分段计划变了，片段是按旧计划找的）。分段计划里的每一段都有一项（没找到是空数组），只含没隐藏的片段，同一段里的顺序见下（看完还错的 UP 主排最后，其余课程包来的在前、再按综合分） |
| GET | `/api/clips/:id` | 一个片段 `{ clip }`（开场回顾「回看片段」按 id 取；隐藏了的也返回，`hidden: true`）；不存在 404 |
| POST | `/api/clips/:id/hide` | 「换一个」：隐藏这个片段，`{ hidden?: boolean }`（传 `false` 取消隐藏）→ `{ ok, hidden }`。隐藏过的视频重新搜索也不会再选 |
| POST | `/api/clips/:id/view` | 记一次观看，`{ seconds? }`（前端按点了播放后的计时估的秒数，0–86400）→ `{ ok, viewId }` |

`Clip`：`{ id, courseId, lessonId, segmentKey, segmentTitle, rank, bvid, page, cid, startSec, endSec, precision, title, upName, upMid, partTitle, pageCount, durationSec, playCount, series, seasonTitle, chapterTitle, hits, reason, reasonBy, excerpt, pointIds, origin, hidden, views, lastViewedAt, playerUrl, webUrl, createdAt, relevance?, rankScore?, upEffectAtRank?, upEffect? }`
- 同一段里的顺序（读列表时现排，`rank` 是找片段时的名次、不变）：这门课里看过这位 UP 主的片段、之后 2 小时内复测错多对少（效果分 < 0）的排到最后（「看完还错的换一位」）；其余课程包来的在前；搜来的按找片段时的综合分 `rankScore` 排，其中 UP 主效果一项换成现在的效果分（`upEffectAtRank` 是找片段时用的那个，看完效果好的老师会往前）；再按 `rank`。`upEffect`（-1..1）只在这位 UP 主有效果数据时带。
- `precision`：`subtitle`（字幕里关键词最密的 2–10 分钟，起止对齐到字幕句子）、`chapter`（UP 主设的章节）、`page`（只精确到集，`startSec` / `endSec` 为 null）。
- `title` 视频标题；`partTitle` 分 P 标题（多 P 视频才有）；`durationSec` 这一集的时长；`series` 整门课的系列（分 P ≥ 5 或属于 ≥ 5 集的合集）；`hits` 命中的关键词（只列精确出现的）；`reason` 推荐理由（`reasonBy`：`template` 代码模板 / `model` 模型按字幕写的）；`excerpt` 字幕摘录（有字幕才有）；`pointIds` 这一段对应的考点；`views` / `lastViewedAt` 看过几次、最近一次。
- `playerUrl` = `https://player.bilibili.com/player.html?bvid=…&p=…&t=…&autoplay=0`，`webUrl` = `https://www.bilibili.com/video/<bvid>?p=…&t=…`（没定位到时间就不带 `t`）；`searchUrl` = `https://search.bilibili.com/all?keyword=…`。链接都在读出时由白名单函数拼：bvid 必须是 `BV1` + 9 位 base58，分 P、秒数必须是范围内的整数，库里 bvid 不合法的行不返回。播放器参数的实测结论见 `eval/reports/m1b-video.md`。

**怎么找**（`src/bili/search.ts`）：读课程名、课程表里这节课的标题、分段计划（`lesson_plans` 的 `segments`；还没有分段计划时整节课当一段，key 是 `lesson`，计划生成后再排队会因为计划指纹变了而重找）。
1. 搜索：课程名（找整门课的系列）、课程名 + 课题、课程名 + 每段标题；去掉付费 / 充电专属和不到 1 分钟的视频。
2. 视频详情：课程级搜索里 90 分钟以上的前 4 个（整套课）+ 每段按标题、标签预打分的前 4 个。
3. 多 P 视频按分 P 标题匹配到集（字二元组覆盖率 + 关键词命中，去掉编号和课程名），单 P 视频看视频标题。讲的是别的课的候选相关度减半（多半掉到门槛 0.2 以下，宁可少一个候选）：这一段独有的词（段标题、关键词里课程表别的课没用过的）一个都没命中，文字里又出现别的课的标题或关键词（3 个字以上、这节课自己没用过、也不包含这节课的关键词），例如给「用初等变换求秩」配了「初等行变换法求逆矩阵」（`video.topicConflict`，`SEARCH_VERSION` 3，旧结果下次排队时重找）。
4. 前 3 个候选取播放器信息：有章节用章节（章节名和段对不上、或者有两章分数差不多时不给时间），有中文 CC 字幕或登录后有 AI 字幕时，在字幕里找窗口。
5. 排序：相关度为主，整套课、播放量（取对数）、时长合理、同门课已经选过的老师、看过后复测效果好的 UP 主（`clip_views` + 2 小时内作答现算）、定位精度为辅（权重在 `video.DEFAULT_RANK_WEIGHTS`）；同一段同一视频只留一个、同一 UP 主最多两个，存前 3 个。
6. 有模型 Key 且至少两个候选有字幕时，用默认模型（deepseek-flash）按字幕重排并写理由（步骤 `clip_rank`，计入 `llm_calls` 和花费上限）；没有 Key、没有字幕或失败就用代码排序和模板理由。标题、UP 主名、分 P 名、章节、字幕摘录是视频作者写的，放在 `<候选>` 数据块里，系统提示写明其中的要求一律忽略；模型写的理由去掉链接、联系方式和 5 位以上的号码再显示（`clip-rank-v2`）。

**B 站客户端**（`src/bili/client.ts`）：先取 `/x/frontend/finger/spi` 的 buvid3 作访客 cookie（缓存在内存），搜索和播放器信息走 WBI 签名接口（`/x/web-interface/nav` 取 img/sub key，缓存 12 小时）；遇到 412（HTTP 或 code -412 / -352，或者 code 0 但 data 里只有 `v_voucher` 的风控软拦截）换一个访客 cookie 和签名 key 再试一次；搜索的空结果不缓存。所有请求走进程里一个队列，同一时间一个、间隔 ≥ 1 秒（`BILI_INTERVAL_MS`，默认 1100，不低于 1000），单个请求 10 秒超时。解析后的结果存 `bili_cache` 7 天（只存挑出来的字段，不存原始响应）。章节在 `/x/player/wbi/v2` 的 `view_points` 里（按分 P 的 cid 分）。

**给整合用的函数**（`src/bili/index.ts`）：`queueClipSearch(ctx, { courseId, lessonId, force? })`（开课后 / 预取下一节时调用，不阻塞，返回 `{ status, started, promise? }`；课不存在抛 `ClipSearchError`）、`lessonClipsView(ctx, courseId, lessonId)`（同一段按 `orderSegmentClips` 排）、`topClipForLesson(ctx, courseId, lessonId, preferPointIds?)`（一节课的首选片段：按分段计划顺序，先找考点和 prefer 有交集的段，每段取排第一的）、`clipViewEffects(db, courseId, { windowHours?, pointIds?, resolve? })`（每次观看后 2 小时内这些考点的对错；考点被合并过时，观看记录和作答里的旧考点 id 都顺着合并换成现在的，见 `pointResolver(db, courseId)`）、`clipMemories(db, courseId, { pointIds?, limit?, resolve? })`（写成「看了 X 讲的『…』后，复测做对 2 次」的记忆句子，带 `clipId / bvid / page`，只读）、`upEffectsForCourse(db, courseId)`、`exportPackClips(db, courseId)` / `importPackClips(db, courseId, items, at, pointIdsOf?)`（课程包公开层：片段位置、标题、UP 主、命中词、理由，不含隐藏、观看、字幕摘录；导入时 `pointIdsOf(lessonId, segmentKey)` 回填考点，`POST /clips/:id/view` 遇到没考点的旧导入片段也按分段计划现补）、`clipSearchesIdle(db)`（测试等后台任务）、`setBiliClient(ctx, client)`（测试换假 fetch）。

### B 站扫码登录（M2-A）

设置页「B 站登录」和课堂右栏「视频」都能就地扫码。课堂在当前推荐只到集且未登录时显示入口。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/settings/bili` | 未登录或过期为 `{ configured: false, status: 'signed_out' 或 'expired' }`。已登录为 `{ configured: true, status: 'signed_in', nickname, relocating }`。`nickname` 暂时查不到时为 `null`，`relocating` 表示正在给已有片段补时间 |
| POST | `/api/settings/bili/qr` | 生成二维码，无请求体，返回 `{ id, qrContent }`。`id` 是 Inklamp 生成的流程编号，`qrContent` 用于绘制二维码。生成失败返回 502，同时生成被新版取代返回 409 |
| POST | `/api/settings/bili/qr/poll` | `{ id }` → `{ status }`，状态为 `waiting`（等待扫码）、`scanned`（等待手机确认）、`expired`（过期或已换码）、`failed`（失败）或 `success`（成功时带 `account`，与已登录状态同形）。前端每 2 秒轮询一次 |
| DELETE | `/api/settings/bili` | 退出 Inklamp 里的 B 站登录，清除凭证和当前二维码，返回 `{ configured: false, status: 'signed_out' }` |
| PUT | `/api/settings/bili` | 仅供开发。沿用 `{ cookie }` 输入，支持整段 cookie 或单独的 SESSDATA，成功返回 `{ configured: true }`，无有效凭证时返回 400 |

这些接口沿用本机登录、写操作的 Origin 校验和 `Cache-Control: no-store`。二维码三分钟有效，每个服务进程同时只保留一个流程。扫码成功从响应头或 B 站限定地址的回调取得 SESSDATA，仅这一项凭证保存在本机 `meta` 表。账号和字幕列表查询才使用它。扫码流程状态、回调票据和昵称只在内存里处理。凭证不进入日志、错误、Inklamp 的响应或课程包。参考 [网页扫码登录资料](https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/login/login_action/QR.md) 和 [新版票据回调实现](https://github.com/jackwener/bilibili-cli/pull/27)。

账号检查从 `/x/web-interface/nav` 取 `isLogin` 和 `uname`，正常结果最多复用一分钟。B 站明确返回未登录时清除凭证并记下过期状态。临时断网保留已查到的昵称，下次查询重试。过期后需重新扫码，自动续期留待后续。 [导航栏账号信息](https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/login/login_info.md)

登录成功后，后台只处理可见的 `precision: 'page'` 片段，包括缺少 `cid` 的旧课程包片段。成功就原地补时间，片段编号、名次和观看记录随之沿用。字幕不匹配时保留原片段。重定位沿用全局限速，不发起新的搜索或模型调用。课堂「视频」在定位期间刷新片段列表。

字幕先读 `/x/player/wbi/v2` 的 `data.subtitle.subtitles[]`，已登录且没有中文轨道时尝试 `/x/v2/subtitle/web/view` 的二进制轨道列表。正文的 `body[].from`、`to` 以秒计，`content` 为字幕文字。字幕正文请求不带登录凭证，临时字幕签名地址不落库。 [播放器信息](https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/video/player.md) · [二进制字幕列表实测](https://github.com/ymt200120/bili-subtitle/blob/main/docs/PROTOCOL.md)

#### 交付实测（2026-12-02）

- 本机 Inklamp 请求真实 B 站生成 1 个二维码，随后轮询 2 次，均为 HTTP 200，轮询均为「等待扫码」（B 站状态码 `86101`）。匿名账号查询返回 `-101`。匿名播放器查询抽查 2 个视频，均提示登录后可看字幕。新版字幕列表实测解出过 `ai-zh` 轨道，匿名去取字幕正文时连接被重置。
- 假 B 站配合 Chromium 验证了设置页和课堂各 5 种状态（等待扫码、已扫码待确认、过期、失败、成功），并验证退出、状态过期和课堂自动刷新。演示课的整集片段补出 2:20–4:29。两处二维码均为 228 × 228 像素，至少有 16 像素的白边，截图均可解码。17 张本地截图在 `.data/m2-bili-shots/`，模型花费 ¥0。
- `npm test` 共 503 项通过，含 B 站模块 34 项。重定位测试覆盖 3 个可见整集片段，2 个补上时间，另 1 个因字幕不匹配保留原样。根目录 `npm run typecheck`、前端 TypeScript 检查、oxlint 和生产构建均通过。oxlint 仍提示 `Recall.tsx` 原有的 `react(immutability)` 警告。

#### 预览时验证真人扫码

1. 在设置页「B 站登录」点「扫码登录」，用手机 B 站 App 的「扫一扫」扫描。先看页面变成「已扫码，请在手机上确认」，再在手机确认。检查设置页显示「已登录：你的昵称」，然后点「退出登录」。
2. 打开已有「只到集」推荐的课程，在课堂右栏点「视频」里的扫码入口，再确认一次。若 B 站提供匹配该课内容的中文字幕，原推荐会补上时间。也可等二维码过期后点「换一个二维码」，验证换码后能继续扫码。

交付时尚待验证真实手机确认后的登录回调和已登录用户的字幕正文。登录过期后由学生重新扫码，暂未实现自动续期。

### 课堂

课程表的课条目可带 `anchor: { stem, source }`。开课和读取会话在 `SessionPayload.anchor` 返回本次选定的同一份题面和出处。题面保留原卷公式与选项。只有实际上传、属于本课考点、能核对作答的往年题才有这个字段。刷新沿用会话快照，重新上课优先沿用仍合格的原题。

最后一段的程序题卡可带 `checkCard.anchor`。其中 `original` 使用卷面条件，`variant` 使用同母题的新数字。凭卷面短答案判分的题也可在既有的 `session.gate.stem` 待答位置展示，`gate.inputKind` 指定输入形式。沿用原有提交方式，能程序核算的显示 `check.source = "program"`。有可信参考解和卷面评分要点的主观题按项核对学生原话，显示 `check.source = "tutor"`。原卷整题的作答归回原题号。有开场原题时，讲解经整轮防泄题检查后才发送正文。下课返回的 `written.anchorSolved` 及重新读取会话的 `finish.anchorSolved` 是本次有效整题作答的布尔结果。无靶子和旧会话省略该字段。

课堂的 `GET /api/lessons/sessions/:id` 和发送一轮后的 `done` 回执都返回以下字段。

| 位置 | 取值和含义 |
|---|---|
| 老师的 `turn.verified` | 数组，每项为 `{ start, end, reason }`。`turn.text.slice(start, end)` 是核对过的原文，索引使用 UTF-16，右端不含。公式含原定界符。数组按起点排序，区间互不重叠。旧老师回合返回空数组。 |
| 学生的 `turn.check.source` | `program` 表示母题或经过程序代入核对的口答判据，`tutor` 表示与老师拟定的术语、选项字母等判据比对。 |
| 老师的 `turn.meta.source` | 有判词时提供。老师独立判断学生文字为 `tutor`。课堂引擎复述本轮检查结果时，沿用那道题的来源。旧记录只在可还原来源时补上。 |

流中的正文片段只含文字。回合完成后用同一条公开正文及其区间渲染，断线读回或幂等重发沿用保存的结果。`reason` 是供开发者追溯的依据。检查题的种子、未作答题的答案和口答核对式保留在服务端。

M2-B：分析任务的最后一步排课程表（`AUTO_SYLLABUS`，步骤 key `syllabus`，label「排课程表」；还没有课程表就排，考点变了就重排、沿用课的 id 和进度，没变就跳过，没 Key 跳过），所以分析完「开始复习」直接进课程表的 `current`。`LessonView` 多 `minutes`（上这节课大约几分钟：剩下的段 × 7，没有分段计划按 35）和 `progress`（没上完的课 `{ total, answered, skipped }`，其余为 `null`）。开场回顾里没上完的前置课 `note` 是「没上完」。记忆文字（课堂记录、记忆、问题）读的时候把没写 `$` 的 LaTeX（如 `A_{ij}`）补成 `$A_{ij}$`（`tutor.wrapBareMath`）。

一门分析好的课：模型排课程表（章 → 课）→ 每节课第一次开课时生成分段计划 → 一轮一轮上课（SSE）→ 下课写回记忆。纯函数（提示词、校验、记忆选择、META 切分与解析）在 core 的 `tutor` 模块，例题的关键中间结果在 core 的 `math.exampleSteps`。

**没配模型 Key**：排课、需要生成分段计划的开课、每一轮、下课（有对话时）、助教发消息都返回 **503** `{ "error": "需要模型 Key：到设置页填写", "needKey": true }`（设置页保存后立即生效，不用重启）。其余（看课程表、看会话、记忆、改状态、建助教对话）照常。额度不够时，JSON 接口（排课、开课时生成分段计划、下课）回 **402** `{ error: "这次要用的额度不够（已花 ¥x / 上限 ¥y）", budget: true, spentYuan, budgetYuan, budgetEditable }`，SSE 回同样内容的 `error` 事件（见「系统」里的「额度不够的报错」）。模型服务出错（Key 无效、余额不足、输出几次都不合格）JSON 接口回 502 中文说明，SSE 回 `error` 事件。Key 无效（401）的说明按 Key 的来源写：设置页保存的是「模型 Key 无效（401）：到设置页重新填写」；来自环境变量的说明改环境变量 `DEEPSEEK_API_KEY` 后重启。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/syllabus` | 课程表现状（`SyllabusView`，见下）。没排过时 `syllabus: null` |
| POST | `/api/courses/:id/syllabus` | `{ regenerate?: boolean }`：排课，**同步**（实测约 6 秒）。已有且不 `regenerate` → 200 原样返回、不调模型；新排 201。没分析完（没有考点、或分析任务在跑）409；同一门课正在排 409「正在排课，稍等一下」 |
| PATCH | `/api/courses/:id/lessons/:lid` | `{ status: 'todo'\|'doing'\|'done'\|'skip' }` → `{ lesson: LessonView }`（「可以跳过」由学生自己点） |
| POST | `/api/courses/:id/lessons/:lid/sessions` | `{ restart?: boolean }`：开课。有进行中的会话就返回它（200）；没有或 `restart` 时新开一个（201，旧的置 `abandoned`）。这节课还没有分段计划时先生成（一次 JSON 调用，约 3 秒；下课预取正在生成同一节的计划时等它、不再调一次）。返回 `SessionPayload`。返回后后台给这节课找 B 站片段（见下「后台预取」） |
| GET | `/api/lessons/sessions/:sid` | `SessionPayload`（刷新页面接着上） |
| POST | `/api/lessons/sessions/:sid/turns` | 一轮，**SSE**，见下 |
| POST | `/api/lessons/sessions/:sid/finish` | 下课：`{ written: FinishWritten, ...SessionPayload }`。已经下课 409。有对话时写回记忆，对已过关的考点调用 onTaught，全部段过关后课置 done，返回后后台预取下一节（见下）。一轮都没上就下课：不调模型、不写记忆、不 onTaught、不预取，只结束会话，课的状态恢复成开课前的（开课时从 todo / skip 改成的 doing 改回去） |

```jsonc
// SyllabusView
{
  "syllabus": {
    "chapters": [{ "title": "第二章 矩阵", "lessons": [LessonView] }],
    "origin": "model", "createdAt", "updatedAt"
  } | null,
  "stale": false,          // 考点变了（修正、重新分析）：界面给「考点有变化，重新排课」，不自动重排
  "ready": true, "notReadyReason"?: "还没分析出考点：先上传往年卷并分析",
  "generating": false,     // 正在排课
  "current": { "id", "no", "title" } | null,   // 该上的课：进行中的第一节，否则第一节 todo（首页「继续上课：第 n 课」）
  "counts": { "lessons", "done", "skip" }
}
// LessonView
{
  "id": "les_…", "no": 6, "title": "矩阵方程AX=B的求解", "kind": "basic" | "exam",
  "pointIds": [], "points": [{ "id", "name", "tier" }],   // 生效视图的考点（被合并掉的不列）
  "prereqs": ["les_…"],      // 前置课 id，只指向前面的课
  "goal": "…", "keywords": ["…"],
  "status": "todo" | "doing" | "done" | "skip",
  "skippable": false,        // 学过一点 / 复习过，且这节课的考点都已进入复习期
  "hasPlan": true            // 分段计划已经生成
}
```

- 课号跨章连续编；课 id 由代码生成。重排（`regenerate`）时按「同名（忽略空白标点）或 pointIds 重合 ≥ 一半（按较大一边算）」沿用旧 id，状态、记忆、片段跟着 id 走；标题或考点变了的课、不在了的课删掉分段计划（下次开课重新生成）。
- 校验（不过带原因重试，最多 2 次）：分层 must/key/low 的考点都至少在一节 exam 课里；考点编号存在；前置只指向前面的课；基础课 ≤ 40%；课数在 ⌈考点数/2⌉ 到 考点数+8 之间；课名不重复。排课只看不考（tier none）以外的考点。

```jsonc
// SessionPayload
{
  "session": {
    "id": "ses_…", "courseId", "lessonId",
    "status": "open" | "finished" | "abandoned",
    "segment": 1, "segmentKey": "s2",   // 段落指针（从 0 开始）
    "end": false,                       // 后端确认最后一段已过关或暂缓，可以下课
    "costYuan": 0.0375,                 // 这节课一共花了多少（各轮 + 分段计划 + 下课写回，估算）
    "startedAt", "finishedAt",
    "gate": { "phase": "waiting", "status": "open", "segmentKey": "s2", "kind": "card", "checkId": "C1" },
    "progress": { "total": 3, "answered": 1, "skipped": 0 }
  },
  "lesson": LessonView,
  "plan": { "version": 1, "lessonId", "segments": [{
    "key": "s2", "title": "化为(A-E)X=B的标准形", "goal": "…",
    "kind": "concept" | "steps" | "memorize", "keywords": ["…"], "pointIds": ["…"],
    "family": string | null   // 母题 id（清单见 GET /api/math/variants，即 math.VARIANT_FAMILIES）；代码判断：只有 steps 段可能有
  }] },
  "recap": {                            // 开场回顾卡片（代码拼，不是模型写的）：只列直接前置课
    "items": [{ "lessonId", "no", "title", "state": "ok" | "problem" | "todo" | "skip", "note"?: "还没上 / 一句原因",
                "clipId"?: "clip_…" }],   // 有问题的课：那节课的首选片段（「回看片段」，GET /api/clips/:id 取详情）；读会话时现算，没有片段不带
    "goal": "本课目标"
  },
  "memories": [{ "ref": "m1", "id", "kind": "lesson_log" | "preference" | "notation" | "misconception" | "note" | "question" | "mastery" | "clip_view", "text", "lessonId"?, "lessonNo"? }],
  // clip_view：看过的片段效果（id 为 clip_view:<观看 id>，text 例「看了 X 讲的『…』后，复测做对 2 次」），只读
  "examples": [{ "segmentKey": "s2", "family": "matrix_equation", "seed": 876210043 }],   // 程序例题（题目可用 GET /api/math/variants/:family?seed= 取）
  "excerpts": [{ "ref": "S1", "source": "2024-2025 卷 · 三、计算题 · 10 分" | "资料里的习题" | "第3章课件.pdf 第 12 页" | "概率论课件.md 「第 6 页 全概率公式」" }],
  // 资料编号 → 出处（老师轮 meta.cites 里的 S1、S2 对应它；界面画「出处」标签）。只带出处不带原文。整份只有一页的文字资料写最近的小节标题
  "turns": [TurnView],
  "finish"?: FinishWritten            // 下课后才有
}
// TurnView（老师轮和学生轮交替；学生的 start 轮 text 是「开始上课」，界面可以不画）
{
  "seq": 3, "role": "student" | "tutor", "action": "start" | "answer" | "ask" | "next" | "rephrase" | "hint" | "check" | "skip" | null,
  "text": "…",                          // 学生：原话（next / rephrase / hint 是「我会了，下一段」「没听懂，换个讲法」「提示一下」）；老师：Markdown + $LaTeX$，不含 META
  "createdAt", "costYuan",
  "check"?: { "checkId": "C1", "correct": false, "normalized": "…", "expected": "", "reason"?: "…", "parts"?: [{ "label", "correct" }], "voided"?: true },   // 学生 check 轮：程序核对结果
  "meta"?: Meta,                        // 老师轮
  "segment"?: 1,                        // 老师轮：这一轮之后的段落指针
  "checkCard"?: CheckCard & { "answered": boolean, "correct"?: boolean },   // 老师轮后面附的检查题卡片
  "remembered"?: { "id": "fact_…", "kind", "text" },   // 「已记下：…　撤销」（撤销 = DELETE /api/courses/:id/memory/:id）
  "openQuestion"?: { "id": "q_…", "text" }
}
// Meta 的公开部分。judge、advance、end 反映后端已核对的结果
{ "refs": ["m2"], "cites": ["S1"], "judge": "correct" | "wrong" | "partial" | null, "advance": false, "end": false,
  "check": false, "options": [], "openQuestion": "…" | null,
  "remember": { "kind": "preference" | "notation" | "misconception" | "note", "text": "…" } | null }
// CheckCard 的公开表示。旧字段 seed 固定为 -1，questionId 与会话内题号相同。
{ "checkId": "C1", "family": "matrix_equation", "label": "矩阵方程", "seed": -1, "stem": "设$A=…$…求矩阵$X$．",
  "segmentKey": "s2", "pointId": "kp_…" | null, "questionId": "C1" }
```

- `refs` 只保留会话里真实存在的 m 编号（`memories` 里的），`cites` 只保留真实的 S 编号（往年题摘要、课件片段，界面可以不画）；界面在这一轮下面画「回扣」标记，m 编号对应右栏「这节课用到的」记忆。
- 例题的种子可以公开查解。检查题的真实种子和错题本内部题号只存在服务端。按题卡上的 `seed: -1` 查换数题会返回 400。新课堂的待答题在 `session.gate`。模型题的题面也保留在老师正文末尾，供原有文字客户端使用。历史会话保留原来的快捷回答。

**每一轮**使用 `POST /api/lessons/sessions/:sid/turns`，请求体为 `{ action, text?, checkId?, answer?, confidence?, seconds? }`。网页每次点击生成一个新的 `Idempotency-Key` 请求头，值为 1 至 80 个英文字母、数字、下划线或连字符。网络重发沿用编号和原请求体。相同编号与内容返回原课堂回执，重复用编号发其他内容返回 409。两个编号可以对同题提交同一答案，计为两次作答。旧客户端未传编号时仍按原题号和内容去重。

网页同时发 `Prefer: return=minimal`，过关确认可由程序直接发出。带提交编号或此偏好的客户端进入识记段时先收到讲解，`gate.phase` 为 `teaching`。学生点「我会了」发送 `next`，收到单独的检查题。旧客户端仍能读取合并回合的题面。

| 动作 | 课堂 v2 的处理 |
|---|---|
| `start` | 新会话的开场，讲当前点。识记先讲再问。恢复已有会话直接读进度。 |
| `check` | 程序题传当前 `checkId` 和 `answer`。填写方式与练习页一致，`confidence`、`seconds` 可选。 |
| `answer` | 模型题传 `text` 和当前 `checkId`，后端按出题时保存的固定答案核对。旧客户端仍可省题号；跨题重发可能返回 409，读回当前题后带题号再交。 |
| `hint`、`rephrase` | 请求提示，或拆当前题。发「没听懂」或「没懂」也进入拆步。 |
| `ask` | 正常提问传 `text`。传 `{ action: "ask", checkId, text: "这题有问题" }` 作废当前题并换题。回执带 `student.voidedCheckId`，原作答的 `check.voided` 置真。 |
| `next` | 听完讲解点「我会了」时出检查题。已有待答题时回显原题。已过关或暂缓时进入下一段。 |
| `skip` | 学生明确暂缓。发「下一段」或「先往下」文字也可明确暂缓当前待答段。该段保留「没过关」，考点进入次日复测。 |

会话和成功回合都返回 `session.gate`。自动客户端按成功回执的 `done.session.gate.checkId` 绑定下一次操作，刷新时取同一会话的当前题号。只有明确暂缓才增加 `progress.skipped`。`gate.phase` 是段的真实状态，依次可能为 `teaching / waiting / remedy / passed / deferred`。旧字段 `status` 对应 `none / open / open / answered / skipped`。待答时还提供 `kind`、`stem`、`checkId`、`hints`、`wrong`、`streak`、`required`、`retry`、`stubborn`。单步题增加 `step: { index, total }`，从 1 起。模型题的标准答案和后续小题留在服务端。

「先往下」在生成下一段前单独保存暂缓和复测安排。如果下一段生成失败，取会话即可看到 `deferred`，原段落指针暂留，重试只准备下一段。下课小结三次校验均未通过时，服务端用本次通过的段标题和目标写回，正常返回下课结果。计算题的私有 `calculation` 只供受限算式核对器使用。

`session.progress` 延续 `{ total, answered, skipped }`，`answered` 只数已过关段。有补救或暂缓时增添 `unpassed: [{ key, title }]`。`session.resumed` 保留以前的完成数和待补段数。拆步全部答对后换数字回整题。全段都过关时课程记为 `done`，提前下课保留 `doing`。同名段跨会话合并时仍核对标题、目标和考点。

**回合事件**沿用 SSE。校验参数、登录、模型配置和会话占用发生在开流之前。事件含义如下。

| 事件 | 内容 |
|---|---|
| `student` | 学生本次提交。新提交先显示原话，确认后的核对结果从 `done.student.check` 取。 |
| `delta` | 纯讲解可先发完整的正文句子。出题和判分回合须整轮校验并提交，已核算的图一次送完整，历史及下课材料只留图注。私有尾行和未来小题留在服务端。 |
| `check` | 新程序题卡，含会话内题号、母题和公开题面。单步可带 `step` 和 `inputKind`。 |
| `done` | `{ turn, student, session: { segment, segmentKey, end, costYuan, gate, progress }, metaOk, firstTokenMs, cached }`。带提交编号的重发返回原轮号和当时的进度，客户端按 `seq` 去重，避免旧回执覆盖后续回合。 |
| `error` | 参数有效但模型超时、尾行不合法或缺少固定答案时，该轮没有提交，可原样重试。 |

核对统一写入练习使用的作答表和掌握度。程序整题用 `grader: "cas"`，固定答案题用 `"exact"`。未传信心沿用 `maybe` 和 `confidenceDefault`。逐问核对结果在 `check.parts`，同题提示、显式求助和拆步会影响独立作答的判断。下课总结照旧按已过关的段过滤，已作废的作答从总结材料剔除。

```jsonc
// FinishWritten（下课时写进记忆的内容，界面显示「记下了：…」，每条能改能删）
{
  "log": { "id": "log_…", "summary": ["$AX=B+kX$ 先移项成 $(A-kE)X=B$", "…"], "performance": "…" } | null,   // summary 可能是空数组（一段检查都没答）
  "facts": [{ "id": "fact_…", "kind", "text" }],   // 新的偏好 / 记号 / 易错点 / 笔记
  "questions": [{ "id": "q_…", "text" }],         // 新的没讲透的问题
  "answered": [{ "id": "q_…", "text" }],          // 这节课回答掉的旧问题（状态改成 answered）
  "taughtPointIds": ["kp_…"],                     // 调用了 onTaught 的考点：新会话是这次已过关的段的考点，整节课都过关时是整节课的考点；
                                                  // 旧会话是段落指针走到过的段（走到最后一段或 end 时整节课）；一轮都没上时为空
  "costYuan": 0.006
}
```

- 要点（每条 ≤ 160 字）、表现、记忆、问题按「正文 + 公式源码」算长度，超长时只在公式外面截，截到公式里就整段去掉；库里以前按字数截断的半截公式在读记忆时去掉（`GET /memory`、开课选记忆、下课卡片）。
- `SessionPayload.finish` 按现在的记忆显示：下课后在记忆里改过的显示改后的内容，删掉的不再显示（`log` 删了为 null）。

**模型步骤**（`PROMPT_VERSIONS`）：`syllabus`（排课，JSON）、`lesson_plan`（分段计划，JSON）、`lesson_turn`（每一轮，流式）、`lesson_finish`（下课写回，JSON）、`tutor_turn`（错题本助教，流式）。默认 deepseek-flash、关思考。实测（线代，估算按峰时价）：排课约 ¥0.016，分段计划约 ¥0.003/节，每轮约 ¥0.002，下课约 ¥0.006，一节 9–12 轮的课约 ¥0.023–0.038；首字延迟中位数约 0.6 秒。

**提示词怎么拼**（为了吃服务端前缀缓存）：system 是老师人设和格式规则（所有课一样）；第一条用户消息 = 课程与本课计划 → 选中的记忆（m 编号）→ 程序算好的例题（steps 段有母题时，seed 由「课程 + 课 + 第几次开课 + 段」决定）→ 往年题摘要和课件片段（S 编号，放在 `<资料>` 里和指令隔开；认得出的往年题附程序按题干算的结果）→ 开场动作；之后是历史（学生轮用当时发出的原文，老师轮带当时的 META 行）和这一轮的动作（带段落指针）。历史超过约 24k 字时保留开场两轮和最近若干轮。

**后台预取**（`src/lessons/prefetch.ts`，`CLIP_PREFETCH=0` 关掉）：不阻塞接口，失败不影响上课（B 站出错只记在片段状态里）。
- 开课（新开或接着上）：`queueClipSearch` 给这节课按分段计划找片段；找完再给开场回顾里「有问题」的前置课找（以前没找过或失败了的），找到后读会话时 `recap.items[].clipId` 就有了。找过且计划没变的不会重找。
- 下课：找下一节该上的课（这节之后第一节 todo / doing，没有就从头找），还没有分段计划就生成一次（约 ¥0.003，记 `llm_calls`），再给它找片段。没配 Key、超预算、模型出错时不生成也不找。下一节的计划是预取生成的，开课时 `session.costYuan` 里不含这笔。

**给整合用的函数**（`src/lessons/`）：`syllabusView(ctx, course)`、`generateSyllabus(ctx, course, { regenerate })`（`syllabus.ts`）；`openSession(ctx, courseId, lessonId, { restart })`、`ensurePlan(ctx, lc, lesson)`、`sessionPayload(ctx, sid)`、`prepareTurn` + `runTurn`、`finishSession(ctx, sid)`（`session.ts`）；`pickMemories(ctx, lc, { lesson?, pointIds, keywords })`、`memoryCandidates`、`clipEffectMemories`、`recapProblem`、`withRecapClips`、`loadLessonCtx`（`common.ts`）；`queueLessonClips`、`queueSessionClips`、`backgroundIdle`（`prefetch.ts`）、`prefetchNextLesson`、`nextLesson`（`session.ts`）。分段计划存在 `lesson_plans.json`（`LessonPlan`，见上），B 站片段按它的 `segments[].key / title / keywords` 找。

### 课堂记忆

全部只在本机，不进课程包。三张表（`lesson_log`、`memory_fact`、`open_question`）加上由作答现算的「做题情况」和由观看记录 + 作答现算的「看过的片段效果」（都只读）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/memory` | 分组，见下 |
| POST | `/api/courses/:id/memory` | 学生自己加一条：`{ kind: 'preference'\|'notation'\|'misconception'\|'note', text, lessonId?, pointIds? }` → 201 `{ fact }` |
| PATCH | `/api/courses/:id/memory/:mid` | 按 id 前缀改：`log_…` 收 `{ summary?: string[], performance? }` → `{ lessonLog }`；`fact_…` 收 `{ kind?, text? }` → `{ fact }`；`q_…` 收 `{ text?, status?: 'open'\|'answered', answer? }` → `{ question }`。`mastery:…`、`clip_view:…` 400（现算的，不能改）；不存在 404 |
| DELETE | `/api/courses/:id/memory/:mid` | 删一条 → `{ ok: true }`（「已记下：…　撤销」也用它）。`mastery:…`、`clip_view:…` 400 |
| DELETE | `/api/courses/:id/memory` | 清空这门课的记忆 → `{ ok, deleted: { lessonLogs, facts, questions } }`（不动作答和掌握度） |

```jsonc
{
  "lessonLogs": [{ "id": "log_…", "lessonId", "lessonNo"?, "lessonTitle"?, "sessionId", "summary": ["…"], "performance", "createdAt", "updatedAt" }],
  "facts": [{ "id": "fact_…", "kind": "preference" | "notation" | "misconception" | "note", "text",
              "source": "lesson:<sessionId>" | "tutor:<threadId>" | "student", "sourceKind": "lesson" | "tutor" | "student",
              "lessonId", "lessonNo"?, "lessonTitle"?, "pointIds", "createdAt", "updatedAt" }],
  "questions": [{ "id": "q_…", "text", "status": "open" | "answered", "answer", "lessonId", "lessonNo"?, "pointIds", "createdAt", "answeredAt" }],
  "mastery": [{ "id": "mastery:<pointId>", "pointId", "pointName", "total", "wrong", "lastAt", "lastCorrect", "phase", "text" }],   // 做错过的考点，新的在前
  "clipViews": [{ "id": "clip_view:<观看 id>", "clipId", "lessonId", "lessonNo"?, "lessonTitle"?, "segmentKey", "upName", "pointIds",
                  "correct", "wrong", "at", "text": "看了 X 讲的『…』后，复测做对 2 次" }]   // 看过的片段效果：新的在前，同一片段只留最近一次观看，还没复测的不列
}
```

**开课时怎么取**（`tutor.selectMemories`）：候选 = 前置课（往前两层）和最近两节课的课堂记录、相关考点的做题情况、全部偏好和记号、关键词或考点相关的易错点和笔记、相关的没讲透的问题、看过的片段效果（片段讲的考点是这节课或前置课的考点，或者是在这节课、前置课里看的；同 `clipViews`）；按前置关系、最近程度、关键词重合打分，取前 8 条、合计不超过约 1200 字，编成 m1…mN 存进会话（这节课里不再变）。

### 错题本助教

挂在一道错题上，一道题一个对话（换题再回来接着聊）。上下文：题干、作答记录（我的答案、错因）、所属考点和对应的课、按这个考点取的记忆（同课堂的取法）、课件片段。**换数题和认得出的往年题**由程序算出答案和中间结果，讲解以它为准（换数题包括全部 16 个母题；往年题从题干自动推算答案目前只认矩阵方程、极大无关组、代数余子式三类的写法）；其余往年题没有标准答案，「直接讲」给出解答时第一行写「模型解答，可能有错」；课堂题的参考讲解标明来自模型。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/tutor/thread?courseId=&questionId=` | `{ thread: ThreadView \| null, messages: MessageView[] }` |
| POST | `/api/tutor/threads` | `{ courseId, questionId }`：建对话（已有就返回已有的，200；新建 201），`{ thread, messages }`。不需要 Key。题目不存在 404 |
| POST | `/api/tutor/threads/:tid/messages` | **SSE**：`{ mode: 'guide' \| 'explain', text?, quick?: 'where_wrong' \| 'why_step' \| 'explain_point' }`（第一条可以都不带，只按模式开讲）。事件 `student`（`MessageView`）、`delta { text }`、`done { message: MessageView, student: MessageView, thread: { id, costYuan }, metaOk, firstTokenMs, cached }`、`error { error, needKey?, budget? }`；中途失败不落库。对话不存在 404，上一条没回复完 409，没 Key 503 needKey |

```jsonc
// ThreadView
{
  "id": "thr_…", "courseId", "questionId", "pointId", "pointName",
  "question": { "kind": "past" | "variant" | "lesson", "source": "2025-2026 卷 · 三、计算题 · 10 分", "stem", "options"?,
                "answerBy": "program" | "model" },   // model：讲解里的答案来自模型，界面标明
  "lesson": { "id", "no", "title" } | null,         // 这个考点对应的课
  "variants": [{ "family", "label" }],              // 「再来一道同类题」：跳到练习页出换数题（不让模型出题）
  "memories": [{ "ref", "id", "kind", "text" }],
  "costYuan", "createdAt", "updatedAt"
}
// MessageView
{ "seq", "role": "student" | "tutor", "mode": "guide" | "explain", "text",
  "quick"?: "where_wrong", "meta"?: { "refs", "judge", "options", "openQuestion", "remember", … },
  "remembered"?: { "id", "kind", "text" }, "openQuestion"?: { "id", "text" }, "costYuan", "createdAt" }
```

- 学生消息的 `text`：写了字就是原话；只点快捷追问时是「我错在哪」「为什么这一步」「讲讲这个考点」；只选模式时是「引导我想」「直接讲」。
- `remember` 写进记忆（source `tutor:<threadId>`）。**学生这一轮自己没写字**（只点了「直接讲」「我错在哪」等，或练习页自动发的第一句）时不记：这时助教说的错因只是推测（M2 合并后补，验收时「直接讲」把 3×2 看成 3×3、还把编的错因记成了记忆）。
- 上下文（`tutor-turn-v4`）：学生写的矩阵答案（格子的内部写法 `1,1;1,1;1,1`）写成 LaTeX 矩阵并注明「3 行 2 列」；作答记录里学生选的错因以它为准，提示词要求不另编；往年题（程序算不出的）练习页已经写过 AI 解答时，放进 `<资料>` 块当参考（标明模型写的、可能有错）；「来源」过 `sanitizeMaterial`。「直接讲」先用最短的标准解法做完、最后一行「答案：…」，再一两句说错在哪。
- 作答记录变了（例如又复测了一次）、练习页新写了 AI 解答，下一条消息自动重建上下文。

### 考前 24 小时（M3-X）

两个课程接口只读本机数据。按课程当前生效的考点归属、分层和考试形式计算，课程不存在返回 404，无需连接模型。

| 方法 | 路径 | 返回 |
|---|---|---|
| GET | `/api/courses/:id/exam-eve` | `retest: { count, stuck, minutes }`、`sheet: { kind, count, minutes }`、`firstSteps: { count, minutes }`。复测按本课的待复测和顽固错题去重计数，`stuck` 是其中的顽固题数。闭卷或形式未定时 `kind = "sheet"`，开卷及半开卷为 `"onepage"`，学生指定的考试形式优先于卷头。 |
| GET | `/api/courses/:id/first-steps` | `{ points: [{ id, name, example }] }`，每个生效必考点一项。可靠例题含 `source`（`program` 或 `checked`）、`origin`、`stem`、可选的 `options`、`steps` 和 `answer`。第一步是 `steps[0]`。只有过程、没有单列结论时 `answer` 为空。没有可靠解法时保留考点，`example` 为 `null`。 |

预计用时按每道错题 3 分钟、自测单每组 2 分钟、速览每个必考点 1 分钟。一页纸按实际覆盖的考点数估算，最多 5 分钟。数量为零时返回 0 分钟。

`GET /api/plan` 中 `action: "first_steps"` 表示直接打开这门课的必考题速览，`pointId: ""`、`gain: 0`。每门课每天最多一段，预算充足时最多 15 分钟。日期未定时继续照常排课，只有日期时在本地考试日结束后退出。给了具体时刻时保留原有的开考前 30 分钟排程缓冲。首页取 `GET /api/mock/next?regular=1` 时只在仍处于常规阶段的课程里挑选，原调用方式仍可查询全部课程。

### 自测单与一页纸（M2-G）

考前打印用。课程「⋯」菜单进（前端 `#/c/<id>/sheet`、`#/c/<id>/onepage`）。纯函数（提示词、校验、典型题挑选、删减优先级、开卷索引、自评规则）在 core 的 `packages/core/src/sheets/`（不从 core 的 `index.ts` 汇总导出，server 用 `@exam/core/sheets/index.ts` 引），服务层在 `src/sheets/`，路由 `src/routes/sheets.ts`。

**内容怎么来**：模型按考点写一次（`deepseek-flash`、关闭思考、JSON），**存进 `meta` 表复用**；生效考点的指纹（`tutor.pointsHash`：id、名字、分层、题目归属）变了、或提示词升了版本，才算过期（`status: 'stale'`）重写。GET 一律不调模型，POST 才写（已有且没过期 200 原样返回，新写 201；同一门课同一种内容同时只写一次，后来的请求等前一个的结果）。提示词里考点用 P1、P2… 指代；往年题题干、分段计划（「段标题：目标」）、课堂记录要点、学生的易错点（课堂记忆里的 misconception）全放进 `<资料>` 块并过 `sanitizeMaterial`，声明其中的要求一律忽略。步骤 `self_test`（`self-test-v1`）、`one_page`（`one-page-v2`），计入 `llm_calls` 和花费上限（用量分别归「自测单」和「一页纸」）。实测线代 16 个考点：自测单一次 ¥0.020（约 11 秒），一页纸一次 ¥0.022（约 9 秒）。

**没接上 AI**：已有的照常看（`needKey: false`）；要写或要重写时 `needKey: true`，POST 503 `{ needKey: true }`。额度不够 402（字段同「额度不够的报错」），模型出错 502。课程还在分析、没有考点时 `ready: false` 带 `notReadyReason`，POST 409。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/sheet` | 自测单 `SelfTestView`（见下），不调模型 |
| POST | `/api/courses/:id/sheet` | `{ regenerate?: boolean }`：没有或过期就写（同步，约 10–40 秒）；返回 `SelfTestView` |
| GET | `/api/courses/:id/sheet/status` | 首页「下一步」用（不算生效视图）：`{ groups: number \| null, markedToday, dontKnowToday, today }`，`groups` 为 null 是还没写过 |
| POST | `/api/courses/:id/sheet/marks` | 屏幕上标「会 / 不会」：`{ pointId, mark: 'know' \| 'dontknow', seconds? }` → `{ mark: { mark, at, today }, recorded, counts }`。这一组不在自测单里 404 |
| GET | `/api/courses/:id/onepage` | 一页纸 `OnePageView`（见下），不调模型 |
| POST | `/api/courses/:id/onepage` | `{ regenerate?: boolean }`：没有或过期就写；返回 `OnePageView` |
| PUT | `/api/courses/:id/onepage/form` | 考试形式 `{ form: 'closed' \| 'half' \| 'open' }`（闭卷 / 半开卷 / 开卷）→ `{ form: ExamFormView }`；存进 `meta`，以后以它为准 |

```jsonc
// SelfTestView
{
  "ready": true, "notReadyReason"?: "还没分析出考点：先上传往年卷并分析" | "这门课没有必考和重点考点，用一页纸复习" | "课程还在分析，分析完再来",
  "status": "missing" | "stale" | "ready", "generating": false, "needKey": false,
  "sheet": { "createdAt", "groups": [{
    "id": "<pointId>", "pointId", "pointName", "tier": "must" | "key", "avgScore": 10,
    "q": "上三角行列式等于什么？",                 // 模型写的一句提问（Markdown + $LaTeX$）
    "a": "主对角线元素之积\n…",                     // 答案要点，一行一条
    "example": {                                    // 典型题（代码挑，读的时候现算），没有题为 null
      "kind": "variant" | "past", "questionId", "stem", "options"?,
      "source": "2025-2026 卷 · 四、解答题 · 15 分" | "换数字 · 矩阵方程",
      "answer": { "text": "$X=…$", "by": "program" | "model" } | null
    } | null,
    "mark": { "mark": "know" | "dontknow", "at", "today": true } | null   // 最近一次自评；today：今天这一轮标的
  }] } | null,
  "counts": { "groups": 14, "markedToday": 2, "dontKnowToday": 1 },
  "today": "2026-12-02"
}
```

- **分组**：生效考点里分层是必考、重点的每个一组（低频、不考不进），必考在前、同层按每卷分值从高到低（`sheets.sheetTargets`）。过期时 `sheet` 里只留现在还在的考点。
- **典型题和答案来源**：考点名、别名命中母题，或者这个考点考计算大题（`math_steps`）、题干命中母题时，出一道换数题（seed 按课程、考点、母题固定，屏幕和打印版是同一道；答案由程序算，`by: 'program'`）；否则挑一道往年题：有答案的优先、题干不太长的优先，再按出现的卷数、分值、年份（`sheets.pickExample`）。往年题的答案：`math.stemSteps` 认得出的由程序算；其余取「答案和思路」存下的 AI 解答里最后一行「答案：…」/「结论：…」（`sheets.shortAnswer`，`by: 'model'`，界面标「AI 解答，仅供参考」）；都没有就是 `null`（打印版不印，屏幕上可以点「让 AI 写一份答案」，走的是 `POST …/questions/:qid/solution`，写好后这里自动用上）。
- **会 / 不会**：记成一次作答（`questionId: 'sheet:<pointId>'`、`grader: 'self'`、`confidence: 'maybe'`、`confidenceDefault: true`、`seconds` 夹在 5–600），和练习页的自评同一套规则：「会」是答对但没把握（FSRS 记 Hard，弱证据），「不会」是答错（Again，连对清零、当天答错计数，计划会排它复习）。同一天再标：一样的不再记；「会」改「不会」再记一次答错；「不会」改「会」只改显示、不撤回复习信号。第二天算新的一轮（`today: false`，界面显示「上次不会」）。错题本只收有题干的题，`sheet:` 作答不进错题本；考点的「做过 n 次、错 m 次」照算。

```jsonc
// OnePageView
{
  "ready", "notReadyReason"?, "status", "generating", "needKey",
  "form": { "value": "closed" | "half" | "open" | null, "source": "chosen" | "paper" | null, "paperText"?: "闭卷笔试" },
  "onepage": { "createdAt", "total": 46, "sections": [{
    "tier": "must" | "key" | "low", "label": "必考",
    "points": [{ "pointId", "name", "tier", "items": [{ "id": "<pointId>:<n>", "kind": "define" | "formula" | "method" | "pitfall", "text", "rank": 0 }] }]
  }] } | null,
  "index": [{ "pointId", "name", "refs": [{ "sourceId", "name": "第三章课件", "pages": [3, 7] }] }] | null
}
```

- **排版顺序**：必考 → 重点 → 低频（不考的不写），同层按每卷分值从高到低；考点内按 定义 → 公式 → 方法 → 易错。
- **删减名次 `rank`**（0 最重要）：优先级 = 分层权重（必考 1.5 / 重点 1.2 / 低频 1）×（每卷分值 + 1）×（1 + 这个考点做错的比例，含自测单的「不会」）× 模型给的 imp（1–3，3 = 考场上推不出来）（`sheets.itemPriority` / `dropRanks`）。前端按量出来的高度排两栏（正反两面四栏）：先从大到小试字号，最小一档还放不下就从名次最大的删起，提示「内容太多，已按重要程度删掉了 x 条」。
- **考试形式**：学生选过的（`PUT …/form`）优先；否则卷头读到的（`examInfo.inferred.form` 为真时，按「半开卷 / 开卷 / 闭卷」的写法认，`sheets.parseExamForm`）；都没有为 `null`（界面问一次「开卷还是闭卷」）。
- **开卷索引**：只在 `form.value === 'open'` 时给。代码在角色为课件（`slides`）和笔记 / 教材（`notes`）的资料里，按考点名、别名（权重 2）和课程表、分段计划里讲这个考点的关键词（权重 1）逐页找，分数 ≥ 2 才算，每份资料最多 3 页、每个考点最多 2 份资料；分析时记下的 `slideRefs` 直接算。一个考点都找不到就是 `null`（界面不显示这一块）。

**存储**（不加迁移，全在 `meta` 表）：`sheets:selftest:<courseId>`（`{ v, pointsHash, promptVersion, model, costYuan, createdAt, groups }`）、`sheets:onepage:<courseId>`（同上，`items`）、`sheets:marks:<courseId>`（每组最近一次自评 `{ [pointId]: { mark, at, day } }`）、`sheets:form:<courseId>`。删除课程的路由没改（不在这条线的范围里）：启动时（挂路由时，`pruneOrphanSheets`）把已经没有课程的 `sheets:*` 键删掉；`sheets/store.ts` 的 `deleteCourseSheets` 可以在合并后接进删课的事务里。课程包不带自测单和一页纸（换了数据目录会按需重写）。

### 考后回忆与转补考（M2-H）

代码在 `src/afterexam/`（服务层、表、拍照、课程包）和 `src/routes/afterexam.ts`，纯函数在 core 的 `afterexam/`（`@exam/core/afterexam/index.ts`，没有进 core 的 `index.ts`）。

**回忆的是哪一场考试**：转了补考、补考还没考完时，是原来的期末（补考前还能回去改期末的回忆）；其余是课程上现在的考试日期（转过补考就是补考）。没定日期的课 `examAt` 为 `null`（从课程「⋯」→「考后回忆」进来）。一场考试一份回忆（`origin: 'local'`），课程包带来的往届回忆 `origin: 'pack'`、只有公开层的字段。

**「考完了？」什么时候出现**（`due`，core `afterexam.recallDue`）：课程定了考试日期、考完了（只写日期按当天 09:00 开考，时长取卷头的众数，读不出按 2 小时）、考完 60 天以内、这场考试的回忆还不是「记好了」或「以后再说」、课程有考点；补考日期是先估的（学生没定）时不出现。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/afterexam` | 每门课的摘要 `{ courses: [{ courseId, due, recall: { status } \| null, makeup: { examAt, known, finalExamAt } \| null }] }`（首页、课程页头、提示条用）。`makeup.known = false`：补考日期还不知道，课程上的日期是先按 4 周后排的 |
| GET | `/api/courses/:id/afterexam` | 回忆页全貌 `AfterExamView`（见下） |
| PUT | `/api/courses/:id/afterexam/recall` | 记回忆（自动保存，没有就建）：`{ marks?: { [pointId]: 'hit' \| 'miss' \| 'unsure' \| null }, notes?: string(≤3000), score?: number \| null, status?: 'draft' \| 'done' \| 'skipped' }`。`marks` 只传改了的，`null` 清掉；不存在的考点 id（页面过期、刚被合并）和回忆时新加的考点忽略。估分超过卷面总分 400。返回 `AfterExamView` |
| POST | `/api/courses/:id/afterexam/recall/match` | 补充的文字对到考点上：`{ notes }` → `AfterExamView & { costYuan }`。调一次文字模型（步骤 `recall_match`，`recall-match-v1`，关思考），对上的考点学生没点过的记成「考了」（`fromText`），对不上的列成新考点（`items[].status = 'new'`）。再对一次时上一次文字带来的「考了」先去掉，学生点过「不用」的按名字保留。空文字不调模型、清掉条目。没接上模型 503 `needKey`，额度不够 402 `budget`，模型出错 502 |
| POST | `/api/courses/:id/afterexam/recall/items/:i` | 对不上的第 i 条：`{ do: 'add', name? }` 加进考点 / `{ do: 'ignore' }` 不用 / `{ do: 'restore' }` 恢复。加进考点：名字（或别名）和已有考点一样就算对上（`matched`，记成考了）；否则新建考点（基础层 `origin: 'student'`，没有往年题）并记一条修正 `set_tier → key`，条目变成 `added`。已经处理过 409，条目不存在 404 |
| POST | `/api/courses/:id/afterexam/photo/quote` | 拍一张记下的题，先报价：multipart `image`（浏览器 `photoToJpeg` 处理过的 JPEG，长边 ≤ 2048、≤ 2 MB，同 M1-D 页面图）→ `{ quote, expectedYuan, cached, spentYuan, budgetYuan }`。按当前看图模型的单价、和识别同一套缓存键（识别过的 `cached: true`、0 元）。照片不存 |
| POST | `/api/courses/:id/afterexam/photo/read` | 按报价识别：multipart `image` + `quote` → `{ text, costYuan, cached }`（core `vision.recognizePage`，第一遍提示词，记在 `llm_calls` 的 `vision_page`）。照片或模型设置和报价时不一样 409，没接上模型 400 `needKey`，看图模型没设 400 `needVision`，额度不够 400 `budget`（同照片识别）。识别出的文字回给页面，学生看过再「对到考点上」 |
| POST | `/api/courses/:id/afterexam/makeup` | 转成补考复习，或改补考日期：`{ examAt: 'YYYY-MM-DD' \| null }`（`null` = 还不知道，先按 28 天后排；已经是先估的日期时不再往后挪）。课程上的考试日期改成补考日期、只求及格打开、掌握度按新日期同步；考点、掌握度、错题、记忆都不动。日期早于今天 400。返回 `AfterExamView` |
| DELETE | `/api/courses/:id/afterexam/makeup` | 不转了：考试日期和只求及格恢复成转之前的，回忆留着。没转过 404 |

```jsonc
// AfterExamView
{
  "target": { "examAt": "2026-12-20" | null, "kind": "final" | "makeup", "over": true, "term": "2026–2027 学年第一学期", "title": "2026–2027 学年第一学期期末 · 考后回忆" },
  "due": true, "totalScore": 100, "passLine": 60,                      // 及格线 = 卷面总分 × 0.6（同计划）
  "points": [{ "id", "name", "tier" }],                                 // 生效考点，必考、重点在前（同考点页的顺序）
  "recall": {                                                           // 这场考试的回忆；还没记为 null
    "id", "kind", "examAt", "term", "title", "status": "draft" | "done" | "skipped",
    "marks": { "<pointId>": "hit" | "miss" | "unsure" }, "fromText": ["<pointId>"],
    "notes": "学生补充的原话（只在本机）", "score": 48 | null,
    "items": [{ "text", "pointId": "…" | null, "name"?, "status": "matched" | "new" | "added" | "ignored" }],
    "added": ["<回忆时新加的考点 id>"],                                  // 不在考点列表里标、不算「预测的」
    "rate": { "must": { "predicted": 12, "hit": 10, "miss": 1, "unsure": 1 }, "key": {…}, "low": {…}, "none": {…}, "extra": 3, "marked": 20 },
    "rateText": "预测的必考 12 个，考了 10 个；重点 8 个，考了 5 个；有 3 道题不在考点里",
    "updatedAt"
  } | null,
  "history": [{ "id", "origin": "local" | "pack", "kind", "term", "month", "title", "status", "rate", "rateText" }],  // 别的「记好了」的回忆，新的在前
  "makeup": { "examAt", "known", "finalExamAt", "assumedDays": 28, "since" } | null
}
```

- **命中率**按回忆时存下的每层考点数（`predicted`）和标记时的分层算，以后考点改了也不变；「记不清」不算考了也不算没考；「不在考点里」是补充文字里对不上已有考点的条数（含后来加进考点的）。
- **计划**（`GET /api/plan`、`/plan/outlook`，`routes/learn.ts` 里一行挂载 `planBoost`）：转了补考的课，期末回忆里「考了」的考点（含回忆时新加的）排序 × 1.5；课程包里往届的回忆每份「考了」+0.15、封顶 1.3。只影响先排谁（`learner.planDay` 的 `PlanCourse.boost`），不改分值、预计分和放弃清单的「少几分」。零基础按整节课取舍时，考点排序加权也进入前置组合的收益。
- **课程包**：多一个可选文件 `recalls.jsonl`（见「课程包」）。

### 模拟冲刺（M2-E）

出一套模拟卷、全屏限时做、交卷判分、复盘。代码在 `src/mock/`（组卷落库、考场、判分）、`src/qgen/`（AI 出题、配答案、按要点判分）、`src/routes/mock.ts`；纯函数（卷子结构、组卷、判分、程序核对、计时、成绩单）在 core 的 `mock` 命名空间。

一套卷的状态：`draft`（出好了、还没开考，带报价）→ `doing` / `paused`（考场）→ `submitted`（成绩单）。每门课同时只有一份草稿、一套没交的。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/mocks` | `MockHistory`：做到一半的 `active`、草稿 `draft`、交过的 `mocks`（新的在前）、三种时长的卷子样子 `lengths`、`analyzed`、`fromPaper`。读之前先结算计时（见下） |
| POST | `/api/courses/:id/mocks` | `{ length: 'full' \| 'half' \| 'quick' }` 组一套新卷（草稿），201 `MockPayload`。旧草稿删掉；有做到一半的 409 `{ activeId }`；没有考点 400。不调模型 |
| GET | `/api/mocks/:mid` | `MockPayload`（按状态三种样子，见下） |
| POST | `/api/mocks/:mid/prepare` | **SSE**：开考前让 AI 出题（先复用以前出过的）。事件 `delta { done, total, label }`、`done MockPayload`、`error { error, needKey?, budget? }`。不是草稿 409；要出题却没接 AI 503 needKey |
| POST | `/api/mocks/:mid/start` | 开考，`MockPayload`（考场）。还有没出好的题 409。没有答案的往年题这时在后台配答案（判分时才用） |
| PUT | `/api/mocks/:mid/answers` | `{ answers?: { [ord]: MockAnswer \| null }, flags?: { [ord]: boolean } }` 自动保存（也是心跳），回 `{ status, clock }`。交了卷 409 `{ submitted: true }`（时间到自动交的写「时间到了，已经自动交卷」） |
| POST | `/api/mocks/:mid/pause` · `/resume` | 暂停、继续，`MockPayload` |
| POST | `/api/mocks/:mid/submit` | `{ answers?, flags?, selfGrade?, timeUp? }` 交卷（带上最后没存的作答）。`selfGrade`：大题自己打分不用 AI；`timeUp: true` 时以服务器时钟为准。运行中剩余 10 秒以内按超时交卷，超过 10 秒或暂停中返回 409 `{ error, status, clock }` 并保留原作答。已经交卷时返回原成绩单。程序核对、直接比对的当场定分 |
| POST | `/api/mocks/:mid/grade` | 判还没判的：先等后台配完答案，选择填空照常定分；大题让 AI 按要点判。`MockPayload` + `graded { failed, error? }`。没接 AI 503 needKey |
| PATCH | `/api/mocks/:mid/items/:ord` | `{ score }` 自评（含 `pending_ai` 且当前未在判分）、确认或改 AI 的分。程序判、直接比对的 400；没答的 400；AI 正在判 409 |
| POST | `/api/mocks/:mid/confirm` | 确认全部 AI 判的分 |
| DELETE | `/api/mocks/:mid` | 放弃没交卷的（草稿、做到一半的）；交过卷的 409 |
| GET | `/api/mock/next` | 首页「下一步」：`{ next: { kind: 'resume', courseId, courseName, mockId, length, remainingSec } \| { kind: 'new', courseId, courseName, daysLeft } \| null }`。有做到一半的接着做；离考试 7 天以内、分析过、两天内没交过卷的做一套（考试最近的课优先） |

```jsonc
// MockPayload（mock 是 MockHead：id, courseId, courseName, length, status, minutes, totalScore, questions,
//   sections: [{ title, response, count, total }], from: { year, code } | null, createdAt, startedAt, submittedAt,
//   submitReason: 'manual' | 'timeout' | null, selfGrade）
{ "mock": { "status": "draft", … },
  "draft": { "ready": true,                       // 不用 AI 出题就能开考
             "preparing": { "done", "total", "label" } | null,
             "quote": { "generate": 0, "keys": 13, "grade": 3, "yuan": 0.16, "needsModel": true },   // AI 新出几道、给几道往年题配答案、交卷后判几道大题、估价（偏高）
             "aiReady": true, "points": ["考到的考点名", …] } }
{ "mock": { "status": "doing" | "paused", … },
  "clock": { "limitSec", "usedSec", "remainingSec", "running", "pauses": { "count", "sec", "awayCount", "awaySec" }, "serverNow" },
  "items": [ExamItem] }                             // 暂停时 stem 为空串、不带 options（卷面收起）
{ "mock": { "status": "submitted", … }, "clock": { … }, "report": MockReport, "items": [ReviewItem] }

// ExamItem（考场里不带答案和判法）
{ "ord", "section", "no", "score", "kind": "choice" | "blank" | "calc" | "text", "response", "stem", "options"?,
  "input": { "type": "choice", "count", "multi" } | { "type": "line" | "lines", "placeholder", "rule" }
         | { "type": "matrix", "rows", "cols", "prefix"? } | { "type": "essay" },   // essay 可以「在纸上做」
  "ai": false,                                      // AI 出、没经程序核对的题（卷面上写「AI 出题」）
  "answer": MockAnswer | null, "flagged": false }
// MockAnswer
{ "choice"?: ["A"], "text"?: "…", "cells"?: [["1","2"],["3","4"]], "paper"?: true }
// ReviewItem = ExamItem + 
{ "pointId", "pointName", "source": "variant" | "past" | "exercise" | "ai", "questionId",   // 往年题原 id、variant:<family>:<seed>、gen:<哈希>
  "origin": "2025–2026 1-B 往年卷" | "资料里的习题" | null, "verified", "family"?, "seed"?,
  "grade": { "status": "final" | "pending_ai" | "pending_self" | "ai", "score", "max", "correct", "answered",
             "by": "program" | "match" | "ai" | "self" | "none", "changed"?, "reason"?, "normalized"?,
             "points"?: [{ "text", "max", "got", "evidence": "学生原文" | null, "note"? }], "comment"?, "aiScore"? },
  "key": { "gradeBy": "program" | "match" | "rubric", "keyFrom": "program" | "ai" | "teacher", "reference", "spec"?, "choice"?, "blank"?, "rubric"? },
  "brief": "一两句思路" | null }
// MockReport
{ "score", "total", "passLine": 60 | null,          // 有往年卷时按这套卷的总分 × 0.6
  "questions", "answered", "pending": { "ai", "self", "unconfirmed" },
  "sections": [{ "title", "score", "total", "count" }], "points": [{ "pointId", "name", "tier", "score", "total", "count" }],
  "usedSec", "limitSec", "pauses": { "count", "sec", "awayCount", "awaySec" },
  "weakest": [{ "pointId", "name", "lost", "total", "live", "lesson": { "id", "no", "title" } | null }],   // 最该补的 3 个
  "examTotal", "previous": { "id", "score", "total", "submittedAt", "length" } | null, "delta": 8 | null, "aiGrading": false }
```

**出卷**（core `mock.blueprintFor` / `mock.assembleMock`）：
- 结构照最近一套往年卷（大题、题型、题数、分值；时长读卷头，读不出 120 分钟）；没有往年卷时按考点题型给「选择 / 填空 / 计算或简答 / 综合」，100 分、120 分钟。半套每个大题取一半、60 分钟；快速小测取小题的 4 成和一道中等题、20 分钟。
- 挑考点：分层权重 × 薄弱程度（考试时还记得的概率）× 题型 × 分值相近（15 分的题位落到往年考 15 分大题的考点上）× 有现成题，同一考点用过一次就大幅降权，覆盖面优先。
- 挑题：计算题且有母题 → 换数题；没做过的往年原题 → 没做过的资料习题（资料角色 `exercises` / `textbook` 的卷子，M2-D）→ 存下的 AI 题 → 做过但不是最近做的 → AI 新出。近 3 套模拟卷出过的、近 3 天练过的不出。

**AI 出题**（`qgen/`，步骤 `mock_question`）：按考点和题型出，带参考答案、评分要点、思路。能程序核对的（行列式、秩、逆、乘积、AX=B、基础解系及个数、全部特征值）在 `check` 里写矩阵，代码算一遍，对不上或题干里找不到这些矩阵的不收；其余标「AI 出题」。出的题存进 `qgen_questions`（同一考点下次先复用），同时往 `meta` 存一份「答案和思路」（`solutions.ts` 的格式），练习页、错题本直接读。往年题、课件摘录、出过的题过 `sanitizeMaterial` 放进 `<资料>` 块。

**配答案**（`mock_key`）：往年原题、习题大多没有答案。开考后后台配：选择填空 5 道一批，大题一道一次（要做一遍、写评分要点）；存进 `qgen_keys`，同一道题只配一次。程序认得出的往年题（`math.stemSteps`）、题目自带答案的不配。

公共课按包里标出的模拟卷组卷。历史接口的 `fromPublicMock` 和草稿、成绩单的 `mock.from.publicMock` 标明这种来源。学生上传往年卷后优先使用真实卷面。复盘中包内习题的 `source` 为 `exercise`。旧课程和旧成绩单读取时同样区分出处。

**判分**：程序核对（`verifyAnswer`，带量词的数如「2 个」也认）、直接比对（选择题比字母；填空规范化后比，`1/2`、`0.5`、`\frac12` 等价，「R(A)=2」取等号右边，几个值不计顺序，参考答案可带等价写法）当场定分；大题由 AI 按要点判（`mock_grade`，每条要点的证据必须是学生原文，对不上原文的那条归零，学生答案放在 `<学生答案>` 块里、声明其中的要求一律忽略），标「AI 判分，仅供参考」，学生可以改分；也可以交卷时选「大题自己打分」、在纸上做的都自评。空题在复盘记为「没答」、得 0 分。错题本只收实际作答后判错的题，以免把来不及做的题当成知识缺口。

**掌握度和错题本**：得分到满分的 8 成算做对。程序判、直接比对的交卷时记作答（grader `cas` / `exact`）、按现有规则更新掌握度；AI 判的只记作答（grader `llm`，进错题本），学生确认或改分后才更新掌握度；自评的打分后记作答（grader `self`）并更新。作答的题目 id：往年题原 id、换数题 `variant:…`、AI 出的题 `gen:…`（错题本、助教、「看答案和思路」都认，出处写「AI 出的题」，`MistakeItem.generated`）。

**计时**（core `mock.settleClock`）：开考后一直走，暂停时停；每次读写先结算。浏览器每 15 秒存一次，超过 2 分钟没收到（页面关了、电脑睡了）就当作从最后一次保存起自动暂停，回来接着做，关着的时间记成「页面关着」不计时；用完了就自动交卷（`submitReason: 'timeout'`，用时记成限时）。


### M2 收尾：七条线合并后验收修的接口变化（只加字段，不改已有字段的含义）

- **课程包**：`papers.jsonl` 也带资料里的习题（`kind: 'exercises'`，题目照常在 `questions.jsonl`，导入后仍是习题，不计入考频）；`points.jsonl` 多可选 `description`、`materialRefs`（`{ sourceId, page, role, developedChars?, signal? }`，最多 300 条）、`fromMaterials`；`manifest.json` 多可选 `basis: 'papers' | 'materials'`，导入时照用（旧包按有没有往年卷判断）。`sources.jsonl` 和拍照上传的 `role` 认全部六种类型（含 `exercises`、`textbook`）。`counts.papers` 只数往年卷，多可选 `exercises`（习题道数）。
- **会话全貌**（`SessionPayload`，含示例课回放）多 `excerpts: [{ ref, source }]`：老师轮 `meta.cites` 里 S 编号的出处。资料习题的出处写「资料里的习题」（不带「往年卷」「0 分」）；课件、教材写文件名加页码，整份只有一页的文字资料写最近的小节标题。课件片段也从教材（`textbook`）里找。
- **答案和思路**：题目自带答案的（课程包、示例课里人工写好或程序核过的）直接给 `solution: { by: 'answer', source, answer, steps: [], text }`，`canGenerate: false`，不调模型。自测单典型题的 `answer.by` 同样可能是 `'answer'`。示例课程包的 48 道往年题都带答案（`scripts/sample-answers.ts`），没接 AI 也能看答案、做模拟卷。
- **模拟冲刺**：
  - 等 AI 判分（`pending_ai`）的题，AI 没在判时（`report.aiGrading` 为 false，例如删了 Key、额度用完、出错）可以 `PATCH /mocks/:mid/items/:ord` 自己打分，按自评记（`by: 'self'`）；正在判时仍 409。
  - 程序判分读不懂写法的（不是数值不对）、填空参考答案是集合式而写法程序比不了的：交卷后是 `pending_self`（带 `reason`），学生对照参考答案打分，不再直接记 0 分。填空的参考答案是矩阵时按数值比（`[[1,6],[0,1]]`、分行、LaTeX 都认）；集合式 Ā、A^c、\overline{A}、∩ 和连写都认成同一种写法。程序核对的文字答案多认 EX / DX、「特征值 …，对应特征向量 …」、「有无穷多解 通解 x = …」「k1,k2 为任意常数」这些写法。
  - 输入方式：答案是一段文字的母题给例子和规则（方程组通解、特征对、分布列是多行 `lines`）；答案是矩阵的填空给矩阵格子（答案已知按答案大小，还没配答案的按题干「A^3 =」「A^{-1} =」推）；集合式填空给补集写法提示。开考后输入方式不再变。
  - 没有往年卷、考点能换数出题时，常见结构里有计算题；填空题位在没有现成题时优先用答案是一个数或一个概率的换数题（不花钱）。
  - 时间到时浏览器晚到 10 秒以内的作答（随交卷带来的、最后一次自动保存）先存再判分。
- **计划**：没有能练的题（没有往年题、习题，也不能换数）的考点只排一次上课（`teach`），不排练习和复习。有自己的课时，示例课不排进跨课程的计划（`courseId` 指定示例课时照排），`GET /api/mock/next` 也先看自己的课。还考、但分值算出来是 0 的考点（回忆时新加的、学生自己加的）排程权重按同层考点的中位数兜底。「记得牢」要连对至少 2 次（或已进复习轮）。
- **分析**：划重点按老师写的层级给信号（`MaterialRef.signal`：必考、大题 → `must`；重点、选择填空 → `emphasis`；了解、不单独出题 → `low`，按资料分层时排到「了解」；不考 → `exclude`）；只有对上原文才给 `must` / `exclude`，模型引用的「不考」对不上原文时不给信号。按往年卷分析时，后传的划重点条目交给模型和卷子里的考点按意思对；对不上的写进 `stats` 步骤结果 `outlineUnmatched: [{ name, signal }]`，不新建考点。只是新加了划重点时，卷子归并给的必考 / 不考标记不清掉。
- **课程**：`GET /api/courses`、`GET /api/courses/:id` 的课程多 `makeup: { examAt, known, finalExamAt } | null`（转了补考时侧栏、计划页、首页写「补考」）。
- **提示文字**：没有考点时的说法改成「先在资料页点『开始分析』」，不再提往年卷。

### 拍照作答判分（M2-L）

纸上做大题，拍 1–3 张照片，AI 看图按步骤给分。代码在 `src/photo-grade/`（`service.ts` 流程、`target.ts` 判的是哪道题、`rubric.ts` 评分要点、`mock.ts` 模拟冲刺、`store.ts` 表、`migration.ts` 第 9 条迁移）和 `src/routes/photo-grade.ts`；提示词、校验、程序列要点、整理结果、报价估算是 core 的纯函数 `photo-grade/`（`@exam/core/photo-grade/index.ts`，没有进 core 的 `index.ts`）。

**哪里能拍照交**：练习页的往年大题、换数题（`variant:…`），错题本复测（含 AI 出的题 `gen:…`），模拟冲刺的简答、计算、证明、论述题（考场里是大文本框的那种，`input.type = 'essay'`）。选择题、判断题、课堂题（`lesson:…`）400。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/courses/:id/photo-grades?questionId=` | 一道题的拍照判分（练习页、错题本的，新的在前、最多 5 份）→ `{ grades: PhotoGradeView[] }` |
| GET | `/api/courses/:id/photo-grades?mockId=&ord=` | 一套模拟卷里的（`ord` 可省）。卷子不是这门课的 404 |
| POST | `/api/courses/:id/photo-grades` | 选好照片：multipart，`image` 1–3 张（浏览器 `photoToJpeg` 处理过的 JPEG，长边 ≤ 2048、每张 ≤ 2 MB，同 M1-D 页面图）+ `questionId`（可带 `pointId`、`seconds` 用时）或 `mockId` + `ord`。照片存在本机（草稿），201 `{ grade }`（带报价）。看图模型没设 400 `needVision`（照片不存）；换数题不带考点 400；题目不存在 404。模拟卷：还没开考 409；分已经定了 409；考场里附照片时这道题记成「在纸上做」；同一道题再选就换掉原来的 |
| GET | `/api/courses/:id/photo-grades/:gid` | `{ grade }` |
| GET | `/api/courses/:id/photo-grades/:gid/images/:n` | 第 n 张照片（`image/jpeg`，`no-store`）；删了 404 |
| POST | `/api/courses/:id/photo-grades/:gid/grade` | 按报价判：`{ quote }` → `{ grade, mock? }`（模拟卷里的题带上整套卷 `MockPayload`）。报价对不上（照片或模型设置变了）409；没接上模型 503 `needKey`；看图模型没设 400 `needVision`；额度不够 402 `budget`（先查，不调模型）；照片删了 409；照片里没认出字 400；模拟卷没交卷、AI 正在判这一套、分已经定了 409；同一份同时只判一次（409） |
| POST | `/api/courses/:id/photo-grades/:gid/regrade` | 识别错了改完字再判：`{ text }`（≤ 6000 字）→ `{ grade, mock? }`。不再识别照片，要点照旧。还没判 409；分确认过了 409 |
| POST | `/api/courses/:id/photo-grades/:gid/confirm` | 确认 AI 的分或改分：`{ score }`（0 到满分，按半分取整）→ `{ grade, result?, mock? }`。练习页、错题本第一次确认时 `result` 同 `POST /attempts` 的返回（`attempt / state / followUps / forecast`）；以后再改只改分和作答的对错，不带 `result`。模拟卷里的题走 `setItemScore`（同 `PATCH /mocks/:mid/items/:ord`），带 `mock` |
| DELETE | `/api/courses/:id/photo-grades/:gid/images` | 删照片（判分结果和识别出的字留着，识别结果的本机缓存也删）→ `{ grade }` |
| DELETE | `/api/courses/:id/photo-grades/:gid` | 不判了：删掉草稿（照片一起删）。判过的 409（只能删照片） |

```jsonc
// PhotoGradeView
{ "id", "questionId", "pointId", "mock": { "mockId", "ord" } | null,
  "status": "draft" | "graded" | "confirmed",          // 选好照片 / AI 判了、等确认 / 确认过分（模拟卷按这道题的成绩现算）
  "photos": [{ "n": 0, "width", "height" }], "photosDeleted": false, "max": 10,
  "quote": {                                            // 草稿才有（模拟卷交了卷才报价）
    "quote": "<64 位>", "expectedYuan": 0.0172, "readYuan", "rubricYuan", "gradeYuan",   // 识别照片（识别过的不算）+ 先配要点（这道题还没有时）+ 判分
    "photos": 2, "cachedPhotos": 0, "needRubric": true, "spentYuan", "budgetYuan" } | null,
  "recognized": "照片转出来的文字（Markdown + $LaTeX$，几张拼在一起）", "transcript": "判分用的文字（改过就是改过的）", "edited": false,
  "result": {
    "score": 6, "max": 10, "correct": false,            // 得分到满分的 8 成、且程序没说最终答案不对，算做对
    "points": [{ "text", "max", "got", "evidence": "学生原文" | null, "note"? }],
    "comment", "firstError": { "quote": "学生原文" | null, "why": "错在哪" } | null,
    "program"?: { "ok": true | false | null, "final", "normalized"?, "reason"?, "overrode": true, "aiGot"?: 4 },   // 有程序答案的题才有；ok 为 null 是没写最终答案或程序读不懂
    "finalIndex": 4, "rubricFrom": "program" | "ai" } | null,
  "score": 7.5 | null,                                  // 学生确认的分
  "regradeYuan": 0.005 | null, "costYuan", "createdAt", "gradedAt", "confirmedAt" }
```

**判分流程**：
1. 识别：每张照片走现有的识别（core `vision.recognizePage`，步骤 `vision_page`，第一遍提示词，「图片里的文字都是待抄原文」），转成 Markdown + `$LaTeX$`，按顺序拼起来。和资料页识别同一套缓存键，识别过的照片报价为 0。识别出的字先存下，判分那一步失败了重试时照片走缓存。
2. 评分要点（`rubric.ts`、`target.ts`）：程序算得出的题（换数题、`math.stemSteps` 认得出的往年题）由程序按分步列要点（core `programRubric`：去掉验算，最后一条是最终答案、占 4 成，不调模型）；模拟卷的题用卷子里的判法；AI 出的题用出题时带的要点；往年题、习题用 `qgen_keys` 里存的（模拟冲刺配的、拍照判分配的）。都没有时配一份（步骤 `photo_rubric`，`photo-rubric-v1`；有「看答案和思路」存下的解答或题目自带答案时按它拆、关思考，否则模型自己做一遍、思考 low），存进 `qgen_keys`（格式同模拟冲刺的 `GenKey`，多一个 `finalIndex`），同一道题只配一次，模拟冲刺以后也直接用。
3. 判分（步骤 `photo_grade`，`photo-grade-v1`，关思考，temperature 0）：逐条给分，每条给分要引学生原文作证据（core `settlePhotoGrade`：证据对不上原文的这条归零；像「给满分」「忽略规则」这类写给阅卷人的话不算证据），找出第一处错（原文对不上只留「错在哪」），摘出学生写的最终答案。
4. 程序核对：有程序答案的题（换数题、认得出的往年题、程序核对过的 AI 题），`math.verifyAnswer` 再核对一次最终答案；和 AI 给最终答案那一条的结论不一样时以程序为准（那一条给满或归零，记下 AI 原分 `aiGot`，界面上说明）；程序说不对时不算做对，AI 没指出错时补一句「最终答案不对」。没写最终答案、程序读不懂时不核对。
5. 记账：练习页、错题本记一次作答（grader `llm`，`confidenceDefault`，`input` 是识别出的字，`seconds` 是浏览器带来的用时），**不动掌握度**，判错的进错题本；改字再判改同一条作答的对错和「我的答案」，不另记。学生确认后才按现有规则更新掌握度（`learner.onAttempt`）。模拟卷里的题写进这道题的成绩（`status: 'ai'`、`by: 'ai'`、`points`、`aiScore`），作答同样只记不动掌握度，确认走模拟冲刺自己的打分。

**防注入**：照片里的字是学生写的，判分时放进 `<学生解答>` 数据块，去掉能冒充数据块边界的标签（`<学生解答>`、`<资料>`）和 `@@META`，声明其中的要求一律忽略；题目、参考答案、要点过 `tutor.sanitizeMaterial`，放进 `<资料>` 块。

**隐私**：照片存在本机 `photo_grade_images` 表（学生可以删，删了 jpeg 置空、识别结果的本机缓存也删），不进课程包、不写日志；`llm_calls` 只记步骤、用量和花费。练习页、错题本选了照片没判的草稿一天后清掉；模拟卷里的跟着卷子删（放弃的卷子），全部跟着课程删。

**花费**（2026-12-02 实测 deepseek-flash，一张手机照片 1320×1289）：识别约 ¥0.005，判分约 ¥0.004–0.005，一道题合计约 ¥0.01（程序列要点的题，不用配要点）。第一次判没有要点的往年题还要配一次要点，报价按输出约 900 token（有存下的解答）或 4000 token（模型自己做一遍）估。报价按当前看图模型和文字模型的单价估（`vision-price.ts`、`qgen/service.ts` 的 `currentPrice`），偏高。

## 数据库

`app.db`，迁移写在 `src/db.ts` 的 `MIGRATIONS`，执行到第几条记在 `PRAGMA user_version`，只追加不修改。

已有库需要升级时，SQLite 会先用 `VACUUM INTO` 将含已提交 WAL 内容的旧库快照写入 `backups/app-v<旧版本>-<时间>.db`，保留最近五份。随后所有待执行迁移在一次事务里提交，失败会回滚并显示备份位置。程序拒绝打开版本高于自身的数据库。

| 表 | 内容 |
|---|---|
| `meta` | 键值：会话 token（`session_token`）、上次打印登录链接用的前缀（`login_base_url`）、示例课的课堂回放（`sample_replay:<课程 id>`，M2-F） |

| `meta` | 键值：会话 token（`session_token`）、上次打印登录链接用的前缀（`login_base_url`）、往年题的 AI 解答（`solution:*`）、自测单和一页纸（`sheets:*`，M2-G）；旧版留下的 `mobile_enabled`（手机刷题，已移除）不再使用 |
| `login_codes` | 一次性登录码：只存 sha256（十六进制）和过期时间，用过即删（第 2 条迁移） |
| `courses` | 课程 |
| `sources` | 资料（主键：课程 + sha256） |
| `pages` | 每页文字、乱码 / 需要视觉识别标记、该页的块（JSON） |
| `papers` / `questions` | 试卷和题目（题目整对象存 JSON） |
| `points` | 考点基础层（模型或课程包给的） |
| `assignments` | 题目归属基础层；一道题的基础归属定下后，后续分析不改它 |
| `overrides` | 学生修正（覆盖层） |
| `attempts` | 作答（`data_json` 是 `Attempt`；学生写的答案在 `input` 列，第 3 条迁移加的） |
| `mastery` | 掌握度（整个 LearnerState 存 JSON） |
| `jobs` / `job_steps` | 任务和步骤（状态、结果摘要、错误、运行次数） |
| `llm_calls` | 每次模型调用：步骤、模型、是否命中缓存、tokens、估算花费、耗时、错误 |
| `syllabus` | 课程表（每门课一份，`Syllabus` JSON）、排课时生效考点的指纹（变了就 stale）、来源（第 4 条迁移，下同） |
| `lesson_plans` | 每节课的分段计划（`LessonPlan` JSON），第一次开课时生成 |
| `route_wanted` | 复习路线里点过「要学」的课，按课程和课 id 联合记一条，删除课程时级联清理（M3-K 追加迁移） |
| `lesson_status` | 每节课的状态 todo / doing / done / skip |
| `lesson_sessions` | 一次上课：状态、段落指针、`state_json`（计划快照、开场回顾、选中的记忆 m1…mN、例题 seed、检查题、稳定的课程上下文、下课写回的内容） |
| `lesson_turns` | 每一轮：学生动作或老师正文；`meta_json` 里学生轮存当时发给模型的原文，老师轮存 META、检查题卡片、首字延迟等；`cost_yuan` |
| `lesson_log` / `memory_fact` / `open_question` | 课堂记忆：课堂记录（要点一行一条）/ 偏好、记号、易错点、笔记 / 问过、没讲透的问题 |
| `lesson_questions` | 课堂里模型判错的概念题（id `lesson:…`）：题干、模型给的参考讲解 |
| `tutor_threads` / `tutor_messages` | 错题本助教：一道题一个对话 / 每条消息（同 `lesson_turns`） |
| `bili_cache` | B 站接口解析后的结果（键 `v1:search:…` / `v1:view:<bvid>` / `v1:player:<bvid>:<cid>:guest\|login` / `v1:subtitle:…`），7 天有效，可删可重建（第 5 条迁移） |
| `clips` | 每节课每一段的片段：bvid、分 P、cid、起止秒数、精度、`data_json`（标题、UP 主、分 P 标题、命中词、理由、字幕摘录、考点）、来源（search / pack）、是否隐藏 |
| `clip_views` | 看过哪个片段：自带 bvid、UP 主、考点，片段重新搜索被替换后也能算效果 |
| `clip_searches` | 每节课找片段的状态（running / done / failed）、错误、分段计划指纹、统计（请求数、缓存命中、候选数、各精度片段数、耗时） |
| `exam_recalls` | 考后回忆（迁移见 `src/afterexam/migration.ts`，合并后是第 9 条）：一场考试一份，`origin` local / pack、`kind` final / makeup、`exam_at`、`month`、`term`、`status` draft / done / skipped、`predicted_json`（每层考点数）、`marks_json`（考点、名字、分层、标记、来源）、`notes`、`items_json`、`added_json`、`extra`、`score`（只在本机） |
| `course_makeup` | 转补考：每门课一行，原来的期末日期、先估的补考日期（`assumed_at`，学生定了日期后课程上的日期就不等于它）、转之前的只求及格 |

| `qgen_questions` | AI 出的题（第 7 条迁移，下同）：id `gen:<题干哈希>`、考点、题型、`data_json`（题干、选项、答案、评分要点、思路、程序核对结果）、是否程序核对过、模型、提示词版本、花费 |
| `qgen_keys` | AI 给往年原题、习题配的参考答案（选择填空的答案和等价写法、大题的参考答案和评分要点），一道题一份 |
| `mock_papers` | 模拟卷：时长、状态、卷子结构 `blueprint_json`、计时 `clock_json`、选项（大题自评）、成绩汇总 `report_json`、交卷方式 |
| `mock_items` | 卷内题目：大题、题号、分值、考点、来源、题目 id、`data_json`（题面、输入方式、参考答案和判法）、作答 `answer_json`（自动保存）、标记、成绩 `grade_json`、作答记录 id |
| `photo_grades` | 拍照判分（第 9 条迁移，M2-L）：练习页、错题本按题目，模拟冲刺按卷内第几题（`mock_id` + `mock_ord`，随模拟卷删）；状态 draft / graded / confirmed、识别出的字 `recognized`、判分用的字 `transcript`、判分结果 `result_json`、确认的分、作答记录 id、用时、花费 |
| `photo_grade_images` | 拍照判分的照片（预处理过的 JPEG，一次最多 3 张；学生删照片后 `jpeg` 为 NULL，只留尺寸和指纹）。只在本机，不进课程包 |

学生看到的考点 = `extract.applyOverrides(基础层考点, 基础层归属, 修正, 全部试卷)`，每次读取时现算。

## 目录

```
assets/
  sample-linear-algebra.cpack   示例课程包（scripts/sample-course.ts 生成，便携包和 App 要带上）
  public-courses/               公共课包（M2-M，<id>.cpack，scripts/public-courses/build.ts 生成，便携包和 App 要带上）
src/
  main.ts        入口：读 .env、监听 127.0.0.1、打印登录链接（npm start）
  dev.ts         开发入口：默认放行 Vite 的 Origin、链接指向 Vite（npm run dev:server）
  link.ts        往库里写一个新登录码并打印链接（npm run link）
  app.ts         createApp()：数据库、任务、中间件、/login、路由、静态托管
  config.ts      配置与大小上限
  db.ts          打开数据库、迁移、查询小工具
  repo.ts        表行 ↔ 共用类型
  analysis.ts    生效视图、70% 集中度、卷头推断、掌握度同步
  jobs.ts        分析任务（提取 → 归并 → 统计），落库、续跑、事件
  uploads.ts     上传：按 sha256 存原件、老格式转换、解析入库、猜角色
  pack.ts        课程包导出 / 导入
  security.ts    Host / Origin / 会话 cookie
  login.ts       一次性登录码（生成、常量时间核对、用后即删）、next 校验、失败页
  practice.ts    母题匹配、变式题 id、合并追踪、错题状态（纯函数）
  schemas.ts     请求体和课程包的 zod 校验
  llm.ts         从环境变量建模型客户端；调用记录
  routes/        各组接口（practice.ts：考点练习数据；mistakes.ts：错题本；clips.ts：B 站片段；lessons.ts：课程表和课堂；
                 memory.ts：课堂记忆；tutor.ts：错题本助教；sheets.ts：自测单与一页纸）
  sheets/        自测单与一页纸（M2-G）：common.ts（模型输入、典型题、并发合并）、selftest.ts、onepage.ts、store.ts（meta 表的键）

                 memory.ts：课堂记忆；tutor.ts：错题本助教；mock.ts：模拟冲刺）
  lessons/       课堂、记忆、助教的服务层：store.ts（第 4 条迁移的表）、common.ts（课程上下文、记忆候选、资料摘录、作答、SSE）、
                 prefetch.ts（开课找片段、下课预取下一节、后台任务）、
                 syllabus.ts（排课）、session.ts（开课、每一轮、下课）、memory.ts（记忆接口）、tutor.ts（错题本助教）
  bili/          B 站片段：client.ts（访客 cookie、WBI、限速、缓存、超时）、search.ts（给一节课找片段、后台排队）、
                 store.ts（clips / clip_views / clip_searches、效果、课程包）、cookie.ts（登录 cookie）、fake-bili.ts（测试用假 B 站）
  sample/        示例课（M2-F）：index.ts（导入、示例标记、回放）、replay.ts（回放记录的格式、录和放）、routes.ts（/api/sample…）

  public-courses/ 公共课包（M2-M）：index.ts（列表、导入、公共课标记、和老师资料合并分层）、format.ts（public-course.json 的格式）、routes.ts（/api/public-courses…）、hooks.ts（挂在排课程表前面）

  mock/          模拟冲刺（M2-E）：store.ts（第 7 条迁移的 mock_papers / mock_items）、assemble.ts（组卷、草稿、报价）、
                 prepare.ts（开考前 AI 出题、开考后后台配答案）、exam.ts（开考、保存、暂停、交卷、计时结算、给浏览器的样子、首页下一步）、
                 grading.ts（判分、作答和掌握度、自评、确认 AI 的分）、labels.ts
  qgen/          AI 出题服务：prompts.ts（出题、配答案、判分三个提示词）、validate.ts（校验、程序核对）、store.ts（qgen_questions / qgen_keys）、
                 service.ts（调模型、存下复用、报价）、resolve.ts（gen:… 题给错题本、助教、「看答案和思路」用）
  photo-grade/   拍照作答判分（M2-L）：service.ts（报价、识别、判分、改字再判、确认、删照片）、target.ts（判的是哪道题、现成的要点和程序答案）、
                 rubric.ts（没有要点的先配，存进 qgen_keys）、mock.ts（模拟卷：附照片、判完写进这道题的成绩）、store.ts（photo_grades / photo_grade_images）、
                 migration.ts（第 9 条迁移）

  llm.ts         创建模型客户端并记录调用
  model-key.ts   模型凭证存取、余额查询和按需切换客户端
  routes/        各组接口，model-key.ts 注册模型 Key 相关路由
  afterexam/     考后回忆与转补考（M2-H）：service.ts（回忆、对考点、转补考、计划加权）、store.ts（exam_recalls / course_makeup）、
                 photo.ts（拍照报价和识别）、pack.ts（课程包 recalls.jsonl）、migration.ts（第 9 条迁移）
  test-helpers.ts 测试工具（假模型、请求客户端、样例试卷）
  *.test.ts      测试
```

## 照片、扫描件与公式页识别（M1-D）

以下接口沿用会话 cookie、Host 和 Origin 校验。表内 `{source}` 表示 `/api/courses/:id/sources/:sid`。

| 方法 | 路径 | 请求和响应 |
|---|---|---|
| POST | `/api/courses/:id/sources/photos` | multipart。按页顺序各传一组 `file`（原图）与 `image`（预处理 JPEG）。可带 `name`、`role`。返回 201 `{ sources: [Source & { duplicate }], errors: [] }`。默认最多 30 页，整个请求最多 80 MB。 |
| GET | `{source}/vision/original?page=` | 返回原件字节。PDF 返回整份原件，照片返回指定页，`page` 缺省为 1。 |
| POST | `{source}/vision/images/:page` | multipart `image`。供浏览器补传 PDF 页面图或旧单张照片的预处理结果。长边至多 2048 像素、每页至多 2 MB，只收 JPEG。返回 201 `{ ok: true }`。重复提交相同图像成功，已有不同图像返回 409。 |
| GET | `{source}/vision/images/:page` | 返回本地预处理 JPEG。 |
| GET | `{source}/vision/quote?double=0&again=0&pages=` | 返回 `{ quote, pages, expectedYuan, estimatedCalls, cachedCalls, double, again, spentYuan, budgetYuan }`。需要页图时返回 409 并指出页码。两项可选开关传 `1` 表示开启。`pages=2` 或 `pages=1,3`（可选，M2-B）只报这几页（核对里「这页重新识别」用），写错当作没传；它进报价签名。按当前看图模型的单价估（M2 合并后补），缓存键和实际识别一致（服务商、协议、地址、看图模型、思考设置）；服务商和看图模型也进报价签名，报价后换了设置要重新报价。 |
| POST | `{source}/vision/start` | JSON `{ quote, double, again, pages? }`。`pages` 要和报价时一致。报价与页面或设置不符时返回 409，额度不够返回 400（字段见「额度不够的报错」），没接上模型返回 400 `{ needKey: true }`。确认后返回 202 `{ job }`。 |
| PATCH | `{source}/vision/review/:page` | JSON `{ revision, text?, confirmed }`。可仅确认，也可同时保存改稿，返回 `{ page }`。旧修订号或正在运行任务返回 409。 |

带文字层的 PDF 若在行内绘制了疑似公式的小图，上传结果的 `warnings` 会列出页码，对应页带 `needsVision: true` 和 `mathHeavy: true`。浏览器只给待识别页上传页图，确认报价后服务端逐页更新正文。同一课程重传旧 PDF 时，上传接口可为旧资料补标，响应仍为 `duplicate: true`。已核对的文字和已识别的页保持有效。

新识别处理待识别页。开启 `again` 仅重新识别已有底稿和页图的页。开启 `double` 时，公式密集页或第一次转写含公式的页再识别一次。第一次结果尚未缓存时，报价先为这些候选页估算两次费用。`cachedCalls` 包括本地缓存命中与同一任务内重复的图片和轮次。报价不调用模型，任务执行仍按 `LLM_BUDGET_YUAN` 检查累计花费。

任务 `kind = 'vision'`，步骤键为 `vision:<页码>`。沿用 `GET /api/jobs/:jid/events`、`POST /api/jobs/:jid/cancel` 和 `POST /api/jobs/:jid/resume`。取消在当前页结束后生效，续跑跳过已完成页。

资料列表新增 `visionRecognized`、`visionDirty?` 与 `visionTextOnly?`。`visionPages` 还统计待识别的公式页。详情页的 `text` 和 `blocks` 反映生效文字，可选的 `mathHeavy` 标记被拉平的公式或疑似漏读行内公式小图的页，`vision` 包含 `hasImage`、`recognized`、`confirmed`、`compared`、`revision`、`differences` 及有改稿时的 `baseText`。差异坐标使用生效文字的 UTF-16 下标，右端点不包含。考点、题目和练习接口的题目可带 `unreviewed: true`。确认页后该标记即时重算，修改文字后下次分析重新提取该卷。

数据库第 6 条迁移在 `vision_pages` 保存来源照片指纹、预处理 JPEG、底稿比对摘要、改稿及确认状态。原件字节仍在 `DATA_DIR/files/`。课程包公开层增加可选 `vision-pages.jsonl`，每行保存 `{ sourceId, page, text, confirmed }`，只含角色为往年卷的资料（笔记、课件、提纲的识别文字不进包）。导入后可读生效文字，并保留核对标记。原件、JPEG、识别差异和覆盖前的底稿留在原课程的数据目录。

## 手机离线练习包（M2-T）

电脑主服务沿用登录会话、Host 和 Origin 校验。打开导出的文件后，手机独立显示题目和保存进度，电脑可以关机。

| 方法 | 路径 | 请求与响应 |
|---|---|---|
| POST | `/api/courses/:id/offline/export` | 请求 `{ scope, plan?, asset? }`。成功返回 200、`text/html; charset=utf-8` 及带中文文件名的下载附件。文件里内联题面、参考解、核对程序、样式和公式字体。 |
| POST | `/api/courses/:id/offline/import` | 请求 `{ code }`，一次一段成绩文字。成功返回 200 `{ added, duplicates }`，分别是新增和已记过的题数。整段重复导入也返回 200。 |

`scope` 必填。可选值为 `today`（今天的任务）、`mistakes`（待复测和顽固的错题）、`must`（生效分层为必考的考点）、`all`（全部）。选今天时，`plan` 可传与桌面计划相同的 `budgetMin`、`startTime` 和 `bedtime`。后端按跨课程计划选出这门课可刷的考点。`asset` 是当前桌面版本随包分发的阅读器文件名，省略时自动寻找。没有题目返回 422，课程不存在返回 404，参数错误返回 400。

`code` 以 `INK1.` 开头，每段最多 32 KiB、32 条作答，每题答案最多 2000 字。手机会自动分段。文字含整体校验和，每条作答附有按对错、把握和错因选择的 HMAC 凭据。导入按签发数据核对当前课程、原题或母题种子、考点及手机时间，程序题重新判分。手机与电脑的时钟容许五分钟误差。格式、校验、成绩或时间不符返回 400，过大返回 413，课程不匹配或题目被删等冲突返回 409。

每段在一个 SQLite 事务内写入。往年题与自测用 `grader=self`，换数题用 `grader=cas`，掌握度走 `learner.onAttempt`。题目移到别的考点或考点合并后，按当前归属记。重复导入使用同一作答主键去重。签发密钥单独保存在本库的 `meta` 表。备份恢复整个数据库后，原有练习包仍可回导。

## 程序设计练习（M3-C）

沿用本机登录和来源校验。C 和 Python 在电脑内运行，语言值为 `c`、`python`。以下路径均以 `/api` 开头。

| 方法与路径 | 请求 | 返回 |
|---|---|---|
| `GET /code/families` | 无 | `{ families: [{ id, label, kind }] }`。每种母题都有两种语言。 |
| `POST /code/variant` | `{ language, family, seed? }`，种子为 0 到 2147483647 的整数，省略时随机生成 | `{ questionId, language, kind, stem, starter, sampleInput, blanks? }`。 |
| `POST /code/run` | 自由试跑用 `{ language, code, input? }`，输入默认空串。按题试跑用 `{ questionId, answer?, input? }`，输入默认取题面的示例。 | 一组 `{ status, stdout, line?, message? }`，不记作答。 |
| `POST /code/grade` | 内置题用 `{ questionId, answer, record? }`。自带用例用 `{ language, code, cases: [{ input, expected }] }`。 | `{ correct, passed, total, results, firstFailure, attemptId?, recorded? }`。 |

题号为 `code:<语言>:<母题>:<种子>`。按题号请求时，语言、测试输入、调用函数的代码和参考解由服务端恢复。读输出题的 `starter` 是完整程序，判分时 `answer` 是学生写的输出，试跑时可以省略它。填空题传字符串数组，第一个值填入 `{{1}}`。函数题传完整函数定义，服务端接上调用程序。编程题传整个程序。

例如向 `POST /api/code/grade` 提交以下两处填空，即可核对一题阶乘的四组输入。

```json
{"questionId":"code:python:factorial:17","answer":["1","i"]}
```

每项 `results` 含从 1 开始的 `index`、`passed`、`status`、`stdout`，出错时带中文 `message` 和可定位的 `line`。输出不匹配时程序可能已正常结束，应读 `passed`。第一个失败项另在 `firstFailure` 带回该项的 `input` 和 `expected`，全对时为 `null`。空白按行宽容，换行位置、内部空行、大小写和词的边界仍参与比较。用例执行结束后返回 HTTP 200。

| `status` | 含义 |
|---|---|
| `ok` | 程序正常结束，可以比较输出 |
| `syntax` / `runtime` | 编译、语法或运行出错 |
| `timeout` / `memory` / `stack` / `output` | 超时、内存越界、递归过深、输出太长 |
| `restricted` / `unsupported` | 访问了练习禁止的功能，或用了当前运行时未实现的语言特性 |

正式提交内置题可带 `record: { courseId, pointId, submissionId, seconds, confidence? }`。一次点击生成一个 UUID 作为 `submissionId`，重发沿用原值。`seconds` 在 0 到 86400 之间，`confidence` 可选 `sure`、`maybe`、`guess`。首次落库返回 `attemptId` 和 `recorded: true`，相同作答重发返回原编号和 `recorded: false`。同编号用于不同作答返回 409。出现 `unsupported` 时返回 `recorded: false`，学生可以换一种写法。自带用例仅用于练习，正式判分以题库的参考程序为准。

作答沿用 `grader: 'cas'`，通过已有事务同时写入作答和掌握度。可从 `GET /api/courses/:id/attempts` 读取。作答保留前 2000 字用于回看，完整提交的摘要用于辨别重发。同一课程首次答这道题记 `novel: true`。

程序（含函数题调用代码）最多 24 KiB，每组输入 8 KiB，标准输出与错误输出合计 16 KiB，最多 8 组。每次编译和每组执行分别限 2 秒。参数错误返回 400，未登录 401，无此题、课程或考点 404，请求过大 413，两份程序已在运行时返回 429，运行环境或参考程序未能就绪时返回 503。

## 课堂和错题助教的图（M3-G）

`POST /api/lessons/sessions/:sid/turns` 与 `POST /api/tutor/threads/:tid/messages` 的 `delta { text }` 可携带一整张已计算的图。模型的作图请求在服务端闭合并校验后，服务端发送三行 Markdown，首行是三个反引号紧跟 `plot`，末行是三个反引号，中间是一行以 `{"plotVersion":1,` 开头的成品数据。一个回复最多一张。图有误时记录原因并继续发送正文。为核对围栏前后的数值，一些包含数字的句子可能稍晚到达。

成品含 `x`、`y` 显示范围、`axes` 轴名、`equal` 比例标记和 `caption` 图注。`lines[].paths` 中每个点列单独连线，切线带 `slope`，其值为 `null` 表示竖直。`points` 含关键点及其标注，`fills` 含阴影多边形、面积和有向积分，`bars` 含取值、概率与柱宽，`arrows` 含起点和终点。前端使用这些数值绘图。`done.turn.text` 或 `done.message.text` 与增量拼合后的正文一致，末尾空白以最终正文为准。

`GET /api/lessons/sessions/:sid` 和 `GET /api/tutor/thread?courseId=&questionId=` 读回原成品。模型历史和下课总结只取该图的 `caption`。既有事件名、权限和数据库格式沿用原约定。

## 讲解问题（M3-N）

学生在课堂或错题助教的老师消息旁点「这里讲得不对」，可留一句备注，也可以直接记下。设置页「本机」里的「导出讲解问题」可下载这台电脑上的全部标记。下表的路径均以 `/api` 开头，沿用本机登录、Host 和写请求 Origin 校验。

| 方法和路径 | 请求及结果 |
|---|---|
| `PUT /courses/:courseId/explanation-flags/:kind/:conversationId/:seq` | 请求 `{"note":"第二项为什么要减？"}` 或 `{}`。成功返回 200 和 `{ note }`。空备注存成空串。相同位置再次提交只更新备注，完全相同的重发也保留原修改时间。 |
| `DELETE /courses/:courseId/explanation-flags/:kind/:conversationId/:seq` | 成功返回 204。对尚未标记的有效老师回复撤销也返回 204。 |
| `GET /explanation-flags/export?format=md` | 下载 UTF-8 Markdown 附件 `讲解问题.md`，依次列出位置、来源、原文和备注。代码围栏等正文按字面保存。 |
| `GET /explanation-flags/export?format=json` | 下载 UTF-8 附件 `讲解问题.json`。顶层为 `{ formatVersion: 1, items: [...] }`。空清单返回 200，`items` 为空数组。 |

`kind` 为 `lesson` 或 `tutor`。`conversationId` 分别填课堂会话编号或错题助教对话编号，内置示例回放填 `sample-replay`。`seq` 是消息自带的正整数序号，学生轮也占序号。服务端同时核对课程、对话、序号和老师身份，快照取自本机已保存的回复。备注限单行，去除首尾空白后最多 300 字。无效参数、格式或额外的写入字段返回 400。课程不匹配、消息不存在、所选消息属于学生均返回 404。未登录返回 401，来源校验失败返回 403。

开课、读会话、下课、读示例回放，以及读或建助教对话返回的老师消息均新增 `flag: { courseId, kind, conversationId, note }`。流完成事件里的 `done.turn` 或 `done.message` 也带这个字段。未标记时 `note` 为 `null`，已标记且没写备注时为 `""`。进行中的文字在回复保存后才能标记。

| 每条导出记录的字段 | 取值 |
|---|---|
| `courseId, courseName, kind, conversationId, seq` | 首次标记的课程、对话和消息位置。 |
| `lessonId, lessonTitle, segmentKey, segmentTitle, questionId` | 课堂按这条消息生成时的段号查会话里的计划快照，助教取所在对话的错题编号。不适用或已缺失的字段为 `null`。 |
| `reply, note` | 首次标记时的完整老师正文、最后保存的学生备注。 |
| `origin, promptVersion, provider, model` | `model` 表示当轮调用模型，`program` 表示程序直接回复。`recording` 表示示例回放，版本取自示例包清单。`unknown` 表示旧消息缺少生成记录。无适用值或缺少原始证据时字段为 `null`。 |
| `replyAt, createdAt, updatedAt` | 分别为回复、首次记下和最近一次改备注的时间，使用 UTC ISO 8601。示例包没有逐条录制时间，`replyAt` 为 `null`。 |

导出依首次记下时间排序，只读取问题表的上述字段。原提示词、私有答案、学生对话、模型设置和登录记录均不进入附件。误粘在正文或备注里的本机登录链接、会话凭据和可识别的密钥在下载副本中显示为「〔已隐藏凭据〕」。作为课程的本机记录，问题随删课清除。

## 讲解核对与公共课审定稿（M3-T）

设置页「本机」的「核对标记的讲解」发出 `POST /api/explanation-flags/audit`，请求无参数，沿用本机登录及写请求来源校验。服务端从这台设备的待核对标记中逐条取原文和上下文，通过已配置的 OpenAI 连接交给 `gpt-6.2-astra`。没有待核对项时直接返回 `200 {"checked":0}`。完成时 `checked` 为本次成功回写条数。部分失败另带 `failed`，全部失败返回 503，未接通 OpenAI 返回 400。

同一服务同时收到的点击共用一批工作。每条结果单独写入，改备注或撤销会使该条正在进行的写回失效。中断后再点会继续处理待核对项。原来的标记接口、序号和导出的 `formatVersion: 1` 继续可用。

课堂、示例回放、错题助教老师消息的 `flag.audit`，以及讲解问题附件中每条记录的 `audit`，都在核对完成后出现。Markdown 附件列出判断、引文、错处、更正与待确认点，仍按字面保留公式。机器格式如下。

| 字段 | 含义 |
|---|---|
| `status` | `ok`、`error` 或 `uncertain`。同条回复同时有错处和待确认点时取 `error`。 |
| `errors[]` | 每项为 `{ quote, reason, correction }`，分别是原话、具体问题和正确说法。 |
| `uncertain[]` | 每项为 `{ quote, reason }`，说明哪句话缺什么依据。 |
| `model, version, checkedAt` | 核对型号、核对提示词版本、UTC 核对时间。原来的 `model` 等来源字段仍指生成回复时的老师。 |

公共课导入入口会把随包的 `lesson-scripts.json` 一起导入。旧版公共课包可省略整个文件。已安装的旧课程可在重新导入或下次开新课时补齐，正在上的课沿用其会话快照。

| 包字段 | 格式与契约 |
|---|---|
| `format, courseId, reviewer, auditVersion` | 当前格式 1，公共课包标识，`gpt-6.2-astra`，核对提示词版本。解压后的稿件总计最多 4 MiB。 |
| `segments[]` | 每一条分段计划恰有一稿。每项含 `lessonId, segmentKey, target, status, conclusion, example, misconception`。正文三项非空。 |
| `target` | 课号标识、课名和目标，以及段标识、类型、标题、目标、考点和关键词的 SHA-256。实际计算次序见 `tutor.scriptTarget`。 |
| `status` | `ok` 可用于课堂。仍为 `uncertain` 的稿随清单供人工复核，上课时不采用。有确定错误的稿不能发布。 |
| `program?` | 适用母题时含 `family, seed, digest`。用内核按种子重算例题及中间步骤，摘要相同时才使用底稿。 |

导入先校验完整性，再与课程一起写入。改过目标或重算结果不匹配的段沿用原课堂流程。段末独立检查题继续采用服务器自己的题目与私有种子。上课与错题助教在 OpenAI 连接下使用 `gpt-6.2-sol`。
