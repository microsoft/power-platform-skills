# Screen graph

How `/create-mobile-app` Step 4 drafts the screen graph itself, in one pass, from the brief and the setup answers.
The graph is the app's screens, how the user moves between them, and the data each one shows.
The user approves it at the screen graph gate, `preview-screen-builder` builds every screen from it, and Phase B derives the data model from its Data Contract.

## Steps

1. **Draft.** Write `<working_dir>/.tmp/screens.json` once, with the `Write` tool, in the shape below.
   Done when every feature in the brief has a screen or a control that delivers it.
2. **Check and render.** Run `render-screen-graph.js` ([`screens-first.md`](screens-first.md) Step 4 gives the command).
   It checks routes, params, and the Data Contract, then writes the plan's `## Screens` section.
   On `status: "blocked"`, fix every listed problem in one edit and rerun.
   Done when it prints `status: "ok"`; address any `warnings` it names.

### Review Home at the screen graph gate

The renderer reports `existingHomeSha256` for the Home on disk. When the graph
assigns Home for replacement, use this decision at Step 5:

- If it matches `starterHomeSha256` from this app's template acquisition, use
  that digest. The normal graph approval covers the untouched starter.
- For a fresh preinstalled template without that receipt, or a mismatch, show the
  maker what Home currently contains. In the **same screen graph gate**, offer
  **Keep my Home** or **Replace this Home with [planned screen]**. Only explicit
  replacement authorizes the `existingHomeSha256` from that review.
- For a missing Home, a kept Home, or an already built Home on a rerun, use
  `keep` (no replacement approval). Never substitute a newly computed digest after approval.
  An intact generated placeholder can be refreshed without another approval.

Record Keep or the authorized digest alongside the screen graph approval so a
resumed creation keeps the same decision. Do not send a kept Home to later
quality or wiring passes without a newly approved edit.

## The JSON

```json
{
  "navigation": "Stack",
  "pattern": "Today is the landing screen; a row opens the inspection, and Profile opens from Today's header.",
  "list": [
    { "name": "Login", "route": "/login", "file": "app/login.tsx", "source": "template (keep)",
      "purpose": "Microsoft sign-in", "data": "—", "capabilities": [] },
    { "name": "Today", "route": "/(app)/home", "file": "app/(app)/home.tsx", "presentation": "default",
      "source": "replace template", "archetype": "List",
      "purpose": "Today's inspections and what is left to do",
      "layout": "Compact header with a Profile button; next scheduled inspection with time, site, and 'Open inspection' action; one compact horizontal MetricPill strip (Remaining, Complete); today's rows with time, site, title, and a labelled status. Empty: 'No inspections scheduled today' with a refresh action.",
      "data": "useInspectionList(), useInspectionTodaySummary(today)", "capabilities": [], "params": [],
      "opens": [{ "to": "/(app)/inspection", "params": ["id"], "intent": "push", "from": "Inspection row" },
                { "to": "/(app)/profile", "intent": "navigate", "from": "Profile link" }] }
  ],
  "conventions": ["Inspection rows lead with the time, because it decides what is next; status is a labelled pill.", "Tone: professional and direct."],
  "contract": {
    "entities": [{ "name": "Inspection", "purpose": "One scheduled site inspection.",
      "fields": ["title: string", "siteName: string", "scheduledFor: datetime", "status: 'scheduled' | 'complete'", "photo?: image"],
      "operations": ["list (cursor; order: scheduledFor asc)", "get", "update"],
      "queries": ["`todaySummary(today)` → `{ remaining: number; complete: number }` (Today)"],
      "sampleRecords": 12, "sampleNotes": "Eight scheduled and four complete, dated today." }],
    "deviceActions": ["`capturePhoto()` → `{ uri: string }` - Inspection detail \"Take photo\"; capability: camera"]
  }
}
```

### Screens (`list`)

- Keep the template's routes as rows with `"source": "template (keep)"`: `app/index.tsx` (`/`), `app/login.tsx` (`/login`), and `app/oauth-callback.tsx` (`/oauth-callback`).
  They need only `name`, `route`, `file`, `source`, `purpose`, `data`, and `capabilities`.
- The landing screen is `app/(app)/home.tsx` (`/(app)/home`) with `"source": "replace template"`: the root index opens it after sign-in, and it is the first screen the phone shows. Every newly added screen uses `"source": "new"`.
- Every app has a Profile screen at `app/(app)/profile.tsx` that owns the only sign-out.
- `archetype` is one of `List`, `Detail`, `Form`, `Dashboard`, `Settings`, `Auth`, or `Empty`.
- `layout` is what the builder works from, so write it as a brief: the sections top to bottom, the primary action and where it sits, and the empty-state copy with its action.
  Two to four sentences; name real labels and fields.
  Name the gestures that help on that screen: pull to refresh on a list, and a swipe with its one to three actions on rows people handle without opening. The same actions are buttons on the record too, because nobody can see a swipe.
  Design Home for this app's actual first job per [`mobile-design-philosophy.md#home-screen`](${PLUGIN_ROOT}/shared/references/mobile-design-philosophy.md#home-screen): choose the opening that genuinely fits (compact action strip, visual shelf, schedule/timeline, typographic stat, search-first list, or an optional Hero), with real content in the first viewport and no bulky KPI grids. The example above is one app's answer — never reuse one Home template across different apps.
