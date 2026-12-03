import katexCss from 'katex/dist/katex.min.css?raw'
import page from './page.html?raw'
import readerCss from './reader.css?raw'
import { notices } from './notices.ts'
import { MAX_INPUT, SCOPES, reportParts, selectedProof } from '../../server/src/offline/format.ts'
import type { OfflinePack, Score } from '../../server/src/offline/format.ts'
import { gradeVariant } from '../../server/src/offline/grading.ts'
import { CAUSES, CONFIDENCE, inputHint } from '../src/components/learn/labels.ts'
import { renderRich } from '../src/lib/rich-html.ts'

const fonts = import.meta.glob<string>('/node_modules/katex/dist/fonts/*.woff2', { eager: true, query: '?inline', import: 'default' })
const css = katexCss.replace(/src:url\(fonts\/([^)]*\.woff2)\)[^}]+/g, (_, file: string) =>
  `src:url("${fonts['/node_modules/katex/dist/fonts/' + file]}") format("woff2")`)
const style = document.createElement('style')
style.textContent = css + readerCss
document.head.append(style)
const license = document.createElement('template')
license.id = 'licenses'
license.content.append(document.createTextNode(notices))
document.head.append(license)

const pack = JSON.parse(document.getElementById('pack')!.textContent!) as OfflinePack
const gradable = pack.items.filter(q => q.proofs).length
const missingAnswers = pack.items.filter(q => q.pointId && !q.answer).length
const unassigned = pack.items.filter(q => !q.pointId).length
const pending = [missingAnswers && `${missingAnswers} 题待补答案`, unassigned && `${unassigned} 题待归类`].filter(Boolean).join('，')
const prefix = 'inklamp.offline.1.' + pack.id + '.'
const byId = (id: string) => document.getElementById(id)!
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) {
  const el = document.createElement(tag)
  if (text !== undefined) el.textContent = text
  if (cls) el.className = cls
  return el
}
function button(label: string, action: () => void, cls?: string) {
  const el = element('button', label, cls)
  el.type = 'button'
  el.onclick = action
  return el
}
function rich(text: string, cls = '') {
  const el = element('div', undefined, 'rich ' + cls)
  el.innerHTML = renderRich(text)
  return el
}

byId('reader').innerHTML = page
function read<T>(key: string): T | undefined {
  try { return JSON.parse(localStorage.getItem(prefix + key) ?? 'null') ?? undefined } catch { byId('storage').hidden = false }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(prefix + key, JSON.stringify(value)) } catch { byId('storage').hidden = false }
}

interface Draft {
  input: string
  confidence: Score['confidence']
  elapsed: number
  cells?: string[]
  revealed?: boolean
  wrong?: boolean
  cause?: Score['cause']
  note?: string
  score?: Score
}

const drafts = pack.items.map((_, i) => read<Draft>(String(i)))
let index = Math.max(0, Math.min(pack.items.length - 1, Number(read<number>('position')) || 0))
let activeSince: number | null = null
let part = 0
let codes: string[] = []
const item = () => pack.items[index]
function draft(): Draft {
  if (!drafts[index]) {
    drafts[index] = { input: '', confidence: 'maybe', elapsed: 0 }
    write(String(index), drafts[index])
  }
  return drafts[index]!
}
function save() {
  const d = draft()
  if (activeSince !== null) {
    const time = performance.now()
    d.elapsed += Math.max(0, time - activeSince)
    activeSince = time
  }
  write(String(index), d)
}

function pauseClock() {
  if (activeSince === null) return
  save()
  activeSince = null
}

function resumeClock() {
  if (activeSince === null && !document.hidden && !byId('practice').hidden && !draft().score) activeSince = performance.now()
}
const scores = () => drafts.flatMap(d => d?.score ?? [])
const work = byId('work')
const actions = byId('actions')

