import { FileArrowDown } from '@gravity-ui/icons'
import { SidebarMenuButton } from '../ui/sidebar'
import { lazy, Suspense, useState } from 'react'

const OfflineDialog = lazy(() => import('./OfflineDialog'))

export default function OfflineEntry({ rail }: { rail: boolean }) {
  const [open, setOpen] = useState(false)
  return <>
    <SidebarMenuButton tooltip="离线练习包" aria-label={rail ? '离线练习包' : undefined} aria-haspopup="dialog" onPress={() => setOpen(true)}>
      <FileArrowDown />
      <span>离线练习包</span>
    </SidebarMenuButton>
    {open && <Suspense fallback={null}><OfflineDialog onClose={() => setOpen(false)} /></Suspense>}
  </>
}
