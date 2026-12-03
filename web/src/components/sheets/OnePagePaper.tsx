/**
 * 一页纸：A4 两栏（正反两面时四栏、两张纸），必考在前。每条先量高度：
 * - 字号从大往小试（FONT_LEVELS），用放得下全部内容的最大字号，内容少时字大、纸不空一半；
 * - 最小字号还放不下，按删减名次（后端给的 rank）从后往前删，纸上方（不打印）提示「内容太多，已按重要程度删掉了 x 条」。
 * 开卷时最后是「开卷索引」（不删）。纸上的尺寸都用 em，跟着基准字号一起缩放。
 */
import { type ReactNode, useMemo, useState } from 'react'
import type { BookIndexEntry, Course, ExamForm, OnePageSection } from '../../api'
import { examWhen } from '../afterexam/rate'
import { Button } from '../ui/button'
import { Rich } from '../../lib/rich'
import { type Block, type OnePageUnit, PX_PER_MM, droppedHint, fitOnePage } from './layout'
import { Column, Page, Stage } from './paper'
import { FORM_LABEL, KIND_LABEL } from './text'
import { useMeasure } from './useMeasure'

const PAD = { t: 10, r: 11, b: 10, l: 11 }
const GAP = 6
const COL = (210 - PAD.l - PAD.r - GAP) / 2
/** 正面标题、背面小标题占的高度（mm）；栏高按矮的那一面算 */
const HEAD_FRONT = 9
const HEAD_BACK = 6
const COL_H = 297 - PAD.t - PAD.b - Math.max(HEAD_FRONT, HEAD_BACK)
/** 基准字号（px）从大到小试；最小一档约 7pt，再小打出来看不清 */
const FONT_LEVELS = [13, 12.2, 11.5, 10.9, 10.3, 9.8, 9.4]

