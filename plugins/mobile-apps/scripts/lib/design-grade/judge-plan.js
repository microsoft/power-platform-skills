'use strict';

// What the design judge must answer, decided from the evidence alone, so the judge does not spend time on answers the
// evidence already settles:
//   - shared screens: the same screen seen by another user, identical apart from a few words (the user's name, a menu
//     entry). The judge answers the whole checklist once, on the first user's screen; on the others it answers only the
//     items that depend on the user, and the rest are copied.
//   - pre-filled answers: items that cannot apply to a screen, by measurement (no form fields, no destructive action,
//     not the start screen, no dark mode, no approved design direction). They are n/a unless the judge answers them.

const { judgmentIds } = require('./catalog');
const { contextOf } = require('./checks');

const PER_USER_ITEMS = ['J-01', 'J-02', 'J-03', 'J-08', 'J-09', 'J-16'];
const MAX_WORD_DIFF = 15;
const HEIGHT_TOLERANCE = 0.01;
const DESTRUCTIVE = /\b(delete|remove|discard|reject|archive|deactivate|sign out|log out|clear all)\b/i;

const pathOf = (s) => s.path || s.key.replace(/ \([^)]*\)$/, '');
const ok = (t) => t && !t.error && t.document;
const words = (t) => new Set(String((t && t.document && t.document.visibleText) || '').split(/\s+/).filter(Boolean));

function sameScreen(a, b) {
  for (const theme of ['light', 'dark']) {
    const x = a.themes[theme], y = b.themes[theme];
    if (!ok(x) || !ok(y)) { if (theme === 'light') return null; continue; }
    const hx = (x.scroll && x.scroll.scrollHeight) || x.document.scrollHeight;
    const hy = (y.scroll && y.scroll.scrollHeight) || y.document.scrollHeight;
    if (Math.abs(hx - hy) > HEIGHT_TOLERANCE * Math.max(hx, hy)) return null;
  }
  const A = words(a.themes.light), B = words(b.themes.light);
  const diff = [...A].filter((w) => !B.has(w)).concat([...B].filter((w) => !A.has(w)));
  return diff.length <= MAX_WORD_DIFF ? diff : null;
}

function sharedScreens(evidence) {
  const out = {};
  const first = new Map();
  for (const s of evidence.screens || []) {
    if (!s.role || !ok(s.themes.light)) continue;
    const reps = first.get(pathOf(s)) || [];
    const rep = reps.find((r) => sameScreen(r, s));
    if (rep) out[s.key] = { sameAs: rep.key, differs: sameScreen(rep, s).slice(0, 15) };
    else reps.push(s);
    first.set(pathOf(s), reps);
  }
  return out;
}

const NA = (why) => ({ result: 'n/a', evidence: why, prefilled: true });

function prefilledAnswers(evidence) {
  const out = {};
  const ctx = contextOf(evidence);
  const app = evidence.app || {};
  const entry = ((app.navigation || {}).entry) || null;
  const firstKey = ((evidence.screens || []).find((s) => ok(s.themes.light)) || {}).pattern;
  const design = app.design || {};
  const hasDirection = !!(design.designSystem || design.planDesign || design.aesthetic);
  for (const s of evidence.screens || []) {
    const L = s.themes.light;
    if (!ok(L)) continue;
    const a = {};
    const visitedByTask = (evidence.flows || []).some((f) => (f.role || null) === (s.role || null) && (f.steps || []).some((st) => st.path && st.path.split('?')[0] === pathOf(s)));
    if (!visitedByTask && !(L.inputs || []).length) {
      a['J-10'] = NA('No form fields on this screen as loaded, and no task visits it (measured).');
      a['J-11'] = NA('No form fields on this screen as loaded, and no task visits it (measured).');
    }
    if (s.pattern !== (entry || firstKey)) a['J-03'] = NA(`Not the app's start screen (${entry || firstKey}).`);
    if (!DESTRUCTIVE.test(L.document.visibleText || '') && !(L.controls || []).some((c) => DESTRUCTIVE.test(c.name || ''))) a['J-12'] = NA('No destructive action on this screen (measured).');
    if (!ctx.darkSupported(s)) a['J-21'] = NA('The screen does not change in dark mode (see DRK-01), so there is no dark design to judge.');
    if (!hasDirection) a['J-30'] = NA('The app has no approved design direction (no brand/design-system.md, plan Design section, or aesthetic).');
    out[s.key] = a;
  }
  return out;
}

function judgePlan(evidence, profile = 'full') {
  const ids = judgmentIds(profile);
  const prefilled = prefilledAnswers(evidence);
  for (const a of Object.values(prefilled)) for (const id of Object.keys(a)) if (!ids.includes(id)) delete a[id];
  for (const k of Object.keys(prefilled)) if (!Object.keys(prefilled[k]).length) delete prefilled[k];
  return { shared: sharedScreens(evidence), prefilled, perUserItems: PER_USER_ITEMS.filter((id) => ids.includes(id)) };
}

// The judge's answers completed with copied and pre-filled ones. A judge's own answer always wins.
function completeJudgments(evidence, judgments, profile = 'full') {
  if (!judgments || typeof judgments !== 'object' || !judgments.screens) return judgments;
  const plan = judgePlan(evidence, profile);
  const screens = {};
  const withPrefill = (key) => ({ ...(plan.prefilled[key] || {}), ...(judgments.screens[key] || {}) });
  for (const s of evidence.screens || []) if (judgments.screens[s.key] || plan.prefilled[s.key]) screens[s.key] = withPrefill(s.key);
  for (const [key, { sameAs }] of Object.entries(plan.shared)) {
    const rep = screens[sameAs];
    if (!rep) continue;
    const copied = {};
    for (const [id, ans] of Object.entries(rep)) if (!plan.perUserItems.includes(id)) copied[id] = { ...ans, copiedFrom: sameAs };
    screens[key] = { ...copied, ...withPrefill(key) };
  }
  for (const key of Object.keys(judgments.screens)) if (!screens[key]) screens[key] = judgments.screens[key];
  return { ...judgments, screens };
}

module.exports = { judgePlan, completeJudgments, sharedScreens, prefilledAnswers, PER_USER_ITEMS };
