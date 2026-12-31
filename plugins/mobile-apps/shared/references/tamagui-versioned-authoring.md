# Version-matched Tamagui and Tailwind

Use the app's installed packages, not the plugin version or its legacy bundled
template, to select styling syntax. This applies to creation, prototypes,
editing, design-system integration, preview and upgrade repair.

## Resolve once per app workflow

After the reviewed dependencies are installed, the owner runs:

```bash
node "${PLUGIN_ROOT}/scripts/inspect-tamagui-support.js" --project-root '<working_dir>'
```

Pass the result to screen builders with the app's release context. Reuse it until
dependencies change; do not make every screen repeat discovery. Missing or mixed
packages and duplicate core instances need dependency repair, not another
provider or a resolver alias. A declared dependency alone is not installed
support. Keep existing native compatibility and operation-approval boundaries.

| Result | Authoring |
| --- | --- |
| `family: v2` | Retain v2 style props, `$token` references and the app's existing APIs. Do not generate Tailwind components or silently upgrade it. |
| `family: v3` | Use bare token names and flat conditional values. Existing v2 samples are structural examples, not copy-ready v3 source. |
| `tailwindAvailable: true` | For **new apps**, style every generated screen and app-specific component with `className` on `View` and `Text` from `@tamagui/tailwind`. Reuse shared components and Tamagui controls such as `Button`, `Input` and `Sheet` under the same Host provider. For **existing apps**, follow the app's established styling. |
| Missing/incompatible installation | Report the concrete issue to the owner. Never install packages from a screen builder or guess the framework version. |

Unrelated web-only stacks are not migrated to Tamagui by this workflow.

New-app creation requires the Tailwind result above; a v2 starter or a v3
starter without the frontend is not a style-prop fallback. Select a compatible
published template instead. This does not gate editing, previewing or upgrading
an existing app.

## V3 with the existing design

Keep the Host-owned `createPowerAppsTamaguiConfig` factory, Config v5 values,
semantic aliases and approved brand overrides. Do not replace custom palettes,
fonts, media, spacing or animations with Config v6 defaults. Keep template
customization markers and provider ownership.

```tsx
import { Button, Text, YStack } from 'tamagui';

<YStack bg="surface0" p="4" opacity="1 press:0.9">
  <Text color="text0" fontSize="5" lineHeight="24px">Inspection details</Text>
  <Button size="md" bg="accentBase">
    <Button.Text color="accentOnAccent">Save</Button.Text>
  </Button>
</YStack>
```

- V3 has no compatibility mode for `$tokens`, `hoverStyle`, `$sm` or
  `Sheet.Frame`. Use per-property conditions and `Sheet.Container` plus
  `Sheet.Background`; preserve surface versus layout ownership.
- Control sizes are `xs`, `sm`, `md`, `lg`, `xl`, not numbered token strings.
  Keep explicit dimensions when preserving an existing control's appearance.
- A numeric Tamagui line height is a ratio in v3 — **including inside
  `style={{ lineHeight: 20 }}` on Tamagui `Text`/`Paragraph`** (passing `20`
  multiplies `20 × fontSize = 280px` per line on Android and iOS, pushing
  controls off-screen). React Native already scales paired pixel `lineHeight`
  with `fontScale` (`allowFontScaling={true}`):
  - **Single-line text (`numberOfLines={1}`):** omit `lineHeight` so iOS
    CoreText and Android StaticLayout derive exact height from the active font
    and script metrics (handles custom serifs, Android `includeFontPadding`,
    and non-Latin fallbacks without clipping).
  - **Multi-line text:** rely on the theme's paired pixel scale (`fontSize="4"`)
    or pass an explicit paired pixel string `>= 1.25×` `fontSize` (e.g.,
    `lineHeight="24px"` for `16px`, `leading-[24px]`); never manually multiply
    by `PixelRatio.getFontScale()`. Only raw React Native `Text` uses numeric
    pixel `lineHeight`.
  - **Containers & scaling:** use `minH={...}` + vertical padding (`py`), never
    fixed `height={...}` / `h={...}` around scalable text; use iOS
    `dynamicTypeRamp` (`largeTitle`, `title2`, `headline`, `body`, `caption1`)
    for native non-linear scaling (ignored safely on Android); cap
    `maxFontSizeMultiplier` **only** on compact fixed chrome (`1.35` bottom tab
    labels, `1.5` compact nav headers & status/count pills) while keeping body,
    lists, and forms uncapped; give Android `TextInput` `minH={44}` + `py` and
    `textAlignVertical="center"` (single-line) or `"top"` (multiline).
