import { createRng, type Rng } from '../math/random.ts'
import type { CodeKind, CodeLanguage, CodeVariant } from './types.ts'

type Pair = Record<CodeLanguage, string>
interface Family {
  id: string
  label: string
  kind: CodeKind
  stem: string
  source: Pair
  inputs: (rng: Rng) => string[]
  solutions?: Record<CodeLanguage, string[]>
  driver?: Pair
  starter?: Pair
}

const program = (c: string, python: string): Pair => ({ c: '#include <stdio.h>\n' + c, python })
const listInput = (a: number[]) => a.length + '\n' + a.join(' ') + '\n'
const numbers = (rng: Rng) => Array.from({ length: rng.int(4, 10) }, () => rng.int(-12, 14))

/** 只供程序设计课显式选题。这里没有跨课程的关键词匹配。 */
export const CODE_FAMILIES: readonly Family[] = [
  {
    id: 'series_sum', label: '循环求和', kind: 'output',
    stem: '输入依次是项数、首项和公差。读程序，写出它打印的两行数。',
    inputs: r => [`${r.int(3, 9)} ${r.int(-8, 8)} ${r.int(1, 6)}\n`],
    source: program(`int main(void) {
    int n, term, step, sum = 0;
    scanf("%d%d%d", &n, &term, &step);
    for (int i = 0; i < n; i++) {
        sum += term;
        term += step;
    }
    printf("%d\\n%d\\n", sum, term);
    return 0;
}`, `n, term, step = map(int, input().split())
total = 0
for i in range(n):
    total += term
    term += step
print(total)
print(term)`),
  },
  {
    id: 'factorial', label: '阶乘', kind: 'fill',
    stem: '补全两处表达式，计算输入整数的阶乘。输入在 0 到 10 之间，0 的阶乘是 1。',
    inputs: r => [r.int(2, 6), 0, 1, r.int(7, 10)].map(n => n + '\n'),
    solutions: { c: ['1', 'i'], python: ['1', 'i'] },
    source: program(`int main(void) {
    int n, product = {{1}};
    scanf("%d", &n);
    for (int i = 2; i <= n; i++) product *= {{2}};
    printf("%d\\n", product);
    return 0;
}`, `n = int(input())
product = {{1}}
for i in range(2, n + 1):
    product *= {{2}}
print(product)`),
  },
  {
    id: 'array_stats', label: '数组统计', kind: 'program',
    stem: '第一行是整数个数（1 到 10），第二行是这些整数。输出最小值、最大值和负数个数，写在同一行。',
    inputs: r => [numbers(r), [0], [-4, -4, -9], [6, 9, 6]].map(listInput),
    source: program(`int main(void) {
    int n, a[10], negatives = 0;
    scanf("%d", &n);
    for (int i = 0; i < n; i++) scanf("%d", &a[i]);
    int lo = a[0], hi = a[0];
    for (int i = 0; i < n; i++) {
        if (a[i] < lo) lo = a[i];
        if (a[i] > hi) hi = a[i];
        if (a[i] < 0) negatives++;
    }
    printf("%d %d %d\\n", lo, hi, negatives);
    return 0;
}`, `n = int(input())
values = list(map(int, input().split()))
print(min(values), max(values), sum(x < 0 for x in values))`),
  },
  {
    id: 'char_count', label: '字符串计数', kind: 'fill',
    stem: '第一行是要找的字母，第二行是一个英文单词。补全条件，统计这个字母出现了几次，区分大小写。',
    inputs: r => {
      const letter = r.pick(['a', 'b', 'c'])
      const word = Array.from({ length: r.int(5, 12) }, () => r.pick(['a', 'b', 'c', 'A'])).join('')
      return [`${letter}\n${word}\n`, 'a\nAAAA\n', 'b\nbbbb\n', 'e\nlevel\n']
    },
    solutions: { c: ['*p == target'], python: ['ch == target'] },
    source: program(`int main(void) {
    char target, word[32];
    int count = 0;
    scanf(" %c %31s", &target, word);
    for (char *p = word; *p; p++) {
        if ({{1}}) count++;
    }
    printf("%d\\n", count);
    return 0;
}`, `target = input()
word = input()
count = 0
for ch in word:
    if {{1}}:
        count += 1
print(count)`),
  },
  {
    id: 'prime', label: '素数判断', kind: 'function',
    stem: '编写 is_prime(n)。n 是 −20 到 200 的整数，是素数返回 1，否则返回 0。系统会调用你的函数。',
    inputs: r => [r.int(3, 200), r.int(-20, -1), 0, 1, 2, 49, r.pick([31, 67, 97, 127])].map(n => n + '\n'),
    starter: { c: 'int is_prime(int n) {\n\n}', python: 'def is_prime(n):\n    pass' },
    source: { c: `int is_prime(int n) {
    if (n < 2) return 0;
    for (int i = 2; i * i <= n; i++)
        if (n % i == 0) return 0;
    return 1;
}`, python: `def is_prime(n):
    if n < 2:
        return 0
    i = 2
    while i * i <= n:
        if n % i == 0:
            return 0
        i += 1
    return 1` },
    driver: program('int main(void) { int n; scanf("%d", &n); printf("%d\\n", is_prime(n)); return 0; }', 'print(int(is_prime(int(input()))))'),
  },
  {
    id: 'bubble_sort', label: '冒泡排序', kind: 'program',
    stem: '用冒泡排序把整数从小到大排列。第一行是个数（1 到 10），第二行是整数。把排序结果输出在同一行。',
    inputs: r => [numbers(r), [2], [-5, 0, 3], [7, 5, 5, -1]].map(listInput),
    source: program(`int main(void) {
    int n, a[10];
    scanf("%d", &n);
    for (int i = 0; i < n; i++) scanf("%d", &a[i]);
    for (int end = n - 1; end > 0; end--)
        for (int i = 0; i < end; i++)
            if (a[i] > a[i + 1]) {
                int t = a[i]; a[i] = a[i + 1]; a[i + 1] = t;
            }
    for (int i = 0; i < n; i++) printf("%d ", a[i]);
    printf("\\n");
    return 0;
}`, `n = int(input())
a = list(map(int, input().split()))
for end in range(n - 1, 0, -1):
    for i in range(end):
        if a[i] > a[i + 1]:
            a[i], a[i + 1] = a[i + 1], a[i]
print(*a)`),
  },
  {
    id: 'digit_sum', label: '递归数位和', kind: 'function',
    stem: '编写 digit_sum(n)，用递归计算非负整数各位数字之和。n 不超过 99999，系统会调用你的函数。',
    inputs: r => [r.int(100, 99999), 0, 7, 10000, 90909].map(n => n + '\n'),
    starter: { c: 'int digit_sum(int n) {\n\n}', python: 'def digit_sum(n):\n    pass' },
    source: { c: `int digit_sum(int n) {
    if (n < 10) return n;
    return n % 10 + digit_sum(n / 10);
}`, python: `def digit_sum(n):
    if n < 10:
        return n
    return n % 10 + digit_sum(n // 10)` },
    driver: program('int main(void) { int n; scanf("%d", &n); printf("%d\\n", digit_sum(n)); return 0; }', 'print(digit_sum(int(input())))'),
  },
  {
    id: 'score_records', label: '成绩记录', kind: 'output',
    stem: '输入三组学号和成绩。读程序，写出它打印的学号和成绩。留意成绩相同的情况。',
    inputs: r => {
      const top = r.int(76, 99)
      const marks = r.shuffle([top, r.int(60, 75), top])
      const first = r.int(100, 700)
      return [marks.map((score, i) => `${first + i} ${score}`).join('\n') + '\n']
    },
    source: program(`struct Student { int id; int score; };
int main(void) {
    struct Student students[3];
    int best = 0;
    for (int i = 0; i < 3; i++) {
        scanf("%d%d", &students[i].id, &students[i].score);
        if (students[i].score > students[best].score) best = i;
    }
    printf("%d %d\\n", students[best].id, students[best].score);
    return 0;
}`, `students = [tuple(map(int, input().split())) for i in range(3)]
best = 0
for i in range(1, 3):
    if students[i][1] > students[best][1]:
        best = i
print(*students[best])`),
  },
]

