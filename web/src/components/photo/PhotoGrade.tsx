/**
 * 练习页、错题本复测的「拍照交」：纸上做完，选 1–3 张照片 → 报价（判这道题约 ¥0.02）→ 开始判 →
 * 看结果（AI 判分，仅供参考：第一处错、程序核对、按要点逐条给分、识别出的解答）→ 识别错了改完再判 → 确认或改分。
 * 判完只记作答、不动掌握度；确认后才按现有规则算（onConfirmed 带回和 POST /attempts 一样的结果）。
 */
import { Camera } from '@gravity-ui/icons'
import { Button } from '../ui/button'
import { NumberField } from '../ui/number-field'
import { Spinner } from '../ui/spinner'
import { useEffect, useRef, useState } from 'react'
import { useModelStatus } from '../../api/modelStore'
import {
  type PhotoGrade as Grade, confirmPhoto, createPhotoGrade, deletePhotoImages, discardPhotoGrade, gradePhoto, listPhotoGrades, regradePhoto,
} from '../../api/photo'
import type { AttemptResult } from '../../api/types'
import { notify } from '../../lib/notify'
import { ConnectAiButton } from '../ui/ConnectAi'
import { MAX_PHOTOS, fmt, quoteLine } from './labels'
import { PhotoError } from './PhotoError'
import { PhotoThumbs } from './PhotoPick'
import { usePhotoPicker } from './usePhotoPicker'
import { PhotoResult } from './PhotoResult'
import { Transcript } from './Transcript'

export interface PhotoConfirmed {
  grade: Grade
  /** 第一次确认：作答、掌握度、跟进、预计分（这道题没归到考点时为 null） */
  result: AttemptResult | null
}

type Busy = 'upload' | 'grade' | 'regrade' | 'confirm' | 'delete' | null

/** 刚判过、没确认的（刷新了页面、换了一下考点），多久以内再点「拍照交」时接着看；再早的当作新做一次 */
const RESUME_MS = 30 * 60 * 1000

/** 确认或改分 */
function ScoreConfirm({ grade, pending, onConfirm }: { grade: Grade; pending: boolean; onConfirm: (score: number) => void }) {
  const { score: ai, max } = grade.result!
  const [manual, setManual] = useState<number>()
  const score = Math.min(max, Math.max(0, manual ?? ai))
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm">看一眼，没问题就确认，判得不对可以改</span>
      <NumberField aria-label="分数" value={score} minValue={0} maxValue={max} step={0.5}
        onChange={(x) => Number.isFinite(x) && setManual(Math.min(max, Math.max(0, x)))} className="w-32" />
      <span className="text-sm text-muted-foreground">/ {fmt(max)}</span>
      <Button size="sm" isPending={pending} onPress={() => onConfirm(score)}>
        {pending && <Spinner />}
        {score === ai ? '确认' : '改分'}
      </Button>
    </div>
  )
}

