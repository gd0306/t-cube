<p align="center">
  <img src="docs/images/app-icon.png" width="96" height="96" alt="T-Cube Logo">
</p>

<h1 align="center">T-Cube</h1>

<p align="center">
  <strong>悬浮在桌面上的通透 3D 玻璃启动器</strong><br>
  将常用 App、文件夹、文件、网页链接与系统控制收纳进轻盈圆润的立方体中。<br>
  滚动旋转、悬停探视、轻点即刻启动。
</p>

<p align="center">
  <a href="https://github.com/gd0306/t-cube/releases/latest"><img src="https://img.shields.io/github/v/release/gd0306/t-cube?color=brightgreen&label=release" alt="最新版本"></a>
  <a href="https://github.com/gd0306/t-cube/actions/workflows/windows.yml"><img src="https://img.shields.io/github/actions/workflow/status/gd0306/t-cube/windows.yml?branch=master&label=Windows%20CI&logo=githubactions&logoColor=white" alt="Windows CI 状态（master）"></a>
  <a href="https://developer.apple.com/macos/"><img src="https://img.shields.io/badge/macOS-15%2B%20%7C%20Swift%206-FF5722.svg?logo=apple&logoColor=white" alt="macOS 15+"></a>
  <a href="https://www.microsoft.com/windows/"><img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4.svg?logo=windows&logoColor=white" alt="Windows 10/11"></a>
  <a href="https://developer.apple.com/augmented-reality/realitykit/"><img src="https://img.shields.io/badge/渲染引擎-RealityKit%20%2F%20Three.js-8A2BE2.svg" alt="RealityKit & Three.js"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E5%8D%8F%E8%AE%AE-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <a href="https://github.com/gd0306/t-cube/stargazers"><img src="https://img.shields.io/github/stars/gd0306/t-cube?style=flat&color=3388ff" alt="Stars"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="https://tcube.gd306.cn/">产品官网</a>
</p>

---

## 下载安装包

正式发布的稳定版本安装包如下：

