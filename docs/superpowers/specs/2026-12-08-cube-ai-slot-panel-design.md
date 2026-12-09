# macOS 立方体 AI 快捷动作槽位与悬浮结果面板设计

日期：2026-12-08  
当前范围：macOS（Swift 6 / AppKit / SwiftUI），验证通过后再同步对齐 Windows  
关联基础：`v0.24.0` 本地大模型 AI 助手（`AIAssistantModel`、`BuiltInAITextAction`、`AICustomTextAction`、`AISnippetDraft`）

## 1. 背景与目标

`v0.24.0` 已在剪贴板与常用内容窗口内提供 AI 快捷文字处理与智能入库，但日常高频场景（如复制一段 GitHub 反馈后立即翻译、把故障描述改写为群通报、把长段落整理成模板）仍需先唤出剪贴板历史再多步选择。

本次目标：
1. **立方体即 AI 快捷入口**：支持将内置 AI 动作（`中英互译`、`润色改写`、`提炼要点`、`提取待办`、`整理成模板`）以及任意自定义 AI 指令（如「故障通报」「润色邮件」）直接固定到立方体任意槽位，支持自由重命名与自由混排（如组建一个「沟通面」）。
2. **立方体旁轻量悬浮结果卡**：点击立方体上的 AI 槽位后，在立方体旁展开独立的毛玻璃结果卡——默认读取当前系统剪贴板文本自动执行，展示**可编辑结果**，确认后再点击「粘贴回原处」「复制」或「存为常用内容」。
3. **「整理成模板」同卡完成**：点击「整理成模板」在同一张轻量悬浮卡内展示 AI 整理出的标题、分组、`{{变量}}` 模板开关、正文与结构化字段，微调后一键保存入库（保留「在完整库中编辑」进阶入口）。
4. **防误触与安全边界**：AI 生成中或已有结果/编辑内容时不因点击外部自动关闭；保留敏感内容二次确认守卫；普通配置备份不泄露自定义 Prompt 与 API Key；「一键启动整面」自动跳过 AI 动作槽位。

### 非目标
- 本阶段暂不修改 Windows 端（待 macOS 真机手感验证后再同步 Windows）。
- 本阶段不引入流式逐字输出（沿用已跨 OpenAI / Anthropic / Gemini 及深度思考模型验证稳定的整段返回 + 加载/取消态）。
- 不修改现有 `CubeConfiguration` 顶层 schema 版本（复用 `kind: .action` 保持向前兼容；注：包含 `tcube://action/ai/...` 的配置不可降级回 ≤ `v0.24.1` 旧版读取）。

## 2. 方案权衡（Approaches）

| 决策点 | 选定方案 | 备选方案及弃用原因 |
| --- | --- | --- |
| 槽位存储模型 | 复用 `LauncherItem.Kind.action`，新增 `AIActionTarget` URI（`tcube://action/ai/...`），自定义指令仅存 UUID 引用 | 新增 `LauncherItem.Kind.aiAction` 会改动配置枚举；把 Prompt 内联进 `configuration.json` 会随配置备份导出，破坏隐私边界 |
| 「整理成模板」交互 | 与其他 AI 动作共用立方体旁轻量悬浮卡，卡内直接编辑并一键保存入库 | 跳开 900×660 常用内容大窗会打断轻量心流 |
| 失焦关闭策略 | 点击外部不自动销毁结果卡；仅通过关闭按钮、`Esc` 或确认动作（粘贴/复制/保存入库）收起 | 失焦即关容易在等待生成或切窗口对照原文时误丢已生成的译文 |
| 面板宿主窗口 | 新建独立 `CubeAIActionPanel`（`.nonactivatingPanel` + `NSVisualEffectView`） | 塞进 `ClipboardQuickPanel` 会耦合剪贴板列表状态且无法保证紧贴立方体定位 |

## 3. 核心架构与数据模型

### 3.1 `CubeCore`：`AIActionTarget` 与校验（`Sources/CubeCore/ShortcutTargets.swift`、`Core.swift`、`AISettings.swift`）

新增 `AIActionTarget`：

```swift
public enum AIActionTarget: Equatable, Hashable, Sendable {
    case builtIn(BuiltInAITextAction) // tcube://action/ai/translate | summarize | polish | extractActions
    case captureTemplate              // tcube://action/ai/capture-template
    case custom(UUID)                 // tcube://action/ai/custom/<UUID>
}
```

