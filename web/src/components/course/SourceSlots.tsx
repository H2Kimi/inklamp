/** 建课和资料页共用的上传入口和资料列表。 */
import { CircleCheck, ChevronDown, CloudArrowUpIn, FileText, Picture, TrashBin, TriangleExclamation } from '@gravity-ui/icons'
import { type DragEvent, type RefObject, useEffect, useRef, useState } from 'react'
import { canRecognize, type PaperSummary, type Source, type SourceRole } from '../../api'
import { isPhotoFile } from '../../lib/vision-images'
import { useModelStatus } from '../../api/modelStore'
import { AlertDialog, AlertDialogCancel, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { Spinner } from '../ui/spinner'
import PhotoOrder from './PhotoOrder'
import { ACCEPT, isUsableSource, recognizeLabel, ROLE_LABEL, roleOf, shortTerm, studentWarning } from './labels'
import type { PendingFile, UploadOptions } from './useUpload'

const hasFiles = (e: DragEvent | globalThis.DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')

/** 拖文件没落在框里时，别让浏览器直接打开文件（会离开页面） */
function useBlockWindowDrop() {
  useEffect(() => {
    const stop = (e: globalThis.DragEvent) => {
      if (hasFiles(e)) e.preventDefault()
    }
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => {
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
    }
  }, [])
}

/** 照片识别出卷头以后，名字后面带上学年和卷号：「照片卷 1（2023–2024 1-A）」 */
function displayName(s: Source): string {
  if (s.kind !== 'image' || !s.header) return s.fileName
  const tag = [shortTerm(s.header.term), s.header.paperCode].filter(Boolean).join(' ')
  return tag ? `${s.fileName}（${tag}）` : s.fileName
}

/** 拖放目标：拖进来时描边；松手把文件交给 onFiles */
function useDrop(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(0)
  const props = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setOver((n) => n + 1)
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return
      setOver((n) => Math.max(0, n - 1))
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setOver(0)
      const files = Array.from(e.dataTransfer.files)
      if (files.length) onFiles(files)
    },
  }
  return { over: over > 0, props }
}

function FileInput({ inputRef, onFiles }: { inputRef: RefObject<HTMLInputElement | null>; onFiles: (files: File[]) => void }) {
  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      accept={`${ACCEPT},.heic,.heif`}
      className="hidden"
      tabIndex={-1}
      aria-hidden
      onChange={(e) => {
        const files = Array.from(e.currentTarget.files ?? [])
        e.currentTarget.value = ''
        if (files.length) onFiles(files)
      }}
    />
  )
}

function SourceRow({
  s, paper, showPaper, on, onSelect, onMove, onDelete, onRecognize, busy, moving,
}: {
  s: Source
  paper?: PaperSummary
  showPaper: boolean
  on: boolean
  onSelect: () => void
  onMove: (role: SourceRole) => void
  onDelete: () => void
  onRecognize?: () => void
  busy: boolean
  moving: boolean
}) {
  const Icon = s.kind === 'image' ? Picture : FileText
  const role = roleOf(s)
  const isPaper = role === 'past_paper'
  const unusable = !isUsableSource(s)
  const toRecognize = canRecognize(s) && s.visionPages > 0
  const { status: model } = useModelStatus()
  const perPage = model && model.source !== 'none' ? model.visionYuanPerPage : null
  const warnings = s.warnings.map((w) => studentWarning(w, s)).filter((w): w is string => !!w)
  const name = displayName(s)
  return (
    <div className={`-mx-2 flex gap-3 rounded-xl px-2 py-2 ${on ? 'bg-muted' : 'hover:bg-muted/60'}`}>
      <Icon className="mt-2 size-4 flex-none text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="min-h-8 min-w-0 flex-1 truncate py-1 text-left outline-none focus-visible:underline"
            title={name}
            onClick={onSelect}
            aria-pressed={on}
          >
            {name}
          </button>
          <DropdownMenuTrigger>
            <Button size="sm" variant="secondary" aria-label={`修改「${s.fileName}」的资料类型`} isDisabled={moving || busy} className="flex-none">
              {ROLE_LABEL[role]}
              <ChevronDown className="size-3.5" />
            </Button>
            <DropdownMenu placement="bottom end" className="min-w-40" aria-label="资料类型" selectionMode="single" selectedKeys={[role]} onAction={(key) => onMove(key as SourceRole)}>
              {Object.entries(ROLE_LABEL).map(([id, label]) => (
                <DropdownMenuItem key={id} id={id}>{label}</DropdownMenuItem>
              ))}
            </DropdownMenu>
          </DropdownMenuTrigger>
          <Button size="icon-sm" variant="ghost" aria-label={`删除「${s.fileName}」`} isDisabled={busy} className="flex-none text-muted-foreground" onPress={onDelete}>
            <TrashBin className="size-3.5" />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground tabular-nums">
          {s.pageCount > 0 && <span>{s.pageCount} 页</span>}
          {unusable && <span>这份资料读不了</span>}
          {isPaper && showPaper && paper && (
            <span className="flex items-center gap-1">
              <CircleCheck className="size-3.5 text-foreground" />
              读出 {paper.questionCount} 道题
            </span>
          )}
          {isPaper && showPaper && !paper && !toRecognize && !unusable && <span>还没分析</span>}
          {!!s.visionRecognized && !toRecognize && <span>{s.visionRecognized} 页已识别</span>}
          {toRecognize && !onRecognize && <span>{s.visionPages} 页要识别</span>}
          {toRecognize && onRecognize && (
            <Button size="sm" variant="secondary" className="border border-border bg-card" isDisabled={busy} onPress={onRecognize}>
              {recognizeLabel(s.visionPages, perPage)}
            </Button>
          )}
        </div>
        {warnings.map((w, i) => (
          <p key={i} className="mt-1 flex gap-1.5 text-[13px] text-muted-foreground" title={w}>
            <TriangleExclamation className="mt-0.5 size-3.5 flex-none" />
            <span className="line-clamp-3 min-w-0">{w}</span>
          </p>
        ))}
      </div>
    </div>
  )
}

