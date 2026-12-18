'use strict';

// WCAG 2.2 Level A and AA result for a design-eval run on a mobile app's web preview, built only from measured evidence
// (axe-core in light and dark mode, the 320px narrow-phone render, text spacing, and form field boundaries). No judge is
// involved, so the result is deterministic for a given evidence file. It never changes the design verdict.

const fs = require('fs');
const path = require('path');
const { parseColor } = require('./color');

const { AXE_IGNORE, webArtifact } = require('./checks');

const REF_PATH = path.join(__dirname, '..', '..', '..', 'shared', 'references', 'wcag22-aa.json');
const IMPACTS = ['critical', 'serious', 'moderate', 'minor'];
const FAIL_ON = ['critical', 'serious'];
let cachedRef = null;

function loadWcag() {
  if (!cachedRef) cachedRef = JSON.parse(fs.readFileSync(REF_PATH, 'utf8'));
  return cachedRef;
}

// axe tags success criteria as "wcag" + digits, for example wcag143 -> 1.4.3, wcag1410 -> 1.4.10, wcag2411 -> 2.4.11.
function criteriaFromTags(tags) {
  const out = [];
  for (const t of tags || []) {
    const m = /^wcag(\d)(\d)(\d{1,2})$/.exec(t);
    if (m) out.push(`${m[1]}.${m[2]}.${m[3]}`);
  }
  return out;
}

function luminance({ r, g, b }) {
  const ch = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}
function blend(fg, bg) {
  const a = fg.a == null ? 1 : fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}
function contrast(c1, c2) {
  const [l1, l2] = [luminance(c1), luminance(c2)].sort((x, y) => y - x);
  return Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100;
}

// The best contrast any visible edge of a form field has against its surroundings: a border side or the fill of the
// field itself, or of a wrapper that tightly encloses it. Older evidence has a single frame on the field.
function fieldBoundary(f) {
  const frames = f.frames || [{ borders: f.borders, fill: f.fieldBg, outerBg: f.outerBg }];
  const parts = [];
  frames.forEach((fr, depth) => {
    const who = depth === 0 ? 'field' : 'wrapper';
    const outer = parseColor(fr.outerBg) || { r: 255, g: 255, b: 255, a: 1 };
    const solidOuter = blend(outer, { r: 255, g: 255, b: 255 });
    for (const b of fr.borders || []) { const c = parseColor(b); if (c && c.a > 0) parts.push([`${who} border`, contrast(blend(c, solidOuter), solidOuter)]); }
    const fill = parseColor(fr.fill);
    if (fill && fill.a > 0) parts.push([`${who} background`, contrast(blend(fill, solidOuter), solidOuter)]);
  });
  const best = parts.reduce((m, p) => (p[1] > m[1] ? p : m), ['no border or fill', 1]);
  return { best: best[1], via: best[0], parts };
}

