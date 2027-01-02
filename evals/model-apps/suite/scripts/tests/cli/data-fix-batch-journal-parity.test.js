'use strict'; // @test area=cli layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A folder written before the batch journal existed, and a run that writes none, behave EXACTLY as the build before the journal did:
// the same request sent, the same bytes written, the same words printed, the same exit - and the same modules loaded and the same
// looks at the disk made, in the same order apart from machine-specific ACL read-backs. The batch journal adds code and files
// only where a send writes or reads a journal.
//
// What the build before the journal did is RECORDED, in fixtures/data-fix-parity-base.json: each case's input (the folder and the
// fake service's state the measured run starts from, and its command line) and what that build's run of it did, made by running that
// build itself (extracted whole: cli-differential.js extractTree) with
//
//   node scripts/tests/cli/data-fix-batch-journal-parity.test.js --write      (from evals/model-apps/suite, in a clone holding that build)
//
// which records the cases of the system it runs on (its platform, and its Node major version for the looks at the disk), beside the
// other systems' records; the record holds Linux and macOS on Node 20 and 22, and Windows on Node 20, 22 and 26. The build before
// the journal is identified by its TREE (helpers/data-fix-parity-record.js BASE_TREE, the record's `baseTree`); BASE_COMMIT (the record's `base`) is only a published
// commit to fetch that tree from, and one whose tree is another is refused, never taken. Every run of this file starts this build
// from each recorded input and compares what it does with the record: on a recorded system nothing depends on the older build being
// at hand, and CI fetches nothing for it. Paths are recorded under
// `<root>` (the case's own folder) with `/` between their parts, and the trace's under `<plugin>`, `<app>` and `<tmp>`
// (helpers/data-fix-parity-preload.js), so a record compares wherever the case's folder is. What a system does that another does not
// - the looks at the disk a private file is made with, say - is recorded per system.
//
// A system (platform and Node major) with no entry in the record runs every case on the build before the journal, live, in the same
// test (a clone without BASE_COMMIT, or with another tree under that id, FAILS, never skips), and then PRINTS the entry it would
// commit, between two marker lines (raw shape in helpers/data-fix-parity-record.js):
//
//   ===== data-fix-parity-base entry linux node20 begin =====
//   data-fix-parity|{"platform":"linux","node":"node20","cases":{...|
//   ===== data-fix-parity-base entry linux node20 end: <n> lines, sha256 <hex> =====
//
// That is how the record grows: take the block from the run's log, merge it with
//   node scripts/tests/helpers/data-fix-parity-record.js --add <log>...
// and commit the record; from then on that system compares against the record, and the fetch is no longer needed for it.
//
// With MODEL_APPS_DATA_FIX_BASE naming a commit (the build before the journal, or any other), each case is ALSO run on that build,
// live, from the same input, and its run must be the record: a record that is not what the build before the journal does is caught.
//
// Both builds' real scripts/data-fix.js run in a child each, over the fake of helpers/data-fix-org.js (helpers/data-fix-org-preload.js,
// which serves either build), on a clock that stands still and ids drawn by a counter (helpers/data-fix-parity-preload.js), so a run of
// either build on the same input is byte for byte the same run.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runFolderNormaliser } = require('../helpers/run-folder.js');
const { ORIGIN, odataError } = require('../helpers/data-fix-org.js');
const { comparableProbes } = require('../helpers/data-fix-parity-probes.js');
const parityRecord = require('../helpers/data-fix-parity-record.js');

const { BASE_COMMIT, BASE_TREE, FIXTURE, NODE, baseBuild } = parityRecord;
const WRITE = process.argv.includes('--write');
// Keep extracted trees for all cases in this file, but leave nothing in the suite's temp folder when the file ends.
let builds;
const buildCache = () => (builds ??= makeTempDir('data-fix-parity-builds-'));
const earlierBuild = () => baseBuild(BASE_COMMIT, buildCache());
const extractTree = (commit) => require('../helpers/cli-differential.js').extractTree(commit, buildCache()).plugin;
const CANDIDATE = PLUGIN_ROOT;
const CLOCK = '2025-01-02T03:04:05.000Z';
const ORG_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-org-preload.js');
const PARITY_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-parity-preload.js');

