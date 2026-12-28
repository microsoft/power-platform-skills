'use strict';

// Interaction probes for the design grade, run by the evaluation runtime (evals/runtime/design-checks.mjs).
// Each takes a Playwright page that is already loaded and returns plain data.

async function waitForStableLayout(page) {
  await page.evaluate(async () => {
    const sample = () => {
      const imgs = [...document.images];
      return [document.getElementsByTagName('*').length, document.documentElement.scrollHeight, document.documentElement.scrollWidth, imgs.filter((i) => i.complete).length, imgs.length].join('|');
    };
    let last = sample(), stable = 0;
    for (let i = 0; i < 30 && stable < 3; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const now = sample();
      stable = now === last ? stable + 1 : 0;
      last = now;
    }
  }).catch(() => {});
}

// Finish finite animations and park infinite ones at t=0, so measurements do not depend on timing.
async function freezeMotion(page) {
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      try {
        if (a.effect && a.effect.getTiming().iterations === Infinity) { a.pause(); a.currentTime = 0; } else a.finish();
      } catch (_) { /* ignore */ }
    }
  }).catch(() => {});
  await page.waitForTimeout(300);
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
}

// Cumulative Layout Shift, observed from the first paint (install before navigation, read after load).
const CLS_INIT_SCRIPT = `window.__dgCLS = 0; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__dgCLS += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (_) {}`;
async function readCls(page) {
  return page.evaluate(() => Math.round((window.__dgCLS || 0) * 1000) / 1000).catch(() => null);
}

const FOCUS_PROPS = ['outlineStyle', 'outlineWidth', 'outlineColor', 'boxShadow', 'borderTopColor', 'borderBottomColor', 'borderLeftColor', 'borderRightColor', 'backgroundColor', 'color', 'textDecorationLine', 'transform', 'opacity'];

async function focusCheck(page) {
  await page.evaluate((props) => {
    const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
    window.__dgFocus = [];
    [...document.querySelectorAll(sel)].slice(0, 400).forEach((el, i) => {
      el.setAttribute('data-dg-f', String(i));
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      window.__dgFocus[i] = { style: props.map((p) => s[p]).join('|'), pos: `${Math.round(r.left + window.scrollX)},${Math.round(r.top + window.scrollY)}` };
    });
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  }, FOCUS_PROPS);
  const results = [];
  const seen = new Set();
  let last = null;
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(60);
    const r = await page.evaluate((props) => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const idx = el.getAttribute('data-dg-f');
      if (idx === null) return { idx: null };
      const s = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const before = window.__dgFocus[+idx];
      const now = { style: props.map((p) => s[p]).join('|'), pos: `${Math.round(rect.left + window.scrollX)},${Math.round(rect.top + window.scrollY)}` };
      const outlineVisible = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
      const tag = el.tagName.toLowerCase();
      const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('name') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      let path = tag + (el.id ? '#' + el.id : '') + ([...el.classList].slice(0, 2).map((c) => '.' + c).join(''));
      return { idx: +idx, changed: before.style !== now.style || before.pos !== now.pos || outlineVisible, selector: path, label };
    }, FOCUS_PROPS);
    if (!r) continue;
    if (r.idx === null) continue;
    // A date or time field takes several Tab presses (one per segment), so a repeat of the same element is skipped; the
    // walk ends when focus comes back round to the first element.
    if (seen.has(r.idx)) {
      if (r.idx === results[0].idx && last !== r.idx) break;
      last = r.idx;
      continue;
    }
    last = r.idx;
    seen.add(r.idx);
    results.push(r);
  }
  return { sampled: results.length, invisible: results.filter((r) => !r.changed).map(({ selector, label }) => ({ selector, label })) };
}

const HOVER_PROPS = ['backgroundColor', 'color', 'borderTopColor', 'boxShadow', 'transform', 'textDecorationLine', 'opacity', 'filter', 'backgroundImage'];

const CURRENT_CLASS = /^(active|is-active|current|is-current|selected|is-selected)$/i;

