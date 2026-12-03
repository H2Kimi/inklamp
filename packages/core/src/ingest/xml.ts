/**
 * 极简 XML 解析器：保留子节点顺序，并按命名空间 URI 把前缀统一成规范前缀。
 *
 * 为什么不用 fast-xml-parser：OMML、段落里的 run 都依赖子节点的先后顺序，
 * 而且真实文件里前缀不一定是 w:/m:（Strict OOXML、第三方生成器会换前缀），
 * 这里按 URI 归一成 w/m/a/p/r/... 之后，后面的代码只认规范名字。
 * 不处理 DTD 实体展开（Office 文件不用），所以也没有实体膨胀风险。
 */

export interface XElement {
  type: 'el'
  name: string // 规范化后的名字，例如 'w:p'、'm:oMath'；没有命名空间的就是本地名
  attrs: Record<string, string>
  children: XNode[]
}

export interface XText {
  type: 'text'
  text: string
}

export type XNode = XElement | XText

/** 命名空间 URI → 规范前缀 */
const URI_TO_PREFIX: Record<string, string> = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
  'http://purl.oclc.org/ooxml/officeDocument/math': 'm',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
  'http://purl.oclc.org/ooxml/drawingml/main': 'a',
  'http://schemas.openxmlformats.org/presentationml/2006/main': 'p',
  'http://purl.oclc.org/ooxml/presentationml/main': 'p',
  'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
  'http://purl.oclc.org/ooxml/drawingml/picture': 'pic',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing': 'wp',
  'http://schemas.openxmlformats.org/drawingml/2006/diagram': 'dgm',
  'http://schemas.openxmlformats.org/drawingml/2006/chart': 'c',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'http://schemas.openxmlformats.org/package/2006/relationships': 'pr',
  'http://schemas.microsoft.com/office/drawing/2010/main': 'a14',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup': 'wpg',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas': 'wpc',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing': 'wp14',
  'http://schemas.microsoft.com/office/word/2010/wordml': 'w14',
  'http://schemas.microsoft.com/office/word/2012/wordml': 'w15',
  'http://schemas.microsoft.com/office/powerpoint/2010/main': 'p14',
  'http://schemas.microsoft.com/office/drawing/2008/diagram': 'dsp',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:schemas-microsoft-com:office:office': 'o',
  'urn:schemas-microsoft-com:office:word': 'w10',
  'http://www.w3.org/XML/1998/namespace': 'xml',
}

/** 片段里没声明命名空间时，按惯用前缀兜底（例如单独传进来的 <m:oMath> 片段） */
const DEFAULT_PREFIX_URI: Record<string, string> = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  m: 'http://schemas.openxmlformats.org/officeDocument/2006/math',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  a14: 'http://schemas.microsoft.com/office/drawing/2010/main',
  xml: 'http://www.w3.org/XML/1998/namespace',
}

/** 这些元素里的纯空白文字要保留（其他地方的空白是排版缩进，丢掉） */
const KEEP_WS_LOCAL = new Set(['t', 'instrText', 'delText'])

type NsScope = Record<string, string>

function resolveName(qname: string, scope: NsScope, isAttr: boolean): string {
  const colon = qname.indexOf(':')
  if (colon < 0) {
    if (isAttr) return qname // 不带前缀的属性没有命名空间
    const uri = scope['']
    const pre = uri ? URI_TO_PREFIX[uri] : undefined
    return pre ? `${pre}:${qname}` : qname
  }
  const prefix = qname.slice(0, colon)
  const local = qname.slice(colon + 1)
  const uri = scope[prefix] ?? DEFAULT_PREFIX_URI[prefix]
  const pre = uri ? URI_TO_PREFIX[uri] : undefined
  return `${pre ?? prefix}:${local}`
}

const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

export function decodeEntities(s: string): string {
  if (s.indexOf('&') < 0) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, body: string) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return m
      try {
        return String.fromCodePoint(cp)
      } catch {
        return m
      }
    }
    return ENTITY[body] ?? m
  })
}

/** 找到标签结束的 '>'（跳过引号里的内容） */
function findTagEnd(xml: string, from: number): number {
  let quote = ''
  for (let i = from; i < xml.length; i++) {
    const c = xml[i]
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '>') return i
  }
  return -1
}

const ATTR_RE = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g

