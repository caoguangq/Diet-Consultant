import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  DEFAULT_TARGETS, getActiveProvider, getProfile, getTargets, listAllMeals, listMealsByDate, listWeights, saveDraft,
} from '../services/recordService'
import { getRulesText } from '../services/rulesService'
import { buildSystemPrompt } from '../services/promptBuilder'
import { newSessionId, sendChat } from '../services/aiClient'
import { parseReply } from '../services/replyParser'
import { fileToCompressedDataUrl } from '../services/image'
import { addDays, dateList, todayStr } from '../services/date'
import { buildDaySummaries, summarizeMeals } from '../services/statsService'
import { getOne, put } from '../services/db'
import { Markdown } from '../components/Markdown'
import { ThinkingPanel } from '../components/ThinkingPanel'
import { RecordCard } from '../components/RecordCard'
import { RecordDialog } from '../components/RecordDialog'
import type { ChatDoc, ChatMessage, RecordDraft, Targets } from '../types'

const QUICK: { label: string; prompt: string; fill?: boolean }[] = [
  { label: '今天吃什么', prompt: '今天吃什么？' },
  { label: '记一顿', prompt: '记一顿：', fill: true },
  { label: '记体重', prompt: '记体重：', fill: true },
  { label: '今天还差多少', prompt: '今天还差多少？' },
  { label: '本周复盘', prompt: '帮我做本周复盘。' },
]
const MAX_IMAGES = 4

