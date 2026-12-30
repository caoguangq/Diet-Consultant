# 设置页「新增模型」重设计 + Command Code 接入 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 设置页新增/编辑模型改成服务商预设式（含 Command Code），自动附带 Command Code 会话头并支持拉取模型列表与自定义请求头。

**Architecture:** 新增纯函数模块 `providerPresets.ts`（预设、请求头文本解析）与 `modelCatalog.ts`（`/models` 解析与请求）；`aiClient` 对 Command Code host 自动注入 `CommandCode-Session-Id`（支持 `SendOptions.sessionId`）；`ChatPage` 每段对话持有 sessionId 并存进 `ChatDoc`；`SettingsPage` 表单升级。

**Tech Stack:** React 18 + TS strict + Vitest；复用 `aiClient.withTimeout` / `TEST_TIMEOUT_MS`；无新依赖。

**Spec:** `docs/superpowers/specs/2026-12-30-settings-model-provider-design.md`

## Global Constraints

- 不新增依赖，不改 `ProviderConfig` 结构；`ChatDoc` 仅增加可选 `sessionId?: string`。
- 会话头只对 host 为 `*.commandcode.ai` 的 provider 自动注入；用户 `extraHeaders` 里显式同名头（大小写不敏感）优先；空/空白 sessionId 视为未提供，自动生成。
- 请求头名/值按每行 `Name: value`；头名合法 `[A-Za-z0-9-]+`。
- 不执行 git commit/push。

## Review Focus

- 对话页在加载完成前发送、加载旧 doc 失败、清空对话后立即落盘：sessionId 必须始终非空且落盘值符合预期。
- Command Code 会话头不发给非 Command Code 服务商；用户显式头不被覆盖；`testConnection` 也带头。
- `/models` 中仅支持 `/responses` 的模型不可选；缺 `supported_endpoints` 的模型可选且不改当前格式。
- 高级设置里的未保存自定义头在「测试」「获取模型列表」「保存」时都被解析；非法行阻止对应动作并显示错误。
- 预设切换/编辑回显/自定义：不丢失已有自定义头文本，检测预设正确，按钮与提示按 host 判定。

---

### Task 1: 预设与请求头解析 `providerPresets.ts`

**Files:** Create `src/services/providerPresets.ts`; Test `src/services/providerPresets.test.ts`

**Interfaces:**
- `type PresetKey = 'commandcode' | 'anthropic' | 'deepseek' | 'custom'`
- `type ProviderPreset = { key: PresetKey; label: string; patch: Partial<ProviderConfig> }`
- `const PROVIDER_PRESETS: ProviderPreset[]`（顺序 commandcode, anthropic, deepseek, custom；custom patch 为 `{}`）
- `applyPreset(editing: ProviderConfig, key: PresetKey): ProviderConfig`（custom 返回浅拷贝保留原字段）
- `detectPreset(p: Pick<ProviderConfig, 'baseUrl'>): PresetKey`（去尾斜杠/trim 匹配）
- `parseExtraHeaders(text: string): { headers: Record<string, string>; error?: string }`
- `formatExtraHeaders(headers?: Record<string, string>): string`

- [ ] **Step 1: 写失败测试**：覆盖
  - applyPreset commandcode → `{name:'Command Code', apiFormat:'anthropic', baseUrl:'https://api.commandcode.ai/provider/v1', model:'deepseek/deepseek-v4.1-flash'}`；anthropic → `Claude 官方` / `https://api.anthropic.com/v1` / `claude-opus-5-5`；deepseek → `DeepSeek 官方` / `openai` / `https://api.deepseek.com/v1` / `deepseek-chat`；custom 保留已有 `name/baseUrl/model/apiKey`。
  - detectPreset：三个预设地址（含尾斜杠、前后空格）分别识别；其它地址 → custom。
  - parseExtraHeaders：空串 → `{headers:{}}`；`X-Test: abc\nAuthorization-Extra: a:b\n\n` → `{headers:{'X-Test':'abc','Authorization-Extra':'a:b'}}`；`badline` / `: value` / `Bad Name: x` → 返回 `error`（非空字符串）且 headers 为已成功解析部分或 `{}`。
  - formatExtraHeaders：按 key 排序输出 `A: 1\nB: 2`；空/undefined → `''`；parse(format(h)) 往返一致。
