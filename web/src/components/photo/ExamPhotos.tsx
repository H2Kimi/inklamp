/**
 * 考场里的「拍照交」（简答、计算、证明、论述题）：纸上做完拍照附在题上，算在纸上做的。
 * 考场里不报价、不判，交卷后在复盘里按报价让 AI 判。照片只存在本机。
 */
import { Camera } from '@gravity-ui/icons'
import { Button } from '../ui/button'
import { Spinner } from '../ui/spinner'
import { useState } from 'react'
import { useApi } from '../../api/hooks'
import { type PhotoGrade, createPhotoGrade, discardPhotoGrade, listPhotoGrades } from '../../api/photo'
import { PhotoError } from './PhotoError'
import { PhotoThumbs } from './PhotoPick'
import { usePhotoPicker } from './usePhotoPicker'

export function ExamPhotos({
  courseId,
  mockId,
  ord,
  disabled,
  onAttached,
}: {
  courseId: string
  mockId: string
  ord: number
  disabled?: boolean
  /** 附上了照片：这道题记成「在纸上做」 */
  onAttached: () => void
}) {
  const got = useApi((s) => listPhotoGrades(courseId, { mockId, ord }, s), [courseId, mockId, ord])
  const [local, setLocal] = useState<PhotoGrade | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const grade = local !== undefined ? local : (got.data?.[0] ?? null)

  const picker = usePhotoPicker(
    async (images) => {
      setBusy(true)
      setError(null)
      try {
        setLocal(await createPhotoGrade(courseId, images, { mockId, ord }))
        onAttached()
      } catch (e) {
        setError(e)
      } finally {
        setBusy(false)
      }
    },
    setError,
  )

  const remove = async () => {
    if (!grade) return
    setBusy(true)
    try {
      await discardPhotoGrade(courseId, grade.id)
      setLocal(null)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  const pending = busy || picker.busy
  return (
    <div className="mt-2 flex flex-col gap-2">
      {picker.input}
      {grade && grade.photos.length > 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <PhotoThumbs courseId={courseId} grade={grade} size={40} />
          <span className="text-[13px] text-muted-foreground">附了 {grade.photos.length} 张照片，交卷后让 AI 判</span>
          <Button size="sm" variant="ghost" className="text-muted-foreground" isDisabled={disabled || pending} onPress={() => picker.open()}>
            换照片
          </Button>
          {grade.status === 'draft' && (
            <Button size="sm" variant="ghost" className="text-muted-foreground" isDisabled={disabled || pending} onPress={() => void remove()}>
              不附了
            </Button>
          )}
        </div>
      ) : (
        <Button size="sm" variant="ghost" className="-ml-2 w-fit text-[13px] text-muted-foreground" isDisabled={disabled} isPending={pending} onPress={() => picker.open()}>
          {pending ? <Spinner /> : <Camera className="size-4" />}
          拍照交
        </Button>
      )}
      {error !== null && <PhotoError error={error} actions={false} />}
    </div>
  )
}
