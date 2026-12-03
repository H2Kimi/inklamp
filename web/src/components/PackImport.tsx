/**
 * 从课程包导入（建课页 #/new?from=pack 用）：选或拖入 .cpack → POST /api/packs/inspect 预览（课程名、学校、年份、题数、考点数）
 * → 填课程名、考试日期（可不填）、基础 → POST /api/packs/import → onImported(新课程 id)。
 * 导入成功后这里已经调了 reloadCourses()，调用方只管跳转。
 */
import { CloudArrowUpIn, FileZipper } from '@gravity-ui/icons'
import type { CalendarDate } from '@internationalized/date'
import { type DragEvent, useId, useRef, useState } from 'react'
import { type Base, type PackImportResult, type PackInspect, importPack, inspectPack } from '../api'
import { useAction, useApi } from '../api/hooks'
import { reloadCourses } from '../api/store'
import { notify } from '../lib/notify'
import { Button } from './ui/button'
import { Card, CardContent, CardFooter, CardHeader } from './ui/card'
import { Field, FieldLabel } from './ui/field'
import { Input } from './ui/input'
import { Spinner } from './ui/spinner'
import { ErrorState, Loading } from './ui/states'
import { BaseField, ExamDateField } from './course/CourseInfoCard'

/** 年份：2021、2022、2023 → 2021–2023 年；学年写法（2023-2024 …）多于两个时写「首 至 尾」 */
function yearsText(years: string[]): string {
  const ys = [...new Set(years)].sort()
  if (ys.length === 0) return ''
  const nums = ys.map(Number)
  const numeric = nums.every((n) => Number.isInteger(n))
  const consecutive = numeric && nums.every((n, i) => i === 0 || n === nums[i - 1] + 1)
  const unit = numeric ? ' 年' : ''
  if (ys.length > 1 && consecutive) return `${ys[0]}–${ys[ys.length - 1]}${unit}`
  if (ys.length <= 2) return `${ys.join('、')}${unit}`
  return `${ys[0]} 至 ${ys[ys.length - 1]}${unit}`
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export default function PackImport({ onImported }: { onImported: (courseId: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  // n：每选一次文件换一个 key，表单回到这个包的默认值
  const [pick, setPick] = useState<{ file: File; n: number } | null>(null)
  const [over, setOver] = useState(false)

  const choose = () => inputRef.current?.click()
  const take = (file: File | undefined) => {
    if (file) setPick((p) => ({ file, n: (p?.n ?? 0) + 1 }))
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    take(e.dataTransfer.files[0])
  }
  const dragProps = {
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      setOver(true)
    },
    onDragLeave: () => setOver(false),
    onDrop,
  }

  return (
    <Card {...dragProps}>
      <input
        ref={inputRef}
        type="file"
        accept=".cpack,application/zip"
        hidden
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          take(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      {!pick ? (
        <CardContent>
          <div
            className={`flex flex-col items-center gap-3 rounded-2xl border border-dashed py-12 text-sm text-muted-foreground transition-colors ${
              over ? 'border-foreground/40 bg-muted/60' : 'border-border'
            }`}
          >
            <CloudArrowUpIn className="size-5" />
            把同学发来的课程包（.cpack 文件）拖到这里
            <Button size="sm" variant="secondary" onPress={choose}>
              选择文件
            </Button>
          </div>
        </CardContent>
      ) : (
        <Picked
          key={pick.n}
          file={pick.file}
          over={over}
          onPickAgain={choose}
          onImported={(r) => {
            void reloadCourses()
            notify(`已导入「${r.course.name}」`)
            onImported(r.course.id)
          }}
        />
      )}
    </Card>
  )
}

function Picked({
  file,
  over,
  onPickAgain,
  onImported,
}: {
  file: File
  over: boolean
  onPickAgain: () => void
  onImported: (r: PackImportResult) => void
}) {
  const info = useApi(() => inspectPack(file), [file])
  return (
    <>
      <CardHeader className={`flex items-center gap-2 rounded-xl transition-colors ${over ? 'bg-muted/60' : ''}`}>
        <FileZipper className="size-4 flex-none text-muted-foreground" />
        <span className="min-w-0 truncate text-sm" title={file.name}>
          {file.name}
        </span>
        <span className="flex-none text-xs text-muted-foreground tabular-nums">{sizeText(file.size)}</span>
        <Button size="sm" variant="ghost" className="ml-auto flex-none" onPress={onPickAgain}>
          换一个文件
        </Button>
      </CardHeader>
      {info.error ? (
        <CardContent>
          <ErrorState error={info.error} className="py-10!" />
        </CardContent>
      ) : !info.data ? (
        <CardContent>
          <Loading className="py-10!" />
        </CardContent>
      ) : (
        <ImportForm file={file} inspect={info.data} onImported={onImported} />
      )}
    </>
  )
}

function ImportForm({ file, inspect, onImported }: { file: File; inspect: PackInspect; onImported: (r: PackImportResult) => void }) {
  const nameId = useId()
  const { manifest, counts } = inspect
  const [name, setName] = useState(manifest.course.name)
  const [date, setDate] = useState<CalendarDate | null>(null)
  const [unknownDate, setUnknownDate] = useState(true)
  const [base, setBase] = useState<Base>('zero')

  const act = useAction(
    () =>
      importPack(file, {
        name: name.trim(),
        ...(date && !unknownDate ? { examAt: date.toString() } : {}),
        base,
      }),
    { onSuccess: onImported },
  )

  const years = yearsText(manifest.years)
  const sub = [manifest.course.school, years ? `${years}${years.endsWith('年') ? '' : ' '}的卷子` : null].filter(Boolean).join(' · ')
  const stats: [number, string][] = [
    [counts.papers, '套卷'],
    [counts.questions, '道题'],
    [counts.effectivePoints ?? counts.points, '个考点'],
  ]
  if (counts.generated) stats.push([counts.generated, '道 AI 出的题'])
  if (counts.overrides > 0) stats.push([counts.overrides, '条修正'])

  return (
    <>
      <CardContent className="gap-5">
        <div className="flex flex-col gap-1.5 rounded-xl bg-muted px-4 py-3">
          <div className="truncate font-medium" title={manifest.course.name}>
            {manifest.course.name}
          </div>
          {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
          <div className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-sm tabular-nums">
            {stats.map(([n, unit]) => (
              <span key={unit}>
                <b className="font-semibold">{n}</b> <span className="text-muted-foreground">{unit}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-5">
          <Field className="gap-2">
            <FieldLabel htmlFor={nameId}>课程名</FieldLabel>
            <Input id={nameId} value={name} onChange={(e) => setName(e.currentTarget.value)} required maxLength={100} />
          </Field>
          <ExamDateField date={date} unknown={unknownDate} onDate={setDate} onUnknown={setUnknownDate} />
        </div>

        <BaseField value={base} onChange={setBase} />
      </CardContent>
      <CardFooter className="flex justify-end">
        <Button isPending={act.pending} isDisabled={!name.trim()} onPress={() => void act.run()}>
          {act.pending && <Spinner />}
          导入
        </Button>
      </CardFooter>
    </>
  )
}
