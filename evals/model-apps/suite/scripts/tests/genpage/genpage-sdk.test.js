'use strict'; // @test area=genpage layer=root kind=behaviour
// Logic tests of host/genpage-sdk.js — the plugin's one page backend — against an in-memory stand-in for the SDK
// (helpers/fake-genpage-sdk.js) that answers exactly as scripted, so every answer the SDK can give is exercised: the pure helpers, CREATE
// (the minted id, one push, the three ways an unknown outcome is settled) and UPDATE (only what differs, and the #722 guarantee that an update
// which MAY have landed is never sent again blindly). The reads and the app placement are in genpage-sdk-app.test.js, and the same module
// against the REAL vendored bundle in genpage-sdk-real-bundle.test.js.
const { test } = require('node:test');
const assert = require('node:assert');
const {
  makeGenpageSdk, sourceText, dataSourcesOf, unescapePacName, suppliedButBlank, promptTranscript, configJson, pageFolderFiles,
  genPagesOfSiteMap, writeOutcome, PRE_WRITE_REFUSALS, contentFingerprint,
} = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { FakeSdk, sdkError, connectionError } = require('../helpers/fake-genpage-sdk.js');

const ENV = 'https://contoso.crm.dynamics.com';
const ID = '11111111-0000-4000-8000-0000000000aa';
const APP = '22222222-0000-4000-8000-0000000000bb';
// The minted id is handed back in upper case on purpose: a page id is lower-cased before it is used.
const backend = (sdk, deps = {}) => makeGenpageSdk(ENV, { sdk, newId: () => ID.toUpperCase(), ...deps });
const reset = () => connectionError(0, 'Transport failure: read ECONNRESET');
// What a page the maker made looks like to the SDK: its own prompt and one reply.
const deployed = (over = {}) => ({
  id: ID, name: 'Overview', source: 'export default function Old() { return null; }', dataSources: ['account'], model: 'gpt-4.1',
  connectorBindings: [{ connector: 'x' }], actionBindings: [{ action: 'y' }],
  firstPrompt: 'first prompt', conversation: [{ sender: 'user', message: 'first prompt' }, { sender: 'agent', message: 'first reply' }],
  ...over,
});
const seeded = (over) => new FakeSdk().seedPage(deployed(over));
// An update's edits as [call, pointer, value]. The turn's identity is minted per update, so it is checked on its own (the identity tests below), not in every comparison.
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const withoutTurnId = (value) => (value && value.newTurn ? { ...value, newTurn: (({ id, ...rest }) => rest)(value.newTurn) } : value);
const edits = (sdk) => sdk.calls.filter((c) => c.name === 'updateElement' || c.name === 'addElement').map((c) => [c.name, c.args[2], withoutTurnId(c.args[3])]);

// ── the pure helpers ─────────────────────────────────────────────────────────────────────────────────────────────

test('sourceText: bytes lose ONE leading BOM; text is already canonical and is returned exactly — a second normalization is the bug it exists to prevent', () => {
  assert.strictEqual(sourceText(Buffer.from('\uFEFFexport default 1;\r\n', 'utf8')), 'export default 1;\r\n');
  assert.strictEqual(sourceText(Buffer.from('\uFEFF\uFEFFa', 'utf8')), '\uFEFFa', 'only one BOM is an encoding marker; a second is content');
  assert.strictEqual(sourceText(Buffer.from('a\r\nb\n', 'utf8')), 'a\r\nb\n', 'no CRLF is appended and none is normalised (pac appended one)');
  // Text is what the caller already normalized: the Griffel gate, the PAGEREF resolution and the hash were all made on it, so it is what is sent.
  assert.strictEqual(sourceText('\uFEFFa'), '\uFEFFa', 'a string is never stripped again');
  assert.strictEqual(sourceText('\uFEFF\uFEFFa'), '\uFEFF\uFEFFa');
  assert.strictEqual(sourceText(sourceText(Buffer.from('\uFEFF\uFEFFa', 'utf8'))), '\uFEFFa', 'normalizing the bytes once and then handing the text on keeps the second BOM');
  assert.strictEqual(sourceText('é✓ ü'), 'é✓ ü');
  assert.strictEqual(sourceText(''), '');
});

test('sourceText: bytes that are not valid UTF-8 are REFUSED, never decoded with replacement characters', () => {
  assert.throws(() => sourceText(Buffer.from([0x61, 0xff, 0x62])),
    (e) => e.code === 'GENPAGE_SOURCE_NOT_UTF8' && e.transient === false && /not valid UTF-8/.test(e.message));
  assert.throws(() => sourceText(Buffer.from([0xc3])), (e) => e.code === 'GENPAGE_SOURCE_NOT_UTF8', 'a truncated sequence');
  assert.throws(() => sourceText('a\uD800b'), (e) => e.code === 'GENPAGE_SOURCE_NOT_UTF8', 'a lone surrogate cannot be encoded without replacing it');
  assert.throws(() => sourceText(42), (e) => e.code === 'GENPAGE_SOURCE_INVALID');
  assert.throws(() => sourceText(undefined), (e) => e.code === 'GENPAGE_SOURCE_INVALID');
});

test('dataSourcesOf: trimmed, lower-cased logical names; a blank CSV is "not given"; an explicit empty array is the instruction to clear', () => {
  assert.deepStrictEqual(dataSourcesOf('Account, contact ,'), ['account', 'contact']);
  assert.deepStrictEqual(dataSourcesOf([' Account ', 'CONTACT']), ['account', 'contact']);
  assert.strictEqual(dataSourcesOf(undefined), undefined);
  assert.strictEqual(dataSourcesOf(null), undefined);
  assert.strictEqual(dataSourcesOf('   '), undefined);
  assert.deepStrictEqual(dataSourcesOf([]), []);
});

test('unescapePacName reads the name pac was given back out of the `\\"` it stored; suppliedButBlank tells "not supplied" from "supplied blank"', () => {
  assert.strictEqual(unescapePacName('Say \\"hi\\" now'), 'Say "hi" now');
  assert.strictEqual(unescapePacName('plain'), 'plain');
  assert.strictEqual(unescapePacName('back\\slash'), 'back\\slash', 'only an escaped quote is undone');
  assert.strictEqual(suppliedButBlank(undefined), false);
  assert.strictEqual(suppliedButBlank(null), false);
  assert.strictEqual(suppliedButBlank(''), true);
  assert.strictEqual(suppliedButBlank(' \r\n\t'), true);
  assert.strictEqual(suppliedButBlank('x'), false);
});

test('writeOutcome: what a failed SDK send says it did — nothing, or unknown — and only PROVEN pre-write refusals say nothing', () => {
  assert.strictEqual(writeOutcome(connectionError(0, 'reset')), 'unknown', 'a transport failure may have committed');
  assert.strictEqual(writeOutcome(connectionError(503, 'unavailable')), 'unknown', 'a 5xx from an intermediary may have committed');
  assert.strictEqual(writeOutcome(connectionError(504, 'gateway')), 'unknown');
  assert.strictEqual(writeOutcome(connectionError(200, 'cannot be confirmed')), 'unknown', 'an answer the SDK could not account for');
  assert.strictEqual(writeOutcome(connectionError(400, 'bad request')), 'nothing', 'a 4xx rejected the request, and a change set is atomic');
  assert.strictEqual(writeOutcome(connectionError(409, 'conflict')), 'nothing');
  assert.strictEqual(writeOutcome(new Error('socket hang up')), 'unknown', 'a failure that is no SDK error says nothing');
  assert.strictEqual(writeOutcome(undefined), 'unknown');
  // Every typed refusal the SDK raises before it sends a write request. The list IS the contract — each code was checked against where the vendored SDK
  // raises it, which is before any request is sent — so a change to it is a decision, and this is where it is made.
  assert.deepStrictEqual([...PRE_WRITE_REFUSALS].sort(), [
    'ARTIFACT_LANGUAGE_MISMATCH', 'ARTIFACT_NOT_FOUND', 'ARTIFACT_PROJECTION_STALE',
    'GENPAGE_COMPILER_INVALID', 'GENPAGE_COMPILER_UNAVAILABLE', 'GENPAGE_COMPILER_VERSION', 'GENPAGE_COMPILE_DEPTH_EXCEEDED', 'GENPAGE_CONTENT_NOT_TEXT', 'GENPAGE_CONTENT_WRITE_UNSUPPORTED',
    'GENPAGE_RETAINED_ROW_MISSING', 'GENPAGE_RETAIN_ON_CREATE', 'GENPAGE_RUNTIME_TYPES_INVALID', 'GENPAGE_TURN_CONFLICT', 'GENPAGE_TURN_NOT_ATOMIC', 'GENPAGE_WRITE_UNKNOWN',
        'PAGE_NESTING_TOO_DEEP', 'VALIDATION_ERROR',
  ]);
  for (const code of PRE_WRITE_REFUSALS) assert.strictEqual(writeOutcome(sdkError(code, 'refused')), 'nothing', code);
  // A typed error that is not one of them is no proof: it may come from the SDK's step after the commit.
  for (const code of ['WORKSPACE_NOT_INITIALIZED', 'PATH_TRAVERSAL', 'INCOMPATIBLE_WORKSPACE', 'STALE_ARTIFACT', 'GENPAGE_PUBLISHED_READ_MOVED', 'SOMETHING_NEW']) {
    assert.strictEqual(writeOutcome(sdkError(code, 'not proof')), 'unknown', code);
  }
});

// A filesystem error has a string `code` too. The SDK raises one when it persists its workspace AFTER the server committed the change set,
// so a write that failed with ENOSPC may have landed whole — "has a string code" must never read as "wrote nothing".
test('writeOutcome: a filesystem error (a string code of its own) is UNKNOWN, and so is a plain error wearing an SDK refusal\'s code', () => {
  for (const code of ['ENOSPC', 'EACCES', 'EPERM', 'EBUSY', 'EMFILE', 'ENOENT', 'EIO']) {
    const error = Object.assign(new Error(`${code}: the workspace could not be written`), { code, errno: -1, syscall: 'write' });
    assert.strictEqual(writeOutcome(error), 'unknown', code);
  }
  assert.strictEqual(writeOutcome(Object.assign(new Error('looks typed'), { code: 'VALIDATION_ERROR' })), 'unknown', 'only an SdkError counts: the code alone is not the proof');
  assert.strictEqual(writeOutcome(Object.assign(new Error('looks like a 4xx'), { code: 'CONNECTION_ERROR', statusCode: 400 })), 'unknown');
});

test('genPagesOfSiteMap: the pages an app\'s navigation names, once each, in order, with the navigation TITLE', () => {
  const siteMap = { areas: [
    { id: 'a1', groups: [{ id: 'g1', subAreas: [{ type: 'Entity', entity: 'account', title: 'Accounts' }, { type: 'GenPage', genPageId: 'P1', title: 'One' }] }] },
    { id: 'a2', groups: [{ id: 'g2', subAreas: [{ type: 'GenPage', genPageId: 'p1', title: 'One again' }, { type: 'GenPage', genPageId: 'P2', title: 'Two' }, { type: 'GenPage', title: 'headless' }] }] },
  ] };
  assert.deepStrictEqual(genPagesOfSiteMap(siteMap), [{ pageId: 'P1', name: 'One' }, { pageId: 'P2', name: 'Two' }]);
  assert.deepStrictEqual(genPagesOfSiteMap(undefined), []);
  assert.deepStrictEqual(genPagesOfSiteMap({ areas: [{ groups: [{}] }, {}] }), []);
});

test('promptTranscript / configJson / pageFolderFiles: the files of a downloaded page folder, in the layout a rebuild reads back', () => {
  const user = (message) => ({ sender: 'user', message });
  assert.strictEqual(promptTranscript({ conversation: [user('Show an overview'), { sender: 'agent', message: 'Done' }] }), 'Show an overview', 'one prompt is bare');
  assert.strictEqual(promptTranscript({ conversation: [user('Show an overview'), { sender: 'agent', message: 'Done' }, user('Add a chart')] }),
    'Conversation with 2 prompts:\r\n1. Show an overview\r\n2. Add a chart');
  assert.strictEqual(promptTranscript({ conversation: [], firstPrompt: 'Only the first' }), 'Only the first');
  assert.strictEqual(promptTranscript({ conversation: [] }), undefined, 'a page with no prompt has no prompt.txt — absent, not empty');
  assert.strictEqual(promptTranscript(undefined), undefined);

  const page = { source: 'export default 1;', dataSources: ['account'], model: '', actionBindings: [{ a: 1 }], conversation: [user('p')], bag: { configKeys: ['dataSources', 'model', 'actionBindings'] } };
  assert.strictEqual(configJson(page), '{"dataSources":["account"],"model":"","actionBindings":[{"a":1}]}', 'the keys in the order the page had them');
  assert.strictEqual(configJson({ dataSources: undefined }), '{"dataSources":[]}', 'a page created by the SDK in this run: the SDK\'s own order, absent keys left out');
  assert.strictEqual(configJson({ dataSources: ['a'], bag: { configKeys: ['dataSources', 'extra'], config: { extra: 5 } } }), '{"dataSources":["a"],"extra":5}', 'a key the SDK does not model keeps its value');
  assert.deepStrictEqual(pageFolderFiles(page), {
    'page.tsx': 'export default 1;',
    'config.json': '{"dataSources":["account"],"model":"","actionBindings":[{"a":1}]}',
    'prompt.txt': 'p',
  });
  assert.deepStrictEqual(Object.keys(pageFolderFiles({ source: 's', conversation: [] })), ['page.tsx', 'config.json']);
});

// ── CREATE ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('create: mints the id, writes ONE change set, publishes with verification, and answers the id, the name and the publish state', async () => {
  const sdk = new FakeSdk();
  const out = await backend(sdk).create({ name: 'Overview', source: 'export default 1;', dataSources: 'Account, contact', model: 'gpt-4.1', prompt: 'Build it', agentMessage: 'Done' });
  assert.strictEqual(out.pageId, ID, 'the minted id is lower-cased');
  assert.strictEqual(out.name, 'Overview');
  assert.deepStrictEqual(out.publish, { kind: 'verified', detail: '' });
  assert.deepStrictEqual(out.warnings, []);
  assert.deepStrictEqual(sdk.of('createArtifact')[0].args, ['genPage', {
    id: ID, name: 'Overview', source: 'export default 1;', dataSources: ['account', 'contact'], model: 'gpt-4.1',
    newTurn: { prompt: 'Build it', agentMessage: 'Done' },
  }]);
  assert.strictEqual(sdk.count('pushArtifact'), 1, 'one atomic change set');
  assert.deepStrictEqual(sdk.of('publishArtifact')[0].args, ['genPage', ID, { verify: true }]);
  assert.strictEqual(sdk.pages.get(ID).source, 'export default 1;');
  assert.strictEqual(sdk.count('fetchArtifact'), 0, 'a create that was answered reads nothing');
});

test('create: the name, prompt and agent message default to the words this plugin has always recorded; a supplied empty reply records none', async () => {
  const sdk = new FakeSdk();
  await backend(sdk).create({ source: 'x' });
  const [, def] = sdk.of('createArtifact')[0].args;
  assert.strictEqual(def.name, 'Generative page');
  assert.deepStrictEqual(def.newTurn, { prompt: 'Generative page Generative page', agentMessage: 'Authored by app-builder' });
  assert.deepStrictEqual(def.dataSources, []);
  assert.ok(!('model' in def), 'no model is sent when none was given');

  const silent = new FakeSdk();
  await backend(silent).create({ name: 'Named', source: 'x', prompt: '  ', agentMessage: '' });
  assert.deepStrictEqual(silent.of('createArtifact')[0].args[1].newTurn, { prompt: 'Generative page Named' }, 'a blank prompt is defaulted; an empty reply is a turn with no reply');
});

