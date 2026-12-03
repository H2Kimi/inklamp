/**
 * 模型单价（元 / 百万 tokens），用来估算花费、执行 budgetYuan 上限。
 * 默认按 DeepSeek 官网 2026-12 的「峰时」价（偏保守）；闲时（北京时间工作日 9–12、14–18 点以外）是半价。
 * 实际花费以 GET /user/balance 的差额为准，这里只是估算。
 */

export interface ModelPrice {
  /** 输入命中服务端缓存 */
  inputHit: number
  /** 输入未命中缓存 */
  inputMiss: number
  /** 创建 5 分钟缓存；未单列时按普通输入计价 */
  inputWrite?: number
  /** 创建 1 小时缓存 */
  inputWrite1h?: number
  /** 输出（含思考 tokens） */
  output: number
}

// 2026-12-02 查阅，使用峰时价：https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  'deepseek-flash': { inputHit: 0.04, inputMiss: 2, output: 8 },
  'deepseek-v4-pro': { inputHit: 0.3, inputMiss: 9, output: 27 },
}

// 2026-12-02 查阅，中国外汇交易中心 12 月 1 日美元中间价；12 月 2 日中间价未核实。
// https://www.chinamoney.com.cn/chinese/bkccpr/index.html?tab=2
export const USD_TO_CNY = 6.7069

/**
 * 价格表里查不到的型号（中转站的陌生型号、改过名的型号）按这个价估：取预设里最贵的一档（Kimi K3 的 ¥20 / ¥100），
 * 不算缓存折扣，写缓存按 1.25 倍和 2 倍。宁高勿低，但不能高到一次读卷子就超过默认上限（M2 之前是 ¥60 / ¥200）。
 * 实际花费以服务商账单为准。
 */
export const FALLBACK_PRICE: ModelPrice = { inputHit: 20, inputMiss: 20, inputWrite: 25, inputWrite1h: 40, output: 100 }

/**
 * 每次请求最多按这么多输出 token 预留额度。按 max_tokens 用满预留时，读卷子（16384）光预留就要 ¥0.13（DeepSeek）
 * 到 ¥1.6（兜底价），「才花 3 分钱、上限 1.5 毛」也会被拦。实际结算多退少补，上限只在发请求前检查。
 */
export const RESERVE_OUTPUT_TOKENS = 4096

/** 给学生看的金额：¥2、¥0.5、¥0.13；大于 0 但不到 1 分写「不到 ¥0.01」 */
export function yuanText(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '¥0'
  if (n < 0.005) return '不到 ¥0.01'
  return `¥${n.toFixed(2).replace(/\.?0+$/, '')}`
}

export interface TokenCounts {
  promptTokens: number
  completionTokens: number
  cachedPromptTokens?: number
  cacheWriteTokens?: number
  cacheWrite1hTokens?: number
}

export function costYuan(t: TokenCounts, price: ModelPrice): number {
  const hit = Math.min(t.cachedPromptTokens ?? 0, t.promptTokens)
  const write = Math.min(t.cacheWriteTokens ?? 0, t.promptTokens - hit)
  const write1h = Math.min(t.cacheWrite1hTokens ?? 0, write)
  const miss = t.promptTokens - hit - write
  return (hit * price.inputHit + miss * price.inputMiss + (write - write1h) * (price.inputWrite ?? price.inputMiss)
    + write1h * (price.inputWrite1h ?? price.inputWrite ?? price.inputMiss) + t.completionTokens * price.output) / 1e6
}

/** DeepSeek 的峰谷判断：北京时间周一到周五 9–12、14–18 点为峰时（不含法定节假日，这里不判断节假日） */
export function isDeepseekPeak(at: Date): boolean {
  const bj = new Date(at.getTime() + 8 * 3600_000)
  const day = bj.getUTCDay()
  if (day === 0 || day === 6) return false
  const h = bj.getUTCHours()
  return (h >= 9 && h < 12) || (h >= 14 && h < 18)
}

/** 粗估一段文字的 token 数（中文约 1 字 1 token、英文约 4 字符 1 token），只用于预算预检 */
export function roughTokens(text: string): number {
  let n = 0
  for (const ch of text) n += ch.charCodeAt(0) > 0x2e80 ? 1 : 0.3
  return Math.ceil(n)
}
