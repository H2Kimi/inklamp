import { useEffect, useRef, useState } from 'react'
import { BiliQrLogin } from './BiliQrLogin'
import { biliAccountLabel, useBiliAccount } from './useBiliAccount'

export function VideoBiliLogin({ hasPageClips, reloadClips }: { hasPageClips: boolean; reloadClips: () => Promise<void> }) {
  const [signedInHere, setSignedInHere] = useState(false)
  const { data, setData } = useBiliAccount(hasPageClips || signedInHere)
  const wasRelocating = useRef(false)
  const relocating = data?.configured && data.relocating
  useEffect(() => {
    if (relocating || wasRelocating.current) void reloadClips()
    wasRelocating.current = relocating === true
  }, [data, relocating, reloadClips])

  if (!data) return null
  if (data.configured) {
    // 登录后只有带字幕的视频能补上时间；补完还剩整集的，安静地说一句，免得以为登录没用
    const leftWhole = !relocating && hasPageClips
    if (!signedInHere && !relocating && !leftWhole) return null
    return (
      <div role="status" className="flex flex-col gap-1 px-1 text-sm">
        {signedInHere && <span>{biliAccountLabel(data.nickname)}</span>}
        {relocating && <span className="text-muted-foreground">正在给有字幕的视频标出从哪看到哪…</span>}
        {leftWhole && <span className="text-muted-foreground">标着「整集」的视频没有字幕，只能整集看</span>}
      </div>
    )
  }
  if (!hasPageClips) return null

  return (
    <div className="flex flex-col gap-2 rounded-lg bg-muted px-3 py-2.5">
      <BiliQrLogin inline expired={data.status === 'expired'} label="扫码登录 B 站，有字幕的视频能标出从哪看到哪" onSuccess={(account) => {
        setSignedInHere(true)
        setData(account)
      }} />
    </div>
  )
}
