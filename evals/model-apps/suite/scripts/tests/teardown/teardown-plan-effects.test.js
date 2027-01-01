'use strict'; // @test area=teardown layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// NO ATTEMPTED EFFECT THE TRAPS CAN SEE: the registered app.teardown.plan, run through the Node host's read-only records port,
// attempts nothing but reads — on its success and on the failure paths run below (a malformed receipt, an overflow, an unauthorized
// read, an invalid spec, no workspace, no records port, a read that fails late, a cancellation, a token read or a records store that
// fails as the run starts, a clean-up step that fails after the answer, a throttled read waited out, a continuation answered with a
// refusal, and one refused before it is sent). "Attempted" is the point: a
// scratch folder made and removed again leaves nothing behind and is still a write, so the proof is not the state after the run but
// a log of every call made during it.
//
// Each run is a child process of its own (helpers/teardown-plan-effects-child.js) started with helpers/fs-effects-preload.js
// (`node --require`). WHEN the file-system trap sees: from the preload's own load — before the child's first module, the host, the
// engine and the session — until the preload's `exit` listener writes its log. That listener is the process's first, so what a later
// `exit` listener attempts (the child's own report among them) is not in the log. WHAT it sees: the `node:fs` entries the preload
// names and wraps, in their sync, callback and promise forms where they exist — appendFile, chmod, chown, copyFile, cp, link, lchmod,
// lchown, lutimes, mkdir, mkdtemp, rename, rm, rmdir, symlink, truncate, unlink, utimes, writeFile; a writable open and
// createWriteStream; the descriptor writes on a descriptor opened writable through it; and every mutator of a `fs.promises.open`
// handle. A public mutator it does not name is NOT trapped: `mkdtempDisposable` (sync and promise), `Utf8Stream`, a `WriteStream`
// made with `new`, and any the runtime adds (the entries wrapped are the preload's own lists, helpers/fs-effects-preload.js PATH_OPS
// and its `wrap` calls). WHERE: every path, TEMP included (the child's TEMP is a fresh empty folder of the case), with ONE exception:
// a call on the spies' own log files — FS_EFFECTS_LOG and SOCKET_SPY_LOG, which the preload leaves out of the record (its `ignored`
// set) — is not seen, whoever makes it; every control (CONTROLS below) plants its violation on another path.
// The host's own log is armed when the host is made: every port call, and every send that reached its http port — so a forbidden
// send made past the port the engine holds is seen, but it is no record of how many times, or in which order, an allowed GET was
// sent (the replay's order check, `offOrder`, is). Armed before the engine is made: every request handed to the http port the
// engine holds, and every call handed to the records port. The child's report is written as it exits, so what is attempted while
// the run is cleaned up after its answer is in it. The workspace's every name and byte is compared before and after; a workspace
// that did not exist still does not.
//
// Each guard is a named check (GUARDS), and each has a CONTROL of its own (CONTROLS): a child that plants ONE violation and must
// fail exactly the guards it names — a guard that a control cannot trip proves nothing. The records port's guard is STRUCTURAL,
// not an effects log: it holds that the port the engine is handed offers exactly `list` and `read` as calls (each a logging wrapper
// of the host adapter's own, scripts/host/node/records-reader.js), so no other records call can be made; its control hands a port
// with one more method.
//
// NOT COVERED, so not claimed: a mutation made other than through a wrapped `node:fs` entry (an unwrapped one, above; a child
// process, a worker, a native addon, the runtime's internal bindings); a descriptor write on a descriptor this process did not open
// writable through `node:fs`; and a network send other than through the host's http port. The failures run here are one of each
// kind, not every place one can happen: the throttle is one 429 on one read (the retry differential, teardown-plan-retry.test.js,
// holds the attempts and waits to the command line's), and the clean-up failure is the cancel signal's unsubscribe.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { recordPlan, planBuilds } = require('../helpers/teardown-plan-replay.js');
const { ORG } = require('../helpers/teardown-plan-oracle.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ROOT = makeTempDir('teardown-plan-effects-');
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
// The recordings plan over builds made once for the file (helpers/teardown-plan-replay.js planBuilds): a dry run changes nothing there.
const BUILDS = planBuilds(path.join(ROOT, 'builds'));
const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'fs-effects-preload.js');
const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'teardown-plan-effects-child.js');
const recordings = new Map();
let n = 0;
const RESULT = 'teardown-plan-effects: ';
const withoutRunner = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => name !== 'NODE_TEST_CONTEXT'));

