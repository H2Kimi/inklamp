/**
 * 识别前的准备：报价前每一页都要有页面图。照片上传时已经带了；PDF 在浏览器里按需画出来再传给后端。
 * 资料行的「识别这 N 页」、照片上传后的报价、「开始分析」前先识别、预览卡里的识别，都走这里。
 */
import { ApiError, attachVisionImage, getSource, getVisionOriginal, type Source, type SourcePageView } from '../../api'
import { photoToJpeg, renderPdfPages } from '../../lib/vision-images'

/** 这一页还没识别、但该识别（扫描、乱码、公式多） */
export const isPendingPage = (page: SourcePageView) => !page.vision?.recognized && (page.needsVision || page.garbled || page.mathHeavy === true)

/**
 * 补齐页面图。only：只管这几页（「这页重新识别」）；不传就是所有待识别的页。
 * 已经有页面图的页不动。PDF 画不出来时报人话错误。
 */
export async function prepareVisionImages(courseId: string, source: Source, only?: number[], known?: SourcePageView[]): Promise<void> {
  const pages = known ?? (await getSource(courseId, source.id)).pages
  const missing = pages.filter((p) => (only ? only.includes(p.page) : isPendingPage(p)) && !p.vision?.hasImage).map((p) => p.page)
  if (!missing.length) return
  const original = await getVisionOriginal(courseId, source.id)
  const attach = async (page: number, image: Blob) => {
    try {
      await attachVisionImage(courseId, source.id, page, image)
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409 && e.message.includes('已经有页面图'))) throw e
    }
  }
  if (source.kind === 'image') {
    await attach(missing[0], await photoToJpeg(original, source.fileName))
    return
  }
  await renderPdfPages(original, missing, attach).catch((e: unknown) => {
    if (e instanceof ApiError) throw e
    throw new Error('浏览器打不开这份 PDF，换一份再试')
  })
}
