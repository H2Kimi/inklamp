/**
 * 设置：AI（粘贴 Key，接好以后回到 ?back= 那一页）、花费（已花 / 上限 [改]，明细折叠并按用途归类）、B 站登录（可选）、
 * 本机（退出登录；从源码启动时才提 npm run link）。
 */
import { ChevronDown } from '@gravity-ui/icons'
import { useEffect, useState } from 'react'
import { getLlmUsage, logout } from '../api'
import { type BudgetInfo, getBudget } from '../api/budget'
import { useAction, useApi } from '../api/hooks'
import { getLaunch } from '../api/launch'
import type { SavedModel } from '../api/model'
import { providerName, useModelStatus } from '../api/modelStore'
import { ErrorState, Loading } from '../components/ui/states'
import { PageHeader } from '../components/ui/widgets'
import { BudgetDialog } from '../components/ui/RaiseBudget'
import BiliCard from '../components/settings/BiliCard'
import KeyCard from '../components/settings/KeyCard'
import BackupCard from '../components/settings/BackupCard'
import { FlagExport } from '../components/flag/FlagExport'
import UpdateCard from '../components/settings/UpdateCard'
import { Button } from '../components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '../components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../components/ui/collapsible'
import { Meter } from '../components/ui/meter'
import { Spinner } from '../components/ui/spinner'
import { usageRows } from '../components/settings/usage'
import { navigate, safeBack, useRoute } from '../lib/router'
import { APP_NAME } from '../lib/brand'

function yuan(n: number): string {
  if (n > 0 && n < 0.01) return '不到 ¥0.01'
  return `¥${n.toFixed(2)}`
}

export default function Settings() {
  const route = useRoute()
  const back = safeBack(route.query.back)
  const [connected, setConnected] = useState<SavedModel | null>(null)

  // 从别的页面点「先接上 AI」来的：接好以后回到那一页
  useEffect(() => {
    if (!connected || !back) return
    const t = setTimeout(() => navigate(back), 1200)
    return () => clearTimeout(t)
  }, [connected, back])

  return (
    <div className="mx-auto max-w-[760px]">
      <PageHeader title="设置" />
      <div className="flex flex-col gap-5">
        {back && connected && <BackNotice back={back} />}
        <KeyCard onSaved={setConnected} />
        <UsageCard />
        <BiliCard />
        <BackupCard />
        <LocalCard />
        <UpdateCard />
      </div>
    </div>
  )
}

function BackNotice({ back }: { back: string }) {
  const store = useModelStatus()
  const name = providerName(store)
  return (
    <div role="status" className="flex items-center gap-3 rounded-xl bg-muted px-4 py-3 text-sm">
      <span className="min-w-0 flex-1">已接上{name ? ` ${name}` : ' AI'}，正在回到刚才的页面…</span>
      <Button size="sm" variant="secondary" onPress={() => navigate(back)}>
        现在回去
      </Button>
    </div>
  )
}

function UsageCard() {
  const budget = useApi((s) => getBudget(s), [])
  const usage = useApi((s) => getLlmUsage(undefined, s), [])
  const [editing, setEditing] = useState(false)
  const error = budget.error ?? usage.error
  const b: BudgetInfo | undefined = budget.data
  const spent = usage.data?.costYuan ?? b?.spentYuan ?? 0
  const rows = usage.data ? usageRows(usage.data) : []
  return (
    <Card>
      <CardHeader>
        <CardTitle className="self-center">花费</CardTitle>
        {b && (
          <CardAction className="flex items-center gap-1">
            <span className="text-sm text-muted-foreground tabular-nums">
              已花 <b className="mx-0.5 text-xl font-semibold text-foreground">{yuan(spent)}</b> / 上限 {yuan(b.budgetYuan)}
            </span>
            {b.editable && (
              <Button size="sm" variant="ghost" className="-mr-2" onPress={() => setEditing(true)}>
                改
              </Button>
            )}
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        {error ? (
          <ErrorState error={error} onRetry={() => void (budget.error ? budget.reload() : usage.reload())} className="py-6" />
        ) : !b || !usage.data ? (
          <Loading className="py-6" />
        ) : (
          <>
            <Meter aria-label="已花的占上限多少" value={Math.min(spent, b.budgetYuan)} maxValue={Math.max(b.budgetYuan, 0.01)} />
            <p className="pt-1 text-[13px] text-muted-foreground">到了上限会先停下，不会多扣钱。</p>
            {rows.length > 0 && (
              <Collapsible className="group/usage">
                <CollapsibleTrigger className="inline-flex w-fit items-center gap-1 rounded-md pt-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
                  花在哪了 <ChevronDown className="size-3.5 transition-transform group-data-[expanded]/usage:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-1">
                  {rows.map((r) => (
                    <div key={r.label} className="flex min-h-8 items-center text-sm">
                      <span className="text-muted-foreground">{r.label}</span>
                      <span className="ml-auto tabular-nums">{yuan(r.costYuan)}</span>
                    </div>
                  ))}
                </CollapsibleContent>
              </Collapsible>
            )}
          </>
        )}
      </CardContent>
      <BudgetDialog
        open={editing}
        onClose={() => setEditing(false)}
        onSaved={(next) => {
          budget.setData(next)
          void usage.reload()
        }}
      />
    </Card>
  )
}

/** 本机：退出登录。便携版只说「再双击『启动』」，从源码启动才提 npm run link（审查 10-3、10-4：不再列 LibreOffice） */
function LocalCard() {
  const out = useAction(() => logout())
  const launch = useApi((s) => getLaunch(s), [])
  const source = launch.data?.launch === 'source'
  return (
    <Card>
      <CardHeader>
        <CardTitle>本机</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-3 text-sm">
          <span className="text-muted-foreground">
            {launch.data?.launch === 'desktop' ? `退出后，重新打开 ${APP_NAME} 就能登录` : '退出后，再双击「启动」就能重新登录'}
            {source && (
              <>
                （从源码启动时运行 <span className="whitespace-nowrap">npm run link</span>）
              </>
            )}
          </span>
          <Button size="sm" variant="secondary" className="ml-auto flex-none" isPending={out.pending} onPress={() => void out.run()}>
            {out.pending && <Spinner data-icon="inline-start" />}
            退出登录
          </Button>
        </div>
        <FlagExport />
      </CardContent>
    </Card>
  )
}
