# 设置页「新增模型」重设计 + Command Code 接入 设计

日期：2026-12-30
状态：待用户确认

## 1. 背景与目标

设置页的「新增模型」目前是一个简单的内嵌表单：顶部两个预设按钮（Anthropic 官方、DeepSeek 官方）、手动填写名称/格式/地址/密钥/模型名。用户希望重新设计这一入口，并接入 **Command Code**（Provider API）。

实测 Command Code 官方文档（https://commandcode.ai/docs/provider）要点：

- Provider API 基址 `https://api.commandcode.ai/provider/v1`，提供三种端点：`POST /messages`（Anthropic 格式）、`POST /chat/completions`（OpenAI Chat Completions 格式）、`POST /responses`（OpenAI Responses 格式）；`GET /models` 返回模型清单，每项含 `supported_endpoints`。
- **所有 `/messages`、`/chat/completions`、`/responses` 请求必须带 `CommandCode-Session-Id` 请求头**（同一对话恒定、新对话换新；任意 ≤256 字符可打印 ASCII，UUID 即可）。自 2026-12-23 起缺失会返回 400 `session_id_required`。
- 鉴权为 `Authorization: Bearer <key>`（所有端点一致，含 `/messages`）。
- Claude 系列只在 `/messages`；OpenAI/开源模型在 `/chat/completions`（多数也支持 `/responses`）；DeepSeek V4.1 Flash、GLM-5.3 Flash、Kimi K3 同时支持 `/messages`。

本项目现状：

- 默认模型 `chh` 与新增模型的请求都没有带 `CommandCode-Session-Id`，对 Command Code 的调用会失败或降级；`ProviderConfig.extraHeaders` 字段存在但设置页没有入口。
- `aiClient` 只支持 Anthropic Messages 与 OpenAI Chat Completions 两种请求格式；已有能力对 Command Code 的全部对话模型（`/messages` + `/chat/completions`）已经够用，`/responses` 本期不需要。
- 设置页新增/编辑表单没有服务商预设选择，也没有自动会话头或模型清单拉取。

**为什么**：让默认模型恢复可用，并让用户在「新增模型」里能一键选择 Command Code、拉取可用模型、自动处理会话头，不再需要手填一长串地址或理解协议差异；同时保留自定义入口。

**成功的样子**：设置页点「新增模型」→ 默认选中 Command Code 预设（地址/格式/模型已填好）→ 粘贴密钥 → 点「获取模型列表」选出想要模型 → 测试连接通过 → 保存并设为当前 → 对话正常流式回复；默认模型 `chh` 同样恢复可用。

## 2. 目标与非目标

### 目标

- 「新增模型」表单重设计为**服务商预设式**：Command Code / Anthropic 官方 / DeepSeek 官方 / 自定义；选预设即填入对应名称、接口格式、接口地址、默认模型；所有字段仍可手改。
- `aiClient` 对 Command Code 接口（host 为 `*.commandcode.ai`）**自动附加 `CommandCode-Session-Id` 请求头**；对话页同一段对话使用稳定值，清空对话后换新值；一次性请求（连接测试、趋势页 AI 分析）每次生成新值。用户 `extraHeaders` 显式写了同名头时以用户为准。
- Command Code 预设支持「获取模型列表」：用当前密钥 GET `/models`，下拉选择后自动填入模型名并按 `supported_endpoints` 自动切换接口格式；失败可继续手动填写（保留手动输入与候选列表）。
- 新增「高级设置」折叠区：可编辑自定义请求头（每行 `Name: value`），保存到 `ProviderConfig.extraHeaders`，编辑已有模型时回显。
- 默认模型卡片（`chh`）与已有自定义模型不受影响（仅自动获得会话头能力）。

### 非目标

- 不新增 OpenAI Responses、Gemini 原生、Azure 等第三种请求格式。
- 不做模型价格、上下文长度展示；不缓存 `/models` 结果。
- 不改变默认模型 `chh` 的隐藏卡片逻辑与激活方式（仍只需粘贴一次密钥）。
- 不新增依赖、不改数据库结构（`ChatDoc` 增加可选 `sessionId` 字段）。
- 不处理 Command Code CLI / BYOK 方向（那是 Command Code 调别的服务商）。

