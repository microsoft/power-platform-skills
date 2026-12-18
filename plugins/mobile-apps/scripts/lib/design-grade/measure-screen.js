'use strict';

// Runs inside the page via page.evaluate and must be fully self-contained. Collects raw, deterministic facts about one
// screen of a React Native app rendered by react-native-web (Tamagui text is a <span>, a Pressable a <button> or a
// focusable <div>, icons are glyphs of an icon font, scrolling happens inside a ScrollView <div>, not the document).
// All interpretation happens in checks.js.
function measureScreen() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const doc = document.documentElement;
  const LIMIT = 30000;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK', 'HEAD', 'TITLE', 'BR']);
  const ICON_FONT = /ionicons|material|feather|fontawesome|font awesome|antdesign|entypo|evilicons|foundation|octicons|simple-line|zocial|lucide|icomoon|glyph/i;
  const PUA = /^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\s]+$/u;
  const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
  const px = (v) => parseFloat(v) || 0;

  const styles = new Map();
  const cs = (el) => { let s = styles.get(el); if (!s) { s = getComputedStyle(el); styles.set(el, s); } return s; };
  function cssPath(el) {
    const parts = [];
    let e = el;
    for (let i = 0; e && e.nodeType === 1 && i < 5; i++) {
      let p = e.tagName.toLowerCase();
      const role = e.getAttribute('role');
      const label = e.getAttribute('aria-label');
      if (e.id && !/^\d|[:]/.test(e.id)) { parts.unshift(`${p}#${CSS.escape(e.id)}`); break; }
      if (role) p += `[role="${role}"]`;
      if (label) { p += `[aria-label="${label.replace(/"/g, '\\"').slice(0, 40)}"]`; parts.unshift(p); break; }
      const parent = e.parentElement;
      if (parent) {
        const sib = [...parent.children].filter((s) => s.tagName === e.tagName);
        if (sib.length > 1) p += `:nth-of-type(${sib.indexOf(e) + 1})`;
      }
      parts.unshift(p);
      e = parent;
    }
    return parts.join(' > ');
  }
  function isVisible(el) {
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const s = cs(el);
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  const effectiveOpacity = (el) => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= parseFloat(cs(e).opacity); return o; };
  const directText = (el) => { let t = ''; for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue; return t.replace(/\s+/g, ' ').trim(); };
  const isIconGlyph = (el, text) => ICON_FONT.test(cs(el).fontFamily) || (text && PUA.test(text));
  function textRect(el) {
    let rect = null;
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.nodeValue.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      rect = rect ? { left: Math.min(rect.left, r.left), top: Math.min(rect.top, r.top), right: Math.max(rect.right, r.right), bottom: Math.max(rect.bottom, r.bottom) } : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
    return rect;
  }
  const effectiveBg = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const b = cs(e).backgroundColor;
      if (b && !/rgba\(0, 0, 0, 0\)|transparent/.test(b)) return b;
    }
    return 'rgb(255, 255, 255)';
  };
  const primaryFamily = (ff) => (ff || '').split(',')[0].trim().replace(/^["']|["']$/g, '');

  const all = [...document.body.querySelectorAll('*')].filter((el) => !SKIP.has(el.tagName) && !el.closest('svg *'));
  const truncated = all.length > LIMIT;
  const els = all.slice(0, LIMIT);
  const visible = els.filter(isVisible);

  // ---------- Screen structure: the main scroller, the top chrome above it, and the tab bar ----------
  const scrollers = visible.filter((el) => /(auto|scroll)/.test(cs(el).overflowY) && el.scrollHeight > el.clientHeight + 4 && el.clientHeight >= vh * 0.3)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight);
  const main = scrollers[0] || null;
  const tablist = visible.find((el) => el.getAttribute('role') === 'tablist' && el.getBoundingClientRect().top > vh * 0.6) || null;
  const tabBar = tablist ? (() => {
    const r = tablist.getBoundingClientRect();
    const items = [...tablist.querySelectorAll('[role="tab"]')].filter(isVisible).map((t) => {
      const label = [...t.querySelectorAll('*')].map((x) => directText(x)).filter((x) => x && !isIconGlyph(t, x) && !PUA.test(x)).join(' ').trim();
      const labelEl = [...t.querySelectorAll('*')].find((x) => directText(x) && !PUA.test(directText(x)));
      return { text: label.slice(0, 40), name: (t.getAttribute('aria-label') || label).slice(0, 40), selected: t.getAttribute('aria-selected') === 'true', href: t.getAttribute('href'), color: labelEl ? cs(labelEl).color : null, fontSize: labelEl ? round(px(cs(labelEl).fontSize)) : null, width: Math.round(t.getBoundingClientRect().width), height: Math.round(t.getBoundingClientRect().height) };
    });
    return { top: Math.round(r.top), height: Math.round(r.height), bg: effectiveBg(tablist), items };
  })() : null;
  const scroll = main ? (() => {
    const r = main.getBoundingClientRect();
    return { selector: cssPath(main), top: Math.round(r.top), bottom: Math.round(r.bottom), clientHeight: main.clientHeight, scrollHeight: main.scrollHeight, scrollTop: Math.round(main.scrollTop) };
  })() : null;

  // ---------- Text ----------
  const textBlocks = [];
  const blockEls = [];
  const visibleTextParts = [];
  const icons = [];
  const CLIP = /hidden|clip/;
  function clipped(el, s, r, tr) {
    if (r.width <= 2 || r.height <= 2) return false;
    if (s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none')) return false;
    if ((CLIP.test(s.overflowX) || CLIP.test(s.overflowY)) && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) return true;
    if (!tr) return false;
    for (let e = el.parentElement, d = 0; e && e !== document.body && d < 4; e = e.parentElement, d++) {
      const ps = cs(e);
      const cx = CLIP.test(ps.overflowX), cy = CLIP.test(ps.overflowY);
      if (!cx && !cy) continue;
      if (/(auto|scroll)/.test(ps.overflowY) || /(auto|scroll)/.test(ps.overflowX)) return false;
      if (ps.textOverflow === 'ellipsis' || (ps.webkitLineClamp && ps.webkitLineClamp !== 'none')) return false;
      const b = e.getBoundingClientRect();
      if (b.width <= 2 || b.height <= 2) return false;
      if (!(tr.right > b.left && tr.left < b.right && tr.bottom > b.top && tr.top < b.bottom)) return false;
      return (cx && (tr.right > b.right + 2 || tr.left < b.left - 2)) || (cy && (tr.bottom > b.bottom + 2 || tr.top < b.top - 2));
    }
    return false;
  }
  for (const el of visible) {
    const text = directText(el);
    if (!text) continue;
    const s = cs(el);
    const r = el.getBoundingClientRect();
    if (isIconGlyph(el, text)) {
      icons.push({ selector: cssPath(el), size: round(px(s.fontSize)), color: s.color, family: primaryFamily(s.fontFamily), top: Math.round(r.top) });
      continue;
    }
    visibleTextParts.push(text);
    if (el.closest('[aria-hidden="true"]')) continue;
    const fontSize = px(s.fontSize);
    const lh = s.lineHeight === 'normal' ? fontSize * 1.2 : px(s.lineHeight);
    // The text as drawn: an ellipsis or an overflow-hidden container cuts the run short of its full width.
    let tr = textRect(el);
    for (let e = el, d = 0; tr && e && e !== document.body && d < 4; e = e.parentElement, d++) {
      const es = cs(e);
      if (!CLIP.test(es.overflowX) && !CLIP.test(es.overflowY)) continue;
      const b = e.getBoundingClientRect();
      tr = { left: Math.max(tr.left, b.left), top: Math.max(tr.top, b.top), right: Math.min(tr.right, b.right), bottom: Math.min(tr.bottom, b.bottom) };
      if (tr.right <= tr.left || tr.bottom <= tr.top) tr = null;
    }
    blockEls.push(el);
    textBlocks.push({
      selector: cssPath(el),
      text: text.slice(0, 80),
      textLength: (el.innerText || text).replace(/\s+/g, ' ').trim().length,
      fontSize: round(fontSize),
      fontWeight: s.fontWeight,
      fontFamily: primaryFamily(s.fontFamily),
      lineHeightRatio: round(lh / (fontSize || 1), 2),
      lines: Math.max(1, Math.round((tr ? tr.bottom - tr.top : r.height) / (lh || 1))),
      color: s.color,
      bg: effectiveBg(el),
      opacity: round(effectiveOpacity(el), 2),
      top: Math.round(r.top),
      aboveFold: r.top < vh && r.bottom > 0,
      rect: tr,
      inTabBar: !!(tablist && tablist.contains(el)),
      scrollCtx: (() => { const sc = scrollers.find((x) => x.contains(el)); return sc ? scrollers.indexOf(sc) : -1; })(),
      inControl: !!el.closest('button, a[href], [role="button"], [role="link"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"]'),
      isHeading: /^H[1-6]$/.test(el.tagName) || !!el.closest('h1,h2,h3,h4,h5,h6,[role="heading"]'),
      isPlaceholder: false,
      clipped: clipped(el, s, r, textRect(el)),
    });
  }

  // ---------- Overlapping text ----------
  const overlaps = [];
  const idx = textBlocks.map((b, i) => i).filter((i) => textBlocks[i].rect && textBlocks[i].opacity >= 0.5 && textBlocks[i].text.length >= 2).slice(0, 1500);
  for (let x = 0; x < idx.length && overlaps.length < 20; x++) {
    for (let y = x + 1; y < idx.length && overlaps.length < 20; y++) {
      const a = textBlocks[idx[x]], b = textBlocks[idx[y]];
      const ea = blockEls[idx[x]], eb = blockEls[idx[y]];
      if (ea.contains(eb) || eb.contains(ea)) continue;
      // Text inside a scroller and text outside it (or in another scroller) only meet where the scroller clips them.
      if (a.scrollCtx !== b.scrollCtx) continue;
      const ix = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const iy = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (ix <= 0 || iy <= 0) continue;
      const inter = ix * iy;
      const minArea = Math.min((a.rect.right - a.rect.left) * (a.rect.bottom - a.rect.top), (b.rect.right - b.rect.left) * (b.rect.bottom - b.rect.top));
      if (inter >= 40 && inter / minArea >= 0.3) overlaps.push({ a: a.selector, b: b.selector, aText: a.text.slice(0, 40), bText: b.text.slice(0, 40), ratio: round(inter / minArea, 2), aboveFold: Math.min(a.rect.top, b.rect.top) < vh });
    }
  }

  // ---------- Content wider than the phone ----------
  // A row wider than the screen inside a vertical ScrollView is cut off (overflow-x hidden), not scrolled, so only an
  // intentional horizontal scroller excuses it. Elements entirely off screen (a closed drawer) are not counted.
  const overflowers = [];
  // Text truncated on purpose (an ancestor with an ellipsis or a line clamp) is drawn shorter than its box.
  const truncatedText = (el) => { for (let e = el, d = 0; e && e !== document.body && d < 4; e = e.parentElement, d++) { const s = cs(e); if (s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none')) return true; } return false; };
  const scrollsInside = (el) => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) if (/auto|scroll/.test(cs(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && !(/(auto|scroll)/.test(cs(e).overflowY) && e.clientWidth >= vw - 2)) return true; return false; };
  for (const el of visible) {
    const r = el.getBoundingClientRect();
    if (r.right <= vw + 1 || r.left >= vw - 1 || r.width < 8 || cs(el).position === 'fixed' || scrollsInside(el) || truncatedText(el)) continue;
    if (overflowers.some((o) => o.el.contains(el))) continue;
    overflowers.push({ el, selector: cssPath(el), right: Math.round(r.right), width: Math.round(r.width), text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40) });
    if (overflowers.length >= 10) break;
  }

  // ---------- Controls ----------
  const CONTROL = 'button, a[href], input, textarea, select, [role="button"], [role="link"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="slider"], [tabindex="0"]';
  const nameOf = (el) => {
    const label = el.getAttribute('aria-label');
    if (label && label.trim()) return label.trim();
    const by = el.getAttribute('aria-labelledby');
    if (by) { const t = by.split(/\s+/).map((id) => (document.getElementById(id) || {}).innerText || '').join(' ').trim(); if (t) return t; }
    const parts = [];
    for (const n of el.querySelectorAll('*')) { const t = directText(n); if (t && !isIconGlyph(n, t)) parts.push(t); }
    const own = directText(el);
    if (own && !isIconGlyph(el, own)) parts.unshift(own);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  };
  const isChromatic = (c) => {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(c || '');
    if (!m || (m[4] !== undefined && +m[4] < 0.5)) return false;
    const [r, g, b] = [+m[1] / 255, +m[2] / 255, +m[3] / 255];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const sat = max === min ? 0 : (l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min));
    return sat >= 0.35 && l > 0.12 && l < 0.9;
  };
  const fillOf = (el) => {
    // The visible fill of a control is often on its first child (RN-web Pressable wraps the styled view).
    for (const e of [el, ...el.querySelectorAll(':scope > *, :scope > * > *')].slice(0, 6)) {
      const r = e.getBoundingClientRect();
      const b = cs(e).backgroundColor;
      const er = el.getBoundingClientRect();
      if (b && !/rgba\(0, 0, 0, 0\)|transparent/.test(b) && r.width >= er.width * 0.6 && r.height >= er.height * 0.6) return b;
    }
    return null;
  };
  const controlEls = visible.filter((el) => el.matches(CONTROL) && !(el.getAttribute('tabindex') === '0' && !el.matches('button, a[href], input, textarea, select, [role]') && cs(el).cursor !== 'pointer'));
  const controls = controlEls.slice(0, 400).map((el) => {
    const r = el.getBoundingClientRect();
    const name = nameOf(el);
    const fill = fillOf(el);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || ({ button: 'button', a: 'link', input: 'textbox', textarea: 'textbox', select: 'combobox' })[tag] || null;
    const hasIcon = !!el.querySelector('svg') || [...el.querySelectorAll('*')].some((n) => { const t = directText(n); return t && isIconGlyph(n, t); });
    const visibleWords = [...el.querySelectorAll('*')].map((n) => directText(n)).filter((t) => t && !PUA.test(t)).join(' ').trim();
    // react-native-web draws a Pressable's hitSlop as an empty, absolutely positioned child that reaches past the control.
    let eff = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    for (const c of [...el.querySelectorAll(':scope > *')].slice(0, 6)) {
      if (cs(c).position !== 'absolute' || (c.innerText || '').trim()) continue;
      const cr = c.getBoundingClientRect();
      eff = { left: Math.min(eff.left, cr.left), top: Math.min(eff.top, cr.top), right: Math.max(eff.right, cr.right), bottom: Math.max(eff.bottom, cr.bottom) };
    }
    return {
      selector: cssPath(el),
      tag, role,
      targetWidth: Math.round(eff.right - eff.left), targetHeight: Math.round(eff.bottom - eff.top),
      explicitRole: !!el.getAttribute('role') || ['button', 'a', 'input', 'textarea', 'select'].includes(tag),
      name: name.slice(0, 80),
      visibleText: visibleWords.slice(0, 80),
      iconOnly: hasIcon && !visibleWords,
      width: Math.round(r.width), height: Math.round(r.height),
      top: Math.round(r.top), left: Math.round(r.left),
      aboveFold: r.top < vh && r.bottom > 0,
      fill, filled: isChromatic(fill),
      inTabBar: !!(tablist && tablist.contains(el)),
      inScroll: !!(main && main.contains(el)),
      nestedIn: (() => { const p = el.parentElement && el.parentElement.closest(CONTROL); return p && controlEls.includes(p) ? cssPath(p) : null; })(),
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
    };
  });

  // ---------- Form fields ----------
  const labelFor = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria;
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return l.innerText.trim(); }
    const by = el.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map((id) => (document.getElementById(id) || {}).innerText || '').join(' ').trim();
    return '';
  };
  // The visible text label just above a field (within 40px, overlapping it horizontally), which React Native forms often
  // use instead of a linked label.
  const labelAbove = (el) => {
    const r = el.getBoundingClientRect();
    let best = null;
    textBlocks.forEach((b, i) => {
      const tr = b.rect;
      if (!tr || blockEls[i].closest('button, [role="button"]')) return;
      const gap = r.top - tr.bottom;
      if (gap < -2 || gap > 40 || tr.right < r.left || tr.left > r.right) return;
      if (!best || gap < best.gap) best = { gap, text: b.text };
    });
    return best ? best.text.slice(0, 80) : '';
  };
  const inputs = visible.filter((el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'hidden' && !['checkbox', 'radio', 'button', 'submit', 'range', 'file', 'color'].includes(el.type)).map((el) => ({
    labelAbove: labelAbove(el),
    selector: cssPath(el), tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || null, inputMode: el.getAttribute('inputmode') || null,
    autoComplete: el.getAttribute('autocomplete') || null, label: labelFor(el).slice(0, 80), placeholder: (el.getAttribute('placeholder') || '').slice(0, 80),
    height: Math.round(el.getBoundingClientRect().height), top: Math.round(el.getBoundingClientRect().top),
  }));

  // ---------- Headings ----------
  const headings = visible.filter((el) => /^H[1-6]$/.test(el.tagName) || el.getAttribute('role') === 'heading').map((h) => ({
    level: /^H[1-6]$/.test(h.tagName) ? +h.tagName[1] : +(h.getAttribute('aria-level') || 2),
    text: (h.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    fontSize: round(px(cs(h).fontSize)),
    fontWeight: cs(h).fontWeight,
    fontFamily: primaryFamily(cs(h).fontFamily),
    top: Math.round(h.getBoundingClientRect().top), left: Math.round(h.getBoundingClientRect().left),
    selector: cssPath(h),
  }));

  // ---------- Fonts ----------
  const faces = [];
  if (document.fonts) document.fonts.forEach((f) => faces.push({ family: f.family.replace(/^["']|["']$/g, ''), status: f.status, weight: f.weight, style: f.style }));
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const families = [...new Set(textBlocks.map((t) => t.fontFamily).concat(headings.map((h) => h.fontFamily)))];
  const availability = {};
  for (const fam of families) {
    const probe = (generic) => { ctx.font = `48px ${generic}`; const base = ctx.measureText('mmmmmmmmmmlliWWWQ@#').width; ctx.font = `48px "${fam}", ${generic}`; return ctx.measureText('mmmmmmmmmmlliWWWQ@#').width !== base; };
    availability[fam] = probe('monospace') || probe('serif') || probe('sans-serif');
  }
  const toWeight = (v) => ({ normal: 400, bold: 700 }[v] || Number(v));
  const loaded = faces.filter((f) => f.status === 'loaded');
  const syntheticWeights = [];
  for (const b of textBlocks.filter((t) => t.isHeading || toWeight(t.fontWeight) >= 600)) {
    const fam = loaded.filter((f) => f.family === b.fontFamily);
    const w = toWeight(b.fontWeight);
    if (fam.length && !fam.some((f) => { const [lo, hi = lo] = String(f.weight).split(/\s+/).map(toWeight); return w >= lo && w <= hi; })) syntheticWeights.push({ selector: b.selector, family: b.fontFamily, weight: w, text: b.text.slice(0, 40) });
    if (syntheticWeights.length >= 10) break;
  }

  // ---------- Colors, fold colors by area, spacing, radii, shadows ----------
  const colors = {};
  const addColor = (c, w = 1) => { if (c) colors[c] = (colors[c] || 0) + w; };
  const foldFills = {};
  const spacing = {};
  const radii = {};
  const shadows = {};
  let animationEls = 0, transitionEls = 0;
  for (const el of visible) {
    // The tab bar is drawn by the navigation library; its paddings and colors are judged separately (FIT-03).
    if (tablist && tablist.contains(el)) continue;
    const s = cs(el);
    const r = el.getBoundingClientRect();
    const t = directText(el);
    if (t && !isIconGlyph(el, t)) addColor(s.color);
    const bg = s.backgroundColor;
    if (bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) addColor(bg);
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) if (px(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== 'none') addColor(s[`border${side}Color`]);
    for (const prop of ['marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'rowGap', 'columnGap']) {
      const v = px(s[prop]);
      if (v > 0 && v <= 200) { const k = String(Math.round(v * 2) / 2); spacing[k] = (spacing[k] || 0) + 1; }
    }
    for (const corner of ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius']) {
      const v = s[corner];
      if (v && v !== '0px') { const k = v.includes('%') || px(v) >= Math.min(r.width, r.height) / 2 - 0.5 ? 'pill' : String(Math.round(px(v))); radii[k] = (radii[k] || 0) + 1; }
    }
    if (s.boxShadow && s.boxShadow !== 'none') shadows[s.boxShadow] = (shadows[s.boxShadow] || 0) + 1;
    if (s.animationName !== 'none' && s.animationDuration.split(',').some((d) => parseFloat(d) > 0)) animationEls++;
    if (s.transitionDuration.split(',').some((d) => parseFloat(d) > 0)) transitionEls++;
  }

  // What the first screen visibly shows, by area: the background under each point of a 24x48 grid (the topmost
  // element's own or inherited fill), so layers covered by other layers do not count.
  const GX = 24, GY = 48;
  for (let gy = 0; gy < GY; gy++) {
    for (let gx = 0; gx < GX; gx++) {
      const x = (gx + 0.5) * (vw / GX), y = (gy + 0.5) * (vh / GY);
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit.tagName === 'IMG' || cs(hit).backgroundImage !== 'none') continue;
      const c = effectiveBg(hit);
      foldFills[c] = (foldFills[c] || 0) + Math.round((vw / GX) * (vh / GY));
    }
  }

  // ---------- Images (RN-web Image is a div with a background image plus a hidden <img>) ----------
  const images = [];
  for (const el of visible) {
    const s = cs(el);
    const r = el.getBoundingClientRect();
    if (el.tagName === 'IMG') {
      images.push({ selector: cssPath(el), kind: 'img', src: (el.currentSrc || el.src || '').slice(0, 300), alt: el.getAttribute('alt'), complete: el.complete, naturalWidth: el.naturalWidth, naturalHeight: el.naturalHeight, renderedWidth: round(r.width), renderedHeight: round(r.height), objectFit: s.objectFit, aboveFold: r.top < vh });
    } else if (s.backgroundImage && /url\(/.test(s.backgroundImage) && r.width >= 16 && r.height >= 16) {
      const m = /url\(["']?([^"')]+)["']?\)/.exec(s.backgroundImage);
      const img = el.parentElement && el.parentElement.querySelector('img');
      images.push({ selector: cssPath(el), kind: 'background', src: (m ? m[1] : '').slice(0, 300), alt: (el.parentElement && el.parentElement.getAttribute('aria-label')) || (img && img.getAttribute('alt')) || null, complete: img ? img.complete : true, naturalWidth: img ? img.naturalWidth : null, naturalHeight: img ? img.naturalHeight : null, renderedWidth: round(r.width), renderedHeight: round(r.height), objectFit: s.backgroundSize, aboveFold: r.top < vh });
    }
    if (images.length >= 60) break;
  }

  // ---------- Overlays pinned to the bottom of the screen (sticky action bars, floating buttons) ----------
  const bottomOverlays = visible.filter((el) => {
    const s = cs(el);
    if (s.position !== 'absolute' && s.position !== 'fixed' && s.position !== 'sticky') return false;
    if (tablist && (tablist.contains(el) || el.contains(tablist))) return false;
    const r = el.getBoundingClientRect();
    const floor = tabBar ? tabBar.top : vh;
    return r.bottom >= floor - 24 && r.bottom <= floor + 2 && r.top > vh * 0.45 && r.height >= 32 && r.width >= 44 && r.height < vh * 0.5
      && !!el.querySelector('button, [role="button"], a[href], input');
  }).filter((el, i, arr) => !arr.some((o) => o !== el && o.contains(el))).slice(0, 5)
    .map((el) => ({ selector: cssPath(el), top: Math.round(el.getBoundingClientRect().top), height: Math.round(el.getBoundingClientRect().height), width: Math.round(el.getBoundingClientRect().width) }));

  // ---------- Loading, error and blank-screen signals ----------
  const text = visibleTextParts.join('\n');
  const progress = visible.filter((el) => el.getAttribute('role') === 'progressbar' || el.getAttribute('aria-busy') === 'true').map((el) => {
    const r = el.getBoundingClientRect();
    return { selector: cssPath(el), width: Math.round(r.width), height: Math.round(r.height), centered: Math.abs((r.left + r.right) / 2 - vw / 2) < 40 };
  }).slice(0, 5);

  const firstHeading = headings.find((h) => h.top >= 0 && h.top < vh * 0.4) || null;
  return {
    viewport: { width: vw, height: vh },
    document: {
      title: document.title, lang: doc.getAttribute('lang'), scrollWidth: doc.scrollWidth, scrollHeight: doc.scrollHeight,
      visibleText: text.slice(0, 100000), words: text.split(/\s+/).filter((w) => w.length > 1).length,
      bodyBg: effectiveBg(document.body),
      screenBg: (() => { const c = main || document.elementFromPoint(vw / 2, vh / 2); return c ? effectiveBg(c) : effectiveBg(document.body); })(),
    },
    coverage: { elements: all.length, measured: els.length, truncated, iframes: all.filter((el) => el.tagName === 'IFRAME').length },
    scroll, tabBar, bottomOverlays,
    topChrome: main ? Math.round(main.getBoundingClientRect().top) : null,
    textBlocks: textBlocks.map(({ rect, ...rest }) => rest),
    icons: icons.slice(0, 80),
    overlaps,
    overflowers: overflowers.map(({ el, ...o }) => o),
    controls, inputs, headings, firstHeading,
    fonts: { faces, availability, syntheticWeights },
    colors, foldFills, spacing, radii, shadows,
    motion: { animationEls, transitionEls },
    images,
    progress,
  };
}

module.exports = { measureScreen };
