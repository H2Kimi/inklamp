/**
 * 页面的三种状态：加载中、出错、空。
 */
import type { ReactNode } from 'react'
import { errorMessage, isOffline } from '../../api/client'
import { Button } from './button'
import { Empty as EmptyRoot, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from './empty'
import { Spinner } from './spinner'
import { cn } from '../../lib/utils'

/** 默认上下留 py-16；调用方传了自己的 py-* / pt-* / pb-* 就用调用方的 */
const pad = (className: string) => (/(^|\s)p[ytb]-/.test(className) ? className : cn('py-16', className))

export function Loading({ className = '' }: { className?: string }) {
  return (
    <div className={cn('flex justify-center', pad(className))} role="status" aria-label="加载中">
      <Spinner aria-hidden className="size-5 text-muted-foreground" />
    </div>
  )
}

export function ErrorState({ error, onRetry, className = '' }: { error: unknown; onRetry?: () => void; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center gap-3 text-center', pad(className))} role="alert">
      {/* 服务关了（便携版关掉了黑窗口）不算出错，不用红字 */}
      <p className={isOffline(error) ? '' : 'text-destructive'}>{errorMessage(error)}</p>
      {onRetry && (
        <Button size="sm" variant="secondary" onPress={onRetry}>
          重试
        </Button>
      )}
    </div>
  )
}

export function Empty({ title, children, action, className = '' }: { title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <EmptyRoot className={cn('gap-3 px-0', pad(className))}>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {children && <EmptyDescription>{children}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </EmptyRoot>
  )
}
