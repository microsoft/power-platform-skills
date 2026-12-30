'use strict';

// Navigation map, layout across pages, users, and tasks: the site-level checks and how tasks are judged.

const test = require('node:test');
const assert = require('node:assert/strict');
const { siteChecks } = require('../lib/design-grade/checks');
const { buildGrade, validateJudgments } = require('../lib/design-grade/grade');
const { judgmentIds, flowJudgmentIds, loadCatalog } = require('../lib/design-grade/catalog');
const { parseSteps } = require('../lib/design-grade/flows');
const { sitePath } = require('../lib/design-grade/navmap');
const { page: syntheticPage } = require('./design-grade-synthetic');

const ids = (issues) => issues.map((i) => `${i.id} ${i.route}`).sort();
const rec = (path, depth, links, nav = links) => ({ path, depth, links, nav, error: null });
const NAV = ['/', '/cases', '/help'];

test('catalog: the new items exist with plain impact lines, and task items are answered per task, not per page', () => {
  const cat = loadCatalog();
  for (const id of ['NAV-01', 'NAV-02', 'NAV-03', 'NAV-04', 'LAY-04', 'FLOW-01', 'FLOW-02', 'FLOW-03', 'J-30', 'J-31', 'J-32']) {
    const i = cat.byId.get(id);
    assert.ok(i && i.impact && i.fix.length, id);
  }
  assert.equal(cat.byId.get('FLOW-01').severity, 'major');
  const j32 = cat.byId.get('J-32');
  assert.match(j32.trigger, /does not show the wizard's step indicator, even when that page has a link back/, 'a step on a page without the indicator has left the wizard');
  assert.match(j32.trigger, /lands on an earlier step's screen/, 'being sent back to an earlier step fails');
  assert.equal(cat.byId.get('NAV-01').severity, 'major');
  assert.deepEqual(flowJudgmentIds(), ['J-30', 'J-31', 'J-32']);
  const copy = loadCatalog().issues.find((i) => i.id === 'J-33');
  assert.ok(copy && !copy.scope && copy.severity === 'minor' && judgmentIds().includes('J-33'), 'J-33 copy voice is a page item');
  assert.ok(!['J-30', 'J-31', 'J-32'].some((id) => judgmentIds().includes(id)), 'not page items');
  assert.deepEqual(flowJudgmentIds('first-impression'), []);
  assert.doesNotMatch(cat.byId.get('J-13').trigger, /order differ/, 'navigation differences moved to NAV-04');
});

test('steps and links: same-site paths only; steps are data', () => {
  assert.equal(sitePath('http://x.test/cases/1?y=2', 'http://x.test'), '/cases/1');
  assert.equal(sitePath('http://x.test/#/cases', 'http://x.test'), '/cases');
  assert.equal(sitePath('http://other.test/cases', 'http://x.test'), null);
  assert.equal(sitePath('http://x.test/files/report.pdf', 'http://x.test'), null);
  assert.deepEqual(parseSteps([{ click: 'Go' }, { expect: 'Done' }], 't').steps.map((s) => s.action), ['click', 'expect']);
  assert.match(parseSteps([{ click: 'x'.repeat(200) }], 't').error, /short text/);
});

test('navigation: unreachable, deep, no way back, and navigation that changes between pages', () => {
  const pages = ['/', '/cases', '/cases/CS-1', '/help', '/orphan', '/a/b/c/d'].map((p) => ({ route: p, path: p, role: null, viewports: {} }));
  const navigation = [{
    role: null, start: '/', truncated: false, pages: {
      '/': rec('/', 0, ['/cases', '/help', '/a'], NAV.slice(1)),
      '/cases': rec('/cases', 1, ['/', '/cases/CS-1', '/help'], ['/', '/help']),
      '/cases/CS-1': rec('/cases/CS-1', 2, ['/', '/help'], ['/', '/help']),
      '/help': rec('/help', 1, ['/', '/cases'], ['/', '/cases']),
      '/a': rec('/a', 1, ['/a/b'], []), '/a/b': rec('/a/b', 2, ['/a/b/c'], []), '/a/b/c': rec('/a/b/c', 3, ['/a/b/c/d'], []),
      '/a/b/c/d': rec('/a/b/c/d', 4, ['/a/b/c'], ['/', '/cases', '/help', '/extra']),
    },
  }];
  const found = ids(siteChecks({ pages, navigation, flows: [] }));
  assert.ok(found.includes('NAV-01 /orphan'), found);
  assert.ok(found.includes('NAV-02 /a/b/c/d'));
  assert.ok(found.includes('NAV-03 /cases/CS-1'), 'detail page without a link to /cases');
  assert.ok(!found.includes('NAV-03 /a/b/c/d'), 'links to its parent');
  assert.ok(found.includes('NAV-04 /a/b/c/d'), 'extra /extra in the navigation');
  assert.ok(!found.some((x) => x.endsWith(' /')), 'the home page is the start');
  const truncated = siteChecks({ pages, navigation: [{ ...navigation[0], truncated: true }], flows: [] });
  assert.ok(!truncated.some((i) => i.id === 'NAV-01'), 'no unreachable finding when the crawl stopped early');
  // A crawled page that failed has no links recorded: what it links to is unknown, and it has no "missing" link back.
  const broken = { ...navigation[0], pages: { ...navigation[0].pages, '/cases/CS-1': { ...navigation[0].pages['/cases/CS-1'], links: [], nav: [], error: 'Timeout 15000ms exceeded' } } };
  const partial = ids(siteChecks({ pages, navigation: [broken], flows: [] }));
  assert.ok(!partial.some((x) => x.startsWith('NAV-01')), partial);
  assert.ok(!partial.includes('NAV-03 /cases/CS-1'), 'a failed page is not judged for its links');
  assert.ok(partial.includes('NAV-02 /a/b/c/d'), 'findings from pages that loaded are kept');
  const switchFailed = { role: null, start: '/', truncated: false, pages: { '/': { path: '/', depth: 0, links: [], nav: [], error: 'user setup failed: no option "Nobody"' } } };
  assert.deepEqual(ids(siteChecks({ pages, navigation: [switchFailed], flows: [] })).filter((x) => x.startsWith('NAV')), [], 'a failed user switch on home is not every page unreachable');
  const otherRecord = ids(siteChecks({ pages: [...pages, { route: '/cases/CS-9', path: '/cases/CS-9', role: null, viewports: {} }], navigation, flows: [] }));
  assert.ok(!otherRecord.includes('NAV-01 /cases/CS-9'), 'a record the list does not show is fine when its route is reachable through another record');
  const asOfficer = { route: '/assessments/assignment-noah (Officer)', path: '/assessments/assignment-noah', role: 'Officer', viewports: {} };
  const teamPage = { route: '/help/team (Officer)', path: '/help/team', role: 'Officer', viewports: {} };
  const twoUsers = [
    { role: 'Reviewer', start: '/', truncated: false, pages: { '/': rec('/', 0, ['/assessments/assignment-elena']), '/assessments/assignment-elena': rec('/assessments/assignment-elena', 1, ['/']) } },
    { role: 'Officer', start: '/', truncated: false, pages: { '/': rec('/', 0, ['/help']), '/help': rec('/help', 1, ['/']) } },
  ];
  const crossUser = ids(siteChecks({ pages: [asOfficer, teamPage], navigation: twoUsers, flows: [] }));
  assert.ok(!crossUser.includes('NAV-01 /assessments/assignment-noah (Officer)'), 'another user reached a record of the same route');
  assert.ok(crossUser.includes('NAV-01 /help/team (Officer)'), 'a page that is not a record is still unreachable');
});

test('navigation: a menu link to a section of the home page that other pages drop is found; one on every page is not', () => {
  const pages = ['/', '/reviewer', '/programs'].map((p) => ({ route: `${p} (Reviewer)`, path: p, role: 'Reviewer', viewports: {} }));
  const crawl = (homeNav) => [{
    role: 'Reviewer', start: '/', truncated: false, pages: {
      '/': rec('/', 0, ['/reviewer', '/programs'], homeNav),
      '/reviewer': rec('/reviewer', 1, ['/', '/programs'], ['#main', '/', '/programs']),
      '/programs': rec('/programs', 1, ['/', '/reviewer'], ['#main', '/', '/reviewer']),
      '/programs/a': rec('/programs/a', 2, ['/', '/programs'], ['#main', '/', '/programs', '/reviewer']),
      '/programs/b': rec('/programs/b', 2, ['/', '/programs'], ['#main', '/', '/programs', '/reviewer']),
    },
  }];
  const issues = siteChecks({ pages, navigation: crawl(['#how-it-works', '#main', '/programs', '/reviewer']), flows: [] });
  const home = issues.find((i) => i.id === 'NAV-04' && i.route === '/ (Reviewer)');
  assert.ok(home, ids(issues).join('\n'));
  assert.match(home.summary, /only this page has the link to the "#how-it-works" section/);
  assert.ok(!issues.some((i) => i.id === 'NAV-04' && i.route !== '/ (Reviewer)'), 'the skip link "#main" on every page is not a difference');
  assert.ok(!siteChecks({ pages, navigation: crawl(['#main', '/programs', '/reviewer']), flows: [] }).some((i) => i.id === 'NAV-04'), 'the same menu on home is fine');
});

test('navigation is checked per user: a staff page is not unreachable for staff because visitors cannot see it', () => {
  const pages = [{ route: '/ (Visitor)', path: '/', role: 'Visitor', viewports: {} }, { route: '/queue (Agent)', path: '/queue', role: 'Agent', viewports: {} }];
  const navigation = [
    { role: 'Visitor', start: '/', pages: { '/': rec('/', 0, ['/help']) } },
    { role: 'Agent', start: '/', pages: { '/': rec('/', 0, ['/queue']), '/queue': rec('/queue', 1, ['/']) } },
  ];
  assert.deepEqual(ids(siteChecks({ pages, navigation, flows: [] })), []);
});

test('layout: the page heading or the navigation moving between pages is flagged; the home page heading may differ', () => {
  const lay = (h1Left, nav = { left: 0, top: 0, width: 240, height: 900 }) => ({ h1: { left: h1Left, top: 120, width: 400, height: 50 }, nav });
  const page = (path, layout) => ({ route: path, path, role: null, viewports: { desktop: { layout } } });
  const pages = [page('/', lay(600)), page('/a', lay(280)), page('/b', lay(282)), page('/c', lay(340)), page('/d', lay(281, null))];
  const found = ids(siteChecks({ pages, navigation: [], flows: [] }));
  assert.deepEqual(found, ['LAY-04 /c', 'LAY-04 /d']);
});

test('tasks: a stuck task is major, a long one and a broken Back are minor, and a failed user switch is a coverage gap', () => {
  const step = (n, ok, extra = {}) => ({ n, label: `step ${n}`, ok, path: '/x', shot: `shots/task-x-${n}.jpg`, ...extra });
  const flows = [
    { key: 'Submit a case (Customer)', name: 'Submit a case', role: 'Customer', completed: false, failedAt: 2, clicks: 1, inputs: 0, pageChanges: 1, steps: [step(0, true), step(1, true), step(2, false, { error: 'No link or button named "Submit" was found.' })] },
    { key: 'Find a clinic', name: 'Find a clinic', completed: true, failedAt: null, clicks: 8, inputs: 0, pageChanges: 3, steps: [step(0, true), step(1, true)], back: { ok: false, reason: 'Back showed a blank page.', from: '/x', to: '/y' } },
    { key: 'Book (Agent)', name: 'Book', role: 'Agent', completed: false, failedAt: 0, setupError: 'Could not switch to this user: No field labelled "Persona" was found.', steps: [] },
  ];
  const issues = siteChecks({ pages: [], navigation: [], flows });
  assert.deepEqual(ids(issues), ['FLOW-01 Task: Submit a case (Customer)', 'FLOW-02 Task: Find a clinic', 'FLOW-03 Task: Find a clinic']);
  const stuck = issues.find((i) => i.id === 'FLOW-01');
  assert.equal(stuck.severity, 'major');
  assert.equal(stuck.screenshot, 'shots/task-x-2.jpg');
  assert.match(stuck.summary, /Stopped at step 2/);

  const p = syntheticPage();
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [p], navigation: [], flows };
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const base = { candidates: {}, pages: { '/': pass } };
  const errs = validateJudgments(evidence, base);
  assert.ok(errs.some((e) => /Missing judgments for task "Submit a case \(Customer\)"/.test(e)), errs.join('\n'));
  assert.ok(!errs.some((e) => /Book \(Agent\)/.test(e)), 'a task that could not switch user is not judged');
  const flowAnswers = { 'Submit a case (Customer)': { 'J-30': { result: 'pass' }, 'J-31': { result: 'fail', evidence: 'The form stays on screen with no message.', screenshot: 'shots/task-x-2.jpg' }, 'J-32': { result: 'pass' } }, 'Find a clinic': { 'J-30': { result: 'pass' }, 'J-31': { result: 'pass' }, 'J-32': { result: 'fail', evidence: 'Step 2 of the booking wizard opens a separate clinic page and never returns to step 3.', screenshot: 'shots/task-y-2.jpg' } } };
  const cands = {};
  for (const key of ['FLOW-01', 'FLOW-02', 'FLOW-03']) cands[key] = { decision: 'confirm' };
  const all = { candidates: { ...cands, ...Object.fromEntries(validateJudgments(evidence, { ...base, candidates: {} }).map((e) => (e.match(/measured issue (\S+)\./) || [])[1]).filter(Boolean).map((k) => [k, { decision: 'confirm' }])) }, pages: { '/': pass }, flows: flowAnswers };
  assert.deepEqual(validateJudgments(evidence, all), []);
  assert.ok(validateJudgments(evidence, { ...all, flows: { ...flowAnswers, Nope: {} } }).some((e) => /"Nope" is not a task/.test(e)));
  const g = buildGrade(evidence, all, {});
  assert.ok(g.issues.some((i) => i.key === 'J-31' && i.routes.includes('Task: Submit a case (Customer)')), 'a judged task fail is an issue on the task');
  const broken = g.issues.find((i) => i.key === 'J-32');
  assert.ok(broken && broken.severity === 'major' && broken.routes.includes('Task: Find a clinic'), 'a task that finished can still be a broken flow');
  assert.ok(validateJudgments(evidence, { ...all, flows: { ...flowAnswers, 'Find a clinic': { 'J-30': { result: 'pass' }, 'J-31': { result: 'pass' } } } }).some((e) => /J-32/.test(e)), 'every task item must be answered');
  assert.equal(g.verdict.verdict, 'Not ready');
  assert.ok(g.coverage.gaps.some((x) => x.route === 'Task: Book (Agent)' && /switch/.test(x.error)));
  assert.deepEqual(g.tasks.map((x) => [x.key, x.completed]), [['Submit a case (Customer)', false], ['Find a clinic', true], ['Book (Agent)', false]]);

  const { render } = require('../lib/design-grade/render-report');
  const html = render(g);
  assert.match(html, /<h3>Tasks<\/h3>/);
  assert.match(html, /Submit a case<\/b> <span class="muted">as Customer<\/span>/);
  assert.match(html, /stopped<\/span> <span class="muted">at step 2/);
  assert.match(html, /8 clicks, 0 form entries, 4 screens/);
  assert.match(html, /could not switch to this user/);
});
