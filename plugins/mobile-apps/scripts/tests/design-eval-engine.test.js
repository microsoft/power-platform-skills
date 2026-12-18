'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { loadCatalog, judgmentIds, flowJudgmentIds } = require('../lib/design-grade/catalog');
const { scoreFromIssues, verdictFor } = require('../lib/design-grade/scoring');
const { buildGrade, validateJudgments, candidateIssues } = require('../lib/design-grade/grade');
const { judgePlan, completeJudgments } = require('../lib/design-grade/judge-plan');
const { render } = require('../lib/design-grade/render-report');
const { render: renderRubric, OUT: RUBRIC_MD } = require('../lib/design-grade/render-rubric');
const { normalizePreviewUrl, parseRequest, sanitizeDeep } = require('../lib/design-grade/request');
const { loadPlaywright, matchesIntegrity, AXE_SCRIPT } = require('../lib/design-grade/browser');
const { parseScreenMap, urlPattern, concretePath, navGraph, depths, discoverScreens, gradability, designOf, requiredQueryParams } = require('../lib/design-grade/app-project');
const { locate } = require('../lib/design-grade/locate-source');
const collect = require('../../skills/design-eval/scripts/collect');
const gradeCli = require('../../skills/design-eval/scripts/grade');
const { cleanScreen, evidence, seeded, block } = require('./helpers/design-eval-synthetic');

