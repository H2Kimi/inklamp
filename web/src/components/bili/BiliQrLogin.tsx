// shadcn 试点：设置页和课堂页的视频栏用，两处都在试点里，已换成 shadcn
import qrcode from 'qrcode-generator'
import { useEffect, useMemo, useRef, useState } from 'react'
import { type BiliSignedIn, pollBiliQr, startBiliQr } from '../../api/bili'
import { Button } from '../ui/button'

type ScanView =
  | { status: 'idle' | 'loading' | 'expired' | 'failed' }
  | { status: 'waiting' | 'scanned'; content: string }

const LABELS: Record<Exclude<ScanView['status'], 'idle'>, string> = {
  loading: '正在生成二维码…',
  waiting: '等待扫码，请打开 B 站 App 扫一扫',
  scanned: '已扫码，请在手机上确认',
  expired: '二维码已过期',
  failed: '扫码登录没成功，请重试',
}

function QrImage({ content }: { content: string }) {
  const { src, width } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(content)
    qr.make()
    const size = qr.getModuleCount() + 8
    const scale = Math.ceil(200 / size)
    return { src: qr.createDataURL(scale, 4 * scale), width: size * scale }
  }, [content])
  return <img src={src} width={width} height={width} alt="B 站登录二维码" className="block h-auto max-w-full self-start [image-rendering:pixelated]" />
}

export function BiliQrLogin({
  label = '扫码登录',
  inline = false,
  expired = false,
  onSuccess,
}: {
  label?: string
  inline?: boolean
  expired?: boolean
  onSuccess: (account: BiliSignedIn) => void
}) {
  const [view, setView] = useState<ScanView>({ status: 'idle' })
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  async function start() {
    active.current?.abort()
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setView({ status: 'loading' })
    try {
      const qr = await startBiliQr(signal)
      if (signal.aborted) return
      setView({ status: 'waiting', content: qr.qrContent })
      while (!signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        if (signal.aborted) return
        const result = await pollBiliQr(qr.id, signal)
        if (signal.aborted) return
        if (result.status === 'success') {
          setView({ status: 'idle' })
          onSuccess(result.account)
          return
        }
        if (result.status === 'waiting' || result.status === 'scanned') {
          setView({ status: result.status, content: qr.qrContent })
        } else {
          setView({ status: result.status })
          return
        }
      }
    } catch {
      if (!signal.aborted) setView({ status: 'failed' })
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  function close() {
    active.current?.abort()
    setView({ status: 'idle' })
  }

  if (view.status === 'idle') {
    return (
      <div className="flex flex-col gap-2">
        {expired && <p role="status" className="text-sm text-muted-foreground">登录过期，重新扫码</p>}
        <Button size="sm" variant="secondary" className={`w-fit max-w-full ${inline ? 'h-auto min-h-7 py-1 whitespace-normal text-left' : ''}`} onPress={() => void start()}>
          {label}
        </Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {'content' in view && <QrImage content={view.content} />}
      <p role="status" className={`text-sm ${view.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>{LABELS[view.status]}</p>
      <div className="flex gap-2">
        {(view.status === 'expired' || view.status === 'failed') && (
          <Button size="sm" variant="secondary" onPress={() => void start()}>换一个二维码</Button>
        )}
        <Button size="sm" variant="ghost" onPress={close}>收起</Button>
      </div>
    </div>
  )
}
