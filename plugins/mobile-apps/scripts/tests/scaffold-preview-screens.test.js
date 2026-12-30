'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  LAYOUT_MARKER,
  ENTRY_FILE,
  PLACEHOLDER_MARKER,
  expoRoute,
  scaffoldPreviewScreens,
} = require('../scaffold-preview-screens');
const { renderScreenGraph } = require('../render-screen-graph');
const { writePublishedTemplateFixture } = require('./helpers/published-template-fixture');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'scaffold-preview-screens.js');
const starterHome = "import { Text } from '@tamagui/tailwind';\r\nexport default function Home() { return <Text className=\"text-text0\">Starter</Text>; }\r\n";
const starterHomeSha256 = createHash('sha256').update(starterHome).digest('hex');

function freshApp(dependencies = { tamagui: '3.3.3', '@tamagui/core': '3.3.3', '@tamagui/tailwind': '3.3.3' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scaffold-preview-'));
  writePublishedTemplateFixture(root, { dependencies });
  fs.writeFileSync(path.join(root, ENTRY_FILE), starterHome);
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
  const result = scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS, replaceHomeIfSha256: starterHomeSha256 });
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
  const result = scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS, replaceHomeIfSha256: starterHomeSha256 });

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
  scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS, replaceHomeIfSha256: starterHomeSha256 });
  // A builder has finished Today.
  const built = "export default function Today() { return null; }\n";
  fs.writeFileSync(path.join(root, 'app/(app)/home.tsx'), built);

  const renamed = structuredClone(INSPECTIONS);
  renamed.list.find((s) => s.name === 'Profile').name = 'Account';
  const again = scaffoldPreviewScreens({ workingDir: root, graph: renamed, replaceHomeIfSha256: starterHomeSha256 });

  assert.equal(read(root, 'app/(app)/home.tsx'), built);
  assert.ok(again.kept.includes('app/(app)/home.tsx'));
  assert.ok(!again.placeholders.includes(ENTRY_FILE));
  assert.match(again.warnings.join('\n'), /No Home builder was scheduled/);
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
    replaceHomeIfSha256: starterHomeSha256,
    graph: { navigation: 'Stack', list: [{ name: 'Home', file: 'app/(app)/home.tsx' }, { name: 'Notes', file: 'app/(app)/notes.tsx' }] },
  });
  assert.equal(read(root, 'app/(app)/_layout.tsx'), outer);
  assert.deepEqual(result.placeholders, ['app/(app)/home.tsx', 'app/(app)/notes.tsx']);
});

test('a preinstalled Home is preserved unless the exact version reviewed at the graph gate is approved', t => {
  const root = freshApp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const graph = { navigation: 'Stack', list: [{
    name: 'Inspections', file: ENTRY_FILE, source: 'replace template', archetype: 'List',
    purpose: 'View inspections', data: 'None', layout: 'List the equipment',
  }] };
  const screensFile = path.join(root, 'screens.json');
  fs.writeFileSync(screensFile, JSON.stringify(graph));
  const review = () => renderScreenGraph({ workingDir: root, screensFile }).existingHomeSha256;
  const run = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, '--working-dir', root, '--screens-file', screensFile, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    return JSON.parse(r.stdout);
  };
  const reviewed = review();
  assert.equal(reviewed, starterHomeSha256);
  assert.deepEqual(run().kept, [ENTRY_FILE], 'graph intent alone is not consent');
  const edit = starterHome.replace('Starter', 'Custom equipment');
  fs.writeFileSync(path.join(root, ENTRY_FILE), edit);
  assert.deepEqual(run('--replace-home-if-sha256', reviewed).placeholders, [], 'an edit after approval must survive');
  assert.equal(read(root, ENTRY_FILE), edit);
  assert.deepEqual(run('--replace-home-if-sha256', review()).placeholders, [ENTRY_FILE]);
  const beforeRemoval = review();
  fs.unlinkSync(path.join(root, ENTRY_FILE));
  assert.throws(() => scaffoldPreviewScreens({ workingDir: root, graph, replaceHomeIfSha256: beforeRemoval }), /removed after review/);
  assert.equal(fs.existsSync(path.join(root, ENTRY_FILE)), false);
  assert.deepEqual(run().placeholders, [ENTRY_FILE], 'a graph for a genuinely missing Home can create it');
});

test('only an intact Home placeholder is rebuilt after the graph changes', t => {
  const root = freshApp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS, replaceHomeIfSha256: starterHomeSha256 });
  const graph = structuredClone(INSPECTIONS);
  graph.list.find(s => s.file === ENTRY_FILE).name = 'Schedule';
  assert.ok(scaffoldPreviewScreens({ workingDir: root, graph }).placeholders.includes(ENTRY_FILE));
  const edited = read(root, ENTRY_FILE).replace('Building this screen.', 'My custom screen.');
  fs.writeFileSync(path.join(root, ENTRY_FILE), edited);
  assert.ok(scaffoldPreviewScreens({ workingDir: root, graph }).kept.includes(ENTRY_FILE));
  assert.equal(read(root, ENTRY_FILE), edited, 'keeping the marker does not make an edited placeholder disposable');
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

