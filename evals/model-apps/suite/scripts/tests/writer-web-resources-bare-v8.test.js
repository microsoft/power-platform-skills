'use strict'; // @test area=build layer=unit kind=behaviour
// The web-resources part of the build writer that the engine now holds (engine/build/writer/web-resources.js webResourcesPhase) reads
// a spec's content through the writer's captured `files` port (appSource, then readText) and keeps what an earlier run could not
// confirm through `stores.webResources` (engine/state/web-resource-records.js). Over the scenarios of
// engine/tests/helpers/writer-web-resources-vectors.js — every call declared, with its answer, before the phase sends it — it sends
// the same requests, bodies included, says the same and records the same:
//   - under Node, over the Node files port and records store on a real folder, and over the in-memory ones;
//   - in a hosted realm (engine/tests/helpers/hosted-realm.js: the hosting worker's globals only, no Node built-in), over the
//     in-memory ones built there.
// The HTTP the declared calls become is the route oracle's (scripts/tests/record-route-oracle.js --check).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writerWebResourcesVectors, memoryHost, APP_FILES } = require('../../engine/tests/helpers/writer-web-resources-vectors.js');
const { createMemoryStatePorts } = require('./helpers/memory-state-ports.js');
const { createWebResourceRecords } = require('../../../../../plugins/model-apps/engine/state/web-resource-records.js');

const modules = () => ({
  webResources: require('../../../../../plugins/model-apps/engine/build/writer/web-resources.js'),
  publication: require('../../../../../plugins/model-apps/engine/build/writer/publication.js'),
  makeRunner: require('../../../../../plugins/model-apps/engine/features/tables/entity-provision.js').makeRunner,
});
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;
const memoryVectors = () => writerWebResourcesVectors(modules(), () => memoryHost(createMemoryStatePorts, createWebResourceRecords));

// A real app folder and workspace for each scenario, read by the Node writer files port (scripts/host/node/state-files.js) and kept
// by the Node records store (host/web-resource-records.js), as the CLI's writer run takes them. Its folders are named `/memory/app`
// and `/memory/work` in the answers, as the memory host names them.
async function nodeText() {
  const { createNodeStateFiles } = require('../../../../../plugins/model-apps/scripts/host/node/state-files.js');
  const records = require('../../../../../plugins/model-apps/scripts/host/web-resource-records.js');
  const made = [];
  const newHost = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'writer-web-resources-'));
    made.push(root);
    const appDir = path.join(root, 'app');
    for (const [rel, bytes] of Object.entries(APP_FILES)) {
      fs.mkdirSync(path.join(appDir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(appDir, rel), Uint8Array.from(bytes));
    }
    return { files: createNodeStateFiles(), webResources: records, appDir, workspaceDir: path.join(root, 'work') };
  };
  try {
    let out = text(await writerWebResourcesVectors(modules(), newHost));
    for (const root of made) {
      for (const [dir, as] of [[path.join(root, 'app'), '/memory/app'], [path.join(root, 'work'), '/memory/work']]) out = out.split(JSON.stringify(dir).slice(1, -1)).join(as);
    }
    return out;
  } finally {
    for (const root of made) fs.rmSync(root, { recursive: true, force: true });
  }
}

test('every call the phase sends was declared before it was sent, and every declared call was sent', async () => {
  const vectors = await memoryVectors();
  for (const [name, run] of Object.entries(vectors)) {
    assert.deepEqual(run.undeclared, [], `${name}: a call nobody declared`);
    assert.deepEqual(run.left, [], `${name}: a declared call never sent`);
  }
  const { ordinary, missingSource, receipt, unconfirmed, declared } = vectors;
  assert.equal(ordinary.answer, 'done');
  // The file's bytes as fs.readFileSync(file, 'utf8') reads them: the byte order mark and CRLF kept, the byte that is not UTF-8 one U+FFFD.
  assert.deepEqual(ordinary.sent[1], ['createWebResource', { name: 'contoso_/scripts/form.js', displayName: 'Form', type: 'js', description: 'the form script', content: '\uFEFFa\r\nb\uFFFD\r\n' }]);
  assert.deepEqual(ordinary.sent.filter((s) => s[0] === 'createWebResource').map((s) => s[1].contentBase64), [undefined, 'AAECAw']);
  const skips = ordinary.events.filter((e) => e.status === 'skip').map((e) => e.label);
  assert.ok(skips.includes('web resource contoso_/scripts/same.js (exists — reuse)'));
  assert.ok(skips.includes('web resource contoso_/images/logo.png (exists — reuse)'), 'unpadded base64 compares with its padded form');
  assert.ok(skips.some((l) => l.startsWith("web resource contoso_/scripts/it's.js (exists — reuse; its deployed content differs")));
  assert.equal(ordinary.warnings.length, 1);
  assert.match(missingSource.answer.threw.message, /^web-resources failed: does not exist or is not a file$/);
  assert.deepEqual(receipt.sent.map((s) => s[0]), ['getWebResource', 'updateWebResource', 'addSolutionComponent']);
  assert.deepEqual(receipt.workspace, [], 'the receipt is cleared once the write by id is in the solution');
  assert.equal(unconfirmed.answer.threw.code, 'WEB_RESOURCE_UNVERIFIED');
  assert.deepEqual(unconfirmed.workspace, [['contoso_/images/new.png', '00000000-0000-4000-8000-000000000012']]);
  assert.deepEqual(declared.sent.map((s) => s[0]), ['dataverse.get', 'createWebResource']);
});

test('over the Node files port and records store the phase sends, says and records what it does over the in-memory ones', async () => {
  assert.equal(await nodeText(), text(await memoryVectors()));
});

test('in a hosted realm the phase sends, says and records what it does under Node, and reaches for nothing the worker lacks', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const hosted = createHostedRealm({
    entries: {
      webResources: 'build/writer/web-resources.js', publication: 'build/writer/publication.js', ep: 'features/tables/entity-provision.js', records: 'state/web-resource-records.js',
      appSourcePath: 'contract/app-source-path.js', utf8: 'support/utf8.js', bytes: 'support/bytes.js',
    },
    helpers: { statePorts: '../../../scripts/tests/helpers/memory-state-ports.js', vectors: 'writer-web-resources-vectors.js' },
  });
  // Nothing made in Node crosses into the realm: the folder, the workspace and every answer are built there, and come back as text.
  const run = hosted.realm.evaluate(`(function (statePorts, vectors, webResources, publication, ep, records) {
    'use strict';
    var host = function () { return vectors.memoryHost(statePorts.createMemoryStatePorts, records.createWebResourceRecords); };
    return vectors.writerWebResourcesVectors({ webResources: webResources, publication: publication, makeRunner: ep.makeRunner }, host)
      .then(function (answers) { return JSON.stringify(answers, null, 1) + '\\n'; });
  })`, { filename: 'writer-web-resources-hosted-run.js', owner: 'harness' });
  const { helpers, engine } = hosted;
  const inRealm = await run(helpers.statePorts, helpers.vectors, engine.webResources, engine.publication, engine.ep, engine.records);
  assert.equal(inRealm, text(await memoryVectors()));
  assert.deepEqual(hosted.trespass(), [], 'the phase reached for nothing the hosting worker lacks');
});
