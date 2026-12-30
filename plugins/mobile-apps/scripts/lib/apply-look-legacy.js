'use strict';

/**
 * Legacy theme/font wiring fallback for apps on older `@microsoft/power-apps-native-host` releases
 * that predate declarative `PowerAppsLook` (`createPowerAppsTamaguiConfig({ look })`), or apps
 * whose `app/_layout.tsx` still consumes legacy `appLightTheme`/`appDarkTheme`/`../brand/fonts`.
 *
 * Delete this module and `shared/samples/brand-fonts.template.ts` once declarative Host support is
 * the minimum supported version across all templates and apps.
 */

const fs = require('node:fs');
const path = require('node:path');

const BRAND_FONTS_TEMPLATE = path.join(__dirname, '..', '..', 'shared', 'samples', 'brand-fonts.template.ts');
const LAYOUT_FONT_IMPORT = "import { useAppFonts } from '../brand/fonts';\n";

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

function isCompatibleAppFontsFile(file, { replaceable, toLf, hasNamedExport }) {
  if (!fs.existsSync(file)) return false;
  if (replaceable(file)) return true;
  const text = toLf(fs.readFileSync(file, 'utf8'));
  return hasNamedExport(text, 'appFonts') && hasNamedExport(text, 'useAppFonts');
}

function brandFontsFile(presetId, { FONT_PRESET_RECIPES, toLf }) {
  const recipe = FONT_PRESET_RECIPES[presetId];
  const roleEntries = Object.entries(recipe.roles).map(([role, spec]) => {
    const weights = Object.entries(spec.weights)
      .map(([w, sym]) => `${w}: ${sym}`)
      .join(', ');
    return `  ${role}: { family: '${spec.family}', weights: { ${weights} } },`;
  });

  // Read the static TypeScript helper from shared/samples/brand-fonts.template.ts so the
  // runtime implementation lives in a real .ts file rather than an escaped JS template string.
  const template = toLf(fs.readFileSync(BRAND_FONTS_TEMPLATE, 'utf8'));
  return template
    .replace('// __FONT_PRESET_HEADER__', () => `// Font preset: ${recipe.id} — ${recipe.label}`)
    .replace('// __FONT_IMPORTS__', () => recipe.imports.join('\n'))
    .replace('  // __FONT_ROLES__', () => roleEntries.join('\n'));
}

