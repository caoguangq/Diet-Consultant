# 体脂秤 BLE 连接设计（阿福 AFU-WL-TZ-A1）

日期：2026-12-28
状态：待用户确认

## 1. 背景与目标

用户有一台阿福体脂秤 `AFU-WL-TZ-A1`（型号 `FG2313UWB-D`，ICOMON 代工，协议 `ScaleNew2` / 27 协议，见仓库根目录 `体重秤连接信息.md`），希望减脂饮食顾问 App 能直接连接秤读取体重，省去手动输入。

**为什么这样做**：体重是趋势计算、顾问规则（BMR/TDEE 取决于最新体重）的核心输入，手动录入容易忘、容易填错。秤的 BLE 协议已通过反编译 + 实测确认：无需配对、无需厂商账号、无需云端，App 直接与秤通信即可拿到稳定体重。

**成功的样子**：在记录页点「连接体重秤」→ 秤端显示连接成功 → 上秤后收到稳定体重并弹出确认弹窗 → 点保存后体重记录出现在当天的记录与趋势里。

## 2. 目标与非目标

### 目标

- 安卓 App 内扫描并连接 `AFU-WL` 秤，完成握手（设置时间 / 用户列表 / 当前用户信息三帧），接收稳定体重（`0xD5` 包）。
- 收到稳定体重后先弹现有体重记录弹窗（预填 kg、今天日期、标准晨称），用户点保存才写入 IndexedDB。
- 每次连接重新扫描，不记住设备、不自动连。
- 协议编解码在 TypeScript 中实现并有单元测试，用文档里的实测十六进制帧作为测试样本。

### 非目标

- 不解析体脂、肌肉率、水分等阻抗数据。`0xD6` 包只按协议回 ACK，不参与计算。
- 不支持 iOS PWA。Safari 无 Web Bluetooth，iPhone 上仍手动输入，界面给出提示。
- 不支持文档里提到的另一条 `FC50` 协议（`AFU_BH_TZ`）。
- 不做后台自动同步、不保存设备地址、不自动写入记录。
- 不做连接历史列表/多设备管理；扫描命中第一台匹配的秤即连接。

### 反目标

- 不为了只接一台秤引入新的 npm 依赖或 Kotlin Gradle 插件。
- 不在 Web 端伪造蓝牙数据或静默失败；不支持时明确提示。

## 3. 约束

- 运行环境：Capacitor 6 安卓 WebView（`com.dietadvisor.app`，minSdk 22，target/compileSdk 34），React 18 + TypeScript strict，Vitest。
- 安卓工程当前只有 Java（`MainActivity.java`），`android/build.gradle` 无 Kotlin 插件，因此原生插件用 Java 写，避免新增构建配置和网络依赖。
- 现有数据模型 `Weight { id, date, kg, standard, note, createdAt }` 与体重记录弹窗 `RecordDialog` 可直接复用，无需改 `types.ts`。
- 用户档案 `Profile`（sex/age/heightCm/currentWeightKg/targetWeightKg）与最新体重用于填充秤的用户信息帧。
- 安全与隐私：不引入任何账号、密钥；BLE 权限只在用户点击连接时申请。

## 4. 方案选择（已由用户选定 B）

| 方案 | 做法 | 取舍 |
|---|---|---|
| A. 全部协议逻辑写进原生插件 | 把文档第 9 节 Kotlin 参考实现搬进安卓工程，JS 只调 scan/connect | 工作量最小，但协议无法用现有 Vitest 覆盖，只能真机试；且工程未启用 Kotlin 插件，需改用 Java 或加 Kotlin 构建插件 |
| **B. 薄原生传输层 + TS 协议层（选定）** | 原生 Java 插件只做权限、扫描、连接、notify、串行写；广播识别、帧编码、包解析、校验和全在 TS | 多一层桥接样板代码，但协议可用实测帧做单测，与项目现有 services 风格一致，出错能在电脑上先发现 |
| C. `@capacitor-community/bluetooth-le` + TS 协议层 | 蓝牙传输用社区插件 | 为单个秤引入新 npm 依赖；权限和 manifest 仍要改；通用封装反而增加理解成本 |

