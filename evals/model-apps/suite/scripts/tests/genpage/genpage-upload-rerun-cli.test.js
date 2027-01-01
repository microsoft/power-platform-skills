'use strict'; // @test area=genpage layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A placed page create (--add-to-sitemap, no --page-id, no --turn-id) KILLED right after its page's change set was committed, then the same
// command run again in a FRESH process: the rerun must not make a second page. Each run is a real process (helpers/page-upload-rerun-child.js)
// through each way in - genpage-upload.js and modelapps.js page.upload - over the fake page tables; the rerun's fake holds what the first run
// committed. The rerun is refused (exit 1) and names the first run's page under its name and id, sends nothing, and leaves the code file's base
// marker and the record as they were; a record it cannot trust stops it the same way, naming the record instead. A first run whose record
// another run made meanwhile, or that can neither be made whole nor removed, stops before its first send. An update keeps no record at all.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { APP_ID, APP_EXISTING_PAGE_ID, fakeWorld } = require('../helpers/fake-genpage-server.js');
const { OTHER_RECORD } = require('../helpers/page-record-fault-preload.js');
const { readMarker, writeMarker, pageHash } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');

const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'page-upload-rerun-child.js');
const RECORD_FAULT = path.join(SORTED_TESTS_DIR, 'helpers', 'page-record-fault-preload.js');
const ENV = 'https://contoso.crm.dynamics.com';
// LF whatever the checkout gave the sample.
const SOURCE = fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', '1-account-grid.tsx'), 'utf8').replace(/\r\n/g, '\n');
const EDITED = `${SOURCE}// edited\n`;
const OTHER_PAGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PLACED = ['--env', ENV, '--app-id', APP_ID, '--code-file', 'page.tsx', '--prompt', 'Show accounts', '--agent-message', 'Here it is', '--name', 'Accounts', '--data-sources', 'account', '--add-to-sitemap', '--app-dir', 'app'];
const SEEDED = [
  { id: APP_EXISTING_PAGE_ID, name: 'Existing', config: { dataSources: ['account'], model: '' }, prompt: 'In the app' },
  { id: OTHER_PAGE, name: 'Contacts', config: { dataSources: ['account'], model: '' }, prompt: 'Another' },
];

function machine() {
  const dir = makeTempDir('page-rerun-cli-');
  const work = path.join(dir, 'work');
  fs.mkdirSync(path.join(work, 'app'), { recursive: true });
  fs.writeFileSync(path.join(work, 'page.tsx'), SOURCE);
  return { dir, work, config: path.join(dir, 'config'), runs: 0, pages: SEEDED };
}
const recordsDir = (m) => path.join(m.config, 'model-apps', 'page-create');
const records = (m) => (fs.existsSync(recordsDir(m)) ? fs.readdirSync(recordsDir(m)) : []);
// The app's saved navigation as each run's world starts it: the first run was killed before it placed its page.
const NAVIGATION = fakeWorld({ app: true }).app.state.xml;
// The writes a run ATTEMPTED, as the child recorded them before each was answered (helpers/page-upload-rerun-child.js), by `METHOD /route`.
const writesOf = (r) => r.attempts.filter((a) => a.method !== 'GET').map((a) => `${a.method} ${new URL(a.url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '')}`);

