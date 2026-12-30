// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import SettingsPage from './SettingsPage'
import { resetDb } from '../services/db'
import { getProviders, saveProviders } from '../services/recordService'
import { fetchCommandCodeModels } from '../services/modelCatalog'
import { testConnection } from '../services/aiClient'
import type { ProviderConfig } from '../types'

vi.mock('../services/aiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/aiClient')>()
  return { ...actual, testConnection: vi.fn(async () => ({ ok: true, ms: 1, message: '连接成功' })) }
})

vi.mock('../services/modelCatalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/modelCatalog')>()
  return { ...actual, fetchCommandCodeModels: vi.fn(async () => []) }
})

describe('SettingsPage', () => {
  beforeEach(async () => { await resetDb() })
  afterEach(cleanup)

  it('加载后显示默认模型（不暴露 chh 配置与密钥）与默认目标', async () => {
    render(<SettingsPage />)
    expect(await screen.findByText('默认模型')).toBeTruthy()
    expect(screen.queryByText('deepseek/deepseek-v4.1-flash')).toBeNull()
    expect(screen.queryByText('chh')).toBeNull()
    expect(screen.queryByText('https://api.commandcode.ai/provider/v1')).toBeNull()
    const kcalMin = (await screen.findByLabelText('热量下限')) as HTMLInputElement
    expect(kcalMin.value).toBe('2000')
  })

  it('导出后显示只读备份文本面板，可复制并关闭', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<SettingsPage />)
    await screen.findByText('默认模型')
    fireEvent.click(screen.getByRole('button', { name: '导出备份（JSON）' }))
    const ta = (await screen.findByLabelText('备份内容')) as HTMLTextAreaElement
    expect(ta.value).toContain('"app": "diet-advisor"')
    expect(ta.readOnly).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '复制' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('diet-advisor')))
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByLabelText('备份内容')).toBeNull()
  })
})

