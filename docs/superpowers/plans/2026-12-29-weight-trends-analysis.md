# 体重秤移至趋势页 + 体重分析 + 对话读取体重 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 体重秤连接与确认流程移到趋势页；趋势页展示本地体重分析并可让顾问 AI 解读；对话提示词包含近 14 天标准晨称明细与 7/30 天趋势统计。

**Architecture:** 在 `statsService.ts` 新增纯函数 `analyzeWeight`（标准晨称、`date <= today`、同日取最后一条）供趋势页与 `promptBuilder` 共用；趋势页承接原记录页的 `scaleService`/`scaleTransport` 连接 UI 与 `RecordDialog`，并新增本地分析区与 `sendChat` AI 解读；`ChatPage` 仅多传 `profile.targetWeightKg`。

**Tech Stack:** React 18 + TypeScript strict + Vitest；复用现有 `aiClient.sendChat` / `rulesService.getRulesText` / `promptBuilder.buildSystemPrompt` / `Markdown`；无新依赖、无原生改动。

**Spec:** `docs/superpowers/specs/2026-12-29-weight-trends-analysis-design.md`

## Global Constraints

- 分析只用 `standard === true` 且 `date <= today` 的记录；同一天多条取 `createdAt` 最大的一条作为当日代表。
- 数值统一 `round2`（`Math.round(n * 100) / 100`，避免 `-0`）。
- 提示词保留现有「最近体重：…；前一次 …」格式（改用同一每日标准序列；无记录仍为「最近体重：暂无」）。
- 不新增 npm 依赖、不改 `types.ts`、不改体重秤协议与原生插件。
- 记录页保留手动「＋ 记体重」、当日体重列表、编辑删除；只移除体重秤相关代码。
- 不执行 git commit/push。

## Review Focus

- 未来日期（`date > today`）的标准称出现在 `latest`/明细/统计/提示词里：必须被完全忽略，三个口径一致。
- 同日多条标准称：统计只取最后一条，`recent14` 与提示词明细不重复；同日一条时不产生 0 差值伪趋势（只有一天时 change7/30 为 null）。
- 数据不足以计算（无记录/只有一天/跨度 <7 天）：指标显示「—」或「暂无」，不产生 NaN；状态回退逻辑正确。
- 趋势页收到稳定体重保存后：图表、最新标准晨称、本地分析立即刷新；取消弹窗不写入。
- AI 解读无模型/无密钥/请求失败/组件卸载：给出明确提示、不抛未捕获异常、卸载时 abort 请求。
- 记录页移除连接功能后仍可正常手动记体重、显示列表，且不再出现「连接体重秤」。

---

### Task 1: `analyzeWeight` 纯函数

**Files:**
- Modify: `src/services/statsService.ts`
- Test: `src/services/statsService.test.ts`

**Interfaces:**
- Produces:
  - `export type WeightTrendStatus = 'insufficient' | 'reached-target' | 'losing-fast' | 'losing-steady' | 'losing-slow' | 'gaining' | 'stable'`
  - `export type WeightAnalysis = { latest: Weight | null; recent14: Weight[]; change7: number | null; change30: number | null; weeklyRate: number | null; toTargetKg: number | null; range7Kg: number | null; status: WeightTrendStatus; advice: string }`
  - `export function analyzeWeight(weights: Weight[], today: string, targetWeightKg?: number): WeightAnalysis`

- [ ] **Step 1: 写失败测试**（追加到 `statsService.test.ts`）

