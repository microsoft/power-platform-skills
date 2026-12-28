# Direction: Polished Inspection

For staff who do hands-on work with equipment, vehicles, sites, or stock: inspections, maintenance, field service, deliveries, and asset tracking. Warm neutral surfaces, a deep forest-emerald accent, clear status, and large tap targets. It looks polished indoors and stays usable with gloves on.

> For full-shift outdoor work in direct sun, pass `--direction inspection` to use the dark slate and safety-orange look instead.

## Reference apps

Microsoft Dynamics 365 Field Service mobile, Salesforce Field Service, ServiceTitan (light theme), Procore (light)

## Gestalt

> "Polished, type-confident, status-loud. Reads as a modern enterprise app in a meeting room and in a warehouse."

## Bundle

```yaml
direction: polished-inspection
surface: warm-neutral-cards
background: warm-neutral (light) / slate-midnight (dark)
palette: warm-neutral + deep-forest-emerald
typography: sans-only
heading_font: Inter
body_font: Inter
body_size_min: 16pt
list_style: card-with-status-stripe
density: comfortable
motion: functional-only
status_saturation: full
status_pill_style: soft-tint-bg-with-full-hue-text
empty_state: icon-sentence-bigbutton
primary_action_shape: rectangular-bottom-pinned
primary_action_min_height: 48pt
accent_color: deep-forest-emerald
secondary_accents: none (status colors carry operational meaning only)
tone: professional-calm
```

## Tokens

The source for `brand/tokens.ts` (Light) and `brand/tokens.dark.ts` (Dark). Every text, link, button, and status colour here meets WCAG AA on its own surfaces, so check contrast again if you change one.

| Key | Light | Dark | Used for |
|---|---|---|---|
| `bg` | `#F7F7F5` | `#0C1418` | Screen background |
| `surface` | `#FFFFFF` | `#141F25` | Cards, inputs, sheets |
| `primary` | `#0F3D2E` | `#6EE7B7` | Primary buttons, links, active tab |
| `accent` | `#E3EFE9` | `#16352B` | Soft tint: selected rows, photo fallback tiles |
| `text` | `#0F172A` | `#F1F5F9` | Titles and body |
| `textMuted` | `#475569` | `#B4C0CC` | Secondary text |
| `border` | `#E5E7EB` | `#26353E` | Card borders and dividers |
| `statusSuccess` | `#0F5132` | `#6EE7B7` | Done, active |
| `statusWarning` | `#92400E` | `#FCD34D` | Due soon, waiting |
| `statusDanger` | `#C81E1E` | `#FCA5A5` | Overdue, failed |
| `statusInfo` | `#0067B8` | `#93C5FD` | In progress |

## Visual rules

### Surface
- **Cards:** `surface` fill with a 1px `border` hairline on the `bg` canvas. No heavy shadows.
- **Card spacing:** `gap-3` between cards, comfortable rather than crammed.

### Palette
- **Brand primary:** the primary action, the active tab, selected filters, links, and an optional compact scan/action bar when hands-on work starts from one action. Nothing else.
- **Status colors:** pills and stripes only.
- **No decorative colors.** Every color carries meaning.

### Typography
- **Family:** Inter. No serifs and no display fonts.
- **Sizes:** body at least 16pt, titles 18-22pt, page titles 28pt.
- **Weight:** 400 body, 600 titles, 700 page headers.
- **Line height:** 1.5 body, 1.25 titles.
- **Numerals:** tabular for counts and times.
- **Status case:** sentence case ("In progress"), never uppercase.

### Home and list rows

Follow [mobile-design-philosophy.md#home-screen](../../../../shared/references/mobile-design-philosophy.md#home-screen). In this direction:

- Keep the opening compact so real work sits in the first viewport: when scanning a tag starts the job, a slim 1-row scan action bar leads cleanly into search, one `MetricPill` filter strip, and items needing attention.
- Rows are cards with a 4px status stripe: title left, the matching `StatusPill` right, supporting facts on the second line. The stripe lets people scan a long list; the pill says what it means.
- When the entity has an image field, add a `64×64` thumbnail, or a full-width photo on the few items that need attention.
- Let long names wrap to a second line instead of cutting them short.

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
  <View className="flex-1 gap-2 p-3">
    <View className="flex-row items-start gap-2">
      <Text className="flex-1 text-5 font-semibold text-left text-text0">{item.title}</Text>
      <StatusPill status={item.status} />
    </View>
    <Text className="text-3 text-left text-text1">{item.meta}</Text>
  </View>
</View>
```

- The whole card is the tap target, at least 64pt tall.

### Status pills (soft-tinted)

Use the Host's semantic pairs (`statusCompleteBg`/`statusComplete`, `statusInProgressBg`/`statusInProgress`, `statusPendingBg`/`statusPending`, `statusOverdueBg`/`statusOverdue`). Sentence-case label, weight 600.

### Primary action
- One rectangular button, full width and 48–52pt tall, pinned to the bottom or placed directly after the item it acts on.
- Label: verb and object, such as `"Start inspection"`, `"Mark complete"`, or `"Log issue"`. Never `"Submit"` or `"OK"`.

### Empty state
- Medium Ionicon (size 48), one 16pt sentence, and the action that fills it.
- Sentence case: `"No inspections yet"`, not `"NO RECORDS FOUND"`.

### Loading
- Solid skeleton blocks that match the card shape, 3-5 of them. No shimmer.

### Motion
- **Functional only:** skeletons while loading, press feedback, and a 200ms fade when a screen opens.
- No parallax, no celebration, no list stagger.

### Tone
- **Professional, sentence case:** `"Overdue"`, `"In progress"`.
- **No exclamation marks:** `"Inspection saved"`.
- **Errors are statements, not apologies:** `"Couldn't sync. Tap to retry."`

## Hard rules

The owning mobile workflow checks these with the contrast and screen-quality validators.

| # | Rule | Enforced by |
|---|---|---|
| 1 | Icon-only grays (`#9e9ea0`) never color text smaller than 18pt | `validate-color-contrast.js` |
| 2 | Status always uses a second cue: a text label, or a stripe with a text label. Never color alone | `validate-screen-quality.js` |
| 3 | The brand accent is the only accent. Status hues stay in pills and stripes, never on navigation or buttons | `validate-screen-quality.js` (palette warmth) |
| 4 | Status pills are soft-tinted, never solid saturated fills | `validate-screen-quality.js` (status pill style) |
| 5 | Touch targets are at least 48pt (cards 64pt, FAB 56pt) | `mobile-design-philosophy.md` Section 12 |

## When this fits well

- Inspection, maintenance, field-service, delivery, warehouse, and asset-tracking apps
- Work driven by status, due dates, and evidence
- Apps shown to office stakeholders and used by people on site

## When this misfits

[Choosing a default](./design-directions.md#choosing-a-default) routes these elsewhere:

- Requests, approvals, customers, money, or projects → `saas`
- Learning, wellness, or personal progress → `product`
- Customers browsing or buying → `showcase`
- Airline operations → `airline`
- Full-shift outdoor work → `--direction inspection`
