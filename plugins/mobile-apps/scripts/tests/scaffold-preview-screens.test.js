'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  LAYOUT_MARKER,
  PLACEHOLDER_MARKER,
  expoRoute,
  scaffoldPreviewScreens,
} = require('../scaffold-preview-screens');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'scaffold-preview-screens.js');
const TEMPLATE_APP = path.join(PLUGIN_ROOT, 'template', 'app');

function freshApp(dependencies = { tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/tailwind': '3.3.3' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scaffold-preview-'));
  fs.cpSync(TEMPLATE_APP, path.join(root, 'app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies }));
  for (const [name, version] of Object.entries(dependencies)) {
    const directory = path.join(root, 'node_modules', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name, version }));
  }
  return root;
}

const read = (root, relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const INSPECTIONS = {
  navigation: 'Tabs + Stack',
  list: [
    { name: 'Login', file: 'app/login.tsx', presentation: 'default', source: 'template (keep)' },
    { name: 'Today', file: 'app/(app)/home.tsx', presentation: 'default', source: 'replace template' },
    { name: 'Inspections', file: 'app/(app)/inspections/index.tsx', presentation: 'default', source: 'new' },
    { name: 'Inspection detail', file: 'app/(app)/inspections/[id]/index.tsx', presentation: 'default', source: 'new' },
    { name: 'Capture photo', file: 'app/(app)/inspections/[id]/photo.tsx', presentation: 'modal', source: 'new' },
    { name: 'New inspection', file: 'app/(app)/inspections/new.tsx', presentation: 'formSheet', source: 'new' },
    { name: 'Profile', file: 'app/(app)/profile.tsx', presentation: 'default', source: 'new' },
  ],
};

test('every generated preview screen styles its layout and text with Tamagui Tailwind', t => {
  const root = freshApp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS });
  assert.ok(result.placeholders.includes('app/(app)/home.tsx'));
  for (const file of result.placeholders) {
    const source = read(root, file);
    assert.match(source, /import \{ Text, View \} from '@tamagui\/tailwind'/);
    assert.match(source, /<View className="[^"]*\bbg-surface0\b/);
    assert.match(source, /<Text className="[^"]*\btext-text0\b/);
  }
});

test('new preview screens are not written for a starter without aligned Tailwind', t => {
  for (const dependencies of [
    { tamagui: '2.4.5', '@tamagui/core': '2.4.5' },
    { tamagui: '3.3.3', '@tamagui/core': '3.3.3' },
    { tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/tailwind': '3.3.2' },
  ]) {
    const root = freshApp(dependencies);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const original = read(root, 'app/(app)/home.tsx');
    assert.throws(() => scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS }), /new app.*@tamagui\/tailwind/i);
    assert.equal(read(root, 'app/(app)/home.tsx'), original);
    assert.ok(!fs.existsSync(path.join(root, 'app/(app)/inspections')));
  }
});

