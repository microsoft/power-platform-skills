'use strict'; // @test area=engine-core layer=entry kind=behaviour
// How the data fix's batch journal reaches the disk and the SDK (engine/data/fix-batch-log.js, scripts/host/private-file-parts.js), over
// the REAL vendored SDK and the plugin's HTTP client against the fake of helpers/data-fix-org.js:
//   - each record is on the disk before the run goes on - an append the port answers with a promise is awaited, before the caller's own
//     callback runs and before the SDK may send the batch - and a failed append, sync or async, stops the run as it always did;
//   - the options a caller gives the SDK are read by the SDK as they would be without the journal: the same refusals, the same reads;
//   - each append writes only to the file the first one made, private and with one name;
//   - a send reads the clock once, as it did before the batch journal;
//   - what a stopped run is settled to keeps what the journal proves, and names what it cannot know (a row's absence the SDK had not
//     confirmed, how long a throttle wait was) as unknown, never as none.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
const { createDataFixRunner } = require('../../../../../../plugins/model-apps/engine/data/fix-runner.js');
const { filesPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/files.js');
const { clockPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/clock.js');
const { operationsPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/operations.js');
const { setup, nonGets, filterFix, idsIn, journalLines, shape, runnerWith, realAppend, interrupted } = require('../helpers/data-fix-journal-setup.js');

const { appendPrivateFile, readLinesFile } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'private-file-parts.js'));
const later = (ms = 5) => new Promise((resolve) => { setTimeout(resolve, ms); });
// What a record is, from its text: the header, or `<event> <index>`.
const recordOf = (text) => {
  const r = JSON.parse(text);
  return r.kind ? 'header' : `${r.event} ${r.index}`;
};
async function planned2(rows = 2) {
  const s = setup({ rows });
  const plan = await runner.planDataFix({ ...s.base, request: filterFix });
  return { ...s, plan, approve: { planId: plan.planId, approve: plan.planDigest } };
}

// --- an append the port answers later ---------------------------------------------------------------------------------------------------------

test('an append answered with a promise is awaited: each record is on the disk before the caller\'s callback, and an intent before its batch is sent', async () => {
  const s = await planned2();
  const order = [];
  // The header's append is answered last of all: a record is on the disk in the order it was asked for only if each append is awaited.
  const slow = runnerWith({ appendPrivate: async (file, text) => { await later(recordOf(text) === 'header' ? 25 : 5); realAppend(file, text); order.push(`on disk ${recordOf(text)}`); } });
  s.org.onBatch = async ({ body }) => { order.push(`sent ${idsIn(body).length}`); return null; };
  const options = { batchSize: 1, beforeBatch: ({ index }) => { order.push(`caller before ${index}`); }, afterBatch: ({ index }) => { order.push(`caller after ${index}`); } };
  const applied = await slow.applyApprovedPlan({ ...s.base, ...s.approve, options });
  assert.equal(applied.operation.status, 'repaired');
  assert.deepEqual(order, [
    'on disk header', 'on disk intent 0', 'caller before 0', 'sent 1', 'on disk outcome 0', 'caller after 0',
    'on disk intent 1', 'caller before 1', 'sent 1', 'on disk outcome 1', 'caller after 1',
  ]);
});

test('the port is handed the batch journal\'s file and one whole line, and nothing more, at each append: the header, then each batch\'s intent and outcome', async () => {
  const s = await planned2();
  const calls = [];
  const sizes = [];
  const watched = runnerWith({ appendPrivate: (...args) => { calls.push(args); return realAppend(...args); } });
  const options = { batchSize: 1, beforeBatch: ({ bytes }) => { sizes.push(bytes); } };
  await watched.applyApprovedPlan({ ...s.base, ...s.approve, options });
  const read = (name) => JSON.parse(fs.readFileSync(path.join(s.plan.folder, name), 'utf8'));
  const ids = read('plan.json').plan.rows.map((r) => r.id);
  const { outcomes } = read('result-002-apply.json');
  // A digest is checked by its form here; the reader checks its value whenever a stopped send is settled (data-fix-batch-journal-strict.test.js).
  const digests = calls.map(([, text]) => JSON.parse(text).digest).filter(Boolean);
  assert.ok(digests.length === 2 && digests.every((d) => /^[0-9a-f]{64}$/.test(d)), JSON.stringify(digests));
  const file = path.join(s.plan.folder, 'batches-001-apply.jsonl');
  const line = (record) => [file, `${JSON.stringify(record)}\n`];
  assert.deepEqual(calls, [
    line({ kind: 'dataFixBatchLog', version: 1, seq: 1, phase: 'apply', planId: s.plan.planId, rows: 2, source: { file: 'plan.json', member: 'plan' }, at: read('journal-001-apply-send.json').at }),
    ...ids.flatMap((id, index) => [
      line({ event: 'intent', index, ids: [id], bytes: sizes[index], digest: digests[index] }),
      line({ event: 'outcome', index, outcome: 'done', ids: [id], rows: [outcomes[index]] }),
    ]),
  ]);
});

test('through the engine\'s data.fix operation, an append its host answers with a promise is awaited before the batch is sent, and a stopped send is settled by reading its journal', async () => {
  const s = setup({ rows: 2 });
  const order = [];
  const ops = operationsPort();
  const journal = { ...ops, appendPrivate: async (file, text) => { await later(); ops.appendPrivate(file, text); order.push(`on disk ${recordOf(text)}`); }, now: clockPort().now };
  const request = { current: filterFix };
  const engine = createEngine({ environment: { withSession: (work) => work(s.base), planRequest: () => request.current }, files: filesPort(), journal }, { profile: 'local', capabilities: ['environment', 'files', 'journal'], diagnostics: 'full', services: {} });
  const plan = await engine.run({ op: 'data.fix', input: { verb: 'plan', appDir: s.appDir } });
  assert.equal(plan.ok, true);
  request.current = undefined;
  s.org.onBatch = async () => { order.push('sent'); return null; };
  const applied = await engine.run({ op: 'data.fix', input: { verb: 'apply', appDir: s.appDir, planId: plan.result.planId, approve: plan.result.planDigest, options: { batchSize: 1 } } });
  assert.equal(applied.ok, true);
  assert.deepEqual(order, ['on disk header', 'on disk intent 0', 'sent', 'on disk outcome 0', 'on disk intent 1', 'sent', 'on disk outcome 1']);
  // The send as a process stopped before its result would leave it; the engine's resume settles it from the journal (the port's
  // readLines), and sends nothing.
  const folder = path.join(s.appDir, '.data-fix', plan.result.planId);
  for (const name of fs.readdirSync(folder).filter((n) => /^(result-\d+-apply\.json|journal-\d+-apply-result\.json)$/.test(n))) fs.rmSync(path.join(folder, name));
  order.length = 0;
  const resumed = await engine.run({ op: 'data.fix', input: { verb: 'resume', appDir: s.appDir, planId: plan.result.planId, approve: plan.result.planDigest } });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.result.summary.nothingRemaining, true);
  assert.deepEqual(order, []);
});

