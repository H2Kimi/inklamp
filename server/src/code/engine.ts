import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import type { CodeLanguage, RunResult } from '@exam/core/code/types.ts'
import { boundedModule, RunFault } from './memory.ts'
import { executeWasi, type MemoryFile } from './wasi.ts'

const unpack = (text: string) => gunzipSync(Buffer.from(text, 'base64'))
const readAsset = (name: string) => JSON.parse(readFileSync(new URL('./runtime/' + name + '.json', import.meta.url), 'utf8'))

function cDiagnostic(stderr: string, code: string): RunFault {
  const diagnostic = stderr.split('\n').find(line => /main\.c\(\d+\)|Cannot open file|Unresolved|undefined reference/i.test(line)) ?? ''
  const source = code.split('\n')
  const header = /Cannot open file: [<"]([^>"]+)/.exec(diagnostic)?.[1]
  const location = /main\.c\((\d+)\)/.exec(diagnostic)
  const line = location ? Number(location[1]) : header ? source.findIndex(s => s.includes(header)) + 1 : 1
  let message = '这行的写法有误，请检查括号、标点和前一行。'
  if (header) message = '这个头文件在练习中不能使用。'
  else if (/undeclared|undefined|unresolved/i.test(diagnostic)) message = '有名字还没有定义，请检查拼写、函数声明和头文件。'
  else if (/;`?['’]? expected/.test(diagnostic)) message = '这里少了分号，请也检查上一行。'
  else if (/expression expected/.test(diagnostic)) message = '这里缺少表达式，请检查等号或运算符后面的内容。'
  else if (/incompatible|type mismatch/.test(diagnostic)) message = '两边的数据类型不匹配，请检查变量或函数参数。'
  const blocked = header !== undefined && /[/\\]|socket|windows/i.test(header) ||
    /[`'](?:system|socket|popen|fork|execv\w*)' undeclared/.test(diagnostic)
  if (blocked) message = '练习中不能访问这个文件、网络或系统功能。'
  return new RunFault(blocked ? 'restricted' : 'syntax', message, Math.max(1, Math.min(source.length, line)))
}

function pythonDiagnostic(stderr: string, stdout: string): RunResult {
  const line = Number([...stderr.matchAll(/File "student\.py", line (\d+)/g)].at(-1)?.[1]) || undefined
  const detail = stderr.trimEnd().split('\n').at(-1) ?? ''
  let status: RunResult['status'] = 'runtime'
  let message = '程序在这里停下了，请检查这一行的数据和写法。'
  if (/^MemoryError/.test(detail)) { status = 'memory'; message = '程序用的内存太多了，请缩小列表或字符串。' }
  else if (/maximum recursion depth|stack overflow/i.test(detail)) { status = 'stack'; message = '函数调用太深了，请检查递归何时结束。' }
  else if (/^ImportError|^OSError: practice/.test(detail)) { status = 'restricted'; message = '练习中只能使用指定的模块，不能访问文件或网络。' }
  else if (/^NotImplementedError/.test(detail)) {
    status = 'unsupported'
    message = /slice/.test(detail) ? '这里暂不支持带步长的字符串切片，可以先用 list 转为字符列表。' : '这个语言特性暂未收录，请换一种写法。'
  } else if (/SyntaxError|IndentationError/.test(detail)) {
    status = 'syntax'
    message = /indent/i.test(detail) ? '缩进没有对齐，请检查这一行前面的空格。' : '这行的写法有误，请检查冒号、括号和引号。'
  } else if (/NameError/.test(detail)) message = '有名字还没有定义，请检查拼写和赋值顺序。'
  else if (/ZeroDivisionError/.test(detail)) message = '除数是零，请先检查除数。'
  else if (/IndexError/.test(detail)) message = '下标超出了范围，请检查列表或字符串的长度。'
  else if (/EOFError/.test(detail)) message = '输入已经读完了，请检查读取次数。'
  else if (/ValueError|TypeError/.test(detail)) message = '数据的类型或格式不合适，请检查输入和运算。'
  return { status, stdout, message, ...(line ? { line } : {}) }
}

export function failure(error: unknown): RunResult {
  if (error instanceof RunFault) return { status: error.status, message: error.message, stdout: '', ...(error.line ? { line: error.line } : {}) }
  if (error instanceof RangeError && /stack/i.test(error.message)) {
    return { status: 'stack', message: '函数调用太深了，请检查递归何时结束。', stdout: '' }
  }
  if (error instanceof WebAssembly.RuntimeError) {
    if (/bounds|memory/i.test(error.message)) return { status: 'memory', message: '访问的内存超出了范围，请检查数组、指针或局部变量的大小。', stdout: '' }
    return { status: 'runtime', message: /divide by zero/i.test(error.message) ? '除数是零，请先检查除数。' : '程序运行中断，请检查指针和运算。', stdout: '' }
  }
  throw error
}

function prepareC(code: string) {
  const toolchain = readAsset('wcc').files as Record<string, string>
  const files = new Map<string, MemoryFile>()
  for (const [name, data] of Object.entries(toolchain)) files.set('/' + name, { data: unpack(data) })
  const compiler = boundedModule(files.get('/usr/bin/cc')!.data, 512)
  files.delete('/usr/bin/cc')
  files.set('/main.c', { data: Buffer.from(code) })
  files.set('/course.o', { data: unpack(readAsset('course-lib').object) })
  const result = executeWasi(compiler, ['/usr/bin/cc', '-I/usr/include', '-L/usr/lib', '-o', 'result.wasm', 'main.c', 'course.o'], '',
    { files, writable: new Set(['/result.wasm']) })
  if (result.exit !== 0) throw cDiagnostic(result.stderr, code)
  const binary = files.get('/result.wasm')?.data
  if (!binary?.length) throw new Error('编译器没有生成程序')
  const module = boundedModule(binary, 256)
  return (input: string): RunResult => {
    const { stdout, exit } = executeWasi(module, ['main'], input)
    return exit === 0 ? { status: 'ok', stdout } : { status: 'runtime', stdout, message: `程序以错误状态 ${exit} 结束，请检查返回值。` }
  }
}

/** 导入按模块对象放行。即使程序自己构造字符串或调用 exec，也在同一个隔离实例中。 */
const pythonPrelude = `def _setup():
    import builtins
    modules = {n: __import__(n) for n in ('math','cmath','array','collections','heapq','re','json','struct')}
    def allowed(name, globals=None, locals=None, fromlist=(), level=0):
        if level == 0 and name in modules:
            return modules[name]
        raise ImportError('practice')
    def nofile(*args, **kwargs):
        raise OSError('practice')
    builtins.__import__ = allowed
    builtins.open = nofile
_setup()
del _setup
`

export function prepare(language: CodeLanguage, code: string): (input: string) => RunResult {
  if (language === 'c') return prepareC(code)
  const module = boundedModule(unpack(readAsset('micropython').wasm), 256)
  const script = pythonPrelude + `exec(compile(${JSON.stringify(code)}, 'student.py', 'exec'), {'__name__':'__main__'})`
  return (input: string) => {
    const { stdout, stderr, exit } = executeWasi(module, ['micropython', '-X', 'heapsize=4M', '-c', script], input)
    return exit === 0 ? { status: 'ok', stdout } : pythonDiagnostic(stderr, stdout)
  }
}
