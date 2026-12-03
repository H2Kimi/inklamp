import { DEFAULT_PRICES, FALLBACK_PRICE, USD_TO_CNY, type ModelPrice } from './pricing.ts'
import type { Protocol } from './protocol.ts'

export type ProviderId = keyof typeof PROVIDERS
export type StreamUsage = 'request' | 'automatic' | 'unverified'

interface ModelPreset {
  price: ModelPrice
  tiers?: { above: number; price: ModelPrice }[]
  vision: boolean
  jsonMode: boolean
  /** 只对选定型号使用服务商文档规定的非思考模式或最低档。 */
  requestDefaults?: Readonly<Record<string, unknown>>
  maxOutput?: number
  omitTemperature?: boolean
}

interface ProviderPreset {
  name: string
  protocol: Protocol
  baseUrl: string
  model: string
  visionModel: string | null
  keyUrl?: string
  keyFormat: string
  free: string
  streamUsage: StreamUsage
  cache: 'automatic' | 'explicit' | 'none' | 'unverified'
  thinking: 'deepseek' | 'off' | 'lowest' | 'unverified'
  models: Record<string, ModelPreset>
}

const cny = (input: number, output: number, hit = input, write?: number, write1h?: number): ModelPrice =>
  ({ inputMiss: input, output, inputHit: hit, ...(write !== undefined ? { inputWrite: write } : {}), ...(write1h !== undefined ? { inputWrite1h: write1h } : {}) })
const usd = (input: number, output: number, hit = input, write?: number, write1h?: number): ModelPrice =>
  cny(input * USD_TO_CNY, output * USD_TO_CNY, hit * USD_TO_CNY, write === undefined ? undefined : write * USD_TO_CNY, write1h === undefined ? undefined : write1h * USD_TO_CNY)
const free = cny(0, 0)

export const LOCAL_PROVIDERS = ['ollama', 'lmstudio', 'llamacpp'] as const
export type LocalProvider = typeof LOCAL_PROVIDERS[number]

export function isLocalProvider(id: unknown): id is LocalProvider {
  return LOCAL_PROVIDERS.some((provider) => provider === id)
}

function localPreset(name: string, port: number): ProviderPreset {
  return {
    name, protocol: 'openai', baseUrl: `http://127.0.0.1:${port}/v1`, model: '', visionModel: null,
    keyFormat: '无需填写', free: '在本机运行', streamUsage: 'automatic', cache: 'none', thinking: 'off', models: {},
  }
}

