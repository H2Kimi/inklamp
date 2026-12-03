# llm 模块

支持 OpenAI 兼容 `/chat/completions` 和 Anthropic `/messages`。应用层为每次连接指定 `provider`、协议和地址，`PROVIDERS` 在 2026-12-02 按官方资料整理了十家服务商的型号、能力、价格、凭证格式和领取入口。中转站可选任一种协议，未知型号按保守价估算。[服务商注册表](./providers.ts)

```ts
import { createLlmClient } from '@exam/core/llm/index.ts'

process.loadEnvFile('.env')
const llm = createLlmClient({
  apiKey: process.env.DEEPSEEK_API_KEY!,
  baseUrl: process.env.DEEPSEEK_BASE_URL!, // https://api.deepseek.com（不带 /v1 也能用）
  provider: 'deepseek',
  cacheDir: '.data/cache/llm',
  budgetYuan: 2,          // 本进程估算花费上限，超出抛 BudgetExceededError
  thinking: 'disabled',   // 可选：默认思考模式，单个请求可覆盖
})
const r = await llm.chatJson({ step, promptVersion, system, user, validate, temperature: 0, thinking: 'disabled' })
r.data; r.usage; r.cached; r.costYuan
llm.usage()      // 每次 chatJson 的用量记录（步骤、tokens、思考 tokens、估算花费、请求次数、耗时）
llm.spentYuan()  // 累计估算花费
```

## 行为