交互（用户已确认）：收到稳定体重 → 弹出既有体重记录弹窗（预填）→ 用户保存才入库；可取消连接。

## 5. 总体结构

```
android/app/src/main/java/com/dietadvisor/app/
  MainActivity.java          注册 ScaleBlePlugin
  ScaleBlePlugin.java        薄传输层（Java，Android BLE API）
android/app/src/main/AndroidManifest.xml   蓝牙权限声明
src/services/
  scaleTransport.ts          传输层接口 + Capacitor 原生实现 + 支持判断
  scaleProtocol.ts           纯函数：广播解析、帧编码、通知解析、校验和
  scaleService.ts            流程编排（可注入假传输层，便于测试）
src/pages/RecordsPage.tsx    「连接体重秤」按钮 + 连接状态面板 + 成功弹窗
src/services/scaleProtocol.test.ts
src/services/scaleService.test.ts
```

依赖方向：`RecordsPage → scaleService → (scaleProtocol, scaleTransport) → ScaleBlePlugin`。`scaleProtocol` 不依赖 Capacitor，可在 node 环境跑测试。

## 6. 详细设计

### 6.1 原生插件 `ScaleBlePlugin`（Java）

Capacitor 插件名 `ScaleBle`，注册方式：`MainActivity.onCreate` 中 `registerPlugin(ScaleBlePlugin.class)`。

**Manifest 权限**

```xml
<uses-permission android:name="android.permission.BLUETOOTH_SCAN"
    android:usesPermissionFlags="neverForLocation" />
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
<uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" android:maxSdkVersion="30" />
<uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />
```

**方法**

| 方法 | 行为 |
|---|---|
| `ensurePermissions()` | 运行时申请：API ≥31 申请 `BLUETOOTH_SCAN` + `BLUETOOTH_CONNECT`；API 23–30 申请 `ACCESS_FINE_LOCATION`。已授权直接返回。拒绝时 reject「需要蓝牙权限才能连接体重秤」。同时检查蓝牙已开启，未开启 reject「请先打开手机蓝牙」。 |
| `startScan()` | `BluetoothLeScanner.startScan(null, SCAN_MODE_LOW_LATENCY, callback)`。每个扫描结果 emit `deviceFound`：`{ name, address, rssi, ad }`，其中 `ad` 是 `scanRecord.getBytes()` 的 base64。原生侧不过滤，识别交给 TS。 |
| `stopScan()` | 停止扫描（幂等）。 |
| `connect({ address })` | `adapter.getRemoteDevice(address).connectGatt(ctx, false, cb, TRANSPORT_LE)`。`onConnectionStateChange` 连接成功后 `discoverServices()`；找到 `FFB0` 下的 `FFB1`/`FFB2`，设 `setCharacteristicNotification(FFB2, true)` 并写 CCCD `01 00`（API ≥33 用 `writeDescriptor(desc, value)`，低版本用旧 API）；CCCD 写成功后 resolve（JS 此时才发握手帧）。期间断开或失败则 reject。 |
| `disconnect()` | 清空写队列、断开并关闭 GATT（幂等）。 |
| `write({ data })` | 写 `FFB1`，`WRITE_TYPE_DEFAULT`（带响应），串行队列：同一时刻只发一帧，等 `onCharacteristicWrite` 回调后 resolve 并从队列取下一帧（API ≥33 用 `writeCharacteristic(char, value, writeType)`）。失败时清空队列并 reject，emit `error`。 |

**事件**

| 事件 | 负载 | 说明 |
|---|---|---|
| `deviceFound` | `{ name, address, rssi, ad }` | 扫描命中（`ad` 为 base64 原始广播字节） |
| `notification` | `{ data }` | `FFB2` 通知原始字节（base64）；API ≥33 用三参数 `onCharacteristicChanged` 重载，低版本用已弃用的两参数版本 |
| `disconnected` | `{ reason }` | 连接断开（用户主动 disconnect 也会触发，JS 侧幂等处理） |
| `error` | `{ message }` | 扫描失败、意外断连等 |

