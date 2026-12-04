/** 只读 M4-C 备好的抽取、位置标注和公共课包。目录实验只取章标题。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Paper } from '@exam/core'
import { readPublicFile } from '../server/src/public-courses/index.ts'
import { orderedLabels, historySet } from './merge-stability-eval.ts'
import { uniqueIds } from './metrics.ts'

export interface FineSet {
  name: string
  papers: Paper[]
  ids: string[]
  gold: string[]
  headings?: string
}

export async function fineSets(input: string): Promise<FineSet[]> {
  const { extracted } = JSON.parse(readFileSync(join(input, 'm0-extract.json'), 'utf8')) as { extracted: Paper[] }
  const { gold } = JSON.parse(readFileSync(join(input, 'gold-points.json'), 'utf8')) as { gold: Record<string, Record<string, string[]>> }
  const byId = new Map<string, string>()
  const papers = ['2023-2024-1A', '2024-2025-1B', '2025-2026-1B'].map(id => {
    const paper = extracted.find(p => p.id === id)
    if (!paper || !gold[id]) throw new Error('缺少配对试卷或位置标注')
    for (const [section, labels] of Object.entries(gold[id])) {
      const questions = paper.questions.filter(q => q.section === section)
      if (labels.length !== questions.length || new Set(questions.map(q => q.no)).size !== labels.length) throw new Error('节内题号与标注不符')
      for (const q of questions) {
        const label = labels[q.no - 1]
        if (!label || (byId.has(q.id) && byId.get(q.id) !== label)) throw new Error('题目标注缺失或冲突')
        byId.set(q.id, label)
      }
    }
    return paper
  })
  const algebra = [2, 3].map(n => {
    const subset = papers.slice(0, n)
    const ids = uniqueIds(subset)
    if (ids.length !== (n === 2 ? 33 : 49)) throw new Error('题集规模已变化')
    return { name: `线代 ${ids.length} 题`, papers: subset, ids,
      gold: orderedLabels(ids, Object.fromEntries(ids.map(id => [id, byId.get(id)!]))) }
  })
  const history = await historySet()
  if (!history.gold) throw new Error('缺少公共课包的参考标注')
  const file = await readPublicFile(readFileSync(new URL('../server/assets/public-courses/modern-history.cpack', import.meta.url)))
  return [...algebra, { ...history, gold: history.gold, headings: file.chapters.map(c => c.title).join('\n') }]
}
