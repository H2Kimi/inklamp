/**
 * B 站客户端（非官方接口，单独封装）。
 * - 访客 cookie：先取 /x/frontend/finger/spi 的 buvid3/buvid4，缓存在内存；遇到 412（HTTP 或 code -412/-352）换一个再试一次。
 * - WBI 签名：搜索、播放器信息走 wbi 接口，img/sub key 从 nav 接口取、缓存在内存（12 小时，被拦时一起换）。
 * - 限速：所有请求走一个全局队列（limiter.ts），间隔 ≥ 1 秒；每个请求有超时。
 * - 缓存：解析后的公开数据和字幕正文存 bili_cache（默认 7 天）；带登录态的播放器响应和临时签名地址不落库。
 * - 登录凭证（SESSDATA）：只发给 B 站的账号检查和字幕列表接口。
 * 返回的都是从响应里挑出来、校验过类型的字段，不把原始响应往外传。
 */
import { video } from '@exam/core'
import { type Db, get, run } from '../db.ts'
import { parseLoginCookie } from './cookie.ts'
import { Limiter, sharedLimiter } from './limiter.ts'
import { readWebSubtitleTracks } from './subtitle-tracks.ts'
import { keyFromUrl, mixinKey, signQuery, type WbiParams } from './wbi.ts'

export const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const REFERER = 'https://www.bilibili.com/'
const API = 'https://api.bilibili.com'
const QR_ROOT = 'https://passport.bilibili.com/x/passport-login/web/qrcode'
const QR_HOSTS = ['account.bilibili.com', 'passport.bilibili.com']
const CALLBACK_HOSTS = ['passport.biligame.com', 'passport.bilibili.com']

export type BiliQrResult = { status: 'waiting' | 'scanned' | 'expired' | 'failed' } | { status: 'success'; sessdata: string }
export type BiliProfile = { loggedIn: false } | { loggedIn: true; nickname: string | null }

interface RequestIdentity {
  cookie?: 'visitor' | 'login'
  sessdata?: string
  redirect?: 'manual'
}

export type BiliErrorKind = 'http' | 'api' | 'timeout' | 'network' | 'blocked' | 'parse'

export class BiliError extends Error {
  kind: BiliErrorKind
  status?: number
  code?: number
  constructor(kind: BiliErrorKind, message: string, extra: { status?: number; code?: number } = {}) {
    super(message)
    this.name = 'BiliError'
    this.kind = kind
    if (extra.status !== undefined) this.status = extra.status
    if (extra.code !== undefined) this.code = extra.code
  }
}

export interface BiliSearchItem {
  bvid: string
  title: string
  author: string
  mid: number | null
  play: number | null
  durationSec: number | null
  tag: string
  description: string
  pubdate: number | null
  /** 付费 / 充电专属：多数人看不了 */
  restricted: boolean
}

export interface BiliPage {
  page: number
  cid: number
  part: string
  durationSec: number
}

export interface BiliVideo {
  bvid: string
  title: string
  durationSec: number
  pageCount: number
  pages: BiliPage[]
  owner: { mid: number | null; name: string }
  playCount: number | null
  season: { id: number; title: string; epCount: number } | null
  restricted: boolean
}

export interface BiliSubtitleRef {
  lan: string
  lanDoc: string
  /** AI 生成的字幕（要登录才拿得到） */
  ai: boolean
  /** 已校验过的 https 地址（hdslb.com / bilibili.com） */
  url: string
}

export interface BiliPlayerInfo {
  viewPoints: video.ViewPoint[]
  subtitles: BiliSubtitleRef[]
  needLoginSubtitle: boolean
  withLogin: boolean
}

export interface BiliStats {
  requests: number
  cacheHits: number
  blocked: number
  errors: number
}

export interface BiliClientOptions {
  /** 缓存表 bili_cache 所在的库；不传就不缓存 */
  db?: Db | null
  fetchImpl?: typeof fetch
  limiter?: Limiter
  /** 单个请求的超时（默认 10 秒） */
  timeoutMs?: number
  /** 缓存有效期（默认 7 天） */
  cacheTtlMs?: number
  now?: () => Date
  /** 读登录 cookie 里的 SESSDATA（没设返回 null） */
  loginSessdata?: () => string | null
}

const DAY = 24 * 3600 * 1000
const CACHE_VERSION = 'v1'

