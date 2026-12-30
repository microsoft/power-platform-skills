#!/usr/bin/env node

'use strict';

/**
 * Minimal build-time look CLI for mobile apps:
 *   1. Writes declarative `brand/look.ts` (`as const satisfies PowerAppsLook`) + 2-line
 *      `tamagui.config.ts` wiring (`{ look }`) on hosts supporting `PowerAppsLook`, leaving
 *      `app/_layout.tsx` untouched and skipping `brand/fonts.ts` generation.
 *   2. Emits static `brand/tokens.ts` + `brand/tokens.dark.ts` snapshots for HTML Build Plan
 *      previews, screen builders, and screen-quality checks, plus `@expo-google-fonts/*` package
 *      recommendations for `--font-preset`.
 *   3. Copies the chosen direction's `## Design Direction` rules into `native-app-plan.md` and
 *      guards maker/Figma hand-edits via SHA-256 file stamps (`--replace` required to overwrite).
 *   4. Falls back to `lib/apply-look-legacy.js` only on older host releases without `PowerAppsLook`.
 *
 *   node scripts/apply-look.js --working-dir <app> --direction saas
 *   node scripts/apply-look.js --working-dir <app> --direction saas --primary '#0F5132'
 *   node scripts/apply-look.js --working-dir <app>      # wire the palettes already in brand/
 *
 * Prints one JSON object. `status` is:
 *   ok       every file is written and wired; `changedFiles` lists what changed
 *   manual   the app's own theme or root layout is customised, so nothing was changed and
 *            design-system/references/tamagui-integration.md applies by hand
 *   blocked  the request cannot be done; `problems` says why
 */

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { applyLegacyLookWiring } = require('./lib/apply-look-legacy');

const DIRECTIONS_DIR = path.join(__dirname, '..', 'skills', 'design-system', 'references', 'vibe');
const relPosix = (root, file) => path.relative(root, file).split(path.sep).join('/');
const COLOR_KEYS = [
  'bg', 'surface', 'primary', 'accent', 'text', 'textMuted', 'border',
  'statusSuccess', 'statusWarning', 'statusDanger', 'statusInfo',
];
const TOKEN_COLOR_KEYS = [
  'bg', 'surface', 'primary', 'primaryFill', 'onPrimary', 'accent', 'text', 'textMuted', 'border',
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

/**
 * Chooses a WCAG AA (>= 4.5:1) foreground ink for a filled brand surface.
 * Prefers white when white already passes AA (so deep/medium brands keep crisp white labels);
 * switches to near-black `#111111` on vivid light/warm hues (orange, yellow, bright green, cyan,
 * coral) so buttons stay vibrant instead of being muddied into dark brown or olive.
 * See: https://www.w3.org/TR/WCAG22/#contrast-minimum
 */
function pickReadableInk(fill) {
  if (contrast(fill, '#FFFFFF') >= 4.5) return '#FFFFFF';
  if (contrast(fill, '#111111') >= 4.5) return '#111111';
  return null;
}

/**
 * Resolves a vivid brand fill (`primaryFill` -> `accentBase`) and its AA foreground (`onPrimary`
 * -> `accentOnAccent`). Keeps the brand hue as close to untouched as possible while meeting
 * WCAG 2.2 SC 1.4.11 non-text UI contrast (>= 3.0:1 against canvas and card surface) and
 * SC 1.4.3 text contrast (>= 4.5:1 for the label drawn on top of the fill).
 * See: https://www.w3.org/TR/WCAG22/#non-text-contrast
 */
function withVibrantFill(palette, brand, { toward, minUiRatio = 3.0 }) {
  const fitsSurface = (hex) => contrast(hex, palette.bg) >= minUiRatio && contrast(hex, palette.surface) >= minUiRatio;
  const untouchedInk = pickReadableInk(brand);
  if (fitsSurface(brand) && untouchedInk) {
    return { ...palette, primaryFill: brand, onPrimary: untouchedInk };
  }
  if (fitsSurface(brand)) {
    for (let step = 1; step <= 8; step += 1) {
      const darker = mix('#000000', brand, step / 100);
      if (fitsSurface(darker) && contrast(darker, '#FFFFFF') >= 4.5) {
        return { ...palette, primaryFill: darker, onPrimary: '#FFFFFF' };
      }
    }
  }
  for (let step = 1; step <= 100; step += 1) {
    const candidate = mix(toward, brand, step / 100);
    const ink = pickReadableInk(candidate);
    if (fitsSurface(candidate) && ink) {
      return { ...palette, primaryFill: candidate, onPrimary: ink };
    }
  }
  return {
    ...palette,
    primaryFill: palette.primary,
    onPrimary: pickReadableInk(palette.primary) || '#FFFFFF',
  };
}

/** Ensures every emitted palette carries `primaryFill` and `onPrimary`, even without `--primary`. */
function withDefaultFill(palette) {
  return {
    ...palette,
    primaryFill: palette.primaryFill || palette.primary,
    onPrimary: palette.onPrimary || pickReadableInk(palette.primaryFill || palette.primary) || '#FFFFFF',
  };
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
      return withVibrantFill(next, brand, { toward });
    }
  }
  return withDefaultFill(palette);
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

