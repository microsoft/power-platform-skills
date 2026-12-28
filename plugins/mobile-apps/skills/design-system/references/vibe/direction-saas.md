# Direction: SaaS

The default productivity look. Familiar, professional, the look people inside an org expect from internal tools. Microsoft 365 / Asana / Salesforce family resemblance.

## Reference apps

Microsoft Teams mobile, Asana, Slack, Salesforce mobile, Notion (the trustworthy default), GitHub mobile, Jira mobile, Monday.com

## Gestalt

> "Trustworthy, predictable, doesn't surprise. Looks like every other internal tool you use — and that's the point."

## Bundle

```yaml
direction: saas
surface: subtle-depth
background: cool-gray
palette: cool-gray + indigo
typography: sans-only
heading_font: Inter
body_font: Inter
body_size: 15pt
list_style: row-with-chevron
density: comfortable
motion: subtle
status_saturation: desaturated
empty_state: icon-explanation-ghostbutton
primary_action_shape: rectangular
primary_action_position: in-flow
accent_color: indigo
tone: professional
```

## Tokens

The source for `brand/tokens.ts` (Light) and `brand/tokens.dark.ts` (Dark). Every text, link, button, and status colour here meets WCAG AA on its own surfaces, so check contrast again if you change one.

| Key | Light | Dark | Used for |
|---|---|---|---|
| `bg` | `#F7F8FA` | `#0F1117` | Screen background |
| `surface` | `#FFFFFF` | `#181B23` | Cards, inputs, sheets |
| `primary` | `#4F46E5` | `#A5B4FC` | Primary buttons, links, active tab |
| `accent` | `#EEF2FF` | `#272B45` | Soft tint: selected rows, photo fallback tiles |
| `text` | `#111827` | `#F3F4F6` | Titles and body |
| `textMuted` | `#4B5563` | `#B6BCC8` | Secondary text |
| `border` | `#E5E7EB` | `#2F3541` | Card borders and dividers |
| `statusSuccess` | `#166534` | `#86EFAC` | Done, active |
| `statusWarning` | `#92400E` | `#FCD34D` | Due soon, waiting |
| `statusDanger` | `#B91C1C` | `#FCA5A5` | Overdue, failed |
| `statusInfo` | `#1D4ED8` | `#93C5FD` | In progress |

## Visual rules

### Surface
- **Cards:** `surface1` with a 1px `surface3` border, plus `shadows.sm` on raised ones
- **Rows:** a hairline `surface3` divider between them, not a full border around each
- **Spacing:** `gap-3` between cards, `gap-5` between sections

### Palette
- **Base:** cool gray, from [Tokens](#tokens)
- **Accent:** primary buttons, the active tab, links, unread badges, and at most one focal highlight when a screen calls for it. Card edges and ordinary icons stay neutral.
- **Statuses:** `StatusPill`, a soft tint with darker text of the same hue. Never white on a strong fill, which looks alarming in an office tool.

### Typography
- **Family:** Inter
- **Sizes:** body 15pt, secondary 13–14pt, titles 16–22pt, page titles 28pt
- **Weights:** 400 body, 600 titles, 700 page headers
- **Numerals:** proportional, tabular only in tables

### Home and list rows

Follow [mobile-design-philosophy.md#home-screen](../../../../shared/references/mobile-design-philosophy.md#home-screen). In this look:

- Lead directly with what needs action (a clean timeline, active queue, or compact summary) and put status counts in one `MetricPill` row only when people filter by status.
- Rows are avatar or icon, title and one line of facts, status, then a chevron, at least 56pt tall:

  ```tsx
  <View className="flex-row items-center gap-3 py-3 border-b border-surface3">
    <AvatarInitials name={item.requester} size="sm" />
    <View className="flex-1 gap-1">
      <Text className="text-5 font-medium text-left text-text0" numberOfLines={1}>{item.title}</Text>
      <Text className="text-3 text-left text-text1" numberOfLines={1}>{item.requester} · {item.when}</Text>
    </View>
    <StatusPill status={item.status} />
    <Ionicons name="chevron-forward" size={16} color={theme.text1.val} />
  </View>
  ```

### Empty state
- `EmptyState` with a muted icon, one sentence, and an outlined button such as "Create project"

### Error state
- `ErrorState`, professional and short: `"Couldn't load projects. Try again."`

### Loading
- `LoadingState`: 3–4 row skeletons that match the content

### Primary action
- **Position:** on the Home Hero, as a labelled button on a list, or at the end of a form
- **Shape:** rectangular, `accentBase` with `accentOnAccent` text
- **Label:** `"Save changes"`, `"Create project"`, `"Send for approval"`

### Motion
- **Subtle:** a 200ms fade when a screen opens, and a press state on rows
- No stagger, no spring, no parallax

### Tone
- **Professional, not stiff:** `"Couldn't load projects"` not `"Failed to retrieve project list"`
- **Action-specific labels:** never `"Submit"` / `"OK"` / `"Continue"` alone
- **No emojis, no exclamations**

## When this fits well

- Internal employee-facing apps
- Anywhere users expect Microsoft 365 family resemblance
- Multi-stakeholder approval / review workflows
- Reporting and dashboard apps for managers
- Apps with clear hierarchical navigation (projects → tasks → comments)
- The user said "make it look professional" or "like Asana / Teams"

## When this misfits

- Outdoor / field use (insufficient contrast)
- Premium consumer experience (too templated)
- Apps where personality matters (engagement, retention, onboarding)
- Quick-glance utility apps (chevrons + decorations get in the way)