export function PhotoGrade({
  courseId,
  questionId,
  pointId,
  started,
  onCancel,
  onConfirmed,
}: {
  courseId: string
  questionId: string
  pointId?: string
  /** 开始做这道题的时间（记作答用时） */
  started: number
  onCancel: () => void
  onConfirmed: (c: PhotoConfirmed) => void
}) {
  const ai = useModelStatus()
  const [images, setImages] = useState<Blob[]>([])
  const [grade, setGrade] = useState<Grade | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<{ error: unknown; retry?: () => void } | null>(null)
  const draftId = useRef<string | null>(null)

  const status = ai.status
  const blocked: 'key' | 'vision' | null = !status ? null : status.source === 'none' ? 'key' : !status.visionModel ? 'vision' : null

  const upload = async (next: Blob[]) => {
    setBusy('upload')
    setError(null)
    try {
      const g = await createPhotoGrade(courseId, next, { questionId, ...(pointId ? { pointId } : {}), seconds: Math.round((Date.now() - started) / 1000) })
      const old = draftId.current
      draftId.current = g.id
      if (old) void discardPhotoGrade(courseId, old).catch(() => {})
      setImages(next)
      setGrade(g)
    } catch (e) {
      setError({ error: e })
    } finally {
      setBusy(null)
    }
  }

  const addMode = useRef(false)
  const picker = usePhotoPicker(
    (picked) => upload([...(addMode.current ? images : []), ...picked].slice(0, MAX_PHOTOS)),
    (e) => setError({ error: e }),
  )
  const pick = (add: boolean) => {
    addMode.current = add
    picker.open(add ? images.length : 0)
  }

  // 这道题刚判过、还没确认的（例如刷新了页面）：接着看那一份；没有就打开选照片（取消了也能再点「选照片」）
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    let alive = true
    listPhotoGrades(courseId, { questionId }).then(
      (gs) => {
        if (!alive) return
        const pending = gs.find((g) => g.status === 'graded' && g.result && Date.now() - Date.parse(g.gradedAt ?? '') < RESUME_MS)
        if (pending) setGrade(pending)
        setChecked(true)
      },
      () => alive && setChecked(true),
    )
    return () => {
      alive = false
    }
  }, [courseId, questionId])
  const opened = useRef(false)
  useEffect(() => {
    if (!checked || opened.current || blocked || !status || grade) return
    opened.current = true
    pick(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checked, blocked, status, grade])

  const cancel = () => {
    if (grade?.status === 'draft') void discardPhotoGrade(courseId, grade.id).catch(() => {})
    onCancel()
  }

  const run = async () => {
    if (!grade?.quote) return
    setBusy('grade')
    setError(null)
    try {
      const r = await gradePhoto(courseId, grade.id, grade.quote.quote)
      draftId.current = null
      setGrade(r.grade)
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
      setGrade((await regradePhoto(courseId, grade.id, text)).grade)
    } catch (e) {
      setError({ error: e, retry: () => void regrade(text) })
    } finally {
      setBusy(null)
    }
  }

  const confirm = async (score: number) => {
    if (!grade) return
    setBusy('confirm')
    setError(null)
    try {
      const r = await confirmPhoto(courseId, grade.id, score)
      setGrade(r.grade)
      onConfirmed({ grade: r.grade, result: r.result ?? null })
    } catch (e) {
      setError({ error: e })
    } finally {
      setBusy(null)
    }
  }

  const removePhotos = async () => {
    if (!grade) return
    setBusy('delete')
    try {
      setGrade(await deletePhotoImages(courseId, grade.id))
      notify('照片删了，判分结果还在')
    } catch (e) {
      setError({ error: e })
    } finally {
      setBusy(null)
    }
  }

  if (blocked) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-muted px-4 py-3 text-sm">
        <span className="text-muted-foreground">{blocked === 'key' ? '拍照判分要先接上 AI' : '现在的模型看不了图'}</span>
        <ConnectAiButton vision={blocked === 'vision'} />
        <Button size="sm" variant="ghost" onPress={onCancel}>
          不拍了
        </Button>
      </div>
    )
  }

  const errorView = error && <PhotoError error={error.error} onRetry={error.retry} />

  /* ------------------------------ 判完 ------------------------------ */
  if (grade && grade.status !== 'draft' && grade.result) {
    return (
      <div className="flex flex-col gap-3">
        <PhotoResult r={grade.result} />
        {grade.transcript && (
          <Transcript
            key={grade.gradedAt ?? ''}
            text={grade.transcript}
            edited={grade.edited}
            regradeYuan={grade.regradeYuan}
            canEdit={grade.status === 'graded'}
            pending={busy === 'regrade'}
            onRegrade={(t) => void regrade(t)}
          />
        )}
        {(grade.photos.length > 0 || grade.photosDeleted) && (
          <div className="flex flex-wrap items-center gap-3">
            <PhotoThumbs courseId={courseId} grade={grade} size={48} />
            {grade.photos.length > 0 ? (
              <Button size="sm" variant="ghost" className="text-muted-foreground" isPending={busy === 'delete'} onPress={() => void removePhotos()}>
                {busy === 'delete' && <Spinner />}
                删除照片
              </Button>
            ) : (
              <span className="text-sm text-muted-foreground">照片已删除</span>
            )}
          </div>
        )}
        {errorView}
        {grade.status === 'graded' && <ScoreConfirm key={grade.id} grade={grade} pending={busy === 'confirm' || busy === 'regrade'} onConfirm={(s) => void confirm(s)} />}
      </div>
    )
  }

  /* ------------------------------ 选照片、报价 ------------------------------ */
  const uploading = busy === 'upload' || picker.busy
  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-muted px-4 py-3">
      {picker.input}
      {grade ? (
        <PhotoThumbs courseId={courseId} grade={grade} />
      ) : (
        <p className="text-sm text-muted-foreground">纸上做完，拍清楚整道题的解答，最多 {MAX_PHOTOS} 张</p>
      )}
      {busy === 'grade' ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
          <Spinner />
          正在看照片、按要点判分，大约半分钟
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {grade?.quote && <p className="w-full text-sm">{quoteLine(grade.quote)}</p>}
          {grade?.quote ? (
            <Button size="sm" onPress={() => void run()}>
              开始判
            </Button>
          ) : (
            <Button size="sm" isPending={uploading} onPress={() => pick(false)}>
              {uploading ? <Spinner /> : <Camera className="size-4" />}
              选照片
            </Button>
          )}
          {grade && images.length < MAX_PHOTOS && (
            <Button size="sm" variant="secondary" isDisabled={uploading} onPress={() => pick(true)}>
              再加一张
            </Button>
          )}
          {grade && (
            <Button size="sm" variant="ghost" isDisabled={uploading} onPress={() => pick(false)}>
              重新选
            </Button>
          )}
          <Button size="sm" variant="ghost" isDisabled={uploading} onPress={cancel}>
            不拍了
          </Button>
        </div>
      )}
      {errorView}
    </div>
  )
}
