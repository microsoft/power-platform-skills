'use strict'; // @test area=build layer=unit kind=behaviour
// A host whose page readers have no parser (engine/features/pages/typescript-views.js createPageViews with no loader: `parser: false`),
// with a page the pages phase cannot read without one, is refused at the writer's entry - typed as the phase refuses it
// (pages-parser-unavailable, never retried) - before the build lease and before ANY request: not after the earlier phases have sent and
// written. The marker is a plain value that the ports' take used to leave behind (engine/ports/writer.js takeWriterPorts now carries it), so
// the case goes through the composed entry (engine/build/entry-pair.js entriesOver), which takes the host's ports first and hands the body
// what it took. Pages the reader can read without a parser, a reader that has its parser or says nothing, a dry run and an apply without
// the pages phase all pass the entry as before (here: they reach the lease, where the test stops them). On Node through the writer's own
// body; in bare V8 through the composed entry, the ports' take and the refusal, which are the engine's.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createPageViews } = require('../../../../../../plugins/model-apps/engine/features/pages/typescript-views.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { takeWriterPorts } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const { nodeWriterPorts, nodeWriterDefaults } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { runSdkBuild: writerBody } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');

const ENV = 'https://contoso.crm.dynamics.com';
const UNSETTLED = 'interface Api { <U>(x: U): U; }';
const NAV = (key) => `Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_${key}", data: {} });`;
const page = (name, body = '') => `export default function ${name}() { ${body} return null; }`;
const pageSpec = (key, name, extra = {}) => ({ key, name, source: { kind: 'tsx', codeFile: `${key}.tsx` }, ...extra });
const TWO_PAGES = [pageSpec('overview', 'Overview', { navigatesTo: [{ targetKey: 'detail' }] }), pageSpec('detail', 'Detail')];
const NEEDS_PARSER = { 'overview.tsx': `${UNSETTLED}\n${page('Overview')}\nfunction go() { ${NAV('detail')} }\n`, 'detail.tsx': page('Detail') };
const NEEDS_NONE = { 'overview.tsx': page('Overview', NAV('detail')), 'detail.tsx': page('Detail') };
const REACHED_LEASE = 'the entry reached the build lease';

const NO_PARSER = {
  name: 'BuildHalt',
  message: 'page "Overview" cannot be read for certain on this host: its source holds a construct only the TypeScript parser settles, and the page reader the host handed the build has no parser (No TypeScript parser was handed to the page reader.) \u2014 the build\'s writer has sent nothing and written nothing; build it where the page reader has a TypeScript parser (the plugin\'s command line does)',
  code: 'pages-parser-unavailable',
  phase: 'pages',
  recoverable: false,
  retry: 'never',
};
const ENOENT = (file) => Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' });
const UNREADABLE = {
  name: 'BuildHalt',
  message: 'page "Overview" cannot be deployed: its source /memory/app/overview.tsx could not be read (ENOENT: no such file or directory, open \'/memory/app/overview.tsx\') \u2014 the page reader the host handed the build has no parser, so a source it has not read cannot be known to build; the build\'s writer has sent nothing and written nothing',
  code: 'pages-source-unreadable',
  phase: 'pages',
  recoverable: false,
  retry: 'never',
};
// A files port that answers overview.tsx with bytes that are not UTF-8 (0xff 0xfe): the scan's own refusal, met at the entry.
const NOT_UTF8_BYTES = (read) => (p) => (p.endsWith('/overview.tsx') ? Uint8Array.from([0x65, 0xff, 0xfe, 0x66]) : read(p));
const NOT_UTF8 = { ...UNREADABLE, message: `page "Overview" cannot be deployed: the page source is not valid UTF-8 \u2014 a page is stored as UTF-8 text, and sending it with bytes replaced would deploy something other than what was checked. Save the file as UTF-8 and run it again. \u2014 the page reader the host handed the build has no parser, so a source it has not read cannot be known to build; the build's writer has sent nothing and written nothing`, code: 'pages-source-not-utf8' };
// A files port whose first read of overview.tsx fails (ENOENT), and reads it after: the file a build met while an editor saved it.
const FAILS_FIRST = (read) => { let first = true; return (p) => { if (first && p.endsWith('/overview.tsx')) { first = false; throw ENOENT(p); } return read(p); }; };
// The same for detail.tsx, read after overview.tsx: the entry checks each page as it reads it, and a source it cannot read still comes
// before a page read earlier that needs the parser.
const DETAIL_FAILS_FIRST = (read) => { let first = true; return (p) => { if (first && p.endsWith('/detail.tsx')) { first = false; throw ENOENT(p); } return read(p); }; };
const DETAIL_UNREADABLE = { ...UNREADABLE, message: UNREADABLE.message.replace('page "Overview"', 'page "Detail"').replaceAll('/memory/app/overview.tsx', '/memory/app/detail.tsx') };

