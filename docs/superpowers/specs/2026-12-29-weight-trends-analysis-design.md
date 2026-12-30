# 体重秤移至趋势页 + 体重分析 + 对话读取体重 设计

日期：2026-12-29
状态：待用户确认

## 1. 背景与目标

上一版把「连接体重秤 → 确认弹窗 → 写入记录」放在记录页。用户希望：

1. 把体重秤连接与确认流程移到**趋势页**；
2. 趋势页能对体重进行**分析**（本地规则分析 + 点按钮让当前 AI 模型解读）；
3. **对话**也能读取体重数据（目前系统提示词只写了最近两次标准晨称）。

**为什么**：趋势页本来就是看体重变化的地方，称完立刻看图和分析更顺；对话里的顾问规则需要基于体重变化给出建议（「最近掉秤了吗」「要不要调整」），只给两个点不够。

**成功的样子**：趋势页上有「连接体重秤」按钮、连接面板、称完后的确认弹窗；体重卡片里自动显示近 7/30 天变化、周均速率、距目标差值与一句本地评估，并可点「让顾问分析一下」流式生成分析文字；对话里问「我最近体重变化怎么样」时，模型能看到近 14 天标准晨称明细和 7/30 天变化统计。

## 2. 目标与非目标

### 目标

- 趋势页提供连接体重秤入口、状态面板（扫描/连接/已连接/错误）与收到稳定体重后的体重确认弹窗；保存走既有 `saveDraft` 并刷新趋势数据。
- 记录页保留手动「＋ 记体重」、当日体重列表、编辑删除，只移除体重秤相关按钮/面板/逻辑。
- 新增纯函数 `analyzeWeight` 计算体重分析指标，趋势页展示本地分析卡片；「让顾问分析一下」调用当前激活模型生成分析并流式显示。
- 对话系统提示词增加：近 14 天标准晨称明细、近 7/30 天变化、周均速率、距目标差值（需要目标体重）。

### 非目标

- 不把手动记体重、当日体重列表搬到趋势页（用户已确认只搬连接与确认）。
- 不改体重秤 BLE 协议/原生插件代码。
- 不新增数据库表字段，不改 `Weight` / `Profile` 类型。
- AI 分析结果不持久化、不写入对话历史。
- 不做体脂/阻抗分析、不做体重预测模型。

### 反目标

- 不把非标准称混入趋势统计（仍只统计标准晨称，图表展示不变）。
- 不因为趋势页有 AI 按钮就引入新依赖；复用现有 `aiClient` / `getRulesText` / `buildSystemPrompt`。
- 不破坏记录页现有的手动记录与编辑/删除。

## 3. 约束

- 现有 `statsService.ts` 已有 `lastStandardWeight` 等纯函数；新增分析函数放在 `statsService.ts`，可被趋势页、提示词构建和测试共用。
- 趋势页与提示词必须用**同一套**指标算法，避免页面数字与对话里数字不一致。
- `Profile.targetWeightKg` 已在个人档案中存在，趋势页与对话都可读取。
- AI 调用复用 `sendChat`（流式，支持 `onDelta`、`signal`）；模型/密钥错误文案沿用对话页风格。
- 保持现有测试通过，新增单测覆盖分析函数、提示词、趋势页交互。

## 4. 方案选择

### 4.1 移动方式

| 方案 | 做法 | 取舍 |
|---|---|---|
| A. 复制代码到趋势页 | 两页各留一份连接逻辑 | 重复维护，两处行为容易分叉；不做 |
| **B. 整体搬迁（选定）** | 把连接按钮、状态面板、会话状态与测试从 `RecordsPage` 移到 `TrendsPage`；记录页删除相关代码与测试 | 单一入口，代码更少；记录页不再能直接连秤（符合用户意图） |

### 4.2 体重分析

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A. 本地规则分析 + AI 解读按钮（用户已选）** | `analyzeWeight` 纯函数算指标并在趋势页展示；按钮复用顾问规则 + 提示词上下文调用当前模型，流式显示文字分析 | 离线可用基础分析，有模型时获得个性化解读；多一个 AI 调用入口与错误处理 |
| B. 仅本地分析 | 不调用模型 | 简单但缺少个性化建议，不选 |
| C. 仅 AI 按钮 | 所有分析交给模型 | 没网络/密钥时看不到任何分析，不选 |

