'use strict'; // @test area=build layer=unit kind=behaviour
// The pages phase's page readers (the writer's `pageViews` port) at the phase's own boundary, in bare V8 and on Node:
//   - the port is read ONCE (engine/build/writer/pages-create.js takePageReader). A getter that hands the reader once and null after reads
//     every page the same as the plain reader; a port that is absent, null, not a function or a getter that throws is refused, typed
//     (PORT_MISSING), before any source is read or hashed;
//   - page readers with no parser (engine/features/pages/typescript-views.js createPageViews with no loader) are refused, typed
//     (pages-parser-unavailable), when a page needs the parser - before the phase takes its lease, writes a pending record or sends anything;
//     the pages they can read, and every page with the plugin's own reader, pass.

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { readerPortTranscript, parserlessTranscript, PARSERLESS_CASES } = require('../../../engine/tests/helpers/pages-create-cases.js');
const { createPageViews } = require('../../../../../../plugins/model-apps/engine/features/pages/typescript-views.js');
const { nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const nodePart = require('../../../../../../plugins/model-apps/engine/build/writer/pages-create.js');
const { pagesPhase } = require('../../../../../../plugins/model-apps/engine/build/writer/pages.js');

const plain = (v) => JSON.parse(JSON.stringify(v));
const bareRealm = () => loadBare({ part: 'build/writer/pages-create.js', cases: 'tests/helpers/pages-create-cases.js', sha: 'support/sha256.js', views: 'features/pages/typescript-views.js' }).exports;

const REFUSED = { name: 'TypeError', message: 'pages phase: the host must supply pageViews.guessedPageViews', code: 'PORT_MISSING', transient: false };
const NO_PARSER = (name) => ({
  name: 'BuildHalt',
  message: `page "${name}" cannot be read for certain on this host: its source holds a construct only the TypeScript parser settles, and the page reader the host handed the build has no parser (No TypeScript parser was handed to the page reader.) \u2014 nothing in the pages phase was written; build it where the page reader has a TypeScript parser (the plugin's command line does)`,
  code: 'pages-parser-unavailable',
  phase: 'pages',
  recoverable: false,
  retry: 'never',
  transient: false,
});

test('the page readers are taken once, before any source is read: identical in bare V8 and on Node', () => {
  const bare = bareRealm();
  const inBare = plain(bare.cases.readerPortTranscript({ setupPageCreation: bare.part.setupPageCreation, sha256Hex: bare.sha.sha256Hex, pageViews: bare.views.createPageViews() }));
  const ports = nodeWriterPorts();
  const onNode = plain(readerPortTranscript({ setupPageCreation: nodePart.setupPageCreation, sha256Hex: ports.hash.sha256Hex, pageViews: ports.pageViews }));
  assert.deepStrictEqual(inBare, onNode);
  const once = onNode['a getter that answers the reader once, then null'];
  assert.equal(once.failure, undefined);
  assert.deepStrictEqual(once.sourceByKey.map(([key]) => key), ['overview', 'detail']);
  for (const [name, { calls, failure }] of Object.entries(onNode)) {
    if (name === 'a getter that answers the reader once, then null') continue;
    assert.deepStrictEqual({ calls, failure }, { calls: [], failure: REFUSED }, name);
  }
});

test('page readers with no parser are refused, typed, where a page needs the parser: identical in bare V8 and on Node', () => {
  const bare = bareRealm();
  const inBare = plain(bare.cases.parserlessTranscript({ refuseParserlessReader: bare.part.refuseParserlessReader, sha256Hex: bare.sha.sha256Hex, pageViews: bare.views.createPageViews() }));
  const ports = nodeWriterPorts();
  const onNode = plain(parserlessTranscript({ refuseParserlessReader: nodePart.refuseParserlessReader, sha256Hex: ports.hash.sha256Hex, pageViews: createPageViews() }));
  assert.deepStrictEqual(inBare, onNode);
  const failures = Object.fromEntries(Object.entries(onNode).map(([name, out]) => [name, out.failure || null]));
  assert.deepStrictEqual(failures, {
    'a construct before the navigation call': NO_PARSER('Overview'),
    'a page with no navigation holds the construct': NO_PARSER('Detail'),
    'pages that need no parser pass': null,
    'a source that cannot be read is left to the scan': null,
  });
  // Reads only: nothing is recorded, nothing is hashed.
  for (const { calls } of Object.values(onNode)) for (const [call] of calls) assert.ok(call === 'files.appSource' || call === 'files.readBytes', call);
  // The plugin's own reader has its parser: every page passes.
  const withParser = plain(parserlessTranscript({ refuseParserlessReader: nodePart.refuseParserlessReader, sha256Hex: ports.hash.sha256Hex, pageViews: ports.pageViews }));
  for (const [name, out] of Object.entries(withParser)) assert.equal(out.failure, undefined, name);
});

// The check stands an id in for the targets the pages it read name, and for no other: a page it cannot read is left to the scan, and the
// targets only that page names are not stood in for. Here the page read refers to a target only the unread page names, and the reader
// cannot read a copy of it with a stand-in id in place: asked with that target, it would be refused; it is not, and passes.
test('an unreadable page does not contribute navigation targets to the parser check', () => {
  const STAND_IN = '00000000-0000-0000-0000-000000000000';
  const views = createPageViews();
  const pageViews = {
    guessedPageViews: (src, options) => {
      if (String(src).includes(STAND_IN)) throw Object.assign(new Error('No TypeScript parser was handed to the page reader.'), { code: 'PAGE_PARSER_UNAVAILABLE' });
      return views.guessedPageViews(src, options);
    },
  };
  const NAV = (key) => `Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_${key}", data: {} });`;
  const table = { 'overview.tsx': `export default function Overview() { function go() { ${NAV('detail')} } return null; }` };
  const files = {
    appSource: (appDir, codeFile) => `${appDir}/${codeFile}`,
    readBytes: (p) => {
      const name = p.slice('/app/'.length);
      if (!Object.prototype.hasOwnProperty.call(table, name)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
      return Buffer.from(table[name], 'utf8');
    },
  };
  const pages = [
    { key: 'gone', name: 'Gone', source: { kind: 'tsx', codeFile: 'gone.tsx' }, navigatesTo: [{ targetKey: 'detail' }] },
    { key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' }, navigatesTo: [{ targetKey: 'other' }] },
  ];
  nodePart.refuseParserlessReader({ spec: { pages }, opts: { appDir: '/app' }, callInputs: { ports: { pageViews, files } } });
  // With the target named by a page read, the same page is refused: the reader is asked with the stand-in in place.
  pages[1].navigatesTo = [{ targetKey: 'detail' }];
  assert.throws(() => nodePart.refuseParserlessReader({ spec: { pages }, opts: { appDir: '/app' }, callInputs: { ports: { pageViews, files } } }), { code: 'pages-parser-unavailable' });
});

// The whole pages phase over the first case's pages: with no parser it stops before the workspace, the lease and the backend's first
// request; with the plugin's reader it goes on to them, as it always did.
async function phaseEvents(pageViews) {
  const events = [];
  const { files: table } = PARSERLESS_CASES['a construct before the navigation call']();
  const files = {
    appSource: (appDir, codeFile) => `${appDir}/${codeFile}`,
    readBytes: (p) => {
      const name = p.slice('/app/'.length);
      if (!Object.prototype.hasOwnProperty.call(table, name)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
      return Buffer.from(table[name], 'utf8');
    },
  };
  const ownership = new Proxy({}, { get: (_, member) => () => { events.push([`pageOwnership.${String(member)}`]); } });
  const callInputs = {
    spec: { schemaVersion: 2, solution: { publisherPrefix: 'contoso' }, app: { name: 'Tickets' }, pages: PARSERLESS_CASES['a construct before the navigation call']().pages },
    opts: {
      env: 'https://contoso.crm.dynamics.com', appDir: '/app', workspaceDir: '/ws', warn: (line) => events.push(['warn', line]),
      genpage: {
        async enumerateEnv() { events.push(['genpage.enumerateEnv']); return { ok: false, error: 'the page listing answered 503', cause: { status: 503 } }; },
        async create() { events.push(['genpage.create']); throw new Error('not reached'); },
      },
    },
    provision: {},
    phases: ['pages'],
    has: () => true,
    ports: {
      leases: {
        workspaceOf: (opts) => { events.push(['leases.workspaceOf']); return opts.workspaceDir; },
        acquirePages: () => { events.push(['leases.acquirePages']); return { release: () => events.push(['lease.release']) }; },
      },
      stores: { pageOwnership: ownership },
      diagnostics: { line: () => {} },
      files,
      hash: { sha256Hex: () => '0'.repeat(64) },
      pageViews,
    },
  };
  try {
    await pagesPhase(callInputs, { result: { created: { app: 'app-1' } } });
    return { events };
  } catch (error) {
    return { events, halt: error.code };
  }
}

test('the pages phase refuses page readers with no parser before its lease, its pending records and its first request', async () => {
  assert.deepStrictEqual(await phaseEvents(createPageViews()), { events: [], halt: 'pages-parser-unavailable' });
  assert.deepStrictEqual(await phaseEvents(nodeWriterPorts().pageViews), {
    events: [['leases.workspaceOf'], ['leases.acquirePages'], ['genpage.enumerateEnv'], ['lease.release']],
    halt: 'pages-existence-failed',
  });
});
