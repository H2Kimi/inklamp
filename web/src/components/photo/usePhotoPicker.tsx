/**
 * 选照片（电脑上选文件，手机上可以直接拍）：隐藏的选文件框，open() 打开。
 * 选好的照片先在浏览器里按 EXIF 摆正、缩到长边 2000、导出 JPEG（lib/vision-images 的 photoToJpeg），只传给本机的后端。
 */
import { type ReactNode, useRef, useState } from 'react'
import { photoToJpeg } from '../../lib/vision-images'
import { pickImages } from './labels'

/** 隐藏的选文件框：open() 打开；选好后转成 JPEG 交给 onPicked */
export function usePhotoPicker(onPicked: (images: Blob[]) => void | Promise<void>, onError: (e: unknown) => void) {
  const ref = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const have = useRef(0)
  const input: ReactNode = (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      multiple
      className="hidden"
      onChange={async (ev) => {
        const files = pickImages(ev.target.files, have.current)
        ev.target.value = ''
        if (!files.length) return
        setBusy(true)
        try {
          const images: Blob[] = []
          for (const f of files) images.push(await photoToJpeg(f, f.name))
          await onPicked(images)
        } catch (e) {
          onError(e)
        } finally {
          setBusy(false)
        }
      }}
    />
  )
  return {
    input,
    busy,
    /** already：已经选了几张（再加一张时最多补到 3 张） */
    open: (already = 0) => {
      have.current = already
      ref.current?.click()
    },
  }
}
