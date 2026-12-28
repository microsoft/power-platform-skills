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
  assert.match(search, /height=\{44\}/);

  const chips = src.slice(src.indexOf('export function FilterChipRow'), src.indexOf('// ─── SearchField'));
  assert.match(chips, /minH=\{44\}/);

  // LoadingState uses Reanimated UI-thread shimmer with reduced-motion handling plus all three variants including form.
  assert.match(src, /from 'react-native-reanimated'/);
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
    'Stepper',
    'OfflineBanner',
    'TimelineItem',
    'Sparkline',
    'BarStrip',
    'ProgressRing',
  ]) {
    assert.match(src, new RegExp(`export function ${name}\\b`), `missing v3 component export: ${name}`);
  }

  // Reanimated native motion & accessibility regression checks:
  // BottomSheet avoids keyboard, uses Gesture.Pan() + GestureHandlerRootView on native with web guard,
  // and checks `finished` before dismissing; SegmentedControl uses role="group" + sliding spring pill;
  // ToastBanner restarts timer on message changes; ProgressRing animates on native and renders static on web.
  const sheet = src.slice(src.indexOf('export function BottomSheet'), src.indexOf('// ─── SelectSheet'));
  assert.match(sheet, /<KeyboardAvoidingView/);
  assert.match(sheet, /Gesture\.Pan\(\)/);
  assert.match(sheet, /GestureHandlerRootView/);
  assert.match(sheet, /Platform\.OS === 'web'/);
  assert.match(sheet, /if \(finished\) runOnJS\(finishClose\)\(\)/);
  assert.match(sheet, /\.onFinalize\(/);

  const segmented = src.slice(src.indexOf('export function SegmentedControl'), src.indexOf('// ─── SwitchRow'));
  assert.match(segmented, /role="group"/);
  assert.doesNotMatch(segmented, /role="tablist"/);
  assert.match(segmented, /withSpring\(/);

  const toast = src.slice(src.indexOf('export function ToastBanner'), src.indexOf('// ─── Stepper'));
  assert.match(toast, /\[visible,\s*message,\s*tone,\s*onDismiss,\s*durationMs\]/);
  assert.match(toast, /withSpring\(/);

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
