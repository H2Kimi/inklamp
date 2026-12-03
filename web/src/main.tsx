import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nProvider } from 'react-aria-components'
import '@fontsource-variable/inter'
import 'katex/dist/katex.min.css'
import './styles/globals.css'
import App from './App'
import { notifyError } from './lib/notify'
import { trackModality } from './lib/motion'

// 启动时和系统切换外观时一起更新，浮层也从同一根节点继承颜色。
const appearance = window.matchMedia('(prefers-color-scheme: dark)')
function applyAppearance() {
  const html = document.documentElement
  html.classList.toggle('dark', appearance.matches)
  html.classList.toggle('light', !appearance.matches)
  html.dataset.theme = appearance.matches ? 'dark' : 'light'
}
applyAppearance()
appearance.addEventListener('change', applyAppearance)
// 记下最近一次是键盘还是指针操作：键盘触发的动画更短（themes/mono/motion.css）
trackModality()

// 没人接住的请求错误统一弹提示（取消的请求、需要登录不弹）
window.addEventListener('unhandledrejection', (e) => notifyError(e.reason))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider locale="zh-CN">
      <App />
    </I18nProvider>
  </StrictMode>,
)
