import { useEffect } from 'react'
import { getBiliAccount } from '../../api/bili'
import { useApi } from '../../api/hooks'

export function useBiliAccount(enabled = true) {
  const account = useApi(getBiliAccount, [], { enabled })
  const { data, error, reload } = account
  useEffect(() => {
    if (!data?.configured) return
    const delay = data.relocating ? 3000 : data.nickname ? 60_000 : 10_000
    const timer = setTimeout(() => void reload(), delay)
    return () => clearTimeout(timer)
  }, [data, error, reload])
  return account
}

export const biliAccountLabel = (nickname: string | null) => nickname ? `已登录：${nickname}` : '已登录'
