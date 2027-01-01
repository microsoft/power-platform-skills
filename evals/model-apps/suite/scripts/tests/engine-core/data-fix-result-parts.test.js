'use strict'; // @test area=engine-core layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A data fix's result is written in parts (engine/data/fix-outcomes.js textInParts, host/private-file-parts.js createPrivateFileInParts).
//
// A result names every row of the plan — its outcome, what is left to send and how to put it back — so for 50,000 rows it is tens of megabytes. It used to be made into one text and written under its own
// name in one go: the text was held whole beside the result, and a run stopped in the middle of the write left a file that had the result's name and part of its content. Now the text is handed over a
// piece at a time, the pieces go to `<name>.partial`, and the file gets its name — in one step — only once every piece is in it and on the disk. The file's content, byte for byte, is what it was.
//
// The kill tests stop a real process in the middle of the write, by a kill and by an exhausted heap, and the real command line in the middle of an apply.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { pinDeadLeases } = require('../helpers/pid-gone.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { ORIGIN, createDataFixOrg } = require('../helpers/data-fix-org.js');
const { memoryPorts, standInSdk, APP, USER, ORG, PLAN } = require('../../../engine/tests/helpers/data-fix-port-vectors.js');

const PRIVATE_FOLDER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'private-file-parts.js');
const engine = require(path.join(PLUGIN_ROOT, 'engine', 'data', 'fix-runner.js'));
const { textInParts } = require(path.join(PLUGIN_ROOT, 'engine', 'data', 'fix-outcomes.js'));
const privateFolder = require(PRIVATE_FOLDER);

const textOf = (value) => `${JSON.stringify(value, null, 2)}\n`;
const PART_CHARS = 64 * 1024;
const bytesOf = (parts) => Buffer.concat([...parts].map((part) => Buffer.from(part, 'utf8')));

// --- the text, a piece at a time ------------------------------------------------------------------------------------------------------------------------------

test('a text cut into parts is the text: the parts join to it, encode to its bytes, none is longer than the bound, and none ends in half a character', () => {
  const pair = '\ud83d\ude00';
  const texts = {
    'nothing': '',
    'one character': 'x',
    'exactly one part': 'a'.repeat(PART_CHARS),
    'one over': 'a'.repeat(PART_CHARS + 1),
    // A pair whose halves fall on either side of each cut, at every offset of the pair against the cut.
    'a pair across the first cut': `${'a'.repeat(PART_CHARS - 1)}${pair}${'b'.repeat(10)}`,
    'pairs all the way, an odd start': `x${pair.repeat(PART_CHARS)}`,
    'pairs all the way, an even start': pair.repeat(PART_CHARS),
    'half a pair on its own at a cut': `${'a'.repeat(PART_CHARS - 1)}\ud83d${'b'.repeat(PART_CHARS)}\ude00`,
    'accents and line ends': 'é\r\n'.repeat(50000),
  };
  for (const [what, text] of Object.entries(texts)) {
    const parts = [...textInParts(text)];
    assert.equal(parts.join(''), text, what);
    assert.ok(bytesOf(parts).equals(Buffer.from(text, 'utf8')), `${what}: the bytes`);
    assert.ok(parts.every((part) => part.length > 0 && part.length <= PART_CHARS), `${what}: every part within the bound`);
    assert.ok(parts.length <= Math.ceil(text.length / (PART_CHARS - 1)) + 1, `${what}: no more parts than a cut one character early each time needs`);
  }
});

// --- the runner hands the result over in pieces ----------------------------------------------------------------------------------------------------------------

