# Windows 本地大模型（AI 助手）Phase 2 实施计划

**Goal:** 在 Windows（Electron + TypeScript）端完整对齐 macOS Phase 1 的 AI 助手全部功能，严格遵守主进程密钥隔离（`safeStorage` + 只写不回显 IPC）、Thinking 模型兼容与 7 天本地归档安全边界。

**Spec:** [docs/superpowers/specs/2026-12-06-ai-assistant-design.md](file:///Users/gd/Git/t-cube/docs/superpowers/specs/2026-12-06-ai-assistant-design.md)

## Tasks
1. **Shared & Core Layer**：`windows/src/shared/ai-assistant.ts`、`windows/src/core/ai-core.ts`、`windows/src/core/ai-stores.ts`，更新 `clipboard-history` / `snippet-library` / `shortcut-targets`，单元测试 `windows/tests/ai-core.test.ts`。
2. **Main Process Service & IPC**：`windows/src/main/ai-service.ts`，接入 `clipboard-history.ts`、`content-library.ts`、`office-services.ts`、`feature-channels.ts`、`feature-ipc.ts`、`preload/index.ts`、`desktop.ts`，单元测试 `windows/tests/ai-service.test.ts`。
3. **Renderer UI — Settings**：`windows/src/renderer/ai-settings.ts` 接入 `settings.html` / `settings.ts` / `settings.css`。
4. **Renderer UI — Clipboard & Quick Panel**：更新 `clipboard-history.ts`、`clipboard-quick.ts`、`clipboard-quick.css`。
5. **Renderer UI — Library & Weekly Digest**：`windows/src/renderer/weekly-digest.ts`，更新 `library.html`、`library.ts`、`library.css`。
6. **Verification & Review**：`npm --prefix windows run typecheck`、`npm --prefix windows test`、`npm --prefix windows run build`、全量 macOS + Windows 回归与代码审查。
