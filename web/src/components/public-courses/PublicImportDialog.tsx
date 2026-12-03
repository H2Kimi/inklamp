/**
 * 导入一门公共课：先看章节，再填课程名、考试日期（可以还不知道）和基础，导入后进课堂页（课程表）。
 */
import { Xmark } from '@gravity-ui/icons'
import { useState } from 'react'
import { useAction } from '../../api/hooks'
import { reloadCourses } from '../../api/store'
import { type PublicCourseInfo, importPublicCourse, statsText } from './api'
import type { CourseFormErrors, CourseFormValue } from '../course/CourseInfoCard'
import { CourseInfoForm } from '../ui/CourseInfoForm'
import { Button } from '../ui/button'
import { Dialog, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Spinner } from '../ui/spinner'
import { link, navigate } from '../../lib/router'

export function PublicImportDialog({ course, onClose }: { course: PublicCourseInfo; onClose: () => void }) {
  const [form, setForm] = useState<CourseFormValue>({ name: course.name, date: null, unknown: true, base: 'zero' })
  const [errors, setErrors] = useState<CourseFormErrors>({})
  const act = useAction(
    () =>
      importPublicCourse(course.id, {
        name: form.name.trim(),
        base: form.base,
        ...(!form.unknown && form.date ? { examAt: form.date.toString() } : {}),
      }),
    {
      onSuccess: (r) => {
        void reloadCourses()
        onClose()
        navigate(link.lesson(r.course.id))
      },
    },
  )
  const submit = () => {
    if (!form.name.trim()) return setErrors({ name: '填一下课程名' })
    if (!form.unknown && !form.date) return setErrors({ date: '选一个日期，或者勾「还不知道」' })
    void act.run()
  }
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => !open && !act.pending && onClose()}
      showCloseButton={false}
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[560px]"
    >
      <DialogClose aria-label="关闭" variant="ghost" size="icon-sm" className="absolute top-4 right-4">
        <Xmark />
      </DialogClose>
      <DialogHeader className="gap-1 pr-8">
        <DialogTitle className="text-lg">{course.name}</DialogTitle>
        <p className="text-sm text-muted-foreground tabular-nums">{statsText(course)}</p>
      </DialogHeader>
      <div className="flex flex-col gap-5">
        <ol className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm max-[520px]:grid-cols-1" aria-label="章节">
          {course.chapterTitles.map((t, i) => (
            <li key={i} className="flex min-w-0 gap-2">
              <span className="w-4 flex-none text-right text-muted-foreground tabular-nums">{i + 1}</span>
              <span className="min-w-0 truncate" title={t}>
                {t}
              </span>
            </li>
          ))}
        </ol>
        <CourseInfoForm
          value={form}
          errors={errors}
          onChange={(patch) => {
            setForm((f) => ({ ...f, ...patch }))
            setErrors({})
          }}
        />
        <p className="text-[13px] text-muted-foreground">{course.note}</p>
      </div>
      <DialogFooter>
        <Button variant="ghost" isDisabled={act.pending} onPress={onClose}>
          取消
        </Button>
        <Button isPending={act.pending} onPress={submit}>
          {act.pending && <Spinner data-icon="inline-start" />}
          导入
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
