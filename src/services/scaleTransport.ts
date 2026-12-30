import { Capacitor, registerPlugin } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'

export type ScaleDevice = { name: string; address: string; rssi: number; ad: Uint8Array }

export interface ScaleTransport {
  ensurePermissions(): Promise<void>
  startScan(onFound: (d: ScaleDevice) => void): Promise<void>
  stopScan(): Promise<void>
  connect(address: string): Promise<void>
  disconnect(): Promise<void>
  write(bytes: Uint8Array): Promise<void>
  onNotification(cb: (bytes: Uint8Array) => void): () => void
  onDisconnected(cb: () => void): () => void
  onError(cb: (message: string) => void): () => void
}

type DeviceFoundEvent = { name: string; address: string; rssi: number; ad: string }
type DataEvent = { data: string }
type ErrorEvent = { message: string }

type ScaleBlePlugin = {
  ensurePermissions(): Promise<void>
  startScan(): Promise<void>
  stopScan(): Promise<void>
  connect(options: { address: string }): Promise<void>
  disconnect(): Promise<void>
  write(options: { data: string }): Promise<void>
  addListener(event: 'deviceFound', cb: (d: DeviceFoundEvent) => void): Promise<PluginListenerHandle>
  addListener(event: 'notification', cb: (d: DataEvent) => void): Promise<PluginListenerHandle>
  addListener(event: 'disconnected', cb: () => void): Promise<PluginListenerHandle>
  addListener(event: 'error', cb: (d: ErrorEvent) => void): Promise<PluginListenerHandle>
}

export function bytesToBase64(b: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i])
  return btoa(bin)
}

export function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function isScaleBleSupported(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isNativePlatform()
}

export function nativeScaleTransport(): ScaleTransport {
  const plugin = registerPlugin<ScaleBlePlugin>('ScaleBle')

  function removeOn(handlePromise: Promise<PluginListenerHandle>): () => void {
    let removed = false
    return () => {
      if (removed) return
      removed = true
      void handlePromise.then((h) => h.remove()).catch(() => {})
    }
  }

  let scanRemove: (() => void) | null = null

  return {
    ensurePermissions: () => plugin.ensurePermissions(),
    startScan: async (onFound) => {
      scanRemove?.()
      scanRemove = removeOn(plugin.addListener('deviceFound', (d) => {
        onFound({ name: d.name, address: d.address, rssi: d.rssi, ad: base64ToBytes(d.ad) })
      }))
      await plugin.startScan()
    },
    stopScan: async () => {
      scanRemove?.()
      scanRemove = null
      await plugin.stopScan()
    },
    connect: (address) => plugin.connect({ address }),
    disconnect: () => plugin.disconnect(),
    write: (bytes) => plugin.write({ data: bytesToBase64(bytes) }),
    onNotification: (cb) => removeOn(plugin.addListener('notification', (d) => cb(base64ToBytes(d.data)))),
    onDisconnected: (cb) => removeOn(plugin.addListener('disconnected', () => cb())),
    onError: (cb) => removeOn(plugin.addListener('error', (d) => cb(d.message))),
  }
}
