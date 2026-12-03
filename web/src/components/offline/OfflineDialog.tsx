import { Xmark } from '@gravity-ui/icons'
import { useId, useState } from 'react'
import { errorMessage } from '../../api/client'
import { type OfflineScope, downloadOfflinePack, importOfflineScores, maxScoreCode, offlineScopes } from '../../api/offline'
import { useCourses } from '../../api/store'
import { link, navigate, useRoute } from '../../lib/router'
import { Button } from '../ui/button'
import { Dialog, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Field, FieldLabel } from '../ui/field'
import { NativeSelect, NativeSelectOption } from '../ui/native-select'
import { Spinner } from '../ui/spinner'
import { Textarea } from '../ui/textarea'

export default function OfflineDialog({ onClose }: { onClose: () => void }) {
  const id = useId()
  const { courses, loading, error: courseError } = useCourses()
  const route = useRoute()
  const [selected, setSelected] = useState(route.page === 'course' ? route.courseId : '')
  const course = courses?.find(c => c.id === selected) ?? courses?.[0]
  const [mode, setMode] = useState<'export' | 'import'>('export')
  const [scope, setScope] = useState<OfflineScope>('today')
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [imported, setImported] = useState(false)
  function close() {
    onClose()
    // 首页和计划都在打开页面时排程，关闭弹窗时读回刚导入的作答。
    if (imported && (route.page === 'home' || route.page === 'plan' || (route.page === 'mistakes' && !route.query.q))) window.location.reload()
  }
  function openMistakes() {
    const target = link.mistakes({ course: course?.id })
    onClose()
    if (window.location.hash === target) window.location.reload()
    else navigate(target)
  }
  function clear() { setError(''); setMessage('') }
  async function submit() {
    if (!course || pending) return
    clear()
    setPending(true)
    try {
      if (mode === 'export') {
        const bytes = await downloadOfflinePack(course.id, scope)
        setMessage(`已下载练习包（${(bytes / 1_000_000).toFixed(2)} MB）。`)
      } else {
        const { added, duplicates } = await importOfflineScores(course.id, code)
        if (added) setImported(true)
        setMessage(`新记入 ${added} 道，已记过 ${duplicates} 道。`)
      }
    } catch (e) {
      setError(errorMessage(e))
    } finally { setPending(false) }
  }
  return (
    <Dialog isOpen isDismissable={!pending} isKeyboardDismissDisabled={pending} showCloseButton={false}
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[460px]" onOpenChange={open => { if (!open && !pending) close() }}>
      <DialogClose variant="ghost" size="icon-sm" className="absolute top-4 right-4" aria-label="关闭" isDisabled={pending}>
        <Xmark />
      </DialogClose>
      <DialogHeader><DialogTitle className="text-lg">离线练习包</DialogTitle></DialogHeader>
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex gap-1 rounded-xl bg-muted p-1" role="group" aria-label="练习包操作">
          {(['export', 'import'] as const).map(k =>
            <Button key={k} size="sm" className="flex-1" variant={k === mode ? 'default' : 'ghost'} aria-pressed={mode === k}
              isDisabled={pending} onPress={() => { setMode(k); clear() }}>{k === 'export' ? '导出练习包' : '导入手机成绩'}</Button>)}
        </div>
        {course ? <>
          <Field className="gap-1.5">
            <FieldLabel htmlFor={`${id}-course`}>课程</FieldLabel>
            <NativeSelect id={`${id}-course`} className="w-full" value={course.id} disabled={pending} onChange={e => { setSelected(e.target.value); clear() }}>
              {courses?.map(c => <NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
          {mode === 'export' ? <>
            <Field className="gap-1.5">
              <FieldLabel htmlFor={`${id}-scope`}>练习范围</FieldLabel>
              <NativeSelect id={`${id}-scope`} className="w-full" value={scope} disabled={pending} onChange={e => { setScope(e.target.value as OfflineScope); clear() }}>
                {Object.entries(offlineScopes).map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
              </NativeSelect>
            </Field>
            <p className="text-sm text-muted-foreground">把文件发到手机，用浏览器打开。电脑关机也能练。</p>
          </> : <Field className="gap-1.5">
            <FieldLabel htmlFor={`${id}-code`}>成绩文字</FieldLabel>
            <Textarea id={`${id}-code`} rows={4} className="field-sizing-fixed" value={code} disabled={pending} maxLength={maxScoreCode + 1}
              placeholder="在手机练习包里点「导出成绩」，把复制的文字粘贴在这里。"
              onChange={e => { setCode(e.target.value); clear() }} />
          </Field>}
        </> : <p className="text-sm text-muted-foreground">{courseError?.message || (loading ? '正在读取课程…' : '先在电脑上建一门课，或打开示例课。')}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {message && <div className="flex items-center justify-between gap-2">
          <p role="status" className="text-sm">{message}</p>
          {mode === 'import' && <Button size="sm" variant="ghost" onPress={openMistakes}>看错题本</Button>}
        </div>}
      </div>
      <DialogFooter>
        <Button variant="ghost" onPress={close} isDisabled={pending}>关闭</Button>
        <Button onPress={() => void submit()} isPending={pending} isDisabled={!course || pending || (mode === 'import' && !code.trim())}>
          {pending && <Spinner aria-hidden data-icon="inline-start" />}
          {mode === 'export' ? '导出手机练习包' : '确认导入'}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
