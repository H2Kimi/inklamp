/**
 * 上传资料：按后端上限分批（一次最多 30 个、合计 80 MB），重复文件、单个文件出错都弹提示，
 * 上传中的文件先在资料列表里占一行。
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { type Source, uploadPhotoSource, uploadSources } from '../../api'
import { request } from '../../api/client'
import { notify, notifyError } from '../../lib/notify'
import { isPhotoFile, photoToJpeg, uploadRowNames } from '../../lib/vision-images'

export interface PendingFile {
  key: string
  name: string
}

export interface UploadOptions {
  /** 合并成一份资料时的名字。 */
  photoName?: string
}

const MAX_FILES = 30
const MAX_BYTES = 80 * 1024 * 1024

function toBatches(files: File[]): { batches: File[][]; tooBig: File[] } {
  const batches: File[][] = []
  const tooBig: File[] = []
  let cur: File[] = []
  let size = 0
  for (const f of files) {
    if (f.size > MAX_BYTES) {
      tooBig.push(f)
      continue
    }
    if (cur.length >= MAX_FILES || size + f.size > MAX_BYTES) {
      batches.push(cur)
      cur = []
      size = 0
    }
    cur.push(f)
    size += f.size
  }
  if (cur.length) batches.push(cur)
  return { batches, tooBig }
}

/**
 * const up = useSourceUpload(() => ensureCourse(), (added) => reload())
 * up.upload(files)；up.pending 是正在传的文件
 * - getCourseId 返回空时什么都不做（例如建课页课程名还没填）
 */
export function useSourceUpload(
  getCourseId: () => Promise<string | undefined> | string | undefined,
  onUploaded: (added: Source[]) => void,
) {
  const [pending, setPending] = useState<PendingFile[]>([])
  const seq = useRef(0)
  const getRef = useRef(getCourseId)
  const doneRef = useRef(onUploaded)
  useLayoutEffect(() => {
    getRef.current = getCourseId
    doneRef.current = onUploaded
  })

  const upload = useCallback(async (files: File[], options: UploadOptions = {}) => {
    if (files.length === 0) return
    const courseId = await getRef.current()
    if (!courseId) return
    const photos = files.filter(isPhotoFile)
    const items = uploadRowNames(files, options.photoName).map((name) => ({ key: `up${++seq.current}`, name }))
    setPending((p) => [...p, ...items])
    const added: Source[] = []
    try {
      const { batches, tooBig } = toBatches(files.filter((f) => !isPhotoFile(f)))
      for (const f of tooBig) notifyError(new Error(`「${f.name}」超过 80 MB，传不上去`))
      for (const b of batches) {
        try {
          const r = await uploadSources(courseId, b)
          for (const s of r.sources) if (s.duplicate) notify(`「${s.fileName}」已经在资料里了`)
          for (const e of r.errors) notifyError(new Error(`${e.fileName}：${e.error}`))
          added.push(...r.sources)
        } catch (e) {
          notifyError(e)
        }
      }
      const groups = options.photoName ? [photos] : photos.map((photo) => [photo])
      for (const group of groups) {
        if (!group.length) continue
        try {
          let bytes = group.reduce((n, f) => n + f.size, 0)
          if (bytes >= MAX_BYTES) throw new Error('照片合计过大，请分批上传')
          const images: Blob[] = []
          for (const photo of group) {
            const image = await photoToJpeg(photo, photo.name)
            bytes += image.size
            if (bytes >= MAX_BYTES - 32 * 1024) throw new Error('照片合计过大，请分批上传')
            images.push(image)
          }
          const r = await uploadPhotoSource(courseId, group, images, 'notes', options.photoName)
          for (const s of r.sources) {
            if (s.duplicate) {
              notify(`「${s.fileName}」已经在资料里了`)
              added.push(s)
              continue
            }
            try {
              const { source } = await request<{ source: Source }>(`/api/courses/${courseId}/sources/${s.id}`, {
                method: 'PATCH', body: { auto: true },
              })
              added.push({ ...s, ...source })
            } catch (e) {
              added.push(s)
              notifyError(e)
            }
          }
        } catch (e) {
          notifyError(e)
        }
      }
    } finally {
      setPending((p) => p.filter((x) => !items.includes(x)))
    }
    doneRef.current(added)
  }, [])

  return { pending, upload, uploading: pending.length > 0 }
}
