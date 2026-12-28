# Direction: Product

For apps people use by choice, and employee apps that should feel like one. Type-led and warm, with a single muted accent and plenty of space.

## Reference apps

Linear, Notion (consumer side), Spotify, Airbnb, Headspace, Robinhood, Apple Music, Vercel mobile, Mercury, Substack reader

## Gestalt

> "Type and space carry the design. One memorable accent. Restrained motion. The app earns attention by looking earned, not by demanding it."

## Bundle

```yaml
direction: product
surface: editorial
background: warm-cream
palette: cream + sage
typography: large-light-headings + sans-body
heading_font: Inter
body_font: Inter
body_size: 16pt
heading_letter_spacing: -0.02em
list_style: sentence
density: sparse
motion: liberal-tasteful
status_saturation: monochrome-plus-accent
empty_state: type-led
primary_action_shape: pill
primary_action_position: in-flow
accent_color: deep sage
tone: conversational
```

## Tokens

The source for `brand/tokens.ts` (Light) and `brand/tokens.dark.ts` (Dark). Every text, link, button, and status colour here meets WCAG AA on its own surfaces, so check contrast again if you change one.

| Key | Light | Dark | Used for |
|---|---|---|---|
| `bg` | `#FAF8F5` | `#171311` | Screen background |
| `surface` | `#FFFFFF` | `#211C19` | Cards, inputs, sheets |
| `primary` | `#4F6F48` | `#A9C6A1` | Primary buttons, links, active tab |
| `accent` | `#E9EFE6` | `#2F3A2C` | Soft tint: selected rows, photo fallback tiles |
| `text` | `#292524` | `#FAF8F5` | Titles and body |
| `textMuted` | `#57534E` | `#C9C2BA` | Secondary text |
| `border` | `#E7E2DA` | `#3A332E` | Card borders and dividers |
| `statusSuccess` | `#3F6212` | `#BEF264` | Done, active |
| `statusWarning` | `#92400E` | `#FCD34D` | Due soon, waiting |
| `statusDanger` | `#B42318` | `#FDA29B` | Overdue, failed |
| `statusInfo` | `#1E5A8A` | `#A5D0F0` | In progress |

## Visual rules

### Surface
- **Cards:** `surface1` with a quiet `surface3` border and no shadow
- **Sections:** `gap-6` between them. Space, not boxes, separates things
- **Photos:** full width on the few items that have one

### Palette
- **Base:** warm cream in light mode and a rich warm dark in dark mode, from [Tokens](#tokens)
- **One accent:** the primary action and one intentional highlight per screen. Icons and borders stay neutral.
- **Statuses:** `StatusPill`, at most one kind per screen that asks for attention. Say the rest in the row's quiet line.

### Typography
- **Family:** Inter for everything. A display font such as Fraunces suits this look, but only when the maker approves adding the font package; until then a name the app cannot load falls back or fails.
- **Sizes:** body 16pt, secondary 14pt, titles 18–22pt, page titles 28pt
- **Tracking:** slightly tight on titles of 22pt or more
- **Weights:** 400 body, 600 titles
- **Line height:** generous on anything people read, `leading-[26px]` for 16pt text

### Home and list rows

Follow [mobile-design-philosophy.md#home-screen](../../../../shared/references/mobile-design-philosophy.md#home-screen). In this look:

- Lead with spacious typography or progress that shows where the person is (what is next, how far along, or what is waiting — a large typographic metric or `ProgressBar` suits it when there is a goal).
- Rows are a title and one quiet line, with room above and below:

  ```tsx
  <View className="gap-1 py-4 border-b border-surface3">
    <Text className="text-5 font-medium text-left text-text0">{item.title}</Text>
    <Text className="text-3 text-left text-text1" numberOfLines={1}>{item.meta}</Text>
  </View>
  ```

- Add an avatar, icon, or badge only where it helps someone choose

### Empty state
- A large plain headline and one inviting sentence: `"Nothing here yet."` and `"Your first one will show up after you save it."`, then the action

### Error state
- Matter-of-fact and short: `"Couldn't load this. Pull down to try again."`

### Loading
- Lines shaped like the text to come, three pairs at most

### Primary action
- **Shape:** pill, `accentBase` with `accentOnAccent` text
- **Position:** in the flow, after the content it acts on, and on the Home Hero
- **Label:** a little warmer than usual: `"Save this one"`, `"Start your first lesson"`

### Motion
- **Tasteful:** a 250ms fade when a screen opens, height changes that ease, and at most five rows arriving in turn the first time
- **Avoid:** bounce, overshoot, and decorative loops

### Tone
- **Conversational:** `"What do you want to track?"` not `"Enter project name"`
- **No exclamations, no emojis**, unless the brand is playful
- **Sentence case** everywhere

## When this fits well

- Consumer-facing apps
- Premium employee experience (HR onboarding, learning, wellness, internal communications)
- Executive dashboards that need to feel "designed"
- Read-heavy content apps (knowledge base, internal documentation, news)
- Apps where retention and engagement matter
- Brand-led / marketing-adjacent apps

## When this misfits

- Outdoor / field use (low contrast, small accents disappear in sun)
- Data-dense workflows (sparse rhythm wastes screen real estate)
- Compliance / approval workflows (the warmth feels wrong for serious processes)
- Time-pressured operations (decoration slows decision-making)
- Apps where users value efficiency over experience (the design feels precious)
