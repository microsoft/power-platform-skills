'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { applyLook, contrast, directionNames, directionProfile, readPalettes } = require('../apply-look');

const SCRIPT = path.resolve(__dirname, '../apply-look.js');

const TEMPLATE_CONFIG = `import { createPowerAppsTamaguiConfig } from '@microsoft/power-apps-native-host/config/tamaguiConfig';
import type {} from 'tamagui';

// CUSTOMIZATION START - DO NOT REMOVE OR RENAME THE COMMENT
// Add or replace Tamagui configuration values here.
const customConfig = {};
// CUSTOMIZATION END - DO NOT REMOVE OR RENAME THE COMMENT

export const tamaguiConfig = createPowerAppsTamaguiConfig(customConfig);
export default tamaguiConfig;
`;

const TEMPLATE_LAYOUT = `import { Slot } from 'expo-router';
import { useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PowerAppsProvider } from '@microsoft/power-apps-native-host';

import tamaguiConfig from '../tamagui.config';

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <SafeAreaProvider>
      <PowerAppsProvider
        tamaguiConfig={tamaguiConfig}
        defaultTheme={colorScheme === 'dark' ? 'dark' : 'light'}
      >
        <Slot />
      </PowerAppsProvider>
    </SafeAreaProvider>
  );
}
`;

const DEFERRED_PLAN = `# Sample App — Native App Plan

## Design

Look: Professional

## Design Direction: <deferred — set by /design-system>

## Screens

Pending.
`;

function makeApp(t, { config = TEMPLATE_CONFIG, layout = TEMPLATE_LAYOUT, plan = DEFERRED_PLAN } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-look-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  if (config !== null) fs.writeFileSync(path.join(root, 'tamagui.config.ts'), config);
  if (layout !== null) fs.writeFileSync(path.join(root, 'app', '_layout.tsx'), layout);
  if (plan !== null) fs.writeFileSync(path.join(root, 'native-app-plan.md'), plan);
  return root;
}

test('every direction ships complete light and dark palettes meeting WCAG AA contrast', () => {
  const names = directionNames();
  assert.ok(names.length >= 6, `expected all directions, got ${names.join(', ')}`);
  for (const name of names) {
    const { light, dark } = readPalettes(name);
    for (const [mode, palette] of [['light', light], ['dark', dark]]) {
      for (const fg of ['text', 'textMuted', 'primary']) {
        for (const bg of ['bg', 'surface']) {
          const ratio = contrast(palette[fg], palette[bg]);
          assert.ok(ratio >= 4.5, `${name} ${mode}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1`);
        }
      }
      assert.ok(
        contrast(palette.primary, palette.accent) >= 4.5,
        `${name} ${mode}: primary on accent must stay readable`,
      );
      assert.ok(
        contrast(palette.text, palette.accent) >= 4.5,
        `${name} ${mode}: text on accent must stay readable`,
      );
    }
  }
});

