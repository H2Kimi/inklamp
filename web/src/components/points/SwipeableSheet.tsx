import { useRef, type ComponentProps, type PointerEvent } from 'react'
import { Sheet } from '../ui/sheet'

interface Drag {
  pointerId: number
  sheet: HTMLElement
  start: number
  last: number
  time: number
  velocity: number
  active: boolean
}

/** 考点详情和复盘助教都是右抽屉。滚动正文、输入和按钮不应触发拖动。 */
export function SwipeableSheet({ onClose, children, ...props }: Pick<ComponentProps<typeof Sheet>, 'children' | 'isOpen' | 'className'> & { onClose: () => void }) {
  const drag = useRef<Drag | null>(null)

  function start(e: PointerEvent<HTMLDivElement>) {
    const target = e.target
    if (e.button !== 0 || !(target instanceof Element) || !e.currentTarget.contains(target)) return
    if (target.closest('input, textarea, button, [role="button"], select, a, [data-sheet-scroll]')) return
    const sheet = e.currentTarget.closest<HTMLElement>('[data-slot="sheet-content"]')
    if (sheet) drag.current = { pointerId: e.pointerId, sheet, start: e.clientX, last: e.clientX, time: e.timeStamp, velocity: 0, active: false }
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current
    if (!gesture || gesture.pointerId !== e.pointerId) return
    const distance = e.clientX - gesture.start
    if (!gesture.active) {
      if (Math.abs(distance) < 8) return
      e.currentTarget.setPointerCapture(e.pointerId)
      gesture.sheet.style.transition = 'none'
      gesture.active = true
    }
    if (e.timeStamp > gesture.time) {
      gesture.velocity = (e.clientX - gesture.last) / (e.timeStamp - gesture.time)
      gesture.time = e.timeStamp
      gesture.last = e.clientX
    }
    gesture.sheet.style.transform = `translateX(${Math.max(0, distance)}px)`
  }

  function finish(e: PointerEvent<HTMLDivElement>, cancelled = false) {
    const gesture = drag.current
    if (!gesture || gesture.pointerId !== e.pointerId) return
    drag.current = null
    if (!gesture.active) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    gesture.sheet.style.transition = ''
    if (!cancelled && (gesture.last - gesture.start > gesture.sheet.offsetWidth * 0.3 || Math.abs(gesture.velocity) > 0.5)) {
      onClose()
    } else {
      const from = gesture.sheet.style.transform
      gesture.sheet.style.transform = ''
      gesture.sheet.animate([{ transform: from }, { transform: 'none' }], { duration: 300, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' })
    }
  }

  return (
    <Sheet {...props} showCloseButton={false} onOpenChange={(open) => { if (!open) onClose() }}>
      <div
        className="flex h-full min-h-0 touch-pan-y flex-col"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={(e) => finish(e)}
        onPointerCancel={(e) => finish(e, true)}
        onLostPointerCapture={(e) => { if (e.target === e.currentTarget) finish(e, true) }}
      >
        {children}
      </div>
    </Sheet>
  )
}
