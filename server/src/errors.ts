/** 带 HTTP 状态码的业务错误；message 是给用户看的中文；extra 会合进错误响应（例如 { needKey: true }） */
export class ApiError extends Error {
  status: number
  extra?: Record<string, unknown>
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    if (extra) this.extra = extra
  }
}

export function fail(status: number, message: string): never {
  throw new ApiError(status, message)
}

/** 没配模型 Key 时课堂和助教的统一报错：503 { error, needKey: true }。Key 在设置页填写、保存后立即生效，不用重启 */
export const NEED_KEY_MESSAGE = '需要模型 Key：到设置页填写'

/** 模型服务回 401：Key 来自环境变量时设置页改不了，要说清楚在哪里改 */
export function invalidKeyMessage(source?: 'environment' | 'saved' | 'none'): string {
  return source === 'environment'
    ? '模型 Key 无效（401）：Key 来自环境变量 DEEPSEEK_API_KEY，改好后重启 Inklamp'
    : '模型 Key 无效（401）：到设置页重新填写'
}

export function needKey(): never {
  throw new ApiError(503, NEED_KEY_MESSAGE, { needKey: true })
}