function tempApp(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-eval-app-'));
  const all = {
    'package.json': JSON.stringify({ dependencies: { '@microsoft/power-apps-native-host': '^1.0.0' } }),
    'app/_layout.tsx': 'export default function L() { return null; }',
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

const PREVIEW_MODULE = "// DATA SOURCE START - preview\nexport const x = 1;\n// DATA SOURCE END\n";

// Answers every judgment item "pass" on every graded screen, and confirms every candidate.
function passingJudgments(e) {
  const plan = judgePlan(e);
  const screens = {};
  for (const s of e.screens) {
    screens[s.key] = {};
    for (const id of judgmentIds()) if (!(plan.prefilled[s.key] || {})[id]) screens[s.key][id] = { result: 'pass' };
  }
  const candidates = Object.fromEntries(candidateIssues(e).map((c) => [c.key, { decision: 'confirm' }]));
  const flows = Object.fromEntries((e.flows || []).map((f) => [f.key, Object.fromEntries(flowJudgmentIds().map((id) => [id, { result: 'pass' }]))]));
  return { candidates, screens, flows, extra: [] };
}

test('catalog: every dimension, category, and gate is covered and judgment items are complete', () => {
  const cat = loadCatalog();
  assert.equal(cat.version, 'mobile-1.0.0');
  const dims = cat.categories.flatMap((c) => c.dimensions);
  assert.deepEqual([...dims].sort(), Object.keys(cat.dimensions).sort());
  for (const d of dims) assert.ok(cat.issues.some((i) => i.dimension === d), `dimension ${d} has no item`);
  for (const g of Object.keys(cat.gates)) assert.ok(cat.issues.some((i) => i.gate === g), `gate ${g} has no item`);
  assert.equal(new Set(cat.issues.map((i) => i.id)).size, cat.issues.length);
  for (const i of cat.issues) {
    assert.ok(cat.severities[i.severity], `${i.id} severity`);
    assert.ok(['S', 'M', 'L'].includes(i.effort), `${i.id} effort`);
    assert.ok(i.fix && i.fix.length, `${i.id} fix`);
    if (i.gate) assert.ok(i.gateWhen, `${i.id} gateWhen`);
    if (i.detection === 'judgment') assert.ok(i.pass_anchor && i.fail_example, `${i.id} anchors`);
    for (const c of i.coveredBy || []) assert.ok(cat.byId.get(c), `${i.id} coveredBy ${c}`);
  }
  assert.deepEqual(flowJudgmentIds(), ['J-32', 'J-33', 'J-34']);
});

test('the readable checklist is generated from the catalog and up to date', () => {
  assert.equal(fs.readFileSync(RUBRIC_MD, 'utf8'), renderRubric());
});

test('scoring keeps the shared formula and verdict order', () => {
  const issue = (severity) => ({ severity });
  assert.equal(scoreFromIssues([]), 5);
  assert.equal(scoreFromIssues([issue('minor')]), 4.8);
  assert.equal(scoreFromIssues([issue('major')]), 4.21);
  assert.equal(scoreFromIssues([issue('major'), issue('major')]), 3.48);
  assert.equal(verdictFor({ major: 1, minor: 0, gates: 0 }, true).verdict, 'Not ready');
  assert.equal(verdictFor({ major: 0, minor: 3, gates: 0 }, true).verdict, 'Incomplete');
  assert.equal(verdictFor({ major: 0, minor: 3, gates: 0 }, false).verdict, 'Ready');
});

test('a clean app with all-pass judgments is Ready with full scores', () => {
  const e = evidence();
  const g = buildGrade(e, passingJudgments(e));
  assert.equal(g.verdict.verdict, 'Ready');
  assert.deepEqual(g.categories.map((c) => c.score), [5, 5, 5]);
  assert.equal(g.platform, 'mobile');
});

test('judgment validation lists missing answers, bad dismissals, and unknown screens', () => {
  const e = seeded((s) => { s.themes.light.overflowers = [{ selector: 'div', right: 420, width: 400 }]; });
  const j = passingJudgments(e);
  delete j.screens['/home']['J-01'];
  j.candidates['LAY-01'] = { decision: 'dismiss', reason: 'nope' };
  j.screens['/ghost'] = {};
  const errors = validateJudgments(e, j).join('\n');
  assert.match(errors, /\/home: missing result for J-01/);
  assert.match(errors, /dismissing LAY-01 needs a reason/);
  assert.match(errors, /"\/ghost" is not a graded screen/);
});

test('a confirmed measured issue absorbs the judgment item it covers on the same screen', () => {
  const e = seeded((s) => { s.themes.light.overflowers = [{ selector: 'div', right: 420, width: 400 }]; });
  const j = passingJudgments(e);
  j.screens['/home']['J-22'] = { result: 'fail', evidence: 'Row cut off at the right edge.', screenshot: 'shots/home-light-fold.jpg' };
  const g = buildGrade(e, j);
  assert.ok(g.issues.some((i) => i.key === 'LAY-01'));
  assert.ok(!g.issues.some((i) => i.key === 'J-22'));
  assert.deepEqual(g.merged.map((m) => m.key), ['J-22']);
  assert.deepEqual(g.failingGates.map((x) => x.id), ['G3']);
});

test('a dismissed candidate does not count but stays listed', () => {
  const e = seeded((s) => { s.themes.light.topChrome = 260; });
  const j = passingJudgments(e);
  j.candidates['LAY-05'] = { decision: 'dismiss', reason: 'The header is a large search panel the plan asks for at the top.' };
  const g = buildGrade(e, j);
  assert.equal(g.verdict.verdict, 'Ready');
  assert.deepEqual(g.dismissed.map((d) => d.key), ['LAY-05']);
});

test('an issue found on most screens counts app-wide, and three system checks add DS-01', () => {
  const e = evidence([cleanScreen('/a'), cleanScreen('/b'), cleanScreen('/c')]);
  e.app.navigation = { edges: {}, tabRoots: ['/a', '/b', '/c'], entry: '/a', depth: { '/a': 0, '/b': 1, '/c': 1 } };
  for (const s of e.screens) {
    s.themes.light.spacing = { 4: 1, 7: 1, 9: 1, 13: 1, 16: 1, 18: 1 };
    s.themes.light.radii = { 2: 1, 6: 1, 10: 1, 14: 1, 20: 1 };
    s.themes.light.shadows = { a: 1, b: 1, c: 1, d: 1 };
  }
  e.screens[0].themes.light.spacing = { 4: 1, 8: 1, 12: 1, 16: 1, 24: 1 };
  const g = buildGrade(e, passingJudgments(e));
  const sys1 = g.issues.find((i) => i.key === 'SYS-01');
  assert.equal(sys1.severity, 'minor', 'found on 2 of 3 screens is below the app-wide share');
  assert.ok(g.issues.some((i) => i.key === 'DS-01'));
});

test('judge plan pre-fills what the evidence settles and copies shared screens between users', () => {
  const a = cleanScreen('/home (Inspector)', { role: 'Inspector', path: '/home', pattern: '/home' });
  const b = cleanScreen('/home (Supervisor)', { role: 'Supervisor', path: '/home', pattern: '/home' });
  const c = cleanScreen('/review', { path: '/review', pattern: '/review' });
  const e = evidence([a, b, c]);
  const plan = judgePlan(e);
  assert.equal(plan.shared['/home (Supervisor)'].sameAs, '/home (Inspector)');
  assert.equal(plan.prefilled['/review']['J-03'].result, 'n/a');
  assert.equal(plan.prefilled['/review']['J-10'].result, 'n/a');
  assert.ok(!plan.prefilled['/home (Inspector)']['J-03']);
  const j = { screens: { '/home (Inspector)': { 'J-24': { result: 'fail', evidence: 'x' } }, '/home (Supervisor)': { 'J-01': { result: 'pass' } } } };
  const done = completeJudgments(e, j);
  assert.equal(done.screens['/home (Supervisor)']['J-24'].copiedFrom, '/home (Inspector)');
  assert.equal(done.screens['/home (Supervisor)']['J-01'].result, 'pass');
});

test('report renders every tab, escapes screen text, and names the app', () => {
  const e = seeded((s) => { s.themes.light.textBlocks.push(block('<script>alert(1)</script> undefined')); });
  const g = buildGrade(e, passingJudgments(e));
  g.appName = 'Field <Safety>';
  const html = render(g);
  for (const tab of ['overview', 'screens', 'issues', 'accessibility', 'checks']) assert.match(html, new RegExp(`id="tab-${tab}"`));
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /Field &lt;Safety&gt;/);
});

test('preview URLs must be local and requests are closed to unknown fields', () => {
  assert.deepEqual(normalizePreviewUrl('http://localhost:19006/home?x=1'), { url: 'http://localhost:19006' });
  assert.ok(normalizePreviewUrl('https://contoso.example').error);
  assert.ok(normalizePreviewUrl('http://user:pw@localhost:1').error);
  assert.ok(normalizePreviewUrl('file:///etc/passwd').error);
  assert.match(parseRequest('{"url":"x","shell":"rm"}', { url: (v) => typeof v === 'string' }).error, /Unknown field/);
  assert.equal(sanitizeDeep({ a: ['see https://x.example/p?sig=abc'] }).a[0], 'see https://x.example/p');
});

test('collect validates the request: app folder, roles, tasks, and selectors', () => {
  const app = tempApp({});
  const run = (req) => collect.parseArgs(['--input', '-'], { readStdin: () => JSON.stringify(req) });
  assert.match(run({ url: 'http://localhost:8081', project: os.tmpdir() }).error, /Power Apps mobile app folder/);
  assert.ok(!run({ url: 'http://localhost:8081', project: app }).error);
  assert.match(run({ url: 'http://localhost:8081', project: app, exclude: ['a{}'] }).error, /plain CSS selector/);
  assert.match(collect.parseRoles([{ name: 'A', screens: ['nope'] }], ['/home']).error, /paths/);
  const roles = collect.parseRoles([{ name: 'Supervisor', setup: [{ goto: '/profile' }, { click: 'View as Supervisor' }] }], ['/home']).roles;
  assert.deepEqual(roles[0].screens, ['/home']);
  assert.match(collect.parseFlows([{ name: 'T', role: 'X', start: '/home', steps: [{ click: 'Go' }] }], roles).error, /role must be one of/);
  assert.match(collect.parseFlows([{ name: 'T', role: 'Supervisor', start: '/home', steps: [{ run: 'x' }] }], roles).error, /use one of/);
});

test('app discovery reads the Screen Map, fills dynamic routes from fixtures, and maps navigation', () => {
  const plan = `# Plan\n\n### Screen Map\n\n| Screen | Route | File | Presentation | Purpose |\n|---|---|---|---|---|\n| Login | \`/login\` | \`app/login.tsx\` | default | Sign-in |\n| Home | \`/(app)/home\` | \`app/(app)/(tabs)/home.tsx\` | default | Today |\n| Inspection | \`/(app)/inspections/[id]\` | \`app/(app)/inspections/[id].tsx\` | default | One |\n| Visit | \`/(app)/visit\` | \`app/(app)/visit.tsx\` | default | Missing |\n\n### Navigation Contracts\n`;
  const root = tempApp({
    'native-app-plan.md': plan,
    'app/(app)/(tabs)/_layout.tsx': 'import { Tabs } from "expo-router"; export default () => <Tabs />;',
    'app/(app)/(tabs)/home.tsx': "router.push(`/(app)/inspections/${id}`);",
    'app/(app)/inspections/[id].tsx': 'export default () => null;',
    'src/hooks/data/fixtures/inspections.ts': "export const f = [{ id: 'insp-7', title: 'A' }];",
    'src/hooks/data/inspections.ts': PREVIEW_MODULE,
    'brand/tokens.ts': "export const tokens = { color: { accent: '#007d48' }, type: { body: { family: 'Inter' } } };",
  });
  assert.equal(parseScreenMap(plan).length, 4);
  assert.equal(urlPattern('/(app)/(tabs)/inspections/index'), '/inspections');
  assert.equal(concretePath('/inspections/[id]', { inspections: ['insp-7'] }), '/inspections/insp-7');
  const found = discoverScreens(root);
  assert.deepEqual(found.screens.map((s) => s.path), ['/home', '/inspections/insp-7', null]);
  assert.ok(found.screens[2].missing);
  const graph = navGraph(root);
  assert.deepEqual(graph.tabRoots, ['/home']);
  assert.deepEqual(depths(graph, '/home'), { '/home': 0, '/inspections/[id]': 1 });
  assert.equal(gradability(root).gradable, true);
  assert.deepEqual(designOf(root).tokens.colors, { accent: '#007d48' });
  assert.deepEqual(designOf(root).fonts, ['Inter']);
  assert.deepEqual(designOf(root).loadedFonts, []);
});

test('an app without sample data, or with every source wired, is not gradable', () => {
  assert.equal(gradability(tempApp({})).gradable, false);
  const wired = tempApp({ 'src/hooks/data/x.ts': '// DATA SOURCE START - dataverse cr1_x\nexport const x = 1;\n// DATA SOURCE END\n' });
  assert.match(gradability(wired).reason, /connected to real data/);
});

test('source hints point at validator lines, quoted text, and the design tokens', () => {
  const root = tempApp({ 'app/(app)/home.tsx': "const a = 1;\n<Text>Due undefined</Text>\n", 'brand/tokens.ts': "export const tokens = { color: { text: '#999999' } };" });
  const grade = {
    screens: [{ key: '/home', file: 'app/(app)/home.tsx' }],
    issues: [
      { id: 'SYS-07', routes: ['/home'], instances: [{ route: '/home', selector: 'app/(app)/home.tsx:2', detail: 'raw-hex' }] },
      { id: 'CON-01', routes: ['/home'], instances: [{ route: '/home', selector: 'span', detail: 'undefined: "Due undefined"' }] },
      { id: 'ACC-01', routes: ['/home'], instances: [] },
    ],
  };
  locate(grade, root);
  assert.equal(grade.issues[0].sourceHints[0].line, 2);
  assert.equal(grade.issues[1].sourceHints[0].file, 'app/(app)/home.tsx');
  assert.equal(grade.issues[2].sourceHints[0].file, 'brand/tokens.ts');
});

test('grade CLI accepts only run folders inside a mobile app and enforces re-checks', () => {
  const root = tempApp({});
  const runs = path.join(root, 'docs', 'design-eval');
  const prev = path.join(runs, '2026-12-01T00-00-00-000');
  const cur = path.join(runs, '2026-12-02T00-00-00-000');
  for (const d of [prev, cur]) fs.mkdirSync(d, { recursive: true });
  const e = evidence();
  fs.writeFileSync(path.join(cur, 'evidence.json'), JSON.stringify(e));
  const prevJ = passingJudgments(e);
  prevJ.screens['/home']['J-29'] = { result: 'fail', evidence: 'Default blue on grey cards.' };
  fs.writeFileSync(path.join(prev, 'judgments.json'), JSON.stringify(prevJ));
  fs.writeFileSync(path.join(prev, 'grade.json'), JSON.stringify(buildGrade(e, prevJ)));
  assert.match(gradeCli.resolveRun(os.tmpdir()).error, /run folder/);
  const out = gradeCli.writeCandidates(cur, e);
  assert.deepEqual(out.recheck, ['/home J-29']);
  const j = passingJudgments(e);
  fs.writeFileSync(path.join(cur, 'judgments.json'), JSON.stringify(j));
  const args = { action: 'grade', open: false, ...gradeCli.resolveRun(cur) };
  const r = gradeCli.run(args);
  assert.equal(r.code, 1);
  assert.match(r.err, /J-29.*failed in the previous run; a pass needs evidence/);
  j.screens['/home']['J-29'] = { result: 'pass', evidence: 'The brand green now fills the primary button and the selected tab.' };
  fs.writeFileSync(path.join(cur, 'judgments.json'), JSON.stringify(j));
  const ok = gradeCli.run(args);
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(ok.out.resolvedSinceLast, ['J-29']);
  assert.ok(fs.existsSync(path.join(cur, 'report.html')));
});

test('browser tooling: explicit Playwright override only, and the axe hash check', () => {
  assert.equal(loadPlaywright({ env: { DESIGN_EVAL_PLAYWRIGHT: '/nonexistent/playwright' } }), null);
  let looked = false;
  assert.equal(loadPlaywright({ env: {}, find: () => { looked = true; return null; } }), null);
  assert.ok(looked);
  assert.equal(matchesIntegrity(Buffer.from('tampered'), AXE_SCRIPT.integrity), false);
});

test('dynamic routes use the Data column entity, and screens needing a query param are reached by tapping', () => {
  assert.equal(concretePath('/counts/[id]', { countLines: ['cl-1'], countTasks: ['ct-1'] }, 'useCountTask(id), useCountLinesByTask(id)'), '/counts/ct-1');
  assert.equal(concretePath('/counts/[id]', { countLines: ['cl-1'], countTasks: ['ct-1'] }), null, 'ambiguous without a hint');
  const plan = '### Navigation Contracts\n\n| Route | Params | Opened by |\n|---|---|---|\n| `/(app)/counts/[id]` | `id: string` | Home |\n| `/(app)/counts/[id]/count` | `id: string`, `lineId: string` | Count task |\n| `/(app)/inspections/[id]/finding` | `id: string`, `findingId?: string` | Detail |\n';
  assert.deepEqual(requiredQueryParams(plan), { '/counts/[id]/count': ['lineId'] });
});
