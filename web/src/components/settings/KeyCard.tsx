/**
 * 接 AI 的卡片（首页第一次用、设置页共用）。
 * - 粘贴 Key → 本机认出是哪家（认不准时让学生选）→ 自动连一下 → 连得上就直接保存，显示「已接上」（审查 1-4：不先显示「已连接」再要学生点保存）
 * - Key 输入框不是密码框、也不在 <form> 里：浏览器不会弹「要保存密码吗」，Key 不会被存进密码管理器
 * - 「清除」要再确认一次（审查 1-6）
 * - 保存、清除、测试的结果写进 api/modelStore，侧栏马上跟着变
 * shadcn 试点：首页和设置页都在试点里，这个卡片直接换成 shadcn。
 */
import { ChevronDown } from '@gravity-ui/icons'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  clearModel, getModelList, getModelProviders, identifyModel, modelKeyRequired, modelListDraft, offersModelList, saveModel, testModel,
  type ModelDraft, type ModelProtocol, type ModelProvider, type ModelTest, type SavedModel,
} from '../../api/model'
import { providerName, reloadModelStatus, setModelStatus, setModelTest, useModelStatus } from '../../api/modelStore'
import { useAction, useApi } from '../../api/hooks'
import { imeComposing } from '../../lib/ime'
import { useRoute } from '../../lib/router'
import { ErrorState, Loading } from '../ui/states'
import { AlertDialog, AlertDialogCancel, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card'
import { Checkbox } from '../ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { Field, FieldGroup, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import { NativeSelect, NativeSelectOption } from '../ui/native-select'
import { Spinner } from '../ui/spinner'
import LocalModels, { ModelQuality } from './LocalModels'
import ModelNameInput from './ModelNameInput'

type AdvancedDraft = Pick<ModelDraft, 'baseUrl' | 'model' | 'visionModel' | 'protocol' | 'promptCache'>

/** 第一次用时推荐的那家：国内手机号能注册、能直接充值 */
const RECOMMENDED = 'deepseek'
const isLocalPreset = (preset: ModelProvider) => 'local' in preset && preset.local === true

function Balance({ test }: { test: ModelTest }) {
  if (!test.available) return <p role="alert" className="text-sm text-destructive">余额不足，到服务商网站充值后再试。</p>
  const balances = test.balances.map(({ currency, total }) => `${currency === 'CNY' ? '¥' : 'US$'}${total}`)
  return (
    <>
      <ModelQuality result={test} />
      {balances.length > 0 && <p className="text-sm text-muted-foreground">余额 <span className="tabular-nums">{balances.join(' / ')}</span></p>}
      {test.limitRemainingUsd !== undefined && <p className="text-sm text-muted-foreground">这个 Key 还能用 {`US$${test.limitRemainingUsd}`}</p>}
    </>
  )
}

/**
 * 去哪拿 Key（审查 1-3）：先推荐一家、写清大概花多少，其余收进「其他网站」。
 * open：第一次用时直接展开；设置页里已经接上了就收起来。
 */
function KeyLinks({ providers, open }: { providers: ModelProvider[]; open: boolean }) {
  const linked = providers.filter(({ keyUrl }) => keyUrl)
  const rec = linked.find(({ id }) => id === RECOMMENDED)
  const others = linked.filter(({ id }) => id !== RECOMMENDED)
  const body = (
    <div className="grid gap-2 text-sm">
      {rec && (
        <p className="text-muted-foreground">
          推荐用 {rec.name}：用手机号注册，充值后创建一个 Key，复制回来粘贴到上面。一门课大约花 ¥1。
          <a href={rec.keyUrl} target="_blank" rel="noreferrer" className="ml-1 whitespace-nowrap text-foreground underline underline-offset-4">
            打开 {rec.name} 网站
          </a>
        </p>
      )}
      {others.length > 0 && (
        <details className="text-muted-foreground">
          <summary className="w-fit cursor-pointer hover:text-foreground">其他网站</summary>
          <ul className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-3">
            {others.map(({ id, name, keyUrl }) => (
              <li key={id}>
                <a href={keyUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-foreground">{name}</a>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
  if (open) return body
  return (
    <details className="text-sm text-muted-foreground">
      <summary className="w-fit cursor-pointer hover:text-foreground">去哪拿 Key</summary>
      <div className="mt-2">{body}</div>
    </details>
  )
}

function AdvancedFields({ preset, saved, apiKey, fields, update, expanded, setExpanded, disabled }: {
  preset: ModelProvider
  saved?: SavedModel
  apiKey: string
  fields: AdvancedDraft
  update: (patch: AdvancedDraft) => void
  expanded: boolean
  setExpanded: (expanded: boolean) => void
  disabled: boolean
}) {
  const id = useId()
  const base = saved ?? preset
  const protocol = fields.protocol ?? base.protocol
  const baseUrl = fields.baseUrl ?? base.baseUrl
  const draft = useMemo(() => modelListDraft(preset.id, protocol, baseUrl, apiKey, saved?.provider),
    [preset.id, protocol, baseUrl, apiKey, saved?.provider])
  const [requested, setRequested] = useState<typeof draft>()
  const list = useApi((signal) => getModelList(draft!, signal), [draft], { enabled: !!draft && requested === draft })
  const models = list.error ? undefined : list.data
  const listButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (models && document.activeElement === listButton.current) document.getElementById(`${id}-model`)?.focus()
  }, [models, id])
  return (
    <Collapsible isExpanded={expanded} onExpandedChange={setExpanded} className="group/advanced">
      <CollapsibleTrigger className="inline-flex w-fit items-center gap-1 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
        高级 <ChevronDown className="size-3.5 transition-transform group-data-[expanded]/advanced:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <FieldGroup className="gap-3 pt-2">
          {preset.id === 'custom' && (
            <Field>
              <FieldLabel htmlFor={`${id}-protocol`}>连接方式</FieldLabel>
              <NativeSelect
                id={`${id}-protocol`}
                className="w-full"
                value={protocol}
                disabled={disabled}
                onChange={(event) => update({ protocol: event.currentTarget.value as ModelProtocol })}
              >
                <NativeSelectOption value="openai">OpenAI 兼容</NativeSelectOption>
                <NativeSelectOption value="anthropic">Anthropic 兼容</NativeSelectOption>
              </NativeSelect>
            </Field>
          )}
          <Field data-disabled={disabled || undefined}>
            <FieldLabel htmlFor={`${id}-base`}>连接地址</FieldLabel>
            <Input id={`${id}-base`} value={baseUrl} onChange={(e) => update({ baseUrl: e.target.value })} disabled={disabled}
              placeholder="粘贴服务商给出的地址" autoComplete="off" spellCheck={false} />
          </Field>
          <Field data-disabled={disabled || undefined}>
            <div className="flex flex-wrap items-center gap-x-3">
              <FieldLabel htmlFor={`${id}-model`}>文字模型</FieldLabel>
              {draft && (
                <Button ref={listButton} size="xs" variant="link" className="h-6 px-0" isDisabled={disabled} isPending={list.loading}
                  onPress={() => requested === draft ? void list.reload() : setRequested(draft)}>
                  {list.loading ? '正在获取…' : models ? '重新获取' : '获取模型列表'}
                </Button>
              )}
            </div>
            <ModelNameInput id={`${id}-model`} label="文字模型" value={fields.model ?? base.model} models={models}
              onChange={(model) => update({ model })} disabled={disabled} placeholder="填写服务商给出的名称" />
            {list.error && <p className="text-sm text-muted-foreground" role="alert">{list.error.message}</p>}
          </Field>
          <Field data-disabled={disabled || undefined}>
            <FieldLabel htmlFor={`${id}-vision`}>看图模型</FieldLabel>
            <ModelNameInput id={`${id}-vision`} label="看图模型" models={models}
              value={fields.visionModel === undefined ? base.visionModel ?? '' : fields.visionModel ?? ''}
              onChange={(name) => update({ visionModel: name || null })} disabled={disabled} placeholder="留空就不能识别照片" />
          </Field>
          {protocol === 'anthropic' && (
            <Field orientation="horizontal" data-disabled={disabled || undefined}>
              <Checkbox id={`${id}-cache`} isSelected={fields.promptCache ?? saved?.promptCache ?? false} isDisabled={disabled}
                onChange={(promptCache) => update({ promptCache })} />
              <FieldLabel htmlFor={`${id}-cache`} className="font-normal">课堂里重复的内容少算钱</FieldLabel>
            </Field>
          )}
        </FieldGroup>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * 粘贴 Key → 连一下 → 连得上就保存。
 * 中转站和 OpenRouter 可以先选型号，点「接上」再连。其他已认出的服务商用默认设置时自动连。
 */
function ModelForm({ providers, saved, vision, firstUse, onSave, onCancel }: {
  providers: ModelProvider[]
  firstUse: boolean
  saved?: SavedModel
  vision: boolean
  onSave: (model: SavedModel, result: ModelTest) => void
  onCancel?: () => void
}) {
  const keyId = useId()
  const [input, setInput] = useState('')
  const [chosen, setChosen] = useState<string>()
  const [allProviders, setAllProviders] = useState(false)
  const [advanced, setAdvanced] = useState<boolean>()
  const [fields, setFields] = useState<AdvancedDraft>({})
  const [manualDraft, setManualDraft] = useState<ModelDraft>()
  const key = input.trim()
  const identify = useApi(async (signal) => {
    // 等粘贴或输入完成，再把内容交给本机服务识别。
    await new Promise((resolve) => setTimeout(resolve, 300))
    signal.throwIfAborted()
    return identifyModel(key, signal)
  }, [key], { enabled: key.length >= 8 })
  const recognized = identify.data
  const provider = providers.find((item) => item.id === (chosen ?? (key ? recognized?.provider : saved?.provider)))
  const savedDefaults = !key && provider?.id === saved?.provider ? saved : undefined
  const changed = Object.keys(fields).length > 0
  const draft = useMemo<ModelDraft | undefined>(() => {
    if (!provider) return undefined
    if (provider.id === 'custom' && (!(fields.baseUrl ?? savedDefaults?.baseUrl)?.trim() || !(fields.model ?? savedDefaults?.model)?.trim())) return undefined
    if (!key) return savedDefaults && changed ? fields : undefined
    return { key, provider: provider.id, ...(provider.id === 'custom' && { protocol: provider.protocol }), ...fields }
  }, [provider, key, savedDefaults, changed, fields])
  const automatic = !!draft && !!key && !offersModelList(provider?.id) && !changed
  const test = useApi((signal) => testModel(draft, signal), [draft], { enabled: !!draft && (automatic || manualDraft === draft) })
  const save = useAction(async (draft: ModelDraft, result: ModelTest) => {
    const model = await saveModel(draft, result.verification!)
    onSave(model, result)
  }, { silent: true })
  const verified = test.data?.verification && !test.error && !test.loading ? test.data : undefined

  // 连得上就直接保存（每份设置只自动存一次；存失败了点「再试一次」）
  const savedFor = useRef<ModelDraft | undefined>(undefined)
  const { run: runSave, pending: saving } = save
  useEffect(() => {
    if (!draft || !verified || saving || savedFor.current === draft) return
    savedFor.current = draft
    void runSave(draft, verified)
  }, [draft, verified, saving, runSave])

  const busy = test.loading || save.pending
  const error = save.error ?? test.error ?? identify.error

  const changeKey = (value: string) => {
    setInput(value)
    setManualDraft(undefined)
    if (chosen === 'custom' || (provider?.id === 'custom' && changed)) {
      setChosen('custom')
      if (savedDefaults) {
        const { baseUrl, protocol, model, visionModel, promptCache } = savedDefaults
        setFields((old) => ({ baseUrl, protocol, model, visionModel, promptCache, ...old }))
      }
      return
    }
    setChosen(undefined)
    setAdvanced(undefined)
    setAllProviders(false)
    setFields({})
  }
  const choose = (id: string) => {
    setChosen(id)
    setFields({})
    setManualDraft(undefined)
    setAdvanced(undefined)
  }
  const connect = () => {
    if (!draft || busy) return
    if (verified && savedFor.current === draft) {
      // 连通了但保存没成功：只重新保存
      void save.run(draft, verified)
      return
    }
    if (automatic || manualDraft === draft) void test.reload()
    else setManualDraft(draft)
  }
  const choices = recognized && !provider
    ? providers.filter((p) => !isLocalPreset(p) && (allProviders || recognized.candidates.length === 0 || recognized.candidates.includes(p.id)))
    : []
  // 自动连的那种、正在连或刚连上（马上就存）时不用按钮
  const showButton = !!provider && (!automatic || !!error)

  return (
    <div className="flex flex-col gap-3">
      <Field className="w-full max-w-md" data-disabled={save.pending || undefined}>
        <FieldLabel htmlFor={keyId} className="sr-only">Key</FieldLabel>
        <Input
          id={keyId}
          value={input}
          onChange={(e) => changeKey(e.target.value)}
          disabled={save.pending}
          type="text"
          className="key-mask"
          placeholder={offersModelList(saved?.provider) ? '留空沿用已保存的 Key' : saved ? '粘贴新的 Key' : '把 Key 粘贴到这里'}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={2050}
          data-1p-ignore=""
          data-lpignore="true"
          data-bwignore=""
          data-form-type="other"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !imeComposing(e)) {
              e.preventDefault()
              connect()
            }
          }}
        />
      </Field>
      {!key && !saved && !chosen && <Button size="xs" variant="link" className="w-fit px-0" onPress={() => choose('custom')}>使用中转站</Button>}

      {choices.length > 0 && (
        <div className="grid gap-2">
          <p className="text-sm">这个 Key 是在哪个网站拿的？</p>
          <div className="flex flex-wrap gap-2">
            {choices.map(({ id, name }) => (
              <Button key={id} size="sm" variant="secondary" onPress={() => choose(id)}>{name}</Button>
            ))}
            {!allProviders && recognized?.candidates.length ? (
              <Button size="sm" variant="ghost" onPress={() => setAllProviders(true)}>其他网站</Button>
            ) : null}
          </div>
        </div>
      )}

      {provider && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {(key || chosen) && <span role="status">{chosen ? '选的是' : '认出是'} {provider.name}</span>}
            {key && recognized?.provider && provider.id !== 'custom' && (
              <Button size="sm" variant="ghost" className="text-muted-foreground" onPress={() => choose('custom')} isDisabled={busy}>使用中转站</Button>
            )}
            {chosen && (
              <Button size="sm" variant="ghost" className="text-muted-foreground" onPress={() => { setChosen(undefined); setFields({}) }} isDisabled={busy}>
                重新选择
              </Button>
            )}
          </div>
          <AdvancedFields preset={provider} saved={savedDefaults} apiKey={key} fields={fields} update={(patch) => setFields((old) => ({ ...old, ...patch }))}
            expanded={advanced ?? (vision || offersModelList(provider.id))} setExpanded={setAdvanced} disabled={save.pending} />
        </>
      )}

      {busy && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Spinner aria-hidden />
          {save.pending || verified ? '连上了，正在保存…' : `正在连 ${provider?.name ?? ''}…`}
        </p>
      )}
      {!busy && error && (
        <p className="text-sm text-destructive" role="alert">
          {error.message}
          {modelKeyRequired(error) && key && provider?.keyUrl && (
            <>
              {' '}
              <a href={provider.keyUrl} target="_blank" rel="noreferrer" className="whitespace-nowrap underline underline-offset-4">
                去 {provider.name} 重新复制
              </a>
            </>
          )}
        </p>
      )}

      {(showButton || onCancel) && (
        <div className="flex flex-wrap items-center gap-2">
          {showButton && (
            <Button size="sm" variant={firstUse ? 'brand' : 'default'} isPending={busy} isDisabled={!draft} onPress={connect}>
              {busy && <Spinner data-icon="inline-start" />}
              {error ? '再试一次' : firstUse ? '接上 AI' : '接上'}
            </Button>
          )}
          {onCancel && <Button size="sm" variant="ghost" isDisabled={save.pending} onPress={onCancel}>取消</Button>}
        </div>
      )}
    </div>
  )
}

function ClearConfirm({ open, pending, local, onClose, onConfirm }: { open: boolean; pending: boolean; local: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <AlertDialog isKeyboardDismissDisabled isOpen={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <AlertDialogHeader>
        <AlertDialogTitle>{local ? '断开本机模型？' : '清除这个 Key？'}</AlertDialogTitle>
        <AlertDialogDescription>{local ? '再次接上模型，就能继续上课和分析资料。' : '清除后要重新粘贴 Key 才能上课和分析资料。'}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel isDisabled={pending}>取消</AlertDialogCancel>
        <Button variant="destructive" isPending={pending} onPress={onConfirm}>
          {pending && <Spinner data-icon="inline-start" />}
          清除
        </Button>
      </AlertDialogFooter>
    </AlertDialog>
  )
}

/**
 * <KeyCard firstUse />：首页第一次用（接上了就只显示「已接上」，刷新后不再出现）
 * <KeyCard firstUse bare />：首页三步引导的第 1 步里（不要卡片外框和标题）
 * <KeyCard onSaved={…} />：设置页（保存后页面决定要不要回到刚才那一页）
 */
export default function KeyCard({ firstUse = false, bare = false, onSaved }: { firstUse?: boolean; bare?: boolean; onSaved?: (model: SavedModel) => void }) {
  const route = useRoute()
  const vision = route.page === 'settings' && route.query.model === 'vision'
  const [editing, setEditing] = useState(vision)
  const [result, setResult] = useState<ModelTest>()
  const [justSaved, setJustSaved] = useState(false)
  const [asking, setAsking] = useState(false)
  const store = useModelStatus()
  // 设置页每次打开都重新取一次（别的标签页可能换过 Key）
  useEffect(() => {
    if (!firstUse) void reloadModelStatus()
  }, [firstUse])
  const providers = useApi(getModelProviders, [], { enabled: !!store.status && (!firstUse || store.status.source === 'none' || justSaved) })
  const clear = useAction(clearModel, {
    silent: true,
    onSuccess: (next) => {
      setModelStatus(next)
      setResult(undefined)
      setEditing(false)
      setJustSaved(false)
      setAsking(false)
    },
  })
  const test = useAction(() => testModel(), {
    silent: true,
    onSuccess: (r) => {
      setResult(r)
      setModelTest(r.available ? 'ok' : 'failed')
    },
  })
  const model = store.status?.source === 'none' ? undefined : store.status
  const local = !!providers.data?.some((p) => p.id === model?.provider && isLocalPreset(p))
  const saved = (next: SavedModel, checked: ModelTest) => {
    setModelStatus(next, checked.available ? 'ok' : 'failed')
    setResult(checked)
    setEditing(false)
    setJustSaved(true)
    onSaved?.(next)
  }
  const name = providers.data?.find(({ id }) => id === model?.provider)?.name ?? providerName(store) ?? ''
  const broken = !!test.error || result?.available === false || (!result && store.test === 'failed')
  const error = store.error ?? providers.error

  if (firstUse && (!store.status || (model && !justSaved))) return null
  const body = (
    <>
      {error ? (
        <ErrorState error={error} onRetry={() => void (store.error ? store.reload() : providers.reload())} className="py-2" />
      ) : !store.status || !providers.data ? <Loading className="py-2" /> : (
        <>
          {model && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="font-medium" role="status">
                {broken ? '用不了' : '已接上'}：{name}
                <span className="font-normal text-muted-foreground"> · {model.model}</span>
              </span>
              <span className="text-muted-foreground tabular-nums">{model.masked}</span>
            </div>
          )}
          {model?.source === 'environment' && <p className="text-sm text-muted-foreground">{local ? '用的是启动时选好的本机模型。' : '用的是启动时填好的 Key。'}</p>}
          {model?.priceEstimated && !firstUse && <p className="text-sm text-muted-foreground">这个模型的价钱查不到，花费是估的。</p>}
          {model && !editing && result && <Balance test={result} />}
          {model && !editing && !firstUse && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" isPending={test.pending} isDisabled={clear.pending} onPress={() => { setResult(undefined); void test.run() }}>
                {test.pending && <Spinner data-icon="inline-start" />}
                测一下
              </Button>
              {model.source === 'saved' && (
                <>
                  <Button size="sm" variant="secondary" isDisabled={clear.pending || test.pending} onPress={() => setEditing(true)}>{local ? '换个模型' : offersModelList(model.provider) ? '更换模型或 Key' : '换一个 Key'}</Button>
                  <Button size="sm" variant="ghost" className="text-muted-foreground" isDisabled={test.pending} onPress={() => setAsking(true)}>清除</Button>
                </>
              )}
            </div>
          )}
          {(clear.error || test.error) && !editing && <p className="text-sm text-destructive" role="alert">{(clear.error ?? test.error)?.message}</p>}
          {(!model || (model.source === 'saved' && editing)) && (
            <ModelForm firstUse={firstUse} saved={model} providers={providers.data} vision={vision} onCancel={model ? () => setEditing(false) : undefined}
              onSave={saved} />
          )}
          {(!model || editing || !firstUse) && <KeyLinks providers={providers.data} open={!model} />}
          {!firstUse && <LocalModels key={model?.provider} providers={providers.data} primary={model} cloud={!!model && !local} onSaved={saved} />}
        </>
      )}
    </>
  )
  const confirm = <ClearConfirm open={asking} pending={clear.pending} local={local} onClose={() => setAsking(false)} onConfirm={() => void clear.run()} />
  if (bare)
    return (
      <div className="flex flex-col gap-3">
        {body}
        {confirm}
      </div>
    )
  return (
    <Card className={firstUse ? 'mb-5' : undefined}>
      <CardHeader>
        <CardTitle>{firstUse ? (justSaved ? '已接上 AI' : '先接上 AI') : 'AI'}</CardTitle>
        {firstUse && !justSaved && <CardDescription>分析资料、上课讲题都靠它。把在 AI 网站拿到的 Key 粘贴进来就行。</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">{body}</CardContent>
      {confirm}
    </Card>
  )
}