test("the plan's icon wins, and a guess matches whole words, not letters inside them", () => {
  const root = freshApp();
  const { warnings } = scaffoldPreviewScreens({
    workingDir: root,
    graph: {
      navigation: 'Tabs + Stack',
      list: [
        { name: 'My patients', file: 'app/(app)/home.tsx', icon: 'medkit-outline' },
        { name: 'Accounts', file: 'app/(app)/accounts/index.tsx', icon: 'business-outline' },
        { name: 'Border checks', file: 'app/(app)/border/index.tsx' },
        { name: 'Course catalog', file: 'app/(app)/courses/index.tsx' },
      ],
    },
  });
  const layout = read(root, 'app/(app)/_layout.tsx');
  assert.match(layout, /name="home"[\s\S]*?medkit-outline[\s\S]*?name="accounts"[\s\S]*?business-outline/);
  assert.match(layout, /name="border"[\s\S]*?clipboard-outline[\s\S]*?name="courses"[\s\S]*?albums-outline/);
  assert.doesNotMatch(layout, /receipt-outline|restaurant-outline/);
  assert.ok(warnings.some((w) => /^Border checks, Course catalog: no `icon`/.test(w)), warnings.join('\n'));
});

test('common retail, scheduling, and ops tabs receive domain-fitting Ionicons instead of apps-outline', () => {
  const root = freshApp();
  scaffoldPreviewScreens({
    workingDir: root,
    graph: {
      navigation: 'Tabs + Stack',
      list: [
        { name: 'Home', file: 'app/(app)/home.tsx' },
        { name: 'Menu', file: 'app/(app)/menu/index.tsx' },
        { name: 'Orders', file: 'app/(app)/orders/index.tsx' },
        { name: 'Schedule', file: 'app/(app)/schedule.tsx' },
        { name: 'Profile', file: 'app/(app)/profile.tsx' },
      ],
    },
  });
  const layout = read(root, 'app/(app)/_layout.tsx');
  assert.match(layout, /name="menu"[\s\S]*?focused \? "restaurant" : "restaurant-outline"/);
  assert.match(layout, /name="orders"[\s\S]*?focused \? "receipt" : "receipt-outline"/);
  assert.match(layout, /name="schedule"[\s\S]*?focused \? "calendar" : "calendar-outline"/);
  assert.doesNotMatch(layout, /apps-outline/);
  assert.match(layout, /tabBarStyle:\s*\{[\s\S]*?backgroundColor:\s*theme\.surface1[\s\S]*?borderTopColor:\s*theme\.surface3/);
  assert.match(layout, /tabBarLabelStyle:\s*\{[\s\S]*?fontSize:\s*11[\s\S]*?fontWeight:\s*'600'/);
});

test('drawer navigation switches icons on focus and styles active items from theme tokens', (t) => {
  const root = freshApp({
    tamagui: '3.3.3',
    '@tamagui/core': '3.3.3',
    '@tamagui/tailwind': '3.3.3',
    '@react-navigation/drawer': '7.0.0',
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  scaffoldPreviewScreens({
    workingDir: root,
    graph: {
      navigation: 'Drawer',
      list: [
        { name: 'Home', file: 'app/(app)/home.tsx', icon: 'home-outline' },
        { name: 'Orders', file: 'app/(app)/orders/index.tsx', icon: 'receipt-outline' },
      ],
    },
  });
  const layout = read(root, 'app/(app)/_layout.tsx');
  assert.match(layout, /drawerActiveBackgroundColor:\s*theme\.accentSoft/);
  assert.match(layout, /drawerInactiveTintColor:\s*theme\.text1/);
  assert.match(layout, /drawerIcon:\s*\(\{\s*color,\s*focused\s*\}\)\s*=>\s*<Ionicons name=\{focused \? "home" : "home-outline"\}/);
});

test('a rerun refreshes its own files but never overwrites one that was edited', () => {
  const root = freshApp();
  const graph = {
    navigation: 'Tabs + Stack',
    list: [
      { name: 'Home', file: 'app/(app)/home.tsx', icon: 'home-outline' },
      { name: 'Orders', file: 'app/(app)/orders/index.tsx', icon: 'receipt-outline' },
      { name: 'Order', file: 'app/(app)/orders/[id].tsx' },
      { name: 'Profile', file: 'app/(app)/profile.tsx', icon: 'person-outline' },
    ],
  };
  scaffoldPreviewScreens({ workingDir: root, graph });
  const edited = ['app/(app)/_layout.tsx', 'app/(app)/orders/_layout.tsx', 'app/(app)/orders/index.tsx'];
  for (const file of edited) fs.appendFileSync(path.join(root, file), '// kept by hand\n');

  const renamed = { ...graph, list: graph.list.map((s) => (s.name === 'Profile' ? { ...s, name: 'Account' } : s)) };
  const rerun = scaffoldPreviewScreens({ workingDir: root, graph: renamed });
  for (const file of edited) {
    assert.match(read(root, file), /kept by hand/, file);
    assert.ok(rerun.kept.includes(file), file);
  }
  assert.ok(rerun.warnings.some((w) => w.startsWith('app/(app)/_layout.tsx was edited')), rerun.warnings.join('\n'));
  assert.match(read(root, 'app/(app)/profile.tsx'), /"Account"/, 'an untouched placeholder is still refreshed');
});

test('restores multi-line published starter layout byte-for-byte without touching .tmp (immune to parent symlink swaps on reads and writes)', {
  skip: process.platform === 'win32' ? 'POSIX symlinks without elevated privileges' : false,
}, (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'scaffold-parent-swap-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const outsideVictim = path.join(outside, 'starter-outer-layout.tsx');
  const injectedLayout = "import { Redirect, Stack } from 'expo-router';\n// INJECTED OUTSIDE FILE\nexport default function Evil() { return (\n  <Stack screenOptions={{ headerShown: false }} />\n); }\n";
  fs.writeFileSync(outsideVictim, injectedLayout, 'utf8');

  // Realistic multi-line published template layout with JSDoc and trailing comma.
  const publishedLayout = `import { Redirect, Stack } from 'expo-router';
import { useAuth } from '@microsoft/power-apps-native-host';

/**
 * Protected layout — any screen inside (app)/ is only reachable when signed in.
 */
export default function AppLayout() {
  const { isSignedIn, isLoading } = useAuth();

  if (!isLoading && !isSignedIn) {
    return <Redirect href="/login" />;
  }

  return (
    <Stack
      screenOptions={{
        headerShown: false,
      }}
    />
  );
}
`;

  const root = freshApp({
    tamagui: '3.3.3',
    '@tamagui/core': '3.3.3',
    '@tamagui/tailwind': '3.3.3',
    '@react-navigation/drawer': '7.0.0',
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'app/(app)/_layout.tsx'), publishedLayout, 'utf8');

  // Swap `.tmp` to an outside symlink BEFORE the first Tabs write.
  fs.symlinkSync(outside, path.join(root, '.tmp'));
  scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS, replaceHomeIfSha256: starterHomeSha256 });
  assert.match(read(root, 'app/(app)/_layout.tsx'), /<Tabs/);
  // Write-path check: outside file is completely untouched; no temp staging files created outside.
  assert.equal(fs.readFileSync(outsideVictim, 'utf8'), injectedLayout);
  assert.deepEqual(fs.readdirSync(outside), ['starter-outer-layout.tsx']);

  // Read-path check: switching Tabs -> Drawer -> Stack never reads the outside symlinked file
  // and restores the exact multi-line published layout byte-for-byte.
  const drawerGraph = structuredClone(INSPECTIONS);
  drawerGraph.navigation = 'Drawer';
  scaffoldPreviewScreens({ workingDir: root, graph: drawerGraph });
  assert.match(read(root, 'app/(app)/_layout.tsx'), /<Drawer/);
  assert.doesNotMatch(read(root, 'app/(app)/_layout.tsx'), /INJECTED OUTSIDE FILE/);

  const stackGraph = structuredClone(INSPECTIONS);
  stackGraph.navigation = 'Stack';
  scaffoldPreviewScreens({ workingDir: root, graph: stackGraph });
  assert.equal(read(root, 'app/(app)/_layout.tsx'), publishedLayout);
  assert.equal(fs.readFileSync(outsideVictim, 'utf8'), injectedLayout);
});

test('tabs hide the bottom bar on pushed child routes and cover bottom safe area on nested placeholders', (t) => {
  const root = freshApp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  scaffoldPreviewScreens({ workingDir: root, graph: INSPECTIONS, replaceHomeIfSha256: starterHomeSha256 });

  const outer = read(root, 'app/(app)/_layout.tsx');
  assert.match(outer, /import \{ Redirect, Tabs, useSegments \} from 'expo-router';/);
  assert.match(outer, /const segments = useSegments\(\) as readonly string\[\];/);
  assert.match(outer, /const hideTabBar = segments\.length > 2 && segments\[2\] !== 'index';/);
  assert.match(outer, /popToTopOnBlur:\s*true/);
  assert.match(outer, /display:\s*hideTabBar \? 'none' : 'flex'/);

  const inner = read(root, 'app/(app)/inspections/_layout.tsx');
  assert.match(inner, /withAnchor: true/);
  assert.match(inner, /export const unstable_settings = \{\n\s*initialRouteName: 'index',\n\};/);

  // Root tabs keep edges={['top']} because the tab bar owns the bottom inset; pushed detail/form
  // children hide the tab bar and therefore cover edges={['top', 'bottom']}.
  assert.match(read(root, 'app/(app)/home.tsx'), /edges=\{\['top'\]\}/);
  assert.match(read(root, 'app/(app)/inspections/index.tsx'), /edges=\{\['top'\]\}/);
  assert.match(read(root, 'app/(app)/inspections/new.tsx'), /edges=\{\['top', 'bottom'\]\}/);
  assert.match(read(root, 'app/(app)/inspections/[id]/index.tsx'), /edges=\{\['top', 'bottom'\]\}/);
});
