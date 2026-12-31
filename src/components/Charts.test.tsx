// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { WeightChart } from './Charts'

afterEach(cleanup)

function tickLabels(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('text'))
    .map((t) => t.textContent ?? '')
    .filter((t) => /^\d+\.\d$/.test(t))
}

describe('WeightChart 刻度', () => {
  it('小范围数据按 0.5kg 一格显示全部刻度', () => {
    const { container } = render(
      <WeightChart points={[{ date: '2026-12-30', kg: 69.2 }, { date: '2026-12-31', kg: 69.6 }]} />,
    )
    expect(container.querySelectorAll('line').length).toBe(6)
    expect(container.querySelectorAll('g').length).toBe(6)
    expect(tickLabels(container)).toEqual(['68.0', '68.5', '69.0', '69.5', '70.0', '70.5'])
  })

  it('大范围数据保留 0.5kg 网格线，标签隔行并包含最大值', () => {
    const { container } = render(
      <WeightChart points={[{ date: '2026-12-01', kg: 65 }, { date: '2026-12-31', kg: 70 }]} />,
    )
    expect(container.querySelectorAll('line').length).toBe(13)
    expect(container.querySelectorAll('g').length).toBe(13)
    const labels = tickLabels(container)
    expect(labels.length).toBe(7)
    expect(labels).toContain('70.5')
    expect(labels).not.toContain('70.0')
  })
})
