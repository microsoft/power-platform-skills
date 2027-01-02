'use strict'; // @test area=build layer=root kind=behaviour
// The Azure CLI token helper (host/dataverse-auth.js getAuthTokenAsync / getPowerAppsTokenAsync) lives and dies with the call that started
// it, on both routes of a build: the engine route reads the Power Apps token at its first compat GET (host/build-write-parts.js), the
// older apply route in the connectivity preflight before an SDK is made (host/sdk-first.js powerAppsPreflight).
//
// What `az` is matters here. On Windows it is a batch shim (az.cmd) run by cmd.exe, which runs python; on POSIX a shell script whose
// interpreter can be a child of its own. A timeout or a cancel that ends only the process Node started leaves the program doing the work
// running, holding its connections and its output pipe. So these tests run the REAL helper against a stand-in `az` on PATH
// (helpers/secure-build-root.js fakeCli): a node program behind a launcher that records its pid and starts a child of its own that holds
// the output pipe, then answers after `hold` ms. Every check of "gone" is by the pids the stand-in recorded; nothing is ever looked up
// or ended by its name, and each launch runs with a temp folder of its own.
//
// The Power Apps token memo of host/dataverse-auth.js is the process's and has no reset, so the tests run in order: the ones that must
// find it cold first, the one that warms it last. Each Dataverse read uses an org of its own, so its memo is its own.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const outputRedaction = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { sdkFirst, connectivity, powerAppsPreflight } = require('../../../../../../plugins/model-apps/scripts/host/sdk-first.js');
const { createBuildWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { makeThrottleBudget } = require('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js');
const { writeRootOver } = require('../../../../../../plugins/model-apps/scripts/host/build-write-parts.js');
const { createNodeCancel } = require('../../../../../../plugins/model-apps/scripts/host/node/cancel.js');
const { onProcessEnd } = require('../../../../../../plugins/model-apps/scripts/host/node/exit-cleanup.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { fakeCli, alive, until, LIVE_TOKEN } = require('../helpers/secure-build-root.js');

const POWER_APPS = 'https://service.powerapps.com/';
const argvFor = (resource) => ['account', 'get-access-token', '--resource', resource, '--query', 'accessToken', '-o', 'tsv'];
const HOLD_MS = 8000;
const TIMEOUT_MS = 1000;
const PLATFORM_ROW = 'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/11111111-1111-4111-8111-111111111111?api-version=2021-04-01';
const caught = (p) => Promise.resolve(p).then((v) => ({ value: v }), (e) => ({ error: e }));
// A process ended by SIGKILL can stay listed as a zombie until it is reaped, so "gone when the call settled" allows that moment and
// no more: a tree that was left running is still there when its own `hold` ends, seconds later.
const REAP_MS = 1000;
const treeGone = (launch) => !alive(launch.pid) && !alive(launch.child);
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
const CONNECTOR = path.join(PLUGIN_ROOT, 'scripts', 'connector.js');
const CONNECTOR_ARGS = (env) => ['operations', '--env', env, '--connector-id', 'shared_office365users', '--connection-id', 'conn-1'];
// How a process the end of which nothing of the program's handles ends (host/node/exit-cleanup.js): by the signal on POSIX, with
// STATUS_CONTROL_C_EXIT on Windows, where there is no signal to raise again.
const CANCELLED_EXIT = process.platform === 'win32' ? { code: 0xC000013A, signal: null } : { code: null, signal: 'SIGINT' };

// The engine route's compat GET over a socket that can reach nothing (a lookup that refuses every name): its credential is read first.
function engineCompat() {
  const lookup = (host, options, callback) => (callback || options)(Object.assign(new Error('no network in this test'), { code: 'ENOTFOUND' }));
  const parts = writeRootOver({ agents: { https: new https.Agent() }, lookup, cancel: createNodeCancel().signal })({
    env: 'https://contoso.crm.dynamics.com',
    throttle: makeThrottleBudget(),
    roles: { commandState: false, translationExport: false, connectivity: true },
    workspaceDir: makeTempDir('ma-token-lifetime-'),
  });
  const b = createBuildWriteRoot(parts);
  b.workflow.mode('off');
  return { b, compat: b.root.connect('compat') };
}

test('engine route: a Power Apps token read that runs out of time ends the Azure CLI and what it started before the GET is refused, and keeps nothing', async (t) => {
  const fake = fakeCli(t);
  process.env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS = String(TIMEOUT_MS);
  fake.set({ hold: HOLD_MS });
  const { b, compat } = engineCompat();
  try {
    const startedAt = Date.now();
    const answer = await caught(compat.get(PLATFORM_ROW));
    const settledAt = Date.now();
    const [launch] = fake.launches();
    const goneBySettle = await until(() => treeGone(launch), REAP_MS);
    assert.equal(answer.error && answer.error.code, 'POWER_APPS_TOKEN_UNAVAILABLE');
    assert.deepEqual(launch.argv, argvFor(POWER_APPS), 'the command line and the audience are as they were');
    assert.ok(goneBySettle, `the Azure CLI (${launch.pid}) and the process it started (${launch.child}) are gone when the read is refused, not left running to their own exit at +${HOLD_MS} ms`);
    assert.ok(settledAt - startedAt < TIMEOUT_MS + 4000, `settled ${settledAt - startedAt} ms after the start, within a bound of the ${TIMEOUT_MS} ms budget`);
    assert.equal(auth.powerAppsTokenFailureKind(), 'timeout', 'a genuine timeout is still reported as one');
    assert.match(auth.powerAppsTokenFailureMessage(), /Could not get an Azure CLI token for the Power Apps service: .*POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS/s);
    assert.deepEqual([fake.launches().length, fake.pac()], [1, []]);
    assert.equal(outputRedaction.obtainedTokens().includes(LIVE_TOKEN), false, 'nothing was obtained, so nothing is kept');
  } finally {
    await b.root.end();
  }
});

test('older apply route: the connectivity preflight\'s timed-out token reads end both Azure CLI trees before the refusal is reported, and the timeout is reported as before', async (t) => {
  const fake = fakeCli(t);
  process.env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS = String(TIMEOUT_MS);
  fake.set({ hold: HOLD_MS });
  const org = 'https://contoso-lifetime-timeout.crm.dynamics.com';
  const startedAt = Date.now();
  const refusal = await powerAppsPreflight(org);
  const settledAt = Date.now();
  const launches = fake.launches();
  const goneBySettle = await until(() => launches.every(treeGone), REAP_MS);
  assert.deepEqual(launches.map((l) => l.argv).sort(), [argvFor('https://contoso-lifetime-timeout.crm.dynamics.com'), argvFor(POWER_APPS)].sort(), 'one read per audience, each with its command line');
  assert.ok(goneBySettle, `both Azure CLI trees are gone when the refusal is reported: ${JSON.stringify(launches.map((l) => [l.pid, l.child, alive(l.pid), alive(l.child)]))}`);
  assert.ok(settledAt - startedAt < TIMEOUT_MS + 4000, `settled ${settledAt - startedAt} ms after the start`);
  assert.deepEqual(refusal, { code: 'POWER_APPS_TOKEN_UNAVAILABLE', message: auth.powerAppsTokenFailureMessage() });
  assert.equal(auth.powerAppsTokenFailureKind(), 'timeout');
  assert.equal(auth.tokenFailureKind(org), 'timeout');
  assert.equal(auth.peekAuthToken(org), null, 'no Dataverse token is kept');
  assert.deepEqual(fake.pac(), []);
});

test('older apply route: with the process end handed in (as connector.js does), the process ending while the preflight reads its tokens stops both Azure CLI trees, and the read is a cancellation — pac is never asked', async (t) => {
  const fake = fakeCli(t);
  // 'fail' after the hold: a read that is not stopped ends as a refusal, which is what would send the read to pac.
  fake.set({ hold: HOLD_MS, mode: 'fail' });
  const org = 'https://contoso-lifetime-interrupt.crm.dynamics.com';
  // The program's own handler: with it, the cleanup stops the reads and leaves the decision how to end to it, so the test process lives.
  const own = () => {};
  process.on('SIGINT', own);
  let asked = 0;
  try {
    const pending = caught(sdkFirst(org, { ...connectivity, fromSdk: async () => 'sdk', fromPac: async () => { asked += 1; return 'pac'; } }, { onProcessEnd }));
    const launches = await fake.started(2);
    const natural = Math.min(...launches.map((l) => l.start + l.hold));
    assert.ok(Date.now() < natural && launches.every((l) => alive(l.pid)), 'both reads are held');
    process.emit('SIGINT');
    const answer = await pending;
    const settledAt = Date.now();
    const goneBySettle = await until(() => launches.every(treeGone), REAP_MS);
    assert.equal(answer.error && answer.error.code, 'CANCELLED', `a cancellation, not a refusal: ${JSON.stringify(answer.value || (answer.error && answer.error.message))}`);
    assert.equal(asked, 0, 'no fallback starts on a cancel');
    assert.deepEqual(fake.pac(), []);
    assert.ok(goneBySettle && settledAt < natural, 'both trees were stopped by the process ending, before their own exit, and before the cancellation was reported');
    assert.equal(auth.tokenFailureKind(org), null, 'a cancelled read records no failure');
  } finally {
    process.removeListener('SIGINT', own);
  }
});

// The preflight does not load the process-end hook itself: it is on the build command's own module reach, which must not grow. So a
// caller that hands nothing in (list-connections.js, and the builds and downloads that read connections through it) listens for no end of
// the process and reads as it did before; its reads still end their trees on a timeout (the timeout test above hands nothing in).
test('older apply route: a caller that hands no process end in reads as before — nothing listens for the end of the process, and a refusal goes to pac', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: 1500, mode: 'fail' });
  const org = 'https://contoso-lifetime-nohook.crm.dynamics.com';
  const before = SIGNALS.map((s) => process.listenerCount(s));
  let asked = 0;
  const pending = sdkFirst(org, { ...connectivity, fromSdk: async () => 'sdk', fromPac: async () => { asked += 1; return 'pac'; } });
  await fake.started(2);
  assert.deepEqual(SIGNALS.map((s) => process.listenerCount(s)), before, 'no signal listener was added for the reads');
  const answer = await pending;
  assert.equal(answer.source, 'pac', 'the refusal sends the read to pac, as before');
  assert.equal(asked, 1);
});

