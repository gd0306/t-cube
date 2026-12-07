# Windows 托盘右键直切显示器输入源与多端口对齐设计

日期：2026-12-07  
目标平台：Windows（Electron）  
对齐基准：macOS [DisplayInput.swift](../../../Sources/CubeCore/DisplayInput.swift) / [DisplayInputMenu.swift](../../../Sources/TCube/DisplayInputMenu.swift) / [DisplayInputHelp.swift](../../../Sources/TCube/DisplayInputHelp.swift)

## 1. 背景与目标

当前 Windows 端点击托盘右键菜单只能看到「显示器亮度与输入源…」，每次切换输入源都需要先弹出独立窗口再点击切换，比 macOS 多了一步；同时 Windows 目前写死为 `Type-C` / `HDMI` 两路，而 macOS 已支持 2–4 路自定义端口别名与清除映射。

本次改动目标：
1. **右键直切**：在 Windows 原生托盘右键菜单顶部直接展示外接显示器输入源选项，点击即可执行 DDC/CI 切换，无需打开独立窗口。
2. **端口能力对齐 macOS**：Windows 端全面支持 2–4 路自定义端口名称与十进制输入代码（0–65535），支持清除映射，并保持对旧版 `{ typeC, hdmi }` `display-inputs.json` 的 100% 向后兼容。
3. **不阻塞右键弹出**：通过主进程缓存与后台刷新保证右键菜单瞬间弹出；不破坏现有硬件亮度调节与独立校准窗口功能。

### 非目标
- 不将 Windows 托盘右键菜单替换为自定义 Acrylic 悬浮窗（本次采用方案 A：原生 `Tray` 右键菜单）。
- 不在原生托盘菜单中嵌入硬件亮度滑块（亮度调节与首次代码校准仍保留在「显示器亮度与校准…」窗口中）。
- 不修改 macOS 端现有实现。

## 2. 方案权衡（Approaches）

| 方案 | 形态 | 权衡 | 结论 |
| --- | --- | --- | --- |
| **方案 A（已选）** | 保留原生 `Tray` 右键菜单，将已检测可切换显示器的输入源平铺/分组进菜单项，同步对齐 2–4 路自定义端口 | 原生手感、零弹窗延迟、稳定性高、维护成本低；不支持菜单内嵌滑块或展开中原地刷新 | **采用** |
| 方案 B | 用自定义 Win11 Acrylic `BrowserWindow` 替代原生右键菜单 | 视觉最接近 macOS、可内嵌亮度条与异步刷新；需额外维护任务栏四方向定位、焦点/失焦关闭、高 DPI、键盘导航与无障碍回退 | 暂不采用 |

## 3. 核心设计

### 3.1 数据模型与向后兼容（`windows/src/shared/display-input.ts` & `display-input-store.ts`）

对齐 macOS `DisplayInputPort` 与 `DisplayInputMapping`：

```ts
export interface DisplayInputPort {
    label: string; // trim 后 1–24 个 Unicode 字符（与 macOS count <= 24 对齐）
    code: number;  // 0–65535 整数
}

export interface DisplayInputMapping {
    typeC: number;
    hdmi: number;
    ports?: DisplayInputPort[];
}
```

校验与归一化规则：
- **旧版兼容读取**：`{ typeC: 15, hdmi: 17 }`（无 `ports`）继续合法，通过 `resolveMappingPorts(mapping)` 归一化为 `[{ label: 'Type-C', code: 15 }, { label: 'HDMI', code: 17 }]`。
- **新版多端口校验**：
  - 允许 `ports` 为长度 2–4 的数组；每项 `code` 为 `0..65535` 的唯一整数，`label` 去除首尾空白后长度 1–24 字符且不含控制字符。
  - 不允许未知多余字段；若同时存在 `typeC`/`hdmi` 与 `ports`，要求 `typeC === ports[0].code` 且 `hdmi === ports[1].code`。
  - 提供 `normalizeMapping(input)`：校验并生成标准持久化对象（始终写入 `typeC = ports[0].code`、`hdmi = ports[1].code`；仅当非默认 2 路 `Type-C`/`HDMI` 时才写入 `ports` 字段，与 macOS 编码格式完全一致，确保降级兼容）。
