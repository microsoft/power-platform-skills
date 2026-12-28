# `brand/design-system.md` — Schema

This file documents the exact shape of `brand/design-system.md` that `/design-system` generates. Downstream agents/references (`screen-builder`, Tamagui integration, `/preview-screens`) read this file as the visual source of truth.

## Location

```
<project_root>/
├── brand/
│   ├── design-system.md     ← this schema
│   ├── tokens.ts            ← importable Tamagui tokens
│   ├── tokens.dark.ts       ← optional approved custom-dark palette
│   ├── design-system.html   ← visual gallery (optional)
│   └── .history/            ← version snapshots
```

`brand/tokens.dark.ts` is optional, not a prerequisite for default dark mode.
When custom dark is approved, use the named `darkTokens` export and complete
color contract in
[Approved dark palette](./tamagui-integration.md#approved-dark-palette-conditional).
Its presence alone does not authorize wiring it. Refresh and rollback use the
[snapshot contract](./refresh-flow.md#snapshot-contract) to retain exact spec and
token contents plus dark artifact presence/absence and approved selection.

## Full schema

```markdown
# {{App Name}} — Design System
Generated: {{ISO 8601 timestamp}} | Direction: {{inspection | saas | product | hybrid(...)}}

## Brand
- Identity: {{one-line description of app purpose and audience}}
- Voice: {{tone: direct | professional | conversational}}
- References: {{comma-separated reference apps, e.g. "ServiceTitan, Procore, Linear"}}
- Brand notes: {{user's free-text notes, or "none"}}

## Palette
| Token       | Hex       | Usage                   |
|-------------|-----------|-------------------------|
| bg          | {{hex}}   | screen background       |
| surface     | {{hex}}   | cards, inputs, modals   |
| primary     | {{hex}}   | primary CTAs, links     |
| accent      | {{hex}}   | secondary accent        |
| text        | {{hex}}   | body text               |
| text-muted  | {{hex}}   | captions, meta          |
| border      | {{hex}}   | dividers, input borders |

## Status palette
| Token          | Hex       |
|----------------|-----------|
| status-success | {{hex}}   |
| status-warning | {{hex}}   |
| status-danger  | {{hex}}   |
| status-info    | {{hex}}   |

## Typography
| Role     | Family    | Size | Weight | Line | Tracking  |
|----------|-----------|------|--------|------|-----------|
| Display  | {{font}}  | {{}} | {{}}   | {{}} | {{}}      |
| Heading  | {{font}}  | {{}} | {{}}   | {{}} | {{}}      |
| Title    | {{font}}  | {{}} | {{}}   | {{}} | {{}}      |
| Body     | {{font}}  | 16   | 400    | 1.5  | 0         |
| Body-sm  | {{font}}  | 14   | 400    | 1.4  | 0         |
| Caption  | {{font}}  | 12   | 500    | 1.3  | {{}}      |
| Mono     | {{mono}}  | 14   | 400    | 1.4  | 0         |

## Spacing
{{scale: e.g. 4 / 8 / 12 / 16 / 24 / 32 / 48 / 64}}

## Components

### Button
- Primary: bg `accentBase` (`{{primary}}`), text `accentOnAccent` (auto-selected readable foreground — never hardcode white on a light accent), radius `{{md}}`, height `{{48|52}}`px
- Secondary: bg transparent, border 1px `surface3` (`{{border}}`), text `accentDeep` (`{{primary}}`), same radius
- Tertiary: bg transparent, no border, text `accentDeep` (`{{primary}}`), press opacity feedback
- Destructive: bg `statusOverdueBg`, text `statusOverdue` (or a contrast-verified danger pair), same radius — inside `ConfirmDialog`

### Card
- bg: `surface1` (`{{surface}}`)
- border: 1px `surface3` (`{{border}}`) — cards need a visible edge against `surface0` in both light and dark modes
- radius: `{{md}}`px (9px / `rounded-4` to match shared components)
- padding: `{{lg}}`px (`p-4` = 18px)
- shadow: `{{shadow policy — "none" or "shadows.sm from @/tokens" (light mode only)}}`

### Input
- height: `{{48|52}}`px (min 44px)
- border: `{{border style — "1px solid surface3" or "2px accentBase on focus"}}`
- radius: `{{sm}}`px
- focus: `{{focus treatment}}`

### List row
- style: `{{card-with-status-stripe | row-with-chevron | sentence | media-showcase-card}}`
- height: `{{56|64|72}}`px
- status: `{{StatusPill (paired with 4px left stripe for card-with-status-stripe) | plain text label}}`
- chevron: `{{yes | no}}`

### Badge / Status pill
- size: `{{caption}}` font
- bg: `status*Bg` (soft tinted surface from the Host theme)
- text: `status*` (readable foreground from `Status palette`, >= 4.5:1 against `status*Bg`)
- radius: full (pill)

### Iconography
- Set: Ionicons (`@expo/vector-icons` — the only icon family in generated apps)
- Style: `{{outlined | filled}}`
- Size: 20–24px default

## Motion
- Default: {{duration}}ms {{easing}}
- List enter: {{stagger description or "none"}}
- Screen transition: {{description or "default Expo Router"}}
- Forbidden: {{list of forbidden motion patterns}}

## Negatives (HARD RULES for screen-builder)
{{list of forbidden patterns, each prefixed with ✗}}
- ✗ {{forbidden pattern 1}}
- ✗ {{forbidden pattern 2}}
...

## Provenance
- Direction: {{full direction description}}
- Industry: {{industry}} ({{confidence}})
- Brand notes: {{whether applied and to which sections}}
- Generated by: /design-system v0.1
- Source: {{input mode + file/URL if applicable}}
- Confirmed: {{true|false|draft}}
- Locked at: {{ISO timestamp}}
```

## Direction-specific defaults

Every direction's authoritative light **and** dark hex values live in its `## Tokens` table under `references/vibe/direction-<name>.md` (read by `scripts/apply-look.js`). In `withPowerAppsSemanticAliases`:
- `accent` maps to `accentSoft` (soft surface tint — never equal to `primary`, which would make selected rows, avatars, and fallback tiles unreadable).
- `status-success`, `status-warning`, `status-danger`, and `status-info` map to **foreground text** tokens (`statusComplete`, `statusPending`, `statusOverdue`, `statusInProgress`) rendered over the Host's soft `status*Bg` fills — never pastel background hexes.

### Inspection

```markdown
## Palette
| Token       | Hex       | Usage                                    |
|-------------|-----------|------------------------------------------|
| bg          | #F8FAFC   | screen background                        |
| surface     | #FFFFFF   | cards, inputs                            |
| primary     | #B93A08   | primary CTAs, Hero, active tab           |
| accent      | #FFEDD5   | soft tint (selected rows, fallback tiles)|
| text        | #0F172A   | body text                                |
| text-muted  | #475569   | meta, captions                           |
| border      | #CBD5E1   | card borders, dividers                   |

## Status palette
| Token          | Hex       |
|----------------|-----------|
| status-success | #166534   |
| status-warning | #92400E   |
| status-danger  | #B91C1C   |
| status-info    | #1D4ED8   |

## Typography
| Role     | Family | Size | Weight | Line | Tracking |
|----------|--------|------|--------|------|----------|
| Display  | Inter  | 28   | 700    | 1.2  | -0.01em  |
| Heading  | Inter  | 22   | 600    | 1.25 | -0.005em |
| Title    | Inter  | 18   | 600    | 1.3  | 0        |
| Body     | Inter  | 16   | 400    | 1.5  | 0        |
| Body-sm  | Inter  | 14   | 400    | 1.4  | 0        |
| Caption  | Inter  | 12   | 500    | 1.3  | 0.02em   |
| Mono     | monospace | 14 | 400 | 1.4 | 0     |

## Negatives (HARD RULES)
- ✗ No shadows — use border for separation
- ✗ No serif fonts — Inter (and mono for codes) only
- ✗ No decorative motion — functional only (150ms ease-out)
- ✗ No tap targets under 52px (gloved use)
- ✗ No saturated red except status-danger
- ✗ No chevrons on list rows — use status stripes + pills
- ✗ No display serif fonts
```

### SaaS

```markdown
## Palette
| Token       | Hex       | Usage                                    |
|-------------|-----------|------------------------------------------|
| bg          | #F7F8FA   | screen background                        |
| surface     | #FFFFFF   | cards, inputs, sheets                    |
| primary     | #4F46E5   | primary CTAs, Hero, links, active tab    |
| accent      | #EEF2FF   | soft tint (selected rows, fallback tiles)|
| text        | #111827   | body text                                |
| text-muted  | #4B5563   | secondary text                           |
| border      | #E5E7EB   | card borders, dividers, input borders    |

## Status palette
| Token          | Hex       |
|----------------|-----------|
| status-success | #166534   |
| status-warning | #92400E   |
| status-danger  | #B91C1C   |
| status-info    | #1D4ED8   |

## Negatives (HARD RULES)
- ✗ No pill buttons — use standard radius
- ✗ No bold colors outside accent — keep neutral
- ✗ No decorative illustration in UI chrome
- ✗ No unloaded custom fonts — Inter (bundled) unless a font package is approved
- ✗ No heavy card shadows — hairline `surface3` border plus subtle `shadows.sm` only
```

### Product

```markdown
## Palette
| Token       | Hex       | Usage                                    |
|-------------|-----------|------------------------------------------|
| bg          | #FAF8F5   | warm cream background                    |
| surface     | #FFFFFF   | cards, modals                            |
| primary     | #4F6F48   | deep sage primary CTAs, Hero, active tab |
| accent      | #E9EFE6   | soft sage tint (selected rows, fallbacks)|
| text        | #292524   | body text                                |
| text-muted  | #57534E   | secondary text                           |
| border      | #E7E2DA   | subtle card borders and dividers         |

## Status palette
| Token          | Hex       |
|----------------|-----------|
| status-success | #3F6212   |
| status-warning | #92400E   |
| status-danger  | #B42318   |
| status-info    | #1E5A8A   |

## Negatives (HARD RULES)
- ✗ No chevrons on list rows — content-led, not action-led
- ✗ No noisy status badges on every row — reserve `StatusPill` for states needing attention
- ✗ No uppercase labels — sentence case only
- ✗ No cramped density — generous vertical rhythm
- ✗ No unloaded display fonts — use bundled Inter weight/size contrast unless the maker approves installing a display font package
- ✗ No cold utilitarian card styling — warm surfaces and restrained motion
```

## Validation rules

A valid `brand/design-system.md` MUST have:
1. A header with app name and direction
2. `## Palette` with at least 7 tokens (bg, surface, primary, accent, text, text-muted, border)
3. `## Status palette` with 4 tokens
4. `## Typography` with at least 5 roles
5. `## Negatives` with at least 3 rules
6. `## Provenance` with direction and timestamp

Missing sections → skill surfaces error, asks user to re-run.

## How screen-builder uses this file

1. **Mandatory read** — builder MUST read `brand/design-system.md` if it exists in `<working_dir>/brand/`
2. **Token references** — all color/spacing/radius values come from this spec, never hardcoded hex
3. **Negatives are HARD RULES** — any pattern listed in `## Negatives` is forbidden. Violations are build failures.
4. **Typography mapping** — `## Typography` role table maps to Tamagui font tokens ($heading, $body, $mono)
5. **Component shapes** — `## Components` defines the exact shape for buttons, cards, inputs, list rows

## How Tamagui Integration Uses tokens.ts

`brand/tokens.ts` is a plain TypeScript export. `/create-mobile-app` Step 9.2 (screens first) or Step 9b (data model first) and
`/edit-app` Step 5 must follow the authoritative
[`tamagui-integration.md`](./tamagui-integration.md) implementation rather than
maintaining a second config example here:

- **Default dark:** use [Brand Import](./tamagui-integration.md#brand-import).
  Keep Config v5 dark surfaces/text with brand accents/statuses; no dark artifact
  or import is required.
- **Approved custom dark:** also apply
  [Approved dark palette](./tamagui-integration.md#approved-dark-palette-conditional).
  `appDarkTheme` consumes `darkTokens.color`, including approved surfaces/text,
  instead of the base accent-only override.
- **Both branches:** apply
  [Root Provider Wiring](./tamagui-integration.md#root-provider-wiring), mapping
  the resolved `appDarkTheme` into `brandedDarkTheme`. After rollback, choose the
  branch from the restored approved state, not a newer plan or file presence.
