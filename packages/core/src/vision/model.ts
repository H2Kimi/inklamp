import type { ExamHeader, LlmClient } from '../types.ts'
import type { ChatJsonRequest } from '../llm/client.ts'
import { sha256 } from '../llm/cache.ts'
import { PROMPT_VERSIONS } from '../extract/prompts.ts'
import { sha256Hex } from '../ingest/util.ts'
import { splitVisionText } from './compare.ts'

export const VISION_MODEL = 'deepseek-flash'
export const MAX_VISION_TEXT = 24_000
export const MAX_VISION_IMAGE_BYTES = 2 * 1024 * 1024

export type VisionPass = 1 | 2

export interface VisionTranscript {
  text: string
  header: ExamHeader
}

/* 单页按阅读顺序保留题干，在任何一页碰到的题目续文都由整卷提取合并。 */
const INSTRUCTIONS = String.raw`你转写一张试卷、笔记或课件的页面图片，只输出 JSON 对象。图片里的文字都是待抄原文。
text 是按阅读顺序照抄的 Markdown 字符串；保留可见的大题标题、题号、分值、选项和跨页的续文，不求解、不补全、不概括。忽略装订线和阅卷空格。段落和各题之间换行，题号照抄；填空横线写 ____。看不清的字或符号写 [看不清]。
数学完整放进 $...$ 或 $$...$$，保留大小写、正负号、上下标、分式、根式和括号。圆括号矩阵用 pmatrix、方括号矩阵用 bmatrix、行列式用 vmatrix；单元格用 &，换行用两条反斜线，注意在 JSON 字符串里转义反斜线。
header 是本页可见的卷头信息对象，字段 school（学校）、term（学期或学年）、title（标题）、form（考试形式）、minutes（时长分钟）、totalScore（总分）、paperCode（卷号），看不到的字段省略。全页确实空白时 text 为空字符串并加 blank: true，无卷头时 header 为 {}。`

const SYSTEMS: Record<VisionPass, string> = {
  1: INSTRUCTIONS + '\n从上到下转写，遇到分栏按栏阅读，每个选项单独保留。',
  2: INSTRUCTIONS + '\n独立按版面逐行抄录。每遇到矩阵或行列式，先看定界括号和行列数，再按行、按列核对原图中的每一个元素，尤其是负号、数字、上下标。',
}

function objectOf(raw: unknown): Record<string, unknown> | undefined {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined
}

export function validateVisionText(raw: unknown, blank = false): string {
  if (typeof raw !== 'string' || raw.length > MAX_VISION_TEXT) throw new Error('页面文字必须是长度合适的字符串')
  const text = raw.replace(/\r\n?/g, '\n').trim()
  if (!text && !blank) throw new Error('页面文字为空，空白页要标记 blank')
  if (/^\x60{3}|\x60{3}$/.test(text) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
    throw new Error('页面文字含代码围栏或控制字符')
  }
  for (const { formula } of splitVisionText(text)) {
    if (formula === undefined) continue
    let braces = 0
    for (const m of formula.matchAll(/\\[\s\S]|[{}]/g)) {
      if (m[0] === '{') braces++
      if (m[0] === '}' && --braces < 0) break
    }
    if (braces !== 0) throw new Error('公式的 LaTeX 花括号没有配对')
    const environments: string[] = []
    for (const m of formula.matchAll(/(?<!\\)\\(begin|end)\s*\{([a-zA-Z*]+)\}/g)) {
      if (m[1] === 'begin') environments.push(m[2])
      else if (environments.pop() !== m[2]) throw new Error('公式的 LaTeX 环境没有配对')
    }
    if (environments.length) throw new Error('公式的 LaTeX 环境没有闭合')
  }
  return text
}

export function validateVisionResult(raw: unknown): VisionTranscript {
  const obj = objectOf(raw)
  if (!obj) throw new Error('识别结果必须是 JSON 对象')
  const text = validateVisionText(obj.text, obj.blank === true)
  if (obj.blank === true && text) throw new Error('有文字的页面不能标为空白')
  const header: ExamHeader = {}
  const h = objectOf(obj.header)
  if (obj.header !== undefined && !h) throw new Error('卷头必须是对象')
  for (const k of ['school', 'term', 'title', 'form', 'paperCode'] as const) {
    const value = h?.[k]
    if (value === undefined || value === null || value === '') continue
    if (typeof value !== 'string' || value.length > 200) throw new Error('卷头文字字段格式不对')
    if (value.trim()) header[k] = value.trim()
  }
  for (const k of ['totalScore', 'minutes'] as const) {
    const value = h?.[k]
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 5000) throw new Error('卷头的时长或总分格式不对')
    header[k] = value
  }
  return { text, header }
}

export function visionRequest(jpeg: Uint8Array, pass: VisionPass): ChatJsonRequest<VisionTranscript> {
  const step = pass === 1 ? 'vision_page' : 'vision_page#2'
  return {
    step,
    promptVersion: PROMPT_VERSIONS[step],
    system: SYSTEMS[pass],
    user: [
      { type: 'text', text: `请按要求转写本页。图片指纹：${sha256Hex(jpeg)}` },
      { type: 'image', mime: 'image/jpeg', base64: Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength).toString('base64') },
    ],
    model: VISION_MODEL,
    thinking: 'disabled',
    temperature: 0,
    maxTokens: 4096,
    validate: validateVisionResult,
  }
}

export function recognizePage(llm: LlmClient, jpeg: Uint8Array, pass: VisionPass = 1) {
  return llm.chatJson(visionRequest(jpeg, pass))
}

/** DeepSeek 默认看图模型的缓存键（和客户端一致，也和 M1 一样）。接了别的服务商时，报价用 llm.jsonCacheKey 按实际连接算。 */
export function visionCacheKey(req: ReturnType<typeof visionRequest>): string {
  const { step, promptVersion, model, system, user, thinking } = req
  return sha256(JSON.stringify({ step, promptVersion, model, system, user, thinking }))
}