/** "12:34" / "1:02:03" / 秒数 → 秒 */
export function parseDuration(x: unknown): number | null {
  if (typeof x === 'number') return Number.isFinite(x) && x >= 0 ? Math.round(x) : null
  if (typeof x !== 'string' || !/^\d+(:\d{1,2}){1,2}$/.test(x.trim())) return null
  return x
    .trim()
    .split(':')
    .map(Number)
    .reduce((s, v) => s * 60 + v, 0)
}

const str = (x: unknown, max = 500): string => (typeof x === 'string' ? x.slice(0, max) : '')
const int = (x: unknown): number | null => {
  const n = typeof x === 'string' && /^\d+$/.test(x) ? Number(x) : x
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null
}

function httpsUrl(value: unknown, hosts: string[]): URL | null {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && hosts.includes(url.host) && !url.username && !url.password && url.href.length <= 2048 ? url : null
  } catch {
    return null
  }
}

function sessionFromHeaders(headers: Headers): string | null {
  for (const entry of headers.getSetCookie()) {
    const pair = entry.split(';', 1)[0].trim()
    if (pair.startsWith('SESSDATA=')) {
      const value = parseLoginCookie(pair)
      if (value) return value
    }
  }
  return null
}

async function readJson(response: Response, name: string): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw new BiliError('parse', `B 站返回的数据不对（${name}）`)
  }
}

