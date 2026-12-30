import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  AiError, buildAnthropicBody, buildOpenAIBody, chatCompletionsUrl, extractSseEvents, isCommandCodeProvider, messagesUrl, newSessionId, requestUrl, sendChat, splitDataUrl, testConnection, toAnthropicMessages, toOpenAIMessages, withTimeout,
} from './aiClient'
import type { ChatMessage, ProviderConfig } from '../types'

const provider: ProviderConfig = {
  id: 'chh', name: 'chh', apiFormat: 'anthropic',
  baseUrl: 'https://api.commandcode.ai/provider/v1', apiKey: 'test-key', model: 'deepseek/deepseek-v4.1-flash',
}

function sseResponse(text: string) {
  const enc = new TextEncoder()
  const stream = new ReadableStream({
    start(c) {
      // 故意拆成两段模拟网络分片
      const mid = Math.floor(text.length / 2)
      c.enqueue(enc.encode(text.slice(0, mid)))
      c.enqueue(enc.encode(text.slice(mid)))
      c.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

afterEach(() => { vi.unstubAllGlobals() })

describe('aiClient 工具函数', () => {
  it('messagesUrl 处理尾斜杠与已含 /messages', () => {
    expect(messagesUrl('https://a/v1/')).toBe('https://a/v1/messages')
    expect(messagesUrl('https://a/v1/messages')).toBe('https://a/v1/messages')
  })

  it('splitDataUrl 解析 base64 图片', () => {
    expect(splitDataUrl('data:image/jpeg;base64,AAAA')).toEqual({ mediaType: 'image/jpeg', data: 'AAAA' })
    expect(splitDataUrl('https://x/y.png')).toBeNull()
  })

  it('toAnthropicMessages 过滤错误消息、丢弃末尾 assistant、映射图片', () => {
    const msgs: ChatMessage[] = [
      { role: 'user', text: '看这张图', images: ['data:image/jpeg;base64,AAAA'], time: 1 },
      { role: 'assistant', text: '出错了', time: 2, isError: true },
      { role: 'assistant', text: '好的', time: 3 },
      { role: 'assistant', text: '还在流式', time: 4 },
    ]
    const out = toAnthropicMessages(msgs)
    expect(out.length).toBe(1)
    expect(out[0].role).toBe('user')
    expect(out[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } })
    expect(out[0].content[1]).toEqual({ type: 'text', text: '看这张图' })
  })

  it('toAnthropicMessages：带图 user 后接文本 user 合并为一条 user turn，图片数据完整', () => {
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const img = `data:image/png;base64,${data}`
    const msgs: ChatMessage[] = [
      { role: 'user', text: '看这张图', images: [img], time: 1 },
      { role: 'user', text: '补充：这是午餐', time: 2 },
      { role: 'assistant', text: '收到', time: 3 },
      { role: 'user', text: '谢谢', time: 4 },
    ]
    const out = toAnthropicMessages(msgs)
    expect(out.length).toBe(3)
    expect(out[0].role).toBe('user')
    expect(out[0].content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
      { type: 'text', text: '看这张图' },
      { type: 'text', text: '补充：这是午餐' },
    ])
    expect(out[1]).toEqual({ role: 'assistant', content: '收到' })
    expect(out[2]).toEqual({ role: 'user', content: '谢谢' })
  })

  it('toAnthropicMessages：文本 user 后接带图 user 也合并为数组', () => {
    const out = toAnthropicMessages([
      { role: 'user', text: '前一句', time: 1 },
      { role: 'user', text: '看图', images: ['data:image/jpeg;base64,AAAA'], time: 2 },
    ])
    expect(out).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: '前一句' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
          { type: 'text', text: '看图' },
        ],
      },
    ])
  })

  it('toAnthropicMessages：相邻纯文本 user 仍以换行合并为字符串', () => {
    const out = toAnthropicMessages([
      { role: 'user', text: '第一句', time: 1 },
      { role: 'user', text: '第二句', time: 2 },
    ])
    expect(out).toEqual([{ role: 'user', content: '第一句\n\n第二句' }])
  })

  it('buildAnthropicBody 携带模型、system、stream 字段', () => {
    const body = buildAnthropicBody(provider, '系统', [{ role: 'user', text: 'hi', time: 1 }], true) as any
    expect(body.model).toBe('deepseek/deepseek-v4.1-flash')
    expect(body.stream).toBe(true)
    expect(body.system).toBe('系统')
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }])
  })

  it('extractSseEvents 处理 CRLF 和残留缓冲', () => {
    const { events, rest } = extractSseEvents('event: a\r\ndata: {"x":1}\r\n\r\ndata: {"y":')
    expect(events).toEqual(['{"x":1}'])
    expect(rest).toBe('data: {"y":')
  })
})

