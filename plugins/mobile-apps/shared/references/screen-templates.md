# Screen Templates

Detailed archetype specifications. The SKILL.md has the summary; this is the full version.

## Catalogue keys (referenced from per-screen specs)

`agents/screen-planner.md` Step 4 emits row style, hero type, and operational pattern by **key only** (e.g. `Row style: status-stripe-card`). The descriptions live here so they're authored once and read by the screen-builder when it materializes the spec into TSX. Builders MUST resolve unknown keys by looking them up in this section before falling back to a generic layout.

### Row style keys (List screens)

Pick the row style that surfaces what matters for the entity. Never pick `status-stripe-card` by default just because it's most common.

| Key | Use when | Visual |
|---|---|---|
| `status-stripe-card` | Entity has a status field that's the most important signal | 4px stripe down the left edge in the status colour, title, the matching `StatusPill`, and one line of facts |
| `avatar-row` | Entity is a person, company, or assigned-to record | Circular avatar/initials (40pt) + name + subtitle + chevron |
| `stat-card` | Entity has a key numeric metric (count, amount, percentage, duration) | Large number prominent, entity name secondary, supporting metadata tertiary |
| `media-tile` | Entity has a photo or image field | Square/rect image left or top, title + metadata text right/below |
| `media-showcase-card` | People choose or recognise items by picture, and the entity has an image field | Compact tile for a **2-column grid** (`FlatList numColumns={2}`, `columnWrapperStyle={{ gap: 12 }}`, `imageHeight={120}`, `contentFit="cover"`, `onError` fallback to `accentSoft` icon tile) or horizontal `ScrollRow`; optional overlay badge, left-aligned title (`text-left`), 1–2 deciding facts, and tap-to-open `BottomSheet` or detail instead of repeating twin action buttons under every photo |
| `sentence-row` | Entity reads naturally as a sentence (activity, event, log entry) | No card border, full-width separator only, icon left, text right |
| `timeline-row` | Entity is time-ordered with a date/time as primary signal | Date displayed prominently (left column or above title), no card bg |
| `checklist-row` | Entity is a task or completable item | Checkbox left, title + metadata, strike-through on completed |

### Hero type keys (Detail screens)

Pick the hero treatment that matches the entity. Never default to "H2 title + InfoRows".

| Key | Use when | Visual |
|---|---|---|
| `status-header-band` | Status/approval is the primary signal | Full-width band in the status's own pair (`statusPendingBg` with `statusPending` text, and so on), large status text, entity name below |
| `stat-grid` | Entity has 3–6 key numeric metrics | 2×N grid of stat tiles with large numbers and small labels, below a compact title |
| `image-hero` | Entity has a photo field | Full-bleed edge-to-edge photo (200–260pt tall) with a strong sunlight-readable gradient scrim behind floating translucent circular `<` Back/action controls and title, followed by a compact **2×2 quick-facts grid**. When no photo exists, use a clean compact header or domain-specific illustration — never a giant empty grey box with a tiny icon |
| `identity-block` | Entity is a person/organization | Large avatar (72pt), name as H1, role/company as subtitle, action row below |
| `summary-card` | Entity has a rich description or long text | Prominent `Paragraph` block with pull-quote styling, details below |
| `timeline-header` | Entity is an event or has a date range | Large date display at top, timeline indicator, status below |
| `minimal-header` | Entity is data-dense with many fields | Standard title only — data speaks for itself through well-structured InfoRows |

### Operational pattern keys (Home + workflow screens)

Use these pattern names when the user's app has dashboard or workflow behavior. These are still implemented as the normal archetypes (List/Detail/Form/Tab-root), but naming the pattern prevents builders from reducing them to generic CRUD. `home-dashboard` and `visual-catalog-home` are cross-domain; the rest are common in inspection, dispatch, safety, warehouse, maintenance, aviation, and field-service workflows.

