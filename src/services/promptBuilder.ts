import type { Meal, MealType, Targets, Weight } from '../types'
import { analyzeWeight } from './statsService'
import type { DaySummary } from './statsService'
import { weekdayZh } from './date'

export type PromptContext = {
  today: string
  todayMeals: Meal[]
  weights: Weight[]
  last7: DaySummary[]
  targets: Targets
  targetWeightKg?: number
}

export const RECORD_INSTRUCTION = `## 记录写入约定（程序用，请严格遵守）
当你识别出用户吃了什么、或用户要求记录体重，并且需要写入记录时，在回复的最后附加一个代码块，语言标记为 record，内容为如下 JSON：
\`\`\`record
{"type":"meal","date":"YYYY-MM-DD","mealType":"breakfast|lunch|dinner|snack","items":[{"name":"食物名","kcal":0,"protein":0}],"kcal":0,"protein":0,"note":""}
\`\`\`
记录体重时用：
\`\`\`record
{"type":"weight","date":"YYYY-MM-DD","kg":0,"standard":true,"note":""}
\`\`\`
规则：
1. 一次回复最多一个 record 代码块；日期用今天日期（除非用户明确说别的日期）；mealType 按用户说的餐次判断。
2. 用户只是提问、没有需要记录的内容时，不要输出 record 代码块。
3. record 代码块之外照常给出你的文字建议，格式遵循上面的规则。`

const MEAL_LABEL: Record<MealType, string> = {
  breakfast: '早餐',
  lunch: '午餐',
  dinner: '晚餐',
  snack: '加餐',
}

export function buildSystemPrompt(rulesText: string, ctx: PromptContext): string {
  const { today, todayMeals, weights, last7, targets, targetWeightKg } = ctx
  const kcal = todayMeals.reduce((s, m) => s + (m.kcal ?? 0), 0)
  const protein = todayMeals.reduce((s, m) => s + (m.protein ?? 0), 0)

  const byType = new Map<MealType, Meal[]>()
  for (const m of todayMeals) {
    const list = byType.get(m.mealType) ?? []
    list.push(m)
    byType.set(m.mealType, list)
  }

  const order: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack']
  const mealLines = order
    .map((t) => {
      const list = byType.get(t)
      if (!list || list.length === 0) return `- ${MEAL_LABEL[t]}：尚未记录`
      const k = list.reduce((s, m) => s + (m.kcal ?? 0), 0)
      const p = list.reduce((s, m) => s + (m.protein ?? 0), 0)
      const names = list.map((m) => m.items.map((i) => i.name).join('、') || m.note || '').filter(Boolean).join('；')
      return `- ${MEAL_LABEL[t]}：约 ${k} kcal / ${p} g${names ? `（${names}）` : ''}`
    })
    .join('\n')

  const analysis = analyzeWeight(weights, today, targetWeightKg)
  let weightLine = '最近体重：暂无'
  if (analysis.latest) {
    const last = analysis.latest
    const prev = analysis.previous
    weightLine = `最近体重：${last.date} ${last.kg} kg（标准晨称）`
    if (prev) weightLine += `；前一次 ${prev.date} ${prev.kg} kg`
  }

  const withUnit = (n: number | null, unit: string): string => {
    if (n == null) return '暂无'
    const text = n === 0 ? '0.00' : `${n > 0 ? '+' : ''}${n.toFixed(2)}`
    return `${text} ${unit}`
  }
  const recent14Line = analysis.recent14.length > 0
    ? analysis.recent14.map((w) => `${w.date} ${w.kg}kg`).join('；')
    : '暂无'
  const trendParts = [
    `近 7 天 ${withUnit(analysis.change7, 'kg')}`,
    `近 30 天 ${withUnit(analysis.change30, 'kg')}`,
    `周均 ${withUnit(analysis.weeklyRate, 'kg/周')}`,
  ]
  if (targetWeightKg != null) {
    trendParts.push(`距目标 ${withUnit(analysis.toTargetKg, 'kg')}（目标 ${targetWeightKg} kg）`)
  }
  const trendLine = trendParts.join('；')
  const assessmentLine = analysis.status !== 'insufficient' ? `体重评估：${analysis.advice}\n` : ''

  const historyLine =
    last7.length > 0
      ? last7.map((d) => `${d.date} ${d.kcal}/${d.protein}g`).join('；')
      : '暂无'

  return `${rulesText.trim()}

---
${RECORD_INSTRUCTION}

## 当前状态（由程序提供，数据来自本机记录，勿编造）
今天日期：${today}（${weekdayZh(today)}）
每日目标：热量 ${targets.kcalMin}–${targets.kcalMax} kcal，蛋白 ${targets.proteinMin}–${targets.proteinMax} g
今日已摄入：约 ${kcal} kcal / 蛋白 ${protein} g
${todayMeals.length === 0 ? '今日尚未记录任何餐次' : `今日餐次：\n${mealLines}`}
${weightLine}
近 14 天标准晨称：${recent14Line}
体重趋势：${trendLine}
${assessmentLine}最近 7 天（日期 热量/蛋白）：${historyLine}
`
}
