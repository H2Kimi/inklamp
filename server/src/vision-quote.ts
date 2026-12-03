/**
 * 照片识别报价：按当前设置的看图模型的单价算（M2 合并后补的第 6 项），并用和实际识别同一套规则（服务商、协议、地址、
 * 看图模型、思考设置）算缓存键，已经识别过、实际走缓存的页不收钱。没接上模型时按 DeepSeek 默认看图模型算。
 */
import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import { extract, llm, vision } from '@exam/core'
import type { AppContext } from './context.ts'
import { ApiError } from './errors.ts'
import { currentModelSettings } from './model-key.ts'
import { getPages, type SourceInfo, totalLlmCost } from './repo.ts'
import { visionPageCost } from './vision-price.ts'
import { getPageAsset } from './vision-store.ts'

export interface VisionOptions {
  double: boolean
  again: boolean
  /** 只认这几页（核对时「这页重新识别」）；不传就是全部该认的页 */
  pages?: number[]
}

/** 识别实际走的连接：llmForCredential 建的客户端默认思考设置是 disabled（只对 DeepSeek 生效） */
function visionConnection(ctx: AppContext) {
  const m = currentModelSettings(ctx)
  if (!m) return null
  return {
    conn: { provider: m.provider, protocol: m.protocol, baseUrl: m.baseUrl, thinking: 'disabled' as const },
    // 没有看图模型时识别会直接报「当前模型不能识别图片」，这里先按服务商建议的看图模型报价
    visionModel: m.visionModel ?? llm.providerPreset(m.provider).visionModel ?? vision.VISION_MODEL,
  }
}

export async function quoteVision(ctx: AppContext, source: SourceInfo, options: VisionOptions) {
  const only = options.pages?.length ? new Set(options.pages) : null
  const pages = getPages(ctx.db, source.courseId, source.id)
    .filter((p) => !only || only.has(p.page))
    .filter((p) => p.vision?.recognized ? options.again && p.vision.hasImage : vision.needsPageVision(source.kind, p))
  if (!pages.length) throw new ApiError(400, '没有需要识别的页')
  const missing = pages.filter((p) => !p.vision?.hasImage).map((p) => p.page)
  if (missing.length) throw new ApiError(409, `第 ${missing.join('、')} 页没有页面图，请先准备图片`)

  const cache = new llm.FileCache(join(ctx.config.dataDir, 'cache', 'llm'))
  const vc = visionConnection(ctx)
  let expected = 0
  let cachedCalls = 0
  let estimatedCalls = 0
  const images: [number, string][] = []
  const seen = new Map<string, vision.VisionTranscript | undefined>()
  for (const page of pages) {
    const asset = getPageAsset(ctx.db, source.courseId, source.id, page.page)
    if (!asset?.jpeg || !asset.image_sha || !asset.width || !asset.height) throw new ApiError(409, '页面图已变化，请重新报价')
    images.push([page.page, asset.image_sha])
    const lookup = async (pass: vision.VisionPass) => {
      estimatedCalls++
      const req = vision.visionRequest(asset.jpeg!, pass)
      const key = vc ? llm.jsonCacheKey(vc.conn, req, vc.visionModel) : vision.visionCacheKey(req)
      if (seen.has(key)) {
        cachedCalls++
        return seen.get(key)
      }
      const hit = await cache.get(key)
      if (hit) {
        try {
          const transcript = req.validate(hit.raw)
          seen.set(key, transcript)
          cachedCalls++
          return transcript
        } catch {
          /* 旧的或损坏的缓存按重新识别报价。 */
        }
      }
      expected += visionPageCost(asset.width!, asset.height!, pass, vc ? { provider: vc.conn.provider, visionModel: vc.visionModel } : undefined)
      seen.set(key, undefined)
    }
    const first = await lookup(1)
    if (options.double && (page.mathHeavy || !first || vision.hasPageFormula(first.text))) await lookup(2)
  }
  const quote = createHmac('sha256', ctx.token)
    .update(JSON.stringify([
      source.courseId, source.id, { double: options.double, again: options.again, ...(only ? { pages: [...only].sort((a, b) => a - b) } : {}) },
      images, extract.PROMPT_VERSIONS.vision_page, extract.PROMPT_VERSIONS['vision_page#2'],
      // 报价后换了服务商或看图模型：价格和缓存都变了，要重新报价
      ...(vc ? [[vc.conn.provider, vc.conn.baseUrl, vc.visionModel]] : []),
    ]))
    .digest('hex')
  return {
    quote,
    pages: images.map(([page]) => page),
    expectedYuan: Number(expected.toFixed(6)),
    estimatedCalls,
    cachedCalls,
    double: options.double,
    again: options.again,
    spentYuan: totalLlmCost(ctx.db),
    budgetYuan: ctx.llmInfo.budgetYuan,
  }
}