// Each case: the page readers (made in the realm under test: `views` is that realm's typescript-views.js), the app's files, and the options.
const CASES = {
  'no parser, a page that needs one: refused at the entry': { readers: (views) => views.createPageViews(), files: NEEDS_PARSER },
  'no parser, a source whose first read fails: refused at the entry': { readers: (views) => views.createPageViews(), files: NEEDS_PARSER, reads: FAILS_FIRST, refused: UNREADABLE },
  'no parser, a source needing none whose first read fails: refused at the entry': { readers: (views) => views.createPageViews(), files: NEEDS_NONE, reads: FAILS_FIRST, refused: UNREADABLE },
  'no parser, a page that needs one before a source whose first read fails: refused at the entry for the read': { readers: (views) => views.createPageViews(), files: NEEDS_PARSER, reads: DETAIL_FAILS_FIRST, refused: DETAIL_UNREADABLE },
  'no parser, a source that is not UTF-8: refused at the entry': { readers: (views) => views.createPageViews(), files: NEEDS_NONE, reads: NOT_UTF8_BYTES, refused: NOT_UTF8 },
  'no parser, pages that need none: the entry passes': { readers: (views) => views.createPageViews(), files: NEEDS_NONE },
  'no parser, a dry run: the entry passes': { readers: (views) => views.createPageViews(), files: NEEDS_PARSER, opts: { apply: false } },
  'no parser, an apply without the pages phase: the entry passes': { readers: (views) => views.createPageViews(), files: NEEDS_PARSER, opts: { phases: ['solution', 'tables'] } },
  'a reader that has its parser: the entry passes': { readers: () => nodeWriterPorts().pageViews, files: NEEDS_PARSER, node: true },
  'a reader that says nothing of a parser: the entry passes': { readers: (views) => ({ guessedPageViews: views.createPageViews().guessedPageViews }), files: NEEDS_PARSER },
  'a marker whose read throws is unknown: the entry passes': {
    readers: (views) => ({ guessedPageViews: views.createPageViews().guessedPageViews, get parser() { throw new Error('unreadable'); } }),
    files: NEEDS_PARSER,
  },
};

const failureOf = (error) => {
  const out = { name: error.name, message: error.message };
  for (const key of ['code', 'phase', 'recoverable', 'retry']) if (error[key] !== undefined) out[key] = error[key];
  return out;
};

// One case on a composed entry: `compose(portsOf)` answers its runSdkBuild. Every property the build reads of its SDKs is recorded (a request
// starts with one), the lease is a stand-in that records its call and stops the run, and the memory files are compared before and after.
// `bytesOf` copies what the files port reads into the realm under test's own Uint8Array, as a host of that realm hands it.
async function transcript(compose, views, c, bytesOf = (bytes) => bytes) {
  const memory = createMemoryWriterPorts({ root: '/memory' });
  memory.state.ports.files.mkdirp('/memory/app');
  for (const [name, text] of Object.entries(c.files)) memory.state.ports.files.writeAtomic(`/memory/app/${name}`, text);
  const before = Object.keys(c.files).map((name) => memory.state.ports.files.readText(`/memory/app/${name}`));
  const sent = [];
  const sdk = new Proxy({}, { get: (_, key) => { sent.push(String(key)); throw new Error('a request was made'); } });
  const leased = [];
  const leases = { ...memory.ports.leases, withBuild: () => { leased.push('withBuild'); throw new Error(REACHED_LEASE); } };
  const read = (c.reads || ((r) => r))((p) => memory.ports.files.readBytes(p));
  const files = { ...memory.ports.files, readBytes: (p) => bytesOf(read(p)) };
  const ports = { ...memory.ports, files, leases, pageViews: c.readers(views) };
  const runSdkBuild = compose(() => ports);
  const opts = { apply: true, appDir: '/memory/app', workspaceDir: '/memory/ws', env: ENV, sdk, provisionSdk: sdk, warn: () => {}, ...(c.opts || {}) };
  let failure;
  try {
    await runSdkBuild({ schemaVersion: 2, app: { name: 'Contoso', uniqueName: 'contoso_app' }, pages: c.pages || TWO_PAGES }, opts);
  } catch (error) {
    failure = failureOf(error);
  }
  const after = Object.keys(c.files).map((name) => memory.state.ports.files.readText(`/memory/app/${name}`));
  return { failure, sent, leased, sourcesKept: JSON.stringify(after) === JSON.stringify(before), diagnostics: memory.lines() };
}

