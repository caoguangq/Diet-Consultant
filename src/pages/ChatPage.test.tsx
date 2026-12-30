// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import ChatPage from './ChatPage'
import { getOne, resetDb } from '../services/db'
import { saveProviders } from '../services/recordService'
import type { ChatDoc } from '../types'

const PROVIDER = {
  id: 'chh', name: 'chh', apiFormat: 'anthropic' as const,
  baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'test-model',
}

function sseResponse(text: string) {
  const enc = new TextEncoder()
  const chunk = JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text } })
  const sse = `event: content_block_delta\ndata: ${chunk}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(enc.encode(sse))
      c.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

beforeEach(async () => {
  await resetDb()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function waitLoaded() {
  await waitFor(async () => {
    const doc = await getOne<ChatDoc>('chat', 'current')
    expect(doc).toBeTruthy()
  })
}

describe('ChatPage', () => {
  it('快速连续提交只发送一次，未配置密钥时恢复输入内容', async () => {
    render(<ChatPage />)
    await waitLoaded()
    const ta = screen.getByPlaceholderText('说点什么…') as HTMLTextAreaElement
    fireEvent.change(ta, { target: { value: '你好' } })
    fireEvent.keyDown(ta, { key: 'Enter' })
    fireEvent.keyDown(ta, { key: 'Enter' })

    await waitFor(() => {
      expect(document.querySelectorAll('.error-bubble').length).toBe(1)
    })

    const userBubbles = document.querySelectorAll('.user-bubble')
    expect(userBubbles.length).toBe(1)
    expect(userBubbles[0].textContent).toBe('你好')
    expect(document.querySelectorAll('.error-bubble').length).toBe(1)
    expect(document.querySelector('.error-bubble')?.textContent).toBe(
      '还没有激活默认模型。请到「设置 → AI 模型」里粘贴一次 API 密钥。',
    )
    await waitFor(() => {
      expect(ta.value).toBe('你好')
    })
    // 等待 no-key 路径与持久化副作用稳定
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(document.querySelectorAll('.user-bubble').length).toBe(1)
    expect(document.querySelectorAll('.error-bubble').length).toBe(1)
  })

  it('请求失败后恢复输入，点「重试」移除错误气泡并重发上一条用户消息', async () => {
    await saveProviders([PROVIDER])
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 }))
      .mockResolvedValueOnce(sseResponse('好的，已收到。'))
    vi.stubGlobal('fetch', fetchMock)

    render(<ChatPage />)
    await waitLoaded()
    const ta = screen.getByPlaceholderText('说点什么…') as HTMLTextAreaElement
    fireEvent.change(ta, { target: { value: '你好' } })
    fireEvent.keyDown(ta, { key: 'Enter' })

    await waitFor(() => {
      expect(document.querySelector('.error-bubble')?.textContent).toContain('出错：')
    })
    expect(document.querySelector('.error-bubble')?.textContent).toContain('HTTP 500')
    await waitFor(() => expect(ta.value).toBe('你好'))

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(document.querySelectorAll('.error-bubble').length).toBe(0)
      expect(document.querySelectorAll('.assistant-bubble')[0]?.textContent).toContain('好的，已收到。')
    })
    expect(document.querySelectorAll('.user-bubble').length).toBe(1)
    expect(document.querySelectorAll('.user-bubble')[0].textContent).toBe('你好')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(ta.value).toBe('')
  })

  it('卸载时中止在途请求并把当前消息落盘', async () => {
    await saveProviders([PROVIDER])
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      const sig = init?.signal
      if (sig?.aborted) fail()
      else sig?.addEventListener('abort', fail, { once: true })
    }))
    vi.stubGlobal('fetch', fetchMock)

    const { unmount } = render(<ChatPage />)
    await waitLoaded()
    const ta = screen.getByPlaceholderText('说点什么…')
    fireEvent.change(ta, { target: { value: '在吗' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const signal = (fetchMock.mock.calls[0] as any)[1].signal as AbortSignal
    expect(signal.aborted).toBe(false)

    unmount()
    expect(signal.aborted).toBe(true)
    await waitFor(async () => {
      const doc = await getOne<ChatDoc>('chat', 'current')
      const msgs = doc?.messages ?? []
      expect(msgs.some((m) => m.role === 'user' && m.text === '在吗')).toBe(true)
      expect(msgs[msgs.length - 1].role).toBe('assistant')
    })
  })

  it('Command Code 同一段对话复用 sessionId，清空后更换', async () => {
    const provider = { ...PROVIDER, baseUrl: 'https://api.commandcode.ai/provider/v1' }
    await saveProviders([provider])
    const fetchMock = vi.fn(async () => sseResponse('收到。'))
    vi.stubGlobal('fetch', fetchMock)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<ChatPage />)
    await waitLoaded()
    const ta = screen.getByPlaceholderText('说点什么…') as HTMLTextAreaElement
    fireEvent.change(ta, { target: { value: '第一句' } })
    fireEvent.keyDown(ta, { key: 'Enter' })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(document.querySelectorAll('.assistant-bubble').length).toBe(1))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    fireEvent.change(ta, { target: { value: '第二句' } })
    fireEvent.keyDown(ta, { key: 'Enter' })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const h1 = (fetchMock.mock.calls[0] as any)[1].headers['CommandCode-Session-Id']
    const h2 = (fetchMock.mock.calls[1] as any)[1].headers['CommandCode-Session-Id']
    expect(h1).toBeTruthy()
    expect(h2).toBe(h1)
    await waitFor(async () => {
      const doc = await getOne<ChatDoc>('chat', 'current')
      expect(doc?.sessionId).toBe(h1)
    })
    fireEvent.click(screen.getByRole('button', { name: '清空对话' }))
    await waitFor(async () => {
      const doc = await getOne<ChatDoc>('chat', 'current')
      expect(doc?.messages).toEqual([])
      expect(doc?.sessionId).toBeTruthy()
      expect(doc?.sessionId).not.toBe(h1)
    })
    confirmSpy.mockRestore()
  })
})
