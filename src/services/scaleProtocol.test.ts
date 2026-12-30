import { describe, it, expect } from 'vitest'
import {
  matchScaleAd, buildSetTimeFrame, buildUserListFrame, buildUserInfoFrame, buildAckFrame,
  parseNotification, appToScaleProfile, hexToBytes,
} from './scaleProtocol'
import { DEFAULT_PROFILE } from './recordService'

const P = { userIndex: 1, heightCm: 170, weightKg: 60, age: 30, sex: 1 as const, targetWeightKg: 60, unit: 0 as const, flags: 0 }

describe('matchScaleAd', () => {
  it('解析 0x27AC service data 得到倒序 MAC 和协议版本', () => {
    // AD: len=10, type=0x16, data = AC 27 + 7 字节 payload
    const ad = hexToBytes('0A 16 AC 27 0A 51 3D 00 5C D0 01')
    expect(matchScaleAd('AFU-WL-TZ-A1', ad)).toEqual({ mac: 'D0:5C:00:3D:51:0A', protocolVer: 1 })
  })

  it('非 AFU-WL 名字或缺少 0x27AC service data 返回 null', () => {
    const ad = hexToBytes('0A 16 AC 27 0A 51 3D 00 5C D0 01')
    expect(matchScaleAd('MI Scale', ad)).toBeNull()
    expect(matchScaleAd('AFU-WL-TZ-A1', hexToBytes('02 01 06'))).toBeNull()
  })
})

describe('帧编码（与文档实测示例逐字节一致）', () => {
  it('设置时间帧', () => {
    expect(buildSetTimeFrame(0x6B324F40, 8 * 3600))
      .toEqual(hexToBytes('AC 27 08 6B 32 4F 40 20 00 00 00 00 00 00 00 00 00 00 DF 33'))
  })

  it('单用户列表帧', () => {
    expect(buildUserListFrame(P))
      .toEqual(hexToBytes('AC 27 01 00 01 AA 17 70 1E 01 00 D1 23'))
  })

  it('当前用户信息帧（unit=0）', () => {
    expect(buildUserInfoFrame(0x6B324F40, 8 * 3600, P))
      .toEqual(hexToBytes('AC 27 6B 32 4F 40 20 00 01 AA 17 70 1E 01 17 70 00 00 D0 F4'))
  })

  it('ACK 0xD6', () => {
    expect(buildAckFrame(0xD6))
      .toEqual(hexToBytes('AC 27 04 D6 00 00 00 00 00 00 00 00 00 00 00 00 00 00 DF B9'))
  })

  it('时区偏移按 /900 取整', () => {
    expect(buildSetTimeFrame(0x6B324F40, 5.5 * 3600)[7]).toBe(0x16)
  })
})

describe('parseNotification', () => {
  it('稳定称重包 61.55kg', () => {
    expect(parseNotification(hexToBytes('AC 29 80 68 F0 6E 02 00 05 40 00 64 00 00 00 00 00 29 D5 0F')))
      .toEqual({ type: 'weight', kg: 61.55, stable: true, gram: 61550, unit: 0 })
  })

  it('实时包 61.85kg 且 stable=false', () => {
    // 文档 10.3 的实时样例末字节为 0x06，按 sum(raw[2..18]) & 0x1F 应为 0x1C，此处按校验规则修正
    expect(parseNotification(hexToBytes('AC 29 00 68 F1 9A 02 00 05 40 00 64 00 00 00 00 00 29 D5 1C')))
      .toEqual({ type: 'weight', kg: 61.85, stable: false, gram: 61850, unit: 0 })
  })

  it('unit=3（斤）包解析出 unit=3', () => {
    const raw = hexToBytes('AC 29 80 68 F0 6E 02 00 05 40 00 64 00 00 00 00 00 29 D5 0F')
    raw[19] = ((3 << 5) | (sumLow5(raw))) & 0xFF
    expect(parseNotification(raw)).toMatchObject({ type: 'weight', stable: true, unit: 3 })
  })

  it('ADC 包带稳定体重', () => {
    expect(parseNotification(hexToBytes('AC 29 02 00 00 00 00 00 01 80 68 F0 6E 00 00 00 00 29 D6 08')))
      .toEqual({ type: 'adc', stableKg: 61.55, unit: 0 })
  })

  it('历史包与设置包', () => {
    expect(parseNotification(hexToBytes('AC 29 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 D8 18')))
      .toEqual({ type: 'history' })
    expect(parseNotification(hexToBytes('AC 29 09 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 DF 08')))
      .toEqual({ type: 'setting', operateType: 0x09 })
  })

  it('校验和错误、长度不足、帧头错误返回 null', () => {
    const good = hexToBytes('AC 29 80 68 F0 6E 02 00 05 40 00 64 00 00 00 00 00 29 D5 0F')
    const bad = good.slice(); bad[19] ^= 0x01
    expect(parseNotification(bad)).toBeNull()
    expect(parseNotification(good.slice(0, 10))).toBeNull()
    const wrongHeader = good.slice(); wrongHeader[0] = 0xAB
    expect(parseNotification(wrongHeader)).toBeNull()
  })
})

describe('appToScaleProfile', () => {
  it('从个人档案与最新体重映射', () => {
    expect(appToScaleProfile(DEFAULT_PROFILE, 68.4)).toEqual({
      userIndex: 1, heightCm: 175, weightKg: 68.4, age: 25, sex: 1, targetWeightKg: 65, unit: 0, flags: 0,
    })
  })
})

function sumLow5(raw: Uint8Array): number {
  let s = 0
  for (let i = 2; i <= 18; i++) s += raw[i]
  return s & 0x1F
}
