'use strict';

// The judge plan: pages that repeat another user's page are judged once apart from the menu items, answers the
// measurements settle are pre-filled as n/a, and the grade is the same as when the judge answers everything.
const test = require('node:test');
const assert = require('node:assert/strict');
const { page } = require('./design-grade-synthetic');
const { judgePlan, completeJudgments, PER_USER_ITEMS } = require('../lib/design-grade/judge-plan');
const { buildGrade, validateJudgments } = require('../lib/design-grade/grade');
const { judgmentIds } = require('../lib/design-grade/catalog');
const { recheckErrors } = require('../../skills/design-eval/scripts/grade');
const { inPool } = require('../../skills/design-eval/scripts/collect');

const TEXT = 'Contoso Repairs Book a repair in minutes Track your repair Call us Our technicians Opening hours Contact';
const userPage = (role, path, { extra = '', height = 2000, mobileHeight = 3000, inputs = [], formControls = inputs.length, images = [] } = {}) => page((p) => {
  p.route = `${path} (${role})`;
  p.path = path;
  p.role = role;
  p.viewports.desktop.document.visibleText = `${TEXT} ${extra}`;
  p.viewports.desktop.document.scrollHeight = height;
  p.viewports.desktop.images = images;
  p.viewports.desktop.backgrounds.bgImageEls = 0;
  p.viewports.mobile.document.scrollHeight = mobileHeight;
  p.viewports.mobile.images = images;
  p.viewports.mobile.backgrounds.bgImageEls = 0;
  p.a11y = { inputs, formControls };
});
const nav = (role, pages) => ({ role, start: '/', truncated: false, pages });
const rec = (path, navLinks) => ({ path, depth: 0, links: navLinks, nav: navLinks, error: null });

test('a page repeated for another user apart from the menu is shared; a different body or height is judged on its own', () => {
  const evidence = {
    pages: [
      userPage('Visitor', '/'),
      userPage('Customer', '/', { extra: 'My cases Jules' }),
      userPage('Agent', '/', { extra: 'Queue', height: 2300 }),
      userPage('Staff', '/', { extra: Array.from({ length: 20 }, (_, i) => `word${i}`).join(' ') }),
      userPage('Customer', '/cases'),
    ],
    navigation: [], flows: [],
  };
  const { shared, perUserItems } = judgePlan(evidence);
  assert.deepEqual(Object.keys(shared), ['/ (Customer)']);
  assert.equal(shared['/ (Customer)'].sameAs, '/ (Visitor)');
  assert.deepEqual(shared['/ (Customer)'].differs.sort(), ['Jules', 'My', 'cases']);
  assert.deepEqual(perUserItems, PER_USER_ITEMS);
  assert.deepEqual(judgePlan(evidence, 'first-impression').shared, {}, 'the home-page-only review has nothing to share');
});

test('answers the measurements settle are pre-filled: no imagery, no form fields, a short menu, a single page', () => {
  const evidence = {
    pages: [userPage('Visitor', '/', { inputs: [{ selector: 'input' }], images: [{ src: 'a.jpg' }] }), userPage('Visitor', '/about'), userPage('Visitor', '/contact')],
    navigation: [nav('Visitor', { '/': rec('/', ['/about', '/contact']), '/about': rec('/about', ['/']), '/contact': rec('/contact', ['/', '/about']) })],
    flows: [{ key: 'Contact us (Visitor)', role: 'Visitor', steps: [{ n: 0, path: '/contact' }] }],
  };
  const { prefilled } = judgePlan(evidence);
  assert.equal(prefilled['/ (Visitor)'], undefined, 'images, a form field, and three menu links: nothing settled');
  assert.deepEqual(Object.keys(prefilled['/about (Visitor)']).sort(), ['J-07', 'J-12', 'J-25', 'J-29']);
  assert.ok(prefilled['/about (Visitor)']['J-25'].evidence && prefilled['/about (Visitor)']['J-25'].result === 'n/a');
  assert.ok(!prefilled['/contact (Visitor)']['J-25'], 'a page a task visits may open a form later, so the judge decides');
  const checkboxOnly = judgePlan({ ...evidence, pages: [userPage('Visitor', '/prefs', { inputs: [], formControls: 3 })], flows: [] }).prefilled['/prefs (Visitor)'] || {};
  assert.ok(!checkboxOnly['J-25'], 'a form of checkboxes has no text fields but still has a main action to judge');
  const older = userPage('Visitor', '/old');
  delete older.a11y.formControls;
  assert.ok(!(judgePlan({ ...evidence, pages: [older], flows: [] }).prefilled['/old (Visitor)'] || {})['J-25'], 'without a control count the judge decides');
  const tall = () => userPage('Visitor', '/long', { images: [{ src: 'a.jpg' }] });
  const cut = (pg, widths) => { pg.screenshots = Object.fromEntries(['desktop', 'mobile'].map((w) => [w, { fold: `shots/${w}-fold.jpg`, full: `shots/${w}-full.jpg`, ...(widths.includes(w) ? { fullCut: { shownPx: 4000, pageHeightPx: w === 'mobile' ? 9100 : 5200 } } : {}) }])); return pg; };
  const endOf = (pg) => judgePlan({ ...evidence, pages: [pg], flows: [] }).prefilled['/long (Visitor)'] || {};
  assert.match(endOf(cut(tall(), ['desktop', 'mobile']))['J-17'].evidence, /top 4000px of a 9100px page/);
  assert.equal(endOf(cut(tall(), ['desktop', 'mobile']))['J-16'].result, 'n/a');
  assert.ok(!endOf(cut(tall(), ['mobile']))['J-17'], 'the desktop screenshot shows the end, so the judge decides');
  const one = { pages: [userPage('Visitor', '/')], navigation: [nav('Visitor', { '/': rec('/', []) })], flows: [] };
  assert.ok(judgePlan(one).prefilled['/ (Visitor)']['J-13'], 'a single-page site has no current page to mark');
});

