# 收藏主题省电与交互验证

## macOS

在 Apple M1、macOS 27.3 上用临时配置运行 Swift Testing。测试窗口使用实际的 RealityKit、Metal 和 SwiftUI 视图，固定窗口可见性，开启空闲省电和自动旋转，佩戴 SP「视界奇点」。用进程 CPU 时间除以采样时长，100% 表示一个逻辑核心。短时数据用于定位重复工作，不代表整机能耗。

| 场景 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 经典主题轮换后 2 秒，依次触发 3 次 | 5.00%–5.19% | 每次均低于 0.01% |
| 展开带动态背景的入口面板 3 秒 | 99.88% | 12.99% |
| 关闭入口面板 1 秒后再采样 4 秒 | 100.52% | 0.03% |

轮换与面板分别做了前后对照。面板修复前的采样已包含轮换优化。仅观察 Metal 提交次数会漏掉这两处开销。

- 经典配色仍按时轮换。收藏主题显示期间不更新不可见的玻璃纹理，卸下或 Metal 失败时取最新配色。按实际 10 秒间隔连续观测 22 秒，跨过至少两次轮换，渲染视图保持分离，新增 Metal 提交为 0。
- 关闭面板后采样主线程，仍能看到 Core Animation 提交、NSHostingView 布局和 TimelineView 更新。单独清空隐藏面板内容后开销消失。现在复用窗口，关闭时释放内容。动态背景按原有 30 Hz 上限读取时间，光晕、渐变与运动公式保持不变。相隔 0.6 秒采集的两张面板图像不同。
- 从静态快照唤醒时保留前两帧预热，随后显示实时动画。复测悬停 4 秒提交 97 帧，移出后恢复静置。关闭省电后连续播放，重新开启后自动停帧。

## Windows

在 Mac 的 Electron 上运行从 x64 NSIS 安装包解出的程序资源，使用临时配置和模拟的桌面鼠标位置。解包内容与构建目录逐文件一致。尚未在 Windows 真机运行安装器、原生鼠标采样和显卡驱动。

- 宿主微基准构造 100 条收藏记录，连续执行 3000 次轮询，每次包含轮询前后两次桌面状态读取。预热后耗时从约 555–558 ms 降至约 12–14 ms。此数值只覆盖 JavaScript 状态处理。
- 逐一佩戴 16 个主题，检查材质、觉醒完成和持续动画。省电静置时，经典主题切换两次，渲染帧计数始终为 1884。悬停后恢复 30 Hz 调度，模拟 WebGL 上下文丢失后能恢复当前主题。
- 另一次测试让「视界奇点」省电静置 65 秒，帧计数保持 101。依次在省电开启、关闭、再次开启时验证右键旋转、左键移动并保存位置、点击展开及移出缩回。

## 回归命令

在已登录的 Mac 桌面运行。窗口测试需要可用的图形会话，WebGL 测试需要 Chrome、Edge 或 Playwright Chromium。

```bash
swift test --scratch-path .build/tests --no-parallel \
  --filter 'CollectibleThemeTests|ThemePresentationLifecycleTests|FrozenFrameMemoryTests|FaceExpansionTests'
cd windows
npm run typecheck && npm run build && npm test
TCUBE_MANAGE_BASE_URL=http://127.0.0.1:1 node scripts/theme-lab/verify-widget.mjs
```

自动化回归检查状态变化、资源释放和交互。表中的 CPU 数字来自独立采样，未设为测试阈值。