### 反目标

- 不能让 `CommandCode-Session-Id` 成为用户需要手动理解的字段。
- 不能把用户 `extraHeaders` 里已有的同名头覆盖掉。
- 不能因为模型列表接口失败或网络异常阻塞模型保存与手动填写。

## 3. 约束

- 保持 `ProviderConfig` 结构不变（`id, name, apiFormat, baseUrl, apiKey, model, extraHeaders?`）；`apiFormat` 仍只有 `'anthropic' | 'openai'`。
- 会话头只对 `api.commandcode.ai`（及 `*.commandcode.ai`）自动注入，避免给其他服务商发多余请求头或触发 CORS 预检问题。
- 复用现有 `aiClient.sendChat` / `testConnection`、`SettingsPage` 内嵌表单样式（`.edit-box` / `.field-label` / `.btn small`）与既有测试体系。
- 请求头名大小写不敏感；解析模型清单要容忍多种响应形状并有超时与错误提示。
- 不执行 git commit/push（除非用户另行要求）。

## 4. 方案选择

### 4.1 新增模型表单形态

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A. 现有内嵌表单升级为预设式（选定）** | 保留 `.edit-box` 位置，顶部换成预设选择；字段自动填充、可改；加模型拉取与高级设置 | 改动集中、沿用现有样式与测试；缺点是仍不是独立弹出层 |
| B. 弹窗式向导（多步） | 模态框分步选服务商 → 密钥 → 模型 → 测试 | 体验更像引导，但改动大、与现有页面样式体系不一致，暂不值得 |
| C. 设置页独立「服务商」列表 | 把常见服务商做成固定卡片，选择后填密钥 | 对只接一两个服务商够用，但会削弱「自定义模型」的灵活性 |

### 4.2 Command Code 会话头处理

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A. aiClient 自动注入 + 按对话传 sessionId（选定）** | 识别 Command Code host 自动加头；对话页保存每段对话的 sessionId，一次性请求随机 | 用户无感，符合官方「同一对话恒定」要求；需在 ChatDoc 存一个可选 sessionId |
| B. 让用户在 `extraHeaders` 里手填静态头 | 只把自定义请求头入口做出来 | 每段对话应该换新值，静态值不符合规范；不选 |
| C. 每次请求新随机 UUID | 只在 aiClient 每次生成 | 实现最简单但同一对话多次请求的值不一致；不选 |

### 4.3 模型清单

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A. 按需拉取 `/models` + 手动输入兜底（选定）** | 点按钮时用当前 key GET 列表，下拉选用；失败/无密钥可手填 | 永远跟官方清单同步；多一个请求与状态，但可降级 |
| B. 内置静态模型候选 | 维护一份常量列表 | 官方上新模型就过时；不选 |
| C. 不提供列表 | 只手动输入 | 用户需要去官网查模型名；不选 |

## 5. 详细设计

### 5.1 服务商预设与请求头解析 `src/services/providerPresets.ts`（新）

```ts
export type PresetKey = 'commandcode' | 'anthropic' | 'deepseek' | 'custom'
export type ProviderPreset = {
  key: PresetKey
  label: string
  patch: Partial<ProviderConfig>   // name / apiFormat / baseUrl / model
  hint?: string
}
export const PROVIDER_PRESETS: ProviderPreset[]  // 顺序：Command Code, Anthropic 官方, DeepSeek 官方, 自定义
export const CUSTOM_PRESET: PresetKey = 'custom'

export function applyPreset(editing: ProviderConfig, key: PresetKey): ProviderConfig
// - commandcode: { name: 'Command Code', apiFormat: 'anthropic', baseUrl: 'https://api.commandcode.ai/provider/v1', model: 'deepseek/deepseek-v4.1-flash' }
// - anthropic:  { name: 'Claude 官方', apiFormat: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-opus-5-5' }
// - deepseek:   { name: 'DeepSeek 官方', apiFormat: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }
// - custom:     不覆盖现有字段（保留用户已填内容，仅表示不再套预设）
export function detectPreset(p: Pick<ProviderConfig, 'baseUrl'>): PresetKey
// 按 baseUrl 去尾斜杠匹配三个预设地址，否则 custom
export function parseExtraHeaders(text: string): { headers: Record<string, string>; error?: string }
// 每行 "Name: value"（以第一个冒号分割，value 可含冒号），忽略空行；
// 名为空 / 无冒号 / 非法头名（非 [A-Za-z0-9-]）/ 含换行 → 返回 error（如 '自定义请求头格式应为 Name: value'）
export function formatExtraHeaders(headers?: Record<string, string>): string
// 每行 `Name: value`，按 key 排序稳定输出，用于编辑回显
```

