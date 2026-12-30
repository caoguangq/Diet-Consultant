import type { ChatMessage, ProviderConfig } from '../types'

export class AiError extends Error {
  status?: number
  timeout?: boolean
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'AiError'
    this.status = status
  }
}

export const CHAT_TIMEOUT_MS = 90_000
export const TEST_TIMEOUT_MS = 15_000

function timeoutError(timeoutMs: number): AiError {
  const err = new AiError(`请求超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络后重试`)
  err.timeout = true
  return err
}

/**
 * 给异步请求加超时，同时合并调用方的 signal。
 * - 超时：抛 AiError（timeout = true），中文提示
 * - 调用方主动 abort：原样抛出 AbortError（或调用方 reason）
 * 监听器与计时器在结束时都会清理，不会泄漏。
 */
export async function withTimeout<T>(
  timeoutMs: number,
  userSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  let timedOut = false
  const onUserAbort = () => controller.abort()
  let signal: AbortSignal
  const anyFn = (AbortSignal as any)?.any
  if (userSignal && typeof anyFn === 'function') {
    signal = anyFn.call(AbortSignal, [userSignal, controller.signal]) as AbortSignal
  } else {
    if (userSignal) {
      if (userSignal.aborted) controller.abort()
      else userSignal.addEventListener('abort', onUserAbort, { once: true })
    }
    signal = controller.signal
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    return await run(signal)
  } catch (e) {
    if (timedOut) throw timeoutError(timeoutMs)
    throw e
  } finally {
    clearTimeout(timer)
    if (userSignal) userSignal.removeEventListener('abort', onUserAbort)
  }
}

export type SendOptions = {
  provider: ProviderConfig
  system: string
  messages: ChatMessage[]
  onDelta?: (text: string) => void
  onThinking?: (text: string) => void
  signal?: AbortSignal
  /** Command Code 同一段对话复用同一值；不传或空白时自动生成新值 */
  sessionId?: string
}

export function messagesUrl(baseUrl: string): string {
  const b = baseUrl.trim().replace(/\/+$/, '')
  return b.endsWith('/messages') ? b : `${b}/messages`
}

export function chatCompletionsUrl(baseUrl: string): string {
  const b = baseUrl.trim().replace(/\/+$/, '')
  return b.endsWith('/chat/completions') ? b : `${b}/chat/completions`
}

export function isAnthropicOfficial(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.anthropic.com'
  } catch {
    return false
  }
}

export function isCommandCodeProvider(provider: Pick<ProviderConfig, 'baseUrl'>): boolean {
  try {
    const host = new URL(provider.baseUrl.trim()).hostname.toLowerCase()
    return host === 'api.commandcode.ai' || host.endsWith('.commandcode.ai')
  } catch {
    return false
  }
}

export function newSessionId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function requestUrl(provider: ProviderConfig): string {
  return provider.apiFormat === 'openai' ? chatCompletionsUrl(provider.baseUrl) : messagesUrl(provider.baseUrl)
}

export function splitDataUrl(dataUrl: string): { mediaType: string; data: string } | null {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl)
  return m ? { mediaType: m[1], data: m[2] } : null
}

type AnthropicMessage = { role: 'user' | 'assistant'; content: any }

export function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const cleaned = messages.filter((m) => !(m.role === 'assistant' && m.isError))
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].role === 'assistant') cleaned.pop()

  const out: AnthropicMessage[] = []
  const toParts = (content: string | any[]): any[] => {
    if (Array.isArray(content)) return [...content]
    return content.trim() ? [{ type: 'text', text: content }] : []
  }
  for (const m of cleaned) {
    if (m.role === 'assistant') {
      const text = m.text.trim()
      if (!text) continue
      const last = out[out.length - 1]
      if (last && last.role === 'assistant') {
        if (typeof last.content === 'string') last.content += '\n\n' + text
        else last.content = [...toParts(last.content), { type: 'text', text }]
      } else {
        out.push({ role: 'assistant', content: text })
      }
    } else {
      let content: string | any[]
      if (!m.images || m.images.length === 0) {
        content = m.text
      } else {
        const parts: any[] = []
        for (const img of m.images) {
          const p = splitDataUrl(img)
          if (p) parts.push({ type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } })
        }
        if (m.text.trim()) parts.push({ type: 'text', text: m.text })
        content = parts
      }
      const last = out[out.length - 1]
      if (last && last.role === 'user') {
        if (typeof last.content === 'string' && typeof content === 'string') {
          last.content += '\n\n' + content
        } else {
          // 相邻同角色消息必须合并成一条，否则上游会返回 400
          last.content = [...toParts(last.content), ...toParts(content)]
        }
      } else {
        out.push({ role: 'user', content })
      }
    }
  }
  while (out.length > 0 && out[0].role !== 'user') out.shift()
  return out
}

