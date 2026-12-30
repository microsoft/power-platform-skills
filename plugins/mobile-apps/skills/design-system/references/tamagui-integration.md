# Tamagui Integration

Internal reference used by `/create-mobile-app` Step 9.2 (screens first) or Step 9b (data model first) and `/edit-app` Step 5
after `/design-system` writes approved brand artifacts. This is not a
user-invocable skill.

The native host owns the baseline Tamagui contract. Generated applications
must extend that contract rather than copying its semantic aliases, color
parsing, contrast selection, animations, or font fallback into each app.

First follow [version-matched authoring](../../../shared/references/tamagui-versioned-authoring.md).
The semantic names below remain the same across versions: v2 references them
as `$surface0`; v3 uses `surface0` or Tailwind `bg-surface0`. Keep Config v5
values and approved custom themes when adding v3/Tailwind support; do not
silently replace them with Config v6.

## Goal

- Keep `$surface0`-`$surface3`, `$mediaSurface`, `$accent*`, `$text*`, status
  foreground/background pairs, and `fonts.mono` available in every app.
- Use `createPowerAppsTamaguiConfig` as the only Tamagui config factory.
- On supporting hosts, prefer declarative `{ look }` (`brand/look.ts`) so
  `PowerAppsProvider` derives Host `ThemeTokens` and loads `look.fonts`
  automatically without touching `app/_layout.tsx`.
- On legacy hosts without `PowerAppsLook`, use `withPowerAppsSemanticAliases`
  when applying `brand/tokens.ts` and export the resolved light and dark app
  themes so `PowerAppsProvider` and Tamagui consume the same semantic values.
- Do not add an outer `TamaguiProvider`, `PortalProvider`, app-owned `Toaster`,
  `GestureHandlerRootView`, or `QueryClientProvider`.

## Mode Selection

