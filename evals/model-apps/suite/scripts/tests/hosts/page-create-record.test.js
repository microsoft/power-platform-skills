'use strict'; // @test area=hosts layer=unit kind=behaviour
// scripts/host/page-create-record.js over a stand-in page backend: what names the record of a placed page create (the environment as one
// origin, the app id in lower case and the page's title as the navigation compares titles - the default name included - never the content
// or the options), what it holds at the moment the backend is about to send, when it is retired, and what a rerun that finds one answers.
// The upload's own runs through the real SDK are genpage-upload-rerun.test.js and genpage-upload-rerun-cli.test.js.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { replaceFile } = require('../helpers/replace-file.js');
const { failedCreate } = require('../helpers/page-upload-failure.js');

const { recordedPageCreate, watchedBackend } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'page-create-record.js'));

const ENV = 'https://contoso.crm.dynamics.com';
const APP = '0F8FAD5B-D9CB-469F-A165-70867728950E';
const MINTED = ['7c9e6679-7425-40de-944b-e07fc1f90ae7', '1f8fad5b-d9cb-469f-a165-70867728950e', '2f8fad5b-d9cb-469f-a165-70867728950e'];
const SOURCE = 'export default function Page() { return null; }\n';
const sha = (text) => createHash('sha256').update(text).digest('hex');
const ESCAPE = 'To create a different page, give it another name.';

