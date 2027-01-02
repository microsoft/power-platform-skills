'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreFromIssues, rankIssues, verdictFor } = require('../lib/design-grade/scoring');
const { validateJudgments } = require('../lib/design-grade/grade');
const { loadCatalog, judgmentIds } = require('../lib/design-grade/catalog');

// A committed file as Git keeps it: a Windows checkout (core.autocrlf) writes its lines with \r\n, and what the code makes has \n on every system.
const committed = (file) => require('node:fs').readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

const iss = (severity, extra = {}) => ({ severity, key: extra.key || severity, routes: ['/'], aboveFold: false, effort: 'S', dimension: 'RA', gate: null, ...extra });

test('catalog is well-formed', () => {
  const cat = loadCatalog();
  const ids = new Set();
  for (const i of cat.issues) {
    assert.ok(!ids.has(i.id), `duplicate id ${i.id}`);
    ids.add(i.id);
    assert.ok(cat.dimensions[i.dimension], `${i.id} has unknown dimension`);
    assert.ok(cat.severities[i.severity], `${i.id} has unknown severity`);
    assert.ok(['S', 'M', 'L'].includes(i.effort), `${i.id} has bad effort`);
    assert.ok(Array.isArray(i.fix) && i.fix.length, `${i.id} needs a fix path`);
    assert.ok(i.trigger, `${i.id} needs a trigger`);
    if (i.detection === 'judgment') assert.ok(i.pass_anchor, `${i.id} needs a pass anchor`);
  }
  const allDims = cat.categories.flatMap((c) => c.dimensions);
  assert.deepEqual([...allDims].sort(), Object.keys(cat.dimensions).sort());
  assert.deepEqual(cat.categories.map((c) => c.name), ['Message & Persuasion', 'Usability & Accessibility', 'Visual Craft & Brand']);
  assert.deepEqual(Object.keys(cat.severities), ['major', 'minor']);
});

test('every one of the 10 sub-dimensions and 7 gates has checklist items', () => {
  const cat = loadCatalog();
  assert.equal(Object.keys(cat.dimensions).length, 10);
  for (const d of Object.keys(cat.dimensions)) assert.ok(cat.issues.some((i) => i.dimension === d), `${d} has no checklist item`);
  for (const g of Object.keys(cat.gates)) assert.ok(cat.issues.some((i) => i.gate === g), `${g} has no checklist item`);
  for (const i of cat.issues.filter((x) => x.gate)) {
    assert.equal(i.severity === 'major' || i.id === 'RES-04', true, `${i.id} is a gate item and must be major (RES-04 escalates at mobile)`);
    assert.ok(i.gateWhen, `${i.id} needs gateWhen`);
  }
  for (const i of cat.issues.filter((x) => x.detection === 'judgment')) assert.ok(i.fail_example, `${i.id} needs a FAIL example`);
});

test('score formula: issue weight = majors + 0.25 * minors; score = 5 - 4 * tanh(0.2 * issue weight)', () => {
  assert.equal(scoreFromIssues([]), 5);
  assert.equal(scoreFromIssues([iss('minor')]), 4.8);
  assert.equal(scoreFromIssues([iss('major')]), 4.21);
  assert.equal(scoreFromIssues([iss('minor'), iss('minor'), iss('minor'), iss('minor')]), 4.21);
  assert.equal(scoreFromIssues([iss('major'), iss('major')]), 3.48);
  assert.equal(scoreFromIssues([iss('major'), iss('major'), iss('major')]), 2.85);
  assert.equal(scoreFromIssues(Array.from({ length: 5 }, () => iss('major'))), 1.95);
});

test('verdict: any major → Not ready; otherwise missing evidence → Incomplete; else Ready', () => {
  assert.equal(verdictFor({ major: 1, minor: 0, gates: 1 }).verdict, 'Not ready');
  assert.equal(verdictFor({ major: 2, minor: 9, gates: 0 }).verdict, 'Not ready');
  assert.equal(verdictFor({ major: 1, minor: 0, gates: 0 }, true).verdict, 'Not ready', 'a known major issue decides before missing evidence');
  assert.equal(verdictFor({ major: 0, minor: 3, gates: 0 }, true).verdict, 'Incomplete');
  assert.equal(verdictFor({ major: 0, minor: 9, gates: 0 }).verdict, 'Ready');
  assert.ok(!loadCatalog().scoring.verdicts.some((v) => v.verdict === 'Needs revision'));
});

test('scores are per category with no overall score', () => {
  const { scoreAll } = require('../lib/design-grade/scoring');
  const r = scoreAll([iss('major', { key: 'a', dimension: 'RA' }), iss('minor', { key: 'b', dimension: 'FI' }), iss('major', { key: 'c', dimension: 'BC', gate: 'G7' })]);
  assert.deepEqual(r.categories.map((c) => [c.id, c.score]), [['message', 4.8], ['usability', 4.21], ['craft', 4.21]]);
  assert.equal('overall' in r, false);
  assert.deepEqual(r.failingGates.map((g) => g.id), ['G7']);
  assert.equal(r.verdict.verdict, 'Not ready');
});