test('an append that rejects stops the run as one that throws: before the first batch a refusal, before a later one that batch unsent, after an answer a stop with a result', async () => {
  const failing = (pattern) => runnerWith({ appendPrivate: async (file, text) => { await later(); if (pattern.test(text)) throw new Error('the disk is full'); realAppend(file, text); } });
  {
    const s = await planned2();
    await assert.rejects(failing(/"event":"intent","index":0/).applyApprovedPlan({ ...s.base, ...s.approve, options: { batchSize: 1 } }), (err) => err.details && err.details.refusedBeforeWrite === true);
    assert.deepEqual(nonGets(s.org), []);
  }
  for (const pattern of [/"event":"intent","index":1/, /"event":"outcome","index":0/]) {
    // eslint-disable-next-line no-await-in-loop
    const s = await planned2();
    const sent = [];
    s.org.onBatch = async ({ body }) => { sent.push(...idsIn(body)); return null; };
    // eslint-disable-next-line no-await-in-loop
    const applied = await failing(pattern).applyApprovedPlan({ ...s.base, ...s.approve, options: { batchSize: 1 } });
    assert.equal(sent.length, 1, String(pattern));
    assert.equal(applied.summary.complete, false, String(pattern));
    assert.deepEqual([applied.summary.counts.applied, applied.summary.counts.notAttempted], [1, 1], String(pattern));
  }
});

