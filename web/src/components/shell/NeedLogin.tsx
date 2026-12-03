/**
 * 整页「需要登录」：没有有效 cookie 时 /api 返回 401，App 切到这里。
 * 回到这个标签页（例如在别的标签页打开了登录链接）时自动再查一次；查到已登录就回到外壳。
 * 怎么拿新链接看启动方式（GET /login/launch）：便携版让学生再双击一次「启动」，桌面 App 让学生重新打开，从源码启动（含 Vite 开发）才提 npm run link。
 */
import { useCallback, useEffect, useState } from 'react'
import { setNeedLogin } from '../../api/client'
import { useApi } from '../../api/hooks'
import { getHealth } from '../../api/index'
import { getLaunch } from '../../api/launch'
import { reloadModelStatus } from '../../api/modelStore'
import { reloadCourses } from '../../api/store'
import { APP_NAME } from '../../lib/brand'
import { Button } from '../ui/button'
import { Spinner } from '../ui/spinner'

function HowToLogin() {
  const { data, error } = useApi((s) => getLaunch(s), [])
  // 取不到启动方式（老版本后端）时：开发模式按源码说，其余按便携版说
  const source = data ? data.launch === 'source' : import.meta.env.DEV
  if (!data && !error) return <p className="invisible">…</p>
  if (data?.launch === 'desktop') return <p className="text-muted-foreground">重新打开 {APP_NAME} 就能登录。</p>
  if (!source) return <p className="text-muted-foreground">回到解压出来的文件夹，再双击一次「启动」，会自动打开并登录。</p>
  return (
    <p className="text-muted-foreground">
      在启动服务的终端里打开登录链接，或运行 <code className="rounded-md bg-muted px-1.5 py-0.5 text-[13px] text-foreground">npm run link</code> 拿一个新链接。
    </p>
  )
}

export default function NeedLogin() {
  const [checking, setChecking] = useState(false)

  const check = useCallback(async () => {
    setChecking(true)
    try {
      await getHealth()
      setNeedLogin(false)
      void reloadCourses()
      void reloadModelStatus()
    } catch {
      /* 还没登录：留在这页 */
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [check])

  return (
    <div className="flex h-screen items-center justify-center px-6">
      <div className="flex max-w-[420px] flex-col items-start gap-3">
        <span className="text-[15px] font-semibold tracking-[0.02em] text-muted-foreground">{APP_NAME}</span>
        <h1 className="text-[26px] font-semibold tracking-[-0.015em]">需要登录</h1>
        <HowToLogin />
        <Button size="sm" variant="secondary" className="mt-2" isPending={checking} onPress={() => void check()}>
          {checking && <Spinner aria-hidden data-icon="inline-start" />}
          重新检查
        </Button>
      </div>
    </div>
  )
}
