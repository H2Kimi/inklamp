/**
 * 还考了什么：补几句话（或拍一张记下的题，先报价再识别），「对到考点上」用便宜模型对一遍；
 * 对不上的列成新考点，学生点「加进考点」才加。
 */
import { Camera } from '@gravity-ui/icons'
import { useRef, useState } from 'react'
import { type AfterExamView, type PhotoQuote, type RecallItem, type RecallMark, matchRecall, quoteRecallPhoto, readRecallPhoto, recallItem, saveRecall } from '../../api/afterexam'
import { budgetError } from '../../api/budget'
import { errorMessage, isAbort } from '../../api/client'
import { modelKeyRequired, modelVisionRequired } from '../../api/model-errors'
import { ConnectAiButton } from '../ui/ConnectAi'
import { RaiseBudgetButton } from '../ui/RaiseBudget'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
import { Spinner } from '../ui/spinner'
import { Textarea } from '../ui/textarea'
import { notify } from '../../lib/notify'
import { photoToJpeg } from '../../lib/vision-images'

const NOTES_MAX = 3000

/** 模型那边的错：没接上 AI、看不了图、额度不够给按钮，其余写一句（不用红字之外的颜色） */
function ModelError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const budget = budgetError(error)
  const needKey = modelKeyRequired(error)
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
      {/* 没接上 AI、额度不够不算出错，不用红字 */}
      <span className={needKey || budget ? 'text-muted-foreground' : 'text-destructive'}>{needKey ? '这一步要先接上 AI' : errorMessage(error)}</span>
      {needKey && <ConnectAiButton />}
      {modelVisionRequired(error) && <ConnectAiButton vision />}
      {budget && budget.editable !== false && <RaiseBudgetButton onRaised={onRetry} />}
    </div>
  )
}

function ItemRow({
  item,
  name,
  busy,
  mark,
  onAct,
  onHit,
}: {
  item: RecallItem
  name: string | undefined
  busy: boolean
  /** 对上的考点现在的标记（学生点过「没考」「记不清」时给「记成考了」） */
  mark: RecallMark | undefined
  onAct: (a: 'add' | 'ignore' | 'restore') => void
  onHit: () => void
}) {
  const muted = item.status === 'ignored'
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border py-2 text-sm last:border-b-0">
      <span className={`min-w-24 flex-1 truncate ${muted ? 'text-muted-foreground line-through' : ''}`} title={item.text}>
        {item.text}
      </span>
      {item.status === 'matched' && <span className="max-w-full break-words text-muted-foreground">→ {name ?? '考点'}</span>}
      {item.status === 'matched' && mark && mark !== 'hit' && (
        <Button size="sm" variant="secondary" onPress={onHit}>
          记成考了
        </Button>
      )}
      {item.status === 'added' && <span className="max-w-full break-words text-muted-foreground">→ {name ?? item.name}（新加的考点）</span>}
      {item.status === 'new' && (
        <>
          <span className="flex-none text-muted-foreground">不在考点里</span>
          <Button size="sm" variant="secondary" className="h-auto min-h-8 max-w-full whitespace-normal wrap-anywhere" isDisabled={busy} onPress={() => onAct('add')}>
            加进考点「{item.name}」
          </Button>
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => onAct('ignore')}>
            不用
          </Button>
        </>
      )}
      {item.status === 'ignored' && (
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => onAct('restore')}>
          恢复
        </Button>
      )}
    </li>
  )
}

