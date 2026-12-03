const MAX_EDGE = 2000
const MAX_BYTES = 2 * 1024 * 1024

export const isPhotoFile = (file: Pick<File, 'name'>) => /\.(?:jpe?g|png|webp|heic|heif)$/i.test(file.name)

/**
 * 上传中先在卡片里占的行：非照片文件逐个一行；照片合并成一份时只占一行（合并后的名字），否则也逐个一行。
 */
export function uploadRowNames(files: Pick<File, 'name'>[], photoName?: string): string[] {
  if (!photoName) return files.map((f) => f.name)
  const other = files.filter((f) => !isPhotoFile(f)).map((f) => f.name)
  return files.some(isPhotoFile) ? [...other, photoName] : other
}
const isHeic = (name: string) => /\.hei[cf]$/i.test(name)

function canvasFor(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new Error('浏览器无法准备页面图')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  return { canvas, context }
}

async function jpegOf(canvas: HTMLCanvasElement) {
  for (const quality of [0.9, 0.78, 0.62]) {
    const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (image && image.size <= MAX_BYTES) return image
  }
  throw new Error('页面图太大，请缩小后重试')
}

async function imageElement(file: Blob) {
  const url = URL.createObjectURL(file)
  const image = new Image()
  try {
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** 浏览器解码时应用 EXIF 方向，画布导出不附带原件的元数据。 */
export async function photoToJpeg(original: Blob, name = ''): Promise<Blob> {
  const bitmap = typeof createImageBitmap === 'function'
    ? await createImageBitmap(original, { imageOrientation: 'from-image' }).catch(() => undefined)
    : undefined
  const image = bitmap ?? await imageElement(original).catch(() => {
    throw new Error(isHeic(name) ? '浏览器打不开 HEIC，请截图或转成 JPG 后上传' : '浏览器打不开这张图')
  })
  try {
    const width = image instanceof HTMLImageElement ? image.naturalWidth : image.width
    const height = image instanceof HTMLImageElement ? image.naturalHeight : image.height
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height))
    const { canvas, context } = canvasFor(width * scale, height * scale)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await jpegOf(canvas)
  } finally {
    if ('close' in image) image.close()
  }
}

export async function renderPdfPages(original: Blob, pages: number[], onPage: (page: number, image: Blob) => Promise<unknown>) {
  const { getDocument } = await import('unpdf/pdfjs')
  // unpdf 自带 PDF.js，在浏览器用 canvas 绘制，原件只从本地服务读取。
  const task = getDocument({ data: new Uint8Array(await original.arrayBuffer()), verbosity: 0, useWorkerFetch: false })
  try {
    const pdf = await task.promise
    for (const pageNumber of pages) {
      const page = await pdf.getPage(pageNumber)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: MAX_EDGE / Math.max(base.width, base.height) })
      const { canvas, context } = canvasFor(viewport.width, viewport.height)
      try {
        await page.render({ canvas, canvasContext: context, viewport }).promise
        await onPage(pageNumber, await jpegOf(canvas))
      } finally {
        page.cleanup()
        canvas.width = canvas.height = 0
      }
    }
  } finally {
    await task.destroy()
  }
}
