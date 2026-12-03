// llm 模块的对外导出
export {
  createLlmClient,
  createLlmBudget,
  completionCacheKey,
  cacheScope,
  jsonCacheKey,
  wireThinking,
  budgetMessage,
  isBudgetMessage,
  maskKey,
  BudgetExceededError,
  LlmHttpError,
  LlmValidationError,
  LlmStreamError,
  type CacheConnection,
  type CacheScope,
  type ChatJsonRequest,
  type ChatStreamMessage,
  type ChatStreamRequest,
  type ChatStreamResult,
  type LlmStreamClient,
  type CreateLlmClientOptions,
  type LlmClientExt,
  type LlmBudget,
  type ThinkingMode,
  type UsageRecord,
} from './client.ts'
export { type ChatMessage, type DetailedUsage, type Protocol } from './protocol.ts'
export { PROVIDERS, hasKnownPrice, identifyModelKey, isProviderId, modelPreset, modelPrice, normalizeModelKey, providerPreset, type KeyRecognition, type ProviderId } from './providers.ts'
export { LOCAL_PROVIDERS, isLocalProvider, type LocalProvider } from './providers.ts'
export { discoverLocalModels, localModelName, type LocalModel } from './local.ts'
export { preparePointMerge, repeatedQuestions } from './dedup.ts'
export { extractJson, JsonExtractError } from './json.ts'
export { FileCache, sha256, type CacheEntry } from './cache.ts'
export { readSse } from './sse.ts'
export {
  DEFAULT_PRICES,
  FALLBACK_PRICE,
  RESERVE_OUTPUT_TOKENS,
  USD_TO_CNY,
  costYuan,
  isDeepseekPeak,
  roughTokens,
  yuanText,
  type ModelPrice,
  type TokenCounts,
} from './pricing.ts'
