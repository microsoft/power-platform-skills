#!/usr/bin/env node

'use strict';

/**
 * Gives an app its look: writes a design direction's light and dark palettes to `brand/`, wires them
 * into the app's theme, and copies the direction's rules into the plan, where screen builders read
 * them. The first preview then already has this app's colours in both modes.
 *
 *   node scripts/apply-look.js --working-dir <app> --direction saas
 *   node scripts/apply-look.js --working-dir <app> --direction saas --primary '#0F5132'
 *   node scripts/apply-look.js --working-dir <app>      # wire the palettes already in brand/
 *
 * `--primary` puts a brand colour on the direction. The theme uses that one colour for buttons,
 * links, and icons, so a colour too light to read on white, or too dark to read on a dark screen, is
 * shifted until it is readable there, and `adjusted` says so.
 *
 * Prints one JSON object. `status` is:
 *   ok       every file is written and wired; `changedFiles` lists what changed
 *   manual   the app's own theme or root layout is customised, so nothing was changed and
 *            design-system/references/tamagui-integration.md applies by hand
 *   blocked  the request cannot be done; `problems` says why
 *
 * An edited palette, or a plan with its own direction, is never replaced without `--replace`, which
 * a caller passes only after the maker approved the new one.
 */

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DIRECTIONS_DIR = path.join(__dirname, '..', 'skills', 'design-system', 'references', 'vibe');
const COLOR_KEYS = [
  'bg', 'surface', 'primary', 'accent', 'text', 'textMuted', 'border',
  'statusSuccess', 'statusWarning', 'statusDanger', 'statusInfo',
];
const MARKER = '// Written by apply-look.js';
const HEX = /^#[0-9a-f]{6}$/i;

// Curated Google Fonts recipes mapped to pure-JS `@expo-google-fonts/*` packages.
// Loaded 100% app-side via `expo-font` + `brand/fonts.ts` — zero changes to
// `@microsoft/power-apps-native-host`, zero native fingerprint drift, and `react-native-legal`
// surfaces exact SIL OFL 1.1 notices automatically from the installed app package(s).
const FONT_PRESET_RECIPES = {
  default: null,
  editorial: {
    id: 'editorial',
    label: 'Editorial (Lora + Inter)',
    packages: ['@expo-google-fonts/lora'],
    imports: ["import { Lora_600SemiBold, Lora_700Bold } from '@expo-google-fonts/lora';"],
    roles: {
      heading: { family: 'Lora', weights: { 600: 'Lora_600SemiBold', 700: 'Lora_700Bold' } },
    },
  },
  luxury: {
    id: 'luxury',
    label: 'Luxury (Playfair Display + Inter)',
    packages: ['@expo-google-fonts/playfair-display'],
    imports: ["import { PlayfairDisplay_600SemiBold, PlayfairDisplay_700Bold } from '@expo-google-fonts/playfair-display';"],
    roles: {
      heading: { family: 'PlayfairDisplay', weights: { 600: 'PlayfairDisplay_600SemiBold', 700: 'PlayfairDisplay_700Bold' } },
    },
  },
  friendly: {
    id: 'friendly',
    label: 'Friendly (Nunito + Inter)',
    packages: ['@expo-google-fonts/nunito'],
    imports: ["import { Nunito_600SemiBold, Nunito_700Bold, Nunito_800ExtraBold } from '@expo-google-fonts/nunito';"],
    roles: {
      heading: { family: 'Nunito', weights: { 600: 'Nunito_600SemiBold', 700: 'Nunito_700Bold', 800: 'Nunito_800ExtraBold' } },
    },
  },
  geometric: {
    id: 'geometric',
    label: 'Geometric (DM Sans)',
    packages: ['@expo-google-fonts/dm-sans'],
    imports: ["import { DMSans_400Regular, DMSans_500Medium, DMSans_700Bold } from '@expo-google-fonts/dm-sans';"],
    roles: {
      heading: { family: 'DMSans', weights: { 400: 'DMSans_400Regular', 500: 'DMSans_500Medium', 700: 'DMSans_700Bold' } },
      body: { family: 'DMSans', weights: { 400: 'DMSans_400Regular', 500: 'DMSans_500Medium', 700: 'DMSans_700Bold' } },
    },
  },
  expressive: {
    id: 'expressive',
    label: 'Expressive (Space Grotesk + JetBrains Mono)',
    packages: ['@expo-google-fonts/space-grotesk', '@expo-google-fonts/jetbrains-mono'],
    imports: [
      "import { SpaceGrotesk_600SemiBold, SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk';",
      "import { JetBrainsMono_500Medium, JetBrainsMono_700Bold } from '@expo-google-fonts/jetbrains-mono';",
    ],
    roles: {
      heading: { family: 'SpaceGrotesk', weights: { 600: 'SpaceGrotesk_600SemiBold', 700: 'SpaceGrotesk_700Bold' } },
      mono: { family: 'JetBrainsMono', weights: { 500: 'JetBrainsMono_500Medium', 700: 'JetBrainsMono_700Bold' } },
    },
  },
  industrial: {
    id: 'industrial',
    label: 'Industrial Ops (Inter + JetBrains Mono)',
    packages: ['@expo-google-fonts/jetbrains-mono'],
    imports: ["import { JetBrainsMono_500Medium, JetBrainsMono_700Bold } from '@expo-google-fonts/jetbrains-mono';"],
    roles: {
      mono: { family: 'JetBrainsMono', weights: { 500: 'JetBrainsMono_500Medium', 700: 'JetBrainsMono_700Bold' } },
    },
  },
  data: {
    id: 'data',
    label: 'Data & Ops (IBM Plex Sans + Mono)',
    packages: ['@expo-google-fonts/ibm-plex-sans', '@expo-google-fonts/ibm-plex-mono'],
    imports: [
      "import { IBMPlexSans_400Regular, IBMPlexSans_600SemiBold, IBMPlexSans_700Bold } from '@expo-google-fonts/ibm-plex-sans';",
      "import { IBMPlexMono_500Medium, IBMPlexMono_600SemiBold } from '@expo-google-fonts/ibm-plex-mono';",
    ],
    roles: {
      heading: { family: 'IBMPlexSans', weights: { 400: 'IBMPlexSans_400Regular', 600: 'IBMPlexSans_600SemiBold', 700: 'IBMPlexSans_700Bold' } },
      body: { family: 'IBMPlexSans', weights: { 400: 'IBMPlexSans_400Regular', 600: 'IBMPlexSans_600SemiBold', 700: 'IBMPlexSans_700Bold' } },
      mono: { family: 'IBMPlexMono', weights: { 500: 'IBMPlexMono_500Medium', 600: 'IBMPlexMono_600SemiBold' } },
    },
  },
};

