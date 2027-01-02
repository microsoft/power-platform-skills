'use strict'; // @test area=support layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The completion controller (helpers/schedule-replay.js) and the trace and its invariants (helpers/replay-trace.js), on small programs
// written for the purpose: what a completion is called, when the controller decides the code has drained, how a replay that cannot
// follow its schedule fails, that a replay is byte-identical when repeated, that each invariant catches the violation it is about, and
// how the recording command classifies a change. The lifecycle itself is replayed in schedule-replay-in-order.test.js and
// schedule-replay-seeded.test.js.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { createReplay, seededChooser, scheduleText, parseSchedule } = require('../helpers/schedule-replay.js');
const determinism = require('../helpers/replay-determinism.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { recordingsDir, recordingsSkip } = require('../helpers/recordings-dir.js');
const { renderTrace, outcomeText, masker, checkInvariants, classifyChange, INVARIANTS } = require('../helpers/replay-trace.js');
const { isRecordedTrace } = require('../helpers/seeded-names.js');

const ORG = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const ok = (req) => Promise.resolve({ statusCode: 200, headers: {}, body: JSON.stringify({ asked: req.url }) });

// A replay and the client the program sends through, as the harness wires one: `send(method, target, body?, headers?)`.
function setUp(options = {}, answer = ok) {
  const root = makeTempDir('schedule-replay-unit-');
  const replay = createReplay({ root, label: 'unit', ...options });
  const held = replay.transport(answer);
  const send = (method, target, body, headers = {}) => held({ method, url: `${ORG}${target}`, headers, body });
  return { root, replay, send };
}
const idsOf = (list) => list.map((e) => e.id);

// ---- identity ---------------------------------------------------------------------------------------------------------------------
test('a completion is named by what was asked: attempt, method, masked target, masked body digest and occurrence', async () => {
  const { replay, send } = setUp();
  const id = crypto.randomUUID();
  const result = await replay.run(async () => {
    await Promise.all([send('GET', `/accounts(${id})?$select=name`), send('GET', `/accounts(${id})?$select=name`)]);
    await send('PATCH', `/accounts(${id})`, JSON.stringify({ name: 'a', parent: id }));
    replay.nextAttempt(5000);
    await send('GET', '/accounts?$filter=modifiedon gt 2024-01-02T03:04:05Z');
  });
  const ids = idsOf(result.schedule);
  assert.equal(ids[0], 'a1 GET /accounts(<id>)?$select=name #- o1');
  assert.equal(ids[1], 'a1 GET /accounts(<id>)?$select=name #- o2');
  assert.match(ids[2], /^a1 PATCH \/accounts\(<id>\) #[0-9a-f]{12} o1$/);
  assert.equal(ids[3], 'a2 GET /accounts?$filter=modifiedon gt <time> #- o1');
  // The identity is coarse on purpose — it names which KIND of request a release answers: another GUID in the same place is the same
  // completion. The trace is what tells the two apart (see the trace tests below).
  const other = setUp();
  const again = await other.replay.run(() => other.send('PATCH', `/accounts(${crypto.randomUUID()})`, JSON.stringify({ name: 'a', parent: crypto.randomUUID() })));
  assert.equal(again.schedule[0].id, ids[2]);
});

// ---- the drain point --------------------------------------------------------------------------------------------------------------
// Each hazard is a way the code under test can take longer than "one step" to ask its next request after an answer. The first half of
// each test shows a naive drain — one microtask, or one turn of the event loop — returns before the request is asked; the second half
// shows the controller's drain does not: when it picks what to release next, the request the hazard delays is among the outstanding.
const HAZARDS = {
  'a chain of 2000 awaits': {
    naive: () => null,
    start: async (then) => { for (let i = 0; i < 2000; i += 1) await null; then(); },
  },
  'a node:fs call with a callback (a libuv thread)': {
    naive: () => new Promise((resolve) => determinism.real.setImmediate(resolve)),
    start: (then, root) => { fs.readFile(path.join(root, 'slow.txt'), () => then()); },
  },
  'five nested real setImmediate turns': {
    naive: () => new Promise((resolve) => determinism.real.setImmediate(resolve)),
    start: (then) => { let n = 5; const step = () => (--n ? determinism.real.setImmediate(step) : then()); determinism.real.setImmediate(step); },
  },
};
for (const [name, hazard] of Object.entries(HAZARDS)) {
  test(`drain: after an answer, the controller waits through ${name} before it picks the next release`, async () => {
    const root = makeTempDir('schedule-replay-drain-');
    fs.writeFileSync(path.join(root, 'slow.txt'), 'x'.repeat(1 << 16));
    // That a naive drain returns too early is a race for the libuv hazard: readFile's open, stat, read and close each finish on a
    // thread, and on a loaded machine (measured: about one run in seventy, twelve suites at once) all four can be handed back inside
    // the one turn the naive drain waits. The hazard is real if the naive drain EVER returns first, so each try waits for the hazard
    // to finish before the next starts, and the first try that sees it still running settles the claim; for the other two the first
    // try always does. No try is bounded by time.
    let early = false;
    for (let attempt = 0; attempt < 20 && !early; attempt += 1) {
      let done = false;
      hazard.start(() => { done = true; }, root);
      await hazard.naive();
      early = !done;
      await new Promise((resolve) => { const wait = () => (done ? resolve() : determinism.real.setImmediate(wait)); wait(); });
    }
    assert.equal(early, true, 'the naive drain would have returned before the hazard finished');

    const seen = [];
    const choose = (outstanding) => { seen.push(idsOf(outstanding)); return outstanding.find((e) => e.target === '/a') || outstanding[outstanding.length - 1]; };
    const { replay, send } = setUp({ choose, root });
    await replay.run(async () => {
      const c = send('GET', '/c');
      await send('GET', '/a');
      await new Promise((resolve) => hazard.start(resolve, root));
      await Promise.all([send('GET', '/b'), c]);
    });
    assert.deepEqual(seen, [
      ['a1 GET /c #- o1', 'a1 GET /a #- o1'],
      ['a1 GET /c #- o1', 'a1 GET /b #- o1'],
      ['a1 GET /c #- o1'],
    ]);
  });
}

test('drain: a virtual timer never fires during a drain; it fires only when nothing is outstanding', async () => {
  const { replay, send } = setUp();
  const result = await replay.run(async () => {
    const order = [];
    setTimeout(() => order.push('timer'), 0);
    await send('GET', '/a');
    order.push('answer');
    await new Promise((resolve) => setTimeout(resolve, 30000));
    return order;
  });
  assert.deepEqual(result.value, ['answer', 'timer']);
  // A delay of 0 is 1 ms, as Node's own timers make it.
  assert.deepEqual(result.events.filter((e) => e.type === 'timer').map((e) => e.ms), [1, 30000]);
});

// ---- a replay that cannot follow its schedule -------------------------------------------------------------------------------------
const both = (send) => Promise.all([send('GET', '/a'), send('GET', '/b')]);
const schedule = (...lines) => parseSchedule(lines.join('\n'));
const FAILURES = [
  ['a request the schedule does not name', { schedule: schedule('0 a1 GET /a #- o1', '0 a1 GET /c #- o1') }, both,
    /unit: the code asked for a1 GET \/b #- o1, which the schedule does not name/],
  ['a request asked earlier than the schedule allows', { schedule: schedule('0 a1 GET /a #- o1', '1 a1 GET /b #- o1') }, both,
    /unit: the code asked for a1 GET \/b #- o1 after 0 release\(s\); the schedule allows it only after 1/],
  ['the next completion is never asked, while another waits', { schedule: schedule('0 a1 GET /a #- o1', '1 a1 GET /z #- o1', '1 a1 GET /b #- o1') },
    async (send) => { await send('GET', '/a'); await send('GET', '/b'); },
    /unit: the schedule names a1 GET \/z #- o1 next \(release 2\), but the code never asked for it; waiting: a1 GET \/b #- o1/],
  ['the run ends before the schedule does', { schedule: schedule('0 a1 GET /a #- o1', '1 a1 GET /b #- o1') }, (send) => send('GET', '/a'),
    /unit: the run ended, and the schedule still names 1 completion\(s\) the code never asked for, from a1 GET \/b #- o1/],
  ['in request order, a request asked out of the order stored', { eager: true, schedule: schedule('0 a1 GET /a #- o1', '1 a1 GET /b #- o1') },
    async (send) => { await send('GET', '/b'); },
    /unit: the code asked for a1 GET \/b #- o1; the schedule names a1 GET \/a #- o1 next \(answer 1\)/],
  ['a program waiting on nothing that can wake it', {}, () => new Promise(() => {}), /unit: the code is waiting, and no answer, timer or file operation is left that could wake it \(a deadlock\)/],
];
for (const [name, options, program, message] of FAILURES) {
  test(`a replay fails, naming the completion, on ${name}`, async () => {
    const { replay, send } = setUp(options);
    await assert.rejects(replay.run(() => program(send)), (error) => { assert.equal(error.name, 'ReplayError'); assert.match(error.message, message); return true; });
  });
}

// ---- repeatable -------------------------------------------------------------------------------------------------------------------
// Ids, times, timers, file records and the interleaving of three workers: the same seed and chooser give the same text, and the
// schedule recorded replays to that text again, held.
async function program({ replay, send, root }) {
  const worker = async (name) => {
    const id = crypto.randomUUID();
    const row = JSON.parse((await send('POST', `/${name}s`, JSON.stringify({ id, at: new Date().toISOString(), jitter: Math.random() }))).body);
    fs.writeFileSync(path.join(root, `${name}.json`), JSON.stringify({ id, row, at: Date.now() }));
    await new Promise((resolve) => setTimeout(resolve, 1000 * Math.random()));
    replay.line('log', `${name} done`);
    await fs.promises.writeFile(path.join(root, `${name}.done`), crypto.randomBytes(4).toString('hex'));
    return (await send('GET', `/${name}s(${id})`)).statusCode;
  };
  return Promise.all(['alpha', 'beta', 'gamma'].map(worker));
}
test('a replay is byte-identical when repeated, and its recorded schedule replays to the same trace', async () => {
  const texts = [];
  let recorded;
  for (const run of ['first', 'second', 'from the schedule']) {
    const setup = setUp(run === 'from the schedule' ? { schedule: recorded } : { choose: seededChooser(7) });
    const result = await setup.replay.run(() => program(setup));
    if (!recorded) recorded = parseSchedule(scheduleText(result.schedule));
    texts.push(renderTrace(result, { root: setup.root, title: 'program' }));
  }
  assert.equal(texts[1], texts[0]);
  assert.equal(texts[2], texts[0]);
  assert.notEqual(texts[0].indexOf('file write alpha.json'), -1);
  // Another seed releases in another order; the program is the same, so the text differs only in its interleaving.
  const other = setUp({ choose: seededChooser(8) });
  const text = renderTrace(await other.replay.run(() => program(other)), { root: other.root, title: 'program' });
  assert.notEqual(text, texts[0]);
  assert.ok(['reordered', 'other'].includes(classifyChange(texts[0], text).kind));
});

test('records: a temporary file renamed into place is one write of the final name; nested node:fs calls are not recorded twice', async () => {
  const { replay, root } = setUp();
  const result = await replay.run(async () => {
    fs.writeFileSync(path.join(root, 'record.json.tmp'), '{"v":1}');
    fs.renameSync(path.join(root, 'record.json.tmp'), path.join(root, 'record.json'));
    fs.writeFileSync(path.join(root, 'record.json'), '{"v":2}');
    fs.writeFileSync(path.join(root, 'app.lock'), 'me', { flag: 'wx' });
    fs.rmSync(path.join(root, 'app.lock'));
  });
  assert.deepEqual(result.events.filter((e) => e.type === 'file').map((e) => `${e.op} ${e.rel} ${e.content ? e.content.toString() : ''}`.trim()), [
    'write record.json {"v":1}', 'replace record.json {"v":2}', 'create app.lock me', 'remove app.lock',
  ]);
});

// ---- the invariants, each with the violation it is about planted ------------------------------------------------------------------
const PAGE = `.maker-workspace/page-ownership.pending.${'ab'.repeat(32)}.json`;
const PLANTED = {
  markBeforeSend: {
    clean: async ({ send, root }) => { const pageId = crypto.randomUUID(); writeRecord(root, PAGE, { pageId }); await send('POST', '/appmodulecomponents', JSON.stringify({ pageId })); },
    planted: async ({ send, root }) => { const pageId = crypto.randomUUID(); const sent = send('POST', '/appmodulecomponents', JSON.stringify({ pageId })); writeRecord(root, PAGE, { pageId }); await sent; },
    message: /pending-create record .* was written after s1 \(POST \/appmodulecomponents\)/,
  },
  nothingAfterRelease: {
    clean: async ({ send, root }) => { lock(root, 'app.lock'); await send('PATCH', '/x', '{}'); unlock(root, 'app.lock'); },
    planted: async ({ send, root }) => { lock(root, 'app.lock'); unlock(root, 'app.lock'); await send('PATCH', '/x', '{}'); },
    message: /s1 PATCH \/x was sent after the last lease release \(app\.lock\)/,
  },
  'nothingAfterRelease (a worker that outlives the halt)': {
    invariant: 'nothingAfterRelease',
    clean: async ({ send }) => { const w = (async () => { await send('GET', '/a'); await send('PATCH', '/b', '{}'); })(); await w; throw new Error('halt'); },
    planted: async ({ send }) => { (async () => { await send('GET', '/a'); await send('PATCH', '/b', '{}'); })(); await null; throw new Error('halt'); },
    message: /s2 PATCH \/b was sent after the run threw/,
  },
  publishAfterWrites: {
    clean: async ({ send }) => { await send('PATCH', '/x', '{}'); await send('POST', '/PublishXml', JSON.stringify({ ParameterXml: PUBLISH })); },
    planted: async ({ send }) => { await Promise.all([send('PATCH', '/x', '{}'), send('POST', '/PublishXml', JSON.stringify({ ParameterXml: PUBLISH }))]); },
    message: /s2 publish .*contoso_task.* was handed over while s1 PATCH \/x had no answer yet/,
  },
  leasesReleased: {
    clean: async ({ root }) => { lock(root, 'pages.lock'); unlock(root, 'pages.lock'); },
    planted: async ({ root }) => { lock(root, 'pages.lock'); },
    message: /pages\.lock was taken and never released/,
  },
  resendAllowed: {
    answerFor: (entry) => (entry.occurrence === 1 ? { kind: entry.target === '/lost' ? 'lost' : 'status', status: entry.target === '/x' ? 503 : 400 } : undefined),
    clean: async ({ send }) => { await resend(send, 'PATCH', '/x'); await resend(send, 'GET', '/lost'); },
    planted: async ({ send }) => { await resend(send, 'PATCH', '/y'); },
    message: /s2 PATCH \/y was sent again after the answer "400 \(chosen\)", which does not allow it/,
  },
  'resendAllowed (a write whose answer was lost)': {
    invariant: 'resendAllowed',
    answerFor: (entry) => (entry.occurrence === 1 ? { kind: 'lost' } : undefined),
    clean: async ({ send }) => { await resend(send, 'GET', '/x'); },
    planted: async ({ send }) => { await resend(send, 'POST', '/x'); },
    message: /s2 POST \/x was sent again after the answer "lost", which does not allow it/,
  },
  noImpersonation: {
    clean: async ({ send }) => { await send('GET', '/x', undefined, { 'MSCRM.SolutionUniqueName': 'contoso' }); },
    planted: async ({ send }) => { await send('GET', '/x', undefined, { CallerObjectId: crypto.randomUUID() }); },
    message: /s1 GET \/x carries an impersonation header/,
  },
};
const PUBLISH = '<importexportxml><entities><entity>contoso_task</entity></entities></importexportxml>';
function writeRecord(root, rel, value) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), JSON.stringify(value)); }
const lock = (root, name) => fs.writeFileSync(path.join(root, name), 'holder', { flag: 'wx' });
const unlock = (root, name) => fs.rmSync(path.join(root, name));
async function resend(send, method, target) { await send(method, target, method === 'GET' ? undefined : '{}').catch(() => {}); return send(method, target, method === 'GET' ? undefined : '{}'); }

test('every invariant is planted below', () => {
  const covered = new Set(Object.entries(PLANTED).map(([name, p]) => p.invariant || name));
  assert.deepEqual([...covered].sort(), Object.keys(INVARIANTS).sort());
});
for (const [name, plant] of Object.entries(PLANTED)) {
  const invariant = plant.invariant || name;
  test(`invariant ${name}: holds on the clean program and catches the planted violation`, async () => {
    for (const which of ['clean', 'planted']) {
      const setup = setUp({ answerFor: plant.answerFor });
      const result = await setup.replay.run(() => plant[which](setup));
      const broken = checkInvariants(result.events);
      if (which === 'clean') assert.deepEqual(broken, {}, `${name}: the clean program breaks an invariant`);
      else {
        assert.deepEqual(Object.keys(broken), [invariant], `${name}: the planted violation is caught by ${invariant} alone`);
        assert.match(broken[invariant].join('\n'), plant.message);
      }
    }
  });
}

// ---- classifying a change ---------------------------------------------------------------------------------------------------------
test('classifyChange: identical, new, reads, reordered and other', () => {
  const trace = (...lines) => `# t: header\n${lines.join('\n')}\nend value #00000000\n`;
  const base = trace('s1 GET /a #-', '  <- s1 200', 's2 PATCH /x #11111111', '  <- s2 204', 'file write r.json #22222222', 's3 POST /y #33333333', '  <- s3 201');
  assert.equal(classifyChange(null, base).kind, 'new');
  assert.equal(classifyChange(base, base).kind, 'identical');
  const moreReads = trace('s1 GET /a #-', '  <- s1 200', 's2 GET /a #-', '  <- s2 200', 's3 PATCH /x #11111111', '  <- s3 204', 'file write r.json #22222222', 's4 POST /y #33333333', '  <- s4 201');
  const reads = classifyChange(base, moreReads);
  assert.equal(reads.kind, 'reads');
  assert.ok(reads.lines.includes('  +1 GET /a #- -> 200'), reads.lines.join('\n'));
  const swapped = trace('s1 GET /a #-', '  <- s1 200', 's2 POST /y #33333333', '  <- s2 201', 's3 PATCH /x #11111111', '  <- s3 204', 'file write r.json #22222222');
  assert.equal(classifyChange(base, swapped).kind, 'reordered');
  const answered = base.replace('  <- s2 204', '  <- s2 412');
  const other = classifyChange(base, answered);
  assert.equal(other.kind, 'other');
  assert.ok(other.lines.includes('  - answer to PATCH /x #11111111 o1: 204') && other.lines.includes('  + answer to PATCH /x #11111111 o1: 412'), other.lines.join('\n'));
});

test('a path under the root prints as on Windows, where the recordings were made, whatever the root\'s system', () => {
  const value = (root, sep) => ({ value: { dir: [root, 'download'].join(sep), payload: { spec: [root, 'download', 'app-spec.json'].join(sep) } } });
  const windows = outcomeText(value('C:\\T\\run-1', '\\'), masker({ root: 'C:\\T\\run-1' }));
  assert.equal(outcomeText(value('/tmp/run-1', '/'), masker({ root: '/tmp/run-1' })), windows);
  assert.equal(masker({ root: '/tmp/run-1' })('"/tmp/run-1/download/app-spec.json" in /tmp/run-1'), '"<root>\\download\\app-spec.json" in <root>');
  // A path elsewhere keeps its slashes.
  assert.equal(masker({ root: '/tmp/run-1' })('/usr/bin/az'), '/usr/bin/az');
});

test('a seeded hidden name is compared by the order it appears in, not by where in the seeded stream the machine\'s temp folder left it', () => {
  const swap = (outer, inner, last = inner) => `file write d/.download-pages.<pid>.${outer}.tmp/.pages-replace.<pid>.${inner}.tmp/new/p #1\nfile rename d/.pages-replace.<pid>.${last}.tmp -> d/pages\n`;
  const recorded = swap('0f2259de', '75c91629');
  assert.equal(isRecordedTrace(recorded, recorded), true);
  // No hold (POSIX), and an access list read back from a plugin temp folder made again (a Windows runner).
  assert.equal(isRecordedTrace(recorded, swap('eedee40f', '2259de75')), true);
  assert.equal(isRecordedTrace(recorded, swap('16294e59', '190b92d3')), true);
  // Two names that were one, or one name that was two, still differ; so does anything but the hex.
  assert.equal(isRecordedTrace(recorded, swap('eedee40f', 'eedee40f')), false);
  assert.equal(isRecordedTrace(recorded, swap('eedee40f', '2259de75', 'aaaaaaaa')), false);
  assert.equal(isRecordedTrace(recorded, swap('eedee40f', '2259de75').replace('#1', '#2')), false);
});

// ---- the trace keeps what the identity leaves out -----------------------------------------------------------------------------------
// Each test below runs two programs that differ in one effect the environment would see (or one thing the caller receives) and checks
// the traces differ: a trace that prints them alike would let a held replay pass a change it must catch.
const traceOf = async (program, options = {}, answer = ok) => {
  const setup = setUp(options, answer);
  const result = await setup.replay.run(() => program(setup));
  return { text: renderTrace(result, { root: setup.root, title: 'probe' }), result };
};

test('trace: which row a request names, which row its body links, and its row-version condition all print', async () => {
  const program = ({ swap = false, version = '1', prefer } = {}) => async ({ send }) => {
    const x = crypto.randomUUID();
    const y = crypto.randomUUID();
    await send('GET', `/accounts(${x})`);
    await send('GET', `/accounts(${y})`);
    const [target, parent] = swap ? [y, x] : [x, y];
    await send('PATCH', `/accounts(${target})`, JSON.stringify({ 'parent@odata.bind': `/accounts(${parent})` }), { 'If-Match': `W/"${version}"`, ...(prefer ? { Prefer: prefer } : {}) });
  };
  const base = await traceOf(program());
  const swapped = await traceOf(program({ swap: true }));
  const version = await traceOf(program({ version: '2' }));
  const preferred = await traceOf(program({ prefer: 'return=representation' }));
  // The completions are the same kind of request in each — the stored schedule would replay any of them...
  assert.deepEqual(idsOf(swapped.result.schedule), idsOf(base.result.schedule));
  assert.deepEqual(idsOf(version.result.schedule), idsOf(base.result.schedule));
  // ...and the trace tells them apart.
  assert.notEqual(swapped.text, base.text);
  assert.notEqual(version.text, base.text);
  assert.notEqual(preferred.text, base.text);
  assert.match(base.text, /^s3 PATCH \/accounts\(<new1>\) #[0-9a-f]{12} if-match=W\/"1"$/m);
  assert.match(swapped.text, /^s3 PATCH \/accounts\(<new2>\) /m);
});

test('trace: a swap of the only ids a request names prints, whether the run minted them or they are fixed', async () => {
  // No read names either id first, so nothing but the ids themselves tells the two programs apart.
  const swapping = (ids) => (swap) => async ({ send }) => {
    const [x, y] = ids();
    const [target, parent] = swap ? [y, x] : [x, y];
    await send('PATCH', `/accounts(${target})`, JSON.stringify({ 'parent@odata.bind': `/accounts(${parent})` }), { 'If-Match': 'W/"1"' });
  };
  const minted = swapping(() => [crypto.randomUUID(), crypto.randomUUID()]);
  assert.notEqual((await traceOf(minted(true))).text, (await traceOf(minted(false))).text);
  const fixed = swapping(() => ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']);
  const fixedText = (await traceOf(fixed(false))).text;
  assert.notEqual((await traceOf(fixed(true))).text, fixedText);
  assert.match(fixedText, /^s1 PATCH \/accounts\(11111111-1111-1111-1111-111111111111\) /m);

  // An answer that hands back another id, and a binary body that carries another id, print differently too.
  const handing = (id) => () => Promise.resolve({ statusCode: 200, headers: {}, body: JSON.stringify({ accountid: id }) });
  const read = async ({ send }) => { await send('GET', '/accounts?$top=1'); };
  assert.notEqual((await traceOf(read, {}, handing('11111111-1111-1111-1111-111111111111'))).text, (await traceOf(read, {}, handing('22222222-2222-2222-2222-222222222222'))).text);
  const upload = (id) => async ({ send }) => { await send('PATCH', '/files(1)/content', Buffer.from(`id=${id}`, 'utf8')); };
  assert.notEqual((await traceOf(upload('11111111-1111-1111-1111-111111111111'))).text, (await traceOf(upload('22222222-2222-2222-2222-222222222222'))).text);
});

test('trace: an array\'s length is part of the outcome (a trailing hole is not the same array)', () => {
  const holed = ['item'];
  holed.length = 2;
  const same = (s) => s;
  assert.notEqual(outcomeText({ value: holed }, same), outcomeText({ value: ['item'] }, same));
});

test('trace: what the environment answered prints (a digest of the body and the headers that carry meaning)', async () => {
  const answering = (v, etag) => () => Promise.resolve({ statusCode: 200, headers: { etag }, body: JSON.stringify({ v }) });
  const program = async ({ send }) => { await send('GET', '/a'); };
  const base = await traceOf(program, {}, answering(1, 'W/"1"'));
  assert.notEqual((await traceOf(program, {}, answering(2, 'W/"1"'))).text, base.text);
  assert.notEqual((await traceOf(program, {}, answering(1, 'W/"2"'))).text, base.text);
  assert.match(base.text, /^ {2}<- s1 200 #[0-9a-f]{12}$/m);
});

test('trace: a request is answered by the handler of the transport it was asked through', async () => {
  const root = makeTempDir('schedule-replay-unit-');
  const replay = createReplay({ root, label: 'unit' });
  const a = replay.transport(() => Promise.resolve({ statusCode: 200, headers: {}, body: 'A' }));
  const b = replay.transport(() => Promise.resolve({ statusCode: 200, headers: {}, body: 'B' }));
  const result = await replay.run(async () => {
    const one = await a({ method: 'GET', url: `${ORG}/a`, headers: {} });
    const two = await b({ method: 'GET', url: `${ORG}/b`, headers: {} });
    return [one.body, two.body];
  });
  assert.deepEqual(result.value, ['A', 'B']);
});

test('trace: a time the run made prints relative to its start; whole outcomes print in full', async () => {
  const at = (back) => async ({ send }) => {
    for (let i = 0; i < 6; i += 1) await send('GET', `/r${i}`);
    await send('POST', '/x', JSON.stringify({ at: new Date(Date.now() - back).toISOString() }));
  };
  const now = await traceOf(at(0));
  const earlier = await traceOf(at(3));
  assert.notEqual(earlier.text, now.text);
  assert.match(now.text, /^s7 POST \/x #[0-9a-f]{12}$/m);

  // An outcome that differs only past the first message line, in an owed attachment's contents, in an attachment the readable part
  // does not list, or in an own property that holds undefined (not the same as absent).
  const same = (s) => s;
  const halt = (message, extra = {}) => Object.assign(new Error(message), { phase: 'pages', ...extra });
  const pairs = [
    [halt('halted\nfirst detail'), halt('halted\nsecond detail')],
    [halt('halted', { commandStateObserver: { paid: true } }), halt('halted', { commandStateObserver: { paid: false } })],
    [halt('halted'), halt('halted', { owedForms: [1] })],
    [halt('halted'), halt('halted', { owedPaid: undefined })],
  ];
  for (const [one, two] of pairs) assert.notEqual(outcomeText({ error: two }, same), outcomeText({ error: one }, same), `${one.message} / ${two.message}`);
  assert.notEqual(outcomeText({ value: { result: { ok: true, n: 1 } } }, same), outcomeText({ value: { result: { ok: true, n: 2 } } }, same));
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.match(outcomeText({ value: cyclic }, same), /^end value #[0-9a-f]{12}$/);
});

test('trace: records keep their content — a hash only in content, a copy\'s destination, bytes that are not UTF-8', async () => {
  const write = (rel, data) => ({ root }) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), data); };
  const hashA = await traceOf(write('r.json', JSON.stringify({ sha: 'a'.repeat(64) })));
  const hashB = await traceOf(write('r.json', JSON.stringify({ sha: 'b'.repeat(64) })));
  assert.notEqual(hashB.text, hashA.text);
  const named = await traceOf(write(`.x/${'ab'.repeat(32)}.json`, '{}'));
  assert.match(named.text, /^file write \.x\/<hash1>\.json #[0-9a-f]{12}$/m);
  const bytesA = await traceOf(write('r.bin', Buffer.from([0xff, 0x00])));
  const bytesB = await traceOf(write('r.bin', Buffer.from([0xfe, 0x00])));
  assert.notEqual(bytesB.text, bytesA.text);
  assert.match(bytesA.text, /^file write r\.bin #raw:[0-9a-f]{12}$/m);

  const outside = makeTempDir('schedule-replay-outside-');
  const copy = (content) => ({ root }) => { fs.writeFileSync(path.join(outside, 'src.json'), content); fs.copyFileSync(path.join(outside, 'src.json'), path.join(root, 'dst.json')); };
  assert.notEqual((await traceOf(copy('1'))).text, (await traceOf(copy('2'))).text);
});

test('trace: a file written through a descriptor prints when it is closed; a lock taken through one prints when it is opened', async () => {
  const { result } = await traceOf(async ({ send, root }) => {
    const lockFd = fs.openSync(path.join(root, 'app.lock'), 'wx');
    const fd = fs.openSync(path.join(root, 'r.json'), 'w');
    await send('GET', '/a');
    fs.writeSync(fd, '{"after":"the answer"}');
    fs.closeSync(fd);
    fs.writeSync(lockFd, 'me');
    fs.closeSync(lockFd);
  });
  assert.deepEqual(result.events.filter((e) => e.type === 'send' || e.type === 'file').map((e) => (e.type === 'send' ? `send ${e.target}` : `${e.op} ${e.rel} ${e.content}`)),
    ['create app.lock me', 'send /a', 'write r.json {"after":"the answer"}']);
});

test('trace: a file operation that fails prints, with its code', async () => {
  const { text } = await traceOf(({ root }) => {
    fs.writeFileSync(path.join(root, 'app.lock'), 'me', { flag: 'wx' });
    assert.throws(() => fs.writeFileSync(path.join(root, 'app.lock'), 'you', { flag: 'wx' }), { code: 'EEXIST' });
    assert.throws(() => fs.unlinkSync(path.join(root, 'gone.json')), { code: 'ENOENT' });
  });
  assert.match(text, /^file create app\.lock #[0-9a-f]{12}\nfile create FAILED EEXIST app\.lock\nfile remove FAILED ENOENT gone\.json$/m);
});

test('trace: one call that prints two lines is not two calls, and an empty line leaves no trailing space', async () => {
  const one = await traceOf(({ replay }) => { replay.line('log', 'a\nb'); replay.line('log', ''); });
  const two = await traceOf(({ replay }) => { replay.line('log', 'a'); replay.line('log', 'b'); replay.line('log', ''); });
  assert.notEqual(one.text, two.text);
  assert.match(one.text, /^log a\nlog\+ b\nlog\n/m);
  assert.doesNotMatch(one.text, /[ \t]$/m);
});

// ---- what the replay owns, and work it leaves behind ------------------------------------------------------------------------------
test('ownership: real work started before the replay is waited for, so the same kind of work the code starts cannot escape the drain', async () => {
  determinism.real.setImmediate(() => {});
  const seen = [];
  const { replay, send } = setUp({ choose: (outstanding) => { seen.push(idsOf(outstanding)); return outstanding[0]; } });
  await replay.run(async () => {
    const a = send('GET', '/a');
    await new Promise((resolve) => { let n = 6; const step = () => (--n ? determinism.real.setImmediate(step) : resolve()); determinism.real.setImmediate(step); });
    await Promise.all([a, send('GET', '/b')]);
  });
  assert.deepEqual(seen[0], ['a1 GET /a #- o1', 'a1 GET /b #- o1']);
});

test('ownership: a replay refuses to begin while foreign work never ends, and leaves no hook installed', async () => {
  const writeFileSync = fs.writeFileSync;
  const interval = determinism.real.setInterval(() => {}, 5);
  try {
    const { replay } = setUp({ drainLimitMs: 200 });
    await assert.rejects(replay.run(() => 'never runs'), /work the replay does not own is still outstanding after 200 ms.*Timeout/);
  } finally {
    determinism.real.clearInterval(interval);
  }
  assert.equal(fs.writeFileSync, writeFileSync);
  assert.equal(determinism.isActive(), false);
});

test('late work: a virtual timer still set when the run answers fails the replay instead of being dropped', async () => {
  const { replay, send } = setUp();
  await assert.rejects(replay.run(() => { setTimeout(() => send('POST', '/late', '{}'), 60000); return 'answered'; }),
    /unit: the run answered with 1 virtual timer\(s\) still set \(60000ms\)/);
  assert.equal(determinism.isActive(), false);
});

test('late work: code that keeps busy on every turn without waiting on an answer fails the drain by its deadline', async () => {
  let stop = false;
  const { replay } = setUp({ drainLimitMs: 200 });
  try {
    await assert.rejects(replay.run(async () => {
      determinism.real.setTimeout(() => { stop = true; }, 3000).unref();
      while (!stop) { replay.line('log', 'tick'); await new Promise((resolve) => determinism.real.setImmediate(resolve)); }
    }), /unit: the code kept doing something on every turn for 200 ms .*line "tick"/);
  } finally {
    stop = true;
  }
});

test('late work: a real timer the run started and unref()\'d fails the replay instead of firing after it returned', async () => {
  let late = null;
  let fired = false;
  const { replay } = setUp({ drainLimitMs: 200 });
  try {
    await assert.rejects(replay.run(() => { late = determinism.real.setTimeout(() => { fired = true; }, 60000); late.unref(); return 'answered'; }),
      /unit: real asynchronous work the replay does not control is still outstanding after 200 ms: .*started by the run: Timeout x1/);
  } finally {
    determinism.real.clearTimeout(late);
  }
  assert.equal(fired, false);
  assert.equal(determinism.isActive(), false);
  // Real work the run started and that finished within the drain is not late: an unref()'d timer that fires, an immediate.
  const { replay: quick } = setUp();
  const done = await quick.run(async () => {
    await new Promise((resolve) => determinism.real.setTimeout(resolve, 5).unref());
    await new Promise((resolve) => determinism.real.setImmediate(resolve));
    return 'answered';
  });
  assert.equal(done.value, 'answered');
});

test('late work: an environment that never answers fails the replay, naming the request', { timeout: 20000 }, async () => {
  const { replay, send } = setUp({ drainLimitMs: 200 }, () => new Promise(() => {}));
  await assert.rejects(replay.run(() => send('GET', '/a')), /unit: the environment never answered a1 GET \/a #- o1/);
  assert.equal(determinism.isActive(), false);
});

test('isolation: the replay controls refuse a shared test process, a product module loaded first, and replaced controls', () => {
  const det = require.resolve('../helpers/replay-determinism.js');
  const product = path.join(PLUGIN_ROOT, 'engine', 'support', 'map-limit.js');
  const child = require('node:child_process').spawnSync(process.execPath, ['-e', `require(${JSON.stringify(product)}); require(${JSON.stringify(det)})`], { encoding: 'utf8' });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /product modules were loaded before the replay controls.*map-limit\.js/);
  assert.throws(() => determinism.assertIsolated({ cache: {}, execArgv: ['--test-isolation=none'] }), /runs test files without isolation/);
  // The other spelling Node accepts — the mode as a separate argument — on the command line and in NODE_OPTIONS.
  assert.throws(() => determinism.assertIsolated({ cache: {}, execArgv: ['--test-isolation', 'none'], nodeOptions: '' }), /runs test files without isolation/);
  assert.throws(() => determinism.assertIsolated({ cache: {}, execArgv: [], nodeOptions: '--max-old-space-size=4096 --experimental-test-isolation none' }), /runs test files without isolation/);
  assert.doesNotThrow(() => determinism.assertIsolated({ cache: {}, execArgv: ['--test-isolation', 'process'], nodeOptions: '' }));
  const engineModule = path.join(PLUGIN_ROOT, 'engine', 'core', 'any.js');
  assert.throws(() => determinism.assertIsolated({ cache: { [engineModule]: {} }, execArgv: [], nodeOptions: '' }), /product modules were loaded before the replay controls.*engine/);
  assert.doesNotThrow(() => determinism.assertIsolated({ cache: {}, execArgv: [], nodeOptions: '' }));
  const random = Math.random;
  Math.random = () => 0.5;
  try {
    assert.throws(() => determinism.begin().end(), /something replaced the replay controls after they were installed \(Math\.random\)/);
  } finally {
    Math.random = random;
  }
  assert.equal(determinism.isActive(), false);
});

// ---- classifying where a write's answer arrived ------------------------------------------------------------------------------------
test('classifyChange: two write answers swapped around a record are not "reads"', () => {
  const trace = (...lines) => `# t: header\n${lines.join('\n')}\nend value #000000000000\n`;
  const before = trace('s1 PATCH /x #1', 's2 PATCH /y #2', '  <- s1 204', 'file write r.json #3', '  <- s2 204');
  const after = trace('s1 PATCH /x #1', 's2 PATCH /y #2', '  <- s2 204', 'file write r.json #3', '  <- s1 204');
  const verdict = classifyChange(before, after);
  assert.equal(verdict.kind, 'reordered', verdict.lines.join('\n'));
  // Two writes with the same text and the same reply are two items: which one's answer arrives before the record is part of the history.
  const twin = (first, second) => trace('s1 PATCH /x #1', 's2 PATCH /x #1', `  <- s${first} 204`, 'file write r.json #3', `  <- s${second} 204`);
  const twins = classifyChange(twin(1, 2), twin(2, 1));
  assert.equal(twins.kind, 'reordered', twins.lines.join('\n'));
  // ...and a read added between them does not renumber them.
  const withRead = trace('s1 PATCH /x #1', 's2 GET /a #-', '  <- s2 200', 's3 PATCH /x #1', '  <- s1 204', 'file write r.json #3', '  <- s3 204');
  assert.equal(classifyChange(twin(1, 2), withRead).kind, 'reads');
});

// ---- the recordings and their labels ------------------------------------------------------------------------------------------------
test('recordings: no trailing whitespace; every test file the replay helpers name exists; the eager set is labelled a diagnostic', { skip: recordingsSkip('schedule-replay') }, () => {
  // A line ends in whitespace when a space or tab precedes its end; CRLF and LF both end a line, so a checkout made with either line
  // ending reads the same (git may write the recordings with CRLF on Windows and LF elsewhere).
  const trailing = (text) => text.split(/\r?\n/).findIndex((l) => /[ \t\r]$/.test(l));
  assert.equal(trailing('a\r\nb\n'), -1);
  assert.equal(trailing('a \r\nb\n'), 0);
  assert.equal(trailing('a\nb\t\r\n'), 1);
  const dir = recordingsDir('schedule-replay');
  for (const file of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const lf = text.replace(/\r\n/g, '\n');
    for (const [ending, form] of [['as checked out', text], ['LF', lf], ['CRLF', lf.replace(/\n/g, '\r\n')]]) {
      const bad = trailing(form);
      assert.equal(bad, -1, `${file}:${bad + 1} ends in whitespace (${ending})`);
    }
  }
  const sources = [
    'engine-core/schedule-replay-theme.test.js', 'build/schedule-replay-witnesses.test.js', 'engine-core/schedule-replay-planted.test.js',
    'record-schedule-replays.js', 'support/schedule-replay.test.js', 'engine-core/schedule-replay-in-order.test.js', 'engine-core/schedule-replay-seeded.test.js',
    ...fs.readdirSync(path.join(SORTED_TESTS_DIR, 'helpers')).filter((f) => /^(replay-|schedule-replay|lifecycle-trail-format)/.test(f)).map((f) => `helpers/${f}`),
  ];
  for (const source of sources) {
    const text = fs.readFileSync(path.join(SORTED_TESTS_DIR, source), 'utf8');
    for (const [name] of text.matchAll(/(?<![\w*.-])[\w-]+\.test\.js/g)) assert.ok(fs.readdirSync(SORTED_TESTS_DIR, { recursive: true }).some((one) => path.basename(one) === name), `${source} names ${name}, which does not exist`);
  }
  const { SETS } = require('../helpers/replay-lifecycle.js');
  for (const [name, set] of Object.entries(SETS)) assert.equal(set.kind, set.seed === null ? 'eager-diagnostic' : 'held', name);
});
