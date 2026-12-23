'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  AI_ICON_VARS,
  ICON_COLOR_SLOTS,
  RECOLOR_RULES,
  recolorIconSource,
  findRemainingHardcoded,
} = require('../../lib/recolor-ai-icons');

// ---------------------------------------------------------------------------
// Per-encoding mapping
// ---------------------------------------------------------------------------

test('fill attribute hex → var(--ai-icon-glyph, …) preserving prop + quotes', () => {
  assert.equal(
    recolorIconSource('React.createElement("path", { fill: "#424242" })'),
    'React.createElement("path", { fill: "var(--ai-icon-glyph, #424242)" })'
  );
});

test('stroke attribute hex → glyph', () => {
  assert.equal(
    recolorIconSource('{ stroke: "#3B3A39" }'),
    '{ stroke: "var(--ai-icon-glyph, #3B3A39)" }'
  );
});

test('danger / accent / accent-soft fills map to the right slots', () => {
  assert.match(recolorIconSource('fill: "#B10E1C"'), /var\(--ai-icon-danger, #B10E1C\)/);
  assert.match(recolorIconSource('fill: "#0F6CBD"'), /var\(--ai-icon-accent, #0F6CBD\)/);
  assert.match(recolorIconSource('fill: "#B4D6FA"'), /var\(--ai-icon-accent-soft, #B4D6FA\)/);
});

test('kebab "stop-color" attribute (double-quoted) → grad-from/to', () => {
  assert.equal(
    recolorIconSource('React.createElement("stop", { offset: "0", "stop-color": "#335CCC" })'),
    'React.createElement("stop", { offset: "0", "stop-color": "var(--ai-icon-grad-from, #335CCC)" })'
  );
  assert.match(recolorIconSource('"stop-color": "#8330E9"'), /"stop-color": "var\(--ai-icon-grad-to, #8330E9\)"/);
});

test('camel stopColor in a style object (single-quoted) preserves single quotes', () => {
  assert.equal(
    recolorIconSource("style: { stopColor: '#335CCC', stopOpacity: 1 }"),
    "style: { stopColor: 'var(--ai-icon-grad-from, #335CCC)', stopOpacity: 1 }"
  );
});

// ---------------------------------------------------------------------------
// Whitelist safety — never touch non-themable colors / lookalikes
// ---------------------------------------------------------------------------

test('leaves non-themable colors and references untouched', () => {
  for (const s of [
    'fill: "none"',
    'fill: "white"',
    'fill: "#FFFFFF"',
    'fill: "#E6E6E6"',
    'fill: "#FAFAFA"',
    'fill: "url(#gradient1)"',
    'stroke: "#FFFFFF"',
  ]) {
    assert.equal(recolorIconSource(s), s, `should not change: ${s}`);
  }
});

test('does not match non-color props that merely start like fill/stroke/stopColor', () => {
  assert.equal(recolorIconSource('strokeWidth: "1.5"'), 'strokeWidth: "1.5"');
  assert.equal(recolorIconSource('stopOpacity: 1'), 'stopOpacity: 1');
  // a hex sitting in a `color:` var fallback is not a fill/stroke → untouched
  const styled = "color: 'var(--Brand-Foreground-1-Rest, #0F6CBD)'";
  assert.equal(recolorIconSource(styled), styled);
});

test('whitespace / no-space variants still match', () => {
  assert.match(recolorIconSource('fill:"#424242"'), /fill:"var\(--ai-icon-glyph, #424242\)"/);
  assert.match(recolorIconSource('fill   :   "#424242"'), /var\(--ai-icon-glyph, #424242\)/);
});

// ---------------------------------------------------------------------------
// Idempotency
// ---------------------------------------------------------------------------

test('idempotent: recolor(recolor(x)) === recolor(x), and the first pass changes input', () => {
  const src = [
    'fill: "#424242"',
    'stroke: "#3B3A39"',
    'fill: "#B10E1C"',
    'fill: "#0F6CBD"',
    'fill: "#B4D6FA"',
    '"stop-color": "#335CCC"',
    "stopColor: '#8330E9'",
    'fill: "none"',
    'fill: "#FFFFFF"',
  ].join('\n');
  const once = recolorIconSource(src);
  assert.notEqual(once, src, 'first pass rewrites themable colors');
  assert.equal(recolorIconSource(once), once, 'second pass is a no-op');
  assert.deepEqual(findRemainingHardcoded(once), [], 'nothing left hardcoded');
});

// ---------------------------------------------------------------------------
// findRemainingHardcoded guard
// ---------------------------------------------------------------------------

test('findRemainingHardcoded reports a themable hex left raw, and [] once wrapped', () => {
  const raw = 'fill: "#424242"'; // not yet transformed
  const remaining = findRemainingHardcoded(raw);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].hex, '#424242');
  assert.equal(remaining[0].slot, '--ai-icon-glyph');
  assert.deepEqual(findRemainingHardcoded(recolorIconSource(raw)), []);
});

// ---------------------------------------------------------------------------
// Realistic fixtures
// ---------------------------------------------------------------------------

test('realistic sparkle-search icon: both gradient stops rewritten, ids/paths intact', () => {
  const src =
    'React.createElement("linearGradient", { id: "gradient2" },' +
    ' React.createElement("stop", { offset: "0.104167", "stop-color": "#335CCC" }),' +
    ' React.createElement("stop", { offset: "1", "stop-color": "#8330E9" }))),' +
    ' React.createElement("path", { d: "M14 0", fill: "url(#gradient2)" })';
  const out = recolorIconSource(src);
  assert.match(out, /"stop-color": "var\(--ai-icon-grad-from, #335CCC\)"/);
  assert.match(out, /"stop-color": "var\(--ai-icon-grad-to, #8330E9\)"/);
  assert.match(out, /id: "gradient2"/, 'gradient id untouched');
  assert.match(out, /fill: "url\(#gradient2\)"/, 'gradient reference untouched');
});

test('realistic loader icon: two-tone fills map to accent + accent-soft', () => {
  const src = '{ fill: "#B4D6FA" }, { fill: "#0F6CBD" }';
  const out = recolorIconSource(src);
  assert.match(out, /var\(--ai-icon-accent-soft, #B4D6FA\)/);
  assert.match(out, /var\(--ai-icon-accent, #0F6CBD\)/);
});

// ---------------------------------------------------------------------------
// Misc / exports
// ---------------------------------------------------------------------------

test('non-string input is returned unchanged; empty string stays empty', () => {
  assert.equal(recolorIconSource(undefined), undefined);
  assert.equal(recolorIconSource(null), null);
  assert.equal(recolorIconSource(''), '');
});

test('every ICON_COLOR_SLOTS target maps to one of the six AI_ICON_VARS', () => {
  for (const slot of Object.values(ICON_COLOR_SLOTS)) {
    assert.ok(AI_ICON_VARS.includes(slot), `${slot} is a declared var`);
  }
  assert.equal(RECOLOR_RULES.length, 3);
});
