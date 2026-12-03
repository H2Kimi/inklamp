/**
 * Markdown 表格的显示：资料预览的表格块、核对界面识别文字里的表格共用。单元格经 Rich（公式照常渲染）。
 */
import { Fragment } from 'react'
import { splitTables } from '../../lib/md-table'
import { Rich } from '../../lib/rich'

export function MdTable({ rows }: { rows: string[][] }) {
  if (rows.length === 0) return null
  return (
    <div className="my-2 overflow-x-auto overflow-y-hidden whitespace-normal">
      <table className="border-collapse text-[13px] leading-normal">
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className="border border-border px-2 py-1 align-top">
                  <Rich>{c}</Rich>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** 一段识别文字：表格排成表格，其余照常（容器自己负责 whitespace-pre-wrap） */
export function TextWithTables({ text }: { text: string }) {
  return (
    <>
      {splitTables(text).map((p, i) => (
        <Fragment key={i}>{p.t === 'table' ? <MdTable rows={p.rows} /> : <Rich>{p.text}</Rich>}</Fragment>
      ))}
    </>
  )
}
