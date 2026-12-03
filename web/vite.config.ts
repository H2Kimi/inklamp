import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, type ProxyOptions } from 'vite'

// 开发时把接口和登录链接转给本地后端：API_PORT=<后端端口> npm run dev（默认 3170）
const target = `http://127.0.0.1:${process.env.API_PORT || 3170}`

const backend: ProxyOptions = {
  target,
  // Host 改成后端自己的（后端只认 127.0.0.1:端口 / localhost:端口）；Origin 不改，后端用 EXTRA_ORIGINS 放行 Vite 的源
  changeOrigin: true,
  configure(proxy) {
    // SSE 不缓冲：标记 no-cache / no-transform，连接断了就断开上游
    proxy.on('proxyRes', (res) => {
      if (String(res.headers['content-type'] ?? '').startsWith('text/event-stream')) {
        res.headers['cache-control'] = 'no-cache, no-transform'
        res.headers['x-accel-buffering'] = 'no'
      }
    })
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // shadcn 组件用 @/ 引用 src（components.json 的 aliases）
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    // 登录链接默认指向 http://127.0.0.1:5173（dev:server 的 PUBLIC_URL）；不写 host 时 Vite 监听 localhost，
    // 在 localhost 先解析成 ::1 的机器上只监听 IPv6，127.0.0.1 打不开
    host: '127.0.0.1',
    proxy: {
      '/api': backend,
      // 只转 /login 本身（含 ?code=…），不误伤以 /login 开头的其他路径
      '^/login(?:[/?]|$)': backend,
    },
  },
})