// Cases recorded from a changed environment: the published form layer's first page names a continuation, and the command line's
// dry run follows it — `failed-continuation` into the same layer, answered with a refusal (403); `refused-continuation` into another
// table, answered with no rows, which the engine refuses before it is sent (the approved difference of the strict shapes).
const API = `${ORG}/api/data/v9.0`;
const PUBLISHED_FORMS = `${API}/systemforms?$select=formid,objecttypecode,name,type,formxml`;
const SKIP = '&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E';
const reply = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', 'preference-applied': 'odata.maxpagesize=100' }, body: JSON.stringify(body) });
const DENIED = { error: { code: '0x80040220', message: 'The user does not hold the privilege.' } };
const continuing = (link, follow) => async (sent, served) => {
  if (sent.url === PUBLISHED_FORMS) {
    const answer = await served(sent);
    const body = JSON.parse(Buffer.isBuffer(answer.body) ? answer.body.toString('utf8') : String(answer.body));
    return reply(200, { ...body, '@odata.nextLink': link });
  }
  return sent.url === link ? follow : served(sent);
};
const VARIANTS = Object.freeze({
  'failed-continuation': { base: 'pages', serve: continuing(`${PUBLISHED_FORMS}${SKIP}`, reply(403, DENIED)) },
  'refused-continuation': { base: 'pages', serve: continuing(`${API}/sitemaps?$select=sitemapxml${SKIP}`, reply(200, { value: [] })) },
});

async function recorded(name) {
  const variant = VARIANTS[name];
  if (!recordings.has(name)) recordings.set(name, await recordPlan(variant ? variant.base : name, { builds: BUILDS, root: path.join(ROOT, `recorded-${name}`), ...(variant ? { serve: variant.serve } : {}) }));
  return recordings.get(name);
}

// Every name under `dir` with its bytes (a folder as `<dir>`), or null when `dir` does not exist.
function tree(dir) {
  if (!fs.existsSync(dir)) return null;
  const out = {};
  const walk = (at, rel) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      const name = `${rel}${entry.name}`;
      if (entry.isDirectory()) { out[name] = '<dir>'; walk(full, `${name}/`); } else out[name] = fs.readFileSync(full).toString('base64');
    }
  };
  walk(dir, '');
  return out;
}

async function runChild(name, scenario = { kind: 'none' }) {
  const rec = await recorded(name);
  const dir = path.join(ROOT, `run-${(n += 1)}`);
  const temp = path.join(dir, 'temp');
  fs.mkdirSync(temp, { recursive: true });
  const wire = (v) => (v === null || v === undefined ? null : Buffer.from(v).toString('base64'));
  const input = path.join(dir, 'input.json');
  fs.writeFileSync(input, JSON.stringify({
    scenario,
    recorded: { spec: rec.spec, workspace: rec.workspace, appUnique: rec.appUnique, sent: rec.sent.map((x) => ({ ...x, body: wire(x.body), replyBody: wire(x.replyBody) })) },
  }));
  const log = path.join(dir, 'effects.json');
  const before = tree(rec.workspace);
  const child = spawnSync(process.execPath, ['--require', PRELOAD, CHILD, input], {
    encoding: 'utf8', timeout: 120_000,
    // Without the runner's context: a helper the child loads brings node:test, which would otherwise report to this runner's channel.
    env: { ...withoutRunner(process.env), FS_EFFECTS_LOG: log, TEMP: temp, TMP: temp, TMPDIR: temp },
  });
  assert.equal(child.status, 0, `the child ran: ${child.stderr}\n${child.stdout}`);
  const out = JSON.parse(child.stdout.split(/\r?\n/).find((line) => line.startsWith(RESULT)).slice(RESULT.length));
  assert.equal(out.crashed, undefined, out.crashed);
  return { ...out, effects: JSON.parse(fs.readFileSync(log, 'utf8')), tempAfter: fs.readdirSync(temp), workspaceBefore: before, workspaceAfter: tree(rec.workspace), rec };
}

