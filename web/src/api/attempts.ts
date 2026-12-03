/**
 * 作答计数：每记下一次作答加一。侧栏错题本数字依赖它，在错题本里复测、练习页作答之后不用换页面就能更新。
 */
import { useSyncExternalStore } from 'react'

let version = 0
const subs = new Set<() => void>()

export function attemptsChanged() {
  version++
  for (const f of subs) f()
}

function subscribe(cb: () => void) {
  subs.add(cb)
  return () => subs.delete(cb)
}

export function useAttemptsVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => version)
}