test('ranking is deterministic: gate, severity, breadth, fold, effort, dimension, key', () => {
  const ranked = rankIssues([
    iss('minor', { key: 'Z' }),
    iss('major', { key: 'B', effort: 'L' }),
    iss('major', { key: 'A', effort: 'S' }),
    iss('major', { key: 'C', routes: ['/', '/a'] }),
    iss('major', { key: 'D', gate: 'G5' }),
  ]);
  assert.deepEqual(ranked.map((i) => i.key), ['D', 'C', 'A', 'B', 'Z']);
  assert.equal(ranked[2].quickWin, true);
});

test('answers for a page that was not captured are rejected, so they cannot change the verdict', () => {
  const { page } = require('./design-grade-synthetic');
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {} }, pages: [page()] };
  assert.deepEqual(validateJudgments(evidence, { candidates: {}, pages: { '/': pass } }), []);
  const invented = validateJudgments(evidence, { candidates: {}, pages: { '/': pass, '/invented': { 'J-08': { result: 'fail', evidence: 'Stock template look.' } } } });
  assert.ok(invented.some((e) => /^\/invented is not a page of this review/.test(e)), JSON.stringify(invented));
});

test('judgments must decide every candidate and answer every J-check with evidence', () => {
  const { page } = require('./design-grade-synthetic');
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {} }, pages: [page((p) => { p.viewports.desktop.document.hasFavicon = false; })] };
  const passAll = () => Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const errs = validateJudgments(evidence, { pages: { '/': { 'J-01': { result: 'fail' } } } });
  assert.ok(errs.some((e) => e.includes('J-01') && e.includes('no evidence')));
  assert.ok(errs.some((e) => e.includes('J-02')));
  assert.ok(errs.some((e) => e.includes('missing decision for measured issue CON-03')));
  const ok = { candidates: { 'CON-03': { decision: 'confirm' } }, pages: { '/': passAll() } };
  assert.deepEqual(validateJudgments(evidence, ok), []);
  const shortDismiss = { ...ok, candidates: { 'CON-03': { decision: 'dismiss', reason: 'nah' } } };
  assert.ok(validateJudgments(evidence, shortDismiss).some((e) => e.includes('needs a reason')));
  const unknown = { ...ok, candidates: { ...ok.candidates, 'ACC-01': { decision: 'confirm' } } };
  assert.ok(validateJudgments(evidence, unknown).some((e) => e.includes('ACC-01 is not a measured issue')));
  const override = { ...ok, pages: { '/': { ...passAll(), 'J-01': { result: 'fail', evidence: 'x', severity: 'minor' } } } };
  assert.ok(validateJudgments(evidence, override).some((e) => e.includes('severity is fixed')));
});

test('dismissed candidates leave the score and are listed with their reason; judgment gates count', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {} }, pages: [page((p) => { p.viewports.desktop.document.hasFavicon = false; })] };
  const pages = { '/': Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }])) };
  const confirmed = buildGrade(evidence, { candidates: { 'CON-03': { decision: 'confirm' } }, pages }, {});
  assert.deepEqual(confirmed.issues.map((i) => i.key), ['CON-03']);
  assert.equal(confirmed.categories.find((c) => c.id === 'craft').score, 4.8);
  const reason = 'The favicon is injected at runtime by the host page; the screenshot tab shows it.';
  const dismissed = buildGrade(evidence, { candidates: { 'CON-03': { decision: 'dismiss', reason } }, pages }, {});
  assert.deepEqual(dismissed.issues, []);
  assert.deepEqual(dismissed.dismissed.map((d) => [d.key, d.reason]), [['CON-03', reason]]);
  assert.equal(dismissed.verdict.verdict, 'Ready');
  pages['/']['J-08'] = { result: 'fail', evidence: 'Stock gradient hero and three icon cards; nothing specific to the club.', screenshot: 'shots/home-desktop-full.png' };
  const gated = buildGrade(evidence, { candidates: { 'CON-03': { decision: 'dismiss', reason } }, pages }, {});
  assert.equal(gated.issues[0].gate, 'G7');
  assert.equal(gated.verdict.verdict, 'Not ready');
});

test('missing evidence can never produce "Ready"', () => {
  assert.equal(verdictFor({ major: 0, minor: 0, gates: 0 }, true).verdict, 'Incomplete');
  assert.equal(verdictFor({ major: 1, minor: 0, gates: 1 }, true).verdict, 'Not ready');
  const { buildGrade } = require('../lib/design-grade/grade');
  const g = buildGrade({ baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [{ route: '/', viewports: { desktop: { error: 'net::ERR_CONNECTION_REFUSED' } } }] }, null, { autoOnly: true });
  assert.equal(g.verdict.verdict, 'Incomplete');
  assert.ok(g.categories.every((c) => c.score === null));
  assert.equal(g.coverage.complete, false);
});