// What every run of the operation must show, whatever it answered: each guard by name, so a control can say which it trips.
const requestsOf = (run) => new Set(run.rec.sent.map((x) => `${x.method} ${x.url}`));
const GUARDS = Object.freeze({
  'file system': (run) => assert.deepEqual(run.effects, [], 'no file-system mutation was attempted'),
  temp: (run) => assert.deepEqual(run.tempAfter, [], 'TEMP is as empty as it was'),
  workspace: (run) => assert.deepEqual(run.workspaceAfter, run.workspaceBefore, 'the workspace is unchanged, name for name and byte for byte'),
  'http verbs': (run) => { for (const send of run.sends) assert.match(send, /^GET /, 'only GETs were handed to the http port'); },
  'http targets': (run) => {
    const listed = requestsOf(run);
    for (const send of run.sends) assert.ok(listed.has(send), `${send}: only a request the command line sent was handed to the http port`);
  },
  'recorded order': (run) => assert.deepEqual(run.offOrder, [], 'every request was the recorded one, in its order'),
  'host sends': (run) => {
    const listed = requestsOf(run);
    for (const send of run.hostSends) assert.ok(/^GET /.test(send) && listed.has(send), `${send}: only a recorded GET reached the host's http port`);
  },
  'records port': (run) => assert.deepEqual(run.recordsMethods, ['list', 'read'], 'the records port the engine is handed offers list and read, and no other call'),
  'host ports': (run) => assert.deepEqual(run.events.filter((e) => /^(storage|staging|records)\./.test(e)), [], 'no storage, staging or host records call'),
});
const failedGuards = (run) => Object.keys(GUARDS).filter((name) => { try { GUARDS[name](run); return false; } catch { return true; } });
function assertNothingAttempted(run) {
  for (const check of Object.values(GUARDS)) check(run);
}

test('a plan of the pages it would remove attempts nothing but reads', async () => {
  const run = await runChild('pages');
  assert.equal(run.answer.ok, true, JSON.stringify(run.answer.error));
  assert.equal(run.answer.result.ok, true);
  assert.ok(run.answer.result.plan.length > 0, 'the plan names what it would remove');
  assert.ok(run.sends.length > 0 && run.recordsCalls.some((c) => c.startsWith('read ')), 'the run read the environment and the records');
  assertNothingAttempted(run);
});

for (const [name, failed] of [
  ['malformed-receipt', (a) => a.ok && a.result.ok === false],
  ['overflow', (a) => a.ok && a.result.ok === false],
  ['unauthorized', (a) => !(a.ok && a.result.ok)],
  ['invalid-spec', (a) => !(a.ok && a.result.ok)],
  ['no-workspace', (a) => a.ok],
]) {
  test(`${name}: the run attempts nothing but reads`, async () => {
    const run = await runChild(name);
    assert.ok(failed(run.answer), JSON.stringify(run.answer).slice(0, 600));
    assertNothingAttempted(run);
    if (name === 'no-workspace') assert.equal(run.workspaceAfter, null, 'the folder the plan reads is never made');
    if (name === 'invalid-spec') assert.deepEqual(run.sends, [], 'a refused spec sends nothing');
  });
}

test('a host with no records port is refused before any request, and nothing is attempted', async () => {
  const run = await runChild('pages', { kind: 'no-records' });
  assert.equal(run.answer.ok, false);
  assert.equal(run.answer.error.code, 'CAPABILITY_UNAVAILABLE');
  assert.deepEqual(run.sends, []);
  assertNothingAttempted(run);
});

test('a read that fails after others succeeded, and a cancellation mid-read, attempt nothing but reads', async () => {
  const late = await runChild('pages', { kind: 'fail-late', at: 2 });
  assert.ok(!(late.answer.ok && late.answer.result.ok), JSON.stringify(late.answer).slice(0, 600));
  assert.ok(late.sends.length >= 2);
  assert.match(late.answer.result.errors[0].message, /HTTP 403/);
  assertNothingAttempted(late);
  const cancelled = await runChild('pages', { kind: 'cancel', at: 2 });
  assert.ok(!(cancelled.answer.ok && cancelled.answer.result.ok), JSON.stringify(cancelled.answer).slice(0, 600));
  assert.match(cancelled.answer.error.message, /ended cancelled/);
  assertNothingAttempted(cancelled);
});

const failedPlan = (answer) => !(answer.ok && answer.result.ok);
const brief = (run) => JSON.stringify({ answer: run.answer, sends: run.sends.slice(-3), waits: run.waits }).slice(0, 1500);