### 4.3 对话读取体重数据

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A. 近 14 天明细 + 趋势统计（用户已选）** | 标准晨称近 14 天逐条列出 + 7/30 天变化、周均速率、距目标差值 | token 适中；能回答趋势类问题 |
| B. 仅统计摘要 | 只给汇总数字 | 最省 token 但模型不知道具体日期/异常点，不选 |
| C. 全部历史 | 所有记录塞入提示词 | 记录多时提示词膨胀，不选 |

## 5. 详细设计

### 5.1 统计与体重分析 `src/services/statsService.ts`

新增：

```ts
export type WeightTrendStatus =
  | 'insufficient'    // 标准晨称不足，无法判断趋势
  | 'reached-target'  // 已达到目标体重
  | 'losing-fast'     // 周均下降超过 1 kg
  | 'losing-steady'   // 周均下降 0.25–1 kg
  | 'losing-slow'     // 周均下降 0–0.25 kg
  | 'gaining'         // 周均上升 > 0.1 kg
  | 'stable'          // 周均变化在 -0.1–0.1 kg 内

export type WeightAnalysis = {
  latest: Weight | null          // 最新标准晨称（按 date、createdAt 排序）
  recent14: Weight[]             // 近 14 天标准晨称明细（date >= today-13，升序）
  change7: number | null         // 近 7 天（today-6..today）首末标准晨称差值 kg，保留 2 位
  change30: number | null        // 近 30 天（today-29..today）首末标准晨称差值 kg
  weeklyRate: number | null      // 近 30 天首末标准晨称按实际跨度折算的周均变化 kg/周（跨度至少 7 天才计算），保留 2 位
  toTargetKg: number | null      // latest.kg - targetWeightKg，保留 2 位；无 latest 或目标时 null
  range7Kg: number | null        // 近 7 天标准晨称最大值 - 最小值，用于展示波动幅度
  status: WeightTrendStatus
  advice: string                 // 一句本地评估（固定文案）
}

export function analyzeWeight(weights: Weight[], today: string, targetWeightKg?: number): WeightAnalysis
```

规则：
- 只使用 `standard === true` 且 **`date <= today`** 的记录（日期晚于今天的记录一律忽略，与趋势图表口径一致）；先按 `date` 升序、同日按 `createdAt`。
- **同日多条标准称只取当天 `createdAt` 最大的一条**作为该日代表，得到「每日标准晨称序列」；`latest`、`recent14`、各窗口差值、波动都基于该序列（同日复秤不会把差值算成 0 或造成重复明细）；`latest` 为序列最后一项，`recent14` 为 `date >= today-13` 的升序子集。
- 窗口差值 `windowChange(endDate, days)`：取每日序列中日期落在 `[addDays(endDate, -(days-1)), endDate]` 的记录；不足 2 天 → null，否则 `round2(last.kg - first.kg)`。
- `weeklyRate`：取近 30 天窗口首末记录；跨度天数 `diffDays(first.date,last.date)`（用 `parseDateStr` 或日期字符串计算）；`span >= 7` 时 `round2((last.kg - first.kg) / span * 7)`，否则 null。
- `range7Kg`：近 7 天每日序列中 `max - min`（保留 2 位）；窗口内没有记录 → null，只有一天 → 0。
- `status` 判定顺序：无 `latest` → `insufficient`；有目标且 `latest.kg <= targetWeightKg` → `reached-target`；`weeklyRate !== null` 时按阈值：`<= -1` fast、`<= -0.25` steady、`< 0` slow、`> 0.1` gaining、其余 stable；`weeklyRate === null` 时若 `change7 !== null` 用 `change7 * (7/6)` 近似周速率做同样分类（让记录天数不足 7 天时也有判断），否则 `insufficient`。
- `advice` 固定映射：
  - insufficient：`标准晨称记录还不够多，继续每天称重就能看出趋势。`
  - reached-target：`已达到目标体重，注意保持当前习惯。`
  - losing-fast：`下降偏快，注意蛋白质摄入和休息，避免过度节食。`
  - losing-steady：`减重节奏在健康范围内，继续保持。`
  - losing-slow：`体重在缓慢下降，坚持标准晨称记录。`
  - gaining：`体重有回升趋势，建议回顾近期的热量和蛋白记录。`
  - stable：`体重基本稳定，继续观察。`