const onNode = (c) => transcript((portsOf) => entriesOver(writerBody, { portsOf, defaults: nodeWriterDefaults }).runSdkBuild, { createPageViews }, c);

test('a page reader with no parser and a page that needs one is refused at the writer\'s entry, before the lease and any request', async () => {
  const out = await onNode(CASES['no parser, a page that needs one: refused at the entry']);
  assert.deepStrictEqual(out, { failure: NO_PARSER, sent: [], leased: [], sourcesKept: true, diagnostics: [] });
});

test('with no parser, a page source the entry cannot read is refused there, named with its read error, before the lease and any request', async () => {
  for (const [name, c] of Object.entries(CASES)) {
    if (!c.refused) continue;
    assert.deepStrictEqual(await onNode(c), { failure: c.refused, sent: [], leased: [], sourcesKept: true, diagnostics: [] }, name);
  }
});

test('every other reader, page and run passes the entry as before: it reaches the build lease (or, for a dry run, a request)', async () => {
  for (const [name, c] of Object.entries(CASES)) {
    if (name === 'no parser, a page that needs one: refused at the entry' || c.refused) continue;
    const out = await onNode(c);
    assert.notEqual(out.failure.code, 'pages-parser-unavailable', name);
    if (c.opts && c.opts.apply === false) assert.ok(out.sent.length > 0, `${name}: a dry run goes on to read`);
    else assert.deepStrictEqual({ failure: out.failure.message, leased: out.leased, sent: out.sent }, { failure: REACHED_LEASE, leased: ['withBuild'], sent: [] }, name);
  }
});

test('the local route\'s page reader says it has its parser, and the ports\' take keeps the marker through every re-take', () => {
  const host = nodeWriterPorts();
  assert.equal(host.pageViews.parser, true);
  const first = takeWriterPorts('first', host);
  assert.equal(first.pageViews.parser, true);
  assert.equal(takeWriterPorts('again', first).pageViews.parser, true);
  const parserless = takeWriterPorts('first', { ...host, pageViews: createPageViews() });
  assert.equal(takeWriterPorts('again', parserless).pageViews.parser, false);
  assert.deepStrictEqual(Object.keys(takeWriterPorts('first', { ...host, pageViews: { guessedPageViews() {} } }).pageViews), ['guessedPageViews']);
  // A getter that answers the readers once, then null, is read once: the take answers the readers it was handed, and their marker.
  let reads = 0;
  const once = Object.defineProperty({ ...host }, 'pageViews', { get: () => (reads++ === 0 ? createPageViews() : null) });
  assert.equal(takeWriterPorts('once', once).pageViews.parser, false);
  assert.equal(reads, 1);
});

test('in bare V8 the composed entry, the ports\' take and the refusal answer every case as on Node', async () => {
  const realm = loadBare({ pair: 'build/entry-pair.js', writer: 'ports/writer.js', part: 'build/writer/pages-create.js', views: 'features/pages/typescript-views.js', stages: 'support/stages.js' });
  const bare = realm.exports;
  const BareBytes = vm.runInContext('Uint8Array', realm.context);
  // The writer's body as far as its first write (engine/build/writer/entry.js runSdkBuild): the ports taken, the refusal, then the lease - or,
  // for a dry run, its first read of the SDK.
  const body = async (spec, opts, ops, bound, ports) => {
    let taken = bare.writer.takeWriterPorts('runSdkBuild', ports);
    if (taken.pageViews.parser === false && opts.apply && (opts.phases || bare.stages.PHASES).includes('pages')) taken = bare.part.refuseParserlessBuild(taken, spec, opts, opts.phases || bare.stages.PHASES);
    if (!opts.apply) return opts.sdk.retrieveMultiple;
    return taken.leases.withBuild({}, () => {});
  };
  for (const [name, c] of Object.entries(CASES)) {
    if (c.node) continue;
    const inBare = await transcript((portsOf) => bare.pair.entriesOver(body, { portsOf }).runSdkBuild, bare.views, c, (bytes) => BareBytes.from(bytes));
    const node = await onNode(c);
    if (c.opts && c.opts.apply === false) {
      assert.deepStrictEqual([inBare.leased, node.leased, inBare.sent.length > 0, node.sent.length > 0], [[], [], true, true], name);
      continue;
    }
    assert.deepStrictEqual(inBare, node, name);
    if (name === 'no parser, a page that needs one: refused at the entry') assert.deepStrictEqual([inBare.failure, inBare.sent, inBare.leased], [NO_PARSER, [], []]);
    if (c.refused) assert.deepStrictEqual([inBare.failure, inBare.sent, inBare.leased], [c.refused, [], []], name);
  }
});

