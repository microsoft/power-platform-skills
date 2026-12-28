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

test('aligned installed v3 packages with shared Host enable both flat values and Tailwind', t => {
  const result = inspectTamaguiSupport(project(t, {
    '@microsoft/power-apps-native-host': '0.5.0',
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

test('transitive controls cannot use a private core or web context at the same version', t => {
  for (const runtime of ['core', 'web']) {
    const root = project(t, {
      tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/web': '3.3.3',
      '@tamagui/tailwind': '3.3.3', '@tamagui/button': '3.3.3',
    });
    const modules = path.join(root, 'node_modules');
    fs.writeFileSync(path.join(modules, 'tamagui/package.json'), JSON.stringify({
      name: 'tamagui', version: '3.3.3', dependencies: { '@tamagui/button': '3.3.3' },
    }));
    const nested = path.join(modules, '@tamagui/button/node_modules/@tamagui', runtime);
    fs.mkdirSync(nested, { recursive: true });
    fs.copyFileSync(path.join(modules, '@tamagui', runtime, 'package.json'), path.join(nested, 'package.json'));
    const result = inspectTamaguiSupport(root);
    assert.equal(result.tailwindAvailable, false);
    assert.ok(result.issues.some(issue => issue.includes(`different @tamagui/${runtime} instance`)));
  }
});

test('a Host-scoped nested Tamagui/core subtree blocks Tailwind even at matching versions', t => {
  const directNestedRoot = project(t, {
    '@microsoft/power-apps-native-host': '0.5.0',
    tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/tailwind': '3.3.3',
  });
  const hostCore = path.join(directNestedRoot, 'node_modules/@microsoft/power-apps-native-host/node_modules/@tamagui/core');
  fs.mkdirSync(hostCore, { recursive: true });
  fs.writeFileSync(path.join(hostCore, 'package.json'), JSON.stringify({ name: '@tamagui/core', version: '3.3.3' }));
  const directResult = inspectTamaguiSupport(directNestedRoot);
  assert.equal(directResult.tailwindAvailable, false);
  assert.match(directResult.issues.join('\n'), /@microsoft\/power-apps-native-host resolves a different @tamagui\/core instance/);

  const nestedTamaguiRoot = project(t, {
    '@microsoft/power-apps-native-host': '0.5.0',
    tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/tailwind': '3.3.3',
  });
  const hostTamagui = path.join(nestedTamaguiRoot, 'node_modules/@microsoft/power-apps-native-host/node_modules/tamagui');
  const hostTamaguiCore = path.join(hostTamagui, 'node_modules/@tamagui/core');
  fs.mkdirSync(hostTamaguiCore, { recursive: true });
  fs.writeFileSync(path.join(hostTamagui, 'package.json'), JSON.stringify({ name: 'tamagui', version: '3.3.3' }));
  fs.writeFileSync(path.join(hostTamaguiCore, 'package.json'), JSON.stringify({ name: '@tamagui/core', version: '3.3.3' }));
  const nestedResult = inspectTamaguiSupport(nestedTamaguiRoot);
  assert.equal(nestedResult.tailwindAvailable, false);
  assert.match(nestedResult.issues.join('\n'), /@microsoft\/power-apps-native-host resolves a different tamagui instance/);
  assert.match(nestedResult.issues.join('\n'), /tamagui resolves a different @tamagui\/core instance/);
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

test('authoring validator stays dependency-only and leaves prop and JSX checks to TypeScript', () => {
  const v3Support = { family: 'v3', tailwindAvailable: true, issues: [] };

  // Comments, string literals, and app-owned React Native components sharing a
  // tag name with Tamagui must never trigger false-positive source blocks.
  const migrationNotesAndCustomHeading = `
    import { useTheme } from 'tamagui';
    import { View } from '@tamagui/tailwind';
    import { Heading } from '@/components/Heading';
    // Migrated Sheet.Frame to Sheet.Container and pressStyle to flat opacity
    const help = 'bg="$surface0"';
    export const Screen = () => {
      const theme = useTheme();
      return (
        <View className="p-4 bg-surface0">
          <Heading style={{ lineHeight: 20, color: theme.text0.val }}>{help}</Heading>
        </View>
      );
    };
  `;
  const result = validateTamaguiAuthoring(migrationNotesAndCustomHeading, v3Support);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.warnings, []);
});

test('authoring validator ignores commented imports and help strings while still catching real imports and requires', () => {
  const v2Support = { family: 'v2', tailwindAvailable: false, issues: [] };

  const commentedAndStrings = `
    import { YStack, Text } from 'tamagui';
    // After upgrading: import { Text } from '@tamagui/tailwind'
    /* Also note: require('@tamagui/tailwind') and export { View } from '@tamagui/tailwind' */
    const migrationNote = "import { View } from '@tamagui/tailwind'";
    const requireNote = 'const tw = require("@tamagui/tailwind")';
    const templateNote = \`Use import('@tamagui/tailwind') after v3 upgrade\`;
    export const Screen = () => <YStack><Text>{migrationNote}{requireNote}{templateNote}</Text></YStack>;
  `;
  assert.deepEqual(validateTamaguiAuthoring(commentedAndStrings, v2Support).issues, []);

  // Every real executable form of Tailwind import/require still blocks on a v2 app.
  for (const realUsage of [
    `import { Text } from '@tamagui/tailwind';`,
    `import '@tamagui/tailwind';`,
    `export { View } from '@tamagui/tailwind';`,
    `const tw = require('@tamagui/tailwind');`,
    `const load = () => import('@tamagui/tailwind');`,
  ]) {
    assert.match(
      validateTamaguiAuthoring(realUsage, v2Support).issues.join('\n'),
      /aligned, installed/,
      realUsage,
    );
  }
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
