'use strict';

// WCAG 1.4.12 Text Spacing: no loss of content or functionality when users override
// line height (1.5x), paragraph spacing (2x), letter spacing (0.12em), and word
// spacing (0.16em).
//
// Unlike 200% root font-size scaling (checks/zoom.js), these overrides affect even
// layouts sized in fixed px, catching clipped labels, fixed-height cards, and rigid
// navigation bars that fail real users who apply dyslexia/low-vision stylesheets.
// https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html

const { makeFinding } = require('../report');

const STYLE_ID = '__pp_a11y_text_spacing';
const TEXT_SPACING_CSS = `
  * {
    line-height: 1.5 !important;
    letter-spacing: 0.12em !important;
    word-spacing: 0.16em !important;
  }
  p {
    margin-bottom: 2em !important;
  }
`;

function findTextSpacingClipInPage({ id, css }) {
  const h = window.__ppA11y;
  const clips = (v) => v === 'hidden' || v === 'clip';
  const isClipped = (el) => {
    if (!h.isRendered(el)) return null;
    const s = getComputedStyle(el);
    if (!clips(s.overflowX) && !clips(s.overflowY)) return null;
    if (el.clientWidth <= 1 || el.clientHeight <= 1) return null;
    const overY = clips(s.overflowY) && el.scrollHeight > el.clientHeight + 2;
    const overX = clips(s.overflowX) && el.scrollWidth > el.clientWidth + 2;
    if (!overY && !overX) return null;
    if (s.textOverflow === 'ellipsis' && el.title) return null;
    if (!(el.innerText || '').trim()) return null;
    return { overY, overX };
  };

  // Record elements that already clipped before text-spacing overrides so we report
  // only regressions caused by spacing changes (not pre-existing truncation).
  const before = new Set();
  for (const el of document.body.querySelectorAll('*')) {
    if (isClipped(el)) before.add(el);
  }

  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);
  void document.documentElement.offsetHeight;

  try {
    const clipped = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (clipped.length >= 10) break;
      if (before.has(el)) continue;
      const hit = isClipped(el);
      if (!hit) continue;
      if (clipped.some((c) => c.el.contains(el))) continue;
      clipped.push({ el, ...hit });
    }
    return clipped.map((c) => ({
      target: h.cssPath(c.el),
      html: h.snippet(c.el),
      axis: c.overY && c.overX ? 'both' : (c.overY ? 'vertical' : 'horizontal'),
    }));
  } finally {
    style.remove();
  }
}

function analyzeTextSpacing(clipped) {
  if (!clipped.length) return [];
  return [makeFinding({
    id: 'pp-text-spacing-clipped',
    impact: 'serious',
    wcag: ['1.4.12'],
    heuristic: true,
    description: 'Text is clipped when WCAG 1.4.12 text spacing (line-height 1.5, letter-spacing 0.12em, word-spacing 0.16em) is applied. Replace fixed heights/widths with min-height and allow text to wrap.',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html',
    nodes: clipped.map((c) => ({ target: c.target, html: c.html, summary: `Text overflows its container (${c.axis}) under WCAG 1.4.12 text spacing` })),
  })];
}

async function runTextSpacingCheck(page) {
  const clipped = await page.evaluate(findTextSpacingClipInPage, { id: STYLE_ID, css: TEXT_SPACING_CSS });
  return { findings: analyzeTextSpacing(clipped) };
}

module.exports = { STYLE_ID, TEXT_SPACING_CSS, analyzeTextSpacing, findTextSpacingClipInPage, runTextSpacingCheck };