test.beforeEach(() => { process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-'); });
const recordsDir = () => path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps', 'page-create');
const records = () => (fs.existsSync(recordsDir()) ? fs.readdirSync(recordsDir()).map((name) => path.join(recordsDir(), name)) : []);

// A page backend that mints the next id, awaits the caller's `beforeSend` as the real one does before its first send, and then "sends":
// the page exists from then on. `seenAtSend` is what the record folder held at that moment; `outcome` makes the create fail after it.
function backend({ fail } = {}) {
  const pages = new Map();
  const calls = [];
  let draws = 0;
  const g = {
    pages,
    calls,
    seenAtSend: null,
    async read(id) {
      calls.push(['read', id]);
      if (!pages.has(id)) throw Object.assign(new Error(`page ${id} was not found`), { status: 404 });
      return pages.get(id);
    },
    async create(args) {
      calls.push(['create', args]);
      const id = MINTED[draws++];
      await args.beforeSend(id, { name: args.name, sourceSha256: sha(args.source) });
      g.seenAtSend = records().map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
      if (g.afterSend) g.afterSend(id);
      if (fail) throw fail;
      pages.set(id, { id, name: args.name === undefined ? 'Generative page' : args.name });
      return { pageId: id };
    },
    async placeInApp(appId, options) {
      calls.push(['placeInApp', appId, options]);
      if (g.onPlace) g.onPlace();
      if (g.placeFails) throw g.placeFails;
      return g.placeAnswer || { placed: true };
    },
  };
  return g;
}

const flags = (over = {}) => ({ env: ENV, 'app-id': APP, 'code-file': path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'page.tsx'), ...over });
const ARGS = { name: 'Account Metrics', source: SOURCE, dataSources: 'account', model: null, publish: true };
const creates = (g) => g.calls.filter(([what]) => what === 'create').length;

test('the record is made before the first send, exclusively and in full, and the create is never handed the id it minted', async () => {
  const g = backend();
  await recordedPageCreate(g, flags(), { ...ARGS, connectorBindings: { a: 1 } });
  const [, args] = g.calls.find(([what]) => what === 'create');
  assert.equal('pageId' in args, false, 'a fresh create: no id handed in, so it is sent as a fresh create');
  assert.deepEqual(g.seenAtSend, [{
    version: 1,
    env: ENV,
    appId: APP.toLowerCase(),
    title: 'account metrics',
    name: 'Account Metrics',
    pageId: MINTED[0],
    sourceSha256: sha(SOURCE),
    sent: { source: sha(SOURCE), name: sha('"Account Metrics"'), dataSources: sha('["account"]'), model: null, connectorBindings: sha('{"a":1}'), actionBindings: null, runtime: null },
    options: { publish: true, dataSources: 'account', model: null, bindingsSha256: sha(JSON.stringify({ connectorBindings: { a: 1 }, actionBindings: null })) },
  }]);
});

test('a rerun with the content, the options or the spelling of the title changed is refused and names the page; nothing is sent again', async () => {
  const g = backend();
  await recordedPageCreate(g, flags({ env: 'https://Contoso.crm.dynamics.com/' }), { ...ARGS, name: undefined });
  for (const [what, f, args] of [
    ['the same', flags(), { ...ARGS, name: undefined }],
    ['the default name spelled out', flags(), { ...ARGS, name: '  GENERATIVE page ' }],
    ['the app id in lower case', flags({ 'app-id': APP.toLowerCase() }), { ...ARGS, name: undefined }],
    ['other content and options', flags(), { name: 'generative page', source: `${SOURCE}// edited\n`, dataSources: 'contact', model: 'm', connectorBindings: { b: 2 }, publish: true }],
  ]) {
    let refusal;
    await assert.rejects(recordedPageCreate(g, f, args), (e) => {
      refusal = e;
      assert.equal(e.code, 'page-create-pending', `${what}: ${e.message}`);
      assert.equal(e.outcome, 'nothing', what);
      assert.match(e.message, new RegExp(`run the same command again with --page-id ${MINTED[0]} added and nothing else changed: .+\\. The record of the earlier run is `), `${what}: ${e.message}`);
      return true;
    });
    const { outcome } = await failedCreate(refusal);
    assert.deepEqual([outcome.code, outcome.outcome, outcome.existingPageId, 'record' in outcome], ['page-create-pending', 'nothing', MINTED[0], false], `${what}: the upload names the page`);
  }
  assert.equal(creates(g), 1, 'one create, ever');
});

test('a record names its environment and its app: another app or environment, under the same title, is a create of its own', async () => {
  const g = backend();
  await recordedPageCreate(g, flags(), ARGS);
  await recordedPageCreate(g, flags({ 'app-id': '3f8fad5b-d9cb-469f-a165-70867728950e' }), ARGS);
  await recordedPageCreate(g, flags({ env: 'https://fabrikam.crm.dynamics.com' }), ARGS);
  assert.equal(creates(g), 3);
  assert.equal(records().length, 3, 'three creates, three records');
});

test('the placement it suggests is a draft when either run asked for one', async () => {
  for (const [first, rerun, draft] of [[true, true, false], [false, true, true], [true, false, true]]) {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
    const g = backend();
    await recordedPageCreate(g, flags(), { ...ARGS, publish: first });
    await assert.rejects(recordedPageCreate(g, flags(), { ...ARGS, publish: rerun }), (e) => {
      assert.equal(/--page-id \S+ --draft\. /.test(e.message), draft, `${first}/${rerun}: ${e.message}`);
      return true;
    });
  }
});

test('the record is retired when the page is placed, or saved in the navigation and not published; any other end keeps it', async () => {
  const run = async (placeFails, pages) => {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
    const g = backend();
    const { pageId } = await recordedPageCreate(g, flags(), ARGS);
    g.placeFails = placeFails;
    await watchedBackend(g).placeInApp(APP, { pages: pages || [{ pageId: pageId.toUpperCase() }] }).catch(() => {});
    return records().length;
  };
  assert.equal(await run(null), 0, 'placed');
  assert.equal(await run(Object.assign(new Error('publish failed'), { saved: true })), 0, 'saved, not published');
  assert.equal(await run(Object.assign(new Error('publish failed'), { saved: false, placed: true })), 0, 'in the navigation already, and nothing new saved');
  assert.equal(await run(new Error('socket hang up')), 1, 'not known to be placed');
  assert.equal(await run(null, [{ pageId: MINTED[2] }]), 1, 'another page placed');
});

test('a create that proved it wrote nothing retires its record; one that may have written keeps it', async () => {
  for (const [outcome, kept] of [['nothing', 0], ['unknown', 1]]) {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
    const fail = Object.assign(new Error('refused'), { outcome });
    await assert.rejects(recordedPageCreate(backend({ fail }), flags(), ARGS), fail);
    assert.equal(records().length, kept, outcome);
  }
});

test('a rerun that cannot confirm the page stops and names the record it read; one that cannot read the record names where it is expected', async (t) => {
  const g = backend();
  await recordedPageCreate(g, flags(), ARGS);
  const [file] = records();
  const stopsWith = async (known, why) => {
    let refusal;
    await assert.rejects(recordedPageCreate(g, flags(), ARGS), (e) => {
      refusal = e;
      assert.equal(e.code, 'page-create-unresolved', e.message);
      assert.equal(e.outcome, 'nothing');
      assert.match(e.message, why);
      const guidance = known === 'present' ? `The record of the earlier run is ${file}.` : `The expected record path is ${file}.`;
      assert.ok(e.message.endsWith(`${guidance} Check the environment before clearing this record. ${ESCAPE}`), e.message);
      return true;
    });
    const { outcome } = await failedCreate(refusal);
    assert.deepEqual([outcome.code, outcome.outcome, outcome.record, 'existingPageId' in outcome], ['page-create-unresolved', 'nothing', file, false], 'the upload names the record');
  };
  // Renamed alone, it is still the page that was sent (genpage-upload-rerun.test.js follows it to its end); with other code too, it is not known to be.
  Object.assign(g.pages.get(MINTED[0]), { name: 'Something else', source: 'other code' });
  await stopsWith('present', /is no longer named "Account Metrics"/);
  g.pages.delete(MINTED[0]);
  await stopsWith('present', /could not be read \(page \S+ was not found\)/);
  fs.writeFileSync(file, JSON.stringify({ version: 1 }));
  await stopsWith('present', /not a complete record of this create/);
  fs.writeFileSync(file, '{');
  await stopsWith('present', /holds a record of an earlier run of this create, and it does not hold a record this tool wrote/);
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (p, ...rest) => {
    if (p === file) throw Object.assign(new Error('EACCES: injected'), { code: 'EACCES' });
    return readFileSync(p, ...rest);
  });
  await stopsWith('unconfirmed', /could not be read \(EACCES\)/);
  t.mock.restoreAll();
  assert.equal(creates(g), 1, 'nothing was sent again');
});

