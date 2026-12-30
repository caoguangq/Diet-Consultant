import type { ProviderConfig } from '../types'

export type PresetKey = 'commandcode' | 'anthropic' | 'deepseek' | 'custom'

export type ProviderPreset = {
  key: PresetKey
  label: string
  patch: Partial<ProviderConfig>
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    key: 'commandcode',
    label: 'Command Code',
    patch: {
      name: 'Command Code',
      apiFormat: 'anthropic',
      baseUrl: 'https://api.commandcode.ai/provider/v1',
      model: 'deepseek/deepseek-v4.1-flash',
    },
  },
  {
    key: 'anthropic',
    label: 'Anthropic 官方',
    patch: {
      name: 'Claude 官方',
      apiFormat: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-opus-5-5',
    },
  },
  {
    key: 'deepseek',
    label: 'DeepSeek 官方',
    patch: {
      name: 'DeepSeek 官方',
      apiFormat: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    },
  },
  {
    key: 'custom',
    label: '自定义',
    patch: {},
  },
]

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

export function applyPreset(editing: ProviderConfig, key: PresetKey): ProviderConfig {
  const preset = PROVIDER_PRESETS.find((p) => p.key === key)
  return { ...editing, ...(preset?.patch ?? {}) }
}

export function detectPreset(p: Pick<ProviderConfig, 'baseUrl'>): PresetKey {
  const url = normalizeUrl(p.baseUrl)
  for (const preset of PROVIDER_PRESETS) {
    if (preset.key !== 'custom' && preset.patch.baseUrl && normalizeUrl(preset.patch.baseUrl) === url) {
      return preset.key
    }
  }
  return 'custom'
}

export function parseExtraHeaders(text: string): { headers: Record<string, string>; error?: string } {
  const headers: Record<string, string> = {}
  let error: string | undefined
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const idx = line.indexOf(':')
    const name = idx > 0 ? line.slice(0, idx).trim() : ''
    if (idx <= 0 || !/^[A-Za-z0-9-]+$/.test(name)) {
      if (!error) error = '自定义请求头格式应为 Name: value'
      continue
    }
    headers[name] = line.slice(idx + 1).trim()
  }
  return error ? { headers, error } : { headers }
}

export function formatExtraHeaders(headers?: Record<string, string>): string {
  if (!headers) return ''
  return Object.keys(headers)
    .sort()
    .map((name) => `${name}: ${headers[name]}`)
    .join('\n')
}
