# T-Cube for Windows

T-Cube **0.27.2** targets Windows 10 22H2 / Windows 11, x64. It reduces resident memory by destroying Settings and Content Library / Clipboard History renderer processes on close (while preserving unsaved-draft prompts and clearing the application-picker cache), reclaiming idle transient popups (`expanded`, `edge`, `cube-ai`, `clipboard-quick`, with `Ctrl`-hold prewarming), skipping high-frequency IPC broadcasts to hidden windows, and eliminating empty-face `1024×1024` cube textures and per-pixel `optical()` allocations with `low-power` WebGL. It includes opt-in **Cross-Device Encrypted Clipboard Sync (macOS ↔ Windows)** under Settings → **跨设备同步**, four AI work faces, and local LLM assistance. The client uses Electron and Three.js. See the [release verification record](../docs/verification/2026-12-14-0.27.2-release.md).

The Windows interface currently uses Chinese labels. UI names below reproduce those labels, with English descriptions of their purpose.

Changing the provider, protocol or endpoint requires a new key for authenticated requests. Keyless requests omit the key. The selected endpoint receives the text being processed and required authentication data, including background requests for opt-in classification and weekly digests. Batch classification and digests exclude clipboard entries tagged with a source device. Sensitive-text detection covers only some formats.

Under **AI 助手**, switch between **模型配置**, **隐私与自动化** and **快捷指令**. For another model, choose **仅保存** to keep your current selection or **保存并启用** to switch. The action bar stays visible in small settings windows. Automatic classification only includes new local clips after opt-in. Review the week, item counts and model before sending a manual digest. One eligible item is enough for a manual report. Reminders and automatic generation require at least three.

This release adds four AI work faces and a more compact content library. Use **导入与导出** to manage the library and the archive status button to review retention details. [Screenshots and checks](../docs/verification/2026-12-12-0.27.0-work-faces.md).

Automatic classification waits for active requests to finish. Turning it off or clearing the archive cancels pending batches and discards late responses. A completed batch updates the history and saves the archive once. [Installer and release checks](../docs/verification/2026-12-14-0.27.2-release.md).

## Installer