| Condition | Action |
|---|---|
| (`brand/look.ts` exists or installed host supports `PowerAppsLook`) **and** `app/_layout.tsx` does **not** import legacy `appLightTheme`/`appDarkTheme` or `../brand/fonts` | **Highest priority (preferred).** Use [Declarative Look](#declarative-look-brandlookts--preferred-on-supporting-hosts): preserve `const customConfig = { look }` in `tamagui.config.ts`, leave `app/_layout.tsx` untouched, and do **not** overwrite `{ look }` with legacy `appLightTheme`/`appDarkTheme` exports. When approved custom light/dark palettes exist (`brand/tokens.ts` / `brand/tokens.dark.ts`), wire them via `light: brandTokens.color` / `dark: darkTokens.color` in `brand/look.ts` (or re-run `apply-look.js`). |
| Legacy host (no `brand/look.ts`), or an upgraded host whose `app/_layout.tsx` still imports `appLightTheme`/`appDarkTheme` or `../brand/fonts`, and approved design includes a custom dark palette | Retain legacy wiring so `app/_layout.tsx` imports keep working: apply brand-import mode plus the conditional dark-palette branch below; require its approved artifact and export shape. |
| Legacy host (no `brand/look.ts`), or an upgraded host whose `app/_layout.tsx` still imports legacy theme/font exports, and `brand/tokens.ts` exists | Retain legacy wiring: apply the brand-import implementation below. |
| `## Design` requires custom tokens but `brand/tokens.ts` is missing | Materialize the approved tokens first, then apply Declarative Look (eligible supporting hosts) or brand-import mode (legacy hosts / legacy layouts). |
| No custom design tokens exist | Verify the template calls `createPowerAppsTamaguiConfig({})`; make no config edit. |

The alias-only path is now a verification step. The host factory already
provides the complete semantic alias and font contract.

## Base Template

The current template starts with:

```ts
import { createPowerAppsTamaguiConfig } from '@microsoft/power-apps-native-host/config/tamaguiConfig';

// CUSTOMIZATION START - DO NOT REMOVE OR RENAME THE COMMENT
// Add or replace Tamagui configuration values here.
const customConfig = {};
// CUSTOMIZATION END - DO NOT REMOVE OR RENAME THE COMMENT

export const tamaguiConfig = createPowerAppsTamaguiConfig(customConfig);
export default tamaguiConfig;

export type Conf = typeof tamaguiConfig;
declare module 'tamagui' {
  interface TamaguiCustomConfig extends Conf {}
}
```

Keep `createPowerAppsTamaguiConfig`, the exports, and the `declare module
'tamagui'` block. Replace only the customization region and add the required
imports.

## Declarative Look (`brand/look.ts` — Preferred on Supporting Hosts)

When the app's installed `@microsoft/power-apps-native-host` supports `PowerAppsLook` (`createPowerAppsTamaguiConfig({ look })`), `apply-look.js` writes a concise `brand/look.ts` and wires only `{ look }` inside `tamagui.config.ts`:

```ts
// CUSTOMIZATION START - DO NOT REMOVE OR RENAME THE COMMENT
import { look } from './brand/look';

const customConfig = { look };
// CUSTOMIZATION END - DO NOT REMOVE OR RENAME THE COMMENT
```

In declarative mode, `PowerAppsProvider` automatically derives Host light/dark `ThemeTokens` from `tamaguiConfig` and loads `look.fonts` (native `expo-font` + web `@font-face` with a 1500ms fallback), so `app/_layout.tsx` stays untouched and no `brand/fonts.ts` helper is generated.

`PowerAppsLook` is composable — makers or `/design-system` (for example importing a Figma design system or W3C Design Tokens export) can edit `brand/look.ts` directly without touching `tamagui.config.ts` or `app/_layout.tsx`:

```ts
import type { PowerAppsLook } from '@microsoft/power-apps-native-host/config/tamaguiConfig';

export const look = {
  direction: 'product', // optional baseline when overriding only specific tokens
  primary: '#FC8019', // optional: host derives AA accentDeep + vibrant accentBase + auto ink
  light: { bg: '#FAFBFC', border: '#DFE1E6' }, // optional exact Figma light palette
  dark: { bg: '#0F1117', border: '#2F3541' }, // optional exact Figma dark palette
  fonts: {
    // any @expo-google-fonts/* export or local corporate .ttf via require('../assets/fonts/...')
  },
  tokens: {
    // optional Figma spacing, radius, size, zIndex, or color tokens (merged over v5 + v6 defaults;
    // `as const satisfies PowerAppsLook` preserves literal Tamagui token autocomplete like `$card`)
    radius: { sm: 6, card: 20 },
    space: { cardGap: 14 },
  },
} as const satisfies PowerAppsLook;
```

Older host releases automatically fall back to the legacy Brand Import / Root Provider Wiring path below (`scripts/lib/apply-look-legacy.js`).

## Brand Import

When `brand/tokens.ts` exists, merge the approved brand palette into the current configuration through `withPowerAppsSemanticAliases` while leaving `tokens` owned by `createPowerAppsTamaguiConfig`. Preserve existing fonts, animations, media settings, named themes and unrelated tokens. The fresh-app shape below is not a replacement template for an existing customized app.

```ts
import { defaultConfig } from '@tamagui/config/v5';
import {
  createPowerAppsTamaguiConfig,
  withPowerAppsSemanticAliases,
} from '@microsoft/power-apps-native-host/config/tamaguiConfig';
import type {} from 'tamagui';

// CUSTOMIZATION START - DO NOT REMOVE OR RENAME THE COMMENT
import { tokens as brandTokens } from './brand/tokens';

export const appLightTheme = withPowerAppsSemanticAliases(
  defaultConfig.themes.light,
  brandTokens.color,
);

export const appDarkTheme = withPowerAppsSemanticAliases(
  defaultConfig.themes.dark,
  {
    primary: brandTokens.color.primary,
    accent: brandTokens.color.accent,
    statusSuccess: brandTokens.color.statusSuccess,
    statusWarning: brandTokens.color.statusWarning,
    statusDanger: brandTokens.color.statusDanger,
    statusInfo: brandTokens.color.statusInfo,
  },
);

const customConfig = {
  themes: {
    ...defaultConfig.themes,
    light: appLightTheme,
    dark: appDarkTheme,
  },
};
// CUSTOMIZATION END - DO NOT REMOVE OR RENAME THE COMMENT

export const tamaguiConfig = createPowerAppsTamaguiConfig(customConfig);
export default tamaguiConfig;

export type Conf = typeof tamaguiConfig;
declare module 'tamagui' {
  interface TamaguiCustomConfig extends Conf {}
}
```

Do not pass `tokens: createTokens({ ...defaultConfig.tokens, ... })` into
`createPowerAppsTamaguiConfig` on Tamagui v3 (`family: v3` from
`inspect-tamagui-support.js`): the Host factory merges `@tamagui/config/v6` named/Tailwind tokens
beneath Config v5 and expects raw token numbers rather than `createTokens()`
`Variable<number>` wrappers. Passing a v5-only `tokens` object strips v6/Tailwind
keys and fails `PowerAppsTamaguiConfigOverrides` type checks (including narrowed
`radius.sm`). Keep `tokens` host-owned and import raw spacing/radius numbers
from `./brand/tokens` when a screen needs custom brand dimensions.

Without an approved custom dark palette, light mode receives the brand palette's
surfaces, text, accents, and statuses. This default dark branch keeps Config v5
dark surfaces and text while carrying the approved accent and status colors.
When custom dark is approved, apply the conditional branch below instead.

Never copy `parseColorChannels`, `readableForeground`, or
`withSemanticAliases` into the app. The host helper owns those rules.

Never remap brand space keys (`xs`, `sm`, `md`, `lg`, `xl`, `2xl`, `3xl`,
`4xl`) onto Tamagui numeric keys. Preserve the default numeric scale.

## Approved dark palette (conditional)

This branch is required for both `/create-mobile-app` Step 9.2 (screens first) or Step 9b (data model first) and `/edit-app`
Step 5 when the approved design includes a custom dark palette. Without one,
keep the Brand Import example above unchanged and do not import a nonexistent
dark file. An unapproved file's presence alone does not authorize wiring it.

`/design-system` writes `brand/tokens.dark.ts` with this exact named export.
The color keys match `BrandTokens['color']`, but their values are the approved
dark palette, not the light palette's literal types:

```ts
import type { BrandTokens } from './tokens';

export const darkTokens = {
  color: {
    bg: '{{approved-dark-bg}}',
    surface: '{{approved-dark-surface}}',
    primary: '{{approved-dark-primary}}',
    accent: '{{approved-dark-accent}}',
    text: '{{approved-dark-text}}',
    textMuted: '{{approved-dark-text-muted}}',
    border: '{{approved-dark-border}}',
    statusSuccess: '{{approved-dark-success}}',
    statusWarning: '{{approved-dark-warning}}',
    statusDanger: '{{approved-dark-danger}}',
    statusInfo: '{{approved-dark-info}}',
  },
} as const satisfies { color: { [K in keyof BrandTokens['color']]: string } };
```

After verifying that artifact, add this import in `tamagui.config.ts` and
**replace**, do not duplicate, the Brand Import example's `appDarkTheme` declaration:

```ts
import { darkTokens } from './brand/tokens.dark';

export const appDarkTheme = withPowerAppsSemanticAliases(
  defaultConfig.themes.dark,
  darkTokens.color,
);
```

The full dark palette supplies surfaces/text as well as accents/statuses.
Keep `appLightTheme` sourced from `brandTokens.color`, and keep
`customConfig.themes.dark: appDarkTheme`. The Root Provider Wiring below must
map that same resolved `appDarkTheme` into `brandedDarkTheme` and pass it through
`PowerAppsProvider darkTheme={brandedDarkTheme}`; do not map light tokens there or
introduce a parallel theme registry/provider. Include any requested switch UI in
the owner's approved screen scope.

Missing files, missing exports/keys, or unresolved placeholder values block
custom-dark integration. Do not silently fall back to default dark surfaces
and report the approved palette as applied. Return the mismatch to the owner.

## Restored dark state

For refresh or rollback, first follow
[the snapshot contract](./refresh-flow.md#snapshot-contract) and reconcile the
Design plan with the resulting approved state. Do not choose a branch from the
mere presence of `brand/tokens.dark.ts` or the abandoned newer plan.

- **Approved custom dark restored:** verify the exact restored `darkTokens`
  artifact, then apply the conditional branch above so `appDarkTheme` consumes
  the restored `darkTokens.color`, not the previous palette.
- **Default dark restored or custom dark removed:** remove only stale
  `tokens.dark` imports and custom-dark overrides from the theme configuration.
  Use the unchanged Brand Import default dark declaration, retaining Config v5
  dark surfaces/text and approved light-brand accents/statuses. Do not import or
  create an absent dark file, and do not delete unrelated theme customizations.
- **Both branches (legacy hosts):** rebuild `brandedDarkTheme` from the same resolved
  `appDarkTheme` using Root Provider Wiring below, preserving unrelated provider
  props, and perform the validation below. On **declarative hosts (`brand/look.ts`)**,
  keep `const customConfig = { look }` in `tamagui.config.ts`, update `brand/look.ts`
  (`dark: darkTokens.color` when custom dark is approved; omit `dark` and remove any
  stale `./tokens.dark` import when default dark is restored), and leave `app/_layout.tsx`
  untouched. Artifact-only callers must return this runtime dependency to their owner,
  not claim the app already uses it.

## Root Provider Wiring

Tamagui components read the themes above through `useTheme()`. Shared host
components and navigation read `ThemeTokens` through `useThemeTokens()`.
Build the provider themes from the exported app themes so both channels use
the same semantic colors:

```tsx
import {
  PowerAppsProvider,
  lightTheme as hostLightTheme,
  darkTheme as hostDarkTheme,
} from '@microsoft/power-apps-native-host';
import type { ThemeTokens } from '@microsoft/power-apps-native-host';

import tamaguiConfig, {
  appDarkTheme,
  appLightTheme,
} from '../tamagui.config';

const brandedLightTheme: ThemeTokens = {
  ...hostLightTheme,
  surface0: appLightTheme.surface0,
  surface1: appLightTheme.surface1,
  surface2: appLightTheme.surface2,
  surface3: appLightTheme.surface3,
  surface4: appLightTheme.color6,
  text0: appLightTheme.text0,
  text1: appLightTheme.text1,
  text2: appLightTheme.text2,
  text3: appLightTheme.text3,
  accentDeep: appLightTheme.accentDeep,
  accentBase: appLightTheme.accentBase,
  accentSoft: appLightTheme.accentSoft,
  accentOnAccent: appLightTheme.accentOnAccent,
};

const brandedDarkTheme: ThemeTokens = {
  ...hostDarkTheme,
  surface0: appDarkTheme.surface0,
  surface1: appDarkTheme.surface1,
  surface2: appDarkTheme.surface2,
  surface3: appDarkTheme.surface3,
  surface4: appDarkTheme.color6,
  text0: appDarkTheme.text0,
  text1: appDarkTheme.text1,
  text2: appDarkTheme.text2,
  text3: appDarkTheme.text3,
  accentDeep: appDarkTheme.accentDeep,
  accentBase: appDarkTheme.accentBase,
  accentSoft: appDarkTheme.accentSoft,
  accentOnAccent: appDarkTheme.accentOnAccent,
};

<PowerAppsProvider
  tamaguiConfig={tamaguiConfig}
  defaultTheme={colorScheme === 'dark' ? 'dark' : 'light'}
  theme={brandedLightTheme}
  darkTheme={brandedDarkTheme}
>
  <Slot />
</PowerAppsProvider>
```

Preserve the existing auth, app config, schema map, offline profile, telemetry,
and custom provider props when applying this change.

`SafeAreaProvider` owns context only. Do not wrap `<Slot />` in a root
`SafeAreaView`; rendered routes own their visible safe-area edges.

## Validation

After Tamagui or provider changes:

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
npx --no-install tsc --noEmit
```

Also verify that `tamagui.config.ts` contains no local color parser or semantic
alias implementation:

- **Declarative Look (`brand/look.ts`):** verify `tamagui.config.ts` keeps
  `const customConfig = { look }` (not overwritten by legacy `appLightTheme` /
  `appDarkTheme` wiring), `app/_layout.tsx` remains untouched (no redundant
  legacy `brandedLightTheme`/`brandedDarkTheme` or `useAppFonts` hook), and any
  approved custom dark palette is wired into `brand/look.ts` (via `direction` or
  `dark: darkTokens.color`). After restoring default dark, verify `brand/look.ts`
  has no stale `./tokens.dark` import or custom `dark` override.
- **Legacy Brand Import (no `brand/look.ts`):** verify that both provider themes
  map every surface/text/accent value from `appLightTheme` / `appDarkTheme`.
  For the custom-dark branch, also verify the `darkTokens` import, that
  `appDarkTheme` consumes `darkTokens.color`, and that the resolved dark
  surface/text values reflect the approved palette rather than the light/default
  palette. A generated dark file alone does not satisfy this integration check.
  After restoring default dark, verify there is no stale `tokens.dark` import or
  custom-dark override and the provider reflects the base dark branch.

Runtime verification belongs to the owning create/edit flow; instruction-contract
tests alone are not native rendering evidence.
