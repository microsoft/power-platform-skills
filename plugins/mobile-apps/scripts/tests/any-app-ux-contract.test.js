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
  assert.match(media, /height:\s*imageHeight/, 'MediaCard Image must use explicit pixel height so 2-column web grids never collapse to 0px');
  assert.match(src, /accessibilityState:\s*\{\s*selected\s*\}/, 'native selectedState must expose accessibilityState.selected');
  assert.match(media, /accessibilityLabel=\{title\}/, 'MediaCard Image must pass accessibilityLabel for expo-image web alt');

  const search = src.slice(src.indexOf('export function SearchField'), src.indexOf('// ─── ScreenHeader'));
  // minH={44} rather than fixed height={44} so iOS Dynamic Type scaling never clips search text.
  assert.match(search, /minH=\{44\}/);
  assert.match(search, /trailingAction\?:\s*React\.ReactNode/);

  const screenHeader = src.slice(src.indexOf('export function ScreenHeader'), src.indexOf('// ─── ModalHeader'));
  assert.match(screenHeader, /letterSpacing=\{-0\.6\}/, 'ScreenHeader display title should use tight optical tracking');
  assert.match(screenHeader, /fontFamily="heading"/, 'ScreenHeader display title should use the heading font role');
  assert.match(screenHeader, /bordered = false/, 'ScreenHeader must be borderless at scroll y = 0 by default');
  assert.match(src, /export type ScreenHeaderVariant = 'large' \| 'compact' \| 'context' \| 'search'/);
  assert.match(screenHeader, /resolvedVariant === 'compact'/);
  assert.match(screenHeader, /resolvedVariant === 'context'/);
  assert.match(screenHeader, /resolvedVariant === 'search'/);
  assert.match(screenHeader, /isAndroid \? 'arrow-back' : 'chevron-back'/);
  assert.match(screenHeader, /<XStack items="center" gap="1" maxW="100%" minW=\{0\}>[\s\S]*?shrink=\{1\}/, 'context ScreenHeader title must bound width and shrink before caret');

  const metricPill = src.slice(src.indexOf('export function MetricPill'), src.indexOf('// ─── ScrollRow'));
  assert.match(metricPill, /\{!selected && \(/, 'MetricPill omits the redundant dot when selected');

  const infoRow = src.slice(src.indexOf('export function InfoRow'), src.indexOf('// ─── ActionRow'));
  assert.match(infoRow, /shrink=\{1\} numberOfLines=\{1\}/, 'InfoRow label stays single-line beside short values');
  assert.match(infoRow, /maxW="60%"/, 'InfoRow caps long right values so labels remain readable');

  // Generic App Store / Play Store UX craft defaults live in mobile-design-philosophy.md with user override precedence.
  const philosophy = read('shared/references/mobile-design-philosophy.md');
  assert.match(philosophy, /unless the user explicitly asks/i);
  assert.match(philosophy, /variant="compact"/);
  assert.match(philosophy, /variant="context"/);
  assert.match(philosophy, /variant="search"/);
  assert.match(philosophy, /at most one solid primary CTA/i);
  assert.match(philosophy, /numColumns=\{2\}/);
  assert.match(philosophy, /Hide the tab bar on pushed Detail\/Form screens/i);
  assert.match(philosophy, /grouped settings rows/i);

  const modalHeader = src.slice(src.indexOf('export function ModalHeader'), src.indexOf('// ─── FormField'));
  assert.match(modalHeader, /Platform\.OS === 'android'/, 'ModalHeader must adapt to Android Material 3');
  assert.match(modalHeader, /name="close"/);
  assert.match(modalHeader, /fontFamily="heading"/);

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

  // 6) useSourceMutation FIFO-serializes mutations per QueryClient and tracks created entries
  //    via TanStack's native `queryHash` (respecting custom `queryKeyHashFn` and JSON hash
  //    equivalence such as `['items', null]` vs `['items', undefined]`).
  const coreSrc = read('shared/samples/src/hooks/data/core.ts');
  assert.match(coreSrc, /optimisticUpdate\?:/);
  assert.match(coreSrc, /cancelQueries\(/);
  assert.match(coreSrc, /getQueryCache\(\)\.findAll\(/);
  assert.match(coreSrc, /query\.queryHash/);
  assert.doesNotMatch(coreSrc, /JSON\.stringify\(queryKey\)/);
  assert.match(coreSrc, /setQueryData\(/);
  assert.match(coreSrc, /removeQueries\(/);
  assert.match(coreSrc, /mutationQueues = new WeakMap/);
  assert.match(coreSrc, /function enqueueMutation\b/);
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

test('enqueueMutation strictly serializes per QueryClient so hash-equivalent, prefix, and custom-hashed keys never overwrite committed updates', async () => {
  const coreSrc = read('shared/samples/src/hooks/data/core.ts');
  const queueBlock = coreSrc.slice(
    coreSrc.indexOf('const mutationQueues = new WeakMap'),
    coreSrc.indexOf('export function useSourceMutation('),
  );
  // Strip TypeScript annotations to execute the exact queue implementation in plain Node.
  const jsSource = queueBlock
    .replace(/new WeakMap<[^\n]*>\(\)/, 'new WeakMap()')
    .replace(/function enqueueMutation<T>\([\s\S]*?\): Promise<T> \{/, 'function enqueueMutation(queryClient, task) {')
    .replace(/let release!: \(\) => void;/, 'let release;')
    .replace(/new Promise<[^\n]*>\(/, 'new Promise(');
  const { enqueueMutation, mutationQueues } = new Function(
    `${jsSource}\nreturn { enqueueMutation, mutationQueues };`,
  )();

  // Shared mock QueryClient cache supporting both TanStack's JSON default hash
  // (where ['items', null] and ['items', undefined] map to the same entry) and custom hash fns.
  const defer = () => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  const createHashCache = (hashFn = (k) => JSON.stringify(k)) => {
    const store = new Map();
    const client = {};
    return {
      client,
      get: (key) => store.get(hashFn(key)),
      set: (key, value) => store.set(hashFn(key), value),
      runOptimistic: (key, nextValue, gate, shouldSucceed, onStart) =>
        enqueueMutation(client, async () => {
          onStart?.();
          const h = hashFn(key);
          const snapshot = store.get(h);
          store.set(h, nextValue);
          await gate;
          if (!shouldSucceed) {
            store.set(h, snapshot);
            return { ok: false };
          }
          return { ok: true };
        }),
    };
  };

  // Scenario 1: hash-equivalent keys ['items', null] (first, fails) and ['items', undefined]
  // (second, succeeds) share one JSON-hashed cache entry. Even when the second mutation is
  // ready to commit immediately while the first is still pending, serialization forces the first
  // to fail and roll back BEFORE the second starts — so the first can never overwrite 2 with 0.
  const defaultCache = createHashCache();
  defaultCache.set(['items', null], 0);
  const firstGate = defer();
  const firstStarted = defer();
  let secondStarted = false;
  const pNull = defaultCache.runOptimistic(['items', null], 1, firstGate.promise, false, firstStarted.resolve);
  const pUndef = defaultCache.runOptimistic(['items', undefined], 2, Promise.resolve(), true, () => {
    secondStarted = true;
  });
  await firstStarted.promise;
  await Promise.resolve();
  assert.equal(secondStarted, false, 'second mutation must wait for first mutation to settle');
  firstGate.resolve();
  const [resNull, resUndef] = await Promise.all([pNull, pUndef]);
  assert.deepEqual(resNull, { ok: false });
  assert.deepEqual(resUndef, { ok: true });
  assert.equal(
    defaultCache.get(['items', null]),
    2,
    'failed rollback on hash-equivalent key must never overwrite a succeeding mutation',
  );

  // Scenario 2: custom queryKeyHashFn colliding ['items', 'A'] (first, fails) and
  // ['items', 'a'] (second, succeeds) preserves committed value 2.
  const customCache = createHashCache((k) => JSON.stringify(k).toLowerCase());
  customCache.set(['items', 'A'], 0);
  const customGate = defer();
  const customStarted = defer();
  const pUpper = customCache.runOptimistic(['items', 'A'], 1, customGate.promise, false, customStarted.resolve);
  const pLower = customCache.runOptimistic(['items', 'a'], 2, Promise.resolve(), true);
  await customStarted.promise;
  customGate.resolve();
  const [resUpper, resLower] = await Promise.all([pUpper, pLower]);
  assert.deepEqual(resUpper, { ok: false });
  assert.deepEqual(resLower, { ok: true });
  assert.equal(
    customCache.get(['items', 'a']),
    2,
    'custom queryKeyHashFn collision must serialize and preserve committed value 2',
  );

  // Scenario 3: overlapping identical/prefix failures offline restore original baseline 0.
  let shared = 0;
  const runShared = (nextValue, gate, shouldSucceed) =>
    enqueueMutation(defaultCache.client, async () => {
      const snapshot = shared;
      shared = nextValue;
      await gate;
      if (!shouldSucceed) {
        shared = snapshot;
        return { ok: false };
      }
      return { ok: true };
    });
  const sharedGate = defer();
  const pShared1 = runShared(1, sharedGate.promise, false);
  const pShared2 = runShared(2, Promise.resolve(), false);
  sharedGate.resolve();
  await Promise.all([pShared1, pShared2]);
  assert.equal(shared, 0, 'overlapping failures must restore original baseline 0');

  // Scenario 4: a throwing task never poisons subsequent mutations, and queue cleans up on drain.
  await assert.rejects(
    () =>
      enqueueMutation(defaultCache.client, async () => {
        throw new Error('boom');
      }),
    /boom/,
  );
  const afterError = await enqueueMutation(defaultCache.client, async () => 'recovered');
  assert.equal(afterError, 'recovered');
  assert.equal(mutationQueues.has(defaultCache.client), false, 'drained queue must clean up WeakMap entry');

  // Scenario 5: distinct QueryClient instances run concurrently without blocking each other.
  const clientA = {};
  const clientB = {};
  const gateA = defer();
  const startedA = defer();
  const order = [];
  const pA = enqueueMutation(clientA, async () => {
    startedA.resolve();
    await gateA.promise;
    order.push('A');
  });
  await startedA.promise;
  await enqueueMutation(clientB, async () => {
    order.push('B');
  });
  gateA.resolve();
  await pA;
  assert.deepEqual(order, ['B', 'A'], 'separate QueryClient instances must not block each other');
});

test('validate-screen-quality catches competing filters and translucent disabled primary CTAs', () => {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const validator = path.join(pluginRoot, 'hooks', 'validate-screen-quality.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-quality-'));
  try {
    const appDir = path.join(tmp, 'app', '(app)');
    fs.mkdirSync(appDir, { recursive: true });
    const badFile = path.join(appDir, 'bad.tsx');
    fs.writeFileSync(badFile, `
import { SafeAreaView } from 'react-native-safe-area-context';
export default function Bad() {
  const disabled = true;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.surface0.val }}>
      <MetricPill count={3} label="Open" selected={true} onPress={() => {}} />
      <SegmentedControl options={[]} selectedKey="a" onChange={() => {}} />
      <Button bg="accentBase" opacity={disabled ? 0.5 : 1} disabled={disabled}>Save</Button>
    </SafeAreaView>
  );
}
`);
    const report = spawnSync(process.execPath, [validator, '--report', badFile], { encoding: 'utf8' });
    assert.equal(report.status, 0);
    const rules = new Set(JSON.parse(report.stdout).issues.map((i) => i.rule));
    assert.ok(rules.has('competing-list-filters'), 'must catch interactive MetricPill stacked with SegmentedControl');
    assert.ok(rules.has('translucent-disabled-primary-cta'), 'must catch translucent disabled accentBase CTA');

    // Read-only summary MetricPill alongside a SegmentedControl (different purpose) must NOT be blocked.
    const okFile = path.join(appDir, 'ok.tsx');
    fs.writeFileSync(okFile, `
import { SafeAreaView } from 'react-native-safe-area-context';
export default function Ok() {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.surface0.val }}>
      <MetricPill count={3} label="Open" />
      <SegmentedControl options={[]} selectedKey="a" onChange={() => {}} />
    </SafeAreaView>
  );
}
`);
    const okReport = spawnSync(process.execPath, [validator, '--report', okFile], { encoding: 'utf8' });
    assert.equal(okReport.status, 0);
    const okRules = new Set(JSON.parse(okReport.stdout).issues.map((i) => i.rule));
    assert.equal(okRules.has('competing-list-filters'), false, 'read-only MetricPill + SegmentedControl must not be falsely blocked');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('mobile Dynamic Type components omit single-line lineHeight, apply dynamicTypeRamp & chrome caps, and scaffold caps tab labels', () => {
  const src = read('shared/samples/v3/src/components/index.tsx');
  assert.match(src, /dynamicTypeRamp="largeTitle"/, 'ScreenHeader large title must apply Apple largeTitle curve on iOS');
  assert.match(src, /dynamicTypeRamp="headline"/, 'compact/modal/sheet headers must apply headline curve');
  assert.match(src, /dynamicTypeRamp="title2"/, 'SectionHeader must apply title2 curve');
  assert.match(src, /dynamicTypeRamp="body"/, 'ConfirmDialog description must apply uncapped body curve');
  assert.match(src, /dynamicTypeRamp="caption1"/, 'StatusPill/MetricPill/SegmentedControl must apply caption1 curve');
  assert.match(src, /maxFontSizeMultiplier=\{1\.5\}/, 'compact chrome must cap extreme AX5 expansion');

  // Single-line ModalHeader title omits fixed lineHeight so OS font metrics size naturally.
  const modalHeader = src.slice(src.indexOf('export function ModalHeader'), src.indexOf('// ─── FormField'));
  assert.doesNotMatch(modalHeader, /lineHeight=/, 'single-line ModalHeader title must omit fixed lineHeight');

  // Extended FloatingActionButton uses minH instead of rigid height so enlarged text never clips.
  const fab = src.slice(src.indexOf('export function FloatingActionButton'), src.indexOf('// ─── FilterChipRow'));
  assert.match(fab, /height=\{extended \? undefined : 56\}[\s\S]*minH=\{56\}/);

  // AvatarInitials caps initials inside its fixed circular frame so AX5 never slices "RK".
  const avatar = src.slice(src.indexOf('export function AvatarInitials'), src.indexOf('// ─── Badge'));
  assert.match(avatar, /maxFontSizeMultiplier=\{1\.15\}/);

  // Scaffolded bottom tab bar caps label scaling at 1.35x while preserving tabBarLabelStyle.
  const scaffold = read('scripts/scaffold-preview-screens.js');
  assert.match(scaffold, /tabBarLabel:[\s\S]*maxFontSizeMultiplier=\{1\.35\}/);
});

test('validate-screen-quality catches fixed-height text controls, tight pixel lineHeight, and bare numeric Tamagui lineHeight without false positives', () => {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const validator = path.join(pluginRoot, 'hooks', 'validate-screen-quality.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic-type-'));
  try {
    const appDir = path.join(tmp, 'app', '(app)');
    const compDir = path.join(tmp, 'src', 'components');
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(compDir, { recursive: true });

    const badFile = path.join(appDir, 'bad.tsx');
    fs.writeFileSync(badFile, `
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Input, Text } from 'tamagui';
export default function Bad() {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.surface0.val }}>
      <Button height={40}>Submit</Button>
      <Button height="5">Token clipped</Button>
      <Button height={40} minH={40}>Still clipped</Button>
      <Button height={40} px={0}>Also clipped</Button>
      <Input h={44} placeholder="Search" />
      <Text fontSize={32} lineHeight="34px">Tight</Text>
      <Text fontSize={16} lineHeight={24}>Explodes</Text>
      <Text fontSize={16} style={{ lineHeight: 24 }}>Style explodes</Text>
    </SafeAreaView>
  );
}
`);
    const badReport = spawnSync(process.execPath, [validator, '--report', badFile], { encoding: 'utf8' });
    assert.equal(badReport.status, 0);
    const badIssues = JSON.parse(badReport.stdout).issues;
    const badRules = new Set(badIssues.map((i) => i.rule));
    assert.equal(
      badIssues.filter((i) => i.rule === 'fixed-height-text-control').length,
      5,
      'must catch numeric height, token height="5", height+minH, height+px={0} text Buttons, and fixed-h Input',
    );
    assert.ok(badRules.has('tight-pixel-line-height'), 'must catch explicit pixel lineHeight < 1.2x fontSize');
    assert.equal(
      badIssues.filter((i) => i.rule === 'bare-numeric-line-height').length,
      2,
      'must catch both JSX prop lineHeight={24} and inline style={{ lineHeight: 24 }} on Tamagui v3 text',
    );

    // Valid patterns: icon-only Buttons (prop or Ionicons child), nested JSX icon height inside growable Button, minH controls, paired >= 1.25x pixel lineHeight.
    const okFile = path.join(appDir, 'ok.tsx');
    fs.writeFileSync(okFile, `
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text as RNText } from 'react-native';
import { Button, Input, Text } from 'tamagui';
export default function Ok() {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.surface0.val }}>
      <Button width={44} height={44} px={0} aria-label="Close" icon={<Icon />} />
      <Button width={44} height={44} px={0} rounded={22} aria-label="Dismiss"><Ionicons name="close" size={20} /></Button>
      <Button minH={44} py="2.5" icon={<Logo width={20} height={20} />}>Save</Button>
      <Button minH={44} py="2.5">Submit</Button>
      <Input minH={44} placeholder="Search" />
      <Text fontSize={32} lineHeight="40px">Paired</Text>
    </SafeAreaView>
  );
}
`);
    const okReport = spawnSync(process.execPath, [validator, '--report', okFile], { encoding: 'utf8' });
    assert.equal(okReport.status, 0);
    const okRules = new Set(JSON.parse(okReport.stdout).issues.map((i) => i.rule));
    assert.equal(okRules.has('fixed-height-text-control'), false, 'icon-only Buttons, nested icon height prop, and minH controls must not be flagged');
    assert.equal(okRules.has('tight-pixel-line-height'), false, 'paired >= 1.25x pixel lineHeight must not be flagged');
    assert.equal(okRules.has('bare-numeric-line-height'), false);

    // Manifest-only v3.2.0 app (no node_modules) must classify as v3 (not v2 from `.2.` minor version) and still catch bare numeric lineHeight.
    const v32Root = path.join(tmp, 'v32-manifest-only');
    const v32AppDir = path.join(v32Root, 'app', '(app)');
    fs.mkdirSync(v32AppDir, { recursive: true });
    fs.writeFileSync(path.join(v32Root, 'package.json'), JSON.stringify({ name: 'v32-app', dependencies: { tamagui: '^3.2.0' } }));
    const v32Screen = path.join(v32AppDir, 'screen.tsx');
    fs.writeFileSync(v32Screen, `
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text } from 'tamagui';
export default function V32() {
  return <SafeAreaView style={{ flex: 1 }}><Text fontSize={16} lineHeight={24}>Boom</Text></SafeAreaView>;
}
`);
    const v32Report = spawnSync(process.execPath, [validator, '--report', v32Screen], { encoding: 'utf8' });
    assert.equal(v32Report.status, 0);
    assert.ok(
      JSON.parse(v32Report.stdout).issues.some((i) => i.rule === 'bare-numeric-line-height'),
      'manifest-only tamagui@^3.2.0 must classify as v3, not v2',
    );

    // Published starter app/login.tsx sign-in button (`height="5"`) stays exempt until template updates.
    const starterLogin = path.join(tmp, 'app', 'login.tsx');
    fs.writeFileSync(starterLogin, `
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, YStack } from 'tamagui';
import { LoginFooter } from '@microsoft/power-apps-native-host';
export default function LoginScreen() {
  const appName = powerConfig.appDisplayName || 'Power Apps Standalone';
  return (
    <SafeAreaView style={{ flex: 1 }}>
      <YStack>
        <Button size="lg" height="5" onPress={signIn}>Sign in with Microsoft</Button>
        <LoginFooter />
      </YStack>
    </SafeAreaView>
  );
}
`);
    const loginReport = spawnSync(process.execPath, [validator, '--report', starterLogin], { encoding: 'utf8' });
    assert.equal(loginReport.status, 0);
    assert.equal(
      JSON.parse(loginReport.stdout).issues.some((i) => i.rule === 'fixed-height-text-control'),
      false,
      'untouched published starter app/login.tsx sign-in button must not break published-template validation',
    );

    // Tamagui v2 app legitimately uses numeric pixel lineHeight (e.g. `fontSize={28} lineHeight={34}`) in both report and write modes.
    const v2Root = path.join(tmp, 'v2-app');
    const v2AppDir = path.join(v2Root, 'app', '(app)');
    const v2TamaguiDir = path.join(v2Root, 'node_modules', 'tamagui');
    fs.mkdirSync(v2AppDir, { recursive: true });
    fs.mkdirSync(v2TamaguiDir, { recursive: true });
    fs.writeFileSync(path.join(v2Root, 'package.json'), JSON.stringify({ name: 'v2-app', dependencies: { tamagui: '2.0.0' } }));
    fs.writeFileSync(path.join(v2TamaguiDir, 'package.json'), JSON.stringify({ name: 'tamagui', version: '2.0.0' }));
    const v2Screen = path.join(v2AppDir, 'legacy.tsx');
    const v2Content = `
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text } from 'tamagui';
export default function LegacyV2() {
  return (
    <SafeAreaView style={{ flex: 1 }}>
      <Text fontSize={28} lineHeight={34}>Legacy v2 heading</Text>
    </SafeAreaView>
  );
}
`;
    fs.writeFileSync(v2Screen, v2Content);
    const v2Report = spawnSync(process.execPath, [validator, '--report', v2Screen], { encoding: 'utf8' });
    assert.equal(v2Report.status, 0);
    const v2Rules = new Set(JSON.parse(v2Report.stdout).issues.map((i) => i.rule));
    assert.equal(v2Rules.has('bare-numeric-line-height'), false, 'Tamagui v2 app must allow numeric pixel lineHeight in --report mode');

    const v2Hook = spawnSync(process.execPath, [validator], {
      input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: v2Screen, content: v2Content } }),
      encoding: 'utf8',
    });
    assert.equal(v2Hook.status, 0, 'Tamagui v2 app must allow numeric pixel lineHeight in write-validation mode');

    // Raw react-native Text without Tamagui imports allows numeric pixel lineHeight.
    const rawRnFile = path.join(appDir, 'raw-rn.tsx');
    fs.writeFileSync(rawRnFile, `
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text } from 'react-native';
export default function RawRn() {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#ffffff' }}>
      <Text lineHeight={22}>Native RN text</Text>
    </SafeAreaView>
  );
}
`);
    const rawReport = spawnSync(process.execPath, [validator, '--report', rawRnFile], { encoding: 'utf8' });
    assert.equal(rawReport.status, 0);
    const rawRules = new Set(JSON.parse(rawReport.stdout).issues.map((i) => i.rule));
    assert.equal(rawRules.has('bare-numeric-line-height'), false, 'raw RN Text must not trigger Tamagui bare-numeric-line-height');

    // Copy bundled v3 components into a watched src/components/ path so isWatchedFile() actually scans it.
    const copiedV3 = path.join(compDir, 'index.tsx');
    fs.copyFileSync(path.join(pluginRoot, 'shared', 'samples', 'v3', 'src', 'components', 'index.tsx'), copiedV3);
    const v3Report = spawnSync(process.execPath, [validator, '--report', copiedV3], { encoding: 'utf8' });
    assert.equal(v3Report.status, 0);
    const v3Rules = new Set(JSON.parse(v3Report.stdout).issues.map((i) => i.rule));
    assert.equal(v3Rules.has('fixed-height-text-control'), false, 'bundled v3 components must pass fixed-height-text-control');
    assert.equal(v3Rules.has('tight-pixel-line-height'), false, 'bundled v3 components must pass tight-pixel-line-height');
    assert.equal(v3Rules.has('bare-numeric-line-height'), false, 'bundled v3 components must pass bare-numeric-line-height');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('formatDueDate formats relative dates within 7 days and concise day-month beyond', () => {
  const src = read('shared/samples/src/utils/formatters.ts');
  const dueBlock = src.slice(src.indexOf('export function formatDueDate('), src.indexOf('export function formatRelative('));
  const formatDueDate = new Function(
    'iso', 'referenceDate',
    `${dueBlock.replace(/export function formatDueDate\([\s\S]*?\): string \{/, 'function formatDueDate(iso, referenceDate = new Date()) {').replace(/const startOfDay = \(d: Date\) =>/, 'const startOfDay = (d) =>')}
     return formatDueDate(iso, referenceDate);`,
  );
  const ref = new Date('2026-12-30T12:00:00');
  assert.equal(formatDueDate('2026-12-30', ref), 'Today');
  assert.equal(formatDueDate('2026-12-31', ref), 'Tomorrow');
  assert.equal(formatDueDate('2026-12-29', ref), 'Yesterday');
  assert.equal(formatDueDate('2026-12-28', ref), '2 days overdue');
  assert.equal(formatDueDate('2027-01-02', ref), 'In 3 days');
  assert.equal(formatDueDate(null, ref), '—');
  assert.match(formatDueDate('2026-06-29', ref), /29|Jun/);
});
