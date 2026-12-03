/**
 * 一页纸（M2-G，课程「⋯」→ 一页纸，#/c/<id>/onepage）：整门课压成一张 A4（可选正反两面）—— 公式、定义、方法、易错点，必考在前。
 * 考试形式从卷头读；读不到时顶上问一次「开卷还是闭卷」。开卷时多一块「开卷索引」（课件、教材里的页码）。
 * 内容由 AI 写一次、存下复用；考点变了自动重写。放不下时按重要程度删，纸上方说删了几条。
 */
import { Printer } from '@gravity-ui/icons'
import { useState } from 'react'
import { type Course, type ExamForm, type OnePagePayload, generateOnePage, getOnePage, setExamForm } from '../api'
import { useAction } from '../api/hooks'
import OnePagePaper from '../components/sheets/OnePagePaper'
import { SheetStates, StaleNote } from '../components/sheets/SheetStates'
import { PrintOption } from '../components/sheets/paper'
import { FORM_LABEL } from '../components/sheets/text'
import { useSheet } from '../components/sheets/useSheet'
import { Button } from '../components/ui/button'
import { ErrorState, Loading } from '../components/ui/states'
import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'

const FORMS: ExamForm[] = ['closed', 'half', 'open']

export default function OnePage({ course }: { course: Course }) {
  const [doubleSided, setDoubleSided] = useState(false)
  const s = useSheet<OnePagePayload>(course.id, getOnePage, generateOnePage)
  const pickForm = useAction((f: ExamForm) => setExamForm(course.id, f), {
    // 开卷时多一块索引：重取一次
    onSuccess: () => void s.reload(),
  })

  if (s.error && !s.data) return <ErrorState error={s.error} onRetry={() => void s.reload()} />
  if (!s.data) return <Loading />
  const d = s.data
  const sections = d.onepage?.sections ?? []
  const has = sections.length > 0
  const states = (
    <SheetStates courseId={course.id} data={d} content={has} writing={s.writing} genError={s.genError} retry={() => void s.retry()} what="一页纸" seconds={50} />
  )

  const formPicker = (
    <div className="flex items-center gap-2.5">
      <span className={`text-sm ${d.form.value ? 'text-muted-foreground' : 'font-medium'}`}>{d.form.value ? '考试' : '考试是开卷还是闭卷？'}</span>
      <ToggleGroup
        aria-label="考试形式"
        size="sm"
        variant="outline"
        spacing={0}
        selectionMode="single"
        disallowEmptySelection
        isDisabled={pickForm.pending}
        selectedKeys={d.form.value ? [d.form.value] : []}
        onSelectionChange={(k) => {
          const v = [...k][0]
          if (v && v !== d.form.value) void pickForm.run(String(v) as ExamForm)
        }}
      >
        {FORMS.map((f) => (
          <ToggleGroupItem key={f} id={f}>
            {FORM_LABEL[f]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )

  return (
    <div className="flex flex-col">
      <div className="no-print mx-auto mb-4 flex w-full max-w-[794px] items-center gap-5">
        <div className="mr-auto">{d.ready && formPicker}</div>
        {has && (
          <>
            <PrintOption isSelected={doubleSided} onChange={setDoubleSided}>正反两面</PrintOption>
            <Button onPress={() => window.print()}>
              <Printer className="size-4" />
              打印
            </Button>
          </>
        )}
      </div>
      {has && d.status === 'stale' && (
        <StaleNote writing={s.writing} needKey={d.needKey} failed={!!s.genError} onRetry={() => void s.retry()} />
      )}
      {has ? (
        <OnePagePaper course={course} sections={sections} index={d.index} form={d.form.value} doubleSided={doubleSided} onDoubleSided={() => setDoubleSided(true)} />
      ) : (
        states
      )}
    </div>
  )
}
