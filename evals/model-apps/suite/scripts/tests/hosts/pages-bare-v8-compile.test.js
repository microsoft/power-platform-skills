'use strict'; // @test area=hosts layer=entry kind=behaviour
// The compile: the vendored SDK bundle compiles every committed page in a bare V8 realm (helpers/bare-sdk.js lists what it needed there and
// why), and what it writes for the page — the compiled module above all — is what the plugin's own Node path writes, byte for byte.
//
// Node side: host/maker-sdk.js `createMakerSdk` (the vendored compiler behind the nesting guard, every transport guard) — the production path, with an
// in-memory workspace. Bare side: the bundle's own createMakerSdk in the realm, handed the compiler the realm made from the script text the host
// unpacked. Both push to a fake of the Dataverse tables (helpers/fake-genpage-server.js), so nothing leaves the process.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const v8 = require('node:v8');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { bareSdkRealm, nodeMemoryStorage } = require('../helpers/bare-sdk.js');
const { PLUGIN } = require('../helpers/bare-commonjs.js');
const { committedPages } = require('../helpers/page-corpus.js');
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE } = require('../helpers/fake-genpage-server.js');
const { typescriptFromScript } = require('../../../../../../plugins/model-apps/engine/pages/typescript-script.js');

const PAGE_FILES = ['src/pages/page.tsx', 'src/pages/page.compiled', 'config.json'];

function pageId(index) {
  return `c0000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
}

// Create the page in the SDK's workspace and push it (which compiles it, then writes its rows); the answer is what the server then holds of it,
// or the error the SDK refused it with.
async function compileAll(createSdk, pages, timing) {
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  const sdk = createSdk(server.http());
  await sdk.initWorkspace();
  const answers = [];
  for (const [index, page] of pages.entries()) {
    const id = pageId(index);
    const start = performance.now();
    let answer;
    try {
      await sdk.createArtifact('genPage', { id, name: `Page ${index}`, source: page.source, dataSources: ['account'], newTurn: { prompt: 'p', agentMessage: 'a' } });
      const pushed = await sdk.pushArtifact('genPage', id);
      const files = Object.fromEntries(server.filesOf(id).filter((f) => PAGE_FILES.includes(f.filename)).map((f) => [f.filename, server.fileText(f.id)]));
      answer = { saved: pushed.saved, files };
    } catch (error) {
      answer = { error: { name: error && error.name, code: error && error.code, message: String(error && error.message) } };
    }
    timing.push(performance.now() - start);
    answers.push(JSON.stringify(answer));
  }
  return answers;
}

const gc = (() => {
  v8.setFlagsFromString('--expose-gc');
  return vm.runInNewContext('gc');
})();
const heapUsed = () => {
  gc();
  return process.memoryUsage().heapUsed;
};

test('the SDK compiles every committed page in a bare V8 realm into what the Node path writes, byte for byte', async (t) => {
  const pages = committedPages();
  const dir = path.join(PLUGIN, 'scripts', 'vendor', 'typescript');
  const script = zlib.brotliDecompressSync(fs.readFileSync(path.join(dir, 'typescript.min.js.br'))).toString('utf8');
  const { version } = require(path.join(dir, 'PROVENANCE.json'));

  const heap0 = heapUsed();
  let start = performance.now();
  const { realm, sdk, memoryStorage } = bareSdkRealm();
  const sdkLoadMs = performance.now() - start;
  start = performance.now();
  // The realm's own Function constructor turns the text into the compiler, so the compiler is the realm's, as it would be in a host with no Node.
  const bareTs = typescriptFromScript(script, { version, evaluate: (wrapped) => realm.run(wrapped) });
  const tsLoadMs = performance.now() - start;
  const heapLoaded = heapUsed();

  const { createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const nodeTiming = [];
  const bareTiming = [];
  const fromNode = await compileAll((httpClient) => createMakerSdk({ workspaceStorage: nodeMemoryStorage()('/ws'), instanceUrl: INSTANCE, httpClient }), pages, nodeTiming);
  const fromBare = await compileAll((httpClient) => sdk.createMakerSdk({ workspaceStorage: memoryStorage('/ws'), instanceUrl: INSTANCE, httpClient, typescript: () => bareTs }), pages, bareTiming);
  const heapAfter = heapUsed();

  const differ = pages.filter((p, i) => fromNode[i] !== fromBare[i]).map((p) => p.id);
  assert.deepStrictEqual(differ, [], 'pages whose compile differs between Node and the bare realm');
  const compiled = fromNode.filter((a) => JSON.parse(a).files && JSON.parse(a).files['src/pages/page.compiled']).length;
  assert.strictEqual(compiled, pages.length, 'every committed page compiles');
  assert.deepStrictEqual([...realm.refused], [], 'requires the realm refused');
  assert.deepStrictEqual([...realm.reached].sort(), [], 'the core reaches no module');
  assert.deepStrictEqual(realm.injected, ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'URL'], 'host globals handed in');

  const sorted = (list) => [...list].sort((a, b) => a - b);
  const p50 = (list) => Math.round(sorted(list)[Math.floor(list.length / 2)] * 100) / 100;
  const total = (list) => Math.round(list.reduce((a, b) => a + b, 0));
  const report = {
    pages: pages.length, compiled,
    sdkLoadInRealmMs: Math.round(sdkLoadMs), compilerLoadInRealmMs: Math.round(tsLoadMs), sdkAndCompilerHeapMB: Math.round((heapLoaded - heap0) / 104857.6) / 10,
    compileAndPushMsPerPage: { nodeP50: p50(nodeTiming), bareP50: p50(bareTiming), nodeTotal: total(nodeTiming), bareTotal: total(bareTiming) },
    heapGrowthAcrossCorpusMB: Math.round((heapAfter - heapLoaded) / 104857.6) / 10,
    compiledBytes: fromNode.reduce((sum, a) => sum + ((JSON.parse(a).files || {})['src/pages/page.compiled'] || '').length, 0),
  };
  t.diagnostic(`compile: ${JSON.stringify(report)}`);
  if (process.env.PAGES_POC_REPORT) fs.writeFileSync(path.join(process.env.PAGES_POC_REPORT, 'bare-compile.json'), JSON.stringify(report, null, 2));
});
