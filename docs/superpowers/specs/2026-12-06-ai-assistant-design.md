# T-Cube 本地大模型（AI 助手）功能设计文档

- 日期：2026-12-06
- 状态：待确认（已完成工程评审与边界补全）
- 适用平台：macOS（Phase 1 先行实现与验收）+ Windows（Phase 2 同步对齐）

---

## 1. 背景与目标（Intent & Why）

T-Cube 已经具备轻量悬浮启动、常用内容库（`SnippetLibrary`）、剪贴板历史（`ClipboardHistory`）以及离线快捷文字处理能力。但在高频办公与开发场景中，用户仍面临三个核心痛点：

1. **内容堆积难整理**：常用内容与剪贴板历史随使用迅速增多，手动建分组、填标题、抽模板成本高。
2. **缺乏周期复盘**：一周里复制过的链接、命令、笔记与常用资料散落在各处，缺少结构化汇总。
3. **文本处理局限于规则**：现有快捷文字处理只能做格式化/编解码，无法顺手完成翻译、提炼要点、润色或提取待办。

本设计引入**用户自带 API Key 的本地大模型配置能力**（密钥仅保存在本机，无第三方中转），将 AI 能力自然嵌入 T-Cube 现有的常用内容、剪贴板历史与快捷浮窗中，提升信息整理、复用与周度复盘效率。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
1. **多供应商与自定义大模型配置**：在设置中支持多家主流大模型供应商预设 + 自定义配置，多配置并存、一键切换、连接测试，API Key 仅保存在本机。
2. **可选的剪贴板 7 天本地归档**：默认保持现有「退出即清空」行为；用户可显式开启「本地 7 天归档」，以支撑跨重启的剪贴板 AI 分类与每周汇总。
3. **AI 智能分类**：对剪贴板历史与常用内容库提供 AI 语义分类与筛选能力。
4. **每周汇总总结（Weekly Digest）**：汇总本周或上周的剪贴板归档与常用内容，生成结构化周报并保存在本地供随时回顾、复制、存为常用内容或导出。
5. **剪贴板一键 AI 存为常用内容**：自动提取标题、匹配或建议分组、按需拆解字段或 `{{变量}}` 模板，经用户确认后入库。
6. **快捷文字处理 AI 一键动作**：在现有快捷文字处理入口接入高频 AI 动作（中英互译、提炼要点、润色改写、提取待办/关键信息）与用户自定义指令，不修改原记录，支持直接复制或一键粘贴。

### 非目标（Non-goals）
- 不做通用多轮聊天机器人窗口。
- 首期不做图片多模态（Vision / OCR）分析，仅处理纯文本内容。
- 不提供 T-Cube 官方托管的模型代理服务或云端账号同步。
- 首期不做「分类顺带生成向量/模糊语义搜索」和「周报一键批量候选中转」（已明确延后）。

### 反目标（Anti-goals）
以下情况即使代码能运行，也视为设计失败：
- API Key 被明文写入 `configuration.json`、通过 Windows IPC 回传给渲染进程，或随 `ConfigurationArchive` 导出/备份泄露。
- 在用户未开启「本地 7 天归档」时将剪贴板历史写入磁盘。
- 在用户未显式触发（且未主动开启自动批量分类开关）时，偷偷将剪贴板文本发送到外部 API。
- AI 分类静默覆写用户已经手动整理好的常用内容分组（必须先展示建议预览，由用户勾选确认后才修改）。
- AI 快捷处理覆写原始剪贴板历史条目，或在网络请求期间阻塞主线程 / 导致悬浮窗卡顿。

---

## 3. 架构路线对比与选型（Approaches）

| 路线 | 方案简述 | 权衡 |
|---|---|---|
| **路线 1（已选定）** | **原生多协议适配器 + 隐私优先「按需为主、可选批量自动」** | 零外部 SDK 依赖，原生 HTTP 支持 OpenAI 兼容 / Anthropic / Gemini 三大协议，覆盖主流厂商与本地 Ollama；独立本地受保护凭据文件隔离导出备份，并避开 macOS ad-hoc 签名更新时系统 Keychain 反复弹窗问题；默认按需触发控隐私与成本，提供可选低频批量自动分类与周报提醒。 |
| 路线 2 | 实时自动管道 + macOS 系统 Keychain 托管 | 每复制一条即实时联网分类，Token 消耗高且误发敏感文本风险大；macOS ad-hoc 签名下每次升级版本会触发 Keychain 重新授权弹窗。 |
| 路线 3 | 仅 OpenAI 兼容协议 + 纯手动单次工具 | 无法直连 Anthropic / Gemini 原生接口，缺乏 7 天归档分类状态沉淀与历次周报回顾能力。 |

