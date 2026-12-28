# Direction: Polished Inspection

**The MVP-first-run default for inspection / field-ops / asset-tracking apps.** Warm neutral surface (`#F7F7F5` light / `#0C1418` dark), deep forest-emerald brand (`#0F3D2E` light / `#6EE7B7` dark), photo-first spotlight cards + status-loud pills, large tap targets. Demo-friendly polish without sacrificing field-ops ergonomics.

> Use this when the app needs to look "modern enterprise SaaS" in a demo room AND remain genuinely usable by an inspector with gloves. If the user wants outdoor-only dark + safety-orange (true field-utility look), pass `--direction inspection` to opt into that instead.

## Reference apps

Microsoft Dynamics 365 Field Service mobile, Salesforce Field Service, ServiceTitan (light theme), the equipment-inspector Power Apps template (`plugins/mobile-apps/template`), Procore (light), Notion enterprise

## Gestalt

> "Polished, type-confident, status-loud. Reads modern enterprise app in a demo room AND a warehouse. Field-ops bones, SaaS skin."

## Bundle

```yaml
direction: polished-inspection
surface: warm-neutral-cards
background: light-default (warm neutral #F7F7F5 light / slate midnight #0C1418 dark)
palette: warm-neutral + deep-forest-emerald
typography: sans-only
heading_font: Inter
body_font: Inter
body_size_min: 15pt
list_style: media-showcase-spotlight-plus-status-stripe-rows
density: comfortable
motion: functional-only (skeleton + press + screen-enter)
status_saturation: full (kept on pills + stripes only)
status_pill_style: soft-tint-bg-with-full-hue-text
empty_state: icon-sentence-bigbutton
primary_action_shape: top-qr-hero-OR-rectangular-bottom-pinned
primary_action_min_height: 48pt
accent_color: deep-forest-emerald (#0F3D2E light / #6EE7B7 dark)
secondary_accents: none — status colors carry operational meaning only
status_palette:
  overdue:    "#c81e1e"    # Out of service / critical (WCAG AA on white)
  in_progress: "#0078d4"   # In repair / active tech work (WCAG AA on white)
  open:        "#b45309"   # Due soon / warranty expiring (WCAG AA on white)
  closed:      "#0f5132"   # Operational / active (WCAG AA on white)
tone: professional-calm
```

## Provenance

- **Brand color `#0F3D2E` (dark `#6EE7B7`)** — deep forest-emerald, evolved from the Power Platform green family (`#007d48` in `plugins/mobile-apps/template`) for richer executive contrast on warm neutral `#F7F7F5` cards while staying unmistakably Power Platform–aligned.
- **Danger color `#C81E1E`** — high-contrast red (WCAG AA on white, evolved from `#d30005` "Out of Service" in `plugins/mobile-apps/template`).
- **Muted text `#475569` / `#707072`** — crisp body contrast on warm light surfaces.
- **Icon-only `#9e9ea0`** — same source, line 70 (chevron-forward color).
- **In-progress `#0078d4`** — added (source has no blue). Microsoft Azure blue (`btn-primary` standard). Passes WCAG AA against white (4.83:1).
- **Open `#b45309`** — added (source has no amber). Warm amber. Passes WCAG AA against white (4.93:1).

## Visual rules

### Surface
- **Background:** warm neutral light (`#F7F7F5` canvas, `#FFFFFF` elevated cards, `#E5E7EB` crisp 1px border) + optional dark mode (`#0C1418` canvas, `#152026` surface, `#26353E` border) for dim gym floors, basements, or mechanical rooms.
- **Header comfort controls:** Alongside the app title & multi-site location pill (`All Gyms (4) ▾`), offer compact 44×44 bordered `Aa` (large readable text) and light/dark mode toggles when helpful.
- **Cards:** `#FFFFFF` with 1px hairline border (`#E5E7EB`) — spotlight cards use a full-width top equipment photo (`136–156px`, `resizeMode="cover"`, `onError` Ionicon fallback) with overlaid status + QR tag pills; list rows below pair a 4px **left status stripe** with a crisp photo thumbnail.
- **Card spacing:** `gap-3` between cards — comfortable, calm, never crammed.