// Three fixed rows: a plan's digest is over the rows it read, so both builds' runs must read the same ones.
const ROWS = ['aaaaaaa1-0000-4000-8000-000000000001', 'aaaaaaa2-0000-4000-8000-000000000002', 'aaaaaaa3-0000-4000-8000-000000000003'];
const SEED = {
  tickets: ROWS.map((id, i) => [id, { contoso_ticketid: id, contoso_name: `Ticket ${i}`, contoso_note: `a note of ticket ${i}`, contoso_status: 'open', etag: `W/"${101 + i}"` }]),
  version: 100 + ROWS.length,
  identity: { UserId: '11111111-1111-4111-8111-111111111111', OrganizationId: '22222222-2222-4222-8222-222222222222', BusinessUnitId: '33333333-3333-4333-8333-333333333333' },
};
const PLAN_ARGS = ['--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', JSON.stringify({ contoso_note: 'fixed' }), '--max-rows', '10'];
const FORBIDDEN = odataError(403, '0x80040220', 'Principal user is missing a privilege.');
const THROTTLED = odataError(429, '0x80072322', 'Number of requests exceeded the limit.');
const THROTTLED_APPLY = 'an apply: one send, a throttled batch waited for';

// One place on the disk for every run of a case: the folder's path is printed and written, so each run of a case is given the same one.
function world() {
  const root = makeTempDir('data-fix-parity-');
  return { root, app: path.join(root, 'app'), tmp: path.join(root, 'tmp'), state: path.join(root, 'org.json'), requests: path.join(root, 'requests.txt'), trace: path.join(root, 'trace.json') };
}
function reset(w) {
  fs.rmSync(w.app, { recursive: true, force: true });
  fs.mkdirSync(w.app);
  // The temporary folder too: the command line lists it, so another process's folder in a shared one would be a difference.
  fs.rmSync(w.tmp, { recursive: true, force: true });
  fs.mkdirSync(w.tmp);
  fs.writeFileSync(w.state, JSON.stringify(SEED));
  fs.rmSync(w.requests, { force: true });
}
const editState = (w, change) => fs.writeFileSync(w.state, JSON.stringify(change(JSON.parse(fs.readFileSync(w.state, 'utf8')))));

function run(plugin, w, script, args, { trace = false, timeout } = {}) {
  const env = { ...process.env, FAKE_DATA_FIX_ORG: w.state, FAKE_DATA_FIX_PLUGIN: plugin, FAKE_DATA_FIX_REQUESTS: w.requests, PARITY_CLOCK_AT: CLOCK, PARITY_APP: w.app, TMP: w.tmp, TEMP: w.tmp, TMPDIR: w.tmp };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  if (trace) env.PARITY_TRACE = w.trace;
  fs.rmSync(w.trace, { force: true });
  const r = spawnSync(process.execPath, ['--require', PARITY_PRELOAD, '--require', ORG_PRELOAD, path.join(plugin, 'scripts', script), ...args], { env, encoding: 'utf8', timeout });
  if (r.error || r.signal || (r.status !== 0 && r.status !== 1)) {
    throw new Error(`${script} ${args[0]} did not run to its end: status ${r.status}, signal ${r.signal}; stderr: ${String(r.stderr).slice(-1000)}`);
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, trace: trace ? JSON.parse(fs.readFileSync(w.trace, 'utf8')) : undefined };
}
const fix = (plugin, w, verb, args = []) => run(plugin, w, 'data-fix.js', [verb, '--env', ORIGIN, '--app-dir', w.app, ...args]);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('50,000-row apply at the default heap writes every approved row once, as in 2.30.0', { timeout: 420000 }, () => {
  const count = 50000;
  const baseline = extractTree('91e5124e714a784608f0589fa61571df224e3bcb');
  const { createDataFixOrg } = require('../helpers/data-fix-org.js');
  const seed = createDataFixOrg({ rows: count }).snapshot();
  for (const [label, plugin] of [['2.30.0', baseline], ['candidate', CANDIDATE]]) {
    const w = world();
    reset(w);
    fs.writeFileSync(w.state, JSON.stringify(seed));
    const runFix = (verb, args) => run(plugin, w, 'data-fix.js', [verb, '--env', ORIGIN, '--app-dir', w.app, ...args], { timeout: 180000 });
    const plan = runFix('plan', [...PLAN_ARGS.slice(0, -1), String(count)]);
    assert.equal(plan.status, 0, `${label} plan: ${plan.stderr}`);
    const { planId, planDigest } = JSON.parse(plan.stdout);
    const apply = runFix('apply', ['--plan-id', planId, '--approve', planDigest, '--batch-size', '100']);
    assert.equal(apply.status, 0, `${label} apply: ${apply.stderr}`);
    const { operation } = JSON.parse(apply.stdout);
    assert.equal(operation.status, 'repaired', label);
    assert.equal(operation.rows, count, label);
    const { tickets, version } = readJson(w.state);
    assert.equal(tickets.length, count, label);
    assert.ok(tickets.every(([, ticket]) => ticket.contoso_note === 'fixed'), label);
    assert.equal(version - seed.version, count, `${label}: one write per row`);
    const requests = fs.readFileSync(w.requests, 'utf8').split('\n');
    assert.equal(requests.filter((line) => /^POST \/api\/data\/v9\.\d\/\$batch /.test(line)).length, count / 100, label);
  }
});
const folderOf = (w) => path.join(w.app, '.data-fix', fs.readdirSync(path.join(w.app, '.data-fix')).find((n) => !n.startsWith('.')));

