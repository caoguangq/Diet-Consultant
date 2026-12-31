// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'

const state = vi.hoisted(() => ({
  supported: false,
  onStatus: null as null | ((s: any) => void),
  resolve: null as null | ((kg: number) => void),
  cancel: vi.fn(),
  latestKg: null as null | number,
}))

vi.mock('../services/scaleTransport', () => ({
  isScaleBleSupported: () => state.supported,
  nativeScaleTransport: () => ({}),
}))

vi.mock('../services/scaleService', () => ({
  createScaleSession: vi.fn((_t: unknown, _p: unknown, _kg: unknown, onStatus: (s: any) => void) => {
    state.latestKg = _kg as number
    let resolve!: (kg: number) => void
    let reject!: (e: Error) => void
    const promise = new Promise<number>((res, rej) => { resolve = res; reject = rej })
    const cancel = vi.fn(() => reject(new Error('已取消')))
    state.onStatus = onStatus
    state.resolve = resolve
    state.cancel = cancel
    return { promise, cancel }
  }),
}))

vi.mock('../services/recordService', () => ({
  DEFAULT_TARGETS: { kcalMin: 2000, kcalMax: 2250, proteinMin: 120, proteinMax: 130 },
  DEFAULT_PROFILE: { sex: 'male', age: 25, heightCm: 175, currentWeightKg: 70, targetWeightKg: 65 },
  getProfile: vi.fn(async () => ({ sex: 'male', age: 25, heightCm: 175, currentWeightKg: 70, targetWeightKg: 65 })),
  getTargets: vi.fn(async () => ({ kcalMin: 2000, kcalMax: 2250, proteinMin: 120, proteinMax: 130 })),
  listAllMeals: vi.fn(async () => []),
  listWeights: vi.fn(async () => []),
  saveDraft: vi.fn(async () => ({})),
  getActiveProvider: vi.fn(async () => null),
}))

vi.mock('../services/rulesService', () => ({
  getRulesText: vi.fn(async () => '顾问规则'),
}))

vi.mock('../services/aiClient', () => ({
  sendChat: vi.fn(),
}))

import TrendsPage from './TrendsPage'
import * as recordService from '../services/recordService'
import { createScaleSession } from '../services/scaleService'
import { sendChat } from '../services/aiClient'
import { addDays, todayStr } from '../services/date'
import type { Weight } from '../types'

