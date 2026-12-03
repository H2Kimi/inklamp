/**
 * 测试用：读取本地真实试卷金标准（fixtures/private，不进仓库）。
 * 文件不存在时返回 null，相关测试跳过。
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export interface GoldQuestion {
  no: number
  stem: string
  score: number
}
export interface GoldPaper {
  id: string
  sections: { head: string; kind: string; questions: GoldQuestion[] }[]
}

const PAPERS = fileURLToPath(new URL('../../../../fixtures/private/linear-algebra/papers.json', import.meta.url))

export function loadGoldPapers(): GoldPaper[] | null {
  if (!existsSync(PAPERS)) return null
  return (JSON.parse(readFileSync(PAPERS, 'utf8')) as { papers: GoldPaper[] }).papers
}

/** 在某套卷里找第一道题干匹配的题 */
export function findStem(papers: GoldPaper[], paperId: string, re: RegExp): string {
  const p = papers.find((x) => x.id === paperId)
  if (!p) throw new Error(`找不到试卷 ${paperId}`)
  for (const s of p.sections) for (const qq of s.questions) if (re.test(qq.stem)) return qq.stem
  throw new Error(`${paperId} 里没有匹配 ${re} 的题`)
}

export const FIXTURE_SKIP = '缺少 fixtures/private（真实试卷只留本地）'
