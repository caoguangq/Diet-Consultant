import { TEST_TIMEOUT_MS, withTimeout } from './aiClient'

export type CatalogModel = { id: string; endpoints: string[] }

function toEndpoints(value: unknown): string[] {
  const arr = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  const out: string[] = []
  for (const item of arr) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim())
  }
  return out
}

function toItems(json: unknown): unknown[] {
  if (Array.isArray(json)) return json
  if (json && typeof json === 'object') {
    const o = json as Record<string, unknown>
    if (Array.isArray(o.data)) return o.data
    if (Array.isArray(o.models)) return o.models
  }
  return []
}

export function parseModelList(json: unknown): CatalogModel[] {
  const out: CatalogModel[] = []
  const seen = new Set<string>()
  for (const raw of toItems(json)) {
    if (!raw || typeof raw !== 'object') continue
    const o = raw as Record<string, unknown>
    const id = typeof o.id === 'string' ? o.id.trim() : typeof o.name === 'string' ? o.name.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const endpoints = toEndpoints(o.supported_endpoints ?? o.supportedEndpoints ?? o.endpoints)
    out.push({ id, endpoints })
  }
  return out
}

export function formatForEndpoints(endpoints: string[]): 'anthropic' | 'openai' | null {
  const has = (suffix: string) => endpoints.some((e) => e.trim().replace(/\/+$/, '').endsWith(suffix))
  if (has('chat/completions')) return 'openai'
  if (has('messages')) return 'anthropic'
  return null
}

export function isModelSupported(endpoints: string[]): boolean {
  if (endpoints.length === 0) return true
  return formatForEndpoints(endpoints) !== null
}

export async function fetchCommandCodeModels(
  baseUrl: string,
  apiKey: string,
  extraHeaders?: Record<string, string>,
  signal?: AbortSignal,
): Promise<CatalogModel[]> {
  const key = apiKey.trim()
  if (!key) throw new Error('请先填写 API 密钥')
  const url = `${baseUrl.trim().replace(/\/+$/, '')}/models`
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${key}`,
    ...(extraHeaders ?? {}),
  }
  return withTimeout(TEST_TIMEOUT_MS, signal, async (sig) => {
    const res = await fetch(url, { method: 'GET', headers, signal: sig })
    if (!res.ok) {
      let detail = ''
      try {
        const txt = await res.text()
        try {
          const j = JSON.parse(txt)
          detail = j?.error?.message ?? j?.message ?? txt
        } catch {
          detail = txt
        }
      } catch {
        /* ignore */
      }
      detail = String(detail || '').slice(0, 200)
      throw new Error(`请求失败（HTTP ${res.status}）${detail ? '：' + detail : ''}`)
    }
    return parseModelList(await res.json())
  })
}
