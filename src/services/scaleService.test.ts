import { describe, it, expect, vi, afterEach } from 'vitest'
import { createScaleSession, SCAN_TIMEOUT_MS } from './scaleService'
import type { ScaleStatus } from './scaleService'
import type { ScaleDevice, ScaleTransport } from './scaleTransport'
import { hexToBytes } from './scaleProtocol'
import { DEFAULT_PROFILE } from './recordService'

const DEVICE: ScaleDevice = {
  name: 'AFU-WL-TZ-A1',
  address: 'D0:5C:00:3D:51:0A',
  rssi: -40,
  ad: hexToBytes('0A 16 AC 27 0A 51 3D 00 5C D0 01'),
}
const STABLE = hexToBytes('AC 29 80 68 F0 6E 02 00 05 40 00 64 00 00 00 00 00 29 D5 0F')
const REALTIME = hexToBytes('AC 29 00 68 F1 9A 02 00 05 40 00 64 00 00 00 00 00 29 D5 1C')
const ADC = hexToBytes('AC 29 02 00 00 00 00 00 01 80 68 F0 6E 00 00 00 00 29 D6 08')
const ADC_NO_STABLE = hexToBytes('AC 29 02 00 00 00 00 00 01 00 68 F0 6E 00 00 00 00 29 D6 08')

