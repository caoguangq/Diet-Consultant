import { describe, it, expect } from 'vitest'
import { buildSystemPrompt } from './promptBuilder'
import type { Meal, Weight } from '../types'

const meal = (over: Partial<Meal>): Meal => ({
  id: '1', date: '2026-12-24', mealType: 'breakfast', items: [], kcal: 150, protein: 13, note: '', source: 'manual', createdAt: 1, ...over,
})

describe('buildSystemPrompt', () => {
  const ctx = {
    today: '2026-12-24',
    todayMeals: [meal({ mealType: 'breakfast' }), meal({ mealType: 'lunch', kcal: 800, protein: 43 })],
    weights: [
      { id: 'c', date: '2026-12-11', kg: 79.5, standard: true, note: '', createdAt: 0 },
      { id: 'a', date: '2026-12-18', kg: 78.9, standard: true, note: '', createdAt: 1 },
      { id: 'b', date: '2026-12-24', kg: 79.1, standard: true, note: '', createdAt: 2 },
    ] as Weight[],
    last7: [
      { date: '2026-12-23', kcal: 1750, protein: 84, mealCount: 3 },
      { date: '2026-12-24', kcal: 950, protein: 56, mealCount: 2 },
    ],
    targets: { kcalMin: 2000, kcalMax: 2250, proteinMin: 120, proteinMax: 130 },
    targetWeightKg: 75,
  }

  it('包含规则正文、record 说明与动态状态', () => {
    const s = buildSystemPrompt('我是顾问规则', ctx)
    expect(s).toContain('我是顾问规则')
    expect(s).toContain('```record')
    expect(s).toContain('今天日期：2026-12-24（周四）')
    expect(s).toContain('今日已摄入：约 950 kcal / 蛋白 56 g')
    expect(s).toContain('早餐：约 150 kcal / 13 g')
    expect(s).toContain('午餐：约 800 kcal / 43 g')
    expect(s).toContain('晚餐：尚未记录')
    expect(s).toContain('最近体重：2026-12-24 79.1 kg（标准晨称）；前一次 2026-12-18 78.9 kg')
    expect(s).toContain('2026-12-23 1750/84g')
    expect(s).toContain('近 14 天标准晨称：2026-12-11 79.5kg；2026-12-18 78.9kg；2026-12-24 79.1kg')
    expect(s).toContain('体重趋势：近 7 天 +0.20 kg；近 30 天 -0.40 kg；周均 -0.22 kg/周；距目标 +4.10 kg（目标 75 kg）')
    expect(s).toContain('体重评估：体重在缓慢下降，坚持标准晨称记录。')
  })

  it('没有任何餐次时给出提示', () => {
    const s = buildSystemPrompt('规则', { ...ctx, todayMeals: [], weights: [] })
    expect(s).toContain('今日尚未记录任何餐次')
    expect(s).toContain('最近体重：暂无')
    expect(s).toContain('近 14 天标准晨称：暂无')
    expect(s).toContain('体重趋势：近 7 天 暂无')
  })

  it('忽略未来日期与同日较早的标准称', () => {
    const ws: Weight[] = [
      ...ctx.weights,
      { id: 'f', date: '2026-12-30', kg: 60, standard: true, note: '', createdAt: 3 },
      { id: 'dup', date: '2026-12-24', kg: 80.0, standard: true, note: '', createdAt: 1 },
    ]
    const s = buildSystemPrompt('规则', { ...ctx, weights: ws })
    expect(s).toContain('最近体重：2026-12-24 79.1 kg（标准晨称）；前一次 2026-12-18 78.9 kg')
    expect(s).toContain('近 14 天标准晨称：2026-12-11 79.5kg；2026-12-18 78.9kg；2026-12-24 79.1kg')
    expect(s).not.toContain('2026-12-30')
    expect(s).not.toContain('60kg')
  })
})
