import { describe, it, expect } from 'vitest'
import { analyzeWeight, buildDaySummaries, lastStandardWeight, summarizeMeals, weightByDay } from './statsService'
import { addDays } from './date'
import type { Meal, Weight } from '../types'

const meal = (date: string, kcal: number | null, protein: number | null): Meal => ({
  id: Math.random().toString(), date, mealType: 'lunch', items: [], kcal, protein, note: '', source: 'manual', createdAt: 1,
})

describe('statsService', () => {
  it('summarizeMeals 累加并容忍 null', () => {
    expect(summarizeMeals([meal('2026-12-24', 500, 30), meal('2026-12-24', null, 10)])).toEqual({ kcal: 500, protein: 40 })
  })

  it('buildDaySummaries 无记录日期补零', () => {
    const rows = buildDaySummaries([meal('2026-12-23', 800, 50)], ['2026-12-22', '2026-12-23'])
    expect(rows).toEqual([
      { date: '2026-12-22', kcal: 0, protein: 0, mealCount: 0 },
      { date: '2026-12-23', kcal: 800, protein: 50, mealCount: 1 },
    ])
  })

  it('lastStandardWeight 只取标准称，返回最新', () => {
    const ws: Weight[] = [
      { id: '1', date: '2026-12-18', kg: 78.9, standard: true, note: '', createdAt: 1 },
      { id: '2', date: '2026-12-24', kg: 79.1, standard: true, note: '', createdAt: 2 },
      { id: '3', date: '2026-12-25', kg: 80.0, standard: false, note: '', createdAt: 3 },
    ]
    expect(lastStandardWeight(ws)?.date).toBe('2026-12-24')
  })

  it('weightByDay 按日期分组保留多条', () => {
    const ws: Weight[] = [
      { id: '1', date: '2026-12-16', kg: 79.0, standard: false, note: '', createdAt: 1 },
      { id: '2', date: '2026-12-16', kg: 78.8, standard: true, note: '', createdAt: 2 },
    ]
    const rows = weightByDay(ws, ['2026-12-16', '2026-12-17'])
    expect(rows[0].entries.map((e) => e.kg)).toEqual([79.0, 78.8])
    expect(rows[1].entries).toEqual([])
  })
})

const std = (date: string, kg: number, createdAt = 1, standard = true): Weight => ({
  id: `${date}-${createdAt}`, date, kg, standard, note: '', createdAt,
})

describe('analyzeWeight', () => {
  const today = '2026-12-24'
  it('按每日标准晨称计算变化、周均、距目标、波动与状态', () => {
    const ws: Weight[] = [
      std('2026-11-20', 71.0),
      std('2026-11-25', 70.5),
      std('2026-12-10', 70.0),
      std('2026-12-20', 69.6),
      std('2026-12-23', 68.0, 1, false),
      std('2026-12-24', 69.3, 10),
      std('2026-12-24', 69.2, 20),
      std('2026-12-30', 65.0),
    ]
    const a = analyzeWeight(ws, today, 65)
    expect(a.latest?.kg).toBe(69.2)
    expect(a.latest?.date).toBe('2026-12-24')
    expect(a.recent14.map((w) => `${w.date}:${w.kg}`)).toEqual(['2026-12-20:69.6', '2026-12-24:69.2'])
    expect(a.change7).toBe(-0.4)
    expect(a.change30).toBe(-1.3)
    expect(a.weeklyRate).toBe(-0.31)
    expect(a.toTargetKg).toBe(4.2)
    expect(a.range7Kg).toBe(0.4)
    expect(a.status).toBe('losing-steady')
    expect(a.advice).toBe('减重节奏在健康范围内，继续保持。')
  })

  it('无标准称时返回不足状态', () => {
    const a = analyzeWeight([std('2026-12-23', 69.0, 1, false)], today, 65)
    expect(a.latest).toBeNull()
    expect(a.recent14).toEqual([])
    expect(a.change7).toBeNull()
    expect(a.change30).toBeNull()
    expect(a.weeklyRate).toBeNull()
    expect(a.toTargetKg).toBeNull()
    expect(a.range7Kg).toBeNull()
    expect(a.status).toBe('insufficient')
    expect(a.advice).toBe('标准晨称记录还不够多，继续每天称重就能看出趋势。')
  })

  it('达到目标体重优先判定 reached-target', () => {
    const a = analyzeWeight([std('2026-12-20', 65.5), std('2026-12-24', 64.8)], today, 65)
    expect(a.change7).toBe(-0.7)
    expect(a.weeklyRate).toBeNull()
    expect(a.toTargetKg).toBe(-0.2)
    expect(a.status).toBe('reached-target')
    expect(a.advice).toBe('已达到目标体重，注意保持当前习惯。')
  })

  it('跨度不足 7 天时用近 7 天变化折算周速率判断状态', () => {
    const slow = analyzeWeight([std('2026-12-21', 70.0), std('2026-12-24', 69.8)], today, 65)
    expect(slow.weeklyRate).toBeNull()
    expect(slow.status).toBe('losing-slow')

    const gain = analyzeWeight([std('2026-12-21', 70.0), std('2026-12-24', 70.5)], today, 65)
    expect(gain.status).toBe('gaining')
    expect(gain.advice).toBe('体重有回升趋势，建议回顾近期的热量和蛋白记录。')
  })

  it('只有一天标准称时变化为 null，波动为 0', () => {
    const a = analyzeWeight([std('2026-12-24', 69.2)], today, 65)
    expect(a.change7).toBeNull()
    expect(a.change30).toBeNull()
    expect(a.weeklyRate).toBeNull()
    expect(a.range7Kg).toBe(0)
    expect(a.status).toBe('insufficient')
    expect(addDays('2026-12-24', -6)).toBe('2026-12-18')
  })

  it('识别下降偏快与基本稳定', () => {
    const fast = analyzeWeight([std('2026-12-01', 75.0), std('2026-12-24', 69.5)], today, 65)
    expect(fast.status).toBe('losing-fast')
    expect(fast.advice).toBe('下降偏快，注意蛋白质摄入和休息，避免过度节食。')
    const stable = analyzeWeight([std('2026-12-21', 70.0), std('2026-12-24', 70.02)], today, 65)
    expect(stable.status).toBe('stable')
    expect(stable.advice).toBe('体重基本稳定，继续观察。')
  })
})
