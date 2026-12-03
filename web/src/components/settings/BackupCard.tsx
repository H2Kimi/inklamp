import { useEffect, useRef, useState } from 'react'
import { type BackupPreview, discardPreview, downloadBackup, inspectBackup, restoreBackup } from '../../api/backup'
import { errorMessage, isAbort } from '../../api/client'
import { AlertDialog, AlertDialogCancel, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card'
import { Spinner } from '../ui/spinner'

export default function BackupCard() {
  const input = useRef<HTMLInputElement>(null)
  const upload = useRef<AbortController | null>(null)
  const staged = useRef<string | null>(null)
  const [preview, setPreview] = useState<BackupPreview | null>(null)
  const [pending, setPending] = useState<'export' | 'inspect' | 'restore' | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  useEffect(() => () => {
    upload.current?.abort()
    if (staged.current) void discardPreview(staged.current).catch(() => {})
  }, [])

  async function download() {
    setError('')
    setStatus('')
    setPending('export')
    try {
      await downloadBackup()
      setStatus('备份已开始下载。')
    } catch (e) { setError(errorMessage(e)) }
    finally { setPending(null) }
  }

  async function choose(file: File) {
    const controller = new AbortController()
    upload.current = controller
    setError('')
    setStatus('')
    setPending('inspect')
    try {
      const data = await inspectBackup(file, controller.signal)
      staged.current = data.id
      setPreview(data)
    } catch (e) { if (!isAbort(e)) setError(errorMessage(e)) }
    finally { setPending(null) }
  }

  function cancel() {
    if (staged.current) void discardPreview(staged.current).catch(() => {})
    staged.current = null
    setPreview(null)
  }

  async function restore() {
    if (!preview) return
    setPending('restore')
    try {
      await restoreBackup(preview.id)
      staged.current = null
      window.location.reload()
    } catch (e) {
      cancel()
      setError(errorMessage(e))
      setPending(null)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>备份与恢复</CardTitle>
        <CardDescription>换电脑或重装前，把课程、资料、照片和学习记录一起带走。</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" isDisabled={!!pending} isPending={pending === 'export'} onPress={() => void download()}>
            {pending === 'export' && <Spinner aria-hidden data-icon="inline-start" />}
            {pending === 'export' ? '正在整理备份…' : '备份到一个文件'}
          </Button>
          <Button size="sm" variant="secondary" isDisabled={!!pending} isPending={pending === 'inspect'} onPress={() => input.current?.click()}>
            {pending === 'inspect' && <Spinner aria-hidden data-icon="inline-start" />}
            {pending === 'inspect' ? '正在检查备份…' : '从备份恢复'}
          </Button>
          <input ref={input} type="file" accept=".inklamp-backup" aria-label="选择备份文件" hidden onChange={e => {
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (file) void choose(file)
          }} />
        </div>
        <p className="text-[13px] text-muted-foreground">模型 Key 和登录信息只留在本机。</p>
        {status && <p role="status" className="text-sm">{status}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </CardContent>
      <AlertDialog isOpen={!!preview} isKeyboardDismissDisabled className="data-[size=default]:sm:max-w-[440px]"
        onOpenChange={open => { if (!open && pending !== 'restore') cancel() }}>
        <AlertDialogHeader><AlertDialogTitle>从这份备份恢复？</AlertDialogTitle></AlertDialogHeader>
        <div className="space-y-3 text-sm">
          {preview && <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-muted-foreground">备份内容</dt><dd>{preview.courseCount} 门课</dd>
            <dt className="text-muted-foreground">备份时间</dt><dd>{new Date(preview.createdAt).toLocaleString('zh-CN', { hour12: false })}</dd>
          </dl>}
          <p className="font-medium">会替换这台电脑上现在的数据。</p>
          <p className="text-muted-foreground">替换前会自动留一份备份。恢复后需要重新登录。</p>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel variant="ghost" autoFocus isDisabled={pending === 'restore'}>取消</AlertDialogCancel>
          <Button isPending={pending === 'restore'} onPress={() => void restore()}>
            {pending === 'restore' && <Spinner aria-hidden data-icon="inline-start" />}
            {pending === 'restore' ? '正在恢复…' : '确认替换并恢复'}
          </Button>
        </AlertDialogFooter>
      </AlertDialog>
    </Card>
  )
}