test('a batch the SDK would send out of the plan\'s order is refused before it is sent: its intent would not describe it', async () => {
  const s = await planned2();
  // An SDK that sends the plan's rows in another order than the plan's: the journal's record of each batch is bound to the plan's order.
  const makeSdk = (client) => {
    const sdk = s.base.makeSdk(client);
    return Object.assign(Object.create(sdk), { applyDataFix: (plan, options) => sdk.applyDataFix({ ...plan, rows: [...plan.rows].reverse() }, options) });
  };
  await assert.rejects(runner.applyApprovedPlan({ ...s.base, makeSdk, ...s.approve, options: { batchSize: 1 } }), (err) => err.details && err.details.refusedBeforeWrite === true);
  assert.deepEqual(nonGets(s.org), []);
});

// --- the caller's options -------------------------------------------------------------------------------------------------------------------------

test('options the SDK refuses are refused as the SDK refuses them, before anything is sent: a list, a text, a callback that is not a function, inherited or not enumerable', async () => {
  const cases = {
    'a list': [1],
    'a text': 'batchSize',
    'an inherited callback that is not a function': Object.create({ beforeBatch: 'not a function' }),
    'a callback that is not a function and not enumerable': Object.defineProperty({}, 'afterBatch', { value: 5, enumerable: false }),
  };
  for (const [what, options] of Object.entries(cases)) {
    // eslint-disable-next-line no-await-in-loop
    const s = await planned2(1);
    const record = JSON.parse(fs.readFileSync(path.join(s.plan.folder, 'plan.json'), 'utf8'));
    // eslint-disable-next-line no-await-in-loop
    const direct = await s.base.makeSdk(s.base.httpClient).applyDataFix(record.plan, options).then(() => null, (err) => err);
    assert.ok(direct, `${what}: the SDK itself refuses it`);
    // The runner throws the SDK's own refusal, as it did before the batch journal.
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(runner.applyApprovedPlan({ ...s.base, ...s.approve, options }), (err) => err.name === direct.name && err.message === direct.message, what);
    assert.deepEqual(nonGets(s.org), [], what);
  }
});

test('the caller\'s options are read as the SDK reads them, in its order and no more: a getter it never reads is not called; frozen options and a Proxy work', async () => {
  const watched = (reads) => new Proxy({ batchSize: 1 }, {
    get: (target, key, receiver) => { reads.push(`get ${String(key)}`); return Reflect.get(target, key, receiver); },
    has: (target, key) => { reads.push(`has ${String(key)}`); return Reflect.has(target, key); },
  });
  // What the SDK reads of the options when it is handed them alone, and what it reads of them through the runner.
  const direct = [];
  {
    const s = await planned2();
    const record = JSON.parse(fs.readFileSync(path.join(s.plan.folder, 'plan.json'), 'utf8'));
    await s.base.makeSdk(s.base.httpClient).applyDataFix(record.plan, watched(direct));
  }
  const through = [];
  {
    const s = await planned2();
    const applied = await runner.applyApprovedPlan({ ...s.base, ...s.approve, options: watched(through) });
    assert.equal(applied.operation.status, 'repaired');
    assert.deepEqual(shape(journalLines(s.plan.folder).slice(1)), ['intent 0', 'outcome 0', 'intent 1', 'outcome 1']);
  }
  assert.ok(direct.length > 0);
  assert.deepEqual(through, direct);
  let reads = 0;
  for (const options of [{ batchSize: 1, get colour() { reads += 1; return 'red'; } }, Object.freeze({ batchSize: 1 })]) {
    // eslint-disable-next-line no-await-in-loop
    const s = await planned2();
    // eslint-disable-next-line no-await-in-loop
    const applied = await runner.applyApprovedPlan({ ...s.base, ...s.approve, options });
    assert.equal(applied.operation.status, 'repaired');
    assert.equal(journalLines(s.plan.folder).filter((r) => r.event === 'intent').length, 2, 'the journal rides on the options as given');
  }
  assert.equal(reads, 0, 'a getter the SDK never reads is not called');
});

