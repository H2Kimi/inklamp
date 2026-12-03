/**
 * 根目录 npm run dev:server：开发用后端。前端在 web/ 里 npm run dev（Vite，默认 5173），
 * Vite 把 /api 和 /login 代理到这里；所以登录链接要指向 Vite，Vite 的 Origin 要放行。
 * 已经设了的环境变量不覆盖（例如 PUBLIC_URL=http://127.0.0.1:5174 npm run dev:server）。
 */
process.env.EXTRA_ORIGINS ??= 'http://127.0.0.1:5173,http://localhost:5173'
process.env.PUBLIC_URL ??= 'http://127.0.0.1:5173'

await import('./main.ts')
