import type { Profile } from '../types'

export type ScaleProfile = {
  userIndex: number
  heightCm: number
  weightKg: number
  age: number
  sex: 1 | 2
  targetWeightKg: number
  unit: 0 | 1 | 2 | 3
  flags: number
}

export type ScaleNotification =
  | { type: 'weight'; kg: number; stable: boolean; gram: number; unit: number }
  | { type: 'adc'; stableKg: number | null; unit: number }
  | { type: 'history' }
  | { type: 'setting'; operateType: number }
  | null

const HEADER_APP = 0xAC
const DEVICE_TYPE_APP = 0x27
const HEADER_DEVICE = 0x29
const AD_TYPE_SERVICE_DATA_16 = 0x16
const AD_UUID16_LO = 0xAC
const AD_UUID16_HI = 0x27

const PKG_WEIGHT = 0xD5
const PKG_ADC = 0xD6
const PKG_HISTORY = 0xD8
const PKG_SETTING = 0xDF

function putU16BE(b: Uint8Array, off: number, v: number): void {
  b[off] = (v >>> 8) & 0xFF
  b[off + 1] = v & 0xFF
}

function putU32BE(b: Uint8Array, off: number, v: number): void {
  b[off] = (v >>> 24) & 0xFF
  b[off + 1] = (v >>> 16) & 0xFF
  b[off + 2] = (v >>> 8) & 0xFF
  b[off + 3] = v & 0xFF
}

function getU16BE(b: Uint8Array, off: number): number {
  return ((b[off] & 0xFF) << 8) | (b[off + 1] & 0xFF)
}

function getU32BE(b: Uint8Array, off: number): number {
  return (((b[off] & 0xFF) << 24) | ((b[off + 1] & 0xFF) << 16) | ((b[off + 2] & 0xFF) << 8) | (b[off + 3] & 0xFF)) >>> 0
}

/** App → 秤：校验和为帧内除首 2 字节和末字节外的全部字节之和。 */
function withAppChecksum(b: Uint8Array): Uint8Array {
  let s = 0
  for (let i = 2; i < b.length - 1; i++) s += b[i]
  b[b.length - 1] = s & 0xFF
  return b
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '')
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function bytesToHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

export function matchScaleAd(name: string, ad: Uint8Array): { mac: string; protocolVer: number } | null {
  if (name && !name.startsWith('AFU-WL')) return null
  let i = 0
  while (i + 1 < ad.length) {
    const len = ad[i]
    if (len === 0 || i + 1 + len > ad.length) break
    const type = ad[i + 1]
    if (type === AD_TYPE_SERVICE_DATA_16 && len >= 4) {
      const data = ad.subarray(i + 2, i + 1 + len)
      if (data[0] === AD_UUID16_LO && data[1] === AD_UUID16_HI && data.length >= 2 + 7) {
        const p = data.subarray(2, 9)
        const mac = [p[5], p[4], p[3], p[2], p[1], p[0]]
          .map((x) => x.toString(16).toUpperCase().padStart(2, '0'))
          .join(':')
        return { mac, protocolVer: p[6] }
      }
    }
    i += len + 1
  }
  return null
}

export function buildSetTimeFrame(nowSec: number, tzOffsetSec: number): Uint8Array {
  const b = new Uint8Array(20)
  b[0] = HEADER_APP
  b[1] = DEVICE_TYPE_APP
  b[2] = 0x08
  putU32BE(b, 3, nowSec)
  b[7] = Math.floor(tzOffsetSec / 900) & 0xFF
  b[18] = PKG_SETTING
  return withAppChecksum(b)
}

export function buildUserListFrame(p: ScaleProfile): Uint8Array {
  const b = new Uint8Array(13)
  b[0] = HEADER_APP
  b[1] = DEVICE_TYPE_APP
  b[2] = 1
  b[3] = 0
  b[4] = p.userIndex & 0xFF
  b[5] = Math.round(p.heightCm) & 0xFF
  putU16BE(b, 6, Math.round(p.weightKg * 100))
  b[8] = Math.round(p.age) & 0xFF
  b[9] = p.sex
  b[10] = 0
  b[11] = 0xD1
  return withAppChecksum(b)
}

export function buildUserInfoFrame(nowSec: number, tzOffsetSec: number, p: ScaleProfile): Uint8Array {
  const b = new Uint8Array(20)
  b[0] = HEADER_APP
  b[1] = DEVICE_TYPE_APP
  putU32BE(b, 2, nowSec)
  b[6] = Math.floor(tzOffsetSec / 900) & 0xFF
  b[7] = p.unit
  b[8] = p.userIndex & 0xFF
  b[9] = Math.round(p.heightCm) & 0xFF
  putU16BE(b, 10, Math.round(p.weightKg * 100))
  b[12] = Math.round(p.age) & 0xFF
  b[13] = p.sex
  putU16BE(b, 14, Math.round(p.targetWeightKg * 100))
  b[16] = p.flags & 0xFF
  b[17] = 0
  b[18] = 0xD0
  return withAppChecksum(b)
}

export function buildAckFrame(replyCmd: number): Uint8Array {
  const b = new Uint8Array(20)
  b[0] = HEADER_APP
  b[1] = DEVICE_TYPE_APP
  b[2] = 0x04
  b[3] = replyCmd & 0xFF
  b[18] = PKG_SETTING
  return withAppChecksum(b)
}

export function parseNotification(raw: Uint8Array): ScaleNotification {
  if (raw.length < 20) return null
  if (raw[0] !== HEADER_APP || raw[1] !== HEADER_DEVICE) return null
  let sum = 0
  for (let i = 2; i <= 18; i++) sum += raw[i]
  if ((sum & 0x1F) !== (raw[19] & 0x1F)) return null

  const unit = (raw[19] >> 5) & 7
  const pkg = raw[18]
  const data = raw.subarray(2, 18)

  if (pkg === PKG_WEIGHT) {
    const w = getU32BE(data, 0)
    const gram = w & 0x3FFFF
    const stable = ((w >>> 31) & 1) === 1
    return { type: 'weight', kg: gram / 1000, stable, gram, unit }
  }
  if (pkg === PKG_ADC) {
    const n = data[0]
    let pos = 2
    if (pos + n * 2 > 16) return { type: 'adc', stableKg: null, unit }
    pos += n * 2
    const mode = pos < 16 ? data[pos] : 0
    let stableKg: number | null = null
    if (mode === 1 && pos + 5 <= 16) {
      const w = getU32BE(data, pos + 1)
      const gram = w & 0x3FFFF
      if (((w >>> 31) & 1) === 1) stableKg = gram / 1000
    }
    return { type: 'adc', stableKg, unit }
  }
  if (pkg === PKG_HISTORY) return { type: 'history' }
  if (pkg === PKG_SETTING) return { type: 'setting', operateType: raw[2] }
  return null
}

export function appToScaleProfile(profile: Profile, latestWeightKg: number): ScaleProfile {
  return {
    userIndex: 1,
    heightCm: Math.round(profile.heightCm),
    weightKg: latestWeightKg,
    age: Math.round(profile.age),
    sex: profile.sex === 'male' ? 1 : 2,
    targetWeightKg: profile.targetWeightKg,
    unit: 0,
    flags: 0,
  }
}
