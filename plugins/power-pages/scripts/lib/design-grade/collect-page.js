'use strict';

// One route at one width: screenshots, measurements, the /audit-accessibility engine (a11y-run.js), and (desktop) focus
// and hover probes.
// Shared by skills/design-eval/scripts/collect.js and the evaluation runtime (evals/runtime/design-checks.mjs).
// The caller navigates and owns network rules; every probe here is isolated so a failure becomes a
// coverage gap instead of losing the page.

const crypto = require('node:crypto');
const path = require('node:path');
const { measurePage } = require('./measure-page');
const { waitForStableLayout, freezeMotion, focusCheck, hoverCheck, readCls, inputBoundaryProbe } = require('./interactions');
const { runEarlyChecks, runLateChecks } = require('./a11y-run');

const FULL_PAGE_MAX = 4000;

const slugOf = (route) => (route === '/' ? 'home' : route.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'page');
// Readable slugs can collide (/help/contact and /help-contact, or two non-Latin routes), so file names add a hash of
// the full route key, which includes the user.
const shotBase = (routeKey) => `${slugOf(routeKey).slice(0, 60)}-${crypto.createHash('sha256').update(String(routeKey)).digest('hex').slice(0, 8)}`;

async function scrollThrough(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(innerHeight * 0.8));
    const max = Math.min(document.documentElement.scrollHeight, 20000);
    for (let y = 0; y < max; y += step) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); }
    scrollTo(0, 0);
  });
}

// `record` is the evidence page entry ({ viewports, axe, screenshots, collectionErrors, cls, focus, hover }).
// `rootDir` is the evidence directory that screenshot paths are made relative to.
async function measureLoadedPage(page, { record, width, viewport, shotsDir, rootDir, axeSource }) {
  const gap = (step, error) => record.collectionErrors.push({ viewport: width, step, error: String((error && error.message) || error).split('\n')[0].slice(0, 300) });
  const rel = (file) => path.relative(rootDir, file).split(path.sep).join('/');
  await waitForStableLayout(page);
  if (width === 'desktop') record.cls = await readCls(page);
  const base = `${shotBase(record.route)}-${width}`;
  const fold = path.join(shotsDir, `${base}-fold.jpg`);
  await page.screenshot({ path: fold, type: 'jpeg', quality: 70 });
  await runEarlyChecks(page, { record, width }).catch((error) => { gap('a11y-motion', error); });
  await scrollThrough(page);
  await freezeMotion(page);
  record.viewports[width] = await page.evaluate(measurePage);
  const full = path.join(shotsDir, `${base}-full.jpg`);
  try {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.screenshot({ path: full, type: 'jpeg', quality: 60, fullPage: true, ...(height > FULL_PAGE_MAX ? { clip: { x: 0, y: 0, width: viewport.width, height: FULL_PAGE_MAX } } : {}) });
    // Very tall pages are cut so the image stays readable; the cut is recorded so nothing below it is judged as seen.
    record.screenshots[width] = { fold: rel(fold), full: rel(full), ...(height > FULL_PAGE_MAX ? { fullCut: { shownPx: FULL_PAGE_MAX, pageHeightPx: height } } : {}) };
  } catch (error) {
    record.screenshots[width] = { fold: rel(fold), full: rel(fold) };
    gap('screenshot', error);
  }
  if (width === 'desktop') {
    record.focus = await focusCheck(page).catch((error) => { gap('focus', error); return null; });
    record.hover = await hoverCheck(page).catch((error) => { gap('hover', error); return null; });
    // Form fields on the page as loaded; the judge plan uses the count.
    record.a11y = record.a11y || {};
    record.a11y.inputs = await inputBoundaryProbe(page).catch((error) => { gap('a11y-inputs', error); return null; });
    // Every kind of form control, including the checkboxes, radios, file inputs and buttons the probe above leaves out.
    record.a11y.formControls = await page.evaluate(() => document.querySelectorAll('form, input:not([type=hidden]), select, textarea, [role=checkbox], [role=radio], [role=switch], [role=combobox], [role=listbox], [role=textbox], [contenteditable=""], [contenteditable=true]').length)
      .catch((error) => { gap('a11y-form-controls', error); return null; });
  }
  // The /audit-accessibility checks restore what they change, so they run after everything design-eval measures.
  const axe = await runLateChecks(page, { record, width, axeSource }).catch((error) => { gap('a11y-checks', error); return null; });
  if (axe) record.axe[width] = axe;
  else gap('axe', axeSource ? 'axe-core did not run on this page' : 'accessibility audit unavailable (axe-core could not be loaded)');
}

function emptyRecord(route) {
  return {
    route, url: route, viewports: {}, axe: {}, screenshots: {}, collectionErrors: [],
    errors: [], failedRequests: [], pageWeightByType: {}, cls: null, focus: null, hover: null, reducedMotion: null,
  };
}

module.exports = { measureLoadedPage, emptyRecord, slugOf, shotBase, FULL_PAGE_MAX };
