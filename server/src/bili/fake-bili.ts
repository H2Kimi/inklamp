/**
 * 测试用的假 B 站：按路径应答扫码登录、账号状态、视频和字幕。
 * 记录每个请求的 URL 和请求头，可以按次数注入 412、错误、卡住。
 */

export interface FakeVideo {
  bvid: string
  aid?: number
  title: string
  owner: { mid: number; name: string }
  view: number
  pages: { cid: number; part: string; duration: number }[]
  season?: { id: number; title: string; ep_count: number }
  /** cid → 章节 */
  viewPoints?: Record<number, { from: number; to: number; content: string }[]>
  /** cid → 字幕 */
  subtitles?: Record<number, { lan: string; ai?: boolean; webOnly?: boolean; body: { from: number; to: number; content: string }[] }>
  restricted?: boolean
  /** 搜索结果里的标签（逗号分隔），模糊搜索也按它找 */
  tag?: string
}

export interface FakeRequest {
  url: string
  path: string
  headers: Record<string, string>
  at: number
}

export const IMG_KEY = '7cd084941338484aae1ad9425b84077c'
export const SUB_KEY = '4932caff0ff746eab6f01bf08b70ac45'
export const FAKE_LOGIN = {
  sessdata: 'fixture-session%2C1767225600%2Cexample',
  refresh: 'fixture-refresh-value',
  csrf: 'fixture-csrf-value',
  ticket: 'fixture-ticket-value',
  signature: 'fixture-subtitle-signature',
}

const json = (x: unknown, cookies: string[] = []) => new Response(JSON.stringify(x), {
  headers: [['content-type', 'application/json'], ...cookies.map((cookie): [string, string] => ['set-cookie', cookie])],
})

const qrPath = '/x/passport-login/web/qrcode'
const callbackPath = '/x/passport-login/web/crossDomain'
const authCookies = [
  `bili_jct=${FAKE_LOGIN.csrf}; Path=/; Secure`,
  `SESSDATA=${FAKE_LOGIN.sessdata}; Path=/; Expires=Wed, 02 Jun 2027 07:30:09 GMT; Secure; HttpOnly`,
  'DedeUserID=123456; Path=/; Secure',
]

function subtitleTrack(bvid: string, cid: number, lan: string, ai: boolean) {
  const path = ai
    ? `/bfs/ai_subtitle/prod/${bvid}-${cid}?auth_key=${FAKE_LOGIN.signature}`
    : `/bfs/subtitle/${bvid}-${cid}.json`
  return { lan, lan_doc: ai ? '中文（自动生成）' : '中文', ai_type: ai ? 1 : 0, ai_status: 0, subtitle_url: `//aisubtitle.hdslb.com${path}` }
}

function protobufField(field: number, data: string | Buffer): Buffer {
  const bytes = Buffer.from(data)
  const length = bytes.length < 128 ? [bytes.length] : [(bytes.length & 127) | 128, bytes.length >> 7]
  return Buffer.concat([Buffer.from([(field << 3) | 2, ...length]), bytes])
}

function protobufTrack(track: ReturnType<typeof subtitleTrack>): Buffer {
  const data = Buffer.concat([
    Buffer.from([8, 27]),
    protobufField(3, track.lan),
    protobufField(4, track.lan_doc),
    protobufField(5, track.subtitle_url),
  ])
  return protobufField(1, protobufField(3, data))
}

export class FakeBili {
  videos = new Map<string, FakeVideo>()
  /** 关键词 → bvid 列表（找不到的关键词按标题包含任一字二元组返回） */
  searchMap = new Map<string, string[]>()
  requests: FakeRequest[] = []
  spiCount = 0
  qrCodes: number[] = []
  qrReply: 'headers' | 'ticket' | 'legacy' | 'foreign' | 'missing' = 'headers'
  validLogin = true
  nickname = '复习同学'
  private qrSequence = 0
  /** 下一次（或几次）请求的应答方式 */
  failNext: { path: RegExp; kind: '412' | 'code-412' | 'voucher' | '500' | 'hang' | 'throw'; times: number }[] = []
  /** 只有带这个 buvid3 的请求才放行（模拟旧 cookie 被风控）；null = 都放行 */
  blockBuvid: string | null = null

