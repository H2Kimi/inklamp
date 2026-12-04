import { Hono } from 'hono'
import { llm } from '@exam/core'
import { type AppContext, jsonBody } from '../context.ts'
import { modelKeyService } from '../model-key.ts'
import { updateRoutes } from '../update/routes.ts'

export function modelKeyRoutes(ctx: AppContext): Hono {
  const routes = new Hono()
  routes.use('/llm/key/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  routes.get('/llm/key', (c) => c.json(modelKeyService(ctx).status()))
  routes.post('/llm/key', async (c) => {
    const body = await jsonBody(c) as { key?: unknown } | null
    return c.json(modelKeyService(ctx).save(body?.key))
  })
  routes.delete('/llm/key', (c) => c.json(modelKeyService(ctx).clear()))
  routes.post('/llm/key/test', async (c) => c.json(await modelKeyService(ctx).test()))

  routes.use('/llm/model/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  routes.get('/llm/model', (c) => c.json(modelKeyService(ctx).details()))
  routes.get('/llm/model/providers', (c) => c.json({
    providers: Object.entries(llm.PROVIDERS).map(([id, { name, protocol, baseUrl, model, visionModel, free, ...preset }]) => ({
      id, name, protocol, baseUrl, model, visionModel, free, keyUrl: 'keyUrl' in preset ? preset.keyUrl : undefined,
      ...(llm.isLocalProvider(id) && { local: true }),
    })),
  }))
  routes.post('/llm/model/identify', async (c) => {
    const body = await jsonBody(c) as { key?: unknown } | null
    return c.json(modelKeyService(ctx).identify(body?.key))
  })
  routes.post('/llm/model/test', async (c) => c.json(await modelKeyService(ctx).testDraft(await jsonBody(c))))
  routes.post('/llm/models', async (c) => c.json({ models: await modelKeyService(ctx).listModels(await jsonBody(c), c.req.raw.signal) }))
  routes.post('/llm/model/discover', async (c) => c.json({ models: await modelKeyService(ctx).discover() }))
  routes.get('/llm/model/hybrid', (c) => c.json(modelKeyService(ctx).hybridStatus()))
  routes.put('/llm/model/hybrid', async (c) => c.json(modelKeyService(ctx).setHybrid(await jsonBody(c))))
  routes.post('/llm/model', async (c) => c.json(modelKeyService(ctx).saveDraft(await jsonBody(c))))
  /** 花费上限：查看和修改（环境变量 LLM_BUDGET_YUAN 设了的改不了，409） */
  routes.get('/llm/budget', (c) => c.json(modelKeyService(ctx).budget(), 200, { 'Cache-Control': 'no-store' }))
  routes.put('/llm/budget', async (c) => c.json(modelKeyService(ctx).setBudget(await jsonBody(c))))
  routes.delete('/llm/model', (c) => {
    const service = modelKeyService(ctx)
    service.clear()
    return c.json(service.details())
  })
  return routes.route('/update', updateRoutes(ctx))
}
