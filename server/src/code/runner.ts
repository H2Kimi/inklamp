import { Worker } from 'node:worker_threads'
import { CODE_LIMITS, type CodeLanguage, type RunResult } from '@exam/core/code/types.ts'

type Notice = { phase: 'compile' | 'case' | 'done' } | { phase: 'failed' | 'result'; result: RunResult }

function batch(language: CodeLanguage, code: string, inputs: string[]): Promise<RunResult[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      workerData: { language, code, inputs }, env: {}, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
    })
    const results: RunResult[] = []
    let inCase = false
    let finished = false
    let timer = setTimeout(() => stop(new Error('练习运行环境启动超时，请重试。')), 15_000)
    function stop(error?: Error) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      void worker.terminate().then(() => error ? reject(error) : resolve(results), reject)
    }
    function interrupted(fault: RunResult) {
      if (inCase) results.push(fault)
      else while (results.length < inputs.length) results.push(fault)
      stop()
    }
    worker.on('message', (msg: Notice) => {
      if (finished) return
      if (msg.phase === 'compile' || msg.phase === 'case') {
        inCase = msg.phase === 'case'
        clearTimeout(timer)
        timer = setTimeout(() => interrupted({ status: 'timeout', stdout: '',
          message: '超过 2 秒仍未结束，请检查循环条件、递归或计算量。' }), CODE_LIMITS.timeMs)
      } else if (msg.phase === 'result') {
        clearTimeout(timer)
        results.push(msg.result)
      }
      else if (msg.phase === 'failed') { while (results.length < inputs.length) results.push(msg.result); stop() }
      else stop()
    })
    worker.on('error', error => {
      if (finished) return
      if ((error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY') {
        interrupted({ status: 'memory', stdout: '', message: '程序用的内存太多了，请缩小数组或列表。' })
      } else stop(new Error('练习运行环境启动或执行失败，请重试。'))
    })
    worker.on('exit', () => { if (!finished) stop(new Error('练习运行环境提前关闭，请重试。')) })
  })
}

/** 一个提交在独立线程内编译一次。每组输入有全新的实例，一组超时后换线程继续下一组。 */
export async function runCases(language: CodeLanguage, code: string, inputs: string[]): Promise<RunResult[]> {
  const results: RunResult[] = []
  while (results.length < inputs.length) {
    const part = await batch(language, code, inputs.slice(results.length))
    if (!part.length) throw new Error('练习运行环境没有返回结果。')
    results.push(...part)
  }
  return results
}
