import { auditReplyFlags, downloadReplyFlags } from '../../api/flags'
import { notify } from '../../lib/notify'
import { useAction } from '../../api/hooks'
import { Button } from '../ui/button'
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'

export function FlagExport() {
  const download = useAction(downloadReplyFlags)
  const audit = useAction(auditReplyFlags, {
    onSuccess: ({ checked, failed }) => {
      const message = checked ? `核对了 ${checked} 条讲解` : '没有待核对的讲解'
      notify(failed ? `${message}，还有 ${failed} 条可稍后再试` : message)
    },
  })
  return (
    <div className="flex flex-wrap items-center gap-x-3">
      <DropdownMenuTrigger>
        <Button size="xs" variant="ghost" className="mt-2 -ml-2 font-normal text-muted-foreground" isPending={download.pending}>
          导出讲解问题
        </Button>
        <DropdownMenu aria-label="导出讲解问题" onAction={key => void download.run(key === 'md' ? 'md' : 'json')}>
          <DropdownMenuItem id="md">给人阅读</DropdownMenuItem>
          <DropdownMenuItem id="json">供程序核对</DropdownMenuItem>
        </DropdownMenu>
      </DropdownMenuTrigger>
      <Button size="xs" variant="ghost" className="mt-2 font-normal text-muted-foreground" isPending={audit.pending} onPress={() => void audit.run()}>
        {audit.pending ? '正在核对…' : '核对标记的讲解'}
      </Button>
    </div>
  )
}