function move(to: number) {
  pauseClock()
  if (draft().wrong) record(false, draft().cause)
  if (to >= pack.items.length) return results()
  index = Math.max(0, to)
  write('position', index)
  render()
  window.scrollTo(0, 0)
  byId('point').focus({ preventScroll: true })
}

function record(correct: boolean, cause?: Score['cause']) {
  const d = draft()
  if (d.score || !item().proofs) return
  const { pointId, questionId } = item()
  const seal = selectedProof(item(), correct, d.confidence, cause)
  pauseClock()
  const at = Date.now()
  d.score = { pointId, questionId, seal, at, seconds: Math.max(0, Math.min(86400, Math.round(d.elapsed / 1000))),
    input: d.input.trim(), confidence: d.confidence, correct, ...(cause ? { cause } : {}) }
  d.wrong = false
  save()
  render()
}

function markWrong() {
  draft().wrong = true
  save()
  render()
}

function field(label: string, ...children: HTMLElement[]) {
  const group = element('fieldset')
  group.append(element('legend', label), ...children)
  return group
}

function confidence() {
  const d = draft()
  const row = element('div', undefined, 'row')
  for (const [key, text] of CONFIDENCE) {
    const b = button(text, () => {
      d.confidence = key
      for (const el of row.children) el.setAttribute('aria-pressed', String(el === b))
      save()
    })
    b.setAttribute('aria-pressed', String(d.confidence === key))
    row.append(b)
  }
  work.append(field('有多大把握？', row))
}

function inputField() {
  const q = item()
  const d = draft()
  const spec = q.spec
  if (q.options?.length) {
    const list = element('div', undefined, 'choices')
    q.options.forEach((option, i) => {
      const letter = String.fromCharCode(65 + i)
      const b = button('', () => {
        if (!q.multiple) d.input = letter
        else if (d.input.includes(letter)) d.input = d.input.replace(letter, '')
        else d.input = [...d.input, letter].sort().join('')
        for (const el of list.children) el.setAttribute('aria-pressed', String(d.input.includes((el as HTMLElement).dataset.letter!)))
        save()
      })
      b.dataset.letter = letter
      b.append(rich(letter + '．' + option))
      b.setAttribute('aria-pressed', String(d.input.includes(letter)))
      list.append(b)
    })
    work.append(field(q.multiple ? '选择答案（可多选）' : '选择答案', list))
  } else if (spec?.type === 'matrix') {
    const cols = spec.rows[0].length
    const grid = element('div', undefined, 'matrix')
    grid.style.gridTemplateColumns = `repeat(${cols},minmax(0,1fr))`
    const cells = d.cells ??= Array<string>(cols * spec.rows.length).fill('')
    cells.forEach((s, i) => {
      const cell = element('input')
      cell.value = s
      cell.maxLength = Math.min(100, Math.floor(MAX_INPUT / cells.length) - 1)
      cell.setAttribute('aria-label', `第 ${Math.floor(i / cols) + 1} 行第 ${i % cols + 1} 列`)
      cell.oninput = () => {
        cells[i] = cell.value
        d.input = spec.rows.map((_, j) => cells.slice(j * cols, (j + 1) * cols).join(',')).join(';')
        save()
      }
      grid.append(cell)
    })
    work.append(field('填入矩阵', grid))
  } else {
    const area = element('textarea')
    area.id = 'answer'
    area.rows = spec?.type === 'scalar' ? 1 : 2
    area.maxLength = MAX_INPUT
    area.value = d.input
    const hint = spec && inputHint(spec.type, q.questionId.split(':')[1])
    area.placeholder = hint?.placeholder || (spec ? '在这里写答案' : '也可以在纸上做')
    area.oninput = () => { d.input = area.value; save() }
    const label = element('label', '我的答案', 'caption')
    label.htmlFor = area.id
    const group = element('div')
    group.append(label, area)
    if (hint?.rule) group.append(element('p', hint.rule, 'note'))
    work.append(group)
  }
}

