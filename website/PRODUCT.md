# T-Cube product website
<!-- impeccable:product-schema 1 -->

## Platform
web

## Stack
Delegated to the frontend engineer by the user's request: buildless HTML, CSS and JavaScript deployed to the existing Nginx server at 82.156.8.14. No application server is needed for the product page.

## Users and Purpose
People evaluating T-Cube for their macOS or Windows desktop. Introduce all supported capabilities with real product illustrations and provide the latest published installer links. This audience is inferred from the requested software introduction page and current repository documentation.

## Capabilities and Constraints
T-Cube is a six-face, 24-slot floating 3D launcher with glass/slime materials, hover zoom, rotation, theme cycling, edge collapse, fullscreen hiding, desktop placement, display control, clipboard history and text tools, a reusable snippet/template library, an optional local LLM AI Assistant (multi-provider API config, optional 7-day non-sensitive plain-text archive, smart categorization, AI quick text actions, structured snippet capture, and Weekly Digests), and an opt-in Cross-Device Encrypted Clipboard Sync (off by default, client-side HKDF-SHA256 + AES-256-GCM plain-text sync across macOS and Windows via the built-in RAM-only blind relay at `https://tcube.gd306.cn/api/clipboard-sync` or a self-hosted `server/clipboard-sync/` relay, with auto-apply or history-only mode, sensitive-text guard, and isolated non-backed-up sync keys). Platform differences, limits, signing, local data and permissions follow current source and bilingual README files.
The website defaults to Chinese and includes an English switch, as requested. Host at https://tcube.gd306.cn/. Preserve the existing domain homepage and services. Serve verified current stable downloads from https://tcube.gd306.cn/downloads/ only. Retain one active version on that server after each successful upgrade. Keep the GitHub release page available for the changelog and backup access.

## Brand Commitments
Use the T-Cube name and existing application icon and native product renders. The user's current visual reference is https://motionobj.com/regex/: continuous neutral charcoal black, warm white typography, mint interaction states, fine separators and near-square outlined actions. This explicitly replaces the earlier Apple / OpenAI reference and blue-grey treatment. Adapt the visual language to T-Cube's real product evidence; avoid claiming affiliation.

## Evidence on Hand
README.md, README-CN.md, windows/README.md, docs/verification, and real screenshots and transparent native renders in docs/images. No fabricated users, usage counts, performance claims, testimonials or awards.

## Principles
Show the real product; keep downloading straightforward; document platform differences honestly; keep core website reading and links usable without JavaScript; respect motion preferences and keyboard navigation.

Version 0.26.0 launches opt-in Cross-Device Encrypted Clipboard Sync (macOS ↔ Windows) with 3-step key pairing, local HKDF-SHA256 + AES-256-GCM plain-text encryption, the built-in RAM-only blind relay at `https://tcube.gd306.cn/api/clipboard-sync` (plus self-hosted `server/clipboard-sync/` support), auto-apply or history-only receiving with `[DeviceName]` badges, own-write loop suppression, and automatic sensitive-text skipping with manual per-entry confirmation.
