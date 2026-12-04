import type { Question } from '../types.ts'

type MethodQuestion = Pick<Question, 'response' | 'stem' | 'options'>

/** 相邻两个汉字作为词片，避免依赖某门课的词表或分词器。 */
export function wordPairs(text: string): Set<string> {
  return new Set(Array.from(text.normalize('NFKC').matchAll(/(?=(\p{Script=Han}{2}))/gu), match => match[1]))
}

/** 同作答方式可直接比较模型票数。跨题型时，用本批考点名中出现过的词片核对题面。 */
export function methodEvidence(questions: MethodQuestion[], names: Iterable<string>) {
  const vocabulary = new Set<string>()
  for (const name of names) for (const term of wordPairs(name)) vocabulary.add(term)
  const frequency = new Map<string, number>()
  const terms = questions.map(q => {
    const words = wordPairs([q.stem, ...(q.options ?? [])].join('\n'))
    const found = new Set([...words].filter(term => vocabulary.has(term)))
    for (const term of found) frequency.set(term, (frequency.get(term) ?? 0) + 1)
    return found
  })
  // 二值词频的 TF-IDF 余弦。全卷共有的词权重为零，避免通用说法充当方法证据。
  const squaredWeights = new Map(Array.from(frequency, ([term, count]) =>
    [term, Math.log((questions.length + 1) / (count + 1)) ** 2] as const))
  const norms = terms.map(words => Math.sqrt([...words].reduce((sum, term) => sum + squaredWeights.get(term)!, 0)))
  const hasEvidence = norms.some(norm => norm > 0)
  return (i: number, j: number) => {
    if (!hasEvidence || questions[i].response === questions[j].response) return true
    let dot = 0
    for (const term of terms[i]) if (terms[j].has(term)) dot += squaredWeights.get(term)!
    return dot > 0.25 * norms[i] * norms[j]
  }
}
