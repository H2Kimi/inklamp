import { CircleDashed } from '@gravity-ui/icons'
import { cn } from 'cn'
import type { ComponentProps } from 'react'

export function Spinner({ className, ...props }: ComponentProps<typeof CircleDashed>) {
  return <CircleDashed data-slot="spinner" role="status" aria-label="加载中" className={cn('size-4 animate-spin motion-reduce:animate-none', className)} {...props} />
}