test('a record another run made first, or one that could not be written or removed, stops the create before anything is sent', async (t) => {
  const g = backend();
  const { recordPath } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'create-intent-store.js'));
  const file = recordPath('page-create', { env: ENV, appId: APP.toLowerCase(), title: 'account metrics' });
  const create = g.create;
  g.create = async (args) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'the other run\'s');
    return create(args);
  };
  await assert.rejects(recordedPageCreate(g, flags(), ARGS), (e) => {
    assert.match(e.message, /another run of this create made its record/);
    assert.ok(e.message.endsWith(`The expected record path is ${file}. Check the environment before clearing this record. ${ESCAPE}`), e.message);
    return true;
  });
  assert.equal(fs.readFileSync(file, 'utf8'), 'the other run\'s', 'never replaced');
  assert.equal(g.pages.size, 0, 'nothing was sent');

  fs.rmSync(file);
  g.create = create;
  t.mock.method(fs, 'fsyncSync', () => { throw Object.assign(new Error('EIO: injected'), { code: 'EIO' }); });
  t.mock.method(fs, 'unlinkSync', () => { throw Object.assign(new Error('EPERM: injected'), { code: 'EPERM' }); });
  await assert.rejects(recordedPageCreate(g, flags(), ARGS), (e) => {
    assert.match(e.message, /could not be written \(EIO\) and could not be removed \(EPERM\)/);
    assert.ok(e.message.endsWith(`The expected record path is ${file}. Check the environment before clearing this record. ${ESCAPE}`), e.message);
    return true;
  });
  t.mock.restoreAll();
  assert.equal(g.pages.size, 0, 'nothing was sent');
});

