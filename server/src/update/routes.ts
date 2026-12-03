import { Hono } from 'hono'
import { type AppContext, jsonBody } from '../context.ts'
import { updates } from './service.ts'

export function updateRoutes(ctx: AppContext) {
  const routes = new Hono()
  routes.use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next() })
  routes.get('/', async (c) => c.json(await updates(ctx).read()))
  routes.post('/check', async (c) => c.json(await updates(ctx).check()))
  routes.put('/', async (c) => {
    const body = await jsonBody(c) as { enabled?: unknown } | null
    return c.json(await updates(ctx).setEnabled(body?.enabled))
  })
  return routes
}