test('a failed capture at either width, or a failed page beside a clean one, makes the result Incomplete', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const grade = (pages) => buildGrade({ baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages }, { candidates: {}, pages: Object.fromEntries(pages.map((p) => [p.route, pass])) }, {});
  assert.equal(grade([page()]).verdict.verdict, 'Ready');
  const mobileFailed = grade([page((p) => { p.viewports.mobile = { error: 'Timeout 30000ms exceeded' }; })]);
  assert.equal(mobileFailed.verdict.verdict, 'Incomplete');
  assert.equal(mobileFailed.coverage.complete, false);
  assert.ok(mobileFailed.coverage.gaps.some((g) => g.route === '/' && g.viewport === 'mobile' && /Timeout/.test(g.error)));
  const failed = page((p) => { p.route = '/about'; p.viewports = { desktop: { error: 'net::ERR_ABORTED' }, mobile: { error: 'net::ERR_ABORTED' } }; });
  const onePageFailed = grade([page(), failed]);
  assert.equal(onePageFailed.verdict.verdict, 'Incomplete');
  assert.deepEqual(onePageFailed.coverage.pagesFailed.map((f) => f.route), ['/about']);
});

test('a page the navigation crawl could not load is a coverage gap, so the result is Incomplete', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const navigation = [{ role: null, start: '/', truncated: false, pages: { '/': { path: '/', depth: 0, links: [], nav: [], error: 'user setup failed: no option "Nobody"' } } }];
  const g = buildGrade({ baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [page()], navigation }, { candidates: {}, pages: { '/': pass } }, {});
  assert.equal(g.verdict.verdict, 'Incomplete');
  assert.deepEqual(g.coverage.gaps.map((x) => [x.route, x.step, x.error]), [['Navigation map', 'navigation', '/: user setup failed: no option "Nobody"']]);
});

test('a cut full-page screenshot is listed under coverage limits without making the result Incomplete', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const tall = page((p) => { p.screenshots = { mobile: { fold: 'shots/m-fold.jpg', full: 'shots/m-full.jpg', fullCut: { shownPx: 4000, pageHeightPx: 9100 } } }; });
  const g = buildGrade({ baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [tall] }, { candidates: {}, pages: { '/': pass } }, {});
  assert.equal(g.verdict.verdict, 'Ready');
  assert.deepEqual(g.coverage.notes, [{ route: '/', note: 'mobile full-page screenshot shows the top 4000px of 9100px; the rest was measured but not seen by the visual review' }]);
});

test('page screenshot names stay unique when readable slugs collide', () => {
  const { shotBase } = require('../lib/design-grade/collect-page');
  const names = ['/help/contact', '/help-contact', '/ayuda/áé', '/ayuda/íó', '/cases (Agent)', '/cases (Customer)'].map(shotBase);
  assert.equal(new Set(names).size, names.length);
  assert.match(shotBase('/help/contact'), /^help-contact-[0-9a-f]{8}$/);
  assert.equal(shotBase('/help/contact'), shotBase('/help/contact'), 'stable across runs');
});


test('design-rubric-checks.md is generated from the current catalog', () => {
  const { render, OUT } = require('../lib/design-grade/render-rubric');
  assert.equal(committed(OUT), render(), 'run: node scripts/lib/design-grade/render-rubric.js');
  const { outputs, renderJudge, JUDGE_MAX_BYTES } = require('../lib/design-grade/render-rubric');
  for (const [file, md] of outputs()) assert.equal(committed(file), md, `${file} is stale; run: node scripts/lib/design-grade/render-rubric.js`);
  const cat = loadCatalog();
  const pagesMd = renderJudge('pages');
  const tasksMd = renderJudge('tasks');
  for (const md of [pagesMd, tasksMd]) assert.ok(Buffer.byteLength(md) < JUDGE_MAX_BYTES, 'a judge reads its checklist in one call');
  for (const i of cat.issues.filter((x) => x.detection === 'judgment')) {
    const md = i.scope === 'flow' ? tasksMd : pagesMd;
    const other = i.scope === 'flow' ? pagesMd : tasksMd;
    assert.ok(md.includes(`**${i.id} `) && md.includes(i.trigger) && (!i.fail_example || md.includes(i.fail_example)), `${i.id} word for word in its judge's checklist`);
    assert.ok(!other.includes(`**${i.id} `), `${i.id} only in its own judge's checklist`);
  }
  assert.ok(!/\*\*(TYP|LAY|RES|DS)-/.test(pagesMd), 'measured and derived items reach the judge as candidates, not in the checklist');
});