// 以下预设来自各家官方资料，统一查询于 2026-12-02。单价是每百万计量单位，按请求的输入档位选；账单以服务商为准。
export const PROVIDERS = {
  // 价格与看图 https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
  // 用量 https://api-docs.deepseek.com/api/create-chat-completion
  // 入口 https://api-docs.deepseek.com/zh-cn/ ，新用户固定赠送额度未核实。
  deepseek: {
    name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash', visionModel: 'deepseek-flash', keyUrl: 'https://platform.deepseek.com/api_keys',
    keyFormat: '常见为 sk-，官方固定格式未核实', free: '固定赠送额度未核实', streamUsage: 'request', cache: 'automatic', thinking: 'deepseek',
    models: {
      'deepseek-flash': { price: DEFAULT_PRICES['deepseek-flash'], vision: true, jsonMode: true },
      'deepseek-v4-pro': { price: DEFAULT_PRICES['deepseek-v4-pro'], vision: false, jsonMode: true },
      'deepseek-v4-flash': { price: DEFAULT_PRICES['deepseek-flash'], vision: true, jsonMode: true },
      'deepseek-v4-flash-vision-exp': { price: DEFAULT_PRICES['deepseek-flash'], vision: true, jsonMode: true },
    },
  },
  // 百炼北京旧域名仍可用。价格 https://help.aliyun.com/zh/model-studio/model-pricing
  // 隐式缓存 https://help.aliyun.com/zh/model-studio/context-cache
  // 能力 https://help.aliyun.com/zh/model-studio/qwen3-5-flash
  // 请求 https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope
  // 入口 https://help.aliyun.com/zh/model-studio/get-api-key/
  qwen: {
    name: '通义千问（百炼）', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.5-flash', visionModel: 'qwen3.5-flash', keyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
    keyFormat: 'sk-，与多家重合', free: '部分北京模型有新人额度，此预设无', streamUsage: 'request', cache: 'automatic', thinking: 'off',
    models: {
      'qwen3.5-flash': {
        price: cny(0.2, 2, 0.04), tiers: [{ above: 128_000, price: cny(0.8, 8, 0.16) }, { above: 256_000, price: cny(1.2, 12, 0.24) }],
        vision: true, jsonMode: true, requestDefaults: { enable_thinking: false },
      },
    },
  },
  // K2 系列已停止向新用户提供。普速 K3.1 价格 https://platform.kimi.com/
  // 能力、价目 https://platform.kimi.com/docs/models 与 https://platform.kimi.com/docs/pricing/chat
  // 思考与缓存 https://platform.kimi.com/docs/api/chat，入口 https://platform.kimi.com/docs/get-api-key
  kimi: {
    name: 'Kimi', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k3.1-pro', visionModel: 'kimi-k3.1-pro', keyUrl: 'https://platform.kimi.com/console/api-keys',
    keyFormat: '常见为 sk-，官方固定格式未核实', free: '新用户固定赠送额度未核实', streamUsage: 'request', cache: 'automatic', thinking: 'lowest',
    models: {
      'kimi-k3.1-pro': { price: cny(13, 68, 1.3, 13), vision: true, jsonMode: true, requestDefaults: { reasoning_effort: 'low' }, omitTemperature: true },
      'kimi-k3': { price: cny(20, 100, 2, 20), vision: true, jsonMode: true, requestDefaults: { reasoning_effort: 'low' }, omitTemperature: true },
    },
  },
  // 价格 https://docs.bigmodel.cn/cn/guide/start/pricing
  // 文本 https://docs.bigmodel.cn/cn/guide/models/free/glm-4.7-flash
  // 视觉 https://docs.bigmodel.cn/cn/guide/models/free/glm-4.6v-flash
  // 入口 https://docs.bigmodel.cn/cn/guide/start/quick-start
  glm: {
    name: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.7-flash', visionModel: 'glm-4.6v-flash', keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    keyFormat: '两段字母数字用一个点连接', free: '两个预设模型均免费，有调用限制', streamUsage: 'automatic', cache: 'automatic', thinking: 'off',
    models: {
      'glm-4.7-flash': { price: free, vision: false, jsonMode: false, requestDefaults: { thinking: { type: 'disabled' } } },
      'glm-4.6v-flash': { price: free, vision: true, jsonMode: false, maxOutput: 32_768, requestDefaults: { thinking: { type: 'disabled' } } },
    },
  },
  // 模型 https://docs.volcengine.com/docs/ark/model-list?lang=zh
  // 价格 https://docs.volcengine.com/docs/ark/model-pricing?lang=zh （北京，标准在线推理，非音频）
  // 请求 https://docs.volcengine.com/docs/ark/chat-api?lang=zh
  // 入口 https://console.volcengine.com/ark/region:cn-beijing/docs/api-key
  doubao: {
    name: '豆包（火山方舟）', protocol: 'openai', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-2-0-lite-260428', visionModel: 'doubao-seed-2-0-lite-260428',
    keyUrl: 'https://ark.volcengine.com/region:cn-beijing/apikey',
    keyFormat: '常见示例外观类似随机编号，固定格式未核实', free: '部分模型有免费推理额度，此型号额度未核实',
    streamUsage: 'request', cache: 'explicit', thinking: 'lowest',
    models: {
      'doubao-seed-2-0-lite-260428': {
        price: cny(0.6, 3.6, 0.12),
        tiers: [{ above: 32_000, price: cny(0.9, 5.4, 0.18) }, { above: 128_000, price: cny(1.8, 10.8, 0.36) }],
        vision: true, jsonMode: true, requestDefaults: { reasoning_effort: 'minimal' },
      },
    },
  },
  // 模型、价格 https://www.siliconflow.cn/models/Qwen%2FQwen3.5-9B
  // 请求 https://docs.siliconflow.cn/docs/api/chat-completions-post
  // 入口 https://docs.siliconflow.cn/docs/userguide/quickstart
  // 余额旧接口下线公告 https://docs.siliconflow.cn/docs/release-notes/overview
  siliconflow: {
    name: '硅基流动', protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen3.5-9B', visionModel: 'Qwen/Qwen3.5-9B', keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    keyFormat: 'sk-，与多家重合', free: '平台有免费模型，此预设按量付费', streamUsage: 'automatic', cache: 'unverified', thinking: 'off',
    models: {
      'Qwen/Qwen3.5-9B': {
        price: cny(0.5, 4), tiers: [{ above: 127_999, price: cny(1.5, 12) }],
        vision: true, jsonMode: true, requestDefaults: { enable_thinking: false },
      },
    },
  },
  // 模型 https://developers.openai.com/api/docs/models/gpt-4.1-mini
  // 价格 https://developers.openai.com/api/docs/pricing
  // 入口和项目 https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform
  openai: {
    name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini', visionModel: 'gpt-4.1-mini', keyUrl: 'https://platform.openai.com/api-keys',
    keyFormat: '常见项目凭证为 sk-proj-；固定长度未核实', free: '通用免费额度未核实，部分订阅账户有赠送额度',
    streamUsage: 'request', cache: 'automatic', thinking: 'off',
    models: {
      'gpt-4.1-mini': { price: usd(0.4, 1.6, 0.1), vision: true, jsonMode: true, maxOutput: 32_768 },
      'gpt-4o-mini': { price: usd(0.15, 0.6, 0.075), vision: true, jsonMode: true, maxOutput: 16_384 },
    },
  },
  // 价格 https://platform.claude.com/docs/en/about-claude/pricing
  // 模型 https://platform.claude.com/docs/en/models/haiku-5-5/overview
  // 关闭思考 https://platform.claude.com/docs/en/build-with-claude/effort
  // 入口 https://platform.claude.com/docs/en/api/overview
  // 凭证前缀 https://github.com/anthropics/claude-code-action/blob/main/docs/setup.md
  anthropic: {
    name: 'Anthropic Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-haiku-5-5', visionModel: 'claude-haiku-5-5', keyUrl: 'https://platform.claude.com/settings/keys',
    keyFormat: 'sk-ant-；固定长度未核实', free: '通用免费额度未核实，部分订阅账户有赠送额度',
    streamUsage: 'automatic', cache: 'explicit', thinking: 'off',
    models: {
      'claude-haiku-5-5': {
        price: usd(0.1, 0.5, 0.01, 0.125, 0.2), tiers: [{ above: 100_000, price: usd(0.5, 2.5, 0.05, 0.625, 1) }],
        vision: true, jsonMode: false, requestDefaults: { thinking: { type: 'disabled' } }, omitTemperature: true,
      },
      'claude-haiku-4-5-20251001': { price: usd(1, 5, 0.1, 1.25, 2), vision: true, jsonMode: false },
    },
  },
  // 模型和价格 https://aistudio.google.com/docs/pricing
  // 兼容端点与思考 https://aistudio.google.com/docs/openai
  // 入口和凭证切换 https://aistudio.google.com/docs/api-key
  gemini: {
    name: 'Google Gemini', protocol: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.1-flash-lite', visionModel: 'gemini-3.1-flash-lite', keyUrl: 'https://aistudio.google.com/apikey',
    keyFormat: '旧格式 AIza，新授权凭证的固定前缀未核实', free: '预设模型有免费层，地区和项目配额以控制台为准',
    streamUsage: 'request', cache: 'automatic', thinking: 'lowest',
    models: {
      'gemini-3.1-flash-lite': { price: usd(0.25, 1.5, 0.025), vision: true, jsonMode: true, requestDefaults: { reasoning_effort: 'minimal' } },
    },
  },
  // 价格 https://openrouter.ai/openai/gpt-4.1-mini 和 https://openrouter.ai/openai/gpt-4o-mini
  // 入口、凭证 https://openrouter.ai/docs/quickstart  免费目录 https://openrouter.ai/collections/free-models
  openrouter: {
    name: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4.1-mini', visionModel: 'openai/gpt-4.1-mini', keyUrl: 'https://openrouter.ai/settings/keys',
    keyFormat: 'sk-or-，官方示例 sk-or-v1-', free: '有免费模型，此预设按量付费', streamUsage: 'automatic', cache: 'automatic', thinking: 'off',
    models: {
      'openai/gpt-4.1-mini': { price: usd(0.44, 1.76, 0.11), vision: true, jsonMode: true, maxOutput: 32_768 },
      'openai/gpt-4o-mini': { price: usd(0.15, 0.6), vision: true, jsonMode: true, maxOutput: 16_384 },
    },
  },
  ollama: localPreset('Ollama', 11434),
  lmstudio: localPreset('LM Studio', 1234),
  llamacpp: localPreset('llama.cpp server', 8080),
  custom: {
    name: '其他 / 中转站', protocol: 'openai', baseUrl: '', model: '', visionModel: null,
    keyFormat: '由服务商决定', free: '由服务商决定', streamUsage: 'unverified', cache: 'unverified', thinking: 'unverified', models: {},
  },
} satisfies Record<string, ProviderPreset>