- **清除映射**：`DisplayInputStore` 新增 `remove(identity, cancelled)`，安全校验 `identity` 后从 `display-inputs.json` 中删除该条目并原子写回（若条目不存在则静默成功）。损坏文件阻断策略（`blocked`）保持不变，不静默覆盖损坏配置。

### 3.2 Native Worker 与安全切换（`windows/src/native/display-input.ts`）

扩展 `InputJob` 的 `switch` 分支：
```ts
| { kind: 'switch'; identity: string; mapping?: DisplayInputMapping; target?: 'typeC' | 'hdmi'; targetCode?: number }
```

保持现有全部安全不变量：
1. `validMapping(job.mapping)` 必须通过；取出 `ports = resolveMappingPorts(job.mapping)`。
2. 解析目标代码：若提供 `targetCode`，要求其是 `ports` 中已保存的某个 `code`；否则兼容旧字段 `target === 'typeC' | 'hdmi'` 取 `mapping[target]`。绝不允许写入未保存在 `display-inputs.json` 中的任意 VCP 值。
3. 写前读取当前源 `before = driver.read(handle)`，仍要求 `before.current` 命中 `ports` 中的某个已校准代码（否则拒绝切换，防止未校准误切）。
4. 若 `before.current === targetCode`，直接返回 `{ status: 'no-op', reading: before }`。
5. 写入前后取消检查、`writeMarker` 语义、写后延迟回读（`confirmed` / `not-applied` / `sent-unconfirmed`）完全不变。

### 3.3 主进程服务、快照缓存与并发边界（`windows/src/main/display-input-service.ts`）

将 `DisplayInputService` 升级为托盘菜单与独立窗口共享的单一事实源：

1. **快照状态（`DisplayInputSnapshot`）**：
   ```ts
   export interface DisplayInputSnapshot {
       status: 'idle' | 'loading' | 'ready' | 'error';
       displays: InputDisplay[];
       mappings: Record<string, DisplayInputMapping>;
       switching: { identity: string; targetCode: number; targetLabel: string } | null;
       lastError: string | null;
   }
   ```
   - 提供 `getSnapshot()` 与 `subscribe(listener): () => void`。
   - 任何 `list()`、`save()`、`remove()`、`switch()`、`switchCode()` 的状态变化都会更新内存快照并通知订阅者（即 `DesktopApplication.updateTray()`）。
2. **后台刷新与取消隔离（关键约束）**：
   - 现有 `DisplayInputPanel` 关闭窗口时会调用 `service.cancel()`。需要改为**仅取消当前面板发起的未完成刷新或让 `cancel()` 仅在热插拔 / 应用退出时取消全部任务**——具体做法：
     - 热插拔（`display-added` / `display-removed` / `display-metrics-changed`）与应用退出（`before-quit`）调用 `service.cancel()` 终止在途 DDC/CI 操作，并在热插拔后防抖 400ms 触发一次 `refreshSnapshot()`。
     - 关闭独立校准窗口不再无条件 `cancel()` 正在由托盘触发的切换操作（避免切到一半被顺手关窗中断）。
   - 启动完成创建 `Tray` 后，异步触发一次 `refreshSnapshot()` 预热托盘缓存，不阻塞应用启动。
3. **防重复提交与切换后更新**：
   - 沿用 `this.busy` 互斥锁，切换进行中时拒绝并发切换。
   - 切换返回 `confirmed` / `no-op` / `not-applied` 时，直接用返回的 `reading` 更新快照中对应显示器的 `reading`；返回 `sent-unconfirmed` 或抛错时将该显示器的 `reading` 置为 `null`（不伪造已切成功状态）。
   - `save()` / `remove()` 成功后，同步更新快照中的 `mappings` 并通知所有订阅者与已打开的校准窗口。