### Palette
- **Brand primary:** Deep forest-emerald (`#0F3D2E` light with `#FFFFFF` ink; `#6EE7B7` dark with `#072017` ink) — calm, modern, high-contrast, used for the primary QR hero card, active pills, primary CTAs, and active tab.
- **Text:** `#0F172A` ink (never pure black), `#475569` muted body, `#9E9EA0` icons-only (fails AA at text size — hook blocks text use).
- **Status colors (full saturation, kept on pills + stripes only):**
  - Overdue / Out of service: `#C81E1E`
  - In repair / In progress: `#0078D4`
  - Due soon / Warranty expiring: `#B45309`
  - Operational / Complete: `#0F5132`
- **No decorative colors.** Every color carries meaning.

### Typography
- **Family:** Inter (default Tamagui font) — never serifs, never display fonts
- **Sizes:** body min 16pt, titles 18-22pt, page titles 28pt (modest weights — Airbnb-influenced restraint, NOT 36-52pt billboard sizes)
- **Weight:** 400 body, 600 titles, 700 page headers
- **Line-height:** 1.5 body, 1.25 titles
- **Numerals:** tabular for IDs, timestamps, counts (`fontFamily="$mono"` per source `EquipmentRow.tsx` line 65)
- **Status case:** sentence case ("Overdue", "In progress") — NOT UPPERCASE (less aggressive, more enterprise)

### Home Layout & List Rows (Spotlight Photo Cards + Compact Metric Strip)

- **Keep real equipment visible above the fold:** Do NOT spend 240px on four giant white KPI boxes showing single digits before the first machine appears. Instead, structure Home cleanly top-to-bottom:
  1. Compact header with title, multi-site selector pill (`All Gyms (4) ▾`), and optional 44×44 `Aa` + Dark Mode buttons.
  2. Prominent deep-forest **Scan Equipment QR** hero CTA card (when QR/barcode scanning is core) + inline search bar (`Search by machine, QR tag, or site…`).
  3. **Compact horizontal metric/filter pill strip** (`4 Issues` · `2 In Repair` · `6 Due Soon` · `4 Warranty`) — tapping any pill filters or jumps directly to that queue, saving ~180px of vertical height and eliminating truncation. (If using a `2×2` grid on a secondary analytics section, cap at 2 columns per row and never put `flex-1` on an inner card `<View>` inside a column `<Pressable>` — use `w-full`.)
  4. **Horizontal "Needs Attention" Spotlight carousel** (`width: 260`, `136px` full-width equipment photo + overlaid `Out of service` & `QR-DT-101` badges + gym/zone + warranty pill + quick action) visible right above the fold.
  5. Compact 4px status-stripe equipment & maintenance rows below for full scanning.
- **Physical equipment & assets (gyms, machinery, facilities, fleet):** include real photo imagery (`Image` with `resizeMode="cover"` and graceful `onError` fallback to an `accentSoft` Ionicon tile) on both spotlight cards (`136px` top image) and list rows (`64×64` thumbnail). Never truncate asset names to unreadably short substrings.
- **Tab bar labels:** Use short 1-word labels (≤ 10 chars, e.g. `Home`, `Equipment`, `Repairs`, `Schedule`) with `tabBarStyle: { height: 68, paddingBottom: 10, paddingTop: 6 }` so labels never truncate or clip on mobile or web.

Source pattern (v3 / `@tamagui/tailwind` for new apps):

```tsx
const STATUS_STRIPE_CLASS: Record<StatusVariant, string> = {
  overdue: 'bg-statusOverdue',
  'in-progress': 'bg-statusInProgress',
  pending: 'bg-statusPending',
  complete: 'bg-statusComplete',
  draft: 'bg-statusDraft',
  cancelled: 'bg-statusCancelled',
};

<View className="flex-row overflow-hidden rounded-4 bg-surface1 border border-surface3">
  <View className={`w-[4px] ${STATUS_STRIPE_CLASS[item.status]}`} />
  <View className="flex-1 p-3 gap-2">
    <View className="flex-row items-center justify-between gap-2">
      <Text className="text-4 font-semibold text-text0 text-left flex-1">{item.title}</Text>
      <StatusPill status={item.status} />
    </View>
    <Text className="text-2 text-text1 text-left">{item.meta}</Text>
  </View>
</View>
```