// The pages phase builds what the entry checked: on a host with no parser the entry answers ports whose files port answers each page
// source with the bytes it checked, so a source saved again between that read and the phase's (here: replaced by a version only the
// parser settles) is not what the phase reads - its own late refusal (pages-create.js refuseParserlessReader, pages.js) passes over the
// held ports, where over the host's own it would stop the build after earlier phases had written. Any other file reads through.
async function heldThrough(part, writer, views, bytesOf) {
  const memory = createMemoryWriterPorts({ root: '/memory' });
  memory.state.ports.files.mkdirp('/memory/app');
  for (const [name, text] of Object.entries(NEEDS_NONE)) memory.state.ports.files.writeAtomic(`/memory/app/${name}`, text);
  memory.state.ports.files.writeAtomic('/memory/app/other.txt', 'before');
  let reads = 0;
  const files = { ...memory.ports.files, readBytes: (p) => { reads += 1; return bytesOf(memory.ports.files.readBytes(p)); } };
  const taken = writer.takeWriterPorts('runSdkBuild', { ...memory.ports, files, pageViews: views.createPageViews() });
  const spec = { schemaVersion: 2, app: { name: 'Contoso' }, pages: TWO_PAGES };
  const opts = { apply: true, appDir: '/memory/app' };
  const held = part.refuseParserlessBuild(taken, spec, opts, ['pages']);
  const readsAtEntry = reads;
  memory.state.ports.files.writeAtomic('/memory/app/overview.tsx', NEEDS_PARSER['overview.tsx']);
  memory.state.ports.files.writeAtomic('/memory/app/other.txt', 'after');
  const text = (ports, file) => new TextDecoder().decode(ports.files.readBytes(file));
  const lateRefusal = (ports) => { try { part.refuseParserlessReader({ callInputs: { ports }, spec, opts }); return null; } catch (e) { return e.code; } };
  return JSON.stringify({
    readsAtEntry,
    heldIsFrozen: Object.isFrozen(held) && Object.isFrozen(held.files),
    parser: held.pageViews.parser,
    overview: text(held, '/memory/app/overview.tsx') === NEEDS_NONE['overview.tsx'],
    other: text(held, '/memory/app/other.txt'),
    lateOverHeld: lateRefusal(held),
    lateOverHost: lateRefusal(taken),
    hostReadsTheNewFile: text(taken, '/memory/app/overview.tsx') === NEEDS_PARSER['overview.tsx'],
  });
}

test('with no parser, the pages phase reads the page sources the entry checked, on Node and in bare V8', async () => {
  const node = await heldThrough(require('../../../../../../plugins/model-apps/engine/build/writer/pages-create.js'), { takeWriterPorts }, { createPageViews }, (b) => b);
  assert.deepStrictEqual(JSON.parse(node), {
    readsAtEntry: 2, heldIsFrozen: true, parser: false, overview: true, other: 'after', lateOverHeld: null, lateOverHost: 'pages-parser-unavailable', hostReadsTheNewFile: true,
  });
  const realm = loadBare({ writer: 'ports/writer.js', part: 'build/writer/pages-create.js', views: 'features/pages/typescript-views.js' });
  const BareBytes = vm.runInContext('Uint8Array', realm.context);
  assert.equal(await heldThrough(realm.exports.part, realm.exports.writer, realm.exports.views, (b) => BareBytes.from(b)), node);
});

// The build owns the bytes it checked: a host whose files port answers a buffer it reuses (here: one buffer per file, written over in place
// at the lease, as a pooled reader would) cannot change what the pages phase deploys after the check. The bytes held are a copy of the
// read, of the same kind (a Buffer stays a Buffer on Node), made before they are decoded, so the check and the deploy see one text.
async function ownedThrough(part, writer, views, bytesOf, isKind) {
  const memory = createMemoryWriterPorts({ root: '/memory' });
  memory.state.ports.files.mkdirp('/memory/app');
  for (const [name, text] of Object.entries(NEEDS_NONE)) memory.state.ports.files.writeAtomic(`/memory/app/${name}`, text);
  const buffers = new Map();
  const readBytes = (p) => { if (!buffers.has(p)) buffers.set(p, bytesOf(memory.ports.files.readBytes(p))); return buffers.get(p); };
  const taken = writer.takeWriterPorts('runSdkBuild', { ...memory.ports, files: { ...memory.ports.files, readBytes }, pageViews: views.createPageViews() });
  const held = part.refuseParserlessBuild(taken, { schemaVersion: 2, app: { name: 'Contoso' }, pages: TWO_PAGES }, { apply: true, appDir: '/memory/app' }, ['pages']);
  const reused = buffers.get('/memory/app/overview.tsx');
  const at = new TextDecoder().decode(reused).indexOf('Overview');
  new TextEncoder().encodeInto('Tampered', reused.subarray(at));
  const deployed = held.files.readBytes('/memory/app/overview.tsx');
  return JSON.stringify({
    hostBufferNow: new TextDecoder().decode(reused) === NEEDS_NONE['overview.tsx'].replace('Overview', 'Tampered'),
    deployed: new TextDecoder().decode(deployed) === NEEDS_NONE['overview.tsx'],
    sameKind: isKind(deployed),
    sameEveryRead: held.files.readBytes('/memory/app/overview.tsx') === deployed,
  });
}

