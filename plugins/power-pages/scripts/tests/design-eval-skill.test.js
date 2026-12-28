'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const collect = require('../../skills/design-eval/scripts/collect');
const grade = require('../../skills/design-eval/scripts/grade');
const { judgmentIds } = require('../lib/design-grade/catalog');
const { page: syntheticPage } = require('./design-grade-synthetic');

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-eval-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'powerpages.config.json'), '{"siteName":"Harbor Tide"}');
  fs.mkdirSync(path.join(root, 'src', 'styles'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'styles', 'theme.css'), ':root {\n  --color-primary: #0b4f6c;\n}\nbody { font-size: 15px; }\n');
  return root;
}

function runWith(root, evidencePages, stamp = new Date('2026-01-01T10:00:00Z')) {
  const runDir = collect.createRunDir(root, stamp);
  fs.writeFileSync(path.join(runDir, 'evidence.json'), JSON.stringify({ baseUrl: 'http://localhost:5173', viewports: { desktop: {}, mobile: {} }, pages: evidencePages }));
  return runDir;
}

const passAll = () => Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));

function call(fn, request, options = {}) {
  let out = '';
  let err = '';
  const code = fn(['--input', '-'], { write: (s) => { out += s; }, writeError: (s) => { err += s; }, readStdin: () => JSON.stringify(request), ...options });
  return { code, err, json: out ? JSON.parse(out) : null };
}

test('collect accepts only a Power Pages project, a safe URL, known fields, and at most ten routes', (t) => {
  const root = project(t);
  const parse = (req) => collect.parseArgs(['--input', '-'], { readStdin: () => JSON.stringify(req) });
  assert.deepEqual(parse({ url: 'http://localhost:5173/?x=1', project: root }), { url: 'http://localhost:5173', routes: ['/'], project: root, exclude: [], roles: [{ name: null, about: null, setup: [], routes: ['/'] }], flows: [] });
  assert.match(parse({ url: 'http://localhost:5173', project: os.tmpdir() }).error, /powerpages\.config\.json/);
  assert.match(parse({ url: 'file:///etc/passwd', project: root }).error, /http/i);
  assert.match(parse({ url: 'http://localhost:5173', project: root, shell: 'x' }).error, /Unknown field/);
  assert.match(parse({ url: 'http://localhost:5173', project: root, routes: Array.from({ length: 11 }, (_, i) => `/p${i}`) }).error, /at most 10/);
  assert.match(collect.parseArgs(['--url', 'http://x']).error, /Usage/);
});