// --- the clock ----------------------------------------------------------------------------------------------------------------------------------------

test('a send reads the clock once: its result entry carries the next reading after its send entry, as before the batch journal', async () => {
  const s = await planned2();
  let now = Date.UTC(2024, 0, 1);
  const ticking = createDataFixRunner({ files: filesPort(), clock: { now: () => (now += 1000) }, operations: operationsPort() });
  await ticking.applyApprovedPlan({ ...s.base, ...s.approve, options: { batchSize: 1 } });
  const at = (name) => Date.parse(JSON.parse(fs.readFileSync(path.join(s.plan.folder, name), 'utf8')).at);
  assert.equal(at('journal-002-apply-result.json') - at('journal-001-apply-send.json'), 1000);
  assert.equal(journalLines(s.plan.folder)[0].at, JSON.parse(fs.readFileSync(path.join(s.plan.folder, 'journal-001-apply-send.json'), 'utf8')).at);
});

// --- the private file -------------------------------------------------------------------------------------------------------------------------------

test('an append writes only to the file the first one made: a file put in its place, a second name for it, its folder replaced by a link, another identity - each refused, nothing written', () => {
  const made = () => {
    const dir = makeTempDir('data-fix-append-');
    const file = path.join(dir, 'batches-001-apply.jsonl');
    const deps = { made: new Map() };
    appendPrivateFile(file, 'head\n', deps);
    return { dir, file, deps };
  };
  const refused = (file, deps, what) => assert.throws(() => appendPrivateFile(file, 'more\n', deps), /append|another name|not the file|not a plain|permissions|current user/, what);
  {
    const { file, deps } = made();
    fs.renameSync(file, `${file}.old`);
    fs.writeFileSync(file, 'theirs\n');
    refused(file, deps, 'a file put in its place');
    assert.equal(fs.readFileSync(file, 'utf8'), 'theirs\n');
    assert.equal(fs.readFileSync(`${file}.old`, 'utf8'), 'head\n');
  }
  {
    const { file, deps } = made();
    fs.linkSync(file, `${file}.second`);
    refused(file, deps, 'a second name');
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\n');
  }
  {
    // The folder moved away and a link (a junction on Windows) left at its name, to a folder holding a file of the same name.
    const { dir, file, deps } = made();
    const other = makeTempDir('data-fix-append-other-');
    fs.writeFileSync(path.join(other, path.basename(file)), 'theirs\n');
    fs.renameSync(dir, `${dir}-moved`);
    fs.symlinkSync(other, dir, 'junction');
    try {
      refused(file, deps, 'the folder replaced by a link');
      assert.equal(fs.readFileSync(path.join(other, path.basename(file)), 'utf8'), 'theirs\n');
    } finally {
      fs.rmSync(dir, { force: true, recursive: false });
      fs.rmSync(`${dir}-moved`, { force: true, recursive: true });
    }
  }
  {
    const { file, deps } = made();
    const lying = Object.assign(Object.create(fs), {
      fstatSync: (fd, options) => {
        const stat = fs.fstatSync(fd, options);
        return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { ino: typeof stat.ino === 'bigint' ? stat.ino + 1n : stat.ino + 1 });
      },
    });
    refused(file, { ...deps, fs: lying }, 'another identity');
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\n');
  }
  if (process.platform !== 'win32') {
    const { file, deps } = made();
    fs.chmodSync(file, 0o644);
    refused(file, deps, 'permissions opened up');
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\n');
  }
  const { file, deps } = made();
  appendPrivateFile(file, 'more\n', deps);
  assert.equal(fs.readFileSync(file, 'utf8'), 'head\nmore\n', 'the file it made is appended to');
});

// A stat of d as the system gave it, with some fields answered otherwise.
const statWith = (stat, fields) => Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, fields);