- **URI 规范与严格校验**：
  - `tcube://action/ai/translate` → `.builtIn(.translate)`（槽位默认名「中英互译」，图标 `character.bubble.fill`）
  - `tcube://action/ai/polish` → `.builtIn(.polish)`（槽位默认名「润色改写」，图标 `wand.and.stars`）
  - `tcube://action/ai/summarize` → `.builtIn(.summarize)`（槽位默认名「提炼要点」，图标 `list.bullet.rectangle.portrait.fill`）
  - `tcube://action/ai/extractActions` → `.builtIn(.extractActions)`（槽位默认名「提取待办」，图标 `checklist`）
  - `tcube://action/ai/capture-template` → `.captureTemplate`（槽位默认名「整理成模板」，图标 `doc.badge.plus`）
  - `tcube://action/ai/custom/<UUID>` → `.custom(uuid)`（默认名取自定义指令标题，图标 `sparkles`；解析时大小写不敏感并规范化为大写 UUID）
  - `AIActionTarget.match(_ url: URL)` 使用 `URLComponents(url: resolvingAgainstBaseURL: false)` 严格校验：`scheme == "tcube"`、`host == "action"`、`user == nil`、`password == nil`、`port == nil`、`query == nil`（拒绝空 `?`）、`fragment == nil`（拒绝空 `#`）、无多余尾部 `/` 或额外路径段。
- **配置校验、去重与原子替换**：
  - `LauncherItem.validate()` 当 `kind == .action` 时允许 `BuiltInActionTarget.match(url) != nil || AIActionTarget.match(url) != nil`。
  - `LauncherItem.targetPath`：对于 `.action` 优先通过 `AIActionTarget.match(url)?.url.absoluteString ?? BuiltInActionTarget.match(url)?.url.absoluteString` 规范化，确保大小写不同的自定义 UUID 在 `FaceGroup` 去重校验中视为同一目标。
  - `LauncherItem.isBatchLaunchable`：跳过 `BuiltInActionTarget.hideCube` 及全部 `AIActionTarget`（`AppModel.launchAll(in:)` 与 `ExpandedFaceView.batchLaunchableCount` 共用同一属性）。
  - `LauncherItem.targetDescription`：对 `AIActionTarget` 返回 `"AI 快捷指令"`（`.custom` 返回 `"自定义 AI 指令"`），与 `"T-Cube 内置功能"` 区分。
  - `CubeConfiguration.replaceGroup(_ face: CubeFace, name: String, slots: [LauncherItem?]) throws`：原子构造并验证新的 `FaceGroup(name:slots:)` 后整面替换，避免逐槽调用 `place(..., replacing: true)` 时因目标动作已存在于其他槽位而误抛 `duplicateItem`。
- **自定义指令数量上限**：`AISettings.maxCustomActions` 从 `10` 放宽至 `20`（同步更新 `Tests/CubeCoreTests/AISettingsAndSecurityTests.swift` 使用 `AISettings.maxCustomActions + 1`）。

### 3.2 图标与视觉识别（`Sources/TCube/AppModel.swift`）

`LauncherService.icon(for:)` 为不同 `AIActionTarget` 提供区分度高的 SF Symbol 与语义色，确保「沟通面」4 格在立方体曲面上清晰可辨：
- `.builtIn(.translate)`：`character.bubble.fill`（`.systemBlue`）
- `.builtIn(.polish)`：`wand.and.stars`（`.systemPurple`）
- `.builtIn(.summarize)`：`list.bullet.rectangle.portrait.fill`（`.systemTeal`）
- `.builtIn(.extractActions)`：`checklist`（`.systemOrange`）
- `.captureTemplate`：`doc.badge.plus`（`.systemGreen`）
- `.custom(_)`：`sparkles`（`.systemPink`）

### 3.3 配置体验（`EditorView.swift`、`AISettingsView.swift`、`LauncherTargetPicker.swift`）