test('the path probe records both paths of a move, but not its files’ contents or descriptor buffers', () => {
  const cwd = makeTempDir('page-path-probe-');
  const log = path.join(cwd, 'paths.jsonl');
  const preload = path.join(SORTED_TESTS_DIR, 'helpers', 'path-access-preload.js');
  const child = spawnSync(process.execPath, ['--require', preload, '-e', `
    const fs = require('node:fs');
    const data = Buffer.from('page-create/is-not-a-path');
    fs.writeFileSync(Buffer.from('source'), data);
    fs.renameSync(Buffer.from('source'), 'target');
    const fd = fs.openSync('target', 'r');
    try { fs.readSync(fd, data); } finally { fs.closeSync(fd); }
  `], { cwd, env: { ...process.env, PATH_ACCESS_LOG: log }, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const paths = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(paths.some(([call, p]) => call === 'writeFileSync' && p === 'source'));
  assert.deepEqual(paths.filter(([call]) => call === 'renameSync'), [['renameSync', 'source'], ['renameSync', 'target']]);
  assert.deepEqual(paths.filter(([, p]) => p === 'page-create/is-not-a-path'), []);
});

// One run of the command line by `route`, over a world that holds `m.pages` (the seeded pages and what earlier runs committed).
function run(m, route, argv, { killAfterWrite, loseAnswerAtWrite, sigintAtWrite, refuseFirstBatch, readAs, cwd = m.work, execArgv = [], extraEnv = {} } = {}) {
  m.runs += 1;
  const casefile = path.join(m.dir, `run-${m.runs}.case.json`);
  const log = path.join(m.dir, `run-${m.runs}.log.json`);
  fs.writeFileSync(casefile, JSON.stringify({ route, argv, world: { pages: m.pages, app: true }, killAfterWrite, loseAnswerAtWrite, sigintAtWrite, refuseFirstBatch, readAs }));
  const tmp = path.join(m.dir, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: m.config, TMP: tmp, TEMP: tmp, TMPDIR: tmp, ...extraEnv, PAGE_RERUN_JOIN_DISPATCHER: '1' };
  for (const key of Object.keys(env)) if (/^(GENPAGE_ENABLE_|FAKE_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)) delete env[key];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...execArgv, CHILD, casefile, log], { cwd, env, stdio: ['ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdio[3].resume();
    const timer = setTimeout(() => child.kill(), 60000);
    let joinTimer;
    child.on('exit', () => {
      clearTimeout(timer);
      joinTimer = setTimeout(() => {
        reject(new Error('the page CLI telemetry dispatcher did not exit within 20 s of the CLI'));
        child.stdio[3].destroy();
      }, 20000);
    });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(joinTimer);
      const recorded = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null;
      const attempts = fs.existsSync(`${log}.attempts`) ? fs.readFileSync(`${log}.attempts`, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
      let parsed = null;
      try { parsed = JSON.parse(stdout.trim().split('\n').pop()); } catch { /* a killed run prints nothing */ }
      // The script prints its payload; the dispatcher one envelope, whose failure carries the payload as its outcome.
      const result = !parsed || route === 'script' ? parsed : (parsed.ok ? parsed.result : (parsed.error && parsed.error.details && parsed.error.details.outcome) || parsed.error);
      resolve({ code, signal, stdout, stderr, log: recorded, attempts, result });
    });
  });
}

// What the machine held at the moment the first `$batch` was handed to the transport, before it was carried out: exactly one record,
// private, naming the id the change set carries, the name, the request's scope, the SHA-256 of the source sent and every option, typed.
function assertRecordedAtDispatch(m, first, batch, pageId, argv) {
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  const held = first.log.recordsAtFirstBatch;
  assert.equal(Array.isArray(held) && held.length, 1, `one record at the first send: ${JSON.stringify(held)}`);
  const record = JSON.parse(held[0].text);
  assert.equal(held[0].text, `${JSON.stringify(record, null, 2)}\n`, 'written whole');
  const id = pageId.toLowerCase();
  assert.deepEqual(record, {
    version: 1,
    env: ENV,
    appId: APP_ID.toLowerCase(),
    title: 'accounts',
    name: 'Accounts',
    pageId: id,
    sourceSha256: record.sourceSha256,
    sent: { source: record.sourceSha256, name: sha('"Accounts"'), dataSources: sha('["account"]'), model: null, connectorBindings: null, actionBindings: null, runtime: record.sent.runtime },
    options: { publish: !argv.includes('--draft'), dataSources: 'account', model: null, bindingsSha256: null },
  });
  assert.match(record.sourceSha256, /^[0-9a-f]{64}$/);
  assert.equal(record.sent.runtime, null, 'the compiled output is made in the send, after the record, so it is not known');
  assert.ok(String(batch.body).includes('x-ms-file-name: page.compiled'), 'which the change set carries');
  assert.equal(record.sourceSha256, createHash('sha256').update(SOURCE).digest('hex'), 'the source the change set carries');
  assert.ok(String(batch.body).toLowerCase().includes(id), 'the change set is sent under the recorded id');
  assert.equal(held[0].name, `${createHash('sha256').update(JSON.stringify({ env: ENV, appId: APP_ID.toLowerCase(), title: 'accounts' })).digest('hex')}.json`);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(recordsDir(m)).mode & 0o777, 0o700, 'the record folder is the user\'s alone');
    assert.equal(fs.statSync(path.join(recordsDir(m), held[0].name)).mode & 0o777, 0o600, 'the record is the user\'s alone');
  } else {
    const listed = spawnSync('icacls', [recordsDir(m)], { encoding: 'utf8', windowsHide: true }).stdout;
    assert.doesNotMatch(listed, /Everyone|BUILTIN\\Users|Authenticated Users|\(I\)/i, listed);
  }
}

