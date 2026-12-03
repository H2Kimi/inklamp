import { cn } from "cn"
import {
  composeRenderProps,
  Cell as CellPrimitive,
  Column as ColumnPrimitive,
  Row as RowPrimitive,
  TableBody as TableBodyPrimitive,
  TableFooter as TableFooterPrimitive,
  TableHeader as TableHeaderPrimitive,
  Table as TablePrimitive,
  type CellProps,
  type ColumnProps,
  type RowProps,
  type TableBodyProps,
  type TableFooterProps,
  type TableHeaderProps,
  type TableProps,
} from "react-aria-components"

import { Checkbox } from "./checkbox"

/** 放在列头时全选，放在数据格时只选当前行。 */
function TableSelectionCheckbox({ label }: { label: string }) {
  return <Checkbox slot="selection" aria-label={label} />
}

function Table({ className, ...props }: TableProps) {
  return (
    <div
      data-slot="table-container"
      className="relative w-full overflow-x-auto"
    >
      <TablePrimitive
        data-slot="table"
        className={composeRenderProps(className, value => cn("w-full caption-bottom text-sm", value))}
        {...props}
      />
    </div>
  )
}

function TableHeader<T>({ className, ...props }: TableHeaderProps<T>) {
  return (
    <TableHeaderPrimitive
      data-slot="table-header"
      className={composeRenderProps(className, value => cn("[&_tr]:border-b", value))}
      {...props}
    />
  )
}

function TableBody<T>({ className, ...props }: TableBodyProps<T>) {
  return (
    <TableBodyPrimitive
      data-slot="table-body"
      className={composeRenderProps(className, value => cn(
        "data-empty:h-24 data-empty:text-center [&_tr:last-child]:border-0",
        value
      ))}
      {...props}
    />
  )
}

function TableFooter<T>({ className, ...props }: TableFooterProps<T>) {
  return (
    <TableFooterPrimitive
      data-slot="table-footer"
      className={cn("border-t bg-muted/50 font-medium [&>tr]:last:border-b-0", className)}
      {...props}
    />
  )
}

function TableRow<T>({ className, ...props }: RowProps<T>) {
  return (
    <RowPrimitive
      data-slot="table-row"
      className={composeRenderProps(className, value => cn(
        "data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-ring border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted data-selected:bg-muted",
        value
      ))}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: ColumnProps) {
  return (
    <ColumnPrimitive
      data-slot="table-head"
      className={composeRenderProps(className, value => cn(
        "data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-ring h-10 px-2 text-left align-middle font-medium whitespace-nowrap text-foreground [&:has([data-slot=checkbox])]:pr-0 [&:has([role=checkbox])]:pr-0",
        value
      ))}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: CellProps) {
  return (
    <CellPrimitive
      data-slot="table-cell"
      className={composeRenderProps(className, value => cn(
        "data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-ring p-2 align-middle whitespace-nowrap [&:has([data-slot=checkbox])]:pr-0 [&:has([role=checkbox])]:pr-0",
        value
      ))}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableSelectionCheckbox,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
}
