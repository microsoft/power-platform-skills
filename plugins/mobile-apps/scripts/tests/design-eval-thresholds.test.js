'use strict';

// Every measured design-eval check: silent on a clean screen, and found when exactly its defect is seeded.

const assert = require('node:assert/strict');
const test = require('node:test');

const { runChecks, THRESHOLDS } = require('../lib/design-grade/checks');
const { loadCatalog } = require('../lib/design-grade/catalog');
const { block, control, evidence, seeded, VW, VH } = require('./helpers/design-eval-synthetic');

const ids = (e) => [...new Set(runChecks(e).issues.map((i) => i.id))].sort();
const axe = (id, nodes, extra = {}) => ({ id, impact: 'serious', tags: ['wcag2aa', 'wcag143'], help: id, helpUrl: '', nodeCount: nodes.length, nodes, ...extra });
const validator = (rule) => (s, e) => { e.source.validator.issues.push({ file: s.file, line: 12, rule, match: 'x', fix: '' }); };

const SEEDS = {
  'SCR-01': (s) => { s.themes.light.document.visibleText = 'Render Error\nUndefined is not a function'; },
  'SCR-02': (s) => { s.themes.light.textBlocks = [block('Hi')]; s.themes.light.controls = []; },
  'SCR-03': (s, e) => { e.app.missing.push({ name: 'Visit', route: '/(app)/visit', file: 'app/(app)/visit.tsx', pattern: '/visit' }); },
  'SCR-04': (s) => { s.themes.light.headings = []; s.themes.light.firstHeading = null; s.themes.light.textBlocks[0] = block('Today’s inspections', { top: 400 }); },
  'TYP-01': (s) => { s.themes.light.textBlocks[0] = block('Today’s inspections', { fontSize: 18, top: 40, isHeading: true }); },
  'NAV-01': (s, e) => { e.app.navigation.depth = { '/inspections': 1 }; },
  'NAV-02': (s, e) => { e.app.navigation.depth['/home'] = 4; },
  'NAV-03': (s, e) => { e.app.navigation.tabRoots = ['/inspections']; s.themes.light.tabBar = null; },
  'NAV-04': (s) => { s.themes.light.tabBar.items = 'ABCDEF'.split('').map((t) => ({ text: t, name: t, selected: false, color: 'rgb(0,0,0)' })); },
  'NAV-05': (s) => { s.themes.light.tabBar.items[1].text = ''; },
  'NAV-06': (s, e) => { e.screens.push(JSON.parse(JSON.stringify(e.screens[1]))); e.screens[2].key = '/profile'; e.screens[2].pattern = '/profile'; e.app.navigation.tabRoots.push('/profile'); s.themes.light.firstHeading.left = 60; },
  'FRM-01': (s) => { s.themes.light.inputs = [{ selector: 'input', tag: 'input', type: null, inputMode: null, autoComplete: null, label: 'Quantity counted', labelAbove: '', placeholder: '' }]; },
  'FRM-02': (s) => { s.themes.light.inputs = [{ selector: 'input', tag: 'input', type: null, inputMode: null, autoComplete: null, label: 'Notes', labelAbove: '', placeholder: '' }]; },
  'FRM-03': (s) => { s.themes.light.inputs = [{ selector: 'input', tag: 'input', type: null, inputMode: null, autoComplete: null, label: '', labelAbove: '', placeholder: 'Site' }]; },
  'CON-01': (s) => { s.themes.light.textBlocks.push(block('Due undefined')); },
  'CON-02': (s) => { s.themes.light.textBlocks.push(block('inProgress')); },
  'CON-03': (s) => { s.themes.light.controls.push(control('Submit')); },
  'CON-04': (s) => { s.themes.light.textBlocks.push(block('Build your first screen by connecting data')); },
  'CON-06': (s) => { s.themes.light.textBlocks.push(block('Zone Zone A · Aisle Aisle 01')); },
  'CON-05': (s) => { s.themes.light.images = [{ selector: 'img', kind: 'img', src: 'https://picsum.photos/200', alt: 'x', complete: true, naturalWidth: 200, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100, aboveFold: true }]; },
  'TCH-01': (s) => { s.themes.light.controls.push(control('Filter', { width: 36, height: 36, targetWidth: 36, targetHeight: 36, filled: false })); },
  'TCH-02': (s) => { s.themes.light.controls = [control('Add', { top: 20, width: 44, inScroll: false })]; },
  'TCH-03': (s) => { s.themes.light.controls.push(control('Inner', { nestedIn: 'div[role="button"]', filled: false })); },
  'ACC-01': (s) => { s.axe.light = [axe('color-contrast', [{ target: 'span', html: '<span>', contrastRatio: 3.1, fgColor: '#999', bgColor: '#fff', fontSize: '12px' }])]; },
  'ACC-02': (s) => { s.axe.light = [axe('image-alt', [{ target: 'img', html: '<img>' }], { tags: ['wcag2a', 'wcag111'] })]; },
  'ACC-03': (s) => { s.axe.light = [axe('label', [{ target: 'input', html: '<input>' }], { tags: ['wcag2a', 'wcag412'] })]; },
  'ACC-04': (s) => { s.themes.light.controls.push(control('', { iconOnly: true, visibleText: '', filled: false })); },
  'ACC-05': (s) => { s.themes.light.controls.push(control('More', { tag: 'div', role: null, explicitRole: false, filled: false })); },
  'ACC-06': (s) => { s.themes.light.headings = []; },
  'ACC-07': (s) => { s.themes.light.textBlocks.push(block('Updated 2m ago', { fontSize: 10 })); },
  'ACC-08': (s) => { for (const b of s.themes.light.textBlocks.slice(1)) b.fontSize = 13; },
  'ACC-09': validator('dynamic-type-disabled'),
  'ACC-10': (s) => { s.reducedMotion = [{ selector: 'div', animation: 'pulse', infinite: true }]; },
  'ACC-11': (s) => { s.axe.light = [axe('aria-allowed-attr', [{ target: 'div', html: '<div>' }], { tags: ['wcag2a', 'wcag412'] })]; },
  'STA-01': (s) => { s.errors = [{ type: 'console', message: 'Failed to fetch inspections' }]; },
  'STA-02': (s) => { s.themes.light.images = [{ selector: 'img', kind: 'img', src: 'http://localhost/a.png', alt: 'a', complete: true, naturalWidth: 0, naturalHeight: 0, renderedWidth: 40, renderedHeight: 40, aboveFold: true }]; },
  'STA-03': (s) => { s.themes.light.textBlocks = [block('Loading')]; s.themes.light.progress = [{ selector: 'div', width: 36, height: 36, centered: true }]; },
  'STA-04': (s) => { s.loading = { spinnerOnlyMs: 600 }; },
  'STA-05': (s) => { s.pressed = { results: [{ label: 'a', changed: false }, { label: 'b', changed: false }, { label: 'c', changed: true }] }; },
  'STA-06': (s) => { s.failedRequests = [{ url: 'http://localhost:8081/assets/logo.png', status: 404, type: 'image' }]; },
  'LAY-01': (s) => { s.themes.light.overflowers = [{ selector: 'div', right: 420, width: 400, text: 'NFD-FLT-0009' }]; },
  'LAY-02': (s) => { s.themes.light.overlaps = [{ a: 'span.a', b: 'span.b', aText: 'Title', bText: 'Status', ratio: 0.6, aboveFold: true }]; },
  'LAY-03': (s) => { s.themes.light.textBlocks[2].clipped = true; },
  'LAY-04': (s) => { s.bottom = { scrolls: true, bars: 1, hidden: [{ bar: 'div', barTop: 760, barHeight: 84, items: [{ text: 'Checklist item 12', bottom: 800 }], count: 1 }] }; },
  'LAY-05': (s) => { s.themes.light.topChrome = 260; },
  'LAY-06': (s) => { s.narrow.overflowers = [{ selector: 'div', right: 340, width: 330 }]; },
  'DRK-01': (s) => { s.themes.dark.document.screenBg = s.themes.light.document.screenBg; s.themes.dark.document.bodyBg = s.themes.light.document.bodyBg; },
  'DRK-02': (s) => { s.axe.dark = [axe('color-contrast', [{ target: 'span', html: '<span>', contrastRatio: 3.2, fgColor: '#0078d4', bgColor: '#1a1a1a', fontSize: '14px' }])]; },
  'DRK-03': (s) => { s.themes.dark.foldFills['rgb(255, 255, 255)'] = Math.round(VW * VH * 0.08); },
  'SAF-01': validator('missing-safe-area-chrome'),
  'SYS-01': (s) => { s.themes.light.spacing = { 4: 1, 7: 1, 9: 1, 13: 1, 16: 1, 18: 1 }; },
  'SYS-02': (s) => { s.themes.light.radii = { 2: 1, 6: 1, 10: 1, 14: 1, 20: 1 }; },
  'SYS-03': (s) => { s.themes.light.shadows = { a: 1, b: 1, c: 1, d: 1 }; },
  'SYS-04': (s) => { [11, 12, 13, 14, 15, 17, 19, 21, 23].forEach((fs, i) => s.themes.light.textBlocks.push(block(`Size ${i}`, { fontSize: fs }))); },
  'SYS-05': (s) => { ['Lora', 'Nunito', 'Inter'].forEach((f) => s.themes.light.textBlocks.push(block(`Family ${f}`, { fontFamily: f }))); },
  'SYS-06': (s) => { ['rgb(200, 30, 30)', 'rgb(30, 200, 30)', 'rgb(30, 30, 200)', 'rgb(200, 200, 30)', 'rgb(200, 30, 200)', 'rgb(30, 200, 200)', 'rgb(240, 120, 20)'].forEach((c) => { s.themes.light.colors[c] = 1; }); },
  'SYS-07': validator('raw-hex'),
  'SYS-08': validator('inline-shadow'),
  'SYS-09': (s) => { s.themes.light.foldFills['rgb(120, 40, 200)'] = Math.round(VW * VH * 0.05); },
  'VIS-01': (s) => { ['rgb(200, 30, 30)', 'rgb(30, 30, 200)', 'rgb(200, 160, 20)'].forEach((c) => { s.themes.light.foldFills[c] = Math.round(VW * VH * 0.02); }); },
  'VIS-02': (s) => { s.themes.light.textBlocks.push(block('🔥')); },
  'VIS-03': validator('redundant-status-cues'),
  'VIS-04': (s) => { s.themes.light.fonts.syntheticWeights = [{ selector: 'h1', family: 'Inter', weight: 800, text: 'Today' }]; },
  'FIT-01': (s, e) => { for (const x of e.screens) { x.themes.light.fonts.faces = []; x.themes.light.fonts.availability = {}; } },
  'FIT-02': (s) => { for (const b of s.themes.light.textBlocks) b.fontFamily = '-apple-system'; },
  'FIT-03': (s) => { s.themes.light.tabBar.items[0].color = 'rgb(0, 122, 255)'; },
  'FIT-04': (s, e) => { e.app.design.tokens.colors.accent = '#c2185b'; },
};