export function providerPreset(id: ProviderId): ProviderPreset {
  return PROVIDERS[id]
}

export function isProviderId(id: unknown): id is ProviderId {
  return typeof id === 'string' && Object.hasOwn(PROVIDERS, id)
}

export function modelPreset(provider: ProviderId, model: string): ModelPreset | undefined {
  const models = providerPreset(provider).models
  return Object.hasOwn(models, model) ? models[model] : undefined
}

/**
 * 中转站和 OpenRouter 上的型号按名字去各家预设里找（「gpt-4o-mini」「openai/gpt-4o-mini」「anthropic/claude-haiku-5-5」），
 * 找到就按那家的官方价估；其他服务商只认自己的预设（同名型号在别家的价格不一定一样）。
 */
function presetByName(model: string): ModelPreset | undefined {
  const names = [model]
  const slash = model.lastIndexOf('/')
  if (slash >= 0 && slash < model.length - 1) names.push(model.slice(slash + 1))
  for (const name of names) {
    for (const provider of Object.keys(PROVIDERS) as ProviderId[]) {
      const preset = modelPreset(provider, name)
      if (preset) return preset
    }
  }
  return undefined
}

function pricedPreset(provider: ProviderId, model: string): ModelPreset | undefined {
  return modelPreset(provider, model) ?? (provider === 'custom' || provider === 'openrouter' ? presetByName(model) : undefined)
}

