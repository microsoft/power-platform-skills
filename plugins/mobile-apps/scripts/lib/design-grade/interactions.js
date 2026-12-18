'use strict';

// Probes for one loaded screen of a react-native-web preview. Each takes a Playwright page and returns plain data.

// The web preview draws a React Native <Text> inside a Pressable as a child of a <button>, which the browser's own
// stylesheet gives a 13.33px system font that never exists on a phone. Form controls inherit the app's type instead,
// as they do in the native app. This is the only style the collector adds to what the app renders.
const NORMALIZE_CSS = 'button, input, select, textarea { font: inherit; letter-spacing: inherit; }';
const NORMALIZE_SCRIPT = `(() => { const add = () => { if (document.getElementById('design-eval-normalize')) return; const s = document.createElement('style'); s.id = 'design-eval-normalize'; s.textContent = ${JSON.stringify(NORMALIZE_CSS)}; (document.head || document.documentElement).appendChild(s); }; if (document.documentElement) add(); document.addEventListener('DOMContentLoaded', add); })();`;

// The largest scrolling container: a ScrollView or FlatList holds the screen's content on react-native-web.
const MAIN_SCROLLER = `(() => {
  const vh = innerHeight;
  return [...document.querySelectorAll('body *')].filter((el) => {
    const s = getComputedStyle(el);
    return /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 4 && el.clientHeight >= vh * 0.3 && s.display !== 'none';
  }).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || null;
})()`;

// Waits until the element count and content height stop changing and any loading indicator is gone, at most ~8s.
async function waitForStableLayout(page) {
  await page.evaluate(async (findMain) => {
    const sample = () => {
      const main = eval(findMain);
      // A progress indicator, or a control still saying "Saving…" or "Loading...", means the screen is not done.
      const busy = document.querySelectorAll('[role="progressbar"], [aria-busy="true"]').length
        + [...document.querySelectorAll('button, [role="button"]')].filter((b) => /\w(ing|ing up)\s*(…|\.\.\.)$/.test((b.innerText || '').trim())).length;
      const imgs = [...document.images];
      return [document.getElementsByTagName('*').length, main ? main.scrollHeight : document.documentElement.scrollHeight, busy, imgs.filter((i) => i.complete).length, imgs.length].join('|');
    };
    const busyNow = () => sample().split('|')[2] !== '0';
    let last = sample(), stable = 0;
    for (let i = 0; i < 40 && (stable < 3 || busyNow()); i++) {
      await new Promise((r) => setTimeout(r, 200));
      const now = sample();
      stable = now === last ? stable + 1 : 0;
      last = now;
    }
  }, MAIN_SCROLLER).catch(() => {});
}

// Finish finite animations and park infinite ones at t=0, then return every scroller to the top.
async function freezeMotion(page) {
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      try { if (a.effect && a.effect.getTiming().iterations === Infinity) { a.pause(); a.currentTime = 0; } else a.finish(); } catch (_) { /* ignore */ }
    }
  }).catch(() => {});
  await page.waitForTimeout(250);
  await scrollMain(page, 'start');
}

async function scrollMain(page, where) {
  await page.evaluate(([findMain, to]) => {
    const main = eval(findMain);
    if (main) main.scrollTop = to === 'end' ? main.scrollHeight : 0;
    window.scrollTo(0, to === 'end' ? document.documentElement.scrollHeight : 0);
  }, [MAIN_SCROLLER, where]).catch(() => {});
  await page.waitForTimeout(where === 'end' ? 500 : 150);
}

// Scrolls through the content so lazy lists render, then back to the top.
async function scrollThrough(page) {
  await page.evaluate(async (findMain) => {
    const main = eval(findMain);
    if (!main) return;
    const step = Math.max(200, Math.floor(main.clientHeight * 0.8));
    for (let y = 0; y < Math.min(main.scrollHeight, 15000); y += step) { main.scrollTop = y; await new Promise((r) => setTimeout(r, 60)); }
    main.scrollTop = 0;
  }, MAIN_SCROLLER).catch(() => {});
}

// The viewport height that shows the whole content at once: the chrome above and below the scroller plus everything
// inside it. Used only for the full-screen screenshot; measurements use the phone's real height.
async function fullHeight(page) {
  return page.evaluate((findMain) => {
    const main = eval(findMain);
    if (!main) return Math.max(innerHeight, document.documentElement.scrollHeight);
    const r = main.getBoundingClientRect();
    return Math.round(r.top + main.scrollHeight + (innerHeight - r.bottom));
  }, MAIN_SCROLLER).catch(() => null);
}

