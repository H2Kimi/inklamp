/**
 * 行内改名：回车或失焦保存，Esc 取消；输入法组字时的回车不算。
 * 放在表格单元格里时，先关掉表格的方向键导航和整行点击，免得光标移动、打字被表格吃掉。
 */
import { type KeyboardEvent, type SyntheticEvent, useContext, useEffect, useRef, useState } from 'react'
import { TableStateContext } from 'react-aria-components'
import { Input } from '../ui/input'
import { imeComposing } from '../../lib/ime'

const stop = (e: SyntheticEvent) => e.stopPropagation()

export default function RenameInput({
  value,
  onCommit,
  onCancel,
  className = '',
  label = '考点名',
}: {
  value: string
  onCommit: (name: string) => void
  onCancel: () => void
  className?: string
  label?: string
}) {
  const [text, setText] = useState(value)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const table = useContext(TableStateContext)

  useEffect(() => {
    if (!table) return
    table.setKeyboardNavigationDisabled(true)
    return () => table.setKeyboardNavigationDisabled(false)
  }, [table])

  useEffect(() => {
    // 等触发按钮卸载、表格焦点处理完再聚焦
    const id = requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.select()
    })
    return () => cancelAnimationFrame(id)
  }, [])

  const wrap = useRef<HTMLSpanElement>(null)

  const finish = (save: boolean) => {
    if (done.current) return
    done.current = true
    // 输入框卸掉后焦点会丢到 body：放回同一行（或抽屉）里的改名按钮上
    const host = wrap.current?.closest<HTMLElement>('[role=row], [role=dialog]')
    const name = text.trim()
    if (save && name && name !== value) onCommit(name)
    else onCancel()
    if (host)
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return
        const target = host.querySelector<HTMLElement>('[data-rename-trigger]') ?? host
        if (host.isConnected) target.focus()
      })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation()
    if (imeComposing(e)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      finish(true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      finish(false)
    }
  }

  return (
    <span ref={wrap} className={`block ${className}`} onPointerDown={stop} onPointerUp={stop} onMouseDown={stop} onClick={stop} onKeyUp={stop}>
      <Input
        ref={ref}
        aria-label={label}
        value={text}
        maxLength={60}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => finish(true)}
        className="w-full selection:bg-primary selection:text-primary-foreground"
      />
    </span>
  )
}
