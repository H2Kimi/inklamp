/** 测试用假客户端：按顺序返回预设的原始 JSON，并真的跑一遍 validate，记下每次请求 */
import type { LlmClient, LlmJsonRequest } from '../types.ts'

export function fakeLlm(raws: unknown[]) {
  const reqs: (LlmJsonRequest<unknown> & { thinking?: string })[] = []
  const llm: LlmClient = {
    async chatJson<T>(req: LlmJsonRequest<T>) {
      reqs.push(req as LlmJsonRequest<unknown>)
      if (raws.length === 0) throw new Error('假客户端没有更多回复')
      const raw = raws.shift()
      return {
        data: req.validate(raw),
        usage: { promptTokens: 1, completionTokens: 1, model: 'fake' },
        cached: false,
        costYuan: 0,
      }
    },
  }
  return { llm, reqs }
}
