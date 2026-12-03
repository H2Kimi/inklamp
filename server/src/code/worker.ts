import { parentPort, workerData } from 'node:worker_threads'
import type { CodeLanguage, RunResult } from '@exam/core/code/types.ts'
import { failure, prepare } from './engine.ts'

const port = parentPort!
const { language, code, inputs } = workerData as { language: CodeLanguage; code: string; inputs: string[] }
port.postMessage({ phase: 'compile' })
function execute() {
  let run: (input: string) => RunResult
  try { run = prepare(language, code) }
  catch (error) {
    port.postMessage({ phase: 'failed', result: failure(error) })
    return
  }
  for (const input of inputs) {
    port.postMessage({ phase: 'case' })
    let result: RunResult
    try { result = run(input) } catch (error) { result = failure(error) }
    port.postMessage({ phase: 'result', result })
  }
  port.postMessage({ phase: 'done' })
}
execute()
