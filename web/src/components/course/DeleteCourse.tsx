import { deleteCourse, type Course } from '../../api'
import { useAction } from '../../api/hooks'
import { reloadCourses } from '../../api/store'
import { link, navigate } from '../../lib/router'
import { AlertDialog, AlertDialogCancel, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Spinner } from '../ui/spinner'

/** 删除课程的确认框（课程页头「⋯」和首页「删掉示例课」共用） */
export function DeleteCourse({ course, onClose }: { course: Course; onClose: () => void }) {
  const drop = useAction(() => deleteCourse(course.id), {
    onSuccess: () => {
      navigate(link.home())
      void reloadCourses()
      onClose()
    },
  })
  return (
    <AlertDialog isKeyboardDismissDisabled isOpen onOpenChange={(open) => !open && !drop.pending && onClose()} className="sm:max-w-[440px]">
      <AlertDialogHeader>
        <AlertDialogTitle className="break-all">删除「{course.name}」？</AlertDialogTitle>
        <AlertDialogDescription>这门课的资料、考点、做题和上课记录都会删掉，删了找不回来。</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel isDisabled={drop.pending}>取消</AlertDialogCancel>
        <Button isDisabled={drop.pending} onPress={() => void drop.run()}>
          {drop.pending && <Spinner data-icon="inline-start" />}
          删除这门课
        </Button>
      </AlertDialogFooter>
    </AlertDialog>
  )
}