test('the screen graph becomes a navigation shell with a placeholder per planned screen', () => {
  const root = freshApp();
  const templateLogin = read(root, 'app/login.tsx');
  const result = scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS });

  assert.equal(result.status, 'ok');
  assert.equal(result.navigation, 'Tabs');
  assert.deepEqual(result.entry, { name: 'Today', file: 'app/(app)/home.tsx' });

  // One tab per top-level file or folder, in Screen Map order; children stay inside their stack.
  const outer = read(root, 'app/(app)/_layout.tsx');
  assert.ok(outer.startsWith(LAYOUT_MARKER));
  assert.deepEqual([...outer.matchAll(/<Tabs\.Screen\s+name="([^"]+)"/g)].map((m) => m[1]), ['home', 'inspections', 'profile']);
  assert.match(outer, /title: "Inspections"/, 'a folder tab takes its index screen\'s name');
  // The template's auth guard survives, and the theme hook runs before its early return.
  assert.match(outer, /const theme = useThemeTokens\(\);\n\n  if \(!isLoading && !isSignedIn\)/);
  assert.match(outer, /<Redirect href="\/login" \/>/);

  // Inner stacks register every child with its presentation, and nested folders as screens.
  const inspections = read(root, 'app/(app)/inspections/_layout.tsx');
  assert.match(inspections, /<Stack\.Screen name="index" \/>/);
  assert.match(inspections, /<Stack\.Screen name="new" options=\{\{ presentation: 'formSheet' \}\} \/>/);
  assert.match(inspections, /<Stack\.Screen name="\[id\]" \/>/);
  assert.match(read(root, 'app/(app)/inspections/[id]/_layout.tsx'), /<Stack\.Screen name="photo" options=\{\{ presentation: 'modal' \}\} \/>/);

  // Every planned screen but the kept template route is a placeholder a builder will replace.
  for (const file of result.placeholders) assert.ok(read(root, file).startsWith(PLACEHOLDER_MARKER), file);
  assert.equal(result.placeholders.length, 6);
  assert.equal(read(root, 'app/login.tsx'), templateLogin, 'template (keep) routes are left alone');
  assert.match(read(root, 'app/(app)/home.tsx'), /export default function TodayPlaceholder\(\)/);
  assert.deepEqual(new Set(result.writtenFiles), new Set([...result.layouts, ...result.placeholders]));
});

test('a rerun after the graph changes rewrites its own files and never a built screen', () => {
  const root = freshApp();
  scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS });
  // A builder has finished Today.
  const built = "export default function Today() { return null; }\n";
  fs.writeFileSync(path.join(root, 'app/(app)/home.tsx'), built);

  const renamed = structuredClone(INSPECTIONS);
  renamed.list.find((s) => s.name === 'Profile').name = 'Account';
  const again = scaffoldPreviewScreens({ workingDir: root, graph: renamed });

  assert.equal(read(root, 'app/(app)/home.tsx'), built);
  assert.ok(again.kept.includes('app/(app)/home.tsx'));
  assert.match(read(root, 'app/(app)/_layout.tsx'), /title: "Account"/, 'tabs regenerate from the template');
  assert.equal((read(root, 'app/(app)/_layout.tsx').match(/useThemeTokens\(\);/g) || []).length, 1);
  assert.match(read(root, 'app/(app)/profile.tsx'), /AccountPlaceholder/);

  // Nothing changed this time, so nothing is reported as written.
  assert.deepEqual(scaffoldPreviewScreens({ workingDir: root, graph: renamed }).writtenFiles, []);
});

test('a Stack app keeps the template layout and still gets placeholders', () => {
  const root = freshApp();
  const outer = read(root, 'app/(app)/_layout.tsx');
  const result = scaffoldPreviewScreens({
    workingDir: root,
    graph: { navigation: 'Stack', list: [{ name: 'Home', file: 'app/(app)/home.tsx' }, { name: 'Notes', file: 'app/(app)/notes.tsx' }] },
  });
  assert.equal(read(root, 'app/(app)/_layout.tsx'), outer);
  assert.deepEqual(result.placeholders, ['app/(app)/home.tsx', 'app/(app)/notes.tsx']);
});

test('a rerun that changes Tabs to Stack puts the template stack and its auth guard back', () => {
  const root = freshApp();
  // The script writes LF, whatever line endings the template was checked out with.
  const template = read(root, 'app/(app)/_layout.tsx').replace(/\r\n/g, '\n');
  scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS });
  assert.match(read(root, 'app/(app)/_layout.tsx'), /<Tabs/);

  const stack = structuredClone(INSPECTIONS);
  stack.navigation = 'Stack';
  const result = scaffoldPreviewScreens({ workingDir: root, graph: stack });

  assert.equal(result.navigation, 'Stack');
  assert.equal(read(root, 'app/(app)/_layout.tsx'), template);
  assert.match(template, /<Redirect href="\/login" \/>/, 'the restored layout keeps the auth guard');
  assert.ok(result.writtenFiles.includes('app/(app)/_layout.tsx'));
  assert.ok(result.layouts.includes('app/(app)/_layout.tsx'));

  // The restored file is the template again, so going back to Tabs works as a first run does.
  scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS });
  assert.match(read(root, 'app/(app)/_layout.tsx'), /<Tabs/);
});

