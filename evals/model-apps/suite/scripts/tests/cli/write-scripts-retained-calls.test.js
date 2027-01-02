'use strict'; // @test area=cli layer=entry kind=behaviour
// The retained library exports of the write scripts — createApp, createConnectionReference, provisionEntities — as a local JS caller
// meets them, now that their work runs as engine operations.
//
// 1. What the Node side captures, when, and how it calls it (fixtures/write-scripts-captures.json, the table of the scripts as they were
//    before the fold). For each entry: every 'import' row's export is wrapped before the entry is required, then REPLACED after it, and one
//    run is made: the run must use the wrapped function (captured at import), never the replacement, and call it bare (this === undefined
//    in a strict function). A caller's progress callback is called bare, with its event only.
// 2. Calls the scripts took that the engine's input would refuse as data: an app's `description: null` / `publish: null` (read by their
//    truthiness: absent), and a connection reference asked for an empty environment with no client of the caller's, which rejected with
//    the default client's own error — it never resolved.
//
// Each test loads a fresh copy of the entry (its require.cache entry and its host's are dropped first); a probe puts every export back after it.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const CAPTURES = require('../fixtures/write-scripts-captures.json');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createFakeAppsOrg } = require('../helpers/fake-apps-org.js');
const { createConfigOrg } = require('../helpers/fake-config-org.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const ORIGIN = 'https://contoso.crm.dynamics.com';
const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SP = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
const TOKEN = 'test-token-0123456789abcdef';

// The table names each module where it was before the fold; one a recorded move took elsewhere (helpers/module-history.js) is
// loaded where it is now.
const MOVES = require('../helpers/module-history.js').readMoves();
const movedFile = (file) => { const rel = path.relative(path.join(PLUGIN_ROOT), file).split(path.sep).join('/'); return MOVES.has(rel) ? path.join(PLUGIN_ROOT, ...MOVES.get(rel).split('/')) : file; };
const moduleOf = (id) => (id.startsWith('node:') ? require(id) : require(movedFile(path.join(SCRIPTS, id))));
const fresh = (...files) => { for (const file of files) delete require.cache[require.resolve(path.join(SCRIPTS, file))]; };

/**
 * Wraps each 'import' row's export of `script` before `load()` requires the entry, then replaces it. `wrap(row, original)` gives the
 * function the entry should capture (it records its receiver and forwards); the replacement records that it was reached.
 * @returns {{ calls: object[], replaced: string[], restore: () => void, entry: object }}
 */
function probe(script, load, wrap = (row, original) => original, replace = (row, original) => original) {
  const rows = CAPTURES.scripts[script].captures.filter((row) => row.moment === 'import');
  const calls = [];
  const replaced = [];
  const originals = rows.map((row) => ({ row, mod: moduleOf(row.module), original: moduleOf(row.module)[row.name] }));
  const restore = () => { for (const { row, mod, original } of originals) mod[row.name] = original; };
  try {
    for (const { row, mod, original } of originals) {
      const inner = wrap(row, original);
      mod[row.name] = function captured(...args) {
        calls.push({ name: row.name, receiver: this });
        return inner(...args);
      };
    }
    const entry = load();
    for (const { row, mod, original } of originals) {
      const inner = replace(row, original);
      mod[row.name] = function replacement(...args) {
        replaced.push(row.name);
        return inner(...args);
      };
    }
    return { rows, calls, replaced, restore, entry };
  } catch (err) {
    restore();
    throw err;
  }
}

function assertCaptured({ rows, calls, replaced }, { notCalled = [] } = {}) {
  assert.deepEqual(replaced, [], 'an export replaced after the entry was required is never the one used');
  for (const row of rows) {
    if (notCalled.includes(row.name)) continue;
    assert.ok(calls.some((call) => call.name === row.name), `${row.name} (captured at import) was used`);
  }
  const bare = new Set(rows.filter((row) => row.receiver === 'bare').map((row) => row.name));
  const withReceiver = calls.filter((call) => bare.has(call.name) && call.receiver !== undefined).map((call) => call.name);
  assert.deepEqual(withReceiver, [], 'each is called bare');
}

test('the fixture names every probed row as the scripts captured it', () => {
  for (const [script, { captures }] of Object.entries(CAPTURES.scripts)) {
    for (const row of captures) {
      assert.match(row.moment, /^(import|first use|callback)$/, `${script} ${row.name}`);
      if (row.moment === 'import') assert.equal(typeof moduleOf(row.module)[row.name], 'function', `${script}: ${row.module} exports ${row.name}`);
    }
  }
});

test('apps.js createApp: the workspace, the transport and the crypto defaults are the ones captured at import, called bare', async () => {
  const org = createFakeAppsOrg({ pages: [{ id: PAGE, name: 'Overview' }] });
  const client = createAzHttpClient(ORIGIN, { getToken: () => TOKEN, request: org.request, sleep: async () => {} });
  const SITEMAP = '6b07123a-1cde-4350-baa4-50bf8229192c';
  const p = probe('apps.js', () => { fresh('apps.js', 'host/app-create-node.js'); return require('../../../../../../plugins/model-apps/scripts/apps.js'); },
    // The values the captured crypto functions give, so the run shows which one it used.
    (row, original) => (row.name === 'randomUUID' ? () => SITEMAP : row.name === 'randomBytes' ? (n) => (n === 4 ? Buffer.from('96761469', 'hex') : original(n)) : original),
    (row, original) => (row.name === 'randomUUID' ? () => '00000000-0000-4000-8000-0000000000aa' : row.name === 'randomBytes' ? (n) => (n === 4 ? Buffer.alloc(4, 0xaa) : original(n)) : original));
  let result;
  try {
    result = await p.entry.createApp({ env: ORIGIN, name: 'Déjà vu', solution: 'ContosoCore', pageIds: [PAGE] }, client);
  } finally {
    p.restore();
  }
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.uniqueName, 'd_j_vu_96761469');
  assert.equal(result.sitemapId, SITEMAP);
  // Another module may look a crypto function up at call time (it reaches the replacement, which forwards): only the rows the entry
  // took are held to "never replaced".
  assertCaptured({ ...p, replaced: p.replaced.filter((name) => !['randomUUID', 'randomBytes'].includes(name)) });
});

