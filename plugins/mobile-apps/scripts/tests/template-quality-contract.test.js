'use strict';

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const vm = require('node:vm');
const { createSkillDataModelFirst, createSkillWorkflow } = require('./helpers/create-skill');
const {
  hasNavigationTapGuard,
} = require('../../hooks/validate-navigation-idempotency');

const pluginRoot = path.resolve(__dirname, '../..');

function read(relativePath) {
  return fs.readFileSync(path.join(pluginRoot, relativePath), 'utf8').replace(/\r\n?/g, '\n');
}

test('inset checks allow navigator-owned edges without forcing duplicate screen padding', () => {
  const source = read('hooks/validate-screen-quality.js');
  const body = /function findSafeAreaProblems\(content\) \{[\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(body);
  const check = vm.runInNewContext(`(${body})`, { usesTailwind: () => false });
  assert.strictEqual(check('<FlatList contentInsetAdjustmentBehavior="automatic" />').length, 0);
  assert.strictEqual(check('<StatusBar style="auto" /><FlatList />').length, 0);
  assert.strictEqual(check("<SafeAreaView edges={['top']}><BottomActionBar /></SafeAreaView>").length, 0);
  assert.ok(check('<ScreenHeader title="Custom" />').some(issue => issue.rule === 'missing-safe-area-chrome'));
});

test('each screen has one header with its search, and motion obeys policy', () => {
  const builder = read('agents/screen-builder.md');
  const header = builder.slice(builder.indexOf('40. **One header per screen'), builder.indexOf('41. **Connectivity'));
  assert.match(header, /layout hides the native header, as tabs do, use `ScreenHeader`/);
  assert.match(header, /`SearchField` under it bound to the list's query/);
  assert.match(header, /layout shows a native header[^.]*draw none of your own/);
  const start = builder.indexOf('42. **List motion');
  const motion = builder.slice(start, builder.indexOf('44. **', start));
  assert.match(motion, /motion policy and OS reduced motion take precedence/);
  assert.doesNotMatch(motion, /MUST animate|Math\.min\(index/);
});

test('cancelled swipe springs do not commit delete or archive', () => {
  const source = read('shared/references/universal-patterns.md');
  const start = source.indexOf('function SwipeRow(');
  const recipe = source.slice(start, source.indexOf('  const rowStyle', start));
  assert.ok(start >= 0);
  for (const [action, distance] of [['delete', -140], ['archive', 80]]) {
    for (const finished of [false, true]) {
      const calls = [];
      const handlers = {};
      let complete;
      const gesture = {
        activeOffsetX() { return this; },
        onStart(fn) { handlers.start = fn; return this; },
        onUpdate(fn) { handlers.update = fn; return this; },
        onEnd(fn) { handlers.end = fn; return this; },
      };
      vm.runInNewContext(`${recipe}\n}\nSwipeRow({ item, onDelete, onArchive });`, {
        Gesture: { Pan: () => gesture },
        useSharedValue: value => ({ value }),
        withSpring: (value, config, callback) => { complete = callback; return value; },
        cancelAnimation: () => { if (complete) complete(false); },
        runOnJS: fn => fn,
        onDelete: id => calls.push(['delete', id]),
        onArchive: id => calls.push(['archive', id]),
        item: { id: 'item' },
      });
      handlers.start();
      handlers.update({ translationX: distance });
      handlers.end();
      assert.strictEqual(typeof complete, 'function');
      if (finished) complete(true);
      else handlers.start();
      assert.deepStrictEqual(calls, finished ? [[action, 'item']] : []);
    }
  }
});

test('font loading failure settles the sample splash lifecycle', () => {
  const source = read('shared/references/typography-and-tone.md');
  const effect = /useEffect\(\(\) => \{([\s\S]*?)\n  \}, \[fontsLoaded/.exec(source)?.[1];
  assert.ok(effect);
  for (const [fontsLoaded, fontError, expected] of [[false, null, 0], [true, null, 1], [false, new Error('font failed'), 1]]) {
    let hides = 0;
    vm.runInNewContext(effect, {
      fontsLoaded, fontError,
      SplashScreen: { hideAsync: () => { hides += 1; } },
    });
    assert.strictEqual(hides, expected);
  }
});

test('base Tamagui config inherits the generated-screen semantic contract from the host', () => {
  const config = read('template/tamagui.config.ts');
  assert.match(config, /createPowerAppsTamaguiConfig/);
  assert.match(config, /const customConfig = \{\}/);
  assert.match(config, /declare module 'tamagui'/);
  assert.doesNotMatch(config, /createTamagui|withSemanticAliases|parseColorChannels/);
});

test('shipped routes own safe-area edges and avoid forbidden icons and raw hex colors', () => {
  for (const relativePath of [
    'template/app/(app)/home.tsx',
    'template/app/login.tsx',
    'template/app/oauth-callback.tsx',
  ]) {
    const source = read(relativePath);
    assert.match(source, /SafeAreaView/);
    assert.match(source, /backgroundColor:\s*theme\.surface0\.val/);
    assert.doesNotMatch(source, /MaterialCommunityIcons/);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/);
  }
  const callback = read('template/app/oauth-callback.tsx');
  assert.match(callback, /didNavigate\.current/);
  assert.strictEqual(hasNavigationTapGuard(callback), true);
});

test('navigation ref guards must reset unless the route performs a terminal replace', () => {
  const reusableNavigation = `
    const didNavigate = useRef(false);
    if (didNavigate.current) return;
    didNavigate.current = true;
    router.navigate('/details');
  `;
  const resettableNavigation = `
    const didNavigate = useRef(false);
    if (didNavigate.current) return;
    didNavigate.current = true;
    try {
      router.navigate('/details');
    } catch {
      didNavigate.current = false;
    }
  `;

  assert.strictEqual(hasNavigationTapGuard(reusableNavigation), false);
  assert.strictEqual(hasNavigationTapGuard(resettableNavigation), true);
  assert.strictEqual(hasNavigationTapGuard(resettableNavigation.replace('catch', 'finally')), false);
  assert.strictEqual(hasNavigationTapGuard(`
    if (isNavigating) return;
    setIsNavigating(true);
    try { router.push('/details'); }
    finally { setIsNavigating(false); }
  `), false);
});

test('the navigation recipe blocks same-tick taps and resets on returning focus or failure', () => {
  const source = read('shared/references/mobile-ui-patterns.md');
  const recipe = /```tsx\n(const navigatingRef = React\.useRef\(false\);[\s\S]*?)\n```/.exec(source)?.[1];
  assert.ok(recipe);
  assert.strictEqual(hasNavigationTapGuard(recipe), true);
  let onFocus;
  let fail = false;
  const calls = [];
  const context = vm.createContext({
    React: { useRef: current => ({ current }), useCallback: fn => fn },
    useFocusEffect: fn => { onFocus = fn; },
    router: {
      push: route => {
        if (fail) throw new Error('Navigation failed');
        calls.push(route.params.id);
      },
    },
  });
  vm.runInContext(recipe.replace('id: string', 'id'), context);
  onFocus();
  context.openRecord('first');
  context.openRecord('duplicate');
  assert.deepStrictEqual(calls, ['first']);
  onFocus();
  context.openRecord('after-return');
  assert.deepStrictEqual(calls, ['first', 'after-return']);
  onFocus();
  fail = true;
  assert.throws(() => context.openRecord('failed'), /Navigation failed/);
  fail = false;
  context.openRecord('retry');
  assert.deepStrictEqual(calls, ['first', 'after-return', 'retry']);
});

test('keyboard and preview recipes preserve usable controls on supported platforms', () => {
  const builder = read('agents/screen-builder.md');
  const preview = read('agents/preview-screen-builder.md');
  const keyboard = read('shared/references/tamagui-component-recipes.md');
  const form = read('shared/samples/screen-form.tsx');
  for (const source of [builder, keyboard, form]) {
    assert.match(source, /behavior="padding"/);
    assert.doesNotMatch(source, /behavior=\{Platform\.OS === 'ios' \? 'padding' : undefined\}/);
  }
  assert.match(builder, /useHeaderHeight.*from 'expo-router\/react-navigation'/);
  assert.match(builder, /keyboardVerticalOffset=\{headerHeight\}/);
  assert.doesNotMatch(builder, /keyboardVerticalOffset=\{insets\.top \+ 44\}/);
  assert.match(keyboard, /Android `pan` plus `padding` double-adjusts/);
  for (const source of [builder, preview]) {
    assert.match(source, /`ConfirmDialog`[^.]*`Alert\.alert`, which does nothing on web/);
    assert.match(source, /`DateField`/);
    assert.match(source, /NEEDS_CONTEXT/);
  }
  // The shared field is what keeps dates editable in the browser and native on a phone.
  const components = read('shared/samples/v3/src/components/index.tsx');
  assert.match(components, /export function DateField[\s\S]*?Platform\.OS === 'web'[\s\S]*?createElement\('input'/);
  assert.doesNotMatch(builder, /without web substitutes|use it only to confirm a destructive action/);
  assert.match(read('agents/screen-planner.md'), /name `DateField` for every date or time/);
});

test('the screen skeleton reuses its data owner without duplicate insets or refresh loaders', () => {
  const builder = read('agents/screen-builder.md');
  const start = builder.indexOf('Fill `<target_file>`');
  const skeleton = builder.slice(start, builder.indexOf('### Adapt the skeleton', start));
  assert.ok(start >= 0);
  assert.match(skeleton, /useInspectionList\(\)/);
  assert.match(skeleton, /loading && items\.length === 0/);
  assert.match(skeleton, /error && items\.length === 0/);
  assert.match(skeleton, /<SafeAreaView edges=\{\['top'\]\} style=\{\{ flex: 1, backgroundColor: theme\.surface0\.val \}\}>/);
  assert.match(skeleton, /onRefresh=\{onRefresh\}/);
  assert.doesNotMatch(skeleton, /const load =|setLoading|pt=\{insets\.top\}|pb=\{insets\.bottom\}/);
  const legacy = read('shared/references/screen-builder-legacy-mode.md');
  assert.match(legacy, /Do not assume `refetchOnMount` or Query's app-focus defaults/);
  assert.match(legacy, /cancel or invalidate pending work in cleanup/);
  assert.doesNotMatch(legacy, /Do NOT pair `useQuery` with `useFocusEffect`/);
  assert.match(legacy, /`useCursorListData` and `useSourceQuery` do not/);
  assert.match(legacy, /invoke its stable `refetch`/);
  assert.match(builder, /Guard retries and focus refresh with the query's prerequisites/);
  assert.doesNotMatch(builder, /Shared data hooks already manage focus/);
});

test('quality validator accepts skeleton transient branches but rejects a successful empty branch', () => {
  const source = read('hooks/validate-screen-quality.js');
  const body = /function findEmptyStateAntiPattern\(content\) \{[\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(body);
  const check = vm.runInNewContext(`(${body})`);
  const builder = read('agents/screen-builder.md');
  const start = builder.indexOf('Fill `<target_file>`');
  const skeleton = builder.slice(start, builder.indexOf('### Adapt the skeleton', start));
  assert.ok(skeleton.includes('<FlatList'));
  assert.strictEqual(check(skeleton).length, 0);
  const emptyBranch = 'if (data.length === 0) { return <EmptyState />; }';
  assert.strictEqual(check(`${emptyBranch}\n<FlatList />`).length, 1);
  assert.strictEqual(check(skeleton.replace('<FlatList', `${emptyBranch}\n<FlatList`)).length, 1);
  assert.strictEqual(check('if (data.length === 0 && isFetching) { return <View />; } <FlatList />').length, 0);
  assert.strictEqual(check('if (isPending && data.length === 0) { return <View />; } <FlatList />').length, 0);
  assert.strictEqual(check('if (data.length === 0 && !loading) { return <View />; } <FlatList />').length, 1);
  assert.strictEqual(check('if (loading || data.length === 0) { return <View />; } <FlatList />').length, 1);
  for (const [state, component] of [['loading', 'LoadingState'], ['error', 'ErrorState']]) {
    const transient = `if (${state} && data.length === 0) return <${component} />;`;
    assert.strictEqual(check(`${transient}\n${emptyBranch}\n<FlatList />`).length, 1);
    assert.strictEqual(check(`${transient}\nreturn <View><FlatList /></View>`).length, 0);
  }
});

test('SDK 57 route recipes use supported option owners without claiming runtime type filtering', () => {
  const builder = read('agents/screen-builder.md');
  const planner = read('agents/screen-planner.md');
  for (const source of [builder, planner]) {
    assert.match(source, /headerLargeTitleEnabled: true/);
    assert.doesNotMatch(source, /headerLargeTitle: true/);
    assert.match(source, /older hosts|older name/);
  }
  const cinematic = builder.split('\n').find(line => line.startsWith('| cinematic |'));
  assert.match(cinematic, /owning navigator, never `Stack\.Screen`/);
  assert.match(cinematic, /orchestrator/);
  assert.match(builder, /not runtime filtering or validation/);
  assert.doesNotMatch(builder, /undeclared params are silently dropped at runtime/);
});

test('root runtime owns context but not route content edges', () => {
  const layout = read('template/app/_layout.tsx');
  assert.match(layout, /<SafeAreaProvider>/);
  assert.match(layout, /appConfig=\{appConfig\}/);
  assert.match(layout, /offlineProfile=\{offlineProfile\}/);
  assert.match(layout, /defaultTheme=/);
  assert.doesNotMatch(layout, /theme=\{lightTheme\}/);
  assert.doesNotMatch(layout, /darkTheme=\{darkTheme\}/);
  assert.doesNotMatch(layout, /SafeAreaView/);
});

test('native configuration follows the system light or dark appearance', () => {
  const config = read('template/app.config.js');
  assert.match(config, /createPowerAppsExpoConfig/);
  assert.doesNotMatch(config, /userInterfaceStyle:\s*'automatic'/);
});

test('Babel and Metro configuration are delegated to native-host factories', () => {
  assert.match(read('template/babel.config.js'), /createPowerAppsBabelConfig/);
  assert.match(read('template/metro.config.js'), /createPowerAppsMetroConfig/);
  assert.doesNotMatch(read('template/metro.config.js'), /power-apps-native-host\/metro-logger/);
});

test('bundled dependencies match the current host-factory template boundary', () => {
  const packageJson = JSON.parse(read('template/package.json'));
  for (const scriptName of ['dev', 'predev']) {
    assert.strictEqual(typeof packageJson.scripts?.[scriptName], 'string');
    assert.ok(packageJson.scripts[scriptName].trim(), `scripts.${scriptName} must not be empty`);
  }
  assert.strictEqual(packageJson.dependencies['expo-media-library'], undefined);
  assert.strictEqual(packageJson.dependencies['expo-modules-core'], undefined);
  assert.strictEqual(packageJson.devDependencies['@microsoft/power-apps-cli'], '0.15.3');
  // Step 12 runs `npx --no-install qrcode`, so the QR generator must come from this pin.
  assert.strictEqual(packageJson.devDependencies.qrcode, '1.5.4');
  assert.strictEqual(packageJson.overrides.metro, '0.83.8');
  assert.strictEqual(packageJson.scripts['bundle:android'], 'build-codegen-package android');
  assert.strictEqual(packageJson.scripts['bundle:ios'], 'build-codegen-package ios');
});

test('create flow keeps host theme foregrounds aligned with Tamagui brand accents', () => {
  const integration = read('skills/design-system/references/tamagui-integration.md');
  for (const skill of [createSkillWorkflow(), createSkillDataModelFirst()]) {
    assert.match(skill, /appLightTheme/);
    assert.match(skill, /appDarkTheme/);
    assert.match(skill, /accentOnAccent:\s*appLightTheme\.accentOnAccent/);
    assert.match(skill, /accentOnAccent:\s*appDarkTheme\.accentOnAccent/);
    assert.match(skill, /surface4:\s*appLightTheme\.color6/);
    assert.match(skill, /surface4:\s*appDarkTheme\.color6/);
    assert.doesNotMatch(skill, /function parseColorChannels/);
  }
  assert.match(integration, /createPowerAppsTamaguiConfig/);
  assert.match(integration, /withPowerAppsSemanticAliases/);
  assert.match(integration, /export const appLightTheme/);
  assert.match(integration, /export const appDarkTheme/);
  assert.doesNotMatch(integration, /function parseColorChannels/);
});

test('shared components preserve token literals and accessible row selection semantics', () => {
  const components = read('shared/samples/src/components/index.tsx');
  assert.match(components, /as const satisfies Record<StatusVariant/);
  assert.match(components, /aria-pressed=\{selected\}/);
  assert.match(components, /role="button"/);
  assert.match(components, /minH=\{48\}/);
  assert.match(components, /\$accentOnAccent/);
  assert.doesNotMatch(components, /Button\.Text color="\$color1"/);
  assert.doesNotMatch(components, /<Ionicons[^>]*color="\$[A-Za-z]/);
});

test('Tamagui text-control guidance uses the cross-platform string callback', () => {
  const textControlGuidance = [
    'agents/screen-builder.md',
    'shared/references/tamagui-component-recipes.md',
    'shared/references/universal-patterns.md',
    'shared/samples/screen-form.tsx',
    'shared/samples/screen-list.tsx',
  ].map(read).join('\n');

  assert.match(textControlGuidance, /onChangeText/);
  assert.doesNotMatch(textControlGuidance, /event\.target\?\.value/);
  assert.doesNotMatch(textControlGuidance, /event\.nativeEvent\?\.text/);
});

test('template path aliases are inherited from the host tsconfig', () => {
  const tsconfig = JSON.parse(read('template/tsconfig.json'));
  assert.strictEqual(tsconfig.extends, '@microsoft/power-apps-native-host/config/tsconfig');
  assert.strictEqual(tsconfig.compilerOptions, undefined);
});

test('daysFromToday returns the local calendar date, not the UTC one', () => {
  // Screens compare sample dates with the device's local "today". Run the helper in a UTC+10 zone at
  // 00:30 local time, when the UTC date is still yesterday. core.ts is TypeScript, so its plain-JS
  // body is lifted out with its two type annotations removed.
  const source = read('shared/samples/src/hooks/data/core.ts');
  const fn = /export function daysFromToday\(days: number\): string \{[\s\S]*?\n\}/.exec(source);
  assert.ok(fn, 'core.ts defines daysFromToday');
  const js = fn[0].replace(/^export /, '').replace(/: (?:number|string)\b/g, '');
  const probe = `
    const RealDate = Date;
    const now = new RealDate(2026, 10, 12, 0, 30).getTime();
    globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [now])); } };
    ${js}
    process.stdout.write(JSON.stringify([daysFromToday(0), daysFromToday(1), daysFromToday(-1)]));`;
  const run = spawnSync(process.execPath, ['-e', probe], {
    encoding: 'utf8',
    env: { ...process.env, TZ: 'Australia/Brisbane' },
  });
  assert.strictEqual(run.status, 0, run.stderr);
  assert.deepStrictEqual(JSON.parse(run.stdout), ['2026-11-12', '2026-11-13', '2026-11-11']);
});

test('the mock source recomputes a reference display value on update, not only on create', async (t) => {
  // A screen edits a record's reference (`siteId`) and then shows and searches its display value
  // (`siteName`). Computed only when the record is created, the old name kept showing after the
  // edit. This runs the shipped createMockSource itself: Node's own type stripping turns core.ts
  // into JavaScript, so the test exercises the code builders copy, not a re-typed imitation.
  const { stripTypeScriptTypes } = require('node:module');
  if (typeof stripTypeScriptTypes !== 'function') {
    t.skip('this Node version cannot strip TypeScript types; covered on the Node 22 CI jobs');
    return;
  }
  const source = read('shared/samples/src/hooks/data/core.ts')
    // The React hooks at the bottom are not exercised here, so their imports become empty stubs.
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '');
  const context = vm.createContext({ setTimeout });
  vm.runInContext(`${stripTypeScriptTypes(source)}\nthis.createMockSource = createMockSource;`, context);

  const sites = [{ id: 's1', name: 'North yard' }, { id: 's2', name: 'South dock' }];
  const sample = context.createMockSource(
    [{ id: 'i1', title: 'Crane check', siteId: 's1', siteName: 'North yard' }],
    {
      searchFields: ['title', 'siteName'],
      latencyMs: 0,
      derive: (record) => ({ ...record, siteName: sites.find((site) => site.id === record.siteId)?.name ?? '' }),
    },
  );

  const created = await sample.create({ title: 'Dock survey', siteId: 's2' });
  assert.strictEqual(created.siteName, 'South dock', 'create fills the display value');

  const updated = await sample.update('i1', { siteId: 's2' });
  assert.strictEqual(updated.siteName, 'South dock', 'update recomputes it from the new reference');
  assert.strictEqual((await sample.get('i1')).siteName, 'South dock', 'and stores the recomputed record');
  const { items } = await sample.list({ pageSize: 10, search: 'north' });
  assert.strictEqual(items.length, 0, 'search no longer finds the old name');
});
