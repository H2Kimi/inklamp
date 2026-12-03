import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { gunzipSync } from 'node:zlib'
import test from 'node:test'
import { type CodeLanguage, type RunStatus } from '@exam/core/code/types.ts'
import { boundedModule } from './memory.ts'
import { runCases } from './runner.ts'
import { executeWasi } from './wasi.ts'

const c = (body: string) => '#include <stdio.h>\n#include <stdlib.h>\nint main(void) {\n' + body + '\nreturn 0;\n}'
const cases: [string, RunStatus, string, string][] = [
  ['内存上限', 'memory', c('void *p = malloc(100000000); printf("%p", p);'), 'a = [0] * 20000000'],
  ['禁止打开文件', 'restricted', c('fopen("student.txt", "r");'), 'open("student.txt")'],
  ['禁止新建文件', 'restricted', c('fopen("student.txt", "w");'), 'open("student.txt", "w")'],
  ['禁止联网', 'restricted', '#include <sys/socket.h>\nint main(void) { return 0; }', 'import socket'],
  ['禁止系统调用和宿主模块', 'restricted', c('system("date");'), '__import__("host")'],
  ['限制没有换行的长输出', 'output', c('for (int i = 0; i < 20000; i++) putchar(65);'), 'print("字" * 10000, end="")'],
  ['递归过深', 'stack', 'int rec(int n){ return 1 + rec(n + 1); }\nint main(void){ return rec(0); }', 'def f(n): return f(n + 1)\nf(0)'],
]
for (const [title, status, cCode, py] of cases) {
  test(title, async () => {
    for (const [language, source] of [['c', cCode], ['python', py]] as const) {
      const [result] = await runCases(language, source, [''])
      assert.equal(result.status, status, JSON.stringify(result))
      assert.match(result.message!, /[\u4e00-\u9fff]/)
    }
  })
}
for (const language of ['c', 'python'] as CodeLanguage[]) {
  test(`${language} 死循环到时终止，仍继续计算后面的用例`, async () => {
    const src = language === 'c' ? c('int n; scanf("%d", &n); while (!n) {} printf("%d", n);') :
      'n = int(input())\nwhile n == 0: pass\nprint(n)'
    const result = await runCases(language, src, ['1', '0', '2'])
    assert.deepEqual(result.map(r => r.status), ['ok', 'timeout', 'ok'])
    assert.equal(result[2].stdout.trim(), '2')
  })
  test(`${language} 语法错误指向学生源码的行号`, async () => {
    const src = language === 'c' ? '#include <stdio.h>\nint main(void){\n int n = ;\n}' : 'n = 1\nprint(n)\nif n == 1\n    print(n)'
    const [r] = await runCases(language, src, [''])
    assert.equal(r.status, 'syntax')
    assert.equal(r.line, 3)
    assert.match(r.message!, /请检查/)
  })
}
test('连续输入、字符宽度、末行没有换行、真正的输入结束和中文输出', async () => {
  const [r] = await runCases('c', c(`char ch, word[8];
    int n;
    double value;
    scanf("%c %7s %lf", &ch, word, &value);
    printf("中文[%c] %s %.1f", ch, word, value);
    while (scanf("%d", &n) != EOF) printf(" %d", n);`), [' two 2.5 1 2'])
  assert.deepEqual(r, { status: 'ok', stdout: '中文[ ] two 2.5 1 2' })
  const [s] = await runCases('c', c('char word[10]; scanf("%s", word); printf("%s", word);'), ['last'])
  assert.equal(s.stdout, 'last')
})