提供三条顺手配置路径：
1. **设置 → 立方体入口（`FaceSettingsView`）**：
   - 传入 `aiAssistant: AIAssistantModel` 与页签跳转闭包 `openAISettings: () -> Void`。
   - 每个槽位的「添加…」与「重新选择目标」菜单新增 **`AI 快捷指令` 子菜单**：包含 5 项内置 AI 动作、分隔线、当前全部自定义指令（无则显示置灰提示）、以及「管理自定义指令…」（跳转至 AI 助手页）。
   - 分组名称栏旁增加一个轻量菜单（`…`），提供 **「套用「沟通面」预设」**（调用原子 `replaceGroup`，将当前面命名为「沟通面」并填入 `中英互译`、`润色改写`、`提取待办`、`整理成模板`；若当前面已有入口，先弹窗确认再覆盖）。
2. **设置 → AI 助手 → 自定义指令列表（`AISettingsView`）**：
   - 传入 `appModel: AppModel`（或固定槽位回调），每条自定义指令行新增 **「固定到立方体」** 下拉菜单，列出 6 个面及槽位占用数（如 `沟通面（正面 · 2/4）`），已满 4 格或该面已存在此指令时自动置灰；点击直接放入该面首个空位并给出状态提示。
3. **点击立方体空槽位（`LauncherTargetPicker`）**：
   - `AppModel` 通过 `customAIActionsProvider: () -> [AICustomTextAction]` 向 `LauncherTargetPicker.action(current:customActions:)` 提供当前自定义指令；弹窗使用显式项映射数组（避免 `NSMenuItem.separator()` 导致 `indexOfSelectedItem` 偏移）。

### 3.4 立方体旁悬浮结果卡（新建 `CubeAIActionController.swift` & `CubeAIActionView.swift`）

#### 窗口形态、快捷键与定位
- `CubeAIActionPanel: NSPanel`：`.borderless, .nonactivatingPanel`，`level = .floating`，`canBecomeKey = true`，`canBecomeMain = false`，`isMovable = true`，`hidesOnDeactivate = false`，`collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]`。
- **`.nonactivatingPanel` 编辑快捷键修复（关键）**：因为 T-Cube 为 `.accessory` 应用且结果卡不激活应用主菜单，`CubeAIActionPanel` 显式覆写：
  - `performKeyEquivalent(with:)`：当按下 `⌘C / ⌘V / ⌘X / ⌘A / ⌘Z / ⇧⌘Z` 时直接向 `firstResponder` 转发 `copy:` / `paste:` / `cut:` / `selectAll:` / `undo:` / `redo:`，确保在空剪贴板粘贴原文及编辑译文时快捷键完全可用；
  - `sendEvent(_:)` / `cancelOperation(_:)`：在 `(firstResponder as? NSTextInputClient)?.hasMarkedText() != true`（非中文输入法选词态）时拦截 `Esc` 与 `⌘↩`，分别触发关闭与主确认动作。
- 外观：`NSVisualEffectView`（`.popover`，`cornerRadius = 20`，`hasShadow = true`），支持浅/深色跟随与 `accessibilityReduceTransparency` 实色回退（与 `SettingsGlass` 一致）；顶部栏空白区域使用 `ClipboardQuickDragRegion` 支持拖动，不遮盖右侧按钮。
- 智能定位纯函数 `CubeAIActionLayout.panelFrame(cubeFrame:visibleFrame:panelSize:)`：
  - 锚点取 `hoverController?.restingFrame ?? panel.frame`（避免悬停 4× 放大帧导致偏移），屏幕取 `WindowPlacement.visibleScreen(for: cubeFrame, screens: NSScreen.screens.map(\.visibleFrame))`（支持多显示器）。
  - 默认尺寸 `420 × 440` pt，优先放立方体右侧（`cubeFrame.maxX + 12`），右侧放不下切左侧（`cubeFrame.minX - panelSize.width - 12`），上下对齐立方体中心并钳制在 `visibleFrame` 内。
- 自动隐藏与窗口层级联动：
  - `TCubeApp` 将 `cubeAIAction.isVisible == true` 纳入 `DesktopAutoHideCoordinator.busy`，防止结果卡打开期间立方体贴边收起。
  - 点击卡片内「打开 AI 助手设置」或触发 `aiAssistant.openSettingsRequested` 时先收起 `cubeAIAction`，防止 `.floating` 卡片盖住 `.normal` 层级的设置窗口。