export default function NotesCard({
  courseId,
  view,
  marks,
  onView,
  onMark,
}: {
  courseId: string
  view: AfterExamView
  /** 页面上现在的标记 */
  marks: Record<string, RecallMark>
  onView: (v: AfterExamView) => void
  onMark: (pointId: string, mark: RecallMark) => void
}) {
  const recall = view.recall
  const [notes, setNotes] = useState(recall?.notes ?? '')
  const [saved, setSaved] = useState(recall?.notes ?? '')
  const [matching, setMatching] = useState(false)
  const [busyItem, setBusyItem] = useState(false)
  const [error, setError] = useState<{ error: unknown; retry: () => void } | null>(null)
  const [photo, setPhoto] = useState<{ image: Blob; quote: PhotoQuote } | null>(null)
  const [photoBusy, setPhotoBusy] = useState<'quote' | 'read' | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const names = new Map(view.points.map((p) => [p.id, p.name]))
  const items = recall?.items ?? []

  const saveNotes = async () => {
    if (notes === saved) return
    try {
      onView(await saveRecall(courseId, { notes }))
      setSaved(notes)
    } catch {
      /* 失焦保存失败不打扰，下次再存 */
    }
  }

  const match = async () => {
    setMatching(true)
    setError(null)
    try {
      const v = await matchRecall(courseId, notes)
      setSaved(notes)
      onView(v)
      const fresh = v.recall?.items ?? []
      if (notes.trim() && fresh.length === 0) notify('没找到具体考了什么，可以写得再具体一点')
    } catch (e) {
      if (!isAbort(e)) setError({ error: e, retry: () => void match() })
    } finally {
      setMatching(false)
    }
  }

  const act = async (i: number, a: 'add' | 'ignore' | 'restore') => {
    setBusyItem(true)
    setError(null)
    try {
      onView(await recallItem(courseId, i, { do: a }))
      if (a === 'add') notify('加进考点了，考点页能看到')
    } catch (e) {
      setError({ error: e, retry: () => void act(i, a) })
    } finally {
      setBusyItem(false)
    }
  }

  const pickPhoto = async (file: File) => {
    setPhotoBusy('quote')
    setError(null)
    try {
      const image = await photoToJpeg(file, file.name)
      setPhoto({ image, quote: await quoteRecallPhoto(courseId, image) })
    } catch (e) {
      setError({ error: e, retry: () => fileRef.current?.click() })
    } finally {
      setPhotoBusy(null)
    }
  }

  const readPhoto = async () => {
    if (!photo) return
    setPhotoBusy('read')
    setError(null)
    try {
      const r = await readRecallPhoto(courseId, photo.image, photo.quote.quote)
      const next = [notes.trim(), r.text.trim()].filter(Boolean).join('\n').slice(0, NOTES_MAX)
      setNotes(next)
      setPhoto(null)
      // 识别出来的字马上存下（关掉页面也不丢），学生看过再「对到考点上」
      onView(await saveRecall(courseId, { notes: next }))
      setSaved(next)
      notify('照片里的字放进来了，看一眼再对到考点上')
    } catch (e) {
      setError({ error: e, retry: () => void readPhoto() })
    } finally {
      setPhotoBusy(null)
    }
  }

  const yuan = (x: number) => (x < 0.01 ? '不到 1 分钱' : `约 ¥${x.toFixed(2)}`)

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="text-base">还考了什么</CardTitle>
      </CardHeader>
      <CardContent className="gap-3">
        <Textarea
          aria-label="还考了什么"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          onBlur={() => void saveNotes()}
          maxLength={NOTES_MAX}
          rows={4}
          className="field-sizing-fixed"
          placeholder="想到什么写什么，比如：最后一道大题是解矩阵方程 AX=B"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            isPending={matching}
            isDisabled={!notes.trim()}
            onPress={() => void match()}
          >
            {matching && <Spinner data-icon="inline-start" />}
            {matching ? '正在对' : '对到考点上'}
          </Button>
          <Button variant="ghost" isDisabled={photoBusy !== null} onPress={() => fileRef.current?.click()}>
            {photoBusy === 'quote' ? <Spinner data-icon="inline-start" /> : <Camera data-icon="inline-start" />}
            拍一张记下的题
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void pickPhoto(f)
            }}
          />
        </div>

        {photo && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
            <span className="flex-1">识别这张照片（{photo.quote.cached ? '识别过，不花钱' : yuan(photo.quote.expectedYuan)}）</span>
            <Button size="sm" isPending={photoBusy === 'read'} onPress={() => void readPhoto()}>
              {photoBusy === 'read' && <Spinner data-icon="inline-start" />}
              识别
            </Button>
            <Button size="sm" variant="ghost" isDisabled={photoBusy === 'read'} onPress={() => setPhoto(null)}>
              取消
            </Button>
          </div>
        )}

        {error && <ModelError error={error.error} onRetry={error.retry} />}

        {items.length > 0 && (
          <ul className="flex flex-col">
            {items.map((it, i) => (
              <ItemRow
                key={`${i}:${it.text}`}
                item={it}
                name={it.pointId ? names.get(it.pointId) : undefined}
                busy={busyItem}
                mark={it.pointId ? marks[it.pointId] : undefined}
                onAct={(a) => void act(i, a)}
                onHit={() => it.pointId && onMark(it.pointId, 'hit')}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
