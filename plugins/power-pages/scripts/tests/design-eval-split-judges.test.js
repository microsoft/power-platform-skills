'use strict';

// Two judges at once: the task judge starts from tasks.json while the pages are still being captured, and writes
// judgments-tasks.json; the page judge writes judgments.json. Grading merges them into the same grade one judge gives.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const collect = require('../../skills/design-eval/scripts/collect');
const grade = require('../../skills/design-eval/scripts/grade');
const { judgmentIds, flowJudgmentIds } = require('../lib/design-grade/catalog');
const { page } = require('./design-grade-synthetic');

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-eval-split-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'powerpages.config.json'), '{"siteName":"Harbor Tide"}');
  return root;
}
const call = (request) => {
  let out = '';
  let err = '';
  const code = grade.main(['--input', '-'], { write: (s) => { out += s; }, writeError: (s) => { err += s; }, readStdin: () => JSON.stringify(request), open: () => {} });
  return { code, err, json: out ? JSON.parse(out) : null };
};
const longTask = {
  key: 'Apply (Visitor)', name: 'Apply', role: null, start: '/', completed: true, failedAt: null, clicks: 8, inputs: 6, pageChanges: 5,
  back: { ok: true }, steps: [{ n: 0, label: 'start at /', ok: true, path: '/', shot: 'shots/task-apply-0.jpg' }, { n: 1, label: 'click "Apply"', ok: true, path: '/apply', shot: 'shots/task-apply-1.jpg' }],
};

test('the task judge starts from tasks.json alone; the page judge gets the rest; grading merges both', (t) => {
  const root = project(t);
  const runDir = collect.createRunDir(root, new Date('2026-01-01T10:00:00Z'));
  fs.writeFileSync(path.join(runDir, 'tasks.json'), JSON.stringify({ flows: [longTask] }));
  assert.match(call({ action: 'candidates', dir: runDir }).err, /No evidence\.json/, 'the page list needs the finished collection');
  const early = call({ action: 'task-candidates', dir: runDir });
  assert.equal(early.code, 0, early.err);
  assert.deepEqual(early.json.keys, ['FLOW-02']);
  assert.deepEqual(early.json.tasks, ['Apply (Visitor)']);

  const p = page();
  fs.writeFileSync(path.join(runDir, 'evidence.json'), JSON.stringify({ baseUrl: 'http://localhost:5173', viewports: { desktop: {}, mobile: {} }, pages: [p], navigation: [], flows: [longTask] }));
  const before = fs.statSync(path.join(runDir, 'candidates-tasks.json')).mtimeMs;
  const late = call({ action: 'candidates', dir: runDir });
  assert.equal(late.code, 0, late.err);
  assert.ok(!late.json.keys.some((k) => /^FLOW-/.test(k)), 'task problems go to the task judge only');
  assert.equal(fs.statSync(path.join(runDir, 'candidates-tasks.json')).mtimeMs, before, 'the early task list is kept');

  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const pageAnswers = { candidates: Object.fromEntries(late.json.keys.map((k) => [k, { decision: 'confirm' }])), pages: { '/': pass }, extra: [] };
  const flowFail = { result: 'fail', evidence: 'Step 2 opens a separate page outside the wizard.', screenshot: 'shots/task-apply-1.jpg' };
  const taskAnswers = { candidates: { 'FLOW-02': { decision: 'confirm' } }, flows: { 'Apply (Visitor)': { 'J-30': { result: 'pass' }, 'J-31': { result: 'pass' }, 'J-32': flowFail } } };
  fs.writeFileSync(path.join(runDir, 'judgments.json'), JSON.stringify(pageAnswers));
  const missing = call({ action: 'grade', dir: runDir });
  assert.equal(missing.code, 1, 'the task answers are required');
  assert.match(missing.err, /Missing judgments for task "Apply \(Visitor\)"|FLOW-02/);
  fs.writeFileSync(path.join(runDir, 'judgments-tasks.json'), JSON.stringify(taskAnswers));
  const split = call({ action: 'grade', dir: runDir });
  assert.equal(split.code, 0, split.err);
  const g = JSON.parse(fs.readFileSync(path.join(runDir, 'grade.json'), 'utf8'));
  assert.ok(g.issues.some((i) => i.key === 'J-32') && g.issues.some((i) => i.key === 'FLOW-02'));

  // One judge writing everything to judgments.json gives the same grade.
  fs.rmSync(path.join(runDir, 'judgments-tasks.json'));
  fs.writeFileSync(path.join(runDir, 'judgments.json'), JSON.stringify(grade.mergeJudgments(pageAnswers, taskAnswers)));
  assert.equal(call({ action: 'grade', dir: runDir }).code, 0);
  const one = JSON.parse(fs.readFileSync(path.join(runDir, 'grade.json'), 'utf8'));
  const shape = (x) => JSON.stringify([x.verdict.verdict, x.counts, x.categories.map((c) => c.score), x.issues.map((i) => i.key)]);
  assert.equal(shape(one), shape(g));
});