**选型结论**：采用 **路线 1**。

---

## 4. 约束与隐私安全边界

1. **双端数据契约一致**：macOS（`CubeCore`）与 Windows（`windows/src/core`）共用一致的 JSON schema、枚举值、敏感过滤规则与 Prompt 结构，保证跨平台行为对齐。
2. **严格向后兼容与备份边界（设计拍板）**：
   - `configuration.json` 保持原样，不混入 AI 配置、密钥或剪贴板归档。
   - `content-library.json` 保持向后兼容，`TextSnippet` 仅新增可选字段 `updatedAt: Date?`（旧文件缺省时解码为 `nil`；跨平台便携导入/导出 `portableData()` 允许缺省且双端兼容）。
   - `ConfigurationArchive`（配置备份导出与恢复）**保持现有 v1 结构不变**（仅包含 `configuration` 与 `contentLibrary`），**不纳入** `ai-settings.json`、`ai-credentials.json`、`clipboard-archive.json` 与 `weekly-digests.json`，避免密钥外泄以及恢复后出现缺少密钥的半成品配置，同时保证新旧版本备份 100% 互通。
3. **API Key 本地安全存储与只写不回显（设计拍板）**：
   - 存放于应用数据目录的独立文件 `ai-credentials.json`（macOS: `~/Library/Application Support/T-Cube/ai-credentials.json`；Windows: `%APPDATA%\T-Cube\ai-credentials.json`）。
   - **macOS**：写入后强制设置文件权限为 `0600`（仅当前用户可读写）；因当前使用 ad-hoc 签名，不使用系统 Keychain 以避免每次重新打包或更新版本弹出授权密码框。
   - **Windows**：通过 Electron `safeStorage.encryptString` 加密后以 Base64 密文落盘（若系统不支持 `safeStorage` 则显式提示并降级为当前用户目录文件）；API Key 仅在主进程内存中解密用于发起请求，**绝不通过 IPC 明文回传给渲染进程**。
   - **双端统一「只写不回显（Write-Only）」交互**：已保存的 Key 在设置页仅展示“已配置 + 末尾 4 位掩码（如 `已保存 · ••••3a9f`）”，绝不展示已保存明文；输入框用于输入新 Key 覆盖（输入草稿时可临时切换显示/隐藏，保存后立即清空输入框并恢复掩码状态），另提供「清除密钥」按钮。