test('a hand-written outer layout is kept on a Stack rerun, with a warning when it is not a stack', () => {
  const root = freshApp();
  const custom = "import { Tabs } from 'expo-router';\nexport default function AppLayout() { return <Tabs />; }\n";
  fs.writeFileSync(path.join(root, 'app/(app)/_layout.tsx'), custom);
  const result = scaffoldPreviewScreens({
    workingDir: root,
    graph: { navigation: 'Stack', list: [{ name: 'Home', file: 'app/(app)/home.tsx' }] },
  });
  assert.equal(read(root, 'app/(app)/_layout.tsx'), custom);
  assert.ok(result.kept.includes('app/(app)/_layout.tsx'));
  assert.match(result.warnings.join('\n'), /not a Stack/);
});

test('graphs Expo Router cannot serve are refused before anything is written', () => {
  const cases = [
    [{ navigation: 'Tabs', list: [{ name: 'Notes', file: 'app/(app)/notes.tsx' }] }, /must assign app\/\(app\)\/home\.tsx/],
    [{ navigation: 'Tabs', list: [{ name: 'Home', file: 'app/(app)/home.tsx' }, { name: 'Detail', file: 'app/(app)/jobs/[id].tsx' }] },
      /folder app\/\(app\)\/jobs\/ has children .* but no index\.tsx/],
    [{ navigation: 'Tabs', list: [{ name: 'Home', file: 'app/(app)/home.tsx' }, { name: 'Jobs', file: 'app/(app)/jobs/index.tsx' },
      { name: 'Detail', file: 'app/(app)/jobs/[id].tsx' }, { name: 'Photo', file: 'app/(app)/jobs/[id]/photo.tsx' }] },
      /both a screen and a folder/],
    [{ navigation: 'Tabs', list: [{ name: 'Home', file: 'app/(app)/home.tsx' }, { name: 'Home again', file: 'app/(app)/home/index.tsx' }] },
      /duplicate Expo route \/\(app\)\/home/],
    [{ navigation: 'Tabs', list: [{ name: 'Home', file: 'app/(app)/../../evil.tsx' }] }, /relative app\/\.\.\.tsx path/],
    [{ navigation: 'Carousel', list: [{ name: 'Home', file: 'app/(app)/home.tsx' }] }, /unknown navigation pattern/],
  ];
  for (const [graph, reason] of cases) {
    const root = freshApp();
    const before = read(root, 'app/(app)/_layout.tsx');
    assert.throws(() => scaffoldPreviewScreens({ workingDir: root, graph }), reason);
    assert.equal(read(root, 'app/(app)/_layout.tsx'), before);
    assert.equal(fs.existsSync(path.join(root, 'app/(app)/notes.tsx')), false);
  }
});

test('the CLI reports a blocked graph as JSON and exit 1', () => {
  const root = freshApp();
  const screensFile = path.join(root, 'screens.json');
  fs.writeFileSync(screensFile, JSON.stringify({ navigation: 'Tabs', list: [{ name: 'Notes', file: 'app/(app)/notes.tsx' }] }));
  const run = spawnSync(process.execPath, [SCRIPT, '--working-dir', root, '--screens-file', screensFile], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.equal(JSON.parse(run.stdout).status, 'blocked');

  fs.writeFileSync(screensFile, JSON.stringify(INSPECTIONS));
  const ok = spawnSync(process.execPath, [SCRIPT, '--working-dir', root, '--screens-file', screensFile], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).entry.file, 'app/(app)/home.tsx');
});

test('routes normalize the way Expo Router reads file names', () => {
  assert.equal(expoRoute('app/(app)/home.tsx'), '/(app)/home');
  assert.equal(expoRoute('app/(app)/inspections/index.tsx'), '/(app)/inspections');
  assert.equal(expoRoute('app/(app)/inspections/[id]/index.tsx'), '/(app)/inspections/[id]');
  assert.equal(expoRoute('app/index.tsx'), '/');
});
