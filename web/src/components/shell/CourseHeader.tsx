/**
 * 课程页头：课程名、考试日期、倒计时、基础，右边四个标签（课堂 / 练习 / 考点 / 冲刺）和「⋯」。
 * - 课程名、考试日期、基础都能点：弹「改课程信息」（M2-B 2-9）
 * - 「⋯」里是资料、课程包、自测单、一页纸、考后回忆、改课程信息、删除这门课（删除要再确认一次）
 * - 在资料 / 课程包 / 自测单 / 一页纸 / 考后回忆页时，「⋯」按钮上写着当前页的名字
 * - 转了补考的课日期写「补考 · 1月6日」（日期没定写「补考日期还不知道」，点了去考后回忆页改）（M2-H）
 */
import { ChevronDown, Ellipsis } from '@gravity-ui/icons'
import { type CalendarDate, parseDate } from '@internationalized/date'
import { useState } from 'react'
import { updateCourse } from '../../api'
import { useAction } from '../../api/hooks'
import { DeleteCourse } from '../course/DeleteCourse'
import { reloadCourses } from '../../api/store'
import type { Base, Course } from '../../api/types'
import type { CourseFormErrors, CourseFormValue } from '../course/CourseInfoCard'
import { CourseInfoForm } from '../ui/CourseInfoForm'
import { PublicChip } from '../public-courses/PublicMark'
import { SampleChip } from '../sample/SampleMark'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { DropdownMenu, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { Spinner } from '../ui/spinner'
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs'
import { examCountdown, formatDay } from '../../lib/date'
import { type CourseTab, link, navigate } from '../../lib/router'

const TABS: [CourseTab, string][] = [
  ['lesson', '课堂'],
  ['learn', '练习'],
  ['points', '考点'],
  ['mock', '冲刺'],
]
/** 收进「⋯」的页面 */
const MORE: [CourseTab, string][] = [
  ['sources', '资料'],
  ['pack', '课程包'],
  ['sheet', '自测单'],
  ['onepage', '一页纸'],
  ['afterexam', '考后回忆'],
]

const BASE: Record<Base, string> = { zero: '0 基础', some: '学过一点', reviewed: '复习过' }

/** 页头上可以点的一小块（课程名、日期、基础）：看着像文字，悬停有底色 */
const editable = 'rounded-lg outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50'

function formOf(course: Course): CourseFormValue {
  let date: CalendarDate | null = null
  if (course.examAt) {
    try {
      date = parseDate(course.examAt.slice(0, 10))
    } catch {
      date = null
    }
  }
  return { name: course.name, date, unknown: !course.examAt, base: course.base }
}

/** 「改课程信息」：课程名、考试日期（可以还不知道）、基础 */
function EditCourse({ course, onClose, onDelete }: { course: Course; onClose: () => void; onDelete: () => void }) {
  const [form, setForm] = useState(() => formOf(course))
  const [errors, setErrors] = useState<CourseFormErrors>({})
  const save = useAction(
    () => {
      const before = formOf(course)
      const examAt = form.unknown || !form.date ? null : form.date.toString()
      const patch: Parameters<typeof updateCourse>[1] = {}
      if (form.name.trim() !== course.name) patch.name = form.name.trim()
      if (examAt !== (before.unknown || !before.date ? null : before.date.toString())) patch.examAt = examAt
      if (form.base !== course.base) patch.base = form.base
      return Object.keys(patch).length ? updateCourse(course.id, patch) : Promise.resolve(course)
    },
    {
      onSuccess: () => {
        void reloadCourses()
        onClose()
      },
    },
  )
  const submit = () => {
    if (!form.name.trim()) return setErrors({ name: '填一下课程名' })
    if (!form.unknown && !form.date) return setErrors({ date: '选一个日期，或者勾「还不知道」' })
    void save.run()
  }
  return (
    <Dialog isOpen onOpenChange={(open) => !open && !save.pending && onClose()} className="sm:max-w-[560px]">
      <DialogHeader>
        <DialogTitle>改课程信息</DialogTitle>
      </DialogHeader>
      <CourseInfoForm
        value={form}
        errors={errors}
        onChange={(patch) => {
          setForm((f) => ({ ...f, ...patch }))
          setErrors({})
        }}
      />
      <DialogFooter>
        <Button variant="ghost" className="mr-auto text-muted-foreground" isDisabled={save.pending} onPress={onDelete}>
          删除这门课
        </Button>
        <Button variant="outline" isDisabled={save.pending} onPress={onClose}>
          取消
        </Button>
        <Button isDisabled={save.pending} onPress={submit}>
          {save.pending && <Spinner data-icon="inline-start" />}
          保存
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

export default function CourseHeader({ course, tab }: { course: Course; tab: CourseTab }) {
  const makeup = course.makeup
  const countdown = makeup && !makeup.known ? null : examCountdown(course.examAt)
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null)
  const moreHere = MORE.find(([t]) => t === tab)
  const edit = () => setDialog('edit')
  return (
    <div className="no-print mb-5 flex items-center gap-2">
      <button type="button" className={`-ml-1.5 min-w-0 px-1.5 text-left ${editable}`} title="改课程名、考试日期、基础" onClick={edit}>
        <h1 className="truncate text-[26px] font-semibold tracking-[-0.015em]">{course.name}</h1>
      </button>
      <SampleChip course={course} className="mt-1" />
      <PublicChip course={course} className="mt-1" />
      <button
        type="button"
        className={`mt-1 flex-none ${editable}`}
        aria-label={makeup ? '改补考日期' : '改考试日期'}
        onClick={makeup ? () => navigate(link.course(course.id, 'afterexam')) : edit}
      >
        <Badge variant="secondary" className="pointer-events-none">
          {makeup
            ? makeup.known && course.examAt
              ? `补考 · ${formatDay(course.examAt)}`
              : '补考日期还不知道'
            : course.examAt
              ? `${formatDay(course.examAt)}考试`
              : '考试日期还不知道'}
          <ChevronDown data-icon="inline-end" className="text-muted-foreground" />
        </Badge>
      </button>
      {countdown && (
        <Badge variant="outline" className="mt-1 hidden flex-none xl:inline-flex">
          {countdown}
        </Badge>
      )}
      <button type="button" className={`mt-1 hidden flex-none xl:block ${editable}`} aria-label="改基础" onClick={edit}>
        <Badge variant="secondary" className="pointer-events-none">
          基础：{BASE[course.base] ?? course.base}
          <ChevronDown data-icon="inline-end" className="text-muted-foreground" />
        </Badge>
      </button>
      {course.passOnly && (
        <Badge variant="secondary" className="mt-1 hidden flex-none xl:inline-flex">
          只求及格
        </Badge>
      )}
      <Tabs selectedKey={tab} onSelectionChange={(k) => navigate(link.course(course.id, k as CourseTab))} className="ml-auto w-fit flex-none">
        <TabsList aria-label="课程页面">
          {TABS.map(([t, label]) => (
            <TabsTrigger key={t} id={t} className="px-3">
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <DropdownMenuTrigger>
        <Button
          variant={moreHere ? 'secondary' : 'ghost'}
          size={moreHere ? 'default' : 'icon'}
          aria-label="更多：资料、课程包、自测单、一页纸、考后回忆、改课程信息、删除"
          className="flex-none"
        >
          {moreHere && <span>{moreHere[1]}</span>}
          <Ellipsis data-icon={moreHere ? 'inline-end' : undefined} />
        </Button>
        <DropdownMenu
          aria-label="更多"
          placement="bottom end"
          className="min-w-[180px]"
          onAction={(key) => {
            const k = String(key)
            if (k === 'edit') edit()
            else if (k === 'delete') setDialog('delete')
            else navigate(link.course(course.id, k as CourseTab))
          }}
        >
          <DropdownMenuGroup>
            {MORE.map(([t, label]) => (
              <DropdownMenuItem key={t} id={t}>
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem id="edit">改课程信息</DropdownMenuItem>
            <DropdownMenuItem id="delete">删除这门课</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenu>
      </DropdownMenuTrigger>
      {dialog === 'edit' && <EditCourse course={course} onClose={() => setDialog(null)} onDelete={() => setDialog('delete')} />}
      {dialog === 'delete' && <DeleteCourse course={course} onClose={() => setDialog(null)} />}
    </div>
  )
}
