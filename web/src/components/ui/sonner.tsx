import { Check, CircleExclamation, CircleInfo, TriangleExclamation, Xmark } from '@gravity-ui/icons'
import type { CSSProperties } from 'react'
import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { Spinner } from './spinner'

export function Toaster({ position = 'bottom-right' }: Pick<ToasterProps, 'position'>) {
  return (
    <Sonner
      position={position}
      containerAriaLabel="消息提示"
      theme="system"
      icons={{
        success: <Check />, info: <CircleInfo />, warning: <TriangleExclamation />,
        error: <CircleExclamation className="text-destructive" />, loading: <Spinner />, close: <Xmark />,
      }}
      style={{
        '--normal-bg': 'var(--popover)', '--normal-text': 'var(--popover-foreground)',
        '--normal-border': 'var(--border)', '--border-radius': 'var(--radius)',
      } as CSSProperties}
    />
  )
}