test('an apply renders its result ONCE, as JSON.stringify does, and hands that text to the private file in parts; every other file is one text', async () => {
  const log = [];
  const { ports, texts } = memoryPorts(log, { leaseHeld: false, buildHeld: false });
  const handed = [];
  const createPrivate = ports.operations.createPrivate;
  ports.operations.createPrivate = (dir, name, text) => {
    const whole = typeof text === 'string';
    const pieces = whole ? [text] : [...text];
    handed.push({ name, whole, text: pieces.join('') });
    return createPrivate(dir, name, whole ? text : pieces);
  };
  const httpClient = { get: async () => ({ status: 200, body: { UserId: USER, OrganizationId: ORG } }) };
  // A result whose members answer for themselves: one that is told its key (JSON.stringify hands a member its key, an index for a list's), and one that counts how often it is read.
  let reads = 0;
  const base = await standInSdk(log).applyDataFix({ planId: PLAN, rows: [], table: {}, columns: [] });
  const answer = { ...base, outcomes: [{ toJSON: (key) => ({ id: 'bbbbbbbb-0000-4000-8000-000000000001', status: 'applied', key }) }], get rendered() { reads += 1; return reads; } };
  const expected = textOf({ ...base, outcomes: [{ id: 'bbbbbbbb-0000-4000-8000-000000000001', status: 'applied', key: '0' }], rendered: 1 });
  const runner = engine.createDataFixRunner(ports);
  const session = { origin: ORIGIN, httpClient, makeSdk: () => ({ ...standInSdk(log), applyDataFix: async () => answer }), appDir: APP };
  const planned = await runner.planDataFix({ ...session, request: { table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 } });
  const applied = await runner.applyApprovedPlan({ ...session, planId: PLAN, approve: planned.planDigest });
  assert.deepEqual(handed.map((h) => [h.name, h.whole]), [
    ['plan.json', true], ['review.txt', true], ['approval.json', true], ['journal-001-apply-send.json', true], ['result-002-apply.json', false], ['journal-002-apply-result.json', true],
  ]);
  assert.equal(handed[4].text, expected, 'the text JSON.stringify makes: a member is told its key');
  assert.equal(reads, 1, 'and the result was read once for it');
  assert.equal(applied.resultFile.endsWith('result-002-apply.json'), true);
  assert.equal(typeof texts.get(applied.resultFile), 'string');
});

test('a result that has no JSON text is thrown as JSON.stringify throws it, with the send recorded and nothing of the result handed over', async () => {
  const log = [];
  const { ports } = memoryPorts(log, { leaseHeld: false, buildHeld: false });
  const handed = [];
  const createPrivate = ports.operations.createPrivate;
  ports.operations.createPrivate = (dir, name, text) => { handed.push(name); return createPrivate(dir, name, text); };
  const httpClient = { get: async () => ({ status: 200, body: { UserId: USER, OrganizationId: ORG } }) };
  const session = { origin: ORIGIN, httpClient, makeSdk: () => ({ ...standInSdk(log), applyDataFix: async () => ({ complete: true, counts: { applied: 1n }, outcomes: [] }) }), appDir: APP };
  const runner = engine.createDataFixRunner(ports);
  const planned = await runner.planDataFix({ ...session, request: { table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 } });
  handed.length = 0;
  await assert.rejects(runner.applyApprovedPlan({ ...session, planId: PLAN, approve: planned.planDigest }), (thrown) => thrown instanceof TypeError && /BigInt/.test(thrown.message));
  assert.deepEqual(handed, ['approval.json', 'journal-001-apply-send.json']);
});

// --- the file gets its name once it is whole ---------------------------------------------------------------------------------------------------------------------

const UNFINISHED = /^result-002-apply\.json\.[0-9a-f]{12}\.partial$/;
const unfinishedIn = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith('.partial'));

