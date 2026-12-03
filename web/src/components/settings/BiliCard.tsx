// shadcn 试点：只在设置页用，已换成 shadcn
import { logoutBili } from '../../api/bili'
import { useAction } from '../../api/hooks'
import { BiliQrLogin } from '../bili/BiliQrLogin'
import { biliAccountLabel, useBiliAccount } from '../bili/useBiliAccount'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
import { Spinner } from '../ui/spinner'

export default function BiliCard() {
  const { data, error, reload, setData } = useBiliAccount()
  const logout = useAction(logoutBili, { silent: true, onSuccess: setData })

  return (
    <Card>
      <CardHeader>
        <CardTitle>B 站登录</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {data?.configured ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status" className="min-w-0 break-all text-sm">{biliAccountLabel(data.nickname)}</p>
              <Button size="sm" variant="secondary" isPending={logout.pending} onPress={() => void logout.run()}>
                {logout.pending && <Spinner data-icon="inline-start" />}
                退出登录
              </Button>
            </div>
            {data.relocating && <p className="text-sm text-muted-foreground">正在给已有片段补时间…</p>}
            {logout.error && <p role="alert" className="text-sm text-destructive">退出失败，请重试</p>}
          </>
        ) : data ? (
          <BiliQrLogin expired={data.status === 'expired'} onSuccess={setData} />
        ) : error ? (
          <>
            <p role="alert" className="text-sm text-destructive">没能查看登录状态</p>
            <Button size="sm" variant="secondary" className="w-fit" onPress={() => void reload()}>重试</Button>
          </>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">正在查看登录状态…</p>
        )}
      </CardContent>
    </Card>
  )
}
