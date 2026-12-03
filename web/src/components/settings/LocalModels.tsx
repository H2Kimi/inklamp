import { useId, useState } from 'react'
import { request } from '../../api/client'
import { useAction, useApi } from '../../api/hooks'
import { saveModel, testModel, type ModelProvider, type ModelTest, type SavedModel } from '../../api/model'
import { Button } from '../ui/button'
import { Field, FieldLabel } from '../ui/field'
import { NativeSelect, NativeSelectOption } from '../ui/native-select'
import { Spinner } from '../ui/spinner'
import { Switch } from '../ui/switch'

const path = '/api/llm/model'
const warning = '这个模型可能讲不好课，建议只用来分资料、找重复题。'

interface LocalModel { provider: string; model: string }
interface Hybrid { enabled: boolean; selection: LocalModel | null }
type Checked = ModelTest & { classroomReady?: boolean }

export function ModelQuality({ result }: { result: Checked }) {
  if (result.classroomReady === undefined) return null
  return <p className="text-sm text-muted-foreground" role="status">{result.classroomReady ? '连上了，课堂小测通过。' : warning}</p>
}

function same(a?: LocalModel | null, b?: LocalModel | null) {
  return !!a && a.provider === b?.provider && a.model === b.model
}

export default function LocalModels({ providers, primary, cloud, onSaved }: {
  providers: ModelProvider[]; primary?: SavedModel; cloud: boolean; onSaved: (model: SavedModel, result: Checked) => void
}) {
  const switchId = useId()
  const hybrid = useApi((signal) => request<Hybrid>(path + '/hybrid', { signal }), [primary?.provider])
  const [models, setModels] = useState<LocalModel[]>()
  const [choice, setChoice] = useState<LocalModel>()
  const [checked, setChecked] = useState<Checked>()
  const [changing, setChanging] = useState<boolean>()
  const selected = choice ?? hybrid.data?.selection ?? undefined
  const sameSaved = same(selected, hybrid.data?.selection)
  const name = (m: LocalModel) => `${providers.find((p) => p.id === m.provider)?.name ?? m.provider} · ${m.model}`
  const discover = useAction(async () => {
    const found = await request<{ models: LocalModel[] }>(path + '/discover', { method: 'POST' })
    setModels(found.models)
    setChoice(found.models.find((m) => same(m, selected)) ?? found.models[0])
    setChecked(undefined)
  }, { silent: true })
  const test = useAction(async () => {
    if (selected) setChecked(await testModel(selected))
  }, { silent: true })
  const save = useAction(async () => {
    if (selected && checked?.verification) onSaved(await saveModel(selected, checked.verification), checked)
  }, { silent: true })
  const toggle = useAction(async (enabled: boolean) => {
    const body = enabled && !sameSaved ? { ...selected, verification: checked?.verification, enabled } : { enabled }
    setChanging(enabled)
    try { hybrid.setData(await request<Hybrid>(path + '/hybrid', { method: 'PUT', body })) }
    finally { setChanging(undefined) }
  }, { silent: true })
  const busy = discover.pending || test.pending || save.pending || toggle.pending
  const error = discover.error ?? test.error ?? save.error ?? toggle.error ?? hybrid.error
  const verified = !!checked?.verification
  const enabled = hybrid.data?.enabled === true
  const switchDisabled = busy || !hybrid.data || (!enabled && (!cloud || (!sameSaved && !verified)))
  return (
    <section aria-label="本机模型" className="grid grid-cols-1 gap-2 border-t border-border pt-3 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" isPending={discover.pending} isDisabled={busy} onPress={() => void discover.run()}>
          {discover.pending && <Spinner aria-hidden data-icon="inline-start" />}
          找本机模型
        </Button>
        {models?.length === 0 && <span role="status" className="text-sm text-muted-foreground">没找到。先打开 Ollama，或在 LM Studio 里启动服务，再试一次。</span>}
      </div>
      {!!models?.length && (
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect aria-label="选择本机模型" size="sm" className="min-w-0 max-w-full"
            value={models.findIndex((m) => same(m, selected))} disabled={busy}
            onChange={(e) => { setChoice(models[Number(e.currentTarget.value)]); setChecked(undefined) }}>
            {models.map((m, i) => <NativeSelectOption key={i} value={i}>{name(m)}</NativeSelectOption>)}
          </NativeSelect>
          <Button size="sm" variant="secondary" isPending={test.pending} isDisabled={busy} onPress={() => { setChecked(undefined); void test.run() }}>
            {test.pending && <Spinner aria-hidden data-icon="inline-start" />}
            测一下
          </Button>
          {verified && primary?.source !== 'environment' && !same(selected, primary) && (
            <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void save.run()}>{primary ? '改用它上课和判分' : '接上这个模型'}</Button>
          )}
        </div>
      )}
      {checked && <ModelQuality result={checked} />}
      <Field orientation="horizontal" className="w-fit" data-disabled={switchDisabled || undefined}>
        <Switch id={switchId} isSelected={changing ?? enabled} isDisabled={switchDisabled} onChange={(on) => void toggle.run(on)} />
        <FieldLabel htmlFor={switchId} className="font-normal">便宜的活交给本机模型</FieldLabel>
      </Field>
      <p className="text-xs text-muted-foreground">{enabled && hybrid.data?.selection ? `${name(hybrid.data.selection)} 分资料、找重复，云端负责上课和判分。`
        : cloud ? '选一个本机模型并测一下，云端继续上课和判分。' : '接上云端模型后，可以让本机帮忙分资料、找重复。'}</p>
      {enabled && !sameSaved && verified && <Button className="w-fit" size="sm" variant="secondary" isDisabled={busy} onPress={() => void toggle.run(true)}>换用选中的分工模型</Button>}
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
    </section>
  )
}
