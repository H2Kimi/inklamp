import { test } from 'node:test'
import assert from 'node:assert/strict'
import { liveRelay } from './live.ts'

test('中转站要同时给地址和密钥，只接受不带凭证和参数的 https 地址', () => {
  assert.equal(liveRelay({}), undefined)
  assert.throws(() => liveRelay({ EVAL_RELAY_BASE_URL: 'https://relay.example/v1' }), /同时设置/)
  assert.throws(() => liveRelay({ EVAL_RELAY_API_KEY: 'k' }), /同时设置/)
  assert.throws(() => liveRelay({ EVAL_RELAY_BASE_URL: 'http://relay.example/v1', EVAL_RELAY_API_KEY: 'k' }), /https/)
  assert.throws(() => liveRelay({ EVAL_RELAY_BASE_URL: 'https://u:p@relay.example/v1', EVAL_RELAY_API_KEY: 'k' }), /https/)
  assert.throws(() => liveRelay({ EVAL_RELAY_BASE_URL: 'https://relay.example/v1?x=1', EVAL_RELAY_API_KEY: 'k' }), /https/)
  const relay = liveRelay({ EVAL_RELAY_BASE_URL: ' https://relay.example/v1 ', EVAL_RELAY_API_KEY: ' k ' })
  assert.equal(relay?.base.href, 'https://relay.example/v1')
  assert.equal(relay?.key, 'k')
})
