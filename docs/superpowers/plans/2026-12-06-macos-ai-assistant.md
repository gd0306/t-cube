# macOS 本地大模型（AI 助手）Phase 1 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 macOS 端完成 T-Cube 本地大模型配置与 AI 助手全套能力（多供应商与自定义本地配置、可选 7 天剪贴板本地归档、剪贴板与常用内容 AI 分类、每周汇总总结、剪贴板一键 AI 存为常用内容、快捷文字处理 AI 动作），通过全量单测并本地安装至 `/Applications/T-Cube.app` 验收。

**Architecture:** 在 `CubeCore` 实现纯逻辑层（模型设置、本地 `0600` 凭据存储、敏感文本过滤器、3 协议 HTTP 编解码器、Prompt 构建/容错解析器、7 天剪贴板归档与每周汇总存储/跨周调度）；在 `TCube` 实现原生 `URLSession` 客户端、`AIAssistantModel` 协调器以及设置页/剪贴板/常用内容/周报 SwiftUI 视图。所有网络调用与磁盘存储在测试中均可注入依赖，做到零外网依赖、零用户配置污染。

**Tech Stack:** Swift 6, SwiftUI, AppKit, Foundation (`URLSession`), Swift Testing (`@Test`, `#expect`), XCTest.

**Spec:** [docs/superpowers/specs/2026-12-06-ai-assistant-design.md](file:///Users/gd/Git/t-cube/docs/superpowers/specs/2026-12-06-ai-assistant-design.md)

## Global Constraints

- 平台与工具链：macOS 15+，Swift 6，不新增第三方 Swift Package 依赖；UI 状态标记 `@MainActor`。
- 四空格缩进，`UpperCamelCase` 类型名，`lowerCamelCase` 成员名。
- 所有新增本地文件存放在 `~/Library/Application Support/T-Cube/`：`ai-settings.json`、`ai-credentials.json`（强制 `0600` 权限）、`clipboard-archive.json`、`weekly-digests.json`。
- `ConfigurationArchive` 保持 v1 结构不变，绝不纳入 `ai-settings.json`、`ai-credentials.json`、`clipboard-archive.json` 或 `weekly-digests.json`。
- 损坏的本地 JSON 文件绝不静默覆盖；`TextSnippet` 向后兼容解码（`updatedAt: Date?` 缺失时为 `nil`）。
- API Key 统一采用只写不回显（仅展示 `已保存（••••后4位）`）；仅允许 `https://` 端点（仅 `localhost`、`127.0.0.1`、`::1` 允许 `http://`）；绝不向日志输出 API Key 或用户正文。
- 所有测试使用临时目录与 Mock `AIChatTransport`，绝不触碰用户真实 `~/Library/Application Support/T-Cube/` 数据，测试命令：`swift test --scratch-path .build/tests --no-parallel`。

## Review Focus

1. **模型返回带 Markdown 代码围栏或前后说明文字的 JSON**：解析器必须能剥离围栏并提取首个完整 JSON 对象/数组（归属 Task 2）。
2. **自定义 Base URL 尾部斜杠变化与非本地 `http://` 地址**：尾部 `/` 自动规范化不产生双斜杠；非回环 `http://` 地址被校验拒绝（归属 Task 1 & Task 2）。
3. **编辑剪贴板记录使其变为敏感文本，或在开启 7 天归档时清空文字历史**：编辑后命中敏感检测必须从磁盘归档移除该条目；清空文字历史必须同步清空磁盘归档（归属 Task 3 & Task 5）。
4. **周日设定时间未开机，周一打开应用的跨周补提醒与防重复触发**：周一～周三开机应识别刚结束的上一自然周未生成周报并触发一次提醒，记录 `lastTriggeredWeekKey` 后不再重复触发（归属 Task 4）。
5. **快捷浮窗在 AI 快捷处理进行中按下 Esc 或切换条目后，旧请求晚到返回**：必须通过任务取消与请求代际校验丢弃过期回调，绝不覆盖当前预览或状态（归属 Task 7）。

---

## File Structure Overview

- **新建 `CubeCore` 文件**：
  - `Sources/CubeCore/AISettings.swift` — 协议/预设枚举、`AIProviderProfile`、`WeeklyDigestSchedule`、`AICustomTextAction`、`AISettings`、`AISettingsStore`。
  - `Sources/CubeCore/AICredentialsStore.swift` — 独立 `ai-credentials.json` 读写、`0600` 权限保障、掩码后 4 位。
  - `Sources/CubeCore/SensitiveTextFilter.swift` — 统一私钥/API Key/JWT 敏感特征检测。
  - `Sources/CubeCore/AIProtocolCodec.swift` — `AIChatRequest`/`AIChatResponse`/错误映射、3 协议请求编码与响应解码、JSON 容错提取。
  - `Sources/CubeCore/AIPromptBuilder.swift` — 剪贴板分类、常用内容分组、智能存常用内容、内置/自定义快捷文字动作、每周汇总的 Prompt 构建与结果解码。
  - `Sources/CubeCore/ClipboardArchive.swift` — 7 天剪贴板本地归档数据模型与存储（500 条 / 4 MiB / 置顶保护 / 7 天滑动窗口）。
  - `Sources/CubeCore/WeeklyDigest.swift` — 自然周计算、`WeeklyDigestRecord`、`WeeklyDigestStore`（52 期上限）、16,000 字符上下文预算裁剪、跨周定时触发判定。
- **修改 `CubeCore` 文件**：
  - `Sources/CubeCore/ClipboardHistory.swift` — `ClipboardHistoryEntry` 增加 `category`、`categorySource`，`ClipboardHistory` 增加 `setCategory`、`restore` 辅助。
  - `Sources/CubeCore/SnippetLibrary.swift` — `TextSnippet` 增加向后兼容 `updatedAt: Date?`。
  - `Sources/CubeCore/ShortcutTargets.swift` — `BuiltInActionTarget` 增加 `.weeklyDigest`。
- **新建 `TCube` 文件**：
  - `Sources/TCube/AIHTTPClient.swift` — `AIChatTransport` 协议与基于 ephemeral `URLSession` 的 `AIHTTPClient`。
  - `Sources/TCube/AIAssistantModel.swift` — `@MainActor` 统一协调设置、测试连接、分类、低频批量自动分类、周报生成与定时检查、AI 存常用、AI 快捷文字处理。
  - `Sources/TCube/AISettingsView.swift` — 设置页「AI 助手」UI。
  - `Sources/TCube/WeeklyDigestView.swift` — 「每周汇总」标签页 UI。
  - `Sources/TCube/SnippetAICategorizeSheet.swift` — 常用内容 AI 整理分组预览确认 Sheet。
- **修改 `TCube` 文件**：
  - `Sources/TCube/EditorView.swift` — 侧边栏新增 `aiAssistant` 页面并支持外部定位到指定设置页。
  - `Sources/TCube/ClipboardHistoryModel.swift` — 接入 7 天归档回填、同步写入/更新/置顶/删除/清空与分类回调。
  - `Sources/TCube/SnippetLibraryModel.swift` — 保存时刷新 `updatedAt`、批量更新分组方法、支持预填草稿触发 AI 填表。
  - `Sources/TCube/ClipboardHistoryView.swift` — `ClipboardPanelNavigation` 扩展 `.weeklyDigest`、分类筛选条、AI 分类按钮、AI 快捷处理、AI 存常用内容、清空归档提示。
  - `Sources/TCube/ClipboardQuickController.swift` & `Sources/TCube/ClipboardQuickView.swift` — 分类筛选与标签、AI 快捷文字处理（含加载/取消/重试/敏感二次确认）、AI 存常用内容入口。
  - `Sources/TCube/SnippetLibraryView.swift` — 「AI 整理分组」入口、`SnippetEditorSheet`「AI 智能填表」按钮。
  - `Sources/TCube/SnippetLibraryController.swift` & `Sources/TCube/TCubeApp.swift` — 装配 `AIAssistantModel`、每周汇总入口与菜单项、打开 AI 设置跳转。

---

### Task 1: AI 设置、本地 `0600` 凭据存储与敏感文本过滤器

**Files:**
- Create: `Sources/CubeCore/AISettings.swift`
- Create: `Sources/CubeCore/AICredentialsStore.swift`
- Create: `Sources/CubeCore/SensitiveTextFilter.swift`
- Test: `Tests/CubeCoreTests/AISettingsAndSecurityTests.swift`

**Interfaces:**
- Consumes: `ConfigurationArchive`（测试验证隔离性）
- Produces:
  - `public enum AIProtocolKind: String, Codable, CaseIterable, Identifiable, Sendable` (`openAICompatible`, `anthropic`, `gemini`)
  - `public enum AIProviderPreset: String, Codable, CaseIterable, Identifiable, Sendable` (`openai`, `anthropic`, `gemini`, `deepseek`, `qwen`, `zhipu`, `kimi`, `openrouter`, `ollama`, `custom`) + `makeDefaultProfile() -> AIProviderProfile`
  - `public struct AIProviderProfile: Identifiable, Codable, Equatable, Sendable` + `validate() throws` + `normalizedBaseURL: String`
  - `public enum WeeklyDigestMode: String, Codable, CaseIterable, Identifiable, Sendable` (`manual`, `reminder`, `autoGenerate`)
  - `public struct WeeklyDigestSchedule: Codable, Equatable, Sendable`
  - `public struct AICustomTextAction: Identifiable, Codable, Equatable, Sendable`
  - `public struct AISettings: Codable, Equatable, Sendable` + `static let maxCustomActions = 10` + `activeProfile: AIProviderProfile?` + `validate() throws`
  - `public struct AISettingsStore: Sendable` (`defaultURL`, `load() throws -> AISettings`, `save(_:) throws`)
  - `public struct AICredentialsStore: Sendable` (`defaultURL`, `apiKey(for:) throws -> String?`, `maskedKey(for:) throws -> String?`, `setAPIKey(_:for:) throws`, `removeAPIKey(for:) throws`, `hasKey(for:) throws -> Bool`)
  - `public enum SensitiveTextFilter` (`static func isSensitive(_ text: String) -> Bool`, `static func isSensitive(_ snippet: TextSnippet) -> Bool`)

- [ ] **Step 1: Write failing tests in `Tests/CubeCoreTests/AISettingsAndSecurityTests.swift`**

编写 Swift Testing 用例覆盖：
- 所有 10 个 `AIProviderPreset` 默认配置均有效（仅 `ollama` 为 `requiresAPIKey == false` 且允许 `http://localhost:11434/v1`）。
- `AIProviderProfile.validate()` 接受 `https://api.example.com/v1/`、`http://localhost:11434/v1`、`http://127.0.0.1:8080/v1`、`http://[::1]:11434/v1`；拒绝非本地 `http://example.com/v1`、空模型名、超界超时（<15 或 >180）。
- `AISettingsStore` 读写往返、自定义指令上限 10 条校验、文件损坏时拒绝静默覆盖。
- `AICredentialsStore` 写入后 POSIX 权限严格为 `0o600`、`maskedKey(for:)` 返回 `"••••" + suffix(4)`（长度 ≤4 时返回 `"••••"`）、删除后返回 `nil`、损坏文件不静默覆盖。
- `SensitiveTextFilter.isSensitive(_:)` 识别 `-----BEGIN RSA PRIVATE KEY-----`、`sk-proj-1234567890abcdef123456`、`sk-ant-api03-abcdef1234567890`、`ghp_1234567890abcdefghij1234567890abcd`、`AKIAIOSFODNN7EXAMPLE`、`AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGqe3`、三段式 JWT `eyJhbGciOi...`；对普通中文段落、普通 URL、代码片段返回 `false`。
- `ConfigurationArchive` 导出 JSON 不包含凭据目录中的 API Key。

- [ ] **Step 2: Run test to verify it fails**

Run: `swift test --scratch-path .build/tests --no-parallel --filter AISettingsAndSecurityTests`
Expected: FAIL（编译失败，类型尚未定义）

- [ ] **Step 3: Implement `AISettings.swift`, `AICredentialsStore.swift`, and `SensitiveTextFilter.swift`**

- `AISettings.swift`：定义枚举与模型、`normalizedBaseURL` 去除首尾空白与尾部多余 `/`、`validate()` 强制校验协议/主机/超时/自定义指令数≤10，`AISettingsStore` 原子写入并在 `save` 前校验已有文件未损坏（遵循 `SnippetStore` 模式）。
- `AICredentialsStore.swift`：独立 JSON `{ "version": 1, "keys": { ... } }`，写入后使用 `FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)` 确保权限为 `0600`。
- `SensitiveTextFilter.swift`：纯静态正则/前缀检测函数，`isSensitive(_ snippet: TextSnippet)` 检测 `body` 及全部 `fields.value`。

- [ ] **Step 4: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter AISettingsAndSecurityTests`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Sources/CubeCore/AISettings.swift Sources/CubeCore/AICredentialsStore.swift Sources/CubeCore/SensitiveTextFilter.swift Tests/CubeCoreTests/AISettingsAndSecurityTests.swift
git commit -m "feat(core): add AI settings, 0600 credentials store, and sensitive text filter"
```

---

### Task 2: 多协议 HTTP 编解码器与 Prompt 构建/解析器

**Files:**
- Create: `Sources/CubeCore/AIProtocolCodec.swift`
- Create: `Sources/CubeCore/AIPromptBuilder.swift`
- Test: `Tests/CubeCoreTests/AIProtocolAndPromptTests.swift`

**Interfaces:**
- Consumes: Task 1 (`AIProviderProfile`, `AIProtocolKind`, `AICustomTextAction`)
- Produces:
  - `public struct AIChatRequest: Equatable, Sendable` (`systemPrompt`, `userPrompt`, `temperature`, `maxTokens`, `expectJSON`)
  - `public struct AIChatResponse: Equatable, Sendable` (`text`, `model`)
  - `public enum AIError: Error, Equatable, LocalizedError, Sendable` (`notConfigured`, `missingAPIKey`, `invalidEndpoint`, `unauthorized`, `notFound`, `rateLimited`, `timeout`, `networkUnavailable`, `httpError(Int, String)`, `invalidResponse(String)`, `cancelled`)
  - `public enum AIProtocolCodec` (`buildRequest(profile:apiKey:request:) throws -> URLRequest`, `decodeResponse(protocolKind:statusCode:data:fallbackModel:) throws -> AIChatResponse`, `extractJSON(from:) -> String?`)
  - `public enum ClipboardCategory` (`static let defaults = ["开发与代码", "链接与资料", "沟通与文档", "待办与灵感", "账号与编号", "其他"]`, `static func normalized(_ raw: String) -> String`)
  - `public enum BuiltInAITextAction: String, CaseIterable, Identifiable, Sendable` (`translate`, `summarize`, `polish`, `extractActions`)
  - `public struct SnippetGroupSuggestion: Identifiable, Equatable, Sendable` (`id`, `title`, `currentGroup`, `suggestedGroup`)
  - `public struct AISnippetDraft: Equatable, Sendable` (`title`, `group`, `body`, `fields: [SnippetField]`, `isTemplate: Bool`)
  - `public enum AIPromptBuilder`:
    - `connectionTestRequest() -> AIChatRequest`
    - `clipboardCategorizeRequest(items: [(id: UUID, text: String)]) -> AIChatRequest` + `parseCategoryAssignments(_:validIDs:) throws -> [UUID: String]`
    - `snippetGroupRequest(snippets: [TextSnippet], existingGroups: [String]) -> AIChatRequest` + `parseSnippetGroupSuggestions(_:snippets:) throws -> [SnippetGroupSuggestion]`
    - `structuredSnippetRequest(text: String, existingGroups: [String]) -> AIChatRequest` + `parseStructuredSnippet(_:fallbackText:) throws -> AISnippetDraft`
    - `textActionRequest(text: String, builtIn: BuiltInAITextAction) -> AIChatRequest`
    - `customTextActionRequest(text: String, action: AICustomTextAction) -> AIChatRequest`
    - `weeklyDigestRequest(weekLabel: String, clipboardContext: String, snippetContext: String) -> AIChatRequest`

- [ ] **Step 1: Write failing tests in `Tests/CubeCoreTests/AIProtocolAndPromptTests.swift`**

编写用例覆盖：
- OpenAI 兼容协议：URL 为 `{normalizedBaseURL}/chat/completions`（带尾斜杠不出现 `//chat/completions`），`Authorization: Bearer ...`；当 `requiresAPIKey == false` 且 `apiKey == nil` 时省略 `Authorization` 头；正确解码 `choices[0].message.content`。
- Anthropic 协议：URL 为 `{normalizedBaseURL}/messages`，头包含 `x-api-key` 与 `anthropic-version: 2023-06-01`，正确拼接多段 `content[].text`。
- Gemini 协议：URL 为 `{normalizedBaseURL}/models/{model}:generateContent`，鉴权仅在 Header `x-goog-api-key`（URL Query 绝不包含 key），正确解码 `candidates[0].content.parts[].text`。
- 错误映射：401/403 -> `.unauthorized`，404 -> `.notFound`，429 -> `.rateLimited`，500 -> `.httpError(500, ...)`。
- **Review Focus #1**：`extractJSON(from:)` 与各 `parse*` 方法能正确解析包裹 ```` ```json ... ``` ```` 以及带中文前缀说明文字的响应，并忽略未知 ID。
- `clipboardCategorizeRequest` 截断超长单条文本至 600 字符；`parseStructuredSnippet` 正确解析 `title/group/body/fields/isTemplate`。

- [ ] **Step 2: Run test to verify it fails**

Run: `swift test --scratch-path .build/tests --no-parallel --filter AIProtocolAndPromptTests`
Expected: FAIL

- [ ] **Step 3: Implement `AIProtocolCodec.swift` and `AIPromptBuilder.swift`**

实现 3 协议编码与解码、括号平衡扫描提取首个完整 JSON 对象/数组（支持字符串内转义引号）、各场景中文 Prompt 模板与强类型解析。

- [ ] **Step 4: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter AIProtocolAndPromptTests`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Sources/CubeCore/AIProtocolCodec.swift Sources/CubeCore/AIPromptBuilder.swift Tests/CubeCoreTests/AIProtocolAndPromptTests.swift
git commit -m "feat(core): add multi-protocol AI codec and structured prompt builders"
```

---

### Task 3: 剪贴板分类状态、7 天本地归档与常用内容 `updatedAt`

**Files:**
- Create: `Sources/CubeCore/ClipboardArchive.swift`
- Modify: `Sources/CubeCore/ClipboardHistory.swift`
- Modify: `Sources/CubeCore/SnippetLibrary.swift`
- Modify: `Sources/CubeCore/ShortcutTargets.swift`
- Test: `Tests/CubeCoreTests/ClipboardArchiveTests.swift`

**Interfaces:**
- Consumes: Task 1 (`SensitiveTextFilter`)
- Produces:
  - `public enum ClipboardCategorySource: String, Codable, Equatable, Sendable` (`ai`, `manual`)
  - `ClipboardHistoryEntry` 新增 `public let category: String?`、`public let categorySource: ClipboardCategorySource?`（默认 `nil`，现有初始化调用 100% 兼容）
  - `ClipboardHistory` 新增 `filtered(query:category:)`, `setCategory(_:source:for:)`, `restoreArchived(_:)`
  - `public struct ArchivedClipboardEntry: Identifiable, Codable, Equatable, Sendable` (`id`, `text`, `capturedAt`, `isPinned`, `category`, `categorySource`, `categorizedAt`)
  - `public struct ClipboardArchive: Codable, Equatable, Sendable` (`static let retentionDays = 7`, `static let maximumEntryCount = 500`, `static let maximumTotalUTF8Bytes = 4 * 1024 * 1024`) + `record/updateText/togglePin/setCategory/delete/clear/pruneExpired(now:)`
  - `public struct ClipboardArchiveStore: Sendable` (`defaultURL`, `load(pruningAt:)`, `save(_:)`, `removeFile()`)
  - `TextSnippet` 新增 `public var updatedAt: Date?`（旧 JSON 无此键时解码为 `nil`；`portableData()` 与 `decodePortable(_:)` 兼容）
  - `BuiltInActionTarget.weeklyDigest`（title `"每周汇总"`, symbol `"doc.text.magnifyingglass"`）

- [ ] **Step 1: Write failing tests in `Tests/CubeCoreTests/ClipboardArchiveTests.swift`**

编写用例覆盖：
- `ClipboardArchive` 7 天滑动窗口淘汰超过 7 天的条目；超过 500 条或 4 MiB 时优先淘汰最旧未置顶条目；置顶状态持久化。
- 命中 `SensitiveTextFilter` 的文本被 `record` 拒绝入档；**Review Focus #3**：对已入档条目调用 `updateText` 修改为敏感文本时，该条目从归档中被移除；修改为普通文本时更新正文并清空旧 `category`。
- `ClipboardHistory.filtered(query:category:)` 支持 `nil`（全部）、`""`（未分类）和具体分类名；`restoreArchived` 仅回填最多 100 条（置顶优先，按时间倒序）。
- `TextSnippet` 解码不含 `updatedAt` 的旧 JSON 成功且 `updatedAt == nil`；含 `updatedAt` 时往返一致并通过 `portableData()` / `decodePortable(_:)`。
- `BuiltInActionTarget.weeklyDigest` 匹配 `tcube://action/weeklyDigest`。

- [ ] **Step 2: Run test to verify it fails**

Run: `swift test --scratch-path .build/tests --no-parallel --filter ClipboardArchiveTests`
Expected: FAIL

- [ ] **Step 3: Implement `ClipboardArchive.swift` and update `ClipboardHistory.swift`, `SnippetLibrary.swift`, `ShortcutTargets.swift`**

保持现有 `ClipboardHistoryTests`、`SnippetLibraryTests`、`ShortcutTargetTests` 全部 API 与行为向后兼容。

- [ ] **Step 4: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter "ClipboardArchiveTests|ClipboardHistoryTests|SnippetLibraryTests|ShortcutTargetTests"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Sources/CubeCore/ClipboardArchive.swift Sources/CubeCore/ClipboardHistory.swift Sources/CubeCore/SnippetLibrary.swift Sources/CubeCore/ShortcutTargets.swift Tests/CubeCoreTests/ClipboardArchiveTests.swift
git commit -m "feat(core): add 7-day clipboard archive, categories, and snippet timestamps"
```

---

### Task 4: 每周汇总存储、上下文预算裁剪与跨周定时调度

**Files:**
- Create: `Sources/CubeCore/WeeklyDigest.swift`
- Test: `Tests/CubeCoreTests/WeeklyDigestTests.swift`

**Interfaces:**
- Consumes: Task 1 (`WeeklyDigestSchedule`, `SensitiveTextFilter`), Task 3 (`ArchivedClipboardEntry`, `ClipboardHistoryEntry`, `TextSnippet`)
- Produces:
  - `public struct CalendarWeekRange: Equatable, Sendable` (`weekKey: String`, `start: Date`, `end: Date`, `displayLabel: String`, `isArchiveExpired(relativeTo: Date) -> Bool`, `static func current(for:calendar:)`, `static func previous(for:calendar:)`)
  - `public struct WeeklyDigestSourceBundle: Equatable, Sendable` (`week`, `clipboardContext`, `snippetContext`, `clipboardItemCount`, `snippetItemCount`, `skippedSensitiveCount`, `truncatedClipboardCount`)
  - `public struct WeeklyDigestRecord: Identifiable, Codable, Equatable, Sendable`
  - `public struct WeeklyDigestStore: Sendable` (`defaultURL`, `static let maximumRecordCount = 52`, `load()`, `save(_:)`, `upsert(_:)`, `delete(id:)`)
  - `public enum WeeklyDigestPlanner`:
    - `buildSourceBundle(week:sessionEntries:archivedEntries:snippets:includeSnippetOverviewIfEmpty:) -> WeeklyDigestSourceBundle`（单条截断 500 字符，总预算 16,000 字符，敏感文本跳过计入 `skippedSensitiveCount`）
    - `scheduledTargetWeek(schedule:existingWeekKeys:hasArchivedContentForWeek:now:calendar:) -> CalendarWeekRange?`

- [ ] **Step 1: Write failing tests in `Tests/CubeCoreTests/WeeklyDigestTests.swift`**

编写用例覆盖：
- `CalendarWeekRange` 正确计算周一 00:00:00 ~ 周日 23:59:59 本地区间（以周一为每周起点）与 `weekKey`，`isArchiveExpired` 在 `weekEnd` 超过 7 天前返回 `true`。
- `WeeklyDigestPlanner.buildSourceBundle` 合并去重会话 + 归档文本，过滤敏感剪贴板与敏感常用内容并准确计数 `skippedSensitiveCount`，单条截断 ≤500 字符、总长度 ≤16,000 字符（优先保留已分类/含 URL/近期条目）。
- **Review Focus #4**：
  - 周五/周六/周日设定时间到达后返回「当前自然周」；
  - 周一 09:00 设定时间到达后返回「上一自然周」；
  - 设定周日 20:00 未开机，周一 10:00 打开且上周尚未生成、上周有数据时补发返回「上一自然周」；
  - `lastTriggeredWeekKey` 等于目标周键或已有该周周报时返回 `nil`（不重复触发）；`mode == .manual` 时返回 `nil`。
- `WeeklyDigestStore` 写入超过 52 条时自动淘汰最早记录，同一 `weekKey` 重新生成时更新覆盖而非重复堆叠。

- [ ] **Step 2: Run test to verify it fails**

Run: `swift test --scratch-path .build/tests --no-parallel --filter WeeklyDigestTests`
Expected: FAIL

- [ ] **Step 3: Implement `Sources/CubeCore/WeeklyDigest.swift`**

使用周一为一周起点的本地 `Calendar` 副本（`firstWeekday = 2`, `minimumDaysInFirstWeek = 4`）确保 ISO 自然周计算跨地区一致；清晰实现上下文预算裁剪与跨周触发逻辑。

- [ ] **Step 4: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter WeeklyDigestTests`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Sources/CubeCore/WeeklyDigest.swift Tests/CubeCoreTests/WeeklyDigestTests.swift
git commit -m "feat(core): add weekly digest store, context budgeting, and cross-week scheduler"
```

---

### Task 5: 原生 HTTP 客户端、`AIAssistantModel` 与模型层集成

**Files:**
- Create: `Sources/TCube/AIHTTPClient.swift`
- Create: `Sources/TCube/AIAssistantModel.swift`
- Modify: `Sources/TCube/ClipboardHistoryModel.swift`
- Modify: `Sources/TCube/SnippetLibraryModel.swift`
- Test: `Tests/TCubeTests/AIAssistantModelTests.swift`

**Interfaces:**
- Consumes: Task 1~4 全部 `CubeCore` AI 类型
- Produces:
  - `protocol AIChatTransport: Sendable` (`func send(profile: AIProviderProfile, apiKey: String?, request: AIChatRequest) async throws -> AIChatResponse`)
  - `final class AIHTTPClient: AIChatTransport`（ephemeral `URLSession`、拒绝重定向、响应体上限 2 MiB、支持取消与超时）
  - `@MainActor final class AIAssistantModel: ObservableObject`:
    - Published: `settings`, `digests`, `pendingReminderWeek`, `isWorking`, `activeTaskLabel`, `status`, `lastError`
    - Profile & Key CRUD: `saveProfile(_:newAPIKey:clearAPIKey:)`, `deleteProfile(_:)`, `setActiveProfile(_:)`, `maskedKey(for:) -> String?`, `testConnection(profile:draftAPIKey:clearAPIKey:) async -> Result<Int, AIError>`
    - Automation toggles: `setClipboardArchiveEnabled(_:clearExistingArchive:)`, `clearClipboardArchive()`, `setAutoCategorizeEnabled(_:)`, `updateWeeklySchedule(_:)`, `saveCustomAction(_:)`, `deleteCustomAction(_:)`
    - AI operations: `categorizeClipboardEntries(_:limit:) async -> Result<CategorizeSummary, AIError>`, `suggestSnippetGroups(onlyUngrouped:) async -> Result<SnippetGroupPreview, AIError>`, `applySnippetGroupSuggestions(_:)`, `generateStructuredSnippet(from:) async -> Result<AISnippetDraft, AIError>`, `runTextAction(_:on:) async -> Result<String, AIError>`, `runCustomTextAction(_:on:) async -> Result<String, AIError>`, `generateWeeklyDigest(for:includeSnippetOverview:) async -> Result<WeeklyDigestRecord, AIError>`, `deleteDigest(_:)`, `cancelActiveTask()`, `checkWeeklySchedule(now:)`
  - `ClipboardHistoryModel` 新增：`attachArchive(store:enabled:)`, `setArchiveEnabled(_:clearExisting:)`, `clearArchiveOnly()`, `setCategory(_:source:for:)`, `selectedCategory: String?`, `availableCategories: [String]`, `onArchiveEntryRecorded: (() -> Void)?`
  - `SnippetLibraryModel` 新增：`pendingAIDraft: TextSnippet?`, `applyGroupUpdates(_: [UUID: String]) -> Int`，且 `save(_:)` 自动写入 `updatedAt = Date()`

- [ ] **Step 1: Write failing tests in `Tests/TCubeTests/AIAssistantModelTests.swift`**

编写基于临时目录 + `MockAIChatTransport` 的测试覆盖：
- 新增配置 + 写入 API Key + 只写不回显掩码验证；修改 Base URL 草稿且不填新 Key 时 `testConnection` 自动使用已保存的 Key。
- **Review Focus #3**：开启 7 天归档后新记录写入磁盘、重启重建 `ClipboardHistoryModel` 自动回填记录与分类；编辑为敏感文本从归档移除；调用 `clearText()` 同步清空磁盘归档；关闭归档并选择清空删除归档文件。
- 手动批量分类剪贴板（最多 30 条、跳过敏感文本、分类持久化到归档）；低频批量自动分类达到 5 条未分类时打包发 1 次请求。
- 常用内容「AI 整理分组」跳过敏感条目、不自动修改 `SnippetLibraryModel`，仅在 `applySnippetGroupSuggestions` 后更新并持久化。
- 一键 AI 存常用内容解析为 `AISnippetDraft`；内置/自定义 AI 快捷文字处理返回结果且原剪贴板记录不变。
- 每周汇总生成、持久化、重复检查不重复提醒、`autoGenerate` 在满足条件时自动生成一次。

- [ ] **Step 2: Run test to verify it fails**

Run: `swift test --scratch-path .build/tests --no-parallel --filter AIAssistantModelTests`
Expected: FAIL

- [ ] **Step 3: Implement `AIHTTPClient.swift`, `AIAssistantModel.swift`, and extend `ClipboardHistoryModel.swift` & `SnippetLibraryModel.swift`**

确保 `AIHTTPClient` 遵循 `ReleaseNoticeClient` 的安全网络配置（拒绝重定向、无 Cookie、无缓存、流式读字节限 2 MiB、支持 `Task.checkCancellation()`）；`AIAssistantModel` 管理低频批量分类调度（≥5 条或 10 分钟定时器）与 30 分钟周报定时检查。

- [ ] **Step 4: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter "AIAssistantModelTests|ClipboardHistory|SnippetLibraryModelTests"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Sources/TCube/AIHTTPClient.swift Sources/TCube/AIAssistantModel.swift Sources/TCube/ClipboardHistoryModel.swift Sources/TCube/SnippetLibraryModel.swift Tests/TCubeTests/AIAssistantModelTests.swift
git commit -m "feat(macos): implement AI HTTP client, assistant coordinator, and archive sync"
```

---

### Task 6: 设置页「AI 助手」（`AISettingsView` 与 `EditorView` 接入）

**Files:**
- Create: `Sources/TCube/AISettingsView.swift`
- Modify: `Sources/TCube/EditorView.swift`

**Interfaces:**
- Consumes: Task 5 (`AIAssistantModel`), `SettingsGlass`, `InterfaceTypography`
- Produces:
  - `struct AISettingsView: View`
  - `EditorView` 接受可选 `aiAssistant: AIAssistantModel?` 与 `initialPage: SettingsPage`（或外部导航绑定）

- [ ] **Step 1: Implement `Sources/TCube/AISettingsView.swift`**

按照设计文档 7.1 节实现：
- 上半区左右分栏：左侧配置列表（显示当前激活徽标 +「添加配置」下拉预设菜单），右侧表单（预设选择、显示名称、协议类型、Base URL、Model、超时秒数、API Key 只写不回显状态行 + 清除密钥按钮 + 新密钥草稿输入框与显隐草稿按钮、测试连接按钮与延迟/错误反馈、设为当前模型、保存、删除）。
- 下半区「隐私与自动化」卡片：
  - 「剪贴板本地 7 天归档」开关（关闭时弹出 confirmationDialog 询问是否同时清空本地归档文件）+「清空本地归档」按钮。
  - 「新剪贴板低频自动批量分类」开关（需已开启 7 天归档且已配置模型才可开启，附清晰说明）。
  - 「每周汇总策略」选择器（仅手动 / 每周提醒 / 自动生成）+ 星期与小时选择器。
- 底部「自定义 AI 快捷文字指令」卡片：列表展示、增删改弹窗（限制最多 10 条）。

- [ ] **Step 2: Integrate `AISettingsView` into `Sources/TCube/EditorView.swift`**

在 `SettingsPage` 中新增 `case aiAssistant`（标题 `"AI 助手"`、副标题 `"配置本机大模型 API，赋能智能分类、快捷处理与每周汇总。"`、图标 `"sparkles"`），并支持通过通知或参数直接跳转到 `.aiAssistant` 页（供各 AI 入口的「前往 AI 设置」按钮使用）。

- [ ] **Step 3: Build & run existing UI/settings tests**

Run: `swift build --scratch-path .build/app && swift test --scratch-path .build/tests --no-parallel --filter "AppearanceSettingsValuesTests|ConfigurationMaintenanceTests"`
Expected: 编译通过，测试 PASS

- [ ] **Step 4: Commit**

```bash
git add Sources/TCube/AISettingsView.swift Sources/TCube/EditorView.swift
git commit -m "feat(macos): add AI assistant settings page to EditorView"
```

---

### Task 7: 剪贴板历史与快捷浮窗 AI 接入（分类筛选 + AI 快捷处理 + AI 存常用）

**Files:**
- Modify: `Sources/TCube/ClipboardHistoryView.swift`
- Modify: `Sources/TCube/ClipboardQuickController.swift`
- Modify: `Sources/TCube/ClipboardQuickView.swift`
- Test: `Tests/TCubeTests/ClipboardQuickAITests.swift`

**Interfaces:**
- Consumes: Task 5 (`AIAssistantModel`, `ClipboardHistoryModel` 分类与归档同步)
- Produces:
  - `ClipboardQuickController` 支持 `selectedCategory: String?`、`beginAIProcessing(_:action:)`, `beginCustomAIProcessing(_:action:)`, `isAIProcessing`, `aiProcessingError`, `retryAIProcessing()`, `saveToSnippetsWithAI(_:)`、敏感内容二次确认状态 `pendingSensitiveConfirmation`
  - `ClipboardHistoryView` 接入分类筛选条、「AI 分类」按钮、单条手动改分类、AI 快捷文字处理、AI 存常用内容、开启归档时的清空文案提醒

- [ ] **Step 1: Write failing tests in `Tests/TCubeTests/ClipboardQuickAITests.swift`**

编写测试覆盖：
- `ClipboardQuickController` 按分类筛选 `orderedRowIDs()` 生效；清除筛选恢复全部。
- 触发内置/自定义 AI 快捷文字处理后 `processingDraft` 更新、原 `history.entries` 文本保持不变。
- **Review Focus #5**：模拟延迟返回的 `MockAIChatTransport`，在请求进行中调用 `handleEscape()`（或 `cancelProcessing()`）后，延迟回调返回绝不重新打开预览或覆盖 `processingDraft` / `status`。
- 对敏感文本触发 AI 快捷处理时先置起 `pendingSensitiveConfirmation`，不直接调用 transport；用户确认后才发送请求。

- [ ] **Step 2: Run test to verify it fails**

Run: `swift test --scratch-path .build/tests --no-parallel --filter ClipboardQuickAITests`
Expected: FAIL

- [ ] **Step 3: Update `ClipboardQuickController.swift`, `ClipboardQuickView.swift`, and `ClipboardHistoryView.swift`**

- `ClipboardQuickController` 使用 `aiProcessingGeneration: Int` + `aiProcessingTask: Task<Void, Never>?` 严格隔离取消与过期回调。
- `ClipboardQuickView` 与 `ClipboardHistoryView`：
  - 搜索框下方加入轻量横向滚动分类胶囊栏（仅在有分类数据时或始终展示 `全部 / 未分类 / 已有分类`），条目时间旁展示分类胶囊。
  - 「快捷处理文字」菜单离线项下方加分隔线 + 4 个内置 AI 动作 + 自定义指令（未配置模型时点击提示并给「前往 AI 设置」按钮）。
  - 单条菜单中「存为常用内容…」旁增加「AI 整理并存为常用内容…」。
  - `ClipboardHistoryView` 顶部新增「AI 分类」按钮（含进行中进度与取消）和开启 7 天归档时的状态文案与清空确认提示。

- [ ] **Step 4: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter "ClipboardQuick|ClipboardHistory"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Sources/TCube/ClipboardHistoryView.swift Sources/TCube/ClipboardQuickController.swift Sources/TCube/ClipboardQuickView.swift Tests/TCubeTests/ClipboardQuickAITests.swift
git commit -m "feat(macos): integrate AI categorization, text actions, and snippet capture into clipboard UI"
```

---

### Task 8: 常用内容 AI 整理分组、智能填表、「每周汇总」面板与 App 装配

**Files:**
- Create: `Sources/TCube/WeeklyDigestView.swift`
- Create: `Sources/TCube/SnippetAICategorizeSheet.swift`
- Modify: `Sources/TCube/SnippetLibraryView.swift`
- Modify: `Sources/TCube/SnippetLibraryController.swift`
- Modify: `Sources/TCube/ClipboardHistoryView.swift`（扩展 `ClipboardPanelNavigation` 与 `ClipboardPanelView`）
- Modify: `Sources/TCube/TCubeApp.swift`
- Test: `Tests/TCubeTests/SnippetAndDigestIntegrationTests.swift`

**Interfaces:**
- Consumes: Task 5 (`AIAssistantModel`), Task 6 (`EditorView` AI 设置跳转), Task 7 (`ClipboardQuickController`)
- Produces:
  - `struct WeeklyDigestView: View`
  - `struct SnippetAICategorizeSheet: View`
  - `ClipboardPanelNavigation.Mode` 新增 `.weeklyDigest = "每周汇总"`
  - `SnippetLibraryController` 新增 `showWeeklyDigest()`、`captureWithAI(_:)`、注入 `aiAssistant` 与 `openAISettings`

- [ ] **Step 1: Write failing tests in `Tests/TCubeTests/SnippetAndDigestIntegrationTests.swift`**

编写测试覆盖：
- `SnippetLibraryModel.applyGroupUpdates(_:)` 仅修改勾选的条目分组并更新 `updatedAt`，未勾选条目保持原分组不变。
- `SnippetLibraryController.showWeeklyDigest()` 将导航切换至 `.weeklyDigest`；`BuiltInActionTarget.weeklyDigest` 触发对应回调。
- `WeeklyDigestView` / `AIAssistantModel` 对超过 7 天的过期周报判断 `canRegenerate == false`，对本周/上周周报可重新生成并覆盖对应 `weekKey`。

- [ ] **Step 2: Run test to verify it fails**

Run: `swift test --scratch-path .build/tests --no-parallel --filter SnippetAndDigestIntegrationTests`
Expected: FAIL

- [ ] **Step 3: Implement `SnippetAICategorizeSheet.swift`, `WeeklyDigestView.swift`, and wire `SnippetLibraryView`, `SnippetLibraryController`, `ClipboardPanelView`, `TCubeApp`**

- `SnippetAICategorizeSheet`：范围切换（「仅未分组」/「全部内容」）、调用 `aiAssistant.suggestSnippetGroups`、展示跳过敏感条数提示、列表每行带 Checkbox + 标题 + 当前分组 → 可编辑建议分组文本框、点击「应用所选分组」提交。
- `SnippetLibraryView`：工具栏新增「AI 整理分组」按钮；`SnippetEditorSheet` 顶部新增「AI 智能填表」按钮（含加载/取消与“由 AI 预填，请核对后保存”提示，支持从 `captureWithAI` 自动触发预填）。
- `WeeklyDigestView`：左侧历次周报列表 + 「生成本周汇总」主按钮 + 「生成上周汇总」次级菜单；右侧周报详情（元信息条、复制全文、存为常用内容、导出 `.md`、重新生成（过期禁用带 tooltip）、删除、安全原生 Markdown 分块渲染）；未开启 7 天归档时显示温和引导横幅；存在待生成提醒时展示醒目生成卡片。
- `ClipboardPanelView`：顶部分段器改为 `常用内容 | 剪贴板历史 | 每周汇总`（有待生成提醒时显示小圆点提示）。
- `TCubeApp`：创建并持有 `AIAssistantModel`，连接 `SnippetLibraryController`、`EditorView`、菜单栏「每周汇总…」入口、`BuiltInActionTarget.weeklyDigest` 回调，以及应用启动时启动周报定时检查、退出时优雅停止任务。

- [ ] **Step 4: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter "SnippetAndDigestIntegrationTests|ShortcutLauncherTests|StatusMenuLayoutTests"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Sources/TCube/WeeklyDigestView.swift Sources/TCube/SnippetAICategorizeSheet.swift Sources/TCube/SnippetLibraryView.swift Sources/TCube/SnippetLibraryController.swift Sources/TCube/ClipboardHistoryView.swift Sources/TCube/TCubeApp.swift Tests/TCubeTests/SnippetAndDigestIntegrationTests.swift
git commit -m "feat(macos): add snippet AI grouping, AI editor autofill, and weekly digest panel"
```

---

### Task 9: 全量回归验证与本地安装验收（macOS）

**Files:**
- Verify all modified/created files and install `/Applications/T-Cube.app`

- [ ] **Step 1: Run full build, full test suite, and whitespace check**

```bash
swift build --scratch-path .build/app
swift test --scratch-path .build/tests --no-parallel
git diff --check
```
Expected: 全部编译通过、零测试失败、零空白符错误。

- [ ] **Step 2: Build release app and install locally per `AGENTS.md` Local Version Acceptance**

1. 正常退出正在运行的 `T-Cube`。
2. 备份现有 `/Applications/T-Cube.app` 和 `~/Library/Application Support/T-Cube/*.json` 到 ignored `build/local-backup-<timestamp>/`（不覆写用户真实配置）。
3. 运行 `bash scripts/build-app.sh` 构建 Release App。
4. 安装 `build/T-Cube.app` 至 `/Applications/T-Cube.app`，核对 `shasum -a 256` 一致后启动 `/Applications/T-Cube.app`。

- [ ] **Step 3: Hand off to user for macOS manual verification before Phase 2 (Windows)**

向用户汇报自动化验证结果与待手动体验清单（设置页配置真实 Key 测试连接、7 天归档与分类、快捷浮窗 AI 动作、AI 存常用内容、每周汇总生成），待确认满意后开启 Phase 2 Windows 端开发。