test('applies a direction, updates the plan, stays idempotent, and protects hand edits', (t) => {
  const root = makeApp(t);

  const first = applyLook({ workingDir: root, direction: 'saas' });
  assert.equal(first.status, 'ok');
  assert.deepEqual(first.changedFiles.sort(), [
    'app/_layout.tsx',
    'brand/tokens.dark.ts',
    'brand/tokens.ts',
    'native-app-plan.md',
    'tamagui.config.ts',
  ]);
  assert.match(fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8'), /darkTokens\.color/);
  assert.match(fs.readFileSync(path.join(root, 'app/_layout.tsx'), 'utf8'), /darkTheme=\{brandedDarkTheme\}/);
  assert.match(fs.readFileSync(path.join(root, 'native-app-plan.md'), 'utf8'), /direction: saas/);

  const second = applyLook({ workingDir: root, direction: 'saas' });
  assert.equal(second.status, 'ok');
  assert.deepEqual(second.changedFiles, []);

  // Switching between stamped directions refreshes tokens and the plan bundle without rewriting wiring.
  const switched = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(switched.status, 'ok');
  assert.deepEqual(switched.changedFiles.sort(), [
    'brand/tokens.dark.ts',
    'brand/tokens.ts',
    'native-app-plan.md',
  ]);
  assert.match(fs.readFileSync(path.join(root, 'native-app-plan.md'), 'utf8'), /direction: showcase/);

  // A hand-edited palette is never overwritten without --replace.
  fs.appendFileSync(path.join(root, 'brand/tokens.ts'), '// maker tweak\n');
  const blocked = applyLook({ workingDir: root, direction: 'product' });
  assert.equal(blocked.status, 'blocked');
  assert.match(blocked.problems[0], /--replace/);

  const replaced = applyLook({ workingDir: root, direction: 'product', replace: true });
  assert.equal(replaced.status, 'ok');
  assert.match(fs.readFileSync(path.join(root, 'brand/tokens.ts'), 'utf8'), /Look: product/);
});

test('auto-adjusts difficult --primary brand colours for light and dark readability', (t) => {
  for (const hex of ['#FFD400', '#000000', '#FFFFFF', '#0F5132']) {
    const root = makeApp(t, { plan: null });
    const result = applyLook({ workingDir: root, direction: 'saas', primary: hex });
    assert.equal(result.status, 'ok', hex);
    const readColor = (file, key) => {
      const m = new RegExp(`\\b${key}:\\s*'(#[0-9A-F]{6})'`).exec(fs.readFileSync(path.join(root, file), 'utf8'));
      assert.ok(m, `${hex} missing ${key} in ${file}`);
      return m[1];
    };
    const lPrimary = readColor('brand/tokens.ts', 'primary');
    const lAccent = readColor('brand/tokens.ts', 'accent');
    const lSurface = readColor('brand/tokens.ts', 'surface');
    const dPrimary = readColor('brand/tokens.dark.ts', 'primary');
    const dAccent = readColor('brand/tokens.dark.ts', 'accent');
    const dSurface = readColor('brand/tokens.dark.ts', 'surface');

    assert.ok(contrast(lPrimary, lSurface) >= 4.5, `${hex} light primary on surface`);
    assert.ok(contrast(lPrimary, lAccent) >= 4.5, `${hex} light primary on accent`);
    assert.ok(contrast(dPrimary, dSurface) >= 5.5, `${hex} dark primary on surface`);
    assert.ok(contrast(dPrimary, dAccent) >= 5.5, `${hex} dark primary on accent`);
  }
});

test('directions emit distinct geometry, surface elevation, and optical display tracking', (t) => {
  const outputs = {};
  for (const dir of ['saas', 'product', 'showcase', 'inspection']) {
    const root = makeApp(t, { plan: null });
    assert.equal(applyLook({ workingDir: root, direction: dir }).status, 'ok');
    outputs[dir] = fs.readFileSync(path.join(root, 'brand/tokens.ts'), 'utf8');
    assert.match(outputs[dir], /tabularNumerals:\s*true/);
    assert.match(outputs[dir], /display:\s*\{[^}]*tracking:\s*-\d/);
  }
  assert.notEqual(directionProfile('product').radius.lg, directionProfile('inspection').radius.lg);
  assert.notEqual(directionProfile('showcase').surface.cardShadow, directionProfile('inspection').surface.cardShadow);
  assert.match(outputs.showcase, /cardShadow:\s*'md'/);
  assert.match(outputs.inspection, /buttonHeight:\s*56/);
  assert.match(outputs.product, /rowStyle:\s*'editorial'/);
});

test('--primary subtly tints canvas and border toward the brand hue while keeping WCAG AA contrast', (t) => {
  const baseRoot = makeApp(t, { plan: null });
  const brandRoot = makeApp(t, { plan: null });
  assert.equal(applyLook({ workingDir: baseRoot, direction: 'saas' }).status, 'ok');
  assert.equal(applyLook({ workingDir: brandRoot, direction: 'saas', primary: '#0F5132' }).status, 'ok');

  const pick = (root, file, key) => new RegExp(`\\b${key}:\\s*'(#[0-9A-F]{6})'`).exec(fs.readFileSync(path.join(root, file), 'utf8'))[1];
  const baseBg = pick(baseRoot, 'brand/tokens.ts', 'bg');
  const brandBg = pick(brandRoot, 'brand/tokens.ts', 'bg');
  const brandBorder = pick(brandRoot, 'brand/tokens.ts', 'border');
  assert.notEqual(brandBg, baseBg, 'light canvas should pick up a subtle brand hue tint');
  assert.notEqual(brandBorder, pick(baseRoot, 'brand/tokens.ts', 'border'), 'light border should pick up a subtle brand hue tint');
  for (const fg of ['text', 'textMuted', 'primary', 'statusSuccess', 'statusWarning', 'statusDanger', 'statusInfo']) {
    assert.ok(contrast(pick(brandRoot, 'brand/tokens.ts', fg), brandBg) >= 4.5, `light ${fg} on tinted bg`);
  }
});

test('returns manual without writing partial files when theme config or root layout is customized', (t) => {
  const customConfig = TEMPLATE_CONFIG.replace('const customConfig = {};', 'const customConfig = { themes: myCustomThemes };');
  const root = makeApp(t, { config: customConfig });
  const result = applyLook({ workingDir: root, direction: 'saas' });
  assert.equal(result.status, 'manual');
  assert.deepEqual(result.changedFiles, []);
  assert.equal(fs.existsSync(path.join(root, 'brand/tokens.ts')), false, 'must not write half a look');
  assert.equal(fs.readFileSync(path.join(root, 'app/_layout.tsx'), 'utf8'), TEMPLATE_LAYOUT);
});

test('CLI rejects invalid arguments cleanly with exit code 1', (t) => {
  const root = makeApp(t);
  for (const args of [
    ['--working-dir', root, '--primary', '#0F5132'],
    ['--working-dir', root, '--direction', 'saas', '--primary', 'not-a-hex'],
    ['--working-dir', root, '--direction', 'does-not-exist'],
    ['--working-dir', root, '--direction', 'saas', '--font-preset', 'not-a-preset'],
  ]) {
    const run = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    assert.equal(run.status, 1, args.join(' '));
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.status, 'blocked');
    assert.ok(payload.problems.length > 0);
  }
});

