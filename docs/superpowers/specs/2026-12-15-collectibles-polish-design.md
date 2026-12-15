# Collectible Themes Polish & UX Refinement Design

**Date:** 2026-12-15  
**Scope:** Dual-platform (macOS + Windows) visual, UX, and schema polish on top of `f6518b4` (Option A + Visual Approach 1).

## Intent & Goals

1. **Silky Soft-Glass Silhouette (Visual Approach 1 — Pure Optical Soft-Glass Base):**
   - Remove the hard per-face box outlines (`bevelFrame`, `cornerAccent`, `rail`, `innerTrack`) that painted 12 glowing edges and 8 bright square corners onto the quartic superellipsoid.
   - Replace them with continuous 3D Fresnel luminance, soft curvature sheen, and smooth interior optical flow matching the original `SoftGlassGeometry` feel, while keeping each of the 5 tiers unmistakably distinct through its optical palette, surface fluid/crystal/arc/prismatic/nebula texture, inner 3D core, orbital rings, particles, and SP floating wings.
2. **Cleaner Appearance Settings + Dedicated Theme Codex (`主题图鉴`):**
   - Appearance settings shows only **owned** collectible themes (compact cards for quick equip/unequip), or a single clean empty-state prompt when none are owned yet.
   - Add a dedicated **「主题图鉴」** modal/sheet showing all 5 tiers (`R < SR < SSR < UR < SP`) in order, owned/unowned state, equip action for owned themes, and **「预览」/「停止预览」** for unowned themes.
   - Never display drop-rate percentages (`42% / 30% / 16% / 9% / 3%`) anywhere in user-facing UI or README prose; drop weights remain internal configuration tested by unit tests.
3. **Streamlined Gacha Entry & Modal Controls:**
   - Remove the ticket count pill from the outer Appearance settings card.
   - Keep **「开启星穹抽卡」** clickable even when `drawTickets == 0` so users can open the modal to view remaining chances (`剩余机会：0` + future acquisition placeholder).
   - Inside the gacha modal:
     - When first free starter draw is unused (`totalDraws == 0 && drawTickets > 0`), label the primary button **「免费开启首次星穹抽卡」**; when subsequent tickets exist, label **「开启星穹抽卡」**; when `0`, disable the button.
     - Display total remaining chances right beside the draw button: **`剩余机会：N`**.
   - Sync desktop 3.4s awakening burst to the `.revealed` moment (after the 2.6s convergence animation, or immediately under Reduced Motion), while still atomically deducting the ticket and persisting ownership before the animation begins (anti-SL unchanged).
4. **Preview Copy Refinement:**
   - Replace all user-facing `试看 10 秒` / `停止试看` / `当前试看` copy with **`预览`** / **`停止预览`** / **`当前预览`**.
   - Keep the underlying 10-second automatic preview timeout unchanged silently in code.
5. **Forward-Compatible Schema Reservation for Future Limited-Edition SP:**
   - Add optional backward-compatible fields `serialNumber` (`Int?` / `number?`) and `editionLimit` (`Int?` / `number?`) on `CollectibleOwnedEntry` across macOS and Windows JSON v1 without altering existing saves or introducing any network dependency yet.

## Approaches Considered (Cube Edge Refinement)

- **Approach 1 (Selected):** Pure optical soft-glass base with continuous 3D Fresnel and smooth curvature sheen — eliminates `max(|s|, |t|)` face-box edge artifacts at the root so the silhouette matches the original `SoftGlassGeometry` from every angle.
- **Approach 2 (Rejected):** Rounded-SDF thin glowing face frames at 20–25% weight — still exposes subtle 6-face seam boundaries at oblique angles.

## Non-Goals

- No online limited-50 SP issuance server or new ticket acquisition mechanics in this wave (deferred to a dedicated online/entitlement design phase).
- No change to `r <= 0.92` envelope bounds, 0 Hz static idle freeze, dual-anchor anti-reinstall protection, or corrupt-file read-only preservation.