test('collect accepts users with setup steps and tasks written as data, and rejects anything else', (t) => {
  const root = project(t);
  const parse = (req) => collect.parseArgs(['--input', '-'], { readStdin: () => JSON.stringify({ url: 'http://localhost:5173', project: root, ...req }) });
  const roles = [
    { name: 'Visitor', routes: ['/'] },
    { name: 'Customer', about: 'Signed-in customer', setup: [{ select: 'Preview persona', value: 'Jules' }], routes: ['/', '/cases', '/cases/new'] },
  ];
  const flows = [{ name: 'Submit a case', role: 'Customer', start: '/cases', steps: [{ click: 'Submit a case' }, { fill: 'Subject', value: 'Printer offline' }, { press: 'Enter' }, { expect: 'Case submitted' }] }];
  const ok = parse({ roles, flows });
  assert.equal(ok.error, undefined, ok.error);
  assert.deepEqual(ok.roles.map((r) => [r.name, r.routes.length, r.setup.length]), [['Visitor', 1, 0], ['Customer', 3, 1]]);
  assert.deepEqual(ok.flows[0].key, 'Submit a case (Customer)');
  assert.deepEqual(ok.flows[0].steps.map((x) => x.action), ['click', 'fill', 'press', 'expect']);
  const bad = (req, re) => assert.match(parse(req).error || '', re, JSON.stringify(req));
  bad({ roles: [] }, /1 to 4 users/);
  bad({ roles: [{ name: 'A' }, { name: 'A' }] }, /duplicate role/);
  bad({ roles: [{ name: 'A', script: 'x' }] }, /unexpected field "script"/);
  bad({ roles: [{ name: 'A', setup: [{ eval: 'document.cookie' }] }] }, /use one of click, fill/);
  bad({ roles: [{ name: 'A', setup: [{ click: 'x', fill: 'y' }] }] }, /unexpected field/);
  bad({ roles: [{ name: 'A', routes: ['/', '/cases/CS-1001', '/cases/CS-1002'] }] }, /second example of \/cases\/:id/);
  const wizard = parse({ roles: [{ name: 'A', routes: ['/', '/apply/step-1', '/apply/step-2', '/reports/q4-2026', '/cases/1042', '/cases/3f2a9c1e-55b0-4d7e-9a61-0c2f8e4b7d10/notes'] }] });
  assert.equal(wizard.error, undefined, 'numbered static pages are distinct routes; a long id, a number and a GUID are records');
  const { routeShape } = require('../lib/design-grade/navmap');
  assert.deepEqual(['/apply/step-2', '/page2', '/v2/help', '/cases/CS-1042', '/orders/7', '/reports/q4-2026', '/cases/3f2a9c1e-55b0-4d7e-9a61-0c2f8e4b7d10/notes'].map(routeShape),
    ['/apply/step-2', '/page2', '/v2/help', '/cases/:id', '/orders/:id', '/reports/:id', '/cases/:id/notes']);
  const letters = (prefix, n) => Array.from({ length: n }, (_, i) => `/${prefix}${String.fromCharCode(97 + i)}`);
  bad({ roles: [{ name: 'A', routes: letters('a', 9) }, { name: 'B', routes: letters('b', 9) }, { name: 'C', routes: letters('c', 3) }] }, /At most 20 pages/);
  bad({ roles, flows: [{ name: 'x', role: 'Nobody', start: '/', steps: [{ click: 'Go' }] }] }, /role must be one of/);
  bad({ flows: [{ name: 'x', role: 'Customer', start: '/', steps: [{ click: 'Go' }] }] }, /role is only used together with roles/);
  bad({ flows: [{ name: 'x', start: 'https://evil.example', steps: [{ click: 'Go' }] }] }, /start must be a path/);
  bad({ flows: [{ name: 'x', start: '/', steps: [{ goto: '//evil.example' }] }] }, /goto takes a path/);
  bad({ flows: [{ name: 'x', start: '/', steps: [{ press: 'Control+W' }] }] }, /press accepts/);
  bad({ flows: [{ name: 'x', start: '/', steps: [{ fill: 'Email' }] }] }, /needs a "value"/);
  bad({ flows: [{ name: 'x', start: '/', steps: [] }] }, /at least one step/);
});