Download [T-Cube 0.27.2 for Windows x64](https://github.com/gd0306/t-cube/releases/download/v0.27.2/T-Cube-0.27.2-windows-x64-setup.exe) from [Releases](https://github.com/gd0306/t-cube/releases/tag/v0.27.2). It installs per user, includes Electron/native dependencies, creates shortcuts and an uninstall entry, and requires neither Node.js nor administrator privileges. Quit the previous version before updating. Existing `%APPDATA%\T-Cube` configuration is retained. The installer is not Authenticode signed.

> [!NOTE]
> Source builds on this branch also include the five-tier sci-fi collectible themes (`R` → `SP`) and Star-Dome Gacha (`星穹抽卡`); the published Windows installer remains at `0.27.2` until tagged.

## Preview

Resting size on dark and light backgrounds:

<p><img src="../docs/images/windows-idle-dark.png" width="164" alt="Visible glass contour at resting size on a dark background"><img src="../docs/images/windows-idle-light.png" width="164" alt="Visible glass contour at resting size on a light background"></p>

<p><img src="../docs/images/windows-hover.png" width="400" alt="Curved icons on a very transparent glass body"><img src="../docs/images/windows-expanded.png" width="180" alt="Four-icon translucent expansion panel"></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../docs/images/windows-settings-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="../docs/images/windows-settings-light.png">
  <img src="../docs/images/windows-settings-light.png" width="760" alt="Windows appearance settings with six sidebar pages, material selection and Restore Default Appearance">
</picture>

Cube and expansion captures come from the installed source client on Windows CI and are composited over a graphite background for readability. The light/dark settings previews use the production renderer with isolated configuration; they demonstrate layout, not native Acrylic on a Windows desktop. See [settings preview and verification](../docs/verification/2026-11-12-settings-release.md).

<details>
<summary><strong>Preview five-tier sci-fi collectible themes (R → SP) & Theme Lab</strong></summary>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../docs/images/collectibles/windows-5-tiers-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="../docs/images/collectibles/windows-5-tiers-light.png">
    <img src="../docs/images/collectibles/windows-5-tiers-light.png" width="760" alt="Five-tier sci-fi collectible themes captured from the Electron widget: Quantum Frost (R), Fusion Core (SR), Arc Overdrive (SSR), Astral Prism (UR), and Event Horizon (SP)">
  </picture>
</p>

<p>
  <img src="../docs/images/collectibles/windows-sp-hovered.png" width="320" alt="Event Horizon (SP) hovered state showing curved launcher icons over a dimmed shell center, orbital rings, four floating wings, and vortex particles">
</p>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../docs/images/collectibles/windows-theme-lab-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="../docs/images/collectibles/windows-theme-lab-light.png">
    <img src="../docs/images/collectibles/windows-theme-lab-light.png" width="760" alt="Offline 5-tier collectible theme lab showing SP Event Horizon, 0 Hz telemetry, envelope radius check, and tier cards">
  </picture>
</p>

</details>

## Controls

| Input | Result |
| :--- | :--- |
| Hover / leave | Show icons and enlarge / shrink and resume optional idle rotation |
| Wheel or trackpad / Shift + wheel | Rotate both axes without snapping / rotate horizontally |
| Left-button drag | Move the widget and save its position |
| Right-button drag | Rotate freely; release to keep the angle |
| Right-click without dragging | Open settings |
| Hold `Ctrl` over the cube | Temporarily restore resting size; reserve the press for cube controls |
| `Ctrl` + left drag | Move at resting size, including after releasing `Ctrl` mid-drag |
| Hold `Ctrl` alone for 1 second outside the cube | Open clipboard quick list; release, then click a record to copy |
| `Ctrl+Alt+Space` (`Alt+Shift+Space` fallback) | Summon or hide the cube. Settings show the registered shortcut in **交互与位置** and report when both bindings are unavailable |
| Click outside / `Esc` | Dismiss the expanded four-icon panel |
| `Ctrl+Shift+Space` | Open reusable content |

Left-click the monochrome cube in the tray to show or hide T-Cube. In builds from this branch, the right-click menu groups visibility, placement and size first, followed by content and clipboard actions, display controls, then settings and quit.

## Cube entries and websites

Each of six faces holds four shortcuts. Open **立方体入口** in settings. Use **添加… ▾** on an empty slot or **⋯** on an occupied slot. The latter also offers renaming, moving to an available slot on another face, and removing. Both menus provide these entry types:

| Button | Target |
| :--- | :--- |
| **添加应用** | Search installed applications by name and icon |
| **选择文件夹** | Choose a folder |
| **选择文件** | Choose a file, opened with its associated application |
| **添加网站** | Add an HTTP/HTTPS website, opened in the default browser |
| **系统设置** | Choose from 13 built-in Windows settings pages |
| **AI 快捷指令** | Bind eight built-in AI actions or up to 20 custom prompts. Select **AI 工作面** and confirm the new name and four slots for Office, Operations, Writing or Communication. When launched from a cube slot, **分析日志** and **故障通报** let you edit the input before sending. |
| **内置动作** | Open clipboard history, reusable content, or weekly digest, or hide the cube |

Drag applications, folders or files from Explorer onto a settings slot. The 3D cube accepts plain-text drops to open a reusable-content draft; add file targets through settings.

### Installed applications

<img src="../docs/images/windows-app-picker.png" width="760" alt="Searchable Windows installed application picker with names and icons">

The picker reads current-user/shared Start Menu entries, Windows application registration and App Paths; desktop and registered system/Store apps are supported. **刷新列表** reloads registrations after installations or removals. Use **浏览文件…** for an unregistered portable `.exe` or shortcut. Equivalent launch aliases are deduplicated; distinct arguments and working directories are preserved.

System-app launch links are kept in `%APPDATA%\T-Cube\applications` alongside configuration. Back up the whole T-Cube data folder when migrating; updates preserve it. Removing a shortcut never deletes its target.

### Website titles and icons

Website entries show their saved title below the icon on the cube and expanded face. Long titles use single-line ellipsis; hover shows the full name. Clicking the title uses the existing launch/expand preference. Titles include a monochrome outline globe without changing the saved name. Icons are fetched anonymously in the background from the website origin and its declared icon URL, cached for the session and replaced by the existing default artwork on failure. No browser cookies, credentials, saved-page query parameters or third-party favicon service are used; requests, response bytes and raster dimensions are bounded.

## Appearance and desktop controls

Under **外观与主题 → 材质**, choose **玻璃** or **史莱姆**. All nine themes, custom two-color glass and automatic 10/20-second cycling work with either material; colors and optical layers blend over 0.4 seconds. Glass is the default, with tint and contour for visibility on white backgrounds. Slime follows the mouse with lag and elastic rebound while launcher icons remain rigid; Windows animation preferences disable its motion.

Under **交互与位置**, adjust hover multiplier, hover delay, resting size and idle rotation. Use **快速放置** for any screen corner or center; display positions are remembered independently across connection changes. **点击展开面** chooses between a four-icon panel and direct icon launching. Face expansion defaults on, while explicit existing preferences are preserved.

Windows uses its own translucent cube and panel rendering. On macOS, Apple's Clear Liquid Glass is used for the expanded panel. Windows 10 and 11 share the same features and configuration schema; Windows ARM64 is outside the x64 validation scope.

### Five-tier sci-fi collectibles & Star-Dome Gacha

Under **外观与主题 → 星穹收藏主题**, T-Cube adds five 3D sci-fi collectible tiers drawn locally via Node `crypto.randomInt` (**R** `量子冰晶` / Quantum Frost, **SR** `聚变熔核` / Fusion Core, **SSR** `雷霆超载` / Arc Overdrive, **UR** `星穹棱镜` / Astral Prism, **SP** `视界奇点` / Event Horizon). Each tier is built from shared Three.js WebGL2 layers (`outer-halo`, suspended `inner-core`, pure-optical soft-glass Fresnel `energy-shell`, plus overflowing `orbital-rings`, four `floating-wings` on `SP`, and `22` / `42` / `72` `THREE.Points` particles on `SSR`/`UR`/`SP`) within envelope radius `≤ 0.92`—avoiding heavy full-screen post-processing Bloom and keeping transparent edges smooth and rounded. Hovering dims the cube center for icon legibility and directs `Arc Overdrive` arcs toward the pointer contact point.

Each user receives a free starter draw on first launch/upgrade, surfaced via a glowing badge on the **外观与主题** tab and a tray menu shortcut (`星穹抽卡（免费 1 次）`). The settings card shows only owned themes alongside **主题图鉴** (full 5-tier codex with **预览** / **停止预览** on unowned tiers) and **开启星穹抽卡**. Clicking **开启星穹抽卡** opens an embedded modal inside Settings (no extra persistent renderer process) displaying **免费开启首次星穹抽卡** and remaining chances (`剩余机会：N`); triggering a draw deducts the ticket and persists ownership atomically before the `2.6`-second convergence ceremony and syncs the `3.4`-second desktop awakening burst at reveal (skipped when reduced motion is active). Use **佩戴**, **卸下收藏主题（恢复经典外观）**, or **重播桌面觉醒特效** on owned themes. Switching to classic presets, custom colors, theme cycling, or **恢复默认外观** clears only the active collectible equip state without removing owned items. After a collection reset, the first draw is free even with zero tickets. A single draw leaves the balance unchanged, and a first batch of ten costs nine tickets. Syncing the same reset again does not renew the free draw.

### Edge collapse and fullscreen hiding

Under **交互与位置**, **靠边自动收起** and **全屏应用时隐藏** are independent and default off. A cube within 32 logical pixels of an outer left/right usable screen edge becomes a slim handle after the pointer leaves for about 0.8 seconds; hovering the handle restores it. Shared monitor seams and interior positions stay unchanged. Dragging, face expansion and open settings protect it from collapse. Fullscreen hiding uses public window metadata on the cube's display, requires no screen capture permission, and preserves manual tray hiding. Collapsed geometry is never saved.

The collapsed handle follows the OS light/dark appearance: a white frosted capsule by day and dark sky-black glass by night, with a subtle 8.4-second internal shimmer while visible. Windows uses a frosted style rather than desktop backdrop blur. Reduced motion, reduced transparency and forced colors use a static fallback; hidden handles cancel their CSS animation and compositor hints.

Windows may impose a wider transparent native window at some display scales; its drawing and input region are clipped to the same 10 × 56 logical-pixel handle, with the unused container passing input through.

## Clipboard and reusable content

### Session clipboard history

Open history from the tray menu or the content window's **剪贴板历史** tab. Every launch starts recording automatically without importing existing clipboard content. Pause recording for the current session; enabling or resuming starts with the next copy, while existing history stays available (pausing recording also pauses automatic outbound cross-device sync). File drops and supported private/history exclusion markers are skipped, but unmarked sensitive content may still be recorded. Session history itself stays in memory, is cleared on exit, and is excluded from configuration and backups.

Text and image tabs are separate:

- Text retains up to 100 entries, with 64 KiB UTF-8 per entry and 2 MiB total. Search or select records to preview a merge in list order, optionally trimming each line and collapsing repeated blank lines. Copy, paste or explicitly save the preview as ordinary content; originals stay unchanged. Merges are limited to 64 KiB UTF-8.
- Images retain up to 10 entries, with 8 MiB per normalized PNG, 32 MiB total and 16 megapixels per image. PNG/JPEG representations normalize to PNG. Preview, copy, focus-checked paste and delete are supported, without OCR or automatic content conversion. Clearing history releases the stored records.

Paste restores only the captured input target while its process identity and focus still match. Unsupported or unavailable targets leave the text or image copied for manual paste.

<details>
<summary>Image processing and memory bounds</summary>

Only compressed bytes and small thumbnails are retained; selected previews are bounded. A single sandboxed canvas processor performs codecs away from the Electron main thread, keeps at most one active job plus the newest pending recording and preview, and exits after 10 seconds idle or immediately on pause/clear/quit. Native DIB headers are checked before Electron materializes image bytes (16 megapixels, 65 MiB raw bound); native conversion and one active decoder can still hold a temporary uncompressed bitmap. Clear and quit release all history.

</details>

### Quick clipboard panel

Hold `Ctrl` alone outside the cube for the configured duration (**1 second** by default) to open a compact history list beside the pointer. Release `Ctrl`, then click a text or image entry once to copy and dismiss it. **编辑文字** opens a session draft with explicit **保存** / **取消**; deletion is available for both text and images. Editing preserves the entry ID, timestamp and order, does not write the system clipboard, and rejects changes exceeding the text limits without removing other entries. The quick list offers **启用记录** while paused. Select an entry and press `Ctrl+Enter`, then release `Ctrl` to paste to the verified original input. If the target is unavailable, the entry is copied for manual paste.

Start the hold outside the cube. Starting on or entering the cube, an active cube drag, another key, a mouse button or wheel input cancels history for that whole press; release `Ctrl` before trying again. Pointer movement outside the cube does not cancel. Each press opens the list at most once. Cube resizing, `Ctrl`-drag and existing `Ctrl` shortcuts retain priority. Startup with `Ctrl` already down and sleep/resume require a fresh release. Raw Input observes interruptions and pointer context without a global keyboard hook, key logging or an extra permission prompt. If registration is unavailable, open full history from the tray.

The quick window follows system light/dark appearance and uses native Acrylic on Windows 11 22H2+. Windows 10, older Windows 11, reduced-transparency and high-contrast modes use a solid tinted fallback. Drag its title to move it; every fresh invocation returns to the history list without restoring unsaved previews. `Esc`, the close button or clicking another window dismisses the list; an unsaved draft stays available until cancelled or the app exits.

### Per-entry text tools

Open a text record's processing menu to preview plain text, whitespace cleanup, line deduplication/sorting/joining, case conversion, lossless JSON formatting/minification, URL encoding/decoding, URL extraction, Base64, or Unix timestamp conversion. Copy directly, or edit the preview before copying or explicitly saving to that session entry. Processing stays local and previews do not overwrite history. See [preview and verification](../docs/verification/2026-11-13-clipboard-text-tools.md).

### Reusable content and templates

Open **常用内容** from the tray or `Ctrl+Shift+Space`. Store reusable text and structured fields, group/favorite/search them, and copy or paste whole entries or individual fields. Template mode substitutes named placeholders, default values (`{{var:default}}`), and built-in dynamic values (`{{date}}`, `{{time}}`, `{{datetime}}`, `{{clipboard}}`) after previewing the result. Clipboard capture and dropped text open a draft for review. Paste uses the same focus checks described above. Using a template with `{{clipboard}}` reads the clipboard once for that operation, and merging a library skips entries with IDs already present locally.

Portable library files are limited to 8 MiB, 2,000 entries and 64 fields per entry on both platforms.

### Cross-device encrypted clipboard sync

Available under Settings → **跨设备同步** (off by default; initiates zero network connections until enabled with a key):

1. **Generate & Save on Device A**: Enable **启用跨设备剪贴板同步（纯文本 · 端到端加密）**, optionally customize **本机设备名称** (1–32 characters), click **生成新密钥** and **复制密钥** (automatically skipped by clipboard history and outbound sync), then click **保存配置**.
2. **Pair Device B**: On your second Windows PC or Mac, open **跨设备同步**, enable sync, paste the same 16–128 character key, click **保存配置**, and optionally click **测试连接**.
3. **Sync & Safeguards**: Plain text (`UTF-8 ≤ 64 KiB`) and device names are encrypted locally with **AES-256-GCM** using keys derived via **HKDF-SHA256** (`encKey` never leaves the device) before crossing the built-in RAM-only blind relay (`https://tcube.gd306.cn/api/clipboard-sync`; max 20 items/room, 30-minute TTL). Turn off **收到其他设备内容时自动写入本机剪贴板（可直接粘贴）** for history-only receiving with `[DeviceName]` badges without overwriting your active clipboard, keep **自动跳过疑似密钥、Token 或私钥等敏感文本（推荐）** on (or use **发送到同步设备** in history or the quick panel with confirmation), or expand **高级设置** to configure a self-hosted [`server/clipboard-sync/`](../server/clipboard-sync/README.md) URL (`https://` or loopback `http://127.0.0.1` / `localhost`) and **恢复默认地址** anytime.

Sync settings (`%APPDATA%\T-Cube\clipboard-sync-settings.json`) and write-only sync keys (`clipboard-sync-secret.json`, encrypted with Electron `safeStorage` DPAPI) are stored locally only and excluded from configuration backups.

## Settings, backup and startup

Settings use a persistent sidebar with eight pages:

| UI label | Purpose |
| :--- | :--- |
| **立方体入口** | Six faces and their launcher slots |
| **外观与主题** | Material, classic themes, optical effects, cycling, and **星穹收藏主题** (owned themes, **主题图鉴** codex & preview, and **开启星穹抽卡**) |
| **交互与位置** | Hover, size, rotation, face expansion and desktop placement |
| **性能** | Idle power saving |
| **AI 助手** | Local or remote models (DPAPI when available, restricted file otherwise), optional 7-day text archive, weekly digest schedule, and custom AI text actions |
| **跨设备同步** | Opt-in E2EE plain-text clipboard relay, sync key (DPAPI write-only), device name, privacy guards and custom relay URL |
| **配置与备份** | Import, export, restore and launcher repair |
| **启动与更新** | Login startup and release checks |

Changes save immediately on appearance/launcher/interaction pages (while **跨设备同步** applies via **保存配置**). **恢复默认外观** resets only material, colors, optical effects and theme cycling, preserving launchers and interaction settings. Settings follow system light/dark appearance and use native Acrylic on Windows 11 22H2+; older systems, reduced-transparency and high-contrast modes use a solid fallback. The tray icon is a blue/cyan three-face cube with a contrasting outline and multi-resolution ICO artwork.

### Configuration and backup

**配置与备份** offers validated import/export previews, automatic pre-import backups, manual restore and broken-launcher relinking. Configuration remains in `%APPDATA%\T-Cube\configuration.json`; session clipboard history is excluded. Display-input mappings have their own file and are excluded from launcher exports, as described below.

Collectible inventory and gacha state live separately in `%APPDATA%\T-Cube\collectibles.json` and are excluded from configuration backups/imports. To prevent duplicate starter draws across reinstalls, upgrades, or `%APPDATA%\T-Cube` removal, Windows writes a secondary local anchor to `HKCU\Software\T-Cube\Collectibles` (`StarterGrantIssued`, `StarterGrantId`, `StarterGrantIssuedAt`) via `reg.exe` without shell interpolation (retained across uninstalls). Corrupt or unsupported-version `collectibles.json` files stay untouched in read-only protection mode (showing the file path, **在资源管理器中显示**, and **重新读取**, while keeping **主题图鉴** **预览** available).

### Login startup and updates

**启动与更新** shows actual login-item state. Interactive NSIS installers built from this branch have two independent finish-page options, **开机自启 T-Cube** (start at sign-in) and **立即启动 T-Cube** (launch now). Both default to on for a new install. On upgrade, the startup box reflects Windows' current setting. Clearing it is remembered even if you do not launch the app immediately. Windows startup restrictions are respected. Silent installation skips the page and retains the existing first-run policy. The published installer enables login startup by default on first run.

Unsigned installers offer manual checks and opt-in six-hour release reminders, defaulting to off. These anonymously read GitHub metadata, remember notified versions and open the release page for manual installation. No signing credentials or token are required. Authenticated in-app installation requires the publisher's signing setup described in [Windows signing and updates](../docs/windows-signing-updates.md).

## Performance and power saving

Under **性能**, idle power saving is opt-in and **off by default on Windows**: enable it to stop stationary frames until interaction. Disable it to retain 15 Hz idle animation; hover/slime interaction runs at 30 Hz. Hidden surfaces stop rendering, and idle/hidden native input polling slows down. When idle power saving is enabled on an active collectible theme, rendering drops strictly to `0 Hz` (zero frame submissions) as soon as the `3.4`-second awakening finishes; `CollectibleShell` initializes lazily only while equipped or previewing and disposes back to baseline WebGL geometry/texture counts when unequipped, while the gacha modal runs inside Settings so idle memory stays at a single `widget` renderer process.

## Display input switching and brightness

Once calibrated, right-click the tray icon to switch a DDC/CI-capable monitor's inputs directly without opening a window (a single external monitor shows its ports directly in the menu, multiple external monitors appear as submenus, while non-DDC built-in panels without saved mappings stay hidden). Open **显示器亮度与校准…** from the tray context menu to configure 2–4 custom port aliases and decimal codes, clear saved mappings, or adjust external monitor hardware backlight brightness over DDC/CI (VCP `0x10`); left-click still shows or hides the cube. Inside the panel, click a port or use the keyboard arrow keys; controls lock while busy, retain the last confirmed selection during a request, and clear selection when readback is unknown. Hardware is read on startup, display hot-plug/resume, and explicit refresh/switch actions; there is no continuous background display polling, startup source restoration, volume control or network relay.

The input panel automatically enumerates connected displays without model-specific presets; previously saved mappings remain unchanged. Monitors that relied on the automatic preset without a saved mapping need calibration once. Select the intended monitor by name and its `DISPLAY` number. Targets with ambiguous identity, missing physical DDC transport, or unavailable input readback remain visible with switching disabled. Detection refreshes on display changes and panel reopen; a disconnected selection does not silently move to another monitor.

Open **如何获取输入代码？** in the calibration panel for the full procedure. Enable DDC/CI in the monitor’s physical menu if offered, connect and wake your hosts, then physically select the first port. On the host now shown, select that monitor in T-Cube and click **刷新**; expand **设置输入源代码（2–4 路）** and record **当前代码**. Repeat for each remaining port (2–4 ports total, with optional custom labels such as `Type-C`, `HDMI`, `DP`, or host names). Save the distinct decimal values in `0–65535` on each host separately (legacy two-port `{ typeC, hdmi }` files remain fully compatible). Saving only stores the mapping; it sends no switch command. The app reads current input via VCP `0x60` (a feature number, not a port value) and does not discover all supported input values. A non-continuous VCP's reported maximum is not a valid code range.

To verify, ensure the physical menu is available for recovery, activate one mapped port, and click the other once. Check the picture and refresh on the now-active host. Lost readback means unconfirmed, even if the monitor switched. If codes remain unavailable, check DDC/CI and graphics drivers, try a direct connection instead of a dock/KVM/adapter, and refresh; these are diagnostic steps, not compatibility guarantees. Use the physical input menu when VCP `0x60` is unavailable. [Source verification and UI captures](../docs/verification/2026-11-07-display-input-discovery.md).

A monitor may stop responding on an inactive connection after switching. An accepted command followed by lost readback is shown as unconfirmed, with no automatic retry or reversal. Switch back from T-Cube on the currently active computer, or use the monitor's physical input menu. Compatibility depends on the monitor firmware, graphics driver and cable/adapter path; the software cannot guarantee control over inactive inputs.

Mappings live separately at `%APPDATA%\T-Cube\display-inputs.json` and are not included in the existing launcher configuration export. Invalid existing files remain intact and block replacement; back up and repair the file, then fully quit and restart T-Cube before refreshing the panel or saving calibration again. Native display operations execute away from Electron's main process and renderer. Only the input panel's own main frame can invoke its narrow IPC; other windows receive no display-control privilege.

## Source installation

Install Git and Node.js **22.12 or newer**. Open a new PowerShell terminal after installing prerequisites. Run as your normal user:

```powershell
git clone --branch master https://github.com/gd0306/t-cube.git
cd t-cube
powershell -NoProfile -ExecutionPolicy Bypass -File windows/scripts/install.ps1
```

The execution-policy override applies only to that PowerShell process. The script installs locked dependencies, type-checks, tests, builds, and copies a standalone Electron runtime to `%LOCALAPPDATA%\T-Cube`. It creates desktop and Start menu shortcuts. Administrator privileges are unnecessary. Keep internet access available for the first npm/Electron download.

Quit T-Cube from its tray or settings before updating. Pull `master` and rerun the script. Configuration remains in `%APPDATA%\T-Cube\configuration.json`; removing shortcuts never deletes their targets. To remove the app, quit it and delete the installation directory and shortcuts. Keep the configuration unless you explicitly want a reset.

Optional script flags: `-InstallDirectory <path>`, `-NoLaunch`, `-NoShortcut`. `TCUBE_USER_DATA_DIR` isolates development/test configuration. Development on macOS uses `T-Cube-Windows-Preview`, separate from the native Mac app.

## Let a local agent install it

```text
Install T-Cube from https://github.com/gd0306/t-cube (master) on this Windows PC. Read windows/README.md, install Node.js 22 LTS if needed, and run windows/scripts/install.ps1. Quit the old T-Cube first, preserve its configuration, create shortcuts, and launch it. Report any failed checks.
```

中文提示词：

```text
在这台 Windows 上安装 https://github.com/gd0306/t-cube 的 master 分支。按 windows/README.md 准备 Node.js 22 LTS，执行 windows/scripts/install.ps1。先退出旧版、保留配置，创建快捷方式并启动；检查失败时告诉我原因。
```

## Development and verification

Use Node.js **22.12 or newer**. From the repository root, install the locked dependencies (including Electron and Playwright) before running these commands. The first download requires internet access; `npm start` opens the app in a desktop session.

```powershell
cd windows
npm ci
npm test
npm run typecheck
npm run build
npm start
```

### Electron and installed-app smoke checks

After `npm ci` and `npm run build`, run smoke checks in a logged-in **Windows desktop session** for native input coverage. Playwright controls the downloaded Electron runtime; this command does not require a separate Chromium browser installation. The test uses a temporary configuration store and owned clipboard/receiver checks. On macOS it is a preview and skips Windows native input helpers.

```powershell
npm run smoke

# Build the x64 NSIS installer after npm run build
npm run package:win
```

CI exercises source installation on Windows runners and saves screenshots/logs. The **Windows installer** workflow installs the generated NSIS package and runs smoke checks against its actual installed executable before retaining installer/checksum artifacts. See the [original port verification](../docs/verification/2026-10-27-windows-support.md) for the initial checks and hardware limits.

Windows smoke includes `scripts/clipboard-quick-smoke.ts`, using real `SendInput` in its owned receiver and clipboard snapshot: short `Ctrl`, outside hold, hover-size arbitration, whole-press cancellation, release retention, editing, copy/dismiss and self-recording suppression. This is automated desktop input. Raw Input delivery, native Acrylic, accessibility preferences and physical `Ctrl`/drag/shortcut behavior still require Windows desktop verification.

### Isolated clipboard UI checks

Run from `windows/` after `npm ci` and `npm run build`. The renderer checks use Playwright with Chromium. Install it as shown below or set `TCUBE_CHROME_EXECUTABLE` to an installed Chromium browser. On macOS the renderer scripts default to `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. Set that variable to the installed Playwright Chromium executable if Chrome is unavailable. The Electron host check uses Electron directly and requires a desktop session.

```powershell
npx playwright install chromium
npx tsx scripts/clipboard-quick-ui.ts
npx tsx scripts/desktop-clipboard-ui.ts
npx tsx scripts/clipboard-quick-electron.ts
npx tsx scripts/content-library-template-ui.ts

# Build and verify the offline 5-tier collectible Theme Lab + Electron widget (0 Hz, <= 0.92 envelope, 80 switches)
node scripts/theme-lab/build.mjs
node scripts/theme-lab/verify.mjs
node scripts/theme-lab/verify-widget.mjs
```

The quick-list renderer check covers enable, edit/save/cancel, rejected edits, copy, image deletion and failure recovery against an owned in-memory recorder. The history-manager check covers the full history UI. The Electron host check covers real window/IPC lifecycle with an isolated configuration and never reads or writes the system clipboard. The content-library check uses a simulated clipboard to verify that the template preview and final output use the same snapshot. macOS runs are previews and do not validate Win32 behavior.

### Source layout and platform references

- `src/core/`: reusable TypeScript behavior and curved geometry.
- `src/main/`: native windows, persistence and IPC.
- `src/native/`: Win32 input and shell icons.
- `src/renderer/`: widget and settings UI.

The sandboxed preload exposes a narrow typed API; renderers cannot execute shell commands or read arbitrary files. Material/version behavior follows [Electron's window API](https://www.electronjs.org/docs/latest/api/browser-window/#winsetbackgroundmaterialmaterial-windows). Raw Input uses [Microsoft's background-input registration](https://learn.microsoft.com/en-us/windows/win32/inputdev/using-raw-input), without disabling legacy input messages.
