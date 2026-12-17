'use strict';

// What the design judge must answer, decided from the evidence alone, so the judge does not spend time on answers the
// evidence already settles:
//   - shared pages: the same page seen by another user, identical apart from the menu (for example the home page as a
//     visitor and as a customer). The judge answers the whole checklist once, on the first user's page; on the others
//     it answers only the items that depend on the menu or the user, and the rest are copied.
//   - pre-filled answers: items that cannot apply to a page, by measurement (no form fields, no imagery, fewer than
//     three menu links, a single-page site). They are n/a unless the judge answers them, for example when a task
//     screenshot shows a form the loaded page does not.

const { judgmentIds } = require('./catalog');

// Items that depend on the menu, the header, or who the user is.
const PER_USER_ITEMS = ['J-02', 'J-13', 'J-14', 'J-15', 'J-18', 'J-21', 'J-29'];
// Two users' copies of a page are the same page when their visible text differs by at most this many words (menu items
// and the user's name) and their heights match at both widths.
const MAX_WORD_DIFF = 15;
const HEIGHT_TOLERANCE = 0.01;

const pathOf = (p) => p.path || p.route.replace(/ \([^)]*\)$/, '');
const words = (d) => new Set(String((d && d.document && d.document.visibleText) || '').split(/\s+/).filter(Boolean));
const ok = (d) => d && !d.error && d.document;

function samePage(a, b) {
  for (const vp of ['desktop', 'mobile']) {
    const x = a.viewports[vp];
    const y = b.viewports[vp];
    if (!ok(x) || !ok(y)) return null;
    const hx = x.document.scrollHeight;
    const hy = y.document.scrollHeight;
    if (Math.abs(hx - hy) > HEIGHT_TOLERANCE * Math.max(hx, hy)) return null;
  }
  const A = words(a.viewports.desktop);
  const B = words(b.viewports.desktop);
  const diff = [...A].filter((w) => !B.has(w)).concat([...B].filter((w) => !A.has(w)));
  return diff.length <= MAX_WORD_DIFF ? diff : null;
}

// { "<route>": { sameAs: "<route>", differs: ["word", ...] } } for pages that repeat an earlier user's page.
function sharedPages(evidence) {
  const out = {};
  const firstByPath = new Map();
  for (const p of evidence.pages || []) {
    if (!p.role) continue;
    const key = pathOf(p);
    const reps = firstByPath.get(key) || [];
    const rep = reps.find((r) => samePage(r, p));
    if (rep) out[p.route] = { sameAs: rep.route, differs: samePage(rep, p).slice(0, 15) };
    else reps.push(p);
    firstByPath.set(key, reps);
  }
  return out;
}

const NA = (why) => ({ result: 'n/a', evidence: why, prefilled: true });

// { "<route>": { "<item>": { result: "n/a", evidence, prefilled: true } } }
function prefilledAnswers(evidence) {
  const out = {};
  const paths = new Set((evidence.pages || []).map(pathOf));
  for (const n of evidence.navigation || []) for (const k of Object.keys(n.pages || {})) paths.add(k);
  for (const p of evidence.pages || []) {
    const d = p.viewports.desktop;
    const m = p.viewports.mobile;
    if (!ok(d)) continue;
    const a = {};
    const imagery = [d, m].filter(ok).some((v) => (v.images || []).length || (v.backgrounds || {}).bgImageEls || ((v.backgrounds || {}).gradients || []).length);
    if (!imagery) {
      a['J-07'] = NA('No images on this page at either width (measured).');
      a['J-12'] = NA('No images or image backgrounds on this page, so no text sits over imagery (measured).');
    }
    // A task can open a form the loaded page does not show (for example an "Add" button), so pages a task visits as
    // this user are judged.
    const visitedByTask = (evidence.flows || []).some((f) => (f.role || null) === (p.role || null) && (f.steps || []).some((st) => st.path && st.path.split('#')[0] === pathOf(p)));
    if (!visitedByTask && p.a11y && Array.isArray(p.a11y.inputs) && p.a11y.inputs.length === 0) a['J-25'] = NA('No form fields on this page as loaded, and no task visits it (measured).');
    const nav = (evidence.navigation || []).find((n) => (n.role || null) === (p.role || null));
    const rec = nav && nav.pages && nav.pages[pathOf(p)];
    if (rec && !rec.error && Array.isArray(rec.nav) && rec.nav.length < 2) a['J-29'] = NA(`The menu has ${rec.nav.length + 1} or fewer links for this user (measured).`);
    if (paths.size <= 1) a['J-13'] = NA('The site has a single page (measured).');
    if (Object.keys(a).length) out[p.route] = a;
  }
  return out;
}

function judgePlan(evidence, profile = 'full') {
  const ids = judgmentIds(profile);
  const prefilled = prefilledAnswers(evidence);
  for (const [route, a] of Object.entries(prefilled)) for (const id of Object.keys(a)) if (!ids.includes(id)) delete a[id];
  return { shared: profile === 'first-impression' ? {} : sharedPages(evidence), prefilled, perUserItems: PER_USER_ITEMS.filter((id) => ids.includes(id)) };
}

// The judge's answers completed with copied and pre-filled ones. A judge's own answer always wins.
function completeJudgments(evidence, judgments, profile = 'full') {
  if (!judgments || typeof judgments !== 'object' || !judgments.pages) return judgments;
  const plan = judgePlan(evidence, profile);
  const pages = {};
  const withPrefill = (route) => ({ ...(plan.prefilled[route] || {}), ...(judgments.pages[route] || {}) });
  for (const p of evidence.pages || []) if (judgments.pages[p.route] || plan.prefilled[p.route]) pages[p.route] = withPrefill(p.route);
  for (const [route, { sameAs }] of Object.entries(plan.shared)) {
    const rep = pages[sameAs];
    if (!rep) continue;
    const own = withPrefill(route);
    const copied = {};
    for (const [id, a] of Object.entries(rep)) if (!plan.perUserItems.includes(id)) copied[id] = { ...a, copiedFrom: sameAs };
    pages[route] = { ...copied, ...own };
  }
  for (const route of Object.keys(judgments.pages)) if (!pages[route]) pages[route] = judgments.pages[route];
  return { ...judgments, pages };
}

module.exports = { judgePlan, completeJudgments, sharedPages, prefilledAnswers, PER_USER_ITEMS };