// The case's folder as `<root>`, even if the build uses its real path rather than the spelling under TEMP or escapes it in JSON.
function normaliser(w) {
  const root = runFolderNormaliser(w.root, '<root>');
  // Windows' own folder (the tools a private file is made with are looked for in it) as `<system-root>`, however it is spelled.
  const system = process.platform === 'win32' && process.env.SystemRoot ? new RegExp(process.env.SystemRoot.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
  return (text) => {
    let out = root(String(text));
    if (system) out = out.replace(system, '<system-root>');
    return out.replace(/<root>[\\/A-Za-z0-9._-]*/g, (p) => p.replace(/\\\\|\\/g, '/'));
  };
}

// A hold's name is `.hold-<eight hex of the host name>-<pid>-<six hex>`, from host/temp-workspace.js. Existing Windows records
// contain the host hash. Compare the same file operations in the same order, but not the machine that named the hold.
const portableProbe = ([call, p]) => [call, p.replace(/(\/power-platform-skills-model-apps\/\.hold-)[0-9a-f]{8}(?=-<pid>-[0-9a-f]{6}$)/, '$1<machine>')];

// Every folder and file under a folder (its path from that folder, with `/`; a folder's ends in `/`), with its permission bits and,
// for a file, its text. The bits are what a private folder is checked by on Linux and macOS (scripts/host/private-folder.js), so an
// input is made again with them.
function textsOf(dir) {
  const out = {};
  const walk = (at, rel) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(at, e.name);
      const mode = fs.statSync(p).mode & 0o7777;
      if (e.isDirectory()) {
        out[`${rel}${e.name}/`] = { mode };
        walk(p, `${rel}${e.name}/`);
      } else out[`${rel}${e.name}`] = { mode, text: fs.readFileSync(p, 'utf8') };
    }
  };
  walk(dir, '');
  return out;
}
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');