约束：`@SuppressLint("MissingPermission")` 覆盖 BLE 调用，权限已在 `ensurePermissions` 中保证。CCCD 写成功（连接就绪）时为 Activity 加 `FLAG_KEEP_SCREEN_ON`，断开/清理时清除，避免用户放下手机等上秤时熄屏导致 WebView 被节流、收不到通知。

### 6.2 传输层 `scaleTransport.ts`

```ts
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
```

- `isScaleBleSupported()`：`Capacitor.getPlatform() === 'android'`（iOS/浏览器返回 false）。
- `nativeScaleTransport()`：用 `registerPlugin('ScaleBle')` + `addListener` 实现；base64 与 `Uint8Array` 用 `btoa` / `atob` 手写转换（不新增依赖，注意按字节拼接避免超长参数）。

### 6.3 协议层 `scaleProtocol.ts`

全部大端。类型：

```ts
export type ScaleProfile = {
  userIndex: number; heightCm: number; weightKg: number; age: number
  sex: 1 | 2; targetWeightKg: number; unit: 0 | 1 | 2 | 3; flags: number
}

export type ScaleNotification =
  | { type: 'weight'; kg: number; stable: boolean; gram: number; unit: number }
  | { type: 'adc'; stableKg: number | null; unit: number }
  | { type: 'history' }
  | { type: 'setting'; operateType: number }
  | null
```

**函数**

1. `matchScaleAd(name: string, ad: Uint8Array): { mac: string; protocolVer: number } | null`
   - 遍历 AD 结构（`len, type, data[len-1]`）。命中条件：type `0x16` 且前两字节为 `AC 27`（小端 16-bit UUID `0x27AC`），或设备名以 `AFU-WL` 开头且同样带 `0x27AC` service data。文档实测两种条件同时满足。
   - payload ≥7 字节：前 6 字节倒序拼 MAC（大写冒号格式），第 7 字节 `protocolVer`。
   - 若有名字但不是 `AFU-WL` 前缀则返回 null。

2. `buildSetTimeFrame(nowSec: number, tzOffsetSec: number): Uint8Array` — 20 字节，`[2]=0x08`，`[3..6]=Unix 秒大端 u32`，`[7]=floor(tzOffsetSec/900) & 0xFF`，`[18]=0xDF`，`[19]=sum(frame[2..18]) & 0xFF`。

3. `buildUserListFrame(p: ScaleProfile): Uint8Array` — 单用户 13 字节：`[2]=1, [3]=0, [4]=userIndex, [5]=heightCm, [6..7]=round(weightKg*100) 大端 u16, [8]=age, [9]=sex, [10]=0, [11]=0xD1, [12]=sum(frame[2..11]) & 0xFF`。

4. `buildUserInfoFrame(nowSec, tzOffsetSec, p): Uint8Array` — 20 字节：`[2..5]=时间, [6]=时区, [7]=unit(0=kg), [8]=userIndex, [9]=heightCm, [10..11]=体重×100, [12]=age, [13]=sex, [14..15]=目标体重×100, [16]=flags, [17]=0, [18]=0xD0, [19]=sum(frame[2..18]) & 0xFF`。

5. `buildAckFrame(replyCmd: number): Uint8Array` — 20 字节：`[2]=0x04, [3]=replyCmd, [18]=0xDF, [19]=校验和`。