```ts
import { analyzeWeight } from './statsService'
import { addDays } from './date'

const std = (date: string, kg: number, createdAt = 1, standard = true): Weight => ({
  id: `${date}-${createdAt}`, date, kg, standard, note: '', createdAt,
})

describe('analyzeWeight', () => {
  const today = '2026-12-24'
  it('按每日标准晨称计算变化、周均、距目标、波动与状态', () => {
    const ws: Weight[] = [
      std('2026-11-20', 71.0),          // 30 天窗口外
      std('2026-11-25', 70.5),          // 30 天窗口首
      std('2026-12-10', 70.0),          // 14 天明细外
      std('2026-12-20', 69.6),
      std('2026-12-23', 68.0, 1, false), // 非标准，忽略
      std('2026-12-24', 69.3, 10),
      std('2026-12-24', 69.2, 20),       // 同日取最后一条
      std('2026-12-30', 65.0),           // 未来日期，忽略
    ]
    const a = analyzeWeight(ws, today, 65)
    expect(a.latest?.kg).toBe(69.2)
    expect(a.latest?.date).toBe('2026-12-24')
    expect(a.recent14.map((w) => `${w.date}:${w.kg}`)).toEqual(['2026-12-20:69.6', '2026-12-24:69.2'])
    expect(a.change7).toBe(-0.4)
    expect(a.change30).toBe(-1.3)
    expect(a.weeklyRate).toBe(-0.31) // -1.3 / 29 * 7 = -0.3138
    expect(a.toTargetKg).toBe(4.2)
    expect(a.range7Kg).toBe(0.4)
    expect(a.status).toBe('losing-steady')
    expect(a.advice).toBe('减重节奏在健康范围内，继续保持。')
  })

  it('无标准称时返回不足状态', () => {
    const a = analyzeWeight([std('2026-12-23', 69.0, 1, false)], today, 65)
    expect(a.latest).toBeNull()
    expect(a.recent14).toEqual([])
    expect(a.change7).toBeNull()
    expect(a.change30).toBeNull()
    expect(a.weeklyRate).toBeNull()
    expect(a.toTargetKg).toBeNull()
    expect(a.range7Kg).toBeNull()
    expect(a.status).toBe('insufficient')
    expect(a.advice).toBe('标准晨称记录还不够多，继续每天称重就能看出趋势。')
  })

  it('达到目标体重优先判定 reached-target', () => {
    const a = analyzeWeight([std('2026-12-20', 65.5), std('2026-12-24', 64.8)], today, 65)
    expect(a.change7).toBe(-0.7)
    expect(a.weeklyRate).toBeNull() // 窗口跨度 4 天 < 7
    expect(a.toTargetKg).toBe(-0.2)
    expect(a.status).toBe('reached-target')
    expect(a.advice).toBe('已达到目标体重，注意保持当前习惯。')
  })

  it('跨度不足 7 天时用近 7 天变化折算周速率判断状态', () => {
    const slow = analyzeWeight([std('2026-12-21', 70.0), std('2026-12-24', 69.8)], today, 65)
    expect(slow.weeklyRate).toBeNull()
    expect(slow.status).toBe('losing-slow')

    const gain = analyzeWeight([std('2026-12-21', 70.0), std('2026-12-24', 70.5)], today, 65)
    expect(gain.status).toBe('gaining')
    expect(gain.advice).toBe('体重有回升趋势，建议回顾近期的热量和蛋白记录。')
  })

  it('只有一天标准称时变化为 null，波动为 0', () => {
    const a = analyzeWeight([std('2026-12-24', 69.2)], today, 65)
    expect(a.change7).toBeNull()
    expect(a.change30).toBeNull()
    expect(a.weeklyRate).toBeNull()
    expect(a.range7Kg).toBe(0)
    expect(a.status).toBe('insufficient')
    expect(addDays('2026-12-24', -6)).toBe('2026-12-18')
  })
})
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run src/services/statsService.test.ts` → `analyzeWeight` 不存在/导出失败。
- [ ] **Step 3: 实现**（`src/services/statsService.ts`，导入 `addDays`、`parseDateStr` from `./date`）：
  - `round2(n)`：`const r = Math.round(n * 100) / 100; return r === 0 ? 0 : r`。
  - 每日序列：过滤 `w.standard && w.date <= today`，按 date 分组取 `createdAt` 最大者，按 date 升序。
  - `windowOf(days)`：`first = addDays(today, -(days - 1))`，取序列中 `date >= first && date <= today`。
  - `windowChange(days)`：窗口 <2 条 → null，否则 `round2(last.kg - first.kg)`。
  - `weeklyRate`：30 天窗口 ≥2 条时 `span = Math.round((parseDateStr(last.date).getTime() - parseDateStr(first.date).getTime()) / 86400000)`；`span >= 7 ? round2((last.kg - first.kg) / span * 7) : null`。
  - `range7Kg`：7 天窗口无记录 → null，否则 `round2(max - min)`。
  - `recent14`：序列中 `date >= addDays(today, -13)`。
  - `toTargetKg`：`latest && targetWeightKg != null ? round2(latest.kg - targetWeightKg) : null`。
  - `status`/`advice` 按 spec §5.1 判定顺序与文案；`weeklyRate === null && change7 !== null` 时用 `change7 * (7 / 6)` 做阈值判定。
- [ ] **Step 4: 运行确认通过**：`npx vitest run src/services/statsService.test.ts` 全绿；`npx tsc --noEmit` 通过。

### Task 2: 提示词体重明细/趋势 + 对话传目标体重

**Files:**
- Modify: `src/services/promptBuilder.ts`
- Modify: `src/pages/ChatPage.tsx`
- Test: `src/services/promptBuilder.test.ts`