- 无任何体重记录时 `latest=null, recent14=[], 其余指标 null, status='insufficient'`。

测试（`statsService.test.ts` 追加）：正常多日样本的 change7/change30/weeklyRate/toTarget/range7/status、数据不足为 insufficient、达标为 reached-target、只按标准称统计（非标准不计）、周均 null（跨度 <7 天）时用 change7 判断、空数组。

### 5.2 提示词 `src/services/promptBuilder.ts`

- `PromptContext` 增加可选字段 `targetWeightKg?: number`。
- 「最近体重：…」与前一次格式不变（兼容已有测试），但同样只取 `date <= today` 的每日标准晨称序列的最后两条（即 `analyzeWeight` 所用的同一序列，晚于今天的记录不再出现在提示词里）。
- 在最近体重行之后追加：
  - `近 14 天标准晨称：` 当 `analysis.recent14.length > 0`，格式 `YYYY-MM-DD 78.9kg；...`（升序）；否则 `暂无`。
  - `体重趋势：` 一行：`近 7 天 ${fmt(change7)} kg；近 30 天 ${fmt(change30)} kg；周均 ${fmt(weeklyRate)} kg/周；距目标 ${fmt(toTargetKg)} kg（目标 ${targetWeightKg} kg）`；缺失项写 `暂无`；无目标时省略距目标部分。`fmt` 正数带 `+`、负数带 `-`、均保留 2 位（去掉多余尾零？固定 2 位即可，如 `-0.60 kg`；测试按固定文案断言）。为简洁统一用 `toFixed(2)`。
  - 若 `status !== 'insufficient'`，再加 `体重评估：${advice}`（本地评估作为参考，模型可结合数据自行判断）。
- `analyzeWeight(weights, today, targetWeightKg)` 在 `buildSystemPrompt` 内调用，保证对话与趋势页同一口径。
- 测试（`promptBuilder.test.ts` 追加）：带目标体重时包含 14 天明细、7/30 天变化、周均、距目标与评估；无记录时显示 `暂无`；现有断言保持通过。

### 5.3 对话页 `src/pages/ChatPage.tsx`

- 发送时并行读取 `getProfile()`，把 `profile.targetWeightKg` 传入 `buildSystemPrompt` 的 `PromptContext`（仅此一处小改）。
- 其他行为不变；对话历史、记录写入约定不变。趋势页/记录页写入的体重记录本来就在同一 IndexedDB，下一次发送会重新读取 `listWeights()`。

### 5.4 趋势页 `src/pages/TrendsPage.tsx`

**搬入体重秤连接**
- 从 `RecordsPage` 迁移：`scaleStatus`、`scaleSessionRef`、`scaleRunRef`、`startScale`、`cancelScale`、卸载清理 effect、连接状态面板、`isScaleBleSupported` 判断与「连接体重秤仅支持安卓 App」提示。
- 布局：在体重卡片（`体重（kg）`）标题下方放「连接体重秤」按钮（会话进行中禁用，按钮行只放这一个）；面板在按钮下方。手动「＋记体重」仍在记录页。
- 收到稳定体重：`onStatus done` → 关闭面板 → `setDialog({ type: 'weight', date: todayStr(), kg, standard: true, note: '' })`，渲染现有 `RecordDialog`；`onSaved` → `await saveDraft(d)` → 关闭弹窗 → `await load()` 刷新；`onClose` → 关闭不写入。
- 页面用 toast / 状态面板展示错误，不引入新样式体系（复用 `.card`/`.row`/`.btn`/`.error-text`）。

**本地体重分析**
- `load()` 增加 `getProfile()`，保存 `profile`。
- 计算 `const analysis = analyzeWeight(weights, today, profile.targetWeightKg)`。
- 体重卡片内在图表上方或「最近标准晨称」下方展示分析区：
  ```
  近 7 天变化：-0.40 kg    近 30 天变化：-1.20 kg
  周均变化：-0.30 kg/周    距目标：还差 3.40 kg（目标 65 kg）
  近 7 天波动：0.30 kg
  评估：减重节奏在健康范围内，继续保持。
  ```
  缺失项显示 `—`；`toTargetKg` 为负显示 `已低于目标 X kg`、为 0 显示 `已达到目标`。
