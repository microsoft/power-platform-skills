'use strict';

// /design-eval completion telemetry: one event per evaluation round, built only from numbers and enum values read from
// grade.json, and rejected by a closed schema if anything else (site names, routes, paths, issue text) tries to get in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const emitter = require('../emit-design-eval-telemetry');
const gate = require('../lib/design-eval-telemetry-gate');

const SITE = ['Contoso Clinic', 'https://contoso.example', '/requests/REQ-1042', 'Mira Vale', 'C:\\Users\\maker', 'Book a visit today'];

function grade(extra = {}) {
  return {
    siteName: SITE[0], baseUrl: SITE[1], projectRoot: SITE[4], catalogVersion: '2.9.0',
    verdict: { when: 'major', verdict: 'Not ready', meaning: 'At least one major issue must be fixed.' },
    counts: { major: 2, minor: 3, gates: 0 },
    categories: [
      { id: 'message', name: 'Message', score: 4.8, counts: { major: 0, minor: 1, gates: 0 } },
      { id: 'usability', name: 'Usability', score: 3.48, counts: { major: 2, minor: 1, gates: 0 } },
      { id: 'craft', name: 'Craft', score: 4.6, counts: { major: 0, minor: 1, gates: 0 } },
    ],
    issues: [{ id: 'J-06', title: `Table cut off on ${SITE[2]}`, routes: [SITE[2]], instances: [{ detail: SITE[5] }] }],
    accessibility: { result: 'pass', groups: { 'must-fix': 0, 'should-fix': 1, verify: 2, 'best-practice': 0 }, summary: SITE[5] },
    platformFit: { result: 'not-requested', summary: SITE[0] },
    roles: [{ name: SITE[3] }, { name: 'Agent' }],
    tasks: [{ name: SITE[5], completed: true }, { name: 'Other', completed: false }],
    coverage: { pagesGraded: [SITE[2], '/'], pagesFailed: [] },
    runInfo: { timing: { collect: { durationMs: 90000 }, judge: { durationMs: 200000 }, grade: { durationMs: 40 } } },
    ...extra,
  };
}

function setup(t, g = grade(), { disabled = false, earlier = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-eval-telemetry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ikey = path.join(root, 'ikey.json');
  fs.writeFileSync(ikey, JSON.stringify({ event_stream_name: 'PagesAIPluginEvent', disabled }));
  const runs = path.join(root, 'site', 'docs', 'design-eval');
  if (earlier) { fs.mkdirSync(path.join(runs, '2026-01-01T09-00-00-000'), { recursive: true }); fs.writeFileSync(path.join(runs, '2026-01-01T09-00-00-000', 'grade.json'), '{}'); }
  const runDir = path.join(runs, '2026-01-01T10-00-00-000');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'grade.json'), JSON.stringify(g));
  const env = { POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(root, 'cfg'), POWER_PLATFORM_SKILLS_IKEY_JSON: ikey };
  return { env, runDir, root };
}

test('a finished evaluation sends only scores, counts, and enum values; no site data reaches the event', (t) => {
  const { env, runDir } = setup(t, grade(), { earlier: true });
  const started = emitter.beginRun({ env, entryPoint: 'create_site' });
  const sent = [];
  const result = emitter.completeRun({ runId: started.evalRunId, outcome: 'success', runDir }, { env, emit: (e) => sent.push(e) });
  assert.equal(result.outcome, 'success');
  assert.equal(sent.length, 1);
  const d = sent[0].data.eventInfo.designEval;
  assert.deepEqual(d.categories, { message: { score: 4.8, major: 0, minor: 1 }, usability: { score: 3.48, major: 2, minor: 1 }, craft: { score: 4.6, major: 0, minor: 1 } });
  assert.deepEqual(d.issues, { major: 2, minor: 3, gates: 0 });
  assert.deepEqual([d.verdict, d.entryPoint, d.rerun, d.platformFit], ['not_ready', 'create_site', true, 'not_requested']);
  assert.deepEqual(d.coverage, { users: 2, pages: 2, pagesFailed: 0, tasks: 2, tasksCompleted: 1 });
  const text = JSON.stringify(sent[0]);
  for (const s of SITE) assert.ok(!text.includes(s), `"${s}" must not reach telemetry`);
  assert.ok(!text.includes(runDir) && !text.includes('design-eval/2026'), 'no path');
  assert.throws(() => emitter.completeRun({ runId: started.evalRunId, outcome: 'success', runDir }, { env, emit: () => {} }), /already_completed/, 'one event per run');
});