test('Python 支持常用模块、推导式、切片和字典，拒绝危险模块', async () => {
  const [r] = await runCases('python', 'from math import sqrt\nm = {x:x*x for x in range(4)}\nprint(sqrt(m[3]), "".join(list("你好")[::-1]))', [''])
  assert.equal(r.stdout, '3.0 好你\n')
  const [unsupported] = await runCases('python', 'print("你好"[::-1])', [''])
  assert.equal(unsupported.status, 'unsupported')
  assert.match(unsupported.message!, /切片/)
  for (const name of ['os', 'js', 'machine', 'uctypes', 'subprocess']) {
    const [r] = await runCases('python', `import ${name}`, [''])
    assert.equal(r.status, 'restricted', name)
  }
})

test('随包的教学库可以用附带编译器从对应源码逐字节重建', () => {
  const asset = (file: string) => readFileSync(new URL('./runtime/' + file, import.meta.url))
  const source = asset('course-lib.c')
  const support = JSON.parse(asset('course-lib.json').toString())
  assert.equal(createHash('sha256').update(source).digest('hex'), support.sourceSha256)
  const files = new Map(Object.entries(JSON.parse(asset('wcc.json').toString()).files as Record<string, string>)
    .map(([path, data]) => ['/' + path, { data: gunzipSync(Buffer.from(data, 'base64')) }] as const))
  files.set('/course-lib.c', { data: source })
  const args = ['/usr/bin/cc', '-I/usr/include', '-c', '-o', 'course.o', 'course-lib.c']
  assert.equal(executeWasi(boundedModule(files.get('/usr/bin/cc')!.data, 512), args, '', { files, writable: new Set(['/course.o']) }).exit, 0)
  assert.deepEqual(files.get('/course.o')?.data, gunzipSync(Buffer.from(support.object, 'base64')))
})

test('同一提交的用例之间重置全局变量、输入和输出', async () => {
  for (const [language, code] of [
    ['c', '#include <stdio.h>\nint calls = 0;\nint main(){ int n; scanf("%d",&n); printf("%d %d", ++calls, n); return 0; }'],
    ['python', 'calls = globals().get("calls", 0) + 1\nprint(calls, input())'],
  ] as const) {
    const runs = await runCases(language, code, ['10', '20'])
    assert.deepEqual(runs.map(r => r.stdout.trim()), ['1 10', '1 20'])
  }
})

test('输出限额按字节计，恰好 16 KiB 可以完整返回', async () => {
  const results = await runCases('python', 'print("x" * int(input()), end="")', ['16384', '16385', '0'])
  assert.deepEqual(results.map(r => r.status), ['ok', 'output', 'ok'])
  assert.equal(results[0].stdout.length, 16384)
})

test('读取整数时保留进制、字段宽度及被跳过的输入', async () => {
  const [r] = await runCases('c', c(`int a, b, n; double f;
    scanf("%i%x%*d%2d%lf", &a, &b, &n, &f);
    printf("%d %d %d %.1f", a, b, n, f);`), ['017 0x1f 33 25 2e1'])
  assert.deepEqual(r, { status: 'ok', stdout: '15 31 25 20.0' })
})


test('宿主已存在的文件保持原样，本机监听端口收不到学生程序的连接', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'inklamp-code-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'sample.txt')
  writeFileSync(file, '原有内容')
  const quoted = JSON.stringify(file)
  let connections = 0
  const listener = createServer(socket => { connections++; socket.end() })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(() => new Promise<void>(resolve => listener.close(() => resolve())))
  const address = listener.address()
  assert.ok(address && typeof address === 'object')
  const programs = [
    ['c', c('fopen(' + quoted + ', "w");')],
    ['python', 'print(open(' + quoted + ').read())'],
    ['python', `import socket\nsocket.create_connection(("127.0.0.1", ${address.port}))`],
    ['c', '#include <sys/socket.h>\nint main(){return socket(2, 1, 0);}'],
  ] as const
  for (const [language, source] of programs) {
    const [r] = await runCases(language, source, [''])
    assert.equal(r.status, 'restricted')
    assert.equal(r.stdout, '')
  }
  assert.equal(readFileSync(file, 'utf8'), '原有内容')
  assert.equal(connections, 0)
})
