/**
 * 根目录 npm run link：往数据目录（DATA_DIR，默认仓库根 .data）的库里写一个新的一次性登录码，打印登录链接。
 * 服务运行中也能用（SQLite WAL）。链接前缀：给了 PUBLIC_URL 或 PORT 就按它们拼，否则沿用服务上次启动时打印的前缀。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadDotEnv, resolveConfig } from './config.ts'
import { openDb } from './db.ts'
import { linkFromDb } from './login.ts'

loadDotEnv()
const config = resolveConfig(process.env)
const dbFile = join(config.dataDir, 'app.db')
if (!existsSync(dbFile)) {
  console.error(`[link] 没找到数据库：${dbFile}`)
  console.error('[link] 先运行一次 npm start（启动时也会打印登录链接）；数据目录不是默认的 .data 时设 DATA_DIR')
  process.exit(1)
}
const db = openDb(dbFile)
try {
  const { link } = linkFromDb(db, config, process.env, new Date())
  console.log('[link] 新的登录链接（只能用一次，24 小时内有效）：')
  console.log(`\n    ${link}\n`)
} finally {
  db.close()
}