#### 独立粘贴目标捕获与安全回贴（不与 `SnippetLibraryController` 冲突）
- 从 `SnippetLibraryController` 复用共享的辅助功能检测/聚焦输入控件查询与 `PasteEligibility`（抽为独立轻量辅助类型 `ExternalPasteExecutor`），但 **`CubeAIActionController` 持有自己独立的 `(pasteTarget, pasteTargetField, pasteTask)`**，避免卡片未关闭时呼出 `⌘⇧Space` 或长按 `Ctrl` 覆盖或取消对方的粘贴目标。
- 点击「粘贴」（`⌘↩`）时：
  1. 将编辑后的 `resultText` 写入 `NSPasteboard.general` 并调用 `history.markSelfWrite()`；
  2. 校验 `AXIsProcessTrusted()` 与先前捕获的 `pasteTarget` / `pasteTargetField`；
  3. 若满足条件：收起卡片、激活原外部应用，在循环等待窗口成为前台且 `PasteEligibility.allows(...)` + `pasteboard.changeCount` 均通过后发送 `⌘V`；
  4. 若未授权辅助功能或原输入框已不可用/焦点已变化：保留卡片打开并在底部状态条清晰提示（如 `已复制；请在「系统设置 → 隐私与安全性 → 辅助功能」允许 T-Cube 以支持直接粘贴` 或 `原输入位置已变化，内容已复制到剪贴板，可手动 ⌘V 粘贴`），避免静默丢提示。

#### 触发、输入限制与敏感守卫
1. 点击立方体或展开面板上的 AI 槽位（无论新槽位还是重新点击当前槽位）：
   - 关闭已打开的四图标展开面板；
   - 捕获当前外部焦点作为本卡片的粘贴目标；
   - 读取系统当前剪贴板纯文本（`NSPasteboard.general.string(forType: .string)`，不依赖剪贴板历史是否开启）；
   - **长度上限**：超过 `12,000` 字符时截断至前 `12,000` 字符并在原文栏显示清晰提示（`原文较长，已截取前 12,000 字`），防止多 MB 剪贴板文本拖垮模型或编辑器。
2. 状态机分支：
   - **AI 未配置**（`!aiAssistant.isConfigured`）：展示引导页 + 主按钮「打开 AI 助手设置」。
   - **自定义指令不存在**（`.custom(id)` 不在 `customTextActions` 中）：展示提示「该自定义指令已删除或尚未在本机配置」+「打开 AI 助手设置」。
   - **剪贴板无有效纯文本**（空/纯空白/图片/文件）：直接展开原文输入框并聚焦，用户可手打或 `⌘V` 粘贴原文后点「执行 <动作名>（`⌘↩`）」。
   - **敏感文本守卫**：无论是初始剪贴板读取、手动粘贴输入还是修改原文后重新生成，统一先经 `SensitiveTextFilter.isSensitive(sourceText)` 检查；命中时**暂停发送**，卡片顶部弹出琥珀色警示条 + 「仍然运行」/「取消」按钮。
   - **正常触发**：递增单调 `requestGeneration`，取消上一条 `activeTask`，进入 `loading` 状态调用 `aiAssistant.runTextAction` / `runCustomTextAction` / `generateStructuredSnippet`；仅当 `generation == requestGeneration` 且未取消时更新 UI。

#### 卡片内双模式 UI
- **顶部栏**：动作图标 + 槽位名称（如「中英互译」「故障通报」）+ 当前模型名胶囊 + 「重新生成」（基于当前 `sourceText` 重新调用模型）+ 关闭（`×`）按钮。
- **可折叠原文栏**：有原文时默认折叠为单行摘要 + 字数（含截断标记）；展开后可修改原文，提供 **「重读剪贴板」** 与 **「用当前原文重新生成」** 两个清晰按钮。
- **模式 A（文本处理动作）**：
  - 加载态：进度指示 + `"正在执行「<名称>」…"` + 「取消」。
  - 失败态：中文错误信息 + 「重试」 + 「AI 设置」。
  - 就绪态：可编辑多行 `TextEditor`（绑定 `resultText`）；底部操作栏：
    - 左侧：**「存为常用内容」**（收起卡片并调用 `snippetLibrary.capture(resultText)`）
    - 右侧：**「复制」**（写入剪贴板、标记自写并收起卡片）、**「粘贴 ⌘↩」**（主按钮，执行上述安全回贴流程）。