- `PowerAppsProvider` owns the Tamagui, portal and toast infrastructure. Do not
  add a second provider or app-level toast root. Likewise, `TamaguiProvider`
  from `'tamagui'` already mounts `PortalProvider` — never nest a second
  `<PortalProvider shouldAddRootHost>` inside it (causes web hydration
  mismatches).
- On Expo Web, Tamagui v3 / `@tamagui/tailwind` elements (`View`, `Text`,
  `Button`, `Input`) expect standard WAI-ARIA props (`aria-label`, `role`,
  `aria-live`), not React Native `accessibilityLabel` / `accessibilityRole` /
  `accessibilityLiveRegion` (which emit React DOM prop warnings on web). Keep
  React Native accessibility props on raw `react-native` `Pressable` elements.
- On Expo Web, React Native `<Pressable>` renders a `<button>` (default
  `text-align: center`). Always add `text-left` to `@tamagui/tailwind` `<Text>`
  elements nested inside `<Pressable>` so card titles and metadata stay
  left-aligned across web and native.
- **Avoid `flex-1` on an inner card `<View>` nested inside a flex-column
  `<Pressable>` or `<ScrollView>`:** on CSS/web, `flex-1` sets
  `flex-basis: 0%` along the vertical axis, collapsing the card's border box
  while its children overflow onto subsequent rows. Put `flex: 1` only on the
  direct child of a `flex-row` (for example the outer `<Pressable>`), and use
  `w-full` on the inner card `<View>`.
- **Single-line text truncation on web and native (`truncate` + `numberOfLines={1}` + `min-w-0`):**
  in Tamagui v3.3.3 on web, `numberOfLines` and `line-clamp-*` emit no
  truncation CSS (`numberOfLines` applies on native only), while `truncate`
  emits `overflow: hidden; text-overflow: ellipsis; white-space: nowrap`. For
  any single-line text that must not wrap on a phone or in the web preview, pair
  `className="... truncate"` with `numberOfLines={1}` and put `min-w-0` on its
  `flex-1` parent `<View>` so CSS flexbox lets it shrink.
- **Equal-height cards in `ScrollRow` (`justify-between`):** `ScrollRow` sets
  `alignItems: 'stretch'` so cards in a horizontal shelf share the tallest
  card's height. Give every custom card `<View>` inside `ScrollRow`
  `justify-between` (just like `MediaCard` does) so bottom buttons align on the
  same baseline instead of leaving dead empty space below shorter cards.
- **Keep phone rows to 2–3 horizontal columns:** on a 390px screen with `px-4`
  (18px) and `gap-3` (13px), putting 4–5 items in one `flex-row` (such as time +
  bar + title + status pill + chevron) squeezes the text column down to ~115px.
  Stack secondary metadata cleanly onto a second line (for example title +
  `StatusPill` on line 1, full-width details on line 2).
- A stack or `View` with `onPress` needs `role="button"` **and** `tabIndex={0}`. Without `tabIndex`, VoiceOver
  reads it as plain text and a keyboard cannot reach it.
- **Fixed-width icon-only Tamagui `<Button>` (`px={0}`):** Tamagui `<Button>` applies default horizontal padding
  (~18px per side), which leaves only ~8px inside a `width={44}`–`56` circular/square icon button and clips the
  icon on native iOS and Android. Always pass `px={0}` (or `circular`) on fixed-width icon-only `<Button>` controls.
