<p align="center">
  <img src="docs/images/app-icon.png" width="96" height="96" alt="T-Cube Logo">
</p>

<h1 align="center">T-Cube</h1>

<p align="center">
  <strong>A transparent 3D glass launcher that floats on your desktop.</strong><br>
  Keep your favorite apps, folders, files, websites, and system controls in one softly rounded shape.<br>
  Scroll to turn, hover to reveal, and click to launch.
</p>

<p align="center">
  <a href="https://github.com/gd0306/t-cube/releases/latest"><img src="https://img.shields.io/github/v/release/gd0306/t-cube?color=brightgreen&label=release" alt="Latest Release"></a>
  <a href="https://github.com/gd0306/t-cube/actions/workflows/windows.yml"><img src="https://img.shields.io/github/actions/workflow/status/gd0306/t-cube/windows.yml?branch=master&label=Windows%20CI&logo=githubactions&logoColor=white" alt="Windows CI status (master)"></a>
  <a href="https://developer.apple.com/macos/"><img src="https://img.shields.io/badge/macOS-15%2B%20%7C%20Swift%206-FF5722.svg?logo=apple&logoColor=white" alt="macOS 15+"></a>
  <a href="https://www.microsoft.com/windows/"><img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4.svg?logo=windows&logoColor=white" alt="Windows 10/11"></a>
  <a href="https://developer.apple.com/augmented-reality/realitykit/"><img src="https://img.shields.io/badge/Rendering-RealityKit%20%2F%20Three.js-8A2BE2.svg" alt="RealityKit & Three.js"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <a href="https://github.com/gd0306/t-cube/stargazers"><img src="https://img.shields.io/github/stars/gd0306/t-cube?style=flat&color=3388ff" alt="Stars"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README-CN.md">简体中文</a> · <a href="https://tcube.gd306.cn/">Website</a>
</p>

---

## Download Installers

Published releases provide ready-to-run installation packages:

