import { useEffect, useRef, useState } from 'react'
import { addDays, dateList, todayStr } from '../services/date'
import {
  DEFAULT_PROFILE, DEFAULT_TARGETS, getActiveProvider, getProfile, getTargets, listAllMeals, listWeights, saveDraft,
} from '../services/recordService'
import { createScaleSession } from '../services/scaleService'
import type { ScaleStatus } from '../services/scaleService'
import { isScaleBleSupported, nativeScaleTransport } from '../services/scaleTransport'
import { analyzeWeight, buildDaySummaries } from '../services/statsService'
import { getRulesText } from '../services/rulesService'
import { buildSystemPrompt } from '../services/promptBuilder'
import { sendChat } from '../services/aiClient'
import { parseReply } from '../services/replyParser'
import { BarChart, WeightChart } from '../components/Charts'
import { RecordDialog } from '../components/RecordDialog'
import { Markdown } from '../components/Markdown'
import type { ChatMessage, Meal, Profile, RecordDraft, Targets, Weight } from '../types'

function fmtKg(n: number | null, unit: string): string {
  if (n == null) return '—'
  const text = n === 0 ? '0.00' : `${n > 0 ? '+' : ''}${n.toFixed(2)}`
  return `${text} ${unit}`
}

export default function TrendsPage() {
  const [range, setRange] = useState<7 | 14 | 30>(14)
  const [meals, setMeals] = useState<Meal[]>([])
  const [weights, setWeights] = useState<Weight[]>([])
  const [targets, setTargets] = useState<Targets>(DEFAULT_TARGETS)
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE)
  const [dialog, setDialog] = useState<RecordDraft | null>(null)
  const [toast, setToast] = useState('')
  const [scaleStatus, setScaleStatus] = useState<ScaleStatus | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [analysisText, setAnalysisText] = useState('')
  const [analysisError, setAnalysisError] = useState('')
  const scaleSessionRef = useRef<{ cancel(): void } | null>(null)
  const scaleRunRef = useRef(0)
  const analyzingRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)

  async function load() {
    const [ms, ws, ts, pf] = await Promise.all([listAllMeals(), listWeights(), getTargets(), getProfile()])
    setMeals(ms)
    setWeights(ws)
    setTargets(ts)
    setProfile(pf)
  }
  useEffect(() => { void load() }, [])

  useEffect(() => () => {
    scaleRunRef.current++
    scaleSessionRef.current?.cancel()
    scaleSessionRef.current = null
    abortRef.current?.abort()
  }, [])

  function flash(msg: string) {
    setToast(msg)
    window.setTimeout(() => setToast(''), 1800)
  }

  async function startScale() {
    if (!isScaleBleSupported()) {
      flash('连接体重秤仅支持安卓 App')
      return
    }
    scaleSessionRef.current?.cancel()
    const run = ++scaleRunRef.current
    setScaleStatus({ kind: 'scanning' })
    try {
      const [pf, ws] = await Promise.all([getProfile(), listWeights()])
      if (run !== scaleRunRef.current) return
      const latestKg = analyzeWeight(ws, todayStr()).latest?.kg ?? pf.currentWeightKg
      const session = createScaleSession(nativeScaleTransport(), pf, latestKg, (s) => {
        if (s.kind === 'done') {
          scaleSessionRef.current = null
          setScaleStatus(null)
          setDialog({ type: 'weight', date: todayStr(), kg: s.kg, standard: true, note: '' })
        } else {
          setScaleStatus(s)
        }
      })
      scaleSessionRef.current = session
      session.promise.catch((e) => {
        if (e instanceof Error && e.message === '已取消') return
        setScaleStatus({ kind: 'error', message: e instanceof Error ? e.message : '连接体重秤失败' })
      })
    } catch (e) {
      setScaleStatus({ kind: 'error', message: e instanceof Error ? e.message : '连接体重秤失败' })
    }
  }

  function cancelScale() {
    scaleRunRef.current++
    scaleSessionRef.current?.cancel()
    scaleSessionRef.current = null
    setScaleStatus(null)
  }

  async function handleSaved(d: RecordDraft) {
    await saveDraft(d)
    setDialog(null)
    await load()
    flash('已保存')
  }

  async function analyzeByAi() {
    if (analyzingRef.current) return
    analyzingRef.current = true
    setAnalyzing(true)
    setAnalysisError('')
    setAnalysisText('')
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const provider = await getActiveProvider()
      if (!provider || !provider.apiKey.trim()) {
        setAnalysisError('还没有激活默认模型，请到「设置 → AI 模型」里填写 API 密钥。')
        return
      }
      const today = todayStr()
      const [rulesText, allMeals, ws, pf, ts] = await Promise.all([
        getRulesText(), listAllMeals(), listWeights(), getProfile(), getTargets(),
      ])
      const last7 = buildDaySummaries(allMeals, dateList(addDays(today, -6), today))
      const todayMeals = allMeals.filter((m) => m.date === today)
      const system = buildSystemPrompt(rulesText, {
        today, todayMeals, weights: ws, last7, targets: ts, targetWeightKg: pf.targetWeightKg,
      })
      const messages: ChatMessage[] = [
        { role: 'user', text: '请根据我最近的体重数据，分析我的体重变化趋势、当前进度和需要注意的地方。', time: Date.now() },
      ]
      const raw = await sendChat({
        provider,
        system,
        messages,
        signal: controller.signal,
        onDelta: (delta) => setAnalysisText((cur) => cur + delta),
      })
      const { text } = parseReply(raw)
      setAnalysisText(text)
    } catch (e: any) {
      if (e?.name !== 'AbortError') setAnalysisError(`出错：${e?.message ?? '未知错误'}`)
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      analyzingRef.current = false
      setAnalyzing(false)
    }
  }

  const today = todayStr()
  const dates = dateList(addDays(today, -(range - 1)), today)
  const summaries = buildDaySummaries(meals, dates)
  const firstDate = dates[0]
  const weightPoints = weights
    .filter((w) => w.date >= firstDate && w.date <= today)
    .map((w) => ({ date: w.date, kg: w.kg, standard: w.standard }))
  const analysis = analyzeWeight(weights, today, profile.targetWeightKg)
  const lastStd = analysis.latest
  const scaleBusy = scaleStatus != null && scaleStatus.kind !== 'error'
  let targetText = '距目标：—'
  if (analysis.toTargetKg != null && profile.targetWeightKg != null) {
    const d = analysis.toTargetKg
    targetText = d > 0
      ? `距目标：还差 ${d.toFixed(2)} kg（目标 ${profile.targetWeightKg} kg）`
      : d < 0
        ? `距目标：已低于目标 ${Math.abs(d).toFixed(2)} kg（目标 ${profile.targetWeightKg} kg）`
        : '距目标：已达到目标'
  }

  return (
    <div>
      <h1 className="page-title">趋势</h1>

      <div className="row" style={{ marginBottom: 10 }}>
        <button className={range === 7 ? 'btn btn-primary' : 'btn'} onClick={() => setRange(7)}>近 7 天</button>
        <button className={range === 14 ? 'btn btn-primary' : 'btn'} onClick={() => setRange(14)}>近 14 天</button>
        <button className={range === 30 ? 'btn btn-primary' : 'btn'} onClick={() => setRange(30)}>近 30 天</button>
      </div>

      <section className="card">
        <h2 className="section-title">体重（kg）</h2>
        {lastStd && <p className="muted">最近标准晨称：{lastStd.date} · {lastStd.kg} kg（{(lastStd.kg * 2).toFixed(1)} 斤）</p>}
        <div className="row" style={{ marginBottom: 10 }}>
          <button className="btn btn-primary" disabled={scaleBusy} onClick={() => void startScale()}>连接体重秤</button>
        </div>
        {scaleStatus && (
          <div className="card scale-panel" style={{ marginBottom: 10 }}>
            {scaleStatus.kind === 'scanning' && <p>正在扫描附近的体重秤…（请踩一下秤唤醒）</p>}
            {scaleStatus.kind === 'connecting' && <p>正在连接 {scaleStatus.device.name}…</p>}
            {scaleStatus.kind === 'connected' && <p>已连接，请上秤称重…</p>}
            {scaleStatus.kind === 'error' && <p className="error-text">{scaleStatus.message}</p>}
            <div className="row" style={{ marginTop: 8 }}>
              {scaleStatus.kind === 'error' ? (
                <>
                  <button className="btn btn-primary grow" onClick={() => void startScale()}>重试</button>
                  <button className="btn grow" onClick={() => setScaleStatus(null)}>关闭</button>
                </>
              ) : (
                <button className="btn grow" onClick={cancelScale}>取消</button>
              )}
            </div>
          </div>
        )}
        <WeightChart points={weightPoints} />
        <p className="muted">实心点＝标准晨称，空心点＝非标准称</p>
        {analysis.latest ? (
          <div className="weight-analysis" style={{ marginTop: 12 }}>
            <div className="row wrap">
              <span>近 7 天变化：{fmtKg(analysis.change7, 'kg')}</span>
              <span>近 30 天变化：{fmtKg(analysis.change30, 'kg')}</span>
            </div>
            <div className="row wrap">
              <span>周均变化：{fmtKg(analysis.weeklyRate, 'kg/周')}</span>
              <span>{targetText}</span>
            </div>
            <div className="muted">近 7 天波动：{analysis.range7Kg == null ? '—' : `${analysis.range7Kg.toFixed(2)} kg`}</div>
            <div className="muted">评估：{analysis.advice}</div>
          </div>
        ) : (
          <p className="muted">暂无标准晨称记录</p>
        )}
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn" disabled={analyzing || !analysis.latest} onClick={() => void analyzeByAi()}>
            {analyzing ? '分析中…' : '让顾问分析一下'}
          </button>
        </div>
        {analysisError && <p className="error-text">{analysisError}</p>}
        {analysisText && <div style={{ marginTop: 8 }}><Markdown text={analysisText} /></div>}
      </section>

      <section className="card">
        <h2 className="section-title">每日热量（kcal）</h2>
        <BarChart data={summaries.map((s) => ({ date: s.date, value: s.kcal }))} low={targets.kcalMin} high={targets.kcalMax} unit="kcal" />
        <p className="muted">绿色带为目标区间 {targets.kcalMin}–{targets.kcalMax}</p>
      </section>

      <section className="card">
        <h2 className="section-title">每日蛋白（g）</h2>
        <BarChart data={summaries.map((s) => ({ date: s.date, value: s.protein }))} low={targets.proteinMin} high={targets.proteinMax} unit="g" />
        <p className="muted">绿色带为目标区间 {targets.proteinMin}–{targets.proteinMax} g</p>
      </section>

      {dialog && (
        <RecordDialog
          initial={dialog}
          onSaved={handleSaved}
          onClose={() => setDialog(null)}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
