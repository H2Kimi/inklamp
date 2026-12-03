import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { renderRich } from '../../lib/rich-html'
import { inlineText } from './blocks'
import { beginMark, endMark, markProps } from './verifiedText'
import './verified.css'

const label = '程序算过'

/** 在已转义并由 KaTeX 渲染的片段上取范围，保留跨加粗、普通文字和公式的原有层次。 */
export function VerifiedInline({ text }: { text: string }) {
  const html = useMemo(() => {
    const template = document.createElement('template')
    template.innerHTML = renderRich(inlineText(text))
    const reader = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
    const edges: Text[] = []
    while (reader.nextNode()) {
      const node = reader.currentNode as Text
      if (node.data.includes(beginMark) || node.data.includes(endMark)) edges.push(node)
    }
    const pins: Comment[] = []
    for (const node of edges) {
      const pieces = node.data.split(/([\uE120\uE121])/)
      node.replaceWith(...pieces.map(s => {
        if (s !== beginMark && s !== endMark) return document.createTextNode(s)
        const pin = document.createComment(s)
        pins.push(pin)
        return pin
      }))
    }
    let start: Comment | undefined
    for (const pin of pins) {
      if (pin.data === beginMark) start = pin
      else if (start) {
        const range = document.createRange()
        range.setStartAfter(start)
        range.setEndBefore(pin)
        const span = document.createElement('span')
        span.className = markProps.className
        span.tabIndex = 0
        span.setAttribute('aria-description', label)
        span.append(range.extractContents())
        range.insertNode(span)
        start = undefined
      }
    }
    for (const pin of pins) pin.remove()
    return template.innerHTML
  }, [text])
  return <span dangerouslySetInnerHTML={{ __html: html }} />
}

const seenKey = 'inklamp.lesson.verified-seen'
let seenInWindow = false
type Tip = { element: HTMLElement; mode: 'auto' | 'touch' | 'inspect' }
export function VerifiedHints({ container }: { container: HTMLDivElement }) {
  const [tip, setTip] = useState<Tip | null>(null)
  const [position, setPosition] = useState({ x: 0, y: 0 })
  const lastTouch = useRef(0)
  useEffect(() => {
    const mark = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('.verified-claim') : null
    const enter = (e: PointerEvent) => {
      const el = mark(e.target)
      if (el && e.pointerType === 'mouse') setTip({ element: el, mode: 'inspect' })
    }
    const touch = (e: PointerEvent) => {
      const el = mark(e.target)
      if (el && e.pointerType !== 'mouse') { lastTouch.current = Date.now(); setTip({ element: el, mode: 'touch' }) }
    }
    const focus = (e: FocusEvent) => {
      const el = mark(e.target)
      if (el && Date.now() - lastTouch.current > 500 && el.matches(':focus-visible')) setTip({ element: el, mode: 'inspect' })
    }
    const leave = (e: FocusEvent | PointerEvent) => {
      const el = mark(e.target)
      if (el && el !== mark(e.relatedTarget) && (!('pointerType' in e) || e.pointerType === 'mouse') &&
        !(e.type === 'pointerout' && el.matches(':focus-visible'))) setTip(t => t?.element === el && t.mode === 'inspect' ? null : t)
    }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setTip(null) }
    container.addEventListener('pointerover', enter)
    container.addEventListener('pointerout', leave)
    container.addEventListener('pointerup', touch)
    container.addEventListener('focusin', focus)
    container.addEventListener('focusout', leave)
    container.addEventListener('keydown', escape)
    const observer = new IntersectionObserver(entries => {
      const first = entries.find(e => e.isIntersecting)
      if (!first || seenInWindow) return
      try {
        if (localStorage.getItem(seenKey)) { seenInWindow = true; return }
        localStorage.setItem(seenKey, '1')
      } catch { /* 当前页面仍只提示一次。 */ }
      seenInWindow = true
      setTip({ element: first.target as HTMLElement, mode: 'auto' })
      observer.disconnect()
    })
    if (!seenInWindow) container.querySelectorAll('.verified-claim').forEach(el => observer.observe(el))
    return () => {
      observer.disconnect()
      container.removeEventListener('pointerover', enter)
      container.removeEventListener('pointerout', leave)
      container.removeEventListener('pointerup', touch)
      container.removeEventListener('focusin', focus)
      container.removeEventListener('focusout', leave)
      container.removeEventListener('keydown', escape)
    }
  }, [container])
  useLayoutEffect(() => {
    if (!tip) return
    function place() {
      const r = tip!.element.getBoundingClientRect()
      const x = Math.max(44, Math.min(window.innerWidth - 44, (r.left + r.right) / 2))
      setPosition({ x, y: r.top < 36 ? r.bottom + 6 : r.top - 32 })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    const timer = tip.mode === 'inspect' ? undefined : window.setTimeout(() => setTip(null), tip.mode === 'auto' ? 3000 : 1600)
    return () => { clearTimeout(timer); window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place) }
  }, [tip])
  return tip && createPortal(<span className="verified-tip" aria-hidden="true" style={{ left: position.x, top: position.y }}>{label}</span>, document.body)
}
