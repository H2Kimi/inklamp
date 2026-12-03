import { ArrowDown, ArrowUp, Xmark } from '@gravity-ui/icons'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../ui/button'
import { Dialog, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Input } from '../ui/input'

function Thumbnail({ file }: { file: File }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const image = ref.current!
    const url = URL.createObjectURL(file)
    image.src = url
    return () => {
      image.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [file])
  return <img ref={ref} alt="" className="size-12 rounded-lg bg-muted object-cover" />
}

/**
 * 好几张照片可以按页合成一份资料，也可以分开上传。
 */
export default function PhotoOrder({
  files, defaultName, onClose, onUpload,
}: {
  files: File[]
  defaultName: string
  onClose: () => void
  onUpload: (files: File[], name?: string) => void
}) {
  const [order, setOrder] = useState(() => files.map((_, i) => i))
  const [name, setName] = useState(defaultName)
  const move = (i: number, direction: number) => {
    const next = [...order]
    const at = i + direction
    next[i] = order[at]
    next[at] = order[i]
    setOrder(next)
  }
  return (
    <Dialog isOpen onOpenChange={(open) => !open && onClose()} showCloseButton={false} className="max-h-[calc(100dvh-2rem)] sm:max-w-[480px] [&>[role=dialog]]:min-h-0 [&>[role=dialog]]:grid-rows-[auto_minmax(0,1fr)_auto]">
      <DialogClose variant="ghost" size="icon-sm" className="absolute top-4 right-4" aria-label="关闭"><Xmark /></DialogClose>
      <DialogHeader className="pr-8"><DialogTitle>这 {files.length} 张照片要合成一份资料吗？</DialogTitle></DialogHeader>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        <p className="text-sm text-muted-foreground">是的话合成一份，按下面的顺序当作第 1、2… 页。顺序不对可以用箭头调。</p>
        <label className="flex flex-col gap-1.5 text-sm">
          叫什么
          <Input
            value={name}
            maxLength={180}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </label>
        <ol className="max-h-[45vh] divide-y divide-border overflow-y-auto">
          {order.map((index, i) => (
            <li key={index} className="flex items-center gap-2 py-2">
              <span className="w-12 flex-none text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">第 {i + 1} 页</span>
              <Thumbnail file={files[index]} />
              <span className="min-w-0 flex-1 truncate text-sm" title={files[index].name}>{files[index].name}</span>
              <Button size="icon-sm" variant="ghost" aria-label={`第 ${i + 1} 页上移`} isDisabled={i === 0} onPress={() => move(i, -1)}>
                <ArrowUp className="size-4" />
              </Button>
              <Button size="icon-sm" variant="ghost" aria-label={`第 ${i + 1} 页下移`} isDisabled={i === order.length - 1} onPress={() => move(i, 1)}>
                <ArrowDown className="size-4" />
              </Button>
            </li>
          ))}
        </ol>
        {files.length > 30 && <p className="text-sm text-destructive">一份最多 30 张，多的分开放</p>}
      </div>
      <DialogFooter>
        <Button variant="secondary" onPress={() => onUpload(order.map((i) => files[i]))}>不是，分开放</Button>
        <Button isDisabled={!name.trim() || files.length > 30} onPress={() => onUpload(order.map((i) => files[i]), name.trim())}>是，合成一份</Button>
      </DialogFooter>
    </Dialog>
  )
}