const FLOW_SEEDS = {
  'FLOW-01': { key: 'Start (A)', name: 'Start', start: '/home', completed: false, failedAt: 1, steps: [{ n: 0, ok: true, shot: 's0.jpg' }, { n: 1, label: 'click "Go"', ok: false, error: 'No button named "Go"', shot: 's1.jpg' }] },
  'FLOW-02': { key: 'Start (A)', name: 'Start', start: '/home', completed: true, clicks: THRESHOLDS.flowTaps + 1, steps: [{ n: 0, ok: true, shot: 's0.jpg' }] },
  'FLOW-03': { key: 'Start (A)', name: 'Start', start: '/home', completed: true, clicks: 2, back: { ok: false, reason: 'Back did not leave the last screen.', from: '/a', to: '/a' }, steps: [{ n: 0, ok: true, shot: 's0.jpg' }] },
};

test('the clean synthetic app triggers no measured check', () => {
  assert.deepEqual(ids(evidence()), []);
});

test('every measured catalog item has a seeded defect here', () => {
  const measured = loadCatalog().issues.filter((i) => i.detection === 'auto').map((i) => i.id).sort();
  assert.deepEqual(Object.keys({ ...SEEDS, ...FLOW_SEEDS }).sort(), measured);
});

for (const [id, seed] of Object.entries(SEEDS)) {
  test(`${id} is found when its defect is seeded`, () => {
    const found = ids(seeded(seed));
    assert.ok(found.includes(id), `${id} not found; got ${found.join(', ') || 'nothing'}`);
  });
}