- 预设选择 UI：在编辑框顶部渲染四个 `.btn small` 按钮（选中态用既有 `btn-primary`），替代原 `填入 Anthropic 官方 / 填入 DeepSeek 官方`。
- 新建：`startAdd()` 默认选 Command Code 预设并填好四字段（密钥为空）。编辑：`startEdit(p)` 用 `detectPreset(p)` 得到当前预设（仅高亮，不覆盖字段）。
- 切换预设时调用 `applyPreset` 并清空模型拉取状态与测试消息。

### 5.2 请求头自动注入 `src/services/aiClient.ts`

- 新增导出 `isCommandCodeProvider(provider: Pick<ProviderConfig, 'baseUrl'>): boolean`：`new URL(baseUrl).hostname` 等于 `api.commandcode.ai` 或以 `.commandcode.ai` 结尾；URL 解析失败返回 false。
- 新增导出 `newSessionId(): string`：优先 `crypto.randomUUID()`，不可用时用时间戳 + 随机串生成（长度 < 256 可打印 ASCII）。
- `headersFor(provider, sessionId?)`：
  - 现有 base 头逻辑不变；
  - 若 `isCommandCodeProvider(provider)` 且 `provider.extraHeaders` 中**没有**大小写不敏感匹配 `commandcode-session-id` 的键，则加入 `'CommandCode-Session-Id': sessionId?.trim() || newSessionId()`（空串/纯空白视为未提供，自动生成新值，绝不发送空头）；
  - 最后合并 `extraHeaders`（用户显式头覆盖自动头）。
- `SendOptions` 增加 `sessionId?: string`；`requestStream` / `requestNonStream` 调用 `headersFor(provider, opts.sessionId)`；`testConnection` 不传（每次自动新值）。
- `sendChat` 注释说明 Command Code 会话头行为。

### 5.3 每对话会话 ID `ChatPage.tsx` + `types.ts`

- `types.ts`：`ChatDoc` 增加可选 `sessionId?: string`。
- `ChatPage`：
  - `const sessionIdRef = useRef(newSessionId())`（声明即初始化，页面加载完成前也能发送有效 ID）；
  - 读取聊天记录时：若 `doc?.sessionId` 非空则覆盖 `sessionIdRef.current = doc.sessionId`（加载失败时保留初始值）；
  - **所有** `put('chat', ...)` 写入（消息 effect、卸载 cleanup、`clearChat()` 里的立即落盘）都带上 `sessionId: sessionIdRef.current`；
  - `send()` 调用 `sendChat` 时传 `sessionId: sessionIdRef.current`；
  - `clearChat()` 先 `sessionIdRef.current = newSessionId()`，再 `put('chat', { id:'current', messages: [], sessionId: sessionIdRef.current })`，避免与 effect 写入竞争产生不带 sessionId 的记录。
- 趋势页 AI 分析与连接测试：不传 sessionId，aiClient 每次请求自动生成新值。

### 5.4 模型清单拉取 `src/services/modelCatalog.ts`（新）