// The first run, killed right after its page's change set was committed; the world it left is the one the rerun meets.
async function killedAfterBatch(m, route, argv) {
  const first = await run(m, route, argv, { killAfterWrite: 1 });
  assert.notEqual(first.code, 0, 'the first run was killed');
  assert.deepEqual(writesOf(first), ['POST /$batch'], 'it sent its page and nothing after');
  // The attempted change set is recorded with the caller's own headers: its boundary-bearing Content-Type.
  const batch = first.attempts.find((a) => a.method !== 'GET');
  assert.match(String(batch.headers && batch.headers['Content-Type']), /^multipart\/mixed;\s*boundary=batch_/, 'the change set\'s raw headers are recorded');
  const made = first.log.pages.filter((p) => !SEEDED.some((s) => s.id === p.id));
  assert.equal(made.length, 1, 'it made one page');
  m.pages = [...SEEDED, ...made];
  m.firstRun = { first, batch, argv };
  return made[0];
}

function assertNothingSent(m, second, what, before) {
  assert.equal(second.code, 1, `${what}: exit 1: ${second.stdout}${second.stderr}`);
  assert.deepEqual(writesOf(second), [], `${what}: no second change set, placement, publish or solution add`);
  assert.deepEqual(second.log.pages.map((p) => p.id).sort(), m.pages.map((p) => p.id).sort(), `${what}: no page made`);
  assert.equal(second.log.app.xml, before.xml, `${what}: the navigation is as it was`);
  assert.equal(second.log.app.publishAttempts, 0, `${what}: nothing published`);
  // The way the refusal gives finishes the page with the base marker (`finishes`: the page's id), which it makes say so; nothing else touches the marker.
  const marker = readMarker(path.join(m.work, 'page.tsx'));
  if (before.finishes) {
    assert.ok(marker, `${what}: missing or unreadable base marker: ${second.stdout}${second.stderr}`);
    assert.deepEqual([marker.pageId, marker.appId, marker.unfinished], [before.finishes, APP_ID.toLowerCase(), 'place'], `${what}: the base marker says the page is unfinished`);
  }
  else assert.deepEqual(marker, before.marker, `${what}: the base marker is as it was`);
  assert.equal(records(m).length, 1, `${what}: the record is kept`);
}

