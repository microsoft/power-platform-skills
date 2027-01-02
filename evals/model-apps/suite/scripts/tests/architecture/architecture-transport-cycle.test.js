'use strict'; // @test area=architecture layer=unit kind=guard
// Authentication (the one-send Node socket and the Azure CLI token) and the Dataverse HTTP client (retries, throttling,
// send-once and token scrubbing over that socket) are two layers: the client may require authentication, never the other
// way round, and the pure helpers both use — the token scrubbers and the origin / Web API URL checks — sit below both.
// A require back up, lazy or not, joins them in one cycle again; these tests fail on it, on the real tree and on planted
// fixtures that prove the check bites.
const { makeTempDir } = require('../helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const arch = require('../helpers/architecture');

const WATCHED = ['scripts/host/dataverse-auth.js', 'scripts/host/sdk-http-client.js', 'engine/support/token-scrub.js', 'scripts/host/dataverse-origin.js'];

/** The require cycles (Tarjan components) of `root` that hold one of the watched modules, each as its sorted member list. */
function transportCycles(root) {
  return arch.cycleStats(arch.buildGraph(root)).groups.filter((group) => group.some((key) => WATCHED.includes(key)));
}

/** Writes { 'scripts/host/a.js': 'source' } under a new temp plugin root. */
function tree(files) {
  const root = makeTempDir('arch-transport-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

// Today's shape, in miniature: the client requires authentication and both helpers; authentication requires the helpers.
const LAYERED = {
  'scripts/host/dataverse-origin.js': 'module.exports = {};',
  'engine/support/token-scrub.js': 'module.exports = {};',
  'scripts/host/output-redaction.js': 'module.exports = {};',
  'scripts/host/dataverse-auth.js': "require('./dataverse-origin.js'); require('../../engine/support/token-scrub.js');",
  'scripts/host/sdk-http-client.js': "require('./dataverse-auth.js'); require('./dataverse-origin.js'); require('../../engine/support/token-scrub.js');",
};

test('authentication, the Dataverse HTTP client and their shared helpers are in no require cycle', () => {
  assert.deepEqual(transportCycles(undefined), []);
});

test('the layered shape has no cycle, and a planted require back up is found, lazy or not', () => {
  assert.deepEqual(transportCycles(tree(LAYERED)), []);
  const lazyBack = tree({
    ...LAYERED,
    'scripts/host/dataverse-auth.js': "require('./dataverse-origin.js'); function later() { return require('./sdk-http-client.js'); }",
  });
  assert.deepEqual(transportCycles(lazyBack), [['scripts/host/dataverse-auth.js', 'scripts/host/sdk-http-client.js']]);
  const helperBack = tree({ ...LAYERED, 'engine/support/token-scrub.js': "require('../../scripts/host/sdk-http-client.js');" });
  assert.deepEqual(transportCycles(helperBack), [['engine/support/token-scrub.js', 'scripts/host/dataverse-auth.js', 'scripts/host/sdk-http-client.js']]);
  const originBack = tree({ ...LAYERED, 'scripts/host/dataverse-origin.js': "require('./dataverse-auth.js');" });
  assert.deepEqual(transportCycles(originBack), [['scripts/host/dataverse-auth.js', 'scripts/host/dataverse-origin.js']]);
});