for (const [code, firstRun] of [['EACCES', true], ['EPERM', false]]) {
  test(`a record that cannot be read (${code}, ${firstRun ? 'made by an earlier run' : 'never made'}) is named only as where it is expected: the stop claims neither that it is there nor that it is gone`, async (t) => {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
    const g = backend();
    const { recordPath } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'create-intent-store.js'));
    const file = recordPath('page-create', { env: ENV, appId: APP.toLowerCase(), title: 'account metrics' });
    if (firstRun) await recordedPageCreate(g, flags(), ARGS);
    const before = creates(g);
    const readFileSync = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (p, ...rest) => {
      if (p === file) throw Object.assign(new Error(`${code}: injected`), { code });
      return readFileSync(p, ...rest);
    });
    await assert.rejects(recordedPageCreate(g, flags(), ARGS), (e) => {
      assert.equal(e.message, `nothing was written: the record of an earlier run of this create could not be read (${code}). The expected record path is ${file}. `
        + `Check the environment before clearing this record. ${ESCAPE}`);
      assert.deepEqual([e.code, e.outcome], ['page-create-unresolved', 'nothing']);
      return true;
    });
    t.mock.restoreAll();
    assert.equal(creates(g), before, `${code}: nothing was sent`);
    assert.equal(fs.existsSync(file), firstRun, `${code}: the record, or its absence, is as it was`);
  });
}

// ── A rerun's refusal carries exactly one fact, made only by recoveryRefusal ──────────────────────────────────────────────────────────────
const { recoveryRefusal } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'pages', 'page-upload.js'));
const PAGE_ID = MINTED[0];

const accessor = Object.defineProperty({}, 'existingPageId', { get: () => PAGE_ID, enumerable: true });
const extraSymbol = { existingPageId: PAGE_ID, [Symbol('extra')]: 1 };
const hidden = Object.defineProperty({ existingPageId: PAGE_ID }, 'extra', { value: 1, enumerable: false });
const NOT_A_REFUSAL = [
  ['an unknown code', 'm', 'page-name-taken', { existingPageId: PAGE_ID }],
  ['a code that is not text', 'm', { toString: () => 'page-create-pending' }, { existingPageId: PAGE_ID }],
  ['no facts', 'm', 'page-create-pending', null],
  ['facts that are text', 'm', 'page-create-pending', PAGE_ID],
  ['facts that are a number', 'm', 'page-create-pending', 7],
  ['an empty fact list', 'm', 'page-create-pending', {}],
  ['the other code\'s fact', 'm', 'page-create-pending', { record: 'r' }],
  ['a pending refusal naming a record', 'm', 'page-create-unresolved', { existingPageId: PAGE_ID }],
  ['an extra fact', 'm', 'page-create-pending', { existingPageId: PAGE_ID, outcome: 'unknown' }],
  ['an outcome beside a fact that is a number', 'probe', 'page-create-pending', { outcome: 'nothing', existingPageId: 1 }],
  ['an extra symbol', 'm', 'page-create-pending', extraSymbol],
  ['an extra hidden fact', 'm', 'page-create-pending', hidden],
  ['a getter', 'm', 'page-create-pending', accessor],
  ['a fact that is not text', 'm', 'page-create-pending', { existingPageId: 7 }],
  ['a fact that is an object', 'm', 'page-create-unresolved', { record: { toString: () => 'r' } }],
  ['a message that is not text', 7, 'page-create-pending', { existingPageId: PAGE_ID }],
];
const refused = (e) => e instanceof TypeError && /^recoveryRefusal: /.test(e.message);