export function fillTemplate(template: string, values: string[]): string {
  return template.replace(/\{\{(\d+)\}\}/g, (_, n: string) => values[Number(n) - 1])
}

export function makeCodeVariant(language: CodeLanguage, familyId: string, seed: number): CodeVariant | undefined {
  const family = CODE_FAMILIES.find(f => f.id === familyId)
  if (!family || !Number.isSafeInteger(seed) || seed < 0 || seed > 0x7fffffff) return undefined
  const inputs = family.inputs(createRng(`code:${familyId}:${seed}`))
  const source = family.source[language]
  const solutions = family.solutions?.[language]
  const starter = family.starter?.[language] ?? (family.kind === 'program' ? '' : source)
  const driver = family.driver?.[language]
  let reference = solutions ? fillTemplate(source, solutions) : source
  if (driver) reference += '\n' + driver
  return {
    question: { questionId: `code:${language}:${familyId}:${seed}`, language, kind: family.kind, stem: family.stem,
      starter, sampleInput: inputs[0], ...(solutions ? { blanks: solutions.length } : {}) },
    inputs, reference, ...(driver ? { driver } : {}),
  }
}

export function resolveCodeQuestion(id: string): CodeVariant | undefined {
  const match = /^code:(c|python):([a-z_]+):(0|[1-9]\d{0,9})$/.exec(id)
  return match ? makeCodeVariant(match[1] as CodeLanguage, match[2], Number(match[3])) : undefined
}