describe('SettingsPage 新增模型重设计', () => {
  beforeEach(async () => {
    await resetDb()
    vi.mocked(fetchCommandCodeModels).mockReset()
    vi.mocked(fetchCommandCodeModels).mockResolvedValue([])
    vi.mocked(testConnection).mockReset()
    vi.mocked(testConnection).mockResolvedValue({ ok: true, ms: 1, message: '连接成功' })
  })
  afterEach(cleanup)

  it('新增模型默认选中 Command Code 并预填，可切换预设', async () => {
    render(<SettingsPage />)
    await screen.findByText('默认模型')
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增模型' }))
    for (const label of ['Command Code', 'Anthropic 官方', 'DeepSeek 官方', '自定义']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy()
    }
    expect((screen.getByLabelText('名称') as HTMLInputElement).value).toBe('Command Code')
    expect((screen.getByLabelText('接口格式') as HTMLSelectElement).value).toBe('anthropic')
    expect((screen.getByLabelText('接口地址') as HTMLInputElement).value).toBe('https://api.commandcode.ai/provider/v1')
    expect((screen.getByLabelText('模型名') as HTMLInputElement).value).toBe('deepseek/deepseek-v4.1-flash')
    expect(screen.getByText(/自动附带 CommandCode-Session-Id/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek 官方' }))
    expect((screen.getByLabelText('名称') as HTMLInputElement).value).toBe('DeepSeek 官方')
    expect((screen.getByLabelText('接口格式') as HTMLSelectElement).value).toBe('openai')
    expect((screen.getByLabelText('接口地址') as HTMLInputElement).value).toBe('https://api.deepseek.com/v1')
    expect((screen.getByLabelText('模型名') as HTMLInputElement).value).toBe('deepseek-chat')
    expect(screen.queryByText(/自动附带 CommandCode-Session-Id/)).toBeNull()
  })

  it('获取模型列表后可选择模型并自动切换接口格式，不支持的模型禁选', async () => {
    vi.mocked(fetchCommandCodeModels).mockResolvedValueOnce([
      { id: 'claude-fable-5', endpoints: ['/v1/messages'] },
      { id: 'gpt-5.4', endpoints: ['/v1/chat/completions'] },
      { id: 'resp-only', endpoints: ['/v1/responses'] },
      { id: 'unknown', endpoints: [] },
    ])
    render(<SettingsPage />)
    await screen.findByText('默认模型')
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增模型' }))
    fireEvent.change(screen.getByLabelText('API 密钥'), { target: { value: 'sk-test' } })
    fireEvent.change(screen.getByLabelText('自定义请求头'), { target: { value: 'X-Test: abc' } })
    fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }))
    const select = (await screen.findByLabelText('选择 Command Code 模型')) as HTMLSelectElement
    expect(screen.getByText('已获取 4 个模型')).toBeTruthy()
    expect(vi.mocked(fetchCommandCodeModels)).toHaveBeenCalledWith(
      'https://api.commandcode.ai/provider/v1', 'sk-test', { 'X-Test': 'abc' },
    )
    const opts = Array.from(select.options)
    expect(opts.find((o) => o.value === 'resp-only')?.disabled).toBe(true)
    expect(opts.find((o) => o.value === 'gpt-5.4')?.disabled).toBe(false)

    fireEvent.change(select, { target: { value: 'gpt-5.4' } })
    expect((screen.getByLabelText('模型名') as HTMLInputElement).value).toBe('gpt-5.4')
    expect((screen.getByLabelText('接口格式') as HTMLSelectElement).value).toBe('openai')
    fireEvent.change(select, { target: { value: 'claude-fable-5' } })
    expect((screen.getByLabelText('模型名') as HTMLInputElement).value).toBe('claude-fable-5')
    expect((screen.getByLabelText('接口格式') as HTMLSelectElement).value).toBe('anthropic')
  })

  it('获取模型列表失败时给出错误且仍可手填模型名', async () => {
    vi.mocked(fetchCommandCodeModels).mockRejectedValueOnce(new Error('请求失败（HTTP 401）：bad key'))
    render(<SettingsPage />)
    await screen.findByText('默认模型')
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增模型' }))
    fireEvent.change(screen.getByLabelText('API 密钥'), { target: { value: 'sk-bad' } })
    fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }))
    expect(await screen.findByText(/获取模型列表失败：请求失败（HTTP 401）/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('模型名'), { target: { value: 'my-model' } })
    expect((screen.getByLabelText('模型名') as HTMLInputElement).value).toBe('my-model')
  })

  it('未填密钥点获取模型列表给出提示且不请求', async () => {
    render(<SettingsPage />)
    await screen.findByText('默认模型')
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增模型' }))
    fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }))
    expect(await screen.findByText('请先填写 API 密钥')).toBeTruthy()
    expect(vi.mocked(fetchCommandCodeModels)).not.toHaveBeenCalled()
  })

  it('保存高级设置的自定义请求头；非法行阻止保存', async () => {
    render(<SettingsPage />)
    await screen.findByText('默认模型')
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增模型' }))
    fireEvent.change(screen.getByLabelText('自定义请求头'), { target: { value: 'X-Test: abc\nAuthorization-Extra: a:b' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByText('新增模型')).toBeNull())
    const saved = (await getProviders()).find((p) => p.name === 'Command Code')
    expect(saved?.extraHeaders).toEqual({ 'X-Test': 'abc', 'Authorization-Extra': 'a:b' })

    fireEvent.click(screen.getByRole('button', { name: '＋ 新增模型' }))
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '坏配置' } })
    fireEvent.change(screen.getByLabelText('自定义请求头'), { target: { value: 'badline' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    const err = await screen.findByText('自定义请求头格式应为 Name: value')
    expect(err.closest('details')).toBeNull()
    expect((await getProviders()).some((p) => p.name === '坏配置')).toBe(false)
  })

  it('编辑已有模型回显自定义头，测试时使用未保存的自定义头并拦截非法行', async () => {
    const existing: ProviderConfig = {
      id: 'p1', name: '我的服务', apiFormat: 'anthropic', baseUrl: 'https://api.example.com/v1',
      apiKey: 'k', model: 'm', extraHeaders: { 'X-Test': 'abc' },
    }
    await saveProviders([existing])
    render(<SettingsPage />)
    await screen.findByText('我的服务')
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect((screen.getByLabelText('自定义请求头') as HTMLTextAreaElement).value).toBe('X-Test: abc')
    fireEvent.click(screen.getByRole('button', { name: '测试' }))
    await waitFor(() => expect(vi.mocked(testConnection)).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p1', extraHeaders: { 'X-Test': 'abc' } }),
    ))
    fireEvent.change(screen.getByLabelText('自定义请求头'), { target: { value: 'badline' } })
    fireEvent.click(screen.getByRole('button', { name: '测试' }))
    expect(await screen.findByText('自定义请求头格式应为 Name: value')).toBeTruthy()
    expect(vi.mocked(testConnection)).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: '获取模型列表' })).toBeNull()
  })
})
