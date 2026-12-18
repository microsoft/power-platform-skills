'use strict';

// One screen in one color scheme: first-screen and full-content screenshots, measurements, axe-core, and (light scheme
// only) the bottom-bar, pressed-state and WCAG probes. Every probe is isolated, so a failure becomes a coverage gap
// instead of losing the screen.

const path = require('node:path');
const { measureScreen } = require('./measure-screen');
const { waitForStableLayout, freezeMotion, scrollThrough, fullHeight, bottomProbe, pressedProbe, textSpacingProbe, inputBoundaryProbe } = require('./interactions');

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const FULL_MAX = 4000;
const NARROW = { width: 320 };

const slugOf = (key) => (key === '/' ? 'home' : key.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'screen');

async function runAxe(page, axeSource) {
  if (!(await page.evaluate(() => typeof window.axe !== 'undefined'))) await page.addScriptTag({ content: axeSource });
  return page.evaluate(async (tags) => {
    const res = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
    return res.violations.map((v) => ({
      id: v.id, impact: v.impact, tags: v.tags, help: v.help, helpUrl: v.helpUrl, nodeCount: v.nodes.length,
      nodes: v.nodes.slice(0, 15).map((n) => {
        const data = (n.any && n.any[0] && n.any[0].data) || {};
        return { target: n.target.join(' '), html: n.html.slice(0, 200), contrastRatio: data.contrastRatio, fgColor: data.fgColor, bgColor: data.bgColor, fontSize: data.fontSize };
      }),
    }));
  }, AXE_TAGS);
}

// `record` is the evidence entry for the screen; `theme` is "light" or "dark".
async function measureLoadedScreen(page, { record, theme, viewport, shotsDir, rootDir, axeSource }) {
  const gap = (step, error) => record.collectionErrors.push({ viewport: theme, step, error: String((error && error.message) || error).split('\n')[0].slice(0, 300) });
  const rel = (file) => path.relative(rootDir, file).split(path.sep).join('/');
  await waitForStableLayout(page);
  const base = `${slugOf(record.key)}-${theme}`;
  const fold = path.join(shotsDir, `${base}-fold.jpg`);
  await page.screenshot({ path: fold, type: 'jpeg', quality: 72 });
  await scrollThrough(page);
  await freezeMotion(page);
  record.themes[theme] = await page.evaluate(measureScreen);
  const full = path.join(shotsDir, `${base}-full.jpg`);
  try {
    const h = await fullHeight(page);
    if (h && h > viewport.height + 8) {
      await page.setViewportSize({ width: viewport.width, height: Math.min(h, FULL_MAX) });
      await waitForStableLayout(page);
      await page.screenshot({ path: full, type: 'jpeg', quality: 62 });
      await page.setViewportSize(viewport);
      await waitForStableLayout(page);
      await freezeMotion(page);
      record.screenshots[theme] = { fold: rel(fold), full: rel(full), fullHeight: Math.min(h, FULL_MAX), cut: h > FULL_MAX };
    } else {
      record.screenshots[theme] = { fold: rel(fold), full: rel(fold) };
    }
  } catch (error) {
    record.screenshots[theme] = { fold: rel(fold), full: rel(fold) };
    gap('screenshot', error);
  }
  if (axeSource) {
    try { record.axe[theme] = await runAxe(page, axeSource); } catch (error) { gap('axe', error); }
  } else {
    gap('axe', 'accessibility audit unavailable (axe-core could not be loaded)');
  }
  if (theme !== 'light') return;
  record.bottom = await bottomProbe(page).catch((error) => { gap('bottom-bar', error); return null; });
  record.a11y = record.a11y || {};
  record.a11y.inputs = await inputBoundaryProbe(page).catch((error) => { gap('a11y-inputs', error); return null; });
  record.a11y.textSpacing = await textSpacingProbe(page).catch((error) => { gap('a11y-text-spacing', error); return null; });
  // A narrow phone (320px, also WCAG 1.4.10 reflow at 400% zoom on a 1280px screen).
  try {
    await page.setViewportSize({ width: NARROW.width, height: viewport.height });
    await waitForStableLayout(page);
    const n = await page.evaluate(measureScreen);
    record.narrow = { width: NARROW.width, overflowers: n.overflowers, overlaps: n.overlaps, clipped: n.textBlocks.filter((b) => b.clipped && !b.inTabBar).length };
    await page.setViewportSize(viewport);
    await waitForStableLayout(page);
  } catch (error) {
    gap('narrow', error);
  }
  // Last: pressing controls is the only probe that touches the screen.
  record.pressed = await pressedProbe(page).catch((error) => { gap('pressed', error); return null; });
}


function emptyRecord(key) {
  return {
    key, route: key, themes: {}, axe: {}, screenshots: {}, collectionErrors: [], errors: [], failedRequests: [],
    bottom: null, pressed: null, reducedMotion: null, a11y: {},
  };
}

module.exports = { measureLoadedScreen, emptyRecord, slugOf, FULL_MAX, AXE_TAGS };