export default function ChatPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loaded, setLoaded] = useState(false)
  const [input, setInput] = useState('')
  const [images, setImages] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [summary, setSummary] = useState({ kcal: 0, protein: 0 })
  const [targets, setTargets] = useState<Targets>(DEFAULT_TARGETS)
  const [editing, setEditing] = useState<{ draft: RecordDraft; index: number } | null>(null)
  const [toast, setToast] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const sendingRef = useRef(false)
  const messagesRef = useRef<ChatMessage[]>([])
  const loadedRef = useRef(false)
  const sessionIdRef = useRef<string>(newSessionId())
  const persistTimerRef = useRef<number | null>(null)
  const confirmingRef = useRef<Set<number>>(new Set())
  const toastTimerRef = useRef<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const refreshSummary = useCallback(async () => {
    const [meals, ts] = await Promise.all([listMealsByDate(todayStr()), getTargets()])
    setSummary(summarizeMeals(meals))
    setTargets(ts)
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const doc = await getOne<ChatDoc>('chat', 'current')
        if (cancelled) return
        if (doc?.sessionId) sessionIdRef.current = doc.sessionId
        const initial = doc?.messages ?? []
        messagesRef.current = initial
        setMessages(initial)
        await refreshSummary()
      } catch {
        /* 读取失败时仍进入可用状态 */
      }
      if (cancelled) return
      loadedRef.current = true
      setLoaded(true)
    })()
    return () => { cancelled = true }
  }, [refreshSummary])

  // 流式生成期间最多每 800ms 落盘一次；非生成状态与生成结束时立即落盘
  useEffect(() => {
    messagesRef.current = messages
    if (!loaded) return
    if (!sending) {
      if (persistTimerRef.current != null) {
        window.clearTimeout(persistTimerRef.current)
        persistTimerRef.current = null
      }
      void put('chat', { id: 'current', messages, sessionId: sessionIdRef.current } satisfies ChatDoc).catch(() => {})
      return
    }
    if (persistTimerRef.current != null) return
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null
      void put('chat', { id: 'current', messages: messagesRef.current, sessionId: sessionIdRef.current } satisfies ChatDoc).catch(() => {})
    }, 800)
  }, [messages, loaded, sending])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight })
    else el.scrollTop = el.scrollHeight
  }, [messages, sending])

  useEffect(() => {
    const onFocus = () => { void refreshSummary() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshSummary])

  useEffect(() => () => {
    abortRef.current?.abort()
    if (persistTimerRef.current != null) {
      window.clearTimeout(persistTimerRef.current)
      persistTimerRef.current = null
    }
    if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current)
    if (loadedRef.current) {
      void put('chat', { id: 'current', messages: messagesRef.current, sessionId: sessionIdRef.current } satisfies ChatDoc).catch(() => {})
    }
  }, [])

  function flash(msg: string) {
    setToast(msg)
    if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null
      setToast('')
    }, 1800)
  }

  async function onPickImages(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return
    const room = MAX_IMAGES - images.length
    if (room <= 0) return flash(`最多添加 ${MAX_IMAGES} 张图片`)
    const picked: string[] = []
    for (const f of files.slice(0, room)) {
      try {
        picked.push(await fileToCompressedDataUrl(f))
      } catch {
        flash('有图片处理失败，已跳过')
      }
    }
    setImages((prev) => [...prev, ...picked].slice(0, MAX_IMAGES))
    if (files.length > room) flash(`最多添加 ${MAX_IMAGES} 张图片`)
  }

  async function send(textArg?: string, imagesArg?: string[], baseMessages?: ChatMessage[]) {
    if (sendingRef.current) return
    const text = (textArg ?? input).trim()
    const imgs = [...(imagesArg ?? images)]
    if (!text && imgs.length === 0) return
    sendingRef.current = true
    setInput('')
    setImages([])

    const restoreComposer = () => {
      if (text) setInput((cur) => (cur === '' ? text : cur))
      if (imgs.length) setImages((cur) => (cur.length === 0 ? imgs : cur))
    }
    const pushMessages = (next: ChatMessage[]) => {
      messagesRef.current = next
      setMessages(next)
    }

    const userMsg: ChatMessage = { role: 'user', text, time: Date.now(), ...(imgs.length ? { images: imgs } : {}) }
    const history: ChatMessage[] = [...(baseMessages ?? messagesRef.current), userMsg]
    pushMessages(history)

    try {
      const provider = await getActiveProvider()
      if (!provider || !provider.apiKey.trim()) {
        restoreComposer()
        pushMessages([
          ...history,
          { role: 'assistant', text: '还没有激活默认模型。请到「设置 → AI 模型」里粘贴一次 API 密钥。', time: Date.now(), isError: true },
        ])
        return
      }

      setSending(true)
      pushMessages([...history, { role: 'assistant', text: '', time: Date.now() }])
      const controller = new AbortController()
      abortRef.current = controller
      try {
        const today = todayStr()
        const [rulesText, allMeals, weights, profile] = await Promise.all([getRulesText(), listAllMeals(), listWeights(), getProfile()])
        const last7 = buildDaySummaries(allMeals, dateList(addDays(today, -6), today))
        const todayMeals = allMeals.filter((m) => m.date === today)
        const system = buildSystemPrompt(rulesText, { today, todayMeals, weights, last7, targets, targetWeightKg: profile.targetWeightKg })

        const raw = await sendChat({
          provider,
          system,
          messages: history.slice(-30),
          sessionId: sessionIdRef.current,
          signal: controller.signal,
          onDelta: (delta) => {
            setMessages((prev) =>
              prev.map((m, i) => (i === prev.length - 1 && m.role === 'assistant' ? { ...m, text: m.text + delta } : m)),
            )
          },
          onThinking: (delta) => {
            setMessages((prev) =>
              prev.map((m, i) =>
                i === prev.length - 1 && m.role === 'assistant' ? { ...m, thinking: (m.thinking ?? '') + delta } : m,
              ),
            )
          },
        })
        const { text: cleanText, record } = parseReply(raw)
        setMessages((prev) =>
          prev.map((m, i) =>
            i === prev.length - 1 && m.role === 'assistant'
              ? { ...m, text: cleanText, ...(record ? { pendingRecord: record, recordStatus: 'pending' as const } : {}) }
              : m,
          ),
        )
      } catch (e: any) {
        const aborted = e?.name === 'AbortError'
        setMessages((prev) =>
          prev.map((m, i) => {
            if (i !== prev.length - 1 || m.role !== 'assistant') return m
            if (aborted) return { ...m, text: m.text ? `${m.text}\n（已停止生成）` : '（已停止生成）' }
            return { ...m, text: `出错：${e?.message ?? '未知错误'}`, isError: true }
          }),
        )
        if (!aborted) restoreComposer()
      }
    } catch (e: any) {
      restoreComposer()
      pushMessages([
        ...history,
        { role: 'assistant', text: `出错：${e?.message ?? '未知错误'}`, time: Date.now(), isError: true },
      ])
    } finally {
      abortRef.current = null
      sendingRef.current = false
      setSending(false)
      try {
        await refreshSummary()
      } catch {
        /* ignore */
      }
    }
  }

  function retry(index: number) {
    if (sendingRef.current) return
    const target = messages[index]
    if (!target || target.role !== 'assistant' || !target.isError) return
    const prev = messages[index - 1]
    if (!prev || prev.role !== 'user') return
    const base = messages.filter((_, i) => i !== index && i !== index - 1)
    void send(prev.text, prev.images ?? [], base)
  }

  async function confirmRecord(index: number) {
    if (confirmingRef.current.has(index)) return
    const msg = messages[index]
    if (msg.role !== 'assistant' || !msg.pendingRecord || msg.recordStatus !== 'pending') return
    const draft = msg.pendingRecord
    confirmingRef.current.add(index)
    setMessages((prev) =>
      prev.map((m, i) => (i === index && m.role === 'assistant' ? { ...m, recordStatus: 'confirmed' as const } : m)),
    )
    try {
      await saveDraft(draft)
      await refreshSummary()
      flash('已记入')
    } catch (e: any) {
      setMessages((prev) =>
        prev.map((m, i) => (i === index && m.role === 'assistant' ? { ...m, recordStatus: 'pending' as const } : m)),
      )
      flash(`保存失败：${e?.message ?? '未知错误'}`)
    } finally {
      confirmingRef.current.delete(index)
    }
  }

  function ignoreRecord(index: number) {
    setMessages((prev) =>
      prev.map((m, i) => (i === index && m.role === 'assistant' ? { ...m, recordStatus: 'ignored' } : m)),
    )
  }

  async function handleEditSaved(d: RecordDraft) {
    if (!editing) return
    await saveDraft(d)
    const idx = editing.index
    setMessages((prev) =>
      prev.map((m, i) => (i === idx && m.role === 'assistant' ? { ...m, pendingRecord: d, recordStatus: 'confirmed' } : m)),
    )
    setEditing(null)
    await refreshSummary()
    flash('已记入')
  }

  async function clearChat() {
    if (!window.confirm('清空当前对话记录吗？（已入库的饮食/体重记录不受影响）')) return
    abortRef.current?.abort()
    sessionIdRef.current = newSessionId()
    setMessages([])
    await put('chat', { id: 'current', messages: [], sessionId: sessionIdRef.current })
  }

  const overKcal = summary.kcal > targets.kcalMax

  return (
    <div className="chat-page">
      <div className="chat-header">
        <h1 className="page-title">饮食顾问</h1>
        <button className="btn small" onClick={clearChat}>清空对话</button>
      </div>

      <div className="status-bar card">
        <div className="status-text">
          今日 <strong style={overKcal ? { color: 'var(--warn)' } : undefined}>{Math.round(summary.kcal)}</strong> / {targets.kcalMin}–{targets.kcalMax} kcal
          <span className="sep">·</span>
          蛋白 <strong>{Math.round(summary.protein)}</strong> / {targets.proteinMin}–{targets.proteinMax} g
        </div>
        <div className="progress">
          <div className="progress-fill" style={{ width: `${Math.min(100, (summary.kcal / Math.max(1, targets.kcalMax)) * 100)}%` }} />
        </div>
      </div>

      <div className="chat-list" ref={scrollRef}>
        {messages.length === 0 && (
          <div className="chat-welcome">
            <p>今天吃了什么？</p>
            <p>可以问「今天吃什么」，也可以拍一张饭菜照片，我来估热量、帮你记下来。</p>
          </div>
        )}
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="msg user">
              {m.images && m.images.length > 0 && (
                <div className="msg-images">
                  {m.images.map((src, j) => <img key={j} src={src} alt="上传的图片" />)}
                </div>
              )}
              {m.text && <div className="bubble user-bubble">{m.text}</div>}
            </div>
          ) : (
            <div key={i} className="msg assistant">
              <div className={m.isError ? 'bubble assistant-bubble error-bubble' : 'bubble assistant-bubble'}>
                <ThinkingPanel thinking={m.thinking ?? ''} streaming={sending && i === messages.length - 1} />
                {m.text ? (
                  <Markdown text={m.text} />
                ) : sending && i === messages.length - 1 ? (
                  m.thinking ? null : <span className="typing">思考中…</span>
                ) : null}
              </div>
              {m.isError && (
                <button className="btn small" style={{ marginTop: 6 }} disabled={sending} onClick={() => retry(i)}>重试</button>
              )}
              {m.pendingRecord && (
                <RecordCard
                  draft={m.pendingRecord}
                  status={m.recordStatus}
                  onConfirm={() => void confirmRecord(i)}
                  onEdit={() => setEditing({ draft: m.pendingRecord!, index: i })}
                  onIgnore={() => ignoreRecord(i)}
                />
              )}
            </div>
          ),
        )}
      </div>

      <div className="chat-quick">
        {QUICK.map((q) => (
          <button
            key={q.label}
            className="chip"
            disabled={sending}
            onClick={() => {
              if (q.fill) {
                setInput(q.prompt)
                inputRef.current?.focus()
              } else {
                void send(q.prompt)
              }
            }}
          >
            {q.label}
          </button>
        ))}
      </div>

      {images.length > 0 && (
        <div className="image-preview">
          {images.map((src, i) => (
            <div key={i} className="preview-item">
              <img src={src} alt="待发送图片" />
              <button aria-label="移除图片" onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}>✕</button>
            </div>
          ))}
        </div>
      )}

      <div className="composer">
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={onPickImages} />
        <button className="btn icon-btn" aria-label="添加图片" disabled={sending} onClick={() => fileRef.current?.click()}>＋图</button>
        <textarea
          ref={inputRef}
          className="composer-input"
          rows={1}
          placeholder="说点什么…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        {sending ? (
          <button className="btn btn-danger" onClick={() => abortRef.current?.abort()}>停止</button>
        ) : (
          <button className="btn btn-primary" disabled={!input.trim() && images.length === 0} onClick={() => void send()}>发送</button>
        )}
      </div>

      {editing && (
        <RecordDialog initial={editing.draft} onSaved={handleEditSaved} onClose={() => setEditing(null)} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
