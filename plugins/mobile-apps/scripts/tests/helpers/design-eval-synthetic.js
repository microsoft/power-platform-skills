'use strict';

// Synthetic design-eval evidence for tests: one clean screen that triggers no measured check, and helpers to seed
// exactly one defect into it.

const VW = 390;
const VH = 844;

function block(text, extra = {}) {
  return {
    selector: `span.${text.replace(/\W+/g, '-').toLowerCase().slice(0, 20)}`, text, textLength: text.length, fontSize: 16, fontWeight: '400',
    fontFamily: 'Inter', lineHeightRatio: 1.4, lines: 1, color: 'rgb(20, 20, 20)', bg: 'rgb(255, 255, 255)', opacity: 1, top: 300,
    aboveFold: true, inTabBar: false, scrollCtx: 0, inControl: false, isHeading: false, isPlaceholder: false, clipped: false, ...extra,
  };
}

function control(name, extra = {}) {
  return {
    selector: `button[aria-label="${name}"]`, tag: 'button', role: 'button', explicitRole: true, name, visibleText: name, iconOnly: false,
    width: 358, height: 48, targetWidth: 358, targetHeight: 48, top: 700, left: 16, aboveFold: true, fill: 'rgb(0, 125, 72)', filled: true,
    inTabBar: false, inScroll: true, nestedIn: null, disabled: false, ...extra,
  };
}

function cleanTheme(theme = 'light') {
  const bg = theme === 'dark' ? 'rgb(20, 20, 20)' : 'rgb(250, 250, 250)';
  const text = theme === 'dark' ? 'rgb(240, 240, 240)' : 'rgb(20, 20, 20)';
  const blocks = [
    block('Today’s inspections', { fontSize: 24, fontWeight: '700', isHeading: true, top: 40, color: text }),
    block('Three inspections are due today at your sites.', { color: text }),
    block('Scaffold check at Harbor Point Tower before noon.', { top: 360, color: text }),
    block('Forklift pre-use check at the North Depot yard.', { top: 420, color: text }),
    block('Fire exit audit for the Riverside plant.', { top: 480, color: text }),
  ];
  return {
    viewport: { width: VW, height: VH },
    document: { title: 'App', lang: 'en', scrollWidth: VW, scrollHeight: VH, visibleText: blocks.map((b) => b.text).join('\n'), words: 30, bodyBg: bg, screenBg: bg },
    coverage: { elements: 300, measured: 300, truncated: false, iframes: 0 },
    scroll: { selector: 'div.scroll', top: 80, bottom: 795, clientHeight: 715, scrollHeight: 1200, scrollTop: 0 },
    tabBar: { top: 795, height: 49, bg: 'rgb(255, 255, 255)', items: ['Home', 'Inspections', 'Profile'].map((t, i) => ({ text: t, name: t, selected: i === 0, href: `/${t.toLowerCase()}`, color: i === 0 ? 'rgb(0, 125, 72)' : 'rgb(100, 100, 100)', fontSize: 10, width: 130, height: 48 })) },
    bottomOverlays: [], topChrome: 80,
    textBlocks: blocks, icons: [], overlaps: [], overflowers: [],
    controls: [control('Start inspection')],
    inputs: [],
    headings: [{ level: 1, text: 'Today’s inspections', fontSize: 24, fontWeight: '700', fontFamily: 'Inter', top: 40, left: 16, selector: 'h1' }],
    firstHeading: { level: 1, text: 'Today’s inspections', fontSize: 24, fontWeight: '700', fontFamily: 'Inter', top: 40, left: 16, selector: 'h1' },
    fonts: { faces: [{ family: 'Inter', status: 'loaded', weight: '400', style: 'normal' }, { family: 'Inter', status: 'loaded', weight: '700', style: 'normal' }], availability: { Inter: true }, syntheticWeights: [] },
    colors: { [text]: 10, [bg]: 5, 'rgb(0, 125, 72)': 2 },
    foldFills: { [bg]: Math.round(VW * VH * 0.95), 'rgb(0, 125, 72)': Math.round(VW * VH * 0.05) },
    spacing: { 4: 5, 8: 10, 12: 6, 16: 20, 24: 4 },
    radii: { 8: 6, 12: 4, pill: 2 },
    shadows: {},
    motion: { animationEls: 0, transitionEls: 2 },
    images: [], progress: [],
  };
}

function cleanScreen(key = '/home', extra = {}) {
  return {
    key, route: key, path: key, pattern: key, name: 'Home', file: 'app/(app)/home.tsx', presentation: 'default', purpose: '', role: null,
    themes: { light: cleanTheme('light'), dark: cleanTheme('dark') }, axe: { light: [], dark: [] },
    screenshots: { light: { fold: `shots/${key.replace(/\W+/g, '-')}-light-fold.jpg`, full: `shots/${key.replace(/\W+/g, '-')}-light-fold.jpg` }, dark: { fold: `shots/${key.replace(/\W+/g, '-')}-dark-fold.jpg`, full: `shots/${key.replace(/\W+/g, '-')}-dark-fold.jpg` } },
    collectionErrors: [], errors: [], failedRequests: [],
    bottom: { scrolls: true, bars: 0, hidden: [] }, pressed: { results: [{ label: 'Start inspection', changed: true }, { label: 'Row', changed: true }] },
    reducedMotion: [], a11y: { inputs: [], textSpacing: { clipped: [], clippedCount: 0 } }, narrow: { width: 320, overflowers: [], overlaps: [], clipped: 0 },
    loading: { spinnerOnlyMs: 0 },
    ...extra,
  };
}

function evidence(screens = [cleanScreen('/home'), cleanScreen('/inspections', { name: 'Inspections', file: 'app/(app)/inspections/index.tsx' })], extra = {}) {
  return {
    tool: 'design-eval', platform: 'mobile', collectedAt: '2026-12-18T00:00:00.000Z', baseUrl: 'http://localhost:8081',
    viewports: { light: { width: VW, height: VH }, dark: { width: VW, height: VH } }, excluded: [], roles: [],
    app: {
      name: 'Test App', gradability: { gradable: true }, screenSource: 'screen-map', fixtures: {}, missing: [], unresolved: [],
      design: { tokens: { file: 'brand/tokens.ts', colors: { accent: '#007d48', text: '#141414', bg: '#fafafa' } }, fonts: ['Inter'], loadedFonts: ['Inter'], designSystem: { file: 'brand/design-system.md', excerpt: 'Polished field look' }, planDesign: null, aesthetic: 'Polished', industry: 'Field ops' },
      navigation: { edges: { '/home': ['/inspections'], '/inspections': [] }, tabRoots: ['/home', '/inspections'], entry: '/home', depth: { '/home': 0, '/inspections': 1 } },
    },
    source: { validator: { issues: [] } },
    screens, flows: [],
    ...extra,
  };
}

// Deep-clones the clean evidence and lets `mutate` change the first screen (and the evidence).
function seeded(mutate) {
  const e = JSON.parse(JSON.stringify(evidence()));
  mutate(e.screens[0], e);
  return e;
}

module.exports = { VW, VH, block, control, cleanTheme, cleanScreen, evidence, seeded };