/** 价格表里有没有这个型号（没有时按兜底价估，设置页提示「价格按估算」） */
export function hasKnownPrice(provider: ProviderId, model: string): boolean {
  return isLocalProvider(provider) || !!pricedPreset(provider, model)
}

export function modelPrice(provider: ProviderId, model: string, inputTokens: number, fallback = FALLBACK_PRICE): ModelPrice {
  if (isLocalProvider(provider)) return free
  const preset = pricedPreset(provider, model)
  return preset?.tiers?.findLast((tier) => inputTokens > tier.above)?.price ?? preset?.price ?? fallback
}

export function normalizeModelKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim()
  return /^[A-Za-z0-9._~+/|-]{8,2048}={0,2}$/.test(key) ? key : undefined
}

export interface KeyRecognition {
  provider: ProviderId | null
  candidates: ProviderId[]
}

export function identifyModelKey(key: string): KeyRecognition {
  const known: [RegExp, ProviderId][] = [
    [/^sk-ant-[A-Za-z0-9_-]+$/, 'anthropic'],
    [/^sk-or-[A-Za-z0-9_-]+$/, 'openrouter'],
    [/^AIza[A-Za-z0-9_-]+$/, 'gemini'],
    [/^sk-(?:proj|svcacct)-[A-Za-z0-9_-]+$/, 'openai'],
    [/^[A-Za-z0-9]{3,}\.[A-Za-z0-9]{3,}$/, 'glm'],
  ]
  const provider = known.find(([pattern]) => pattern.test(key))?.[1] ?? null
  if (provider) return { provider, candidates: [] }
  if (key.startsWith('sk-')) return { provider: null, candidates: ['deepseek', 'qwen', 'kimi', 'siliconflow'] }
  // 这两种只有来源线索。先由学生确认，再发送。
  if (key.startsWith('AQ.')) return { provider: null, candidates: ['gemini'] }
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key)) return { provider: null, candidates: ['doubao'] }
  return { provider: null, candidates: [] }
}