// Steps the OLDER build takes to leave a legacy folder; returns the measured run's command line.
function plan(base, w) {
  const planned = JSON.parse(fix(base, w, 'plan', PLAN_ARGS).stdout);
  return { planId: planned.planId, approve: ['--plan-id', planned.planId, '--approve', planned.planDigest] };
}
const dataFix = (w, verb, args) => ({ script: 'data-fix.js', args: [verb, '--env', ORIGIN, '--app-dir', w.app, ...args] });
// Each case: how the build before the journal leaves its input (`make(base, w)`, answering the measured run's command line), and what
// of the measured runs is compared: `trace` (the modules loaded and the looks at the disk), `journal` (an apply: this build writes its
// batch journal beside the files the older build writes, and nothing else).
const CASES = {
  // An apply whose second batch's answer was lost: a release before the journal stopped before it recorded the send's end.
  'a legacy folder: an apply stopped before its end was recorded, its result not written': {
    trace: true,
    make: (base, w) => {
      const p = plan(base, w);
      editState(w, (s) => ({ ...s, batchAnswers: [null, { lost: true, applied: false }] }));
      fix(base, w, 'apply', [...p.approve, '--batch-size', '1']);
      fs.rmSync(path.join(folderOf(w), 'journal-002-apply-result.json'));
      fs.rmSync(path.join(folderOf(w), 'result-002-apply.json'));
      return dataFix(w, 'resume', p.approve);
    },
  },
  'a legacy folder: an apply stopped before its end was recorded, its result written': {
    trace: true,
    make: (base, w) => {
      const p = plan(base, w);
      editState(w, (s) => ({ ...s, batchAnswers: [null, { lost: true, applied: false }] }));
      fix(base, w, 'apply', [...p.approve, '--batch-size', '1']);
      fs.rmSync(path.join(folderOf(w), 'journal-002-apply-result.json'));
      return dataFix(w, 'resume', p.approve);
    },
  },
  'a legacy folder: the same, reverted': {
    trace: true,
    make: (base, w) => {
      const p = plan(base, w);
      editState(w, (s) => ({ ...s, batchAnswers: [null, { lost: true, applied: false }] }));
      fix(base, w, 'apply', [...p.approve, '--batch-size', '1']);
      fs.rmSync(path.join(folderOf(w), 'journal-002-apply-result.json'));
      return dataFix(w, 'revert', ['--plan-id', p.planId]);
    },
  },
  // Two forward sends whose revert plans carry one id (the SDK names a revert plan by the plan's own id when it cannot draw a fresh
  // one), both reverted whole: the older build finds nothing left to revert, and so must this one.
  'a legacy folder: a revert of two sends whose revert plans carry one id, completed': {
    trace: true,
    code: 'DATA_FIX_ALREADY_REVERTED',
    make: (base, w) => {
      const p = plan(base, w);
      editState(w, (s) => ({ ...s, batchAnswers: [null, FORBIDDEN] }));
      fix(base, w, 'apply', [...p.approve, '--batch-size', '1']);
      fix(base, w, 'resume', p.approve);
      const folder = folderOf(w);
      const first = readJson(path.join(folder, 'result-002-apply.json'));
      const second = path.join(folder, 'result-004-resume.json');
      fs.writeFileSync(second, `${JSON.stringify({ ...readJson(second), revert: { ...readJson(second).revert, planId: first.revert.planId } }, null, 2)}\n`);
      const review = JSON.parse(fix(base, w, 'revert', ['--plan-id', p.planId]).stdout);
      fix(base, w, 'revert', ['--plan-id', p.planId, '--approve', review.revertDigest]);
      return dataFix(w, 'revert', ['--plan-id', p.planId]);
    },
  },
  'a legacy folder: a completed apply, resumed': {
    trace: true,
    make: (base, w) => {
      const p = plan(base, w);
      fix(base, w, 'apply', p.approve);
      return dataFix(w, 'resume', p.approve);
    },
  },
  'a legacy folder: a completed apply, its revert reviewed': {
    trace: true,
    make: (base, w) => {
      const p = plan(base, w);
      fix(base, w, 'apply', p.approve);
      return dataFix(w, 'revert', ['--plan-id', p.planId]);
    },
  },
  // Runs that read or write no batch journal: the usage text, a refused flag, a plan, an apply the SDK refuses before its first batch
  // (a batch size it does not take: INVALID_ARGUMENT, after the plan is approved and read), and an entry that is not the data fix.
  'no batch journal: the usage text': { trace: true, make: (base, w) => dataFix(w, 'help', []) },
  'no batch journal: a refused flag': { trace: true, make: (base, w) => dataFix(w, 'apply', ['--plan-id', 'x']) },
  'no batch journal: a plan': { trace: true, make: (base, w) => dataFix(w, 'plan', PLAN_ARGS) },
  'no batch journal: an approved plan applied with a batch size the SDK refuses': {
    trace: true,
    make: (base, w) => dataFix(w, 'apply', [...plan(base, w).approve, '--batch-size', '0']),
  },
  'no batch journal: another command line (solution-settings.js), its usage': { trace: true, make: () => ({ script: 'solution-settings.js', args: [] }) },
  // The older SDK stopped unknown at the outer 429. The new SDK recognizes the refusal and waits before retrying it.
  [THROTTLED_APPLY]: {
    journal: true,
    make: (base, w) => {
      const p = plan(base, w);
      editState(w, (s) => ({ ...s, batchAnswers: [null, THROTTLED] }));
      return dataFix(w, 'apply', [...p.approve, '--batch-size', '1']);
    },
  },
};

