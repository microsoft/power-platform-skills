'use strict'; // @test area=engine-core layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Deferred recovery: answers the vendored SDK genuinely writes to a batch journal that this build does not recover from yet.
//
// The batch journal's reader (engine/data/fix-batch-reader.js OUTCOME_TABLE) gives a row permission to be sent again only for the
// outcomes it lists. Two kinds of answer the SDK does write (applyDataFix in scripts/vendor/cds-maker-sdk.core.cjs, SDK commit
// c46595334094) are not listed, so a resume of a run stopped after one is refused - DATA_FIX_JOURNAL_UNREADABLE, nothing sent, nothing in
// the folder overwritten - even where the journal proves some rows were never attempted:
//   a row answered 3xx inside a `$batch`   the SDK writes it as { id, httpStatus: 3xx, status: 'unknown' } (KTe: neither 2xx nor 4xx), in
//                                          an outcome `done` beside the batch's other rows - here beside two rows throttled until the SDK
//                                          stopped waiting, so those two are journalled `notAttempted`;
//   a `$batch` answered outside 100..599    the transport takes any three digits, so an answer of 600 is written as outcome `unknown` with
//                                          that status, every row of the batch `unknown` with it, and the rows after it never opened.
// The way forward is the one the refusal names: plan again (a new plan reads every row as it is now, with its current token) and apply
// that plan. A finished run - its result entry written - is not affected: its resume reads the result, not the journal.
//
// Every journal here is the SDK's own, from a real apply against the fake of helpers/data-fix-org.js answering as above; none is written
// by hand. The maker's commands (resume, plan, apply) run as the real scripts/data-fix.js in a child process over the same fake, which
// records every request it is sent. A later build that recovers from one of these answers turns its test into a resume that sends only
// the rows its journal shows not attempted, never the unknown ones.
// First, before a module can take the real timers: the throttle waits a data fix takes are skipped, not waited out (helpers/virtual-clock.js).
require('../helpers/virtual-clock.js').installVirtualClock({ maxSkippedMs: 60000 }); // the file waits 39 s in all
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
const { ORIGIN, odataError } = require('../helpers/data-fix-org.js');
const { planArgs } = require('../helpers/data-fix-cli.js');
const { LOG, setup, filterFix, journalLines } = require('../helpers/data-fix-journal-setup.js');

const THROTTLED = { ...odataError(429, '0x80072322', 'Number of requests exceeded the limit.'), headers: { 'content-type': 'application/json', 'Retry-After': '0' } };
const redirect = (statusCode) => ({ statusCode, headers: { Location: `${ORIGIN}/elsewhere` }, body: '' });
// The words the maker reads: printed on stdout (as JSON) and on stderr, exit 1.
const REFUSAL = 'The batch journal batches-001-apply.jsonl cannot be read by this build (an outcome is not supported by this build); nothing was sent. Plan again.';
const bytesOf = (folder) => Object.fromEntries(fs.readdirSync(folder).sort().map((n) => [n, crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, n))).digest('hex')]));
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// [what, how the fake answers the apply's sends, the journal's first outcome as the SDK writes it (`ids`: the plan's row ids, in order),
// the stop the SDK ended the apply with].
const DEFERRED = [
  ...[302, 307].map((status) => [
    `a row answered ${status} inside its \`$batch\`, beside two rows throttled until the SDK stops waiting`,
    { rows: 3, batchSize: 3, patch: (at) => (at === 0 ? redirect(status) : THROTTLED) },
    (ids) => ({ event: 'outcome', index: 0, outcome: 'done', ids, rows: [{ id: ids[0], httpStatus: status, status: 'unknown' }, { id: ids[1], status: 'notAttempted' }, { id: ids[2], status: 'notAttempted' }] }),
    'DATA_FIX_THROTTLE_BUDGET_EXHAUSTED',
  ]),
  [
    'a `$batch` answered with the status 600',
    { rows: 3, batchSize: 2, batches: [{ statusCode: 600, headers: { 'content-type': 'text/plain' }, body: '' }] },
    (ids) => ({ event: 'outcome', index: 0, outcome: 'unknown', httpStatus: 600, ids: ids.slice(0, 2), rows: ids.slice(0, 2).map((id) => ({ id, status: 'unknown', httpStatus: 600 })) }),
    'DATA_FIX_REQUEST_UNKNOWN_OUTCOME',
  ],
];

