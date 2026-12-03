/**
 * 页面渲染出错时只换掉页面区域，侧栏还能用。换页面时（key 变化）自动复位。
 * - 页面的代码文件取不到：先问一下本地服务还在不在
 *   - 不在（便携版关掉了黑窗口、服务停了）：说「Inklamp 已经关了…」（offlineMessage，按启动方式说）
 *   - 还在（Inklamp 更新过，这个标签页还是旧的）：说重新打开这一页就好
 *   按钮都是重新打开这一页：按需加载失败后浏览器会记住这次失败，只有整页重新打开才会再取，所以不给「重试」
 * - 其余出错不把英文原文给学生看（原文在控制台里），只说这一页出了点问题
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { isOffline, offlineMessage } from '../../api/client'
import { Button } from '../ui/button'

interface Props {
  children: ReactNode
}

interface State {
  error: unknown
  /** 代码文件取不到时，本地服务还在不在（还没问出来是 null） */
  serverUp: boolean | null
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, serverUp: null }

  static getDerivedStateFromError(error: unknown) {
    return { error, serverUp: null }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[页面出错]', error, info.componentStack)
    if (!isOffline(error)) return
    fetch('/login/launch', { cache: 'no-store', credentials: 'same-origin' }).then(
      (r) => this.setState({ serverUp: r.ok }),
      () => this.setState({ serverUp: false }),
    )
  }

  render() {
    const { error, serverUp } = this.state
    if (!error) return this.props.children
    const offline = isOffline(error)
    const text = !offline ? '这一页出了点问题' : serverUp ? 'Inklamp 更新过了，重新打开这一页就好' : offlineMessage()
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center" role="alert">
        <p className={offline ? '' : 'text-destructive'}>{offline && serverUp === null ? ' ' : text}</p>
        {offline ? (
          <Button size="sm" variant="secondary" onPress={() => window.location.reload()}>
            重新打开这一页
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onPress={() => this.setState({ error: null, serverUp: null })}>
            重试
          </Button>
        )}
      </div>
    )
  }
}