| Key | Use when | Required layout pieces |
|---|---|---|
| `home-dashboard` | Home summarises the current state and the next action, in any kind of app | Domain-authentic opening and sections per [mobile-design-philosophy.md#home-screen](mobile-design-philosophy.md#home-screen), with real content and one clear primary action in the first viewport |
| `visual-catalog-home` | People open the app to find or choose items by picture | `ScreenHeader variant="search"` (with optional inline scan/filter action) and category chips, optional featured `ScrollRow`, then a **2-column `MediaCard` grid** (`numColumns={2}`, `imageHeight={120}`) where tapping a tile opens a quick `BottomSheet` or detail view. No status-count `MetricPill` rows above the catalog |
| `assignment-dashboard` | A worker starts from one active assignment, route, job, visit, or flight | Quiet context + sync pill (`ScreenHeader variant="context"`), working progress summary (`N of M done`), one `Up next` spotlight hero card (photo thumbnail, urgency/distance, single primary CTA + optional secondary action), and compact 2-line rows with 44pt photo thumbnails and trailing `›` chevrons (no stacked `MetricPill` + segmented control duplication) |
| `walkaround-stepper` | A task has ordered zones/steps that can be revisited | Single-row header with consistent labelled `Save & exit` (saves draft) + Step N / total, collapsed 1-line check rows for completed items, neutral unselected rating buttons, **inline** failure/defect capture on `Fail` (severity + photo + note), and gated bottom completion CTA |
| `wizard-progress-stepper` | A workflow is split into multiple form-like steps: onboarding, appointment creation, quote/order creation, request forms | Current step and total steps, optional step labels, Back/Next/Save or Finish, current-step validation gate, draft preservation across steps, dirty-cancel confirmation, final save action |
| `floating-action-menu` | One screen needs 2-5 related quick actions from a compact trigger: create visit/event/order, add item, import/export | Visible trigger button, Sheet/Popover/Menu, `ActionRow` items with icon + label, dismiss on outside/back/select, safe-area aware position above tabs/home indicator, route/action per item |
| `scan-geofence-gate` | Start requires identity, QR/barcode, NFC, camera, or location verification | Scan/camera target or manual fallback, location confidence state, retry/override path, audit note for override |
| `severity-filtered-queue` | Users triage defects, tickets, exceptions, alerts, or incidents | **One** filter control (`SegmentedControl` with embedded counts, never a separate `MetricPill` row stacked above a segmented control), dense 2-line rows with ID + short description + related item + trailing chevron, neutral text for secondary metadata (never red on "Unassigned") |
| `dispatch-signoff-queue` | Final hand-off/sign-off locks records or sends work to another team | Native sheet / clean review summary, bottom primary CTA with explicit irreversible caption (`"You can't edit after completing"`), biometric/PIN gate if required, and a dedicated **Completion confirmation** screen showing upload state (`"Report saved · uploads when online"`), share action, `Up next` preview, and **`Start next`** as the default primary CTA |
| `audit-timeline` | Users review who changed what and when | Toggle between domain grouping and chronological log, timestamp + actor + action rows, hash/verification status when relevant |

### Calendar pattern keys (Calendar / schedule / appointment screens)

Calendar management screens should use `react-native-calendars` when the approved screen plan lists it under `JavaScript Dependencies`. It is installed into the individual app on demand rather than bundled in the template. These keys let the planner specify the expected calendar surface without inlining implementation details into every screen spec.

| Key | Use when | Required layout pieces |
|---|---|---|
| `expandable-calendar-agenda` | Personal/team/POS calendar management views where users move between month context and daily agenda | `CalendarProvider`, `ExpandableCalendar`, `AgendaList`, selected-date state, marked dates/count dots, pull-to-refresh agenda rows, empty day state |
| `month-agenda` | Appointment list screens that need month selection plus rows below | `Calendar` or compact `CalendarList`, marked dates, selected day header, agenda `FlatList`, create/view appointment CTA |
| `calendar-list-range` | Users browse date ranges across multiple months | `CalendarList`, range or multi-dot marking, sticky selected-range summary, rows filtered by visible date/range |
| `timeline-day-list` | The app intentionally wants a lightweight schedule timeline without adding a calendar dependency | Horizontal date chip strip, date-grouped `FlatList`, today shortcut, empty day state |

When people switch between their own calendar and a shared one, use `expandable-calendar-agenda` for the calendar views and `month-agenda` for appointment lists.

### Control pattern keys (field and row controls)

Use these keys when a screen needs a specialized control that is more specific than a normal Button/Input/Select but still generic across industries. Per-screen specs reference the key and provide only the app-specific values such as label, min, max, step, and commit behavior.

| Key | Use when | Required layout pieces |
|---|---|---|
| `checkbox-field` | A boolean or multi-select value should be toggled explicitly: consent, completed, include/exclude, required flags, feature flags, checklist items | Tamagui `Checkbox` with label to the right, row tap toggles the value, checked/unchecked/disabled states, helper/error copy, boolean vs multi-select mapping, accessibility role/state |
| `numeric-stepper` | A bounded numeric field should be adjusted with plus/minus instead of free typing: quantity, servings, seats, guests, rooms, inventory count, score, priority, duration, samples, attendees | Decrement button, current value, increment button, min/max/step, disabled state at bounds, optional direct numeric input for large ranges, accessible labels for both buttons, commit behavior |
| `line-item-stepper-row` | A list row combines item identity with inline quantity/count adjustment: products in an order, inventory pick list, sample request, menu item, booking add-on, equipment count | Item code/image/title/subtitle, price or secondary metric when applicable, `numeric-stepper`, selected-state cue when value > 0, optional line total, bottom summary recalculated from local state |
| `searchable-lookup-sheet` | A Dataverse lookup or ComboBox has too many records for an inline select: account, contact, product, owner, location, category, parent record | Trigger row, Sheet/modal with search input, `FlatList`, `RowPick` rows, selected ID state, display/subtitle fields, cursor pagination for unbounded tables, loading/empty/error states, lookup `@odata.bind` output |
| `segmented-control` | 2-5 bounded mutually-exclusive options should be switched quickly: mode, status filter, calendar scope, order type, priority, view type | Horizontal buttons/chips, selected state, generated option const mapping for Dataverse choices, optional counts, accessible selected state, no wrapping into card grid |
| `recurrence-rule-editor` | A user configures a repeating schedule: appointments, recurring visits, maintenance, tasks, classes, sessions | Recurrence pattern, start date, optional end date, start/end time when applicable, weekday selection for weekly recurrence, data-model mapping for explicit days or numeric weekday mask, summary text, invalid-combination validation |

Prefer `line-item-stepper-row` when a row shows an item and its quantity. Prefer plain `numeric-stepper` for standalone form fields such as attendees, room count, serving count, or score.

When a per-screen spec emits `Operational pattern: <key>`, the screen-builder MUST include the listed layout pieces. The archetype (List/Detail/etc.) is the implementation shell; the operational pattern is the UX contract.

---

## Naming a screen in plan.md

```
- ScreenName — archetype — purpose — data — navigates to
```

Example:
```
- RecipesList — list — browse all recipes — Recipe[] — "+" → RecipeForm; tap → RecipeDetail
- RecipeDetail — detail — view a recipe — Recipe — edit → RecipeForm
- RecipeForm — form — create/edit recipe — Recipe — save → back
- Profile — tab-root — user's content + settings — User + Recipe[]
```

## Archetype: List

**Purpose:** browse many of one entity.

**Layout:**
```
┌─────────────────────────┐
│ Header   [+]            │
│ [🔍 Search]             │
│ ┌─ item ──────────────┐ │
│ └─────────────────────┘ │
│ ┌─ item ──────────────┐ │
│ └─────────────────────┘ │
│ ...                     │
└─────────────────────────┘
```

**Required states:**
- Loading (skeleton rows, never spinner for lists)
- Empty (illustration + value prop + CTA)
- Error (message + retry)
- Populated (the happy path)

**Parts:** `ScreenHeader`, `SearchField` and `FilterChipRow` when there is something to narrow, then a `FlatList` of rows in the key's style. The worked example in `screen-builder.md` shows the frame around them.

## Archetype: Detail

**Purpose:** view one entity with actions.

**Layout:**
```
┌─────────────────────────┐
│ [<] Title       [⋯]    │
│ ┌─ hero image ────────┐ │
│ └─────────────────────┘ │
│ Title                   │
│ Subtitle                │
│ ─────────────────────── │
│ Section 1               │
│ Section 2               │
│ [Edit] [Delete]         │
└─────────────────────────┘
```

**Required:**
- Single-row back navigation (`ScreenHeader variant="compact" onBack={() => router.back()}` when the navigator hides its header, or the native Expo Router header — never a separate `< Back` bar stacked above a second `ScreenHeader`)
- When pushed inside a tab stack with a sticky footer action, the owning `<Tabs>` layout hides the bottom tab bar so `<BottomActionBar includeSafeArea>` sits cleanly above the home indicator with at most one primary CTA
- `ConfirmDialog` with `destructive` before anything that cannot be undone
- Loading + error states for the fetch

## Archetype: Form

**Purpose:** create or edit one entity.

**Required:**
- `react-hook-form` with a `zod` schema. Validate with `schema.safeParse(values)` in the submit handler and pass each issue to `setError`; `@hookform/resolvers` is not installed
- `keyboardDismissMode="on-drag"` and `keyboardShouldPersistTaps="handled"` on the scroll view
- `DateField` for every date and time in a v3 app
- `KeyboardAvoidingView` around the form body, not the whole screen, so the header stays put
- Labels **above** inputs, not as placeholders
- Save stays enabled: on press, show each problem under its own field and scroll to the first. A greyed-out Save does not tell anyone what is missing
- Each error is one plain sentence in `statusOverdue` text, with an icon
- Save shows `Saving…` and the form is disabled while it runs
- If the form has changes on cancel or back, ask before discarding them

```tsx
<View className="gap-5 p-4">
  <Controller control={control} name="title" render={({ field, fieldState }) => (
    <FormField label="Title">
      <Input value={field.value} onChangeText={field.onChange} onBlur={field.onBlur}
        size="md" minH={44} aria-label="Title" aria-invalid={!!fieldState.error} />
      {fieldState.error && (
        <Text className="text-3 text-statusOverdue" role="alert">{fieldState.error.message}</Text>
      )}
    </FormField>
  )} />
  <Button bg="accentBase" minH={44} disabled={formState.isSubmitting} onPress={handleSubmit(onSubmit)}>
    <Button.Text color="accentOnAccent">{formState.isSubmitting ? 'Saving…' : 'Save title'}</Button.Text>
  </Button>
</View>
```

## Archetype: Auth

**Purpose:** sign-in, sign-up, reset.

**Structure:**
- Minimal branding (logo + one-line tagline)
- Primary CTA — "Sign in" button
- Secondary link — "Create account"
- Social buttons ABOVE email form if enabled
- Errors inline — never `Alert.alert()`
- Loading state on submit

**Don't:**
- Auto-submit on keystroke
- Require weird password rules without showing them
- Use native `Alert` for errors

## Archetype: Tab-root

**Purpose:** top-level navigation destination.

Usually wraps a List archetype or a Home/Feed. The tab itself is configured in `app/(tabs)/_layout.tsx`.

### Home

Home is the first screen after sign-in. Design it for this app's actual first job per [mobile-design-philosophy.md#home-screen](mobile-design-philosophy.md#home-screen) rather than stamping one layout across apps.

### Settings / Profile

Render Profile and Settings using native iOS Settings / Material 3 **grouped settings rows**:
- A compact identity header (`AvatarInitials`, name, role/workspace on 1–2 lines) — no dead-looking gray `surface2` summary boxes nested inside the card.
- Grouped `surface1` sections with hairline `<Separator />` dividers holding crisp 1-line `InfoRow` (concise labels that never wrap onto 2 lines), `SwitchRow`, and `ActionRow` items so user preferences and toggles stay visible above the fold.
- Status/sync summaries take **one concise line** (e.g. `"Connected · 4 items cached · Synced 14:09"`), never a multi-sentence explanatory paragraph inside a card.

## Archetype: Modal / Sheet

**When to use which:**
- **Sheet** — filter, quick-add, date picker, action menu. Most things.
- **Dialog** — confirmations, small alerts. Not for content.
- **Full-screen modal** — multi-step flow (checkout, onboarding wizard).

**Always use `Sheet` first.** Only upgrade to full-screen modal if the flow has >3 steps or needs its own navigation stack.

## Archetype: Empty / Onboarding

**Purpose:** first-run or empty-account state.

**Elements:**
- An icon from this app's subject, or the brand's own artwork
- Headline (what the screen *will* show)
- 1-sentence value prop
- Primary CTA to the first meaningful action

**Never:** show "No items" with nothing else. Every empty state should point to the next action.

## Loading state choices

- **Initial fetch:** skeleton UI matching real layout
- **Refresh:** pull-to-refresh spinner via FlatList `refreshing` + `onRefresh` props
- **Submit:** button spinner + disabled form
- **Background refetch:** subtle indicator, don't block UI

Never a full-screen spinner for initial load — always skeleton. Spinners feel like the app is broken.

## Error state guidelines

- Human-readable message, not stack traces
- Always offer retry
- For network errors, explicitly say "Check your connection"
- For 404s, offer a way back ("Go to list")
- Log the actual error to your telemetry; show a friendly version

## Accessibility requirements (every screen)

See `./accessibility-checklist.md`.

- Every icon-only Tamagui button has `aria-label`
- Every Tamagui pressable has `role`
- Touch targets ≥ 44×44
- Text contrast ≥ 4.5:1
- Focus order matches visual order
- Dynamic type not disabled

---

## Illustration & asset guidance

### Empty states

Every empty state should have a visual element beyond just text. In priority order:

1. **Ionicon** (available via `@expo/vector-icons`, already in the upstream template) — always available, zero config. `EmptyState` takes its name as `icon`.
2. **The brand's own illustration** — an image in `assets/illustrations/`, shown with `expo-image` and `contentFit="contain"`, in a light and a dark version. SVG files need `react-native-svg`, which new apps do not have.

**Never** use: generic stock photos, AI-generated images in the app itself, or emojis as primary illustration.

### Icon choices by screen type

| Screen purpose | Recommended icon (Ionicons) | Import |
|---|---|---|
| Empty list | `mail-open-outline` | `@expo/vector-icons` |
| No search results | `search-outline` | `@expo/vector-icons` |
| No documents | `document-outline` | `@expo/vector-icons` |
| No people/team | `people-outline` | `@expo/vector-icons` |
| Error state | `alert-circle` | `@expo/vector-icons` |
| Success/complete | `checkmark-circle` | `@expo/vector-icons` |
| Connectivity diagnostic | `cloud-offline-outline` | `@expo/vector-icons` |
| No permissions | `shield-outline` | `@expo/vector-icons` |
| Onboarding welcome | `sparkles` | `@expo/vector-icons` |

### Image handling

- Always use `expo-image` (not React Native `Image`) for remote images — it handles caching, progressive loading, and placeholder blur.
- Provide `contentFit="cover"` for hero images, `contentFit="contain"` for logos.
- Put `surface3` behind an image so nothing flashes white while it loads.
- For user avatars, always include a fallback with initials (see Avatar recipe in `tamagui-component-recipes.md`).

### Dark mode assets

If using custom illustrations:
- SVGs: use `currentColor` or Tamagui tokens so they adapt automatically
- PNGs: provide `*-dark.png` variants and switch based on `useColorScheme()`
- Prefer SVGs — they scale and theme automatically

---

## Typography by Archetype

When the plan's `## Design` specifies a font pairing (e.g., `Typography: paired: heading=Lora, body=Inter`), apply the heading/body split per archetype as shown below. If `Typography: single-family`, use weight differentiation only — the `heading`/`body` distinction still applies via font weight.

| Archetype | Title treatment | Body treatment | Special rules |
|---|---|---|---|
| **List** | `fontFamily="heading"` on screen title only; rows use `body` | Row titles `fontWeight="600"`, descriptions `text1` | `mono`, if the look has one, only for codes such as a serial number |
| **Detail** | `fontFamily="heading"` on entity title + section headers | Body prose at `leading-[26px]` for 16px text, `max-w-[520px]` | Negative tracking on a title of size 7 or more (`letterSpacing` -0.5 to -1.0) |
| **Form** | `fontFamily="body"` throughout | Labels size 3, inputs size 4 or 5 | No serif in forms — forms are UI chrome, serif slows scanning |
| **Auth** | `fontFamily="heading"` on app name/tagline only | Everything else `body` | Centered title is acceptable here (exception to left-align rule) |
| **Tab-root** | Inherits from child archetype (usually List) | N/A | Tab bar labels always `body`, size 1 |
| **Modal/Sheet** | `fontFamily="body"` throughout | Compact sizing, tighter line-height | Sheet titles `fontWeight="700"` for emphasis |
| **Empty/Onboarding** | `fontFamily="heading"` on headline | Description at `leading-[26px]` for 16px text, `max-w-[420px]` | Centered layout is acceptable here |

---

## Copy Tone by Archetype

When the plan's `## Design` specifies a copy tone (e.g., `Copy tone: Warm`), use the examples below as a starting point. Adapt the entity name to match the app's domain. Full tone reference → [typography-and-tone.md](typography-and-tone.md).

### List screen copy

| Element | Professional | Warm | Utilitarian | Editorial |
|---|---|---|---|---|
| Empty headline | No inspections yet | Ready for your first inspection? | No items | Nothing here yet |
| Empty body | Create an inspection to get started. | Tap below to begin. | — | What will you add first? |
| Empty CTA | New inspection | Create your first | Add | Begin |
| Error headline | Could not load inspections | Something went wrong | Load failed | Could not load |
| Error CTA | Try again | Try again | Retry | Try again |

### Detail screen copy

| Element | Professional | Warm | Utilitarian | Editorial |
|---|---|---|---|---|
| Delete confirm title | Delete this inspection? | Delete this inspection? | Delete? | Delete this entry? |
| Delete confirm body | This cannot be undone. | This will be permanently removed. | Cannot undo. | This cannot be undone. |
| Delete confirm CTA | Delete | Delete | Delete | Delete |
| Delete cancel | Cancel | Keep it | Cancel | Cancel |

### Form screen copy

| Element | Professional | Warm | Utilitarian | Editorial |
|---|---|---|---|---|
| Submit button | Save inspection | Save inspection | Save | Save |
| Cancel (dirty) title | Discard changes? | Discard your changes? | Discard? | Discard changes? |
| Cancel (dirty) body | Your unsaved changes will be lost. | You have unsaved work that will be lost. | Unsaved changes will be lost. | Changes you have made will be lost. |
| Success | Inspection saved | Inspection saved | Saved | Saved |
| Validation error | This field is required | Please fill in this field | Required | Required |

### Empty / Onboarding screen copy

| Element | Professional | Warm | Utilitarian | Editorial |
|---|---|---|---|---|
| Headline | Welcome to [App] | Welcome to [App] | [App] | [App] |
| Body | Get started by creating your first item. | Let's set up your workspace. | — | A place for your work. |
| Primary CTA | Get started | Let's go | Start | Begin |

---

## Micro-interactions

Apply these to every screen. They are the difference between an app that feels cheap and one that feels polished.

> **Haptics:** When the approved screen spec includes tactile feedback, call `triggerImpact`, `triggerSelection`, or `triggerNotification` from `src/native/haptics.ts`. Use light/medium impact for deliberate presses, selection feedback for changed choices, and notification feedback only after the final success/warning/error outcome. Haptics are supplemental: retain visual feedback such as a press state, banners, inline errors, and visible selected/switch state.

---

### Skeleton shimmer (initial data load)

Every data-driven screen shows a skeleton while loading, never a spinner and never blank. `LoadingState` from `@/components` covers a list, a detail screen, and a form. For any other shape, draw the content's own blocks:

```tsx
<View className="gap-3 p-4" aria-label="Loading">
  <View className="h-[160px] rounded-4 bg-surface3" />
  <View className="w-3/5 h-[20px] rounded-2 bg-surface3" />
  <View className="w-2/5 h-[14px] rounded-2 bg-surface3" />
</View>
```

**Rule:** skeleton layout must match the real content layout — same row heights, same spacing, same avatar size. Mismatched skeletons cause a jarring layout shift on load.

---

### Press / active states

Every tappable element needs a visible press state. With `Pressable`, read `pressed`; on a stack or `Button`, use a flat value.

| Element | Press state |
|---|---|
| Row or card in a `Pressable` | `style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}` |
| Stack with `onPress` | `opacity="1 press:0.85"` |
| `Button` | Built in; the shared components add `scale="press:0.98"` |
| Tab bar item | Handled by Expo Router — do not override |

In a v2 app the same thing is `pressStyle={{ opacity: 0.85 }}`.

---

### State transition animations

These are for apps whose motion policy asks for them. Otherwise show the new state at once: routine screens should feel instant.

| Transition | Animation |
|---|---|
| Skeleton → data | `FadeIn.duration(200)` on the data container |
| Empty → first item added | `FadeInDown.duration(300)` on the new item |
| Error → retry loading | Fade out error, fade in skeleton, then data |
| Tab content switch | Handled by Expo Router — don't animate content area |
| Sheet open | `withSpring` (built into Tamagui Sheet) |
| Alert dialog appear | `FadeIn` on overlay + `ZoomIn.duration(200)` on content |
| Toast / snackbar | `SlideInDown` from bottom, `SlideOutDown` after 3s |

```tsx
// Skeleton → data swap
{isLoading ? (
  <ListSkeleton />
) : (
  <Animated.View entering={FadeIn.duration(200)}>
    <FlatList data={items} ... />
  </Animated.View>
)}
```

---

### Swipe a row

Follow [mobile-gesture-recipes.md](mobile-gesture-recipes.md): a swipe reveals one to three actions, a tap runs one, and the same actions are buttons on the screen the row opens.

### Search screen copy

| Element | Professional | Warm | Utilitarian | Editorial |
|---|---|---|---|---|
| Placeholder | Search inspections | Search your inspections | Search | Search entries |
| No results headline | No results for "[query]" | We couldn't find anything for "[query]" | No matches | Nothing found |
| No results body | Try a different search term. | Try different keywords. | — | Try different words. |