const colorLines = (palette) => {
  const full = withDefaultFill(palette);
  return TOKEN_COLOR_KEYS.map((key) => `    ${key}: '${full[key]}',`).join('\n');
};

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

/** True when `source` exports a named binding `name`. */
function hasNamedExport(source, name) {
  if (new RegExp(`\\bexport\\s+(?:const|let|var|function)\\s+${name}\\b`).test(source)) {
    return true;
  }
  // Parse each specifier inside `export { ... }` so renamed exports such as
  // `export { look as other }` (which only exports `other`) are rejected, while
  // `export { look }` and `export { myLook as look }` are accepted.
  const listRe = /\bexport\s*(?!type\b)\{([^}]*)\}/g;
  let match;
  while ((match = listRe.exec(source)) !== null) {
    for (const raw of match[1].split(',')) {
      const cleaned = raw.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!cleaned || /^type\s+/.test(cleaned)) continue;
      const asMatch = cleaned.match(/^[A-Za-z_$][\w$]*\s+as\s+([A-Za-z_$][\w$]*)$/);
      const exportedName = asMatch ? asMatch[1] : cleaned;
      if (exportedName === name) return true;
    }
  }
  return false;
}

// ─── Declarative Host Look Wiring ────────────────────────────────────────────

const REGION = /\/\/ CUSTOMIZATION START[^\n]*\n([\s\S]*?)\/\/ CUSTOMIZATION END/;

const DECLARATIVE_THEME_REGION = `import { look } from './brand/look';

const customConfig = { look };
`;

/**
 * True when the app's installed `@microsoft/power-apps-native-host` supports declarative
 * `PowerAppsLook` (`createPowerAppsTamaguiConfig({ look })` + automatic Host ThemeTokens and
 * font loading inside `PowerAppsProvider`), eliminating `app/_layout.tsx` and `brand/fonts.ts`
 * code generation.
 */
function hostSupportsDeclarativeLook(root) {
  const candidates = [
    path.join(root, 'node_modules', '@microsoft', 'power-apps-native-host', 'lib', 'module', 'config', 'tamaguiConfig.js'),
    path.join(root, 'node_modules', '@microsoft', 'power-apps-native-host', 'lib', 'commonjs', 'config', 'tamaguiConfig.js'),
    path.join(root, 'node_modules', '@microsoft', 'power-apps-native-host', 'src', 'config', 'tamaguiConfig.ts'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (/\bresolvePowerAppsLookColors\b|\bPOWER_APPS_LOOK_META_KEY\b/.test(text)) return true;
    } catch {
      // Ignore unreadable candidate and continue checking.
    }
  }
  return false;
}

/**
 * Parses `direction`, `primary`, `customPalettes`, and the active `fontPreset` from an existing
 * script-managed `brand/look.ts` so preset-only switches and edited-palette rewires preserve them.
 */
