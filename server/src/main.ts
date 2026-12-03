/**
 * 后端入口：读 .env 和环境变量，只监听 127.0.0.1，启动时打印一次性登录链接。
 *   仓库根：npm start（= node server/src/main.ts）；开发：npm run dev:server（见 dev.ts）
 * 环境变量：PORT（默认 3170）、DATA_DIR（默认仓库根 .data）、PUBLIC_URL（登录链接的前缀，开发时指向 Vite）、
 *   DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL、LLM_MODEL（默认 deepseek-flash）、
 *   LLM_BUDGET_YUAN（这个数据目录累计的模型花费上限，优先于设置页改的；都没有时默认 2，重启不重置）、EXTRA_ORIGINS、CONVERT_LEGACY=0
 */
import { serve } from '@hono/node-server'
import { DESKTOP_ARG } from '../../packaging/product.ts'
import { createApp } from './app.ts'
import { loadDotEnv, resolveConfig } from './config.ts'
import { DatabaseUpgradeError } from './db.ts'
import { startupLoginLink } from './login.ts'
import { configureModelKey } from './model-key.ts'

if (process.argv[2] === DESKTOP_ARG) {
  const { runDesktopServer } = await import('../../packaging/app/server.ts')
  await runDesktopServer()
} else {
  startFromSource()
}

function startFromSource() {
  loadDotEnv()
  const config = resolveConfig(process.env)
  const { app, close, ctx } = openApp(config)
  const { spentBefore } = configureModelKey(ctx)
  const info = ctx.llmInfo

  const server = serve({ fetch: app.fetch, port: config.port, hostname: '127.0.0.1' }, (addr) => {
    // 端口真的监听上了再生成登录码（端口被占用时不留下没用的码）
    const login = startupLoginLink(ctx.db, { publicUrl: config.publicUrl, port: addr.port }, new Date())
    console.log(`[server] Inklamp 后端已启动：http://127.0.0.1:${addr.port}`)
    console.log(`[server] 数据目录：${config.dataDir}`)
    console.log(
      `[server] 模型：${info.configured ? `已配置（${info.model}，累计上限 ¥${info.budgetYuan}，已记 ¥${spentBefore.toFixed(4)}）` : '没有配置 Key，只能用课程包和练习功能'}`,
    )
    console.log(`[server] 前端：${config.webDist ? '已托管 web/dist' : 'web/dist 不存在，只提供接口'}`)
    console.log(`[server] 登录链接（只能用一次，24 小时内有效；需要新链接就运行 npm run link）：`)
    console.log(`\n    ${login.link}\n`)
  })

  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE' ? `[server] 端口 ${config.port} 已被占用，换一个：PORT=3171 npm start` : `[server] 启动失败：${e.message}`)
    close()
    process.exit(1)
  })

  let stopping = false
  function shutdown() {
    if (stopping) return
    stopping = true
    server.close()
    // 正在跑的任务不等；重启后会标成中断，可以续跑
    close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

function openApp(config: ReturnType<typeof resolveConfig>) {
  try {
    return createApp({ config })
  } catch (error) {
    if (!(error instanceof DatabaseUpgradeError)) throw error
    console.error(`[server] ${error.message}`)
    process.exit(1)
  }
}