/** 解析整段 XML，返回一个名为 '#document' 的虚拟根 */
export function parseXml(xml: string): XElement {
  if (xml.charCodeAt(0) === 0xfeff) xml = xml.slice(1)
  const root: XElement = { type: 'el', name: '#document', attrs: {}, children: [] }
  const stack: { el: XElement; raw: string; scope: NsScope }[] = [{ el: root, raw: '', scope: {} }]
  const n = xml.length
  let i = 0

  const pushText = (raw: string) => {
    if (!raw) return
    const top = stack[stack.length - 1]
    const local = top.el.name.slice(top.el.name.indexOf(':') + 1)
    if (!KEEP_WS_LOCAL.has(local) && !/\S/.test(raw)) return
    top.el.children.push({ type: 'text', text: decodeEntities(raw) })
  }

  while (i < n) {
    const lt = xml.indexOf('<', i)
    if (lt < 0) {
      pushText(xml.slice(i))
      break
    }
    if (lt > i) pushText(xml.slice(i, lt))
    if (xml.startsWith('<!--', lt)) {
      const e = xml.indexOf('-->', lt + 4)
      i = e < 0 ? n : e + 3
      continue
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt + 9)
      const end = e < 0 ? n : e
      const top = stack[stack.length - 1]
      top.el.children.push({ type: 'text', text: xml.slice(lt + 9, end) })
      i = e < 0 ? n : e + 3
      continue
    }
    if (xml.startsWith('<?', lt)) {
      const e = xml.indexOf('?>', lt + 2)
      i = e < 0 ? n : e + 2
      continue
    }
    if (xml.startsWith('<!', lt)) {
      // DOCTYPE 等：带内部子集时跳到 ']>'
      const bracket = xml.indexOf('[', lt)
      const gt = xml.indexOf('>', lt)
      if (bracket >= 0 && gt >= 0 && bracket < gt) {
        const e = xml.indexOf(']>', bracket)
        i = e < 0 ? n : e + 2
      } else i = gt < 0 ? n : gt + 1
      continue
    }
    const gt = findTagEnd(xml, lt + 1)
    if (gt < 0) break
    if (xml[lt + 1] === '/') {
      // 结束标签：宽容处理，弹到同名元素为止
      const raw = xml.slice(lt + 2, gt).trim()
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].raw === raw) {
          stack.length = k
          break
        }
      }
      i = gt + 1
      continue
    }
    let body = xml.slice(lt + 1, gt)
    const selfClose = body.endsWith('/')
    if (selfClose) body = body.slice(0, -1)
    const sp = body.search(/\s/)
    const rawName = sp < 0 ? body : body.slice(0, sp)
    const attrText = sp < 0 ? '' : body.slice(sp)
    const parent = stack[stack.length - 1]
    let scope = parent.scope
    const rawAttrs: [string, string][] = []
    if (attrText) {
      ATTR_RE.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = ATTR_RE.exec(attrText))) {
        const k = m[1]
        const v = decodeEntities(m[3] ?? m[4] ?? '')
        if (k === 'xmlns' || k.startsWith('xmlns:')) {
          if (scope === parent.scope) scope = { ...parent.scope }
          scope[k === 'xmlns' ? '' : k.slice(6)] = v
        } else rawAttrs.push([k, v])
      }
    }
    const name = resolveName(rawName, scope, false)
    const attrs: Record<string, string> = {}
    for (const [k, v] of rawAttrs) attrs[resolveName(k, scope, true)] = v
    // mc:Choice 的 Requires 写的是前缀列表，这里也换成规范前缀
    if (name === 'mc:Choice' && attrs.Requires) {
      attrs.Requires = attrs.Requires.split(/\s+/)
        .filter(Boolean)
        .map((p) => {
          const uri = scope[p] ?? DEFAULT_PREFIX_URI[p]
          return (uri && URI_TO_PREFIX[uri]) || p
        })
        .join(' ')
    }
    const el: XElement = { type: 'el', name, attrs, children: [] }
    parent.el.children.push(el)
    if (!selfClose) stack.push({ el, raw: rawName, scope })
    i = gt + 1
  }
  return root
}

/* ------------------------------ 遍历小工具 ------------------------------ */

export function isEl(n: XNode | undefined): n is XElement {
  return !!n && n.type === 'el'
}

/** 第一个同名子元素 */
export function child(el: XElement | undefined, name: string): XElement | undefined {
  if (!el) return undefined
  for (const c of el.children) if (c.type === 'el' && c.name === name) return c
  return undefined
}

/** 所有子元素（可按名字过滤） */
export function kids(el: XElement | undefined, name?: string): XElement[] {
  if (!el) return []
  const out: XElement[] = []
  for (const c of el.children) if (c.type === 'el' && (name === undefined || c.name === name)) out.push(c)
  return out
}

export function attr(el: XElement | undefined, name: string): string | undefined {
  return el ? el.attrs[name] : undefined
}

/** 深度优先找所有同名后代（不含自身） */
export function descendants(el: XElement, name: string, out: XElement[] = []): XElement[] {
  for (const c of el.children) {
    if (c.type !== 'el') continue
    if (c.name === name) out.push(c)
    descendants(c, name, out)
  }
  return out
}

/** 第一个同名后代 */
export function firstDescendant(el: XElement, name: string): XElement | undefined {
  for (const c of el.children) {
    if (c.type !== 'el') continue
    if (c.name === name) return c
    const d = firstDescendant(c, name)
    if (d) return d
  }
  return undefined
}

/** 拼接全部文字节点 */
export function textContent(el: XElement): string {
  let s = ''
  for (const c of el.children) s += c.type === 'text' ? c.text : textContent(c)
  return s
}

/** 本地名（去掉前缀） */
export function localName(name: string): string {
  const i = name.indexOf(':')
  return i < 0 ? name : name.slice(i + 1)
}

/** OOXML 的开关属性：缺省或 'true'/'1'/'on' 为真 */
export function isOn(el: XElement | undefined, valAttr = 'w:val'): boolean {
  if (!el) return false
  const v = el.attrs[valAttr] ?? el.attrs['m:val'] ?? el.attrs.val
  return v === undefined || !/^(0|false|off|none)$/i.test(v)
}

/** 能处理的 mc:Choice 要求（其余走 Fallback） */
const SUPPORTED_REQUIRES = new Set(['a14', 'wps', 'wpg', 'wpc', 'wp14', 'w14', 'w15', 'm', 'v', 'o', 'p14', 'a', 'w', 'p'])

/** mc:AlternateContent：选第一个能处理的 Choice，否则用 Fallback */
export function chooseAlternate(alt: XElement): XElement | undefined {
  for (const c of kids(alt, 'mc:Choice')) {
    const req = (c.attrs.Requires ?? '').split(/\s+/).filter(Boolean)
    if (req.every((r) => SUPPORTED_REQUIRES.has(r))) return c
  }
  return child(alt, 'mc:Fallback')
}