function readManagedLookOptions(file) {
  if (!fs.existsSync(file)) return null;
  const text = toLf(fs.readFileSync(file, 'utf8'));
  const direction = /^\s*direction:\s*'([a-z-]+)'/m.exec(text)?.[1];
  const primary = /^\s*primary:\s*'(#[0-9A-F]{6})'/im.exec(text)?.[1];
  const customPalettes = /^\s*light:\s*brandTokens\.color,/m.test(text);
  const fontImportCount = (text.match(/^import\s+\{[^}]+\}\s+from\s+'@expo-google-fonts\/[^']+';$/gm) || []).length;
  // Sort longest-import recipes first and require exact count so `expressive` (2 packages) is
  // never misclassified as `industrial` (which shares `@expo-google-fonts/jetbrains-mono`).
  const recipesBySize = Object.entries(FONT_PRESET_RECIPES)
    .filter(([, recipe]) => Boolean(recipe))
    .sort(([, a], [, b]) => b.imports.length - a.imports.length);
  let fontPreset = null;
  for (const [id, recipe] of recipesBySize) {
    if (recipe.imports.length === fontImportCount && recipe.imports.every((imp) => text.includes(imp))) {
      fontPreset = id;
      break;
    }
  }
  return { direction, primary, customPalettes, fontPreset };
}

/**
 * Emits a concise declarative `brand/look.ts` consumed by `createPowerAppsTamaguiConfig({ look })`.
 * Uses `as const satisfies PowerAppsLook` so makers adding Figma `tokens` (custom radius/space/size
 * keys) directly into `brand/look.ts` automatically get literal TypeScript token autocomplete.
 */
function brandLookFile({ direction, primary, fontPreset, customPalettes = false }) {
  const recipe = fontPreset ? FONT_PRESET_RECIPES[fontPreset] : null;
  const imports = [
    ...(recipe ? recipe.imports : []),
    "import type { PowerAppsLook } from '@microsoft/power-apps-native-host/config/tamaguiConfig';",
    ...(customPalettes
      ? ["import { tokens as brandTokens } from './tokens';", "import { darkTokens } from './tokens.dark';"]
      : []),
  ];
  const fields = [];
  if (customPalettes) {
    fields.push('  light: brandTokens.color,');
    fields.push('  dark: darkTokens.color,');
  } else {
    if (direction) fields.push(`  direction: '${direction}',`);
    if (primary) fields.push(`  primary: '${primary.toUpperCase()}',`);
  }
  if (recipe) {
    const roleLines = Object.entries(recipe.roles).map(([role, spec]) => {
      const weights = Object.entries(spec.weights)
        .map(([w, sym]) => `${w}: ${sym}`)
        .join(', ');
      return `    ${role}: { family: '${spec.family}', weights: { ${weights} } },`;
    });
    fields.push(`  fonts: {\n${roleLines.join('\n')}\n  },`);
  }
  return `${imports.join('\n')}

export const look = {
${fields.join('\n')}
} as const satisfies PowerAppsLook;
`;
}

