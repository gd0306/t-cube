# T-Cube product website
<!-- impeccable:product-schema 1 -->

## Platform
web

## Stack
Delegated to the frontend engineer by the user's request: buildless HTML, CSS and JavaScript deployed to the existing Nginx server at 82.156.8.14. No application server is needed for the product page.

## Users and Purpose
People evaluating T-Cube for their macOS or Windows desktop. Introduce all supported capabilities with real product illustrations and provide the latest published installer links. This audience is inferred from the requested software introduction page and current repository documentation.

## Capabilities and Constraints
T-Cube is a six-face, 24-slot floating 3D launcher with glass/slime materials, hover zoom, rotation, theme cycling, edge collapse, fullscreen hiding, desktop placement, display control, clipboard history and text tools, a reusable snippet/template library, an optional local LLM AI Assistant (multi-provider API config, optional 7-day non-sensitive plain-text archive, smart categorization, AI quick text actions, structured snippet capture, and Weekly Digests), and an opt-in Cross-Device Encrypted Clipboard Sync (`master` source: off by default, client-side HKDF-SHA256 + AES-256-GCM plain-text sync across macOS and Windows via the built-in RAM-only blind relay at `https://tcube.gd306.cn/api/clipboard-sync` or a self-hosted `server/clipboard-sync/` relay, with auto-apply or history-only mode, sensitive-text guard, and isolated non-backed-up sync keys). Platform differences, limits, signing, local data and permissions follow current source and bilingual README files.
The website defaults to Chinese and includes an English switch, as requested. Host at https://tcube.gd306.cn/. Preserve the existing domain homepage and services. Use currently published installers, never a guessed future release.

## Brand Commitments
Use the T-Cube name and existing application icon and native product renders. The user's current visual reference is https://motionobj.com/regex/: continuous neutral charcoal black, warm white typography, mint interaction states, fine separators and near-square outlined actions. This explicitly replaces the earlier Apple / OpenAI reference and blue-grey treatment. Adapt the visual language to T-Cube's real product evidence; avoid claiming affiliation.

## Evidence on Hand
README.md, README-CN.md, windows/README.md, docs/verification, and real screenshots and transparent native renders in docs/images. No fabricated users, usage counts, performance claims, testimonials or awards.

## Principles
Show the real product; keep downloading straightforward; document platform differences honestly; keep core website reading and links usable without JavaScript; respect motion preferences and keyboard navigation.

Version 0.25.1 fixes Windows AI quick-action error leakage into the Settings banner (adding a dismiss button and tab-switch clearing) and fixes Windows Settings → AI Assistant losing focus when hovering the cube or pasting API keys with `Ctrl+V`, building on 0.25.0 Cube AI Quick Action Slots, the one-click Communication Face preset (`沟通面`: Translate · Polish · Extract Actions · Capture Template), pinning up to 20 custom AI prompts directly to cube slots, and an adjacent frosted/Acrylic floating AI result card on both macOS and Windows.
