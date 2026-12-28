# Direction: Inspection

For field, ops, and outdoor apps. Built so a technician with gloves on, in sunlight, can find what they need at a glance and tap large targets without precision.

## Reference apps

Uber Driver, Lyft Driver, ServiceTitan, Procore, Field Service Lightning, Square for Restaurants, Toast POS, Domino's Driver

## Gestalt

> "Glance first, tap second. Status carries meaning. Outdoor-readable. No decoration that distracts from the job."

## Bundle

```yaml
direction: inspection
surface: strong-cards
background: slate
palette: slate + safety-orange
typography: sans-only
heading_font: Inter
body_font: Inter
body_size_min: 16pt
list_style: card-with-status-stripe
density: comfortable-to-dense
motion: none
status_saturation: full
empty_state: icon-sentence-bigbutton
primary_action_shape: rectangular-bottom-pinned
primary_action_min_height: 56pt
accent_color: safety-orange
tone: direct
```

## Tokens

The source for `brand/tokens.ts` (Light) and `brand/tokens.dark.ts` (Dark). Every text, link, button, and status colour here meets WCAG AA on its own surfaces, so check contrast again if you change one.

| Key | Light | Dark | Used for |
|---|---|---|---|
| `bg` | `#F8FAFC` | `#0F172A` | Screen background |
| `surface` | `#FFFFFF` | `#1B2638` | Cards, inputs, sheets |
| `primary` | `#B93A08` | `#FF9D4D` | Primary buttons, links, active tab |
| `accent` | `#FFEDD5` | `#46301F` | Soft tint: selected rows, photo fallback tiles |
| `text` | `#0F172A` | `#F8FAFC` | Titles and body |
| `textMuted` | `#475569` | `#CBD5E1` | Secondary text |
| `border` | `#CBD5E1` | `#41506A` | Card borders and dividers, stronger than other looks so edges hold in sunlight |
| `statusSuccess` | `#166534` | `#86EFAC` | Done |
| `statusWarning` | `#92400E` | `#FCD34D` | Open, due soon |
| `statusDanger` | `#B91C1C` | `#FCA5A5` | Overdue, critical |
| `statusInfo` | `#1D4ED8` | `#93C5FD` | In progress |

## Visual rules

### Surface
- **Background:** slate, light or dark with the phone's setting. People working in bright sun usually read light mode better, and night shifts dark
- **Cards:** `surface1` with a `surface3` border and a 4px **left status stripe** (colour = status meaning)
- **No shadows** — they wash out in sunlight; the border does the work
- **Card spacing:** `gap-3` (13px) — tight enough to fit 6+ items above the fold

### Palette
- **From [Tokens](#tokens):** slate, with one safety-orange accent
- **Statuses** use the theme's own pairs, on stripes and pills only
- **No decorative colours.** Every colour carries meaning.

### Typography
- **Family:** Inter only (or Roboto on Android-first apps) — never serifs, never display fonts
- **Sizes:** body min 16pt, titles 20–28pt, page titles 32pt
- **Weight:** 400 body, 600 titles, 700 page headers, 600 numerals (data)
- **Line-height:** 1.5 body (readable in motion), 1.2 titles
- **Numerals:** tabular for IDs, timestamps, counts (`fontVariant: ['tabular-nums']`)
- **No italics** — hard to read in sun

### List rows
- **Card with status stripe:**
  ```tsx
  <View className="flex-row overflow-hidden rounded-4 border bg-surface1 border-surface3">
    <View className={`w-[4px] ${late ? 'bg-statusOverdue' : 'bg-statusInProgress'}`} />
    <View className="flex-1 gap-2 p-4">
      <View className="flex-row items-start gap-2">
        <Text className="flex-1 text-5 font-bold text-left text-text0" numberOfLines={2}>{item.title}</Text>
        <StatusPill status={late ? 'overdue' : 'in-progress'} />
      </View>
      <Text className="text-3 text-left text-text1">{item.meta}</Text>
    </View>
  </View>
  ```
- 4px left bar = the most important affordance (color-coded status)
- Title left, the matching `StatusPill` right, meta on the second line
- Tap target: entire card, 64pt+ tall

### Empty state
- An icon at top
- One-line explanation in 17pt
- Big primary action button below (full-width or near-full)
- `<EmptyState icon="clipboard-outline" title="No jobs assigned today" message="New ones show here as they are assigned." actionLabel="Refresh" onAction={refetch} />`

### Error state
- Inline above retry button (never `Alert.alert()`)
- Copy: `"Couldn't load jobs. Pull down to retry."` — direct, not apologetic

### Loading
- Solid skeleton blocks matching card shape (NOT shimmer — too distracting outdoors)
- 3–5 cards visible

### Primary action
- Bottom-pinned (above safe-area inset)
- Min 56pt tall, full-width with `px-4`
- Colour: `accentBase` with `accentOnAccent` text
- Label: action verb + object — `"Start inspection"`, `"Mark complete"`, `"Skip job"` — never `"Submit"` / `"OK"`

### Motion
- **None.** No fade-in, no stagger, no parallax. Cards appear instantly.
- One exception: a press state on tappable cards

### Status pills
- `StatusPill` from `@/components`, whose colours stay readable in both modes
- One or two plain words, sized for readability at arm's length

### Tone
- **Direct, not polite:** `"Skip"` not `"Skip this one"`, `"Done"` not `"Mark as completed"`
- **No jargon:** `"3 jobs left"` not `"3 records pending"`
- **Errors are statements of fact:** `"No connection"` not `"We're sorry, your connection appears to have been lost"`

## When this fits well

- 50+ items per shift to triage
- Hands-busy operators
- Time-pressured workflows (every screen has a clear next action)
- Outdoor or moving-vehicle use
- Status changes are the primary user action

## When this misfits

- Consumer-facing (looks alarming with all the saturated colors)
- Long-form content (line height too tight for paragraphs)
- Low-frequency interactions (the urgency feels overwrought)
- Quiet contemplative tools (this is not a meditation app)