- [ ] **Step 2: 运行确认失败**：`npx vitest run src/services/providerPresets.test.ts`
- [ ] **Step 3: 实现**（简单 Map/对象与正则）。
- [ ] **Step 4: 运行通过** + `npx tsc --noEmit`。

### Task 2: 模型清单 `modelCatalog.ts`

**Files:** Create `src/services/modelCatalog.ts`; Test `src/services/modelCatalog.test.ts`

**Interfaces:**
- `type CatalogModel = { id: string; endpoints: string[] }`
- `parseModelList(json: unknown): CatalogModel[]`
- `formatForEndpoints(endpoints: string[]): 'anthropic' | 'openai' | null`
- `isModelSupported(endpoints: string[]): boolean`
- `fetchCommandCodeModels(baseUrl: string, apiKey: string, extraHeaders?: Record<string, string>, signal?: AbortSignal): Promise<CatalogModel[]>`

- [ ] **Step 1: 写失败测试**：
  - parseModelList：`{data:[{id:'a', supported_endpoints:['/v1/messages']}]}`、`{models:[{name:'b', supportedEndpoints:['/v1/chat/completions']}]}`、裸数组 `[{id:'c'}]` → 对应结果（缺端点 `[]`）；重复 id 只留首个；非对象/空返回 `[]`。
  - formatForEndpoints：`['/v1/chat/completions']`→'openai'；两者都有→'openai'；仅 `['/v1/messages']`→'anthropic'；仅 `['/v1/responses']`/空→null。
  - isModelSupported：空→true；`['/v1/responses']`→false；`['/v1/messages']`→true。
  - fetchCommandCodeModels：mock fetch 成功返回 JSON 并断言请求 URL `https://api.commandcode.ai/provider/v1/models`、headers 含 `Authorization: Bearer k`、`Accept: application/json` 以及传入的 `{'X-Test':'abc'}`；401 时 reject 含 `请求失败（HTTP 401`；空 apiKey reject `请先填写 API 密钥` 且不调用 fetch。
- [ ] **Step 2: 运行确认失败**：`npx vitest run src/services/modelCatalog.test.ts`
- [ ] **Step 3: 实现**：fetch 用 `withTimeout(TEST_TIMEOUT_MS, signal, ...)`（从 `./aiClient` 导入）。
- [ ] **Step 4: 运行通过** + tsc。

### Task 3: aiClient 会话头与 `sessionId`

**Files:** Modify `src/services/aiClient.ts`; Test `src/services/aiClient.test.ts`

**Interfaces:**
- `SendOptions` 增加 `sessionId?: string`。
- 导出 `isCommandCodeProvider(provider: Pick<ProviderConfig, 'baseUrl'>): boolean`、`newSessionId(): string`。

- [ ] **Step 1: 追加失败测试**（`aiClient.test.ts`）：
  - Command Code provider（现有 `provider`，anthropic）调用 `sendChat` 传 `sessionId:'sess-1'` → fetch init.headers 含 `'CommandCode-Session-Id': 'sess-1'`。
  - 不传 sessionId 的两次 `testConnection(provider)` → 两次 header 均为非空字符串且互不相同。
  - 传 `sessionId: '   '` → header 非空且不是空白串。
  - OpenAI provider（deepseek 地址）→ headers 中没有 `CommandCode-Session-Id`。
  - `extraHeaders: { 'commandcode-session-id': 'mine' }` → 最终发送 `'mine'`（不被自动头覆盖；断言按大小写检查不存在自动生成值）。
- [ ] **Step 2: 运行确认失败**；**Step 3: 实现** `headersFor(provider, sessionId?)` 注入逻辑；`requestStream`/`requestNonStream` 传 `opts.sessionId`；`newSessionId` 用 `crypto.randomUUID` 或回退。
- [ ] **Step 4: 运行通过**（现有 aiClient 测试不回归）+ tsc。

### Task 4: ChatPage 每对话 sessionId

**Files:** Modify `src/types.ts`（`ChatDoc` 增加 `sessionId?: string`）；Modify `src/pages/ChatPage.tsx`；Test `src/pages/ChatPage.test.tsx`