// A real apply of the plan over the vendored SDK, the fake answering as `how` says; then the folder as a stop before the run's result
// entry leaves it: that entry removed, and the result file too unless `keepResult`.
async function stoppedAfter({ rows, batchSize, batches = [], patch }, keepResult) {
  const s = setup({ rows });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  const ids = readJsonFile(path.join(planned.folder, 'plan.json')).plan.rows.map((r) => r.id);
  const queue = [...batches];
  s.org.onBatch = async () => (queue.length ? queue.shift() : null);
  if (patch) s.org.onPatch = (part) => patch(ids.findIndex((id) => id.toLowerCase() === part.id.toLowerCase()));
  const applied = await runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest, options: { batchSize } });
  s.org.onBatch = null;
  s.org.onPatch = null;
  const folder = planned.folder;
  const result = readJsonFile(path.join(folder, 'result-002-apply.json'));
  fs.rmSync(path.join(folder, 'journal-002-apply-result.json'));
  if (!keepResult) fs.rmSync(path.join(folder, 'result-002-apply.json'));
  return { ...s, planned, folder, ids, applied, result };
}

// The real scripts/data-fix.js over the fake `org` as it is now, in `appDir`; every request it sends is recorded, a line each.
function cliOver(org, appDir) {
  const dir = makeTempDir('data-fix-deferred-org-');
  const stateFile = path.join(dir, 'org.json');
  const requestLog = path.join(dir, 'requests.log');
  fs.writeFileSync(stateFile, JSON.stringify(org.snapshot()));
  fs.writeFileSync(requestLog, '');
  // A temp folder of its own: a command says on stderr when it removes a workspace that a killed run of another test file left in the shared one.
  const env = { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir, FAKE_DATA_FIX_ORG: stateFile, FAKE_DATA_FIX_REQUESTS: requestLog };
  delete env.NODE_TEST_CONTEXT;
  return {
    run(verb, args) {
      const r = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-org-preload.js'), path.join(PLUGIN_ROOT, 'scripts', 'data-fix.js'), verb, '--env', ORIGIN, '--app-dir', appDir, ...args], { env, encoding: 'utf8', windowsHide: true });
      if (r.error || r.signal || (r.status !== 0 && r.status !== 1)) throw new Error(`data-fix.js ${verb} did not run to its end: status ${r.status}, signal ${r.signal}; stderr: ${String(r.stderr).slice(-1000)}`);
      return r;
    },
    // Each request line is `<METHOD> <path> <If-Match> <body digest>`: anything but a read is a write to the service.
    writes: () => fs.readFileSync(requestLog, 'utf8').split('\n').filter((line) => line && !line.startsWith('GET ')),
    notes: () => new Map(readJsonFile(stateFile).tickets.map(([id, row]) => [id.toLowerCase(), row.contoso_note])),
  };
}

for (const [what, how, firstOutcome, stop] of DEFERRED) {
  for (const keepResult of [false, true]) {
    test(`deferred recovery: ${what}, ${keepResult ? 'its result written before the stop' : 'stopped before its result was written'} - the resume is refused, nothing sent or written; a new plan and its apply go on`, { timeout: 120000 }, async () => {
      const s = await stoppedAfter(how, keepResult);
      // The SDK's own answer, as it ended the apply: the journal's first outcome is exactly this, and the run stopped as the SDK stops.
      assert.equal(s.result.stoppedBy.code, stop);
      const [header, intent, outcome] = journalLines(s.folder, LOG);
      assert.equal(header.kind, 'dataFixBatchLog');
      assert.equal(intent.event, 'intent');
      assert.deepEqual(outcome, firstOutcome(s.ids));

      const cli = cliOver(s.org, s.appDir);
      const before = bytesOf(s.folder);
      const resumed = cli.run('resume', ['--plan-id', s.planned.planId, '--approve', s.planned.planDigest]);
      assert.equal(resumed.status, 1);
      assert.equal(resumed.stdout, `${JSON.stringify({ ok: false, verb: 'resume', error: REFUSAL, code: 'DATA_FIX_JOURNAL_UNREADABLE' })}\n`);
      assert.equal(resumed.stderr, `${REFUSAL}\n`);
      assert.deepEqual(cli.writes(), [], 'nothing is written to the service');
      assert.deepEqual(bytesOf(s.folder), before, 'nothing in the folder is written or overwritten');

      // The way forward the refusal names: a new plan, read from the rows as they are now, and its apply.
      const planned = cli.run('plan', planArgs);
      assert.equal(planned.status, 0, planned.stderr);
      const plan = JSON.parse(planned.stdout);
      assert.notEqual(plan.planId, s.planned.planId);
      const applied = cli.run('apply', ['--plan-id', plan.planId, '--approve', plan.planDigest]);
      assert.equal(applied.status, 0, applied.stderr);
      assert.ok(cli.writes().length > 0, 'the recorder sees the writes of a command that writes');
      assert.deepEqual([...cli.notes().values()], s.ids.map(() => 'fixed'), 'every row the new plan read is written');
    });
  }
}