test('merging: task judge answers its tasks and task decisions; page answers and extra findings are kept', () => {
  const m = grade.mergeJudgments(
    { candidates: { 'TYP-03': { decision: 'confirm' } }, pages: { '/': {} }, extra: [{ title: 'a' }] },
    { candidates: { 'FLOW-02': { decision: 'dismiss', reason: 'The extra clicks are optional review steps.' } }, flows: { T: {} }, extra: [{ title: 'b' }] },
  );
  assert.deepEqual(Object.keys(m.candidates), ['TYP-03', 'FLOW-02']);
  assert.deepEqual(Object.keys(m.flows), ['T']);
  assert.deepEqual(m.extra.map((x) => x.title), ['a', 'b']);
  assert.deepEqual(flowJudgmentIds(), ['J-30', 'J-31', 'J-32']);
});

test('a large run is split into page and task judges of at most 32 screenshots; grading merges every batch', (t) => {
  const { BATCH_IMAGES } = require('../lib/design-grade/judge-plan');
  const root = project(t);
  const runDir = collect.createRunDir(root, new Date('2026-01-02T10:00:00Z'));
  const pages = Array.from({ length: 12 }, (_, i) => page((p) => { p.route = `/p${String.fromCharCode(97 + i)}`; p.path = p.route; p.viewports.desktop.document.hasFavicon = i % 2 === 0; }));
  const task = (n) => ({ ...longTask, key: `Task ${n} (Visitor)`, name: `Task ${n}`, steps: Array.from({ length: 12 }, (_, i) => ({ n: i, label: `step ${i}`, ok: true, path: '/', shot: `shots/task-${n}-${i}.jpg` })) });
  const flows = [task('a'), task('b'), task('c')];
  fs.writeFileSync(path.join(runDir, 'tasks.json'), JSON.stringify({ flows }));
  assert.equal(call({ action: 'task-candidates', dir: runDir }).code, 0);
  fs.writeFileSync(path.join(runDir, 'evidence.json'), JSON.stringify({ baseUrl: 'http://localhost:5173', viewports: { desktop: {}, mobile: {} }, pages, navigation: [], flows }));
  const c = call({ action: 'candidates', dir: runDir });
  assert.equal(c.code, 0, c.err);

  const plan = JSON.parse(fs.readFileSync(path.join(runDir, 'judge-plan.json'), 'utf8'));
  const taskPlan = JSON.parse(fs.readFileSync(path.join(runDir, 'task-plan.json'), 'utf8'));
  assert.ok(plan.batches.length >= 2, '12 pages need more than one page judge');
  assert.ok(plan.batches.every((b) => b.routes.length * 4 <= BATCH_IMAGES && /^judgments-pages-\d+\.json$/.test(b.file)));
  assert.deepEqual(plan.batches.flatMap((b) => b.routes), pages.map((p) => p.route), 'every page in exactly one batch');
  assert.deepEqual(plan.batches.flatMap((b) => b.candidates).sort(), [...c.json.keys].sort(), 'every measured problem decided by exactly one judge');
  assert.ok(taskPlan.batches.length >= 2 && taskPlan.batches.every((b) => /^judgments-tasks-\d+\.json$/.test(b.file)), '36 task screenshots need more than one task judge');
  assert.deepEqual(c.json.pageJudges.map((b) => b.file), plan.batches.map((b) => b.file));

  const pass = Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }]));
  const flowPass = Object.fromEntries(flowJudgmentIds().map((id) => [id, { result: 'pass' }]));
  const taskCands = JSON.parse(fs.readFileSync(path.join(runDir, 'candidates-tasks.json'), 'utf8')).map((x) => x.key);
  plan.batches.forEach((b, i) => {
    const routes = i === 0 ? b.routes.slice(1) : b.routes;
    fs.writeFileSync(path.join(runDir, b.file), JSON.stringify({ candidates: Object.fromEntries(b.candidates.map((k) => [k, { decision: 'confirm' }])), pages: Object.fromEntries(routes.map((r) => [r, pass])), extra: [] }));
  });
  taskPlan.batches.forEach((b, i) => fs.writeFileSync(path.join(runDir, b.file), JSON.stringify({ candidates: Object.fromEntries((i === 0 ? taskCands : []).map((k) => [k, { decision: 'confirm' }])), flows: Object.fromEntries(b.tasks.map((k) => [k, flowPass])) })));
  const missing = call({ action: 'grade', dir: runDir });
  assert.equal(missing.code, 1);
  assert.ok(missing.err.includes(`Missing judgments for page ${plan.batches[0].routes[0]}. [${plan.batches[0].file}]`), missing.err);

  const first = JSON.parse(fs.readFileSync(path.join(runDir, plan.batches[0].file), 'utf8'));
  first.pages[plan.batches[0].routes[0]] = pass;
  fs.writeFileSync(path.join(runDir, plan.batches[0].file), JSON.stringify(first));
  const graded = call({ action: 'grade', dir: runDir });
  assert.equal(graded.code, 0, graded.err);
  const all = JSON.parse(fs.readFileSync(path.join(runDir, 'judgments-all.json'), 'utf8'));
  assert.deepEqual(Object.keys(all.pages).sort(), pages.map((p) => p.route).sort(), 'the merged answers are saved for the next run');
  assert.deepEqual(Object.keys(all.flows).sort(), flows.map((f) => f.key).sort());
});
