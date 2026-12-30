'use strict';

// The generated UX has to suit any app a maker describes. These cases cover the defaults every app
// receives, because one demo app's content or an unreadable color there reaches all of them.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const pluginRoot = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(pluginRoot, file), 'utf8').replace(/\r\n?/g, '\n');
const VIBE = 'skills/design-system/references/vibe';
const TOKEN_KEYS = ['bg', 'surface', 'primary', 'accent', 'text', 'textMuted', 'border',
  'statusSuccess', 'statusWarning', 'statusDanger', 'statusInfo'];

/** Rows of the zero-click routing table: `| who and what for | [\`saas\`](./direction-saas.md) |`. */
function defaultDirections() {
  const doc = read(`${VIBE}/design-directions.md`);
  const start = doc.indexOf('## Choosing a default');
  assert.ok(start >= 0, 'design-directions.md must say how a default is chosen');
  const section = doc.slice(start, doc.indexOf('\n## ', start + 3));
  return [...section.matchAll(/^\| (.+?) \| \[`([a-z-]+)`\]\(\.\/direction-\2\.md\) \|$/gm)]
    .map(([, audience, name]) => ({ audience, name }));
}

/** `| \`bg\` | \`#ffffff\` | \`#101318\` |` rows of a direction's Tokens table, as { light, dark }. */
function palettes(name) {
  const doc = read(`${VIBE}/direction-${name}.md`);
  const table = doc.slice(doc.indexOf('## Tokens'));
  const light = {};
  const dark = {};
  for (const [, key, l, d] of table.matchAll(/^\|\s*`(\w+)`\s*\|\s*`(#[0-9a-fA-F]{6})`\s*\|\s*`(#[0-9a-fA-F]{6})`\s*\|/gm)) {
    light[key] = l;
    dark[key] = d;
  }
  return { light, dark };
}

// WCAG 2.x relative luminance and contrast: https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('every default look has a complete light and dark palette people can read', () => {
  const rows = defaultDirections();
  assert.ok(rows.length >= 3, 'the routing table should offer several looks');
  for (const { name } of rows) {
    for (const [mode, colors] of Object.entries(palettes(name))) {
      assert.deepEqual(TOKEN_KEYS.filter((key) => !colors[key]), [], `${name} ${mode} is missing tokens`);
      const foregrounds = ['text', 'textMuted', 'primary', 'statusSuccess', 'statusWarning', 'statusDanger', 'statusInfo'];
      for (const key of foregrounds) {
        for (const background of ['bg', 'surface']) {
          const ratio = contrast(colors[key], colors[background]);
          assert.ok(ratio >= 4.5, `${name} ${mode}: ${key} on ${background} is ${ratio.toFixed(2)}:1, below 4.5:1`);
        }
      }
    }
  }
});

test('an app that matches no special case gets the general business look, not a trade-specific one', () => {
  const rows = defaultDirections();
  const catchAll = rows.filter(({ audience }) => /fits no other row/.test(audience));
  assert.deepEqual(catchAll.map(({ name }) => name), ['saas']);
  assert.equal(rows.at(-1), catchAll[0], 'the catch-all has to be last, because the first match wins');
});

test('instructions that shape every app carry no single business in them', () => {
  const shared = [
    'agents/preview-screen-builder.md',
    'agents/screen-builder.md',
    'agents/screen-planner.md',
    'shared/references/mobile-design-philosophy.md',
    'shared/references/screen-templates.md',
    'skills/create-mobile-app/references/screen-graph.md',
    `${VIBE}/direction-polished-inspection.md`,
    `${VIBE}/direction-showcase.md`,
  ];
  for (const file of shared) {
    const hit = /\b(gyms?|treadmill|duty[- ]free|boutique)\b|\bQR-[A-Z]{2}-\d+|All (Gyms|Sites) \(\d+\)/i.exec(read(file));
    assert.equal(hit, null, `${file} still carries demo content: ${hit && hit[0]}`);
  }
});

test('no instruction fixes the native tab bar height, which would drop the safe-area space below its labels', () => {
  for (const file of ['agents/preview-screen-builder.md', 'agents/screen-builder.md',
    'shared/references/mobile-ui-patterns.md', 'shared/references/mobile-design-philosophy.md',
    'shared/references/screen-templates.md', `${VIBE}/direction-polished-inspection.md`, `${VIBE}/direction-showcase.md`]) {
    assert.doesNotMatch(read(file), /tabBarStyle[^\n]*\bheight:\s*\d/, file);
  }
});

