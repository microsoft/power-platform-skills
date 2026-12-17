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
