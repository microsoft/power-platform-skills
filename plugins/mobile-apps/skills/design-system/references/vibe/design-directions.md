# Design directions

The looks an app can have. Each is one file, `direction-<name>.md`, with a `## Bundle` of choices (shape, density, rows, tone) and a `## Tokens` table of light and dark colours.
`scripts/apply-look.js --direction <name>` writes the colours, wires them into the app, and copies the bundle into the plan, where builders read it. So one choice by the maker settles about thirty small ones the same way on every screen.

| Look | In a phrase | Rows | Density | Main button |
|---|---|---|---|---|
| [`saas`](./direction-saas.md) | Familiar and professional, cool grey and indigo | Row with a chevron | Comfortable | Rectangular |
| [`polished-inspection`](./direction-polished-inspection.md) | Calm and exact, warm neutral and forest green | Card with a status stripe | Comfortable | Rectangular, 48pt |
| [`showcase`](./direction-showcase.md) | Pictures first, porcelain and navy | Photo card | Comfortable | Rounded |
| [`product`](./direction-product.md) | Warm and roomy, cream and sage | Title with one quiet line | Sparse | Pill |
| [`airline`](./direction-airline.md) | Crisp and signal-rich, white and aviation blue | Row with a chevron | Comfortable | Rectangular, pinned |
| [`inspection`](./direction-inspection.md) | High contrast for the outdoors, slate and safety orange | Card with a status stripe | Dense | Rectangular, 56pt |

## Choosing a default

Used when the maker gives no brand or style input, and to pick which card the style picker recommends.
Match who uses the app and what they do in it, not words that happen to appear in the brief: a training "catalog" is not a shop, and a "menu" can be a settings list.
Take the first row that fits. The maker's answer to the look question settles a close call: Playful leans to `product`, Minimal to `saas`.

| Who uses it, and for what | Direction |
|---|---|
| Customers, members, or guests choose items mainly by how they look, then buy, book, or reserve them | [`showcase`](./direction-showcase.md) |
| Airline staff run flights, aircraft, or ground operations | [`airline`](./direction-airline.md) |
| Staff do hands-on work with equipment, vehicles, sites, or stock | [`polished-inspection`](./direction-polished-inspection.md) |
| People follow their own learning, health, progress, or interests, or choose to use the app rather than having to | [`product`](./direction-product.md) |
| Staff handle requests, approvals, cases, customers, patients, money, people, or projects; and any brief that fits no other row | [`saas`](./direction-saas.md) |

`inspection` (slate and safety orange) is never a default. It is for full-shift outdoor work and is chosen with `--direction inspection`.

## Domain brand accent (`--primary`)

To keep apps in the same direction bucket from sharing an identical accent colour, pick a domain-fitting `primaryColor` hex and pass it to `apply-look.js --direction <name> --primary '<hex>'` (which auto-adjusts light/dark WCAG AA contrast and subtly tints canvas/border neutrals). Use the maker's explicit brand hex whenever they give one; otherwise choose from:

| Domain mood | Suggested `primaryColor` |
|---|---|
| Food, dining, hospitality, culinary | `#C2410C` (terracotta) |
| Health, wellness, care, sustainability | `#0F766E` (deep teal) |
| Retail, luxury, travel storefront, lifestyle | `#6B21A8` (plum) or `#0F2A4A` (navy) |
| Workspace, scheduling, finance, IT, enterprise | `#1D4ED8` (cobalt) or `#4338CA` (indigo) |
| Field operations, logistics, fleet, maintenance | `#0F5132` (emerald) or `#B45309` (amber-ochre) |
| Learning, events, creative, community | `#7E22CE` (violet) or `#BE185D` (berry) |

Leave `primaryColor` empty only when the direction's own default primary already fits best.

## Three cards

What the style picker shows. The recommended look comes first, then the two that differ from it most while still suiting the same people:

| Recommended | Beside it |
|---|---|
| `showcase` | `product`, `saas` |
| `airline` | `polished-inspection`, `saas` |
| `polished-inspection` | `saas`, `inspection` |
| `product` | `showcase`, `saas` |
| `saas` | `product`, `polished-inspection` |
| `inspection` | `polished-inspection`, `saas` |

## Mixing two looks

Most apps fit one look. When a maker wants parts of two, such as Product's calm with Inspection's density, start from the look whose colours and type they want and change only the parts they named:

```
Hybrid = product, with inspection.{density, list_style}
```

Record the mix in the plan (`Picked: Hybrid (product, with inspection's density)`), so later screens follow it.

## When to skip this

The maker has a brand book or a design system. Use its colours on the nearest look: `apply-look.js --direction <name> --primary '<hex>'`.