test('the validator rejects any value outside the closed schema, so site data cannot be smuggled in', () => {
  const ok = {
    schemaVersion: 1, evalRunId: '5e2c46ad-c2aa-4734-b8f2-43988a5a7f38', entryPoint: 'direct', reportGenerated: true, rerun: false,
    catalogVersion: '2.9.0', verdict: 'ready', issues: { major: 0, minor: 1, gates: 0 },
    categories: { message: { score: 5, major: 0, minor: 0 }, usability: { score: 4.8, major: 0, minor: 1 }, craft: { score: null, major: 0, minor: 0 } },
    accessibility: { result: 'pass', mustFix: 0, shouldFix: 0, verify: 0, bestPractice: 0 }, platformFit: 'pass',
    coverage: { users: 1, pages: 3, pagesFailed: 0, tasks: 2, tasksCompleted: 2 }, timing: { collectMs: 1, gradeMs: 1 },
  };
  assert.doesNotThrow(() => gate.assertPayload(ok, 'success'));
  const bad = (change) => { const p = JSON.parse(JSON.stringify(ok)); change(p); return () => gate.assertPayload(p, 'success'); };
  assert.throws(bad((p) => { p.siteName = 'Contoso'; }), /success_shape/, 'no extra key');
  assert.throws(bad((p) => { p.verdict = 'Not ready for https://contoso.example'; }), /verdict/, 'only enum values');
  assert.throws(bad((p) => { p.catalogVersion = '/Users/maker'; }), /catalog_version/);
  assert.throws(bad((p) => { p.categories.message.title = 'Book now'; }), /category/);
  assert.throws(bad((p) => { p.categories.usability.score = 7; }), /category/, 'scores are 1 to 5');
  assert.throws(bad((p) => { p.issues.major = -1; }), /issues/);
  assert.throws(bad((p) => { p.coverage.pages = [1, 2]; }), /coverage/);
  assert.throws(bad((p) => { p.evalRunId = 'contoso-run'; }), /run_id/);
  assert.throws(() => gate.assertPayload({ schemaVersion: 1, evalRunId: ok.evalRunId, entryPoint: 'direct', reportGenerated: false, failureStage: 'collection: timeout on /cases' }, 'failure'), /failure_stage/);
});

test('failures send a fixed stage; a report that does not fit the schema is recorded as a grading failure, not sent', (t) => {
  const { env, runDir } = setup(t, grade({ categories: [] }));
  const sent = [];
  const a = emitter.beginRun({ env });
  assert.equal(emitter.completeRun({ runId: a.evalRunId, outcome: 'success', runDir }, { env, emit: (e) => sent.push(e) }).outcome, 'failure');
  assert.deepEqual(sent[0].data.eventInfo.designEval.failureStage, 'grading');
  const b = emitter.beginRun({ env });
  emitter.completeRun({ runId: b.evalRunId, outcome: 'failure', failureStage: 'collection' }, { env, emit: (e) => sent.push(e) });
  assert.deepEqual(Object.keys(sent[1].data.eventInfo.designEval).sort(), ['entryPoint', 'evalRunId', 'failureStage', 'reportGenerated', 'schemaVersion']);
  assert.equal(sent[1].data.severity, 'Error');
  const c = emitter.beginRun({ env });
  assert.throws(() => emitter.completeRun({ runId: c.evalRunId, outcome: 'failure', failureStage: 'the dev server crashed' }, { env, emit: () => {} }), /invalid_failure_stage/);
  const d = emitter.beginRun({ env });
  emitter.completeRun({ runId: d.evalRunId, outcome: 'success', runDir: path.dirname(runDir) }, { env, emit: (e) => sent.push(e) });
  assert.equal(sent[2].data.eventInfo.designEval.failureStage, 'grading', 'only a design-eval run folder is read');
});

test('when telemetry is turned off in the plugin, nothing is written or sent', (t) => {
  const { env, runDir } = setup(t, grade(), { disabled: true });
  assert.deepEqual(emitter.beginRun({ env }), { evalRunId: null, disabled: true });
  assert.ok(!fs.existsSync(env.POWER_PLATFORM_SKILLS_CONFIG_DIR), 'no run state');
  const sent = [];
  assert.equal(emitter.completeRun({ runId: '5e2c46ad-c2aa-4734-b8f2-43988a5a7f38', outcome: 'success', runDir }, { env, emit: (e) => sent.push(e) }).disabled, true);
  assert.equal(sent.length, 0);
});

test('the skill starts a telemetry run per round and completes it with only the run folder and a fixed stage', () => {
  const skill = fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'design-eval', 'SKILL.md'), 'utf8');
  assert.match(skill, /emit-design-eval-telemetry\.js" --action start --entryPoint <ENTRY_POINT>/);
  assert.match(skill, /--action complete --runId "<EVAL_RUN_ID>" --outcome success --runDir "<runDir>"/);
  for (const stage of gate.FAILURE_STAGES) assert.ok(skill.includes(`\`${stage}\``), stage);
  const createSite = fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'create-site', 'SKILL.md'), 'utf8');
  assert.match(createSite, /started from `create-site`/);
});
