// 从终端给出的链接登录。学习过程只访问学生页面也能访问的地址。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

export function safeMessage(value: string) {
  return value.replace(/([?&]code=)[^&#\s"']+/g, '$1…')
    .replace(/(?:ecw_token|inklamp_restore_session)=[^;\s]+/g, '〔已隐藏登录凭据〕')
    .replace(/sk-[\w-]{8,}/g, '〔已隐藏密钥〕').slice(0, 800)
}

export function httpFailure(path: string, status: number, body: string) {
  let reason = body
  try { reason = JSON.parse(body).error ?? body } catch { /* 旧服务可能直接返回文字。 */ }
  return new Error(`${path} 返回 ${status}，学生收到「${safeMessage(String(reason))}」`)
}

async function availablePort() {
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address() as AddressInfo
  await new Promise<void>((done, fail) => listener.close(e => e ? fail(e) : done()))
  return port
}

export async function startBackend(app: string, data: string, modelOrigin: string, packaged = false) {
  // 正式源码入口要求 PORT 为正整数。先向系统借空闲端口，若交接时被占则重选。
  for (let attempt = 0; ; attempt++) {
    const port = await availablePort()
    const origin = 'http://127.0.0.1:' + port
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TZ: 'Asia/Shanghai',
      DATA_DIR: data, PORT: String(port), CLIP_PREFETCH: '0', INKLAMP_UPDATE_URL: '',
      E2E_MODEL_ORIGIN: modelOrigin, ...(packaged ? { E2E_PACKAGE_ROOT: app } : {}),
    }
    const child = spawn(process.execPath, ['--import', new URL('./isolate.ts', import.meta.url).href, join(app, 'server/src/main.ts')], {
      cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exited = once(child, 'exit')
    let output = ''
    const take = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-8000) }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const close = async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000).unref()
      try { await exited } finally { clearTimeout(timer) }
    }
    try {
      const link = await new Promise<string>((done, fail) => {
        const timer = setTimeout(() => fail(new Error('等待登录链接超时')), 20_000)
        const listen = () => {
          const link = output.match(/http:\/\/127\.0\.0\.1:\d+\/login\?code=[\w-]+(?:&next=\S+)?/)?.[0]
          if (link) { clearTimeout(timer); child.stdout.off('data', listen); done(link) }
        }
        child.stdout.on('data', listen)
        exited.then(() => { clearTimeout(timer); fail(new Error('后端已退出')) }, fail)
      })
      const newLink = () => {
        const text = execFileSync(process.execPath, [join(app, 'server/src/link.ts')], { cwd: app, env, encoding: 'utf8', timeout: 10_000 })
        const link = text.match(/http:\/\/127\.0\.0\.1:\d+\/login\?\S+/)?.[0]
        if (!link || new URL(link).origin !== origin) throw new Error('没有取得这次启动的登录链接')
        return link
      }
      return { origin, link, newLink, close }
    } catch (error) {
      await close()
      if (attempt < 2 && output.includes('已被占用')) continue
      throw new Error(`后端启动失败，${(error as Error).message}。\n${safeMessage(output)}`)
    }
  }
}
export class Student {
  origin: string
  private session = ''
  constructor(origin: string) { this.origin = origin }
  async login(link: string) {
    assert.ok(new URL(link).origin === this.origin, '登录链接应指向本次启动的电脑')
    const res = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(6000) })
    assert.equal(res.status, 302, '一次性链接应带学生回到首页')
    assert.equal(res.headers.get('location'), '/')
    const cookies = res.headers.getSetCookie()
    assert.ok(cookies.some(line => line.includes('HttpOnly')), '打开链接后应已登录')
    this.session = cookies.map(line => line.split(';')[0]).join('; ')
    const used = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(6000) })
    assert.equal(used.status, 401, '同一链接不能被另一位访客再次使用')
    await used.body?.cancel()
  }
  async request(path: string, method = 'GET', body?: unknown, extra?: Record<string, string>) {
    const url = new URL(path, this.origin)
    assert.equal(url.origin, this.origin)
    const raw = body instanceof FormData || body instanceof Blob
    const res = await fetch(url, {
      method, headers: { origin: this.origin, cookie: this.session, ...(raw || body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
      body: raw ? body : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(12_000),
    })
    if (!res.ok) throw httpFailure(method + ' ' + url.pathname, res.status, await res.text())
    return res
  }
  async home() {
    const html = await (await this.request('/')).text()
    const entry = /<script[^>]+src="([^"]+)"/.exec(html)
    assert.ok(entry, '首页缺少启动脚本')
    const script = await this.request(entry[1])
    assert.match(script.headers.get('content-type') ?? '', /javascript/, '首页脚本没有随前端提供')
    assert.ok((await script.text()).trim(), '首页的启动脚本是空文件')
  }
  async json<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
    return (await this.request(path, method, body)).json() as Promise<T>
  }
  async stream(path: string, body: unknown) {
    const res = await this.request(path, 'POST', body, { 'Idempotency-Key': crypto.randomUUID(), Prefer: 'return=minimal' })
    return readTurn(res.headers.get('content-type') ?? '', await res.text())
  }
}