// What a measured run did, with the case's folder as `<root>`: its exit and words, the requests it sent, each file it left (by the
// digest of its text) and the fake service's rows, and - when traced - the modules it loaded and the looks at the disk it made.
function observe(plugin, w, step, trace) {
  const norm = normaliser(w);
  fs.rmSync(w.requests, { force: true });
  const r = run(plugin, w, step.script, step.args, { trace });
  const files = Object.fromEntries(Object.entries(textsOf(w.app)).filter(([, e]) => e.text !== undefined).map(([name, e]) => [name, digest(norm(e.text))]));
  const requests = fs.existsSync(w.requests) ? fs.readFileSync(w.requests, 'utf8') : '';
  const seen = { status: r.status, stdout: norm(r.stdout), stderr: norm(r.stderr), requests: norm(requests), files, org: digest(norm(fs.readFileSync(w.state, 'utf8'))) };
  if (trace) seen.trace = { modules: r.trace.modules.map(norm), probes: r.trace.probes.map(([call, p]) => portableProbe([call, norm(p)])) };
  return seen;
}
// The input a case's measured run starts from: its folder's files, the fake service's state and the command line, with `<root>`.
function inputOf(w, step) {
  const norm = normaliser(w);
  const files = textsOf(w.app);
  for (const [name, e] of Object.entries(files)) {
    if (e.text !== undefined && norm(e.text) !== e.text) throw new Error(`${name} holds the case's folder: an input is recorded only when it holds no path`);
  }
  return { files, org: fs.readFileSync(w.state, 'utf8'), script: step.script, args: step.args.map(norm) };
}
// The input made again under this run's folder: the folders first (in the order recorded, a parent before what is in it), then the
// files, then each one's permission bits - a folder's last, so a folder made 0700 is not written into after.
function restore(w, input) {
  reset(w);
  const entries = Object.entries(input.files).map(([name, e]) => [path.join(w.app, ...name.split('/').filter(Boolean)), e]);
  for (const [p, e] of entries) {
    if (e.text === undefined) fs.mkdirSync(p, { recursive: true });
    else fs.writeFileSync(p, e.text);
  }
  for (const [p, e] of entries.reverse()) fs.chmodSync(p, e.mode);
  fs.writeFileSync(w.state, input.org);
  return { script: input.script, args: input.args.map((a) => (a.startsWith('<root>/') ? path.join(w.root, ...a.slice('<root>/'.length).split('/')) : a)) };
}

// The same modules loaded and the same looks at the disk, in the same order: the first difference is named, with what is around it.
const comparableTrace = ({ modules, probes }) => ({ modules, probes: comparableProbes(probes) });
const comparableRun = (run) => run.trace ? { ...run, trace: comparableTrace(run.trace) } : run;

function sameTrace(candidate, base) {
  const current = comparableTrace(candidate);
  const earlier = comparableTrace(base);
  for (const part of ['modules', 'probes']) {
    const a = current[part].map((x) => JSON.stringify(x));
    const b = earlier[part].map((x) => JSON.stringify(x));
    let at = 0;
    while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
    if (at === a.length && at === b.length) continue;
    assert.fail(`the ${part} differ at ${at}:\n  this build:   ${a.slice(Math.max(0, at - 2), at + 3).join('\n                ')}\n  before:       ${b.slice(Math.max(0, at - 2), at + 3).join('\n                ')}`);
  }
}
// This build's run against the record of the build before the journal's.
function sameRun(what, c, seen, recorded) {
  if (what === THROTTLED_APPLY) return checkThrottledApply(seen, recorded);
  assert.equal(seen.stdout, recorded.stdout);
  assert.equal(seen.stderr, recorded.stderr);
  assert.equal(seen.status, recorded.status);
  assert.equal(seen.requests, recorded.requests);
  assert.equal(seen.org, recorded.org);
  if (c.journal) {
    const journals = Object.keys(seen.files).filter((n) => /\/batches-\d{3}-apply\.jsonl$/.test(n));
    assert.equal(journals.length, 1, `${what}: one batch journal`);
    const { [journals[0]]: _journal, ...rest } = seen.files;
    assert.deepEqual(rest, recorded.files);
  } else {
    assert.deepEqual(seen.files, recorded.files);
  }
  // Loading and looking: retain the order of file operations outside a runner's ACL read-backs.
  if (c.trace) sameTrace(seen.trace, recorded.trace);
  if (c.code) assert.equal(JSON.parse(recorded.stdout).code, c.code);
}