function SectionHead({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 pt-[0.7em] pb-[0.2em] font-sans text-[0.78em] font-semibold tracking-[0.14em] text-[#555]">
      <span>{label}</span>
      <span className="h-px flex-1 bg-[#bbb]" />
    </div>
  )
}

function PointHead({ name }: { name: string }) {
  return <div className="pt-[0.5em] pb-[0.1em] font-sans text-[1em] leading-[1.35] font-semibold">{name}</div>
}

function Item({ kind, text }: { kind: keyof typeof KIND_LABEL; text: string }) {
  return (
    <div className="pb-[0.25em] leading-[1.5]">
      <span className="mr-[0.35em] font-sans text-[0.7em] tracking-[0.06em] text-muted-foreground">{KIND_LABEL[kind]}</span>
      <Rich>{text}</Rich>
    </div>
  )
}

function IndexRow({ e }: { e: BookIndexEntry }) {
  return (
    <div className="flex gap-2 pb-[0.2em] text-[0.95em] leading-[1.45]">
      <span className="min-w-0 flex-1">{e.name}</span>
      <span className="flex-none text-right font-sans text-[0.86em] text-[#444] tabular-nums">
        {e.refs.map((r) => `${r.name} ${r.pages.join('、')} 页`).join('；')}
      </span>
    </div>
  )
}

export default function OnePagePaper({
  course,
  sections,
  index,
  form,
  doubleSided,
  onDoubleSided,
}: {
  course: Course
  sections: OnePageSection[]
  index: BookIndexEntry[] | null
  form: ExamForm | null
  doubleSided: boolean
  onDoubleSided: () => void
}) {
  // 页眉的考试日期：转了补考写「补考 · 日期」，日期还不知道只写「补考」
  const when = examWhen(course, course.examAt).short
  // 要量的块：分层标题、考点名、每一条、索引的每一行（第一行带「开卷索引」标题）
  const { items, nodeOf, units, sectionOf, pointOf } = useMemo(() => {
    const items: { key: string; node: ReactNode }[] = []
    const units: Omit<OnePageUnit, 'h'>[] = []
    const sectionOf = new Map<string, string>()
    const pointOf = new Map<string, string>()
    for (const s of sections) {
      items.push({ key: `s:${s.tier}`, node: <SectionHead label={s.label} /> })
      for (const p of s.points) {
        items.push({ key: `p:${p.pointId}`, node: <PointHead name={p.name} /> })
        for (const it of p.items) {
          items.push({ key: it.id, node: <Item kind={it.kind} text={it.text} /> })
          units.push({ key: it.id, rank: it.rank, pointId: p.pointId, section: s.tier })
          sectionOf.set(it.id, s.tier)
          pointOf.set(it.id, p.pointId)
        }
      }
    }
    ;(index ?? []).forEach((e, i) =>
      items.push({
        key: `ix:${i}`,
        node:
          i === 0 ? (
            <>
              <SectionHead label="开卷索引" />
              <IndexRow e={e} />
            </>
          ) : (
            <IndexRow e={e} />
          ),
      }),
    )
    return { items, nodeOf: new Map(items.map((x) => [x.key, x.node])), units, sectionOf, pointOf }
  }, [sections, index])

  // 字号从大往小试：内容、正反面变了从最大一档重来
  const [level, setLevel] = useState(0)
  const [levelFor, setLevelFor] = useState<unknown[]>([items, doubleSided])
  if (levelFor[0] !== items || levelFor[1] !== doubleSided) {
    setLevelFor([items, doubleSided])
    setLevel(0)
  }
  const fontPx = FONT_LEVELS[level]
  const { heights, node: measure } = useMeasure(items, COL, fontPx)
  const perSide = 2
  const fit = useMemo(() => {
    if (!heights) return null
    const h = (k: string) => heights.get(k) ?? 0
    const fixed: Block[] = (index ?? []).map((_, i) => ({ key: `ix:${i}`, h: h(`ix:${i}`) }))
    return fitOnePage(
      units.map((u) => ({ ...u, h: h(u.key) })),
      { cols: perSide * (doubleSided ? 2 : 1), H: COL_H * PX_PER_MM, pointH: (pid) => h(`p:${pid}`), sectionH: (t) => h(`s:${t}`), fixed },
    )
  }, [heights, units, index, doubleSided])
  // 这一档放不下就换小一档（最小一档才真的删）。在渲染时直接换档：换档后要重新量，量好之前不画纸
  const shrink = !!fit && fit.dropped.length > 0 && level < FONT_LEVELS.length - 1
  if (shrink) setLevel(level + 1)

  const hint = fit && !shrink ? droppedHint(fit.dropped.length) : null

  // 按排版顺序画：分层、考点变了就先画标题（和 fitOnePage 算高度时一样）
  const sides = useMemo(() => {
    if (!fit || shrink) return null
    let lastPoint = ''
    let lastSection = ''
    const cols = fit.columns.map((col) =>
      col.map((k) => {
        if (k.startsWith('ix:')) return <div key={k} className="flow-root">{nodeOf.get(k)}</div>
        const sec = sectionOf.get(k)!
        const pid = pointOf.get(k)!
        const head = (
          <>
            {sec !== lastSection && <div className="flow-root">{nodeOf.get(`s:${sec}`)}</div>}
            {pid !== lastPoint && <div className="flow-root">{nodeOf.get(`p:${pid}`)}</div>}
          </>
        )
        lastSection = sec
        lastPoint = pid
        return (
          <div key={k}>
            {head}
            <div className="flow-root">{nodeOf.get(k)}</div>
          </div>
        )
      }),
    )
    const n = doubleSided ? 2 : 1
    return Array.from({ length: n }, (_, i) => Array.from({ length: perSide }, (_, j) => cols[i * perSide + j] ?? []))
  }, [fit, shrink, nodeOf, sectionOf, pointOf, doubleSided])

  const meta = [form ? FORM_LABEL[form] : null, when].filter(Boolean).join(' · ')

  return (
    <div className="flex flex-col gap-3">
      {hint && (
        <div className="no-print flex items-center justify-center gap-3 text-sm text-muted-foreground">
          <span>{hint}</span>
          {!doubleSided && (
            <Button size="sm" variant="secondary" onPress={onDoubleSided}>
              改成正反两面
            </Button>
          )}
        </div>
      )}
      <Stage>
        {measure}
        {!sides ? (
          <div className="h-[297mm] w-[210mm] rounded-sm bg-white/60" aria-hidden />
        ) : (
          sides.map((cols, i) => (
            <Page key={i} pad={PAD}>
              <header
                className={`flex items-end border-b border-[#111] font-sans ${i === 0 ? 'pb-[1.5mm]' : 'pb-[1mm]'}`}
                style={{ height: `${(i === 0 ? HEAD_FRONT : HEAD_BACK) - 2}mm`, marginBottom: '2mm' }}
              >
                {i === 0 ? (
                  <>
                    <h1 className="text-[14px] leading-none font-semibold tracking-[0.02em]">{course.name}　一页纸</h1>
                    {meta && <span className="ml-auto text-[9px] text-[#666]">{meta}</span>}
                  </>
                ) : (
                  <span className="text-[9px] text-[#666]">{course.name} · 背面</span>
                )}
              </header>
              <div className="flex" style={{ gap: `${GAP}mm`, fontSize: `${fontPx}px` }}>
                {cols.map((c, j) => (
                  <Column key={j} widthMm={COL}>
                    {c}
                  </Column>
                ))}
              </div>
            </Page>
          ))
        )}
      </Stage>
    </div>
  )
}
