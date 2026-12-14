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
    if (seen.has(r.idx)) break;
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


// ---- WCAG probes: what axe-core cannot check in a static scan ----

// Short, stable description of an element, evaluated in the page.
const DESCRIBE = `(el) => {
  if (!el || !el.tagName) return '';
  const tag = el.tagName.toLowerCase();
  const id = el.id ? '#' + el.id : '';
  const cls = [...el.classList].slice(0, 2).map((c) => '.' + c).join('');
  const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
  return tag + id + cls + (text ? ' "' + text + '"' : '');
}`;

// WCAG 2.1.1 / 2.1.2 / 2.4.11: Tab through the page. Records how many elements focus reached, whether it reached the
// end, a keyboard trap (focus cycling among a few elements before the end), and focused elements entirely hidden
// behind a fixed or sticky element.
async function keyboardProbe(page, { maxTabs = 60 } = {}) {
  const focusable = await page.evaluate(() => {
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    window.scrollTo(0, 0);
    const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
    return [...document.querySelectorAll(sel)].filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden'; }).length;
  });
  const seq = [];
  const obscured = [];
  let reachedEnd = false;
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(30);
    const r = await page.evaluate(`(() => {
      const describe = ${DESCRIBE};
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return { key: null };
      if (!el.__dgKey) { window.__dgKeyN = (window.__dgKeyN || 0) + 1; el.__dgKey = window.__dgKeyN; }
      const rect = el.getBoundingClientRect();
      let coveredBy = null;
      const pts = [[0.5, 0.5], [0.15, 0.2], [0.85, 0.2], [0.15, 0.8], [0.85, 0.8]].map(([fx, fy]) => [rect.left + rect.width * fx, rect.top + rect.height * fy]);
      let inView = 0, hidden = 0, by = null;
      for (const [x, y] of pts) {
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        inView++;
        const top = document.elementFromPoint(x, y);
        if (!top || el.contains(top) || top.contains(el)) continue;
        let n = top, fixed = null;
        while (n && n !== document.body) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') { fixed = n; break; } n = n.parentElement; }
        if (fixed && !fixed.contains(el)) { hidden++; by = fixed; }
      }
      if (inView > 0 && hidden === inView) coveredBy = describe(by);
      return { key: el.__dgKey, selector: describe(el), coveredBy };
    })()`);
    if (r.key === null) { if (seq.length) { reachedEnd = true; break; } continue; }
    seq.push(r.key);
    if (r.coveredBy && !obscured.some((o) => o.selector === r.selector)) obscured.push({ selector: r.selector, coveredBy: r.coveredBy });
    if (seq.length > 1 && r.key === seq[0] && new Set(seq).size >= Math.min(focusable, 3)) { reachedEnd = true; break; }
  }
  const distinct = new Set(seq).size;
  // A trap: focus never got back out, and the last dozen presses cycled among at most three elements
  // while the page has more focusable elements than that.
  const tail = seq.slice(-12);
  const trap = !reachedEnd && seq.length >= 12 && new Set(tail).size <= 3 && focusable > new Set(tail).size
    ? { cycle: new Set(tail).size, focusable }
    : null;
  await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); window.scrollTo(0, 0); });
  return { tabs: seq.length, distinct, focusable, reachedEnd, trap, obscured: obscured.slice(0, 10) };
}

// WCAG 1.4.12: apply the success criterion's text spacing and list text that becomes clipped.
const TEXT_SPACING_CSS = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';
async function textSpacingProbe(page) {
  const clipped = () => page.evaluate(`(() => {
    const describe = ${DESCRIBE};
    const out = {};
    for (const el of [...document.querySelectorAll('body *')].slice(0, 4000)) {
      const s = getComputedStyle(el);
      const clipsX = /hidden|clip/.test(s.overflowX), clipsY = /hidden|clip/.test(s.overflowY);
      if (!clipsX && !clipsY) continue;
      if (!(el.innerText || '').trim()) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || s.visibility === 'hidden') continue;
      if ((clipsY && el.scrollHeight > el.clientHeight + 2) || (clipsX && el.scrollWidth > el.clientWidth + 2)) {
        if (!el.__dgClipKey) { window.__dgClipN = (window.__dgClipN || 0) + 1; el.__dgClipKey = 'c' + window.__dgClipN; }
        out[el.__dgClipKey] = describe(el);
      }
    }
    return out;
  })()`);
  const before = await clipped();
  await page.evaluate((css) => { const st = document.createElement('style'); st.id = 'dg-text-spacing'; st.textContent = css; document.head.appendChild(st); }, TEXT_SPACING_CSS);
  await page.waitForTimeout(150);
  const after = await clipped();
  await page.evaluate(() => { const st = document.getElementById('dg-text-spacing'); if (st) st.remove(); });
  await page.waitForTimeout(100);
  const newly = Object.keys(after).filter((k) => !before[k]).map((k) => after[k]);
  return { clipped: newly.slice(0, 10), clippedCount: newly.length };
}

// WCAG 1.4.11 (form fields): the colors that make each text field or select visible, against what surrounds it.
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

// WCAG 1.4.10: at 320 CSS px wide the page must not scroll sideways (data tables may scroll inside their own container).
async function reflowProbe(page) {
  return page.evaluate(`(() => {
    const describe = ${DESCRIBE};
    const vw = document.documentElement.clientWidth;
    const sw = document.documentElement.scrollWidth;
    const scrollsInside = (el) => { for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if (/auto|scroll|hidden|clip/.test(o)) return true; } return false; };
    const culprits = [];
    if (sw > vw + 1) {
      for (const el of document.querySelectorAll('body *')) {
        const r = el.getBoundingClientRect();
        if (r.right > vw + 1 && r.width > 0 && !scrollsInside(el)) {
          if (culprits.some((c) => c.el.contains(el))) continue;
          culprits.push({ el, selector: describe(el), right: Math.round(r.right), inTable: !!el.closest('table') });
          if (culprits.length >= 8) break;
        }
      }
    }
    return { width: vw, scrollWidth: sw, overflow: sw > vw + 1, culprits: culprits.map(({ el, ...c }) => c) };
  })()`);
}

module.exports = { waitForStableLayout, freezeMotion, CLS_INIT_SCRIPT, readCls, focusCheck, hoverCheck, hoverExempt, reducedMotionProbe, keyboardProbe, textSpacingProbe, inputBoundaryProbe, reflowProbe, TEXT_SPACING_CSS };