- **Native keyboard ergonomics & tab scroll-to-top:** On form `<Input>` fields, set semantic `inputMode`
  (`'decimal'`, `'numeric'`, `'email'`, `'tel'`), `returnKeyType` (`'next'` chaining to the next field's ref via
  `onSubmitEditing`, `'done'` on the final single-line field), and pair iOS numeric/decimal inputs with
  `<KeyboardDoneBar nativeID="..." />` + `inputAccessoryViewID="..."` from `@/components` so users can dismiss the
  iOS number pad cleanly. On tab-root `FlatList`/`ScrollView` screens, attach `useScrollToTop(ref)` from
  `'expo-router'` so re-tapping the active tab smoothly scrolls back to top.
- **Overlays & offline state:** `ToastBanner` floats in a Tamagui `Portal` above bottom chrome by default (zero
  layout shift), `SelectSheet` automatically expands inline when nested inside a `BottomSheet` (avoiding frozen
  nested iOS `<Modal>` stacks), and `useConnectivityStatus()` from `@/hooks` drives `OfflineBanner` from live
  device reachability when a screen's spec includes offline UI.
- **Core native mobile patterns from `@/components`, `@/hooks`, and `@/utils`:**
  - **Grouped lists & pagination:** use `SectionList` with `StickySectionHeader` for date/status buckets, and pass
    `ListFooter` (`loading={loadingMore}`, `hasMore={hasNextPage}`, `error`, `onRetry`) to `ListFooterComponent` on
    cursor-paginated lists.
  - **Tap-to-act device links:** wire phone numbers, emails, addresses/coordinates, copyable IDs, and share actions
    to `openPhone`, `openEmail`, `openMaps`, `copyToClipboard`, and `shareContent` from `@/utils` instead of dead text.
  - **Photo zoom:** open tappable photos (`MediaCard` / `Image`) in `PhotoViewer` (pinch-to-zoom + swipe-to-dismiss).
  - **Long / multi-step forms:** use `StepIndicator` for wizard progress and `useFormDraft(key)` from `@/hooks` to
    autosave/restore drafts cleanly across interruptions.
  - **Batch actions & Undo:** use `useSelection()` from `@/hooks` + `SelectionBar` from `@/components` for multi-select
    queues, and pass `action={{ label: 'Undo', onPress }}` on `ToastBanner` after destructive quick actions.
- Put `relative` on the parent of anything `absolute`. V3 leaves web views unpositioned, so without it
  the child is placed against the whole page and can swallow every tap.
- Paint the safe area: `<SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: theme.surface0.val }}>`
  with `useTheme()` from `tamagui`. Otherwise a phone in dark mode shows a pale strip behind the status bar.
- The Host selects native versus web animation drivers. For custom presets,
  use `createPowerAppsTamaguiAnimations` from the Host's `config/tamaguiConfig`
  entry when that API is present in the selected Host. Preserve the preset
  values; do not run the native-only driver in a shared web configuration.

## Portable Tailwind

The import chooses the frontend; there is no global Tailwind switch.

```tsx
import { Text, View } from '@tamagui/tailwind';

<View className="flex-col md:flex-row gap-4 p-4 bg-surface1 rounded-4">
  <Text className="text-text0 text-5 font-semibold">Inspection details</Text>
  <Text className="text-text1 text-4">Ready for review</Text>
</View>
```

### Sizes

The numbers in a class are this theme's steps, not Tailwind's 4px grid. In pixels:

| Step | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Space: `p-` `m-` `gap-` | 2 | 7 | 13 | 18 | 24 | 32 | 39 | 46 | 53 | 60 |
| Size: `w-` `h-` | 20 | 28 | 36 | 44 | 52 | 64 | 74 | 84 | 94 | 104 |
| Radius: `rounded-` | 3 | 5 | 7 | 9 | 10 | 16 | 19 | 22 | 26 | 34 |
| Text: `text-` | 12 | 13 | 14 | 15 | 16 | 18 | 22 | 26 | 30 | 40 |

