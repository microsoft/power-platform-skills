'use strict';

// Windows High Contrast / CSS Forced Colors check.
//
// Under `forced-colors: active`, the browser strips author background colors,
// background-images (on many controls), and box-shadows, replacing them with system
// palette colors. Controls that rely solely on a CSS background-image for their icon
// (without text, <img>, or <svg>) disappear completely. This is a core Microsoft
// Accessibility Standards (MAS) check and maps to WCAG 1.4.11 Non-text Contrast.
// https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html

const { makeFinding } = require('../report');

// Collect icon-only controls that rely solely on a CSS background-image before
// forced-colors emulation strips it.
function collectForcedColorsCandidatesInPage() {
  const h = window.__ppA11y;
  const CONTROLS = 'button,a[href],[role="button"],[role="link"]';
  const candidates = [];
  for (const el of document.body.querySelectorAll(CONTROLS)) {
    if (!h.isRendered(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    if ((el.innerText || '').trim()) continue;
    if (el.querySelector('img,svg,canvas,picture,video,input')) continue;
    const s = getComputedStyle(el);
    const hasBgImg = s.backgroundImage && s.backgroundImage !== 'none';
    const hasPseudoContent = ['::before', '::after'].some((p) => {
      const c = getComputedStyle(el, p).content;
      return c && c !== 'none' && c !== 'normal' && c !== '""' && c !== "''";
    });
    if (hasBgImg && !hasPseudoContent) {
      candidates.push(el);
    }
  }
  window.__ppA11yForcedColorsCandidates = candidates;
  return candidates.length;
}

// Under `forced-colors: active`, Chromium strips `background-image` to `none` on
// controls unless `forced-color-adjust: none` is set. Comparing before vs. after
// proves the icon actually disappeared under Windows High Contrast.
function findStrippedForcedColorsControlsInPage() {
  const h = window.__ppA11y;
  const candidates = window.__ppA11yForcedColorsCandidates || [];
  const issues = [];
  for (const el of candidates) {
    if (issues.length >= 10) break;
    if (!el.isConnected || !h.isRendered(el)) continue;
    const s = getComputedStyle(el);
    if (s.backgroundImage === 'none' && s.forcedColorAdjust !== 'none') {
      const item = {
        target: h.cssPath(el),
        html: h.snippet(el),
        reason: 'Icon-only control uses CSS background-image with no text, <img>, or <svg>; Windows High Contrast (forced-colors) stripped its background-image',
      };
      if (h.isRuntimeOwned && h.isRuntimeOwned(el)) item.runtimeOwned = true;
      issues.push(item);
    }
  }
  return issues;
}

function analyzeForcedColors(issues) {
  if (!issues.length) return [];
  return [makeFinding({
    id: 'pp-forced-colors-invisible-control',
    impact: 'serious',
    wcag: ['1.4.11'],
    heuristic: true,
    description: 'Control relies on a CSS background-image without visible text, <img>, or <svg> and disappears in Windows High Contrast (forced-colors) mode. Use an inline <svg> with fill="currentColor" or visible text.',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html',
    nodes: issues.map((i) => {
      const node = { target: i.target, html: i.html, summary: i.reason };
      if (i.runtimeOwned) node.runtimeOwned = true;
      return node;
    }),
  })];
}

async function runForcedColorsCheck(page) {
  const count = await page.evaluate(collectForcedColorsCandidatesInPage);
  if (!count) {
    await page.evaluate(() => { delete window.__ppA11yForcedColorsCandidates; }).catch(() => {});
    return { findings: [] };
  }
  try {
    await page.emulateMedia({ forcedColors: 'active' });
    const issues = await page.evaluate(findStrippedForcedColorsControlsInPage);
    return { findings: analyzeForcedColors(issues) };
  } finally {
    await page.emulateMedia({ forcedColors: 'none' }).catch(() => {});
    await page.evaluate(() => { delete window.__ppA11yForcedColorsCandidates; }).catch(() => {});
  }
}

module.exports = { analyzeForcedColors, runForcedColorsCheck };