test('the refusal\'s own constructor, reached from a genuine refusal, checks what it is handed as recoveryRefusal does and keeps its own copy of the fact', async () => {
  const Genuine = recoveryRefusal('the page is there', 'page-create-pending', { existingPageId: PAGE_ID }).constructor;
  for (const [what, message, code, facts] of NOT_A_REFUSAL) assert.throws(() => new Genuine(message, code, facts), refused, what);
  for (const [code, key, value] of [['page-create-pending', 'existingPageId', PAGE_ID], ['page-create-unresolved', 'record', 'R']]) {
    const facts = { [key]: value };
    const made = new Genuine('m', code, facts);
    facts[key] = 'changed after';
    const { envelope } = await failedCreate(made);
    assert.deepEqual(envelope, {
      ok: false, op: 'page.upload', result: null, warnings: [],
      error: { code: 'OPERATION_FAILED', message: 'm', retry: false, outcome: 'nothing', details: { outcome: { error: 'm', outcome: 'nothing', [key]: value, code } } },
    }, `${code}: the fact as it was made`);
  }
});

test('recoveryRefusal makes a refusal of a recorded create from one known code and its one string fact, and refuses anything else', async () => {
  for (const [what, message, code, facts] of NOT_A_REFUSAL) assert.throws(() => recoveryRefusal(message, code, facts), refused, what);
  const facts = { existingPageId: PAGE_ID };
  const pending = recoveryRefusal('the page is there', 'page-create-pending', facts);
  facts.existingPageId = 'changed after';
  assert.ok(pending instanceof Error);
  assert.deepEqual([pending.message, pending.code, pending.outcome], ['the page is there', 'page-create-pending', 'nothing']);
  assert.deepEqual(Object.keys(pending).sort(), ['code', 'outcome'], 'the fact is not on the error, where any error could put one');
  const { outcome } = await failedCreate(pending);
  assert.equal(outcome.existingPageId, PAGE_ID, 'the fact as it was made: a change to what was handed in does not reach it');
  const unresolvedRefusal = recoveryRefusal('the record is there', 'page-create-unresolved', { record: 'R' });
  assert.equal((await failedCreate(unresolvedRefusal)).outcome.record, 'R');
});

// ── A record this run made whose removal could not be confirmed is said once, where the upload says its warnings ───────────────────────────
// The record put back as another file holding the same bytes: not the file this run made, so it is not removed, and the warning claims
// neither that the record is there nor that it is gone.
const substitute = () => {
  const [file] = records();
  const bytes = fs.readFileSync(file);
  replaceFile(file, bytes);
  return { file, bytes };
};
const unconfirmedRemoval = (file, reason = 'EREPLACED') => `removal of this run's record could not be confirmed (${reason}). The expected record path is ${file}. Check the environment before clearing this record. ${ESCAPE}`;

test('a placed page whose record\'s file identity cannot be read leaves that file and says the removal could not be confirmed', async (t) => {
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
  const g = backend();
  const told = [];
  const { pageId } = await recordedPageCreate(g, flags(), ARGS, (w) => told.push(w));
  const [file] = records();
  const bytes = fs.readFileSync(file);
  const lstatSync = fs.lstatSync;
  g.onPlace = () => {
    t.mock.method(fs, 'lstatSync', (p, ...rest) => {
      const st = lstatSync(p, ...rest);
      return p === file ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: undefined }) : st;
    });
  };
  const placed = await watchedBackend(g).placeInApp(APP, { pages: [{ pageId }] });
  t.mock.restoreAll();
  assert.deepEqual(placed, { placed: true, warnings: [unconfirmedRemoval(file, 'EIDENTITY')] });
  assert.deepEqual(told, [], 'said in the answer, not again on the callback');
  assert.deepEqual(fs.readFileSync(file), bytes, 'the file is left where it is');
});