for (const [id, flow] of Object.entries(FLOW_SEEDS)) {
  test(`${id} is found from a walked task`, () => {
    const e = evidence();
    e.flows = [flow];
    assert.deepEqual(ids(e), [id]);
  });
}

test('TCH-01 escalates to major below 32px', () => {
  const minor = runChecks(seeded(SEEDS['TCH-01'])).issues.find((i) => i.id === 'TCH-01');
  assert.equal(minor.severity, 'minor');
  const major = runChecks(seeded((s) => { s.themes.light.controls.push(control('x', { width: 20, height: 20, targetWidth: 20, targetHeight: 20, filled: false })); })).issues.find((i) => i.id === 'TCH-01');
  assert.equal(major.severity, 'major');
});

test('react-native-web hitSlop counts toward the touch target', () => {
  const e = seeded((s) => { s.themes.light.controls.push(control('Close', { width: 24, height: 24, targetWidth: 44, targetHeight: 44, filled: false })); });
  assert.ok(!ids(e).includes('TCH-01'));
});

test('ACC-01 fails gate G2 only below 2.5:1', () => {
  const mild = runChecks(seeded(SEEDS['ACC-01'])).issues.find((i) => i.id === 'ACC-01');
  assert.equal(mild.gate, null);
  const severe = runChecks(seeded((s) => { s.axe.light = [axe('color-contrast', [{ target: 'span', html: '', contrastRatio: 2.1 }])]; })).issues.find((i) => i.id === 'ACC-01');
  assert.equal(severe.gate, 'G2');
});