- 4px left bar = status hue (color-coded)
- Title left, status pill right, meta on second line
- Tap target: entire card, 64pt+ tall
- Mono font for serial numbers / asset IDs / timestamps

### Status pills (soft-tinted)

Use Host semantic status pairs (`statusCompleteBg`/`statusComplete`, `statusInProgressBg`/`statusInProgress`, `statusPendingBg`/`statusPending`, `statusOverdueBg`/`statusOverdue`). Sentence case label, weight 600. NEVER UPPERCASE.

### Primary action
- Prominent top QR/scan hero card for QR-first workflows, or rectangular bottom-pinned button (full-width, 48–52pt tall) for confirmation flows
- Color: `#0F3D2E` on light bg (`#6EE7B7` with `#072017` ink on dark bg)
- Label: action verb + object — `"Scan Equipment QR"`, `"Mark complete"`, `"Log issue"` — never `"Submit"` / `"OK"`

### Empty state
- Medium Ionicon (size 48) at top
- One-line explanation in 16pt
- Big primary action button below (bottom-aligned or near it)
- Sentence-case copy: `"No inspections yet"` not `"NO RECORDS FOUND"`

### Loading
- Solid skeleton blocks matching card shape (NOT shimmer — distracting)
- 3-5 cards visible

### Motion
- **Functional-only:** skeleton-while-loading, press feedback (`pressStyle={{ scale: 0.98 }}`), screen-enter (200ms fade-in)
- No parallax, no celebration, no list stagger

### Tone
- **Professional, sentence-case:** `"Overdue"` not `"OVERDUE"`, `"In progress"` not `"IN PROGRESS"`
- **No exclamation marks**: `"Inspection saved"` not `"Inspection saved!"`
- **Errors are statements, not apologies:** `"Couldn't sync. Tap to retry."` not `"We're sorry, your sync didn't go through."`

## Hard rules (encoded so screen-builders don't drift)

The owning mobile workflow checks these rules explicitly with the contrast and screen-quality validators.

| # | Rule | Enforced by |
|---|---|---|
| 1 | `#9e9ea0` MUST NOT be used for text smaller than 18pt — only icons, dividers, dot separators | `validate-color-contrast.js` |
| 2 | All status meaning MUST be carried by 2+ channels: color hue + text label, OR color hue + 4px stripe + text label. Never status-by-color-alone | `validate-screen-quality.js` |
| 3 | Brand `#0F3D2E` (dark `#6EE7B7`) is the ONLY brand accent. Status hues live in pills + stripes ONLY, never on chrome (QR hero, FAB, and active tab stay forest-emerald) | `validate-screen-quality.js` (palette warmth) |
| 4 | Status pills MUST be soft-tinted (bg = hue at ~10% alpha, text = full hue) — never solid saturated fills | `validate-screen-quality.js` (status pill style) |
| 5 | Touch targets ≥ 52pt (cards 64pt, FAB 56pt, buttons 48pt minimum) | `mobile-design-philosophy.md` Section 12 |

## When this fits well

- Power Apps / Dynamics 365 / Microsoft-stack inspection apps
- Field-ops apps where the demo audience is enterprise IT / stakeholders (not field workers)
- Apps that need to look polished out-of-the-box for first-run impressions
- Inspection / asset-tracking / equipment apps with status-driven workflows
- ~70% of mobile-app traffic (the new MVP default)

## When this misfits

- True outdoor-only field apps (full sun, full shift) → use `--direction inspection` (dark slate + safety orange)
- Consumer-facing storefronts, boutiques, retail catalogs, or passenger shopping → automatic carve-out exists, use `--direction showcase` (`direction-showcase.md`)
- Long-form content / reading apps → use `--direction product` (editorial typography)
- Apps that need celebration / playful motion → use `--direction product`
- Commercial aviation / airline *operations* apps → carve-out exists, use `--direction airline` (`direction-airline.md`)
