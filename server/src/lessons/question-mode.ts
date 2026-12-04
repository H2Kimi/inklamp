import { llm } from '@exam/core'
import { supportsDeepSeekRelayThinking } from '@exam/core/llm/client.ts'
import type { AppContext } from '../context.ts'
import { currentModelSettings } from '../model-key.ts'

export type QuestionMode = 'baseline' | 'whole' | 'separate'

/** 走查在独立课堂上指定对照组，正式课堂采用实测选定的配置。 */
export const questionTrials = new WeakMap<AppContext, QuestionMode>()
export function classroomRelayThinking(ctx: AppContext) {
  return ctx.llmInfo.provider === 'custom' && supportsDeepSeekRelayThinking('custom', currentModelSettings(ctx)?.protocol, ctx.llmInfo.model)
}
export function questionMode(ctx: AppContext, needsQuestion: boolean, relayThinking: boolean): QuestionMode {
  const provider = ctx.llmInfo.provider
  if (!needsQuestion || !provider || (!relayThinking && llm.providerPreset(provider).thinking !== 'deepseek')) return 'baseline'
  return questionTrials.get(ctx) ?? 'whole'
}