test('gate items are always major with their gate', () => {
  for (const [id, gate] of [['LAY-01', 'G3'], ['LAY-02', 'G3'], ['LAY-04', 'G3'], ['SCR-01', 'G4'], ['VIS-04', 'G6'], ['FIT-01', 'G6']]) {
    const issue = runChecks(seeded(SEEDS[id])).issues.find((i) => i.id === id);
    assert.equal(issue.gate, gate, id);
    assert.equal(issue.severity, 'major', id);
  }
});

test('web-preview artifacts in axe results are not app findings', () => {
  const e = seeded((s) => {
    s.axe.light = [
      axe('aria-required-attr', [{ target: 'span', html: '<span role="heading" class="x">Hello</span>' }], { tags: ['wcag2a', 'wcag412'] }),
      axe('scrollable-region-focusable', [{ target: 'div', html: '<div>' }], { tags: ['wcag2a', 'wcag211'] }),
      axe('document-title', [{ target: 'html', html: '<html>' }], { tags: ['wcag2a', 'wcag242'] }),
    ];
  });
  assert.deepEqual(ids(e), []);
});

test('dark-mode contrast is not reported when the app ignores dark mode', () => {
  const e = seeded((s) => { SEEDS['DRK-01'](s); SEEDS['DRK-02'](s); });
  assert.deepEqual(ids(e), ['DRK-01']);
});

test('a design that is light only is not asked for dark mode', () => {
  const e = seeded((s, ev) => { SEEDS['DRK-01'](s); ev.app.design.designSystem.excerpt = 'Light only: no dark mode in v1.'; });
  assert.deepEqual(ids(e), []);
});

test('aborted requests and development-server noise are ignored', () => {
  const e = seeded((s) => {
    s.failedRequests = [{ url: 'http://localhost:8081/node_modules/expo-router/entry.bundle', status: 'failed', reason: 'net::ERR_ABORTED' }, { url: 'http://localhost:8081/favicon.ico', status: 404 }];
    s.errors = [{ type: 'console', message: 'Warning: Each child in a list should have a unique key' }, { type: 'console', message: 'Permissions policy violation: unload is not allowed' }];
  });
  assert.deepEqual(ids(e), []);
});

test('internal-value detection spares ordinary words and emails', () => {
  const e = seeded((s) => { s.themes.light.textBlocks.push(block('iPhone sync via jane_doe@contoso.com')); s.themes.light.textBlocks.push(block('In progress')); });
  assert.ok(!ids(e).includes('CON-02'));
});

test('a full-width call to action in the content is not "top bar only"', () => {
  const e = seeded((s) => { s.themes.light.controls = [control('Start inspection', { top: 96, inScroll: true })]; });
  assert.ok(!ids(e).includes('TCH-02'));
});

test('pushed screens are not compared with tab screens for title position', () => {
  const e = seeded((s, ev) => { SEEDS['NAV-06'](s, ev); ev.app.navigation.tabRoots = ['/inspections', '/profile']; });
  assert.ok(!ids(e).includes('NAV-06'));
});

test('units, React development warnings, and selected chips are not findings', () => {
  const e = seeded((s) => {
    s.themes.light.textBlocks.push(block('BP 154/94 mmHg'));
    s.themes.light.textBlocks.push(block('mmHg'));
    s.errors = [{ type: 'console', message: 'React does not recognize the `%s` prop on a DOM element.' }];
    s.themes.light.controls = [control('Pending 5', { top: 99, width: 90, inScroll: false })];
    s.themes.light.inputs = [{ selector: 'input', tag: 'input', type: null, inputMode: 'search', autoComplete: null, label: 'Search bin or zone number', labelAbove: '', placeholder: '' }];
  });
  assert.deepEqual(ids(e), []);
});
