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
  controls off-screen). Always use explicit `px` strings (`lineHeight="20px"`,
  `style={{ lineHeight: "20px" }}`, or Tailwind `leading-[20px]`) on Tamagui
  text elements. Only raw React Native `Text` uses numeric pixel `lineHeight`.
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

Read the actual config before choosing classes. With retained Config v5 values,
`p-4` is 18px, not Tailwind's usual 16px, and numeric width/height classes bind
to Tamagui's `size` scale rather than Tailwind's 4px grid (for example `w-8 h-8`
resolves to `$8` = 64px rather than 32px, and `w-5` resolves to 52px rather than
20px). Use explicit bracket pixel utilities (`w-[28px] h-[28px]`,
`w-[44px] h-[44px]`, `w-[72px] h-[72px]`) for fixed-size icon buttons, steppers,
badges, and avatars so compact row controls do not crowd out sibling text.
Breakpoint modifiers use the app's media definitions. Semantic colors such as
`bg-surface1`, `text-text0` and `bg-accentBase` come from the same themes as
style props. Do not assume v6 palette tokens exist in a v5 app.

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