**Interfaces:**
- Consumes: Task 1 `analyzeWeight`, `WeightAnalysis`。
- Produces: `PromptContext` 增加 `targetWeightKg?: number`（其余字段不变）。

- [ ] **Step 1: 更新测试**（`promptBuilder.test.ts`）：
  - 在现有 `ctx.weights` 数组最前加 `{ id: 'c', date: '2026-12-11', kg: 79.5, standard: true, note: '', createdAt: 0 }`，`ctx` 增加 `targetWeightKg: 75`。
  - 第一用例追加断言：
    ```ts
    expect(s).toContain('近 14 天标准晨称：2026-12-11 79.5kg；2026-12-18 78.9kg；2026-12-24 79.1kg')
    expect(s).toContain('体重趋势：近 7 天 +0.20 kg；近 30 天 -0.40 kg；周均 -0.22 kg/周；距目标 +4.10 kg（目标 75 kg）')
    expect(s).toContain('体重评估：体重在缓慢下降，坚持标准晨称记录。')
    ```
  - 第二用例追加断言：`expect(s).toContain('近 14 天标准晨称：暂无')`、`expect(s).toContain('体重趋势：近 7 天 暂无')`。
- [ ] **Step 2: 运行确认失败**：`npx vitest run src/services/promptBuilder.test.ts`。
- [ ] **Step 3: 实现**：
  - `promptBuilder.ts`：`buildSystemPrompt` 内调用 `analyzeWeight(weights, today, targetWeightKg)`；`最近体重` 改为使用 `analysis.latest` 与 `analysis.recent14` 倒数第二条（保持现有文案格式）；在最近体重行后追加：
    - `近 14 天标准晨称：${analysis.recent14.length ? analysis.recent14.map(w => `${w.date} ${w.kg}kg`).join('；') : '暂无'}`
    - `体重趋势：近 7 天 ${fmt(change7)}；近 30 天 ${fmt(change30)}；周均 ${fmt(weeklyRate)} kg/周${targetWeightKg != null ? `；距目标 ${fmt(toTargetKg)} kg（目标 ${targetWeightKg} kg）` : ''}`，其中 `fmt(n)`：`null` → `'暂无'`，否则 `${n > 0 ? '+' : ''}${n.toFixed(2)} kg` **注意**：change7/change30 已含单位 kg，周均后面已有 kg/周，实现时把 `fmt` 做成只输出数值符号（如 `'-0.40'`、`'+4.10'`、`'0.00'`），各位置自己拼 `kg` 单位，以匹配上面断言。
    - `analysis.status !== 'insufficient'` 时追加 `体重评估：${analysis.advice}`。
  - `ChatPage.tsx`：发送时 `Promise.all([getRulesText(), listAllMeals(), listWeights(), getProfile()])`，`buildSystemPrompt(rulesText, { today, todayMeals, weights, last7, targets, targetWeightKg: profile.targetWeightKg })`（导入 `getProfile`）。
- [ ] **Step 4: 运行通过**：`npx vitest run src/services/promptBuilder.test.ts src/pages/ChatPage.test.tsx`；`npx tsc --noEmit`。

### Task 3: 体重秤连接搬移到趋势页

**Files:**
- Modify: `src/pages/TrendsPage.tsx`
- Modify: `src/pages/RecordsPage.tsx`
- Test: 删除 `src/pages/RecordsPage.test.tsx`，新建 `src/pages/TrendsPage.test.tsx`（迁移原 6 个体重秤用例）

**Interfaces:**
- Consumes: `isScaleBleSupported`/`nativeScaleTransport`（scaleTransport）、`createScaleSession`/`ScaleStatus`（scaleService）、`RecordDialog`、`saveDraft`、`getProfile`。

- [ ] **Step 1: 迁移测试并确认失败**：把 `RecordsPage.test.tsx` 重命名为 `TrendsPage.test.tsx`；mock 改为覆盖趋势页依赖：
  ```ts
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
  ```
  - 新增 mock：`vi.mock('../services/rulesService', () => ({ getRulesText: vi.fn(async () => '顾问规则') }))`、`vi.mock('../services/aiClient', () => ({ sendChat: vi.fn() }))`（供 Task 4 使用）。
  - 导入 `TrendsPage from './TrendsPage'`；按钮/文案断言保持原样（「连接体重秤」「正在扫描附近的体重秤」「体重记录」「取消」「重试/关闭」等）。
  - 「收到稳定体重」用例追加断言：`await waitFor(() => expect(vi.mocked(recordService.saveDraft)).toHaveBeenCalledWith(expect.objectContaining({ type: 'weight', kg: 61.55, standard: true })))`（点击弹窗中「保存」按钮后触发）。
  - 运行 `npx vitest run src/pages/TrendsPage.test.tsx` 确认失败（趋势页尚无按钮）。
