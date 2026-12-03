import { LOCAL_PROVIDERS, providerPreset, type LocalProvider } from './providers.ts'

export interface LocalModel {
  provider: LocalProvider
  model: string
}

/** llama.cpp 可能直接用文件路径作为型号。Ollama 的云端型号不能用作本机模型。 */
export function localModelName(provider: LocalProvider, value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && value === value.trim()
    && !/[\p{C}]/u.test(value)
    && !(provider === 'ollama' && /(?:[-:]cloud|:cloud-[^:]+)$/i.test(value))
}

export async function discoverLocalModels(send: typeof fetch = fetch): Promise<LocalModel[]> {
  const lists = await Promise.all(LOCAL_PROVIDERS.map(async (provider) => {
    const base = providerPreset(provider).baseUrl
    const modelsUrl = new URL(base + '/models')
    const opts: RequestInit = { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(1800) }
    try {
      let response = await send(provider === 'ollama' ? new URL('/api/tags', base) : modelsUrl, opts)
      if (provider === 'ollama' && (response.status === 404 || response.status === 405)) {
        await response.body?.cancel()
        response = await send(modelsUrl, opts)
      }
      if (!response.ok) {
        await response.body?.cancel()
        return []
      }
      const body = await response.json() as Record<string, unknown>
      const native = provider === 'ollama' && Array.isArray(body.models)
      const rows = native ? body.models : body.data
      if (!Array.isArray(rows)) return []
      const names = new Set<string>()
      for (const row of rows) {
        const id = native ? row?.name ?? row?.model : row?.id
        if (localModelName(provider, id) && !row.remote_host && !row.remote_model && row.type !== 'embedding'
          && !/(?:^|[/_-])(?:embed(?:ding)?|rerank(?:er)?)(?:[/_:-]|$)/i.test(id)) names.add(id)
      }
      return [...names].map((model) => ({ provider, model }))
    } catch {
      return []
    }
  }))
  return lists.flat()
}