test('collect hides excluded development tooling with one plain stylesheet rule per selector', (t) => {
  const root = project(t);
  const parse = (req) => collect.parseArgs(['--input', '-'], { readStdin: () => JSON.stringify(req) });
  assert.deepEqual(parse({ url: 'http://localhost:5173', project: root, exclude: [' .preview-bar ', '', '[data-preview]', 'header > .persona'] }).exclude, ['.preview-bar', '[data-preview]', 'header > .persona']);
  for (const bad of ['.a{color:red}', '.a;.b', '.a/*x*/', '<style>', '.a\\\\b']) assert.match(parse({ url: 'http://localhost:5173', project: root, exclude: [bad] }).error, /not a plain CSS selector/, bad);
  assert.match(parse({ url: 'http://localhost:5173', project: root, exclude: Array.from({ length: 11 }, (_, i) => `.x${i}`) }).error, /at most 10/);
  assert.match(parse({ url: 'http://localhost:5173', project: root, exclude: '.preview-bar' }).error, /exclude/);
  assert.equal(collect.excludeScript([]), null);
  const script = collect.excludeScript(['.preview-bar', '#persona']);
  assert.match(script, /\.preview-bar\{display:none !important\}\\n#persona\{display:none !important\}/);
  assert.doesNotThrow(() => new Function(script));
});

test('each run gets its own folder under docs/design-eval, and evidence URLs are redacted', (t) => {
  const root = project(t);
  const dir = collect.createRunDir(root, new Date('2026-01-01T10:00:00.123Z'));
  assert.equal(path.relative(root, dir).split(path.sep).join('/'), 'docs/design-eval/2026-01-01T10-00-00-123');
  assert.ok(fs.existsSync(path.join(dir, 'shots')));
  const clean = collect.sanitizeDeep({ a: ['see https://cdn.example/a.png?sig=SECRET now'], b: { html: '<a href="/f?token=SECRET">x</a>' } });
  assert.ok(!JSON.stringify(clean).includes('SECRET'));
  // display= and dead links are decided before the query is redacted, so redaction cannot create false issues.
  const evidence = collect.sanitizeDeep(collect.resolveBeforeRedaction({ pages: [{ viewports: { desktop: {
    fonts: { googleFontLinks: ['https://fonts.googleapis.com/css2?family=A&display=swap'] },
    links: [{ href: '#main' }, { href: '#' }],
  } } }] })).pages[0].viewports.desktop;
  assert.deepEqual(evidence.fonts.googleFontLinks, [{ href: 'https://fonts.googleapis.com/css2', hasDisplay: true }]);
  assert.deepEqual(evidence.links.map((l) => l.dead), [false, true]);
});

test('the scope a run used is saved in request form and parses back to the same users, pages, and tasks', (t) => {
  const root = project(t);
  const req = {
    url: 'http://localhost:5173', project: root, exclude: ['.preview-bar'],
    roles: [{ name: 'Visitor', routes: ['/'] }, { name: 'Applicant', about: 'Drafts and submits applications', setup: [{ select: 'Preview persona', value: 'Maya Chen' }], routes: ['/', '/applications'] }],
    flows: [{ name: 'Start and submit an application', role: 'Applicant', start: '/', steps: [{ click: 'Start an application' }, { fill: 'Project title', value: 'Book swap' }, { press: 'Enter' }, { expect: 'Your idea is on its way.' }] }],
  };
  const parse = (r) => collect.parseArgs(['--input', '-'], { readStdin: () => JSON.stringify(r) });
  const first = parse(req);
  const scope = collect.scopeOf(first);
  assert.ok(scope.savedAt);
  assert.deepEqual(scope.flows[0].steps, req.flows[0].steps, 'steps are saved as written');
  const { savedAt, ...rest } = scope;
  const again = parse({ url: req.url, project: root, ...rest });
  assert.equal(again.error, undefined, again.error);
  assert.deepEqual([again.roles, again.flows, again.exclude], [first.roles, first.flows, first.exclude]);
  const plain = collect.scopeOf(parse({ url: req.url, project: root, routes: ['/', '/about'] }));
  assert.deepEqual([plain.routes, plain.roles, plain.flows], [['/', '/about'], undefined, undefined]);
});

test('grade only accepts run folders created by collect', (t) => {
  const root = project(t);
  assert.match(grade.resolveRun(root).error, /run folder created by collect/);
  const dir = collect.createRunDir(root);
  assert.equal(grade.resolveRun(dir).error, undefined, 'a fresh run folder is a run folder');
  const ask = (action) => grade.parseArgs(['--input', '-'], { readStdin: () => JSON.stringify({ action, dir }) });
  assert.match(ask('candidates').error, /No evidence\.json/);
  assert.match(ask('grade').error, /No evidence\.json/);
  assert.match(ask('task-candidates').error, /No tasks\.json/);
  assert.match(grade.parseArgs(['--input', '-'], { readStdin: () => JSON.stringify({ action: 'fix', dir }) }).error, /Usage/);
});

test('candidates, incomplete judgments, then a graded report that opens, with top issues and source hints', (t) => {
  const root = project(t);
  const runDir = runWith(root, [syntheticPage((p) => {
    p.viewports.desktop.document.hasFavicon = false;
    p.viewports.mobile.textBlocks[0].fontSize = 11;
  })]);
  const cands = call(grade.main, { action: 'candidates', dir: runDir });
  assert.equal(cands.code, 0, cands.err);
  assert.deepEqual(cands.json.keys, ['CON-03', 'RES-05']);
  assert.ok(fs.existsSync(path.join(runDir, 'candidates.json')));

  assert.match(call(grade.main, { action: 'grade', dir: runDir }).err, /No page judgments/);
  fs.writeFileSync(path.join(runDir, 'judgments.json'), JSON.stringify({ candidates: {}, pages: { '/': {} } }));
  const invalid = call(grade.main, { action: 'grade', dir: runDir });
  assert.equal(invalid.code, 1);
  assert.match(invalid.err, /missing decision for measured issue CON-03/);

  fs.writeFileSync(path.join(runDir, 'judgments.json'), JSON.stringify({
    candidates: { 'CON-03': { decision: 'confirm' }, 'RES-05': { decision: 'confirm' } },
    pages: { '/': { ...passAll(), 'J-02': { result: 'fail', evidence: 'Two filled buttons of equal weight; no primary.', screenshot: 'shots/home-desktop-fold.jpg' } } },
  }));
  const opened = [];
  const graded = call(grade.main, { action: 'grade', dir: runDir }, { open: (target) => opened.push(target) });
  assert.equal(graded.code, 0, graded.err);
  const out = graded.json;
  assert.equal(out.verdict, 'Not ready');
  assert.equal(out.verdict, 'Not ready');
  assert.ok(out.topIssues.every((i) => i.severity === 'major' && !('gate' in i)), 'chat sees only major and minor');
  assert.deepEqual(out.topIssues.map((i) => i.key), ['J-02', 'RES-05'], 'gates first, then other majors; minors are not top issues');
  assert.ok(out.topIssues.find((i) => i.key === 'RES-05').source.some((s) => s.startsWith('src/styles/theme.css:')), 'source hints point into the project');
  assert.deepEqual(opened, [path.join(runDir, 'report.html')]);
  assert.equal(out.opened, true);
  assert.ok(fs.existsSync(path.join(runDir, 'grade.json')));
  assert.equal(out.previous, null);
});

test('top issues are capped at four, and a later run reports the previous verdict and scores', (t) => {
  const root = project(t);
  const fakeGrade = { issues: Array.from({ length: 6 }, (_, i) => ({ key: `K${i}`, severity: 'major' })).concat([{ key: 'M', severity: 'minor' }]) };
  assert.deepEqual(grade.topIssues(fakeGrade).map((i) => i.key), ['K0', 'K1', 'K2', 'K3']);

  const first = runWith(root, [syntheticPage((p) => { p.viewports.desktop.document.hasFavicon = false; })], new Date('2026-01-01T10:00:00Z'));
  fs.writeFileSync(path.join(first, 'judgments.json'), JSON.stringify({ candidates: { 'CON-03': { decision: 'confirm' } }, pages: { '/': passAll() } }));
  assert.equal(call(grade.main, { action: 'grade', dir: first, open: false }).code, 0);
  const second = runWith(root, [syntheticPage()], new Date('2026-01-01T11:00:00Z'));
  fs.writeFileSync(path.join(second, 'judgments.json'), JSON.stringify({ candidates: {}, pages: { '/': passAll() } }));
  const out = call(grade.main, { action: 'grade', dir: second, open: false }).json;
  assert.equal(out.verdict, 'Ready');
  assert.equal(out.opened, false);
  assert.equal(out.previous.verdict, 'Ready');
  assert.deepEqual(out.previous.keys, ['CON-03']);
  assert.equal(out.previous.categories.find((c) => c.name === 'Visual Craft & Brand').score, 4.8);
});

test('the skill, agent, and create-site offer stay wired together', () => {
  const root = path.resolve(__dirname, '..', '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
  const skill = read('skills/design-eval/SKILL.md');
  assert.match(skill, /^name: design-eval$/m);
  assert.match(skill, /allowed-tools: .*AskUserQuestion.*Agent/);
  assert.match(skill, /skills\/design-eval\/scripts\/collect\.js" --input - <<'REQUEST'/);
  assert.match(skill, /\*\*design-judge\*\* agents work at the same time/);
  assert.match(skill, /one judge per batch/);
  assert.match(skill, /task-plan\.json` exists \(check with `Glob` or `Read`, not a shell command\)/);
  assert.match(skill, /\*\*Runs to the end without stopping\.\*\*/);
  assert.match(skill, /do not open the site with a browser tool/, 'collect.js opens the pages; a browser tool would ask for a permission');
  assert.match(skill, /\*\*Each user's main journey, from its start\.\*\*/);
  assert.match(skill, /\*\*Every multi-step form or wizard, all the way\.\*\*/);
  assert.match(skill, /\*\*Reuse the scope on later runs\.\*\* `collect\.js` saves .* `PROJECT_ROOT\/docs\/design-eval\/scope\.json`/);
  assert.equal((skill.match(/^node "\$\{PLUGIN_ROOT\}\/skills\/design-eval\/scripts\/(collect|grade)\.js"/gm) || []).length, 2, 'one collect and one grade command per run');
  assert.match(skill, /Judge part `tasks`/);
  assert.match(skill, /Judge part `pages`/);
  assert.match(skill, /Your checklist is `\$\{PLUGIN_ROOT\}\/references\/design-judge-pages\.md`/);
  assert.match(skill, /Your checklist is `\$\{PLUGIN_ROOT\}\/references\/design-judge-tasks\.md`/);
  assert.match(skill, /<!-- gate: design-eval:6\.fix-select/);
  assert.match(skill, /<!-- gate: design-eval:7\.rerun/);
  const agent = read('agents/design-judge.md');
  assert.match(agent, /^name: design-judge$/m);
  assert.doesNotMatch(agent.split('---')[1], /AskUserQuestion|Bash|Edit/, 'the judge is headless and cannot run commands or edit the site');
  const createSite = read('skills/create-site/SKILL.md');
  assert.match(createSite, /<!-- gate: create-site:6\.design-eval/);
  assert.doesNotMatch(createSite, /create-site:8\.design-eval/, 'offered once, right after the build');
  assert.ok(createSite.indexOf('### 6.5 Design Quality Check') < createSite.indexOf('## Phase 7: Review & User Testing'), 'before the review and the deploy question');
  assert.match(createSite, /invoke the `\/design-eval` skill/);
});

test('end to end against a real page (opt-in: set DESIGN_GRADE_PLAYWRIGHT to a playwright-core path)', {
  skip: process.env.DESIGN_GRADE_PLAYWRIGHT ? false : 'needs a Playwright install; CI has none',
  timeout: 240000,
}, async (t) => {
  const http = require('node:http');
  const root = project(t);
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Vite App</title></head><body><nav><a href="#">Home</a></nav><h1>Welcome to your site</h1><div style="width:600px">wide</div></body></html>';
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    let out = '';
    const code = await collect.main(['--input', '-'], {
      readStdin: () => JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, routes: ['/'], project: root }),
      loadPlaywrightFn: () => require(process.env.DESIGN_GRADE_PLAYWRIGHT), channel: () => process.env.DESIGN_GRADE_CHANNEL || undefined,
      loadAxeSourceFn: async () => { throw new Error('offline'); }, write: (s) => { out += s; }, writeError: () => {},
    });
    assert.equal(code, 0);
    const { runDir, screenshots, candidates } = JSON.parse(out);
    assert.ok(screenshots.every((f) => fs.existsSync(f)) && screenshots.length === 4);
    for (const f of ['candidates.json', 'candidates-tasks.json', 'judge-plan.json']) assert.ok(fs.existsSync(path.join(runDir, f)), `collect wrote ${f}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(runDir), 'scope.json'), 'utf8')).routes, ['/'], 'the scope is saved for the next run');
    assert.deepEqual(candidates.keys, call(grade.main, { action: 'candidates', dir: runDir }).json.keys, 'the same list as the candidates action');
    const keys = candidates.keys;
    for (const key of ['RES-01', 'RES-02', 'CON-02', 'INT-02']) assert.ok(keys.includes(key), `${key} in ${keys.join(', ')}`);
  } finally {
    server.close();
  }
});