- 无标准称记录时显示空提示（如「暂无标准晨称记录」），图表已有空态。

**AI 解读**
- 体重卡片底部放按钮「让顾问分析一下」；分析中按钮禁用并显示「分析中…」。
- 点击后：
  1. `getActiveProvider()`，无 provider 或密钥为空 → 设置错误文案 `还没有激活默认模型，请到「设置 → AI 模型」里填写 API 密钥。`；
  2. 并行读取 `getRulesText()`、`listAllMeals()`、`listWeights()`、`getProfile()`、`getTargets()`，按与 `ChatPage` 相同方式构造 `todayMeals`、`last7`、`PromptContext`（`targetWeightKg`），生成 `system = buildSystemPrompt(rulesText, ctx)`；
  3. 消息为单条 user：`请根据我最近的体重数据，分析我的体重变化趋势、当前进度和需要注意的地方。`（`time: Date.now()`）；
  4. `sendChat({ provider, system, messages, signal, onDelta })` 流式累积到 `analysisText`；结束后用 `parseReply` 清理文本；
  5. 错误（非 aborted）显示 `出错：${message}`；组件卸载时 `abort()`；再次点击先清空上次结果。
- 结果区用现有 `Markdown` 组件显示；另提供「清空」小按钮可选（不必需）。

**测试** `src/pages/TrendsPage.test.tsx`（新增，迁移原 `RecordsPage.test.tsx` 中 6 个体重秤用例并调整 mock）：
- 非安卓平台点「连接体重秤」提示「连接体重秤仅支持安卓 App」。
- 收到稳定体重弹出「体重记录」弹窗预填 61.55；保存调用 `saveDraft` 传入 weight 草稿并刷新。
- 取消连接调用 `cancel` 并关闭面板；错误态显示原因与「重试 / 关闭」。
- 等待档案期间卸载不创建会话；连接过程中「连接体重秤」按钮禁用。
- 本地分析展示（给定标准称样本断言页面出现近 7 天/30 天变化、周均、距目标、评估文案）。
- 「让顾问分析一下」：mock `getActiveProvider` 与 `aiClient.sendChat`，点击后展示返回的分析文本；未配置模型时显示提示。

### 5.5 记录页 `src/pages/RecordsPage.tsx`

- 删除体重秤相关 import/state/handlers/按钮/状态面板/测试文件 `RecordsPage.test.tsx`。
- 保留日期切换、餐食、手动「＋ 记体重」、当日体重列表、编辑/删除、`RecordDialog` 保存链路不变。

### 5.6 README

- 功能：记录条目改为趋势页面描述（体重折线、体重分析、本机/顾问分析、连接体重秤）；对话条目补充可读取体重数据。

## 6. 测试与验证

- `statsService.test.ts`：新增 `analyzeWeight` 用例。
- `promptBuilder.test.ts`：新增体重明细与趋势行用例，原用例不回归。
- `TrendsPage.test.tsx`：迁移 + 新增体重秤、本地分析、AI 按钮用例。
- 删除 `RecordsPage.test.tsx`（用例已迁移）。
- 运行 `npm test`、`npm run build`；如需重新打包再 `npx cap sync android` + `gradlew assembleDebug`（本次不涉及原生改动，可按需）。
- 真机/真实模型调用不做自动验证，属于手动验收。

## 7. 风险与注意点

- 移动代码时注意 `TrendsPage` 的 `load()` 在保存后刷新，否则新称的体重不会立刻出现在图表与分析里。
- AI 分析会带上顾问规则与今日数据（复用 `buildSystemPrompt`），提示词较长但有既有超时与流式机制；不持久化结果，刷新页面消失。
- 分析指标全部基于标准晨称；非标准称仍只出现在图表中，避免口径混乱。
- 对话页增加 `getProfile()` 只读调用，失败时已有外层 catch 恢复输入；不改变消息持久化。

## 8. 留给实现者的空间

- 分析卡片的 CSS 类名与具体排版（复用现有 `.muted` / `.row` / `.section-title` 等）。
- 数字格式化辅助函数放置位置。
- AI 按钮文案细节、「清空」按钮是否加。
- 状态阈值文案如需微调（只要测试同步更新且评估语义不变）。