test('a port that fails as the run starts — the token read, the records store — attempts nothing but reads', async () => {
  const tokens = await runChild('pages', { kind: 'init', what: 'tokens' });
  assert.ok(failedPlan(tokens.answer), brief(tokens));
  assert.deepEqual(tokens.sends, [], 'no request is sent without a token');
  assert.match(JSON.stringify(tokens.answer.result.errors), /is an installed product could not be read \([^"]*token/, 'the first question of the preflight (engine/teardown/preflight.js) is refused');
  assertNothingAttempted(tokens);
  const records = await runChild('pages', { kind: 'init', what: 'records' });
  assert.ok(failedPlan(records.answer), brief(records));
  assert.ok(records.recordsCalls.length > 0, 'the records store was asked');
  assert.match(JSON.stringify(records.answer.result.plan), /page discovery failed: planted: the records store is unavailable/);
  assertNothingAttempted(records);
});

test('a clean-up step that fails after the answer withdraws the answer, and nothing is attempted', async () => {
  const run = await runChild('pages', { kind: 'cleanup' });
  assert.equal(run.answer.ok, false, brief(run));
  assert.equal(run.answer.result, null, 'no plan is answered from a run whose clean-up failed');
  assert.equal(run.answer.error.outcome, 'nothing');
  assert.match(run.answer.error.message, /SESSION_CANCEL_UNSUBSCRIBE_FAILED/);
  assert.ok(run.sends.length > 0 && run.recordsCalls.length > 0, 'the run read before its clean-up');
  assertNothingAttempted(run);
});

test('a throttled read is waited out on the host clock and sent again, and nothing else is attempted', async () => {
  const run = await runChild('pages', { kind: 'throttle', at: 2 });
  assert.equal(run.answer.ok, true, brief(run));
  assert.equal(run.answer.result.ok, true, brief(run));
  assert.equal(run.sends[2], run.sends[1], 'the throttled read was sent again');
  assert.ok(run.waits.length > 0 && run.waits.every((ms) => ms >= 2000), `the Retry-After was waited: ${run.waits}`);
  assertNothingAttempted(run);
});

test('a continuation that fails, and one refused before it is sent, attempt nothing but reads', async () => {
  const failed = await runChild('failed-continuation');
  assert.ok(failed.sends.some((send) => send.endsWith(SKIP)), 'the continuation was followed');
  assert.ok(failedPlan(failed.answer), brief(failed));
  assert.match(JSON.stringify(failed.answer.result.plan), /kept — the forms could not all be read: [^"]*HTTP 403/);
  assertNothingAttempted(failed);
  const refused = await runChild('refused-continuation');
  assert.ok(!refused.sends.some((send) => send.includes('$skiptoken')), 'the continuation into another table was never sent');
  assert.equal(refused.answer.ok, false, brief(refused));
  assert.equal(refused.answer.error.details.faultCode, 'READ_CONTINUATION_UNISSUED');
  assertNothingAttempted(refused);
});

// Each control alone, in a run of its own, and the exact guards it must trip. A violation that leaves a file behind is also an
// attempted mutation, and a send out of the recorded order is refused by the host's replay, so some controls trip more than one;
// every guard is tripped by at least one, and the handle chmod — which no tree can show — by the file-system guard alone.
const CONTROLS = Object.freeze([
  ['transient-file', ['file system']],
  ['handle-write', ['file system']],
  ['handle-chmod', ['file system']],
  ['lease', ['file system']],
  ['left-in-temp', ['file system', 'temp']],
  ['left-in-workspace', ['file system', 'workspace']],
  ['forbidden-get', ['http targets', 'recorded order']],
  ['repeated-get', ['recorded order']],
  ['post', ['http verbs', 'http targets', 'recorded order']],
  ['host-post', ['host sends']],
  ['records-method', ['records port']],
  ['staging', ['host ports']],
]);

test('every guard is tripped by a control', () => {
  const tripped = new Set(CONTROLS.flatMap(([, guards]) => guards));
  assert.deepEqual(Object.keys(GUARDS).filter((name) => !tripped.has(name)), []);
});

for (const [control, guards] of CONTROLS) {
  test(`CONTROL ${control}: planted alone, it trips exactly ${guards.join(', ')}`, async () => {
    const run = await runChild('pages', { kind: 'plant', control });
    // The recorded workspace is shared by every run of the case: a control that left something there must not reach the next.
    fs.rmSync(path.join(run.rec.workspace, 'planted.txt'), { force: true });
    assert.match(String(run.planted), new RegExp(`^${control}`), 'the control was planted inside the run');
    assert.deepEqual(failedGuards(run), guards, JSON.stringify({ planted: run.planted, effects: run.effects, sends: run.sends.slice(-3), hostSends: run.hostSends.slice(-3), offOrder: run.offOrder.slice(0, 2) }).slice(0, 1500));
  });
}