### 3.4 Windows 托盘右键菜单编排（新建 `windows/src/main/display-input-tray.ts` + `desktop.ts`）

抽离纯函数 `buildDisplayInputTrayItems(snapshot, actions): MenuItemConstructorOptions[]` 以便完整单元测试（不依赖 Electron UI）。

#### 显示器过滤规则
仅纳入**可操作或已配置**的显示器：
- 保留：`!display.unavailable` 或 `Boolean(snapshot.mappings[display.identity])`。
- 过滤掉：无 DDC/CI 通道（如笔记本内置屏 `unavailable === 'transport' | 'ddc'`）且从未配置过映射的屏幕，避免干扰笔记本用户或把单外接屏误判为多屏。

#### 菜单排版规则（插入在托盘右键菜单最顶部，紧接分隔线）
- **0 台符合条件**：不插入输入源区块（菜单顶部直接是「隐藏立方体」；底部保留「显示器亮度与校准…」入口）。
- **1 台符合条件**：直接平铺在托盘菜单顶部，做到「右键 → 点端口」两步直达：
  - 若已校准（存在 `mapping`）：
    - 禁用标题项：`显示器输入源 · <显示器名称>`（切换中显示 `正在切换 · <目标端口名>…`）
    - 端口项（2–4 项）：当当前 `reading` 命中已校准端口之一时使用 `type: 'radio'` 与 `checked: reading.current === port.code`；若当前未匹配或无法读取则使用 `type: 'normal'`（避免 Electron/Win32 自动勾选 radio 组第一项）。所有来自分辨率/显示器名称与用户端口别名的菜单文案统一将 `&` 转义为 `&&`，避免 Windows 将其解析为快捷键下划线。
      - `enabled`: 非切换中 && `!display.unavailable` && 当前 `reading` 命中已校准端口之一；
      - 点击非当前项直接触发 `switchCode(identity, port.code)`；点击当前项无操作。
    - 若当前读不到或未匹配已校准代码，附带一行禁用提示项（如 `当前输入源未匹配或无法读取`）。
    - 操作项：`刷新输入源状态`（非加载/切换中可点，触发后台 `refreshSnapshot()`）。
  - 若未校准（无 `mapping`）：
    - 单行可点击项：`显示器输入源 · <显示器名称>（点击校准…）`，点击直接打开「显示器亮度与校准…」窗口。
- **2 台及以上符合条件**：
  - 禁用标题项：`显示器输入源`
  - 每台显示器一个子菜单：`label: <显示器名称>（当前：<端口名> / 未校准 / 无法读取）`，子菜单内展开该台显示器的 2–4 个端口选项、`刷新输入源状态` 与 `校准与亮度…`。
- 原有菜单项「显示器亮度与输入源…」更名为 **「显示器亮度与校准…」**（保留完整硬件亮度调节与 2–4 路端口校准入口）。

#### 托盘直切反馈（无弹窗干扰）
- 切换中：托盘菜单即时反映「正在切换…」，防止连点。
- `confirmed` / `no-op`：更新勾选状态，不打扰用户（Windows 切走输入源后画面本身已切走，弹气泡反而滞留在后台）。
- `not-applied` / `sent-unconfirmed` / 异常失败：调用 `tray.displayBalloon({ iconType: 'warning', title: 'T-Cube · 显示器输入源', content: ... })`（仅 Win32 生效）给出简明中文结果提示，并恢复菜单状态。

### 3.5 IPC 与独立校准窗口对齐（`display-input-ipc.ts` / `preload/display-input.ts` / `renderer/display-input.*`）