export function toOpenAIMessages(messages: ChatMessage[], system: string): { role: string; content: any }[] {
  const cleaned = messages.filter((m) => !(m.role === 'assistant' && m.isError))
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].role === 'assistant') cleaned.pop()
  const out: { role: string; content: any }[] = [{ role: 'system', content: system }]
  for (const m of cleaned) {
    if (m.role === 'assistant') {
      if (m.text.trim()) out.push({ role: 'assistant', content: m.text })
    } else if (!m.images || m.images.length === 0) {
      out.push({ role: 'user', content: m.text })
    } else {
      const parts: any[] = []
      if (m.text.trim()) parts.push({ type: 'text', text: m.text })
      for (const img of m.images) {
        if (splitDataUrl(img)) parts.push({ type: 'image_url', image_url: { url: img } })
      }
      out.push({ role: 'user', content: parts })
    }
  }
  return out
}

export function buildOpenAIBody(
  provider: ProviderConfig,
  system: string,
  messages: ChatMessage[],
  stream: boolean,
  maxTokens = 4096,
): Record<string, unknown> {
  return {
    model: provider.model,
    max_tokens: maxTokens,
    stream,
    messages: toOpenAIMessages(messages, system),
  }
}

export function buildAnthropicBody(
  provider: ProviderConfig,
  system: string,
  messages: ChatMessage[],
  stream: boolean,
  maxTokens = 4096,
): Record<string, unknown> {
  return {
    model: provider.model,
    max_tokens: maxTokens,
    stream,
    system,
    messages: toAnthropicMessages(messages),
  }
}

// 不发送 anthropic-version：浏览器跨域请求的预检（CORS preflight）里它不在
// chh 的 Access-Control-Allow-Headers 白名单内，会导致 fetch 直接报 NetworkError。
// 实测 chh 不带这个请求头也能正常响应。
// Anthropic 官方接口：用 x-api-key，并带上官方要求的版本头与浏览器直连头。
// OpenAI 格式接口：统一 Authorization Bearer。
function headersFor(provider: ProviderConfig, sessionId?: string): Record<string, string> {
  let base: Record<string, string>
  if (provider.apiFormat === 'openai') {
    base = { 'content-type': 'application/json', Authorization: `Bearer ${provider.apiKey}` }
  } else if (isAnthropicOfficial(provider.baseUrl)) {
    base = {
      'content-type': 'application/json',
      'x-api-key': provider.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    }
  } else {
    base = { 'content-type': 'application/json', Authorization: `Bearer ${provider.apiKey}` }
  }
  const extra = provider.extraHeaders ?? {}
  const hasSessionHeader = Object.keys(extra).some((k) => k.toLowerCase() === 'commandcode-session-id')
  if (isCommandCodeProvider(provider) && !hasSessionHeader) {
    base['CommandCode-Session-Id'] = sessionId?.trim() || newSessionId()
  }
  return { ...base, ...extra }
}

export function extractSseEvents(buffer: string): { events: string[]; rest: string } {
  const parts = buffer.replace(/\r\n/g, '\n').split('\n\n')
  const rest = parts.pop() ?? ''
  const events: string[] = []
  for (const part of parts) {
    for (const line of part.split('\n')) {
      const t = line.trim()
      if (t.startsWith('data:')) events.push(t.slice(5).trim())
    }
  }
  return { events, rest }
}

async function readError(res: Response): Promise<AiError> {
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
  return new AiError(`请求失败（HTTP ${res.status}）${detail ? '：' + detail : ''}`, res.status)
}

function bodyFor(provider: ProviderConfig, system: string, messages: ChatMessage[], stream: boolean): Record<string, unknown> {
  return provider.apiFormat === 'openai'
    ? buildOpenAIBody(provider, system, messages, stream)
    : buildAnthropicBody(provider, system, messages, stream)
}

function handleStreamEvent(provider: ProviderConfig, data: any, onDelta?: (t: string) => void, onThinking?: (t: string) => void): string {
  if (!data) return ''
  if (data.type === 'error' || data.error) {
    throw new AiError('上游返回错误：' + (data.error?.message ?? data.message ?? '未知错误'))
  }
  if (provider.apiFormat === 'openai') {
    const delta = data.choices?.[0]?.delta
    if (!delta) return ''
    if (typeof delta.reasoning_content === 'string') onThinking?.(delta.reasoning_content)
    if (typeof delta.content === 'string') {
      onDelta?.(delta.content)
      return delta.content
    }
    return ''
  }
  if (data.type === 'content_block_delta' && data.delta?.type === 'thinking_delta' && typeof data.delta.thinking === 'string') {
    onThinking?.(data.delta.thinking)
  }
  if (data.type === 'content_block_delta' && data.delta?.type === 'text_delta' && typeof data.delta.text === 'string') {
    onDelta?.(data.delta.text)
    return data.delta.text
  }
  return ''
}