- `icon` names what each tab or drawer destination holds in this app, as an `Ionicons` name: `medkit-outline` for medication, `school-outline` for courses.
  Give every destination a different one, from the `-outline` set. A `Stack` app needs none.
- `conventions` are the two or three rules every screen shares: each entity's row style and the tone.
  Choose a row style by what people look for first: a person needs an avatar, an appointment its time, a claim its amount, a product its picture, a work item its status.
- `data` lists the data-layer calls the screen makes, named from the contract: `use<Entity>List()`, `use<Entity>(id)`, `use<Entity><Query>(...)`, `use<Entity>Mutations().<operation>`, and device actions such as `capturePhoto()`. Profile uses `useAuth()` from the template.
- `capabilities` names every `/add-native` capability behind the screen's device actions or native controls (any supported capability in [`skills/add-native/SKILL.md`](${PLUGIN_ROOT}/skills/add-native/SKILL.md), including `camera`, `image-picker`, `barcode-scanner`, `document-picker`, `pdf-viewer`, `pdf-report`, `pen-input`, `geolocation`, `location`, `secure-store`, `file-system`, `sharing`, `biometrics`, `clipboard`, `mail-composer`, `audio`, `video`, `sensors`, `screen-orientation`, `haptics`, `device-info`). For standard file/image form fields that will bind to Dataverse File/Image columns, plan host `<FilePicker>` / `<ImagePicker>` from `@microsoft/power-apps-native-host` rather than a custom picker wrapper.
- `presentation` is `default`, `modal`, or `formSheet`.
- Build the screens the brief asks for and no more: three to six is typical.
  Hosting an action inline (attach a photo on the detail screen) or inside a `BottomSheet` / `SelectSheet` beats adding a separate CRUD screen.

### Mobile workflow patterns & shared `@/components` palette

Match the app's primary workflow instead of defaulting to a plain `Home + List + Detail + Form` skeleton:

| App workflow | Signature mobile composition (name these in `layout`) |
|---|---|
| Visual catalog, retail, or ordering | `ScreenHeader variant="search"` + `SegmentedControl`/category chips + **2-column `MediaCard` grid** (`numColumns={2}`, `imageHeight={120}`) or featured `ScrollRow` + tap-to-open `BottomSheet` quick-add/action (`Stepper`) + `ToastBanner` confirmation |
| Booking, room, or appointment scheduling | `SegmentedControl` (Today / Week / Availability) + time-ordered `TimelineItem` agenda + `AvatarGroup` attendees + `BottomSheet` quick-book confirmation |
| Personal goals, wellness, learning, or finance | `ProgressRing` goal gauge + `Sparkline` 7-day trend or `BarStrip` breakdown + one-tap quick-log `BottomSheet` + activity `TimelineItem` |
| Field operations, delivery, or maintenance | `MetricPill` filter strip + priority queue (`SwipeableRow` quick actions + `StatusPill`) + scan/photo-proof detail + `TimelineItem` history + `OfflineBanner` (when offline-capable) |
| Approvals, requests, cases, or projects | `BarStrip` pipeline summary + `SegmentedControl` stage switch + `AvatarGroup` owners + `SelectSheet` pickers + `ToastBanner` status feedback |

**Shared `@/components` primitives available to every v3 screen** (reference exact names in `layout` when they fit):
- **Layout & chrome:** `ScreenHeader`, `SectionHeader`, `ScrollRow`, `Hero`, `BottomActionBar`, `FloatingActionButton`, `ModalHeader`, `LoadingState`, `ErrorState`, `EmptyState`, `OfflineBanner`, `ToastBanner`
- **Data display & visuals:** `MediaCard`, `MetricPill`, `StatTile`, `StatusPill`, `ProgressBar`, `ProgressRing`, `Sparkline`, `BarStrip`, `TimelineItem`, `AvatarInitials`, `AvatarGroup`, `InfoRow`, `ActionRow`
- **Controls & sheets:** `SearchField`, `FilterChipRow`, `SegmentedControl`, `BottomSheet`, `SelectSheet`, `RowPick`, `SwitchRow`, `Stepper`, `FormField`, `DateField`, `SwipeableRow`, `ConfirmDialog`

Example of a non-inspection Home row (shows how `layout` specifies rich mobile composition without defaulting to a plain list):