describe('sendChat', () => {
  it('流式：text_delta 进正文，thinking_delta 单独回调且不混入正文', async () => {
    const sse = [
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"想一想"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"再说"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"！"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join('')
    const fetchMock = vi.fn(async () => sseResponse(sse))
    vi.stubGlobal('fetch', fetchMock)
    const deltas: string[] = []
    const thinkings: string[] = []
    const out = await sendChat({
      provider, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }],
      onDelta: (t) => deltas.push(t),
      onThinking: (t) => thinkings.push(t),
    })
    expect(out).toBe('你好！')
    expect(deltas).toEqual(['你好', '！'])
    expect(thinkings).toEqual(['想一想', '再说'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as any
    expect(url).toBe('https://api.commandcode.ai/provider/v1/messages')
    expect(init.headers.Authorization).toBe('Bearer test-key')
    // chh 的 CORS 白名单不含 anthropic-version，带上会被浏览器预检拦截
    expect(init.headers['anthropic-version']).toBeUndefined()
  })

  it('流式无文本时退回非流式，且只取 text 块', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"content":[]}', { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: '非流式结果' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const deltas: string[] = []
    const thinkings: string[] = []
    const out = await sendChat({
      provider, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }],
      onDelta: (t) => deltas.push(t),
      onThinking: (t) => thinkings.push(t),
    })
    expect(out).toBe('非流式结果')
    expect(deltas).toEqual(['非流式结果'])
    expect(thinkings).toEqual(['x'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const secondBody = JSON.parse((fetchMock.mock.calls[1] as any)[1].body)
    expect(secondBody.stream).toBe(false)
  })

  it('HTTP 错误抛出 AiError 并带状态码与上游信息', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'bad model' } }), { status: 400 })))
    await expect(sendChat({ provider, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }] }))
      .rejects.toMatchObject({ message: expect.stringContaining('HTTP 400'), status: 400 })
  })

  it('缺少密钥时直接抛 AiError，不发请求', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(sendChat({ provider: { ...provider, apiKey: '' }, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }] }))
      .rejects.toBeInstanceOf(AiError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('testConnection', () => {
  it('成功时返回 ok 与耗时', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), { status: 200 })))
    const r = await testConnection(provider)
    expect(r.ok).toBe(true)
    expect(r.message).toContain('连接成功')
  })
  it('失败时返回 ok=false 与原因', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'invalid key' } }), { status: 401 })))
    const r = await testConnection(provider)
    expect(r.ok).toBe(false)
    expect(r.message).toContain('HTTP 401')
  })
})

describe('请求超时', () => {
  function hangingFetch() {
    return vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const fail = () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))
      const sig = init?.signal
      if (sig?.aborted) fail()
      else sig?.addEventListener('abort', fail, { once: true })
    }))
  }

  afterEach(() => { vi.useRealTimers() })

  it('sendChat 90 秒超时抛中文 AiError', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', hangingFetch())
    const p = sendChat({ provider, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }] })
    const result = p.then(() => null, (e) => e)
    await vi.advanceTimersByTimeAsync(90_000)
    const err = await result
    expect(err).toBeInstanceOf(AiError)
    expect(err.message).toContain('请求超时（90 秒）')
    expect(err.message).toContain('请检查网络后重试')
  })

  it('用户主动中止仍抛 AbortError，不转成超时错误', async () => {
    vi.stubGlobal('fetch', hangingFetch())
    const ctrl = new AbortController()
    const p = sendChat({ provider, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }], signal: ctrl.signal })
    const result = p.then(() => null, (e) => e)
    ctrl.abort()
    const err = await result
    expect(err?.name).toBe('AbortError')
    expect(err).not.toBeInstanceOf(AiError)
  })

  it('testConnection 15 秒超时返回失败原因', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', hangingFetch())
    const p = testConnection(provider)
    await vi.advanceTimersByTimeAsync(15_000)
    const r = await p
    expect(r.ok).toBe(false)
    expect(r.message).toContain('请求超时（15 秒）')
  })

  it('withTimeout 正常返回结果并清理计时器', async () => {
    const out = await withTimeout(1000, undefined, async () => 'ok')
    expect(out).toBe('ok')
  })
})


