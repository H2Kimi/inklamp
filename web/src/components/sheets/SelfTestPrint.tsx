/**
 * 自测单打印版：A4、两栏。每组：序号、考点、一句提问、一道典型题；答案（要点 + 题的答案）印在这一页底部，
 * 或者「答案另起一页」时统一印在最后。分页按量出来的高度算（layout.ts 的 paginateSheet）。
 */
import { Fragment, useMemo } from 'react'
import type { Course, SelfTestGroup } from '../../api'
import { examWhen } from '../afterexam/rate'
import { Rich } from '../../lib/rich'
import { PX_PER_MM, paginateSheet } from './layout'
import { Column, Page, Stage } from './paper'
import { useMeasure } from './useMeasure'
import { TIER_LABEL, answerLines, optionLines } from './text'

/** 页边距、栏宽（mm） */
const PAD = { t: 13, r: 14, b: 14, l: 14 }
const GAP = 7
const COL = (210 - PAD.l - PAD.r - GAP) / 2
/** 内容区高度（mm），第一页标题、答案区标题行（mm） */
const BODY_H = 297 - PAD.t - PAD.b
const TITLE_H = 15
const ANSWER_HEAD_H = 8

function QuestionBlock({ g, n }: { g: SelfTestGroup; n: number }) {
  const ex = g.example
  return (
    <div className="pb-[4.2mm]">
      <div className="flex items-baseline gap-1.5 font-sans text-[11.5px] leading-[1.4] font-semibold">
        <span className="w-[1.4em] flex-none tabular-nums">{n}</span>
        <span className="min-w-0">{g.pointName}</span>
        <span className="ml-auto flex-none pl-2 text-[9px] font-normal text-muted-foreground">{TIER_LABEL[g.tier]}</span>
      </div>
      <div className="pl-[1.4em]">
        <Rich as="p" className="mt-0.5 text-[12px] leading-[1.6]">
          {g.q}
        </Rich>
        {ex && (
          <div className="mt-1.5 border-l border-[#ccc] pl-2 text-[11px] leading-[1.6]">
            <div className="font-sans text-[9px] text-muted-foreground">{ex.source}</div>
            <Rich as="div">{ex.stem}</Rich>
            {ex.options?.length ? (
              <div className="flex flex-wrap gap-x-[4mm]">
                {optionLines(ex.options).map((o) => (
                  <Rich key={o} as="div" className="min-w-[40%]">
                    {o}
                  </Rich>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}

function AnswerBlock({ g, n }: { g: SelfTestGroup; n: number }) {
  const ans = g.example?.answer
  return (
    <div className="flex gap-1.5 pb-[2.4mm] text-[10px] leading-[1.55]">
      <span className="w-[1.4em] flex-none font-sans font-semibold tabular-nums">{n}</span>
      <div className="min-w-0">
        {answerLines(g.a).map((l, i) => (
          <Rich key={i} as="div">
            {l}
          </Rich>
        ))}
        {/* 典型题的答案：程序算的、存下的 AI 解答；都没有就不印 */}
        {ans && (
          <div className="mt-0.5">
            <span className="font-sans text-[8.5px] text-muted-foreground">题　</span>
            <Rich>{ans.text}</Rich>
            {ans.by === 'model' && <span className="font-sans text-[8.5px] text-muted-foreground">（AI 解答）</span>}
          </div>
        )}
      </div>
    </div>
  )
}

export default function SelfTestPrint({ course, groups, answersSeparate }: { course: Course; groups: SelfTestGroup[]; answersSeparate: boolean }) {
  // 页眉的考试日期：转了补考写「补考 · 日期」，日期还不知道只写「补考」
  const when = examWhen(course, course.examAt).short
  const items = useMemo(
    () =>
      groups.flatMap((g, i) => [
        { key: `q:${g.id}`, node: <QuestionBlock g={g} n={i + 1} /> },
        { key: `a:${g.id}`, node: <AnswerBlock g={g} n={i + 1} /> },
      ]),
    [groups],
  )
  const nodeOf = useMemo(() => new Map(items.map((x) => [x.key, x.node])), [items])
  const { heights, node: measure } = useMeasure(items, COL)

  const pages = useMemo(() => {
    if (!heights) return null
    const h = (k: string) => heights.get(k) ?? 0
    return paginateSheet(
      groups.map((g) => ({ q: { key: `q:${g.id}`, h: h(`q:${g.id}`) }, a: { key: `a:${g.id}`, h: h(`a:${g.id}`) } })),
      { pageH: BODY_H * PX_PER_MM, titleH: TITLE_H * PX_PER_MM, answerHeadH: ANSWER_HEAD_H * PX_PER_MM, cols: 2 },
      answersSeparate,
    )
  }, [heights, groups, answersSeparate])

  const cols = (keys: string[][], height?: number) => (
    <div className="flex" style={{ gap: `${GAP}mm`, ...(height !== undefined ? { height: `${height}px` } : {}) }}>
      {keys.map((col, i) => (
        <Column key={i} widthMm={COL}>
          {col.map((k) => (
            <div key={k} className="flow-root">
              {nodeOf.get(k)}
            </div>
          ))}
        </Column>
      ))}
    </div>
  )

  return (
    <Stage>
      {measure}
      {!pages ? (
        <div className="h-[297mm] w-[210mm] rounded-sm bg-white/60" aria-hidden />
      ) : (
        pages.map((p, i) => (
          <Page key={i} pad={PAD} footer={<span>{course.name} · 自测单 · 第 {i + 1} / {pages.length} 页</span>}>
            <div className="flex h-full flex-col">
              {p.title && (
                <header className="flex flex-none items-end border-b-[1.5px] border-[#111] pb-[2mm]" style={{ height: `${TITLE_H - 3}mm`, marginBottom: '3mm' }}>
                  <h1 className="font-sans text-[17px] leading-none font-semibold tracking-[0.02em]">{course.name}　自测单</h1>
                  <span className="ml-auto font-sans text-[10px] text-[#666]">
                    {groups.length} 组{when ? ` · ${when}` : ''} · 先遮住答案写，再对照
                  </span>
                </header>
              )}
              {p.q.length > 0 && <div className="min-h-0 flex-1">{cols(p.q)}</div>}
              {p.a.length > 0 && (
                <Fragment>
                  <div className={`flex flex-none items-end border-b border-dashed border-[#999] font-sans text-[10px] font-semibold text-[#555] ${p.answersPage ? '' : 'mt-auto'}`} style={{ height: `${ANSWER_HEAD_H - 2.5}mm`, marginBottom: '2.5mm' }}>
                    答案
                  </div>
                  <div className="flex-none">{cols(p.a, p.answersPage ? undefined : p.aH)}</div>
                </Fragment>
              )}
            </div>
          </Page>
        ))
      )}
    </Stage>
  )
}
