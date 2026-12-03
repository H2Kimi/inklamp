/**
 * 路由共用的上下文和小工具。
 */
import type { Context } from 'hono'
import type { LlmClient } from '@exam/core'
import type { ServerConfig } from './config.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'
import type { JobRunner } from './jobs.ts'
import type { LlmEnvInfo } from './llm.ts'
import { type Course, getCourse } from './repo.ts'

export interface AppContext {
  config: ServerConfig
  db: Db
  jobs: JobRunner
  now: () => Date
  llm: () => LlmClient | null
  /** 换模型客户端（测试用） */
  setLlm: (c: LlmClient | null) => void
  llmInfo: LlmEnvInfo
  token: string
}

export function courseOr404(ctx: AppContext, id: string): Course {
  const c = getCourse(ctx.db, id)
  if (!c) throw new ApiError(404, '课程不存在')
  return c
}

/** 读 JSON 请求体；空请求体当作 {} */
export async function jsonBody(c: Context): Promise<unknown> {
  const text = await c.req.text()
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError(400, '请求体不是合法的 JSON')
  }
}

/** 读 multipart 表单 */
export async function formBody(c: Context): Promise<FormData> {
  const ct = c.req.header('content-type') ?? ''
  if (!ct.toLowerCase().startsWith('multipart/form-data')) throw new ApiError(400, '要用 multipart/form-data 上传')
  try {
    return await c.req.formData()
  } catch {
    throw new ApiError(400, '上传内容解析失败')
  }
}

export function formFiles(form: FormData, field = 'file'): File[] {
  return form.getAll(field).filter((f): f is File => typeof f !== 'string')
}

export function formString(form: FormData, field: string): string | undefined {
  const v = form.get(field)
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
}