test('create-connection-reference.js: the default client, the workspace and the configuration helper are the ones captured at import, called bare', async () => {
  const org = createConfigOrg({ solution: { uniqueName: 'ContosoSol', version: '1.0.0.0', prefix: 'contoso' } });
  const p = probe('create-connection-reference.js', () => { fresh('create-connection-reference.js', 'host/connection-reference-create-node.js'); return require('../../../../../../plugins/model-apps/scripts/create-connection-reference.js'); },
    // The default client over the fake org: the az token and the network are the only things swapped.
    (row, original) => (row.name === 'createAzHttpClient'
      ? (env, deps = {}) => original(org.origin, { ...deps, getToken: () => TOKEN, request: (req) => org.request(req), sleep: async () => {} })
      : original),
    (row) => () => { throw new Error(`${row.name}: the replacement was reached`); });
  let result;
  try {
    result = await p.entry.createConnectionReference({ env: org.origin, logicalName: 'new_sp', connectorId: SP, connectionId: 'conn-1', solution: 'ContosoSol' });
  } finally {
    p.restore();
  }
  assert.equal(result.ok, true, result instanceof Error ? result.message : JSON.stringify(result));
  assertCaptured(p);
});

test('provision-entities.js provisionEntities: the provisioning core is the one captured at import, and the progress callback is called bare with its event only', async () => {
  const input = {
    solution: { uniqueName: 'Default', publisherPrefix: 'cr' },
    entities: [{ schemaName: 'cr_parent', displayName: 'Parent', primaryAttribute: { schemaName: 'cr_name' }, columns: [] }],
    relationships: [],
    sampleData: { cr_parent: [{ cr_name: 'A' }] },
  };
  const sdk = {
    queryRecords: async () => [{ solutionid: 's' }],
    createPublisher: async () => ({ id: 'p' }),
    createSolution: async () => ({ id: 's' }),
    createTable: async (o) => ({ logicalName: o.schemaName.toLowerCase(), entitySetName: `${o.schemaName.toLowerCase()}s`, metadataId: `tbl-${o.schemaName}` }),
    createColumn: async (l, o) => ({ logicalName: o.schemaName.toLowerCase(), metadataId: `col-${o.schemaName}` }),
    createRecordsBulk: async (e, rows) => rows.map((_, i) => `${e}-${i}`),
    withTransport() { return this; }, // no transport to read: the sample-data phase seeds through it as it is
    seedRecordGraph: async () => ({ createdIds: { cr_parent: ['00000000-0000-4000-8000-000000000001'] } }),
  };
  const provision = {
    findTables: async () => [],
    findColumns: async () => [],
    fetchEntityMetadata: async (l) => ({ logicalName: l, entitySetName: `${l}s`, relationships: [] }),
    queryRecords: async (set) => (set === 'organization' ? [{ languagecode: 1033 }] : [{ solutionid: 's' }]),
  };
  const events = [];
  function emit(event) {
    events.push({ receiver: this, count: arguments.length, event });
  }
  const p = probe('provision-entities.js', () => { fresh('provision-entities.js', 'host/entities-provision-node.js'); return require('../../../../../../plugins/model-apps/scripts/provision-entities.js'); },
    undefined,
    (row) => () => { throw new Error(`${row.name}: the replacement was reached`); });
  let result;
  try {
    result = await p.entry.provisionEntities(input, { apply: true, sampleData: true }, { sdk, provision, emit, provisionedLanguages: [1033] });
  } finally {
    p.restore();
  }
  assert.equal(result.ok, true, JSON.stringify(result));
  assertCaptured(p);
  assert.ok(events.length > 0, 'the run narrated its steps');
  assert.deepEqual(events.filter((e) => e.receiver !== undefined || e.count !== 1), [], 'emit(event): no receiver, no second argument');
});

