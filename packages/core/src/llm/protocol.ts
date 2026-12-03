import type { LlmContentPart, LlmUsage } from '../types.ts'
import type { TokenCounts } from './pricing.ts'
import type { ProviderId } from './providers.ts'

export type Protocol = 'openai' | 'anthropic'
export type ChatMessage = { role: 'user' | 'assistant'; content: string | LlmContentPart[] }
export type DetailedUsage = LlmUsage & TokenCounts & { provider?: ProviderId }

type Counts = Omit<DetailedUsage, 'model' | 'provider'> & { reasoningTokens: number }
type ResponseData = {
  model?: string
  content: string
  finishReason?: string
  counts?: Partial<Counts>
  done?: boolean
}

export const ANTHROPIC_VERSION = '2023-06-01'

export function wireHeaders(protocol: Protocol, key: string): Record<string, string> {
  return protocol === 'anthropic'
    ? { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION, 'Content-Type': 'application/json' }
    : { ...(key && { Authorization: `Bearer ${key}` }), 'Content-Type': 'application/json' }
}

export function wireMessages(protocol: Protocol, system: string, messages: ChatMessage[], cacheSystem: boolean) {
  if (protocol === 'openai') {
    return {
      messages: [{ role: 'system', content: system }, ...messages.map(({ role, content }) => ({ role, content: userContent(content, protocol) }))],
    }
  }
  // Anthropic Messages、图像及缓存，2026-12-02 查阅：
  // https://platform.claude.com/docs/en/api/messages/create
  // https://platform.claude.com/docs/en/build-with-claude/prompt-caching
  return {
    ...(system && { system: cacheSystem ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : system }),
    messages: messages.map(({ role, content }) => ({ role, content: userContent(content, protocol) })),
  }
}

function userContent(parts: string | LlmContentPart[], protocol: Protocol) {
  if (typeof parts === 'string') return parts
  return parts.map((part) => {
    if (part.type === 'text') return { type: 'text', text: part.text }
    return protocol === 'anthropic'
      ? { type: 'image', source: { type: 'base64', media_type: part.mime, data: part.base64 } }
      : { type: 'image_url', image_url: { url: `data:${part.mime};base64,${part.base64}` } }
  })
}

function tokenCount(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined
}

function openAiCounts(u: any): Partial<Counts> | undefined {
  if (!u || typeof u !== 'object') return undefined
  const prompt = tokenCount(u.prompt_tokens)
  const completion = tokenCount(u.completion_tokens)
  const hit = tokenCount(u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens)
  const writes = tokenCount(u.prompt_tokens_details?.cache_write_tokens)
  const reasoning = tokenCount(u.completion_tokens_details?.reasoning_tokens)
  return {
    ...(prompt !== undefined && { promptTokens: prompt }),
    ...(completion !== undefined && { completionTokens: completion }),
    ...(hit !== undefined && { cachedPromptTokens: hit }),
    ...(writes !== undefined && { cacheWriteTokens: writes }),
    ...(reasoning !== undefined && { reasoningTokens: reasoning }),
  }
}

function anthropicCounts(u: any, previous?: Partial<Counts>): Partial<Counts> | undefined {
  if (!u || typeof u !== 'object') return undefined
  const oldInput = previous?.promptTokens === undefined ? undefined
    : previous.promptTokens - (previous.cachedPromptTokens ?? 0) - (previous.cacheWriteTokens ?? 0)
  const input = tokenCount(u.input_tokens) ?? oldInput
  const output = tokenCount(u.output_tokens)
  const read = tokenCount(u.cache_read_input_tokens) ?? previous?.cachedPromptTokens
  const write = tokenCount(u.cache_creation_input_tokens) ?? previous?.cacheWriteTokens
  const write1h = tokenCount(u.cache_creation?.ephemeral_1h_input_tokens)
  return {
    ...(input !== undefined && { promptTokens: input + (read ?? 0) + (write ?? 0) }),
    ...(read !== undefined && { cachedPromptTokens: read }),
    ...(write !== undefined && { cacheWriteTokens: write }),
    ...(write1h !== undefined && { cacheWrite1hTokens: write1h }),
    ...(output !== undefined && { completionTokens: output }),
  }
}

function stopReason(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  if (raw === 'end_turn' || raw === 'stop_sequence') return 'stop'
  return raw === 'max_tokens' || raw === 'model_context_window_exceeded' ? 'length' : raw
}

const asText = (raw: unknown) => typeof raw === 'string' ? raw : ''

export function readCompletion(protocol: Protocol, data: any): ResponseData | undefined {
  const model = asText(data?.model) || undefined
  if (protocol === 'anthropic') {
    if (data?.type !== 'message' || !Array.isArray(data.content)) return undefined
    const content = data.content.filter((block: any) => block?.type === 'text').map((block: any) => asText(block.text)).join('')
    return { model, content, finishReason: stopReason(data.stop_reason), counts: anthropicCounts(data.usage) }
  }
  const choice = data?.choices?.[0]
  if (!choice) return undefined
  return { model, content: asText(choice.message?.content), finishReason: stopReason(choice.finish_reason), counts: openAiCounts(data.usage) }
}

// Anthropic 的结束用量按字段累计，输出计数覆盖 message_start 的初值。2026-12-02 查阅：
// https://platform.claude.com/docs/en/build-with-claude/streaming
export function readCompletionEvent(protocol: Protocol, data: any, previous?: Partial<Counts>): ResponseData {
  if (protocol === 'anthropic') {
    switch (data?.type) {
      case 'message_start': return { content: '', model: asText(data.message?.model), counts: anthropicCounts(data.message?.usage) }
      case 'content_block_start': return { content: data.content_block?.type === 'text' ? asText(data.content_block.text) : '' }
      case 'content_block_delta': return { content: data.delta?.type === 'text_delta' ? asText(data.delta.text) : '' }
      case 'message_delta': return { content: '', finishReason: stopReason(data.delta?.stop_reason), counts: anthropicCounts(data.usage, previous) }
      case 'message_stop': return { content: '', done: true }
      default: return { content: '' }
    }
  }
  const choice = data?.choices?.[0]
  return {
    content: asText(choice?.delta?.content), model: asText(data?.model),
    finishReason: stopReason(choice?.finish_reason), counts: openAiCounts(data?.usage),
  }
}