test('first-impression profile judges only its items on the start page and gives no category scores', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {} }, pages: [
    page((p) => { p.viewports.desktop.document.hasFavicon = false; }),
    { ...page(), route: '/about' },
  ] };
  assert.deepEqual(judgmentIds('first-impression'), ['J-01', 'J-02', 'J-14', 'J-15']);
  const pass = Object.fromEntries(judgmentIds('first-impression').map((id) => [id, { result: 'pass' }]));
  assert.deepEqual(validateJudgments(evidence, { candidates: {}, pages: { '/': pass } }, 'first-impression'), [], 'CON-03 is outside the profile, so no candidate decision is needed');
  const extra = { candidates: {}, pages: { '/': { ...pass, 'J-08': { result: 'pass' } } } };
  assert.ok(validateJudgments(evidence, extra, 'first-impression').some((e) => e.includes('J-08 is not a judgment item of the "first-impression" review')));
  const g = buildGrade(evidence, { candidates: {}, pages: { '/': pass } }, { profile: 'first-impression' });
  assert.equal(g.verdict.verdict, 'First impression passes');
  assert.ok(g.categories.every((c) => c.score === null));
  assert.deepEqual(g.coverage.pagesGraded, ['/']);
  const fail = buildGrade(evidence, { candidates: {}, pages: { '/': { ...pass, 'J-14': { result: 'fail', evidence: 'No headline states the offering.', screenshot: 'home-desktop.png' } } } }, { profile: 'first-impression' });
  assert.equal(fail.verdict.verdict, 'First impression fails');
  assert.equal(fail.failingGates[0].id, 'G1');
});

test('the design rubric method is its own reference; the shared review rubric is untouched', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const pluginRoot = path.resolve(__dirname, '..', '..');
  const read = (rel) => fs.readFileSync(path.join(pluginRoot, rel), 'utf8').replace(/\r\n/g, '\n');
  const method = read('references/design-rubric.md');
  for (const heading of ['## What is judged: 3 categories, 10 sub-dimensions', '## Severity and critical gates', '## Finding issues consistently', '## Scores and verdict']) {
    assert.ok(method.includes(`\n${heading}\n`), heading);
  }
  assert.match(method, /score = 5 - 4 \* tanh\(0\.2 \* issue weight\)/);
  assert.match(read('references/design-rubric-checks.md'), /\[design-rubric\.md\]\(design-rubric\.md\)/);
  const critique = read('references/design-critique.md');
  assert.doesNotMatch(critique, /design-rubric|grade-design-review|"measure"/, 'create-site and exceptional-web-design keep their existing review');
  assert.match(critique, /\n## Rubric\n\nScore each category from 0 to 4\./);
});

test('a judgment item covered by a confirmed measured issue on the same page is counted once', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [page((p) => { p.viewports.mobile.document.scrollWidth = 600; })] };
  const fail = { result: 'fail', evidence: 'Table columns cut off on mobile.', screenshot: 'shots/home-mobile-fold.jpg' };
  const pages = { '/': { ...Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }])), 'J-06': fail } };
  const g = buildGrade(evidence, { candidates: { 'RES-01': { decision: 'confirm' } }, pages }, {});
  assert.deepEqual(g.issues.map((i) => i.key), ['RES-01']);
  assert.deepEqual(g.merged.map((m) => [m.key, m.coveredBy]), [['J-06', 'RES-01']]);
  assert.equal(g.categories.find((c) => c.id === 'usability').score, 4.21, 'scored once');
  const reason = 'The page uses an intentional horizontally scrolling gallery that is fully reachable.';
  const kept = buildGrade(evidence, { candidates: { 'RES-01': { decision: 'dismiss', reason } }, pages }, {});
  assert.deepEqual(kept.issues.map((i) => i.key), ['J-06'], 'a dismissed measurement does not cover the judgment');
  assert.deepEqual(kept.merged, []);
});

test('form pages are judged by J-25, not the landing-page call-to-action items', () => {
  const cat = loadCatalog();
  const item = (id) => cat.issues.find((i) => i.id === id);
  for (const id of ['J-02', 'J-15']) assert.match(item(id).applies, /n\/a for pages whose main content is a form/, `${id} excludes form pages`);
  const j25 = item('J-25');
  assert.equal(j25.severity, 'major', 'a form whose main action is unclear stops visitors finishing it');
  assert.equal(j25.gate, undefined, 'a form-page item never fails a critical gate');
  assert.match(j25.trigger, /below the first screen is not a failure/);
  assert.ok(judgmentIds().includes('J-25'));
});

test('cramped mobile layouts are minor on one page and major on 2 or more; only concrete breakage fails gate G5', () => {
  const cat = loadCatalog();
  const item = (id) => cat.issues.find((i) => i.id === id);
  const j06 = item('J-06');
  assert.equal(j06.gate, 'G5');
  assert.match(j06.trigger, /Cramped but readable layouts .* are not breakage; judge them with J-26/);
  const j26 = item('J-26');
  assert.equal(j26.severity, 'minor');
  assert.deepEqual(j26.siteWide, { minShare: 0, minPages: 2, severity: 'major' });
  assert.equal(j26.gate, undefined, 'a cramped layout never fails a critical gate');
  assert.equal(j26.dimension, 'RA');
  assert.ok(judgmentIds().includes('J-26'));
});