function fakeTransport() {
  let found: ((d: ScaleDevice) => void) | null = null
  let notify: ((b: Uint8Array) => void) | null = null
  let disconnected: (() => void) | null = null
  let errored: ((m: string) => void) | null = null
  const t = {
    ensurePermissions: vi.fn<ScaleTransport['ensurePermissions']>(() => Promise.resolve()),
    startScan: vi.fn<ScaleTransport['startScan']>((cb) => { found = cb; return Promise.resolve() }),
    stopScan: vi.fn<ScaleTransport['stopScan']>(() => Promise.resolve()),
    connect: vi.fn<ScaleTransport['connect']>(() => Promise.resolve()),
    disconnect: vi.fn<ScaleTransport['disconnect']>(() => Promise.resolve()),
    write: vi.fn<ScaleTransport['write']>(() => Promise.resolve()),
    onNotification: vi.fn<ScaleTransport['onNotification']>((cb) => { notify = cb; return () => {} }),
    onDisconnected: vi.fn<ScaleTransport['onDisconnected']>((cb) => { disconnected = cb; return () => {} }),
    onError: vi.fn<ScaleTransport['onError']>((cb) => { errored = cb; return () => {} }),
  }
  return {
    t,
    emitFound: (d: ScaleDevice = DEVICE) => found?.(d),
    emitNotify: (b: Uint8Array) => notify?.(b),
    emitDisconnected: () => disconnected?.(),
    emitError: (m: string) => errored?.(m),
  }
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createScaleSession', () => {
  it('扫描、连接、握手、ACK 与 D5 稳定包只上报一次', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    const statuses: ScaleStatus[] = []
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, (s) => statuses.push(s))
    promise.catch(() => {})
    expect(statuses[0]).toEqual({ kind: 'scanning' })
    await flush()
    expect(f.t.startScan).toHaveBeenCalledTimes(1)

    f.emitFound()
    await flush()
    expect(f.t.stopScan).toHaveBeenCalled()
    expect(f.t.connect).toHaveBeenCalledWith('D0:5C:00:3D:51:0A')
    const kinds = statuses.filter((s) => s.kind !== 'error').map((s) => s.kind)
    expect(kinds).toEqual(['scanning', 'connecting', 'connected'])

    const handshake = f.t.write.mock.calls.map((c) => c[0])
    expect(handshake.map((w) => [w.length, w[w.length - 2]])).toEqual([[20, 0xDF], [13, 0xD1], [20, 0xD0]])
    expect(handshake[1]).toEqual(hexToBytes('AC 27 01 00 01 AF 1B 58 19 01 00 D1 0F'))

    f.emitNotify(REALTIME)
    await flush()
    expect(f.t.write).toHaveBeenCalledTimes(3)

    f.emitNotify(ADC_NO_STABLE)
    await flush()
    expect(f.t.write).toHaveBeenCalledTimes(4)
    expect(f.t.write.mock.calls[3][0][3]).toBe(0xD6)

    f.emitNotify(STABLE)
    f.emitNotify(STABLE)
    await flush()
    await expect(promise).resolves.toBe(61.55)
    expect(f.t.disconnect).toHaveBeenCalled()
    expect(statuses.filter((s) => s.kind === 'done')).toEqual([{ kind: 'done', kg: 61.55 }])
    expect(f.t.write).toHaveBeenCalledTimes(4)
  })

  it('ADC 包带稳定体重时先回 ACK 再结束会话', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    const statuses: ScaleStatus[] = []
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, (s) => statuses.push(s))
    await flush()
    f.emitFound()
    await flush()
    let releaseAck!: () => void
    f.t.write.mockReturnValueOnce(new Promise<void>((res) => { releaseAck = res }))
    f.emitNotify(ADC)
    await flush()
    expect(f.t.write).toHaveBeenCalledTimes(4)
    expect(f.t.write.mock.calls[3][0][3]).toBe(0xD6)
    expect(statuses.some((s) => s.kind === 'done')).toBe(false)
    releaseAck()
    await flush()
    await expect(promise).resolves.toBe(61.55)
    expect(statuses.filter((s) => s.kind === 'done')).toEqual([{ kind: 'done', kg: 61.55 }])
  })

  it('10 秒未扫描到秤时报错', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, () => {})
    const expectation = expect(promise).rejects.toThrow('没找到体重秤')
    await flush()
    await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS)
    await expectation
    expect(f.t.stopScan).toHaveBeenCalled()
  })

  it('已连接后长时间未上秤不报错', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    const statuses: ScaleStatus[] = []
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, (s) => statuses.push(s))
    promise.catch(() => {})
    await flush()
    f.emitFound()
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(statuses.some((s) => s.kind === 'error')).toBe(false)
  })

  it('权限拒绝时透传原因', async () => {
    const f = fakeTransport()
    f.t.ensurePermissions.mockRejectedValueOnce(new Error('请先打开手机蓝牙'))
    const statuses: ScaleStatus[] = []
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, (s) => statuses.push(s))
    await expect(promise).rejects.toThrow('请先打开手机蓝牙')
    expect(f.t.startScan).not.toHaveBeenCalled()
    expect(statuses[statuses.length - 1]).toEqual({ kind: 'error', message: '请先打开手机蓝牙' })
  })

  it('连接失败或意外断开时报错', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    f.t.connect.mockRejectedValueOnce(new Error('GATT 133'))
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, () => {})
    const expectation = expect(promise).rejects.toThrow('连接已断开，请重试')
    await flush()
    f.emitFound()
    await flush()
    await expectation

    const f2 = fakeTransport()
    const { promise: p2 } = createScaleSession(f2.t, DEFAULT_PROFILE, 70, () => {})
    const expectation2 = expect(p2).rejects.toThrow('连接已断开，请重试')
    await flush()
    f2.emitFound()
    await flush()
    f2.emitDisconnected()
    await expectation2
  })

  it('握手写失败时报通信失败', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    f.t.write.mockRejectedValueOnce(new Error('write failed'))
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, () => {})
    const expectation = expect(promise).rejects.toThrow('与体重秤通信失败，请重试')
    await flush()
    f.emitFound()
    await flush()
    await expectation
    expect(f.t.disconnect).toHaveBeenCalled()
  })

  it('取消时停止扫描并断开，不产生错误状态', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    const statuses: ScaleStatus[] = []
    const { promise, cancel } = createScaleSession(f.t, DEFAULT_PROFILE, 70, (s) => statuses.push(s))
    promise.catch(() => {})
    const expectation = expect(promise).rejects.toThrow('已取消')
    await flush()
    cancel()
    await expectation
    expect(f.t.stopScan).toHaveBeenCalled()
    expect(f.t.disconnect).toHaveBeenCalled()
    expect(statuses.some((s) => s.kind === 'error')).toBe(false)
  })

  it('忽略 unit=3（斤）的稳定包，只接受 unit=0', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    let settled = false
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, () => {})
    promise.then(() => { settled = true }, () => {})
    await flush()
    f.emitFound()
    await flush()

    const jin = STABLE.slice()
    jin[19] = ((3 << 5) | (jin[19] & 0x1F)) & 0xFF
    f.emitNotify(jin)
    await flush()
    expect(settled).toBe(false)

    f.emitNotify(STABLE)
    await flush()
    await expect(promise).resolves.toBe(61.55)
  })

  it('忽略校验和错误的通知', async () => {
    vi.useFakeTimers()
    const f = fakeTransport()
    let settled = false
    const { promise } = createScaleSession(f.t, DEFAULT_PROFILE, 70, () => {})
    promise.then(() => { settled = true }, () => {})
    await flush()
    f.emitFound()
    await flush()

    const bad = STABLE.slice()
    bad[19] ^= 0x01
    f.emitNotify(bad)
    await flush()
    expect(settled).toBe(false)
    expect(f.t.write).toHaveBeenCalledTimes(3)
  })
})