test('create: the bytes sent are the bytes given — a BOM is dropped, nothing is appended — and bytes that are not UTF-8 are refused before the SDK is touched', async () => {
  const sdk = new FakeSdk();
  await backend(sdk).create({ name: 'P', source: Buffer.from('\uFEFFexport default 1;\r\n', 'utf8') });
  assert.strictEqual(sdk.of('createArtifact')[0].args[1].source, 'export default 1;\r\n');

  const refused = new FakeSdk();
  await assert.rejects(backend(refused).create({ name: 'P', source: Buffer.from([0x61, 0xff]) }), (e) => e.code === 'GENPAGE_SOURCE_NOT_UTF8');
  assert.strictEqual(refused.calls.length, 0, 'nothing was sent or read');
});

test('create: connector and action bindings are bare JSON arrays, as config.json holds them; anything else is refused before the SDK is touched', async () => {
  const sdk = new FakeSdk();
  await backend(sdk).create({ name: 'P', source: 'x', connectorBindings: [{ c: 1 }], actionBindings: [] });
  const [, def] = sdk.of('createArtifact')[0].args;
  assert.deepStrictEqual(def.connectorBindings, [{ c: 1 }]);
  assert.deepStrictEqual(def.actionBindings, [], 'an empty list is still a list the page carries');

  const refused = new FakeSdk();
  await assert.rejects(backend(refused).create({ name: 'P', source: 'x', actionBindings: { a: 1 } }), (e) => e.code === 'GENPAGE_BINDING_INVALID');
  assert.strictEqual(refused.calls.length, 0);
});

test('create: an answer that is LOST is settled by READING the minted id — the page is there, so it is published and never sent again', async () => {
  const sdk = new FakeSdk().script('push', { lose: reset() });
  const out = await backend(sdk).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(sdk.count('pushArtifact'), 1, 'it landed, so there is nothing to send again');
  assert.deepStrictEqual(sdk.of('fetchArtifact').map((c) => [c.args[1], c.args[2]]), [[ID, { overwrite: true }]], 'the read is of the minted id, from the server');
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /answer to creating page "P" was lost.*showed that it had been written/s);
});

// Off (what this attempt compiled left out of what the page may hold): what was just compiled, by another compiler or over other columns, is taken for someone's change.
test('create: a page met under the id holds the recorded compiled output, or the one this very attempt compiled', async () => {
  const turnBindings = { get: async () => null, bind: async (id, record) => record };
  const create = (sdk) => backend(sdk, { turnBindings, turnCompilerIdentity: 'test compiler' }).create({ name: 'P', source: 'src', prompt: 'p', pageId: ID, turnId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301', compiledSent: 'a'.repeat(64) });
  const output = (text) => ({ status: 'available', data: Buffer.from(text).toString('base64') });
  for (const [holds, adopted] of [['mine', true], ['theirs', false]]) {
    const sdk = new FakeSdk().script('push', { lose: reset() });
    sdk.preparePush = async () => ({ payload: { files: [{ name: 'src/pages/page.compiled', content: output('mine') }] } });
    const read = sdk.fetchArtifact.bind(sdk);
    sdk.fetchArtifact = async (...args) => { const page = await read(...args); return { ...page, bag: { ...page.bag, output: output(holds) } }; };
    if (adopted) assert.strictEqual((await create(sdk)).pageId, ID);
    else await assert.rejects(create(sdk), (e) => e.code === 'deployed-changed' && e.differing.join() === 'compiled output');
    assert.strictEqual(sdk.count('publishArtifact'), adopted ? 1 : 0, holds);
  }
  const found = seeded({ name: 'P', source: 'src' });
  await assert.rejects(create(found), (e) => e.code === 'deployed-changed' && e.differing.join() === 'compiled output');
  assert.deepStrictEqual([found.count('pushArtifact'), found.count('publishArtifact')], [0, 0]);
});

test('create: a send that NEVER ARRIVED leaves no page, so it is sent ONCE more — under the SAME id, from the same working copy', async () => {
  const sdk = new FakeSdk().script('push', { drop: reset() }, 'commit');
  const out = await backend(sdk).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(sdk.count('pushArtifact'), 2);
  assert.strictEqual(sdk.count('createArtifact'), 1, 'the working copy is kept, so the same id and the same turn go again');
  assert.deepStrictEqual(sdk.of('pushArtifact').map((c) => c.args[1]), [ID, ID]);
  assert.strictEqual(sdk.pages.size, 1, 'exactly one page exists');
  assert.strictEqual(sdk.count('publishArtifact'), 1);
});

test('create: two sends that both left no usable answer end in an error that says the outcome is UNKNOWN — never a third send', async () => {
  const sdk = new FakeSdk().script('push', { drop: reset() }, { drop: reset() }, 'commit');
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => {
    assert.strictEqual(e.outcome, 'unknown');
    assert.strictEqual(e.pageId, ID, 'the id is there to look for');
    assert.strictEqual(e.transient, false, 'the build must not re-run a create whose outcome is unknown');
    assert.match(e.message, /sent twice/);
    assert.match(e.message, new RegExp(ID));
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 2, 'a third send is never offered');
  assert.strictEqual(sdk.count('publishArtifact'), 0);
});

test('create: a replay the SDK REPORTS as ARTIFACT_ALREADY_EXISTS means the first send landed after all — it is read and used, not retried', async () => {
  // The first send's answer is lost and the read after it finds nothing yet; by the time the resend arrives the first has landed.
  const late = (s, id) => {
    s.commit('genPage', id);
    return { type: 'genPage', id, saved: false, error: sdkError('ARTIFACT_ALREADY_EXISTS', 'the page already exists') };
  };
  const sdk = new FakeSdk().script('push', { drop: reset() }, late);
  const out = await backend(sdk).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(sdk.count('pushArtifact'), 2);
  assert.strictEqual(sdk.pages.size, 1);
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /was lost/);
});

test('create: a collision that finds NO page when read is reported as unknown, not as success', async () => {
  const exists = { report: { saved: false, error: sdkError('ARTIFACT_ALREADY_EXISTS', 'exists') } };
  const sdk = new FakeSdk().script('push', exists);
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => e.outcome === 'unknown' && e.pageId === ID && /already exists, but no page .* can be read/.test(e.message));
  assert.strictEqual(sdk.count('pushArtifact'), 1, 'a collision is not answered with another send when the page cannot be read');
  assert.strictEqual(sdk.count('publishArtifact'), 0);
});

test('create: a page found under the minted id with ANOTHER source was changed after it landed — reported, not published', async () => {
  const sdk = new FakeSdk()
    .script('push', { lose: reset() })
    .script('fetch', (s, type, id) => { s.pages.get(id).source = 'edited by someone else'; });
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => e.code === 'GENPAGE_CREATE_DIVERGED' && e.outcome === 'unknown' && e.pageId === ID && e.transient === false);
  assert.strictEqual(sdk.count('publishArtifact'), 0);
  assert.strictEqual(sdk.count('pushArtifact'), 1);
});

test('create: an unknown outcome whose read FAILS too is reported with the id to look for, and is not sent again', async () => {
  const sdk = new FakeSdk().script('push', { lose: reset() }).script('fetch', new Error('the read timed out'));
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => {
    assert.strictEqual(e.outcome, 'unknown');
    assert.strictEqual(e.pageId, ID);
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /the read timed out/);
    assert.match(e.message, /Look for page 11111111/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 1);
});

test('create: an SDK refusal BEFORE the write (the page does not compile) is reported with the SDK\'s code and message, writes nothing and is not retried', async () => {
  const sdk = new FakeSdk();
  sdk.createError = sdkError('VALIDATION_ERROR', 'Generative page source does not compile: 1:5 Unexpected token');
  await assert.rejects(backend(sdk).create({ name: 'Broken', source: 'export default (' }), (e) => {
    assert.strictEqual(e.code, 'VALIDATION_ERROR', 'the SDK\'s own code');
    assert.strictEqual(e.outcome, 'nothing');
    assert.strictEqual(e.transient, false, 'the build\'s transient-halt re-run reads this and must never resend');
    assert.match(e.message, /"Broken" was not created \(nothing was written\)/);
    assert.match(e.message, /does not compile: 1:5 Unexpected token/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 0);
  assert.strictEqual(sdk.count('fetchArtifact'), 0, 'a failure whose outcome is known reads nothing');
});

test('create: a 4xx from the server is a KNOWN failure — reported, nothing was written, not read and not retried', async () => {
  const sdk = new FakeSdk().script('push', { drop: connectionError(400, 'Bad request: the table does not exist') }, 'commit');
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => e.outcome === 'nothing' && e.transient === false && /the table does not exist/.test(e.message));
  assert.strictEqual(sdk.count('pushArtifact'), 1);
  assert.strictEqual(sdk.count('fetchArtifact'), 0);
});

test('create: every way the outcome can be unknown (reset, 5xx from an intermediary, an answer the SDK cannot account for, a non-SDK error) is settled by reading', async () => {
  for (const failure of [connectionError(0, 'reset'), connectionError(503, 'unavailable'), connectionError(502, 'bad gateway'), connectionError(200, 'cannot be confirmed: 1 result for 3 operations'), new Error('socket hang up')]) {
    const sdk = new FakeSdk().script('push', { lose: failure });
    const out = await backend(sdk).create({ name: 'P', source: 'src' });
    assert.strictEqual(out.pageId, ID, String(failure.message));
    assert.strictEqual(sdk.count('fetchArtifact'), 1, `${failure.message}: the page was read`);
    assert.strictEqual(sdk.count('pushArtifact'), 1, `${failure.message}: it landed, so it was not sent again`);
  }
});

test('create: a publish that FAILS after the write is RETURNED, with the page id — the caller must still record that the page exists', async () => {
  const sdk = new FakeSdk().script('publish', new Error('PublishXml answered 500'));
  const out = await backend(sdk).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(out.publish.kind, 'failed');
  assert.match(out.publish.detail, /PublishXml answered 500/);

  const refused = new FakeSdk().script('publish', { publish: { kind: 'failed', error: new Error('the publish was refused') } });
  const answered = await backend(refused).create({ name: 'P', source: 'src' });
  assert.strictEqual(answered.publish.kind, 'failed');
  assert.match(answered.publish.detail, /the publish was refused/);
});

// The SDK answers `unknown` for a publish whose answer was lost. Handed on as it is, it reads as neither a failure nor a publish, and a caller that asks only for
// `failed` - the build, the upload, a placement - would go on as if the page or the app were live.
test('a publish the SDK cannot account for is handed on as a failed one, for a page and for the app a page is placed in', async () => {
  for (const publish of [{ kind: 'unknown', error: new Error('the answer was lost') }, { kind: 'unknown' }, {}]) {
    const out = await backend(new FakeSdk().script('publish', { shipped: false, publish })).create({ name: 'P', source: 'src' });
    assert.deepStrictEqual([out.pageId, out.publish.kind], [ID, 'failed']);
    assert.match(out.publish.detail, publish.error ? /the answer was lost/ : /does not say whether it was published/);
    assert.strictEqual(out.publish.cause, publish.error);
  }
  for (const kind of ['submitted', 'verified', 'unverifiable']) {
    const out = await backend(new FakeSdk().script('publish', { publish: { kind } })).create({ name: 'P', source: 'src' });
    assert.strictEqual(out.publish.kind, kind);
  }
});

test('a prompt and an agent message are values, not command text: quotes, line breaks, %VAR%, &, |, $(…) and non-ASCII reach the turn verbatim — create and update', async () => {
  const prompt = 'Conversation with 2 prompts:\r\n1. "Quote" & `tick` | $(whoami) %PATH% 東京 \'single\'\r\n2. line\n\n';
  const reply = '  indented reply — “curly”\nwith a final newline\n';
  const created = new FakeSdk();
  await backend(created).create({ name: 'P', source: 'x', prompt, agentMessage: reply });
  assert.deepStrictEqual(created.of('createArtifact')[0].args[1].newTurn, { prompt, agentMessage: reply }, 'not trimmed, not escaped');
  const updated = seeded();
  await backend(updated).update(ID, { source: 'new', prompt, agentMessage: reply });
  const turnCall = updated.of('addElement').pop().args[3];
  assert.deepStrictEqual(withoutTurnId(turnCall), { newTurn: { prompt, agentMessage: reply } });
  assert.match(turnCall.newTurn.id, GUID, 'and the turn carries the identity of its messages');
  assert.deepStrictEqual(updated.pages.get(ID).conversation.slice(-2).map((m) => m.message), [prompt, reply]);
});

test('create: a publish that cannot be PROVEN is a warning, not an error', async () => {
  const sdk = new FakeSdk().script('publish', { publish: { kind: 'unverifiable', reason: 'the published projection does not show the page yet' } });
  const out = await backend(sdk).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.publish.kind, 'unverifiable');
  assert.match(out.warnings.join('\n'), /saved and published, but the published copy could not be read back.*does not show the page yet/s);
});

// ── CREATE: what a failed send proves — and what it does not ──────────────────────────────────────────────────────────

// The SDK persists its workspace once the change set has committed, and a disk that fills up then raises ENOSPC from pushArtifact for a page the server already holds
// whole. An error with a string `code` was read as an SDK refusal ("nothing was written") and reported with no page id.
test('create: a filesystem error AFTER the change set committed (ENOSPC) is settled by reading the id — the page is there, so it is published, never "nothing was written"', async () => {
  const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', errno: -28, syscall: 'write' });
  const sdk = new FakeSdk().script('push', { lose: full });
  const out = await backend(sdk).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(sdk.count('pushArtifact'), 1, 'it landed, so it is not sent again');
  assert.deepStrictEqual(sdk.of('fetchArtifact').map((c) => c.args[1]), [ID], 'the minted id was read');
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /ENOSPC/);
});

test('create: a filesystem error whose read also fails is UNKNOWN and keeps the page id — it used to be "nothing written" with no id', async () => {
  for (const code of ['ENOSPC', 'EACCES', 'EPERM', 'EIO']) {
    const error = Object.assign(new Error(`${code}: the workspace could not be written`), { code });
    const sdk = new FakeSdk().script('push', { lose: error }).script('fetch', new Error('the read timed out'));
    await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => {
      assert.strictEqual(e.outcome, 'unknown', code);
      assert.strictEqual(e.pageId, ID, `${code}: the page id is kept, so it can be looked for`);
      assert.strictEqual(e.code, code, 'and the error it came from');
      assert.strictEqual(e.transient, false);
      return true;
    });
    assert.strictEqual(sdk.count('pushArtifact'), 1);
  }
});

test('create: a plain error that merely carries an SDK refusal\'s code is not one — the page is read, not reported as unwritten', async () => {
  const imposter = Object.assign(new Error('looks like a refusal'), { code: 'VALIDATION_ERROR' });
  const sdk = new FakeSdk().script('push', { lose: imposter });
  const out = await backend(sdk).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID, 'it was written, and was found by reading it');
  assert.strictEqual(sdk.count('fetchArtifact'), 1);
});

