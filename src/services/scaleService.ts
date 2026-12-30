import type { Profile } from '../types'
import type { ScaleDevice, ScaleTransport } from './scaleTransport'
import {
  appToScaleProfile, buildAckFrame, buildSetTimeFrame, buildUserInfoFrame, buildUserListFrame,
  matchScaleAd, parseNotification,
} from './scaleProtocol'

export const SCAN_TIMEOUT_MS = 10_000

export type ScaleStatus =
  | { kind: 'scanning' }
  | { kind: 'connecting'; device: ScaleDevice }
  | { kind: 'connected' }
  | { kind: 'done'; kg: number }
  | { kind: 'error'; message: string }

function messageOf(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback
}

export function createScaleSession(
  t: ScaleTransport,
  profile: Profile,
  latestKg: number,
  onStatus: (s: ScaleStatus) => void,
): { promise: Promise<number>; cancel(): void } {
  const sp = appToScaleProfile(profile, latestKg)
  let settled = false
  let reported = false
  let scanTimer: ReturnType<typeof setTimeout> | null = null
  let unsubs: (() => void)[] = []
  let resolveFn!: (kg: number) => void
  let rejectFn!: (e: Error) => void
  const promise = new Promise<number>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })

  function cleanup() {
    if (scanTimer != null) {
      clearTimeout(scanTimer)
      scanTimer = null
    }
    for (const u of unsubs) u()
    unsubs = []
  }

  function teardown() {
    cleanup()
    void Promise.resolve(t.stopScan()).catch(() => {})
    void Promise.resolve(t.disconnect()).catch(() => {})
  }

  function succeed(kg: number) {
    if (settled) return
    settled = true
    teardown()
    onStatus({ kind: 'done', kg })
    resolveFn(kg)
  }

  function fail(message: string) {
    if (settled) return
    settled = true
    teardown()
    onStatus({ kind: 'error', message })
    rejectFn(new Error(message))
  }

  function cancel() {
    if (settled) return
    settled = true
    teardown()
    rejectFn(new Error('已取消'))
  }

  async function handleNotify(raw: Uint8Array) {
    if (settled) return
    const n = parseNotification(raw)
    if (!n) return
    if (n.type === 'weight') {
      if (n.stable && n.unit === 0 && !reported) {
        reported = true
        succeed(n.kg)
      }
    } else if (n.type === 'adc') {
      try {
        await t.write(buildAckFrame(0xD6))
      } catch {
        /* ACK 失败不阻断本次称重 */
      }
      if (settled) return
      if (n.stableKg != null && n.unit === 0 && !reported) {
        reported = true
        succeed(n.stableKg)
      }
    } else if (n.type === 'history') {
      try {
        await t.write(buildAckFrame(0xD8))
      } catch {
        /* ACK 失败忽略 */
      }
    }
  }

  async function handleFound(d: ScaleDevice) {
    if (settled) return
    if (scanTimer != null) {
      clearTimeout(scanTimer)
      scanTimer = null
    }
    try {
      await t.stopScan()
    } catch {
      /* 忽略停止扫描的失败 */
    }
    onStatus({ kind: 'connecting', device: d })
    try {
      await t.connect(d.address)
    } catch {
      fail('连接已断开，请重试')
      return
    }
    if (settled) return
    const nowSec = Math.floor(Date.now() / 1000)
    const tzOffsetSec = -new Date().getTimezoneOffset() * 60
    try {
      await t.write(buildSetTimeFrame(nowSec, tzOffsetSec))
      await t.write(buildUserListFrame(sp))
      await t.write(buildUserInfoFrame(nowSec, tzOffsetSec, sp))
    } catch {
      fail('与体重秤通信失败，请重试')
      return
    }
    if (settled) return
    onStatus({ kind: 'connected' })
  }

  async function run() {
    onStatus({ kind: 'scanning' })
    try {
      await t.ensurePermissions()
    } catch (e) {
      fail(messageOf(e, '需要蓝牙权限才能连接体重秤'))
      return
    }
    if (settled) return
    unsubs.push(t.onNotification((raw) => { void handleNotify(raw) }))
    unsubs.push(t.onDisconnected(() => fail('连接已断开，请重试')))
    unsubs.push(t.onError((m) => fail(m || '连接体重秤失败')))
    let found: ScaleDevice | null = null
    try {
      await t.startScan((d) => {
        if (settled || found) return
        if (!matchScaleAd(d.name, d.ad)) return
        found = d
        void handleFound(d)
      })
    } catch (e) {
      fail(messageOf(e, '扫描失败，请检查蓝牙权限'))
      return
    }
    if (settled) return
    scanTimer = setTimeout(() => {
      scanTimer = null
      if (!found) fail('没找到体重秤，请踩一下秤唤醒后重试')
    }, SCAN_TIMEOUT_MS)
  }

  void run()

  return { promise, cancel }
}