function buildAccessibility(evidence) {
  const ref = loadWcag();
  const findings = new Map();
  const bestPractice = new Map();
  const missing = [];
  const add = (map, key, base, route, viewport, instances) => {
    let f = map.get(key);
    if (!f) { f = { ...base, routes: [], viewports: [], instances: [], count: 0 }; map.set(key, f); }
    if (IMPACTS.indexOf(base.impact) < IMPACTS.indexOf(f.impact)) f.impact = base.impact;
    if (!f.routes.includes(route)) f.routes.push(route);
    if (viewport && !f.viewports.includes(viewport)) f.viewports.push(viewport);
    f.count += instances.length || 1;
    for (const i of instances) if (f.instances.length < 12) f.instances.push({ route, viewport, ...i });
  };

  for (const p of evidence.screens || []) {
    if (!p.themes || !p.themes.light || p.themes.light.error) continue;
    const errs = p.collectionErrors || [];
    for (const vp of ['light', 'dark']) {
      const list = p.axe && p.axe[vp];
      if (!Array.isArray(list)) { missing.push(`${p.key} ${vp}: axe-core audit`); continue; }
      for (const v of list) {
        // Rules about the HTML page hosting the preview (its title, language, landmarks) are not part of the app.
        if (AXE_IGNORE.has(v.id)) continue;
        const scs = criteriaFromTags(v.tags);
        const realNodes = (v.nodes || []).filter((n) => !webArtifact(v.id, n));
        if ((v.nodes || []).length && !realNodes.length) continue;
        const nodes = realNodes.map((n) => ({ target: Array.isArray(n.target) ? n.target.join(' ') : n.target, detail: n.contrastRatio ? `contrast ${n.contrastRatio}:1 (${n.fgColor} on ${n.bgColor})` : (n.html || '').slice(0, 120) }));
        const base = { key: `axe:${v.id}`, rule: v.id, source: 'axe-core', title: v.help, helpUrl: v.helpUrl || null, impact: v.impact || 'minor', criteria: scs };
        if (scs.length) add(findings, base.key, base, p.key, vp, nodes);
        else if ((v.tags || []).some((t) => /^wcag2/.test(t))) add(findings, base.key, { ...base, criteria: [] }, p.key, vp, nodes);
        else add(bestPractice, base.key, base, p.key, vp, nodes);
      }
    }
    const a = p.a11y || {};
    if (p.narrow) {
      const cut = (p.narrow.overflowers || []).map((c) => ({ target: c.selector, detail: `extends to ${c.right}px of ${p.narrow.width}px` }))
        .concat((p.narrow.overlaps || []).map((o) => ({ target: o.a, detail: `"${o.aText}" overlaps "${o.bText}"` })));
      if (cut.length) add(findings, 'probe:reflow', { key: 'probe:reflow', rule: 'reflow', source: 'narrow phone at 320px', title: 'At 320px wide, content is cut off or overlaps', impact: 'serious', criteria: ['1.4.10'] }, p.key, '320px', cut);
    } else missing.push(`${p.key}: reflow at 320px`);
    if (a.textSpacing) {
      if (a.textSpacing.clippedCount > 0) add(findings, 'probe:text-spacing', { key: 'probe:text-spacing', rule: 'text-spacing', source: 'text spacing', title: 'Text is cut off when users increase text spacing', impact: 'serious', criteria: ['1.4.12'] }, p.key, 'light', a.textSpacing.clipped.map((t) => ({ target: t, detail: 'text no longer fits its box' })));
    } else missing.push(`${p.key} light: text spacing`);
    if (Array.isArray(a.inputs)) {
      for (const f of a.inputs) {
        const b = fieldBoundary(f);
        if (b.best < 3) add(findings, 'probe:field-boundary', { key: 'probe:field-boundary', rule: 'field-boundary-contrast', source: 'form field boundaries', title: 'A form field\'s outline is too faint to see where to type', impact: 'serious', criteria: ['1.4.11'] }, p.key, 'light', [{ target: f.selector, detail: `best boundary contrast ${b.best}:1 (${b.via}); needs 3:1` }]);
      }
    } else missing.push(`${p.key} light: form field boundaries`);
    for (const e of errs) if (/^a11y/.test(e.step) || e.step === 'axe' || e.step === 'narrow') missing.push(`${p.key} ${e.viewport}: ${e.step} failed (${e.error})`);
  }

  const list = [...findings.values()].sort((x, y) => IMPACTS.indexOf(x.impact) - IMPACTS.indexOf(y.impact) || x.key.localeCompare(y.key));
  const counts = Object.fromEntries(IMPACTS.map((i) => [i, list.filter((f) => f.impact === i).length]));
  const blocking = list.filter((f) => FAIL_ON.includes(f.impact));
  const criteria = ref.criteria.map((c) => {
    const fs_ = list.filter((f) => f.criteria.includes(c.id));
    const status = fs_.some((f) => FAIL_ON.includes(f.impact)) ? 'fail'
      : fs_.length ? 'issues'
        : c.automated.length ? (c.manual ? 'passed-automated-review-manually' : 'passed-automated')
          : 'manual';
    return { id: c.id, name: c.name, level: c.level, status, automated: c.automated, manual: c.manual, findings: fs_.map((f) => f.key) };
  });
  const failing = criteria.filter((c) => c.status === 'fail');
  const result = blocking.length ? 'fail' : missing.length ? 'incomplete' : 'pass';
  const unmapped = list.filter((f) => !f.criteria.length);
  return {
    standard: `${ref.standard} Level ${ref.level}`,
    source: ref.source,
    failOn: FAIL_ON,
    result,
    summary: result === 'fail'
      ? `Fails WCAG 2.2 AA automated checks: ${blocking.length} critical or serious finding(s) across ${failing.length} success criteria${unmapped.some((f) => FAIL_ON.includes(f.impact)) ? ' (some not tied to one criterion)' : ''}.`
      : result === 'incomplete'
        ? `No critical or serious finding, but ${missing.length} check(s) could not run, so the result is incomplete.`
        : `Passes WCAG 2.2 AA automated checks: no critical or serious finding. ${criteria.filter((c) => c.status === 'manual' || c.status === 'passed-automated-review-manually').length} criteria still need a manual review.`,
    counts,
    criteriaCounts: {
      total: criteria.length,
      fail: failing.length,
      issues: criteria.filter((c) => c.status === 'issues').length,
      passedAutomated: criteria.filter((c) => c.status.startsWith('passed')).length,
      manualOnly: criteria.filter((c) => c.status === 'manual').length,
    },
    criteria,
    findings: list,
    bestPractice: [...bestPractice.values()],
    coverage: { complete: missing.length === 0, missing: [...new Set(missing)] },
    probes: ref.probes,
  };
}

module.exports = { buildAccessibility, criteriaFromTags, fieldBoundary, contrast, loadWcag, FAIL_ON };