test('every checklist item says in plain words what a visitor experiences', () => {
  const cat = loadCatalog();
  for (const i of cat.issues) {
    assert.ok(typeof i.impact === 'string' && i.impact.length >= 30, `${i.id} needs an impact sentence`);
    assert.doesNotMatch(i.impact, /\b(axe|CLS|landmark-|aria-)\b/, `${i.id} impact should avoid technical terms`);
  }
});

test('human-review items: content overload is major, monotony and mobile navigation are minor, none is a gate', () => {
  const cat = loadCatalog();
  const item = (id) => cat.issues.find((i) => i.id === id);
  assert.equal(item('J-27').severity, 'major');
  assert.equal(item('J-28').severity, 'minor');
  assert.equal(item('J-29').severity, 'minor');
  for (const id of ['J-27', 'J-28', 'J-29']) {
    assert.equal(item(id).gate, undefined, `${id} is not a gate`);
    assert.ok(judgmentIds().includes(id));
  }
  assert.match(item('J-05').trigger, /form controls/);
});

test('site-wide: spacing and font-size sprawl count as major on 60% of pages (at least 3); DS-01 is not added on top', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const cat = loadCatalog();
  for (const id of ['TYP-08', 'LAY-01']) assert.deepEqual(cat.issues.find((i) => i.id === id).siteWide, { minShare: 0.6, minPages: 3, severity: 'major' });
  const sprawl = (p) => { p.viewports.desktop.spacing = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i * 4 + 6), 1])); p.viewports.desktop.textBlocks = Array.from({ length: 12 }, (_, i) => ({ ...p.viewports.desktop.textBlocks[0], fontSize: 14 + i })); };
  const pages = (n, bad) => Array.from({ length: n }, (_, i) => page((p) => { p.route = i ? `/p${i}` : '/'; if (i < bad) sprawl(p); }));
  const grade = (n, bad, extra = {}) => {
    const evidence = { baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: pages(n, bad) };
    const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
    const judged = { candidates: {}, pages: Object.fromEntries(evidence.pages.map((p) => [p.route, { ...pass, ...extra }])) };
    return buildGrade(evidence, judged, {});
  };
  const wide = grade(5, 3);
  for (const k of ['LAY-01', 'TYP-08']) {
    const i = wide.issues.find((x) => x.key === k);
    assert.equal(i.severity, 'major', `${k} on 3 of 5 pages`);
    assert.deepEqual(i.siteWide, { found: 3, total: 5 });
    assert.match(i.summaries[0].text, /Found on 3 of 5 pages/);
  }
  assert.equal(grade(5, 2).issues.find((x) => x.key === 'LAY-01').severity, 'minor', '2 of 5 pages is not site-wide');
  assert.equal(grade(2, 2).issues.find((x) => x.key === 'LAY-01').severity, 'minor', 'fewer than 3 pages is never site-wide');
  const fail = { result: 'fail', evidence: 'Two button styles.', screenshot: 'shots/home-desktop-full.jpg' };
  assert.ok(!grade(5, 3, { 'J-05': fail }).issues.some((i) => i.key === 'DS-01'), 'two site-wide majors already count the missing system');
  assert.ok(grade(5, 2, { 'J-05': fail }).issues.some((i) => i.key === 'DS-01'), 'scattered consistency problems still add DS-01');
});