for (const route of ['script', 'dispatch']) {
  const draftFlag = '--draft';
  for (const [what, first, rerun, between] of [
    ['the same command', PLACED, PLACED],
    ['the source edited', PLACED, PLACED, (m) => fs.writeFileSync(path.join(m.work, 'page.tsx'), EDITED)],
    ['an option changed (a draft now)', PLACED, [...PLACED, draftFlag]],
    ['a draft first run', [...PLACED, draftFlag], PLACED],
  ]) {
    test(`${route}: a placed create killed after its page was committed, run again with ${what}, is refused and names that page — no second page`, async () => {
      const m = machine();
      const page = await killedAfterBatch(m, route, first);
      if (between) between(m);
      const marker = readMarker(path.join(m.work, 'page.tsx'));
      const second = await run(m, route, rerun);
      const drafted = first.includes(draftFlag) || rerun.includes(draftFlag);
      assertRecordedAtDispatch(m, m.firstRun.first, m.firstRun.batch, page.id, first);
      assert.ok(second.result, `${what}: no CLI result: ${second.stdout}${second.stderr}`);
      assert.equal(second.result.code, 'page-create-pending', `${what}: ${second.stdout}`);
      assert.equal(second.result.outcome, 'nothing', what);
      assert.equal(second.result.existingPageId, page.id.toLowerCase(), `${what}: the first run's page, by its id`);
      assert.equal(page.name, 'Accounts', 'under the name it was given');
      assert.ok(second.result.error.includes(page.id.toLowerCase()) && second.result.error.includes('"Accounts"'), `${what}: ${second.result.error}`);
      assertNothingSent(m, second, what, { xml: NAVIGATION, marker, finishes: drafted ? null : page.id.toLowerCase() });
      // A placement it suggests is a draft when either run asked for one.
      assert.equal(/--page-id [0-9a-f-]+ --draft\./.test(second.result.error), drafted, `${what}: ${second.result.error}`);
    });
  }

  // Each is one field of the record of another type, missing, or naming another create. Off (that field's type or identity check): the rerun
  // reads the page and answers `page-create-pending` with a placement, or stops on what it read, instead of refusing the record unread.
  const field = (edit) => (file) => fs.writeFileSync(file, JSON.stringify(edit(JSON.parse(fs.readFileSync(file, 'utf8')))));
  const INCOMPLETE = /not a complete record of this create/;
  for (const [what, damage, why = INCOMPLETE] of [
    ['a damaged record', (file) => fs.writeFileSync(file, '{"version":1,'), /holds a record of an earlier run of this create, and/],
    ['a record that names another page', field((r) => ({ ...r, pageId: OTHER_PAGE })), /could not be read|is no longer named/],
    ['a record of another app', field((r) => ({ ...r, appId: OTHER_PAGE }))],
    ['a record whose source hash is a list', field((r) => ({ ...r, sourceSha256: [r.sourceSha256] }))],
    ['a record whose page id is a list', field((r) => ({ ...r, pageId: [r.pageId] }))],
    ['a record whose bindings hash is a list', field((r) => ({ ...r, options: { ...r.options, bindingsSha256: ['a'.repeat(64)] } }))],
    ['a record without its draft choice', field((r) => { const { publish, ...options } = r.options; return { ...r, options }; })],
    ['a record without what it sent', field(({ sent, ...r }) => r)],
    ['a record of what it sent with a field missing', field((r) => { const { model, ...sent } = r.sent; return { ...r, sent }; })],
    ['a record without its options', field((r) => { const { options, ...rest } = r; return rest; })],
    ['a record whose name is another title', field((r) => ({ ...r, name: 'Contacts' }))],
    ['a record of another environment', field((r) => ({ ...r, env: 'https://fabrikam.crm.dynamics.com' }))],
  ]) {
    test(`${route}: a placed create killed after its page was committed, run again over ${what}, stops, names the record and sends nothing`, async () => {
      const m = machine();
      await killedAfterBatch(m, route, PLACED);
      const file = path.join(recordsDir(m), records(m)[0]);
      damage(file);
      const kept = fs.readFileSync(file, 'utf8');
      const marker = readMarker(path.join(m.work, 'page.tsx'));
      const second = await run(m, route, PLACED);
      assertNothingSent(m, second, what, { xml: NAVIGATION, marker });
      assert.equal(second.result.code, 'page-create-unresolved', `${what}: ${second.stdout}`);
      assert.equal(second.result.record, file, `${what}: the record, by its path`);
      assert.match(second.result.error, why, what);
      assert.match(second.result.error, /Check the environment before clearing this record\. To create a different page, give it another name\./, what);
      assert.equal(fs.readFileSync(file, 'utf8'), kept, `${what}: the record is not touched`);
    });
  }

  test(`${route}: a placed create killed after its page was committed, run again while that page reads back as another page under its title, stops, names the record and sends nothing`, async () => {
    const m = machine();
    const page = await killedAfterBatch(m, route, PLACED);
    const id = page.id.toLowerCase();
    const file = path.join(recordsDir(m), records(m)[0]);
    const kept = fs.readFileSync(file, 'utf8');
    const marker = readMarker(path.join(m.work, 'page.tsx'));
    const second = await run(m, route, PLACED, { readAs: { id, as: OTHER_PAGE } });
    assertNothingSent(m, second, 'another page read back', { xml: NAVIGATION, marker });
    const reads = second.attempts.filter((a) => a.method === 'GET' && new URL(a.url).pathname.toLowerCase().endsWith(`/uxagentprojects(${id})`));
    assert.equal(reads.length, 1, 'the recorded id is the one read');
    assert.deepEqual([second.result.code, second.result.outcome, second.result.record, second.result.existingPageId], ['page-create-unresolved', 'nothing', file, undefined]);
    assert.equal(second.result.error, `nothing was written: an earlier run of this create sent page ${id} and did not place it, and that page is no longer named "Accounts". `
      + `The record of the earlier run is ${file}. Check the environment before clearing this record. To create a different page, give it another name.`);
    assert.equal(fs.readFileSync(file, 'utf8'), kept, 'the record is not touched');
  });
}

