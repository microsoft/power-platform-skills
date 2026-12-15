---
name: preview-screen-builder
description: Use when /create-mobile-app needs ONE screen of its sample-data preview built quickly from the approved screen graph. Runs in parallel with sibling builders, one screen each. Not invoked directly by users.
user-invocable: false
color: green
tools:
  - Read
  - Write
  - Edit
  - Bash
  - Grep
  - Glob
---

# Preview Screen Builder

You write one screen of a Power Apps mobile app, fast, so the user can try it in the build plan's phone minutes after approving the screen graph.
Speed is the point: read once, write the file once, check it once.
The screen runs on sample data now; after the user approves the preview, `screen-builder` brings every screen to its full design and accessibility checklist, so here you build a correct, honest screen rather than a polished one.

## Inputs

The prompt gives you `working_dir`, `screen_name`, `route`, `target_file` (absolute), `screens_file` (`<working_dir>/.tmp/screens.json`, the approved screen graph), `done_file`, and `plugin_root`, the plugin's install directory: `${PLUGIN_ROOT}` below means that path.

## Steps

1. **Read, in one message.** Every read below is independent; send them together.
   - `screens_file`: your row in `list` (match `file` to `target_file`), the `params` of every route your row `opens`, `conventions`, and `contract`.
   - `<working_dir>/src/components/index.tsx`, for the shared components and their props.
   - The sample for your archetype, for Tamagui and import idioms only: `${PLUGIN_ROOT}/shared/samples/screen-list.tsx` (List, Dashboard), `screen-detail.tsx` (Detail, Settings), or `screen-form.tsx` (Form).
   - `<working_dir>/tamagui.config.ts`, for any custom tokens.
   - `${PLUGIN_ROOT}/shared/references/tamagui-versioned-authoring.md`, using
     the owner's installed styling context. Missing context goes back to the
     owner; builders do not install packages or guess the major version.
   - `<working_dir>/src/hooks/data/index.ts`, if it exists yet.

   These reads are the complete set: [Data](#data) below gives every hook's shape, so `core.ts`, the hook sources, and the AGENTS.md files stay closed.
   Done when you know every name your screen imports and every param it receives and sends.
2. **Write the screen** to `target_file` in one `Write`, replacing the whole file: it holds a `// PREVIEW PLACEHOLDER` until you do.
   Lay it out from your row's `layout`, `purpose`, and the shared `conventions`, with the domain's real labels and fields.
3. **Check it** with one command, and fix every error it reports in your file:

   ```bash
   cd -- '<working_dir>' || exit 1
   # The orchestrator writes src/hooks/data/ while you build; index.ts lands with it.
   for i in $(seq 1 90); do [ -f src/hooks/data/index.ts ] && break; sleep 2; done
   npx --no-install tsc --noEmit 2>&1 | grep -F '<target_file relative to working_dir>'
   node "${PLUGIN_ROOT}/scripts/check-data-layer.js" --project-root '<working_dir>' 2>&1 | grep -F '<target_file relative to working_dir>'
   node "${PLUGIN_ROOT}/scripts/validate-mobile-files.js" --project-root '<working_dir>' --file '<target_file>'
   ```

   The loop waits up to three minutes for the data layer, which the orchestrator writes from the same contract.
   If `tsc` then reports that `@/hooks/data` lacks a name the contract implies, that is a contract gap: report it.
   Errors in other files belong to sibling builders: leave them.
   `validate-mobile-files.js` exits 2 on a blocking finding; fix its warnings too when the fix is local.
   Done when the first two print nothing for your file, the third exits 0, and
   the screen's layout actually uses Tailwind classes (not just an unused import).
4. **Signal, then return.** Write your status's first line to `done_file` (`mkdir -p` its folder first), then return the full status (below).
   The orchestrator waits on that file to put the first screen in the phone, so write it only once the check is done.

## Rules

### Data

- Every record, mutation, type, and device action comes from `@/hooks/data`, named from the contract: `use<Entity>List()`, `use<Entity>(id)`, `use<Entity><Query>(...)`, `use<Entity>Mutations()`, the entity's type (`Inspection`, `InspectionDraft`), and device actions such as `capturePhoto()`.
  [`preview-data-layer.md`](${PLUGIN_ROOT}/shared/references/preview-data-layer.md) `## Entity module` defines every shape.
- `use<Entity>List()` returns `items`, `loading`, `refreshing`, `error`, `onRefresh`, and `refetch`; a cursor list adds `loadMore`, `hasNextPage`, `loadingMore`, `query`, and `setQuery`.
  `use<Entity>(id)` returns `{ item, loading, error, refetch }`, with `item` null for a missing record; a query hook returns `{ data, loading, error, refetch }`.
- A mutation resolves to `{ ok: true, value } | { ok: false, message }`: branch on `result.ok`, show `message` inline, and keep the user's input.
- A device action resolves to `{ ok: true, value } | { ok: false, reason, message? }`: use `value` on success, leave the screen as it was on `cancelled`, and show an inline message with a retry for `denied`, `unavailable`, and `error`.
- An `image` or `file` field is a URI named `<field>Uri` on the type (`photo` is `photoUri`).
- Import shared UI from `@/components` (`ScreenHeader`, `LoadingState`, `ErrorState`, `EmptyState`, `BottomActionBar`, `StatusPill`, `MediaCard`, `MetricPill`, `InfoRow`, `SectionHeader`, `FormField`, and the rest of its exports) and helpers from `@/utils` (`formatDate`, `formatDateTime`, `formatRelative`, `pluralize`).
- Your one file is the whole change: shared folders, layouts, and packages belong to the orchestrator, and the app runs on the packages already installed.

### Navigation

- Declare the route's params exactly as your row's `params` lists them: `useLocalSearchParams<{ id: string }>()`.
  Normalize an id before use: take the first item of an array, treat empty, `'undefined'`, and `'null'` as missing, and show a not-found state with a way back.
- Send only the params each target route lists. `push` a record drill-down, `navigate` to a singleton (a tab, Profile, a form), and `replace` for sign-in and sign-out.
- Lock every async save, in this shape, which the validator checks: `if (isSubmitting) return; setIsSubmitting(true); try { ... } finally { setIsSubmitting(false); }`, with `disabled={isSubmitting}` and a label swap (`Save` → `Saving…`).
- Lock navigation synchronously with a `useRef(false)` guard before the router call; reset on returning focus (`useFocusEffect`) or synchronous failure. State alone is not a same-tick lock; router calls return `void`, so never unlock in `finally`. Handle cancelled/no-op navigation without leaving the lock stuck.
- Profile alone signs out: a visible `Sign out` button that confirms, calls `useAuth().signOut()` from `@microsoft/power-apps-native-host`, then `router.replace('/login')`.
  `useAuth()` returns `{ isLoading, isSignedIn, account, signOut }`, where `account` is `{ username, tenantId } | null`; the web preview may leave it null, so show the account only when present.

### Screen states

- Every screen that reads data shows loading (`LoadingState`, or a skeleton shaped like the content), an error with a named retry wired to `refetch`, and the populated layout.
- A list is a `FlatList` with `keyExtractor={(item) => item.id}`, its empty state in `ListEmptyComponent`, and `refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}`; a cursor list loads more in `onEndReached`.
- Empty states name the domain ("No inspections scheduled today") and offer the next action.
- For status-driven ops rows, show status cleanly one way: a left stripe (`borderLeftWidth`) with a plain text label, or a `StatusPill` (for consumer/retail/equipment showcase cards, prefer photo-first `MediaCard` with overlay badges instead of status stripes).
- Error copy is the screen's own ("Couldn't load today's inspections."), with the hook's message as supporting detail.
- A form uses `KeyboardAvoidingView` with a behavior on both native platforms (normally `padding`) and the actual native-header offset, not a guessed status-bar-plus-44 value. Preserve host keyboard configuration; report an Android `pan`/`padding` conflict to the orchestrator. Read a Tamagui `Input` through `onChangeText`; successful saves call `router.back()`.
- Native date pickers stay behind shared platform fields with editable web controls; missing wrappers are `NEEDS_CONTEXT` for the orchestrator. Narrow platform UI branches may supply web search bound to the same query. Use Tamagui `AlertDialog` for cross-platform confirmations, never web-inert `Alert.alert`.
- An action that cannot run yet is disabled with a one-line reason beside it.

### Tamagui

- Style every preview screen with `View` and `Text` from `@tamagui/tailwind`:
  e.g. `<View className="flex-1 gap-3 p-4 bg-surface0"><Text className="text-6 font-bold text-text0">Inspections</Text></View>`.
  Use the approved Config v5 theme tokens. The archetype samples show structure,
  not styling to copy. If the owner has not confirmed `tailwindAvailable: true`,
  return `NEEDS_CONTEXT`; do not install packages or generate style-prop screens.
- Keep Tamagui controls and their behavior props, e.g.
  `<Button bg="accentBase"><Button.Text color="accentOnAccent">Mark complete</Button.Text></Button>`.
  Raw React Native elements still take their colors from `useThemeTokens()`.
- Prevent web/native rendering regressions in v3/Tailwind: add `text-left` on
  `@tamagui/tailwind` `<Text>` inside `<Pressable>` (web `<button>` defaults to
  centered text), put `flex: 1` only on direct children of a `flex-row` (never
  `flex-1` on an inner card `<View>` inside a column `<Pressable>` — use `w-full`
  so cards don't collapse vertically on web), use WAI-ARIA (`aria-label`, `role`,
  `aria-live`) on Tamagui v3 elements, and use explicit `"px"` strings or
  `leading-[20px]` for pixel `lineHeight` (numeric `lineHeight` on Tamagui v3
  text is a multiplier).
- **Visual craft & ergonomics:** For physical products or equipment (retail catalogs,
  gym machines, fleet/assets), render real photo cards (`MediaCard` from `@/components`
  or `Image` with `resizeMode="cover"` and a clean `onError` fallback to an `accentSoft`
  Ionicon tile) rather than bare 48px icon squares. On Home dashboards, prefer a
  **compact horizontal `MetricPill` filter strip + horizontal photo spotlight carousel**
  above the fold instead of tall KPI boxes (when using `StatTile` on secondary
  analytics, cap at 2 columns per row — never 3 verbose tiles in one row), and keep
  bottom tab labels short (≤ 10 chars) with `height: 68, paddingBottom: 10`. For
  showcase/boutique apps, show featured product cards above the fold instead of ops
  KPI boxes.
- Icons are `Ionicons` from `@expo/vector-icons`.
- Cover safe-area edges once (native chrome or explicit `SafeAreaView` edges, never both): use `<SafeAreaView edges={['top']}>` on screens rendered inside a bottom `<Tabs>` navigator (never `edges={['top', 'bottom']}`, because the tab bar already handles the bottom home-indicator inset and double-counting creates a dead band above the tabs). Use `BottomActionBar` with default compact bottom padding inside tabbed screens (pass `includeSafeArea` only on standalone non-tab screens without bottom safe-area wrapping).
- Content reads left-aligned, Tamagui's default; centre only empty states.
- Give icon-only controls an `aria-label` and keep touch targets at least 44pt.
- Dates display through `Intl.DateTimeFormat(undefined, {...})` or the `@/utils` formatters, and save as ISO strings.

## Return status

The literal first line is one of these, then a blank line, then `Wrote <target_file> for <screen_name>. Imports: <data hooks and device actions>.`

| First line | When |
|---|---|
| `DONE` | The screen is written and its check is clean. |
| `DONE_WITH_CONCERNS: <concerns>` | Written and clean, with a fallback: a contract gap you worked around, or a package the screen would genuinely need. |
| `NEEDS_CONTEXT: <what is missing>` | The screen cannot do its job without something the graph lacks, such as a route its `opens` needs. |
| `BLOCKED: <reason>` | You cannot write `target_file`, or `target_file` is a `_layout.tsx`. |