| Platform | Version | Installer Package | Target Architecture | Requirements & Notes |
| :--- | :--- | :--- | :--- | :--- |
| **macOS** | `0.31.1` | [T-Cube-0.31.1-macos-arm64.dmg](https://github.com/gd0306/t-cube/releases/download/v0.31.1/T-Cube-0.31.1-macos-arm64.dmg) | Apple Silicon (arm64) | macOS 15+ · Ad-hoc signed |
| **Windows** | `0.31.1` | [T-Cube-0.31.1-windows-x64-setup.exe](https://github.com/gd0306/t-cube/releases/download/v0.31.1/T-Cube-0.31.1-windows-x64-setup.exe) | Windows x64 | Windows 10 (22H2) / 11 · Standalone runtime |

> [!NOTE]
> - `0.31.1` delivers **cross-platform non-power-saving CPU/GPU optimizations** with zero visual regression: lowers passive collectible idle animation cadence to `15fps` on both macOS and Windows while preserving `30fps` hover, interaction, and awakening responsiveness; eliminates per-frame RealityKit `OpacityComponent` writes, idle high-priority QoS assertions, unused audio reverb, and redundant real-time lights on macOS; and removes non-hovered DOM reflows and 80ms full-config JSON polling on Windows. Includes all `0.31.0` **Voice Mode** and **Release What's New Guide** capabilities (hold primary click ~0.42s to speak hands-free, `Enter` to run, `Esc` to cancel, local clipboard intent prediction pills, native Apple Speech on macOS, and on-demand offline `sherpa-onnx` streaming on Windows).
> - The three starter draws are granted once per device. Reinstalling does not grant them again.
> - When you launch Analyze Log or Incident Brief from a cube slot, review the text and remove secrets before sending it to your model.
> - View full changelogs and SHA-256 checksums in [GitHub Releases](https://github.com/gd0306/t-cube/releases/tag/v0.31.1).
> - macOS (`0.29.0`–`0.31.0`) and Windows (`0.30.1`–`0.31.0`) users can update directly inside the app (**Settings → Startup & Updates → Check for Updates**). Windows users on `0.29.0` or `0.30.0` should install `0.31.1` once manually to switch to the zero-console direct NSIS updater; quit T-Cube first and your existing settings and collectibles are preserved. Applying an AI work face replaces the selected face name and its four slots after confirmation.
> - See the [release verification record](docs/verification/2026-12-23-0.31.1-release.md).
> - Both installers package the same source commit; see `SOURCE_COMMIT.txt` and `SHA256SUMS.txt` in the release.
> - The Windows installer bundles its runtime and requires no Node.js installation.
> - Quit any running T-Cube instance before upgrading; your configuration is automatically preserved.

---

## Preview

A lighter glass shell lets the desktop show through. Hover to reveal icons that follow its curved surface.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cube-hover-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/cube-hover.png">
    <img src="docs/images/cube-hover.png" width="760" alt="T-Cube showing app icons around a softly rounded glass body on a transparent background">
  </picture>
</p>

<table>
  <tr>
    <td align="center">
      <strong>Quiet at Rest</strong><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/cube-idle-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/cube-idle.png">
        <img src="docs/images/cube-idle.png" width="370" alt="Idle glass body with hidden icons, a continuous curved silhouette, and a subtle inner glow">
      </picture>
    </td>
    <td align="center">
      <strong>Aurora Flow Material</strong><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/cube-aurora-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/cube-aurora.png">
        <img src="docs/images/cube-aurora.png" width="370" alt="Aurora Flow glass material with the same background, camera, and scale">
      </picture>
    </td>
  </tr>
</table>

<details>
<summary><strong>Watch idle rotation and hover response</strong></summary>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cube-motion-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/cube-motion.png">
    <img src="docs/images/cube-motion.png" width="760" alt="The cube rotates at rest, pauses and reveals icons on hover, then resumes when the pointer leaves">
  </picture>
</p>
</details>

<details>
<summary><strong>Preview five-tier sci-fi collectible themes (R → SP)</strong></summary>
<p align="center">
  <strong>macOS (RealityKit + Metal)</strong><br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/collectibles/macos-5-tiers-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/collectibles/macos-5-tiers-light.png">
    <img src="docs/images/collectibles/macos-5-tiers-light.png" width="760" alt="Five-tier sci-fi collectible themes rendered natively on macOS: Quantum Frost (R), Fusion Core (SR), Arc Overdrive (SSR), Astral Prism (UR), and Event Horizon (SP)">
  </picture>
</p>
<p align="center">
  <strong>Windows (Three.js WebGL2)</strong><br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/collectibles/windows-5-tiers-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/collectibles/windows-5-tiers-light.png">
    <img src="docs/images/collectibles/windows-5-tiers-light.png" width="760" alt="Five-tier sci-fi collectible themes rendered in Electron on Windows: Quantum Frost (R), Fusion Core (SR), Arc Overdrive (SSR), Astral Prism (UR), and Event Horizon (SP)">
  </picture>
</p>
<table>
  <tr>
    <td align="center">
      <strong>SP Event Horizon Hover Icons (macOS)</strong><br>
      <img src="docs/images/collectibles/macos-sp-hovered.png" width="370" alt="Event Horizon (SP) on macOS showing hovered curved icons, black hole singularity, tilted accretion disk, four floating wings, and vortex particles">
    </td>
    <td align="center">
      <strong>SP Event Horizon Hover Icons (Windows)</strong><br>
      <img src="docs/images/collectibles/windows-sp-hovered.png" width="370" alt="Event Horizon (SP) on Windows showing hovered curved icons, dimmed shell center, orbital rings, four floating wings, and vortex particles">
    </td>
  </tr>
</table>
</details>

*Native app renders with sample system icons, enlarged for detail. The cube previews share a transparent canvas, camera, and viewport. Dark pages automatically use a softly lit studio variant to keep the glass silhouette visible. The animation uses APNG to preserve the glass transparency.*

---

## Core Features

### 🧊 3D Aesthetics & Material Physics
- **Frosted Settings**: Sidebar navigation and immediate appearance saving, with a page-scoped default reset. macOS uses native frosted backgrounds; Windows 11 22H2+ uses Acrylic, while older Windows versions and reduced-transparency/high-contrast modes use solid fallbacks. Windows also has a blue/cyan cube tray icon.
- **Clear Glass & Slime Materials**: Soft corners, shallow curved faces, and subtle reflections. The macOS 3D cube body uses RealityKit physically based materials; its expanded four-icon panel uses native Clear Liquid Glass on macOS 26+ (with frosted glass fallback on earlier supported systems). Switch to **Slime** material for an elastic jelly body that trails cursor motion and springs back gracefully.
- **Wandering Idle Rotation**: Slowly drifts through shifting 3D angles at rest. Hovering stops rotation instantly; leaving resumes it. Automatically paused when macOS "Reduce Motion" is enabled. Turn it off under **Appearance → Interaction & Animation → Auto-rotate when idle** on macOS or **Interaction & Placement → Rotate when idle** on Windows.
- **Hover Zoom**: Smoothly expands when hovered (customizable from 1.1× to 4.0×) and snaps back to resting size when the pointer leaves.
- **Theme Customization**: Nine theme presets, custom two-color gradients, and optional automatic theme cycling every 10 or 20 seconds with 0.4-second optical crossfades.
- **Five-Tier Sci-Fi Collectibles & 4-Layer 3D Architecture**: Collect five sci-fi energy themes across **R** (`Quantum Frost` / `量子冰晶`), **SR** (`Fusion Core` / `聚变熔核`), **SSR** (`Arc Overdrive` / `雷霆超载`), **UR** (`Astral Prism` / `星穹棱镜`), and **SP** (`Event Horizon` / `视界奇点`). Both macOS (RealityKit + Metal) and Windows (Three.js WebGL2) assemble up to four 3D layers—an outer radial halo behind `SSR`/`UR`/`SP`, suspended 3D inner cores in `SR`/`SSR`/`UR`/`SP`, a pure-optical soft-glass translucent energy shell on all five tiers (preserving the rounded superellipsoid silhouette with continuous 3D Fresnel glow and studio sheen instead of harsh box edges), plus overflowing orbital rings, four floating wings (`SP`), and `22` / `42` / `72` particles (`SSR`/`UR`/`SP`) strictly bounded within radius `≤ 0.92` (`z = 3.45`, `FOV = 32°`) to prevent transparent-window clipping. Hovering dims the center so curved launcher icons stay crisp (while `Arc Overdrive` arcs track pointer contact), and Reduce Motion skips the `3.4`-second awakening animation straight to the hero pose.
- **Collectible themes and Star-Dome draws**: Open **主题图鉴** in Appearance to preview all five tiers from `R` to `SP`. Your first three draws are included. **星穹祈愿** saves results before the animation. Equip an owned theme, replay its awakening or return to the classic look without losing your collection. An administrative collection reset grants one separate free draw, even at zero balance. A first batch of ten costs nine tickets. Syncing the same reset again does not renew the free draw.

### ⚡ Six-Face Multi-Type Launcher
- **24 Quick Slots**: 6 faces with 4 shortcuts each. Empty slots remain clean and transparent; click targets strictly match the curved icons, with hover tooltips across all entry types.
- **Versatile Entry Types**: Add local applications, folders, files, HTTP/HTTPS websites, 13 macOS / Windows system settings panes, built-in quick actions (clipboard history, content library, weekly digest, hide cube), or **AI Quick Actions**. Choose from eight built-ins (Translate, Polish, Summarize, Extract Actions, Log Analysis, Incident Brief, Outline, Capture Template) or pin custom prompts. Rename entries or move them between faces.
- **Real-Time Website Titles & Icons**: Web entries display titles beneath their icon with single-line ellipsis and a monochrome outline globe. Website icons load anonymously in the background from the site itself with bounded session caching and default-icon fallback.
- **Flexible Launch Modes**: Launch immediately from the cube, or expand a face into a 4-icon panel—complete with face header, hover name labels, edge-aware positioning, and one-click batch launch for multi-item faces (batch launch automatically skips Hide Cube and AI quick action slots).

<p align="center">
  <img src="docs/images/website-titles-expanded.png" width="220" alt="Website titles with monochrome globe markers: short names and a truncated long title">
</p>

### 🖥️ Desktop Ergonomics & Display Control
- **Edge Auto-Collapse**: When positioned within ~32 logical pixels of an outer left/right display edge, leaving the cube for ~0.8 seconds collapses it into a slim 10×56 translucent glass handle. Hovering restores the cube without altering its saved resting position. macOS uses a ~0.36-second droplet absorption and ~0.46-second gentle reveal, with interruption support; Reduce Motion skips spatial transitions. [Native motion preview](docs/images/mac-edge-dock.gif).
- **Fullscreen Auto-Hide**: Automatically hides on the active display when a fullscreen application is focused, pausing 3D rendering to eliminate background GPU overhead.
- **Global Summon & Quick Placement**: Press `⌥⌘Space` on macOS (`⌃⌥Space` fallback) or `Ctrl+Alt+Space` on Windows (`Alt+Shift+Space` fallback) to summon or hide the cube, with an option to bring it near the pointer. Snap the cube to any screen corner or center from the menu-bar / tray menu or placement settings (automatically accounting for Dock, menu bar, and taskbar insets).
- **Independent Display Brightness (macOS / Windows)**: Adjust individual monitor brightness directly from the macOS menu bar (native Apple displays + Apple Silicon DDC/CI with `25% / 60% / 90%` presets) or the Windows display panel (external DDC/CI hardware backlight). Requires no extra utilities, administrator rights, Accessibility, or Screen Recording permissions.
- **Monitor Input Switching (macOS / Windows)**: Automatically detects connected monitors and stores per-screen 2–4 custom port aliases and measured decimal codes without model presets or guessed values. Switch calibrated inputs directly from the macOS menu bar or the Windows tray context menu (one external monitor directly in the menu, multiple monitors in submenus), or open **How to obtain input codes** in the monitor settings / **显示器亮度与校准…** panel to calibrate codes on each active host. Controls lock while busy and highlight confirmed readback only. Hardware compatibility depends on DDC/CI support (Apple Silicon required on macOS). [Implementation and limits](docs/verification/2026-11-07-display-input-discovery.md).

### 📋 Productivity Suite: Clipboard & Reusable Content
- **In-Memory Session Clipboard & Optional 7-Day Text Archive**: By default, text and image history stay strictly in volatile memory and clear immediately on exit without touching disk, backups, or the network. Under **Settings → AI Assistant → Privacy & Automation**, you can optionally enable the **7-day local clipboard text archive** (off by default; stores non-sensitive plain text only, up to 7 days / 500 entries / 4 MiB, excluded from configuration backups; images always remain in-memory only). Automatic classification only includes new, uncategorized local clips that pass sensitivity checks after opt-in. A batch starts at five items or after ten minutes.
  - **Text History**: Retains up to 100 entries (64 KiB per entry, 2 MiB total). Supports search, session pinning, multi-selection, ordered concatenation, line trimming, repeated blank-line collapsing, and 6-category AI filtering with manual overrides; preview before copying or pasting.
  - **Image History**: Retains up to 10 recent images (8 MiB normalized PNG per image, 32 MiB total, 16 megapixels max) with thumbnail previews, bounded detail views, and Save As PNG.
- **Quick Clipboard Panel (macOS / Windows)**: Outside the cube, hold `Ctrl` alone (`1s` default, configurable on both platforms) to open a glass history list near the pointer. Use `↑/↓` to select and `Enter` to copy. Paste with `⌘Enter` on macOS or `Ctrl+Enter` on Windows. Also supports pinning, editing, category filtering, AI quick text actions, and deleting. Other input or entering the cube cancels the hold; cube controls always take priority. Recording starts on launch, can be paused/resumed symmetrically, and never imports pre-launch clipboard data. Uses native frosted glass on macOS and Acrylic on Windows 11 22H2+ (solid fallback on older systems or reduced transparency). [Preview and verification](docs/verification/2026-11-10-clipboard-quick-panel.md).
- **Per-entry Text Tools & AI Quick Actions**: Open the processing menu beside a text record to preview local transforms—whitespace cleanup, line deduplication/sorting/joining, case conversion, JSON formatting/minification, URL encoding/decoding, URL extraction, Base64, and Unix timestamp conversion. With a model configured, the same menu also offers **AI Quick Actions** (seven text actions plus up to 20 custom instructions) that copy or paste results without mutating the original entry. [Preview and verification](docs/verification/2026-11-13-clipboard-text-tools.md).
- **Hold-to-Speak Voice Mode & Clipboard Intent Prediction (macOS / Windows)**: Skip rotating the cube to find an entry—hold left-click on the cube for ~0.42s to raise a frosted/Acrylic voice HUD, release to speak hands-free, and press `Enter` to run (`Esc` to cancel; optional pause-to-submit is off by default and toggleable under **Settings → AI Assistant**). Opening the HUD analyzes clipboard text patterns locally (stack traces, English prose, action items, structured snippets) to suggest 3 clickable or speakable action pills with zero latency while masking suspected secrets. Two-tier routing handles direct commands (expanding faces, opening clipboard/snippets/digest/settings, pinned slots, and 8 built-in AI actions) locally in milliseconds, while freeform clipboard instructions route through your configured AI model into the Cube AI card with sensitive-text confirmation. macOS uses native Apple Speech (on-device supported); Windows integrates an offline `sherpa-onnx` bilingual Zipformer int8 model downloaded on demand from Tencent COS (~190 MB with SHA-256 verification, local folder import, and one-click removal) so raw audio never leaves your machine.
- **Cube AI Quick Action Slots & Adjacent Result Card (macOS / Windows)**: Pin built-in or custom AI actions directly onto cube faces. Copy any text and click a cube AI slot to open a frosted/Acrylic result card beside the cube (12,000-char source cap with sensitive-content confirmation). Log Analysis and Incident Brief show editable source text first, including after a clipboard refresh. Remove secrets before pressing Run. Edit outputs inline before **Copy** or **Paste** (with safe clipboard fallback), or use **Capture Template** to edit title, group, `{{variable}}` toggle, body, and structured fields right inside the card and save to your library in one click. The card never auto-dismisses on outside clicks so in-flight generations and edits are never lost (closes via `×`, `Esc`, confirmed action, or quit) and keeps the cube from edge-collapsing while open.
- **Snippet Library, AI Grouping & Structured Capture**: Open from the menu-bar / tray or `Command+Shift+Space` (`Ctrl+Shift+Space` on Windows). Organize snippets with groups, favorites, and standalone JSON library export/import (merge or replace). Template mode supports `{{variable}}`, defaults (`{{var:default}}`), and built-in dynamic values (`{{date}}`, `{{time}}`, `{{datetime}}`, `{{clipboard}}`). Includes preview-confirmed **AI Grouping** (never silently overwrites existing groups) and **AI Autofill / Capture** (extracting title, group, structured fields, and `{{variable}}` templates). Merging preserves local entries with matching IDs on both platforms. Windows resolves `{{clipboard}}` when you use a template.
- **AI Assistant & Weekly Digest (macOS / Windows)**: Configure OpenAI, Anthropic Claude, Google Gemini, DeepSeek, Qwen, Zhipu GLM, Kimi, OpenRouter, local Ollama, or custom endpoints under **Settings → AI Assistant → Model Configuration** (OpenAI-compatible, Anthropic, and Gemini protocols; HTTPS or local `localhost` only). Markdown **Weekly Digests** summarize eligible clipboard entries and updated snippets by calendar week. Keep up to 52 reports locally and export them as `.md` files. Save additional models with or without activating them. A manual digest needs one eligible item. Review the week, item counts and model before sending, then cancel or retry as needed. Scheduled reminders and automatic generation require at least three items.
- **Cross-Device Encrypted Clipboard Sync (macOS ↔ Windows)**: Opt-in (default off) end-to-end encrypted plain-text relay (`UTF-8 ≤ 64 KiB`) between macOS and Windows. Enable **Settings → Cross-Device Sync**, click **Generate New Key** (`生成新密钥`) + **Copy Key** (`复制密钥`), paste the same 16–128 character key on your other computer, and click **Save Configuration** (`保存配置`). Uses **HKDF-SHA256** + **AES-256-GCM** locally before leaving your machine through the built-in RAM-only blind relay (`https://tcube.gd306.cn/api/clipboard-sync`, 20 items/room, 30-minute TTL) or your own self-hosted [`server/clipboard-sync/`](server/clipboard-sync/README.md) instance. Choose auto-apply mode (`⌘C` → instant `Ctrl+V` plus `[DeviceName]` history badge) or history-only mode (`autoApplyToClipboard` off), with built-in loop suppression, sensitive-text guard (skipping suspected keys/tokens/JWTs/PEM keys unless manually sent via **发送到同步设备** with confirmation), and pause coupling (pausing clipboard recording pauses auto outbound sync).
- **Focus-Checked Direct Paste**: Restores previous window focus and pastes directly into the target input field when Accessibility permissions are granted.

<p align="center">
  <img src="docs/images/cross-device-sync-flow.svg" width="760" alt="Cross-device encrypted clipboard sync flow: Mac Cmd+C encrypts locally with AES-256-GCM, crosses a RAM-only blind relay, and lands on Windows ready for Ctrl+V with a [MacBook Pro] history badge">
</p>

### ⚙️ Performance & Low-Power Architecture
- **Idle Power Saving**: Pauses 3D rendering and flowing light while the cube is stationary (defaults to enabled on macOS). When active, equipped or previewed sci-fi collectibles also freeze strictly at `0 Hz` (zero Metal or WebGL frame submissions) once the `3.4`-second awakening finishes.
- **Resource Reuse**: Unchanged textures are cached across refreshes, empty faces allocate no texture atlases, and Windows application-picker icon retention is strictly bounded. On macOS, hidden or occluded cubes defer theme texture updates until shown, applying only the latest theme. Collectible 3D shells are created lazily only when equipped or previewed, reuse shared base meshes and shaders across repeated theme switches without leaks, and release GPU resources when hidden or returned to classic Glass/Slime; the gacha modal stays embedded inside Settings so Windows retains zero idle settings renderer processes.
- **Modular Settings & Rolling Backups**: macOS has seven pages (**Cube Entries**, **Appearance**, **Desktop & Performance**, **AI Assistant**, **Cross-Device Sync**, **Configuration & Backup**, **Startup & Updates**); Windows has eight (splitting **Appearance & Themes**, **Interaction & Placement**, and **Performance**, plus **AI Assistant** and **Cross-Device Sync**). Changes save immediately on most pages (while **Cross-Device Sync** applies via an explicit **Save Configuration** action), and local configuration backups automatically retain the latest 10 snapshots with per-backup deletion.
- **What's New Onboarding Guide & In-App Signed Updates (macOS / Windows)**: Installing or upgrading to a feature release displays a centered step-by-step highlight card once on first launch (keyboard navigation, Skip, and settings shortcut; records `lastSeenGuideVersion` in `release-guide-state.json`, stays silent on bugfix-only patches, and can be replayed anytime in **Settings → Startup & Updates**). Checks a signed Tencent COS update manifest every 6 hours (enabled by default, toggleable in **Startup & Updates**) or on demand, verifies the Ed25519 signature against a pinned public key, downloads the installer with live progress and streaming SHA-256 verification, and restarts to upgrade in place while preserving local settings and collectibles.
- **Login Startup**: Enabled by default on first install. Windows installers built from this branch let you choose launch at login and immediate launch separately on the final page. On macOS, the app must be installed in `/Applications` to register a login item; running `build/T-Cube.app` directly cannot enable it. Turn it off in settings; the choice is remembered across restarts. System approval requirements and disabled login items are respected.

---

## Controls & Gestures

| Input Action | Interaction Result |
| :--- | :--- |
| **Hover / Leave** | Reveal / hide surface icons; pause / resume idle rotation |
| **Trackpad 2-finger scroll** | Rotate cube along horizontal / vertical axis (stops smoothly without snapping) |
| **Mouse wheel / Shift + wheel** | Rotate vertically / horizontally |
| **Left-button drag** | Move and save floating position |
| **Hold left-click stationary on cube (0.4s)** | Open Voice Mode & clipboard intent prediction (release to speak, `Enter` to run, `Esc` to cancel) |
| **Right-button drag** | Free-form 3D rotation; release to keep current angle |
| **Hold `Ctrl` over cube** | Temporarily restore cube to resting size; this press does not open clipboard history |
| **`Ctrl` + Left-button drag** | Move at resting size (persists even if `Ctrl` is released mid-drag) |
| **Hold `Ctrl` alone outside the cube** | Open clipboard history (`1s` default, configurable); click or use `↑/↓` + `Enter` to copy |
| **`⌥⌘Space` / `Ctrl+Alt+Space`** | Summon or hide the cube (`⌃⌥Space` / `Alt+Shift+Space` fallback; optional summon near pointer) |
| **Click outside / `Esc`** | Dismiss expanded 4-icon panel |
| **Right-click / Menu Bar icon** | Open settings |

---

## Getting Started & Configuration

Settings open automatically on first launch, or reopen them anytime by right-clicking the cube or using the menu-bar icon.

1. **Cube Entries**: Assign apps, folders, files, websites, system settings, built-in actions, or AI quick actions to each face. In **Cube Entries → AI 工作面**, choose Office, Operations, Writing or Communication. Confirm to replace the selected face’s name and all four slots. Applying a preset sends no model request. Drag items from Finder / Explorer directly onto settings slots—or onto the 3D cube on macOS to add to the front face. Dropping plain text onto the Windows cube opens a reusable-content draft.
2. **Appearance & Collectibles**: Choose materials (**Glass** or **Slime**), color themes, and theme cycling under **Appearance** on macOS or **Appearance & Themes** on Windows. At the top in **星穹收藏主题**, click **星穹祈愿** to claim your free starter draw (**免费开启首次星穹祈愿**) and check remaining chances (`剩余机会：N`), open **主题图鉴** to browse all five tiers and click **预览** / **停止预览** on any unowned theme, or **佩戴** / **重播桌面觉醒特效** / **卸下收藏主题（恢复经典外观）** directly from your owned list. Hover zoom is under **Appearance → Interaction & Animation** on macOS or **Interaction & Placement** on Windows. Changes take effect and save immediately; **Restore Default Appearance** resets only classic appearance and un-equips the active collectible without removing owned items.
3. **Launch Behavior**: On macOS, open **Appearance → Interaction & Animation** and toggle **Expand faces on click (点击面展开放大)**; on Windows, open **Interaction & Placement** and toggle **Expand face on click (点击展开面)**. Choose panel expansion or direct launching.
4. **Desktop & Placement**: Open **Desktop & Performance** on macOS or **Interaction & Placement** on Windows to configure edge collapse, fullscreen hiding, shortcuts, or corner/center placement.
5. **Display Input**: Open the input controls from the macOS status menu or the Windows tray menu (**显示器亮度与校准…**), then identify the intended monitor by name and displayed ID. Open **How to obtain input codes** (both platforms support 2–4 custom port aliases and clearing mappings). Enable DDC/CI, physically switch between ports, refresh T-Cube on each active host to record decimal codes, and save locally (saving does not switch inputs). Once calibrated, you can switch inputs directly from the macOS status menu or the Windows tray right-click menu. If switching loses readback, use the active host or the monitor’s physical menu to switch back.
6. **Cross-Device Encrypted Clipboard Sync (3-Step Pairing)**:
   - **Step 1 — Generate on Device A**: Open **Settings → Cross-Device Sync** (`设置 → 跨设备同步`), enable **启用跨设备剪贴板同步**, optionally set **本机设备名称** (1–32 characters), click **生成新密钥** (Generate New Key) then **复制密钥** (Copy Key — automatically skipped by clipboard history and outbound sync), and click **保存配置** (Save Configuration).
   - **Step 2 — Pair Device B**: On your second Mac or Windows PC, open **Settings → Cross-Device Sync**, enable sync, paste the same 16–128 character key, click **保存配置**, and optionally click **测试连接** (Test Connection).
   - **Step 3 — Copy, Paste & Tune**: Copy plain text on one computer (`⌘C` / `Ctrl+C`) and paste (`Ctrl+V` / `⌘V`) on the other, or inspect `[DeviceName]` badges in clipboard history / quick list. Toggle **收到其他设备内容时自动写入本机剪贴板** off for history-only mode without overwriting your active clipboard, keep **自动跳过疑似密钥、Token 或私钥等敏感文本** on (you can still click **发送到同步设备** on a single history entry with confirmation), or expand **高级设置** (Advanced Settings) to configure a self-hosted [`server/clipboard-sync/`](server/clipboard-sync/README.md) relay (`https://` or loopback `http://127.0.0.1` / `localhost`) and click **恢复默认地址** anytime.

---

## Build from Source

### macOS (Native Swift 6)

- **Runtime**: macOS 15+
- **Build Requirements**: Full Xcode with Swift 6 and the macOS 27 SDK.
- **Target Architecture**: Apple Silicon (arm64).

```bash
# Clone the repository
git clone --branch master https://github.com/gd0306/t-cube.git
cd t-cube

# Compile the app
bash scripts/build-app.sh

# Quit the running T-Cube from its menu before continuing.
# Back up user data and preserve the previous installed app.
tcube_backup="build/install-backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$tcube_backup"
if [ -d "$HOME/Library/Application Support/T-Cube" ]; then
    ditto "$HOME/Library/Application Support/T-Cube" "$tcube_backup/user-data"
fi
if [ -d /Applications/T-Cube.app ]; then
    mv /Applications/T-Cube.app "$tcube_backup/T-Cube.app"
fi

# Install and launch; keep the original user-data directory in place.
ditto build/T-Cube.app /Applications/T-Cube.app
open /Applications/T-Cube.app

# (Optional) Package a drag-to-install DMG installer
bash scripts/build-dmg.sh
open build/T-Cube-0.31.1.dmg
```

### Windows (Electron + Three.js)

- **Runtime**: Windows 10 (22H2) or Windows 11, x64.
- **Build Requirements**: Node.js 22.12 or newer, Git, and PowerShell.

```powershell
# Clone the repository
git clone --branch master https://github.com/gd0306/t-cube.git
cd t-cube

# Run automated installer script (builds and installs to %LOCALAPPDATA%\T-Cube)
powershell -NoProfile -ExecutionPolicy Bypass -File windows/scripts/install.ps1
```

For detailed Windows developer workflows and NSIS package building, see the [Windows Guide](windows/README.md).

### Let an AI Agent Install It

You can delegate the entire build and installation process by giving a local terminal agent one of these prompts:

<details>
<summary><strong>macOS Agent Prompt</strong></summary>

```text
Install T-Cube from https://github.com/gd0306/t-cube (master). Follow the README to build, install to /Applications, and launch it. Quit any running version first and preserve existing configuration. Tell me if Xcode/SDK requirements or macOS security approvals need attention.
```
</details>

<details>
<summary><strong>Windows Agent Prompt</strong></summary>

```text
Install https://github.com/gd0306/t-cube (master) on Windows. Follow windows/README.md, prepare Node.js 22 LTS, and run windows/scripts/install.ps1. Quit the old app first, preserve settings, create shortcuts, launch, and report test results.
```
</details>

---

## Local Data & Privacy

- **macOS Configuration**: `~/Library/Application Support/T-Cube/configuration.json`
- **Windows Configuration**: `%APPDATA%\T-Cube\configuration.json` and `%APPDATA%\T-Cube\applications`

Per-monitor input mappings are stored separately in `display-inputs.json` beside the configuration on each computer; calibration does not change the monitor’s source. These hardware-specific mappings are not included in the existing launcher configuration export.

Sci-fi collectible state (`collectibles.json` beside `configuration.json`) tracks your starter grant, draw history, owned tiers, and equipped theme locally using cryptographic randomness (`SystemRandomNumberGenerator` on macOS; `crypto.randomInt` / `crypto.getRandomValues` on Windows), and is excluded from configuration backups and imports. To prevent duplicate starter draws across reinstalls, upgrades, data-folder removal, or appearance resets without triggering Keychain prompts on ad-hoc macOS builds, T-Cube records a secondary local anchor in an isolated `UserDefaults` suite (`local.tcube.launcher.collectibles` on macOS) or `HKCU\Software\T-Cube\Collectibles` (`StarterGrantIssued`, `StarterGrantId`, `StarterGrantIssuedAt` on Windows). Corrupt or unsupported-version `collectibles.json` files are preserved untouched in read-only protected mode (allowing theme previews via **主题图鉴** while blocking draws and writes until repaired or removed and reloaded). At startup and during entitlement sync, the client sends a derived device code, app version and applied grant IDs to the management service. The service records platform and request time. These requests exclude the raw hardware ID, draw history and remaining balance.

Configuration files store shortcut bindings, material/appearance choices, interaction tuning, and window coordinates. Removing a shortcut never deletes the original target file or application. Corrupted configurations are preserved rather than silently overwritten with default values.

Core launching, local clipboard, and content tools run locally with no telemetry, tracking, or user accounts. AI Assistant settings (`ai-settings.json`), write-only local API credentials (`ai-credentials.json`: `0600`-restricted on macOS, encrypted via DPAPI `safeStorage` on Windows when available, with a restricted-file fallback), optional 7-day plain-text clipboard archive (`clipboard-archive.json`), weekly digests (`weekly-digests.json`), and cross-device sync files (`clipboard-sync-settings.json` + write-only `clipboard-sync-secret.json`, also `0600` on macOS and DPAPI `safeStorage` on Windows) are stored locally only and excluded from configuration backups. Cross-Device Clipboard Sync is **off by default** and initiates zero network traffic until explicitly enabled with a key; when active, plain text (≤ 64 KiB) and device names are encrypted client-side with **AES-256-GCM** using keys derived via **HKDF-SHA256** (`encKey` never leaves the device). The default blind relay (`https://tcube.gd306.cn/api/clipboard-sync`) holds only opaque ciphertexts in RAM (max 20 items per room, 30-minute TTL, 32 MiB / 4,000-room cap), writes nothing to disk, and never logs message bodies, ciphertexts, or auth tokens. Pausing clipboard recording pauses auto outbound sync, and suspected secrets/keys/JWTs are skipped automatically unless manually sent per entry with confirmation. Self-hosting instructions live in [server/clipboard-sync/README.md](server/clipboard-sync/README.md).

**AI & voice data flow**. On Windows, speech-to-text runs 100% locally via `sherpa-onnx` and raw audio never leaves your machine; macOS uses native Apple Speech with on-device recognition preferred. Clipboard intent prediction and local voice command matching run strictly on device. Connection tests send a test request and required authentication data to the configured endpoint. AI actions and freeform clipboard voice requests send instructions and the content needed for the task. Opting into automatic classification or weekly digests enables background requests. Batch classification and digests skip detected sensitive text. Individual actions ask for confirmation when a match is found. Detection covers only some formats. Avoid confidential input.

T-Cube stops reusing stored credentials after a change of provider, protocol or endpoint. Keyless requests omit the API key. Clipboard entries tagged with a source device are excluded from batch classification and weekly digests. You can still process them individually.

Website shortcuts request their site icon anonymously in the background; the site origin and its declared icon URL are contacted without browser cookies, credentials, page query parameters, or third-party favicon services. Icon responses are bounded and held in session memory; unavailable icons keep the existing default. Manual/optional version checks contact GitHub.

---

## Development & Verification

Run tests and verification suites locally:

```bash
# Run unit and behavior tests
swift test --scratch-path .build/tests --no-parallel

# Compile debug bundle
bash scripts/build-app.sh --debug

# Build the DMG before verifying its signature, layout, and links
bash scripts/build-dmg.sh
bash scripts/verify-dmg.sh

# Check git whitespace
git diff --check
```

Regenerate native high-resolution preview renders:

```bash
env TCUBE_RENDER_PREVIEWS=1 TCUBE_README_THEME_PREVIEWS=1 TCUBE_WEBSITE_PREVIEWS=1 swift test --scratch-path .build/tests --no-parallel --filter 'GlassRenderPreviewTests|ReadmeThemePreviewTests|IconEdgeRenderingTests|WebsiteTitlePreviewTests|CollectibleThemeTests'
```

- `Sources/CubeCore`: Reusable data models, geometry, hit testing, rotation, theme engines, and collectible catalog/gacha persistence (framework-independent).
- `Sources/TCube`: macOS application lifecycle, RealityKit 3D rendering (including the 4-layer `CollectibleShell` and Metal `CollectibleShader`), floating windows, display brightness bridges, and SwiftUI settings.
- `windows/src/`: Reusable TypeScript logic in `core/`, the Electron main process in `main/`, the Win32 bridge in `native/`, and Three.js/widget/settings UI in `renderer/` (plus the offline 5-tier playground in `windows/scripts/theme-lab/`).

Refer to [AGENTS.md](AGENTS.md) for contribution conventions, [the release checklist](docs/releasing.md) for delivery requirements, and [docs/verification/](docs/verification/) for test records and hardware validation boundaries.