function PendingRow({ p }: { p: PendingFile }) {
  return (
    <div className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2 text-muted-foreground">
      <Spinner className="size-4 flex-none" />
      <span className="min-w-0 flex-1 truncate" title={p.name}>
        {p.name}
      </span>
      <span className="text-[13px]">上传中</span>
    </div>
  )
}

export interface SourceSlotsProps {
  sources: Source[]
  pending: PendingFile[]
  /** 资料 id → 读出的试卷；不传就不显示读题状态 */
  papers?: Map<string, PaperSummary>
  selectedId?: string
  onSelect: (id: string) => void
  onUpload: (files: File[], options?: UploadOptions) => void
  onRoleChange: (s: Source, role: SourceRole) => Promise<unknown>
  onDelete: (s: Source) => Promise<boolean>
  /** 资料行的「识别这 N 页」 */
  onRecognize?: (s: Source) => void
  /** 有任务在跑：识别按钮先不能点 */
  busy?: boolean
}

export default function SourceSlots({ sources, pending, papers, selectedId, onSelect, onUpload, onRoleChange, onDelete, onRecognize, busy = false }: SourceSlotsProps) {
  useBlockWindowDrop()
  const [confirm, setConfirm] = useState<Source | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [moving, setMoving] = useState<string | null>(null)
  const [photoGroup, setPhotoGroup] = useState<{ photos: File[]; other: File[] } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const photoNo = sources.filter((s) => s.kind === 'image').length + 1
  const hasSources = sources.length > 0 || pending.length > 0
  const pickFiles = (files: File[]) => {
    if (busy) return
    const photos = files.filter(isPhotoFile)
    if (photos.length <= 1) onUpload(files)
    else setPhotoGroup({ photos, other: files.filter((f) => !isPhotoFile(f)) })
  }
  const drop = useDrop(pickFiles)

  return (
    <>
      <Card>
        <CardHeader className="flex items-center gap-2">
          <CardTitle role="heading" aria-level={3} className="text-base">课程资料</CardTitle>
          {sources.length > 0 && <span className="text-sm text-muted-foreground tabular-nums">{sources.length} 份</span>}
        </CardHeader>
        <CardContent className="gap-1">
          <FileInput inputRef={input} onFiles={pickFiles} />
          <button
            {...drop.props}
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            className={`mb-2 flex w-full flex-col items-center gap-1.5 rounded-2xl border border-dashed px-4 outline-none focus-visible:border-foreground disabled:opacity-60 ${hasSources ? 'py-4' : 'py-10'} ${drop.over ? 'border-foreground bg-muted' : 'border-border hover:border-muted-foreground'}`}
          >
            <CloudArrowUpIn className="size-6 text-muted-foreground" />
            <span className="font-medium">把这门课的资料拖进来</span>
            <span className="text-sm text-muted-foreground">往年卷、课件、老师划的重点、习题、教材、笔记都行</span>
            {!hasSources && <span className="text-[13px] text-muted-foreground">支持 Word、PDF、PPT、照片和文本</span>}
            <span className="mt-1 rounded-full bg-muted px-4 py-1.5 text-sm">选文件</span>
          </button>
          {sources.map((s) => (
            <SourceRow
              key={s.id}
              s={s}
              paper={papers?.get(s.id)}
              showPaper={!!papers}
              on={s.id === selectedId}
              onSelect={() => onSelect(s.id)}
              moving={moving === s.id}
              busy={busy}
              onRecognize={onRecognize ? () => onRecognize(s) : undefined}
              onMove={async (to) => {
                if (to === roleOf(s)) return
                setMoving(s.id)
                try {
                  await onRoleChange(s, to)
                } finally {
                  setMoving(null)
                }
              }}
              onDelete={() => setConfirm(s)}
            />
          ))}
          {pending.map((p) => <PendingRow key={p.key} p={p} />)}
        </CardContent>
      </Card>

      {photoGroup && (
        <PhotoOrder
          files={photoGroup.photos}
          defaultName={`照片 ${photoNo}`}
          onClose={() => setPhotoGroup(null)}
          onUpload={(photos, photoName) => {
            onUpload([...photoGroup.other, ...photos], { photoName })
            setPhotoGroup(null)
          }}
        />
      )}
      <AlertDialog isKeyboardDismissDisabled isOpen={!!confirm} onOpenChange={(open) => !open && !deleting && setConfirm(null)} className="data-[size=default]:sm:max-w-[420px]">
        <AlertDialogHeader>
          <AlertDialogTitle className="break-all">删掉「{confirm?.fileName}」？</AlertDialogTitle>
          <AlertDialogDescription>从这门课里拿掉，从它读出来的题也一起删。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel isDisabled={deleting}>取消</AlertDialogCancel>
          <Button
            isPending={deleting}
            onPress={async () => {
              if (!confirm) return
              setDeleting(true)
              const ok = await onDelete(confirm)
              setDeleting(false)
              if (ok) setConfirm(null)
            }}
          >
            {deleting && <Spinner />}
            删除
          </Button>
        </AlertDialogFooter>
      </AlertDialog>
    </>
  )
}
