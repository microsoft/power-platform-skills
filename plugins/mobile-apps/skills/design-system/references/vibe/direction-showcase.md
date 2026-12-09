# Direction: Showcase (Visual Catalog & Boutique)

For passenger-facing, customer-facing, and retail/boutique catalog apps where **visual product browsing, warmth, clarity, and effortless ordering** are the product. Designed for clean editorial aesthetics, generous whitespace, real product photography, and WCAG AA accessibility in both light and dark modes.

## Reference apps

Apple Store, Aesop, Rimowa, British Airways High Life Shop, Airbnb Experiences, Aesop/Sephora mobile catalog, Glossier

## Gestalt

> "Warm, calm, visual-first. The products are the hero — real imagery, crisp price & savings hierarchy, effortless filtering, and zero enterprise dashboard clutter."

## Bundle

```yaml
direction: showcase
surface: warm-porcelain-cards
background: light-default (warm porcelain #F7F6F2 light / cabin midnight #0A1220 dark)
palette: warm-porcelain + deep-editorial-navy
typography: sans-clean
heading_font: Inter
body_font: Inter
body_size: 15pt
list_style: media-showcase-card
density: comfortable
motion: subtle
status_saturation: soft-tinted
empty_state: centered-icon-headline-cta
primary_action_shape: rounded-full-width-or-inline-stepper
primary_action_min_height: 44pt
accent_color: deep-editorial-navy (#0F2A4A light / #8AB8FF dark)
tone: warm-welcoming
```

## Visual rules

### Surface & Palette (wired via `createPowerAppsTamaguiConfig` + `withPowerAppsSemanticAliases`)

- **Light theme ("Daylight"):**
  - `surface0` (`bg`): `#F7F6F2` — warm porcelain canvas (never sterile `#F3F4F6` gray)
  - `surface1` (`surface`): `#FFFFFF` — crisp elevated product cards with 1px `surface3` (`#E2E6EC`) border
  - `accentBase` (`primary`): `#0F2A4A` — deep editorial navy; `accentOnAccent`: `#FFFFFF`
  - `accentSoft` (`accent`): `#EBF1F8` — soft tint for image fallback tiles and selected states
  - `text0`: `#0F172A`, `text1`: `#475569` — high-contrast slate ink (WCAG AA 4.5:1+)
  - Status pairs: `statusComplete` `#166534`, `statusPending` `#9A5B13`, `statusOverdue` `#B91C1C`
- **Dark theme ("Night / Dim Cabin"):**
  - `surface0` (`bg`): `#0A1220`, `surface1` (`surface`): `#131F33`, `surface3` (`border`): `#243550`
  - `accentBase` (`primary`): `#8AB8FF`, `accentOnAccent`: `#081526`, `accentSoft`: `#1B2E4B`
  - `text0`: `#F8FAFC`, `text1`: `#CBD5E1`

### Product-First Home Layout (`visual-catalog-home`)

- **Show real products above the fold.** Never burn the first viewport on 3 operational KPI counters (`Total Items`, `Orders`, `Avg Savings`) or generic CRUD tables.
- Home top-to-bottom rhythm:
  1. Compact brand header with context eyebrow (e.g. flight & seat), title, and optional accessibility/comfort toggles (`Aa` text size + light/dark mode switch, ≥44×44pt).
  2. Compact welcome / value-proposition banner (`bg-accentBase text-accentOnAccent rounded-4 p-4`) — concise 2-line promise, no clutter.
  3. Search bar (`Input` from `tamagui`) + currency/sort selector when relevant + horizontal category filter pills (`All`, category 1, category 2, category 3).
  4. **Horizontal Featured Spotlight carousel** (`width: 256` compact `media-showcase-card` items) visible right in the first viewport.
  5. Full browsable collection below + sticky bottom **View Bag** summary bar whenever `bagCount > 0`.

### Visual Product Cards (`media-showcase-card`)

- **Real imagery with graceful offline fallback:** Every product card renders a full-width top image banner (`height: 132–168`, `resizeMode="cover"`) with `onError` falling back cleanly to a tinted `bg-accentSoft` tile showing a domain `Ionicons` icon + brand name — never a broken image icon and never bare 48px icon squares as the default for physical goods.
- **Overlaid top badges:** Compact duty-free/exclusive badge (`bg-accentBase text-accentOnAccent`) top-left; compliance/highlight chip (e.g. `100ml OK`) top-right when relevant.
- **Clean card body (`@tamagui/tailwind`):**
  - Uppercase muted brand eyebrow left + soft-tinted stock pill right (`On Board` / `Only 2 left`).
  - Left-aligned bold product title (`text-left` explicitly set when inside `<Pressable>` so web `<button>` never centers text).
  - Concise 2-line description on full cards.
  - Price row: bold primary price + strikethrough retail price + savings tag (`-24% Duty-Free`).
  - Inline accessible `Button` (`height={44}`, `bg="accentBase"`, `color="accentOnAccent"`) that transforms into a `- / qty in bag / +` stepper once added.

### Authoring & Accessibility (Tamagui v3 + `@tamagui/tailwind`)

- Style every screen and card with literal `className` utilities on `View` and `Text` from `@tamagui/tailwind`, keeping Tamagui v3 `Button`, `Input`, and `Sheet` for interactive controls.
- Use WAI-ARIA props (`aria-label`, `role`, `aria-live`) on Tamagui v3 elements; use `text-left` on `<Text>` inside `<Pressable>`.
- Keep bottom tab bar height generous (`height: 68, paddingBottom: 10, paddingTop: 6`) with concise 1-word labels (`Boutique`, `Categories`, `Bag`) so labels never truncate or clip.
- Never wrap a second `<PortalProvider shouldAddRootHost>` inside `TamaguiProvider` from `'tamagui'` or `PowerAppsProvider`.

## Negatives — HARD RULES

- **NEVER** render physical retail/boutique products as bare 48px icon squares without product photography (with `onError` fallback).
- **NEVER** put operational KPI stat-tile rows (`On Board: 11`, `Orders: 1`, `Avg Savings`) above the fold on a shopping/showcase Home screen.
- **NEVER** apply 4px left field-ops status stripes to retail product cards.
- **NEVER** use raw React Native `accessibilityLabel`/`accessibilityRole` on Tamagui v3 web elements — use `aria-label`/`role`/`aria-live`.
- **NEVER** use bare numeric `lineHeight >= 4` on Tamagui v3 text components — use `"20px"` or `leading-[20px]`.

## When to use this direction

- Passenger, customer, or employee-facing product catalogs, boutiques, storefronts, in-flight duty-free shops, merchandise, beauty, watches, travel accessories, menus, or visual showcases.

## When NOT to use this direction

- Equipment maintenance, safety audits, field inspections, work orders, or airline ground-ops — use `direction-polished-inspection.md` or `direction-airline.md`.
