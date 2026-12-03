// 只输出总数。用网页实际使用的 KaTeX 检查公式，私有卷名、公式和错误原文均不输出。
import { readdir, readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parseDocx } from '../packages/core/src/ingest/docx.ts'
import { listFormulas } from '../packages/core/src/ingest/util.ts'

const katex = createRequire(new URL('../web/package.json', import.meta.url))('katex')
const inputs = process.argv.slice(2)
const counts = { 文件数: 0, 无法打开: 0, 对象数: 0, 完整转换: 0, 部分转换: 0, 占位: 0, 逐个渲染: 0, 对象渲染报错: 0, 正文公式段: 0, 正文渲染报错: 0 }

function renderErrors(formulas: string[]): number {
  let errors = 0
  for (const latex of formulas) {
    try { katex.renderToString(latex, { throwOnError: true, strict: 'ignore', trust: false }) }
    catch { errors++ }
  }
  return errors
}

async function check(path: string) {
  try {
    if ((await stat(path)).isDirectory()) {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isFile() && /\.docx$/i.test(entry.name)) await check(join(path, entry.name))
      }
      return
    }
    counts.文件数++
    const { equations, blocks } = await parseDocx(await readFile(path), '本机核验')
    counts.对象数 += equations.latex.length + equations.missing
    counts.完整转换 += equations.latex.length - equations.partial
    counts.部分转换 += equations.partial
    counts.占位 += equations.missing
    counts.逐个渲染 += equations.latex.length
    counts.对象渲染报错 += renderErrors(equations.latex)
    const final = listFormulas(blocks)
    counts.正文公式段 += final.length
    counts.正文渲染报错 += renderErrors(final)
  } catch { counts.无法打开++ }
}
for (const path of inputs.length ? inputs : ['fixtures/private/econ-word']) await check(path)
console.log(counts)
if (counts.无法打开 || counts.对象渲染报错 || counts.正文渲染报错) process.exitCode = 1
