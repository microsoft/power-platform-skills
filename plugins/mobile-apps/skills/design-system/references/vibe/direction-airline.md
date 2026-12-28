# Direction: Airline

Commercial-aviation brand language. Deep navy + crisp white surfaces + high-visibility status — the look of carrier mobile apps (Delta, United, Lufthansa, ANA) and ground-operations tools that read as both branded and operationally serious.

## Reference apps

Delta, United, American Airlines, Lufthansa, ANA, British Airways apps; airline crew and ground-ops apps; Boeing/Airbus operator portals.

## Gestalt

> "Confident, calm, signal-rich. Navy carries the brand; status colors stay loud so the eye finds what's wrong in <1s. No decorative chrome: the live status is the point."

## Bundle

```yaml
direction: airline
surface: clean-light
background: white
palette: deep-aviation-blue + cool-gray
typography: sans-only
heading_font: Inter
body_font: Inter
body_size: 15pt
list_style: row-with-chevron
density: comfortable
motion: subtle
status_saturation: hi-vis
empty_state: icon-explanation-action
primary_action_shape: rectangular
primary_action_position: bottom-pinned-or-in-flow
accent_color: deep-aviation-blue
tone: branded-operational
```

## Tokens

The source for `brand/tokens.ts` (Light) and `brand/tokens.dark.ts` (Dark). Every text, link, button, and status colour here meets WCAG AA on its own surfaces, so check contrast again if you change one.

| Key | Light | Dark | Used for |
|---|---|---|---|
| `bg` | `#FFFFFF` | `#0B1420` | Screen background |
| `surface` | `#F4F6F9` | `#121E2D` | Cards, inputs, sheets |
| `primary` | `#0A4F8F` | `#8CC2F2` | Primary buttons, links, active tab |
| `accent` | `#D6E4F2` | `#1B3550` | Soft tint: selected rows, photo fallback tiles |
| `text` | `#0F172A` | `#F4F7FB` | Titles and body |
| `textMuted` | `#475569` | `#BAC6D4` | Secondary text |
| `border` | `#C9D0DA` | `#2A3B50` | Card borders and dividers |
| `statusSuccess` | `#0B6A0B` | `#86EFAC` | Done, active |
| `statusWarning` | `#8A3707` | `#FDBA74` | Due soon, waiting |
| `statusDanger` | `#B42525` | `#FCA5A5` | Overdue, failed |
| `statusInfo` | `#0A4F8F` | `#8CC2F2` | In progress |

## Visual rules

### Surface
- **Page:** plain white in light mode, the canvas carriers brand with
- **Cards:** `surface1` with a 1px `surface3` border and no shadow

### Palette
- **Accent:** primary buttons, the active tab, links, and the focal operational highlight.
- **Statuses:** `StatusPill`, with an icon or a word beside the colour. People on the ramp glance for a second or two, so the words are short: "Delayed 20m", "Boarding"

### Typography
- **Family:** Inter
- **Sizes:** body 15–16pt, titles 18–22pt, page titles 28pt
- **Numerals:** tabular for flight times, gates, and durations

### Home and list rows

Follow [mobile-design-philosophy.md#home-screen](../../../../shared/references/mobile-design-philosophy.md#home-screen). In this look:

- Lead with the flight, aircraft, or turnaround that needs this person next, with the time that matters largest.
- Rows are at least 56pt tall. First line: the flight number or record. Second line: route, gate, or what changed.
- A status or a chevron at the end, not both.

### Primary action
- One per screen: on the Hero, or pinned to the bottom of a long task
- Rectangular, 48pt or taller

### Empty and error states
- `EmptyState` and `ErrorState`, with one line of explanation and one action

### Loading
- `LoadingState`, with nothing livelier than a gentle pulse

## Motion

- A short fade when a screen opens. No stagger, and no counters that roll.

## Negatives (hard rules)

- **NEVER** use orange as the primary or accent colour: here it means "attention".
- **NEVER** put shadows on cards. A hairline border is the edge.
- **NEVER** use stack-only navigation when people move between three or more areas all day. Use bottom tabs.

## When to use this direction

- App brief describes commercial-aviation **operations**: `aircraft`, `carrier`, `pilot`, `cabin crew`, `boarding`, `departure`, `tarmac`, `turnaround`, `ground ops`, or flight-crew maintenance/inspections.
- App audience is commercial-aviation operators, ground crew, pilots, cabin crew, or airline back-office staff.
- App brand should read as carrier-affiliated rather than generic field-ops or generic SaaS.

## When NOT to use this direction

- Apps where passengers browse or buy → `showcase`.
- Hobby flying and flight schools → `product`.
- Drone operations → `polished-inspection`.