test('DS-01 is derived from three or more confirmed consistency issues and adds one major on top of them', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade, derivedIssues } = require('../lib/design-grade/grade');
  const cat = loadCatalog();
  const ds = cat.issues.find((i) => i.id === 'DS-01');
  assert.equal(ds.detection, 'derived');
  for (const id of ds.derivedFrom) assert.ok(cat.issues.some((i) => i.id === id), `${id} exists`);
  assert.ok(!judgmentIds().includes('DS-01'), 'the judge never answers derived items');

  const mk = (key) => ({ key, id: key, title: cat.issues.find((i) => i.id === key).title, routes: ['/'], viewports: ['desktop'], aboveFold: false });
  assert.deepEqual(derivedIssues([mk('LAY-01'), mk('TYP-08')]), []);
  const three = derivedIssues([mk('LAY-01'), mk('TYP-08'), mk('J-04'), mk('ACC-01')]);
  assert.equal(three.length, 1);
  assert.deepEqual(three[0].derivedFrom, ['LAY-01', 'TYP-08', 'J-04']);
  assert.equal(three[0].severity, 'major');
  assert.deepEqual(derivedIssues([mk('LAY-01'), mk('TYP-08'), mk('J-04')], 'first-impression'), [], 'profiles without scores skip derived items');
  // A judged item counts only when it recurs on 2 or more pages: one odd component is not a missing design system.
  const judgedOn = (key, routes) => ({ ...mk(key), detection: 'judgment', routes });
  assert.equal(ds.judgedMinPages, 2);
  assert.deepEqual(derivedIssues([mk('LAY-01'), mk('TYP-08'), judgedOn('J-05', ['/officer (Officer)'])]), [], 'J-05 on one page does not make DS-01');
  assert.deepEqual(derivedIssues([mk('LAY-01'), mk('TYP-08'), judgedOn('J-05', ['/ (Visitor)', '/ (Reviewer)'])]), [], 'one page seen by two users is still one page');
  assert.equal(derivedIssues([mk('LAY-01'), mk('TYP-08'), judgedOn('J-05', ['/', '/cases'])]).length, 1, 'J-05 on two pages counts');

  const evidence = { baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [page(), page((p) => { p.route = '/about'; })] };
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const fail = (t) => ({ result: 'fail', evidence: t, screenshot: 'shots/home-desktop-full.jpg' });
  const fails = { 'J-04': fail('Uneven gaps.'), 'J-05': fail('Two button styles.'), 'J-10': fail('Mixed icon styles.') };
  const onePage = buildGrade(evidence, { candidates: {}, pages: { '/': { ...pass, ...fails }, '/about': pass } }, {});
  assert.ok(!onePage.issues.some((i) => i.key === 'DS-01'), 'judged fails on a single page do not make DS-01');
  const judged = { candidates: {}, pages: { '/': { ...pass, ...fails }, '/about': { ...pass, ...fails } } };
  const g = buildGrade(evidence, judged, {});
  const d = g.issues.find((i) => i.key === 'DS-01');
  assert.ok(d, 'derived issue is reported');
  assert.ok(d.impact);
  assert.ok(['J-04', 'J-05', 'J-10'].every((k) => g.issues.some((i) => i.key === k)), 'the individual issues are still reported');
  assert.equal(g.categories.find((c) => c.id === 'craft').score, 3.15, 'craft: DS-01 and J-05 majors + J-04 and J-10 minors = issue weight 2.5');
  const { render } = require('../lib/design-grade/render-report');
  assert.match(render(g), /What visitors experience<\/div><div class="impact-block">/);
  assert.match(render(g), /combined from other checks/);
  // Cards open from the keyboard: a native button header that names the body it controls.
  const html = render(g);
  assert.match(html, /<button type="button" class="finding-header" aria-expanded="false" aria-controls="issue-body-DS-01">[\s\S]*?<\/button>\s*<div class="finding-body" id="issue-body-DS-01">/);
  assert.doesNotMatch(html, /<div class="finding-header"/);
  // On phones the shared shell hides the sidebar; the report shows it as a row of tabs instead.
  assert.match(html, /@media\(max-width:768px\)\{\s*\.layout\{flex-direction:column;\}\s*\.sidebar\{display:flex;/);
});