test('a file written in parts holds exactly the parts, in order — a character whose halves come in two parts too — and nothing else is left beside it', () => {
  const dir = makeTempDir('result-parts-');
  const parts = ['{\n', '  "a": "\u00e9\ud83d', '\ude00",\n', '', '  "b": "\ud83d', '', '\ude00",\n', '  "lone": "\ud83d', 'x\ude00"\n', '}\n'];
  const file = privateFolder.createPrivateFileInParts(dir, 'result-002-apply.json', parts);
  assert.equal(file, path.join(dir, 'result-002-apply.json'));
  assert.ok(fs.readFileSync(file).equals(Buffer.from(parts.join(''), 'utf8')), 'the bytes of the joined text');
  assert.deepEqual(fs.readdirSync(dir), ['result-002-apply.json']);
  // A second file of that name is refused, as a file written in one go is, and the first is untouched.
  assert.throws(() => privateFolder.createPrivateFileInParts(dir, 'result-002-apply.json', ['other']), (error) => error.code === 'EEXIST');
  assert.ok(fs.readFileSync(file).equals(Buffer.from(parts.join(''), 'utf8')));
  assert.deepEqual(fs.readdirSync(dir), ['result-002-apply.json']);
  // A text that ends in half a character is written as one write of the whole text writes it.
  const half = privateFolder.createPrivateFileInParts(dir, 'half.json', ['a\ud83d']);
  assert.ok(fs.readFileSync(half).equals(Buffer.from('a\ud83d', 'utf8')));
  for (const name of ['', '..', 'a/b.json', 'a\\b.json']) assert.throws(() => privateFolder.createPrivateFileInParts(dir, name, ['x']), (error) => error.code === 'PRIVATE_FOLDER', JSON.stringify(name));
});

test('parts that fail part-way leave no file of that name and no unfinished one: the error is the parts\' own', () => {
  const dir = makeTempDir('result-parts-');
  const failure = new RangeError('the third part');
  function* failing() {
    yield 'one';
    yield 'two';
    throw failure;
  }
  assert.throws(() => privateFolder.createPrivateFileInParts(dir, 'result-002-apply.json', failing()), (error) => error === failure);
  assert.deepEqual(fs.readdirSync(dir), []);
});

// The calls about the result file, through a stand-in for `fs` that passes every call on; `on` may act before a call or answer for it.
function watchedFs(dir, calls, on = {}) {
  const watched = { ...fs };
  for (const name of ['openSync', 'writeSync', 'writeFileSync', 'fsyncSync', 'closeSync', 'linkSync', 'renameSync', 'rmSync', 'unlinkSync']) {
    watched[name] = (...args) => {
      const about = typeof args[0] === 'string' && args[0].startsWith(dir) ? ` ${path.basename(args[0]).replace(/\.[0-9a-f]{12}\.partial$/, '.<id>.partial')}` : '';
      if (typeof args[0] !== 'string' || about) calls.push(`${name}${about}`);
      return on[name] ? on[name](args, () => fs[name](...args)) : fs[name](...args);
    };
  }
  return watched;
}

test('the name appears once, by a step that cannot replace a file: the parts go to an unfinished file with a name of its own, which is linked to the result\'s name once it is whole and on the disk, and then removed', () => {
  const dir = makeTempDir('result-parts-');
  const seen = [];
  const calls = [];
  function* parts() {
    for (const part of ['one\n', 'two\n', 'three\n']) {
      seen.push(fs.readdirSync(dir).filter((name) => name.startsWith('result-')));
      yield part;
    }
  }
  // The platform's own access rules are set and read back by the real tools; only the calls about the result file are looked at.
  privateFolder.createPrivateFileInParts(dir, 'result-002-apply.json', parts(), { fs: watchedFs(dir, calls) });
  assert.equal(seen.length, 3);
  for (const names of seen) assert.ok(names.length === 1 && UNFINISHED.test(names[0]), names.join());
  const about = calls.slice(calls.indexOf('openSync result-002-apply.json.<id>.partial')).filter((call) => call !== 'closeSync' && !call.startsWith('openSync access-list') && !call.startsWith('rmSync access-list'));
  assert.deepEqual(about, ['openSync result-002-apply.json.<id>.partial', 'writeSync', 'writeSync', 'writeSync', 'fsyncSync', 'linkSync result-002-apply.json.<id>.partial', 'rmSync result-002-apply.json.<id>.partial']);
  assert.equal(fs.readFileSync(path.join(dir, 'result-002-apply.json'), 'utf8'), 'one\ntwo\nthree\n');
  assert.deepEqual(fs.readdirSync(dir), ['result-002-apply.json']);
});