// Scrolled to the end, content that ends up under a bar pinned to the bottom of the screen (a sticky action bar or a
// floating button) cannot be read or tapped. Returns the bars and the last content each one hides.
async function bottomProbe(page) {
  await scrollMain(page, 'end');
  const out = await page.evaluate((findMain) => {
    const main = eval(findMain);
    if (!main) return { scrolls: false, hidden: [] };
    const mr = main.getBoundingClientRect();
    const describe = (el) => `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[aria-label="${el.getAttribute('aria-label').slice(0, 30)}"]` : ''}`;
    const bars = [...document.querySelectorAll('body *')].filter((el) => {
      if (main.contains(el) || el.contains(main)) return false;
      const s = getComputedStyle(el);
      if (!/absolute|fixed|sticky/.test(s.position) || s.display === 'none' || s.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.height >= 32 && r.width >= 44 && r.top < mr.bottom - 4 && r.bottom > mr.bottom - 40 && r.top > mr.top + mr.height * 0.4
        && !!el.querySelector('button, [role="button"], a[href], input');
    }).filter((el, i, arr) => !arr.some((o) => o !== el && o.contains(el)));
    const hidden = [];
    for (const bar of bars.slice(0, 4)) {
      const br = bar.getBoundingClientRect();
      const under = [...main.querySelectorAll('*')].filter((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return false;
        const t = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue.trim()).join(' ');
        const control = el.matches('button, [role="button"], a[href], input, textarea');
        return (t || control) && r.bottom > br.top + 4 && r.top < br.bottom && r.right > br.left && r.left < br.right;
      });
      if (under.length) hidden.push({ bar: describe(bar), barTop: Math.round(br.top), barHeight: Math.round(br.height), items: under.slice(0, 5).map((el) => ({ text: (el.innerText || el.getAttribute('aria-label') || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 50), bottom: Math.round(el.getBoundingClientRect().bottom) })), count: under.length });
    }
    return { scrolls: main.scrollHeight > main.clientHeight + 4, bars: bars.length, hidden };
  }, MAIN_SCROLLER).catch((e) => ({ error: String(e.message).split('\n')[0] }));
  await scrollMain(page, 'start');
  return out;
}

const PRESS_PROPS = ['backgroundColor', 'opacity', 'transform', 'color', 'boxShadow', 'borderTopColor', 'filter'];
// A control should visibly react while a finger is on it. For up to six controls above the fold: press, read the
// styles of the control and its first descendants, slide off without releasing on it (so nothing is activated), and
// compare. The screen must still be the same afterwards; otherwise the probe is abandoned and reported.
async function pressedProbe(page, { max = 6 } = {}) {
  const startUrl = page.url();
  const targets = await page.evaluate(({ props, max: limit }) => {
    const sel = 'button, [role="button"], a[href]';
    const vh = innerHeight;
    const seen = [];
    const snap = (el) => [el, ...el.querySelectorAll('*')].slice(0, 8).map((e) => { const s = getComputedStyle(e); return props.map((p) => s[p]).join('|'); }).join('||');
    window.__dgPress = [];
    for (const el of document.querySelectorAll(sel)) {
      if (el.closest('[role="tablist"]') || el.disabled) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.height < 24 || r.top < 0 || r.bottom > vh) continue;
      if (seen.some((s) => s.contains(el) || el.contains(s))) continue;
      seen.push(el);
      window.__dgPress.push({ el, before: snap(el) });
      if (seen.length >= limit) break;
    }
    return window.__dgPress.map(({ el }) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: (el.getAttribute('aria-label') || el.innerText || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40) }; });
  }, { props: PRESS_PROPS, max }).catch(() => []);
  const results = [];
  for (const [i, t] of targets.entries()) {
    await page.mouse.move(t.x, t.y);
    await page.mouse.down();
    await page.waitForTimeout(140);
    const changed = await page.evaluate(({ i: n, props }) => {
      const rec = window.__dgPress[n];
      const snap = (el) => [el, ...el.querySelectorAll('*')].slice(0, 8).map((e) => { const s = getComputedStyle(e); return props.map((p) => s[p]).join('|'); }).join('||');
      return rec ? snap(rec.el) !== rec.before : null;
    }, { i, props: PRESS_PROPS }).catch(() => null);
    await page.mouse.move(2, 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(120);
    results.push({ label: t.label, changed });
    if (page.url() !== startUrl) return { results, aborted: 'the screen changed during the probe' };
  }
  return { results };
}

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

// Short, stable description of an element, evaluated in the page.
const DESCRIBE = `(el) => {
  if (!el || !el.tagName) return '';
  const tag = el.tagName.toLowerCase();
  const id = el.id ? '#' + el.id : '';
  const cls = [...el.classList].slice(0, 2).map((c) => '.' + c).join('');
  const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
  return tag + id + cls + (text ? ' "' + text + '"' : '');
}`;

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

module.exports = { NORMALIZE_CSS, NORMALIZE_SCRIPT, MAIN_SCROLLER, waitForStableLayout, freezeMotion, scrollMain, scrollThrough, fullHeight, bottomProbe, pressedProbe, reducedMotionProbe, textSpacingProbe, inputBoundaryProbe, reflowProbe, TEXT_SPACING_CSS };
