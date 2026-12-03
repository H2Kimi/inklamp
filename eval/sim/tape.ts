// 保存每次模型的原始回答。输入含完整上下文的指纹，既能发现提示词漂移，也不用反复存整节课。
import { createHash } from 'node:crypto'
import { llm } from '@exam/core'
import { MAX_OUTPUT, type LiveClient } from '../tape.ts'
import { flash, livePrice, type Selection } from '../live.ts'

type Role = 'teacher' | 'student' | 'judge' | 'factJudge'
export const SIM_OUTPUT = 8192
interface Connection { selection: Selection; client?: LiveClient }
export interface Call {
  role: Role
  step: string
  version: string
  input: string
  response: unknown
  usage: llm.DetailedUsage
  yuan: number
  cached: boolean
  outputLimit?: number
}
type Request = llm.ChatStreamRequest | llm.ChatJsonRequest<unknown>
export class ClassTape {
  calls: Call[]
  private cursor = 0
  error?: Error
  private previous: Call[]
  private classroom: Connection
  private reviewer: Connection
  lastText?: string

  constructor(calls: Call[], live?: LiveClient, previous: Call[] = [], selection = flash, reviewer?: Connection) {
    this.previous = [...previous]
    this.calls = calls
    this.classroom = { selection, client: live }
    this.reviewer = reviewer ?? this.classroom
  }

  private async exchange(role: Role, req: Request, { selection, client: live }: Connection): Promise<Call> {
    const model = req.model ?? selection.model
    if (model !== selection.model) throw new Error('请求型号与本次选定的型号不同')
    const maxTokens = Math.min(req.maxTokens ?? MAX_OUTPUT, selection.provider === 'openai' ? SIM_OUTPUT : MAX_OUTPUT)
    const options = { model, maxTokens, thinking: req.thinking ?? 'disabled' as const }
    const stream = 'messages' in req
    const input = createHash('sha256').update(JSON.stringify([role, req.step, req.promptVersion, options, req.temperature,
      req.system, stream ? ['正文', req.messages] : ['结构化', req.user]])).digest('hex')
    const fingerprint = (limit?: number) => limit === undefined ? input : createHash('sha256').update(input + '/' + limit).digest('hex')
    const matches = (e: Call) => e.role === role && e.step === req.step && e.version === req.promptVersion &&
      (e.outputLimit === undefined || role === 'judge' && e.outputLimit === 384 && maxTokens > e.outputLimit) &&
      e.input === fingerprint(e.outputLimit)
    function verifyModel(entry: Call) {
      const actual = entry.usage.model
      if (selection.provider === 'openai' && actual !== model &&
          !(actual.startsWith(model + '-') && /^\d{4}-\d{2}-\d{2}$/.test(actual.slice(model.length + 1)))) {
        throw new Error(`第 ${req.step} 步返回的型号与录制设置不符`)
      }
      return entry
    }
    if (!live) {
      const e = this.calls[this.cursor++]
      if (!e || !matches(e)) {
        this.error = new Error(`录制过期或缺失（${req.step}，第 ${this.cursor} 次调用），请重新录制`)
        throw this.error
      }
      return verifyModel(e)
    }
    // 同一指纹的失败原答和后续重试按原顺序复用，重录时仍通过真实课堂逐次校验。
    const same = this.previous.findIndex(matches)
    if (same >= 0) {
      const [prior] = this.previous.splice(same, 1)
      const entry = verifyModel({ ...prior, cached: true })
      this.calls.push(entry)
      this.cursor++
      return entry
    }
    // 本地缓存和回放使用同一组输入，调整采样参数也要重新取答案。
    // 产品请求重写时，每次取独立样本；同一次重写在下次录制时可按指纹复用。
    const repeat = req.noCache ? ':重写' + (1 + this.calls.filter(c => c.input === input).length) : ''
    let outputLimit: number | undefined
    const take = () => {
      const generation = { ...options, noCache: false, maxTokens: outputLimit ?? maxTokens,
        promptVersion: `${req.promptVersion}:${fingerprint(outputLimit)}${repeat}` }
      return stream ? live.chatStream({ ...req, ...generation, onDelta: undefined }) :
        live.chatJson({ ...req, ...generation, validate: x => x })
    }
    let result
    try { result = await take() } catch (error) {
      // 只在长输出的费用预留已被拦下时试一次短审阅。仍需审到每轮、给足依据，实际参数随原答封存。
      if (role !== 'judge' || maxTokens <= 384 || !(error instanceof Error) || !/下一次请求可能超过|这次要用的额度不够/.test(error.message)) throw error
      outputLimit = 384
      result = await take()
    }
    if ('finishReason' in result && result.finishReason !== 'stop') throw new Error('模型正文未录完整')
    const { promptTokens, completionTokens } = result.usage
    if (![promptTokens, completionTokens].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('缺少模型用量，停止录制')
    const entry = { role, step: req.step, version: req.promptVersion, input: fingerprint(outputLimit), ...(outputLimit ? { outputLimit } : {}), response: 'text' in result ? result.text : result.data,
      usage: result.usage, cached: result.cached,
      yuan: result.cached ? llm.costYuan(result.usage, livePrice(selection)) : result.costYuan }
    this.calls.push(verifyModel(entry))
    this.cursor++
    return entry
  }

  client(role: Role) {
    const connection = role === 'judge' || role === 'factJudge' ? this.reviewer : this.classroom
    return {
      chatJson: async <T>(req: llm.ChatJsonRequest<T>) => {
        let user = req.user, costYuan = 0, cached = true
        const reasons: string[] = []
        const total = { promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0 }
        for (let attempt = 0; ; attempt++) {
          const e = await this.exchange(role, { ...req, user }, connection)
          total.promptTokens += e.usage.promptTokens
          total.completionTokens += e.usage.completionTokens
          total.cachedPromptTokens += e.usage.cachedPromptTokens ?? 0
          if (connection.client && !e.cached) { costYuan += e.yuan; cached = false }
          try {
            return { data: req.validate(e.response), usage: { ...total, model: e.usage.model }, cached, costYuan }
          } catch (error) {
            // 老师的小结按产品校验退回重写，失败的原回答也逐次入带，回放仍跑同一个校验器。
            if (role !== 'teacher' || typeof req.user !== 'string') throw error
            const reason = error instanceof Error ? error.message : '格式不符合要求'
            reasons.push(reason)
            if (attempt >= 2) throw Object.assign(new llm.LlmValidationError(req.step, reasons), { costYuan })
            user = `${user}\n第 ${attempt + 1} 次的输出：${JSON.stringify(e.response)}\n校验意见：${reason}。请按最初的结构重新输出完整的顶层对象。字符串中的反斜杠须正确转义，公式也可用普通字符表达。`
          }
        }
      },
      chatStream: async (req: llm.ChatStreamRequest): Promise<llm.ChatStreamResult> => {
        const e = await this.exchange(role, req, connection)
        if (typeof e.response !== 'string' || !e.response) throw new Error('老师的录制缺少正文')
        this.lastText = e.response
        // 每次用相同的小块送入真实流解析器，包括跨块的 META 标记。
        for (let i = 0; i < e.response.length; i += 17) req.onDelta?.(e.response.slice(i, i + 17))
        return { text: e.response, usage: e.usage, cached: !connection.client || e.cached, costYuan: connection.client && !e.cached ? e.yuan : 0,
          finishReason: 'stop', firstTokenMs: null, ms: 0 }
      },
    }
  }

  finish() {
    if (this.error) throw this.error
    if (this.cursor !== this.calls.length) throw new Error('录制中有未使用的调用，请复核场景并重新录制')
  }
}