```ts
export type CatalogModel = { id: string; endpoints: string[] }
export function parseModelList(json: unknown): CatalogModel[]
// 支持数组 / { data: [...] } / { models: [...] }
// 每项取 id 或 name（非空字符串）；端点取 supported_endpoints / supportedEndpoints / endpoints（字符串数组，缺省 []）
// 去重（按 id 保留首个），保持服务端顺序
export function formatForEndpoints(endpoints: string[]): 'anthropic' | 'openai' | null
// 含 /chat/completions 或 chat/completions 结尾 → 'openai'（优先，兼容大多数 OpenAI/开源及部分 Claude 之外的模型）
// 否则含 /messages 或 messages 结尾 → 'anthropic'
// 否则 null（未声明的端点不支持或缺失）
export function isModelSupported(endpoints: string[]): boolean
// endpoints 为空或缺省 → true（未知，放行并按当前格式）；否则 formatForEndpoints(endpoints) !== null
export async function fetchCommandCodeModels(
  baseUrl: string, apiKey: string, extraHeaders?: Record<string, string>, signal?: AbortSignal,
): Promise<CatalogModel[]>
// 校验 apiKey 非空；GET `${baseUrl 去尾斜杠}/models`，头：Authorization: Bearer <key>、Accept: application/json，
// 再合并 extraHeaders（高级设置里的未保存自定义头，用户同名头优先）；
// 使用现有时长 TEST_TIMEOUT_MS（15s）超时；非 2xx 用与 aiClient 一致的错误文案（含 HTTP 状态与 detail 截断）；
// 返回 parseModelList(JSON)。
```

- 测试覆盖 `parseModelList` 多种形状、`formatForEndpoints` 映射、`fetchCommandCodeModels` 成功（URL/头/解析）与 HTTP 错误、空密钥错误。

### 5.5 设置页表单 `src/pages/SettingsPage.tsx`

**新增状态**：`preset: PresetKey`、`headersText: string`、`headersError: string`（或合并进保存校验）、`fetchingModels: boolean`、`modelOptions: CatalogModel[]`、`modelsMsg: string`。

**表单结构（自上而下）**
1. 标题：`新增模型` / `编辑模型`。
2. 预设按钮行：`Command Code` `Anthropic 官方` `DeepSeek 官方` `自定义`（`.btn small`，选中用 `btn-primary`）。
3. 预设提示（仅 Command Code）：`自动附带 CommandCode-Session-Id 会话头；密钥可在 Command Code Studio 创建。`
4. 名称、接口格式（select 同现有两项）、接口地址、API 密钥（password）、模型名（input 可手改，保留 datalist `MODEL_SUGGESTIONS`）。
5. 模型名下方（**按 host 判定** `isCommandCodeProvider(editing) === true` 时显示，不看 preset；选了预设又改掉 Command Code 地址即隐藏，自定义预设里手动填 Command Code 地址也会显示；预设提示同理）：
   - 按钮「获取模型列表」（disabled：`fetchingModels`；无密钥点击则 `flash('请先填写 API 密钥')`）；
   - 点击时先 `parseExtraHeaders(headersText)`，非法行则显示错误并中止拉取；合法则把头传给 `fetchCommandCodeModels(baseUrl, apiKey, headers)`；
   - 成功后出现 `<select aria-label="选择 Command Code 模型">`，默认占位项「从列表选择模型」；选项显示 `id`；不支持表单格式的模型（`!isModelSupported(model.endpoints)`）对应的 `<option disabled>` 并显示 `${id}（当前不支持此接口）`；`onChange` 时更新 `editing.model`，并按 `formatForEndpoints(model.endpoints)` 若非空则更新 `apiFormat`；
   - `modelsMsg` 显示「已获取 N 个模型」或错误文案（`.muted.test-msg` / `.error-text`）。
6. `<details>`「高级设置（自定义请求头）」：`<textarea aria-label="自定义请求头">` 每行 `Name: value`，初始 `formatExtraHeaders(editing.extraHeaders)`；保存时 `parseExtraHeaders`，出错则中断保存并显示错误；无内容则保存为 `undefined`（不写空对象）。
7. 测试消息、测试 / 取消 / 保存按钮不变。
- 底部卡片按钮文案改为 `＋ 新增模型`（原「＋ 新增 / 更换模型」）。
- `testConnection` 按钮：点击时先 `parseExtraHeaders(headersText)`，非法则显示错误且不调用测试；合法则用 `testConnection({ ...editing, extraHeaders: headers })`（保证未保存的自定义头也参与测试）。
- `saveEditing()`：先校验名称/地址/模型名（现状），再解析请求头；构造 `nextEditing = { ...editing, extraHeaders: headers }`（空则删除字段/undefined）；保存逻辑不变。
- `startAdd()`：默认构造 Command Code 预设字段；`headersText=''`、清空测试/模型状态。
- `startEdit(p)`：`preset = detectPreset(p)`；`headersText = formatExtraHeaders(p.extraHeaders)`；清空模型状态。
- 切换预设：`setEditing(applyPreset(editing, key))`，重置模型列表状态与测试消息（不改 `headersText`？切换预设保留用户已填的自定义头，除非用户自己清空）。
- 删除/保存/测试/激活逻辑不变；`testConnection` 走更新后的 aiClient，自动带会话头。
- 模型拉取函数从 `../services/modelCatalog` 导入，可在测试中 `vi.mock`。