beforeEach(() => { state.supported = false; state.onStatus = null; state.resolve = null; state.latestKg = null })
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('TrendsPage 体重秤连接', () => {
  it('非安卓平台点击连接体重秤给出提示', async () => {
    render(<TrendsPage />)
    fireEvent.click(screen.getByRole('button', { name: '连接体重秤' }))
    expect(await screen.findByText('连接体重秤仅支持安卓 App')).toBeTruthy()
    expect(state.onStatus).toBeNull()
  })

  it('收到稳定体重后弹出体重记录弹窗并预填，保存后刷新分析', async () => {
    state.supported = true
    const today = todayStr()
    vi.mocked(recordService.listWeights)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([stdWeight(today, 61.55)])
    render(<TrendsPage />)
    fireEvent.click(screen.getByRole('button', { name: '连接体重秤' }))
    expect(await screen.findByText(/正在扫描附近的体重秤/)).toBeTruthy()
    await act(async () => {
      const onStatus = state.onStatus!
      const resolve = state.resolve!
      onStatus({ kind: 'done', kg: 61.55 })
      resolve(61.55)
    })
    expect(await screen.findByText('体重记录')).toBeTruthy()
    expect(screen.getByDisplayValue('61.55')).toBeTruthy()
    expect(screen.queryByText(/正在扫描附近的体重秤/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(vi.mocked(recordService.saveDraft)).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'weight', kg: 61.55, standard: true }),
    ))
    await waitFor(() => expect(screen.queryByText('体重记录')).toBeNull())
    expect(await screen.findByText(`最近标准晨称：${today} · 61.55 kg（123.1 斤）`)).toBeTruthy()
    expect(vi.mocked(recordService.listWeights)).toHaveBeenCalledTimes(3)
  })

  it('确认弹窗点取消不写入记录', async () => {
    state.supported = true
    render(<TrendsPage />)
    fireEvent.click(screen.getByRole('button', { name: '连接体重秤' }))
    await screen.findByText(/正在扫描附近的体重秤/)
    await act(async () => {
      const onStatus = state.onStatus!
      const resolve = state.resolve!
      onStatus({ kind: 'done', kg: 61.55 })
      resolve(61.55)
    })
    await screen.findByText('体重记录')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByText('体重记录')).toBeNull())
    expect(vi.mocked(recordService.saveDraft)).not.toHaveBeenCalled()
  })

  it('取消连接会调用 cancel 并关闭状态面板', async () => {
    state.supported = true
    render(<TrendsPage />)
    fireEvent.click(screen.getByRole('button', { name: '连接体重秤' }))
    expect(await screen.findByText(/正在扫描附近的体重秤/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(state.cancel).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByText(/正在扫描附近的体重秤/)).toBeNull())
  })

  it('等待读取档案期间卸载页面不会创建会话', async () => {
    state.supported = true
    let resolveProfile!: (p: any) => void
    const pending = new Promise<any>((res) => { resolveProfile = res })
    const { unmount } = render(<TrendsPage />)
    await waitFor(() => expect(recordService.getProfile).toHaveBeenCalledTimes(1))
    vi.mocked(recordService.getProfile).mockImplementationOnce(() => pending as any)
    fireEvent.click(screen.getByRole('button', { name: '连接体重秤' }))
    await screen.findByText(/正在扫描附近的体重秤/)
    unmount()
    resolveProfile({ sex: 'male', age: 25, heightCm: 175, currentWeightKg: 70, targetWeightKg: 65 })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(vi.mocked(createScaleSession)).not.toHaveBeenCalled()
    expect(state.onStatus).toBeNull()
  })

  it('计算握手基线时忽略未来日期的体重', async () => {
    state.supported = true
    const today = todayStr()
    vi.mocked(recordService.listWeights).mockResolvedValue([stdWeight(addDays(today, 1), 99)])
    render(<TrendsPage />)
    expect(await screen.findByText('暂无标准晨称记录')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '连接体重秤' }))
    await waitFor(() => expect(state.latestKg).toBe(70))
  })

  it('连接过程中禁用连接按钮', async () => {
    state.supported = true
    render(<TrendsPage />)
    fireEvent.click(screen.getByRole('button', { name: '连接体重秤' }))
    await screen.findByText(/正在扫描附近的体重秤/)
    expect((screen.getByRole('button', { name: '连接体重秤' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '近 30 天' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('连接错误显示原因和重试按钮', async () => {
    state.supported = true
    render(<TrendsPage />)
    fireEvent.click(screen.getByRole('button', { name: '连接体重秤' }))
    await screen.findByText(/正在扫描附近的体重秤/)
    await act(async () => {
      const onStatus = state.onStatus!
      onStatus({ kind: 'error', message: '没找到体重秤，请踩一下秤唤醒后重试' })
    })
    expect(await screen.findByText('没找到体重秤，请踩一下秤唤醒后重试')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '关闭' })).toBeTruthy()
  })
})

const stdWeight = (date: string, kg: number, createdAt = 1): Weight => ({
  id: `${date}-${createdAt}`, date, kg, standard: true, note: '', createdAt,
})

const PROVIDER = { id: 'p', name: 'p', apiFormat: 'openai' as const, baseUrl: 'http://x', apiKey: 'k', model: 'm' }

describe('TrendsPage 体重分析', () => {
  it('展示本地体重分析指标与评估', async () => {
    const today = todayStr()
    vi.mocked(recordService.listWeights).mockResolvedValueOnce([
      stdWeight(addDays(today, -29), 70.5),
      stdWeight(addDays(today, -5), 69.6),
      stdWeight(addDays(today, -1), 69.2),
    ])
    render(<TrendsPage />)
    expect(await screen.findByText('近 7 天变化：-0.40 kg')).toBeTruthy()
    expect(screen.getByText('近 30 天变化：-1.30 kg')).toBeTruthy()
    expect(screen.getByText('周均变化：-0.32 kg/周')).toBeTruthy()
    expect(screen.getByText('距目标：还差 4.20 kg（目标 65 kg）')).toBeTruthy()
    expect(screen.getByText('近 7 天波动：0.40 kg')).toBeTruthy()
    expect(screen.getByText('评估：减重节奏在健康范围内，继续保持。')).toBeTruthy()
  })

  it('无标准称时显示空提示并禁用 AI 分析按钮', async () => {
    render(<TrendsPage />)
    expect(await screen.findByText('暂无标准晨称记录')).toBeTruthy()
    const btn = screen.getByRole('button', { name: '让顾问分析一下' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('点击让顾问分析一下调用模型并展示结果', async () => {
    const today = todayStr()
    vi.mocked(recordService.listWeights).mockResolvedValue([
      stdWeight(addDays(today, -3), 69.8),
      stdWeight(addDays(today, -1), 69.2),
    ])
    vi.mocked(recordService.getActiveProvider).mockResolvedValueOnce(PROVIDER)
    vi.mocked(sendChat).mockImplementationOnce(async ({ onDelta }: any) => {
      onDelta?.('分析结果：体重稳步下降')
      return '分析结果：体重稳步下降'
    })
    render(<TrendsPage />)
    await screen.findByText('近 7 天变化：-0.60 kg')
    fireEvent.click(screen.getByRole('button', { name: '让顾问分析一下' }))
    expect(await screen.findByText('分析结果：体重稳步下降')).toBeTruthy()
    expect(vi.mocked(sendChat)).toHaveBeenCalledTimes(1)
    const opts = vi.mocked(sendChat).mock.calls[0][0] as any
    expect(opts.system).toContain('近 14 天标准晨称')
    expect(opts.system).toContain(`${addDays(today, -1)} 69.2kg`)
    expect(opts.system).not.toContain('近 14 天标准晨称：暂无')
    expect(opts.system).toContain('顾问规则')
  })

  it('AI 请求失败时显示错误', async () => {
    const today = todayStr()
    vi.mocked(recordService.listWeights).mockResolvedValue([stdWeight(addDays(today, -1), 69.2)])
    vi.mocked(recordService.getActiveProvider).mockResolvedValueOnce(PROVIDER)
    vi.mocked(sendChat).mockRejectedValueOnce(new Error('网络错误'))
    render(<TrendsPage />)
    await screen.findByText(/近 7 天变化/)
    fireEvent.click(screen.getByRole('button', { name: '让顾问分析一下' }))
    expect(await screen.findByText('出错：网络错误')).toBeTruthy()
  })

  it('分析进行中卸载页面会中止请求', async () => {
    const today = todayStr()
    vi.mocked(recordService.listWeights).mockResolvedValue([
      stdWeight(addDays(today, -3), 69.8),
      stdWeight(addDays(today, -1), 69.2),
    ])
    vi.mocked(recordService.getActiveProvider).mockResolvedValueOnce(PROVIDER)
    let aborted = false
    vi.mocked(sendChat).mockImplementationOnce((opts: any) => new Promise((_res, rej) => {
      opts.signal?.addEventListener('abort', () => {
        aborted = true
        const err = new Error('aborted')
        err.name = 'AbortError'
        rej(err)
      })
    }))
    const { unmount } = render(<TrendsPage />)
    await screen.findByText(/近 7 天变化/)
    fireEvent.click(screen.getByRole('button', { name: '让顾问分析一下' }))
    await waitFor(() => expect(vi.mocked(sendChat)).toHaveBeenCalledTimes(1))
    unmount()
    expect(aborted).toBe(true)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
  })

  it('未配置模型时给出提示', async () => {
    const today = todayStr()
    vi.mocked(recordService.listWeights).mockResolvedValueOnce([stdWeight(addDays(today, -1), 69.2)])
    render(<TrendsPage />)
    await screen.findByText(/近 7 天变化/)
    fireEvent.click(screen.getByRole('button', { name: '让顾问分析一下' }))
    expect(await screen.findByText('还没有激活默认模型，请到「设置 → AI 模型」里填写 API 密钥。')).toBeTruthy()
    expect(vi.mocked(sendChat)).not.toHaveBeenCalled()
  })
})

describe('TrendsPage 时间范围', () => {
  it('切换近 7 天 / 近 30 天只显示范围内体重数据点', async () => {
    const today = todayStr()
    vi.mocked(recordService.listWeights).mockResolvedValue([
      stdWeight(addDays(today, -10), 70.0),
      stdWeight(addDays(today, -1), 69.2),
    ])
    const { container } = render(<TrendsPage />)
    await screen.findByText(/近 7 天变化/)
    expect((screen.getByRole('button', { name: '近 14 天' }) as HTMLButtonElement).className).toContain('btn-primary')
    expect(container.querySelectorAll('circle').length).toBe(2)

    fireEvent.click(screen.getByRole('button', { name: '近 7 天' }))
    expect((screen.getByRole('button', { name: '近 7 天' }) as HTMLButtonElement).className).toContain('btn-primary')
    expect((screen.getByRole('button', { name: '近 14 天' }) as HTMLButtonElement).className).not.toContain('btn-primary')
    expect(container.querySelectorAll('circle').length).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: '近 30 天' }))
    expect((screen.getByRole('button', { name: '近 30 天' }) as HTMLButtonElement).className).toContain('btn-primary')
    expect(container.querySelectorAll('circle').length).toBe(2)
  })
})
