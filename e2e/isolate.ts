// 只给本轮后端子进程预加载。模型及更新等请求都不能离开本地假服务。
import { realpathSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const send = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin !== process.env.E2E_MODEL_ORIGIN) throw new Error('离线走查阻止了请求测试模型以外的地址')
  return send(input, { ...init, redirect: 'error' })
}

// 包在仓库的子目录时，Node 也会向上找到开发依赖。漏装依赖必须在出包前报错。
const root = process.env.E2E_PACKAGE_ROOT && realpathSync(process.env.E2E_PACKAGE_ROOT)
if (root) registerHooks({ resolve(specifier, context, next) {
  const resolved = next(specifier, context)
  if (resolved.url.startsWith('file:') && !fileURLToPath(resolved.url).startsWith(root + sep)) {
    throw new Error(`安装包缺少运行文件，引用了包外的 ${specifier}`)
  }
  return resolved
} })