6. `parseNotification(raw: Uint8Array): ScaleNotification`
   - 长度 <20、`raw[0]!==0xAC`、`raw[1]!==0x29` 返回 null；校验 `(sum(raw[2..18]) & 0x1F) === (raw[19] & 0x1F)`，不通过返回 null。
   - `unit = (raw[19] >> 5) & 7`，`pkg = raw[18]`。
   - `0xD5`：`data = raw[2..17]`，`W = 大端 u32(data[0..3])`，`gram = W & 0x3FFFF`，`stable = (W >>> 31) === 1`，返回 `{ type:'weight', kg: gram/1000, stable, gram, unit }`（kg 保留 3 位小数由调用方按需取 `Math.round(gram/10)/100`）。
   - `0xD6`：`n = data[0]`，ADC 数组 `data[2..2+2n-1]`（大端 u16），`mode = data[2+2n]`；`mode===1` 且后面有 `W` 时取稳定体重 `stableKg`，否则 null。仍返回 `{ type:'adc', ... }`，由 service 回 ACK `0xD6`。
   - `0xD8`：返回 `{ type:'history' }`，由 service 回 ACK `0xD8`。
   - `0xDF`：返回 `{ type:'setting', operateType: raw[2] }`，不处理。

7. `appToScaleProfile(profile: Profile, latestWeightKg: number): ScaleProfile`
   - `userIndex: 1, heightCm: round(profile.heightCm), weightKg: latestWeightKg, age: round(profile.age), sex: profile.sex === 'male' ? 1 : 2, targetWeightKg: profile.targetWeightKg, unit: 0, flags: 0`。
   - `latestWeightKg` 取最新标准称体重，无则 `profile.currentWeightKg`（与 `rulesService.latestWeightKg` 同口径，抽成 `recordService` 的公共函数或直接在 service 内查询 `listWeights()`）。

### 6.4 编排 `scaleService.ts`

```ts
export type ScaleConnection = {
  onStatus: (status: ScaleStatus) => void
  cancel: () => void
}
export type ScaleStatus =
  | { kind: 'scanning' }
  | { kind: 'connecting'; device: ScaleDevice }
  | { kind: 'connected' }
  | { kind: 'done'; kg: number }
  | { kind: 'error'; message: string }

export function connectScale(t: ScaleTransport, profile: Profile, latestKg: number): Promise<number> & { cancel(): void }
```

为了可测，导出 `createScaleSession(transport, profile, latestKg, onStatus)` 返回 `{ promise, cancel }`。

流程：

1. `onStatus({kind:'scanning'})` → `ensurePermissions()` → `startScan`。
2. 扫描 10 秒内首次 `matchScaleAd(name, ad)` 命中 → `stopScan()` → `onStatus({kind:'connecting', device})` → `connect(device.address)`。
3. 连接成功 → 依次 `write` 三帧：`buildSetTimeFrame(unixNow, tzOffsetSec)`、`buildUserListFrame(sp)`、`buildUserInfoFrame(unixNow, tzOffsetSec, sp)`（`tzOffsetSec = -new Date().getTimezoneOffset() * 60`）→ `onStatus({kind:'connected'})`。
4. 监听 `onNotification`：解析；`type==='weight'` 且 `stable && unit===0` 且本次会话未上报过 → 记下 kg（`Math.round(gram / 10) / 100`）→ `stopScan`、`disconnect`、`onStatus({kind:'done', kg})` → resolve。`stable===false` 忽略（不展示实时值，避免 UI 频繁抖动）。`type==='adc'` → `write(buildAckFrame(0xD6))`（失败仅记录，不中断）→ 若 `stableKg != null && unit===0` 且未上报过，按稳定值处理。`type==='history'` → `write(buildAckFrame(0xD8))`。
5. 错误：扫描超时 → 「没找到体重秤，请踩一下秤唤醒后重试」；连接失败/断开 → 「连接已断开，请重试」；权限拒绝/蓝牙未开 → 用原 reject 文案；写帧失败 → 「与体重秤通信失败，请重试」。所有错误路径 `stopScan` + `disconnect` 后 reject。
6. `cancel()`：停止扫描、断开连接、reject 为取消（UI 不显示错误）；所有 promise 只 settle 一次。
7. 连接后 60 秒仍未收到稳定体重 → 保持连接、静默不报错（秤需要踩醒）；由用户点取消。UI 文案提示「已连接，请上秤称重」。

### 6.5 界面（`RecordsPage.tsx`）