| 平台 | 版本 | 安装包文件 | 适配架构 | 说明与运行要求 |
| :--- | :--- | :--- | :--- | :--- |
| **macOS** | `0.31.1` | [T-Cube-0.31.1-macos-arm64.dmg](https://github.com/gd0306/t-cube/releases/download/v0.31.1/T-Cube-0.31.1-macos-arm64.dmg) | Apple Silicon (arm64) | 需要 macOS 15+ · 采用本地 ad-hoc 签名 |
| **Windows** | `0.31.1` | [T-Cube-0.31.1-windows-x64-setup.exe](https://github.com/gd0306/t-cube/releases/download/v0.31.1/T-Cube-0.31.1-windows-x64-setup.exe) | Windows x64 | Windows 10 (22H2) / 11 · 自带完整运行时 |

> [!NOTE]
> - `0.31.1` 带来**双端非省电模式 CPU/GPU 性能与能耗优化**：在保持完整 3D 画质、语音模式与全 19 款收藏主题效果不变的前提下，将 macOS 与 Windows 佩戴收藏主题的静置空转帧率优化至 `15fps`（悬停、交互与觉醒动画保持 `30fps`），并在 macOS 上消除每帧重复 `OpacityComponent` 写入、移除静置高优 QoS 令牌、关闭无用声场混响与冗余实时光源，在 Windows 上消除非悬停每帧布局回流与 80ms 全量配置序列化。同时完整保留 `0.31.0` 推出的**双端长按立方体语音模式**与**版本新功能向导**（长按约 `0.42s` 松手自由说话、按 `Enter` 执行、`Esc` 取消、纯本地剪贴板 3 建议预测，以及 macOS 原生 Speech 与 Windows 离线 `sherpa-onnx` 流式识别）。
> - 首次领取的 3 次祈愿机会保存在本机，重装不会重复发放。
> - 从立方体打开「分析日志」或「故障通报」时，请先核对原文，删去密钥等敏感信息，再发送给所选模型。
> - 查看完整发布说明与 SHA-256 校验和：[GitHub Releases](https://github.com/gd0306/t-cube/releases/tag/v0.31.1)。
> - macOS（`0.29.0`–`0.31.0`）与 Windows（`0.30.1`–`0.31.0`）用户可直接通过应用内「设置 → 启动与更新 → 检查更新」一键升级；Windows `0.29.0` / `0.30.0` 用户建议先手动安装一次 `0.31.1` 以切换到零黑框原生直启更新器（请先退出旧版 T-Cube，已有配置与收藏会完整保留）。套用 AI 工作面时，确认后会替换所选面的名称和四个入口。
> - 详见[发布验证记录](docs/verification/2026-12-23-0.31.1-release.md)。
> - 两个平台安装包来自同一源码提交；发布附件提供 `SOURCE_COMMIT.txt` 与 `SHA256SUMS.txt`。
> - Windows 安装包已整合所需环境，无需单独配置 Node.js。
> - 更新版本前请先正常退出当前运行的应用，原快捷入口与外观配置会自动保留。

---

## 效果预览

通透轻盈的玻璃材质，让桌面背景自然透出；鼠标移入即刻唤醒，应用图标沿曲面优雅展示。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cube-hover-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/cube-hover.png">
    <img src="docs/images/cube-hover.png" width="760" alt="透明背景下的 T-Cube，圆润玻璃体周围展示应用图标">
  </picture>
</p>

<table>
  <tr>
    <td align="center">
      <strong>安静的静置状态</strong><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/cube-idle-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/cube-idle.png">
        <img src="docs/images/cube-idle.png" width="370" alt="静置时隐藏图标，保留连续弧面轮廓与轻微内部光丝">
      </picture>
    </td>
    <td align="center">
      <strong>极光流体材质</strong><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/cube-aurora-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/cube-aurora.png">
        <img src="docs/images/cube-aurora.png" width="370" alt="极光流体材质，背景、视角和比例与其他预览一致">
      </picture>
    </td>
  </tr>
</table>

<details>
<summary><strong>查看空闲自转与悬停响应动画</strong></summary>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cube-motion-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/cube-motion.png">
    <img src="docs/images/cube-motion.png" width="760" alt="静置时自动旋转，悬停暂停并显示图标，移出后继续旋转">
  </picture>
</p>
</details>

<details>
<summary><strong>查看五级科幻收藏主题（R → SP）</strong></summary>
<p align="center">
  <strong>macOS（RealityKit + Metal）</strong><br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/collectibles/macos-5-tiers-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/collectibles/macos-5-tiers-light.png">
    <img src="docs/images/collectibles/macos-5-tiers-light.png" width="760" alt="macOS 原生渲染的五级科幻收藏主题：量子冰晶 (R)、聚变熔核 (SR)、雷霆超载 (SSR)、星穹棱镜 (UR) 与视界奇点 (SP)">
  </picture>
</p>
<p align="center">
  <strong>Windows（Three.js WebGL2）</strong><br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/collectibles/windows-5-tiers-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/collectibles/windows-5-tiers-light.png">
    <img src="docs/images/collectibles/windows-5-tiers-light.png" width="760" alt="Windows Electron 渲染的五级科幻收藏主题：量子冰晶 (R)、聚变熔核 (SR)、雷霆超载 (SSR)、星穹棱镜 (UR) 与视界奇点 (SP)">
  </picture>
</p>
<table>
  <tr>
    <td align="center">
      <strong>SP 视界奇点悬停图标态（macOS）</strong><br>
      <img src="docs/images/collectibles/macos-sp-hovered.png" width="370" alt="macOS 视界奇点 (SP) 悬停展开曲面图标态：黑洞奇点球、倾斜吸积盘、四枚浮游光翼与旋涡星尘">
    </td>
    <td align="center">
      <strong>SP 视界奇点悬停图标态（Windows）</strong><br>
      <img src="docs/images/collectibles/windows-sp-hovered.png" width="370" alt="Windows 视界奇点 (SP) 悬停展开曲面图标态：中心压暗突出快捷图标、双层星轨、四枚浮游翼与星尘粒子">
    </td>
  </tr>
</table>
</details>

*以上预览均来自应用的原生渲染并放大展示细节；立方体预览采用透明画布、统一的相机角度与画面尺寸，深色页面自动切换为环境补光版本，让玻璃轮廓清晰可辨。动图使用 APNG 格式保留玻璃的半透明效果。*

---

## 核心功能

### 🧊 3D 拟真质感与物理动效
- **磨砂设置界面**：采用侧栏导航，外观修改立即保存，并可单独恢复本页默认值。macOS 使用原生磨砂背景；Windows 11 22H2+ 使用 Acrylic，旧版 Windows、减少透明度与高对比度模式使用实色回退；Windows 托盘换用蓝青色立方体图标。
- **通透玻璃与史莱姆材质**：圆角曲面与柔和反光。macOS 的 3D 立方体本体使用 RealityKit 物理材质渲染；点击面展开的四图标面板在 macOS 26+ 使用原生 Clear Liquid Glass，早期支持系统回退为磨砂玻璃。也可随时切换为**史莱姆（Slime）**弹性果冻材质，随鼠标轻微形变牵引并弹润回弹，而表面图标始终稳定清晰。
- **平滑自如的空闲漫游**：静置时以优美平缓的轨迹变换姿态；鼠标移入瞬间静止并显现图标，移出平滑恢复。可在 macOS「外观 → 交互与动画 → 空闲时自动旋转」或 Windows「交互与位置 → 空闲时旋转」中关闭；macOS 开启「减少动态效果」时自动暂停。
- **平滑悬停放大**：鼠标进入自动平滑放大（支持在 1.1×～4.0× 自由调节），移出即恢复静置尺寸。
- **丰富的主题与流动光效**：提供 9 款精心调配的预设主题、自定义双色渐变玻璃，并支持 10 秒／20 秒自动主题轮换（轮换过渡时间约 0.4 秒，顺畅无闪烁）。
- **五级科幻收藏主题与 4 层 3D 架构**：按 **R**（`量子冰晶` / Quantum Frost）、**SR**（`聚变熔核` / Fusion Core）、**SSR**（`雷霆超载` / Arc Overdrive）、**UR**（`星穹棱镜` / Astral Prism）到 **SP**（`视界奇点` / Event Horizon）逐级跃迁。macOS（RealityKit + Metal）与 Windows（Three.js WebGL2）均由 4 层真实 3D 结构组装：`outer-halo` 外溢柔光晕底座（SSR/UR/SP）、`inner-core` 悬浮 3D 能量核（SR/SSR/UR/SP）、全 5 档纯光学软玻璃晶壳 `energy-shell`（沿用原版超椭球圆润轮廓，以连续 3D 菲涅尔光晕与柔和曲率高光塑形，无生硬方框棱线），以及外溢轨道光环、4 枚对称浮游翼（SP）与 `22` / `42` / `72` 颗悬浮粒子（SSR/UR/SP），在 `z = 3.45`、`FOV = 32°` 视口下严格约束包络半径 `≤ 0.92`，任意角度均不裁切边缘。悬停展开快捷图标时自动压暗壳体中心以保图标清晰（`雷霆超载`电弧还会微弱趋近指针接触点）；开启「减少动态效果」时跳过 `3.4` 秒觉醒动画直达英雄静态。
- **收藏主题与星穹祈愿**：在「外观」或「外观与主题」中打开「主题图鉴」，可预览 `R` 到 `SP` 五档主题。首次获得 3 次祈愿机会，抽取结果在动画开始前保存。可佩戴已获得的主题、重播觉醒特效或切回经典外观，切换外观不会删除收藏。管理员重置图鉴后有 1 次独立免费首抽，即使余额为 0 也能使用。若首次直接十连，只消耗 9 次。重复同步同一条重置记录不会重复赠送。

### ⚡ 六面多功能快捷启动器
- **24 个快捷槽位**：6 个面，每面容纳 4 个独立入口。空位保持通透留白，点击感应区域与曲面图标精密对齐，所有入口类型均支持悬停名称提示。
- **多样化入口类型**：支持本地应用、文件夹、独立文件、HTTP/HTTPS 网页、13 项 macOS／Windows 系统设置页面、内置快捷动作（剪贴板历史、常用内容库、每周汇总、隐藏立方体），以及 **AI 快捷指令**。可选择中英互译、润色改写、提炼要点、提取待办、分析日志、故障通报、拟写大纲、整理成模板八项内置指令，也可固定自定义指令。入口支持重命名与跨面移动。
- **网页标题与图标**：网页入口在图标下方呈现标题（长标题单行省略）并带单色线框地球标记；网站图标在后台匿名获取，按站点做有界会话缓存，获取不到则回退默认图标。
- **灵活打开模式**：支持直接在立方体表面轻点启动，或先展开 4 图标面板——双平台展开面板均具备面标题、悬停名称提示与多槽位一键批量启动（批量启动会自动跳过隐藏立方体与 AI 快捷指令格位；macOS 额外支持靠边自动翻转）。

<p align="center">
  <img src="docs/images/website-titles-expanded.png" width="220" alt="网页标题前带单色地球标记，长标题使用省略号">
</p>

### 🖥️ 桌面人机工程与硬件级显示控制
- **贴边自动收起**：当立方体靠近屏幕左右外侧边缘（约 32 逻辑像素内），鼠标离开约 0.8 秒后自动收缩为 10×56 的高通透微光玻璃条；鼠标移入即可恢复，不改变已保存的停靠坐标。macOS 使用约 0.36 秒的水滴吸附和约 0.46 秒的柔和弹出，支持中途反向；开启「减少动态效果」时不播放位移动画。[查看原生动效预览](docs/images/mac-edge-dock.gif)。
- **全屏智能避让**：所在屏幕运行全屏应用程序时自动隐藏，并完全暂停 3D 渲染，消除背景能耗。
- **全局召唤与快捷放置**：支持全局快捷键随时召唤或隐藏立方体（macOS `⌥⌘Space`／回退 `⌃⌥Space`，Windows `Ctrl+Alt+Space`／回退 `Alt+Shift+Space`），可选跟随鼠标指针定位；双平台均可一键放置到屏幕四角或正中央，自动避让 Dock、菜单栏与任务栏。
- **显示器独立亮度控制（macOS / Windows）**：macOS 可从菜单栏直接调节 Apple 内建屏与外接 DDC/CI 硬件背光（附 `25% / 60% / 90%` 快捷档位）；Windows 可在显示器面板调节外接 DDC/CI 硬件亮度。无需软件遮罩、管理员权限或屏幕录制权限。
- **显示器输入源切换（macOS / Windows）**：自动检测已连接显示器，双平台均支持按屏幕保存 2–4 组自定义端口别名与实测输入代码而不套用型号预设；校准后可直接从 macOS 菜单栏或 Windows 托盘右键菜单一键切换（单台外接屏的端口直接列在菜单中，多台外接屏按子菜单分组），也可在显示器设置／「显示器亮度与校准…」面板中打开「如何获取输入代码」按步骤校准或清除映射。切换时锁定控件、仅回读确认后高亮；兼容性取决于 DDC/CI 硬件连接（macOS 外接需 Apple Silicon）。[实现与限制](docs/verification/2026-11-07-display-input-discovery.md)。

### 📋 高效生产力：本地剪贴板与常用模板
- **纯内存会话级剪贴板与可选 7 天归档**：默认文字与图片历史仅保存在当前运行内存中，退出应用立即彻底销毁，绝不落盘、不进备份、不联网上传；也可在「设置 → AI 助手 → 隐私与自动化」中按需开启**剪贴板本地 7 天归档**（默认关闭，仅保存非敏感纯文本，最多 7 天 / 500 条 / 4 MiB，绝不随配置备份导出；图片始终仅留存内存）。自动分类只处理开启后新增、未分类且通过敏感检测的本机记录。凑齐 5 条或等待 10 分钟后批量处理。
  - **文本历史**：上限 100 条（单条 64 KiB，总计 2 MiB 限制）。支持搜索、会话置顶、多选、按顺序合并、批量清理首尾空格、压缩连续空行，以及 AI 固定 6 类筛选与手动调整，预览无误后复制或粘贴。
  - **图片历史**：保留最近 10 张图片（单张 8 MiB PNG，总计 32 MiB，最高支持 1600 万像素），提供缩略图、自适应预览与另存为 PNG。
- **剪贴板快捷面板（macOS / Windows）**：鼠标移出立方体后，单独长按 `Ctrl`（默认 1 秒，双端均可调时长）在鼠标附近唤起玻璃历史列表；用 `↑/↓` 选择、`Enter` 复制。macOS 用 `⌘Enter` 粘贴，Windows 用 `Ctrl+Enter` 粘贴。也可置顶、编辑、分类筛选、执行 AI 快捷处理或删除会话记录。其他输入或移入立方体会取消本轮长按，立方体操作始终优先。启动自动记录，支持对称暂停／恢复，不导入启动前的旧剪贴板。macOS 使用原生磨砂，Windows 11 22H2+ 使用亚克力（旧系统或降透明时实色回退）。[预览与验证](docs/verification/2026-11-10-clipboard-quick-panel.md)。
- **逐条文字处理与 AI 快捷指令**：从文字记录右侧菜单预览本地处理结果——空白整理、行去重／排序／合并、大小写转换、JSON 格式化／压缩、URL 编解码、链接提取、Base64 编解码及 Unix 时间戳转换；配置模型后，还可直接调用 **AI 快捷处理**（七项内置文本指令及最多 20 条自定义指令），处理结果可复制或粘贴且绝不改动原记录。[预览与验证](docs/verification/2026-11-13-clipboard-text-tools.md)。
- **长按立方体语音模式与剪贴板意图预测（macOS / Windows）**：无需翻面找入口，在立方体上原地长按左键约 `0.42s` 唤起磨砂／亚克力语音浮层，松手自由说话，收音期间全局接管 `Enter` 立即执行、`Esc` 随时取消（默认关闭停顿自动提交，可在「设置 → AI 助手」按需开启）。唤起浮层时自动在本地实时分析剪贴板文本特征（报错日志、英文段落、待办消息、结构化文本等）并给出 3 个可点击也可照着说的建议胶囊（疑似敏感文本脱敏展示）；采用双层路由——固定口令（展开指定面、打开剪贴板／常用内容／周报／设置、启动已配置入口或 8 项内置 AI 指令）本地毫秒直达，自由口述处理剪贴板（如“把这段改成礼貌的英文邮件”）走 AI 路由器打开立方体 AI 卡片并保留敏感凭证二次确认。macOS 使用系统原生 Apple Speech（支持设备端识别）；Windows 内置 `sherpa-onnx` 离线流式 Zipformer int8 中英双语模型，首次按需从腾讯云 COS 高速下载约 190 MB（附 SHA-256 校验，支持本地目录导入与一键删除），音频不离开本机。
- **立方体 AI 快捷入口与贴边浮层卡片（macOS / Windows）**：可将 8 项内置或最多 20 条自定义 AI 快捷指令直接固定到立方体格位。复制文本后轻点对应格位，即在立方体旁展开磨砂／亚克力结果卡片，读取剪贴板并使用所选模型（单次上限 12,000 字符、敏感内容二次确认）。从立方体启动「分析日志」或「故障通报」时会先显示可编辑原文，重读剪贴板也会等待确认。请移除敏感信息后再点执行。文本类指令支持原地编辑后再**复制**或**粘贴到原输入位置**（焦点不可用时自动保留剪贴板并提示手动粘贴）；「整理成模板」可在同一卡片内编辑标题、分组、`{{变量}}` 开关、正文与独立字段并一键保存到常用内容库。卡片绝不因点击外部误关（仅由 `×`、`Esc`、确认动作或退出关闭），打开期间自动保护立方体不贴边收起。
- **常用内容库、AI 分组与智能入库**：通过菜单栏／托盘或全局快捷键（macOS `⌘⇧Space`，Windows `Ctrl+Shift+Space`）调出。支持分组、收藏及独立内容库 JSON 导入／导出（合并或替换）；模板模式支持 `{{变量}}`、默认值（`{{变量:默认}}`）及内置动态变量（`{{date}}`、`{{time}}`、`{{datetime}}`、`{{clipboard}}`）。支持**AI 整理分组**（预览勾选后应用，绝不静默覆盖已有分组）与**AI 智能填表 / 一键整理存库**（自动提取标题、分组、独立字段与 `{{变量}}` 模板）。双端合并导入会保留同 ID 的本地条目，Windows 在使用模板时读取 `{{clipboard}}`。
- **AI 助手与每周汇总（macOS / Windows）**：在「设置 → AI 助手 → 模型配置」配置 OpenAI、Anthropic Claude、Google Gemini、DeepSeek、通义千问、智谱 GLM、Kimi、OpenRouter、本地 Ollama 或自定义接口（支持 OpenAI 兼容 / Anthropic / Gemini 三协议，强制 HTTPS 或本机 `localhost`）。支持按自然周将非敏感剪贴板与常用内容变更汇总为 Markdown 周报（本机保留最近 52 周，支持导出 `.md`、跨周提醒或自动生成）。新增其他模型时可选「仅保存」或「保存并启用」。手动周报至少需要 1 条有效内容，先核对周期、数量和模型再确认发送，可取消或重试。定时提醒和自动生成至少需要 3 条。
- **跨设备加密剪贴板同步（macOS ↔ Windows）**：默认关闭、按需开启的纯文本端到端加密跨端同步（UTF-8 ≤ 64 KiB）。进入**设置 → 跨设备同步**，点击**生成新密钥**与**复制密钥**（自动跳过剪贴板历史与外发同步），在另一台电脑粘贴同一 16–128 位密钥并点击**保存配置**即可连通。文本与设备名在离开本机前使用 **HKDF-SHA256** 派生密钥并经 **AES-256-GCM** 加密，直接通过内置官方纯内存盲中继（`https://tcube.gd306.cn/api/clipboard-sync`，每房间最多 20 条、TTL 30 分钟）转发，也可在**高级设置**接入自建 [`server/clipboard-sync/`](server/clipboard-sync/README.md) 中继。支持默认自动写入对端剪贴板（`⌘C` 后对端直接 `Ctrl+V` 并在历史显示 `[设备名]` 徽章）或仅写入历史模式（关闭「收到其他设备内容时自动写入本机剪贴板」），内建自写抑制防回环、敏感凭证过滤（自动跳过疑似密钥／Token／JWT／PEM 私钥，仍可手动点击**发送到同步设备**并二次确认）及暂停联动（暂停剪贴板记录时同步暂停自动外发）。
- **焦点感知自动粘贴**：获得系统辅助功能授权后，可一键激活并自动粘贴至唤出前的工作窗口。

<p align="center">
  <img src="docs/images/cross-device-sync-flow.svg" width="760" alt="跨设备加密剪贴板同步流程：Mac ⌘C 经过敏感过滤与本地 AES-256-GCM 加密，穿过纯内存盲中继后在 Windows 直接 Ctrl+V 并展示 [MacBook Pro] 来源标签">
</p>

### ⚙️ 极佳性能与低功耗架构
- **静置低功耗模式**：立方体静置时自动暂停 3D 渲染管线与光效循环（macOS 默认开启），大幅节省能耗。开启后，佩戴或预览的科幻收藏主题在 `3.4` 秒觉醒动画结束进入静置时同样严格冻结在 `0 Hz`（零 Metal / WebGL 帧提交）。
- **纹理按需复用**：未更改的图标纹理跨刷新复用，空白面不分配多余图集显存，Windows 应用选择器对图标缓存进行严格上限保护。macOS 在立方体隐藏或被遮挡时延后主题纹理更新，重新显示时只应用最新主题。收藏主题 3D 实体仅在佩戴或预览时懒创建，连续切换主题复用共享网格与着色管线无泄漏，隐藏或切回经典玻璃／史莱姆时立即释放 GPU 资源；抽卡仪式与主题图鉴弹窗均内嵌在设置窗口中，Windows 端闲置时仍不保留额外渲染进程。
- **模块化设置与滚动备份**：macOS 分为 7 页（「立方体入口」「外观」「桌面与性能」「AI 助手」「跨设备同步」「配置与备份」「启动与更新」），Windows 分为 8 页（拆分「外观与主题」「交互与位置」「性能」并包含「AI 助手」与「跨设备同步」）。大多数设置修改即时保存（「跨设备同步」需点击**保存配置**显式应用），本地配置备份自动滚动保留最近 10 份并支持单条删除。
- **版本新功能向导与双端应用内一键更新（Ed25519 + COS）**：安装或升级到包含新功能的版本后，首次启动会居中弹出分步亮点卡片（支持键盘翻页、跳过与直达设置，看完写入 `release-guide-state.json` 同版本不再重复出现，纯修 Bug 补丁版不弹窗；随时可在「设置 → 启动与更新 → 查看本版新功能」重看）。同时每 6 小时自动检查腾讯云 COS 上的签名更新清单（默认开启，可在「启动与更新」中关闭或随时手动检查），使用客户端内置 Ed25519 公钥验签并流式校验安装包 SHA-256，下载完成后点击「重启并安装」即可自动替换并拉起新版本，保留全部本地配置与收藏。
- **开机自启**：首次安装默认开启。用本分支构建的 Windows 安装包可在完成页分别选择「开机自启 T-Cube」和「立即启动 T-Cube」。macOS 必须先将应用安装到 `/Applications` 才能注册登录项，直接运行 `build/T-Cube.app` 无法开启。可在设置中关闭，关闭选择会在后续启动中保留；尊重系统批准要求和已禁用的登录项。

---

## 快捷操作速查

| 操作手势 | 触发交互与效果 |
| :--- | :--- |
| **鼠标悬停 / 移出** | 显示 / 隐藏表面图标；暂停 / 恢复空闲漫游旋转 |
| **触控板双指滑动** | 水平 / 垂直旋转立方体（松手即停，不强制对齐角度） |
| **鼠标滚轮 / Shift + 滚轮** | 垂直 / 水平旋转 |
| **鼠标左键拖动** | 移动立方体在屏幕上的悬浮位置并即刻保存 |
| **立方体上左键原地长按 0.4 秒** | 唤起语音模式与剪贴板意图预测（松手自由说话，`Enter` 立即执行，`Esc` 随时取消） |
| **鼠标右键拖动** | 自由 3D 旋转视角；松开右键即保留当前角度 |
| **在立方体上方按住 `Ctrl`** | 临时恢复为原始静置尺寸；本轮不会唤起剪贴板历史 |
| **`Ctrl` + 鼠标左键拖动** | 以原始静置尺寸拖动移动（拖拽中途松开 `Ctrl` 也不会突变） |
| **立方体外单独长按 `Ctrl`** | 唤起剪贴板历史（默认 1 秒，可调时长）；点击或用 `↑/↓` + `Enter` 复制 |
| **`⌥⌘Space` / `Ctrl+Alt+Space`** | 全局召唤或隐藏立方体（冲突回退 `⌃⌥Space`／`Alt+Shift+Space`；可选跟随指针定位） |
| **点击展开面板外部 / `Esc`** | 关闭已展开的 4 图标面板 |
| **右键单击 / 状态栏图标** | 打开设置面板 |

---

## 快速配置上手

首次启动应用时会自动打开设置窗口，后续也可通过右键单击立方体或点击状态栏图标进入：

1. **配置快捷入口**：在「立方体入口」中为各个面分配应用、文件夹、文件、网页、系统设置、内置动作或 **AI 快捷指令**。也可在「立方体入口 → AI 工作面」中选择办公面、运维面、写作面或沟通面。确认后会替换所选面的名称和四个入口，套用时不会调用模型。支持从 Finder／资源管理器直接拖入设置槽位（macOS 也可拖到 3D 立方体正面添加；向 Windows 立方体拖入纯文本会打开常用内容草稿）。
2. **个性化外观与科幻收藏主题**：在 macOS「外观」或 Windows「外观与主题」中挑选材质（**玻璃**或**史莱姆**）、色彩主题与主题轮换间隔；顶部的**星穹收藏主题**仅展示已拥有主题，点击**星穹祈愿**即可在弹窗中领取免费首抽并查看剩余机会，点击**主题图鉴**可浏览全部 5 档并对未拥有主题随时点击**预览**／**停止预览**，已拥有主题可直接**佩戴**、**重播桌面觉醒特效**或**卸下收藏主题（恢复经典外观）**。悬停放大倍率位于 macOS「外观 → 交互与动画」或 Windows「交互与位置」。修改后立即生效并保存，「恢复默认外观」只重置经典外观并卸下当前收藏佩戴，不会删除已拥有藏品。
3. **启动行为**：macOS 打开「外观 → 交互与动画」，切换「点击面展开放大」；Windows 打开「交互与位置」，切换「点击展开面」，选择先展开面板或直接打开入口。
4. **桌面停靠与避让**：在 macOS「桌面与性能」或 Windows「交互与位置」中配置贴边收起、全屏隐藏、快捷键与屏幕四角／正中央放置。
5. **显示器输入源**：从 macOS 状态栏或 Windows 托盘菜单的「显示器亮度与校准…」打开输入源控制，按名称与显示的 ID 识别目标屏幕，打开「如何获取输入代码」（双平台均支持 2–4 组自定义端口别名与清除映射）。开启 DDC/CI，用实体菜单依次切换端口并在对应活动主机刷新读取十进制代码，本地保存即可（保存不会切换画面）。保存后即可直接在 macOS 状态栏或 Windows 托盘右键菜单中一键切换；切换后若失去回读，请从活动主机或显示器实体菜单切回。
6. **跨设备加密剪贴板同步（3 步配对上手）**：
   - **第 1 步（设备 A 生成密钥）**：打开**设置 → 跨设备同步**，开启**启用跨设备剪贴板同步**，按需修改**本机设备名称**（1–32 字符），点击**生成新密钥**后再点**复制密钥**（自动跳过剪贴板历史与外发同步），最后点击**保存配置**。
   - **第 2 步（设备 B 粘贴配对）**：在另一台 Mac 或 Windows 上打开**设置 → 跨设备同步**，启用同步并粘贴同一 16–128 位密钥，点击**保存配置**，可按需点击**测试连接**确认连通。
   - **第 3 步（日常收发与细调）**：任意一端复制纯文本（`⌘C` / `Ctrl+C`），另一端可直接 `Ctrl+V` / `⌘V` 粘贴或在剪贴板历史／快捷列表查看 `[设备名]` 来源徽章。关闭「收到其他设备内容时自动写入本机剪贴板」可改为仅同步到历史列表；保持「自动跳过疑似密钥、Token 或私钥等敏感文本」开启可在需要时通过单条历史记录的**发送到同步设备**二次确认发送；展开**高级设置**可填写自建 [`server/clipboard-sync/`](server/clipboard-sync/README.md) 中继地址（支持 `https://` 或本机 `http://127.0.0.1` / `localhost`）并随时点击**恢复默认地址**。

---

## 源码构建指南

### macOS（原生 Swift 6）

- **运行要求**：macOS 15+
- **构建环境**：完整 Xcode、Swift 6 及 macOS 27 SDK。
- **目标架构**：Apple Silicon (arm64)。

```bash
# 克隆仓库源码
git clone --branch master https://github.com/gd0306/t-cube.git
cd t-cube

# 编译原生应用
bash scripts/build-app.sh

# 继续前，先从菜单正常退出正在运行的 T-Cube。
# 备份用户数据并保留上一份已安装应用。
tcube_backup="build/install-backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$tcube_backup"
if [ -d "$HOME/Library/Application Support/T-Cube" ]; then
    ditto "$HOME/Library/Application Support/T-Cube" "$tcube_backup/user-data"
fi
if [ -d /Applications/T-Cube.app ]; then
    mv /Applications/T-Cube.app "$tcube_backup/T-Cube.app"
fi

# 安装并启动，原有用户数据目录保留不动。
ditto build/T-Cube.app /Applications/T-Cube.app
open /Applications/T-Cube.app

# （可选）打包拖拽式 DMG 安装镜像
bash scripts/build-dmg.sh
open build/T-Cube-0.31.1.dmg
```

### Windows（Electron + Three.js）

- **运行要求**：Windows 10 (22H2) 或 Windows 11，x64。
- **构建环境**：Node.js 22.12 或更高版本、Git 与 PowerShell。

```powershell
# 克隆仓库源码
git clone --branch master https://github.com/gd0306/t-cube.git
cd t-cube

# 执行自动化安装脚本（自动构建并安装至 %LOCALAPPDATA%\T-Cube）
powershell -NoProfile -ExecutionPolicy Bypass -File windows/scripts/install.ps1
```

更多关于 Windows 客户端开发调试与 NSIS 安装包打包细节，请查阅 [Windows 开发指南](windows/README.md)。

### 让本地 AI Agent 协助安装

若使用具备终端执行权限的本地 AI Agent，可直接复制以下指令完成部署：

<details>
<summary><strong>macOS Agent 安装提示词</strong></summary>

```text
帮我安装 T-Cube：https://github.com/gd0306/t-cube，使用 master 分支。按 README 构建、安装到 /Applications 并打开。先退出旧版并保留配置；缺少 Xcode/SDK 或需要系统安全授权时告诉我。
```
</details>

<details>
<summary><strong>Windows Agent 安装提示词</strong></summary>

```text
在这台 Windows 上安装 https://github.com/gd0306/t-cube 的 master 分支。按 windows/README.md 准备 Node.js 22 LTS，执行 windows/scripts/install.ps1。先退出旧版、保留配置，创建快捷方式并启动；检查失败时告诉我原因。
```
</details>

---

## 本地数据与隐私

- **macOS 数据路径**：`~/Library/Application Support/T-Cube/configuration.json`
- **Windows 数据路径**：`%APPDATA%\T-Cube\configuration.json` 与 `%APPDATA%\T-Cube\applications`

每块显示器的端口映射单独保存在各主机配置目录的 `display-inputs.json` 中；保存校准不会切换画面。这份与本机硬件身份绑定的映射不包含在现有启动器配置导出中。

科幻收藏状态独立存储在配置目录旁的 `collectibles.json` 中，采用本地密码学随机数（macOS `SystemRandomNumberGenerator`；Windows `crypto.randomInt` / `crypto.getRandomValues`）记录首抽发放、抽卡历史、已拥有档位与当前佩戴主题，且绝不随配置备份导入导出。为防止重复下载安装、覆盖升级、删除数据目录或重置外观反复刷取首抽，系统采用本地双锚点凭证：macOS 将副锚点写入独立 `UserDefaults` 套件（`local.tcube.launcher.collectibles` plist，避免 ad-hoc 签名触发钥匙串密码弹窗），Windows 将副锚点写入 `HKCU\Software\T-Cube\Collectibles`（`StarterGrantIssued`、`StarterGrantId`、`StarterGrantIssuedAt`）。若 `collectibles.json` 损坏或版本号不支持，应用会原样保留该文件并进入只读保护模式（仍允许在「主题图鉴」中点击**预览**体验效果，但禁止抽卡与写入修改，直到用户修复或移走并点击重新读取）。 在启动和同步权益时，客户端会向管理服务发送设备标识码、应用版本及已应用的下发记录 ID。服务端记录平台和同步请求时间。原始硬件标识、抽卡历史和剩余次数不会随权益请求上传。

配置文件保存快捷入口、外观材质偏好、交互调优参数及窗口屏幕坐标。删除启动入口绝不会删除目标原始文件或应用程序。若配置文件损坏，系统会保留损坏文件以便恢复，绝不会静默用默认配置覆盖你的宝贵数据。

核心启动、本地剪贴板与常用内容在本地运行，无遥测、无追踪、无账号体系。AI 助手配置（`ai-settings.json`）、只写不回显的本机 API 凭据（`ai-credentials.json`：macOS 为 `0600` 权限受限文件，Windows 优先使用 DPAPI `safeStorage` 加密，不可用时使用受限文件）、可选的 7 天剪贴板纯文本归档（`clipboard-archive.json`）、每周汇总存档（`weekly-digests.json`），以及跨设备同步配置文件（`clipboard-sync-settings.json`）与本机同步密钥（`clipboard-sync-secret.json`：同样受 macOS `0600` 权限或 Windows DPAPI 保护）均仅存于本机应用数据目录，且绝不随配置备份导出。跨设备同步**默认关闭**，未启用并配置密钥前不发起任何网络连接；开启后纯文本（≤ 64 KiB）与设备名在客户端本地经 **HKDF-SHA256** 派生密钥并用 **AES-256-GCM** 加密（加密密钥 `encKey` 永不离开本机），官方默认盲中继（`https://tcube.gd306.cn/api/clipboard-sync`）仅在内存中暂存不可解密的密文（每房间最多 20 条、30 分钟 TTL、全局 32 MiB / 4,000 房间上限），不写入磁盘或数据库，也不记录消息正文、密文或认证令牌；暂停剪贴板记录会同步暂停自动外发，疑似敏感凭证自动跳过且支持手动确认单条发送；自建部署详见 [server/clipboard-sync/README.md](server/clipboard-sync/README.md)。

**AI 与语音数据流向**。Windows 端语音转文字完全由本机 `sherpa-onnx` 离线模型推理，原始音频不上传；macOS 使用系统原生 Apple Speech（优先设备端识别）；剪贴板意图预测与固定语音口令匹配均在本地执行。测试连接会向配置的接口发出测试请求及必要的鉴权信息。使用 AI 或自由口述处理剪贴板时，所选接口会收到指令和处理所需的内容。启用自动分类或自动周报后，应用也会在后台发起请求。批量分类与周报会跳过检测到的敏感文本，单条操作会要求确认。检测只覆盖部分格式，请勿提交机密信息。

在更换模型供应商、接口协议或服务地址后不再复用旧密钥。免密钥模式不会附带 API Key。带设备来源的剪贴板记录不参与批量分类与周报，仍可手动处理单条记录。

网页入口会在后台匿名访问网站源站及其声明的图标地址，不携带浏览器 Cookie、凭据或入口页面的查询参数，也不使用第三方图标服务。响应大小受限，图标仅做会话内缓存；获取失败保留原默认图标。手动或主动开启版本检查时访问 GitHub。

---

## 开发与验证

本地测试与验证命令：

```bash
# 运行单元测试与核心行为验证
swift test --scratch-path .build/tests --no-parallel

# 编译 Debug 调试包
bash scripts/build-app.sh --debug

# 先生成 DMG，再校验签名、文件结构与安装链接
bash scripts/build-dmg.sh
bash scripts/verify-dmg.sh

# 检查代码格式与空白符
git diff --check
```

重新生成原生高分辨率效果图：

```bash
env TCUBE_RENDER_PREVIEWS=1 TCUBE_README_THEME_PREVIEWS=1 TCUBE_WEBSITE_PREVIEWS=1 swift test --scratch-path .build/tests --no-parallel --filter 'GlassRenderPreviewTests|ReadmeThemePreviewTests|IconEdgeRenderingTests|WebsiteTitlePreviewTests|CollectibleThemeTests'
```

- `Sources/CubeCore`：独立于 UI 框架的跨平台核心逻辑，负责几何计算、配置解析、命中测试、旋转状态、主题引擎及收藏目录与抽卡持久化。
- `Sources/TCube`：macOS 原生宿主应用，包含 RealityKit 3D 渲染（含 4 层 `CollectibleShell` 与 Metal `CollectibleShader`）、浮动窗口、DDC/CI 显示器亮度控制与 SwiftUI 设置面板。
- `windows/src/`：`core/` 存放可复用的 TypeScript 逻辑，`main/` 为 Electron 主进程，`native/` 为 Win32 原生桥接，`renderer/` 包含 Three.js 渲染、立方体与设置界面（`windows/scripts/theme-lab/` 提供 5 档收藏离线实验页与自动化校验）。

开发规范详见 [AGENTS.md](AGENTS.md)，交付要求见[发布检查流程](docs/releasing.md)，各项测试记录与硬件边界详见 [验证记录](docs/verification/)。