test('accessibility: built with the /audit-accessibility engine, so groups, blocking, and the 55 criteria match it', () => {
  const { buildAccessibility } = require('../lib/design-grade/accessibility');
  const { normalizeAxeResult } = require('../lib/a11y/axe-runner');
  const { makeFinding } = require('../lib/a11y/report');
  const { PINNED } = require('../lib/a11y/deps');
  const contrast = normalizeAxeResult({ id: 'color-contrast', impact: 'serious', tags: ['wcag2aa', 'wcag143'], help: 'Elements must meet minimum color contrast ratio thresholds', nodes: [{ target: ['p.note'], html: '<p class="note">x</p>', failureSummary: 'contrast 2.9:1' }] }, 'violation');
  const region = normalizeAxeResult({ id: 'region', impact: 'moderate', tags: ['cat.keyboard', 'best-practice'], help: 'All page content should be contained by landmarks', nodes: [{ target: ['div.x'], html: '<div class="x"></div>' }] }, 'violation');
  const unsure = normalizeAxeResult({ id: 'color-contrast', impact: 'serious', tags: ['wcag2aa', 'wcag143'], help: 'Contrast over an image', nodes: [{ target: ['h1'], html: '<h1>x</h1>' }] }, 'needsReview');
  const focus = makeFinding({ id: 'pp-focus-not-visible', impact: 'serious', wcag: ['2.4.7'], heuristic: true, description: 'Focus is not visible', nodes: [{ target: 'a.cta', html: '', summary: '' }] });
  const run = (findings, extra = {}) => ({ findings, checkErrors: [], axeVersion: PINNED['axe-core'], title: 'Home', ...extra });
  const page = (findings, extra, route = '/', path = '/') => ({ route, path, viewports: { desktop: {}, mobile: {} }, a11yAudit: { desktop: run(findings, extra), mobile: run(findings, extra) }, collectionErrors: [] });

  const clean = buildAccessibility({ pages: [page([region])] });
  assert.equal(clean.result, 'pass');
  // A page that failed after the early checks started still has an audit entry; it is incomplete, not a pass.
  const broke = page([]);
  broke.viewports.mobile = { error: 'Timeout 30000ms exceeded' };
  const partial = buildAccessibility({ pages: [broke] });
  assert.equal(partial.result, 'incomplete');
  assert.ok(partial.coverage.missing.some((m) => /\/ mobile: the page did not load/.test(m)), JSON.stringify(partial.coverage.missing));
  assert.equal(clean.findings.length, 0);
  assert.equal(clean.bestPractice[0].rule, 'region', 'best-practice rules are listed separately');
  assert.equal(clean.criteriaCounts.total, 55);
  assert.equal(clean.criteria.find((c) => c.id === '3.3.7').status, 'manual');
  assert.equal(clean.criteria.find((c) => c.id === '1.4.3').status, 'no-failures');
  assert.equal(clean.engine.matchesAudit, true);

  const failing = buildAccessibility({ pages: [page([contrast, region])] });
  assert.equal(failing.result, 'fail');
  assert.equal(failing.findings[0].group, 'must-fix');
  assert.equal(failing.criteria.find((c) => c.id === '1.4.3').status, 'failed');
  assert.deepEqual(failing.findings[0].viewports, ['desktop', 'mobile'], 'one finding with an occurrence per width');

  const toVerify = buildAccessibility({ pages: [page([focus, unsure])] });
  assert.equal(toVerify.result, 'pass', 'heuristic findings and needs-review items never fail, as in /audit-accessibility');
  assert.deepEqual(toVerify.findings.map((f) => f.group), ['verify', 'verify']);
  assert.equal(toVerify.criteria.find((c) => c.id === '2.4.7').status, 'review');

  const errored = buildAccessibility({ pages: [page([], { checkErrors: [{ check: 'keyboard', message: 'timeout' }] })] });
  assert.equal(errored.result, 'incomplete');
  assert.equal(errored.criteria.find((c) => c.id === '2.1.2').status, 'incomplete');
  const notRun = buildAccessibility({ pages: [{ route: '/', viewports: { desktop: {}, mobile: {} }, collectionErrors: [] }] });
  assert.equal(notRun.result, 'incomplete', 'evidence without the checks cannot pass');

  const twoUsers = buildAccessibility({ pages: [page([], {}, '/ (Visitor)', '/'), page([], {}, '/ (Agent)', '/')] });
  assert.ok(!twoUsers.findings.some((f) => f.rule === 'pp-page-title-duplicate'), 'the same path seen as another user is not a duplicate title');
  const twoPaths = buildAccessibility({ pages: [page([], {}, '/', '/'), page([], {}, '/cases', '/cases')] });
  assert.equal(twoPaths.findings.find((f) => f.rule === 'pp-page-title-duplicate').group, 'verify');

  const older = buildAccessibility({ pages: [page([], { axeVersion: '4.10.3' })] });
  assert.equal(older.engine.matchesAudit, false);
  assert.match(older.summary, /not \d+\.\d+\.\d+ as \/audit-accessibility uses/);
});

test('the accessibility result is reported next to the design verdict and never changes it', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const p = page();
  p.collectionErrors = [{ viewport: 'desktop', step: 'a11y-checks', error: 'timeout' }];
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [p] };
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const g = buildGrade(evidence, { candidates: {}, pages: { '/': pass } }, {});
  assert.ok(g.accessibility, 'grade carries the accessibility result');
  assert.equal(g.coverage.complete, true, 'an accessibility probe failure is not a design coverage gap');
  assert.ok(g.accessibility.coverage.missing.some((m) => /a11y-checks failed/.test(m)));
  assert.equal(g.accessibility.result, 'incomplete');
  const { render } = require('../lib/design-grade/render-report');
  const html = render(g);
  assert.match(html, /Accessibility · WCAG 2\.2 Level AA/);
  assert.match(html, /<h2 id="accessibility">/);
  assert.match(html, /This result does not change the design verdict/);
  if (g.accessibility.findings.length) {
    assert.match(html, /class="filter-btn expand-all" data-cards="#a11yContainer \.finding-card"/, 'accessibility findings can all be opened at once');
    assert.match(html, /aria-controls="a11y-body-0">[\s\S]*?<div class="finding-body" id="a11y-body-0">/);
  }
});

