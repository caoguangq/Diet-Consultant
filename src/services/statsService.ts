import type { Meal, Weight } from '../types'
import { addDays, parseDateStr } from './date'

export type DaySummary = { date: string; kcal: number; protein: number; mealCount: number }

export function summarizeMeals(meals: Meal[]): { kcal: number; protein: number } {
  return meals.reduce(
    (acc, m) => ({ kcal: acc.kcal + (m.kcal ?? 0), protein: acc.protein + (m.protein ?? 0) }),
    { kcal: 0, protein: 0 },
  )
}

export function buildDaySummaries(meals: Meal[], dates: string[]): DaySummary[] {
  return dates.map((date) => {
    const dayMeals = meals.filter((m) => m.date === date)
    const sum = summarizeMeals(dayMeals)
    return { date, kcal: sum.kcal, protein: sum.protein, mealCount: dayMeals.length }
  })
}

export function lastStandardWeight(weights: Weight[]): Weight | null {
  const std = weights.filter((w) => w.standard)
  if (std.length === 0) return null
  return std[std.length - 1]
}

export function weightByDay(
  weights: Weight[],
  dates: string[],
): { date: string; entries: { kg: number; standard: boolean }[] }[] {
  return dates.map((date) => ({
    date,
    entries: weights.filter((w) => w.date === date).map((w) => ({ kg: w.kg, standard: w.standard })),
  }))
}

export type WeightTrendStatus =
  | 'insufficient'
  | 'reached-target'
  | 'losing-fast'
  | 'losing-steady'
  | 'losing-slow'
  | 'gaining'
  | 'stable'

export type WeightAnalysis = {
  latest: Weight | null
  previous: Weight | null
  recent14: Weight[]
  change7: number | null
  change30: number | null
  weeklyRate: number | null
  toTargetKg: number | null
  range7Kg: number | null
  status: WeightTrendStatus
  advice: string
}

const WEIGHT_ADVICE: Record<WeightTrendStatus, string> = {
  insufficient: '标准晨称记录还不够多，继续每天称重就能看出趋势。',
  'reached-target': '已达到目标体重，注意保持当前习惯。',
  'losing-fast': '下降偏快，注意蛋白质摄入和休息，避免过度节食。',
  'losing-steady': '减重节奏在健康范围内，继续保持。',
  'losing-slow': '体重在缓慢下降，坚持标准晨称记录。',
  gaining: '体重有回升趋势，建议回顾近期的热量和蛋白记录。',
  stable: '体重基本稳定，继续观察。',
}

function round2(n: number): number {
  const r = Math.round(n * 100) / 100
  return r === 0 ? 0 : r
}

/** 只保留 date <= today 的标准晨称；同一天取 createdAt 最大的一条，返回按日期升序的每日序列。 */
function dailyStandardSeries(weights: Weight[], today: string): Weight[] {
  const byDate = new Map<string, Weight>()
  for (const w of weights) {
    if (!w.standard || w.date > today) continue
    const cur = byDate.get(w.date)
    if (!cur || w.createdAt > cur.createdAt) byDate.set(w.date, w)
  }
  return Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

function windowOf(series: Weight[], today: string, days: number): Weight[] {
  const from = addDays(today, -(days - 1))
  return series.filter((w) => w.date >= from && w.date <= today)
}

function windowChange(series: Weight[], today: string, days: number): number | null {
  const win = windowOf(series, today, days)
  if (win.length < 2) return null
  return round2(win[win.length - 1].kg - win[0].kg)
}

function statusFor(weeklyRate: number | null, change7: number | null, reached: boolean): WeightTrendStatus {
  if (reached) return 'reached-target'
  const rate = weeklyRate ?? (change7 != null ? change7 * (7 / 6) : null)
  if (rate == null) return 'insufficient'
  if (rate <= -1) return 'losing-fast'
  if (rate <= -0.25) return 'losing-steady'
  if (rate < 0) return 'losing-slow'
  if (rate > 0.1) return 'gaining'
  return 'stable'
}

export function analyzeWeight(weights: Weight[], today: string, targetWeightKg?: number): WeightAnalysis {
  const series = dailyStandardSeries(weights, today)
  const latest = series.length > 0 ? series[series.length - 1] : null
  const previous = series.length > 1 ? series[series.length - 2] : null
  const recent14 = series.filter((w) => w.date >= addDays(today, -13))
  const change7 = windowChange(series, today, 7)
  const change30 = windowChange(series, today, 30)
  const w30 = windowOf(series, today, 30)
  let weeklyRate: number | null = null
  if (w30.length >= 2) {
    const first = w30[0]
    const last = w30[w30.length - 1]
    const span = Math.round((parseDateStr(last.date).getTime() - parseDateStr(first.date).getTime()) / 86400000)
    if (span >= 7) weeklyRate = round2(((last.kg - first.kg) / span) * 7)
  }
  const w7 = windowOf(series, today, 7)
  const range7Kg = w7.length === 0
    ? null
    : round2(Math.max(...w7.map((w) => w.kg)) - Math.min(...w7.map((w) => w.kg)))
  const toTargetKg = latest && targetWeightKg != null ? round2(latest.kg - targetWeightKg) : null
  const reached = latest !== null && targetWeightKg != null && latest.kg <= targetWeightKg
  const status: WeightTrendStatus = latest === null ? 'insufficient' : statusFor(weeklyRate, change7, reached)
  return {
    latest,
    previous,
    recent14,
    change7,
    change30,
    weeklyRate,
    toTargetKg,
    range7Kg,
    status,
    advice: WEIGHT_ADVICE[status],
  }
}