test('shared v3 components keep AA contrast, 44pt touch targets, and aligned carousel footers', () => {
  const src = read('shared/samples/v3/src/components/index.tsx');
  const avatar = src.slice(src.indexOf('export function AvatarInitials'), src.indexOf('// ─── InfoRow'));
  // Initials are small text, and an accent on its own tint falls below AA in some looks.
  assert.match(avatar, /bg="accentSoft"[\s\S]*?color="text0"/);

  const stat = src.slice(src.indexOf('export function StatTile'), src.indexOf('// ─── MetricPill'));
  assert.match(stat, /bg="surface1"[\s\S]*?borderColor="surface3"/);

  const progress = src.slice(src.indexOf('export function ProgressBar'), src.indexOf('// ─── MediaCard'));
  assert.match(progress, /height=\{8\}[\s\S]*?height=\{8\}/, 'ProgressBar fill must use an explicit pixel height so web never collapses it');

  const hero = src.slice(src.indexOf('export function Hero'), src.indexOf('// ─── SectionHeader'));
  assert.match(hero, /eyebrow\?:\s*string[\s\S]*?iconName\?:\s*IoniconName[\s\S]*?children\?:/);
  assert.match(hero, /minH=\{44\}/);

  const media = src.slice(src.indexOf('export function MediaCard'), src.indexOf('// ─── Hero'));
  assert.match(media, /justify="space-between"/);
  assert.match(media, /accessibilityLabel=\{title\}/, 'MediaCard Image must pass accessibilityLabel for expo-image web alt');

  const search = src.slice(src.indexOf('export function SearchField'), src.indexOf('// ─── ScreenHeader'));
  // minH={44} rather than fixed height={44} so iOS Dynamic Type scaling never clips search text.
  assert.match(search, /minH=\{44\}/);

  const screenHeader = src.slice(src.indexOf('export function ScreenHeader'), src.indexOf('// ─── ModalHeader'));
  assert.match(screenHeader, /letterSpacing=\{-0\.6\}/, 'ScreenHeader display title should use tight optical tracking');

  const modalHeader = src.slice(src.indexOf('export function ModalHeader'), src.indexOf('// ─── FormField'));
  assert.match(modalHeader, /Platform\.OS === 'android'/, 'ModalHeader must adapt to Android Material 3');
  assert.match(modalHeader, /name="close"/);

  const chips = src.slice(src.indexOf('export function FilterChipRow'), src.indexOf('// ─── SearchField'));
  assert.match(chips, /minH=\{44\}/);

  // LoadingState uses Reanimated UI-thread shimmer with reduced-motion handling plus all three variants including form.
  assert.match(src, /from 'react-native-reanimated'/);
  assert.match(src, /from 'expo-haptics'/, 'v3 component kit should wire guarded expo-haptics feedback');
  const loading = src.slice(src.indexOf('function useShimmerStyle'), src.indexOf('// ─── ErrorState'));
  assert.match(loading, /useReducedMotion\(\)/);
  assert.match(loading, /withRepeat\(/);
  assert.match(loading, /cancelAnimation\(/);
  assert.match(loading, /variant === 'form'/);

  // ErrorState retry uses the branded accent button rather than an unstyled default button.
  const err = src.slice(src.indexOf('export function ErrorState'), src.indexOf('// ─── EmptyState'));
  assert.match(err, /bg="accentBase"[\s\S]*?<Button\.Text color="accentOnAccent"/);

  // Modern mobile primitives and pure-RN data-viz components are exported from the shared v3 kit.
  for (const name of [
    'AvatarGroup',
    'BottomSheet',
    'SelectSheet',
    'SegmentedControl',
    'SwitchRow',
    'ToastBanner',
    'KeyboardDoneBar',
    'Stepper',
    'OfflineBanner',
    'TimelineItem',
    'ListFooter',
    'StickySectionHeader',
    'PhotoViewer',
    'StepIndicator',
    'SelectionBar',
    'Sparkline',
    'BarStrip',
    'ProgressRing',
  ]) {
    assert.match(src, new RegExp(`export function ${name}\\b`), `missing v3 component export: ${name}`);
  }

  // Native mobile UX P0 invariants:
  // 1) BottomSheet computes dynamic hiddenOffset from window height, dismisses keyboard on drag,
  //    and provides BottomSheetContext so nested SelectSheet renders inline instead of stacking RN Modals.
  const sheet = src.slice(src.indexOf('export function BottomSheet'), src.indexOf('// ─── SelectSheet'));
  assert.match(sheet, /<KeyboardAvoidingView/);
  assert.match(sheet, /Gesture\.Pan\(\)/);
  assert.match(sheet, /GestureHandlerRootView/);
  assert.match(sheet, /Platform\.OS === 'web'/);
  assert.match(sheet, /if \(finished\) runOnJS\(finishClose\)\(\)/);
  assert.match(sheet, /handleRequestClose/);
  assert.match(sheet, /requestDragDismiss/);
  assert.match(sheet, /<Modal visible=\{mounted\}/);
  assert.match(sheet, /\.onFinalize\(/);
  assert.match(sheet, /useWindowDimensions\(\)/);
  assert.match(sheet, /keyboardDismissMode="on-drag"/);
  assert.match(sheet, /BottomSheetContext\.Provider/);
  assert.match(sheet, /BottomSheetPhotoOverlayContext\.Provider/);

  const selectSheet = src.slice(src.indexOf('export function SelectSheet'), src.indexOf('// ─── SegmentedControl'));
  assert.match(selectSheet, /useContext\(BottomSheetContext\)/);
  assert.match(selectSheet, /nestedScrollEnabled/);

  // 2) ToastBanner floats in a Portal above bottom tab chrome (zero layout shift) with Reanimated enter/exit.
  const toast = src.slice(src.indexOf('export function ToastBanner'), src.indexOf('// ─── KeyboardDoneBar'));
  assert.match(toast, /\[visible,\s*message,\s*tone,\s*onDismiss,\s*durationMs\]/);
  assert.match(toast, /withSpring\(/);
  assert.match(toast, /<Portal\b/);
  assert.match(toast, /floating\s*=\s*true/);
  assert.match(toast, /else if \(renderedRef\.current\)/);

  // 3) KeyboardDoneBar provides an iOS InputAccessoryView Done toolbar for numeric pads.
  const doneBar = src.slice(src.indexOf('export function KeyboardDoneBar'), src.indexOf('// ─── Stepper'));
  assert.match(doneBar, /Platform\.OS !== 'ios'/);
  assert.match(doneBar, /<InputAccessoryView\b/);
  assert.match(doneBar, /Keyboard\.dismiss\(\)/);

  // 4) Android native touch/contrast polish: android_ripple on ActionRow/RowPick, dark-safe SwitchRow thumb,
  //    defensive DateField Android cancel/dismiss + iOS Done/clearable, Android elevation in shadows.
  const actionRow = src.slice(src.indexOf('export function ActionRow'), src.indexOf('// ─── LoadingState'));
  assert.match(actionRow, /android_ripple=/);
  const rowPick = src.slice(src.indexOf('export function RowPick'), src.indexOf('// ─── DateField'));
  assert.match(rowPick, /android_ripple=/);
  const switchRow = src.slice(src.indexOf('export function SwitchRow'), src.indexOf('// ─── ToastBanner'));
  assert.match(switchRow, /Platform\.OS === 'android'[\s\S]*?accentOnAccent/);
  const dateField = src.slice(src.indexOf('export function DateField'), src.indexOf('// ─── SwipeableRow'));
  assert.match(dateField, /if \(!date\) return;/);
  assert.match(dateField, /onDismiss:/);
  assert.match(dateField, /clearable\s*=\s*false/);

  const segmented = src.slice(src.indexOf('export function SegmentedControl'), src.indexOf('// ─── SwitchRow'));
  assert.match(segmented, /role="group"/);
  assert.doesNotMatch(segmented, /role="tablist"/);
  assert.match(segmented, /withSpring\(/);

  const ring = src.slice(src.indexOf('export function ProgressRing'));
  assert.match(ring, /useReducedMotion\(\)/);
  assert.match(ring, /withTiming\(/);
  assert.match(ring, /Platform\.OS === 'web'/);

  const helperBlock = src.slice(src.indexOf('function decimalPlaces('), src.indexOf('export function Stepper('));
  const normalizeStepValue = new Function(
    'candidate', 'step', 'origin = 0',
    `${helperBlock
      .replace(/export function normalizeStepValue\([^)]*\): number \{/, 'function normalizeStepValue(candidate, step, origin = 0) {')
      .replace(/function decimalPlaces\(num: number\): number \{/, 'function decimalPlaces(num) {')}
     return normalizeStepValue(candidate, step, origin);`,
  );
  assert.equal(normalizeStepValue(0.2 + 0.1, 0.1, 0.2), 0.3, '0.2 + 0.1 must reach max=0.3 cleanly');
  assert.equal(normalizeStepValue(normalizeStepValue(0.3 - 0.1, 0.1, 0.3) - 0.1, 0.1, 0.2), 0.1);
  assert.equal(normalizeStepValue(0.1 - 0.1, 0.1, 0.1), 0);
  assert.equal(normalizeStepValue(0.02 + 0.01, 1e-2, 0.02), 0.03);
  assert.equal(normalizeStepValue(0.5 + 1, 1, 0.5), 1.5, 'fractional origin with integer step stays exact');
  assert.equal(normalizeStepValue(0.05 + 0.1, 0.1, 0.05), 0.15, 'fractional origin finer than step stays exact');
});

test('native mobile UX P0 fixes: pluralize English rules, Android shadows, tabBarInactiveTintColor, connectivity & SWR/optimistic hooks', () => {
  // 1) English pluralization handles sibilants (-s/-x/-z/-ch/-sh -> +es) and consonant-y (-> -ies).
  const textSrc = read('shared/samples/src/utils/text.ts');
  const pluralizeBlock = textSrc.slice(textSrc.indexOf('export function pluralize('), textSrc.indexOf('export function choiceLabel('));
  const pluralize = new Function(
    'count', 'singular', 'plural',
    `${pluralizeBlock.replace(/export function pluralize\([^)]*\): string \{/, 'function pluralize(count, singular, plural) {')}
     return pluralize(count, singular, plural);`,
  );
  assert.equal(pluralize(1, 'dish'), '1 dish');
  assert.equal(pluralize(2, 'dish'), '2 dishes');
  assert.equal(pluralize(3, 'box'), '3 boxes');
  assert.equal(pluralize(4, 'match'), '4 matches');
  assert.equal(pluralize(2, 'category'), '2 categories');
  assert.equal(pluralize(2, 'day'), '2 days');
  assert.equal(pluralize(2, 'entry', 'custom entries'), '2 custom entries');

  // 2) Cross-platform shadows include native Android elevation.
  const tokensSrc = read('shared/samples/src/tokens/index.ts');
  assert.match(tokensSrc, /sm:\s*\{[^}]*elevation:\s*1/);
  assert.match(tokensSrc, /md:\s*\{[^}]*elevation:\s*3/);
  assert.match(tokensSrc, /lg:\s*\{[^}]*elevation:\s*6/);

  // 3) Tab bar inactive tint uses text1 (not fainter text2) to satisfy AA contrast in accessibility-checklist.
  const scaffoldSrc = read('scripts/scaffold-preview-screens.js');
  const tabsDoc = read('skills/create-mobile-app/references/tabs-and-drawer.md');
  assert.match(scaffoldSrc, /tabBarInactiveTintColor:\s*theme\.text1/);
  assert.doesNotMatch(scaffoldSrc, /tabBarInactiveTintColor:\s*theme\.text2/);
  assert.match(tabsDoc, /tabBarInactiveTintColor:\s*theme\.text1/);
  assert.doesNotMatch(tabsDoc, /tabBarInactiveTintColor:\s*theme\.text2/);

  // 4) useConnectivityStatus exists, is exported from hooks/index.ts, and is copied by prepare-mobile-template.js.
  const connSrc = read('shared/samples/src/hooks/useConnectivityStatus.ts');
  assert.match(connSrc, /@react-native-community\/netinfo/);
  assert.match(connSrc, /useNetInfo\(\)/);
  assert.match(connSrc, /export function useConnectivityStatus\b/);
  assert.match(read('shared/samples/src/hooks/index.ts'), /useConnectivityStatus/);
  assert.match(read('scripts/prepare-mobile-template.js'), /useConnectivityStatus\.ts/);

  // 5) useListData avoids skeleton flash on back-navigation (stale-while-revalidate via hasLoadedRef).
  const listDataSrc = read('shared/samples/src/hooks/useListData.ts');
  assert.match(listDataSrc, /hasLoadedRef/);
  assert.match(listDataSrc, /if \(!isRefresh && !hasLoadedRef\.current\) setLoading\(true\)/);

  // 6) useSourceMutation serializes overlapping optimistic mutations per (QueryClient, queryKey)
  //    so two overlapping failures restore the original committed baseline (0 -> 1 fail, 0 -> 2 fail -> 0).
  const coreSrc = read('shared/samples/src/hooks/data/core.ts');
  assert.match(coreSrc, /optimisticUpdate\?:/);
  assert.match(coreSrc, /cancelQueries\(/);
  assert.match(coreSrc, /getQueriesData\(/);
  assert.match(coreSrc, /setQueryData\(/);
  assert.match(coreSrc, /removeQueries\(/);
  assert.match(coreSrc, /optimisticQueues = new WeakMap/);
  assert.match(coreSrc, /function enqueueOptimistic\b/);
  assert.match(coreSrc, /refetchType:\s*'all'/);

  // 7) Must-have native mobile UX primitives, hooks, and device action helpers are wired end-to-end.
  const componentsSrc = read('shared/samples/v3/src/components/index.tsx');
  const photoViewer = componentsSrc.slice(componentsSrc.indexOf('// ─── PhotoViewer'), componentsSrc.indexOf('// ─── StepIndicator'));
  assert.match(photoViewer, /Gesture\.Pinch\(\)/);
  assert.match(photoViewer, /Gesture\.Pan\(\)/);
  assert.match(photoViewer, /\.maxPointers\(1\)/);
  assert.match(photoViewer, /isPinching/);
  assert.match(photoViewer, /onCloseRef/);
  assert.match(photoViewer, /containedWidth/);
  assert.match(photoViewer, /loadedUriRef/);
  // Interaction reset effect must not depend on windowWidth/defaultStageH (rotation must preserve naturalSizeRef).
  const photoResetEffect = photoViewer.slice(photoViewer.indexOf('// Reset interaction state only when'), photoViewer.indexOf('// Keep Android hardware back handling'));
  assert.doesNotMatch(photoResetEffect, /naturalSizeRef\.current\s*=\s*null/);
  assert.doesNotMatch(photoResetEffect, /\bwindowWidth\b|\bdefaultStageH\b/);
  assert.match(photoViewer, /ownerToken/);
  assert.match(photoViewer, /numberOfTaps\(2\)/);
  assert.match(photoViewer, /\.onFinalize\(/);
  assert.match(photoViewer, /<Portal open zIndex=\{100001\}>/);
  assert.match(photoViewer, /BottomSheetPhotoOverlayContext/);
  assert.match(photoViewer, /hardwareBackPress/);

  const selectionBar = componentsSrc.slice(componentsSrc.indexOf('export function SelectionBar'), componentsSrc.indexOf('// ─── Data Visualization'));
  assert.match(selectionBar, /<Portal zIndex=\{99000\}>/);
  assert.match(selectionBar, /displayCountRef/);

  const deviceActionsSrc = read('shared/samples/src/utils/deviceActions.ts');
  for (const fn of ['openPhone', 'openEmail', 'openMaps', 'copyToClipboard', 'shareContent']) {
    assert.match(deviceActionsSrc, new RegExp(`export async function ${fn}\\b`));
  }
  // RFC 6068: `@` stays literal and query spaces use `%20` (not `URLSearchParams` `+`).
  assert.match(deviceActionsSrc, /mailto:\$\{encodeURIComponent\(parts\[0\]\)\}@\$\{encodeURIComponent\(parts\[1\]\)\}/);
  assert.doesNotMatch(deviceActionsSrc, /new URLSearchParams\(/);
  assert.match(deviceActionsSrc, /if \(!copied\) return false;/);
  assert.match(deviceActionsSrc, /Platform\.OS === 'android'[\s\S]*?message: payload/);
  assert.match(read('shared/samples/src/utils/index.ts'), /deviceActions/);

  const formDraftSrc = read('shared/samples/src/hooks/useFormDraft.ts');
  assert.match(formDraftSrc, /@react-native-async-storage\/async-storage/);
  assert.match(formDraftSrc, /pendingPayloadRef/);
  assert.match(formDraftSrc, /AppState\.addEventListener/);
  assert.match(formDraftSrc, /clearDraft/);
  assert.match(formDraftSrc, /if \(active\) setLoading\(false\)/);

  const selectionSrc = read('shared/samples/src/hooks/useSelection.ts');
  assert.match(selectionSrc, /export function useSelection\b/);
  assert.match(selectionSrc, /selectAll/);

  const hooksIndex = read('shared/samples/src/hooks/index.ts');
  assert.match(hooksIndex, /useFormDraft/);
  assert.match(hooksIndex, /useSelection/);

  const prepareSrc = read('scripts/prepare-mobile-template.js');
  assert.match(prepareSrc, /useFormDraft\.ts/);
  assert.match(prepareSrc, /useSelection\.ts/);
  assert.match(prepareSrc, /deviceActions\.ts/);
});

test('enqueueOptimistic serializes overlapping identical and prefix-matched scopes so cache always restores the committed baseline', async () => {
  const coreSrc = read('shared/samples/src/hooks/data/core.ts');
  const queueBlock = coreSrc.slice(
    coreSrc.indexOf('interface PendingOptimisticEntry'),
    coreSrc.indexOf('export function useSourceMutation('),
  );
  // Strip TypeScript annotations to execute the exact queue implementation in plain Node.
  const jsSource = queueBlock
    .replace(/interface PendingOptimisticEntry \{[\s\S]*?\}\n+/, '')
    .replace(/new WeakMap<[^\n]*>\(\)/, 'new WeakMap()')
    .replace(/function isPlainObject\(value: unknown\): value is Record<string, unknown> \{/, 'function isPlainObject(value) {')
    .replace(/function queryKeysCanOverlap\(a: unknown, b: unknown\): boolean \{/, 'function queryKeysCanOverlap(a, b) {')
    .replace(/function enqueueOptimistic<T>\([\s\S]*?\): Promise<T> \{/, 'function enqueueOptimistic(queryClient, queryKey, task) {')
    .replace(/let release!: \(\) => void;/, 'let release;')
    .replace(/new Promise<[^\n]*>\(/, 'new Promise(')
    .replace(/const entry: PendingOptimisticEntry =/, 'const entry =');
  const { enqueueOptimistic, queryKeysCanOverlap } = new Function(
    `${jsSource}\nreturn { enqueueOptimistic, queryKeysCanOverlap };`,
  )();

  assert.equal(queryKeysCanOverlap(['items'], ['items', 'item', '1']), true);
  assert.equal(queryKeysCanOverlap(['items', 'item', '1'], ['items']), true);
  assert.equal(queryKeysCanOverlap(['items', 'item', '1'], ['items', 'item', '2']), false);
  assert.equal(queryKeysCanOverlap(['items', { status: 'open' }], ['items', { page: 1 }]), true);
  assert.equal(queryKeysCanOverlap(['items', { status: 'open' }], ['items', { status: 'closed' }]), false);

  const client = {};
  let cache = 0;
  const runOptimistic = (key, nextValue, shouldSucceed) =>
    enqueueOptimistic(client, key, async () => {
      const snapshot = cache;
      cache = nextValue;
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (!shouldSucceed) {
        cache = snapshot;
        return { ok: false };
      }
      return { ok: true };
    });

  // Scenario 1: overlapping identical keys A (0 -> 1, fail) and B (0 -> 2, fail) restore 0.
  const [resA, resB] = await Promise.all([
    runOptimistic(['items'], 1, false),
    runOptimistic(['items'], 2, false),
  ]);
  assert.deepEqual(resA, { ok: false });
  assert.deepEqual(resB, { ok: false });
  assert.equal(cache, 0, 'overlapping optimistic failures must restore original baseline 0');

  // Scenario 2: overlapping broad key ['items'] and nested item key ['items', 'item', '1'] both fail
  // offline (no refetch) — nested rollback must restore original 0, never the broad run's failed 1.
  const [resBroad, resItem] = await Promise.all([
    runOptimistic(['items'], 1, false),
    runOptimistic(['items', 'item', '1'], 2, false),
  ]);
  assert.deepEqual(resBroad, { ok: false });
  assert.deepEqual(resItem, { ok: false });
  assert.equal(cache, 0, 'broad-key + item-key overlapping failures must restore original baseline 0');

  // Scenario 3: A (0 -> 1, succeed) followed by nested B (1 -> 2, fail) must restore A's committed 1.
  const [resC, resD] = await Promise.all([
    runOptimistic(['items'], 1, true),
    runOptimistic(['items', 'item', '1'], 2, false),
  ]);
  assert.deepEqual(resC, { ok: true });
  assert.deepEqual(resD, { ok: false });
  assert.equal(cache, 1, 'failure after a committed broad-key write must restore committed value 1');
});