// connector.js is the entry script that hands the hook in: run as the maker runs it, against the stand-in az and pac. A preload raises the
// end of the process once both reads are seen running — in JavaScript (process.emit), which is what a console Ctrl+C reaches on Windows
// too — and with no handler of the program's, the hook decides how the process ends (host/node/exit-cleanup.js).
test('connector.js: the process ending while its preflight reads the tokens stops both Azure CLI trees, prints no answer, never asks pac, and ends as cancelled', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: HOLD_MS, mode: 'fail' });
  fake.setPac({ rows: [] });
  const dir = makeTempDir('ma-token-connector-');
  const go = path.join(dir, 'go');
  const preload = path.join(dir, 'raise.js');
  fs.writeFileSync(preload, `const fs = require('fs'); const tick = setInterval(() => { if (fs.existsSync(${JSON.stringify(go)})) { clearInterval(tick); process.emit('SIGINT'); } }, 20); tick.unref();`);
  const child = spawn(process.execPath, ['--require', preload, CONNECTOR, ...CONNECTOR_ARGS('https://contoso-lifetime-connector.crm.dynamics.com')],
    { env: { ...process.env, PATH: fake.path, TEMP: dir, TMP: dir, TMPDIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  const exited = new Promise((resolve) => { child.on('exit', (code, signal) => resolve({ code, signal })); });
  try {
    const launches = await fake.started(2);
    const natural = Math.min(...launches.map((l) => l.start + l.hold));
    fs.writeFileSync(go, '');
    const ended = await exited;
    const goneBy = await until(() => launches.every(treeGone), REAP_MS);
    assert.deepEqual(ended, CANCELLED_EXIT, 'the process ended as cancelled, as it would have with nothing listening');
    assert.equal(out, '', 'no answer was printed');
    assert.deepEqual(fake.pac(), [], 'pac was never asked');
    assert.ok(goneBy && Date.now() < natural, `both Azure CLI trees were stopped with the process: ${JSON.stringify(launches.map((l) => [alive(l.pid), alive(l.child)]))}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

test('connector.js: a real SIGINT while its preflight reads the tokens stops both Azure CLI trees, pac is never asked, and the process still ends by the signal (POSIX)', {
  skip: process.platform === 'win32' ? 'Windows has no signal one process can send another that runs JavaScript (process.kill there is TerminateProcess); the test above raises it in JavaScript instead. Runs on the Linux and macOS CI cells.' : false,
}, async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: HOLD_MS, mode: 'fail' });
  fake.setPac({ rows: [] });
  const dir = makeTempDir('ma-token-signal-');
  const child = spawn(process.execPath, [CONNECTOR, ...CONNECTOR_ARGS('https://contoso-lifetime-signal.crm.dynamics.com')],
    { env: { ...process.env, PATH: fake.path, TEMP: dir, TMP: dir, TMPDIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  const exited = new Promise((resolve) => { child.on('exit', (code, signal) => resolve({ code, signal })); });
  try {
    const launches = await fake.started(2);
    const natural = Math.min(...launches.map((l) => l.start + l.hold));
    child.kill('SIGINT');
    const ended = await exited;
    const goneBy = await until(() => launches.every(treeGone), REAP_MS);
    assert.deepEqual(ended, { code: null, signal: 'SIGINT' }, 'the process ended by the signal, as it would have with nothing listening');
    assert.equal(out, '', 'no answer, and pac was never asked');
    assert.deepEqual(fake.pac(), []);
    assert.ok(goneBy && Date.now() < natural, `both Azure CLI trees were stopped with the process: ${JSON.stringify(launches.map((l) => [alive(l.pid), alive(l.child)]))}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

test('a cancelled token read ends exactly its own tree: another call\'s read, running beside it, keeps running and answers', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: 2500 });
  const mine = 'https://contoso-lifetime-mine.crm.dynamics.com';
  const theirs = 'https://contoso-lifetime-theirs.crm.dynamics.com';
  const controller = new AbortController();
  const cancelled = auth.getAuthTokenAsync(mine, { signal: controller.signal });
  const other = auth.getAuthTokenAsync(theirs, { signal: new AbortController().signal });
  const launches = await fake.started(2);
  const of = (org) => launches.find((l) => l.argv[3] === org);
  controller.abort();
  assert.equal(await cancelled, null);
  assert.ok(await until(() => treeGone(of(mine)), REAP_MS), 'the cancelled read\'s tree is gone');
  assert.ok(alive(of(theirs).pid) && alive(of(theirs).child), 'the other read\'s tree is untouched');
  assert.equal(await other, LIVE_TOKEN, 'and it answers');
  assert.deepEqual([auth.peekAuthToken(mine), auth.peekAuthToken(theirs), auth.tokenFailureKind(mine)], [null, LIVE_TOKEN, null]);
});

test('an answer that comes after the read was cancelled is not kept: no memo, no failure, nothing noted as obtained', async () => {
  // The abort lands in the moment between the CLI printing its token and the read's callback: the CLI has answered, but the read
  // was cancelled first, so what it answered is not this read's to keep.
  const org = 'https://contoso-lifetime-late.crm.dynamics.com';
  const late = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.late-answer-after-cancel';
  const controller = new AbortController();
  let answer;
  const execFile = (_file, _args, _options, cb) => { answer = cb; return { pid: 4242 }; };
  const pending = auth.getAuthTokenAsync(org, { execFile, signal: controller.signal, killTree: () => {} });
  controller.abort();
  answer(null, `${late}\n`, '');
  assert.equal(await pending, null, 'the cancelled read answers nothing');
  assert.equal(auth.peekAuthToken(org), null, 'the late token is not in the memo');
  assert.equal(auth.tokenFailureKind(org), null);
  assert.equal(outputRedaction.obtainedTokens().includes(late), false);
});

// The Dataverse token of a build is read SYNCHRONOUSLY (host/dataverse-auth.js getAuthToken): the engine route's dataverse source and the
// older apply route's HTTP client (host/sdk-http-client.js) both take it at their first request, and again after a 401. Such a read
// blocks the loop, so the tree must be gone by the time the read returns — there is no later moment for this process to end it in.
async function syncTimeout(t, read) {
  const fake = fakeCli(t);
  process.env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS = String(TIMEOUT_MS);
  fake.set({ hold: HOLD_MS });
  const startedAt = Date.now();
  const answer = await caught(read());
  const settledAt = Date.now();
  const [launch] = fake.launches();
  const goneBySettle = await until(() => treeGone(launch), REAP_MS);
  return { answer, launch, fake, took: settledAt - startedAt, goneBySettle };
}

test('engine route: a Dataverse token read that runs out of time ends the Azure CLI and what it started before the request is refused', async (t) => {
  const org = 'https://contoso-lifetime-sync-engine.crm.dynamics.com';
  const parts = writeRootOver({ agents: { https: new https.Agent() }, cancel: createNodeCancel().signal })({
    env: org, throttle: makeThrottleBudget(), roles: { commandState: false, translationExport: false, connectivity: false }, workspaceDir: makeTempDir('ma-token-lifetime-'),
  });
  const r = await syncTimeout(t, () => parts.sources.dataverse.getToken(org));
  assert.equal(r.answer.value, null, 'no token');
  assert.deepEqual(r.launch.argv, argvFor(org), 'the command line and the audience are as they were');
  assert.ok(r.goneBySettle, `the Azure CLI (${r.launch.pid}) and the process it started (${r.launch.child}) are gone when the read returns, not left running to their own exit at +${HOLD_MS} ms`);
  assert.ok(r.took < TIMEOUT_MS + 4000, `returned ${r.took} ms after the start, within a bound of the ${TIMEOUT_MS} ms budget`);
  assert.equal(auth.tokenFailureKind(org), 'timeout', 'a genuine timeout is still reported as one');
  assert.match(auth.tokenFailureMessage(org, 'x'), /POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS/);
  assert.equal(auth.peekAuthToken(org), null, 'nothing is kept');
  assert.deepEqual([r.fake.launches().length, r.fake.pac()], [1, []]);
});

test('older apply route: the HTTP client\'s timed-out Dataverse token read ends the Azure CLI tree before the request is refused, and sends nothing', async (t) => {
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const org = 'https://contoso-lifetime-sync-apply.crm.dynamics.com';
  let sent = 0;
  const client = createAzHttpClient(org, { request: async () => { sent += 1; return { status: 200, headers: {}, body: '{}' }; }, sleep: async () => {} });
  const r = await syncTimeout(t, () => client.get(`${org}/api/data/v9.2/WhoAmI`));
  assert.ok(r.answer.error, 'the request is refused');
  assert.equal(sent, 0, 'nothing is sent without a token');
  assert.deepEqual(r.launch.argv, argvFor(org));
  assert.ok(r.goneBySettle, `the Azure CLI tree is gone when the read returns: ${JSON.stringify([r.launch.pid, r.launch.child, alive(r.launch.pid), alive(r.launch.child)])}`);
  assert.ok(r.took < TIMEOUT_MS + 4000, `returned ${r.took} ms after the start`);
  assert.equal(auth.tokenFailureKind(org), 'timeout');
  assert.equal(auth.peekAuthToken(org), null);
});

test('control: a synchronous Dataverse token read that answers in time is used, kept, noted for redaction and read once', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: 300 });
  const org = 'https://contoso-lifetime-sync-control.crm.dynamics.com';
  assert.equal(auth.getAuthToken(org), LIVE_TOKEN);
  assert.equal(auth.getAuthToken(org), LIVE_TOKEN);
  assert.deepEqual(fake.launches().map((l) => l.argv), [argvFor(org)], 'one read, with its command line');
  assert.deepEqual([auth.peekAuthToken(org), auth.tokenFailureKind(org)], [LIVE_TOKEN, null]);
  assert.ok(outputRedaction.obtainedTokens().includes(LIVE_TOKEN));
});

// Last: it warms the process's Power Apps memo.
test('control, older apply route: a slow but timely Azure CLI is waited for — its token is used, kept, noted for redaction, and read once', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: 1500 });
  const org = 'https://contoso-lifetime-control.crm.dynamics.com';
  const startedAt = Date.now();
  assert.equal(await powerAppsPreflight(org), null, 'a token: nothing to refuse');
  assert.ok(Date.now() - startedAt >= 1500, 'the read waited for the delayed answer');
  assert.deepEqual(fake.launches().map((l) => l.argv).sort(), [argvFor(org), argvFor(POWER_APPS)].sort());
  assert.deepEqual([auth.peekAuthToken(org), await auth.getPowerAppsTokenAsync()], [LIVE_TOKEN, LIVE_TOKEN], 'both answers are kept');
  assert.ok(outputRedaction.obtainedTokens().includes(LIVE_TOKEN), 'and noted for redaction');
  assert.equal(await powerAppsPreflight(org), null);
  assert.equal(fake.launches().length, 2, 'a second preflight is answered from the memo, with no new process');
  assert.deepEqual([auth.powerAppsTokenFailureKind(), auth.tokenFailureKind(org)], [null, null]);
});
