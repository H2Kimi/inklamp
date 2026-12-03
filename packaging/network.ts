import type { ListenOptions, Server } from 'node:net'
import { PRODUCT_NAME } from './product.ts'

export class LaunchError extends Error {}

export function listenOn(server: Server, options: ListenOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    function failed(error: Error) {
      server.off('listening', ready)
      reject(error)
    }
    function ready() {
      server.off('error', failed)
      resolve()
    }
    server.once('error', failed)
    server.once('listening', ready)
    server.listen({ ...options, exclusive: true })
  })
}

export async function listenWeb(server: Server, preferred: number): Promise<number> {
  const host = '127.0.0.1'
  try {
    await listenOn(server, { host, port: preferred })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EADDRINUSE' && code !== 'EACCES') {
      throw new LaunchError(`${PRODUCT_NAME} 没能打开。看看杀毒软件有没有拦下它，再双击「启动」。`, { cause: error })
    }
    try {
      // 由系统分配空闲端口，保持同一个监听连接，避免先探测再绑定的竞争。
      await listenOn(server, { host, port: 0 })
    } catch (fallbackError) {
      throw new LaunchError('找不到可用端口。重启电脑后再双击「启动」。', { cause: fallbackError })
    }
  }
  const address = server.address()
  if (!address || typeof address === 'string') throw new LaunchError(`${PRODUCT_NAME} 没能打开，请再双击一次「启动」。`)
  return address.port
}
