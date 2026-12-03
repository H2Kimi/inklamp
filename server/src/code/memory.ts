/// <reference lib="dom" />
import type { RunStatus } from '@exam/core/code/types.ts'

export class RunFault extends Error {
  readonly status: RunStatus
  readonly line?: number
  constructor(status: RunStatus, message: string, line?: number) {
    super(message)
    this.status = status
    this.line = line
  }
}

export function memoryLimit(): never {
  throw new RunFault('memory', '程序用的内存太多了，请缩小数组或减少一次保存的数据。')
}

export function restricted(): never {
  throw new RunFault('restricted', '练习程序只能使用题目输入，不能访问文件、网络或系统功能。')
}

/** 给模块定义的线性内存加上真正的最大页数。工作线程的堆限制管不到这块内存。 */
export function boundedModule(binary: Uint8Array, pages: number): WebAssembly.Module {
  let offset = 8
  function readUint() {
    let value = 0
    for (let shift = 0; shift <= 28 && offset < binary.length; shift += 7) {
      const byte = binary[offset++]
      value += (byte & 127) * 2 ** shift
      if (byte < 128) return value
    }
    throw new Error('运行文件的长度无效')
  }
  function encode(value: number) {
    const bytes = []
    while (value >= 128) {
      bytes.push((value % 128) + 128)
      value = Math.floor(value / 128)
    }
    return [...bytes, value]
  }
  while (offset < binary.length) {
    const start = offset
    const section = binary[offset++]
    const length = readUint()
    const end = offset + length
    if (end > binary.length) break
    if (section === 5) {
      if (readUint() !== 1) break
      const flags = readUint()
      if (flags > 1) break
      const min = readUint()
      const max = flags === 1 ? Math.min(readUint(), pages) : pages
      if (min > max) memoryLimit()
      if (offset !== end) break
      const spec = [1, 1, ...encode(min), ...encode(max)]
      const bytes = Buffer.concat([binary.subarray(0, start), Buffer.from([5, spec.length, ...spec]), binary.subarray(end)])
      return new WebAssembly.Module(bytes)
    }
    offset = end
  }
  throw new Error('运行文件缺少可限制的内存')
}
