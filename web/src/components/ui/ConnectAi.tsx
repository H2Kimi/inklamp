/**
 * 各页统一的「先接上 AI」：去设置页接 AI，接好会自动回到现在这一页。
 */
import type { ComponentProps } from 'react'
import { Button } from './button'
import { connectAiHref, navigate } from '../../lib/router'

export const CONNECT_AI = '先接上 AI'

type ButtonProps = ComponentProps<typeof Button>

export function ConnectAiButton({
  vision = false,
  size = 'sm',
  variant = 'default',
  className,
  children,
}: {
  vision?: boolean
  size?: ButtonProps['size']
  variant?: ButtonProps['variant']
  className?: string
  children?: string
}) {
  return (
    <Button size={size} variant={variant} className={className} onPress={() => navigate(connectAiHref({ vision }))}>
      {children ?? (vision ? '换个能看图的模型' : CONNECT_AI)}
    </Button>
  )
}