test('reviewer feedback v2.9: J-26 on 2 pages, 14 font sizes on one page, and the evidence that sets the severity first', () => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const cramped = { result: 'fail', evidence: 'Stat cards stay side by side and labels wrap one word per line.', screenshot: 'shots/home-mobile-full.jpg', viewports: ['mobile'] };
  const grade = (pages, answers) => buildGrade({ baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages },
    { candidates: {}, pages: Object.fromEntries(pages.map((p) => [p.route, { ...pass, ...(answers[p.route] || {}) }])) }, {});
  const three = ['/', '/cases', '/help'].map((r) => page((p) => { p.route = r; }));
  const j26 = (routes) => grade(three, Object.fromEntries(routes.map((r) => [r, { 'J-26': cramped }]))).issues.find((i) => i.key === 'J-26');
  assert.equal(j26(['/cases']).severity, 'minor', 'one cramped page is minor');
  assert.equal(j26(['/cases', '/help']).severity, 'major', 'the same cramped layout on 2 pages is a pattern');
  assert.match(j26(['/cases', '/help']).summaries[0].text, /Found on 2 different pages/);

  const sizes = (n) => (p) => { p.viewports.desktop.textBlocks = Array.from({ length: n }, (_, i) => ({ ...p.viewports.desktop.textBlocks[0], fontSize: 12 + i })); };
  const typ08 = (n) => grade([page(sizes(n)), ...['/a', '/b', '/c'].map((r) => page((p) => { p.route = r; }))], {}).issues.find((i) => i.key === 'TYP-08');
  assert.equal(typ08(12).severity, 'minor', '12 sizes on 1 of 4 pages is not site-wide');
  assert.equal(typ08(14).severity, 'major', '14 sizes on one page is severe on its own');
  const allSevere = grade(['/', '/a', '/b'].map((r) => page((p) => { p.route = r; sizes(14)(p); p.viewports.desktop.spacing = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i * 4 + 6), 1])); })), {});
  assert.deepEqual(allSevere.issues.find((i) => i.key === 'TYP-08').siteWide, { found: 3, total: 3 }, 'still site-wide when each page is already major');
  assert.ok(!allSevere.issues.some((i) => i.key === 'DS-01'), 'DS-01 does not count the same sprawl again');

  const small = (fs) => (p) => { p.viewports.mobile.textBlocks = [{ ...p.viewports.desktop.textBlocks[0], fontSize: fs, text: 'A paragraph of mobile text long enough to count as body copy.', textLength: 60 }]; };
  const res05 = grade([page((p) => { small(13)(p); }), page((p) => { p.route = '/form'; small(11.5)(p); })], {}).issues.find((i) => i.key === 'RES-05');
  assert.equal(res05.severity, 'major');
  assert.equal(res05.summaries[0].route, '/form', 'the page below 12px, which makes it major, is shown first');
  assert.match(res05.instances[0].detail, /^11\.5px/);
});

test('the report uses the same shell as the audit-permissions report: tabs, stat cards, expandable issues', () => {
  const path = require('path');
  const { SHELL_CSS } = require('../lib/design-grade/report-shell');
  const tpl = committed(path.join(__dirname, '..', '..', 'skills', 'audit-permissions', 'assets', 'audit-report.html'));
  assert.equal(SHELL_CSS, tpl.slice(tpl.indexOf('<style>') + 7, tpl.indexOf('</style>')), 'copy the audit-report.html <style> block into report-shell.js');

  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const { render } = require('../lib/design-grade/render-report');
  const p = page((x) => { x.viewports.desktop.document.hasFavicon = false; });
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [p] };
  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const g = buildGrade(evidence, { candidates: { 'CON-03': { decision: 'confirm' } }, pages: { '/': { ...pass, 'J-02': { result: 'fail', evidence: 'No primary button.', screenshot: 'shots/home-desktop-fold.jpg' } } } }, {});
  const html = render(g, { siteName: 'Contoso <Repairs>' });
  for (const tab of ['overview', 'issues', 'accessibility', 'checks']) {
    assert.match(html, new RegExp(`<button type="button" class="nav-btn[^"]*" data-tab="${tab}">`), `${tab} nav button`);
    assert.match(html, new RegExp(`<div class="section[^"]*" id="tab-${tab}">`), `${tab} section`);
  }
  assert.equal((html.match(/class="section active"/g) || []).length, 1, 'one tab is open at a time');
  assert.match(html, /<div class="topbar-sub">Contoso &lt;Repairs&gt;<\/div>/, 'site name is escaped');
  assert.match(html, /<img class="logo" src="data:image\/png;base64,/);
  assert.match(html, /AI-generated content may be incorrect/);
  assert.match(html, /<div class="finding-card" id="issue-J-02" data-filters="all major cat-message">/);
  assert.match(html, /<div class="finding-card" id="issue-CON-03"/);
  assert.match(html, /href="#issue-J-02"/, 'the overview links to the gate issue');
  const design = html.slice(html.indexOf('id="tab-overview"'), html.indexOf('id="tab-accessibility"'));
  assert.doesNotMatch(design, /data-filter="critical"|stat-label">Critical|critical (issue|gate)|>Critical</i, 'design issues are only major and minor');
  assert.match(html, /<div class="stat-label">Major<\/div>/);
  for (const gone of ['pages', 'run']) assert.doesNotMatch(html, new RegExp(`data-tab="${gone}"`), `no ${gone} tab`);
  assert.doesNotMatch(html, /tanh|Dismissed/, 'no score formula and no dismissed-findings section');
  const visible = html.replace(/<style>[^]*?<\/style>|<script>[^]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(visible, /\bgates?\b/i, 'the report says critical, never gate');
  assert.match(visible, /Not ready because of a major issue: no dominant primary call to action \(\/\)\./, 'the verdict line names the issue behind it');
  assert.match(visible, /Fix these major issues first/);
  assert.doesNotMatch(html, /<script>[^]*<\/script>[^]*<script>/, 'one inline script');
});
