/**
 * 这次预测准不准：必考考到了几个（大字 + 条），重点、往年考得少的（只按资料估计的课：了解级的）、不在考点里的、记不清的各一行；
 * 估一下分数（可选）；「记好了」「以后再说」。
 */
import { useState } from 'react'
import type { HitRate, RecallStatus } from '../../api/afterexam'
import { Button } from '../ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '../ui/card'
import { Meter } from '../ui/meter'
import { NumberField } from '../ui/number-field'
import { Separator } from '../ui/separator'
import { Spinner } from '../ui/spinner'
import { rateLines } from './rate'

export default function RateCard({
  rate,
  status,
  score,
  totalScore,
  pending,
  onScore,
  onDone,
  onSkip,
  materials = false,
  added = 0,
}: {
  rate: HitRate
  status: RecallStatus | null
  score: number | null
  totalScore: number
  pending: boolean
  onScore: (score: number | null) => void
  onDone: () => void
  onSkip: () => void
  materials?: boolean
  /** 「还考了什么」里已经加进考点的条数 */
  added?: number
}) {
  const [value, setValue] = useState<number | undefined>(score ?? undefined)
  // 服务器那边的分数变了（重新取了）：跟着换
  const [synced, setSynced] = useState(score)
  if (synced !== score) {
    setSynced(score)
    setValue(score ?? undefined)
  }
  const lines = rateLines(rate, { materials, added })
  const empty = rate.marked === 0 && rate.extra === 0

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="text-base">这次预测准不准</CardTitle>
      </CardHeader>
      <CardContent className="gap-4">
        {empty ? (
          <p className="text-sm text-muted-foreground">在左边点一下考了没考，这里就有结果。</p>
        ) : (
          <>
            {rate.must.predicted > 0 && (
              <div>
                <div className="flex items-baseline gap-1">
                  <b className="text-3xl font-semibold tabular-nums">{rate.must.hit}</b>
                  <span className="text-sm text-muted-foreground">/ {rate.must.predicted} 个必考点考到了</span>
                </div>
                <Meter aria-label="必考点考到了几个" value={rate.must.hit} maxValue={Math.max(1, rate.must.predicted)} size="sm" className="mt-2" />
              </div>
            )}
            {lines.length > 0 && (
              <ul className="flex flex-col gap-1 text-sm">
                {lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
          </>
        )}
        <Separator />
        <NumberField
          label="估一下分数（可选）"
          value={value ?? NaN}
          // NumberField 在失焦、回车、点加减时才提交（onChange），这时保存
          onChange={(v) => {
            const next = Number.isFinite(v) ? v : undefined
            setValue(next)
            if ((next ?? null) !== score) onScore(next ?? null)
          }}
          minValue={0}
          maxValue={totalScore}
          step={0.5}
          showStepper={false}
          inputProps={{ placeholder: `满分 ${totalScore}` }}
          className="flex-row items-center justify-between gap-3 [&>[role=group]]:w-[132px] [&>label]:font-normal"
        />
      </CardContent>
      <CardFooter className="flex items-center gap-2">
        {status === 'done' ? (
          <span className="text-sm text-muted-foreground">已记好，改了会自动保存</span>
        ) : (
          <>
            <Button isPending={pending} onPress={onDone}>
              {pending && <Spinner data-icon="inline-start" />}
              记好了
            </Button>
            {status !== 'skipped' && (
              <Button variant="ghost" isDisabled={pending} onPress={onSkip}>
                以后再说
              </Button>
            )}
          </>
        )}
      </CardFooter>
    </Card>
  )
}