describe('OpenAI 兼容格式', () => {
  const openai: ProviderConfig = {
    id: 'ds', name: 'DeepSeek', apiFormat: 'openai',
    baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', model: 'deepseek-chat',
  }

  it('URL 与请求体：system 消息、图片转 image_url', () => {
    expect(chatCompletionsUrl('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1/chat/completions')
    expect(chatCompletionsUrl('https://a/v1/chat/completions')).toBe('https://a/v1/chat/completions')
    expect(requestUrl(openai)).toBe('https://api.deepseek.com/v1/chat/completions')
    const body = buildOpenAIBody(openai, '系统提示', [
      { role: 'user', text: '看图', images: ['data:image/jpeg;base64,AAAA'], time: 1 },
      { role: 'assistant', text: '看到了', time: 2 },
    ], true) as any
    expect(body.model).toBe('deepseek-chat')
    expect(body.stream).toBe(true)
    expect(body.messages[0]).toEqual({ role: 'system', content: '系统提示' })
    expect(body.messages[1].content).toEqual([
      { type: 'text', text: '看图' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
    ])
    expect(toOpenAIMessages([{ role: 'user', text: '纯文本', time: 1 }], 's').at(-1)).toEqual({ role: 'user', content: '纯文本' })
  })

  it('流式解析 delta.content 与 delta.reasoning_content', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_content":"先想一想"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"！"}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('')
    const fetchMock = vi.fn(async () => sseResponse(sse))
    vi.stubGlobal('fetch', fetchMock)
    const deltas: string[] = []
    const thinkings: string[] = []
    const out = await sendChat({
      provider: openai, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }],
      onDelta: (t) => deltas.push(t), onThinking: (t) => thinkings.push(t),
    })
    expect(out).toBe('你好！')
    expect(deltas).toEqual(['你好', '！'])
    expect(thinkings).toEqual(['先想一想'])
    const [url, init] = fetchMock.mock.calls[0] as any
    expect(url).toBe('https://api.deepseek.com/v1/chat/completions')
    expect(init.headers.Authorization).toBe('Bearer sk-test')
    expect(JSON.parse(init.body).stream).toBe(true)
  })

  it('流式无内容时退回非流式，解析 choices[0].message', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('not sse', { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '非流式', reasoning_content: '思路' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const deltas: string[] = []
    const thinkings: string[] = []
    const out = await sendChat({
      provider: openai, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }],
      onDelta: (t) => deltas.push(t), onThinking: (t) => thinkings.push(t),
    })
    expect(out).toBe('非流式')
    expect(deltas).toEqual(['非流式'])
    expect(thinkings).toEqual(['思路'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('testConnection 走 /chat/completions', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const r = await testConnection(openai)
    expect(r.ok).toBe(true)
    expect((fetchMock.mock.calls[0] as any)[0]).toBe('https://api.deepseek.com/v1/chat/completions')
  })
})

describe('Anthropic 官方请求头', () => {
  const official: ProviderConfig = {
    id: 'claude', name: 'Claude 官方', apiFormat: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk-ant-test', model: 'claude-opus-5-5',
  }

  it('使用 x-api-key、版本头与浏览器直连头，不发送 Authorization', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: 'ok' }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const r = await testConnection(official)
    expect(r.ok).toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as any
    expect(url).toBe('https://api.anthropic.com/v1/messages')
    expect(init.headers['x-api-key']).toBe('sk-ant-test')
    expect(init.headers['anthropic-version']).toBe('2023-06-01')
    expect(init.headers['anthropic-dangerous-direct-browser-access']).toBe('true')
    expect(init.headers.Authorization).toBeUndefined()
  })
})