// A send that got no usable answer is still in flight as far as anything here can tell. A resend that is then REFUSED (a 4xx) is a known failure of the
// resend only — it says nothing about the first, which can reach the service after the read that found no page.
test('create: a refused RESEND does not erase an unknown first send — the page is not there yet, so the outcome is UNKNOWN and carries the id', async () => {
  const sdk = new FakeSdk().script('push', { drop: reset() }, { drop: connectionError(429, 'Too many requests') });
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => {
    assert.strictEqual(e.outcome, 'unknown', 'not "nothing was written": the first send may still land');
    assert.strictEqual(e.pageId, ID);
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /outcome of creating it is unknown/);
    assert.match(e.message, /429/, 'the refusal is named');
    assert.match(e.message, /ECONNRESET/, 'and so is the send it says nothing about');
    assert.match(e.message, new RegExp(`Look for page ${ID}`));
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 2, 'never a third send');
  assert.strictEqual(sdk.count('fetchArtifact'), 2, 'the page was read again after the refusal: that read is what could still have settled it');
  assert.strictEqual(sdk.count('publishArtifact'), 0);
});

test('create: a refused RESEND while the first send lands late — the page is found by the read that follows the refusal, adopted and published', async () => {
  // The first request commits while the resend is being refused: the server holds the whole page, and the resend's own answer is a 429.
  const landsMeanwhile = (s, id) => {
    s.commit('genPage', id);
    throw connectionError(429, 'Too many requests');
  };
  const sdk = new FakeSdk().script('push', { drop: reset() }, landsMeanwhile);
  const out = await backend(sdk).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(sdk.pages.size, 1, 'one page');
  assert.strictEqual(sdk.count('pushArtifact'), 2);
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /was lost.*a later send was refused: .*429.*had been written/s);
});

test('create: a refusal of the FIRST send is the one case where the refusal settles it — nothing was sent before it, so nothing was written, and no id is claimed', async () => {
  // A 4xx that is not a throttle: the service looked at the request and refused it. (A throttle is waited out and sent again: the tests below.)
  const sdk = new FakeSdk().script('push', { drop: connectionError(403, 'Forbidden') });
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => {
    assert.strictEqual(e.outcome, 'nothing');
    assert.strictEqual(e.pageId, undefined, 'there is no page to look for');
    assert.strictEqual(e.transient, false);
    return true;
  });
  assert.strictEqual(sdk.count('fetchArtifact'), 0);
});

// ── A write the service refuses with a throttle (HTTP 429) ─────────────────────────────────────────────────────────────
// A 429 is the service declining to START the request, so nothing in the atomic change set committed; and the page's id (a create) and the turn's identity (an update) are minted before the first send, so even a
// refused request that had somehow been processed would meet itself on the id, and be rolled back whole. So a first send that is refused with a throttle is waited out — the schedule of every other throttled
// write (the HTTP client's: 1 s, 2 s, 4 s, 8 s, 8 s, and what the answer's Retry-After asks) — and sent again, as many as six sends in all. Each send of an update goes through the SDK's own version check again,
// so a page that someone changed during the wait is refused, never overwritten. What outlasts the wait is not final: nothing was written, so the build may run again. A refusal that is not a throttle — or
// is the answer to a send while an earlier one is still open — settles what it always did (the tests above).
const pausing = () => {
  const slept = [];
  return { slept, deps: { sleep: async (ms) => { slept.push(ms); }, random: () => 0 } };
};
const throttled = (note = 'Too many requests.') => ({ drop: connectionError(429, note) });

test('create: a first send refused with a throttle (429) wrote nothing — it waits as the schedule says and sends again: the page is created once, and nothing is read', async () => {
  const sdk = new FakeSdk().script('push', throttled(), throttled(), 'commit');
  const { slept, deps } = pausing();
  const out = await backend(sdk, deps).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID);
  assert.deepStrictEqual(slept, [1000, 2000], 'the schedule of every other throttled write');
  assert.strictEqual(sdk.count('pushArtifact'), 3);
  assert.strictEqual(sdk.count('fetchArtifact'), 0, 'a refusal that proves nothing was written needs no read to settle it');
  assert.strictEqual(sdk.pages.size, 1, 'one page, under the id minted before the first send');
  assert.deepStrictEqual(new Set(sdk.of('createArtifact').map((c) => c.args[1].id)), new Set([ID]));
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.deepStrictEqual(out.warnings, ['the service throttled the write of generative page "P" (HTTP 429) 2 times: a refused request writes nothing, so it was sent again after waiting 1 s, 2 s, and written once'], 'the result says why it was slow');
});

test('create: a throttle that outlasts the waits is not final — nothing was written, the error says so and reads as the service\'s to say: six sends in all, the schedule\'s five waits, no read', async () => {
  const { isTransientHalt } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
  const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const { retryPolicyFor } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
  const sdk = new FakeSdk().script('push', ...Array.from({ length: 6 }, () => throttled('Too many requests, try again later')), 'commit');
  const { slept, deps } = pausing();
  await assert.rejects(backend(sdk, deps).create({ name: 'SQL Timeouts', source: 'src' }), (e) => {
    assert.strictEqual(e.outcome, 'nothing');
    assert.strictEqual(e.pageId, undefined, 'there is no page to look for');
    assert.notStrictEqual(e.transient, false, 'not marked: a run again cannot send anything twice, because nothing was written');
    assert.match(e.message, /"SQL Timeouts" was not created \(nothing was written\)/);
    assert.match(e.message, /429/);
    assert.match(e.message, /throttle/i);
    assert.strictEqual(e.cause.statusCode, 429, 'the failure itself is the cause, which is what the build decides from');
    assert.strictEqual(isTransientHalt(e), true);
    assert.strictEqual(isTransientHalt(new BuildHalt(`pages failed: ${e.message}`, { phase: 'pages', code: 'sdk-error', cause: e, retry: retryPolicyFor(e) })), true, 'as the runner wraps it');
    return true;
  });
  assert.deepStrictEqual(slept, [1000, 2000, 4000, 8000, 8000]);
  assert.strictEqual(sdk.count('pushArtifact'), 6, 'a seventh is never sent');
  assert.strictEqual(sdk.count('fetchArtifact'), 0);
  assert.strictEqual(sdk.pages.size, 0);
});

test('create: after a throttle the next send is judged as any first send is — a refusal that is not a throttle settles it, an unknown outcome is read for', async () => {
  const refused = new FakeSdk().script('push', throttled(), { drop: connectionError(403, 'Forbidden') }, 'commit');
  const { slept, deps } = pausing();
  await assert.rejects(backend(refused, deps).create({ name: 'P', source: 'src' }), (e) => e.outcome === 'nothing' && e.transient === false && /Forbidden/.test(e.message));
  assert.deepStrictEqual(slept, [1000]);
  assert.strictEqual(refused.count('pushArtifact'), 2);
  assert.strictEqual(refused.count('fetchArtifact'), 0);

  // The throttle is not an open send, so the resend after an unknown outcome still comes once, after the read: three sends in all, never a fourth.
  const lost = new FakeSdk().script('push', throttled(), { drop: reset() }, 'commit');
  const again = pausing();
  const out = await backend(lost, again.deps).create({ name: 'P', source: 'src' });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(lost.count('pushArtifact'), 3);
  assert.strictEqual(lost.count('fetchArtifact'), 1, 'the page was read once, for the answer that was lost');
  assert.strictEqual(lost.pages.size, 1);
  assert.deepStrictEqual(again.slept, [1000], 'the resend after an unknown outcome is not waited for');

  const twice = new FakeSdk().script('push', throttled(), { drop: reset() }, { drop: reset() }, 'commit');
  await assert.rejects(backend(twice, pausing().deps).create({ name: 'P', source: 'src' }), (e) => e.outcome === 'unknown' && e.transient === false && /was sent twice and neither answer could be used/.test(e.message));
  assert.strictEqual(twice.count('pushArtifact'), 3, 'one refused, two that got no answer: never a fourth');
});

test('create (resumed): a throttle on the first send is not waited out — an earlier request is still open, and a refusal of this send says nothing about it', async () => {
  const sdk = new FakeSdk().script('push', throttled(), 'commit');
  const { slept, deps } = pausing();
  await assert.rejects(backend(sdk, deps).create({ name: 'P', source: 'src', pageId: ID }), (e) => e.outcome === 'unknown' && e.transient === false && e.pageId === ID);
  assert.deepStrictEqual(slept, []);
  assert.strictEqual(sdk.count('pushArtifact'), 1, 'it was not sent again');
});

test('create: a backend that is disposed while a throttle is waited out sends nothing after it', async () => {
  const sdk = new FakeSdk().script('push', throttled(), 'commit');
  // A lent SDK keeps its workspace somewhere dispose() cannot close, so it gives the operation under way (this one: it is asleep inside dispose) the time to end; here, a moment.
  const genpage = backend(sdk, { sleep: async () => { await genpage.dispose(); }, random: () => 0, drainMs: 10 });
  await assert.rejects(genpage.create({ name: 'P', source: 'src' }), (e) => e.code === 'GENPAGE_BACKEND_CLOSED' && e.transient === false);
  assert.strictEqual(sdk.count('pushArtifact'), 1);
});

test('update: a send refused with a throttle (429) wrote nothing — it waits and sends again; the turn is recorded once and the page is read only for its baseline', async () => {
  const sdk = seeded().script('push', throttled(), throttled(), 'commit');
  const { slept, deps } = pausing();
  const out = await backend(sdk, deps).update(ID, { source: 'new', prompt: 'Change it', agentMessage: 'Changed' });
  assert.deepStrictEqual(slept, [1000, 2000]);
  assert.strictEqual(sdk.count('pushArtifact'), 3);
  assert.strictEqual(sdk.count('fetchArtifact'), 1, 'the baseline: nothing was written, so there is nothing to settle by reading');
  assert.strictEqual(sdk.pages.get(ID).source, 'new');
  assert.deepStrictEqual(sdk.pages.get(ID).conversation.map((m) => m.message), ['first prompt', 'first reply', 'Change it', 'Changed'], 'the turn is recorded once');
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.strictEqual(out.warnings.length, 1);
  assert.match(out.warnings[0], /^the service throttled the write of generative page "[^"]*" \([0-9a-f-]{36}\) \(HTTP 429\) 2 times: a refused request writes nothing, so it was sent again after waiting 1 s, 2 s, and written once$/, 'the result says why it was slow');
});

test('update: a page someone changed while the throttle was waited out is refused by the SDK\'s version check on the next send — nothing is written over it', async () => {
  const conflict = { report: { saved: false, error: sdkError('VERSION_CONFLICT', 'Version conflict (412)') } };
  const sdk = seeded().script('push', throttled(), conflict, 'commit');
  const { slept, deps } = pausing();
  await assert.rejects(backend(sdk, deps).update(ID, { source: 'new', caller: 'build' }), (e) => {
    assert.strictEqual(e.code, 'VERSION_CONFLICT');
    assert.strictEqual(e.outcome, 'nothing');
    assert.strictEqual(e.transient, false, 'a page someone else changed is not run again by the build: the next run reads it first');
    assert.match(e.message, /changed by someone else after it was read, and nothing was written/);
    return true;
  });
  assert.deepStrictEqual(slept, [1000]);
  assert.strictEqual(sdk.count('pushArtifact'), 2, 'the resend was the SDK\'s to refuse, and it did');
  assert.strictEqual(sdk.pages.get(ID).source, deployed().source, 'the page is as it was');
});

test('update: a throttle that outlasts the waits is not final either — nothing was written, and it reads as the service\'s to say', async () => {
  const { isTransientHalt } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
  const sdk = seeded({ name: 'Concurrent Deletes' }).script('push', ...Array.from({ length: 6 }, () => throttled('Too many requests, try again later')), 'commit');
  const { slept, deps } = pausing();
  await assert.rejects(backend(sdk, deps).update(ID, { source: 'new' }), (e) => {
    assert.strictEqual(e.outcome, 'nothing');
    assert.strictEqual(e.pageId, ID);
    assert.notStrictEqual(e.transient, false);
    assert.match(e.message, /failed and wrote nothing/);
    assert.match(e.message, /429/);
    assert.strictEqual(isTransientHalt(e), true);
    return true;
  });
  assert.deepStrictEqual(slept, [1000, 2000, 4000, 8000, 8000]);
  assert.strictEqual(sdk.count('pushArtifact'), 6);
  assert.strictEqual(sdk.pages.get(ID).source, deployed().source, 'the page is as it was');
  assert.strictEqual(sdk.count('publishArtifact'), 0);
});

test('update: after a throttle the next send is judged as any first send is — an unknown outcome is read for, and the resend after it is still once', async () => {
  const sdk = seeded().script('push', throttled(), { drop: reset() }, 'commit');
  const { slept, deps } = pausing();
  const out = await backend(sdk, deps).update(ID, { source: 'new', prompt: 'Change it', agentMessage: 'Changed' });
  assert.deepStrictEqual(slept, [1000]);
  assert.strictEqual(sdk.count('pushArtifact'), 3);
  assert.strictEqual(sdk.count('fetchArtifact'), 2, 'the baseline, then the read for the answer that was lost');
  assert.deepStrictEqual(sdk.pages.get(ID).conversation.map((m) => m.message), ['first prompt', 'first reply', 'Change it', 'Changed'], 'the turn is recorded once, not twice');
  assert.strictEqual(out.warnings.length, 1);
  assert.match(out.warnings[0], /^the service throttled the write of generative page .* \(HTTP 429\) once: .* after waiting 1 s, and written once$/);
});