function checkThrottledApply(seen, recorded) {
  assert.equal(recorded.status, 1);
  assert.deepEqual(JSON.parse(recorded.stdout).summary.stoppedBy, { code: 'DATA_FIX_REQUEST_UNKNOWN_OUTCOME', httpStatus: 429 });
  const { summary, operation } = JSON.parse(seen.stdout);
  assert.equal(seen.status, 0);
  assert.equal(seen.stderr, '');
  assert.deepEqual(summary.counts, { applied: 3, conflict: 0, gone: 0, failed: 0, unknown: 0, notAttempted: 0 });
  assert.deepEqual(summary.verification, { asPlanned: 3, notAsPlanned: 0, unverified: 0 });
  assert.deepEqual(summary.throttle, { waits: 1, waitedMs: 5000 });
  assert.equal(operation.status, 'repaired');
  assert.equal(summary.complete, true);
  assert.equal(summary.remaining, 0);
  const before = recorded.requests.trimEnd().split('\n');
  const after = seen.requests.trimEnd().split('\n');
  assert.deepEqual(after.slice(0, before.length), before, 'the original reads and two batch sends are unchanged');
  assert.deepEqual(after.slice(before.length).map((row) => row.split(' ').slice(0, 3)), [
    ['POST', '/api/data/v9.0/$batch', '-'], ['POST', '/api/data/v9.0/$batch', '-'],
  ], 'retry the refused batch, then send the remaining batch');
  assert.notEqual(seen.org, recorded.org, 'the remaining rows were written');
  const journals = Object.keys(seen.files).filter((name) => /\/batches-\d{3}-apply\.jsonl$/.test(name));
  assert.equal(journals.length, 1);
  assert.deepEqual(Object.keys(seen.files).filter((name) => !journals.includes(name)).sort(), Object.keys(recorded.files).sort());
}

// A case on the build before the journal itself: its input made by that build, then that build's measured run of the input made again.
function recordCase(base, c) {
  const w = world();
  reset(w);
  const input = inputOf(w, c.make(base, w));
  return { input, observed: observe(base, w, restore(w, input), !!c.trace) };
}

// Node's own fs code makes looks at the disk of its own, which differ between its major versions (Node 20 and 22 on Windows lstat a
// `\\?\` long form of a temporary file's path that Node 26 does not), so a platform's probes are recorded per Node major version; the
// rest of a case - its input, words, exit, requests, bytes and modules loaded - is recorded once per platform, and a write on another
// Node version must find it the same.
const TRACED = Object.keys(CASES).filter((what) => CASES[what].trace);
// The entry of this system, { cases, probes }, from each case's run on the build before the journal (recordCase).
function entryOf(made) {
  const cases = Object.fromEntries(Object.entries(made).map(([what, { input, observed: { trace, ...observed } }]) => [what, { input, observed: trace ? { ...observed, modules: trace.modules } : observed }]));
  return { cases, probes: Object.fromEntries(TRACED.map((what) => [what, made[what].observed.trace.probes])) };
}