// Elements that are not expected to react to hover: the link for the current page (it is already
// highlighted), and skip links or other controls kept off-screen until they receive keyboard focus.
function hoverExempt(c) {
  if (c.ariaCurrent && c.ariaCurrent !== 'false') return 'current page';
  if (c.classes.some((k) => CURRENT_CLASS.test(k))) return 'current page';
  if (c.offscreen) return 'off-screen';
  if (/^#/.test(c.href || '') && /^skip\b/i.test(c.text)) return 'skip link';
  return null;
}

async function hoverCheck(page) {
  const cands = await page.evaluate(() => [...document.querySelectorAll('button, a, [role="button"], input[type="submit"]')].filter((el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none') return false;
    if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || el.tagName === 'INPUT') return true;
    const hasBg = !/rgba\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor);
    const hasBorder = parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none';
    return (hasBg || hasBorder) && parseFloat(s.paddingLeft) >= 8;
  }).map((el, i) => {
    el.setAttribute('data-dg-h', String(i));
    const r = el.getBoundingClientRect();
    const fixed = getComputedStyle(el).position === 'fixed';
    const top = r.bottom + (fixed ? 0 : window.scrollY);
    const left = r.right + (fixed ? 0 : window.scrollX);
    return {
      i,
      ariaCurrent: el.getAttribute('aria-current'),
      classes: [...el.classList],
      text: (el.innerText || el.value || '').trim().slice(0, 40),
      href: el.getAttribute('href'),
      offscreen: top <= 0 || left <= 0,
    };
  }));
  const picked = cands.filter((c) => !hoverExempt(c)).slice(0, 8);
  const results = [];
  for (const { i } of picked) {
    const loc = page.locator(`[data-dg-h="${i}"]`);
    try {
      await loc.scrollIntoViewIfNeeded({ timeout: 2000 });
      await page.mouse.move(1, 1);
      await page.waitForTimeout(120);
      const snap = (props) => loc.evaluate((el, p) => { const s = getComputedStyle(el); return p.map((k) => s[k]).join('|'); }, props);
      const before = await snap(HOVER_PROPS);
      await loc.hover({ timeout: 2000, force: true });
      await page.waitForTimeout(260);
      const after = await snap(HOVER_PROPS);
      const desc = await loc.evaluate((el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + [...el.classList].slice(0, 2).map((c) => '.' + c).join('') + ` "${(el.innerText || '').trim().slice(0, 30)}"`);
      // Whether the hover change is animated: a non-zero transition on the element itself.
      const animated = await loc.evaluate((el) => { const s = getComputedStyle(el); return s.transitionProperty !== 'none' && s.transitionDuration.split(',').some((d) => parseFloat(d) > 0); });
      results.push({ selector: desc, changed: before !== after, animated });
    } catch (_) { /* element detached or covered — skip */ }
  }
  await page.mouse.move(1, 1);
  const changed = results.filter((r) => r.changed);
  return { sampled: results.length, noFeedback: results.filter((r) => !r.changed).map((r) => r.selector), changed: changed.length, abrupt: changed.filter((r) => !r.animated).map((r) => r.selector) };
}

// Run on a page loaded in a context with reducedMotion: 'reduce'.
async function reducedMotionProbe(page) {
  return page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      const s = getComputedStyle(el);
      if (s.display === 'none') continue;
      if (s.animationName !== 'none' && s.animationDuration.split(',').some((d) => parseFloat(d) > 0.01)) {
        out.push({ selector: el.tagName.toLowerCase() + [...el.classList].slice(0, 2).map((c) => '.' + c).join(''), animation: s.animationName, infinite: s.animationIterationCount.includes('infinite') });
      }
    }
    for (const a of document.getAnimations()) {
      if (a instanceof CSSAnimation || a instanceof CSSTransition) continue;
      const t = a.effect && a.effect.getTiming();
      if (a.playState === 'running' && t && t.duration > 10) out.push({ selector: 'web-animation', animation: a.id || 'WAAPI', infinite: t.iterations === Infinity });
    }
    return out.slice(0, 30);
  });
}


// ---- Form fields (the judge plan uses their count; the accessibility checks themselves come from a11y-run.js) ----

// Short, stable description of an element, evaluated in the page.
const DESCRIBE = `(el) => {
  if (!el || !el.tagName) return '';
  const tag = el.tagName.toLowerCase();
  const id = el.id ? '#' + el.id : '';
  const cls = [...el.classList].slice(0, 2).map((c) => '.' + c).join('');
  const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
  return tag + id + cls + (text ? ' "' + text + '"' : '');
}`;

// The text fields and selects on the page, with the colors that draw each one.
async function inputBoundaryProbe(page) {
  return page.evaluate(`(() => {
    const describe = ${DESCRIBE};
    const bgOf = (el) => { for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (c && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(c)) return c; } return 'rgb(255, 255, 255)'; };
    const fields = [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]):not([type=range]):not([type=color]):not([type=file]), select, textarea')];
    return fields.filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; }).slice(0, 30).map((el) => {
      // The visible box may be drawn by a wrapper (for example a search box with an icon and a borderless input),
      // so the field and up to three ancestors that tightly enclose it are all candidate boundaries.
      const frame = (node) => {
        const s = getComputedStyle(node);
        const sides = ['Top', 'Right', 'Bottom', 'Left'].filter((d) => parseFloat(s['border' + d + 'Width']) > 0 && s['border' + d + 'Style'] !== 'none');
        return { borders: sides.map((d) => s['border' + d + 'Color']), fill: s.backgroundColor, outerBg: bgOf(node.parentElement) };
      };
      const frames = [frame(el)];
      const fr = el.getBoundingClientRect();
      for (let n = el.parentElement, i = 0; n && n !== document.body && i < 3; n = n.parentElement, i++) {
        const r = n.getBoundingClientRect();
        if (r.height > fr.height + 32) break;
        frames.push(frame(n));
      }
      return { selector: describe(el), frames };
    });
  })()`);
}

module.exports = { waitForStableLayout, freezeMotion, CLS_INIT_SCRIPT, readCls, focusCheck, hoverCheck, hoverExempt, reducedMotionProbe, inputBoundaryProbe };