test('a file of the result\'s name that appears while the parts are written is refused, not replaced: it is untouched and the unfinished file is removed', () => {
  const dir = makeTempDir('result-parts-');
  const target = path.join(dir, 'result-002-apply.json');
  // Another writer makes the file between this writer's look and its publication: at the last moment, just before the link.
  const fsx = watchedFs(dir, [], { linkSync: (args, pass) => { fs.writeFileSync(target, 'another writer\'s'); return pass(); } });
  assert.throws(() => privateFolder.createPrivateFileInParts(dir, 'result-002-apply.json', ['mine'], { fs: fsx }), (error) => error.code === 'EEXIST');
  assert.equal(fs.readFileSync(target, 'utf8'), 'another writer\'s');
  assert.deepEqual(fs.readdirSync(dir), ['result-002-apply.json']);
});

test('an unfinished file left by a run that was stopped does not block the next attempt, and a failed publication leaves none of its own', () => {
  const dir = makeTempDir('result-parts-');
  fs.writeFileSync(path.join(dir, 'result-002-apply.json.0123456789ab.partial'), 'half of an earlier attem');
  fs.writeFileSync(path.join(dir, 'result-002-apply.json.partial'), 'and one from before the names were per attempt');
  const before = unfinishedIn(dir).sort();
  const file = privateFolder.createPrivateFileInParts(dir, 'result-002-apply.json', ['whole\n']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'whole\n');
  assert.deepEqual(unfinishedIn(dir).sort(), before, 'the earlier ones are left as they were: nothing reads them');
  // A publication the file system refuses for a reason of its own: the error is its own, and this attempt's unfinished file is gone.
  const refusal = Object.assign(new Error('EIO: i/o error, link'), { code: 'EIO' });
  assert.throws(() => privateFolder.createPrivateFileInParts(dir, 'result-003-resume.json', ['x'], { fs: watchedFs(dir, [], { linkSync: () => { throw refusal; } }) }), (error) => error === refusal);
  assert.deepEqual(unfinishedIn(dir).sort(), before);
  assert.equal(fs.existsSync(path.join(dir, 'result-003-resume.json')), false);
});

test('where the file system cannot give a file a second name, the result is made as it always was — created exclusively under its name and written in one go — and a file that is already there is still refused', () => {
  for (const code of ['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK']) {
    const dir = makeTempDir('result-parts-');
    const calls = [];
    const noLinks = { linkSync: () => { throw Object.assign(new Error(`${code}: link`), { code }); } };
    const file = privateFolder.createPrivateFileInParts(dir, 'result-002-apply.json', ['one\n', 'two\n'], { fs: watchedFs(dir, calls, noLinks) });
    assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\n', code);
    assert.deepEqual(fs.readdirSync(dir), ['result-002-apply.json'], `${code}: the unfinished file is removed`);
    const after = calls.slice(calls.findIndex((call) => call.startsWith('linkSync')) + 1).filter((call) => call !== 'closeSync' && !call.includes('access-list'));
    assert.deepEqual(after, ['openSync result-002-apply.json', 'writeFileSync', 'rmSync result-002-apply.json.<id>.partial'], `${code}: one exclusive create, one write`);
    assert.throws(() => privateFolder.createPrivateFileInParts(dir, 'result-002-apply.json', ['other'], { fs: watchedFs(dir, [], noLinks) }), (error) => error.code === 'EEXIST', code);
    assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\n', code);
  }
});

// --- kill tests ---------------------------------------------------------------------------------------------------------------------------------------------------