export function readTurn(contentType: string, text: string) {
  assert.match(contentType, /text\/event-stream/, '老师应逐步发回回复')
  const events = text.split(/\r?\n\r?\n/).flatMap(block => {
    const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5)).join('\n')
    return data ? [{ name: /^event:\s*(\S+)/m.exec(block)?.[1], data: JSON.parse(data) }] : []
  })
  const error = events.find(e => e.name === 'error')
  if (error) throw new Error(`学生收到「${safeMessage(error.data.error)}」`)
  assert.equal(events.at(-1)?.name, 'done', '收到回复开头后一直没有收到结尾')
  const done = events.at(-1)!.data
  const reply = done.turn ?? done.message
  if (reply) {
    const visible = events.filter(e => e.name === 'delta').map(e => e.data.text).join('').trimEnd()
    assert.equal(visible, reply.text.trimEnd(), '逐字显示的正文与最终回复不同')
    assert.doesNotMatch(visible, /@@META|"answers"\s*:/, '讲解中出现了私有判题内容')
  }
  return done
}

export async function connectModel(student: Student, origin: string) {
  const draft = { provider: 'custom', protocol: 'openai', baseUrl: origin + '/v1', key: 'inklamp-local-example', model: 'inklamp-classroom', visionModel: null }
  const checked = await student.json('/api/llm/model/test', 'POST', draft)
  assert.ok(checked.available && checked.verification, '「测一下」没有显示可用或允许保存')
  const saved = await student.json('/api/llm/model', 'POST', { ...draft, verification: checked.verification })
  assert.equal(saved.source, 'saved', '模型没有保存到这台电脑')
  assert.equal((await student.json('/api/llm/model')).baseUrl, draft.baseUrl)
}

export async function publicLesson(student: Student, id: string, topic: string) {
  const catalog = await student.json('/api/public-courses')
  const entry = catalog.courses.find((c: { id: string }) => c.id === id)
  assert.ok(entry, `随包的公共课清单里没有 ${id}`)
  const imported = await student.json(`/api/public-courses/${id}/import`, 'POST', { base: 'zero' })
  assert.ok(imported.created && imported.course.name === entry.name, `「${entry.name}」没有导入`)
  const course = imported.course
  const syllabus = await student.json(`/api/courses/${course.id}/syllabus`)
  const lesson = syllabus.syllabus?.chapters[0]?.lessons[0]
  assert.ok(lesson?.hasPlan && lesson.title, `「${course.name}」没有带分段计划的第一课`)
  const opened = await student.json(`/api/courses/${course.id}/lessons/${lesson.id}/sessions`, 'POST', {})
  assert.equal(opened.session.status, 'open', `「${lesson.title}」没有打开`)
  assert.ok(opened.scripted?.includes(opened.session.segmentKey), `「${course.name}」第一课「${lesson.title}」开场缺少随包的审定稿`)
  const first = await student.stream('/api/lessons/sessions/' + opened.session.id + '/turns', { action: 'start' })
  assert.ok(first.metaOk && first.turn.text.includes(topic), `「${course.name}」开场没有讲到审定稿里的「${topic}」`)
  return { course, lesson, opened }
}
