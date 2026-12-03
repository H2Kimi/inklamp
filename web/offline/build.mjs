// 源码模式按需构建，发行版由桌面入口引用的独立脚本随 Vite 一起打包。
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

export async function buildReader() {
  const result = await build({
    root: resolve(import.meta.dirname, '..'), configFile: false, envFile: false, publicDir: false, logLevel: 'silent',
    build: {
      write: false, minify: true, target: 'es2020',
      lib: { entry: resolve(import.meta.dirname, 'inklamp-reader.ts'), formats: ['iife'], name: 'InklampReader' },
    },
  })
  const files = (Array.isArray(result) ? result : [result]).flatMap(r => r.output)
  if (files.length !== 1 || files[0].type !== 'chunk') throw new Error('练习包阅读器需要打成一个文件')
  return files[0].code
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('请指定输出文件')
  await writeFile(resolve(process.argv[2]), await buildReader())
}
