import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getModelList, modelListDraft } from '../src/api/model.ts'
import { getNeedLogin } from '../src/api/client.ts'

test('目录入口只在中转站和 OpenRouter 填好连接后出现，无需先填型号', () => {
  const url = 'https://relay.example/v1'
  const key = 'inklamp-list-example'
  assert.deepEqual(modelListDraft('custom', 'anthropic', ' ' + url, key), { provider: 'custom', protocol: 'anthropic', baseUrl: url, key })
  assert.ok(modelListDraft('openrouter', 'openai', url, key))
  assert.equal(modelListDraft('openai', 'openai', url, key), undefined)
  assert.equal(modelListDraft('custom', 'openai', '  ', key), undefined)
  assert.equal(modelListDraft('custom', 'openai', url, ''), undefined)
  assert.equal(modelListDraft('custom', 'openai', url, '', 'openrouter'), undefined)
})

test('换型号时只向本机提交已保存连接的地址和协议', async t => {
  const draft = modelListDraft('custom', 'openai', 'https://relay.example', ' ', 'custom')!
  const signal = new AbortController().signal
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/llm/models')
    assert.equal(init.method, 'POST')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.signal, signal)
    assert.deepEqual(JSON.parse(String(init.body)), { provider: 'custom', protocol: 'openai', baseUrl: 'https://relay.example' })
    return Response.json({ models: ['gpt-4o', 'my-model'] })
  })
  assert.deepEqual(await getModelList(draft, signal), ['gpt-4o', 'my-model'])
})

test('模型目录失败直接显示本机给的提示，学生仍保持登录', async t => {
  const draft = modelListDraft('custom', 'openai', 'https://relay.example', 'inklamp-list-example')!
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Key 不对或没有权限，请核对后再试。' }, { status: 400 }))
  await assert.rejects(getModelList(draft), /Key 不对/)
  assert.equal(getNeedLogin(), false)
})
