/**
 * 矩阵答案按格子填（大小和答案一样，题目本身就能看出 X 是几行几列）。
 * 方向键在格子之间走；在第一格粘贴一整个矩阵（「1, 2; 3, 4」或多行）会按行列分到各格。
 */
import { type ClipboardEvent, type KeyboardEvent, useRef } from 'react'
import { Input } from '../ui/input'
import { imeComposing } from '../../lib/ime'

export function MatrixInput({
  rows,
  cols,
  value,
  onChange,
  disabled,
  invalid,
  label,
  onEnter,
}: {
  rows: number
  cols: number
  value: string[][]
  onChange: (cells: string[][]) => void
  disabled?: boolean
  invalid?: boolean
  label: string
  /** 最后一格按回车 */
  onEnter?: () => void
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([])
  const at = (i: number, j: number) => refs.current[i * cols + j]

  const set = (i: number, j: number, v: string) => onChange(value.map((r, a) => (a === i ? r.map((c, b) => (b === j ? v : c)) : r)))

  const onKey = (e: KeyboardEvent<HTMLInputElement>, i: number, j: number) => {
    if (imeComposing(e)) return
    const el = e.currentTarget
    const move = (a: number, b: number) => {
      const t = at(a, b)
      if (!t) return
      e.preventDefault()
      t.focus()
      t.select()
    }
    if (e.key === 'ArrowUp') move(i - 1, j)
    else if (e.key === 'ArrowDown') move(i + 1, j)
    else if (e.key === 'ArrowLeft' && el.selectionStart === 0 && el.selectionEnd === 0) move(i, j - 1)
    else if (e.key === 'ArrowRight' && el.selectionStart === el.value.length) move(i, j + 1)
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (j + 1 < cols) move(i, j + 1)
      else if (i + 1 < rows) move(i + 1, 0)
      else onEnter?.()
    }
  }

  const onPaste = (e: ClipboardEvent<HTMLInputElement>, i: number, j: number) => {
    const text = e.clipboardData.getData('text')
    const grid = text
      .replace(/[[\]()（）]/g, ' ')
      .split(/[;；\n]+/)
      .map((r) => r.split(/[,，\s]+/).filter(Boolean))
      .filter((r) => r.length > 0)
    if (grid.length <= 1 && (grid[0]?.length ?? 0) <= 1) return
    e.preventDefault()
    onChange(value.map((r, a) => r.map((c, b) => grid[a - i]?.[b - j] ?? c)))
  }

  return (
    <div
      role="group"
      aria-label={label}
      // 左右两条圆弧当括号
      className={`relative inline-grid gap-1.5 rounded-xl px-3.5 py-2 before:absolute before:inset-y-0.5 before:left-0 before:w-2.5 before:rounded-l-[14px] before:border-l-[1.5px] before:border-foreground/50 after:absolute after:inset-y-0.5 after:right-0 after:w-2.5 after:rounded-r-[14px] after:border-r-[1.5px] after:border-foreground/50 ${invalid ? 'bg-destructive/10' : ''}`}
      style={{ gridTemplateColumns: `repeat(${cols}, 3.5rem)` }}
    >
      {value.map((r, i) =>
        r.map((c, j) => (
          <Input
            key={`${i}-${j}`}
            ref={(el) => {
              refs.current[i * cols + j] = el
            }}
            aria-label={`第 ${i + 1} 行第 ${j + 1} 列`}
            aria-invalid={invalid || undefined}
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            value={c}
            maxLength={24}
            onChange={(e) => set(i, j, e.target.value)}
            onKeyDown={(e) => onKey(e, i, j)}
            onPaste={(e) => onPaste(e, i, j)}
            className="w-14 px-1 text-center font-mono tabular-nums"
          />
        )),
      )}
    </div>
  )
}
