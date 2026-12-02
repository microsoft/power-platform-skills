'use strict'; // @test area=build layer=unit kind=behaviour
// A host whose page readers have no parser (engine/features/pages/typescript-views.js createPageViews with no loader: `parser: false`),
// with a page the pages phase cannot read without one, is refused at the writer's entry — typed as the phase refuses it
// (pages-parser-unavailable, never retried) — before the build lease and before ANY request: not after the earlier phases have sent and
// written. The marker is a plain value that the ports' take used to leave behind (engine/ports/writer.js takeWriterPorts now carries it), so
// the case goes through the composed entry (engine/build/entry-pair.js entriesOver), which takes the host's ports first and hands the body
// what it took. Pages the reader can read without a parser, a reader that has its parser or says nothing, a dry run and an apply without
// the pages phase all pass the entry as before (here: they reach the lease, where the test stops them). On Node through the writer's own
// body; in bare V8 through the composed entry, the ports' take and the refusal, which are the engine's.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { loadBare } = require('../../engine/tests/helpers/bare-vm.js');
const { createPageViews } = require('../../engine/features/pages/typescript-views.js');
const { entriesOver } = require('../../engine/build/entry-pair.js');
const { takeWriterPorts } = require('../../engine/ports/writer.js');
const { createMemoryWriterPorts } = require('./helpers/memory-writer-ports.js');
const { nodeWriterPorts, nodeWriterDefaults } = require('../lib/sdk-build.js');
const { runSdkBuild: writerBody } = require('../lib/build-writer/entry.js');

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
  message: 'page "Overview" cannot be read for certain on this host: its source holds a construct only the TypeScript parser settles, and the page reader the host handed the build has no parser (No TypeScript parser was handed to the page reader.) — nothing of the build was sent or written; build it where the page reader has a TypeScript parser (the plugin\'s command line does)',
  code: 'pages-parser-unavailable',
  phase: 'pages',
  recoverable: false,
  retry: 'never',
};

// Each case: the page readers (made in the realm under test: `views` is that realm's typescript-views.js), the app's files, and the options.
const CASES = {
  'no parser, a page that needs one: refused at the entry': { readers: (views) => views.createPageViews(), files: NEEDS_PARSER },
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
  const files = { ...memory.ports.files, readBytes: (p) => bytesOf(memory.ports.files.readBytes(p)) };
  const ports = { ...memory.ports, files, leases, pageViews: c.readers(views) };
  const runSdkBuild = compose(() => ports);
  const opts = { apply: true, appDir: '/memory/app', workspaceDir: '/memory/ws', env: ENV, sdk, provisionSdk: sdk, warn: () => {}, ...(c.opts || {}) };
  let failure;
  try {
    await runSdkBuild({ schemaVersion: 2, app: { name: 'Contoso', uniqueName: 'contoso_app' }, pages: TWO_PAGES }, opts);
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

test('every other reader, page and run passes the entry as before: it reaches the build lease (or, for a dry run, a request)', async () => {
  for (const [name, c] of Object.entries(CASES)) {
    if (name === 'no parser, a page that needs one: refused at the entry') continue;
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
  // The writer's body as far as its first write (lib/build-writer/entry.js runSdkBuild): the ports taken, the refusal, then the lease — or,
  // for a dry run, its first read of the SDK.
  const body = async (spec, opts, ops, bound, ports) => {
    const taken = bare.writer.takeWriterPorts('runSdkBuild', ports);
    if (taken.pageViews.parser === false && opts.apply && (opts.phases || bare.stages.PHASES).includes('pages')) bare.part.refuseParserlessBuild(taken, spec, opts, opts.phases || bare.stages.PHASES);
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
  }
});