async function requestStream(opts: SendOptions): Promise<string> {
  const { provider, system, messages, onDelta, onThinking, signal } = opts
  const res = await fetch(requestUrl(provider), {
    method: 'POST',
    headers: headersFor(provider, opts.sessionId),
    signal,
    body: JSON.stringify(bodyFor(provider, system, messages, true)),
  })
  if (!res.ok) throw await readError(res)
  if (!res.body) return ''

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const { events, rest } = extractSseEvents(buffer)
    buffer = rest
    for (const ev of events) {
      if (!ev || ev === '[DONE]') continue
      let data: any
      try {
        data = JSON.parse(ev)
      } catch {
        continue
      }
      full += handleStreamEvent(provider, data, onDelta, onThinking)
    }
  }
  return full
}

async function requestNonStream(opts: SendOptions): Promise<string> {
  const { provider, system, messages, onDelta, onThinking, signal } = opts
  const res = await fetch(requestUrl(provider), {
    method: 'POST',
    headers: headersFor(provider, opts.sessionId),
    signal,
    body: JSON.stringify(bodyFor(provider, system, messages, false)),
  })
  if (!res.ok) throw await readError(res)
  const data: any = await res.json()
  let text = ''
  if (provider.apiFormat === 'openai') {
    const msg = data?.choices?.[0]?.message
    if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content) onThinking?.(msg.reasoning_content)
    text = typeof msg?.content === 'string' ? msg.content : ''
  } else {
    const blocks: any[] = Array.isArray(data?.content) ? data.content : []
    const thinking = blocks.filter((b: any) => b?.type === 'thinking' && typeof b.thinking === 'string').map((b: any) => b.thinking).join('')
    if (thinking) onThinking?.(thinking)
    text = blocks.filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('')
  }
  if (!text.trim()) throw new AiError('上游返回了空内容，请检查模型名是否正确')
  onDelta?.(text)
  return text
}

export async function sendChat(opts: SendOptions): Promise<string> {
  const { provider } = opts
  if (!provider.baseUrl.trim()) throw new AiError('还没有填写接口地址，请到「设置」里检查。')
  if (!provider.apiKey.trim()) throw new AiError('还没有填写 API 密钥，请到「设置」里填写。')
  if (!provider.model.trim()) throw new AiError('还没有填写模型名，请到「设置」里填写。')
  if (toAnthropicMessages(opts.messages).length === 0) throw new AiError('没有可发送的消息')

  return withTimeout(CHAT_TIMEOUT_MS, opts.signal, async (signal) => {
    try {
      const text = await requestStream({ ...opts, signal })
      if (text) return text
    } catch (e: any) {
      if (e?.name === 'AbortError') throw e
      if (e instanceof AiError && e.status !== undefined) throw e
      if (e instanceof AiError && e.message.startsWith('上游返回错误')) throw e
      // 其它流式异常（非 SSE、连接中断等）退回非流式
    }
    return requestNonStream({ ...opts, signal })
  })
}

export async function testConnection(provider: ProviderConfig): Promise<{ ok: boolean; ms: number; message: string }> {
  const start = Date.now()
  try {
    return await withTimeout(TEST_TIMEOUT_MS, undefined, async (signal) => {
      let body: Record<string, unknown>
      if (provider.apiFormat === 'openai') {
        body = {
          model: provider.model,
          max_tokens: 16,
          messages: [
            { role: 'system', content: '你是助手' },
            { role: 'user', content: '回复 ok' },
          ],
        }
      } else {
        body = {
          model: provider.model,
          max_tokens: 16,
          system: '你是助手',
          messages: [{ role: 'user', content: '回复 ok' }],
        }
      }
      const res = await fetch(requestUrl(provider), {
        method: 'POST',
        headers: headersFor(provider),
        signal,
        body: JSON.stringify(body),
      })
      const ms = Date.now() - start
      if (!res.ok) {
        const err = await readError(res)
        return { ok: false, ms, message: err.message }
      }
      const data: any = await res.json()
      let text = ''
      if (provider.apiFormat === 'openai') {
        text = typeof data?.choices?.[0]?.message?.content === 'string' ? data.choices[0].message.content : ''
      } else {
        text = Array.isArray(data?.content)
          ? data.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('')
          : ''
      }
      if (!text.trim()) return { ok: false, ms, message: '连接成功但返回为空，请检查模型名' }
      return { ok: true, ms, message: `连接成功（${ms} ms）` }
    })
  } catch (e: any) {
    return { ok: false, ms: Date.now() - start, message: `连接失败：${e?.message ?? '网络错误'}` }
  }
}