- **模式 B（`.captureTemplate` 整理成模板）**：
  - 就绪态在同张卡片内渲染紧凑可编辑表单：
    - 标题输入框（必填）
    - 分组输入框 + 已有分组快捷选择菜单
    - 「作为模板」开关 + 自动展示识别到的变量徽章（通过 `SnippetTemplate(draftBody).variables` 与 `.hasBuiltInVariables` 计算）
    - 正文可编辑 `TextEditor`
    - 若 AI 抽取了结构化字段（`draftFields`），展示紧凑可编辑/可删除的键值行
  - 底部操作栏：
    - 左侧：**「在完整库中编辑」**（在 `SnippetLibraryModel` 新增 `@Published var pendingDraft: TextSnippet?`，通过 `snippetLibrary.openEditor(with:)` 完整携带标题/分组/模板开关/正文/字段打开完整编辑表，先收起本卡片并尊重 `panel?.attachedSheet != nil` 守卫）
    - 右侧：**「保存入库 ⌘↩」**（过滤全空字段行、校验非空标题/内容/非空值对应字段名，调用 `snippetLibrary.model.save(snippet, stampUpdatedAt: true)` 确保纳入每周汇总；保存成功收起卡片，失败则留在卡片内展示 `library.error`）。

#### 关闭策略
- **点击外部不关闭**（符合确认的选项 1）；显式隐藏/切换立方体也不强制销毁已有编辑中的卡片，避免数据意外丢失。
- 仅通过 `×` 按钮、`Esc`（非输入法选词态）、确认完成动作（复制/粘贴成功/保存入库成功/跳转编辑或设置）或应用退出时收起并清理在途任务。

## 4. 边界与安全约束

1. **焦点与辅助功能安全**：沿用 `PasteEligibility`（校验 `AXIsProcessTrusted()`、前台进程 PID、`AXUIElement` 仍为原输入框、`pasteboard.changeCount` 未被篡改），绝不盲发 `⌘V`。
2. **自定义指令热更新**：点击立方体槽位时实时按 UUID 从 `aiAssistant.settings.customTextActions` 读取最新指令提示词执行。
3. **输入预算与并发隔离**：直读剪贴板限定 `12,000` 字符；快速切换槽位通过 `requestGeneration` 与 `Task.cancel()` 杜绝旧响应串写。
4. **隐私边界**：`configuration.json` 仅保存动作 URI（含自定义指令 UUID）与槽位显示名称，绝不保存 Prompt 内容、API Key 或剪贴板文本。

## 5. 测试与验收计划

- **`CubeCoreTests`**：
  - `AIActionTarget` URI 编解码、大小写 UUID 规范化、非法 URI（未知动作、坏 UUID、query/fragment/尾部斜杠）拒绝。
  - `LauncherItem.validate()` 与 `targetPath` 去重（含大小写 UUID 判重）、`isBatchLaunchable` 排除 `hideCube` 与全部 `AIActionTarget`、`CubeConfiguration.replaceGroup` 原子套用预设（含动作已位于不同槽位时不报重复）。
  - `AISettings.maxCustomActions == 20` 边界测试。
- **`TCubeTests`**：
  - `CubeAIActionLayout.panelFrame` 多屏/左右/上下钳制定位测试。
  - `CubeAIActionController` 状态机测试（使用 stub `AIChatTransport` 与临时 `NSPasteboard` / `SnippetLibraryModel`）：未配置 AI、缺失自定义指令、空剪贴板手填、超长 12,000 字截断、敏感文本拦截（含手动修改原文后）与确认放行、编辑结果后复制/粘贴回退提示、快速切槽位取消旧任务、模式 B 直接保存入库（含 `updatedAt` 写入与字段校验失败拦截）及跳转完整库草稿传递。
  - `AppModel.launchAll(in:)` 跳过 AI 槽位测试。
- **本机 macOS 实装验收**：构建安装至 `/Applications/T-Cube.app`，真机验证「沟通面」一键预设与手动配置、自定义「故障通报」固定成一格、立方体旁卡片定位、`⌘V`/`⌘Z`/`⌘↩`/`Esc` 快捷键、编辑后回贴至外部输入框及「整理成模板」一键入库手感。
