# Direction: Showcase

For apps where customers, members, or guests choose items mainly by how they look, then buy, book, or reserve them. Clean editorial look, generous whitespace, real photography, and one clear action.

## Reference apps

Apple Store, Aesop, Airbnb Experiences, Sephora, Glossier

## Gestalt

> "Warm, calm, visual-first. The items are the hero: real imagery, the facts that decide the choice, and no dashboard clutter."

## Bundle

```yaml
direction: showcase
surface: warm-porcelain-cards
background: warm-porcelain (light) / midnight-navy (dark)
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
accent_color: deep-editorial-navy
tone: warm-welcoming
```

## Tokens

The source for `brand/tokens.ts` (Light) and `brand/tokens.dark.ts` (Dark). Every text, link, button, and status colour here meets WCAG AA on its own surfaces, so check contrast again if you change one.

| Key | Light | Dark | Used for |
|---|---|---|---|
| `bg` | `#F7F6F2` | `#0A1220` | Screen background |
| `surface` | `#FFFFFF` | `#121D30` | Cards, inputs, sheets |
| `primary` | `#0F2A4A` | `#8AB8FF` | Primary buttons, links, active tab |
| `accent` | `#EBF1F8` | `#1B2E4B` | Soft tint: selected rows, photo fallback tiles |
| `text` | `#0F172A` | `#F8FAFC` | Titles and body |
| `textMuted` | `#475569` | `#CBD5E1` | Secondary text |
| `border` | `#E2E6EC` | `#243550` | Card borders and dividers |
| `statusSuccess` | `#166534` | `#86EFAC` | Done, active |
| `statusWarning` | `#92400E` | `#FCD34D` | Due soon, waiting |
| `statusDanger` | `#B91C1C` | `#FCA5A5` | Overdue, failed |
| `statusInfo` | `#1D4ED8` | `#93C5FD` | In progress |

## Visual rules

### Home (`visual-catalog-home`)

Follow [mobile-design-philosophy.md#home-screen](../../../../shared/references/mobile-design-philosophy.md#home-screen). In this direction:

- Let the items lead: an optional concise editorial banner or straight into search and category pills using the categories in the brief.
- A short `ScrollRow` of suggested items (`media-showcase-card`, `itemWidth={260}`) starts in the first view, and the full collection follows.
- Once something is selected, a summary bar at the bottom shows what and how many, with the next step.
- No counts or totals above the collection.

### Item cards (`media-showcase-card`)

- **Image:** full width at the top (`height: 132–168`, `resizeMode="cover"`). `onError`, or a missing photo, shows a tinted `bg-accentSoft` tile with an icon for that kind of item. Never a broken image.
- **Badge:** at most one or two overlaid badges, and only for facts in the data, such as "New" or "2 left".
- **Body:** optional small category label, a bold left-aligned title (`text-left` inside `<Pressable>`, because a web `<button>` centers text), and the one or two facts that decide the choice, such as price, time, or availability.
- **Action:** an inline 44pt+ `Button` in the brief's own words. When people pick a quantity, it becomes a minus, count, and plus stepper after the first tap.

### Authoring and accessibility (Tamagui v3 and `@tamagui/tailwind`)

- Style screens and cards with literal `className` utilities on `View` and `Text`, and keep Tamagui `Button`, `Input`, and `Sheet` for controls.
- Use `aria-label`, `role`, and `aria-live` on Tamagui elements.
- Never wrap a second `<PortalProvider shouldAddRootHost>` inside `TamaguiProvider` from `'tamagui'` or `PowerAppsProvider`.

## Negatives (hard rules)

- **NEVER** show items people choose by appearance as bare 48px icon squares when the data has photos.
- **NEVER** put operational counts above the collection.
- **NEVER** use status stripes on item cards.
- **NEVER** invent prices, discounts, stock levels, or badges that the data does not hold.
- **NEVER** use bare numeric `lineHeight >= 4` on Tamagui v3 text; use `"20px"` or `leading-[20px]`.

## When this fits well

- Shops, menus, rentals, experiences, properties, collections, and other catalogs that people browse by picture

## When this misfits

- Staff managing stock, orders, or prices → `polished-inspection` or `saas`
- Reading-led content such as courses or articles → `product`
