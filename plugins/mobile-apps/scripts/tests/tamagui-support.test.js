'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { inspectTamaguiSupport } = require('../inspect-tamagui-support');
const { validateTamaguiAuthoring } = require('../../hooks/validate-tamagui-authoring');

function project(t, packages, declared = packages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-tamagui-support-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: declared }));
  for (const [name, version] of Object.entries(packages)) {
    const directory = path.join(root, 'node_modules', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name, version }));
  }
  return root;
}

test('existing v2 apps retain v2 authoring without enabling Tailwind', t => {
  const result = inspectTamaguiSupport(project(t, {
    tamagui: '2.4.5', '@tamagui/core': '2.4.5', '@tamagui/config': '2.4.5',
  }));
  assert.equal(result.family, 'v2');
  assert.equal(result.syntax, 'v2-style-props');
  assert.equal(result.tailwindAvailable, false);
  assert.deepEqual(result.issues, []);
});

test('aligned installed v3 packages enable both flat values and Tailwind', t => {
  const result = inspectTamaguiSupport(project(t, {
    tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/config': '3.3.3',
    '@tamagui/tailwind': '3.3.3', '@tamagui/cli': '3.3.3',
  }));
  assert.equal(result.family, 'v3');
  assert.equal(result.syntax, 'flat-values');
  assert.equal(result.tailwindAvailable, true);
  assert.deepEqual(result.issues, []);
});

test('a manifest alone cannot claim installed Tailwind support', t => {
  const result = inspectTamaguiSupport(project(t, {}, {
    tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/tailwind': '3.3.3',
  }));
  assert.equal(result.family, 'unconfigured');
  assert.equal(result.tailwindAvailable, false);
  assert.match(result.issues.join('\n'), /declared but not installed/);
});

test('mixed core or frontend versions do not authorize Tailwind generation', t => {
  for (const core of ['2.4.5', '3.3.2']) {
    const result = inspectTamaguiSupport(project(t, {
      tamagui: '3.3.3', '@tamagui/core': core, '@tamagui/tailwind': '3.3.3',
    }));
    assert.equal(result.tailwindAvailable, false);
    assert.match(result.issues.join('\n'), /does not match/);
  }
});

test('duplicate same-version cores cannot claim a shared Tailwind theme context', t => {
  const root = project(t, {
    tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/tailwind': '3.3.3',
  });
  const nested = path.join(root, 'node_modules/@tamagui/tailwind/node_modules/@tamagui/core');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'package.json'), JSON.stringify({ name: '@tamagui/core', version: '3.3.3' }));
  const result = inspectTamaguiSupport(root);
  assert.equal(result.tailwindAvailable, false);
  assert.match(result.issues.join('\n'), /different @tamagui\/core instance/);
});

test('authoring validator allows valid v2/v3 imports and rejects missing, mismatched, or unaligned Tailwind setups', () => {
  const tamaguiScreen = `import { View } from 'tamagui'; export const Screen = () => <View />;`;
  const tailwindScreen = `import { View } from '@tamagui/tailwind'; export const Screen = () => <View className="p-4" />;`;
  const rnScreen = `import { View } from 'react-native'; export const Screen = () => <View />;`;

  assert.deepEqual(validateTamaguiAuthoring(tamaguiScreen, { family: 'v2', tailwindAvailable: false, issues: [] }).issues, []);
  assert.deepEqual(validateTamaguiAuthoring(tailwindScreen, { family: 'v3', tailwindAvailable: true, issues: [] }).issues, []);
  assert.deepEqual(validateTamaguiAuthoring(rnScreen, { family: 'unconfigured', tailwindAvailable: false, issues: ['tamagui is declared but not installed.'] }).issues, []);

  assert.match(
    validateTamaguiAuthoring(tailwindScreen, { family: 'v2', tailwindAvailable: false, issues: [] }).issues.join('\n'),
    /aligned, installed/,
  );
  assert.match(
    validateTamaguiAuthoring(tamaguiScreen, { family: 'unconfigured', tailwindAvailable: false, issues: ['tamagui is declared but not installed.'] }).issues.join('\n'),
    /declared but not installed/,
  );
  assert.match(
    validateTamaguiAuthoring(tamaguiScreen, { family: 'unsupported', tailwindAvailable: false, issues: ['Tamagui 1.144.0 requires a separately reviewed migration.'] }).issues.join('\n'),
    /separately reviewed migration/,
  );
  assert.match(
    validateTamaguiAuthoring(tamaguiScreen, { family: 'v2', tailwindAvailable: false, issues: ['@tamagui/core@2.4.4 does not match Tamagui 2.4.5.'] }).issues.join('\n'),
    /does not match/,
  );
});

