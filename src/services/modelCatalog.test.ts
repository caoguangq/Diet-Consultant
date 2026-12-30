import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  fetchCommandCodeModels, formatForEndpoints, isModelSupported, parseModelList,
} from './modelCatalog'

afterEach(() => { vi.unstubAllGlobals() })

describe('parseModelList', () => {
  it('兼容 data / models / 裸数组三种形状并读取端点', () => {
    expect(parseModelList({ data: [{ id: 'a', supported_endpoints: ['/v1/messages'] }] }))
      .toEqual([{ id: 'a', endpoints: ['/v1/messages'] }])
    expect(parseModelList({ models: [{ name: 'b', supportedEndpoints: ['/v1/chat/completions'] }] }))
      .toEqual([{ id: 'b', endpoints: ['/v1/chat/completions'] }])
    expect(parseModelList([{ id: 'c' }])).toEqual([{ id: 'c', endpoints: [] }])
  })

  it('去重保留首个，容错非法输入', () => {
    expect(parseModelList([{ id: 'a', endpoints: ['/v1/messages'] }, { id: 'a', endpoints: ['/v1/chat/completions'] }, { id: '' }, null]))
      .toEqual([{ id: 'a', endpoints: ['/v1/messages'] }])
    expect(parseModelList(null)).toEqual([])
    expect(parseModelList({ data: 'bad' })).toEqual([])
  })
})

describe('formatForEndpoints / isModelSupported', () => {
  it('端点映射到接口格式', () => {
    expect(formatForEndpoints(['/v1/chat/completions'])).toBe('openai')
    expect(formatForEndpoints(['/v1/messages', '/v1/chat/completions'])).toBe('openai')
    expect(formatForEndpoints(['/v1/messages'])).toBe('anthropic')
    expect(formatForEndpoints(['/v1/responses'])).toBeNull()
    expect(formatForEndpoints([])).toBeNull()
  })

  it('缺省端点放行，仅 /responses 不支持', () => {
    expect(isModelSupported([])).toBe(true)
    expect(isModelSupported(['/v1/messages'])).toBe(true)
    expect(isModelSupported(['/v1/responses'])).toBe(false)
  })
})

describe('fetchCommandCodeModels', () => {
  it('GET /models 携带鉴权、Accept 与自定义头', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [{ id: 'gpt-5.4', supported_endpoints: ['/v1/chat/completions'] }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const out = await fetchCommandCodeModels('https://api.commandcode.ai/provider/v1/', 'k', { 'X-Test': 'abc' })
    expect(out).toEqual([{ id: 'gpt-5.4', endpoints: ['/v1/chat/completions'] }])
    const [url, init] = fetchMock.mock.calls[0] as any
    expect(url).toBe('https://api.commandcode.ai/provider/v1/models')
    expect(init.headers.Authorization).toBe('Bearer k')
    expect(init.headers.Accept).toBe('application/json')
    expect(init.headers['X-Test']).toBe('abc')
  })

  it('HTTP 错误与空密钥报错', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 })))
    await expect(fetchCommandCodeModels('https://api.commandcode.ai/provider/v1', 'k')).rejects.toThrow('请求失败（HTTP 401')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchCommandCodeModels('https://api.commandcode.ai/provider/v1', '   ')).rejects.toThrow('请先填写 API 密钥')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