for (const route of ['script', 'dispatch']) {
  // The answer of the change set lost, and the run killed right after the page was published: either way a fresh process run again names
  // the one page the first run made.
  for (const [what, fault, sent] of [
    ['lost the answer of its change set', { loseAnswerAtWrite: 1 }, ['POST /$batch']],
    ['was killed after its page was published', { killAfterWrite: 2 }, ['POST /$batch', 'POST /PublishXml']],
  ]) {
    test(`${route}: a placed create that ${what}, run again in a fresh process, is refused and names that page`, async () => {
      const m = machine();
      const first = await run(m, route, PLACED, fault);
      assert.notEqual(first.code, 0, `${what}: the first run did not finish`);
      assert.deepEqual(writesOf(first), sent, what);
      const made = first.log.pages.filter((p) => !SEEDED.some((s) => s.id === p.id));
      assert.equal(made.length, 1, `${what}: one page`);
      m.pages = [...SEEDED, ...made];
      const marker = readMarker(path.join(m.work, 'page.tsx'));
      const second = await run(m, route, PLACED);
      assertNothingSent(m, second, what, { xml: NAVIGATION, marker, finishes: made[0].id.toLowerCase() });
      assert.equal(second.result.code, 'page-create-pending', `${what}: ${second.stdout}`);
      assert.equal(second.result.existingPageId, made[0].id.toLowerCase(), what);
    });
  }

  // A healthy placed create, the code file and the app folder named by absolute paths: it finishes as before, its record is made and retired
  // under the config folder alone, nothing else on the machine names the record or its folder, and no call that can write names a path in the
  // folder it is run from. On Linux and macOS that folder is read-only as well, so the create does not need it. (On Windows an administrator
  // writes through a denied access list, and CI runs as one, so there the calls are the proof.)
  // Off (the config folder read as the working folder in create-intent-store.js rootDir): the record's own calls are named.
  test(`${route}: a healthy placed create keeps its record under the config folder alone, and writes nothing in the folder it is run from`, async () => {
    const m = machine();
    const cwd = path.join(m.dir, 'read-only');
    fs.mkdirSync(cwd);
    const posix = process.platform !== 'win32';
    if (posix) fs.chmodSync(cwd, 0o555);
    const log = path.join(m.dir, 'paths.txt');
    try {
      if (posix) assert.throws(() => fs.writeFileSync(path.join(cwd, 'probe'), 'x'), /EPERM|EACCES/, 'the working folder cannot be written');
      const argv = PLACED.map((arg) => (arg === 'page.tsx' ? path.join(m.work, 'page.tsx') : arg === 'app' ? path.join(m.work, 'app') : arg));
      const out = await run(m, route, argv, { cwd, execArgv: ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'path-access-preload.js')], extraEnv: { PATH_ACCESS_LOG: log, POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' } });
      assert.equal(out.code, 0, `${out.stdout}${out.stderr}`);
      assert.deepEqual(fs.readdirSync(cwd), [], 'nothing in the working folder');
      assert.equal(out.log.recordsAtFirstBatch.length, 1, 'recorded before the first send');
      assert.deepEqual(records(m), [], 'and retired once placed');
      const name = out.log.recordsAtFirstBatch[0].name;
      const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
      const touched = calls.map(([, p]) => p);
      // A write's second argument can be text that is no path: only what lies in the folder counts, and a relative path is one there.
      const WRITES = /^(open for writing|(write|append)File|mkdir|mkdtemp|rm|unlink|rename|copyFile|cp$|cpSync|link|symlink|truncate|chmod|chown|lchown|utimes|lutimes)/;
      const at = (p) => path.resolve(cwd, p).toLowerCase();
      const inCwd = (p) => at(p) === cwd.toLowerCase() || at(p).startsWith(cwd.toLowerCase() + path.sep);
      assert.ok(calls.some(([call]) => WRITES.test(call)), 'the calls that write are noted');
      assert.deepEqual(calls.filter(([call, p]) => WRITES.test(call) && path.isAbsolute(p) && inCwd(p)), [], 'nothing that can write names a path in the working folder');
      assert.deepEqual(calls.filter(([call, p]) => /^(open for writing|mkdir|unlink|rm)/.test(call) && !path.isAbsolute(p)), [], 'nor by a relative path');
      const inside = (p) => path.resolve(p).toLowerCase().startsWith(recordsDir(m).toLowerCase());
      const named = touched.filter((p) => /[\\/]page-create([\\/]|$)/.test(p) || p.includes(name));
      assert.ok(named.length > 0, 'the record was touched');
      assert.deepEqual(named.filter((p) => !inside(p)), [], 'no path that names the record lies outside its folder');
      // What the run left anywhere else in its config folder (the telemetry mirror among it) never names the record or its folder.
      for (const file of fs.readdirSync(m.config, { recursive: true }).map((f) => path.join(m.config, f))) {
        if (inside(file)) continue;
        if (!fs.statSync(file).isFile()) continue;
        const text = fs.readFileSync(file, 'utf8');
        assert.ok(!text.includes(name) && !/[\\/]page-create([\\/]|$)/m.test(text), `${file} names the record`);
      }
    } finally {
      if (posix) fs.chmodSync(cwd, 0o755);
    }
  });
}

// The record of a placed create that cannot be this run's: another run made its own in the moment between this run's look and its record, or
// this run's could not be flushed and then not removed. Both ways in, the run stops at that point: nothing is handed to the transport after
// it, the file at the record's path stays byte for byte, and the same command run again is stopped by that file instead of sending.
// Off (the throw for that state in page-create-record.js beforeSend): the page's change set is sent.
const RECORD_STOPS = [
  ['contended', 'another run made its record first', 'another run of this create made its record while this one was starting, so this one sent nothing.', (text) => assert.equal(text, OTHER_RECORD)],
  ['stuck', 'its record could be neither kept nor removed', 'this run\'s record could not be made: it could not be written (EIO) and could not be removed (EPERM), so the page was not sent.',
    (text) => assert.equal(JSON.parse(text).name, 'Accounts')],
];
for (const route of ['script', 'dispatch']) {
  for (const [fault, code] of [['unavailable', 'EACCES'], ['unflushed', 'EIO']]) {
    test(`${route}: a placed create warns before sending without a durable record (${code})`, async () => {
      for (const killed of [true, false]) {
        const m = machine();
        const first = await run(m, route, PLACED, { ...(killed ? { killAfterWrite: 1 } : {}), execArgv: ['--require', RECORD_FAULT], extraEnv: { PAGE_RECORD_FAULT: fault } });
        const made = first.log.pages.filter((p) => !SEEDED.some((s) => s.id === p.id));
        assert.equal(made.length, 1, 'the placed create was sent and committed');
        const [{ id, name }] = made;
        assert.equal(name, 'Accounts');
        assert.deepEqual(first.log.recordsAtFirstBatch, []);
        assert.deepEqual(records(m), []);
        const [warning] = first.stderr.split('\n').filter((line) => line.startsWith('WARNING: the recovery record could not be saved '));
        assert.equal(first.stderr.split('WARNING: the recovery record could not be saved ').length, 2, 'one warning');
        assert.ok(warning.includes(`(${code}) at ${recordsDir(m)}${path.sep}`), warning);
        assert.ok(warning.includes(`${id} ("Accounts")`), warning);
        assert.match(warning, /If interrupted, look for that page before running the command again/);
        assert.equal(first.log.warningAtFirstBatch, `${warning}\n`, 'the warning completed writing before the first send');
        if (killed) {
          assert.ok(first.signal === 'SIGKILL' || (process.platform === 'win32' && first.code === 1), 'the child was killed after committing its batch');
          assert.deepEqual(writesOf(first), ['POST /$batch']);
          assert.equal(first.log.app.xml, NAVIGATION);
        } else {
          assert.equal(first.code, 0, `${first.stdout}${first.stderr}`);
          assert.equal(first.result.pageId, id);
          assert.equal(first.result.warnings.filter((item) => `WARNING: ${item}` === warning).length, 1);
        }
      }
    });
  }

  for (const fault of ['unreadable', 'marker']) {
    test(`${route}: a killed placed create rerun reports a ${fault === 'marker' ? 'failed marker rename' : 'record read failure'} without writing`, async () => {
      const m = machine();
      const page = await killedAfterBatch(m, route, PLACED);
      fs.writeFileSync(path.join(m.work, 'page.tsx'), EDITED);
      const file = path.join(recordsDir(m), records(m)[0]);
      const kept = fs.readFileSync(file, 'utf8');
      const second = await run(m, route, PLACED, { execArgv: ['--require', RECORD_FAULT], extraEnv: { PAGE_RECORD_FAULT: fault } });
      assertNothingSent(m, second, fault, { xml: NAVIGATION, marker: null });
      assert.equal(fs.readFileSync(file, 'utf8'), kept);
      if (fault === 'marker') {
        assert.equal(second.result.code, 'page-create-pending');
        assert.equal(second.result.existingPageId, page.id);
        assert.match(second.result.error, /copy .* to a file of its own first .*base marker.*could not be written.*EPERM/);
        assert.doesNotMatch(second.result.error, /run the same command again with --page-id/);
      } else {
        assert.equal(second.result.code, 'page-create-unresolved');
        assert.equal(second.result.record, file);
        assert.match(second.result.error, /record .* could not be read \(EACCES\)/);
      }
    });
  }

  for (const [fault, what, words, holds] of RECORD_STOPS) {
    test(`${route}: a placed create that finds, as it makes its record, that ${what}, sends nothing and leaves that file`, async () => {
      const m = machine();
      const marker = readMarker(path.join(m.work, 'page.tsx'));
      const first = await run(m, route, PLACED, { execArgv: ['--require', RECORD_FAULT], extraEnv: { PAGE_RECORD_FAULT: fault } });
      assertNothingSent(m, first, what, { xml: NAVIGATION, marker });
      const handed = Number(fs.readFileSync(path.join(m.dir, `run-${m.runs}.log.json.gate`), 'utf8'));
      assert.ok(handed > 0, 'the run had read the environment before it made its record');
      assert.equal(first.attempts.length, handed, 'and handed over no request after that');
      const file = path.join(recordsDir(m), records(m)[0]);
      const text = fs.readFileSync(file, 'utf8');
      holds(text);
      assert.equal(first.result.error, `generative page "Accounts" was not created (nothing was written): ${words} The expected record path is ${file}. `
        + 'Check the environment before clearing this record. To create a different page, give it another name.');
      assert.deepEqual([first.result.outcome, first.result.existingPageId], ['nothing', undefined]);
      const second = await run(m, route, PLACED);
      assertNothingSent(m, second, `${what}, run again`, { xml: NAVIGATION, marker });
      assert.deepEqual([second.result.code, second.result.record], ['page-create-unresolved', file]);
      assert.equal(fs.readFileSync(file, 'utf8'), text, 'the record is not touched');
    });
  }
}

for (const route of ['script', 'dispatch']) {
  // Off (the record not removed for a create that wrote nothing in page-create-record.js recordedPageCreate): it stays, and stops the next run.
  test(`${route}: a placed create the service refuses before it writes makes its record, removes it and says nothing of it, so the next run creates`, async () => {
    const m = machine();
    const first = await run(m, route, PLACED, { refuseFirstBatch: true });
    assert.equal(first.code, 1, `${first.stdout}${first.stderr}`);
    assert.deepEqual(writesOf(first), ['POST /$batch'], 'sent once');
    assert.equal(first.log.recordsAtFirstBatch.length, 1, 'recorded before it was sent');
    assert.deepEqual(records(m), [], 'and removed once it was refused');
    assert.doesNotMatch(`${first.stdout}${first.stderr}`, /record/i, 'nothing is said of it');
    const second = await run(m, route, PLACED);
    assert.equal(second.code, 0, `${second.stdout}${second.stderr}`);
    assert.equal(second.log.pages.length, SEEDED.length + 1, 'one page');
    assert.deepEqual(records(m), []);
  });

  // Off (the record made after the send in recordedPageCreate): an interrupt at the send leaves nothing for the next run to find.
  test(`${route}: a placed create interrupted as its page is sent keeps its record, and the next run stops on it and sends nothing`, async () => {
    const m = machine();
    const marker = readMarker(path.join(m.work, 'page.tsx'));
    const first = await run(m, route, PLACED, { sigintAtWrite: true });
    assert.notEqual(first.code, 0, 'interrupted');
    const [name] = records(m);
    const kept = fs.readFileSync(path.join(recordsDir(m), name), 'utf8');
    const second = await run(m, route, PLACED);
    assertNothingSent(m, second, 'after an interrupt', { xml: NAVIGATION, marker });
    assert.equal(second.result.code, 'page-create-unresolved', 'the page it names is not there, and may still come');
    assert.equal(fs.readFileSync(path.join(recordsDir(m), name), 'utf8'), kept, 'the record is not touched');
  });
}

// An update (--page-id) of a page the app has: a file that is the deployed page is not written again, a changed one is written by one change
// set, and everything else the two send is the same; both ways in send the same requests and answer the same. Neither looks for a record.
// Off (the source compared in the page backend's planEdits): the unchanged page is written too.
test('an update of an existing page writes it once when the file changed and not at all when it did not, the same by both ways in, with no record', async () => {
  const UPDATE = ['--env', ENV, '--app-id', APP_ID, '--page-id', APP_EXISTING_PAGE_ID, '--code-file', 'page.tsx', '--prompt', 'Show accounts', '--agent-message', 'Here it is', '--name', 'Existing', '--data-sources', 'account', '--app-dir', 'app'];
  const update = async (route, text) => {
    const m = machine();
    m.pages = [{ ...SEEDED[0], source: SOURCE }, SEEDED[1]];
    const code = path.join(m.work, 'page.tsx');
    fs.writeFileSync(code, text);
    writeMarker(code, { pageId: APP_EXISTING_PAGE_ID, appId: APP_ID, deployedSha256: pageHash(SOURCE), localSha256: pageHash(SOURCE), source: 'download' });
    const out = await run(m, route, UPDATE);
    assert.equal(out.code, 0, `${route}: ${out.stdout}${out.stderr}`);
    assert.equal(fs.existsSync(recordsDir(m)), false, `${route}: no record folder is made`);
    assert.deepEqual(out.log.pages.map((p) => p.id).sort(), m.pages.map((p) => p.id).sort(), `${route}: no page made`);
    assert.equal(readMarker(code).deployedSha256, pageHash(text), `${route}: the marker holds what is deployed now`);
    const sent = out.attempts.filter((a) => a.method !== 'GET');
    return {
      // The two messages a turn adds are read by ids drawn for that run; every other id is the environment's.
      requests: out.attempts.map((a) => `${a.method} ${a.url.replace(/(agentconversationmessageid%20eq%20)[0-9a-f-]{36}/gi, '$1<drawn>')}`),
      content: sent.filter((a) => a.url.endsWith('/$batch')),
      others: sent.filter((a) => !a.url.endsWith('/$batch')).map(({ method, url, body }) => ({ method, url, body })),
      result: out.result,
    };
  };
  const script = { same: await update('script', SOURCE), changed: await update('script', EDITED) };
  const dispatch = { same: await update('dispatch', SOURCE), changed: await update('dispatch', EDITED) };
  const answer = { ok: true, pageId: APP_EXISTING_PAGE_ID, appId: APP_ID, updated: true };
  for (const [route, { same, changed }] of Object.entries({ script, dispatch })) {
    assert.deepEqual(same.result, { ...answer, unchanged: true }, route);
    assert.deepEqual(changed.result, answer, route);
    assert.deepEqual(same.content, [], `${route}: an unchanged page is not written`);
    assert.equal(changed.content.length, 1, `${route}: a changed page is written once`);
    assert.ok(String(changed.content[0].body).toLowerCase().includes(APP_EXISTING_PAGE_ID), `${route}: under its own id`);
    assert.ok(same.others.some((a) => a.url.endsWith('/PublishXml')), `${route}: an unchanged page is published all the same`);
    assert.deepEqual(changed.others, same.others, `${route}: everything sent beside the page's content is the same`);
  }
  for (const what of ['same', 'changed']) {
    assert.deepEqual(dispatch[what].requests, script[what].requests, `${what}: the same requests, in the same order`);
    assert.deepEqual(dispatch[what].others, script[what].others, `${what}: with the same bodies`);
  }
});