test('the first append makes its file only in a folder it has locked down, and writes only once the file it made is checked', () => {
  {
    // A folder that is not the current user's (POSIX, the user's id answered as another): the lock-down refuses it, nothing is made.
    const dir = makeTempDir('data-fix-append-');
    const file = path.join(dir, 'batches-001-apply.jsonl');
    assert.throws(() => appendPrivateFile(file, 'head\n', { made: new Map(), platform: 'linux', getuid: () => 4242 }));
    assert.equal(fs.existsSync(file), false);
  }
  {
    // Once the file is made, what the check of it reads answers otherwise: on POSIX the file has a second name; on Windows the folder it
    // was made in is not the folder that was locked down. Either way it is refused before its first byte.
    const dir = makeTempDir('data-fix-append-');
    const file = path.join(dir, 'batches-001-apply.jsonl');
    let made = false;
    const lying = Object.assign(Object.create(fs), {
      openSync: (...a) => { const fd = fs.openSync(...a); made = made || a[1] === 'wx'; return fd; },
      fstatSync: (fd, options) => (made && !(options && options.bigint) ? statWith(fs.fstatSync(fd, options), { nlink: 2 }) : fs.fstatSync(fd, options)),
      lstatSync: (name, options) => {
        const stat = fs.lstatSync(name, options);
        return made && path.resolve(name) === path.resolve(dir) ? statWith(stat, { ino: typeof stat.ino === 'bigint' ? stat.ino + 1n : stat.ino + 1 }) : stat;
      },
    });
    assert.throws(() => appendPrivateFile(file, 'head\n', { made: new Map(), fs: lying }));
    assert.equal(fs.readFileSync(file, 'utf8'), '', 'made, and not written');
  }
});

test('a later append and a read open no link at the file\'s name, and only a plain file', (t) => {
  const made = () => {
    const dir = makeTempDir('data-fix-append-');
    const file = path.join(dir, 'batches-001-apply.jsonl');
    const deps = { made: new Map() };
    appendPrivateFile(file, 'head\n', deps);
    return { dir, file, deps };
  };
  {
    // A link at the name, to the very file the first append made: POSIX refuses it at the open (O_NOFOLLOW), Windows by a look first.
    // Moved, the file keeps its identity, so only a refusal of the link at the name keeps the append and the read off it.
    const { dir, file, deps } = made();
    const real = path.join(dir, 'moved.jsonl');
    fs.renameSync(file, real);
    try {
      fs.symlinkSync(real, file, 'file');
    } catch (err) {
      if (process.platform === 'win32' && err.code === 'EPERM') { t.skip('this Windows account cannot make a symbolic link'); return; }
      throw err;
    }
    assert.throws(() => appendPrivateFile(file, 'more\n', deps));
    assert.equal(fs.readFileSync(real, 'utf8'), 'head\n', 'nothing is written through the link');
    const lines = [];
    assert.throws(() => readLinesFile(file, (line) => { lines.push(line); }));
    assert.deepEqual(lines, [], 'nothing is read through the link');
  }
  {
    // What is opened is not a plain file (the system's answer, made otherwise here: no plain name opens as anything else).
    const { file, deps } = made();
    const lying = Object.assign(Object.create(fs), { fstatSync: (fd, options) => statWith(fs.fstatSync(fd, options), { isFile: () => false }) });
    assert.throws(() => appendPrivateFile(file, 'more\n', { ...deps, fs: lying }), /not a plain file/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\n');
    const lines = [];
    assert.throws(() => readLinesFile(file, (line) => { lines.push(line); }, { fs: lying }), /not a plain file/);
    assert.deepEqual(lines, []);
  }
});

test('where the system has O_NOFOLLOW, a later append and a read ask for it, and an append checks the file is still 0600 and the user\'s', () => {
  // The system's answers for a POSIX file, on any host: a flag the open is asked for is seen, and taken off before the real open.
  const NOFOLLOW = 0x20000;
  const posix = (fields, opened) => Object.assign(Object.create(fs, { constants: { value: { ...fs.constants, O_NOFOLLOW: NOFOLLOW } } }), {
    openSync: (name, flags, mode) => { if (typeof flags === 'number') { opened.push(flags); return fs.openSync(name, flags & ~NOFOLLOW, mode); } return fs.openSync(name, flags, mode); },
    fstatSync: (fd, options) => statWith(fs.fstatSync(fd, options), options && options.bigint ? fields : {}),
  });
  const own = { mode: 0o100600n, uid: 1000n };
  const made = () => {
    const dir = makeTempDir('data-fix-append-');
    const file = path.join(dir, 'batches-001-apply.jsonl');
    const deps = { made: new Map() };
    appendPrivateFile(file, 'head\n', deps);
    return { file, deps: { ...deps, getuid: () => 1000 } };
  };
  {
    const { file, deps } = made();
    const opened = [];
    appendPrivateFile(file, 'more\n', { ...deps, fs: posix(own, opened) });
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\nmore\n');
    readLinesFile(file, () => {}, { fs: posix(own, opened) });
    assert.deepEqual(opened.map((flags) => (flags & NOFOLLOW) === NOFOLLOW), [true, true], 'both opens ask for O_NOFOLLOW');
  }
  for (const [what, fields] of [['permissions opened up', { ...own, mode: 0o100644n }], ['another user\'s', { ...own, uid: 4242n }]]) {
    const { file, deps } = made();
    assert.throws(() => appendPrivateFile(file, 'more\n', { ...deps, fs: posix(fields, []) }), /permissions|current user/, what);
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\n', what);
  }
});

// --- what a settled run keeps, and what it cannot know ---------------------------------------------------------------------------------------------

// A service-protection answer to one write of a `$batch`: the SDK waits, then sends that row again first.
const THROTTLED = { statusCode: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '0' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } }) };