- [ ] **Step 2: 搬移实现**
  - `RecordsPage.tsx` 删除：imports 中的 `useRef`、`getProfile`、`createScaleSession`/`ScaleStatus`、`isScaleBleSupported`/`nativeScaleTransport`；状态 `scaleStatus`/`scaleSessionRef`/`scaleRunRef`；清理 effect；`startScale`/`cancelScale`；「连接体重秤」按钮与状态面板；`scaleBusy`。保留 `openAddWeight`、`openEditWeight`、体重列表、`RecordDialog` 等。
  - `TrendsPage.tsx` 增加与 RecordsPage 原实现等价的：状态（`scaleStatus`/`scaleSessionRef`/`scaleRunRef`、`dialog: RecordDraft | null`）、卸载 cleanup（`scaleRunRef.current++`、cancel、置空）、`startScale`（从 `getProfile()` 与 `listWeights()` 计算 `latestKg`：最新 `standard` 体重否则 `profile.currentWeightKg`；`done` 时 `setDialog({ type: 'weight', date: todayStr(), kg: s.kg, standard: true, note: '' })`）、`cancelScale`；`handleSaved(d)`：`await saveDraft(d); setDialog(null); await load()`。
  - 体重卡片标题下方渲染按钮 `<button className="btn btn-primary" disabled={scaleBusy} onClick={() => void startScale()}>连接体重秤</button>` + 状态面板（与记录页原面板文案一致：扫描中/连接中/已连接/错误+重试关闭/取消）。页面底部渲染 `{dialog && <RecordDialog initial={dialog} onSaved={handleSaved} onClose={() => setDialog(null)} />}` 与 toast（不支持平台时 `flash('连接体重秤仅支持安卓 App')`，复用 `toast` 状态）。
  - `load()` 增加 `getProfile()`（为 Task 4 与 `latestKg` 兜底用也可直接再读；保持 `Promise.all([listAllMeals(), listWeights(), getTargets(), getProfile()])`）。
- [ ] **Step 3: 运行通过**：`npx vitest run src/pages/TrendsPage.test.tsx`；确认 `grep -n "连接体重秤\|scale" src/pages/RecordsPage.tsx` 无结果（无残留）。

### Task 4: 趋势页本地分析与 AI 解读

**Files:**
- Modify: `src/pages/TrendsPage.tsx`
- Test: `src/pages/TrendsPage.test.tsx`（追加用例）

**Interfaces:**
- Consumes: Task 1 `analyzeWeight`；`getActiveProvider`、`getRulesText`、`listAllMeals`、`listWeights`、`getProfile`、`getTargets`、`buildSystemPrompt`、`sendChat`、`parseReply`、`Markdown`。

- [ ] **Step 1: 写失败测试**（追加到 `TrendsPage.test.tsx`）：
  - 本地分析用例：mock `listWeights` 返回标准称 `2026-11-25 70.5`、`2026-12-20 69.6`、`2026-12-24 69.2`（用真实日期的话用相对 today 构造更稳：`todayStr()` 及 `addDays` 组合：`addDays(today, -1) 69.2`、`addDays(today, -5) 69.6`、`addDays(today, -29) 70.5`；target 65）。渲染后断言页面出现：
    - `近 7 天变化：-0.40 kg`
    - `近 30 天变化：-1.30 kg`
    - `周均变化：-0.31 kg/周`
    - `距目标` 与 `还差 4.20 kg（目标 65 kg）`
    - 评估文案 `减重节奏在健康范围内，继续保持。`
  - 无标准称用例：`listWeights` 返回 `[]` → 页面出现 `暂无标准晨称记录`，「让顾问分析一下」按钮 disabled。
  - AI 用例：`listWeights` 返回一天的标准称 + 一天较早的标准称（`addDays(today, -1) 69.2`、`addDays(today, -3) 69.8`）；`vi.mocked(recordService.getActiveProvider).mockResolvedValueOnce({ id: 'p', name: 'p', apiFormat: 'openai', baseUrl: 'http://x', apiKey: 'k', model: 'm' })`；`vi.mocked(sendChat).mockImplementationOnce(async ({ onDelta }) => { onDelta?.('分析结果：体重稳步下降'); return '分析结果：体重稳步下降' })`；点击「让顾问分析一下」后 `await screen.findByText('分析结果：体重稳步下降')`，并断言 `sendChat` 收到的 `system` 包含 `近 14 天标准晨称`。
  - 未配置模型用例：`getActiveProvider` 返回 `null`，点击后出现 `还没有激活默认模型，请到「设置 → AI 模型」里填写 API 密钥。`。
  - 运行确认失败。