1. **IPC 契约**：
   - `display-input:save`：接受 `{ identity, mapping }`，`mapping` 通过新版 `validMapping` 校验（2–4 路）。
   - `display-input:remove`（新增）：接受 `{ identity }`，移除该显示器映射。
   - `display-input:switch`：同时支持 `{ identity, targetCode: number }`（新）与 `{ identity, target: 'typeC' | 'hdmi' }`（旧兼容）。
2. **独立窗口 UI（`display-input.html` / `.css` / `.ts`）**：
   - **动态胶囊分段切换器**：根据 `resolveMappingPorts(mapping)` 动态生成 2–4 个 `<label>`（未校准时默认显示禁用的 `Type-C` / `HDMI` 占位），通过 CSS 自定义属性 `--port-count` 与 `--selected-index` 控制滑块宽度和位移（兼容 `prefers-reduced-motion` 和 `forced-colors`）。
   - **4 路端口配置表单**（对齐 macOS `DisplayInputSetupView`）：
     - 4 行输入（每行：端口名称输入框 + 十进制代码输入框），默认占位：`Type-C` / `HDMI` / `DP / HDMI 2` / `主机 4`。
     - 前两路必填，第 3、4 路名称和代码均留空时忽略；若只填了一半或代码重复/超界则给出明确中文校验提示。
     - 底部操作按钮：`保存代码` + `清除映射`（有已保存映射时启用）。
   - 更新帮助文案：说明支持 2–4 路自定义端口名称，以及保存后可直接在托盘右键菜单中一键切换。

## 4. 风险与边界处理

1. **热插拔/休眠唤醒**：监听 `screen` 的 `display-added` / `display-removed` / `display-metrics-changed` 与 `powerMonitor.on('resume')`，防抖后自动刷新托盘快照，避免菜单残留已断开显示器。
2. **右键菜单打开时机**：Electron/Win32 的 `tray.setContextMenu(...)` 会在下次右键时立即展示最新模板，不会阻塞右键响应；用户主动点「刷新输入源状态」后后台更新并在完成时刷新模板（可给出轻微托盘 tooltip 更新或下次右键即时生效）。
3. **单台电脑同名显示器**：沿用 Windows `normalizeIdentity`（完整 `\\?\display#...` 设备接口路径），若 `unavailable === 'identity'` 仍严格拒绝保存/切换。
4. **损坏的 `display-inputs.json`**：沿用 `DisplayInputStore` 的 `blocked` 机制，绝不覆盖用户文件；托盘顶部展示一条可点击提示「显示器输入源配置无法读取（点击查看…）」。

## 5. 验证策略

- **自动化单测（`npm --prefix windows run test`）**：
  - `shared/display-input.ts`：旧 2 路与新 2–4 路端口校验、归一化、重复码/空名称/超 24 字/多余键拒绝。
  - `main/display-input-store.ts`：旧文件读取兼容、多端口原子写回、默认 2 路精简编码、`remove` 与损坏文件保护。
  - `native/display-input.ts`：按 `targetCode` 切换 3/4 路端口、未校准代码拒绝、未保存 `targetCode` 拒绝、`no-op` / `confirmed` / `not-applied` / `sent-unconfirmed`。
  - `main/display-input-ipc.ts`：`switch` 新旧载荷校验、`save` 多端口校验、`remove` 授权与参数校验。
  - `main/display-input-service.ts`：快照缓存、并发切换互斥、保存/删除/切换后订阅通知、关闭窗口不打断托盘切换。
  - `main/display-input-tray.ts`：0 台 / 内置屏过滤 / 1 台已校准平铺 / 1 台未校准 / 2+ 台子菜单 / 切换中禁用态 / 损坏配置提示。
- **类型检查与构建**：`npm --prefix windows run typecheck` & `npm --prefix windows run build`。
- **真机 / Windows CI 验证**：Windows CI 打包与安装后桌面烟雾测试；涉及真实外接 DDC/CI 硬件的切源与气泡提示需在 Windows 真机外接显示器上手工验收。