4. **网络安全限制**：
   - 仅允许 `https://` 端点；仅当主机名为 `localhost`、`127.0.0.1` 或 `::1` 时允许 `http://`（用于本地 Ollama / LM Studio 等）。
   - 禁用 HTTP 重定向跟踪与系统 Cookie/凭据缓存（延续 [ReleaseNoticeClient.swift](file:///Users/gd/Git/t-cube/Sources/TCube/ReleaseNoticeClient.swift) 的安全做法）。
   - 不将 API Key、用户剪贴板原文或常用内容正文写入日志或崩溃提示。
5. **敏感内容拦截（覆盖剪贴板与常用内容库，设计拍板）**：
   - 延续现有系统级敏感/临时剪贴板跳过机制（如密码管理器标记）。
   - 新增统一文本敏感检测器 `SensitiveTextFilter`：识别私钥块（`-----BEGIN ... PRIVATE KEY-----`）、常见云/API 密钥前缀（`sk-`、`sk-ant-`、`ghp_`、`github_pat_`、`AKIA`、`AIza` 等）、标准三段式 JWT 等明显凭据形态。
   - **拦截范围**：同时覆盖剪贴板文本与常用内容库（`TextSnippet` 的 `body` 及各 `fields.value`），无论当前模型是云端还是本地端点均统一生效以保持行为可预测：
     - 命中敏感特征的剪贴板记录：**不写入 `clipboard-archive.json`**，不参与批量 AI 分类与每周汇总。
     - 命中敏感特征的常用内容条目：在「AI 整理分组」与「每周汇总」中自动跳过，并在界面与 `WeeklyDigestRecord.skippedSensitiveCount` 中明确提示跳过条数。
     - 若用户在单条记录上主动点击「AI 快捷处理」或「AI 整理并存为常用内容」，检测到疑似敏感内容时弹出二次确认框，经用户明确确认后才允许发送。

---

## 5. 数据模型与本地存储设计

所有新增本地文件位于 T-Cube 应用数据目录（macOS `~/Library/Application Support/T-Cube/`；Windows `%APPDATA%\T-Cube\`）：

### 5.1 AI 设置：`ai-settings.json`
不包含任何 API Key：
- `version`: `Int`（初始 `1`）
- `activeProfileID`: `UUID?`（当前生效模型配置）
- `profiles`: `[AIProviderProfile]`
  - `id`: `UUID`
  - `name`: `String`（如「DeepSeek 主力」「本地 Ollama」）
  - `preset`: `AIProviderPreset`（`openai` / `anthropic` / `gemini` / `deepseek` / `qwen` / `zhipu` / `kimi` / `openrouter` / `ollama` / `custom`）
  - `protocolKind`: `AIProtocolKind`（`openAICompatible` / `anthropic` / `gemini`）
  - `baseURL`: `String`
  - `model`: `String`
  - `requiresAPIKey`: `Bool`（Ollama 默认 `false`，其余默认 `true`）
  - `timeoutSeconds`: `Int`（默认 45，允许 15~180）
- `clipboardArchiveEnabled`: `Bool`（默认 `false`，即「本地 7 天归档」总开关）
- `autoCategorizeEnabled`: `Bool`（默认 `false`，可选的低频批量自动分类开关）
- `weeklyDigestSchedule`: `WeeklyDigestSchedule`
  - `mode`: `manual` | `reminder` | `autoGenerate`（默认 `reminder`）
  - `weekday`: `Int`（1=周日 … 7=周六，默认 `1` 即周日）
  - `hour`: `Int`（0~23，默认 `20`）
  - `lastTriggeredWeekKey`: `String?`（如 `"2026-W49"`，防止同一目标周重复提醒或自动生成）
- `customTextActions`: `[AICustomTextAction]`（最多 10 条）
  - `id`: `UUID`
  - `title`: `String`（如「翻译为日语」「转为项目周报要点」）
  - `instruction`: `String`

### 5.2 API 凭据：`ai-credentials.json`
- 结构：`{ "version": 1, "keys": { "<profileUUID>": "<raw-or-encrypted-key>" } }`
- 删除某个 `AIProviderProfile` 时同步删除对应 key 条目。
- 损坏时沿用 T-Cube 现有原则：拒绝静默覆盖，提示用户修复或重新保存。

### 5.3 剪贴板 7 天本地归档：`clipboard-archive.json`（及与内存会话的同步边界）
- 仅当 `clipboardArchiveEnabled == true` 时读取和写入。
- 容量与生命周期边界：
  - 仅保存非敏感纯文本（不落盘图片），单条上限 64 KiB（沿用 `ClipboardHistory.maximumEntryUTF8Bytes`）。
  - 保留最近 **7 天**（按 `capturedAt` 滑动窗口），总上限 **500 条** / **4 MiB**，超出按最旧未置顶条目淘汰。
  - 启动时与每次新增记录时自动清理超过 7 天的过期记录。
- 条目字段 `ArchivedClipboardEntry`：
  - `id`: `UUID`
  - `text`: `String`
  - `capturedAt`: `Date`
  - `isPinned`: `Bool`
  - `category`: `String?`（如「开发与代码」「链接与资料」「沟通与文档」「待办与灵感」「账号与编号」「其他」）
  - `categorySource`: `ai` | `manual` | `nil`
  - `categorizedAt`: `Date?`
- **与内存 `ClipboardHistory` 的统一边界（设计拍板）**：
  1. **展示与分类范围**：`ClipboardHistoryView` 与 `ClipboardQuickView` 统一展示内存会话中的最近 100 条文字记录（保证快捷浮窗轻快响应）；`ClipboardHistoryEntry` 本身新增内存态 `category: String?` 与 `categorySource: CategorySource?`。因此**即使关闭 7 天归档，用户仍可在本次运行会话内手动执行「AI 分类」与按分类筛选**（退出后随内存清空）。
  2. **开启 7 天归档时的协作**：
     - 启动时将 `clipboard-archive.json` 中最新 100 条（置顶优先，其次按时间倒序）回填至内存 `ClipboardHistory`（包含其 `category` 与 `isPinned`）；第 101～500 条保留在磁盘归档中，供「每周汇总」完整统计使用。
     - 捕获新文本（且未命中 `SensitiveTextFilter`）时，同步写入 `clipboard-archive.json`；命中敏感检测的文本仅留内存会话，不写盘。
     - 置顶切换（`togglePin`）、分类变更（AI 或手动）、单条删除（`delete`）均同步写回 `clipboard-archive.json`。
     - 编辑单条文字（`updateText` / `edit`）时：若新文本未命中敏感检测，同步更新归档文本并清空旧 `category`（等待重新分类）；若编辑后命中敏感检测，则从归档中移除该条目。
     - 在面板点击「清空文字历史」时：确认对话框明确提示会**同时清空本地 7 天归档**，避免用户以为已清空却残留磁盘隐私；关闭设置中的「7 天归档」开关时，弹窗询问是否同时删除已有归档文件。

### 5.4 每周汇总归档：`weekly-digests.json`
- 上限保留 **52 期**（约一年），超出按最早生成时间淘汰。
- 条目字段 `WeeklyDigestRecord`：
  - `id`: `UUID`
  - `weekKey`: `String`（ISO 自然周键，如 `"2026-W49"`）
  - `weekStart`: `Date`（该自然周周一 00:00:00 本地时间）
  - `weekEnd`: `Date`（该自然周周日 23:59:59 本地时间）
  - `generatedAt`: `Date`
  - `profileName`: `String`
  - `model`: `String`
  - `clipboardItemCount`: `Int`
  - `snippetItemCount`: `Int`
  - `skippedSensitiveCount`: `Int`
  - `summaryMarkdown`: `String`

---

## 6. 大模型协议适配与预设清单

核心请求抽象为统一的 `AIChatRequest`（`systemPrompt`, `userPrompt`, `temperature`, `maxTokens`, `expectJSON`）与 `AIChatResponse`（`text`, `model`, `usage`），由 3 套轻量原生 HTTP 适配器实现：

1. **OpenAI 兼容协议（`openAICompatible`）**
   - 端点：`POST {baseURL}/chat/completions`（自动规范化尾部 `/`）
   - 鉴权：`Authorization: Bearer {apiKey}`（`requiresAPIKey == false` 且 Key 为空时省略）
   - 请求体：`{ model, messages: [{role: "system", ...}, {role: "user", ...}], temperature, max_tokens }`（`expectJSON == true` 时通过系统提示强约束纯 JSON 输出，避免部分兼容供应商不支持 `response_format` 导致 400 错误）
   - 解析：`choices[0].message.content`
2. **Anthropic 协议（`anthropic`）**
   - 端点：`POST {baseURL}/messages`
   - 鉴权：`x-api-key: {apiKey}`、`anthropic-version: 2023-06-01`
   - 请求体：`{ model, max_tokens, system, messages: [{role: "user", content}] }`
   - 解析：拼接 `content` 数组中 `type == "text"` 的 `text`
3. **Google Gemini 协议（`gemini`）**
   - 端点：`POST {baseURL}/models/{model}:generateContent`
   - 鉴权：`x-goog-api-key: {apiKey}`（放入 Header 而非 URL Query，避免 Key 出现在 URL 中）
   - 请求体：`{ system_instruction: { parts: [{text}] }, contents: [{ role: "user", parts: [{text}] }], generationConfig: { temperature, maxOutputTokens } }`
   - 解析：拼接 `candidates[0].content.parts[].text`

### 内置供应商预设表

| 预设 | 协议 | 默认 Base URL | 默认推荐模型 | 需要 API Key |
|---|---|---|---|---|
| OpenAI | OpenAI 兼容 | `https://api.openai.com/v1` | `gpt-4o-mini` | 是 |
| Anthropic Claude | Anthropic | `https://api.anthropic.com/v1` | `claude-3-5-haiku-latest` | 是 |
| Google Gemini | Gemini | `https://generativelanguage.googleapis.com/v1beta` | `gemini-2.5-flash` | 是 |
| DeepSeek | OpenAI 兼容 | `https://api.deepseek.com/v1` | `deepseek-chat` | 是 |
| 通义千问 Qwen | OpenAI 兼容 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` | 是 |
| 智谱 GLM | OpenAI 兼容 | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` | 是 |
| Kimi (Moonshot) | OpenAI 兼容 | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` | 是 |
| OpenRouter | OpenAI 兼容 | `https://openrouter.ai/api/v1` | `openai/gpt-4o-mini` | 是 |
| 本地 Ollama | OpenAI 兼容 | `http://localhost:11434/v1` | `qwen2.5:7b` | 否（可选） |
| 自定义配置 | 用户自选三选一 | 空（用户填写） | 空（用户填写） | 是（可切换） |

**连接测试（支持未保存草稿，设计拍板）**：
- 发送极短探测提示（`"Reply with OK"`，`maxTokens: 16`，15s 超时）。
- 若用户修改了表单中的 Base URL / 模型名 / 协议且 API Key 输入框留空（表示沿用该配置已保存的 Key），点击「测试连接」直接使用表单草稿参数 + 本地已存 Key 发起测试；若输入了新 Key 草稿则使用新 Key 草稿测试，无需强制先保存。
- 成功展示延迟（如 `连接成功 · 420 ms`），失败返回清晰中文诊断（401 鉴权失败 / 404 模型或端点无效 / 429 限流 / 超时 / 网络不可达）。

---

## 7. 功能交互与 UI 设计

### 7.1 设置页：新增「AI 助手」页面
- macOS：在 [EditorView.swift](file:///Users/gd/Git/t-cube/Sources/TCube/EditorView.swift) 侧边栏新增 `aiAssistant`（标题「AI 助手」，图标 `sparkles`）。
- Windows：在 [settings.html](file:///Users/gd/Git/t-cube/windows/src/renderer/settings.html) 导航栏同步新增 `ai` 页面。
- 布局结构：
  ```text
  ┌───────────────────┬──────────────────────────────────────────────┐
  │ 模型配置列表        │ 供应商预设 [下拉]   配置名称 [输入框]           │
  │  ● DeepSeek (当前) │ 协议类型 [OpenAI兼容 / Anthropic / Gemini]    │
  │  ○ 本地 Ollama     │ Base URL  [https://api.deepseek.com/v1]      │
  │  ○ 自定义...       │ 模型名称  [deepseek-chat]                     │
  │                   │ API Key   已保存（••••3a9f）  [清除密钥]        │
  │  [+ 添加配置]      │ 新密钥    [输入以更新，留空保持不变] [显/隐草稿] │
  │                   │ [测试连接]  [设为当前模型]  [保存]  [删除]      │
  ├───────────────────┴──────────────────────────────────────────────┤
  │ 隐私与自动化                                                       │
  │  [✓] 剪贴板本地 7 天归档（仅非敏感纯文本，不随备份导出）  [清空归档]  │
  │  [ ] 新剪贴板低频自动批量分类（每 10 分钟或满 5 条合并归类）          │
  │  每周汇总：[仅手动 / 每周提醒(默认) / 自动生成]   时间：[周日 20:00]  │
  ├──────────────────────────────────────────────────────────────────┤
  │ 自定义 AI 快捷文字指令（显示在「快捷处理文字」菜单中）   [+ 新增指令]  │
  │  • 翻译为日语（将文本自然翻译为地道商务日语）          [编辑] [删除]  │
  └──────────────────────────────────────────────────────────────────┘
  ```
- 保存语义：模型配置编辑区通过「保存」提交；下方隐私开关、周报日程与自定义指令实时保存并生效。

### 7.2 AI 智能分类（剪贴板历史 + 常用内容库）

#### 剪贴板默认分类体系
内置 6 个中文分类：`开发与代码`、`链接与资料`、`沟通与文档`、`待办与灵感`、`账号与编号`、`其他`。

#### 剪贴板历史 AI 分类
- **触发方式**：
  1. 手动一键分类：在 `ClipboardHistoryView` 顶部工具栏点击「AI 分类」按钮（针对当前尚未分类的非敏感条目，每批最多 30 条，单条发送前截断至前 600 字符以控制 Token）。无论是否开启 7 天归档均可手动分类。
  2. 可选后台低频批量自动分类：仅当用户同时开启「本地 7 天归档」和「低频自动批量分类」且已配置可用模型时生效；当累计 ≥ 5 条未分类非敏感条目，或距离上次新增已满 10 分钟且存在未分类条目时，合并为 1 次批量请求。
- **筛选与展示**：
  - `ClipboardHistoryView` 和 `ClipboardQuickView` 在搜索框下方增加轻量横向分类胶囊筛选栏（`全部` / `未分类` / 当前已出现的分类名）。
  - 每条已分类文字在时间戳旁展示小巧分类标签，支持在更多菜单中手动更改分类。

#### 常用内容库 AI 分类
- **触发方式**：在 `SnippetLibraryView` 顶部工具栏新增「AI 整理分组」按钮。
- **交互保护（绝不静默覆写）**：
  - 用户点击后可选择范围：「仅整理未分组内容（默认）」或「重新评估全部内容」；自动跳过命中 `SensitiveTextFilter` 的条目并提示跳过数量。
  - 模型参考现有分组名输出建议 `group`，弹出预览确认 Sheet（展示 `标题 | 当前分组 -> 建议分组`），用户可勾选/取消或手动修改分组名，点击「应用所选分组」才一次性写入 `content-library.json`。

### 7.3 每周汇总总结（Weekly Digest）
- **界面入口**：
  1. 在 [ClipboardHistoryView.swift](file:///Users/gd/Git/t-cube/Sources/TCube/ClipboardHistoryView.swift#L7-L14) 的 `ClipboardPanelNavigation` 顶部分段器扩展为 3 项：`常用内容 | 剪贴板历史 | 每周汇总`（Windows 对应面板同步扩展）。
  2. 新增立方体内置功能 `BuiltInActionTarget.weeklyDigest`（标题「每周汇总」），可放在立方体槽位或从菜单栏直接打开。
- **目标周选择与跨周调度规则（设计拍板）**：
  - 左侧历史列表上方提供快速生成按钮：**「生成本周汇总」** 与下拉选项 **「生成上周汇总」**。
  - 定时调度器（App 运行期间每 30 分钟检查一次）：
    - 若设定的 `weekday` 在周五～周日（周五、周六、周日），到达设定时间后针对**当前自然周**触发提醒或自动生成。
    - 若设定的 `weekday` 在周一～周四（例如周一 09:00），到达设定时间后针对刚结束的**上一自然周**触发提醒或自动生成。
    - 若用户设定周日 20:00 但周日未开机，周一～周三再次打开应用且**上一自然周**尚未生成过周报、且归档中仍有该周内容时，自动补发一次「上周汇总待生成」提醒（按 `lastTriggeredWeekKey` 去重，每周最多触发 1 次）。
  - **过期周报保护**：对于 `weekEnd` 距离当前已超过 7 天的历史周报（其剪贴板归档已自然过期清理），详情页的「重新生成」按钮禁用，悬停提示“该周剪贴板归档已过期，无法重新生成”。
- **数据采集与预算控制**：
  - 合并当前内存会话与 `clipboard-archive.json` 中落在目标自然周（周一 00:00 ~ 周日 23:59）内的非敏感文本（按文本去重），以及 `SnippetLibrary` 中 `updatedAt` 落在该周内的非敏感条目。
  - 单条截断至 500 字符，总上下文预算限制在 16,000 字符内（超限时优先保留已分类条目、含链接条目与近期条目，并在顶部注明纳入条数）。
  - 生成结果含 4 个标准板块：`本周概览`、`分类主题汇总`、`关键链接与资料`、`待办与跟进事项`，支持一键复制、存为常用内容、导出 Markdown 文件、删除。

### 7.4 剪贴板「一键 AI 存为常用内容」
- **入口**：
  1. `ClipboardQuickView` 与 `ClipboardHistoryView` 单条文字菜单中在「存为常用内容…」旁增加「AI 整理并存为常用内容…」。
  2. `SnippetEditorSheet` 顶部提供「AI 智能填表」按钮，可对当前正文一键提取标题、分组、字段与模板。
- **结构化输出（JSON）**：
  ```json
  {
    "title": "简短清晰标题（<=24字）",
    "group": "优先匹配已有分组，否则建议一个简短分组名",
    "body": "整理后的正文；适合复用模板时使用 {{变量名}} 占位",
    "fields": [{ "label": "字段名", "value": "字段值" }],
    "isTemplate": false
  }
  ```
- **闭环**：结果预填进 `SnippetEditorSheet`，顶部提示“由 AI 预填，请核对后保存”，由用户确认后再持久化。

### 7.5 快捷文字处理「AI 一键动作」
- **入口**：在 `ClipboardQuickView` 与 `ClipboardHistoryView` 现有的「快捷处理文字」菜单中，原有 17 个离线动作下方增加分隔线与「AI 快捷处理」子区：
  - 内置 4 项：**中英互译**、**提炼要点**、**润色改写**、**提取待办与关键信息**
  - 用户自定义的 AI 快捷指令（最多 10 条）
- **交互**：复用现有 `processingPreview` 界面（原记录绝不改动），支持加载中取消、失败重试、结果二次微调、一键复制或 `⌘↩` 直接粘贴回原输入框。

---

## 8. 异常、降级与边界处理

1. **未配置模型或缺少 API Key**：AI 入口保持可见，点击时给出清晰提示与「前往 AI 设置」快捷按钮。
2. **错误映射**：401/403、404、429、超时、断网、响应超限均映射为明确中文提示，不吞错、不卡界面。
3. **非严格 JSON 容错**：解析结构化输出前自动剥离 Markdown 代码围栏并提取首个完整 JSON 对象/数组。
4. **并发与取消**：关闭浮窗、切换条目或点击取消时立即 cancel 当前网络任务，丢弃过期回调。
5. **文件损坏保护**：`ai-settings.json`、`ai-credentials.json`、`clipboard-archive.json`、`weekly-digests.json` 解析失败时保留原文件现场，不静默覆写。

---

## 9. 分阶段实施与验证计划

### Phase 1：macOS 端实现与本地真机验收
1. **`CubeCore` 纯逻辑层**（完整 Swift Testing 单测覆盖）：
   - `AISettings`、`AIProviderPreset`、`AIProtocolKind`、`AISettingsStore`、`AICredentialsStore`（`0600` 权限保障）。
   - `SensitiveTextFilter`、`ClipboardArchiveStore`、`WeeklyDigestStore`（含跨周调度与上下文预算裁剪）。
   - `AIProtocolCodec`（3 协议请求编码、响应解析、JSON 容错提取、错误映射）、`AIPromptBuilder`。
   - `TextSnippet.updatedAt` 向后兼容解码、`ClipboardHistoryEntry` 分类字段、`BuiltInActionTarget.weeklyDigest`。
2. **`TCube` 原生服务与界面层**：
   - `AIHTTPClient`（ephemeral `URLSession`、HTTPS/localhost 校验、取消与超时）。
   - `AIAssistantModel`（设置、测试连接、剪贴板/常用内容分类、低频批量自动分类、周报生成与定时调度、AI 存常用、AI 快捷文字处理）。
   - `AISettingsView`、`WeeklyDigestView`、`SnippetAICategorizeSheet`，并接入 `EditorView`、`ClipboardHistoryView`、`ClipboardQuickView`、`SnippetLibraryView`、`TCubeApp`。
3. **macOS 验证与本地安装**：
   - `swift build --scratch-path .build/app` 与 `swift test --scratch-path .build/tests --no-parallel` 全部通过（Mock HTTP 全覆盖）。
   - 按仓库规范备份旧 App 与用户配置，构建并安装 Release 版到 `/Applications/T-Cube.app`，交付用户真机验证。

### Phase 2：Windows 端完整对齐实现与验收
- 在用户确认 macOS 端效果满意后启动。
- 在 `windows/src/core/`、`windows/src/main/`、`windows/src/renderer/` 同步实现完全对齐的数据模型、`safeStorage` 凭据存储、原生请求、只写不回显 IPC 与全部 UI，补齐 Vitest 单元测试与构建检查。

### Phase 3：双端统一升版与发布
- 同步更新版本号、中英文 `README.md` / `README-CN.md` / `windows/README.md`，按 [docs/releasing.md](file:///Users/gd/Git/t-cube/docs/releasing.md) 执行双端打包、校验与推送。

---

## 10. 留给实现者决定的细节（Left to the Builder）

- 具体的 Swift / TypeScript 内部文件拆分与 helper 命名。
- 各项 Prompt 的具体中文措辞细节与温度参数微调（分类/结构化提取 0.1~0.2，润色/总结 0.3~0.5）。
- 设置页与弹窗的细节视觉排版（遵循现有 `InterfaceTypography`、`SettingsGlass` 与深浅色适配规范）。
- 周报 Markdown 的原生渲染方式（macOS 可用 SwiftUI 分节渲染 / `AttributedString`，Windows 可用转义后的安全轻量 Markdown 渲染器，禁止原始 HTML 注入）。