// A child that writes a result of many parts and is stopped after some of them: by a kill, or by filling its heap until Node aborts it.
const WRITER = `
const [, privateFolder, dir, how] = process.argv;
function* parts() {
  for (let i = 0; i < 200; i += 1) {
    yield JSON.stringify({ row: i, note: 'x'.repeat(4000) }) + '\\n';
    if (i === 50 && how === 'kill') process.kill(process.pid, 'SIGKILL');
    if (i === 50 && how === 'memory') { const hold = []; for (;;) hold.push(new Array(100000).fill('x' + hold.length)); }
  }
}
require(privateFolder).createPrivateFileInParts(dir, 'result-002-apply.json', parts());
`;
for (const how of ['kill', 'memory']) {
  test(`kill test: a result whose writer ${how === 'kill' ? 'is killed' : 'runs out of memory'} part-way is not there under its name — only the unfinished file is`, () => {
    const dir = makeTempDir('result-parts-');
    // A writer that is stopped leaves what its lock-down keeps in the temporary folder (on Windows, the folder its access lists are read in): the child's temporary folder is one of the test's.
    const temp = makeTempDir('result-parts-temp-');
    const child = spawnSync(process.execPath, ['--max-old-space-size=32', '-e', WRITER, PRIVATE_FOLDER, dir, how], { encoding: 'utf8', windowsHide: true, env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp } });
    assert.notEqual(child.status, 0, 'fixture: the writer did not finish');
    if (how === 'memory') assert.match(child.stderr, /heap out of memory/, 'fixture: it ran out of memory');
    const left = fs.readdirSync(dir);
    assert.ok(left.length === 1 && UNFINISHED.test(left[0]), left.join());
    const written = fs.readFileSync(path.join(dir, left[0]), 'utf8');
    assert.ok(written.length > 0 && written.split('\n').length < 200, 'part of the result reached the unfinished file');
  });
}

