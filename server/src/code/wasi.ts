import { posix } from 'node:path'
import { CODE_LIMITS } from '@exam/core/code/types.ts'
import { memoryLimit, restricted, RunFault } from './memory.ts'

export interface MemoryFile { data: Buffer }
interface OpenFile { name: string; file: MemoryFile; offset: number }
interface VirtualFiles { files: Map<string, MemoryFile>; writable: Set<string> }

class Exit {
  code: number
  constructor(code: number) { this.code = code }
}

/** 仅实现两个发行模块用到的 WASI 调用。所有地址都指向本次实例的线性内存。 */
export function executeWasi(module: WebAssembly.Module, args: string[], input: string, fs?: VirtualFiles) {
  let memory: WebAssembly.Memory
  const bytes = () => Buffer.from(memory.buffer)
  function slice(at: number, length: number) {
    const buffer = bytes()
    if (at < 0 || length < 0 || at + length > buffer.length) memoryLimit()
    return buffer.subarray(at, at + length)
  }
  const put32 = (at: number, value: number) => bytes().writeUInt32LE(value, at)
  const argv = args.map(arg => Buffer.from(arg + '\0'))
  const stdin = Buffer.from(input)
  let inputOffset = 0
  const output = [Buffer.alloc(CODE_LIMITS.outputBytes), Buffer.alloc(CODE_LIMITS.outputBytes)]
  const lengths = [0, 0]
  const opened = new Map<number, OpenFile>()
  let allocated = 0
  let nextFd = 5
  let randomSeed = 12345
  const pathAt = (at: number, length: number) => posix.resolve('/', slice(at, length).toString('utf8'))
  function fileStat(data: Buffer, at: number) {
    slice(at, 64).fill(0)
    bytes()[at + 16] = 4
    bytes().writeBigUInt64LE(BigInt(data.length), at + 32)
    return 0
  }
  function transfer(write: boolean, fd: number, vectors: number, count: number, result: number) {
    const file = opened.get(fd)
    if (!file && (write ? fd !== 1 && fd !== 2 : fd !== 0)) return 8
    if (count < 0 || count > 1024) memoryLimit()
    let total = 0
    for (let n = 0; n < count; n++) {
      const at = bytes().readUInt32LE(vectors + n * 8)
      const length = bytes().readUInt32LE(vectors + n * 8 + 4)
      const area = slice(at, length)
      if (file && fs) {
        let data = file.file.data
        if (write) {
          if (!fs.writable.has(file.name)) restricted()
          const end = file.offset + length
          if (end > 1024 * 1024) memoryLimit()
          if (end > data.length) {
            allocated += end - data.length
            if (allocated > 4 * 1024 * 1024) memoryLimit()
            const grown = Buffer.alloc(end)
            data.copy(grown)
            file.file.data = data = grown
          }
          area.copy(data, file.offset)
          file.offset = end
          total += length
        } else {
          const size = data.subarray(file.offset, file.offset + length).copy(area)
          file.offset += size
          total += size
          if (size < length) break
        }
      } else if (write) {
        if (lengths[0] + lengths[1] + length > CODE_LIMITS.outputBytes) {
          throw new RunFault('output', '输出超过 16 KiB，请检查打印次数或循环条件。')
        }
        area.copy(output[fd - 1], lengths[fd - 1])
        lengths[fd - 1] += length
        total += length
      } else {
        const size = stdin.subarray(inputOffset, inputOffset + length).copy(area)
        inputOffset += size
        total += size
        if (size < length) break
      }
    }
    put32(result, total)
    return 0
  }

  // 编译器独享内存里的头文件和链接库。学生实例只有标准输入、输出与错误流。
  const wasi = {
    args_sizes_get(count: number, size: number) {
      put32(count, argv.length)
      put32(size, argv.reduce((sum, arg) => sum + arg.length, 0))
      return 0
    },
    args_get(pointers: number, data: number) {
      for (const arg of argv) {
        put32(pointers, data)
        arg.copy(slice(data, arg.length))
        data += arg.length
        pointers += 4
      }
      return 0
    },
    environ_sizes_get(count: number, size: number) { put32(count, 0); put32(size, 0); return 0 },
    environ_get: () => 0,
    fd_prestat_get(fd: number, at: number) {
      if (fd !== 3 && fd !== 4) return 8
      slice(at, 8).fill(0)
      put32(at + 4, 1)
      return 0
    },
    fd_prestat_dir_name(fd: number, at: number) {
      if (fd !== 3 && fd !== 4) return 8
      bytes()[at] = fd === 3 ? 47 : 46
      return 0
    },
    path_open(fd: number, _lookup: number, ptr: number, size: number, flags: number,
      _rights: bigint, _inherit: bigint, _fdflags: number, out: number) {
      if (!fs) restricted()
      if (fd !== 3 && fd !== 4) return 8
      const name = pathAt(ptr, size)
      if (!fs.files.has(name) && !(flags & 1)) return 44
      if (flags & 9) {
        if (!fs.writable.has(name)) {
          if (!name.startsWith('/tmp/') || fs.writable.size >= 16) restricted()
          fs.writable.add(name)
        }
        if ((flags & 8) || !fs.files.has(name)) fs.files.set(name, { data: Buffer.alloc(0) })
      }
      if (opened.size >= 64) memoryLimit()
      opened.set(nextFd, { name, file: fs.files.get(name)!, offset: 0 })
      put32(out, nextFd++)
      return 0
    },
    path_filestat_get(_fd: number, _flags: number, ptr: number, len: number, out: number) {
      if (!fs) return 44
      const data = fs.files.get(pathAt(ptr, len))
      return data ? fileStat(data.data, out) : 44
    },
    fd_filestat_get(fd: number, out: number) {
      if (fd >= 0 && fd <= 2) {
        slice(out, 64).fill(0)
        bytes()[out + 16] = 2
        return 0
      }
      const file = opened.get(fd)
      return file ? fileStat(file.file.data, out) : 8
    },
    path_unlink_file(_fd: number, at: number, len: number) {
      if (!fs) restricted()
      const name = pathAt(at, len)
      if (!fs.writable.has(name)) restricted()
      fs.files.delete(name)
      return 0
    },
    fd_read: (fd: number, v: number, n: number, out: number) => transfer(false, fd, v, n, out),
    fd_write: (fd: number, v: number, n: number, out: number) => transfer(true, fd, v, n, out),
    fd_close(fd: number) { return opened.delete(fd) || (fd >= 0 && fd <= 2) ? 0 : 8 },
    fd_seek(fd: number, delta: bigint, from: number, out: number) {
      const file = opened.get(fd)
      if (!file || !fs) return 70
      const size = file.file.data.length
      const offset = Number(delta) + (from === 1 ? file.offset : from === 2 ? size : 0)
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1024 * 1024) return 28
      file.offset = offset
      bytes().writeBigUInt64LE(BigInt(offset), out)
      return 0
    },
    fd_fdstat_get(fd: number, at: number) {
      if (fd < 0 || fd > 2) return 8
      slice(at, 24).fill(0)
      bytes()[at] = 2
      return 0
    },
    clock_time_get(_id: number, _precision: bigint, at: number) { bytes().writeBigUInt64LE(0n, at); return 0 },
    random_get(at: number, len: number) {
      const dest = slice(at, len)
      for (let i = 0; i < dest.length; i++) {
        randomSeed = (Math.imul(randomSeed, 1664525) + 1013904223) >>> 0
        dest[i] = randomSeed >>> 24
      }
      return 0
    },
    proc_exit(code: number) { throw new Exit(code) },
    fd_readdir: restricted, fd_sync: restricted, path_create_directory: restricted, path_readlink: restricted,
    path_remove_directory: restricted, path_rename: restricted, poll_oneoff: restricted, sched_yield: restricted,
  }
  const imports = { wasi_snapshot_preview1: Object.assign(Object.create(null), wasi),
    inklamp: { memory_limit: memoryLimit, format: () => { throw new RunFault('unsupported', '这个输入格式暂不支持，请使用常见的数字、字符或字符串格式。') } },
    micropython_wasm: { host_result_cap: () => 0, host_call: restricted } }
  for (const dep of WebAssembly.Module.imports(module)) {
    if (dep.kind !== 'function' || !Object.hasOwn(imports, dep.module) ||
        !Object.hasOwn(imports[dep.module as keyof typeof imports], dep.name)) restricted()
  }
  const instance = new WebAssembly.Instance(module, imports)
  memory = instance.exports.memory as WebAssembly.Memory
  let exit = 0
  try { (instance.exports._start as () => void)() }
  catch (err) {
    if (!(err instanceof Exit)) throw err
    exit = err.code
  }
  return { exit, stdout: output[0].toString('utf8', 0, lengths[0]), stderr: output[1].toString('utf8', 0, lengths[1]) }
}