describe('Command Code 会话请求头', () => {
  const sseOk = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'

  it('isCommandCodeProvider 按 host 判断', () => {
    expect(isCommandCodeProvider({ baseUrl: 'https://api.commandcode.ai/provider/v1' })).toBe(true)
    expect(isCommandCodeProvider({ baseUrl: 'https://foo.commandcode.ai/v1' })).toBe(true)
    expect(isCommandCodeProvider({ baseUrl: 'https://api.deepseek.com/v1' })).toBe(false)
    expect(isCommandCodeProvider({ baseUrl: 'not a url' })).toBe(false)
  })

  it('newSessionId 生成非空可打印 ASCII 且不重复', () => {
    const a = newSessionId()
    const b = newSessionId()
    expect(a.length).toBeGreaterThan(0)
    expect(a.length).toBeLessThanOrEqual(256)
    expect(/^[\x20-\x7e]+$/.test(a)).toBe(true)
    expect(a).not.toBe(b)
  })

  it('sendChat 透传 sessionId；不传或空白时自动生成新值', async () => {
    const fetchMock = vi.fn(async () => sseResponse(sseOk))
    vi.stubGlobal('fetch', fetchMock)
    await sendChat({ provider, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }], sessionId: 'sess-1' })
    expect((fetchMock.mock.calls[0] as any)[1].headers['CommandCode-Session-Id']).toBe('sess-1')

    await sendChat({ provider, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }] })
    const h1 = (fetchMock.mock.calls[1] as any)[1].headers['CommandCode-Session-Id']
    await sendChat({ provider, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }], sessionId: '   ' })
    const h2 = (fetchMock.mock.calls[2] as any)[1].headers['CommandCode-Session-Id']
    expect(h1).toBeTruthy()
    expect(h2).toBeTruthy()
    expect(h1.trim()).toBe(h1)
    expect(h2).not.toBe(h1)
  })

  it('testConnection 也带会话头，且两次互不相同', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await testConnection(provider)
    await testConnection(provider)
    const h1 = (fetchMock.mock.calls[0] as any)[1].headers['CommandCode-Session-Id']
    const h2 = (fetchMock.mock.calls[1] as any)[1].headers['CommandCode-Session-Id']
    expect(h1).toBeTruthy()
    expect(h2).toBeTruthy()
    expect(h1).not.toBe(h2)
  })

  it('非 Command Code 服务商不发送该头', async () => {
    const fetchMock = vi.fn(async () => sseResponse('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'))
    vi.stubGlobal('fetch', fetchMock)
    const deepseek: ProviderConfig = { ...provider, baseUrl: 'https://api.deepseek.com/v1', apiFormat: 'openai' }
    await sendChat({ provider: deepseek, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }], sessionId: 'sess-1' })
    const headers = (fetchMock.mock.calls[0] as any)[1].headers
    expect(headers['CommandCode-Session-Id']).toBeUndefined()
  })

  it('用户 extraHeaders 显式同名头不被自动头覆盖', async () => {
    const fetchMock = vi.fn(async () => sseResponse(sseOk))
    vi.stubGlobal('fetch', fetchMock)
    const custom: ProviderConfig = { ...provider, extraHeaders: { 'commandcode-session-id': 'mine' } }
    await sendChat({ provider: custom, system: 's', messages: [{ role: 'user', text: 'hi', time: 1 }], sessionId: 'sess-1' })
    const headers = (fetchMock.mock.calls[0] as any)[1].headers
    expect(headers['commandcode-session-id']).toBe('mine')
    expect(Object.keys(headers).filter((k) => k.toLowerCase() === 'commandcode-session-id')).toEqual(['commandcode-session-id'])
  })
})