test('the grade is the same whether the judge answers everything or only what the plan asks; its own answers win', () => {
  const pages = [userPage('Visitor', '/', { images: [{ src: 'a.jpg' }] }), userPage('Customer', '/', { extra: 'My cases', images: [{ src: 'a.jpg' }] }), userPage('Customer', '/help')];
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages, navigation: [], flows: [] };
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const fail = (t) => ({ result: 'fail', evidence: t, screenshot: 'shots/home-desktop-full.jpg' });
  const body = { 'J-27': fail('The fictional notice repeats five times.'), 'J-17': fail('The page ends with no next step.') };
  const full = { candidates: {}, pages: { '/ (Visitor)': { ...pass, ...body }, '/ (Customer)': { ...pass, ...body, 'J-29': fail('The menu wraps onto two lines.') }, '/help (Customer)': pass } };
  const cands = Object.fromEntries(validateJudgments(evidence, full).map((e) => (e.match(/measured issue (\S+)\./) || [])[1]).filter(Boolean).map((k) => [k, { decision: 'confirm' }]));
  full.candidates = cands;
  assert.deepEqual(validateJudgments(evidence, full), []);
  const plan = judgePlan(evidence);
  const trimmed = { candidates: cands, pages: {} };
  for (const [route, a] of Object.entries(full.pages)) {
    trimmed.pages[route] = Object.fromEntries(Object.entries(a).filter(([id]) => !(plan.prefilled[route] || {})[id] && !(plan.shared[route] && !plan.perUserItems.includes(id))));
  }
  assert.ok(Object.keys(trimmed.pages['/ (Customer)']).length === plan.perUserItems.length, 'the shared page needs only the menu and user items');
  assert.deepEqual(validateJudgments(evidence, trimmed), []);
  const shape = (g) => JSON.stringify([g.verdict.verdict, g.counts, g.categories.map((c) => c.score), g.issues.map((i) => [i.key, i.routes])]);
  assert.equal(shape(buildGrade(evidence, trimmed, {})), shape(buildGrade(evidence, full, {})));
  const missing = { ...trimmed, pages: { ...trimmed.pages, '/ (Customer)': { ...trimmed.pages['/ (Customer)'] } } };
  delete missing.pages['/ (Customer)']['J-29'];
  assert.ok(validateJudgments(evidence, missing).some((e) => /\/ \(Customer\): missing result for J-29/.test(e)), 'menu items are still required on shared pages');
  const overridden = completeJudgments(evidence, { ...trimmed, pages: { ...trimmed.pages, '/help (Customer)': { ...trimmed.pages['/help (Customer)'], 'J-25': fail('A task screenshot shows the help form with two primary buttons.') } } });
  assert.equal(overridden.pages['/help (Customer)']['J-25'].result, 'fail', "the judge's answer replaces a pre-filled n/a");
});

test('an item that failed in the previous run must be answered by the judge, never copied or pre-filled', () => {
  const fails = [{ route: '/ (Customer)', id: 'J-27' }];
  assert.match(recheckErrors(fails, { pages: { '/ (Customer)': {} } })[0], /cannot be skipped/);
  assert.match(recheckErrors(fails, { pages: { '/ (Customer)': { 'J-27': { result: 'pass' } } } })[0], /what visibly changed/);
  assert.deepEqual(recheckErrors(fails, { pages: { '/ (Customer)': { 'J-27': { result: 'fail', evidence: 'Still repeated.' } } } }), []);
});

test('pages are captured a few at a time, never more than the limit, and all of them', async () => {
  let running = 0;
  let peak = 0;
  const done = [];
  await inPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5 + (n % 3) * 5));
    done.push(n);
    running--;
  });
  assert.equal(peak, 3);
  assert.deepEqual(done.sort(), [1, 2, 3, 4, 5, 6, 7]);
});