/** 字幕地址只接受 B 站自己的域名，统一成 https */
export function safeSubtitleUrl(u: unknown): string | null {
  if (typeof u !== 'string' || u === '') return null
  let url: URL
  try {
    url = new URL(u.startsWith('//') ? `https:${u}` : u)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase()
  if (!(host.endsWith('.hdslb.com') || host.endsWith('.bilibili.com'))) return null
  if (url.username || url.password || (url.port && url.port !== '443')) return null
  url.protocol = 'https:'
  return url.toString()
}

function subtitleRef(track: unknown): BiliSubtitleRef | null {
  const item = track as { lan?: unknown; lan_doc?: unknown; ai_type?: unknown; subtitle_url?: unknown } | null
  const url = safeSubtitleUrl(item?.subtitle_url)
  const lan = str(item?.lan, 40)
  if (!url || !lan) return null
  return { lan, lanDoc: str(item?.lan_doc, 40), ai: lan.startsWith('ai-') || (int(item?.ai_type) ?? 0) > 0, url }
}

export function isChineseSubtitle(ref: BiliSubtitleRef): boolean {
  return /^(?:ai-)?zh(?:-|$)/i.test(ref.lan)
}

export class BiliClient {
  readonly stats: BiliStats = { requests: 0, cacheHits: 0, blocked: 0, errors: 0 }
  private db: Db | null
  private fetchImpl: typeof fetch
  private limiter: Limiter
  private timeoutMs: number
  private ttlMs: number
  private now: () => Date
  private loginSessdata: () => string | null
  private visitor: { buvid3: string; buvid4: string } | null = null
  private visitorPending: Promise<{ buvid3: string; buvid4: string }> | null = null
  private wbi: { mixin: string; at: number } | null = null

  constructor(opts: BiliClientOptions = {}) {
    this.db = opts.db ?? null
    this.fetchImpl = opts.fetchImpl ?? ((...a) => fetch(...a))
    this.limiter = opts.limiter ?? sharedLimiter
    this.timeoutMs = opts.timeoutMs ?? 10_000
    this.ttlMs = opts.cacheTtlMs ?? 7 * DAY
    this.now = opts.now ?? (() => new Date())
    this.loginSessdata = opts.loginSessdata ?? (() => null)
  }

  /* ------------------------------ 对外接口 ------------------------------ */

  // 扫码状态码和旧响应，2026-12-02 核对。
  // https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/login/login_action/QR.md
  async generateQr(): Promise<{ qrContent: string; key: string }> {
    const json = (await this.limited('生成二维码', `${QR_ROOT}/generate`)) as { code?: unknown; data?: { url?: unknown; qrcode_key?: unknown } }
    const url = httpsUrl(json?.data?.url, QR_HOSTS)
    const key = json?.data?.qrcode_key
    if (json?.code !== 0 || !url || typeof key !== 'string' || !/^[\w-]{16,128}$/.test(key)) {
      throw new BiliError('parse', 'B 站没能生成二维码')
    }
    return { qrContent: url.href, key }
  }

  async pollQr(key: string): Promise<BiliQrResult> {
    const url = `${QR_ROOT}/poll?${new URLSearchParams({ qrcode_key: key })}`
    const { json, sessdata } = await this.request('检查扫码状态', url, {}, async (res) => ({
      json: (await readJson(res, '检查扫码状态')) as { code?: unknown; data?: { code?: unknown; url?: unknown } },
      sessdata: sessionFromHeaders(res.headers),
    }))
    if (json?.code !== 0) return { status: 'failed' }
    switch (json.data?.code) {
      case 86101:
        return { status: 'waiting' }
      case 86090:
        return { status: 'scanned' }
      case 86038:
        return { status: 'expired' }
      case 0:
        break
      default:
        return { status: 'failed' }
    }
    if (sessdata) return { status: 'success', sessdata }
    const callback = httpsUrl(json.data.url, CALLBACK_HOSTS)
    if (!callback) return { status: 'failed' }
    let session: string | null = null
    if (callback.pathname === '/crossDomain') {
      // 旧回调的参数名偶尔有前导空格。这里只读指定的一项。
      for (const [name, value] of callback.searchParams) {
        if (name.trim() === 'SESSDATA') session = parseLoginCookie(value.replaceAll(',', '%2C'))
      }
    } else if (callback.pathname === '/x/passport-login/web/crossDomain' && callback.searchParams.has('ticket')) {
      // 2026 年网页端也会返回一次性票据，凭证在回调的响应头。只访问白名单地址一次。
      // https://github.com/jackwener/bilibili-cli/pull/27
      session = await this.request('确认扫码登录', callback.href, { redirect: 'manual' }, async (res) => {
        await res.body?.cancel()
        return sessionFromHeaders(res.headers)
      })
    }
    return session ? { status: 'success', sessdata: session } : { status: 'failed' }
  }

  // https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/login/login_info.md
  async loginProfile(sessdata: string): Promise<BiliProfile> {
    const json = (await this.limited('检查登录状态', `${API}/x/web-interface/nav`, { sessdata })) as {
      code?: unknown
      data?: { isLogin?: unknown; uname?: unknown }
    }
    if (json?.code === -101 || (json?.code === 0 && json.data?.isLogin === false)) return { loggedIn: false }
    if (json?.code !== 0 || json.data?.isLogin !== true) throw new BiliError('parse', 'B 站暂时无法检查登录状态')
    const name = typeof json.data.uname === 'string' && !json.data.uname.includes(sessdata) ? json.data.uname.trim().slice(0, 100) : ''
    return { loggedIn: true, nickname: name || null }
  }

  /** 搜索视频（第 1 页，最多 20 条）；只保留普通视频（去掉课堂、直播等） */
  async searchVideos(keyword: string, page = 1): Promise<BiliSearchItem[]> {
    const kw = keyword.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!kw) return []
    return this.cached(`search:${kw}:${page}`, this.ttlMs, async () => {
      // 风控时 B 站也回 code 0，但 data 里没有 result（只有 v_voucher）：当成被拦，换 cookie 重试
      const data = await this.call('搜索', () => this.wbiUrl('/x/web-interface/wbi/search/type', { search_type: 'video', keyword: kw, page }), 'visitor', (d) =>
        Array.isArray((d as { result?: unknown })?.result) || Number((d as { numResults?: unknown })?.numResults) === 0,
      )
      const list = Array.isArray((data as { result?: unknown })?.result) ? (data as { result: unknown[] }).result : []
      const out: BiliSearchItem[] = []
      for (const r of list as Record<string, unknown>[]) {
        if (r?.type !== 'video' || !video.isBvid(r.bvid)) continue
        out.push({
          bvid: r.bvid,
          title: video.stripTags(str(r.title, 300)),
          author: str(r.author, 100),
          mid: int(r.mid),
          play: int(r.play),
          durationSec: parseDuration(r.duration),
          tag: str(r.tag, 500),
          description: str(r.description, 300),
          pubdate: int(r.pubdate),
          restricted: !!(r.is_pay || r.is_charge_video || r.is_union_video === 2),
        })
      }
      return out
      // 空结果不缓存（可能是风控的软拦截，下次再搜）
    }, (v) => v.length > 0)
  }

  /** 视频详情：分 P、时长、UP 主、播放量、合集 */
  async videoInfo(bvid: string): Promise<BiliVideo> {
    if (!video.isBvid(bvid)) throw new BiliError('parse', '视频编号不对')
    return this.cached(`view:${bvid}`, this.ttlMs, async () => {
      const d = (await this.call('视频详情', () => `${API}/x/web-interface/view?bvid=${bvid}`, 'visitor')) as Record<string, any>
      if (!d || d.bvid !== bvid) throw new BiliError('parse', 'B 站返回的视频详情不对')
      const pages: BiliPage[] = (Array.isArray(d.pages) ? d.pages : [])
        .map((p: Record<string, unknown>) => ({ page: int(p.page), cid: int(p.cid), part: str(p.part, 200), durationSec: int(p.duration) ?? 0 }))
        .filter((p: { page: number | null; cid: number | null }) => p.page !== null && p.page >= 1 && p.cid !== null) as BiliPage[]
      const s = d.ugc_season
      const season =
        s && int(s.id) !== null
          ? { id: int(s.id) as number, title: str(s.title, 200), epCount: int(s.ep_count) ?? sumEpisodes(s) }
          : null
      const rights = (d.rights ?? {}) as Record<string, unknown>
      return {
        bvid,
        title: str(d.title, 300),
        durationSec: int(d.duration) ?? 0,
        pageCount: pages.length,
        pages,
        owner: { mid: int(d.owner?.mid), name: str(d.owner?.name, 100) },
        playCount: int(d.stat?.view),
        season,
        restricted: !!(rights.pay || rights.ugc_pay || d.is_upower_exclusive || d.is_chargeable_season),
      }
    })
  }

  /**
   * 播放器信息：章节（view_points，在 /x/player/wbi/v2 里，按 cid 分）和字幕列表。
   * 字幕列表的字段见：https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/video/player.md
   */
  async playerInfo(bvid: string, cid: number, opts: { login?: boolean } = {}): Promise<BiliPlayerInfo> {
    if (!video.isBvid(bvid)) throw new BiliError('parse', '视频编号不对')
    if (!Number.isInteger(cid) || cid <= 0) throw new BiliError('parse', '分 P 编号不对')
    const sessdata = opts.login ? this.loginSessdata() : null
    const withLogin = !!sessdata
    const load = async () => {
      const d = (await this.call('播放器信息', () => this.wbiUrl('/x/player/wbi/v2', { bvid, cid }), withLogin ? 'login' : 'visitor')) as Record<
        string,
        any
      >
      if ((d?.bvid && d.bvid !== bvid) || (d?.cid && int(d.cid) !== cid)) throw new BiliError('parse', 'B 站返回的分集信息不对')
      const viewPoints: video.ViewPoint[] = (Array.isArray(d?.view_points) ? d.view_points : [])
        .filter((v: Record<string, unknown>) => v && (v.type === 2 || v.type === undefined))
        .map((v: Record<string, unknown>) => ({ from: Number(v.from), to: Number(v.to), content: str(v.content, 200) }))
        .filter((v: video.ViewPoint) => Number.isFinite(v.from) && v.content.trim() !== '')
      const tracks: unknown[] = Array.isArray(d?.subtitle?.subtitles) ? d.subtitle.subtitles : []
      const subtitles = tracks.map(subtitleRef).filter((s): s is BiliSubtitleRef => s !== null)
      const aid = int(d?.aid)
      if (sessdata && sessdata === this.loginSessdata() && aid && Number.isSafeInteger(aid) && aid > 0 && !subtitles.some(isChineseSubtitle)) {
        try {
          subtitles.push(...(await this.webSubtitleTracks(aid, cid)))
        } catch (e) {
          // 新版字幕列表暂不可用时，保留已经取到的章节和字幕。
          if (!(e instanceof BiliError)) throw e
        }
      }
      return { viewPoints, subtitles, needLoginSubtitle: !!d?.need_login_subtitle, withLogin }
    }
    // 已登录的轨道地址短时有效。访客的签名地址也不写进缓存。
    if (withLogin) return load()
    return this.cached(`player:${bvid}:${cid}:public`, this.ttlMs, load,
      (v) => v.subtitles.every((s) => !new URL(s.url).searchParams.has('auth_key')))
  }

  /** 新版网页播放器还使用二进制字幕列表；取到的轨道地址和旧版同样指向字幕正文。 */
  private async webSubtitleTracks(aid: number, cid: number): Promise<BiliSubtitleRef[]> {
    const query = new URLSearchParams({
      oid: String(cid),
      pid: String(aid),
      type: '1',
      context_ext: '{"video_type":1}',
      cur_production_type: '0',
      playlist_switch: '0',
    })
    const tracks = await this.request('字幕列表', `${API}/x/v2/subtitle/web/view?${query}`, { cookie: 'login' }, async (res) =>
      readWebSubtitleTracks(new Uint8Array(await res.arrayBuffer())),
    )
    return tracks.map(subtitleRef).filter((s): s is BiliSubtitleRef => s !== null)
  }

  /** 两种字幕列表都指向正文文件，body[].from / to 为秒，content 为原句。请求不带登录凭证。 */
  async subtitleLines(bvid: string, cid: number, ref: BiliSubtitleRef): Promise<video.SubtitleLine[]> {
    const url = safeSubtitleUrl(ref.url)
    if (!url) throw new BiliError('parse', '字幕地址不对')
    const lan = ref.lan.replace(/[^\w-]/g, '').slice(0, 20)
    return this.cached(`subtitle:${bvid}:${cid}:${lan}`, this.ttlMs, async () => {
      const json = await this.limited('字幕', url)
      return video.parseSubtitleBody(json)
    }, (lines) => lines.length > 0)
  }

  /** 清空内存里的访客 cookie 和签名 key（测试用） */
  resetSession(): void {
    this.visitor = null
    this.wbi = null
  }

  /* ------------------------------ 内部 ------------------------------ */

  private cached<T>(key: string, ttlMs: number, load: () => Promise<T>, keep: (v: T) => boolean = () => true): Promise<T> {
    const full = `${CACHE_VERSION}:${key}`
    if (this.db) {
      try {
        const row = get<{ json: string; fetched_at: string }>(this.db, 'SELECT json, fetched_at FROM bili_cache WHERE key = ?', full)
        if (row && this.now().getTime() - new Date(row.fetched_at).getTime() < ttlMs) {
          this.stats.cacheHits++
          return Promise.resolve(JSON.parse(row.json) as T)
        }
      } catch {
        /* 缓存坏了就当没有 */
      }
    }
    return load().then((v) => {
      if (this.db && keep(v)) {
        try {
          run(
            this.db,
            'INSERT INTO bili_cache (key, json, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at',
            full,
            JSON.stringify(v),
            this.now().toISOString(),
          )
        } catch {
          /* 写缓存失败不影响结果 */
        }
      }
      return v
    })
  }

  /** 走 B 站 API（返回 data 字段）；被拦（412）时换访客 cookie 和签名 key 再试一次 */
  private async call(
    name: string,
    url: () => Promise<string> | string,
    cookie: 'visitor' | 'login',
    accept: (data: unknown) => boolean = () => true,
  ): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        const json = (await this.limited(name, await url(), { cookie })) as { code?: unknown; data?: unknown }
        const code = Number(json?.code)
        if (code === 0) {
          const d = json.data as Record<string, unknown> | null | undefined
          if ((d && typeof d === 'object' && 'v_voucher' in d) || !accept(d)) throw new BiliError('blocked', `B 站拦截了请求（${name}，风控校验）`)
          return json.data
        }
        if (code === -412 || code === -352) throw new BiliError('blocked', `B 站拦截了请求（${name}，${code}）`, { code })
        throw new BiliError('api', `B 站接口出错（${name}，${Number.isFinite(code) ? code : '格式不对'}）`, Number.isFinite(code) ? { code } : {})
      } catch (e) {
        if (e instanceof BiliError && e.kind === 'blocked') {
          this.stats.blocked++
          if (attempt === 0) {
            this.visitor = null
            this.wbi = null
            continue
          }
          throw new BiliError('blocked', `B 站拦截了请求（${name}），换了访客身份仍然不行，过一会儿再试`, { code: e.code, status: e.status })
        }
        throw e
      }
    }
  }

  private async wbiUrl(path: string, params: WbiParams): Promise<string> {
    const mixin = await this.wbiMixin()
    const wts = Math.floor(this.now().getTime() / 1000)
    return `${API}${path}?${signQuery(params, mixin, wts)}`
  }

  private async wbiMixin(): Promise<string> {
    if (this.wbi && this.now().getTime() - this.wbi.at < 12 * 3600 * 1000) return this.wbi.mixin
    // nav 没登录时 code 是 -101，但 wbi_img 照样有
    const json = (await this.limited('签名 key', `${API}/x/web-interface/nav`, { cookie: 'visitor' })) as { data?: { wbi_img?: Record<string, unknown> } }
    const img = keyFromUrl(json?.data?.wbi_img?.img_url)
    const sub = keyFromUrl(json?.data?.wbi_img?.sub_url)
    if (!img || !sub) throw new BiliError('parse', 'B 站没有返回签名 key')
    this.wbi = { mixin: mixinKey(img, sub), at: this.now().getTime() }
    return this.wbi.mixin
  }

  private async visitorCookie(): Promise<{ buvid3: string; buvid4: string }> {
    if (this.visitor) return this.visitor
    if (!this.visitorPending) {
      this.visitorPending = (async () => {
        const json = (await this.limited('访客身份', `${API}/x/frontend/finger/spi`)) as { data?: Record<string, unknown> }
        const b3 = json?.data?.b_3
        const b4 = json?.data?.b_4
        if (typeof b3 !== 'string' || !/^[\w-]{10,80}$/.test(b3)) throw new BiliError('parse', 'B 站没有返回访客身份')
        this.visitor = { buvid3: b3, buvid4: typeof b4 === 'string' && /^[\w%+/=-]{10,200}$/.test(b4) ? b4 : '' }
        return this.visitor
      })().finally(() => {
        this.visitorPending = null
      })
    }
    return this.visitorPending
  }

  private limited(name: string, url: string, identity: RequestIdentity = {}): Promise<unknown> {
    return this.request(name, url, identity, (res) => readJson(res, name))
  }

  /** 共用限速、超时与错误处理。响应和网络错误只在客户端内部读。 */
  private async request<T>(name: string, url: string, identity: RequestIdentity, read: (res: Response) => Promise<T>): Promise<T> {
    const headers: Record<string, string> = { 'User-Agent': BILI_UA, Referer: REFERER, Accept: 'application/json, text/plain, */*' }
    const visitor = identity.cookie ? await this.visitorCookie() : null
    return this.limiter.run(async () => {
      const parts = visitor ? [`buvid3=${visitor.buvid3}`] : []
      if (visitor?.buvid4) parts.push(`buvid4=${visitor.buvid4}`)
      const session = identity.cookie === 'login' ? this.loginSessdata() : identity.sessdata
      if (session) parts.push(`SESSDATA=${session}`)
      if (parts.length) headers.Cookie = parts.join('; ')
      this.stats.requests++
      const ac = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          ac.abort()
          reject(new BiliError('timeout', `B 站接口超时（${name}，${Math.round(this.timeoutMs / 1000)} 秒）`))
        }, this.timeoutMs)
      })
      try {
        const res = await Promise.race([this.fetchImpl(url, { headers, signal: ac.signal, redirect: identity.redirect ?? 'error' }), timeout])
        if (res.status === 412) throw new BiliError('blocked', `B 站拦截了请求（${name}，HTTP 412）`, { status: 412 })
        if (!res.ok && !(identity.redirect === 'manual' && res.status >= 300 && res.status < 400)) {
          throw new BiliError('http', `B 站接口返回 HTTP ${res.status}（${name}）`, { status: res.status })
        }
        return await Promise.race([read(res), timeout])
      } catch (e) {
        if (!(e instanceof BiliError && e.kind === 'blocked')) this.stats.errors++
        if (e instanceof BiliError) throw e
        if (ac.signal.aborted) throw new BiliError('timeout', `B 站接口超时（${name}，${Math.round(this.timeoutMs / 1000)} 秒）`)
        // 网络错误：不带原始错误信息（里面可能有请求细节）
        throw new BiliError('network', `连不上 B 站（${name}）`)
      } finally {
        clearTimeout(timer)
      }
    })
  }
}

function sumEpisodes(s: { sections?: { episodes?: unknown[] }[] }): number {
  return (s.sections ?? []).reduce((n, x) => n + (Array.isArray(x?.episodes) ? x.episodes.length : 0), 0)
}