### 5.6 文档

- README：功能列表设置条目补充「服务商预设（含 Command Code 一键拉取模型）与自定义请求头」；已知限制可保留。

## 6. 测试

- `providerPresets.test.ts`：`applyPreset` 四个预设字段；`custom` 保留字段；`detectPreset` 匹配与尾斜杠；`parseExtraHeaders` 正常/多值含冒号/空行/非法行错误；`formatExtraHeaders` 往返与排序。
- `modelCatalog.test.ts`：`parseModelList` 三种形状、去重、缺失字段；`formatForEndpoints` 与 `isModelSupported` 映射（仅 /responses → 不支持，缺省端点 → 支持）；`fetchCommandCodeModels` 成功（断言 URL `.../models`、Authorization 与 extraHeaders 头、返回值）与 401/500 错误、空密钥报错。
- `aiClient.test.ts` 追加：传入空串/纯空白 `sessionId` 时发送的是自动生成的非空头。
- `aiClient.test.ts` 追加：Command Code provider 请求头包含 `CommandCode-Session-Id`，传入同 `sessionId` 时复用、不传时自动生成且两次不同；非 Command Code provider 不含该头；`extraHeaders` 已显式提供（任意大小写）该头时不覆盖；`testConnection` 也带该头；现有测试不回归（构造 Headers 时注意现有测试断言）。
- `ChatPage.test.tsx` 追加：加载/落盘后 `chat/current.sessionId` 存在且再次发送请求上带同一 sessionId（或测试发送的两个请求头相同）；清空对话后 sessionId 变化。实现方式可 mock `sendChat` 或检查 fetch 头。
- `SettingsPage.test.tsx` 追加：新增模型默认选中 Command Code 且字段预填；点「DeepSeek 官方」后字段切换；Command Code 点「获取模型列表」（mock `modelCatalog`）显示下拉，选择模型后模型名与接口格式按端点更新；仅 /responses 模型在下拉中 disabled；拉取失败显示错误且可手填；高级设置输入 `X-Test: abc` 保存后 `saveProviders` 收到 `extraHeaders: {'X-Test':'abc'}`，非法行不保存并提示；点「测试」时非法行中止测试、合法行传入 `testConnection`；拉取请求带上自定义头；编辑已有带 extraHeaders 的模型时回显。
- 全量 `npm test`、`npm run build` 通过；如需 APK 再 `npx cap sync android` + `gradlew assembleDebug`。

## 7. 风险与注意点

- 不同服务商/浏览器 WebView 对自定义请求头的 CORS 预检敏感：`CommandCode-Session-Id` 对 Command Code 必须发（官方要求）；对非 Command Code 不发，避免额外预检失败。
- ChatDoc 旧数据没有 sessionId：ChatPage 初始化 ref 时就生成，加载旧 doc 时保持该值并随下次落盘保存；清空对话立即落盘也带新 sessionId。
- `/models` 响应结构以官方实际为准，解析器需容错并在失败时不影响手动填写。
- 用户若在 `extraHeaders` 手动写了 `CommandCode-Session-Id`，以用户的值为准（可能不符合每对话稳定，但尊重显式配置）。
- `testConnection` 若本身不带 session 传递，会每次生成新值，只用于连通性测试没有对话连续性要求。

## 8. 留给实现者的空间

- 组件内具体样式类（复用 `.row wrap` / `.muted` / `.test-msg` / `.error-text`）。
- `modelCatalog.ts` 中错误文案细节与超时实现方式（复用 `withTimeout` 或 `AbortSignal.timeout`）。
- 预设按钮视觉与 `<details>` 展开样式。
- 是否把预设常量放 `providerPresets.ts` 或 `SettingsPage` 内（但必须可被测试导入）。