test('authoring validator catches P0 Tamagui v3 rendering regressions without flagging valid v3/Tailwind or v2 code', () => {
  const v3Support = { family: 'v3', tailwindAvailable: true, issues: [] };
  const v2Support = { family: 'v2', tailwindAvailable: false, issues: [] };

  const validV3 = `
    import { Button, Sheet } from 'tamagui';
    import { View, Text } from '@tamagui/tailwind';
    export const Screen = () => (
      <View className="p-4 bg-surface0">
        <Text className="text-left text-text0 leading-[20px]" aria-label="Title">Hello</Text>
        <Button size="md" bg="accentBase" opacity="press:0.85">Save</Button>
      </View>
    );
  `;
  assert.deepEqual(validateTamaguiAuthoring(validV3, v3Support).issues, []);

  // v2 syntax remains allowed on v2 apps.
  const validV2 = `
    import { YStack, Paragraph, Button } from 'tamagui';
    export const Screen = () => (
      <YStack p="$4" bg="$surface0">
        <Paragraph lineHeight={20}>Body</Paragraph>
        <Button size="$4" pressStyle={{ opacity: 0.85 }}>Save</Button>
      </YStack>
    );
  `;
  assert.deepEqual(validateTamaguiAuthoring(validV2, v2Support).issues, []);

  // The same v2 patterns are rejected on v3 apps.
  const v2InV3Issues = validateTamaguiAuthoring(validV2, v3Support).issues.join('\n');
  assert.match(v2InV3Issues, /removed pressStyle/);
  assert.match(v2InV3Issues, /bare token names/);
  assert.match(v2InV3Issues, /font-size multiplier/);

  const sheetFrame = `import { Sheet } from 'tamagui'; export const S = () => <Sheet.Frame />;`;
  assert.match(validateTamaguiAuthoring(sheetFrame, v3Support).issues.join('\n'), /Sheet\.Frame/);

  const styleLineHeight = `import { Paragraph } from 'tamagui'; export const P = () => <Paragraph style={{ lineHeight: 20 }}>Hi</Paragraph>;`;
  assert.match(validateTamaguiAuthoring(styleLineHeight, v3Support).issues.join('\n'), /font-size multiplier/);

  // Explicit ratio (e.g. 1.4), explicit px string ("20px"), and raw React Native Text style lineHeight are valid in v3.
  const validLineHeights = `import { Paragraph } from 'tamagui'; export const P = () => <><Paragraph lineHeight={1.4}>A</Paragraph><Paragraph lineHeight="20px">B</Paragraph></>;`;
  assert.deepEqual(validateTamaguiAuthoring(validLineHeights, v3Support).issues, []);

  const mixedRnText = `import { Button } from 'tamagui'; import { Text } from 'react-native'; export const M = () => <><Text style={{ lineHeight: 20 }}>Body</Text><Button>Save</Button></>;`;
  assert.deepEqual(validateTamaguiAuthoring(mixedRnText, v3Support).issues, []);

  const nestedPortal = `import { TamaguiProvider } from 'tamagui'; import { PortalProvider } from '@tamagui/portal'; export const R = ({ c }) => <TamaguiProvider config={c}><PortalProvider shouldAddRootHost /></TamaguiProvider>;`;
  assert.match(
    validateTamaguiAuthoring(nestedPortal, v3Support).issues.join('\n'),
    /already mounts PortalProvider/,
  );

  const numericSize = `import { View } from '@tamagui/tailwind'; export const C = () => <View className="w-8 h-8 rounded-full" />;`;
  const numericSizeResult = validateTamaguiAuthoring(numericSize, v3Support);
  assert.deepEqual(numericSizeResult.issues, []);
  assert.match(numericSizeResult.warnings.join('\n'), /w-8 = 64px/);

  const explicitPx = `import { View } from '@tamagui/tailwind'; export const C = () => <View className="w-[32px] h-[32px] rounded-full" />;`;
  assert.deepEqual(validateTamaguiAuthoring(explicitPx, v3Support).warnings, []);

  const missingBottomPad = `import { ScrollView } from 'react-native'; import { View } from '@tamagui/tailwind'; import { BottomActionBar } from '@/components'; export const D = () => <><ScrollView><View className="p-4" /></ScrollView><BottomActionBar /></>;`;
  const missingPadResult = validateTamaguiAuthoring(missingBottomPad, v3Support);
  assert.deepEqual(missingPadResult.issues, []);
  assert.match(missingPadResult.warnings.join('\n'), /paddingBottom/);

  const withBottomPad = `import { ScrollView } from 'react-native'; import { View } from '@tamagui/tailwind'; import { BottomActionBar } from '@/components'; export const D = () => <><ScrollView contentContainerStyle={{ paddingBottom: 96 }}><View className="p-4" /></ScrollView><BottomActionBar /></>;`;
  assert.deepEqual(validateTamaguiAuthoring(withBottomPad, v3Support).warnings, []);
});

test('a customer route named generated is validated while generated service output stays excluded', t => {
  const root = project(t, { tamagui: '2.4.5', '@tamagui/core': '2.4.5' });
  const content = `import { View } from '@tamagui/tailwind'; export const Screen = () => <View className="p-4" />;`;
  for (const [file, expected] of [['app/generated/report.tsx', 2], ['src/generated/report.tsx', 0]]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, '../../hooks/validate-tamagui-authoring.js')], {
      cwd: root, encoding: 'utf8',
      input: JSON.stringify({ cwd: root, tool_name: 'Write', tool_input: { file_path: path.join(root, file), content } }),
    });
    assert.equal(result.status, expected, result.stderr);
  }
});
