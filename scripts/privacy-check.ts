// 发布前的隐私检查：仓库里有没有照抄本机私有真题（fixtures/private）的内容。
// 用法：npm run privacy:check。没有私有真题的机器（例如 CI）直接跳过。
// 只报文件和行号，不打印真题原文。
//
// 查三样：
// 1. 矩阵、行列式、方程组、二次型的数字和真题完全一样（换了数字的同类题不算；2×2 这类小块要同一处对上两个以上才算）；
// 2. 连续 40 个字以上和真题一字不差（题型通用说法通常远短于这个长度）；
// 3. 真题卷头里的学校名。
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import JSZip from 'jszip'

const ROOT = join(import.meta.dirname, '..')
const PRIVATE = join(ROOT, 'fixtures', 'private')
const GRAM = 14
const MIN_SPAN = 40

/** 统一反斜杠个数（JSON 里是双写的） */
const unescape = (t: string): string => t.replace(/\\+/g, '\\')
/** 比文字时去掉空白、公式定界符和反斜杠 */
const flat = (t: string): string => unescape(t).replace(/[\s\\$\{\}]/g, '')

/** 题目里成块的数字：矩阵、行列式、方程组（至少 4 个数），二次型表达式 */
export function numberBlocks(text: string): Set<string> {
  const t = unescape(text)
  const out = new Set<string>()
  for (const m of t.matchAll(/\\begin\{([pvb]?matrix|cases|array)\}(?:\{[^}]*\})?([\s\S]*?)\\end\{\1\}/g)) {
    const body = m[2].replace(/\s/g, '')
    if ((body.match(/-?\d+/g) ?? []).length >= 4) out.add(body)
  }
  for (const m of t.matchAll(/f\(x_1,x_2(?:,x_3)?\)=([^$，。]{12,})/g)) out.add(m[1].replace(/\s/g, ''))
  return out
}

/** 和真题一字不差、长度不少于 MIN_SPAN 的片段（返回在 flat 文本里的长度） */
export function longSpans(text: string, grams: Set<string>): number[] {
  const t = flat(text)
  const spans: number[] = []
  let i = 0
  while (i < t.length - GRAM) {
    if (!grams.has(t.slice(i, i + GRAM))) { i++; continue }
    let j = i
    while (j < t.length - GRAM && grams.has(t.slice(j, j + GRAM))) j++
    const len = j - i + GRAM
    if (len >= MIN_SPAN) spans.push(len)
    i = j + GRAM
  }
  return spans
}

const HAN = /[一-鿿]/g

export function gramsOf(text: string): Set<string> {
  const t = flat(text)
  const out = new Set<string>()
  for (let i = 0; i + GRAM <= t.length; i++) {
    const g = t.slice(i, i + GRAM)
    if ((g.match(HAN) ?? []).length >= 6) out.add(g)
  }
  return out
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

async function zipTexts(buf: Buffer): Promise<{ name: string; text: string }[]> {
  const zip = await JSZip.loadAsync(buf)
  const out: { name: string; text: string }[] = []
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || !/\.(jsonl?|xml|md|txt)$/.test(entry.name)) continue
    out.push({ name: entry.name, text: await entry.async('string') })
  }
  return out
}

async function privateText(): Promise<string> {
  let all = ''
  for (const path of filesUnder(PRIVATE)) {
    if (path.endsWith('.docx')) {
      const doc = (await zipTexts(readFileSync(path))).find((d) => d.name === 'word/document.xml')
      if (doc) all += doc.text.replace(/<[^>]+>/g, '') + '\n'
    } else if (/\.(json|md|txt)$/.test(path)) {
      all += readFileSync(path, 'utf8') + '\n'
    }
  }
  return all
}

type Hit = { file: string; line?: number; kind: string }

async function main(): Promise<void> {
  if (!existsSync(PRIVATE)) {
    console.log('没有 fixtures/private，跳过隐私检查')
    return
  }
  const real = await privateText()
  const blocks = numberBlocks(real)
  const grams = gramsOf(real)
  const schools = new Set(real.match(/[一-鿿]{2,8}(?:大学|学院)/g) ?? [])

  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
  const hits: Hit[] = []
  for (const file of tracked) {
    if (file.startsWith('fixtures/private/')) continue
    const path = join(ROOT, file)
    if (!existsSync(path)) continue
    let docs: { name: string; text: string }[]
    if (/\.(cpack|zip|docx)$/.test(file)) {
      docs = (await zipTexts(readFileSync(path))).map((d) => ({ name: `${file}!${d.name}`, text: d.text }))
    } else {
      const buf = readFileSync(path)
      if (buf.includes(0)) continue
      docs = [{ name: file, text: buf.toString('utf8') }]
    }
    for (const { name, text } of docs) {
      const lines = text.split('\n')
      lines.forEach((line, i) => {
        // 6 个数以上的块对上一个就算；2×2 这类 4、5 个数的小块太常见（教材、老师随手举例都会用），同一行对上两个以上才算
        const same = [...numberBlocks(line)].filter((b) => blocks.has(b))
        const big = same.filter((b) => (b.match(/-?\d+/g) ?? []).length >= 6)
        if (big.length || same.length >= 2) hits.push({ file: name, line: i + 1, kind: '矩阵或式子的数字和真题完全一样' })
        for (const s of schools) if (line.includes(s)) hits.push({ file: name, line: i + 1, kind: '出现了真题卷头里的学校名' })
      })
      for (const len of longSpans(text, grams)) hits.push({ file: name, kind: `连续 ${len} 个字和真题一样` })
    }
  }

  if (!hits.length) {
    console.log(`隐私检查通过：查了 ${tracked.length} 个文件，没有照抄 ${relative(ROOT, PRIVATE)} 里的真题`)
    return
  }
  for (const h of hits) console.log(`${h.file}${h.line ? `:${h.line}` : ''}  ${h.kind}`)
  console.log(`\n共 ${hits.length} 处。把这些地方换成自编内容（换数字后重新算答案），再跑一次。`)
  process.exitCode = 1
}

if (import.meta.main) await main()
