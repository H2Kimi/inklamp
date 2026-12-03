/**
 * 模拟冲刺复盘里的「拍照交」（简答、计算、证明、论述题）：考场里附的照片，或者交卷后再拍，按报价让 AI 判。
 * 判完写进这道题的成绩（AI 判分，仅供参考），逐条给分和确认 / 改分由复盘卡片自己显示；这里显示第一处错、程序核对、
 * 识别出的解答（识别错了改完再判）和照片。
 */
import { Camera } from '@gravity-ui/icons'
import { Button } from '../ui/button'
import { Spinner } from '../ui/spinner'
import { useState } from 'react'
import { useApi } from '../../api/hooks'
import type { MockPayload, ReviewItem } from '../../api/mock'
import { type PhotoGrade, createPhotoGrade, deletePhotoImages, discardPhotoGrade, gradePhoto, listPhotoGrades, regradePhoto } from '../../api/photo'
import { notify } from '../../lib/notify'
import { mockPhotoOpen, quoteLine } from './labels'
import { PhotoError } from './PhotoError'
import { PhotoThumbs } from './PhotoPick'
import { usePhotoPicker } from './usePhotoPicker'
import { FirstError, ProgramNote } from './PhotoResult'
import { Transcript } from './Transcript'

export function MockPhotoGrade({
  courseId,
  mockId,
  item,
  onPayload,
}: {
  courseId: string
  mockId: string
  item: ReviewItem
  onPayload: (p: MockPayload) => void
}) {
  const got = useApi((s) => listPhotoGrades(courseId, { mockId, ord: item.ord }, s), [courseId, mockId, item.ord])
  const [local, setLocal] = useState<PhotoGrade | null | undefined>(undefined)
  const [busy, setBusy] = useState<null | 'upload' | 'grade' | 'regrade' | 'delete'>(null)
  const [error, setError] = useState<{ error: unknown; retry?: () => void } | null>(null)
  const grade = local !== undefined ? local : (got.data?.[0] ?? null)
  const open = mockPhotoOpen(item)

  const picker = usePhotoPicker(
    async (images) => {
      setBusy('upload')
      setError(null)
      try {
        setLocal(await createPhotoGrade(courseId, images, { mockId, ord: item.ord }))
      } catch (e) {
        setError({ error: e })
      } finally {
        setBusy(null)
      }
    },
    (e) => setError({ error: e }),
  )

  const run = async () => {
    if (!grade?.quote) return
    setBusy('grade')
    setError(null)
    try {
      const r = await gradePhoto(courseId, grade.id, grade.quote.quote)
      setLocal(r.grade)
      if (r.mock) onPayload(r.mock)
    } catch (e) {
      setError({ error: e, retry: () => void run() })
    } finally {
      setBusy(null)
    }
  }

  const regrade = async (text: string) => {
    if (!grade) return
    setBusy('regrade')
    setError(null)
    try {
      const r = await regradePhoto(courseId, grade.id, text)
      setLocal(r.grade)
      if (r.mock) onPayload(r.mock)
    } catch (e) {
      setError({ error: e, retry: () => void regrade(text) })
    } finally {
      setBusy(null)
    }
  }

  const discard = async () => {
    if (!grade) return
    try {
      await discardPhotoGrade(courseId, grade.id)
      setLocal(null)
    } catch (e) {
      setError({ error: e })
    }
  }

  const removePhotos = async () => {
    if (!grade) return
    setBusy('delete')
    try {
      setLocal(await deletePhotoImages(courseId, grade.id))
      notify('照片删了，判分结果还在')
    } catch (e) {
      setError({ error: e })
    } finally {
      setBusy(null)
    }
  }

  if (got.loading && local === undefined && !got.data) return null
  const errorView = error && <PhotoError error={error.error} onRetry={error.retry} />

  // 判过了：第一处错、程序核对、识别出的解答、照片
  if (grade && grade.status !== 'draft' && grade.result) {
    return (
      <div className="flex flex-col gap-2">
        <FirstError r={grade.result} />
        <ProgramNote r={grade.result} />
        {grade.transcript && (
          <Transcript
            key={grade.gradedAt ?? ''}
            text={grade.transcript}
            edited={grade.edited}
            regradeYuan={grade.regradeYuan}
            canEdit={item.grade?.status === 'ai'}
            pending={busy === 'regrade'}
            onRegrade={(t) => void regrade(t)}
          />
        )}
        <div className="flex flex-wrap items-center gap-3">
          <PhotoThumbs courseId={courseId} grade={grade} size={40} />
          {grade.photos.length > 0 ? (
            <Button size="sm" variant="ghost" className="text-muted-foreground" isPending={busy === 'delete'} onPress={() => void removePhotos()}>
              {busy === 'delete' && <Spinner />}
              删除照片
            </Button>
          ) : (
            grade.photosDeleted && <span className="text-sm text-muted-foreground">照片已删除</span>
          )}
        </div>
        {errorView}
      </div>
    )
  }

  if (!open) return null
  const uploading = busy === 'upload' || picker.busy

  // 还没附照片
  if (!grade) {
    return (
      <div className="flex flex-col gap-2">
        {picker.input}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">在纸上做的，可以拍照让 AI 按步骤判</span>
          <Button size="sm" variant="secondary" isPending={uploading} onPress={() => picker.open()}>
            {uploading ? <Spinner /> : <Camera className="size-4" />}
            拍照交
          </Button>
        </div>
        {errorView}
      </div>
    )
  }

  // 附了照片，还没判：报价
  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-muted px-4 py-3">
      {picker.input}
      <PhotoThumbs courseId={courseId} grade={grade} size={48} />
      {busy === 'grade' ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
          <Spinner />
          正在看照片、按要点判分，大约半分钟
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {grade.quote && <p className="w-full text-sm">{quoteLine(grade.quote)}</p>}
          <Button size="sm" isDisabled={!grade.quote || uploading} onPress={() => void run()}>
            让 AI 判
          </Button>
          <Button size="sm" variant="ghost" isDisabled={uploading} onPress={() => picker.open()}>
            换照片
          </Button>
          <Button size="sm" variant="ghost" isDisabled={uploading} onPress={() => void discard()}>
            不用了
          </Button>
        </div>
      )}
      {errorView}
    </div>
  )
}