test('a stopped run is settled to what its journal proves: a row the SDK had not yet confirmed gone keeps that label, and a throttle wait taken is counted, its length unknown', async () => {
  {
    const s = await interrupted(2, { before: (x) => x.org.tickets.delete(x.ids[0]) });
    const resumed = await runner.resumeRemaining({ ...s.base, ...s.approve });
    assert.equal(resumed.nothingRemaining, true);
    const settled = JSON.parse(fs.readFileSync(path.join(s.folder, 'result-002-apply.json'), 'utf8'));
    const row = settled.outcomes.find((o) => o.id.toLowerCase() === s.ids[0].toLowerCase());
    assert.equal(row.status, 'failed');
    assert.equal(row.diagnostic, 'absenceNotConfirmed', 'not a final failure: the SDK\'s read that would have found it gone was never made');
  }
  {
    // The SDK's own result, written whole before the stop, says gone: its end-of-run read was made, and it is taken as written.
    const s = await interrupted(2, { keepResult: true, before: (x) => x.org.tickets.delete(x.ids[0]) });
    await runner.resumeRemaining({ ...s.base, ...s.approve });
    const result = JSON.parse(fs.readFileSync(path.join(s.folder, 'result-002-apply.json'), 'utf8'));
    assert.equal(result.outcomes.find((o) => o.id.toLowerCase() === s.ids[0].toLowerCase()).status, 'gone');
  }
  {
    const s = await interrupted(2, { before: (x) => { let n = 0; x.org.onPatch = () => ((n += 1) === 1 ? THROTTLED : null); } });
    assert.deepEqual(shape(journalLines(s.folder).slice(1)), ['intent 0', 'outcome 0', 'intent 1', 'outcome 1', 'intent 2', 'outcome 2']);
    await runner.resumeRemaining({ ...s.base, ...s.approve });
    const settled = JSON.parse(fs.readFileSync(path.join(s.folder, 'result-002-apply.json'), 'utf8'));
    assert.deepEqual(settled.throttle, { waits: 1, waitedMs: null });
    assert.deepEqual(settled.unavailable, ['throttle.waitedMs']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.folder, 'journal-002-apply-result.json'), 'utf8')).summary.unavailable, ['throttle.waitedMs'], 'the summary names it too');
    assert.deepEqual(settled.counts.applied, 2);
    assert.equal(settled.revert.rows.length, 2, 'the inverse of each acknowledged row is kept');
  }
});