test('collect runs /audit-accessibility\'s axe-core version without installing or asking anything', async () => {
  const { ENGINE_AXE_SCRIPT } = require('../lib/design-grade/a11y-run');
  const { PINNED } = require('../lib/a11y/deps');
  assert.equal(ENGINE_AXE_SCRIPT.version, PINNED['axe-core'], 'the downloaded axe-core is the version /audit-accessibility pins');
  assert.ok(ENGINE_AXE_SCRIPT.url.includes(`/axe-core/${ENGINE_AXE_SCRIPT.version}/`), 'the URL names the pinned version');
  assert.match(ENGINE_AXE_SCRIPT.integrity, /^sha512-/);
  assert.equal(await collect.loadAxe({ roots: [], loadPinned: () => ({ source: 'installed' }), download: async () => { throw new Error('not used'); } }), 'installed');
  let requested;
  const missing = () => { throw new Error('axe-core was not found.'); };
  assert.equal(await collect.loadAxe({ roots: [], loadPinned: missing, download: async (spec) => { requested = spec; return Buffer.from('downloaded'); } }), 'downloaded');
  assert.equal(requested, ENGINE_AXE_SCRIPT, 'downloaded with the committed hash, through downloadPinned');
});

test('re-runs must re-check previous judgment fails, and report resolved and new issues', (t) => {
  const root = project(t);
  const first = runWith(root, [syntheticPage((p) => { p.viewports.desktop.document.hasFavicon = false; })], new Date('2026-01-01T10:00:00Z'));
  const failJ20 = { result: 'fail', evidence: 'Dashboard says 379 students; the list shows 12.', screenshot: 'shots/home-desktop-fold.jpg' };
  fs.writeFileSync(path.join(first, 'judgments.json'), JSON.stringify({ candidates: { 'CON-03': { decision: 'confirm' } }, pages: { '/': { ...passAll(), 'J-20': failJ20 } } }));
  assert.equal(call(grade.main, { action: 'grade', dir: first, open: false }).code, 0);

  const second = runWith(root, [syntheticPage((p) => { p.viewports.mobile.textBlocks[0].fontSize = 13; })], new Date('2026-01-01T11:00:00Z'));
  const cands = call(grade.main, { action: 'candidates', dir: second }).json;
  assert.deepEqual(cands.recheck, ['/ J-20']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(second, 'recheck.json'), 'utf8')).map((f) => f.id), ['J-20']);

  const silentPass = { candidates: { 'RES-05': { decision: 'confirm' } }, pages: { '/': passAll() } };
  fs.writeFileSync(path.join(second, 'judgments.json'), JSON.stringify(silentPass));
  const rejected = call(grade.main, { action: 'grade', dir: second, open: false });
  assert.equal(rejected.code, 1);
  assert.match(rejected.err, /J-20"\] failed in the previous run; a pass needs evidence/);

  silentPass.pages['/']['J-20'] = { result: 'pass', evidence: 'The dashboard now shows 12 students, matching the list.' };
  fs.writeFileSync(path.join(second, 'judgments.json'), JSON.stringify(silentPass));
  const out = call(grade.main, { action: 'grade', dir: second, open: false }).json;
  assert.deepEqual(out.resolvedSinceLast.sort(), ['CON-03', 'J-20']);
  assert.deepEqual(out.newSinceLast, ['RES-05']);
});