- [ ] **Step 1: 写失败测试**：保存 Command Code provider（`baseUrl: 'https://api.commandcode.ai/provider/v1'`，apiFormat anthropic）+ mock fetch 返回 SSE；渲染 `ChatPage`、`waitLoaded()`；发送两条消息，断言两次 fetch 的 `init.headers['CommandCode-Session-Id']` 相同且非空，`getOne<ChatDoc>('chat','current').sessionId` 等于该值；`vi.spyOn(window, 'confirm').mockReturnValue(true)` 点「清空对话」，等待落盘的 `chat/current` messages 为空且 `sessionId` 为非空新值（≠旧值）。运行 `npx vitest run src/pages/ChatPage.test.tsx` 确认失败。
- [ ] **Step 2: 实现**：`useRef<string>(newSessionId())`；加载 doc 时 `if (doc?.sessionId) sessionIdRef.current = doc.sessionId`；所有 `put('chat', ...)` 含 `sessionId: sessionIdRef.current`；`sendChat` 传 `sessionId`；`clearChat` 先换新 ID 再落盘 `{ id:'current', messages: [], sessionId }`。
- [ ] **Step 3: 运行通过** + tsc。

### Task 5: SettingsPage 表单重设计

**Files:** Modify `src/pages/SettingsPage.tsx`; Test `src/pages/SettingsPage.test.tsx`

- [ ] **Step 1: 追加失败测试**（设置页测试顶部 `vi.mock('../services/aiClient', ...)` 保留 `isCommandCodeProvider` 真实实现仅替换 `testConnection`；`vi.mock('../services/modelCatalog', ...)` 保留真实辅助函数替换 `fetchCommandCodeModels`）：
  1. 点 `＋ 新增模型`：出现四个预设按钮；字段预填 Command Code（名称/地址/格式/模型），出现会话头提示文案。
  2. 点 `DeepSeek 官方`：名称/地址/格式/模型切换。
  3. `fetchCommandCodeModels` 返回含 `/messages`、`/chat/completions`、`/responses` 三类模型；填密钥点「获取模型列表」后用 `选择 Command Code 模型` select：`/responses` 模型 `disabled`，选择 chat 模型后模型名与接口格式变 `openai`，选择 messages 模型后格式变 `anthropic`。
  4. 拉取失败：显示错误文案（含 HTTP 401），手动模型输入仍可用。
  5. 高级设置输入 `X-Test: abc` 保存后用 `getProviders()` 断言保存的 provider 含 `extraHeaders: {'X-Test':'abc'}`；输入非法行 `bad` 保存 → 显示错误且不新增 provider。
  6. 预置一个带 `extraHeaders: { 'X-Test': 'abc' }` 的 provider，点编辑后 textarea 回显；点「测试」调用被 mock 的 `testConnection` 且参数含 `extraHeaders: {'X-Test':'abc'}`；把 textarea 改成非法行再点「测试」→ 不调用 `testConnection` 并显示错误。
  7. 拉取模型列表请求带上高级设置里已填的自定义头（断言 mock 第 3 参数）。
- [ ] **Step 2: 运行确认失败**；**Step 3: 实现**（按 spec §5.5：状态 `preset/headersText/headersError/fetchingModels/modelOptions/modelsMsg/modelsError`；`choosePreset`、`chooseModel`、`loadModels`、`testEditing`、保存/编辑初始化/按钮行/折叠区按 host 显示拉取 UI；按钮文案 `＋ 新增模型`）。
- [ ] **Step 4: 运行通过** + tsc。

### Task 6: README 与全量验证

- [ ] README 设置条目补充服务商预设、Command Code 模型列表与自定义请求头。
- [ ] `npm test`、`npm run build` 通过；随后 `npx cap sync android` + `gradlew.bat assembleDebug`（环境变量同前：`JAVA_HOME="C:/Program Files/Java/latest/jdk-21"`、`ANDROID_HOME="D:/orca/guanggao/.tooling/android-sdk"`）。
- [ ] 最终由独立审阅者复审；Critical/Important 修复并加测试。

## Self-Review 记录

- 规格覆盖：§5.1 → Task 1；§5.4 → Task 2；§5.2 → Task 3；§5.3 → Task 4；§5.5 → Task 5；§5.6 → Task 6。
- 类型一致：`PresetKey/ProviderPreset/applyPreset/detectPreset/parseExtraHeaders/formatExtraHeaders`、`CatalogModel/parseModelList/formatForEndpoints/isModelSupported/fetchCommandCodeModels`、`SendOptions.sessionId/isCommandCodeProvider/newSessionId`、`ChatDoc.sessionId` 在各任务一致。
- Review Focus 均有对应测试或实现约束。
