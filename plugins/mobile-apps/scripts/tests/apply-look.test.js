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

test('wires createPowerAppsFontPreset when host engine and @expo-google-fonts/* packages are installed, and degrades cleanly otherwise', (t) => {
  const root = makeApp(t);

  // Older host (no createPowerAppsFontPreset): showcase applies cleanly with no fontPreset or recommendation.
  const olderHost = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(olderHost.status, 'ok');
  assert.equal(olderHost.fontPreset, undefined);
  assert.equal(olderHost.recommendedFontPackages, undefined);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8'), /createPowerAppsFontPreset/);

  // Updated host with font engine, but @expo-google-fonts/lora not installed yet: stays valid on Inter
  // and surfaces `recommendedFontPackages` so the caller can offer the pure-JS install.
  const hostConfigFile = path.join(root, 'node_modules', '@microsoft', 'power-apps-native-host', 'lib', 'commonjs', 'config', 'tamaguiConfig.js');
  fs.mkdirSync(path.dirname(hostConfigFile), { recursive: true });
  fs.writeFileSync(hostConfigFile, 'exports.createPowerAppsFontPreset = () => ({});\n');

  const missingPkg = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(missingPkg.status, 'ok');
  assert.equal(missingPkg.fontPreset, undefined);
  assert.deepEqual(missingPkg.recommendedFontPackages, ['@expo-google-fonts/lora']);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8'), /@expo-google-fonts\/lora/);

  // Once @expo-google-fonts/lora and playfair-display are installed, apply-look wires createPowerAppsFontPreset.
  for (const pkg of ['lora', 'playfair-display']) {
    const dir = path.join(root, 'node_modules', '@expo-google-fonts', pkg);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: `@expo-google-fonts/${pkg}`, version: '0.4.0' }));
  }

  const withEditorial = applyLook({ workingDir: root, direction: 'showcase' });
  assert.equal(withEditorial.status, 'ok');
  assert.equal(withEditorial.fontPreset, 'editorial');
  assert.equal(withEditorial.recommendedFontPackages, undefined);
  const editorialCfg = fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8');
  assert.match(editorialCfg, /import \{ Lora_600SemiBold, Lora_700Bold \} from '@expo-google-fonts\/lora';/);
  assert.match(editorialCfg, /createPowerAppsFontPreset\(\{/);
  assert.match(editorialCfg, /\bfontPreset,/);

  // Explicit --font-preset override replaces the managed preset cleanly.
  const withLuxury = applyLook({ workingDir: root, direction: 'showcase', fontPreset: 'luxury' });
  assert.equal(withLuxury.status, 'ok');
  assert.equal(withLuxury.fontPreset, 'luxury');
  assert.match(
    fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8'),
    /from '@expo-google-fonts\/playfair-display'/,
  );

  // Switching back to default cleanly removes both the font imports and createPowerAppsFontPreset.
  const backToDefault = applyLook({ workingDir: root, direction: 'saas' });
  assert.equal(backToDefault.status, 'ok');
  assert.equal(backToDefault.fontPreset, undefined);
  const defaultCfg = fs.readFileSync(path.join(root, 'tamagui.config.ts'), 'utf8');
  assert.doesNotMatch(defaultCfg, /@expo-google-fonts\//);
  assert.doesNotMatch(defaultCfg, /createPowerAppsFontPreset/);
});