| 项 | 做法 |
|---|---|
| 缓存 | 文件缓存 `<cacheDir>/<前 2 位>/<sha256>.json`。键包含步骤、提示词版本、型号、消息、思考设置和连接范围（服务商、协议、地址；DeepSeek 不带范围，和 M1 的键一样，升级后旧缓存照样命中）。客户端外面要算同一个键（报价预先查缓存）用 `jsonCacheKey(conn, req, model)`。只保存通过校验的结果，命中时重跑校验。 |
| 取 JSON | 纯 JSON、```json 代码块、前后有说明文字（取第一个配平的 `{…}`/`[…]`）、代码块没闭合都能取。 |
| 校验重试 | `validate` 抛错（或取不到 JSON）时，把模型上一次的输出和错误原因追加进对话再问，最多重试 2 次；还不行抛 `LlmValidationError`。输出被截断（`finish_reason = length`）时不回传半截内容，改为把 `max_tokens` 翻倍再问。 |
| HTTP 重试 | 408/429/5xx/网络错误/超时：指数退避（1s 起，×2，上限 30s，±25% 抖动），有 `Retry-After` 就按它；最多 4 次。400/401/402/403 直接抛 `LlmHttpError`。 |
| 预算 | 每次真实请求先预留「输入估算 + min(max_tokens, `RESERVE_OUTPUT_TOKENS`=4096) 的输出」，计入其他在途请求，结算多退少补。上限可以在运行中改（`LlmBudget.setLimit`）。不够时抛 `BudgetExceededError`，文字是「这次要用的额度不够（已花 ¥x / 上限 ¥y）」（`budgetMessage`）。中转站和 OpenRouter 上的型号按名字去各家预设找官方价；都找不到按兜底价（输入 ¥20 / 输出 ¥100 每百万），美元按集中定义的汇率换算。结果以服务商账单为准。 |
| 图片 | `user` 或流式消息的 `content` 可传 `LlmContentPart[]`。兼容接口使用 `image_url` 的 data URL，Messages 使用带媒体类型的 Base64 图片块。 |
| 安全 | Key 只放在所选地址的请求头，拒绝重定向。屏蔽错误、普通正文与跨片段流式正文中回显的 Key。 |

## DeepSeek 接口实测（2026-12-01）

用极小的真实请求确认（合计花费不到 ¥0.01）：

- **模型列表** `GET /models`：`deepseek-flash`（DeepSeek-V4.1-Flash，上下文 1M，最大输出 393216，输入支持文字和图片）、`deepseek-v4-pro`（只支持文字）。两个模型都标了 `effort: { supported_levels: [low, high, max], default_level: high }`。
- **`response_format: { type: 'json_object' }`**：支持，思考模式开或关都能用，返回的 content 就是干净的 JSON。开了以后输入多约 22 个 token（服务端加的隐藏提示）。按 DeepSeek 的惯例，提示词里要出现「JSON」字样。
- **usage 字段**：`prompt_tokens`、`completion_tokens`、`total_tokens`、`prompt_tokens_details.cached_tokens`、`prompt_cache_hit_tokens`、`prompt_cache_miss_tokens`，思考模式下还有 `completion_tokens_details.reasoning_tokens`。**`completion_tokens` 包含思考 tokens**（例：721 = 思考 714 + 正文 7），按输出价计费。服务端前缀缓存会自动命中（同样的 system 前缀第二次起按缓存价），客户端按 `prompt_cache_hit_tokens` 分开估价。
- **思考模式**：`deepseek-flash` **默认开思考**（返回 `message.reasoning_content`，有 reasoning_tokens）。
  - 关掉：请求体加 `thinking: { type: 'disabled' }`。关掉后没有 reasoning_content，输入也少约 25 个 token（思考模式的隐藏提示）。客户端 `thinking: 'disabled'` 就是发这个。
  - 调低：官方文档写的是 `reasoning_effort: 'low' | 'high' | 'max'`（默认 high）。实测请求能被接受（HTTP 200），但同一道 4×4 行列式题，默认 714、`reasoning_effort: low` 721、`effort: low` 853、`thinking: { type: 'enabled', effort: 'low' }` 1220 个思考 tokens，单次样本看不出调低有效果。**要省钱就直接关思考，别指望调 effort。**
  - 思考模式下 `temperature`、`presence_penalty`、`frequency_penalty` 不生效（不报错）。
  - 思考 tokens 算在 `max_tokens` 里：开思考时输出上限要给大（我们的归并开思考时 8192 被截断过，改成 32768）。
- **单价**（官网中文价格页，元 / 百万 tokens）：`deepseek-flash` 峰时 输入命中 0.04、未命中 2、输出 8；`deepseek-v4-pro` 峰时 0.3 / 9 / 27。闲时半价。峰时 = 北京时间周一到周五 9–12、14–18 点（不含法定节假日），其余时间闲时。`isDeepseekPeak()` 可判断（不含节假日）。
- **余额** `GET /user/balance`：`{ is_available, balance_infos: [{ currency: 'CNY', total_balance, granted_balance, topped_up_balance }] }`，金额是两位小数的字符串，所以小额花费的余额差会是 ¥0.00。

2026-12-02 通过新接入层回归 `deepseek-flash`。一轮课堂收到 86 段流式正文并正常结束，一页合成照片识别出 55 字符。两个真实请求按峰时单价合计估算 ¥0.00393，余额端点前后显示差为 ¥0.00。

## 在本项目里的用量参考（关思考，峰时价估算）

| 步骤 | 输入 | 输出 | 估算 |
|---|---|---|---|
| extractPaper，一套 16–17 题的线代卷 | 约 2.3k tokens | 约 2.2k tokens | 约 ¥0.02 |
| mergePoints，3 套卷 49 题一次归并 | 约 4.7k tokens（大半命中服务端缓存） | 约 0.6k tokens | 约 ¥0.007 |
| mergePoints 开思考（high） | 同上 | 约 10.5k tokens（几乎全是思考） | 约 ¥0.09 |

## 流式调用 chatStream（M1-B，课堂和错题本助教用）

```ts
const r = await llm.chatStream({
  step: 'lesson_turn', promptVersion: 'lesson-turn-v4',
  system,                                   // 老师人设（所有课一样，吃服务端前缀缓存）
  messages: [{ role: 'user', content }, { role: 'assistant', content }, …],   // 多轮，最后一条是 user
  maxTokens: 1800, temperature: 0.4,
  onDelta: (text) => …,                     // 每收到一段正文回调一次
  signal,                                   // 浏览器断开时取消
})
r.text; r.usage; r.cached; r.costYuan; r.finishReason; r.firstTokenMs; r.ms
```

| 项 | 做法 |
|---|---|
| 缓存 | 键规则同 chatJson，用多轮消息和前缀缓存设置。只缓存完整回复，命中时按小块回放（默认 24 字一块、间隔 12 ms，`replayChunkChars` / `replayDelayMs` 可调），用量记录 `cached: true`。 |
| 重试 | **只在收到第一个字之前**重试：429/5xx/网络错误/超时/流开头就断/流没有结束标记都按 chatJson 的退避规则重试；401/402/403 不重试。收到字之后断开抛 `LlmStreamError`（`partialText` 是已收到的正文），不重试 |
| 超时 | 总超时 `timeoutMs`（默认 300 秒）；两段数据之间超过 `streamIdleMs`（默认 60 秒）算断开 |
| 预算 | 和 chatJson 一样：每次请求前按「输入估算 + min(max_tokens, 4096)」预留，超过 `budgetYuan` 抛 `BudgetExceededError`，一个请求都不发 |
| 计费 | 用流里最后的 usage 按单价算。流开始后失败（服务端可能已按输入计费）：有 usage 用 usage，没有就按「输入全按未命中价 + 已收到的字数」估一笔，记进 `spentYuan` 并放在错误的 `costYuan` 上 |
| onUsage | 成功和失败都回调一条，多了 `firstTokenMs` |
| 取消 | `signal` 取消时抛 `name = 'AbortError'` 的错误，不重试 |

**Anthropic Messages（2026-12-02）。** 请求用 `x-api-key` 和 `anthropic-version: 2023-06-01`，系统提示单列。结构化回复用提示词、解析与校验重试。流式合并 `message_start` 和 `message_delta` 的用量，从 `content_block_delta` 提取正文，`message_stop` 结束。输入计数含未缓存、读取缓存和创建缓存三部分，创建的 5 分钟和 1 小时档分别估价。选择 `promptCache: true` 后，课堂和助教的系统提示可加临时缓存标记。[Messages](https://platform.claude.com/docs/en/api/messages/create) · [流式事件](https://platform.claude.com/docs/en/build-with-claude/streaming) · [前缀缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

**DeepSeek 流式实测（2026-12-01，deepseek-flash，关思考）**：请求体加 `stream: true, stream_options: { include_usage: true }`。响应 `text/event-stream`，一行一个 `data: {chat.completion.chunk}`，空行分隔，最后 `data: [DONE]`；排队时可能有 `: keep-alive` 注释行。第一块是 `delta: { role: 'assistant', content: '' }`；**usage 和 `finish_reason` 在同一块里**（不是 OpenAI 那样单独一块 `choices: []`；两种写法 `readSse` 都认），字段同非流式：`prompt_tokens`、`completion_tokens`、`prompt_tokens_details.cached_tokens`、`prompt_cache_hit_tokens`、`prompt_cache_miss_tokens`。同样的 302 token 前缀第二次请求命中 128 个（`prompt_cache_hit_tokens`，按 64 token 一块对齐）。课堂实测首字延迟中位数约 0.6 秒（P90 约 0.85 秒），一轮输入约 1.9k–6.1k token（平均 3.6k），平均 89% 命中服务端前缀缓存，输出平均约 150 token，估算每轮约 ¥0.002（峰时价）。
