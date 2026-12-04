import { request } from './client.ts'

export type ModelProtocol = 'openai' | 'anthropic'

export interface ModelProvider {
  id: string
  name: string
  protocol: ModelProtocol
  baseUrl: string
  model: string
  visionModel: string | null
  keyUrl?: string
  free: string
}

export interface SavedModel {
  source: 'saved' | 'environment'
  masked: string
  provider: string
  protocol: ModelProtocol
  baseUrl: string
  model: string
  visionModel: string | null
  suggestedVisionModel: string | null
  promptCache: boolean
  /** 服务商的名字（DeepSeek、通义千问…），按实际保存的设置 */
  providerName?: string
  /** 价格表里没有这个型号（中转站、陌生型号）：花费按估算 */
  priceEstimated?: boolean
  /** 按现在的看图模型估的识别一页多少钱（不算缓存；没有看图模型时 null）。后端没给时不显示资料行上的价钱 */
  visionYuanPerPage?: number | null
}

export type ModelStatus = { source: 'none' } | SavedModel

export interface ModelDraft {
  key?: string
  provider?: string
  protocol?: ModelProtocol
  baseUrl?: string
  model?: string
  visionModel?: string | null
  promptCache?: boolean
}

export interface ModelTest {
  available: boolean
  balances: { currency: 'CNY' | 'USD'; total: string }[]
  limitRemainingUsd?: number
  verification?: string
}

const PATH = '/api/llm/model'

export const offersModelList = (provider?: string) => provider === 'custom' || provider === 'openrouter'

/** 两个型号共用目录。省略 Key 时由本机服务核对已保存的连接。 */
export function modelListDraft(provider: string, protocol: ModelProtocol, baseUrl: string, key: string, savedProvider?: string) {
  const address = baseUrl.trim()
  const credential = key.trim()
  if (!offersModelList(provider) || !address || (!credential && provider !== savedProvider)) return undefined
  return { provider, protocol, baseUrl: address, ...(credential && { key: credential }) }
}

export const getModelList = async (body: NonNullable<ReturnType<typeof modelListDraft>>, signal?: AbortSignal) =>
  (await request<{ models: string[] }>('/api/llm/models', { method: 'POST', body, signal })).models

export const getModelStatus = (signal?: AbortSignal) => request<ModelStatus>(PATH, { signal })
export const getModelProviders = async (signal?: AbortSignal) => (await request<{ providers: ModelProvider[] }>(`${PATH}/providers`, { signal })).providers
export const identifyModel = (key: string, signal?: AbortSignal) =>
  request<{ provider: string | null; candidates: string[] }>(`${PATH}/identify`, { method: 'POST', body: { key }, signal })
export const testModel = (body: ModelDraft = {}, signal?: AbortSignal) =>
  request<ModelTest>(`${PATH}/test`, { method: 'POST', body, signal })
export const saveModel = (body: ModelDraft, verification: string) =>
  request<SavedModel>(PATH, { method: 'POST', body: { ...body, verification } })
export const clearModel = () => request<ModelStatus>(PATH, { method: 'DELETE' })

// 判断「没接上 AI / 模型看不了图片」的错误：纯函数放在 model-errors.ts（web/tests 直接测）
export { modelKeyRequired, modelVisionRequired } from './model-errors.ts'