test('with no parser, a host that reuses its read buffer after the check cannot change the page deployed, on Node and in bare V8', async () => {
  const node = await ownedThrough(require('../../../../../../plugins/model-apps/engine/build/writer/pages-create.js'), { takeWriterPorts }, { createPageViews }, (b) => Buffer.from(b), Buffer.isBuffer);
  assert.deepStrictEqual(JSON.parse(node), { hostBufferNow: true, deployed: true, sameKind: true, sameEveryRead: true });
  const realm = loadBare({ writer: 'ports/writer.js', part: 'build/writer/pages-create.js', views: 'features/pages/typescript-views.js' });
  const BareBytes = vm.runInContext('Uint8Array', realm.context);
  assert.equal(await ownedThrough(realm.exports.part, realm.exports.writer, realm.exports.views, (b) => BareBytes.from(b), (b) => b instanceof BareBytes), node);
});

// A composition that hands no page backend maker (engine/ports/writer.js WRITER_DEFAULTS_WHEN_USED genpageSdk) is refused at the writer's
// entry when the build will make one - an apply with the pages phase, declared pages and no `opts.genpage` - typed, naming the member,
// never retried, before the lease and before any request: not in the pages phase, after the solution, the tables and the app had been
// written. A build that will not make one (a backend handed, no pages phase, a dry run, no declared page) passes the entry as before.
// The pages phase still refuses where it would call the maker (pages-phase-bare-v8.test.js), for an existing app whose spec dropped
// every page, which the entry cannot know of.
test('a composition that hands no page backend maker is refused at the entry when the build will make one, and only then', async () => {
  const { retryPolicyFor, RETRY } = require('../../../../../../plugins/model-apps/engine/transport/retry-policy.js');
  const { genpageSdk: _, ...withoutBackend } = nodeWriterDefaults;
  const compose = (portsOf) => entriesOver(writerBody, { portsOf, defaults: Object.freeze(withoutBackend) }).runSdkBuild;
  const reader = { readers: () => nodeWriterPorts().pageViews, files: NEEDS_PARSER };
  const refused = await transcript(compose, { createPageViews }, reader);
  assert.deepStrictEqual(refused, { failure: { name: 'TypeError', message: 'runSdkBuild: the host must supply genpageSdk', code: 'PORT_MISSING' }, sent: [], leased: [], sourcesKept: true, diagnostics: [] });
  let thrown;
  const memory = createMemoryWriterPorts({ root: '/memory' });
  try { await compose(() => memory.ports)({ schemaVersion: 2, app: { name: 'Contoso' }, pages: TWO_PAGES }, { apply: true, appDir: '/memory/app', env: ENV }); } catch (e) { thrown = e; }
  assert.deepStrictEqual([[...thrown.ports], thrown.transient, retryPolicyFor(thrown)], [['genpageSdk'], false, RETRY.NEVER]);
  const passes = {
    'a backend handed': { ...reader, opts: { genpage: {} } },
    'no pages phase': { ...reader, opts: { phases: ['solution', 'tables'] } },
    'a dry run': { ...reader, opts: { apply: false } },
  };
  for (const [name, c] of Object.entries(passes)) {
    const out = await transcript(compose, { createPageViews }, c);
    if (c.opts.apply === false) assert.ok(out.sent.length > 0 && out.leased.length === 0, `${name}: a dry run goes on to read`);
    else assert.deepStrictEqual({ failure: out.failure.message, leased: out.leased, sent: out.sent }, { failure: REACHED_LEASE, leased: ['withBuild'], sent: [] }, name);
  }
  const pageless = await transcript(compose, { createPageViews }, { ...reader, pages: [] });
  assert.deepStrictEqual({ failure: pageless.failure.message, leased: pageless.leased }, { failure: REACHED_LEASE, leased: ['withBuild'] }, 'no declared page');
});