function solution(expanded: boolean) {
  const q = item()
  const box = element('details', undefined, 'box')
  box.open = expanded
  box.append(element('summary', q.model ? '参考解答（仅供参考）' : '答案和思路'), rich(q.answer))
  if (q.steps?.length) {
    const list = element('ol')
    for (const step of q.steps) {
      const li = element('li')
      li.append(rich(step))
      list.append(li)
    }
    box.append(list)
  }
  work.append(box)
}

function check() {
  const d = draft()
  const q = item()
  if (!d.input.trim() || d.cells?.some(cell => !cell.trim())) {
    d.note = d.cells ? '请把每个格子填好。' : '先写下你的答案。'
  } else {
    const grade = gradeVariant(q.spec!, d.input.trim())
    if (grade.unreadable) {
      d.note = grade.reason || '这个写法没读懂，请改一下。'
    } else {
      d.note = grade.reason
      if (grade.ok) return record(true)
      return markWrong()
    }
  }
  save()
  render()
}

function render() {
  const q = item()
  const d = draft()
  byId('practice').hidden = false
  byId('results').hidden = true
  byId('export').hidden = false
  resumeClock()
  byId('course').textContent = pack.courseName
  byId('scope').textContent = SCOPES[pack.scope]
  const count = scores().length
  const bar = byId('progress') as HTMLProgressElement
  bar.max = Math.max(1, gradable)
  bar.value = count
  bar.hidden = gradable === 0
  byId('count').textContent = gradable ? `已答 ${count} / ${gradable}` : `共 ${pack.items.length} 题`
  const missing = byId('missing')
  missing.hidden = gradable === pack.items.length
  missing.textContent = gradable ? `另有 ${pending}，放在最后。` : pending
  byId('position').textContent = `第 ${index + 1} 题 · ${q.kind}`
  const previous = byId('prev') as HTMLButtonElement
  previous.disabled = index === 0
  byId('skip').hidden = !!d.score || !!d.wrong || !q.proofs
  byId('point').textContent = q.point
  byId('stem').innerHTML = renderRich(q.stem)
  work.replaceChildren()
  actions.replaceChildren()
  const next = () => move(index + 1)
  const nextLabel = index + 1 === pack.items.length ? '查看成绩' : '下一题'
  if (d.score || d.wrong || d.revealed) {
    if (d.input) work.append(rich('我的答案　' + d.input, 'detail'))
    if (q.options?.length) {
      const opts = q.options.map((option, i) => String.fromCharCode(65 + i) + '．' + option)
      work.append(rich(opts.join('\n'), 'detail'))
    }
  }
  if (d.score) {
    const s = d.score
    work.append(element('h3', s.correct ? '做对了' : '做错了', s.correct ? '' : 'wrong'))
    const labels = [CONFIDENCE.find(([k]) => k === s.confidence)?.[1], CAUSES.find(([k]) => k === s.cause)?.[1], d.note]
    work.append(element('p', labels.filter(Boolean).join(' · '), 'detail'))
    solution(false)
    actions.append(button(nextLabel, next, 'primary'))
  } else if (d.wrong) {
    work.append(element('h3', '做错了', 'wrong'))
    if (d.note) work.append(element('p', d.note, 'detail'))
    const sel = element('select')
    sel.id = 'cause'
    sel.append(new Option('暂时说不清', ''))
    for (const [key, label] of CAUSES) sel.append(new Option(label, key))
    sel.value = d.cause ?? ''
    sel.onchange = () => { d.cause = (sel.value || undefined) as Score['cause']; save() }
    const label = element('label', '错在哪？', 'caption')
    label.htmlFor = sel.id
    label.append(sel)
    work.append(label)
    solution(true)
    actions.append(button('记下这题', () => record(false, d.cause), 'primary'))
  } else if (d.revealed) {
    solution(true)
    actions.append(button('我做错了', markWrong), button('我做对了', () => record(true), 'primary'))
  } else {
    inputField()
    if (!q.proofs) {
      if (q.answer) solution(false)
      const note = q.pointId ? '这道题还没有参考答案。回电脑打开它的「答案和思路」，再导出练习包。' : '这道题还没归入考点。回电脑归类后再导出，就能记成绩。'
      work.append(element('p', note, 'note'))
      actions.append(button(nextLabel, next, 'primary'))
    } else {
      confidence()
      if (d.note) work.append(element('p', d.note, 'error'))
      if (q.spec) {
        actions.append(button('不会，看看答案', () => { d.input = ''; d.note = ''; markWrong() }), button('核对答案', check, 'primary'))
      } else {
        actions.append(button('看答案和思路', () => { d.revealed = true; save(); render() }, 'primary'))
      }
    }
  }
}