test('wires app-side expo-font brand/fonts.ts when @expo-google-fonts/* packages are installed, without host changes', (t) => {
  const root = makeApp(t);

  // Without @expo-google-fonts/lora installed yet: works cleanly on Inter with zero host check
  // and surfaces `recommendedFontPackages` so the caller can offer the pure-JS install.
  const missingPkg = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(missingPkg.status, 'ok');
  assert.equal(missingPkg.fontPreset, undefined);
  assert.deepEqual(missingPkg.recommendedFontPackages, ['@expo-google-fonts/lora']);
  assert.equal(fs.existsSync(path.join(root, 'brand', 'fonts.ts')), false);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8'), /brand\/fonts/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8'), /useAppFonts/);

  // Install pure-JS @expo-google-fonts packages (no host changes needed).
  for (const pkg of ['lora', 'playfair-display', 'dm-sans', 'space-grotesk', 'jetbrains-mono']) {
    const dir = path.join(root, 'node_modules', '@expo-google-fonts', pkg);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: `@expo-google-fonts/${pkg}`, version: '0.4.0' }));
  }

  const withEditorial = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(withEditorial.status, 'ok');
  assert.equal(withEditorial.fontPreset, 'editorial');
  assert.equal(withEditorial.recommendedFontPackages, undefined);
  assert.ok(withEditorial.changedFiles.includes('brand/fonts.ts'));
  const editorialTokens = fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8');
  assert.match(editorialTokens, /display:\s*\{ family: 'Lora',/);
  assert.match(editorialTokens, /heading:\s*\{ family: 'Lora',/);
  assert.match(editorialTokens, /body:\s*\{ family: 'Inter',/);

  const fontsTs = fs.readFileSync(path.join(root, 'brand', 'fonts.ts'), 'utf8');
  assert.match(fontsTs, /^\/\/ Written by apply-look\.js/);
  assert.match(fontsTs, /import \* as ExpoFont from 'expo-font';/);
  assert.match(fontsTs, /import \{ Lora_600SemiBold, Lora_700Bold \} from '@expo-google-fonts\/lora';/);
  assert.match(fontsTs, /@tamagui\/config\/v6/);
  assert.match(fontsTs, /@font-face\{font-family:/);
  assert.match(fontsTs, /export function useAppFonts\(\): boolean/);

  const editorialCfg = fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8');
  assert.match(editorialCfg, /import \{ appFonts \} from '\.\/brand\/fonts';/);
  assert.match(editorialCfg, /\bfonts: appFonts,/);
  assert.doesNotMatch(editorialCfg, /createPowerAppsFontPreset/);

  const editorialLayout = fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8');
  assert.match(editorialLayout, /import \{ useAppFonts \} from '\.\.\/brand\/fonts';/);
  assert.match(editorialLayout, /const fontsReady = useAppFonts\(\);/);
  assert.match(editorialLayout, /\{fontsReady \? <Slot \/> : null\}/);

  // Re-running with the same look is a no-op (idempotent).
  const rerun = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(rerun.status, 'ok');
  assert.deepEqual(rerun.changedFiles, []);

  // Re-wiring without --direction / --font-preset preserves existing brand/fonts.ts.
  const rewireOnly = applyLook({ workingDir: root });
  assert.equal(rewireOnly.status, 'ok');
  assert.equal(fs.existsSync(path.join(root, 'brand', 'fonts.ts')), true);
  assert.match(fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8'), /useAppFonts/);

  // Explicit --font-preset override replaces brand/fonts.ts cleanly without duplicating layout hooks.
  const withLuxury = applyLook({ workingDir: root, direction: 'showcase', fontPreset: 'luxury' });
  assert.equal(withLuxury.status, 'ok');
  assert.equal(withLuxury.fontPreset, 'luxury');
  assert.match(
    fs.readFileSync(path.join(root, 'brand', 'fonts.ts'), 'utf8'),
    /from '@expo-google-fonts\/playfair-display'/,
  );
  assert.match(
    fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8'),
    /display:\s*\{ family: 'PlayfairDisplay',/,
  );

  // Geometric (body + heading) and expressive (heading + mono) sync every role in brand/tokens.ts.
  const withGeometric = applyLook({ workingDir: root, direction: 'product', fontPreset: 'geometric' });
  assert.equal(withGeometric.status, 'ok');
  const geometricTokens = fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8');
  assert.match(geometricTokens, /display:\s*\{ family: 'DMSans',/);
  assert.match(geometricTokens, /body:\s*\{ family: 'DMSans',/);
  assert.match(geometricTokens, /caption:\s*\{ family: 'DMSans',/);

  const withExpressive = applyLook({ workingDir: root, direction: 'saas', fontPreset: 'expressive' });
  assert.equal(withExpressive.status, 'ok');
  const expressiveTokens = fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8');
  assert.match(expressiveTokens, /heading:\s*\{ family: 'SpaceGrotesk',/);
  assert.match(expressiveTokens, /mono:\s*\{ family: 'JetBrainsMono',/);

  assert.equal(
    (fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8').match(/useAppFonts/g) || []).length,
    2,
    'useAppFonts import + call must not duplicate',
  );

  // Switching back to default cleanly removes managed brand/fonts.ts, resets tokens.ts families, and unwires config + layout.
  const backToDefault = applyLook({ workingDir: root, direction: 'saas' });
  assert.equal(backToDefault.status, 'ok');
  assert.equal(backToDefault.fontPreset, undefined);
  assert.equal(fs.existsSync(path.join(root, 'brand', 'fonts.ts')), false);
  const resetTokens = fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8');
  assert.match(resetTokens, /display:\s*\{ family: 'Inter',/);
  assert.match(resetTokens, /body:\s*\{ family: 'Inter',/);
  assert.match(resetTokens, /mono:\s*\{ family: 'monospace',/);
  const defaultCfg = fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8');
  assert.doesNotMatch(defaultCfg, /brand\/fonts|fonts:\s*appFonts/);
  const defaultLayout = fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8');
  assert.doesNotMatch(defaultLayout, /useAppFonts|fontsReady/);
  assert.match(defaultLayout, /<Slot \/>/);

  // Hand-edited brand/fonts.ts (no script marker) is protected from overwrite or deletion without --replace.
  const customFonts = 'export const appFonts = {} as any;\nexport const useAppFonts = () => true;\n';
  fs.writeFileSync(path.join(root, 'brand', 'fonts.ts'), customFonts);
  const blockedOverwrite = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(blockedOverwrite.status, 'blocked');
  assert.match(blockedOverwrite.problems[0], /brand\/fonts\.ts/);
  assert.equal(fs.readFileSync(path.join(root, 'brand', 'fonts.ts'), 'utf8'), customFonts);

  const blockedDefault = applyLook({ workingDir: root, direction: 'saas', fontPreset: 'default' });
  assert.equal(blockedDefault.status, 'blocked');
  assert.equal(fs.existsSync(path.join(root, 'brand', 'fonts.ts')), true);

  const forcedReplace = applyLook({ workingDir: root, direction: 'showcase', replace: true });
  assert.equal(forcedReplace.status, 'ok');
  assert.equal(forcedReplace.fontPreset, 'editorial');
  assert.match(fs.readFileSync(path.join(root, 'brand', 'fonts.ts'), 'utf8'), /Lora_700Bold/);
});

test('refuses font rollback when customized layout wiring would leave references behind', async (t) => {
  const edits = {
    'multiline slot': (layout) => layout.replace('{fontsReady ? <Slot /> : null}', '{fontsReady ? (\n          <Slot />\n        ) : null}'),
    'custom hook declaration': (layout) => layout.replace('const fontsReady = useAppFonts();', 'const fontsReady = useAppFonts( );'),
    'additional reference': (layout) => layout.replace('return (', 'console.log(fontsReady);\n  return ('),
    'custom import': (layout) => layout.replace("from '../brand/fonts';", 'from "../brand/fonts";'),
    'removed import with custom reference': (layout) => layout
      .replace("import { useAppFonts } from '../brand/fonts';\n", '')
      .replace('return (', 'console.log(fontsReady);\n  return ('),
  };
  for (const [name, edit] of Object.entries(edits)) {
    await t.test(name, (t) => {
      const root = makeApp(t);
      const pkg = path.join(root, 'node_modules', '@expo-google-fonts', 'lora');
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(path.join(pkg, 'package.json'), '{}');
      assert.equal(applyLook({ workingDir: root, direction: 'showcase' }).status, 'ok');

      const files = ['app/_layout.tsx', 'tamagui.config.ts', 'brand/fonts.ts', 'brand/tokens.ts', 'brand/tokens.dark.ts', 'native-app-plan.md'];
      const layout = path.join(root, files[0]);
      fs.writeFileSync(layout, edit(fs.readFileSync(layout, 'utf8')));
      const before = files.map((file) => fs.readFileSync(path.join(root, file), 'utf8'));

      const result = applyLook({ workingDir: root, direction: 'saas', fontPreset: 'default' });
      assert.equal(result.status, 'manual');
      assert.deepEqual(result.changedFiles, []);
      assert.match(result.problems[0], /app\/_layout\.tsx/);
      assert.deepEqual(files.map((file) => fs.readFileSync(path.join(root, file), 'utf8')), before);
    });
  }
});

test('leaves unrelated fontsReady variables alone when no managed font file exists', (t) => {
  const layout = TEMPLATE_LAYOUT.replace('  return (', '  const fontsReady = true;\n  return (');
  const root = makeApp(t, { layout });
  assert.equal(applyLook({ workingDir: root, direction: 'saas' }).status, 'ok');
  assert.match(fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8'), /const fontsReady = true;/);
});

test('does not wire appFonts/useAppFonts for a customer-owned brand/fonts.ts lacking those exports', (t) => {
  const root = makeApp(t);
  fs.mkdirSync(path.join(root, 'brand'), { recursive: true });
  const customFonts = 'export const headingFont = { family: "Custom" };\n';
  fs.writeFileSync(path.join(root, 'brand', 'fonts.ts'), customFonts);

  const result = applyLook({ workingDir: root, direction: 'saas' });
  assert.equal(result.status, 'ok');
  assert.equal(fs.readFileSync(path.join(root, 'brand', 'fonts.ts'), 'utf8'), customFonts);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8'), /brand\/fonts|appFonts/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8'), /brand\/fonts|useAppFonts/);
});

test('returns manual instead of duplicating fontsReady when enabling a font preset on a customized layout', (t) => {
  const layout = TEMPLATE_LAYOUT.replace('  return (', '  const fontsReady = true;\n  return (');
  const root = makeApp(t, { layout });
  const pkg = path.join(root, 'node_modules', '@expo-google-fonts', 'lora');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), '{}');

  const result = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(result.status, 'manual');
  assert.deepEqual(result.changedFiles, []);
  assert.match(result.problems[0], /app\/_layout\.tsx/);
  assert.equal(fs.existsSync(path.join(root, 'brand', 'fonts.ts')), false);
});

test('preset-only switches and rollback without --direction sync brand/tokens.ts typography families', (t) => {
  const root = makeApp(t);
  for (const pkg of ['lora', 'playfair-display']) {
    const dir = path.join(root, 'node_modules', '@expo-google-fonts', pkg);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  }
  assert.equal(applyLook({ workingDir: root, direction: 'showcase', primary: '#8B5E3C' }).status, 'ok');
  const initialTokens = fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8');
  assert.match(initialTokens, /display:\s*\{ family: 'Lora',/);

  // Preset-only switch (no --direction) updates families while keeping the custom #8B5E3C palette intact.
  const toLuxury = applyLook({ workingDir: root, fontPreset: 'luxury' });
  assert.equal(toLuxury.status, 'ok');
  const luxuryTokens = fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8');
  assert.match(luxuryTokens, /display:\s*\{ family: 'PlayfairDisplay',/);
  assert.match(luxuryTokens, /primary:\s*'#8B5E3C'/);

  // Preset-only rollback to default resets families back to Inter without losing the palette.
  const toDefault = applyLook({ workingDir: root, fontPreset: 'default' });
  assert.equal(toDefault.status, 'ok');
  const defaultTokens = fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8');
  assert.match(defaultTokens, /display:\s*\{ family: 'Inter',/);
  assert.match(defaultTokens, /primary:\s*'#8B5E3C'/);
  assert.equal(fs.existsSync(path.join(root, 'brand', 'fonts.ts')), false);
});

test('preserves vivid brand fills (primaryFill + onPrimary) while keeping primary AA readable for text', (t) => {
  const rgbDistance = (a, b) => [1, 3, 5]
    .reduce((sum, at) => sum + Math.abs(parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16)), 0);

  for (const [hex, expectedInk] of [
    ['#FC8019', '#111111'],
    ['#1DB954', '#111111'],
    ['#06B6D4', '#111111'],
    ['#FF5A5F', '#111111'],
    ['#2874F0', '#FFFFFF'],
    ['#4F46E5', '#FFFFFF'],
  ]) {
    const root = makeApp(t, { plan: null });
    const result = applyLook({ workingDir: root, direction: 'product', primary: hex });
    assert.equal(result.status, 'ok', hex);
    const readColor = (file, key) => {
      const m = new RegExp(`\\b${key}:\\s*'(#[0-9A-F]{6})'`).exec(fs.readFileSync(path.join(root, file), 'utf8'));
      assert.ok(m, `${hex} missing ${key} in ${file}`);
      return m[1];
    };
    for (const [file, textRatio] of [['brand/tokens.ts', 4.5], ['brand/tokens.dark.ts', 5.5]]) {
      const primary = readColor(file, 'primary');
      const fill = readColor(file, 'primaryFill');
      const ink = readColor(file, 'onPrimary');
      const bg = readColor(file, 'bg');
      const surface = readColor(file, 'surface');
      assert.equal(ink, expectedInk, `${hex} ${file} onPrimary`);
      assert.ok(contrast(fill, ink) >= 4.5, `${hex} ${file} ink on primaryFill must pass AA`);
      assert.ok(contrast(fill, bg) >= 3.0 && contrast(fill, surface) >= 3.0, `${hex} ${file} primaryFill UI contrast`);
      assert.ok(contrast(primary, surface) >= textRatio, `${hex} ${file} primary text contrast`);
      assert.ok(rgbDistance(fill, hex) <= rgbDistance(primary, hex), `${hex} ${file} primaryFill must stay closer to brand than primary`);
    }
    const config = fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8');
    assert.match(config, /const lightAccentFill: \{ primary: string; primaryFill\?: string \} = brandTokens\.color;/);
    assert.match(config, /const darkAccentFill: \{ primary: string; primaryFill\?: string \} = darkTokens\.color;/);
  }
});

test('upgrades an earlier untouched apply-look tamagui.config.ts wiring in place without going manual', (t) => {
  const legacyConfig = `import { defaultConfig } from '@tamagui/config/v5';
import {
  createPowerAppsTamaguiConfig,
  withPowerAppsSemanticAliases,
} from '@microsoft/power-apps-native-host/config/tamaguiConfig';
import type {} from 'tamagui';

// CUSTOMIZATION START - DO NOT REMOVE OR RENAME THE COMMENT
import { tokens as brandTokens } from './brand/tokens';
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
  themes: {
    ...defaultConfig.themes,
    light: appLightTheme,
    dark: appDarkTheme,
  },
};
// CUSTOMIZATION END - DO NOT REMOVE OR RENAME THE COMMENT

export const tamaguiConfig = createPowerAppsTamaguiConfig(customConfig);
export default tamaguiConfig;
`;
  const root = makeApp(t, { config: legacyConfig, plan: null });
  const upgraded = applyLook({ workingDir: root, direction: 'saas', primary: '#FC8019' });
  assert.equal(upgraded.status, 'ok');
  assert.ok(upgraded.changedFiles.includes('tamagui.config.ts'));
  assert.match(fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8'), /lightAccentFill\.primaryFill/);
  assert.deepEqual(applyLook({ workingDir: root, direction: 'saas', primary: '#FC8019' }).changedFiles, []);
});

test('scopes fontsReady hook injection strictly to RootLayout when a helper component above it also calls useColorScheme', (t) => {
  const layoutWithHelper = TEMPLATE_LAYOUT.replace(
    'export default function RootLayout() {',
    `function ThemedStatusBar() {\n  const colorScheme = useColorScheme();\n  return colorScheme === 'dark' ? null : null;\n}\n\nexport default function RootLayout() {`,
  );
  const root = makeApp(t, { layout: layoutWithHelper });
  const pkg = path.join(root, 'node_modules', '@expo-google-fonts', 'lora');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), '{}');

  const result = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(result.status, 'ok');
  const wired = fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8');
  const helperSection = wired.slice(wired.indexOf('function ThemedStatusBar'), wired.indexOf('export default function RootLayout'));
  const rootSection = wired.slice(wired.indexOf('export default function RootLayout'));
  assert.doesNotMatch(helperSection, /fontsReady|useAppFonts/, 'helper above RootLayout must not receive fontsReady');
  assert.match(rootSection, /const fontsReady = useAppFonts\(\);[\s\S]*\{fontsReady \? <Slot \/> : null\}/);

  // Rolling back to default cleanly removes fontsReady from RootLayout while preserving ThemedStatusBar.
  const rolledBack = applyLook({ workingDir: root, direction: 'saas' });
  assert.equal(rolledBack.status, 'ok');
  const restored = fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8');
  assert.match(restored, /function ThemedStatusBar\(\)/);
  assert.doesNotMatch(restored, /fontsReady|useAppFonts/);
});

test('uses declarative brand/look.ts on hosts supporting PowerAppsLook without touching app/_layout.tsx or generating brand/fonts.ts', (t) => {
  // Even a customized app/_layout.tsx with an existing fontsReady binding stays untouched in declarative mode.
  const customLayout = TEMPLATE_LAYOUT.replace('  return (', '  const fontsReady = true;\n  return (');
  const root = makeApp(t, { layout: customLayout });

  // Simulate an installed @microsoft/power-apps-native-host that exports PowerAppsLook support + font packages.
  const hostCfgDir = path.join(root, 'node_modules', '@microsoft', 'power-apps-native-host', 'lib', 'module', 'config');
  fs.mkdirSync(hostCfgDir, { recursive: true });
  fs.writeFileSync(path.join(hostCfgDir, 'tamaguiConfig.js'), 'export { resolvePowerAppsLookColors, POWER_APPS_LOOK_META_KEY };\n');
  for (const pkg of ['dm-sans', 'playfair-display']) {
    const dir = path.join(root, 'node_modules', '@expo-google-fonts', pkg);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  }

  const applied = applyLook({ workingDir: root, direction: 'product', primary: '#FC8019', fontPreset: 'geometric' });
  assert.equal(applied.status, 'ok');
  assert.equal(applied.lookMode, 'declarative');
  assert.equal(applied.fontPreset, 'geometric');
  assert.ok(applied.changedFiles.includes('brand/look.ts'));
  assert.ok(applied.changedFiles.includes('tamagui.config.ts'));
  assert.equal(applied.changedFiles.includes('app/_layout.tsx'), false, 'declarative mode must never edit app/_layout.tsx');
  assert.equal(fs.existsSync(path.join(root, 'brand', 'fonts.ts')), false, 'declarative mode must not generate brand/fonts.ts');
  assert.equal(fs.readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8'), customLayout);

  const lookTs = fs.readFileSync(path.join(root, 'brand', 'look.ts'), 'utf8');
  assert.match(lookTs, /import \{ DMSans_400Regular, DMSans_500Medium, DMSans_700Bold \} from '@expo-google-fonts\/dm-sans';/);
  assert.match(lookTs, /export const look = \{/);
  assert.match(lookTs, /\} as const satisfies PowerAppsLook;/);
  assert.match(lookTs, /direction: 'product',/);
  assert.match(lookTs, /primary: '#FC8019',/);
  assert.match(lookTs, /heading: \{ family: 'DMSans'/);

  const cfgTs = fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8');
  assert.match(cfgTs, /import \{ look \} from '\.\/brand\/look';\n\nconst customConfig = \{ look \};/);
  assert.doesNotMatch(cfgTs, /withPowerAppsSemanticAliases|appLightTheme|brand\/fonts/);

  // Idempotent on rerun.
  assert.deepEqual(
    applyLook({ workingDir: root, direction: 'product', primary: '#FC8019', fontPreset: 'geometric' }).changedFiles,
    [],
  );

  // Preset-only switch without --direction preserves direction & primary and updates fonts + tokens.ts.
  const toLuxury = applyLook({ workingDir: root, fontPreset: 'luxury' });
  assert.equal(toLuxury.status, 'ok');
  assert.equal(toLuxury.lookMode, 'declarative');
  const luxuryLook = fs.readFileSync(path.join(root, 'brand', 'look.ts'), 'utf8');
  assert.match(luxuryLook, /direction: 'product',/);
  assert.match(luxuryLook, /primary: '#FC8019',/);
  assert.match(luxuryLook, /PlayfairDisplay_700Bold/);
  assert.match(fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8'), /display:\s*\{ family: 'PlayfairDisplay',/);

  // Preset-only rollback to default strips fonts from brand/look.ts and resets tokens.ts to Inter.
  const toDefault = applyLook({ workingDir: root, fontPreset: 'default' });
  assert.equal(toDefault.status, 'ok');
  const defaultLook = fs.readFileSync(path.join(root, 'brand', 'look.ts'), 'utf8');
  assert.match(defaultLook, /direction: 'product',/);
  assert.match(defaultLook, /primary: '#FC8019',/);
  assert.doesNotMatch(defaultLook, /fonts:/);
  assert.match(fs.readFileSync(path.join(root, 'brand', 'tokens.ts'), 'utf8'), /display:\s*\{ family: 'Inter',/);

  // Hand-edited brand/look.ts is protected without --replace, and missing/aliased-away `look` export blocks rewire.
  fs.writeFileSync(path.join(root, 'brand', 'look.ts'), 'export const customOnly = {};\n');
  const blockedOverwrite = applyLook({ workingDir: root, direction: 'saas' });
  assert.equal(blockedOverwrite.status, 'blocked');
  assert.match(blockedOverwrite.problems[0], /brand\/look\.ts/);
  const blockedRewire = applyLook({ workingDir: root });
  assert.equal(blockedRewire.status, 'blocked');
  assert.match(blockedRewire.problems[0], /does not export `look`/);

  // `export { look as other }` exports only `other`, not `look` — must stay blocked.
  fs.writeFileSync(path.join(root, 'brand', 'look.ts'), 'const look = {};\nexport { look as other };\n');
  const blockedAliasedAway = applyLook({ workingDir: root });
  assert.equal(blockedAliasedAway.status, 'blocked');
  assert.match(blockedAliasedAway.problems[0], /does not export `look`/);

  // `export { customLook as look }` exports `look` — must succeed when wiring directly.
  fs.writeFileSync(path.join(root, 'brand', 'look.ts'), "import { brandTokens } from './tokens';\nimport { darkTokens } from './tokens.dark';\nconst customLook = { light: brandTokens.color, dark: darkTokens.color };\nexport { customLook as look };\n");
  const okAliasedToLook = applyLook({ workingDir: root });
  assert.equal(okAliasedToLook.status, 'ok');

  // Following the suggested `--replace` recovery regenerates brand/look.ts from brand/tokens*.ts.
  const recovered = applyLook({ workingDir: root, replace: true });
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.lookMode, 'declarative');
  const recoveredLook = fs.readFileSync(path.join(root, 'brand', 'look.ts'), 'utf8');
  assert.match(recoveredLook, /light: brandTokens\.color,/);
  assert.match(recoveredLook, /dark: darkTokens\.color,/);
});

test('declarative mode switches managed look to edited palettes while preserving fonts, and returns manual for hand-edited look', (t) => {
  const root = makeApp(t, { plan: null });
  const hostCfgDir = path.join(root, 'node_modules', '@microsoft', 'power-apps-native-host', 'lib', 'module', 'config');
  fs.mkdirSync(hostCfgDir, { recursive: true });
  fs.writeFileSync(path.join(hostCfgDir, 'tamaguiConfig.js'), 'export { resolvePowerAppsLookColors };\n');
  for (const pkg of ['space-grotesk', 'jetbrains-mono']) {
    const dir = path.join(root, 'node_modules', '@expo-google-fonts', pkg);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  }

  assert.equal(
    applyLook({ workingDir: root, direction: 'saas', primary: '#FC8019', fontPreset: 'expressive' }).status,
    'ok',
  );
  // Maker edits brand/tokens.ts by hand and reruns apply-look without flags to wire the edited palette.
  fs.appendFileSync(path.join(root, 'brand', 'tokens.ts'), '// maker edited palette\n');
  const rewired = applyLook({ workingDir: root });
  assert.equal(rewired.status, 'ok');
  assert.equal(rewired.lookMode, 'declarative');
  assert.deepEqual(rewired.changedFiles, ['brand/look.ts']);
  const lookTs = fs.readFileSync(path.join(root, 'brand', 'look.ts'), 'utf8');
  assert.match(lookTs, /light: brandTokens\.color,/);
  assert.match(lookTs, /dark: darkTokens\.color,/);
  assert.doesNotMatch(lookTs, /\bdirection:/);
  assert.match(lookTs, /SpaceGrotesk_700Bold/, 'must preserve 2-package expressive preset rather than downgrading to industrial');
  assert.match(lookTs, /JetBrainsMono_700Bold/);

  // Idempotent on second no-flag rerun.
  assert.deepEqual(applyLook({ workingDir: root }).changedFiles, []);

  // If brand/look.ts is also hand-edited without importing ./tokens and ./tokens.dark, return manual instead of ok.
  fs.writeFileSync(path.join(root, 'brand', 'look.ts'), "export const look = { direction: 'saas' } as const;\n");
  const manual = applyLook({ workingDir: root });
  assert.equal(manual.status, 'manual');
  assert.deepEqual(manual.changedFiles, []);
  assert.match(manual.problems[0], /does not import \.\/tokens/);
});

test('declarative mode refuses --replace without --direction when palette files are missing', (t) => {
  const root = makeApp(t, { plan: null });
  const hostCfgDir = path.join(root, 'node_modules', '@microsoft', 'power-apps-native-host', 'lib', 'module', 'config');
  fs.mkdirSync(hostCfgDir, { recursive: true });
  fs.writeFileSync(path.join(hostCfgDir, 'tamaguiConfig.js'), 'export { resolvePowerAppsLookColors };\n');
  fs.mkdirSync(path.join(root, 'brand'), { recursive: true });
  const handwrittenLook = "export const look = { direction: 'product', primary: '#0F5132' } as const;\n";
  fs.writeFileSync(path.join(root, 'brand', 'look.ts'), handwrittenLook);

  // Wiring an existing handwritten brand/look.ts without token files succeeds cleanly.
  const wired = applyLook({ workingDir: root });
  assert.equal(wired.status, 'ok');
  assert.equal(wired.lookMode, 'declarative');
  assert.equal(fs.readFileSync(path.join(root, 'brand', 'look.ts'), 'utf8'), handwrittenLook);

  // Replacing without --direction when brand/tokens*.ts do not exist must block instead of emitting broken imports.
  for (const opts of [{ fontPreset: 'default', replace: true }, { replace: true }]) {
    const blocked = applyLook({ workingDir: root, ...opts });
    assert.equal(blocked.status, 'blocked');
    assert.deepEqual(blocked.changedFiles, []);
    assert.match(blocked.problems[0], /brand\/tokens\.ts and brand\/tokens\.dark\.ts is missing/);
    assert.equal(fs.readFileSync(path.join(root, 'brand', 'look.ts'), 'utf8'), handwrittenLook);
  }
});

test('declarative mode wires hand-written brand/tokens.ts + brand/tokens.dark.ts without --direction', (t) => {
  const root = makeApp(t, { plan: null });
  const hostCfgDir = path.join(root, 'node_modules', '@microsoft', 'power-apps-native-host', 'lib', 'module', 'config');
  fs.mkdirSync(hostCfgDir, { recursive: true });
  fs.writeFileSync(path.join(hostCfgDir, 'tamaguiConfig.js'), 'export { resolvePowerAppsLookColors };\n');
  fs.mkdirSync(path.join(root, 'brand'), { recursive: true });
  fs.writeFileSync(path.join(root, 'brand', 'tokens.ts'), 'export const tokens = { color: { primary: "#0F5132" } } as const;\n');
  fs.writeFileSync(path.join(root, 'brand', 'tokens.dark.ts'), 'export const darkTokens = { color: { primary: "#6EE7B7" } } as const;\n');

  const result = applyLook({ workingDir: root });
  assert.equal(result.status, 'ok');
  assert.equal(result.lookMode, 'declarative');
  assert.equal(result.changedFiles.includes('app/_layout.tsx'), false);
  const lookTs = fs.readFileSync(path.join(root, 'brand', 'look.ts'), 'utf8');
  assert.match(lookTs, /light: brandTokens\.color,/);
  assert.match(lookTs, /dark: darkTokens\.color,/);
});
