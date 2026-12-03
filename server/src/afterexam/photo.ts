/**
 * 考后回忆「拍一张记下的题」：走现有的照片识别（core vision.recognizePage，看图模型），先报价再识别。
 * 照片不存：报价和识别各传一次预处理好的 JPEG（同 M1-D 的页面图：只收 JPEG、长边 ≤ 2048、≤ 2 MB），
 * 报价签名绑定课程、照片指纹、服务商、地址、看图模型和提示词版本；识别出的文字回给页面，学生改过再「对到考点上」。
 */
import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import { extract, llm, vision } from '@exam/core'
import { budgetErrorExtra } from '../budget.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { jsonLlm, withModel } from '../lessons/common.ts'
import { currentModelSettings } from '../model-key.ts'
import { totalLlmCost } from '../repo.ts'
import { visionPageCost } from '../vision-price.ts'
import type { PreparedImage } from '../vision-store.ts'

/** 识别实际走的连接（同 vision-quote.ts：识别用的客户端默认关思考） */
function visionConnection(ctx: AppContext) {
  const m = currentModelSettings(ctx)
  if (!m) return null
  return {
    conn: { provider: m.provider, protocol: m.protocol, baseUrl: m.baseUrl, thinking: 'disabled' as const },
    visionModel: m.visionModel ?? llm.providerPreset(m.provider).visionModel ?? vision.VISION_MODEL,
  }
}

export interface PhotoQuote {
  quote: string
  /** 大约多少钱（元）；已经识别过（走缓存）为 0 */
  expectedYuan: number
  cached: boolean
  spentYuan: number
  budgetYuan: number
}

export async function quotePhoto(ctx: AppContext, courseId: string, image: PreparedImage): Promise<PhotoQuote> {
  const vc = visionConnection(ctx)
  const req = vision.visionRequest(image.jpeg, 1)
  const key = vc ? llm.jsonCacheKey(vc.conn, req, vc.visionModel) : vision.visionCacheKey(req)
  let cached = false
  const hit = await new llm.FileCache(join(ctx.config.dataDir, 'cache', 'llm')).get(key)
  if (hit) {
    try {
      req.validate(hit.raw)
      cached = true
    } catch {
      /* 旧的或坏的缓存：按重新识别报价 */
    }
  }
  const expected = cached ? 0 : visionPageCost(image.width, image.height, 1, vc ? { provider: vc.conn.provider, visionModel: vc.visionModel } : undefined)
  const quote = createHmac('sha256', ctx.token)
    .update(JSON.stringify(['afterexam-photo', courseId, image.sha, extract.PROMPT_VERSIONS.vision_page, ...(vc ? [[vc.conn.provider, vc.conn.baseUrl, vc.visionModel]] : [])]))
    .digest('hex')
  return { quote, expectedYuan: Number(expected.toFixed(6)), cached, spentYuan: totalLlmCost(ctx.db), budgetYuan: ctx.llmInfo.budgetYuan }
}

/** 按报价识别：报价对不上 409（照片或设置变了），没接上模型 400 needKey，额度不够 400 budget（同照片识别） */
export async function readPhoto(ctx: AppContext, courseId: string, image: PreparedImage, signature: string) {
  const q = await quotePhoto(ctx, courseId, image)
  if (signature !== q.quote) throw new ApiError(409, '照片或模型设置变了，请重新报价')
  if (!ctx.llm()) throw new ApiError(400, '没有模型 Key：到设置页填写后再识别', { needKey: true })
  if (q.expectedYuan > 0 && q.spentYuan + q.expectedYuan > q.budgetYuan + 1e-9) {
    throw new ApiError(400, llm.budgetMessage(q.spentYuan, q.budgetYuan), budgetErrorExtra(ctx, { ...q, neededYuan: q.expectedYuan }))
  }
  const client = jsonLlm(ctx, courseId)
  const res = await withModel(() => vision.recognizePage(client, image.jpeg, 1), ctx)
  return { text: res.data.text, costYuan: res.costYuan, cached: res.cached }
}