test('the grade records time per step and the judge cost reported by the host, and the report shows both', (t) => {
  const root = project(t);
  const runDir = runWith(root, [syntheticPage((p) => { p.viewports.desktop.document.hasFavicon = false; })]);
  const ev = JSON.parse(fs.readFileSync(path.join(runDir, 'evidence.json'), 'utf8'));
  ev.timing = { collect: { startedAt: '2026-01-01T10:00:00.000Z', finishedAt: '2026-01-01T10:01:30.000Z' } };
  fs.writeFileSync(path.join(runDir, 'evidence.json'), JSON.stringify(ev));
  assert.equal(call(grade.main, { action: 'candidates', dir: runDir }).code, 0);
  fs.writeFileSync(path.join(runDir, 'judgments.json'), JSON.stringify({ candidates: { 'CON-03': { decision: 'confirm' } }, pages: { '/': passAll() } }));

  assert.match(call(grade.main, { action: 'grade', dir: runDir, open: false, usage: { tokens: 5 } }).err, /unknown field "tokens"/);
  assert.match(call(grade.main, { action: 'grade', dir: runDir, open: false, usage: { inputTokens: -1 } }).err, /inputTokens/);
  assert.match(call(grade.main, { action: 'grade', dir: runDir, open: false, usage: { credits: 1 } }).err, /creditUnit/);

  const reported = call(grade.main, { action: 'grade', dir: runDir, open: false, usage: { model: 'claude-opus', inputTokens: 40000, outputTokens: 5200, durationMs: 95000, credits: 1, creditUnit: 'premium requests' } });
  assert.equal(reported.code, 0, reported.err);
  const g = JSON.parse(fs.readFileSync(path.join(runDir, 'grade.json'), 'utf8'));
  assert.equal(g.runInfo.timing.collect.durationMs, 90000);
  assert.deepEqual([g.runInfo.timing.judge.durationMs, g.runInfo.timing.judge.source], [95000, 'host']);
  assert.ok(g.runInfo.timing.grade.durationMs >= 0);
  assert.ok(g.runInfo.timing.total.durationMs >= 90000, 'total spans collection start to report');
  assert.equal(g.runInfo.usage.judge.totalTokens, 45200, 'total derived from input + output');
  assert.equal(reported.json.runInfo.reviewTime, '3m 05s', 'collection + host-reported judge time + grading');
  const html = fs.readFileSync(path.join(runDir, 'report.html'), 'utf8');
  assert.match(html, /<p class="run-line">The review took 3 minutes and 5 seconds and used 1 premium requests\.<\/p>/, 'overview ends with the time and credits; the steps are summed');
  assert.doesNotMatch(html, /data-tab="run"/, 'no separate time and cost tab');

  const silent = call(grade.main, { action: 'grade', dir: runDir, open: false });
  assert.equal(silent.code, 0, silent.err);
  const g2 = JSON.parse(fs.readFileSync(path.join(runDir, 'grade.json'), 'utf8'));
  assert.equal(g2.runInfo.timing.judge.source, 'files', 'without a host figure, judge time comes from the file times');
  assert.equal(g2.runInfo.usage.judge, null);
  assert.equal(silent.json.runInfo.judgeUsage, null);
  assert.equal(silent.json.runInfo.reviewTime, null, 'a judge time inferred from file times may include waiting, so it is not reported');
  assert.doesNotMatch(fs.readFileSync(path.join(runDir, 'report.html'), 'utf8'), /class="run-line"/, 'nothing known, nothing shown');
});