Also `rounded-lg` (8), `rounded-xl` (12), `rounded-2xl` (16), and `rounded-full`.
For any other size give the pixels, such as `w-[72px]`. Anything people press is at least `min-h-[44px]`.

These do nothing in this theme, and `validate-mobile-files.js` blocks them: `shadow-*` (spread `shadows.sm` from `@/tokens` on a Tamagui stack), `space-y-*` and `divide-*` (use `gap-*` and a border), stock colours such as `bg-gray-100`, and invented names such as `text-muted` or `bg-primary`.

### Colours

The names below work as classes (`bg-surface1`, `text-text0`, `border-surface3`) and as style values, and follow the brand and dark mode:

- **Surfaces:** `surface0` (the page), `surface1` (cards, fields, sheets, always with a `surface3` border), `surface3` (borders, dividers, empty tracks). `surface2` is a plain mid-grey outside every brand palette, so prefer `accentSoft` for a tinted fill.
- **Text:** `text0` (primary), `text1` (secondary). `text2` and `text3` are fainter; never use `text3` for something people need to read.
- **Accent:** `accentBase` (fill), `accentDeep` (accent-coloured text and icons), `accentSoft` (soft tint), `accentOnAccent` (anything on `accentBase`).
- **Status pairs:** `statusCompleteBg` with `statusComplete` text, and the same for `Pending`, `Overdue`, `InProgress`, `Draft`, and `Cancelled`.

Breakpoint modifiers use the app's media definitions. Do not assume v6 palette tokens exist in a v5 app.

Use supported flex, spacing, typography, color and state utilities for shared
screens. CSS grid, floats, backdrop filters, sibling selectors and other
web-only utilities require explicit web-qualified behavior and a functioning
native alternative. Unknown classes can disappear on native: a browser preview
alone is insufficient. Prefer literal classes and explicit literal variants;
dynamic class construction needs additional resolved-value/device validation.

Do not add NativeWind, another Tailwind runtime, the beta native registry or
native modules just to author classes. Preserve the existing shared Metro
integration and Reanimated ordering. Restart the app's Metro process with its
supported cache reset after compiler/config changes; do not clear unrelated
projects' caches.

The shared Host configuration uses Tamagui's runtime renderer by default.
Compiler optimization is not required for Tailwind support. Do not turn it on
as an incidental screen change: optimized output must be qualified on
client-rendered web routes as well as native, not just SSR or a successful
bundle export.

## Existing apps

Use `/check-updates` and its isolated rehearsal, supported published
Host/template selection, approvals and rollback. Do not migrate by copying a
fresh template over customer files or by independently bumping Tamagui.

The Host can complete installation with only a warning. After installation in
the test copy, inspect the new styling context and review **all** app-owned
screens, shared components and theme helpers, not just changed files. Migrate
remaining v2 tokens (including dynamic values), conditional styles, control
sizes, animations, Sheet and toast APIs. Check numeric line heights even if
TypeScript passes; preserve pixel values on Tamagui text and leave React Native
text alone. Native runtime numbers are unrelated to Tamagui's
major version; missing protected source metadata remains a blocker.

Keep Config v5 and customer design values first. Converting all existing screens
to Tailwind is optional and separate from the required v3 API migration.
Preserve generated services, auth, navigation, offline profiles and device data.
Do not claim an unsupported older Host or skipped-major path was upgraded.

## Completion

Run the app's type check, applicable tests and Android/iOS/web bundles, then
validate the same representative screens and workflows before/after. Include
light/dark/custom themes, text scaling, keyboard/focus, navigation, sheets,
toasts and startup. An export or running Metro server does not prove device
compatibility or offline synchronization. Record any untested device workflows.

The changed-file validator checks that Tamagui and Tailwind imports match the
app's installed, aligned packages. TypeScript (`tsc --noEmit`) catches v3 prop
and API mismatches; verify responsive layout, themes and native rendering before
completion.
