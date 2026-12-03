// 每一步一份录制。同一步内共用系统提示词，图片只留能对回公开原件的指纹。
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { LlmClient, LlmContentPart, LlmUsage, llm } from '@exam/core'

export const MODEL = 'deepseek-flash'
export const MAX_OUTPUT = 1800

type Content = string | ({ type: 'text'; text: string } | { type: 'image'; mime: string; sha256: string })[]
interface Request {
  caseId: string
  step: string
  version: string
  kind: 'json' | 'text'
  model: string
  system: string
  messages: { role: string; content: Content }[]
  maxTokens: number
  thinking: llm.ThinkingMode
  temperature?: number
}
interface Entry {
  request: Request
  response: unknown
  usage: LlmUsage
  yuan: number
  ms: number
}

export interface Recording {
  format: 1
  model?: string
  systems: Record<string, string>
  calls: Entry[]
}
export const emptyRecording = (): Recording => ({ format: 1, systems: {}, calls: [] })
export type LiveClient = Pick<llm.LlmClientExt, 'chatJson' | 'chatStream'>

function publicContent(content: string | LlmContentPart[]): Content {
  if (typeof content === 'string') return content
  return content.map(p => p.type === 'text' ? { type: 'text', text: p.text } : {
    type: 'image', mime: p.mime, sha256: createHash('sha256').update(Buffer.from(p.base64, 'base64')).digest('hex'),
  })
}

export type Model = LlmClient & { text(req: llm.ChatStreamRequest): Promise<string> }
type Input = llm.ChatJsonRequest<unknown> | llm.ChatStreamRequest

export class Tape {
  recording: Recording
  private live?: LiveClient
  private cursor = 0
  private error?: Error
  private previous?: Recording
  private reused = new WeakSet<Entry>()

  constructor(recording: Recording, live?: LiveClient, model?: string, previous?: Recording) {
    if (recording.format !== 1 || !Array.isArray(recording.calls) || !recording.systems) {
      throw new Error('录制格式有变，请用 npm run eval:record 重新录制')
    }
    this.recording = recording
    if (live && model && model !== MODEL) recording.model = model
    this.live = live
    if (previous?.format === 1 && Array.isArray(previous.calls) && previous.systems) this.previous = previous
  }

  forCase(caseId: string): Model {
    return {
      chatJson: async <T>(req: llm.ChatJsonRequest<T>) => {
        const e = await this.exchange(caseId, req)
        try {
          const cached = !this.live || this.reused.has(e)
          return { data: req.validate(e.response), usage: e.usage, cached, costYuan: cached ? 0 : e.yuan }
        } catch {
          throw this.fail(`${caseId} 的回复未通过当前校验（${req.step}），请复核录制与解析器`)
        }
      },
      text: async req => {
        const e = await this.exchange(caseId, req)
        if (typeof e.response !== 'string') throw this.fail(`${caseId} 的正文损坏`)
        return e.response
      },
    }
  }

  // 产品的分类和粒度补救允许降级。评测里的缺录、过期、网络失败必须传到退出码。
  private fail(message: string) {
    this.error ??= new Error(message)
    return this.error
  }

  finish() {
    if (this.error) throw this.error
    if (this.cursor !== this.recording.calls.length) {
      throw this.fail('录制过期：当前步骤没有用完原有调用，请用 npm run eval:record 重新录制')
    }
  }

  private async exchange(caseId: string, req: Input): Promise<Entry> {
    if (this.error) throw this.error
    const system = createHash('sha256').update(req.system).digest('hex')
    const text = 'messages' in req
    const messages = text ? req.messages : [{ role: 'user', content: req.user }]
    const maxTokens = Math.min(req.maxTokens ?? MAX_OUTPUT, MAX_OUTPUT)
    const selected = this.recording.model ?? MODEL
    const model = req.model ?? selected
    if (model !== selected) throw this.fail('录制过期：请求型号与本次选定的型号不同')
    const thinking = req.thinking ?? 'disabled'
    const request: Request = {
      caseId, step: req.step, version: req.promptVersion, kind: text ? 'text' : 'json', model, system,
      messages: messages.map(m => ({ role: m.role, content: publicContent(m.content) })),
      maxTokens, thinking, ...(req.temperature !== undefined && { temperature: req.temperature }),
    }
    if (!this.live) {
      const e = this.recording.calls[this.cursor++]
      if (!e || !isDeepStrictEqual(e.request, request) || this.recording.systems[system] !== req.system) {
        throw this.fail(`录制过期：${caseId} / ${req.step} 的调用、版本或提示词已变，请用 npm run eval:record 重新录制`)
      }
      return e
    }
    const prior = this.previous?.calls[this.cursor]
    if (prior && this.previous?.systems[system] === req.system && isDeepStrictEqual(prior.request, request)) {
      // 复用相同样本的现场证据，保留首次测得的真实耗时和用量。
      this.recording.systems[system] = req.system
      this.recording.calls.push(prior)
      this.reused.add(prior)
      this.cursor++
      return prior
    }
    const start = performance.now()
    try {
      const options = { model, maxTokens, thinking }
      const result = text
        ? await this.live.chatStream({ ...req, ...options, noCache: true })
        : await this.live.chatJson({ ...req, ...options, validate: (raw: unknown) => raw })
      if (result.cached || ('finishReason' in result && result.finishReason !== 'stop')) {
        throw new Error('没有取得完整的现场回复')
      }
      const { promptTokens, completionTokens, cachedPromptTokens, model: actualModel } = result.usage
      if (!Number.isSafeInteger(promptTokens) || promptTokens <= 0 || !Number.isSafeInteger(completionTokens) || completionTokens <= 0) {
        throw new Error('服务商未返回完整用量，已停止后续请求')
      }
      const entry: Entry = {
        request, response: 'text' in result ? result.text : result.data,
        usage: { model: actualModel, promptTokens, completionTokens, ...(cachedPromptTokens !== undefined && { cachedPromptTokens }) },
        yuan: result.costYuan, ms: Math.round(performance.now() - start),
      }
      this.recording.systems[system] = req.system
      this.recording.calls.push(entry)
      this.cursor++
      return entry
    } catch (e) {
      throw this.fail(`${caseId} / ${req.step} 录制失败：${e instanceof Error ? e.message : '没有收到回复'}`)
    }
  }
}