test('a placed page whose record was replaced keeps that file and adds what it says to the placement\'s own warnings, after any it had', async () => {
  for (const [what, answer, expected] of [
    ['no warnings of its own', { placed: true }, (m) => ({ placed: true, warnings: [m] })],
    ['a warning of its own', { placed: true, warnings: ['w'] }, (m) => ({ placed: true, warnings: ['w', m] })],
  ]) {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
    const g = backend();
    const told = [];
    const { pageId } = await recordedPageCreate(g, flags(), ARGS, (w) => told.push(w));
    let kept;
    g.onPlace = () => { kept = substitute(); };
    g.placeAnswer = answer;
    const placed = await watchedBackend(g).placeInApp(APP, { pages: [{ pageId }] });
    assert.deepEqual(placed, expected(unconfirmedRemoval(kept.file)), what);
    assert.deepEqual(told, [], `${what}: said in the answer, not again on the callback`);
    assert.deepEqual(fs.readFileSync(kept.file), kept.bytes, `${what}: the file is kept, byte for byte`);
  }
});

test('a placement saved and not published, or a create that wrote nothing, whose record was replaced says so once and fails as it failed', async () => {
  const saved = Object.assign(new Error('publish failed'), { saved: true });
  const nothing = Object.assign(new Error('refused'), { outcome: 'nothing' });
  for (const [what, run, failure] of [
    ['saved, not published', async (g, warn) => {
      const { pageId } = await recordedPageCreate(g, flags(), ARGS, warn);
      g.placeFails = saved;
      g.onPlace = () => { g.kept = substitute(); };
      return watchedBackend(g).placeInApp(APP, { pages: [{ pageId }] });
    }, saved],
    ['wrote nothing', async (g, warn) => {
      g.afterSend = () => { g.kept = substitute(); };
      return recordedPageCreate(g, flags(), ARGS, warn);
    }, nothing],
  ]) {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
    const g = backend(failure === nothing ? { fail: nothing } : {});
    const told = [];
    await assert.rejects(run(g, (w) => told.push(w)), (e) => e === failure, `${what}: its own failure`);
    assert.deepEqual(told, [unconfirmedRemoval(g.kept.file)], `${what}: said once`);
    assert.deepEqual(fs.readFileSync(g.kept.file), g.kept.bytes, `${what}: the file is kept, byte for byte`);
  }
});

test('a create reached without a warning callback says a record it could not remove on stderr, once', async (t) => {
  const g = backend({ fail: Object.assign(new Error('refused'), { outcome: 'nothing' }) });
  g.afterSend = () => { g.kept = substitute(); };
  const said = [];
  t.mock.method(process.stderr, 'write', (chunk) => { said.push(String(chunk)); return true; });
  await assert.rejects(recordedPageCreate(g, flags(), ARGS), /refused/);
  t.mock.restoreAll();
  assert.deepEqual(said, [`WARNING: ${unconfirmedRemoval(g.kept.file)}\n`]);
});

test('a record still the file this run made is removed and nothing more is said: placed, saved and not published, or a create that wrote nothing', async (t) => {
  const said = [];
  t.mock.method(process.stderr, 'write', (chunk) => { said.push(String(chunk)); return true; });
  for (const [what, answer] of [['no warnings', { placed: true }], ['its own warning', { placed: true, warnings: ['w'] }]]) {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
    const g = backend();
    const told = [];
    const { pageId } = await recordedPageCreate(g, flags(), ARGS, (w) => told.push(w));
    g.placeAnswer = structuredClone(answer);
    assert.deepEqual(await watchedBackend(g).placeInApp(APP, { pages: [{ pageId }] }), answer, `${what}: the placement's answer as it was`);
    assert.deepEqual([told, records()], [[], []], what);
  }
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-record-');
  const g = backend();
  const told = [];
  const { pageId } = await recordedPageCreate(g, flags(), ARGS, (w) => told.push(w));
  g.placeFails = Object.assign(new Error('publish failed'), { saved: true });
  await assert.rejects(watchedBackend(g).placeInApp(APP, { pages: [{ pageId }] }), g.placeFails);
  const nothing = Object.assign(new Error('refused'), { outcome: 'nothing' });
  await assert.rejects(recordedPageCreate(backend({ fail: nothing }), flags(), { ...ARGS, name: 'Another' }, (w) => told.push(w)), nothing);
  t.mock.restoreAll();
  assert.deepEqual([told, records(), said], [[], [], []], 'saved and not published, and wrote nothing: removed, nothing said');
});