- [ ] **Step 2: 实现**
  - `TrendsPage` 中 `const analysis = analyzeWeight(weights, today, profile.targetWeightKg)`；「最近标准晨称」改用 `analysis.latest`；无 `analysis.latest` 时体重卡片显示 `<p className="muted">暂无标准晨称记录</p>`；有则渲染分析区：
    ```tsx
    <div className="weight-analysis">
      <div className="row wrap">
        <span>近 7 天变化：{fmtKg(analysis.change7, 'kg')}</span>
        <span>近 30 天变化：{fmtKg(analysis.change30, 'kg')}</span>
      </div>
      <div className="row wrap">
        <span>周均变化：{fmtKg(analysis.weeklyRate, 'kg/周')}</span>
        <span>{targetText}</span>
      </div>
      <div className="muted">近 7 天波动：{fmtKg(analysis.range7Kg, 'kg')}</div>
      <div className="muted">评估：{analysis.advice}</div>
    </div>
    ```
    - `fmtKg(n, unit)`：null → `'—'`；否则 `${n > 0 ? '+' : ''}${n.toFixed(2)} ${unit}`。`targetText`：`toTargetKg == null ? '距目标：—'`；`> 0 ? \`距目标：还差 ${toTargetKg.toFixed(2)} kg（目标 ${profile.targetWeightKg} kg）\``；`=== 0 ? '距目标：已达到目标'`；`< 0 ? \`距目标：已低于目标 ${Math.abs(toTargetKg).toFixed(2)} kg（目标 ${profile.targetWeightKg} kg）\``。
  - AI 区：`analyzing`、`analysisText`、`analysisError`、`analyzingRef`、`abortRef`；按钮 `disabled={analyzing || !analysis.latest}` 文案 `analyzing ? '分析中…' : '让顾问分析一下'`；`analyzeByAi()` 按 spec §5.4 实现（先 `getActiveProvider` 校验，再并行取规则/餐次/体重/档案/目标，`buildSystemPrompt` 带 `targetWeightKg`，`sendChat` 单条 user 消息、`onDelta` 累加到 `analysisText`，结束后 `parseReply(raw).text` 覆盖；非 AbortError 显示 `出错：${message}`）；错误 `<p className="error-text">`；结果 `<Markdown text={analysisText} />`；卸载 cleanup 里 `abortRef.current?.abort()`。
- [ ] **Step 3: 运行通过**：`npx vitest run src/pages/TrendsPage.test.tsx`。

### Task 5: README 与整体验证

**Files:**
- Modify: `README.md`

- [ ] **Step 1: README**：功能列表中「记录」与「趋势」条目更新：
  - 记录：按日期管理每餐、手动记体重与当日体重列表。
  - 趋势：体重折线、本地体重分析（近 7/30 天变化、周均、距目标）、「让顾问分析一下」AI 解读、连接阿福 BLE 体重秤称重并确认入库、近 14/30 天热量与蛋白柱状图。
  - 对话条目补充：可读取近 14 天体重明细与趋势统计。
- [ ] **Step 2: 全量验证**：`npm test`（全部套件）与 `npm run build` 通过；如需更新 APK 再执行 `npx cap sync android` 和 `cd android && ./gradlew.bat assembleDebug`（沿用上次环境：`JAVA_HOME="C:/Program Files/Java/latest/jdk-21"`、`ANDROID_HOME="D:/orca/guanggao/.tooling/android-sdk"`）。

---

## Self-Review 记录

- 规格覆盖：§5.1 → Task 1；§5.2/5.3 → Task 2；§5.4 搬运 → Task 3；§5.4 分析/AI → Task 4；§5.5 → Task 3 删除 RecordsPage 测试与代码；§5.6 → Task 5。
- 类型一致性：`analyzeWeight`/`WeightAnalysis`/`WeightTrendStatus` 在 Task 1/2/4 统一；`PromptContext.targetWeightKg?: number` 在 Task 2 定义并在 Task 2/4 使用。
- Review Focus 每条均有对应用例或实现约束：未来日期/同日多条/只有一天（Task 1 测试）、保存后刷新（Task 3 测试）、AI 无模型与卸载 abort（Task 4 测试 + 实现）、记录页无残留（Task 3 Step 3 grep）。
- 比例：计划以测试代码为主体，未转录实现代码。