async function copy(area: HTMLTextAreaElement, message: HTMLElement) {
  area.focus()
  area.select()
  let copied = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(area.value)
      copied = true
    }
  } catch { /* 有些浏览器打开本地文件时只允许复制选中的文字。 */ }
  if (!copied) {
    try { copied = document.execCommand('copy') } catch { /* 保留选区，可长按复制。 */ }
  }
  message.textContent = copied ? '已复制，可以发到电脑。' : '已选中成绩文字，长按后选「复制」。'
}

function showCode() {
  const box = byId('codes')
  box.replaceChildren()
  if (!codes.length) return
  const area = element('textarea', undefined, 'code')
  area.id = 'report'
  area.readOnly = true
  area.rows = 4
  area.value = codes[part]
  const label = element('label', codes.length > 1 ? `成绩文字 · 第 ${part + 1} / ${codes.length} 段` : '成绩文字', 'caption')
  label.htmlFor = area.id
  const guide = element('p', '把文字发到电脑，在「离线练习包」里选「导入手机成绩」。', 'note')
  const msg = element('p', '', 'note')
  msg.setAttribute('role', 'status')
  box.append(guide, label, area, button('复制成绩文字', () => void copy(area, msg), 'primary'), msg)
  if (codes.length > 1) {
    const row = element('div', undefined, 'row')
    const prev = button('上一段', () => { part--; showCode() })
    const next = button('下一段', () => { part++; showCode() })
    prev.disabled = part === 0
    next.disabled = part === codes.length - 1
    row.append(prev, next)
    box.append(row)
  }
}

function results() {
  pauseClock()
  if (draft().wrong) record(false, draft().cause)
  const list = scores()
  codes = reportParts(pack, list)
  part = 0
  byId('practice').hidden = true
  byId('results').hidden = false
  byId('export').hidden = true
  byId('summary').textContent = list.length ? `已答 ${list.length} / ${gradable} 题，做对 ${list.filter(s => s.correct).length} 题。` : (gradable ? '还没有成绩。答完一道题就可以导出。' : '这些题还需要在电脑上补答案或归类，暂时没有成绩。')
  showCode()
  const remaining = pack.items.findIndex((q, i) => !!q.proofs && !drafts[i]?.score)
  byId('result-actions').replaceChildren(button(remaining < 0 ? '回看练习' : '继续练习', () => move(remaining < 0 ? 0 : remaining)))
  window.scrollTo(0, 0)
}

byId('prev').onclick = () => move(index - 1)
byId('skip').onclick = () => move(index + 1)
byId('export').onclick = results
document.addEventListener('visibilitychange', () => document.hidden ? pauseClock() : resumeClock())
window.addEventListener('pagehide', pauseClock)
window.addEventListener('pageshow', resumeClock)
window.addEventListener('storage', e => {
  if (!e.key?.startsWith(prefix)) return
  const i = Number(e.key.slice(prefix.length))
  if (Number.isInteger(i) && pack.items[i]) {
    drafts[i] = read<Draft>(String(i))
    if (!byId('results').hidden) results()
    else if (i === index) render()
  }
})
render()