const VALID_FONT_PRESETS = new Set(Object.keys(FONT_PRESET_RECIPES));

const DIRECTION_FONT_PRESETS = {
  saas: 'default',
  product: 'geometric',
  showcase: 'editorial',
  playful: 'friendly',
  'polished-inspection': 'industrial',
  inspection: 'industrial',
};

function resolveInstalledFontPreset(root, requestedPreset) {
  const recipe = requestedPreset ? FONT_PRESET_RECIPES[requestedPreset] : null;
  if (!recipe) return { applied: null, recommendedPackages: [] };
  const missing = recipe.packages.filter(
    (pkg) => !fs.existsSync(path.join(root, 'node_modules', ...pkg.split('/'), 'package.json')),
  );
  if (missing.length > 0) {
    return { applied: null, recommendedPackages: missing };
  }
  return { applied: recipe.id, recommendedPackages: [] };
}

const toLf = (text) => text.replace(/\r\n/g, '\n');

// ─── Colour ──────────────────────────────────────────────────────────────────

const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** WCAG 2 relative luminance: https://www.w3.org/TR/WCAG22/#dfn-relative-luminance */
function luminance(hex) {
  const [r, g, b] = channels(hex)
    .map((value) => value / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** `amount` of `over` on top of `under`, from 0 to 1. */
function mix(over, under, amount) {
  const [a, b] = [channels(over), channels(under)];
  return `#${a.map((value, i) => Math.round(value * amount + b[i] * (1 - amount)).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/** The palette with `brand` as its primary colour, moved toward `toward` only as far as reading it needs. */
function withPrimary(palette, brand, { toward, tint, ratio, bgTint = 0, borderTint = 0 }) {
  for (let step = 0; step <= 100; step += 1) {
    const primary = mix(toward, brand, step / 100);
    const accent = mix(primary, palette.surface, tint);
    if ([palette.bg, palette.surface, accent].every((under) => contrast(primary, under) >= ratio)) {
      let next = { ...palette, primary, accent };
      // Subtly tint canvas and hairline borders toward the brand hue so branded apps feel cohesive
      // rather than a neutral wireframe with a pasted-on accent. Only apply when every readable
      // foreground token stays at or above the mode's WCAG AA threshold.
      if (bgTint > 0 || borderTint > 0) {
        const tintedBg = bgTint > 0 ? mix(primary, palette.bg, bgTint) : palette.bg;
        const tintedBorder = borderTint > 0 ? mix(primary, palette.border, borderTint) : palette.border;
        const foregrounds = ['text', 'textMuted', 'primary', 'statusSuccess', 'statusWarning', 'statusDanger', 'statusInfo'];
        const safe = foregrounds.every((fg) => contrast(next[fg], tintedBg) >= (fg === 'primary' ? ratio : 4.5));
        if (safe) next = { ...next, bg: tintedBg, border: tintedBorder };
      }
      return next;
    }
  }
  return palette;
}

// ─── Palettes & Per-Direction Profiles ───────────────────────────────────────

// Each direction carries its own geometry, density, surface elevation, and optical tracking so
// switching looks changes real layout rhythm and tactile feel — not only 11 color hexes.
const DEFAULT_PROFILE = {
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, '2xl': 32, '3xl': 48, '4xl': 64 },
  size: {
    buttonHeight: 48,
    inputHeight: 48,
    listRowHeight: 64,
    iconSize: 24,
    avatarSm: 32,
    avatarMd: 40,
    avatarLg: 56,
  },
  radius: { sm: 6, md: 10, lg: 16, full: 9999 },
  surface: { elevation: 'subtle', cardShadow: 'sm', cardBorderWidth: 1, rowStyle: 'hairline' },
  typography: {
    display: { family: 'Inter', size: 28, weight: '700', lineHeight: 1.2, tracking: -0.5 },
    heading: { family: 'Inter', size: 22, weight: '600', lineHeight: 1.25, tracking: -0.3 },
    title: { family: 'Inter', size: 18, weight: '600', lineHeight: 1.3, tracking: -0.15 },
    body: { family: 'Inter', size: 16, weight: '400', lineHeight: 1.5, tracking: 0 },
    bodySm: { family: 'Inter', size: 14, weight: '400', lineHeight: 1.4, tracking: 0 },
    caption: { family: 'Inter', size: 12, weight: '500', lineHeight: 1.3, tracking: 0.1 },
    mono: { family: 'monospace', size: 14, weight: '400', lineHeight: 1.4, tracking: 0 },
  },
};

const DIRECTION_PROFILES = {
  saas: {
    ...DEFAULT_PROFILE,
    size: { ...DEFAULT_PROFILE.size, buttonHeight: 46, inputHeight: 46, listRowHeight: 60 },
    radius: { sm: 6, md: 10, lg: 14, full: 9999 },
    surface: { elevation: 'subtle', cardShadow: 'sm', cardBorderWidth: 1, rowStyle: 'hairline' },
    typography: {
      ...DEFAULT_PROFILE.typography,
      display: { family: 'Inter', size: 28, weight: '700', lineHeight: 1.18, tracking: -0.6 },
      heading: { family: 'Inter', size: 22, weight: '600', lineHeight: 1.22, tracking: -0.4 },
      title: { family: 'Inter', size: 17, weight: '600', lineHeight: 1.3, tracking: -0.2 },
    },
  },
  product: {
    ...DEFAULT_PROFILE,
    space: { xs: 4, sm: 8, md: 14, lg: 20, xl: 28, '2xl': 36, '3xl': 52, '4xl': 68 },
    size: { ...DEFAULT_PROFILE.size, buttonHeight: 50, inputHeight: 50, listRowHeight: 68 },
    radius: { sm: 8, md: 14, lg: 20, full: 9999 },
    surface: { elevation: 'none', cardShadow: 'none', cardBorderWidth: 1, rowStyle: 'editorial' },
    typography: {
      ...DEFAULT_PROFILE.typography,
      display: { family: 'Inter', size: 32, weight: '700', lineHeight: 1.15, tracking: -0.8 },
      heading: { family: 'Inter', size: 24, weight: '600', lineHeight: 1.2, tracking: -0.5 },
      body: { family: 'Inter', size: 16, weight: '400', lineHeight: 1.6, tracking: 0 },
    },
  },
  showcase: {
    ...DEFAULT_PROFILE,
    radius: { sm: 10, md: 14, lg: 20, full: 9999 },
    surface: { elevation: 'soft', cardShadow: 'md', cardBorderWidth: 1, rowStyle: 'media-card' },
    typography: {
      ...DEFAULT_PROFILE.typography,
      display: { family: 'Inter', size: 30, weight: '700', lineHeight: 1.15, tracking: -0.7 },
      heading: { family: 'Inter', size: 22, weight: '700', lineHeight: 1.2, tracking: -0.4 },
    },
  },
  'polished-inspection': {
    ...DEFAULT_PROFILE,
    size: { ...DEFAULT_PROFILE.size, buttonHeight: 48, inputHeight: 48, listRowHeight: 68 },
    radius: { sm: 6, md: 10, lg: 16, full: 9999 },
    surface: { elevation: 'subtle', cardShadow: 'sm', cardBorderWidth: 1, rowStyle: 'status-stripe' },
  },
  inspection: {
    ...DEFAULT_PROFILE,
    size: { ...DEFAULT_PROFILE.size, buttonHeight: 56, inputHeight: 52, listRowHeight: 72 },
    radius: { sm: 4, md: 8, lg: 12, full: 9999 },
    surface: { elevation: 'none', cardShadow: 'none', cardBorderWidth: 1.5, rowStyle: 'status-stripe' },
    typography: {
      ...DEFAULT_PROFILE.typography,
      display: { family: 'Inter', size: 28, weight: '700', lineHeight: 1.2, tracking: -0.4 },
    },
  },
  airline: {
    ...DEFAULT_PROFILE,
    radius: { sm: 6, md: 10, lg: 14, full: 9999 },
    surface: { elevation: 'none', cardShadow: 'none', cardBorderWidth: 1, rowStyle: 'hairline' },
    typography: {
      ...DEFAULT_PROFILE.typography,
      display: { family: 'Inter', size: 30, weight: '700', lineHeight: 1.15, tracking: -0.6 },
    },
  },
};

function directionProfile(direction) {
  return DIRECTION_PROFILES[direction] || DEFAULT_PROFILE;
}

const directionNames = () => fs.readdirSync(DIRECTIONS_DIR)
  .map((name) => /^direction-(.+)\.md$/.exec(name)?.[1])
  .filter(Boolean);

/** One `## ` section of a direction's file, without its heading. */
function readSection(direction, heading) {
  const names = directionNames();
  if (!names.includes(direction)) throw new Error(`Unknown direction '${direction}'. Use one of: ${names.join(', ')}.`);
  const text = toLf(fs.readFileSync(path.join(DIRECTIONS_DIR, `direction-${direction}.md`), 'utf8'));
  const start = text.indexOf(`\n## ${heading}\n`);
  return start < 0 ? '' : text.slice(start + heading.length + 5).split('\n## ')[0].trim();
}

/**
 * Reads the direction's own table, for example:
 *   | `primary` | `#4F46E5` | `#A5B4FC` | Primary buttons, links, active tab |
 */
function readPalettes(direction) {
  const section = readSection(direction, 'Tokens');
  const light = {};
  const dark = {};
  for (const [, key, lightHex, darkHex] of section.matchAll(/^\|\s*`(\w+)`\s*\|\s*`(#[0-9a-f]{6})`\s*\|\s*`(#[0-9a-f]{6})`\s*\|/gim)) {
    light[key] = lightHex.toUpperCase();
    dark[key] = darkHex.toUpperCase();
  }
  const missing = COLOR_KEYS.filter((key) => !light[key] || !dark[key]);
  if (missing.length) throw new Error(`direction-${direction}.md has no ${missing.join(', ')} in its Tokens table.`);
  return { light, dark };
}

const colorLines = (palette) => COLOR_KEYS.map((key) => `    ${key}: '${palette[key]}',`).join('\n');

function lightTokens(direction, palette, fontPreset = null) {
  const profile = directionProfile(direction);
  const { space, size, radius, surface, typography } = profile;
  // Sync tokens.typography.*.family with the active app-side font preset in brand/fonts.ts so
  // metadata consumers see the exact registered family names rather than stale 'Inter' defaults.
  const recipe = fontPreset ? FONT_PRESET_RECIPES[fontPreset] : null;
  const headingFamily = recipe?.roles.heading?.family;
  const bodyFamily = recipe?.roles.body?.family;
  const monoFamily = recipe?.roles.mono?.family;
  const formatType = (role, familyOverride) => `{ family: '${familyOverride || role.family}', size: ${role.size}, weight: '${role.weight}', lineHeight: ${role.lineHeight}, tracking: ${role.tracking} }`;
  return `// Look: ${direction}

export const tokens = {
  color: {
${colorLines(palette)}
  },
  space: { xs: ${space.xs}, sm: ${space.sm}, md: ${space.md}, lg: ${space.lg}, xl: ${space.xl}, '2xl': ${space['2xl']}, '3xl': ${space['3xl']}, '4xl': ${space['4xl']} },
  size: {
    buttonHeight: ${size.buttonHeight},
    inputHeight: ${size.inputHeight},
    listRowHeight: ${size.listRowHeight},
    iconSize: ${size.iconSize},
    avatarSm: ${size.avatarSm},
    avatarMd: ${size.avatarMd},
    avatarLg: ${size.avatarLg},
  },
  radius: { sm: ${radius.sm}, md: ${radius.md}, lg: ${radius.lg}, full: ${radius.full} },
  surface: {
    elevation: '${surface.elevation}',
    cardShadow: '${surface.cardShadow}',
    cardBorderWidth: ${surface.cardBorderWidth},
    rowStyle: '${surface.rowStyle}',
  },
  typography: {
    display: ${formatType(typography.display, headingFamily)},
    heading: ${formatType(typography.heading, headingFamily)},
    title: ${formatType(typography.title, headingFamily)},
    body: ${formatType(typography.body, bodyFamily)},
    bodySm: ${formatType(typography.bodySm, bodyFamily)},
    caption: ${formatType(typography.caption, bodyFamily)},
    mono: ${formatType(typography.mono, monoFamily)},
    tabularNumerals: true,
  },
} as const;

export type BrandTokens = typeof tokens;
`;
}

function darkTokens(direction, palette) {
  return `// Look: ${direction}

import type { BrandTokens } from './tokens';

export const darkTokens = {
  color: {
${colorLines(palette)}
  },
} as const satisfies { color: { [K in keyof BrandTokens['color']]: string } };
`;
}

const stamped = (body) => `${MARKER} ${createHash('sha256').update(body).digest('hex')}\n${body}`;

/** True while the file is missing or still exactly what this script wrote. */
function replaceable(file) {
  if (!fs.existsSync(file)) return true;
  const text = toLf(fs.readFileSync(file, 'utf8'));
  return text.startsWith(MARKER) && text === stamped(text.slice(text.indexOf('\n') + 1));
}

// ─── Wiring ──────────────────────────────────────────────────────────────────

const REGION = /\/\/ CUSTOMIZATION START[^\n]*\n([\s\S]*?)\/\/ CUSTOMIZATION END/;

function brandFontsFile(presetId) {
  const recipe = FONT_PRESET_RECIPES[presetId];
  const roleEntries = Object.entries(recipe.roles).map(([role, spec]) => {
    const weights = Object.entries(spec.weights)
      .map(([w, sym]) => `${w}: ${sym}`)
      .join(', ');
    return `  ${role}: { family: '${spec.family}', weights: { ${weights} } },`;
  });

  return `// Font preset: ${recipe.id} — ${recipe.label}
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { Asset } from 'expo-asset';
import * as ExpoFont from 'expo-font';
import { defaultConfig } from '@tamagui/config/v5';
import { defaultConfig as v6DefaultConfig } from '@tamagui/config/v6';
${recipe.imports.join('\n')}

type FontWeight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;
type FontRoleSpec = {
  family: string;
  weights: Partial<Record<FontWeight, ExpoFont.FontSource>>;
};

const ALL_WEIGHTS: readonly FontWeight[] = [100, 200, 300, 400, 500, 600, 700, 800, 900];
const WEB_NOOP_FONTS: Record<string, ExpoFont.FontSource> = {};

const FONT_ROLES: Partial<Record<'heading' | 'body' | 'mono', FontRoleSpec>> = {
${roleEntries.join('\n')}
};

function nearestWeight(weights: readonly FontWeight[], target: FontWeight): FontWeight {
  let best = weights[0];
  let bestDiff = Math.abs(best - target);
  for (const w of weights) {
    const diff = Math.abs(w - target);
    if (diff < bestDiff || (diff === bestDiff && w > best)) {
      best = w;
      bestDiff = diff;
    }
  }
  return best;
}

function resolveWebUri(source: unknown): string | null {
  if (typeof source === 'string') return source || null;
  if (typeof source === 'number') {
    const asset = Asset.fromModule(source);
    return asset?.uri || asset?.localUri || null;
  }
  if (source && typeof source === 'object') {
    const obj = source as { uri?: unknown; localUri?: unknown; default?: unknown };
    if (typeof obj.uri === 'number') return resolveWebUri(obj.uri);
    if (typeof obj.uri === 'string' && obj.uri) return obj.uri;
    if (typeof obj.localUri === 'string' && obj.localUri) return obj.localUri;
    if (obj.default !== undefined && obj.default !== source) return resolveWebUri(obj.default);
  }
  return null;
}

// Keep the same v5+v6 font token merge as @microsoft/power-apps-native-host so Tamagui v3
// components referencing named sizes ("xs", "sm", "base", "lg") resolve to numbers on native.
const baseBodyFont = {
  ...defaultConfig.fonts.body,
  size: {
    ...v6DefaultConfig.fonts.body.size,
    ...defaultConfig.fonts.body.size,
  },
  lineHeight: {
    ...v6DefaultConfig.fonts.body.lineHeight,
    ...defaultConfig.fonts.body.lineHeight,
  },
};

const baseHeadingFont = {
  ...defaultConfig.fonts.heading,
  size: {
    ...v6DefaultConfig.fonts.heading.size,
    ...defaultConfig.fonts.heading.size,
  },
  lineHeight: {
    ...v6DefaultConfig.fonts.heading.lineHeight,
    ...defaultConfig.fonts.heading.lineHeight,
  },
};

const nativeFontSources: Record<string, ExpoFont.FontSource> = {};
const webFontSpecs: Array<{ family: string; weight: FontWeight; source: ExpoFont.FontSource }> = [];

function buildRoleFont<T extends typeof baseBodyFont | typeof baseHeadingFont>(base: T, spec: FontRoleSpec): T {
  const weights = (Object.keys(spec.weights).map(Number) as FontWeight[]).sort((a, b) => a - b);
  if (weights.length === 0) return base;
  const aliasByWeight = new Map<FontWeight, string>();
  for (const weight of weights) {
    const source = spec.weights[weight];
    if (source === undefined) continue;
    const alias = \`\${spec.family}_\${weight}\`;
    nativeFontSources[alias] = source;
    aliasByWeight.set(weight, alias);
    webFontSpecs.push({ family: spec.family, weight, source });
  }
  // Map every numeric weight 100..900 to the nearest loaded alias so iOS/Android never silently
  // fall back to system fonts when a component requests an intermediate weight like 500 or 800.
  const face: Record<number, { normal: string }> = {};
  for (const w of ALL_WEIGHTS) {
    const match = aliasByWeight.get(nearestWeight(weights, w));
    if (match) face[w] = { normal: match };
  }
  return { ...base, family: spec.family, face };
}

export const appFonts = {
  ...defaultConfig.fonts,
  body: FONT_ROLES.body ? buildRoleFont(baseBodyFont, FONT_ROLES.body) : baseBodyFont,
  heading: FONT_ROLES.heading ? buildRoleFont(baseHeadingFont, FONT_ROLES.heading) : baseHeadingFont,
  mono: FONT_ROLES.mono ? buildRoleFont(baseBodyFont, FONT_ROLES.mono) : baseBodyFont,
};

/**
 * Loads custom font weights via \`expo-font\` on iOS/Android (with a 1500ms safety fallback so a
 * bad asset can never stall launch) and registers weight-aware \`@font-face\` rules on web without
 * blocking SSR or hydration.
 */
export function useAppFonts(): boolean {
  const [loaded, error] = ExpoFont.useFonts(Platform.OS === 'web' ? WEB_NOOP_FONTS : nativeFontSources);
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (typeof document !== 'undefined' && webFontSpecs.length > 0) {
        const rules: string[] = [];
        for (const entry of webFontSpecs) {
          const uri = resolveWebUri(entry.source);
          if (uri) {
            rules.push(
              \`@font-face{font-family:\${JSON.stringify(entry.family)};font-weight:\${entry.weight};font-style:normal;font-display:swap;src:url(\${JSON.stringify(uri)});}\`,
            );
          }
        }
        if (rules.length > 0) {
          const id = 'powerapps-app-fonts';
          let styleEl = document.getElementById(id) as HTMLStyleElement | null;
          if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = id;
            document.head?.appendChild(styleEl);
          }
          const css = rules.join('\\n');
          if (styleEl.textContent !== css) styleEl.textContent = css;
        }
      }
      return undefined;
    }
    if (loaded || error) return undefined;
    const timer = setTimeout(() => setTimedOut(true), 1500);
    return () => clearTimeout(timer);
  }, [loaded, error]);

  return Platform.OS === 'web' || loaded || Boolean(error) || timedOut;
}
`;
}

function buildThemeRegion(withAppFonts) {
  const fontImport = withAppFonts ? "import { appFonts } from './brand/fonts';\n" : '';
  const fontProp = withAppFonts ? '  fonts: appFonts,\n' : '';
  return `${fontImport}import { tokens as brandTokens } from './brand/tokens';
import { darkTokens } from './brand/tokens.dark';

export const appLightTheme = withPowerAppsSemanticAliases(
  defaultConfig.themes.light,
  brandTokens.color,
);

export const appDarkTheme = withPowerAppsSemanticAliases(
  defaultConfig.themes.dark,
  darkTokens.color,
);

const customConfig = {
${fontProp}  themes: {
    ...defaultConfig.themes,
    light: appLightTheme,
    dark: appDarkTheme,
  },
};
`;
}

/** True when the customization region was written by `apply-look.js` (with or without `appFonts`). */
function isManagedThemeRegion(region) {
  return region === buildThemeRegion(false) || region === buildThemeRegion(true);
}

/** The app's theme config with both palettes (and optional `brand/fonts.ts`) wired in, or null when the app has its own. */
function wireThemeConfig(source, withAppFonts = false) {
  const region = REGION.exec(source)?.[1];
  if (region === undefined) return null;
  const nextRegion = buildThemeRegion(withAppFonts);
  if (isManagedThemeRegion(region)) {
    return region === nextRegion ? source : source.replace(region, () => nextRegion);
  }
  if (/from '\.\/brand\/tokens'/.test(region) && /darkTokens\.color/.test(region) && /export const appDarkTheme/.test(region)) {
    // Customized regions need manual synchronization before enabling or removing font wiring.
    if (withAppFonts || /\bappFonts\b|from\s*['"]\.\/brand\/fonts['"]/.test(source)) return null;
    return source;
  }
  if (region.replace(/^\s*\/\/.*$/gm, '').trim() !== 'const customConfig = {};') return null;
  const factory = "import { createPowerAppsTamaguiConfig } from '@microsoft/power-apps-native-host/config/tamaguiConfig';\n";
  if (!source.includes(factory)) return null;
  return source
    .replace(factory, `import { defaultConfig } from '@tamagui/config/v5';
import {
  createPowerAppsTamaguiConfig,
  withPowerAppsSemanticAliases,
} from '@microsoft/power-apps-native-host/config/tamaguiConfig';
`)
    // A function, because `$` in a replacement string has its own meaning.
    .replace(region, () => nextRegion);
}

const HOST_NAMES = [
  ['surface0', 'surface0'], ['surface1', 'surface1'], ['surface2', 'surface2'], ['surface3', 'surface3'], ['surface4', 'color6'],
  ['text0', 'text0'], ['text1', 'text1'], ['text2', 'text2'], ['text3', 'text3'],
  ['accentDeep', 'accentDeep'], ['accentBase', 'accentBase'], ['accentSoft', 'accentSoft'], ['accentOnAccent', 'accentOnAccent'],
];

const hostTheme = (name, base, app) => `const ${name}: ThemeTokens = {
  ...${base},
${HOST_NAMES.map(([to, from]) => `  ${to}: ${app}.${from},`).join('\n')}
};
`;

const LAYOUT_FONT_IMPORT = "import { useAppFonts } from '../brand/fonts';\n";

function syncRootLayoutFonts(source, withAppFonts, removingAppFonts) {
  const hasManagedImport = source.includes(LAYOUT_FONT_IMPORT);
  if (withAppFonts) {
    if (hasManagedImport) return source;
    // Leave customer-owned font loaders untouched instead of layering a second loader on top.
    if (/\b(?:useFonts|useAppFonts)\s*\(/.test(source)) return null;
    const tamaguiImport = /^import tamaguiConfig[^\n]*from '\.\.\/tamagui\.config';\n/m;
    const hookAnchor = /^([ \t]*)const colorScheme = useColorScheme\(\);\n/m;
    const slotLine = /^([ \t]*)<Slot \/>\n/m;
    if (!tamaguiImport.test(source) || !hookAnchor.test(source) || !slotLine.test(source)) {
      return null;
    }
    return source
      .replace(tamaguiImport, (line) => `${line}${LAYOUT_FONT_IMPORT}`)
      .replace(hookAnchor, (line, indent) => `${line}${indent}const fontsReady = useAppFonts();\n`)
      .replace(slotLine, (_, indent) => `${indent}{fontsReady ? <Slot /> : null}\n`);
  }
  if (!hasManagedImport && !removingAppFonts) return source;
  const unwired = source
    .replace(LAYOUT_FONT_IMPORT, '')
    .replace(/^[ \t]*const fontsReady = useAppFonts\(\);\n/m, '')
    .replace(/^([ \t]*)\{fontsReady \? <Slot \/> : null\}\n/m, '$1<Slot />\n');
  // Customized wiring may not match the generated lines; never delete its font module
  // or hook declaration while references to either remain.
  return /\b(?:fontsReady|useAppFonts)\b|['"]\.\.\/brand\/fonts['"]/.test(unwired) ? null : unwired;
}

/** The root layout passing the same colours (and optional `useAppFonts`) to the Host, or null when the app has its own provider themes. */
function wireRootLayout(source, withAppFonts = false, removingAppFonts = false) {
  let themed = source;
  if (!(/\bappLightTheme\b/.test(source) && /\bappDarkTheme\b/.test(source) && /darkTheme=\{/.test(source))) {
    const provider = "import { PowerAppsProvider } from '@microsoft/power-apps-native-host';\n";
    const config = "import tamaguiConfig from '../tamagui.config';\n";
    const prop = /^([ \t]*)tamaguiConfig=\{tamaguiConfig\}\n/m;
    const component = /^export default function /m;
    if (!source.includes(provider) || !source.includes(config) || !prop.test(source) || !component.test(source)) return null;
    if (/\b(?:theme|darkTheme)=\{/.test(source)) return null;
    themed = source
      .replace(provider, `import {
  PowerAppsProvider,
  lightTheme as hostLightTheme,
  darkTheme as hostDarkTheme,
} from '@microsoft/power-apps-native-host';
import type { ThemeTokens } from '@microsoft/power-apps-native-host';
`)
      .replace(config, "import tamaguiConfig, { appDarkTheme, appLightTheme } from '../tamagui.config';\n")
      .replace(prop, (line, indent) => `${line}${indent}theme={brandedLightTheme}\n${indent}darkTheme={brandedDarkTheme}\n`)
      .replace(component, (start) => `${hostTheme('brandedLightTheme', 'hostLightTheme', 'appLightTheme')}
${hostTheme('brandedDarkTheme', 'hostDarkTheme', 'appDarkTheme')}
${start}`);
  }
  return syncRootLayoutFonts(themed, withAppFonts, removingAppFonts);
}

// ─── Plan ────────────────────────────────────────────────────────────────────

/**
 * The plan with the direction's rules under `## Design Direction`, which starts as
 *   ## Design Direction: <deferred — set by /design-system>
 * Returns the plan unchanged when it has no such section, or one somebody wrote for this app.
 */
function planWithDirection(plan, direction, replace) {
  const section = /^## Design Direction\b[^\n]*\n[\s\S]*?(?=^## |(?![\s\S]))/m.exec(plan);
  if (!section) return plan;
  const known = /<deferred/.test(section[0])
    || directionNames().some((name) => section[0].includes(readSection(name, 'Bundle')));
  if (!known && !replace) return plan;
  return plan.replace(section[0], () => `## Design Direction\n\n${readSection(direction, 'Bundle')}\n\n`);
}

// ─── Command ─────────────────────────────────────────────────────────────────

function applyLook({ workingDir, direction, primary, fontPreset, replace = false }) {
  const root = path.resolve(workingDir);
  const files = {
    config: path.join(root, 'tamagui.config.ts'),
    layout: path.join(root, 'app', '_layout.tsx'),
    light: path.join(root, 'brand', 'tokens.ts'),
    dark: path.join(root, 'brand', 'tokens.dark.ts'),
    fonts: path.join(root, 'brand', 'fonts.ts'),
    plan: path.join(root, 'native-app-plan.md'),
  };
  const blocked = (...problems) => ({ status: 'blocked', direction, changedFiles: [], problems });
  if (primary && !direction) return blocked('--primary needs a --direction to put the colour on.');
  if (primary && !HEX.test(primary)) return blocked(`'${primary}' is not a colour. Use six hex digits, such as '#0F5132'.`);
  if (fontPreset && !VALID_FONT_PRESETS.has(fontPreset)) {
    return blocked(`'${fontPreset}' is not a supported font preset. Choose one of: ${[...VALID_FONT_PRESETS].join(', ')}.`);
  }
  for (const file of [files.config, files.layout]) {
    if (!fs.existsSync(file)) return blocked(`${path.relative(root, file)} is missing, so this is not a prepared app.`);
  }

  const desiredFontPreset = fontPreset || (direction ? DIRECTION_FONT_PRESETS[direction] || 'default' : null);
  const { applied: appliedFontPreset, recommendedPackages: recommendedFontPackages } = resolveInstalledFontPreset(root, desiredFontPreset);

  const writes = new Map();
  const removals = [];
  const adjusted = {};
  if (direction) {
    let { light, dark } = readPalettes(direction);
    if (primary) {
      const brand = primary.toUpperCase();
      light = withPrimary(light, brand, { toward: '#000000', tint: 0.1, ratio: 4.5, bgTint: 0.02, borderTint: 0.06 });
      dark = withPrimary(dark, brand, { toward: '#FFFFFF', tint: 0.22, ratio: 5.5, bgTint: 0.04, borderTint: 0.1 });
      if (light.primary !== brand) adjusted.light = light.primary;
      if (dark.primary !== brand) adjusted.dark = dark.primary;
    }
    const kept = [files.light, files.dark].filter((file) => !replace && !replaceable(file));
    if (kept.length) {
      return blocked(`${kept.map((file) => path.relative(root, file)).join(' and ')} holds a palette this script did not write. Show the maker the new one, then pass --replace once they approve it.`);
    }
    writes.set(files.light, stamped(lightTokens(direction, light, appliedFontPreset)));
    writes.set(files.dark, stamped(darkTokens(direction, dark)));
    if (fs.existsSync(files.plan)) {
      writes.set(files.plan, planWithDirection(toLf(fs.readFileSync(files.plan, 'utf8')), direction, replace));
    }
  } else {
    const missing = [files.light, files.dark].filter((file) => !fs.existsSync(file));
    if (missing.length) return blocked(`${missing.map((file) => path.relative(root, file)).join(' and ')} is missing. Pass --direction, or write both palettes first.`);
  }

  const hasExistingFonts = fs.existsSync(files.fonts);
  const fontsReplaceable = replaceable(files.fonts);
  let withAppFonts = hasExistingFonts;

  if (appliedFontPreset) {
    if (!replace && !fontsReplaceable) {
      return blocked('brand/fonts.ts holds font code this script did not write. Show the maker the new preset, then pass --replace once they approve it.');
    }
    writes.set(files.fonts, stamped(brandFontsFile(appliedFontPreset)));
    withAppFonts = true;
  } else if (desiredFontPreset !== null) {
    // Switching to default or to a preset whose packages aren't installed yet: remove a previously
    // script-managed `brand/fonts.ts`, but never touch a hand-edited one unless `--replace` was explicitly passed.
    if (hasExistingFonts && (fontsReplaceable || replace)) {
      removals.push(files.fonts);
      withAppFonts = false;
    } else if (hasExistingFonts && fontPreset === 'default' && !replace) {
      return blocked('brand/fonts.ts holds font code this script did not write. Pass --replace once the maker approves removing it.');
    }
  }

  const manual = [];
  for (const [file, wire] of [
    [files.config, (source) => wireThemeConfig(source, withAppFonts)],
    [files.layout, (source) => wireRootLayout(source, withAppFonts, removals.includes(files.fonts))],
  ]) {
    const wired = wire(toLf(fs.readFileSync(file, 'utf8')));
    if (wired === null) manual.push(path.relative(root, file));
    else writes.set(file, wired);
  }
  // Half a look, such as new colours under an old root layout, is worse than none.
  if (manual.length) {
    return {
      status: 'manual',
      direction,
      changedFiles: [],
      problems: [`${manual.join(' and ')} has its own theme code. Merge the look by hand with tamagui-integration.md.`],
    };
  }

  const changedFiles = [];
  for (const file of removals) {
    if (fs.existsSync(file)) {
      fs.rmSync(file);
      changedFiles.push(path.relative(root, file).split(path.sep).join('/'));
    }
  }
  for (const [file, text] of writes) {
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (current !== null && toLf(current) === text) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, current?.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text);
    changedFiles.push(path.relative(root, file).split(path.sep).join('/'));
  }
  return {
    status: 'ok',
    direction,
    ...(appliedFontPreset ? { fontPreset: appliedFontPreset } : {}),
    ...(recommendedFontPackages.length > 0 ? { recommendedFontPackages } : {}),
    changedFiles,
    ...(primary ? { adjusted } : {}),
    problems: [],
  };
}

function parseArgs(argv) {
  const options = {};
  const values = {
    '--working-dir': 'workingDir',
    '--direction': 'direction',
    '--primary': 'primary',
    '--font-preset': 'fontPreset',
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--replace') options.replace = true;
    else if (values[argv[i]] && argv[i + 1] !== undefined) options[values[argv[i]]] = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
  }
  if (!options.workingDir) throw new Error('--working-dir is required.');
  return options;
}

if (require.main === module) {
  let result;
  try {
    result = applyLook(parseArgs(process.argv.slice(2)));
  } catch (error) {
    result = { status: 'blocked', changedFiles: [], problems: [error.message] };
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.status === 'ok' ? 0 : 1;
}

module.exports = { applyLook, contrast, directionNames, directionProfile, readPalettes, readSection };