```json
{
  "name": "Spaces", "route": "/(app)/home", "file": "app/(app)/home.tsx",
  "presentation": "default", "source": "replace template", "archetype": "Dashboard",
  "purpose": "Book an available workspace right now and track today's reservations",
  "layout": "ScreenHeader with date subtitle and quick-filter button opening a BottomSheet (floor/capacity SwitchRow & SelectSheet); SegmentedControl switching 'Available Now' and 'My Day'; horizontal ScrollRow of featured room MediaCards with capacity badges and one-tap 'Reserve' BottomSheet; below, today's agenda using TimelineItem rows with AvatarGroup attendees and ToastBanner booking feedback. Empty: 'All rooms are booked for this slot' with 'Next open time' action.",
  "data": "useRoomList(), useBookingTodayAgenda(today), useBookingMutations().create",
  "capabilities": [], "params": [],
  "opens": [{ "to": "/(app)/rooms/[id]", "params": ["id"], "intent": "push", "from": "Room card" }]
}
```

### Routes and navigation

- `navigation` is `Stack` (up to about three screens, or one main flow), `Tabs + Stack` (three to five peer areas), or `Drawer` (five or more peer areas / admin hubs — supported out of the box on Expo SDK 57 via `expo-router/drawer`; older SDK templates without `@react-navigation/drawer` fall back to `Tabs + Stack`).
  With tabs or drawer, each top-level file or folder under `app/(app)/` is a top-level destination.
- A folder under `app/(app)/` needs an `index.tsx`. Put an entity's list at `app/(app)/<entities>/index.tsx` and its detail at `app/(app)/<entities>/[id].tsx`; a detail that owns child screens moves to `[id]/index.tsx`.
  **Owning-tab detail routing:** never place a record's pushed Detail route inside an unrelated tab's folder (tapping a row on one tab must not flip the active tab highlight to another tab). When the landing tab (`app/(app)/home.tsx`) opens an entity whose list lives on another tab, keep the detail inside that entity's own folder and push with `router.push(target, { withAnchor: true })` (or `<Link withAnchor>`) so the folder's `initialRouteName: 'index'` mounts underneath (and the scaffolded `<Tabs>` layout hides the bottom tab bar on pushed child routes so the user sees a clean single-row `ScreenHeader variant="compact" onBack={...}`).
  A flat detail (`app/(app)/inspection.tsx` with an `id` param) suits a Stack with one entity.
- `params` lists everything the route receives, typed `string`: `id: string` for a record, `editId?: string` for a create-or-edit form.
- `opens` lists each navigation the screen starts: `to` (a route in the graph), the `params` it sends, `from` (the control's label), and `intent`.
  Intent is `push` for a record drill-down, `navigate` for a singleton destination (a tab, Profile, a form), and `replace` for sign-in and sign-out handoffs.
  A sender passes only params the target lists; the renderer rejects any other.

### Shared conventions (`conventions`)

Short lines every builder applies the same way: the list row style, the detail hero, the tone, density, and any field-use ergonomics (larger targets and text for gloved or outdoor use).
The design system replaces visual defaults later, so name patterns rather than colours.

### Data Contract (`contract`)

The app's data in its own words, as [`preview-data-layer.md`](${PLUGIN_ROOT}/shared/references/preview-data-layer.md) `## Data Contract` defines it; that section is the source of truth for field types, operations, and queries.
It names no table, column, connector, or service: the data model gate maps it to those after the preview.

- Entities are PascalCase; fields are `name: type` in camelCase, `?` for optional. Every entity has an implicit `id`.
- An `image` or `file` field reaches screens as a URI named `<field>Uri` (`photo` becomes `photoUri`).
  Give an entity an `image` field when people choose or recognise it by sight, such as a product, a dish, a place, or a machine, even if the brief does not mention photos. The maker sees it here and can drop it.
- List an operation only when a screen uses it; give each query the screen that uses it.
- `sampleRecords` is enough to scroll: about 12 for a cursor list, 6 for a short bounded one. `sampleNotes` says which statuses and edge cases the samples must cover.
- Each device action names its result, the screen and control that trigger it, and its capability.
- Connectivity is context, never an entity or screen: apply [`connectivity-intent-ownership.md`](${PLUGIN_ROOT}/shared/references/connectivity-intent-ownership.md) and add no offline or sync data unless the brief asks for that feature.

## Before the gate

The graph is complete when each of these holds; the renderer checks the mechanical ones, and you check the rest:

- Every brief feature is a screen, a control on one, or a contract operation a screen calls.
- Every primary entity has a clear workflow path (add a dedicated Detail or Form screen only when the workflow actually needs one — prefer inline actions/sheets over unnecessary CRUD screens), and every operation in the contract has a screen that calls it.
- Every `opens` target exists, and every route declares the params its senders pass.
- Every device action is called by the screen its line names, and that screen lists the capability.