// The real command line over the fake of helpers/data-fix-org.js, stopped by helpers/stop-at-preload.js.
function dataFixCli(rows) {
  const org = createDataFixOrg({ rows });
  const appDir = makeTempDir('result-parts-app-');
  const stateFile = path.join(makeTempDir('result-parts-org-'), 'org.json');
  // A run that is stopped leaves what it keeps in the temporary folder: each command line gets one of the test's.
  const temp = makeTempDir('result-parts-temp-');
  fs.writeFileSync(stateFile, JSON.stringify(org.snapshot()));
  const run = (verb, args, { stopAt, stopHow } = {}) => {
    const env = { ...process.env, FAKE_DATA_FIX_ORG: stateFile, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', TEMP: temp, TMP: temp, TMPDIR: temp };
    delete env.NODE_TEST_CONTEXT;
    if (stopAt) Object.assign(env, { STOP_AT: stopAt, STOP_HOW: stopHow });
    const preloads = ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-org-preload.js'), ...(stopAt ? ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'stop-at-preload.js')] : [])];
    const r = spawnSync(process.execPath, [...(stopHow === 'memory' ? ['--max-old-space-size=96'] : []), ...preloads, path.join(PLUGIN_ROOT, 'scripts', 'data-fix.js'), verb, '--env', ORIGIN, '--app-dir', appDir, ...args], { env, encoding: 'utf8', windowsHide: true });
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { /* a stopped run prints nothing */ }
    assert.ifError(r.error);
    return { status: r.status, signal: r.signal, pid: r.pid, out, text: r.stdout + r.stderr };
  };
  return { appDir, run };
}
const planArgs = ['--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', JSON.stringify({ contoso_note: 'fixed' }), '--max-rows', '10'];
const stoppedBy = (run, how) => (how === 'kill' ? run.status !== 0 && run.out === null : /heap out of memory/.test(run.text));

// Three places an apply can be stopped around its result: while the parts are written, after the last part is on the disk and before the file has its name, and after it has its name and before the
// journal says so. Before the name is given no file has a result's name; after, the file is the whole result. Either way the journal holds a send with no result, and the next verb settles it - from
// the whole result when it has its name, else from the batch journal, whose every batch has its outcome - and sends nothing again.
for (const [stopAt, where, named] of [['result-part', 'while its result is being written', false], ['result-publish', 'after its result is on the disk and before the file has its name', false], ['result-published', 'after the result file has its name and before the journal records it', true]]) {
  test(`kill test, the command line: an apply killed ${where} leaves ${named ? 'the whole result' : 'no result under its name'}, and the next run settles it without sending again — it is not held up by the dead run's lease`, () => {
    const cli = dataFixCli(3);
    const planned = cli.run('plan', planArgs);
    assert.equal(planned.status, 0, planned.text);
    const approve = ['--plan-id', planned.out.planId, '--approve', planned.out.planDigest];
    const stopped = cli.run('apply', approve, { stopAt, stopHow: 'kill' });
    assert.ok(stoppedBy(stopped, 'kill'), `fixture: the apply was stopped: ${stopped.status} ${stopped.text.slice(-400)}`);
    const folder = path.join(cli.appDir, '.data-fix', planned.out.planId);
    const left = fs.readdirSync(folder).sort();
    const results = left.filter((name) => name.startsWith('result-'));
    assert.equal(results.filter((name) => UNFINISHED.test(name)).length, 1, `the unfinished file: ${results.join()}`);
    assert.deepEqual(results.filter((name) => !UNFINISHED.test(name)), named ? ['result-002-apply.json'] : [], 'a file with a result\'s name only once it was given');
    if (named) assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'result-002-apply.json'), 'utf8')).outcomes.length, 3, 'and then it is the whole result');
    assert.deepEqual(left.filter((name) => name.startsWith('journal-')), ['journal-001-apply-send.json'], 'a send with no result');
    assert.equal(fs.readdirSync(path.join(cli.appDir, '.data-fix')).filter((name) => name.endsWith('.lock')).length, 1, 'fixture: the dead run\'s lease is still there');
    assert.equal(pinDeadLeases(cli.appDir, stopped.pid).files.length, 1, 'the stopped apply owned its lease');
    const resumed = cli.run('resume', approve);
    assert.equal(resumed.status, 0, resumed.text);
    assert.equal(resumed.out.nothingRemaining, true, resumed.text);
    assert.equal(resumed.out.operation.status, 'repaired', resumed.text);
    const again = cli.run('apply', approve);
    assert.equal(again.status, 1, again.text);
    assert.equal(again.out.code, 'DATA_FIX_ALREADY_APPLIED', again.text);
    assert.deepEqual(fs.readdirSync(path.join(cli.appDir, '.data-fix')).filter((name) => name.endsWith('.lock')), [], 'the dead run\'s lease was taken over and let go');
    const settled = JSON.parse(fs.readFileSync(path.join(folder, 'journal-002-apply-result.json'), 'utf8'));
    assert.deepEqual(settled.reconciled, { from: named ? 'result-002-apply.json' : 'batches-001-apply.jsonl' });
    assert.deepEqual(fs.readdirSync(folder).sort(), [...left, 'journal-002-apply-result.json', ...(named ? [] : ['result-002-apply.json'])].sort(), 'only the settled result was added to the plan\'s folder');
  });
}
// (An apply that is KILLED holding its lease is the test above; the lease's own kill tests are in lease-dead-claim.test.js.)
for (const how of ['memory']) {
  test(`kill test, the command line: an apply that ${how === 'kill' ? 'is killed' : 'runs out of memory'} right after it took its lease has sent nothing, and the next apply takes the lease over and repairs the rows`, () => {
    const cli = dataFixCli(3);
    const planned = cli.run('plan', planArgs);
    assert.equal(planned.status, 0, planned.text);
    const approve = ['--plan-id', planned.out.planId, '--approve', planned.out.planDigest];
    const stopped = cli.run('apply', approve, { stopAt: 'lease', stopHow: how });
    assert.ok(stoppedBy(stopped, how), `fixture: the apply was stopped holding its lease: ${stopped.status} ${stopped.text.slice(-400)}`);
    const root = path.join(cli.appDir, '.data-fix');
    assert.equal(fs.readdirSync(root).filter((name) => /^data-fix\.[0-9a-f]{16}\.lock$/.test(name)).length, 1, 'fixture: the lease it held is still there');
    assert.deepEqual(fs.readdirSync(path.join(root, planned.out.planId)).filter((name) => name.startsWith('journal-')), [], 'nothing was sent');
    assert.equal(pinDeadLeases(root, stopped.pid).files.length, 1, 'the stopped apply owned its lease');
    const next = cli.run('apply', approve);
    assert.equal(next.status, 0, next.text);
    assert.equal(next.out.operation.status, 'repaired');
    assert.deepEqual(fs.readdirSync(root).filter((name) => name.includes('.lock')), []);
  });
}