  add(v: FakeVideo): this {
    this.videos.set(v.bvid, v)
    return this
  }

  count(re: RegExp): number {
    return this.requests.filter((r) => re.test(r.path)).length
  }

  fetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const u = new URL(url)
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v
    })
    this.requests.push({ url, path: u.pathname, headers, at: Date.now() })
    const rule = this.failNext.find((f) => f.path.test(u.pathname) && f.times > 0)
    if (rule) {
      rule.times--
      if (rule.kind === '412') return new Response('blocked', { status: 412 })
      if (rule.kind === 'code-412') return json({ code: -412, message: '请求被拦截' })
      if (rule.kind === 'voucher') return json({ code: 0, message: '0', data: { v_voucher: 'voucher_fake' } })
      if (rule.kind === '500') return new Response('oops', { status: 500 })
      if (rule.kind === 'throw') throw new TypeError(`fetch failed: ${headers.cookie ?? ''}`)
      if (rule.kind === 'hang') {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      }
    }
    const cookie = headers.cookie ?? ''
    if (this.blockBuvid && cookie.includes(`buvid3=${this.blockBuvid}`)) return new Response('blocked', { status: 412 })
    const loggedIn = this.validLogin && /SESSDATA=/.test(cookie)

    switch (u.pathname) {
      case `${qrPath}/generate`: {
        const key = this.qrKey(++this.qrSequence)
        const url = `https://account.bilibili.com/h5/account-h5/auth/scan-web?navhide=1&qrcode_key=${key}&from=fixture`
        return json({ code: 0, message: '0', ttl: 1, data: { url, qrcode_key: key } })
      }
      case `${qrPath}/poll`: {
        if (u.searchParams.get('qrcode_key') !== this.qrKey(this.qrSequence)) return json({ code: -400, message: '二维码不同' })
        const code = this.qrCodes.shift() ?? 86101
        const data = { code, timestamp: code === 0 ? 1662363009601 : 0, message: '', refresh_token: '', url: '' }
        if (code !== 0) return json({ code: 0, ttl: 1, data })
        data.refresh_token = FAKE_LOGIN.refresh
        const ticket = `${callbackPath}?ticket=${FAKE_LOGIN.ticket}`
        if (this.qrReply === 'ticket') data.url = `https://passport.biligame.com${ticket}`
        if (this.qrReply === 'foreign') data.url = `https://passport.biligame.com.example.org${ticket}`
        if (this.qrReply === 'legacy') data.url = `https://passport.biligame.com/crossDomain?DedeUserID=123456&%20SESSDATA=${encodeURIComponent(FAKE_LOGIN.sessdata)}&bili_jct=${FAKE_LOGIN.csrf}`
        return json({ code: 0, ttl: 1, data }, this.qrReply === 'headers' ? authCookies : [])
      }
      case callbackPath: {
        const responseHeaders = new Headers({ location: 'https://www.bilibili.com/' })
        for (const value of authCookies) responseHeaders.append('set-cookie', value)
        return new Response(null, { status: 302, headers: responseHeaders })
      }
      case '/x/frontend/finger/spi':
        this.spiCount++
        return json({ code: 0, data: { b_3: `FAKE-BUVID3-${this.spiCount}-infoc`, b_4: `FAKE-BUVID4-${this.spiCount}` } })
      case '/x/web-interface/nav':
        return json({
          code: loggedIn ? 0 : -101,
          message: loggedIn ? '0' : '账号未登录',
          data: {
            isLogin: loggedIn,
            ...(loggedIn ? { uname: this.nickname, mid: 123456 } : {}),
            wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png` },
          },
        })
      case '/x/web-interface/wbi/search/type': {
        const kw = u.searchParams.get('keyword') ?? ''
        const ids = this.searchMap.get(kw) ?? this.fuzzy(kw)
        const result = [
          { type: 'ketang', title: '付费课', author: 'x' },
          ...ids.map((id) => {
            const v = this.videos.get(id)!
            const total = v.pages.reduce((s, p) => s + p.duration, 0)
            return {
              type: 'video',
              bvid: v.bvid,
              title: `<em class="keyword">${v.title}</em>`,
              author: v.owner.name,
              mid: v.owner.mid,
              play: v.view,
              duration: `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`,
              tag: v.tag ?? '',
              description: '',
              pubdate: 1700000000,
              is_pay: 0,
              is_charge_video: v.restricted ? 1 : 0,
            }
          }),
        ]
        return json({ code: 0, data: { result } })
      }
      case '/x/web-interface/view': {
        const v = this.videos.get(u.searchParams.get('bvid') ?? '')
        if (!v) return json({ code: -404, message: '啥都木有' })
        return json({
          code: 0,
          data: {
            bvid: v.bvid,
            title: v.title,
            videos: v.pages.length,
            duration: v.pages.reduce((s, p) => s + p.duration, 0),
            owner: v.owner,
            stat: { view: v.view },
            rights: {},
            pages: v.pages.map((p, i) => ({ page: i + 1, cid: p.cid, part: p.part, duration: p.duration })),
            ...(v.season ? { ugc_season: v.season } : {}),
          },
        })
      }
      case '/x/player/wbi/v2': {
        const v = this.videos.get(u.searchParams.get('bvid') ?? '')
        const cid = Number(u.searchParams.get('cid'))
        if (!v) return json({ code: -404, message: '啥都木有' })
        const subs = v.subtitles?.[cid]
        const list = subs && !subs.webOnly && (!subs.ai || loggedIn) ? [subtitleTrack(v.bvid, cid, subs.lan, !!subs.ai)] : []
        return json({
          code: 0,
          data: {
            aid: v.aid,
            bvid: v.bvid,
            cid,
            login_mid: loggedIn ? 123456 : 0,
            name: loggedIn ? '某个用户' : '',
            need_login_subtitle: !loggedIn,
            view_points: (v.viewPoints?.[cid] ?? []).map((p) => ({ type: 2, ...p, imgUrl: 'http://i0.hdslb.com/x.jpg' })),
            subtitle: { subtitles: list },
          },
        })
      }
      case '/x/v2/subtitle/web/view': {
        const aid = Number(u.searchParams.get('pid'))
        const cid = Number(u.searchParams.get('oid'))
        const v = [...this.videos.values()].find((item) => item.aid === aid)
        const subs = v?.subtitles?.[cid]
        const body = loggedIn && v && subs ? protobufTrack(subtitleTrack(v.bvid, cid, subs.lan, !!subs.ai)) : Buffer.from([10, 0])
        return new Response(new Uint8Array(body), { headers: { 'content-type': 'application/octet-stream' } })
      }
      default: {
        const m = /^\/bfs\/(?:subtitle|ai_subtitle\/prod)\/(BV\w+)-(\d+)(?:\.json)?$/.exec(u.pathname)
        if (u.hostname === 'aisubtitle.hdslb.com' && m) {
          const sub = this.videos.get(m[1])?.subtitles?.[Number(m[2])]
          if (sub) return json({ body: sub.body })
        }
        return new Response('not found', { status: 404 })
      }
    }
  }

  private qrKey(sequence: number): string {
    return `testqr${String(sequence).padStart(26, '0')}`
  }

  /** 关键词里去掉「线性代数」后，标题包含剩下的任一个词（按空格分）就返回 */
  private fuzzy(kw: string): string[] {
    const words = kw.split(/\s+/).filter((w) => w && w !== '线性代数')
    if (words.length === 0) return [...this.videos.keys()]
    return [...this.videos.values()]
      .filter((v) => words.some((w) => v.title.includes(w) || (v.tag ?? '').includes(w) || v.pages.some((p) => p.part.includes(w))))
      .map((v) => v.bvid)
  }
}
