import { describe, it, expect } from 'vitest'
import { PROVIDER_PRESETS, applyPreset, detectPreset, parseExtraHeaders, formatExtraHeaders } from './providerPresets'
import type { ProviderConfig } from '../types'

const base: ProviderConfig = { id: 'x', name: '', apiFormat: 'anthropic', baseUrl: '', apiKey: '', model: '' }

describe('providerPresets', () => {
  it('预设顺序与 applyPreset 各服务商字段', () => {
    expect(PROVIDER_PRESETS.map((p) => p.key)).toEqual(['commandcode', 'anthropic', 'deepseek', 'custom'])

    const cc = applyPreset({ ...base, apiKey: 'k' }, 'commandcode')
    expect(cc).toMatchObject({
      id: 'x', apiKey: 'k', name: 'Command Code', apiFormat: 'anthropic',
      baseUrl: 'https://api.commandcode.ai/provider/v1', model: 'deepseek/deepseek-v4.1-flash',
    })
    expect(applyPreset(base, 'anthropic')).toMatchObject({
      name: 'Claude 官方', apiFormat: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-opus-5-5',
    })
    expect(applyPreset(base, 'deepseek')).toMatchObject({
      name: 'DeepSeek 官方', apiFormat: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat',
    })
  })

  it('custom 保留已有字段', () => {
    const cur: ProviderConfig = { id: 'x', name: '我的', apiFormat: 'openai', baseUrl: 'https://my/v1', apiKey: 'k', model: 'm' }
    expect(applyPreset(cur, 'custom')).toEqual(cur)
  })

  it('detectPreset 按地址匹配并容忍尾斜杠与空白', () => {
    expect(detectPreset({ baseUrl: 'https://api.commandcode.ai/provider/v1/' })).toBe('commandcode')
    expect(detectPreset({ baseUrl: ' https://api.anthropic.com/v1 ' })).toBe('anthropic')
    expect(detectPreset({ baseUrl: 'https://api.deepseek.com/v1' })).toBe('deepseek')
    expect(detectPreset({ baseUrl: 'https://other.example/v1' })).toBe('custom')
  })

  it('parseExtraHeaders 解析多行与含冒号的值，非法行报错', () => {
    expect(parseExtraHeaders('')).toEqual({ headers: {} })
    expect(parseExtraHeaders('X-Test: abc\nAuthorization-Extra: a:b\n\n')).toEqual({
      headers: { 'X-Test': 'abc', 'Authorization-Extra': 'a:b' },
    })
    expect(parseExtraHeaders('badline').error).toBeTruthy()
    expect(parseExtraHeaders(': value').error).toBeTruthy()
    expect(parseExtraHeaders('Bad Name: x').error).toBeTruthy()
  })

  it('formatExtraHeaders 按 key 排序并可与 parseExtraHeaders 往返', () => {
    expect(formatExtraHeaders({ B: '2', A: '1' })).toBe('A: 1\nB: 2')
    expect(formatExtraHeaders(undefined)).toBe('')
    const text = 'A: 1\nB: x:y'
    const parsed = parseExtraHeaders(text)
    expect(parsed.error).toBeUndefined()
    expect(formatExtraHeaders(parsed.headers)).toBe(text)
  })
})