function buildLegacyThemeRegion(withAppFonts) {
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

function buildThemeRegion(withAppFonts) {
  const fontImport = withAppFonts ? "import { appFonts } from './brand/fonts';\n" : '';
  const fontProp = withAppFonts ? '  fonts: appFonts,\n' : '';
  return `${fontImport}import { tokens as brandTokens } from './brand/tokens';
import { darkTokens } from './brand/tokens.dark';

// primaryFill preserves vivid brand colours on filled surfaces (buttons, active chips, Hero)
// while primary stays >= 4.5:1 AA readable for text links and active tab labels (accentDeep).
// Including shared key primary avoids TS2559 weak-type errors on hand-written 11-key palettes.
const lightAccentFill: { primary: string; primaryFill?: string } = brandTokens.color;
const darkAccentFill: { primary: string; primaryFill?: string } = darkTokens.color;

export const appLightTheme = {
  ...withPowerAppsSemanticAliases(
    defaultConfig.themes.light,
    brandTokens.color,
  ),
  ...(lightAccentFill.primaryFill ? { accentBase: lightAccentFill.primaryFill } : {}),
};

export const appDarkTheme = {
  ...withPowerAppsSemanticAliases(
    defaultConfig.themes.dark,
    darkTokens.color,
  ),
  ...(darkAccentFill.primaryFill ? { accentBase: darkAccentFill.primaryFill } : {}),
};

const customConfig = {
${fontProp}  themes: {
    ...defaultConfig.themes,
    light: appLightTheme,
    dark: appDarkTheme,
  },
};
`;
}

/** True when the customization region was written by `apply-look.js` (current or earlier format). */
function isManagedThemeRegion(region) {
  return region === buildThemeRegion(false)
    || region === buildThemeRegion(true)
    || region === buildLegacyThemeRegion(false)
    || region === buildLegacyThemeRegion(true);
}

/** The app's theme config with both palettes (and optional `brand/fonts.ts`) wired in, or null when the app has its own. */
function wireThemeConfig(source, withAppFonts, REGION) {
  const region = REGION.exec(source)?.[1];
  if (region === undefined) return null;
  const nextRegion = buildThemeRegion(withAppFonts);
  if (isManagedThemeRegion(region)) {
    const wired = region === nextRegion ? source : source.replace(region, () => nextRegion);
    if (!withAppFonts && /\bappFonts\b|['"]\.\/brand\/fonts['"]/.test(wired)) return null;
    return wired;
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

/**
 * Returns the character `[start, end)` range of the exported default component's function body
 * (`export default function ... { ... }`), or null if it cannot be unambiguously bounded.
 * Scoping hook and `<Slot />` edits strictly to this range prevents injecting `fontsReady` into a
 * helper component above `RootLayout` that also calls `useColorScheme()`.
 */
function findDefaultExportBodyRange(source) {
  const match = /^export default function\b[^\n{]*\{/m.exec(source);
  if (!match) return null;
  const openBrace = match.index + match[0].length - 1;
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  let escaped = false;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return { start: openBrace, end: i + 1 };
    }
  }
  return null;
}

function syncRootLayoutFonts(source, withAppFonts, removingAppFonts) {
  const hasManagedImport = source.includes(LAYOUT_FONT_IMPORT);
  if (withAppFonts) {
    if (hasManagedImport) return source;
    // Leave customer-owned font loaders or existing `fontsReady` bindings untouched instead of
    // inserting a colliding declaration.
    if (/\b(?:useFonts|useAppFonts)\s*\(|\bfontsReady\b/.test(source)) return null;
    const tamaguiImport = /^import tamaguiConfig[^\n]*from '\.\.\/tamagui\.config';\n/m;
    const rootRange = findDefaultExportBodyRange(source);
    if (!rootRange) return null;
    const beforeRoot = source.slice(0, rootRange.start);
    const rootBody = source.slice(rootRange.start, rootRange.end);
    const afterRoot = source.slice(rootRange.end);
    const hookMatches = [...rootBody.matchAll(/^([ \t]*)const colorScheme = useColorScheme\(\);\n/gm)];
    const slotMatches = [...rootBody.matchAll(/^([ \t]*)<Slot \/>\n/gm)];
    if (
      !tamaguiImport.test(beforeRoot)
      || hookMatches.length !== 1
      || slotMatches.length !== 1
      || hookMatches[0].index >= slotMatches[0].index
    ) {
      return null;
    }
    const nextBefore = beforeRoot.replace(tamaguiImport, (line) => `${line}${LAYOUT_FONT_IMPORT}`);
    const nextBody = rootBody
      .replace(/^([ \t]*)const colorScheme = useColorScheme\(\);\n/m, (line, indent) => `${line}${indent}const fontsReady = useAppFonts();\n`)
      .replace(/^([ \t]*)<Slot \/>\n/m, (_, indent) => `${indent}{fontsReady ? <Slot /> : null}\n`);
    return `${nextBefore}${nextBody}${afterRoot}`;
  }
  if (!hasManagedImport && !removingAppFonts) return source;
  const rootRange = findDefaultExportBodyRange(source);
  if (!rootRange) return null;
  const nextBefore = source.slice(0, rootRange.start).replace(LAYOUT_FONT_IMPORT, '');
  const nextBody = source
    .slice(rootRange.start, rootRange.end)
    .replace(/^[ \t]*const fontsReady = useAppFonts\(\);\n/m, '')
    .replace(/^([ \t]*)\{fontsReady \? <Slot \/> : null\}\n/m, '$1<Slot />\n');
  const unwired = `${nextBefore}${nextBody}${source.slice(rootRange.end)}`;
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

/**
 * Wires legacy `tamagui.config.ts`, `app/_layout.tsx`, and optional `brand/fonts.ts` into `writes`
 * and `removals`. Returns null on success, or an error response (`blocked` / `manual`) on refusal.
 */
function applyLegacyLookWiring({
  root,
  files,
  direction,
  appliedFontPreset,
  desiredFontPreset,
  fontPreset,
  replace,
  writes,
  removals,
  helpers,
}) {
  const { FONT_PRESET_RECIPES, REGION, blocked, hasNamedExport, relPosix, replaceable, stamped, toLf } = helpers;
  const hasExistingFonts = fs.existsSync(files.fonts);
  const fontsReplaceable = replaceable(files.fonts);
  // Only wire appFonts/useAppFonts automatically when brand/fonts.ts is ours or explicitly
  // exports both symbols; a custom helper exporting unrelated names must never break builds.
  let withAppFonts = isCompatibleAppFontsFile(files.fonts, { replaceable, toLf, hasNamedExport });

  if (appliedFontPreset) {
    if (!replace && !fontsReplaceable) {
      return blocked('brand/fonts.ts holds font code this script did not write. Show the maker the new preset, then pass --replace once they approve it.');
    }
    writes.set(files.fonts, stamped(brandFontsFile(appliedFontPreset, { FONT_PRESET_RECIPES, toLf })));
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
    [files.config, (source) => wireThemeConfig(source, withAppFonts, REGION)],
    [files.layout, (source) => wireRootLayout(source, withAppFonts, removals.includes(files.fonts))],
  ]) {
    const wired = wire(toLf(fs.readFileSync(file, 'utf8')));
    if (wired === null) manual.push(relPosix(root, file));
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
  return null;
}

module.exports = { applyLegacyLookWiring };
