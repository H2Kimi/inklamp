/**
 * 这个错误是不是「没接上 AI / Key 用不了」「模型看不了图片」（纯函数，没有运行时依赖，web/tests/settings.test.ts 测它）。
 * 先看错误响应里的 needKey / needVision 字段，再看文字；文字不锚定开头：任务失败时后端写成
 * 「读卷子：线代A.docx失败：Key 无效或没有权限…」「识别第 1 页失败：…」，步骤名在前面。
 */
const messageOf = (error: unknown) => (typeof error === 'string' ? error : error instanceof Error ? error.message : '')
const dataOf = (error: unknown) => (error instanceof Error ? ((error as { data?: unknown }).data as Record<string, unknown> | null | undefined) : undefined)

export function modelKeyRequired(error: unknown): boolean {
  if (dataOf(error)?.needKey === true) return true
  return /(没有模型 Key|需要模型 Key|模型 Key 无效|Key 无效或没有权限)/.test(messageOf(error))
}

export function modelVisionRequired(error: unknown): boolean {
  if (dataOf(error)?.needVision === true) return true
  return /(不能识别图片|看不了图片|没有看图模型|不支持图片)/.test(messageOf(error))
}
