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

test('the same legacy source is retained for v2 and rejected for a v3 app', () => {
  const content = `import { View as Box } from 'tamagui'; export const Screen = () => <Box bg="$background" hoverStyle={{ opacity: 0.8 }} />;`;
  assert.deepEqual(validateTamaguiAuthoring(content, { family: 'v2', issues: [] }).issues, []);
  assert.match(validateTamaguiAuthoring(content, { family: 'v3', issues: [] }).issues.join('\n'), /bare tokens/);
  assert.deepEqual(validateTamaguiAuthoring(
    `import { View } from 'react-native'; export const Screen = () => <View accessibilityLabel="$123" />;`,
    { family: 'v3', issues: [] },
  ).issues, []);
});

test('v3 props following arrow callbacks are checked regardless of their position', () => {
  const support = { family: 'v3', issues: [] };
  const check = props => validateTamaguiAuthoring(
    `import { Button as Action } from 'tamagui'; export const Screen = () => <Action ${props} />;`, support,
  ).issues;
  const callback = 'onPress={() => { if (count > 0) save({ label: ">" }); }}';
  assert.match(check(`${callback} bg="$accentBase"`).join('\n'), /bare tokens/);
  assert.deepEqual(check(`bg="$accentBase" ${callback}`), check(`${callback} bg="$accentBase"`));
  assert.deepEqual(check(`${callback} bg="accentBase"`), []);
  assert.match(check('/* action */ onPress={() => /[}]/.test(label)} bg="$accentBase"').join('\n'), /bare tokens/);
  assert.deepEqual(check(`onPress={() => log('bg="$accentBase"')} bg="accentBase"`), []);
});

test('Tailwind validation catches native-only regressions without rejecting web-qualified layout', () => {
  const support = { family: 'v3', tailwindAvailable: true, issues: [] };
  const screen = classes => `import { View } from '@tamagui/tailwind'; export const Screen = () => <View className="${classes}" />;`;
  assert.deepEqual(validateTamaguiAuthoring(screen('flex-col md:flex-row p-4 bg-surface0'), support).issues, []);
  assert.match(validateTamaguiAuthoring(screen('grid grid-cols-2'), support).issues.join('\n'), /not portable/);
  assert.deepEqual(validateTamaguiAuthoring(screen('flex-col web:grid web:grid-cols-2'), support).issues, []);
  assert.match(validateTamaguiAuthoring(screen('text-[#fff]'), support).issues.join('\n'), /semantic theme/);
  assert.match(validateTamaguiAuthoring(screen('text-text3'), support).issues.join('\n'), /faint foreground/);
  assert.match(validateTamaguiAuthoring(screen('p-4'), { family: 'v2', tailwindAvailable: false, issues: [] }).issues.join('\n'), /aligned, installed/);
});

test('only complete className literals are passed to the utility grammar', () => {
  const support = { family: 'v3', tailwindAvailable: true, issues: [] };
  const check = value => {
    const classified = [];
    const result = validateTamaguiAuthoring(
      `import { View } from '@tamagui/tailwind'; export const Screen = () =>
        <><View className=${value} /><Row<Item> className={'web:grid'} /></>;`,
      support,
      candidate => { classified.push(candidate); return { kind: 'tamagui' }; },
    );
    return { ...result, classified };
  };
  for (const value of ['{classes}', "{'p-4 ' + classes}", "{'p-4 ' + (active ? 'gap-2' : 'gap-4')}",
    "{active ? 'grid' : 'p-4'}", '{`p-4 ${classes}`}']) {
    const result = check(value);
    assert.match(result.warnings.join('\n'), /not fully checked/, value);
    assert.deepEqual(result.classified, ['web:grid'], value);
  }
  for (const value of ['"grid"', "{ 'grid' }", '{`grid`}', "{ /* layout */ 'grid' /* layout */ }"]) {
    const result = check(value);
    assert.deepEqual(result.warnings, [], value);
    assert.deepEqual(result.classified, ['grid', 'web:grid'], value);
    assert.match(result.issues.join('\n'), /not portable/, value);
  }
});

test('unclaimed literal utilities require explicit custom-config/native review', () => {
  const result = validateTamaguiAuthoring(
    `import { View } from '@tamagui/tailwind'; export const Screen = () => <View className="p-4 flxe-row bg-customerBrand" />;`,
    { family: 'v3', tailwindAvailable: true, issues: [] },
    value => value === 'p-4' ? { kind: 'tamagui' } : { kind: 'passthrough' },
  );
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings.join('\n'), /flxe-row.*not claimed/);
  assert.match(result.warnings.join('\n'), /bg-customerBrand.*custom app definition/);
});

test('a customer route named generated is validated while generated service output stays excluded', t => {
  const root = project(t, { tamagui: '3.3.3', '@tamagui/core': '3.3.3' });
  const content = `import { View } from 'tamagui'; export const Screen = () => <View bg="$background" />;`;
  for (const [file, expected] of [['app/generated/report.tsx', 2], ['src/generated/report.tsx', 0]]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, '../../hooks/validate-tamagui-authoring.js')], {
      cwd: root, encoding: 'utf8',
      input: JSON.stringify({ cwd: root, tool_name: 'Write', tool_input: { file_path: path.join(root, file), content } }),
    });
    assert.equal(result.status, expected, result.stderr);
  }
});