/** Wires `const customConfig = { look }` into `tamagui.config.ts`, or null when customized. */
function wireDeclarativeThemeConfig(source) {
  const region = REGION.exec(source)?.[1];
  if (region === undefined) return null;
  if (region === DECLARATIVE_THEME_REGION) return source;
  if (region.replace(/^\s*\/\/.*$/gm, '').trim() !== 'const customConfig = {};') return null;
  const factory = "import { createPowerAppsTamaguiConfig } from '@microsoft/power-apps-native-host/config/tamaguiConfig';\n";
  if (!source.includes(factory)) return null;
  return source.replace(region, () => DECLARATIVE_THEME_REGION);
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

/** Updates `typography.*.family` inside a script-managed `brand/tokens.ts` without altering its palette or geometry. */
function syncTokenFontFamilies(source, fontPreset = null) {
  const body = source.startsWith(MARKER) ? source.slice(source.indexOf('\n') + 1) : source;
  const recipe = fontPreset ? FONT_PRESET_RECIPES[fontPreset] : null;
  const roleFamilies = {
    display: recipe?.roles.heading?.family || 'Inter',
    heading: recipe?.roles.heading?.family || 'Inter',
    title: recipe?.roles.heading?.family || 'Inter',
    body: recipe?.roles.body?.family || 'Inter',
    bodySm: recipe?.roles.body?.family || 'Inter',
    caption: recipe?.roles.body?.family || 'Inter',
    mono: recipe?.roles.mono?.family || 'monospace',
  };
  let updated = body;
  for (const [role, family] of Object.entries(roleFamilies)) {
    updated = updated.replace(
      new RegExp(`(^\\s*${role}:\\s*\\{\\s*family:\\s*')[^']*(')`, 'm'),
      `$1${family}$2`,
    );
  }
  return stamped(updated);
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
    look: path.join(root, 'brand', 'look.ts'),
    plan: path.join(root, 'native-app-plan.md'),
  };
  const blocked = (...problems) => ({ status: 'blocked', direction, changedFiles: [], problems });
  if (primary && !direction) return blocked('--primary needs a --direction to put the colour on.');
  if (primary && !HEX.test(primary)) return blocked(`'${primary}' is not a colour. Use six hex digits, such as '#0F5132'.`);
  if (fontPreset && !VALID_FONT_PRESETS.has(fontPreset)) {
    return blocked(`'${fontPreset}' is not a supported font preset. Choose one of: ${[...VALID_FONT_PRESETS].join(', ')}.`);
  }
  for (const file of [files.config, files.layout]) {
    if (!fs.existsSync(file)) return blocked(`${relPosix(root, file)} is missing, so this is not a prepared app.`);
  }

  const desiredFontPreset = fontPreset || (direction ? DIRECTION_FONT_PRESETS[direction] || 'default' : null);
  const { applied: appliedFontPreset, recommendedPackages: recommendedFontPackages } = resolveInstalledFontPreset(root, desiredFontPreset);

  // Use declarative `brand/look.ts` when the installed host supports `PowerAppsLook` AND
  // `app/_layout.tsx` does not already rely on legacy `appLightTheme`/`appDarkTheme` exports.
  const layoutSource = toLf(fs.readFileSync(files.layout, 'utf8'));
  const layoutUsesLegacyThemeExports = /\bapp(?:Light|Dark)Theme\b/.test(layoutSource)
    || /['"]\.\.\/brand\/fonts['"]/.test(layoutSource);
  const useDeclarativeLook = hostSupportsDeclarativeLook(root) && !layoutUsesLegacyThemeExports;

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
      if (light.primaryFill !== brand) adjusted.lightFill = light.primaryFill;
      if (dark.primaryFill !== brand) adjusted.darkFill = dark.primaryFill;
    } else {
      light = withDefaultFill(light);
      dark = withDefaultFill(dark);
    }
    const kept = [files.light, files.dark].filter((file) => !replace && !replaceable(file));
    if (kept.length) {
      return blocked(`${kept.map((file) => relPosix(root, file)).join(' and ')} holds a palette this script did not write. Show the maker the new one, then pass --replace once they approve it.`);
    }
    writes.set(files.light, stamped(lightTokens(direction, light, appliedFontPreset)));
    writes.set(files.dark, stamped(darkTokens(direction, dark)));
    if (fs.existsSync(files.plan)) {
      writes.set(files.plan, planWithDirection(toLf(fs.readFileSync(files.plan, 'utf8')), direction, replace));
    }
  } else {
    const missing = [files.light, files.dark].filter((file) => !fs.existsSync(file));
    if (missing.length && !(useDeclarativeLook && fs.existsSync(files.look))) {
      return blocked(`${missing.map((file) => relPosix(root, file)).join(' and ')} is missing. Pass --direction, or write both palettes first.`);
    }
    // Preset-only switches (without --direction) still synchronize typography families on a
    // script-managed brand/tokens.ts while preserving its palette, geometry, and hand-edit guard.
    if (fontPreset && fs.existsSync(files.light) && replaceable(files.light)) {
      writes.set(files.light, syncTokenFontFamilies(toLf(fs.readFileSync(files.light, 'utf8')), appliedFontPreset));
    }
  }

  if (useDeclarativeLook) {
    // Declarative Host mode: write only `brand/look.ts` + 2-line `tamagui.config.ts`;
    // `app/_layout.tsx` and `brand/fonts.ts` are never created or modified.
    const hasExistingLook = fs.existsSync(files.look);
    const lookReplaceable = replaceable(files.look);
    const existingLookText = hasExistingLook ? toLf(fs.readFileSync(files.look, 'utf8')) : '';
    const palettesExist = fs.existsSync(files.light) && fs.existsSync(files.dark);
    const missingPalettes = [files.light, files.dark].filter((file) => !fs.existsSync(file));
    const palettesCustomized = !direction && palettesExist && (!replaceable(files.light) || !replaceable(files.dark));
    const prev = hasExistingLook && lookReplaceable ? readManagedLookOptions(files.look) : null;
    // Rewrite a managed direction look whenever the maker edited brand/tokens*.ts so edited
    // palettes actually reach runtime instead of being silently ignored by `direction: '...'`.
    const switchManagedToEditedPalettes = Boolean(palettesCustomized && prev && !prev.customPalettes);
    const wantsLookWrite = Boolean(
      direction || fontPreset || !hasExistingLook || replace || switchManagedToEditedPalettes,
    );

    if (wantsLookWrite) {
      if (hasExistingLook && !replace && !lookReplaceable) {
        return blocked('brand/look.ts holds look code this script did not write. Show the maker the new look, then pass --replace once they approve it.');
      }
      if (direction) {
        writes.set(files.look, stamped(brandLookFile({ direction, primary, fontPreset: appliedFontPreset })));
      } else if (prev && prev.direction && !prev.customPalettes && !palettesCustomized) {
        // Preset-only switch on a script-managed direction look preserves direction + primary.
        writes.set(
          files.look,
          stamped(
            brandLookFile({
              direction: prev.direction,
              primary: prev.primary,
              fontPreset: fontPreset
                ? appliedFontPreset
                : resolveInstalledFontPreset(root, prev.fontPreset).applied,
            }),
          ),
        );
      } else {
        // Never emit imports to nonexistent `./tokens` or `./tokens.dark` when replacing a
        // handwritten `brand/look.ts` without token files on disk.
        if (!palettesExist) {
          return blocked(`${missingPalettes.map((file) => relPosix(root, file)).join(' and ')} is missing. Pass --direction <name> --replace, or write both palettes first.`);
        }
        const preservedFontPreset = fontPreset
          ? appliedFontPreset
          : resolveInstalledFontPreset(root, prev?.fontPreset || null).applied;
        writes.set(
          files.look,
          stamped(brandLookFile({ customPalettes: true, fontPreset: preservedFontPreset })),
        );
      }
    } else {
      if (!lookReplaceable && !hasNamedExport(existingLookText, 'look')) {
        const hint = palettesExist
          ? 'Export `look: PowerAppsLook`, or pass --replace to regenerate it from brand/tokens*.ts.'
          : 'Export `look: PowerAppsLook`, or pass --direction <name> --replace to regenerate it.';
        return blocked(`brand/look.ts does not export \`look\`. ${hint}`);
      }
      if (
        palettesCustomized
        && !lookReplaceable
        && !(/from\s+['"]\.\/tokens['"]/.test(existingLookText) && /from\s+['"]\.\/tokens\.dark['"]/.test(existingLookText))
      ) {
        return {
          status: 'manual',
          direction,
          changedFiles: [],
          problems: ['brand/look.ts is hand-edited and does not import ./tokens and ./tokens.dark. Update brand/look.ts by hand, or pass --replace to regenerate it from your palettes.'],
        };
      }
    }

    const wiredConfig = wireDeclarativeThemeConfig(toLf(fs.readFileSync(files.config, 'utf8')));
    if (wiredConfig === null) {
      return {
        status: 'manual',
        direction,
        changedFiles: [],
        problems: ['tamagui.config.ts has its own theme code. Merge the look by hand with tamagui-integration.md.'],
      };
    }
    writes.set(files.config, wiredConfig);
  } else {
    const legacyFailure = applyLegacyLookWiring({
      root,
      files,
      direction,
      appliedFontPreset,
      desiredFontPreset,
      fontPreset,
      replace,
      writes,
      removals,
      helpers: { FONT_PRESET_RECIPES, REGION, blocked, hasNamedExport, relPosix, replaceable, stamped, toLf },
    });
    if (legacyFailure) return legacyFailure;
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
    ...(useDeclarativeLook ? { lookMode: 'declarative' } : {}),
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

module.exports = { applyLook, contrast, directionNames, directionProfile, hostSupportsDeclarativeLook, pickReadableInk, readPalettes, readSection, withVibrantFill };
