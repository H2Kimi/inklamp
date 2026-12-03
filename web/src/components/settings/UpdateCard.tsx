import { useEffect, useId, useState, useSyncExternalStore } from 'react'
import { request, type RequestOptions } from '../../api/client'
import { useAction } from '../../api/hooks'
import { Button } from '../ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '../ui/card'
import { Field, FieldLabel } from '../ui/field'
import { Spinner } from '../ui/spinner'
import { Switch } from '../ui/switch'

interface UpdateInfo {
  currentVersion: string
  configured: boolean
  enabled: boolean
  result: 'unconfigured' | 'disabled' | 'unchecked' | 'offline' | 'current' | 'available'
  latest: { version: string; url: string } | null
}

let state: { info?: UpdateInfo; failed?: boolean } = {}
let started = false
let sequence = 0
const listeners = new Set<() => void>()
const snapshot = () => state
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify) } }

async function load(path = '/api/update', opts?: RequestOptions) {
  const id = ++sequence
  try {
    const info = await request<UpdateInfo>(path, opts)
    if (id === sequence) state = { info }
  } catch {
    if (id === sequence) state = { ...state, failed: true }
  }
  if (id === sequence) for (const fn of listeners) fn()
}

function useUpdates() {
  const data = useSyncExternalStore(subscribe, snapshot, snapshot)
  useEffect(() => {
    if (!started) { started = true; void load() }
  }, [])
  return data
}

function Download({ latest, rail = false }: { latest: NonNullable<UpdateInfo['latest']>; rail?: boolean }) {
  const label = `有新版本 ${latest.version}`
  return <a className="w-fit text-xs text-foreground underline underline-offset-4" href={latest.url} target="_blank" rel="noreferrer"
    title={label} aria-label={label}>{rail ? '新版' : label}</a>
}

export function UpdateNotice({ rail }: { rail: boolean }) {
  const { info } = useUpdates()
  return info?.enabled && info.latest ? <div className={rail ? 'pt-1' : 'px-3 pt-1'}><Download latest={info.latest} rail={rail} /></div> : null
}

export default function UpdateCard() {
  const switchId = useId()
  const { info, failed } = useUpdates()
  const [changing, setChanging] = useState<boolean>()
  const check = useAction(() => load('/api/update/check', { method: 'POST' }))
  const toggle = useAction(async (enabled: boolean) => {
    setChanging(enabled)
    try { await load('/api/update', { method: 'PUT', body: { enabled } }) }
    finally { setChanging(undefined) }
  })
  return (
    <Card>
      <CardHeader className="items-baseline">
        <CardTitle role="heading" aria-level={3}>软件更新</CardTitle>
        {info && <CardAction className="text-sm text-muted-foreground">当前版本 {info.currentVersion}</CardAction>}
      </CardHeader>
      <CardContent className="gap-2">
        {info && <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Field orientation="horizontal" className="w-fit" data-disabled={toggle.pending || undefined}>
            <Switch id={switchId} isSelected={changing ?? info.enabled} isDisabled={toggle.pending} onChange={(on) => void toggle.run(on)} />
            <FieldLabel htmlFor={switchId} className="font-normal">启动时检查更新</FieldLabel>
          </Field>
          <Button size="sm" variant="secondary" isPending={check.pending}
            isDisabled={!info.configured || !info.enabled || toggle.pending} onPress={() => void check.run()}>
            {check.pending && <Spinner aria-hidden data-icon="inline-start" />}
            检查更新
          </Button>
          {info.latest && <Download latest={info.latest} />}
        </div>}
        {failed ? <div className="flex items-center gap-2 text-sm" role="status">暂时读不到更新设置。
          <Button size="sm" variant="ghost" onPress={() => void load()}>重试</Button></div>
          : <p className="text-xs text-muted-foreground" role="status">{!info ? '正在读取版本…'
            : !info.enabled ? '更新检查已关闭。' : !info.configured ? '这个版本还没有配置发布页。'
            : info.result === 'offline' ? '暂时查不到版本，稍后再试。' : info.result === 'current' ? '已是最新版本。' : null}</p>}
      </CardContent>
    </Card>
  )
}