// The SDK reports a refused request as a typed error that carries the status and the body of the answer, and not its headers — so the `Retry-After` of a throttle is lost on the way up. The backend listens to the answers of
// the one request that writes a page (`postRaw`, the `$batch`) as they pass, and keeps the longest wait a refused one asked for; the client is otherwise left as it is.
test('watchThrottles: the wait a refused $batch asks for is heard — in the answer\'s headers or in a refused part\'s own — and the answer is passed on as it came', async () => {
  const { watchThrottles } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const NOW = Date.parse('2026-09-30T10:00:00Z');
  const multipart = (...operations) => ['--batchresponse_1', 'Content-Type: multipart/mixed; boundary=changesetresponse_1', '', ...operations.flatMap((operation) => ['--changesetresponse_1', 'Content-Type: application/http', '', operation, '']), '--changesetresponse_1--', '--batchresponse_1--', ''].join('\r\n');
  const cases = [
    ['a throttle with its Retry-After in seconds', { status: 429, headers: { 'retry-after': '7' }, body: '{}' }, [7000]],
    ['the header name in any case', { status: 429, headers: { 'Retry-After': '7' }, body: '{}' }, [7000]],
    ['a gateway answer with an HTTP date', { status: 503, headers: { 'retry-after': 'Wed, 30 Sep 2026 10:00:20 GMT' }, body: '' }, [20000]],
    ['a wait longer than the HTTP client\'s cap, which is the budget\'s to judge and so is heard whole', { status: 429, headers: { 'retry-after': '600' }, body: '{}' }, [600000]],
    ['the wait in a refused part\'s own headers', { status: 429, headers: {}, body: multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 30\r\nContent-Type: application/json') }, [30000]],
    ['the longer of the answer\'s wait and the part\'s', { status: 429, headers: { 'retry-after': '50' }, body: multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 10') }, [50000]],
    ['the wait of a refused part in an envelope that is not complete — another part is cut off in its status line — is not heard', { status: 429, headers: {}, body: multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 30', 'HTTP/1.1 20') }, []],
    ['a throttle that asks for nothing', { status: 429, headers: {}, body: '{}' }, []],
    ['a value that is no wait', { status: 429, headers: { 'retry-after': 'soon' }, body: '{}' }, []],
    ['an answer that was not refused', { status: 200, headers: { 'retry-after': '7' }, body: '' }, []],
    ['a refusal that is no request to try again later', { status: 400, headers: { 'retry-after': '7' }, body: '{}' }, []],
    ['an answer with no headers at all', { status: 503, body: 'gateway' }, []],
  ];
  for (const [what, answer, want] of cases) {
    const heard = [];
    const sent = [];
    const client = { get: async () => ({ status: 200, headers: {}, body: 'read' }), postRaw: async (...args) => { sent.push(args); return answer; }, patchRaw: async () => ({ status: 204, headers: {}, body: '' }) };
    const original = client.postRaw;
    const watched = watchThrottles(client, (ms) => heard.push(ms), () => NOW);
    const options = { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1' } };
    assert.strictEqual(await watched.postRaw('https://contoso.crm.dynamics.com/api/data/v9.0/$batch', 'body', options), answer, `${what}: the answer is the client's own`);
    assert.deepStrictEqual(sent, [['https://contoso.crm.dynamics.com/api/data/v9.0/$batch', 'body', options]], `${what}: the request is passed on as it is`);
    assert.deepStrictEqual(heard, want, what);
    assert.strictEqual(client.postRaw, original, `${what}: the client itself is not changed`);
    assert.strictEqual((await watched.get('https://contoso.crm.dynamics.com/x')).body, 'read', `${what}: every other request is the client's`);
    assert.strictEqual(typeof watched.patchRaw, 'function');
  }

  // Only the `$batch` is listened to: a read that is throttled is the client's own to wait for, and a client that cannot write a page atomically is left as it is.
  const heard = [];
  const reads = watchThrottles({ get: async () => ({ status: 429, headers: { 'retry-after': '9' }, body: '' }), postRaw: async () => ({ status: 204, headers: {}, body: '' }) }, (ms) => heard.push(ms));
  await reads.get('https://contoso.crm.dynamics.com/x');
  assert.deepStrictEqual(heard, []);
  const bare = { get: async () => ({ status: 200, headers: {}, body: '' }) };
  assert.strictEqual(watchThrottles(bare, (ms) => heard.push(ms)), bare);
  assert.strictEqual(watchThrottles(undefined, () => {}), undefined);

  // A request that fails in transport raises what it raised.
  const failing = watchThrottles({ postRaw: async () => { throw new Error('Request failed: read ECONNRESET'); } }, (ms) => heard.push(ms));
  await assert.rejects(failing.postRaw('https://contoso.crm.dynamics.com/api/data/v9.0/$batch', 'body', {}), /ECONNRESET/);
  assert.deepStrictEqual(heard, []);
});

// A change set the service refuses AS A WHOLE is answered HTTP 200 with the one part that failed, and the SDK reports it as an answer it cannot account for (status 200, "cannot be confirmed"), which says nothing of why. The wrapper reads
// the parts with the parser the HTTP client reads the same envelopes with, and says what a COMPLETE answer proves: every part one refusal — a 400, 403 or 404, which no send can change, or a 429, which a later send can. An answer
// that is cut off, mixes statuses, or reports a collision (409, 412) or an internal error (500) proves nothing about the change set, and is not heard: those stay unknown outcomes, read for before anything is sent again.
test('watchThrottles: a COMPLETE refusal inside an HTTP 200 — every part a 400, 403, 404 or 429 — is heard with its status and its own Retry-After; a mixed, a cut-off or any other answer is not', async () => {
  const { watchThrottles } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const URL = 'https://contoso.crm.dynamics.com/api/data/v9.0/$batch';
  const NOW = Date.parse('2026-09-30T10:00:00Z');
  const multipart = (...operations) => ['--batchresponse_1', 'Content-Type: multipart/mixed; boundary=changesetresponse_1', '', ...operations.flatMap((operation) => ['--changesetresponse_1', 'Content-Type: application/http', '', operation, '']), '--changesetresponse_1--', '--batchresponse_1--', ''].join('\r\n');
  const answered = (body, status = 200) => ({ status, headers: {}, body });
  const cases = [
    ['a 400', answered(multipart('HTTP/1.1 400 Bad Request\r\nContent-Type: application/json')), [{ status: 400, outer: 200, url: URL }], []],
    ['a 403', answered(multipart('HTTP/1.1 403 Forbidden')), [{ status: 403, outer: 200, url: URL }], []],
    ['a 404', answered(multipart('HTTP/1.1 404 Not Found')), [{ status: 404, outer: 200, url: URL }], []],
    ['a 429 with its own Retry-After', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7')), [{ status: 429, outer: 200, url: URL }], [7000]],
    ['a 429 asking for longer than the client\'s own cap, which is the budget\'s to judge', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 600')), [{ status: 429, outer: 200, url: URL }], [600000]],
    ['a 429 asking for nothing', answered(multipart('HTTP/1.1 429 Too Many Requests')), [{ status: 429, outer: 200, url: URL }], []],
    ['a 429 whose body is exactly as long as its Content-Length says', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nContent-Length: 2\r\n\r\n{}')), [{ status: 429, outer: 200, url: URL }], [7000]],
    ['a mix of a 403 and a 429', answered(multipart('HTTP/1.1 403 Forbidden', 'HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7')), [], []],
    ['a 409, which can be the collision with an earlier send', answered(multipart('HTTP/1.1 409 Conflict')), [], []],
    ['a 412, which is the id of an earlier send', answered(multipart('HTTP/1.1 412 Precondition Failed')), [], []],
    ['a 500', answered(multipart('HTTP/1.1 500 Internal Server Error')), [], []],
    ['an answer cut off before its closing boundary', answered(multipart('HTTP/1.1 403 Forbidden').replace(/--batchresponse_1--\r\n$/, '')), [], []],
    // Closed at the OUTER boundary and still incomplete inside: the one complete part is not taken for the whole answer.
    ['an answer that closes its outer boundary but not its change set', answered(multipart('HTTP/1.1 403 Forbidden').replace('--changesetresponse_1--\r\n', '')), [], []],
    ['a 429 beside a part that is cut off in its status line', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7', 'HTTP/1.1 20')), [], []],
    ['a 403 beside a part with no status line at all', answered(['--batchresponse_1', 'Content-Type: multipart/mixed; boundary=changesetresponse_1', '', '--changesetresponse_1', 'Content-Type: application/http', '', 'HTTP/1.1 403 Forbidden', '', '--changesetresponse_1', 'Content-Type: application/http', '', '{"error":{}}', '', '--changesetresponse_1--', '--batchresponse_1--', ''].join('\r\n')), [], []],
    // Complete at every delimiter, and still not what the delimiters say: the one complete refusal is not taken for the whole answer, nor is its Retry-After heard.
    ['a 429 beside an operation part with no response at all', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7').replace('--changesetresponse_1--', '--changesetresponse_1\r\n--changesetresponse_1--')), [], []],
    ['a 429 beside a part that declares a change set the answer never contains', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7').replace('--batchresponse_1--', '--batchresponse_1\r\nContent-Type: multipart/mixed; boundary=changesetresponse_missing\r\n\r\n--batchresponse_1--')), [], []],
    ['a 429 in a change set whose declared boundary is not the one its delimiters use', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7').replace('boundary=changesetresponse_1', 'boundary=changesetresponse_missing')), [], []],
    ['a 429 whose body is shorter than its Content-Length says', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nContent-Length: 200\r\n\r\n{')), [], []],
    // A part that declares a transfer coding is not read: the delimiters around it say nothing of whether its chunk stream is whole, so the refusal in it is not taken for one, nor is its Retry-After heard — complete or not.
    ['a 429 whose chunked body has no terminal chunk', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}')), [], []],
    ['a 429 whose first chunk is longer than the body that follows it', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nTransfer-Encoding: chunked\r\n\r\n200\r\n{')), [], []],
    ['a 429 that says it is chunked and has no chunk stream', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nTransfer-Encoding: chunked')), [], []],
    ['a 429 whose chunk size is not hexadecimal', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nTransfer-Encoding: chunked\r\n\r\nxyz\r\n{}\r\n0\r\n')), [], []],
    ['a 429 whose chunked trailer is cut off', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\nX-Trace:')), [], []],
    ['a 429 whose chunked body is complete', answered(multipart('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n')), [], []],
    ['a change set that succeeded', answered(multipart('HTTP/1.1 204 No Content', 'HTTP/1.1 204 No Content')), [], []],
    ['a plain error body', answered('{"error":{"message":"nope"}}'), [], []],
  ];
  for (const [what, answer, wantRefusals, wantAsks] of cases) {
    const asks = [];
    const refusals = [];
    const client = { postRaw: async () => answer };
    const watched = watchThrottles(client, (ms) => asks.push(ms), () => NOW, (refusal) => refusals.push(refusal));
    assert.strictEqual(await watched.postRaw(URL, 'body', {}), answer, `${what}: the answer is the client's own`);
    assert.deepStrictEqual(refusals, wantRefusals, what);
    assert.deepStrictEqual(asks, wantAsks, what);
  }
  // Not asked, not heard: a caller that gives no listener for refusals still works as it did.
  const watched = watchThrottles({ postRaw: async () => answered(multipart('HTTP/1.1 403 Forbidden')) }, () => {});
  assert.strictEqual((await watched.postRaw(URL, 'body', {})).status, 200);
});

// The transport the page backend gives the SDK is the app-component scope's limit over this watch (host/genpage-sdk.js), and the SDK factory puts the table-list and app header guards over that
// (host/maker-sdk.js). Every layer but the watch delegates to the client it is given — reads each member from it and runs a method ON it — so a client whose methods keep private state (`#fields`)
// and a frozen client work through them. The watch must do the same: it listens to `postRaw` and to nothing else, and it neither runs another member with itself as the receiver ("Cannot read
// private member") nor writes `postRaw` over the client's own ("Cannot assign to read only property"). Called detached from their receiver, as the SDK may hold them.
const SEVEN = ['get', 'post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw'];
class PrivateStateClient {
  #http;
  constructor(http) { this.#http = http; }
  get marker() { return this.#http; }
  get(...args) { return this.#http.get(...args); }
  post(...args) { return this.#http.post(...args); }
  patch(...args) { return this.#http.patch(...args); }
  put(...args) { return this.#http.put(...args); }
  delete(...args) { return this.#http.delete(...args); }
  postRaw(...args) { return this.#http.postRaw(...args); }
  patchRaw(...args) { return this.#http.patchRaw(...args); }
}
function composedTransport(client, record = () => {}, refused) {
  const { watchThrottles } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const { makeAppComponentScope } = require('../../../../../../plugins/model-apps/scripts/host/app-component-scope.js');
  const { withVendoredCompiler } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const guarded = withVendoredCompiler((options) => options)({ httpClient: makeAppComponentScope().wrap(watchThrottles(client, record, () => Date.parse('2026-09-30T10:00:00Z'), refused)) });
  return guarded.httpClient;
}

test('watchThrottles: the composed transport runs every member on the client itself — a client with private state, a frozen one, and all seven methods called detached from their receiver', async () => {
  const OTHER = 'https://contoso.crm.dynamics.com/api/data/v9.2/other';
  const answer = { status: 200, headers: { etag: 'W/"7"' }, body: { value: [] } };
  const plain = () => {
    const calls = [];
    const http = Object.fromEntries(SEVEN.map((key) => [key, async (...args) => { calls.push(key); return answer; }]));
    return { http, calls };
  };
  // A client whose methods reach private state: every method, and a getter that reads it, run on the client.
  const own = plain();
  const privateClient = new PrivateStateClient(own.http);
  const composed = composedTransport(privateClient);
  for (const key of SEVEN) assert.strictEqual(await composed[key].call({ unrelatedReceiver: true }, OTHER, {}, {}), answer, `${key}, detached`);
  assert.deepStrictEqual(own.calls, SEVEN, 'each reached the client, once');
  assert.strictEqual(composed.marker, own.http, 'a getter runs with the client as its receiver');
  // A frozen client: nothing is written to it, and every member works.
  const frozen = plain();
  const frozenClient = Object.freeze({ ...frozen.http });
  const before = Object.getOwnPropertyNames(frozenClient).map((key) => [key, frozenClient[key]]);
  const composedFrozen = composedTransport(frozenClient);
  for (const key of SEVEN) assert.strictEqual(await composedFrozen[key].call(undefined, OTHER, {}, {}), answer, `${key}, frozen, detached`);
  assert.deepStrictEqual(frozen.calls, SEVEN);
  assert.ok(Object.isFrozen(frozenClient));
  assert.deepStrictEqual(Object.getOwnPropertyNames(frozenClient).map((key) => [key, frozenClient[key]]), before, 'the client is as it was: no member written, none added');
  // What is not the client's is not invented: a member it lacks reads as absent, and `in` answers for the client.
  assert.strictEqual(composedFrozen.notAMember, undefined);
  assert.ok('patchRaw' in composedFrozen);
});

test('watchThrottles: through the composed transport, over a client with private state and over a frozen one, the watch still hears a refused $batch — the throttle\'s Retry-After and a refusal inside an HTTP 200', async () => {
  const BATCH = 'https://contoso.crm.dynamics.com/api/data/v9.0/$batch';
  const throttled = { status: 429, headers: { 'retry-after': '7' }, body: '{}' };
  const part = ['--batchresponse_1', 'Content-Type: multipart/mixed; boundary=changesetresponse_1', '', '--changesetresponse_1', 'Content-Type: application/http', '', 'HTTP/1.1 403 Forbidden', '', '--changesetresponse_1--', '--batchresponse_1--', ''].join('\r\n');
  const refusedWhole = { status: 200, headers: {}, body: part };
  for (const [what, makeClient] of [
    ['a client with private state', (http) => new PrivateStateClient(http)],
    ['a frozen client', (http) => Object.freeze({ ...http })],
  ]) {
    const answers = [throttled, refusedWhole];
    const http = Object.fromEntries(SEVEN.map((key) => [key, async () => (key === 'postRaw' ? answers.shift() : { status: 200, headers: {}, body: {} })]));
    const asks = [];
    const refusals = [];
    const composed = composedTransport(makeClient(http), (ms) => asks.push(ms), (found) => refusals.push(found));
    const options = { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1' } };
    assert.strictEqual(await composed.postRaw.call(undefined, BATCH, '--batch_1--', options), throttled, `${what}: the throttle is passed on as it came`);
    assert.deepStrictEqual(asks, [7000], `${what}: and its Retry-After is heard`);
    assert.strictEqual(await composed.postRaw(BATCH, '--batch_1--', options), refusedWhole, `${what}: the HTTP 200 is passed on as it came`);
    assert.deepStrictEqual(refusals, [{ status: 403, outer: 200, url: BATCH }], `${what}: and the refusal inside it is heard`);
  }
});

test('create: an id the caller supplies is the one the page is created under, and beforeSend hears it before anything is sent — a resume can reuse the id it recorded', async () => {
  const sdk = new FakeSdk();
  const heard = [];
  const genpage = backend(sdk);
  const out = await genpage.create({
    name: 'P', source: 'src', pageId: APP.toUpperCase(),
    beforeSend: async (pageId) => { heard.push({ pageId, pushesSoFar: sdk.count('pushArtifact') }); },
  });
  assert.strictEqual(out.pageId, APP, 'lower-cased, and not the one the minting seam would have given');
  assert.deepStrictEqual(heard, [{ pageId: APP, pushesSoFar: 0 }], 'announced once, with the id the page is created under, before the first push');
  assert.strictEqual(sdk.of('createArtifact')[0].args[1].id, APP);
  assert.ok(sdk.pages.has(APP));

  // Minted by the backend when the caller names none — and announced all the same.
  const minted = new FakeSdk();
  const announced = [];
  await backend(minted).create({ name: 'P', source: 'src', beforeSend: async (pageId) => { announced.push(pageId); } });
  assert.deepStrictEqual(announced, [ID]);
});

test('create: an id that is not a GUID, and a beforeSend that throws, both stop before anything is sent — nothing was written', async () => {
  const bad = new FakeSdk();
  await assert.rejects(backend(bad).create({ name: 'P', source: 'src', pageId: 'not-a-guid' }), (e) => e.code === 'GENPAGE_ID_INVALID' && e.outcome === 'nothing');
  assert.strictEqual(bad.calls.length, 0);

  const sdk = new FakeSdk();
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src', beforeSend: async () => { throw Object.assign(new Error('the pending record could not be saved'), { code: 'EACCES' }); } }), (e) => {
    assert.strictEqual(e.outcome, 'nothing');
    assert.strictEqual(e.pageId, undefined);
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /was not created \(nothing was written\).*pending record could not be saved/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 0, 'not one request was sent');
});

// ── CREATE: a resumed create, and a page found under its id ───────────────────────────────────────────────────────────────────────────────
// A create given an id is a RESUMED one: an earlier build sent a create under that id and never learned what became of it, so that request is open from the start — it can reach the service
// after anything this call reads or is told — and nothing this call's own send answers settles it. And a page found under the id is recognised by what was sent under it, never assumed.
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const SENT = (name, source) => ({ name, sourceSha256: sha256(source) });

test('create: beforeSend hears what is about to be sent under the id — the name, and the SHA-256 of the source — before anything is sent', async () => {
  const sdk = new FakeSdk();
  const heard = [];
  await backend(sdk).create({ name: 'Overview', source: 'export default 1;', beforeSend: async (id, sent) => { heard.push({ id, sent, pushes: sdk.count('pushArtifact') }); } });
  assert.deepStrictEqual(heard, [{ id: ID, sent: { name: 'Overview', sourceSha256: sha256('export default 1;') }, pushes: 0 }]);
  const defaulted = new FakeSdk();
  const named = [];
  await backend(defaulted).create({ name: '  ', source: 'x', beforeSend: async (id, sent) => { named.push(sent.name); } });
  assert.deepStrictEqual(named, ['Generative page'], 'the name that is sent, not the one that was asked for');
});

// The digest recorded as sent is the digest of the source that is sent. A caller's arguments cannot supply it: a digest lookup among an
// ordinary create's arguments — under a name, or under any symbol the engine exports — even one that answers a well-formed digest, of other
// text, is not asked, and the page records the digest of its own source. No create is handed one, the build writer's included: a create
// hashes its own source (build/writer/pages-create.js createPage).
test('create: a digest lookup among the arguments, under a name or an exported symbol, is not asked — the digest recorded as sent is the source\'s own', async () => {
  const exported = Object.values(require('../../../../../../plugins/model-apps/engine/features/app/genpage-sdk.js')).filter((value) => typeof value === 'symbol');
  const source = 'export default 1;';
  for (const key of ['sourceDigestOf', ...exported]) {
    const asked = [];
    const heard = [];
    const result = await backend(new FakeSdk()).create({
      name: 'Overview', source,
      [key]: (text) => { asked.push(text); return sha256('export default 2;'); },
      beforeSend: async (id, sent) => { heard.push(sent); },
    });
    assert.deepStrictEqual(heard, [{ name: 'Overview', sourceSha256: sha256(source) }], String(key));
    assert.deepStrictEqual(asked, [], `the argument under ${String(key)} was not asked`);
    assert.strictEqual(result.pageId, ID);
  }
});

// Nor is a create's argument object asked for one: a request observed through a Proxy sees no read of a digest key, named or symbol.
// (Other internal symbols a create reads, such as a turn continuation's, are not this test's business.)
test('create: no digest key is read from the request', async () => {
  const reads = [];
  const request = new Proxy({ name: 'Overview', source: 'export default 1;' }, {
    get(target, key, receiver) {
      if (/digest/i.test(typeof key === 'symbol' ? String(key.description) : key)) reads.push(String(key));
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (/digest/i.test(typeof key === 'symbol' ? String(key.description) : key)) reads.push(`in ${String(key)}`);
      return Reflect.has(target, key);
    },
  });
  const result = await backend(new FakeSdk()).create(request);
  assert.strictEqual(result.pageId, ID);
  assert.deepStrictEqual(reads, []);
});

test('create (resumed): a refusal BEFORE this call sent anything is not "nothing was written" — an earlier build\'s request can still land — and it carries the id; a new create says nothing was written', async () => {
  const refusal = sdkError('VALIDATION_ERROR', 'Generative page source does not compile: 1:5 Unexpected token');
  const resumed = new FakeSdk();
  resumed.createError = refusal;
  await assert.rejects(backend(resumed).create({ name: 'Broken', source: 'export default (', pageId: APP }), (e) => {
    assert.strictEqual(e.outcome, 'unknown');
    assert.strictEqual(e.pageId, APP);
    assert.strictEqual(e.code, 'VALIDATION_ERROR', 'the SDK\'s own code is kept');
    assert.strictEqual(e.transient, false);
    assert.doesNotMatch(e.message, /nothing was written/);
    assert.match(e.message, new RegExp(`"Broken" was not sent this time \\(.*does not compile.*\\), but a create an earlier build sent under id ${APP} was never accounted for and can still land, so whether page ${APP} exists is not known`));
    assert.match(e.message, new RegExp(`Look for page ${APP}`));
    return true;
  });
  assert.strictEqual(resumed.count('pushArtifact'), 0);

  // The same for a beforeSend that refuses (the record of what is sent could not be saved).
  const unsaved = new FakeSdk();
  await assert.rejects(backend(unsaved).create({ name: 'P', source: 'src', pageId: APP, beforeSend: async () => { throw new Error('the pending record could not be saved'); } }), (e) => e.outcome === 'unknown' && e.pageId === APP && /pending record could not be saved/.test(e.message) && !/nothing was written/.test(e.message));
  assert.strictEqual(unsaved.count('pushArtifact'), 0);

  // A new create has no earlier build behind it: the same refusal is known to have written nothing.
  const fresh = new FakeSdk();
  fresh.createError = refusal;
  await assert.rejects(backend(fresh).create({ name: 'Broken', source: 'export default (' }), (e) => e.outcome === 'nothing' && e.pageId === undefined && /nothing was written/.test(e.message));
});

test('create (resumed): a refusal of its first send — a 429 — settles nothing: the page is read, and absent it is UNKNOWN with the id; present and sent by a create under the id it is adopted and published', async () => {
  const refused = () => connectionError(429, 'Too many requests');
  const absent = new FakeSdk().script('push', { drop: refused() });
  await assert.rejects(backend(absent).create({ name: 'P', source: 'src', pageId: ID }), (e) => {
    assert.strictEqual(e.outcome, 'unknown', 'not "nothing was written": nothing says the earlier request cannot land');
    assert.strictEqual(e.pageId, ID);
    assert.strictEqual(e.transient, false);
    assert.doesNotMatch(e.message, /nothing was written|wrote nothing/);
    assert.match(e.message, /429/, 'the refusal is named');
    assert.match(e.message, /a create an earlier build sent under id .*, whose outcome was never learned/, 'and so is the request it says nothing about');
    assert.match(e.message, /it can still reach the service/);
    return true;
  });
  assert.strictEqual(absent.count('pushArtifact'), 1, 'it was not sent again');
  assert.strictEqual(absent.count('fetchArtifact'), 1, 'the page was read after the refusal');
  assert.strictEqual(absent.count('publishArtifact'), 0);

  // While the send is refused, the earlier request lands.
  const landsMeanwhile = (s, id) => { s.commit('genPage', id); throw refused(); };
  const landed = new FakeSdk().script('push', landsMeanwhile);
  const out = await backend(landed).create({ name: 'P', source: 'src', pageId: ID, sentBefore: [SENT('P', 'src')] });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(landed.pages.size, 1);
  assert.strictEqual(landed.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /was lost.*a later send was refused: .*429.*had been written/s);

  // A resumed create whose own send is saved needs no read, as a new one does not.
  const saved = new FakeSdk();
  const direct = await backend(saved).create({ name: 'P', source: 'src', pageId: ID });
  assert.strictEqual(direct.pageId, ID);
  assert.strictEqual(saved.count('fetchArtifact'), 0);
  assert.deepStrictEqual(direct.warnings, []);
});

test('create: a page found under the id that holds a name no create under it sent, or a source none sent, is not ours — never adopted, updated or published — and the error says what differs', async () => {
  const found = (change) => new FakeSdk().script('push', { lose: reset() }).script('fetch', (s, type, id) => { change(s.pages.get(id)); });
  const refuse = async (sdk, args, says) => {
    await assert.rejects(backend(sdk).create({ name: 'P', source: 'src', ...args }), (e) => {
      assert.strictEqual(e.code, 'GENPAGE_CREATE_DIVERGED');
      assert.strictEqual(e.outcome, 'unknown');
      assert.strictEqual(e.pageId, ID);
      assert.strictEqual(e.transient, false);
      assert.match(e.message, new RegExp(`generative page "P" \\(${ID}\\) exists, but it is not a page any create under this id sent: ${says}`));
      assert.match(e.message, /It was not adopted, not sent again and not published/);
      return true;
    });
    assert.strictEqual(sdk.count('publishArtifact'), 0, 'not published');
    assert.strictEqual(sdk.count('updateElement') + sdk.count('addElement'), 0, 'not updated');
    assert.strictEqual(sdk.count('pushArtifact'), 1, 'not sent again');
  };
  await refuse(found((page) => { page.name = 'Another app page'; }), {}, 'it is named "Another app page", and the create sent "P"\\.');
  await refuse(found((page) => { page.source = 'edited by someone else'; }), {}, 'its source is not the one that was sent\\.');
  await refuse(found((page) => { page.name = 'Another'; page.source = 'theirs'; }), {}, 'it is named "Another", and the create sent "P", and its source is not the one that was sent\\.');
  // Earlier creates under the id widen what is recognised — and what the error lists.
  await refuse(found((page) => { page.name = 'Third'; }), { pageId: ID, sentBefore: [SENT('Q', 'old source')] }, 'it is named "Third", and the creates sent "P" or "Q"\\.');
  await refuse(found((page) => { page.name = 'Q'; }), { pageId: ID, sentBefore: [SENT('Q', 'old source')] }, 'its name and its source were sent by different creates\\.');
});

test('create: a page found under the id that holds what an EARLIER create under it sent — another model, another name — is ours: it is brought to this create\'s content by the ordinary update, and published after that, not before', async () => {
  const earlier = (over) => ({ id: ID, name: 'P', source: 'src', dataSources: [], model: 'model-before', firstPrompt: 'First request', conversation: [{ sender: 'user', message: 'First request' }, { sender: 'agent', message: 'First reply' }], ...over });

  // Another model.
  const sdk = new FakeSdk().seedPage(earlier());
  const out = await backend(sdk).create({ name: 'P', source: 'src', model: 'model-after', prompt: 'Revised request', agentMessage: 'Revised reply', pageId: ID, sentBefore: [SENT('P', 'src')] });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(sdk.pages.get(ID).model, 'model-after', 'the page holds what this create asks for');
  assert.deepStrictEqual(sdk.pages.get(ID).conversation.map((m) => m.message), ['First request', 'First reply', 'Revised request', 'Revised reply'], 'the update recorded this create\'s turn');
  assert.deepStrictEqual(sdk.of('publishArtifact').map((c) => c.args), [['genPage', ID, { verify: true }]], 'published once, after the update');
  const calls = sdk.calls.map((c) => c.name);
  assert.ok(calls.lastIndexOf('pushArtifact') < calls.indexOf('publishArtifact'), 'the push that brought it to this create\'s content came before the publish');
  assert.match(out.warnings.join('\n'), new RegExp(`differing from this create in model — so it was not sent again, and was updated to what this create asks for instead of being published as it was`));
  assert.deepStrictEqual(out.publish, { kind: 'verified', detail: '' });

  // Another name, found by the name an earlier create under the id sent.
  const renamed = new FakeSdk().seedPage(earlier({ name: 'Old name', model: undefined }));
  const renamedOut = await backend(renamed).create({ name: 'New name', source: 'src', pageId: ID, sentBefore: [SENT('Old name', 'src')] });
  assert.strictEqual(renamed.pages.get(ID).name, 'New name');
  assert.match(renamedOut.warnings.join('\n'), /differing from this create in name/);

  // The same page with no record of an earlier create under the id is NOT recognised: the name alone belongs to nobody we can name.
  const unrecorded = new FakeSdk().seedPage(earlier({ name: 'Old name', model: undefined }));
  await assert.rejects(backend(unrecorded).create({ name: 'New name', source: 'src', pageId: ID }), (e) => e.code === 'GENPAGE_CREATE_DIVERGED');
  assert.strictEqual(unrecorded.count('updateElement') + unrecorded.count('publishArtifact'), 0);
});

test('create: an update that cannot bring the page found under the id to this create\'s content leaves it unpublished and says so — UNKNOWN, with the id, whatever the update\'s own outcome was', async () => {
  const sdk = new FakeSdk()
    .seedPage({ id: ID, name: 'P', source: 'src', dataSources: [], model: 'model-before', conversation: [{ sender: 'user', message: 'First' }] })
    .script('update', sdkError('VALIDATION_ERROR', 'the model is not available'));
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src', model: 'model-after', pageId: ID, sentBefore: [SENT('P', 'src')] }), (e) => {
    assert.strictEqual(e.outcome, 'unknown', 'the update said "nothing was written" — about itself; the page IS there');
    assert.strictEqual(e.pageId, ID);
    assert.strictEqual(e.code, 'VALIDATION_ERROR');
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /was written by a create under this id, but it holds the model of an earlier one, and bringing it to what this create asks for failed: .*the model is not available/s);
    assert.match(e.message, /It was not published as it is/);
    return true;
  });
  assert.strictEqual(sdk.count('publishArtifact'), 0);
});

test('create: a page that holds what this create asks for, with only the first prompt of an earlier create, is adopted as it is — with a warning that the prompt is not this create\'s', async () => {
  const sdk = new FakeSdk().seedPage({ id: ID, name: 'P', source: 'src', dataSources: [], firstPrompt: 'Earlier prompt', conversation: [{ sender: 'user', message: 'Earlier prompt' }, { sender: 'agent', message: 'Earlier reply' }] });
  const out = await backend(sdk).create({ name: 'P', source: 'src', prompt: 'This prompt', pageId: ID, sentBefore: [SENT('P', 'src')] });
  assert.strictEqual(sdk.count('updateElement') + sdk.count('addElement'), 0, 'nothing differs that an update would write — and an update records a prompt only when it changes the page');
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /holds what this create asks for, but its first recorded prompt is that of an earlier create under this id: an update records a prompt only when it changes the page, so this create's prompt is not recorded/);
  // The page this create made itself carries no such warning.
  const own = new FakeSdk().script('push', { lose: reset() });
  const ownOut = await backend(own).create({ name: 'P', source: 'src', prompt: 'This prompt' });
  assert.doesNotMatch(ownOut.warnings.join('\n'), /first recorded prompt/);
});

// ── UPDATE ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('update: writes only what differs, records the new turn, pushes once and publishes with verification', async () => {
  const sdk = seeded();
  const out = await backend(sdk).update(ID, { source: 'export default function New() { return null; }', prompt: 'Change it', agentMessage: 'Changed' });
  assert.strictEqual(out.pageId, ID);
  assert.ok(!out.unchanged);
  assert.deepStrictEqual(edits(sdk), [
    ['updateElement', '/source', 'export default function New() { return null; }'],
    ['addElement', '', { newTurn: { prompt: 'Change it', agentMessage: 'Changed' } }],
  ], 'the source, and the turn — nothing else, though the page has a name, a model, data sources and bindings');
  assert.strictEqual(sdk.count('pushArtifact'), 1);
  assert.deepStrictEqual(sdk.of('publishArtifact')[0].args, ['genPage', ID, { verify: true }]);
  const page = sdk.pages.get(ID);
  assert.strictEqual(page.source, 'export default function New() { return null; }');
  assert.strictEqual(page.firstPrompt, 'first prompt', 'the FIRST prompt is kept');
  assert.deepStrictEqual(page.conversation.map((m) => m.message), ['first prompt', 'first reply', 'Change it', 'Changed'], 'the new prompt is a turn of the conversation');
});

test('update: every field that differs is written — a value the page has by an update, one it does not have yet by an add', async () => {
  const sdk = seeded({ model: undefined, connectorBindings: undefined, actionBindings: undefined });
  await backend(sdk).update(ID, {
    source: 'new', name: 'Renamed', dataSources: 'Contact', model: 'gpt-5', connectorBindings: [{ c: 1 }], actionBindings: [], prompt: 'p', agentMessage: 'r',
  });
  assert.deepStrictEqual(edits(sdk), [
    ['updateElement', '/source', 'new'],
    ['updateElement', '/name', 'Renamed'],
    ['updateElement', '/dataSources', ['contact']],
    ['addElement', '', { model: 'gpt-5' }],
    ['addElement', '', { connectorBindings: [{ c: 1 }] }],
    ['addElement', '', { actionBindings: [] }],
    ['addElement', '', { newTurn: { prompt: 'p', agentMessage: 'r' } }],
  ]);
  const page = sdk.pages.get(ID);
  assert.strictEqual(page.name, 'Renamed');
  assert.deepStrictEqual(page.dataSources, ['contact']);
  assert.strictEqual(page.model, 'gpt-5');
});

test('update: a field the caller leaves out is the page\'s own — an omitted name, model, data-source list or binding list is not an instruction to clear it', async () => {
  const sdk = seeded();
  await backend(sdk).update(ID, { source: 'new' });
  assert.deepStrictEqual(edits(sdk).map((e) => e[1]), ['/source', ''], 'the source and the turn only');
  const page = sdk.pages.get(ID);
  assert.strictEqual(page.name, 'Overview');
  assert.strictEqual(page.model, 'gpt-4.1');
  assert.deepStrictEqual(page.dataSources, ['account']);
  assert.deepStrictEqual(page.connectorBindings, [{ connector: 'x' }]);
  assert.deepStrictEqual(page.actionBindings, [{ action: 'y' }]);
});

test('update: an empty list is the explicit instruction to clear — data sources and either binding list', async () => {
  const sdk = seeded();
  await backend(sdk).update(ID, { source: 'new', dataSources: [], connectorBindings: [], actionBindings: [] });
  const page = sdk.pages.get(ID);
  assert.deepStrictEqual(page.dataSources, []);
  assert.deepStrictEqual(page.connectorBindings, []);
  assert.deepStrictEqual(page.actionBindings, []);
  assert.strictEqual(page.model, 'gpt-4.1');
  assert.deepStrictEqual(edits(sdk).filter((e) => e[0] === 'updateElement').map((e) => e[1]), ['/source', '/dataSources', '/connectorBindings', '/actionBindings']);
});

test('update: content the page already holds is NOT written and records no turn — but the page is still published and proven', async () => {
  const sdk = seeded({ source: 'same' });
  const out = await backend(sdk).update(ID, { source: 'same', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1', prompt: 'again', agentMessage: 'again' });
  assert.strictEqual(out.unchanged, true);
  assert.strictEqual(sdk.count('updateElement') + sdk.count('addElement'), 0);
  assert.strictEqual(sdk.count('pushArtifact'), 0, 'nothing to write');
  assert.strictEqual(sdk.pages.get(ID).conversation.length, 2, 'no turn is recorded for an identical re-send');
  assert.deepStrictEqual(sdk.of('publishArtifact')[0].args, ['genPage', ID, { verify: true }], 'a page saved by a run whose publish failed converges here');
  assert.strictEqual(out.publish.kind, 'verified');
});

// A caller that kept what it published — the build, in its workspace — tells an update so (`publishedFingerprint`, the `fingerprint` an earlier result gave it), and the update does not publish a
// page it has just READ as already holding that content. It is the only reason not to publish, and it is conditional on the read: a page that differs is written and published whatever the
// caller recorded, and a fingerprint that is missing, is another content's or is not a fingerprint leaves the publish as it always was (the test above).
test('update: a page that already holds the content, given the fingerprint of that content as published, is neither written nor published — the result says "skipped" and carries the fingerprint', async () => {
  const sdk = seeded({ source: 'same' });
  const asked = { source: 'same', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1', prompt: 'again', agentMessage: 'again' };
  const first = await backend(sdk).update(ID, asked);
  assert.strictEqual(first.publish.kind, 'verified');
  assert.match(first.fingerprint, /^[0-9a-f]{64}$/);
  assert.strictEqual(sdk.count('publishArtifact'), 1);

  const again = await backend(sdk).update(ID, { ...asked, publishedFingerprint: first.fingerprint });
  assert.deepStrictEqual([again.unchanged, again.publish.kind, again.fingerprint, again.warnings], [true, 'skipped', first.fingerprint, []]);
  assert.strictEqual(sdk.count('publishArtifact'), 1, 'no publish was sent');
  assert.strictEqual(sdk.count('pushArtifact') + sdk.count('updateElement') + sdk.count('addElement'), 0, 'and nothing was written');
});

// The Node binding hands the backend its hash port: the fingerprint and the source's digest are Node's native SHA-256 of the bytes the
// engine's own digest reads, so they are the digests the plain-JavaScript one names (hash-engine-parity) — and the port is what made them.
// What node:crypto is handed is recorded, message by message (each digest's update pieces joined): a create hands it exactly the source's
// UTF-8 and the fingerprint's message, an update the fingerprint's. So a source digest that fell back to the engine's own fails here even
// while the fingerprint still goes through the port — counting calls to createHash would not see it.
test('update and create: the fingerprint and the source digest come from the Node hash port, equal to the engine\'s own', async () => {
  const crypto = require('node:crypto');
  const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
  const { contentFieldsOf } = require('../../../../../../plugins/model-apps/engine/features/pages/content.js');
  const original = crypto.createHash;
  const messages = [];
  crypto.createHash = function recorded(...args) {
    const h = original.apply(this, args);
    const pieces = [];
    const { update, digest } = h;
    h.update = function (data, ...rest) { pieces.push(Buffer.from(typeof data === 'string' ? Buffer.from(data, rest[0] || 'utf8') : data)); return update.call(this, data, ...rest); };
    h.digest = function (...rest) { messages.push(Buffer.concat(pieces).toString('hex')); return digest.apply(this, rest); };
    return h;
  };
  try {
    const source = 'export default () => "é 漢 😀";';
    const asked = { source, name: 'Overview', dataSources: ['account'], model: 'gpt-4.1', prompt: 'again', agentMessage: 'again' };
    const fingerprintMessages = [];
    contentFingerprint(contentFieldsOf(asked), (message) => { fingerprintMessages.push(Buffer.from(message, 'utf8').toString('hex')); return sha256(message); });
    assert.strictEqual(fingerprintMessages.length, 1);
    const [fingerprintMessage] = fingerprintMessages;
    const sourceMessage = Buffer.from(source, 'utf8').toString('hex');
    messages.length = 0;
    const updated = await backend(seeded({ source: 'before' })).update(ID, asked);
    assert.deepStrictEqual(messages, [fingerprintMessage], 'the update handed node:crypto the fingerprint\'s message, and nothing else');
    assert.strictEqual(updated.fingerprint, contentFingerprint(contentFieldsOf(asked)));
    const sent = [];
    messages.length = 0;
    const created = await backend(new FakeSdk()).create({ ...asked, beforeSend: (pageId, send) => { sent.push(send); } });
    assert.deepStrictEqual(messages, [sourceMessage, fingerprintMessage], 'the create handed node:crypto the source\'s UTF-8, then the fingerprint\'s message');
    assert.strictEqual(created.fingerprint, contentFingerprint(contentFieldsOf(asked)));
    assert.deepStrictEqual(sent.map((s) => s.sourceSha256), [sha256(source)]);
  } finally {
    crypto.createHash = original;
  }
});

// The backend takes its host's hash port through the check engine/support/hash.js sha256With applies to a host digest: an answer that
// is not 64 lower-case hex digits, or that is not a string (a promise), is refused with SUPPORT_BAD_OPTION instead of being recorded as a
// page's source digest or handed back as its fingerprint. The digests are made at the sites they always were, so at these source/fingerprint
// sites, a bad answer throws `SUPPORT_BAD_OPTION`; an earlier turn bind remains, and update has already read the page. No page mutation is
// sent by this invocation before that refusal. Made over the very host the Node binding hands its backend (taken by wrapping the engine's
// factory while a fresh copy of the binding loads), with only its hash port replaced; the turn store counts its binds, and the fake SDK
// lists every call made of it. (A well-formed but wrong digest is the port's to answer.)
function nodeBindingHost() {
  const engine = require('../../../../../../plugins/model-apps/engine/features/app/genpage-backend.js');
  const binding = require.resolve('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const real = engine.createGenpageBackend;
  const cached = require.cache[binding];
  let host;
  engine.createGenpageBackend = (given) => { host = given; return real(given); };
  delete require.cache[binding];
  try { require(binding); } finally {
    engine.createGenpageBackend = real;
    require.cache[binding] = cached;
  }
  assert.ok(host, 'the binding made its backend over a host');
  return { host, real };
}

test('create and update: a hash port that answers no digest is refused at the source and fingerprint sites — an earlier turn bind remains, update has already read the page, and no page mutation is sent', async () => {
  const { host, real } = nodeBindingHost();
  const asked = { source: 'export default () => null;', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1', prompt: 'again', agentMessage: 'again' };
  const written = (sdk) => ['createArtifact', 'updateElement', 'addElement', 'pushArtifact', 'publishArtifact'].map((name) => sdk.count(name));
  for (const [label, sha256Hex] of [['a short answer', () => 'oops'], ['a resolved promise', () => Promise.resolve('0'.repeat(64))]]) {
    for (const turned of [false, true]) {
      const turn = turned ? { turnId: '6f0d9c2e-0b1a-4c5d-8e7f-1a2b3c4d5e6f' } : {};
      const what = `${label}${turned ? ', under a fresh turn id' : ''}`;
      const binds = [];
      const turnBindings = { get: async () => null, bind: async (turnId, record) => { binds.push(turnId); return record; } };
      const portBackend = (sdk) => real({ ...host, hash: { sha256Hex } }).makeGenpageSdk(ENV, { sdk, newId: () => ID.toUpperCase(), turnBindings, turnCompilerIdentity: 'test compiler' });
      const sdk = new FakeSdk();
      const sent = [];
      await assert.rejects(portBackend(sdk).create({ ...asked, ...turn, beforeSend: (pageId, send) => { sent.push(send); } }), { code: 'SUPPORT_BAD_OPTION' }, `create, ${what}`);
      assert.deepStrictEqual(sent, [], `create, ${what}: no page record was written`);
      assert.deepStrictEqual(written(sdk), [0, 0, 0, 0, 0], `create, ${what}: nothing was sent`);
      assert.deepStrictEqual(sdk.calls.map((c) => c.name), [], `create, ${what}: nothing was asked of the lent SDK`);
      assert.strictEqual(binds.length, turned ? 1 : 0, `create, ${what}: the turn was bound once, before the SDK was made, as it always was`);
      binds.length = 0;
      const live = seeded({ source: 'before' });
      const before = live.calls.length;
      await assert.rejects(portBackend(live).update(ID, { ...asked, ...turn }), { code: 'SUPPORT_BAD_OPTION' }, `update, ${what}`);
      assert.deepStrictEqual(written(live), [0, 0, 0, 0, 0], `update, ${what}: nothing was sent`);
      assert.deepStrictEqual(live.calls.slice(before).map((c) => c.name), ['fetchArtifact'], `update, ${what}: the page was read, and nothing else asked of the SDK`);
      assert.strictEqual(binds.length, turned ? 1 : 0, `update, ${what}: the turn was bound once, after the read, as it always was`);
    }
  }
});

// A binding a caller changes while the SDK is being made (a create) or while the page is being read (an update) is the binding that is
// deployed: the content is fingerprinted where it always was, after those calls, so the fingerprint answered is the one of what was sent.
test('create and update: bindings changed while the SDK is made, or while the page is read, are fingerprinted as deployed', async () => {
  const asked = () => ({ source: 'export default () => null;', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1', connectorBindings: [{ connector: 'asked' }] });
  const deployedAs = () => ({ ...asked(), connectorBindings: [{ connector: 'deployed' }] });

  const created = asked();
  const sdk = new FakeSdk();
  const result = await makeGenpageSdk(ENV, { newId: () => ID.toUpperCase(), createSdk: async () => { created.connectorBindings[0].connector = 'deployed'; return sdk; } }).create(created);
  assert.deepStrictEqual(sdk.of('createArtifact')[0].args[1].connectorBindings, [{ connector: 'deployed' }], 'the binding the create sent');
  const expected = await backend(new FakeSdk()).create(deployedAs());
  assert.strictEqual(result.fingerprint, expected.fingerprint, 'create: the fingerprint of the binding deployed');
  assert.notStrictEqual(result.fingerprint, (await backend(new FakeSdk()).create(asked())).fingerprint);

  const changed = asked();
  const live = seeded({ source: 'before' }).script('fetch', () => { changed.connectorBindings[0].connector = 'deployed'; });
  const updated = await backend(live).update(ID, changed);
  assert.ok(JSON.stringify(live.calls.filter((c) => c.name !== 'fetchArtifact')).includes('"deployed"'), 'the update sent the binding as changed');
  const expectedUpdate = await backend(seeded({ source: 'before' })).update(ID, deployedAs());
  assert.strictEqual(updated.fingerprint, expectedUpdate.fingerprint, 'update: the fingerprint of the binding deployed');
  assert.notStrictEqual(updated.fingerprint, (await backend(seeded({ source: 'before' })).update(ID, asked())).fingerprint);
});

// The refusals that come before the fingerprint keep their precedence over it: a binding too deep to serialize (32,000 nested objects,
// which a JSON `--connectors` file can hold) is fingerprinted only where it always was, so an update that cannot read its page says so,
// and a resumed create whose earlier send is final says that — neither throws the serializer's RangeError first.
test('update and create: a binding too deep to fingerprint does not overtake an unreadable page or a final earlier send', async () => {
  let deep = 1;
  for (let i = 0; i < 32000; i += 1) deep = { 0: deep };
  const asked = { source: 'export default () => null;', name: 'Overview', connectorBindings: [deep] };
  const offline = new FakeSdk().script('fetch', ...Array.from({ length: 20 }, reset));
  await assert.rejects(backend(offline).update(ID, asked), (e) => {
    assert.ok(!(e instanceof RangeError), `not a RangeError: ${e && e.message}`);
    assert.strictEqual(e.code, 'GENPAGE_UNREADABLE');
    return true;
  });
  assert.ok(offline.count('fetchArtifact') >= 1, 'the page was asked for');
  const resumed = new FakeSdk();
  await assert.rejects(backend(resumed).create({ ...asked, pageId: APP, sentBefore: [{ name: 'Overview', sourceSha256: sha256('earlier'), final: true }] }), (e) => {
    assert.ok(!(e instanceof RangeError), `not a RangeError: ${e && e.message}`);
    assert.strictEqual(e.code, 'GENPAGE_CREATE_FINAL');
    return true;
  });
  assert.deepStrictEqual(resumed.calls.map((c) => c.name), []);
});

// A model whose coercion throws is coerced where it always was, after the SDK is made: an SDK that cannot be made is the failure a create reports.
test('create: an SDK that cannot be made is reported before a model that cannot be coerced', async () => {
  const model = { [Symbol.toPrimitive]() { throw new Error('the model could not be coerced'); } };
  await assert.rejects(makeGenpageSdk(ENV, { newId: () => ID.toUpperCase(), createSdk: async () => { throw new Error('the SDK could not be made'); } }).create({ name: 'Overview', source: 'export default 1;', model }),
    (e) => /the SDK could not be made/.test(e.message) && !/could not be coerced/.test(e.message));
});

test('update: a fingerprint of OTHER content, or one that is not a fingerprint, is "not known to be published" — the page is published', async () => {
  const sdk = seeded({ source: 'same' });
  const asked = { source: 'same', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1' };
  const { fingerprint } = await backend(sdk).update(ID, asked);
  let publishes = sdk.count('publishArtifact');
  const other = contentFingerprint({ ...asked, name: 'Renamed' });
  for (const recorded of [other, '0'.repeat(64), 'not a hash', '', 42, null, undefined]) {
    const out = await backend(sdk).update(ID, { ...asked, publishedFingerprint: recorded });
    publishes += 1;
    assert.strictEqual(out.publish.kind, 'verified', `${JSON.stringify(recorded)} is not the content's fingerprint`);
    assert.strictEqual(sdk.count('publishArtifact'), publishes);
    assert.strictEqual(out.fingerprint, fingerprint);
  }
});

test('update: a page that DIFFERS from the content is written and published whatever the caller recorded — the record is only ever read together with the page', async () => {
  const sdk = seeded({ source: 'old' });
  const asked = { source: 'new', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1', prompt: 'p', agentMessage: 'r' };
  const out = await backend(sdk).update(ID, { ...asked, publishedFingerprint: contentFingerprint({ source: 'new', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1' }) });
  assert.strictEqual(sdk.pages.get(ID).source, 'new', 'written');
  assert.strictEqual(sdk.count('publishArtifact'), 1, 'and published');
  assert.strictEqual(out.publish.kind, 'verified');
  assert.strictEqual(out.unchanged, undefined);
});

test('contentFingerprint: the content a page is asked to hold — source, name, data sources, model, bindings — and nothing else; create and update give the same one for the same content', async () => {
  const base = { source: 'export default 1;', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1' };
  const same = contentFingerprint(base);
  assert.match(same, /^[0-9a-f]{64}$/);
  assert.strictEqual(contentFingerprint({ ...base }), same, 'a pure function of the content');
  assert.strictEqual(contentFingerprint({ ...base, model: undefined }), contentFingerprint({ source: base.source, name: base.name, dataSources: base.dataSources }), 'a field left out is the page\'s own and is no part of it');
  for (const [field, value] of [['source', 'export default 2;'], ['name', 'Renamed'], ['dataSources', ['account', 'contact']], ['model', 'gpt-5'], ['connectorBindings', [{ connector: 'x' }]], ['actionBindings', [{ action: 'y' }]]]) {
    assert.notStrictEqual(contentFingerprint({ ...base, [field]: value }), same, `another ${field} is other content`);
  }
  assert.notStrictEqual(contentFingerprint({ ...base, dataSources: [] }), contentFingerprint({ source: base.source, name: base.name, model: base.model }), 'an empty list is an instruction to clear, not "left out"');

  // The same content through `create` and through `update`: the data sources are given as a CSV to one and a list to the other, as the callers do.
  const sdk = new FakeSdk();
  const created = await backend(sdk).create({ name: 'Overview', source: 'export default 1;', dataSources: 'Account', model: 'gpt-4.1', prompt: 'p', agentMessage: 'r' });
  assert.strictEqual(created.fingerprint, same);
  const updated = await backend(sdk).update(ID, { source: 'export default 1;', name: 'Overview', dataSources: ['account'], model: 'gpt-4.1' });
  assert.strictEqual(updated.fingerprint, same);
  assert.strictEqual(updated.unchanged, true);
});

test('update: a name stored the way pac stored it (`\\"`) differs from the same name sent as it is, so the update repairs it', async () => {
  const sdk = seeded({ name: 'Say \\"hi\\" now' });
  await backend(sdk).update(ID, { source: 'old-same', name: 'Say "hi" now' });
  assert.ok(edits(sdk).some((e) => e[0] === 'updateElement' && e[1] === '/name' && e[2] === 'Say "hi" now'));
  assert.strictEqual(sdk.pages.get(ID).name, 'Say "hi" now');
});

test('update: a page that is not there, one that cannot be read, and a raw-file page are refused with nothing written', async () => {
  const absent = new FakeSdk();
  await assert.rejects(backend(absent).update(ID, { source: 'x' }), (e) => e.code === 'GENPAGE_NOT_FOUND' && e.outcome === 'nothing' && e.transient === false && e.pageId === ID);

  const unreadable = seeded().script('fetch', new Error('the read timed out'));
  await assert.rejects(backend(unreadable).update(ID, { source: 'x' }), (e) => e.code === 'GENPAGE_UNREADABLE' && e.outcome === 'nothing' && /the read timed out/.test(e.message));
  assert.strictEqual(unreadable.count('pushArtifact'), 0);

  const raw = seeded({ source: undefined });
  await assert.rejects(backend(raw).update(ID, { source: 'x' }), (e) => e.code === 'GENPAGE_NO_SOURCE' && e.outcome === 'nothing' && /held as raw files/.test(e.message));
  assert.strictEqual(raw.count('pushArtifact'), 0);

  await assert.rejects(backend(new FakeSdk()).update('not-a-guid', { source: 'x' }), (e) => e.code === 'GENPAGE_ID_INVALID');
});

test('update: an edit the SDK refuses BEFORE anything is written (a page that does not compile) says so, and is not retried', async () => {
  const sdk = seeded().script('update', sdkError('VALIDATION_ERROR', 'Generative page source does not compile: 2:1 Unexpected token'));
  await assert.rejects(backend(sdk).update(ID, { source: 'export default (' }), (e) => {
    assert.strictEqual(e.code, 'VALIDATION_ERROR');
    assert.strictEqual(e.outcome, 'nothing');
    assert.strictEqual(e.pageId, ID, 'the page is named: the caller knew it before the write, and a failure must not lose it');
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /refused before anything was written/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 0);
  assert.strictEqual(sdk.pages.get(ID).source, deployed().source, 'the page is as it was');
});

test('update: a 4xx on the push is a KNOWN failure — nothing was written, nothing is read or sent again', async () => {
  const sdk = seeded().script('push', { drop: connectionError(403, 'Principal user is missing prvWrite privilege') });
  await assert.rejects(backend(sdk).update(ID, { source: 'new' }), (e) => e.outcome === 'nothing' && e.transient === false && /prvWrite/.test(e.message));
  assert.strictEqual(sdk.count('pushArtifact'), 1);
  assert.strictEqual(sdk.count('fetchArtifact'), 1, 'only the baseline read');
});

test('update: a VERSION_CONFLICT the SDK reports on the first send means the page moved since it was read — refused, nothing written, not read again, not resent', async () => {
  const sdk = seeded().script('push', { report: { saved: false, error: sdkError('VERSION_CONFLICT', 'Version conflict (412)') } });
  await assert.rejects(backend(sdk).update(ID, { source: 'new' }), (e) => {
    assert.strictEqual(e.code, 'VERSION_CONFLICT');
    assert.strictEqual(e.outcome, 'nothing');
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /changed by someone else after it was read, and nothing was written/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 1);
  assert.strictEqual(sdk.count('fetchArtifact'), 1);
});

test('update: a lost answer where the page now holds what was sent AND the turn — it landed: not sent again, published', async () => {
  const sdk = seeded().script('push', { lose: reset() });
  const out = await backend(sdk).update(ID, { source: 'new', prompt: 'Change it', agentMessage: 'Changed' });
  assert.strictEqual(sdk.count('pushArtifact'), 1, 'sent once');
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /was lost.*the update, and its turn, had been written — so it was not sent again/s);
  assert.deepStrictEqual(sdk.pages.get(ID).conversation.map((m) => m.message), ['first prompt', 'first reply', 'Change it', 'Changed'], 'the turn is recorded once');
});

test('update: a lost answer where the page is AS BEFORE — nothing landed: sent ONCE more, from what the page holds now', async () => {
  const sdk = seeded().script('push', { drop: reset() }, 'commit');
  const out = await backend(sdk).update(ID, { source: 'new', prompt: 'Change it', agentMessage: 'Changed' });
  assert.strictEqual(sdk.count('pushArtifact'), 2);
  assert.strictEqual(sdk.count('fetchArtifact'), 2, 'the baseline, then the settling read');
  assert.strictEqual(sdk.pages.get(ID).source, 'new');
  assert.deepStrictEqual(sdk.pages.get(ID).conversation.map((m) => m.message), ['first prompt', 'first reply', 'Change it', 'Changed'], 'the turn is recorded once, not twice');
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.deepStrictEqual(out.warnings, []);
});

test('update: a lost answer where the page holds NEITHER what was sent nor what it held — refused, NOT sent again, with where to look', async () => {
  const sdk = seeded()
    .script('push', { drop: reset() })
    .script('fetch', undefined, (s, type, id) => { s.pages.get(id).source = 'saved by someone else in the meantime'; });
  await assert.rejects(backend(sdk).update(ID, { source: 'new' }), (e) => {
    assert.strictEqual(e.outcome, 'unknown');
    assert.strictEqual(e.transient, false, 'the build must not re-run an update that may have landed');
    assert.strictEqual(e.pageId, ID);
    assert.match(e.message, /MAY HAVE LANDED or been overtaken/);
    assert.match(e.message, /a second send would overwrite whatever was saved since/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 1, 'never sent again blindly');
  assert.strictEqual(sdk.count('publishArtifact'), 0);
});

test('update: two sends with nothing landed and no usable answer stop there — never a third — and are UNKNOWN, not "nothing written": a send whose answer was lost can still land', async () => {
  const sdk = seeded().script('push', { drop: reset() }, { drop: reset() }, 'commit');
  await assert.rejects(backend(sdk).update(ID, { source: 'new' }), (e) => {
    assert.strictEqual(e.outcome, 'unknown', 'the page reading as it was is a snapshot: either send may still arrive');
    assert.strictEqual(e.pageId, ID);
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /sent twice/);
    assert.match(e.message, /NOT sent a third time/);
    assert.match(e.message, /can still land/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 2);
  assert.strictEqual(sdk.pages.get(ID).source, deployed().source);
});

// ── UPDATE: one turn identity, and a refused resend that settles nothing ──────────────────────────────────────────────

const TURN_ID = '77777777-0000-4000-8000-0000000000cc';
const turnCalls = (sdk) => sdk.of('addElement').filter((c) => c.args[3] && c.args[3].newTurn).map((c) => c.args[3].newTurn);

// The SDK keeps the id of a turn in its copy of the page, and the read that settles an unknown outcome REPLACES that copy with the server's. The resend then
// recorded a turn with new message ids, so when the first send was still in flight and landed beside it, the conversation held the prompt and the reply twice.
test('update: the turn keeps ONE identity across the settling read — the resend records the same turn, so a late duplicate collides on its message ids', async () => {
  const sdk = seeded().script('push', { drop: reset() }, 'commit');
  await backend(sdk, { newTurnId: () => TURN_ID.toUpperCase() }).update(ID, { source: 'new', prompt: 'Change it', agentMessage: 'Changed' });
  assert.strictEqual(sdk.count('pushArtifact'), 2, 'sent again, because the page was as it was');
  const turns = turnCalls(sdk);
  assert.strictEqual(turns.length, 2, 'the turn was added to the working copy for each send — the read in between replaced the copy that held the first');
  assert.deepStrictEqual(turns.map((t) => t.id), [TURN_ID, TURN_ID], 'under one identity, lower-cased');
  assert.deepStrictEqual(turns.map((t) => [t.prompt, t.agentMessage]), [['Change it', 'Changed'], ['Change it', 'Changed']]);

  // Without a seam the identity is minted — a GUID, the shape the SDK derives the message ids from — once per update, and a second update has its own.
  const minted = seeded().script('push', { drop: reset() }, 'commit');
  await backend(minted).update(ID, { source: 'new' });
  const [first, again] = turnCalls(minted);
  assert.match(first.id, GUID);
  assert.strictEqual(again.id, first.id);
  const other = seeded();
  await backend(other).update(ID, { source: 'newer' });
  assert.notStrictEqual(turnCalls(other)[0].id, first.id, 'a different update is a different turn');
});

test('update: a refused RESEND does not erase an unknown first send — the page still reads as it was, so the outcome is UNKNOWN (it used to be "nothing")', async () => {
  const sdk = seeded().script('push', { drop: reset() }, { drop: connectionError(429, 'Too many requests') });
  await assert.rejects(backend(sdk).update(ID, { source: 'new', caller: 'build' }), (e) => {
    assert.strictEqual(e.outcome, 'unknown', 'a first send whose answer was lost can still land after this read');
    assert.strictEqual(e.pageId, ID);
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /429/);
    assert.match(e.message, /can still land/);
    assert.match(e.message, /NOT sent a third time/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 2);
  assert.strictEqual(sdk.count('fetchArtifact'), 3, 'the baseline, the read that settled the first send, and the read after the refusal');
  assert.strictEqual(sdk.pages.get(ID).source, deployed().source);
});

test('update: a refused RESEND while the first send lands late — the read that follows the refusal finds the update and its turn: landed, once, published', async () => {
  const landsMeanwhile = (s, id) => {
    s.commit('genPage', id);
    throw connectionError(429, 'Too many requests');
  };
  const sdk = seeded().script('push', { drop: reset() }, landsMeanwhile);
  const out = await backend(sdk).update(ID, { source: 'new', prompt: 'Change it', agentMessage: 'Changed' });
  assert.strictEqual(sdk.count('pushArtifact'), 2);
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.deepStrictEqual(sdk.pages.get(ID).conversation.map((m) => m.message), ['first prompt', 'first reply', 'Change it', 'Changed'], 'the turn is recorded once');
  assert.match(out.warnings.join('\n'), /was lost.*had been written — so it was not sent again/s);
});

// A version conflict is the one refusal an update's FIRST send can settle: nothing was sent before it, and the SDK compared the page's version tokens before it wrote anything. On
// a resend it settles nothing: the tokens it names may be the first send's own, which landed — and a send whose answer was lost is still open.
test('update: a VERSION_CONFLICT the SDK reports on the RESEND does not erase an unknown first send — the page is read: unknown with its id, or landed once when the first send is found', async () => {
  const conflict = () => ({ saved: false, error: sdkError('VERSION_CONFLICT', 'Version conflict (412)') });
  const open = seeded().script('push', { drop: reset() }, { report: conflict() });
  await assert.rejects(backend(open).update(ID, { source: 'new', caller: 'build' }), (e) => {
    assert.strictEqual(e.outcome, 'unknown', 'a first send whose answer was lost can still land after this read');
    assert.strictEqual(e.pageId, ID);
    assert.strictEqual(e.transient, false);
    assert.match(e.message, /can still land/);
    return true;
  });
  assert.strictEqual(open.count('pushArtifact'), 2);
  assert.strictEqual(open.count('fetchArtifact'), 3, 'the baseline, the read that settled the first send, and the read after the refusal');

  // The first send lands while the resend is being refused: its tokens are the ones the conflict names, and the read that follows finds the update and its turn.
  const landsMeanwhile = (s, id) => { s.commit('genPage', id); return { type: 'genPage', id, ...conflict() }; };
  const landed = seeded().script('push', { drop: reset() }, landsMeanwhile);
  const out = await backend(landed).update(ID, { source: 'new', prompt: 'Change it', agentMessage: 'Changed' });
  assert.deepStrictEqual(landed.pages.get(ID).conversation.map((m) => m.message), ['first prompt', 'first reply', 'Change it', 'Changed'], 'the turn is recorded once');
  assert.strictEqual(landed.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /was lost.*had been written — so it was not sent again/s);
});

test('update: a resend the SDK refuses BEFORE sending it still leaves the first send open — unknown, not "nothing was written"', async () => {
  const refusal = sdkError('VALIDATION_ERROR', 'Generative page source does not compile');
  const sdk = seeded().script('push', { drop: reset() }).script('update', undefined, undefined, refusal);
  await assert.rejects(backend(sdk).update(ID, { source: 'new' }), (e) => {
    assert.strictEqual(e.outcome, 'unknown');
    assert.strictEqual(e.pageId, ID);
    assert.match(e.message, /MAY HAVE LANDED/);
    assert.match(e.message, /sending it once more was refused before anything was sent/);
    return true;
  });
  assert.strictEqual(sdk.count('pushArtifact'), 1, 'the resend was never made');
});

test('update: a filesystem error AFTER the change set committed (ENOSPC) is read, not reported as unwritten — the update landed, with its turn, and is published', async () => {
  const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  const sdk = seeded().script('push', { lose: full });
  const out = await backend(sdk).update(ID, { source: 'new', prompt: 'Change it', agentMessage: 'Changed' });
  assert.strictEqual(sdk.count('pushArtifact'), 1);
  assert.strictEqual(sdk.count('publishArtifact'), 1);
  assert.match(out.warnings.join('\n'), /ENOSPC.*had been written/s);

  const unreadable = seeded().script('push', { lose: full }).script('fetch', undefined, new Error('the read timed out'));
  await assert.rejects(backend(unreadable).update(ID, { source: 'new' }), (e) => e.outcome === 'unknown' && e.pageId === ID && /MAY HAVE LANDED/.test(e.message));
});

test('update: a lost answer whose read FAILS, or finds the page deleted, is refused with nothing sent again', async () => {
  const failed = seeded().script('push', { lose: reset() }).script('fetch', undefined, new Error('the read timed out'));
  await assert.rejects(backend(failed).update(ID, { source: 'new' }), (e) => e.outcome === 'unknown' && /MAY HAVE LANDED/.test(e.message) && /the read timed out/.test(e.message));
  assert.strictEqual(failed.count('pushArtifact'), 1);

  const gone = seeded().script('push', { lose: reset() }).script('fetch', undefined, (s, type, id) => { s.pages.delete(id); });
  await assert.rejects(backend(gone).update(ID, { source: 'new' }), (e) => e.outcome === 'unknown' && /it was deleted/.test(e.message));
  assert.strictEqual(gone.count('pushArtifact'), 1);
});

test('update: after an unknown outcome the standalone upload is told to run genpage-base.js check (with the file as ONE safe argument); the build is told to run again', async () => {
  const standalone = seeded().script('push', { drop: reset() }, { drop: reset() });
  await assert.rejects(backend(standalone).update(ID, { source: 'new', appId: APP, sourceFile: 'pages/overview.tsx', caller: 'upload' }), (e) => {
    assert.match(e.message, new RegExp(`node scripts/genpage-base\\.js check --env ${ENV.replace(/\./g, '\\.')} --app-id ${APP} --page-id ${ID} --file pages/overview\\.tsx`));
    assert.match(e.message, /"contentSame": true means the update landed/);
    return true;
  });

  // A file name no shell can be given literally is a placeholder, named as data — never pasted into a command.
  const hostile = seeded().script('push', { drop: reset() }, { drop: reset() });
  await assert.rejects(backend(hostile).update(ID, { source: 'new', appId: APP, sourceFile: 'a"b.tsx' }), (e) => {
    assert.match(e.message, /--file <file>/);
    assert.ok(!/--file a"b/.test(e.message));
    assert.match(e.message, /<file> is "a\\"b\.tsx"/);
    return true;
  });

  const build = seeded().script('push', { drop: reset() }, { drop: reset() });
  await assert.rejects(backend(build).update(ID, { source: 'new', caller: 'build' }), (e) => {
    assert.match(e.message, /Run the build again/);
    assert.ok(!/genpage-base\.js check/.test(e.message), 'the build keeps no base marker');
    return true;
  });
});

test('update: a publish that fails after a successful write is RETURNED with the page id, not thrown', async () => {
  const sdk = seeded().script('publish', new Error('PublishXml answered 500'));
  const out = await backend(sdk).update(ID, { source: 'new' });
  assert.strictEqual(out.pageId, ID);
  assert.strictEqual(out.publish.kind, 'failed');
  assert.strictEqual(sdk.pages.get(ID).source, 'new', 'the write stands');
});

test('every page write the backend can fail is marked transient:false, on the error itself', async () => {
  const failures = [];
  const createRefused = new FakeSdk(); createRefused.createError = sdkError('VALIDATION_ERROR', 'no');
  failures.push(backend(createRefused).create({ name: 'P', source: 'x' }));
  failures.push(backend(new FakeSdk().script('push', { drop: reset() }, { drop: reset() })).create({ name: 'P', source: 'x' }));
  failures.push(backend(new FakeSdk()).update(ID, { source: 'x' }));
  failures.push(backend(seeded().script('push', { drop: reset() }, { drop: reset() })).update(ID, { source: 'new' }));
  failures.push(backend(seeded().script('push', { drop: connectionError(400, 'no') })).update(ID, { source: 'new' }));
  for (const result of await Promise.allSettled(failures)) {
    assert.strictEqual(result.status, 'rejected');
    assert.strictEqual(result.reason.transient, false, `${result.reason.message}`);
  }
});

// The build has a retry of its own for a halt it judges transient (isTransientHalt, build-model-app.js), and a retry of a page write is a second send: a create
// would mint a second page beside one that landed, an update could record its turn twice. The text of these errors quotes the page's name — user text, so a page
// called "SQL Timeouts" reads as a SQL timeout — and the SDK's own words ("try again later", a 503). `transient: false` is what that check reads, on the error and
// on the halt that wraps it; the words alone DO read as transient (the control), so it is the marker that is tested.
test('no error a page write raises is one the build retries — whatever the page is called, whatever the service said', async () => {
  const { isTransientHalt } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
  const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const TRY_AGAIN = connectionError(503, 'The service is unavailable. Please try again later.');
  let controls = 0;
  for (const pageName of ['SQL Timeouts', 'Concurrent Deletes', 'Overview']) {
    const scenarios = [
      ['create: sent twice, no usable answer', () => backend(new FakeSdk().script('push', { drop: TRY_AGAIN }, { drop: TRY_AGAIN })).create({ name: pageName, source: 'x' })],
      ['create: unknown outcome, the read fails', () => backend(new FakeSdk().script('push', { lose: TRY_AGAIN }).script('fetch', TRY_AGAIN)).create({ name: pageName, source: 'x' })],
      ['create: a 4xx', () => backend(new FakeSdk().script('push', { drop: connectionError(403, 'Forbidden — try again later') })).create({ name: pageName, source: 'x' })],
      ['create: refused before writing', async () => { const sdk = new FakeSdk(); sdk.createError = sdkError('VALIDATION_ERROR', 'SQL timeout while resolving the data source'); return backend(sdk).create({ name: pageName, source: 'x' }); }],
      ['update: overtaken', () => backend(seeded({ name: pageName }).script('push', { drop: TRY_AGAIN }).script('fetch', undefined, (s, t, id) => { s.pages.get(id).source = 'theirs'; })).update(ID, { source: 'new' })],
      ['update: sent twice, no usable answer', () => backend(seeded({ name: pageName }).script('push', { drop: TRY_AGAIN }, { drop: TRY_AGAIN })).update(ID, { source: 'new' })],
      ['update: read fails after an unknown outcome', () => backend(seeded({ name: pageName }).script('push', { lose: TRY_AGAIN }).script('fetch', undefined, TRY_AGAIN)).update(ID, { source: 'new' })],
      ['update: the push is refused', () => backend(seeded({ name: pageName }).script('push', { drop: connectionError(403, 'Forbidden — try again later') })).update(ID, { source: 'new' })],
    ];
    for (const [what, run] of scenarios) {
      const label = `${what}, page "${pageName}"`;
      const error = await run().then(() => null, (e) => e);
      assert.ok(error, label);
      assert.strictEqual(error.transient, false, `${label}: marked`);
      assert.strictEqual(isTransientHalt(error), false, `${label}: bare`);
      assert.strictEqual(isTransientHalt(new BuildHalt(`pages failed: ${error.message}`, { phase: 'pages', code: 'sdk-error', cause: error })), false, `${label}: as the runner wraps it`);
      if (isTransientHalt(new Error(error.message))) controls += 1;
    }
  }
  assert.ok(controls >= 10, `the marker is what stops the retry: without it ${controls} of these would read as transient`);
});

// ── typed push outcomes (a newer SDK; INJECTED through the real push-result adapter) ─────────────────────────────────
// The newer SDK reports a genPage version conflict only by value, and its preparation conflict does not cover genPage, so these
// rows cannot be produced by either real bundle (push-consumers-differential.test.js drives the real ones): each is the adapter's
// own answer (engine/transport/push-result.js) for a typed result, handed to the backend by the stand-in SDK.
const SDK_CORE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const { createPushResultAdapter } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');
const { retryPolicyFor, RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const typedAdapter = createPushResultAdapter(SDK_CORE, { typed: true });
const typedRow = (result) => ({ report: typedAdapter.single({ type: 'genPage', id: ID, ...result }) });
const versionConflict = () => new SDK_CORE.SdkError('VERSION_CONFLICT', 'Version conflict (412)');

test('create: the counter-example — a version conflict answered by value with nothing read back: without facts (today) it is sent again and published; with the newer SDK\'s zero-write refusal it stops, nothing written, one send', async () => {
  const today = new FakeSdk().script('push', { report: { saved: false, error: sdkError('VERSION_CONFLICT', 'Version conflict (412)') } }, 'commit');
  await backend(today).create({ name: 'P', source: 'src' });
  assert.deepStrictEqual([today.count('pushArtifact'), today.count('fetchArtifact'), today.count('publishArtifact')], [2, 1, 1], 'today: read, absent, sent again, published');

  const newer = new FakeSdk().script('push', typedRow({ outcome: 'refused', error: versionConflict() }), 'commit');
  await assert.rejects(backend(newer).create({ name: 'P', source: 'src' }), (e) => {
    assert.deepStrictEqual([e.code, e.outcome, e.transient], ['VERSION_CONFLICT', 'nothing', false]);
    assert.match(e.message, /was not created \(nothing was written\)/);
    return true;
  });
  assert.deepStrictEqual([newer.count('pushArtifact'), newer.count('fetchArtifact'), newer.count('publishArtifact')], [1, 0, 0]);
});

test('create and update: a version conflict whose facts say part of the push committed is never sent again, read for or published — the error says what committed', async () => {
  const partial = () => typedRow({ outcome: 'partial', error: versionConflict(), effects: [{ phase: 'content', operation: 'update', targetId: ID }], primary: 'committed', local: { kind: 'recorded' }, publish: { kind: 'notRequested' } });
  for (const [what, sdk, run] of [
    ['create', new FakeSdk().script('push', partial(), 'commit'), (s) => backend(s).create({ name: 'P', source: 'src' })],
    ['update', seeded().script('push', partial(), 'commit'), (s) => backend(s).update(ID, { source: 'new' })],
  ]) {
    const reads = what === 'update' ? 1 : 0;
    await assert.rejects(run(sdk), (e) => {
      assert.deepStrictEqual([e.code, e.outcome, e.transient, e.pageId], ['VERSION_CONFLICT', 'unknown', false, ID], what);
      assert.match(e.message, new RegExp(`applied only in part .*committed and NOT undone: content update ${ID}.*NOT sent again and NOT published.*Read page ${ID} back`, 's'), what);
      assert.strictEqual(retryPolicyFor(e), RETRY.NEVER, what);
      return true;
    });
    assert.deepStrictEqual([sdk.count('pushArtifact'), sdk.count('fetchArtifact'), sdk.count('publishArtifact')], [1, reads, 0], `${what}: only the baseline read of an update`);
  }
});

test('create: an unknown outcome the adapter THROWS with a stale read behind it (an absent page) is not sent again — the halt carries the adapter\'s error as its cause', async () => {
  let thrown;
  const sdk = new FakeSdk().script('push', () => {
    try { typedAdapter.single({ type: 'genPage', id: ID, outcome: 'unknown', error: connectionError(503, 'unavailable'), knownEffects: [], primary: 'unknown', local: { kind: 'recorded' }, publish: { kind: 'notRequested' } }); } catch (e) { thrown = e; }
    throw thrown;
  }, 'commit');
  await assert.rejects(backend(sdk).create({ name: 'P', source: 'src' }), (e) => {
    assert.strictEqual(e.cause, thrown);
    assert.strictEqual(e.code, 'PUSH_OUTCOME_UNKNOWN');
    return true;
  });
  assert.deepStrictEqual([sdk.count('pushArtifact'), sdk.count('fetchArtifact'), sdk.count('publishArtifact')], [1, 0, 0]);
});

// The scheduling of today's paths (no push facts): the promise turns from the call to its settling, counted by a marker that yields
// once per turn. The reading of the facts added no await to create or update, so each count is the one the backend had before it
// (measured at the integration base and at this change: identical); a change here moves when a caller's code runs.
test('scheduling: the typed-outcome checks add no promise turn to any of today\'s create or update paths', async () => {
  const turns = async (start) => {
    let n = 0;
    let done = false;
    start().then(() => { done = true; }, () => { done = true; });
    while (!done) { await null; n += 1; }
    return n;
  };
  const conflict = () => ({ report: { saved: false, error: sdkError('VERSION_CONFLICT', 'c') } });
  const fresh = (...push) => backend(new FakeSdk().script('push', ...push)).create({ name: 'P', source: 's' });
  const again = (...push) => backend(seeded().script('push', ...push)).update(ID, { source: 'new' });
  const got = {
    commit: await turns(() => fresh('commit')),
    dropThenCommit: await turns(() => fresh({ drop: reset() }, 'commit')),
    lost: await turns(() => fresh({ lose: reset() })),
    refused: await turns(() => fresh({ drop: sdkError('VALIDATION_ERROR', 'x') })),
    conflictThenCommit: await turns(() => fresh(conflict(), 'commit')),
    update: await turns(() => again('commit')),
    updateDropThenCommit: await turns(() => again({ drop: reset() }, 'commit')),
    updateConflict: await turns(() => again(conflict())),
  };
  assert.deepStrictEqual(got, { commit: 11, dropThenCommit: 16, lost: 15, refused: 7, conflictThenCommit: 16, update: 13, updateDropThenCommit: 21, updateConflict: 10 });
});
