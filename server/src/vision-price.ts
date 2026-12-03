/**
 * 照片识别的单页价格估算（报价、设置页、资料行「识别这 N 页（约 ¥x）」共用）：按当前选的看图模型的单价算（M2 合并后补的第 6 项）。
 * 没接上模型时按 DeepSeek（默认看图模型 deepseek-flash）算。
 */
import { llm, vision } from '@exam/core'

/** 看图用的连接：服务商和看图模型 */
export interface VisionPricing {
  provider: llm.ProviderId
  visionModel: string
}

/** 典型的一页手机照片（缩放后）的尺寸，用来给「每页大约多少钱」 */
const TYPICAL_PAGE = { width: 1000, height: 1400 }
/** 一页识别结果的输出 token（2026-12 用 deepseek-flash 实测的平均值） */
const OUTPUT_TOKENS = 675

/**
 * 一页图片按多少输入 token 算：
 * - DeepSeek：校准样本为 400×400、700×1000、1000×1400 和 1300×1850。缩放后的像素面积加约 28 个 token 的取整余量，图像部分封顶 1024。
 * - 其他服务商：按常见的「约 750 像素 1 个 token、单图约 160 万像素封顶」偏高估（Claude、通义、GPT-4.1 系列大致在这个量级）。
 */
function imageTokens(width: number, height: number, provider: llm.ProviderId): number {
  if (provider === 'deepseek') {
    const area = Math.min(1300 ** 2, Math.max(544 ** 2, width * height))
    return Math.min(1024, 28 + Math.ceil(1024 * area / 1300 ** 2))
  }
  return 85 + Math.ceil(Math.min(1_600_000, Math.max(250_000, width * height)) / 750)
}

/** 识别一页（第 1 遍或核对的第 2 遍）大约多少钱（元，没走缓存时） */
export function visionPageCost(width: number, height: number, pass: vision.VisionPass, conn?: VisionPricing): number {
  const provider = conn?.provider ?? 'deepseek'
  const model = conn?.visionModel ?? vision.VISION_MODEL
  const input = imageTokens(width, height, provider) + (pass === 1 ? 329 : 350)
  const price = conn ? llm.modelPrice(provider, model, input) : llm.DEFAULT_PRICES[vision.VISION_MODEL]
  return llm.costYuan({ promptTokens: input, completionTokens: OUTPUT_TOKENS }, price)
}

/** 典型一页大约多少钱（元，保留 4 位） */
export function visionYuanPerPage(conn?: VisionPricing): number {
  return Math.round(visionPageCost(TYPICAL_PAGE.width, TYPICAL_PAGE.height, 1, conn) * 10000) / 10000
}
