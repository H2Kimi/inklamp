// 单文件转发后仍附有项目、公式字体和判题库随包提供的许可原文。
import inklamp from '../../LICENSE?raw'
import katex from 'katex/LICENSE?raw'
import seedrandom from '../../node_modules/seedrandom/seedrandom.js?raw'
import naturalSort from '../../node_modules/javascript-natural-sort/naturalSort.js?raw'

const files = import.meta.glob<string>([
  '../../node_modules/{mathjs,@babel/runtime,complex.js,decimal.js,escape-latex,fraction.js,tiny-emitter,typed-function}/LICEN[CS]E*',
  '../../node_modules/mathjs/NOTICE',
], { eager: true, query: '?raw', import: 'default' })

const header = (source: string) => source.match(/^\/\*[\s\S]*?\*\//)?.[0] ?? ''
export const notices = [
  'Inklamp\n' + inklamp, 'KaTeX\n' + katex,
  ...Object.entries(files).map(([path, license]) => path.split('node_modules/')[1] + '\n' + license),
  header(seedrandom), header(naturalSort),
].join('\n\n')