if (WRITE) {
  const base = earlierBuild();
  const record = fs.existsSync(FIXTURE) ? parityRecord.readRecord() : { platforms: {} };
  const made = Object.fromEntries(Object.entries(CASES).map(([what, c]) => [what, recordCase(base, c)]));
  fs.writeFileSync(FIXTURE, parityRecord.formatRecord(parityRecord.merged(record, process.platform, NODE, entryOf(made))));
} else {
  const record = parityRecord.readRecord();
  const here = record.platforms[process.platform];
  // A system is taken from the record only whole: one with no cases of its platform, or no looks at the disk of its Node major,
  // runs every case on the build before the journal. All CI cells have records (run-tests.test.js).
  const LIVE = parityRecord.needsBase(record);
  const recordOf = (what) => {
    const { input, observed: { modules, ...observed } } = here.cases[what];
    return { input, observed: CASES[what].trace ? { ...observed, trace: { modules, probes: here.probes[NODE][what].map(portableProbe) } } : observed };
  };
  const made = {};
  const live = process.env.MODEL_APPS_DATA_FIX_BASE;
  const printProbes = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
  test('the record is of the build before the journal, by its tree, and holds every case', () => {
    assert.equal(record.base, BASE_COMMIT);
    assert.equal(record.baseTree, BASE_TREE);
    for (const [platform, { cases, probes: byNode }] of Object.entries(record.platforms)) {
      assert.deepEqual(Object.keys(cases), Object.keys(CASES), `the record of ${platform}`);
      for (const [node, traced] of Object.entries(byNode)) assert.deepEqual(Object.keys(traced), TRACED, `the probes of ${platform} on ${node}`);
    }
  });
  test('a commit that does not hold the build before the journal\'s tree is refused, and one this clone lacks fails - neither is taken or skipped', () => {
    assert.throws(() => baseBuild('HEAD'), /^Error: commit [0-9a-f]{40} holds tree [0-9a-f]{40}, not the earlier build's tree a3dce305a744aa7211522bab7b460c093fa4bfc0$/);
    assert.throws(() => baseBuild('0'.repeat(40)), /is not in this clone; fetch it: git fetch --no-tags --depth=1 origin 0{40}$/);
  });
  test('the parity trace uses the same module and probe names through a linked folder', () => {
    const w = world();
    const link = path.join(w.root, 'plugin-link');
    fs.symlinkSync(CANDIDATE, link, 'junction');
    const step = { script: 'data-fix.js', args: [] };
    reset(w);
    const direct = observe(CANDIDATE, w, step, true);
    reset(w);
    const linked = observe(link, w, step, true);
    sameTrace(linked.trace, direct.trace);
  });
  test('plan ACL read-backs compare across Windows runners without ignoring another file operation', () => {
    const folder = '<app>/.data-fix/00000000-0000-4000-8000-000000000003';
    const otherFolder = folder.replace(/3$/, '4');
    const look = ['lstatSync', folder];
    const otherLook = ['lstatSync', otherFolder];
    const acl = ['statSync', '<system-root>/System32/cacls.exe'];
    const user = ['statSync', '<system-root>/System32/whoami.exe'];
    const open = ['openSync', `${folder}/plan.json`];
    const read = [look, acl, look];
    const existing = [user, ...read, look, ...read, open];
    const trace = (probes) => ({ modules: [], probes });
    const differs = (label, candidate, base) =>
      assert.throws(() => sameTrace(trace(candidate), trace(base)), /the probes differ/, `preserves ${label}`);
    for (const [label, candidate, base] of [
      ['a helper replacement and reread', [...read, look, ...read], read],
      ['two extra reads with shared guards', [...read, acl, look, acl, look], read],
      ['3,003 probes instead of three', Array.from({ length: 1001 }, () => read).flat(), read],
      ['a retry outside the two SID contexts', [...read, ...read, look, ...read, open], [...read, look, ...read, open]],
      ['more than one retry inside a SID context', [user, ...read, ...read, ...read, look, ...read, open], existing],
      ['a retry on a different plan', [user, ...read, otherLook, acl, otherLook, look, ...read, open], existing],
      ['a missing guarded read', existing.toSpliced(-4, 3), existing],
      ['a different opened file', existing.toSpliced(-1, 1, ['openSync', `${folder}/review.txt`]), existing],
    ]) differs(label, candidate, base);

    // Both Windows Node versions captured the same windows; the committed record supplies the unchanged probes around each.
    const captured = require('../fixtures/data-fix-parity-acl.json');
    for (const { name, start, beforeCount, probes } of captured) {
      for (const node of ['node20', 'node22']) {
        const recorded = record.platforms.win32.probes[node][name].map(portableProbe);
        const runner = recorded.toSpliced(start, beforeCount, ...probes);
        assert.doesNotThrow(() => sameTrace(trace(runner), trace(recorded)), `${node}: ${name} compares equal`);
      }
    }

    const newPlan = captured.find(({ name }) => name === 'no batch journal: a plan');
    const { probes: replaced } = newPlan;
    const before = record.platforms.win32.probes.node22[newPlan.name].slice(newPlan.start, newPlan.start + newPlan.beforeCount);
    const replacement = [look, ...read]; // L LCL: the guard for the replacement and its guarded reread.
    const aliasOnly = replaced.toSpliced(7, replacement.length);
    assert.doesNotThrow(() => sameTrace(trace(aliasOnly), trace(before)), 'the alias retry without replacement compares equal');
    differs('a second replacement', replaced.toSpliced(11, 0, ...replacement), before);
    differs('a replacement reread of another folder', replaced.toSpliced(8, 3, otherLook, acl, otherLook), before);
    differs('a replacement outside the SID context', replaced.toSpliced(0, 1, user), before.toSpliced(0, 1, user));
    differs('a replacement sequence on a different plan',
      replaced.map(([op, target]) => [op, target.replace(folder, otherFolder)]), before);
    differs('an extra guarded read after open', [...replaced, ...read, ...read], [...before, ...read]);

    for (const os of ['linux', 'darwin']) {
      for (const [node, cases] of Object.entries(record.platforms[os].probes)) {
        for (const [name, probes] of Object.entries(cases)) {
          assert.deepEqual(comparableProbes(probes), probes, `${os} ${node}: ${name}`);
        }
      }
    }
  });
  test('an entry printed for the record reads back as that entry through a log\'s prefixes, and merges into the record as committed', () => {
    // The record's first platform and its last Node major, as a system with no entry of that Node major would print it.
    const [platform] = Object.keys(record.platforms);
    const { cases, probes: byNode } = record.platforms[platform];
    const node = Object.keys(byNode).pop();
    const entry = { cases, probes: byNode[node] };
    const block = parityRecord.blockOf(platform, node, entry);
    const lines = block.trimEnd().split('\n');
    assert.ok(lines.length > 2 && lines.every((l) => l.length <= 1000 + 'data-fix-parity||'.length || l.startsWith('=====')), 'bounded lines');
    // A CI log's raw form: a time stamp before each line.
    const log = lines.map((l) => `2026-01-02T03:04:05.0000000Z ${l}`).join('\r\n');
    assert.deepEqual(parityRecord.blocksIn(log), [{ platform, node, ...entry }]);
    const { [node]: _printed, ...others } = byNode;
    const without = { ...record, platforms: { ...record.platforms, [platform]: { cases, probes: others } } };
    // Merged back, it is the record as committed, byte for byte, once the Node majors are in the record's order.
    const back = parityRecord.merged(without, platform, node, parityRecord.blocksIn(log)[0]);
    back.platforms[platform].probes = Object.fromEntries(Object.keys(byNode).map((n) => [n, back.platforms[platform].probes[n]]));
    assert.equal(parityRecord.formatRecord(back), fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n'));
    // One character of a part changed: the digest refuses it.
    assert.throws(() => parityRecord.blocksIn(log.replace(`"platform":"${platform}"`, `"platform":"${platform}x"`)), /is not the one printed/);
    // Something of this machine in it: not printed.
    const facts = parityRecord.machineFacts();
    assert.throws(() => parityRecord.blockOf(platform, node, { cases: { x: facts.folders.home }, probes: {} }), /holds the home folder.* of this machine: not printed/);
  });
  for (const [what, c] of Object.entries(CASES)) {
    const claim = what === THROTTLED_APPLY ? 'only the proved refusal is retried' : `the same output, exit, requests and bytes as the build before the journal${c.trace ? ', the same modules loaded and looks at the disk' : ''}`;
    test(`${what} - ${claim}`, (t) => {
      // A system with no entry compares against the build before the journal, run here: it FAILS in a clone without BASE_COMMIT, or
      // with another tree under it, never skips. Its run is kept for the entry printed below before it is compared.
      let input;
      let observed;
      if (LIVE) ({ input, observed } = made[what] = recordCase(earlierBuild(), c));
      else ({ input, observed } = recordOf(what));
      const w = world();
      const seen = observe(CANDIDATE, w, restore(w, input), !!c.trace);
      try {
        sameRun(what, c, seen, observed);
      } catch (error) {
        if (printProbes && c.trace && !LIVE) {
          // Emit the original arrays, not the comparison view that drops admitted ACL probes.
          const block = parityRecord.traceBlockOf(NODE, what, seen.trace.probes, observed.trace.probes);
          if (block) {
            for (const line of block.trimEnd().split('\n')) t.diagnostic(line);
          } else {
            t.diagnostic('Data-fix parity probes withheld: a trace is not portable or is too large');
          }
        }
        throw error;
      }
      if (live) assert.deepEqual(comparableRun(observe(extractTree(live), w, restore(w, input), !!c.trace)), comparableRun(observed), `${what}: the record is what ${live} does`);
    });
  }
  if (LIVE) {
    test(`the record has no entry of ${process.platform} on ${NODE}: the entry these runs make is printed for it`, () => {
      assert.deepEqual(Object.keys(CASES).filter((what) => !made[what]), [], 'every case ran on the build before the journal');
      const entry = entryOf(made);
      // A platform the record has must have run its cases the same on this Node major (merged throws otherwise).
      parityRecord.merged(record, process.platform, NODE, entry);
      process.stdout.write(parityRecord.blockOf(process.platform, NODE, entry));
    });
  }
}