// The base took the page backend's factory with the title decoder, from one lazy group of host/genpage-sdk.js: read when the first page
// title was decoded, so before a derived name's random suffix was drawn. A randomHex seam that replaces the factory as it draws therefore
// reaches the factory the run was going to use too late: the create reads the pages' views through the original and makes a draft app.
// The page with no name of its own (its title is its id) is taken the same way.
test('createApp: the page backend factory is the one host/genpage-sdk.js exported before the unique name\'s suffix was drawn, a named page or not', async () => {
  const genpage = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const original = genpage.makeGenpageSdk;
  const seen = {};
  for (const [label, name] of [['named', 'Overview'], ['no name', '']]) {
    fresh('apps.js', 'host/app-create-node.js');
    const { createApp } = require('../../../../../../plugins/model-apps/scripts/apps.js');
    const org = createFakeAppsOrg({ pages: [{ id: PAGE, name }] });
    const client = createAzHttpClient(ORIGIN, { getToken: () => TOKEN, request: org.request, sleep: async () => {} });
    const late = () => { throw new Error('late page backend selected'); };
    let result;
    try {
      result = await createApp({ env: ORIGIN, name: 'Metrics', solution: 'ContosoCore', pageIds: [PAGE] }, client,
        { randomHex: () => { genpage.makeGenpageSdk = late; return '1234abcd'; } });
    } finally {
      genpage.makeGenpageSdk = original;
    }
    seen[label] = { ok: result.ok, uniqueName: result.uniqueName, published: result.published, requests: org.requests.length };
  }
  const draft = { ok: true, uniqueName: 'metrics_1234abcd', published: false, requests: 25 };
  assert.deepEqual(seen, { named: draft, 'no name': draft });
});
test('createApp takes description: null and publish: null as absent, as the script read them by their truthiness', async () => {
  fresh('apps.js', 'host/app-create-node.js');
  const { createApp } = require('../../../../../../plugins/model-apps/scripts/apps.js');
  const run = async (extra) => {
    const org = createFakeAppsOrg({ pages: [{ id: PAGE, name: 'Overview' }] });
    const client = createAzHttpClient(ORIGIN, { getToken: () => TOKEN, request: org.request, sleep: async () => {} });
    const result = await createApp({ env: ORIGIN, name: 'Metrics', solution: 'ContosoCore', pageIds: [PAGE], ...extra }, client,
      { randomHex: () => '1a2b3c4d', newId: () => '6b07123a-1cde-4350-baa4-50bf8229192c' });
    // The app's id is the SDK's own, and the fake org's role and setting ids are its own, new each run: every id but the page's and the
    // site map's (both fixed) is masked, so what is compared is everything the run wrote and answered.
    const kept = new Set([PAGE, '6b07123a-1cde-4350-baa4-50bf8229192c', '953b9fac-1e5e-e611-80d6-00155ded156f']);
    const mask = (value) => JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => (kept.has(id) ? id : '<id>'));
    return { result: mask(result), writes: org.writeNames(), bodies: org.requests.filter((r) => r.method !== 'GET').map((r) => mask(r.body)) };
  };
  const absent = await run({});
  const nulls = await run({ description: null, publish: null });
  assert.equal(JSON.parse(absent.result).ok, true, absent.result);
  assert.deepEqual(nulls, absent);
});

test('createConnectionReference with an empty environment and no client of the caller\'s rejects with the default client\'s error, as it did', async () => {
  fresh('create-connection-reference.js', 'host/connection-reference-create-node.js');
  const { createConnectionReference } = require('../../../../../../plugins/model-apps/scripts/create-connection-reference.js');
  await assert.rejects(createConnectionReference({ env: '', logicalName: 'new_sp', connectorId: SP }), /Invalid Dataverse org URL/);
});