- 体重按钮行增加「连接体重秤」按钮（与「＋ 记一顿」「＋ 记体重」同排）。
- 点击：
  - `isScaleBleSupported()` 为 false → 复用 `flash('连接体重秤仅支持安卓 App')`。
  - 为 true → 调 `createScaleSession(nativeScaleTransport(), await getProfile(), latestKg)`，页面显示连接面板（卡片 + 状态文案 + 「取消」按钮）：
    - 扫描中：`正在扫描附近的体重秤…（请踩一下秤唤醒）`
    - 连接中：`正在连接 ${device.name}…`
    - 已连接：`已连接，请上秤称重…`
    - 错误：显示错误文案 + 「重试」（重新发起）与「关闭」。
  - `done`：关闭面板，设置 `editWeight = null`，`setDialog({ type:'weight', date: todayStr(), kg, standard: true, note: '' })`，复用现有 `RecordDialog`。保存走现有 `handleSaved → saveDraft`；关闭则不写入。
- 卸载页面或面板取消时调用 `cancel()`。
- 由 `scaleService` 在 done 时已经断开连接，无需额外处理。

### 6.6 构建与文档

- 不改 `package.json`、不加依赖；`npm run build` + `npx cap sync android` + `gradlew assembleDebug` 流程不变。
- `README.md` 功能与已知限制补充：安卓可连接阿福 BLE 秤，iOS PWA 不支持。

## 7. 测试

- `scaleProtocol.test.ts`（纯函数，node 环境）：
  - 广播解析：用文档 `payload = 0A 51 3D 00 5C D0 01` → MAC `D0:5C:00:3D:51:0A`、ver 1；非 `AFU-WL` 名字返回 null。
  - 帧编码逐字节等于文档示例：设置时间 `AC 27 08 6B 32 4F 40 20 ... DF 33`、用户列表 `AC 27 01 00 01 AA 17 70 1E 01 00 D1 23`、用户信息 `AC 27 6B 32 4F 40 20 00 01 AA 17 70 1E 01 17 70 00 00 D0 F4`、ACK `AC 27 04 D6 ... DF B9`。
  - 通知解析：稳定帧 → `61.55 / stable / unit 0`；实时帧 → `61.85 / stable=false`（文档 10.3 的实时样例末字节 0x06 与校验规则算出的 0x1C 不符，以校验规则为准，测试样本使用 0x1C）；ADC 帧 → `stableKg 61.55`；校验和错误的帧 → null；长度不足 → null。
- `scaleService.test.ts`（注入假 transport，fake timers）：
  - 正常流程：握手三帧顺序与内容、连接后收到 ADC 帧会回 ACK、稳定体重只触发一次、完成后断开。
  - 扫描超时、连接失败、写失败、取消各路径的状态与 reject 文案。
- `RecordsPage.test.tsx` 补充（可选）：不支持平台点按钮给出提示。
- 原生 Java 插件无自动化测试，需真机验证：扫描、连接、握手后单位切 kg、稳定值上报、取消与异常断开。

## 8. 风险与注意点

- 协议细节易错：大端、FFB1 必须带响应串行写、`0xD6` 必须回 ACK 否则秤可能重发。TS 单测用实测帧锁住。
- Windows 开发机在浏览器调试时无 BLE，只能测「不支持提示」；真机测需要 APK。
- 扫描期间不能同时打开阿福 App，否则阿福会抢连并占用秤。
- 秤休眠时不广播，用户需踩一下或按键唤醒；扫描超时文案要提示这一点。
- 握手前上报的 `unit=3`（斤）帧一律忽略，只接受 `unit=0` 的稳定 kg。
- `android/` 目录由 Capacitor 生成但已入库；`MainActivity.java`、`AndroidManifest.xml`、新插件文件属于手工维护，`cap sync` 不会覆盖。

## 9. 留给实现者的空间

- 状态面板的具体样式与 CSS（复用 `.card` / `.row` / `.btn` 即可）。
- Java 代码拆分方式（单文件插件即可）、日志标签命名。
- `latestKg` 公共函数的放置位置（`recordService` 或 `scaleService` 内部）。
- 扫描超时时长、写队列错误回调细节等可按实现便利微调，但不得改变上述帧格式、事件与文案语义。
