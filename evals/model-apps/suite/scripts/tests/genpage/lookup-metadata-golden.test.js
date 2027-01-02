'use strict'; // @test area=genpage layer=recorded kind=golden
// Lookup discovery (engine/read/lookup-metadata.js tableLookups and readLookupMetadata) pinned as recorded from the code before it moved
// into the engine: for each scenario (engine/tests/helpers/lookup-metadata-vectors.js) the answer — every lookup, its targets, its
// concrete and shared paths — or the refusal's class, code and words, and every read the SDK was asked for, in order. A changed
// record can hand a planner a shorter candidate list as if it were complete, so it is never regenerated to make this pass: a
// difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert/strict');
const GOLDEN = require('../fixtures/lookup-metadata-golden.json');
const { lookupMetadataAnswers } = require('../../../engine/tests/helpers/lookup-metadata-vectors.js');

test('lookup discovery answers, refuses and reads exactly as recorded', async () => {
  const answers = JSON.parse(JSON.stringify(await lookupMetadataAnswers(require('../../../../../../plugins/model-apps/engine/read/lookup-metadata.js'))));
  for (const part of Object.keys(GOLDEN)) {
    for (const [name, recorded] of Object.entries(GOLDEN[part])) assert.deepEqual(answers[part][name], recorded, `${part} ${name}`);
    assert.deepEqual(Object.keys(answers[part]), Object.keys(GOLDEN[part]));
  }
  assert.deepEqual(Object.keys(answers), Object.keys(GOLDEN));
});

// The same scenarios on the engine's own reader in a bare-V8 realm (no Node built-in, no Buffer, no URL, no timers of Node's), over
// an in-memory SDK made in that realm: every answer, refusal and read must be the one Node gives, and nothing may reach outside it.
test('lookup discovery answers, refuses and reads the same in a bare-V8 realm as on Node', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const node = JSON.parse(JSON.stringify(await lookupMetadataAnswers(require('../../../../../../plugins/model-apps/engine/read/lookup-metadata.js'))));
  const hosted = createHostedRealm({
    entries: { lookup: 'read/lookup-metadata.js' },
    helpers: { vectors: 'lookup-metadata-vectors.js', hosted: 'lookup-metadata-hosted.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const bare = JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.hosted.hostedLookupMetadata)()));
  assert.deepEqual(bare, node);
  assert.deepEqual(bare, GOLDEN);
  assert.deepEqual(hosted.trespass(), []);
});

// The SDK is the read's only I/O and it is taken first: an SDK without a callable fetchEntityMetadata, or without a `dataverse`
// client object, is one typed PORT_MISSING naming what is missing, before the table list is looked at and with nothing read.
test('lookup discovery refuses an SDK without either of its ports, by name, before anything is read', async () => {
  const { readLookupMetadata } = require('../../../../../../plugins/model-apps/engine/read/lookup-metadata.js');
  const { memorySdk } = require('../../../engine/tests/helpers/lookup-metadata-vectors.js');
  const missingPort = (...ports) => (error) => {
    assert.equal(error.code, 'PORT_MISSING', String(error && error.stack));
    assert.ok(error instanceof TypeError);
    assert.deepEqual(error.ports, ports);
    for (const port of ports) assert.ok(error.message.includes(port), error.message);
    return true;
  };
  const cases = [
    [(sdk) => ({ dataverse: sdk.dataverse }), ['fetchEntityMetadata']],
    [(sdk) => ({ fetchEntityMetadata: 'read', dataverse: sdk.dataverse }), ['fetchEntityMetadata']],
    [(sdk) => ({ fetchEntityMetadata: sdk.fetchEntityMetadata }), ['dataverse']],
    [(sdk) => ({ fetchEntityMetadata: sdk.fetchEntityMetadata, dataverse: null }), ['dataverse']],
    [(sdk) => ({ fetchEntityMetadata: sdk.fetchEntityMetadata, dataverse: () => {} }), ['dataverse']],
    [(sdk) => ({ fetchEntityMetadata: sdk.fetchEntityMetadata, get dataverse() { throw new Error('revoked'); } }), ['dataverse']],
    [() => null, ['fetchEntityMetadata', 'dataverse']],
  ];
  for (const [make, ports] of cases) {
    const sdk = memorySdk();
    // An empty table list too: the ports are refused before the list is read.
    for (const tables of [['opportunity'], []]) await assert.rejects(readLookupMetadata(make(sdk), tables), missingPort(...ports));
    assert.deepEqual(sdk.log, []);
  }
});

// The ports are read once: an SDK whose members answer the first time and then nothing reads every table as a stable one does.
test('lookup discovery reads its ports once', async () => {
  const { readLookupMetadata } = require('../../../../../../plugins/model-apps/engine/read/lookup-metadata.js');
  const { memorySdk } = require('../../../engine/tests/helpers/lookup-metadata-vectors.js');
  const stable = memorySdk();
  const expected = await readLookupMetadata(stable, ['opportunity', 'quote']);
  const inner = memorySdk();
  const once = (value) => { let read = false; return () => { if (read) return null; read = true; return value; }; };
  const fetchOnce = once(inner.fetchEntityMetadata);
  const clientOnce = once(inner.dataverse);
  const flaky = { get log() { return inner.log; }, get fetchEntityMetadata() { return fetchOnce(); }, get dataverse() { return clientOnce(); } };
  assert.deepEqual(await readLookupMetadata(flaky, ['opportunity', 'quote']), expected);
  assert.deepEqual(inner.log.map((line) => line.replace(/ this=\w+$/, '')), stable.log.map((line) => line.replace(/ this=\w+$/, '')));
});
// The `dataverse` client is a port too: its `get` is required and refused by name (PORT_MISSING, `dataverse.get`) before any table is
// read, and `get` with the optional `getAbsolute` (a paged answer's next link) and `apiUrl` is read once, then used for every table and
// page, called with the client as `this`. A client with `get` alone reads as before. The same answers on Node and in a bare-V8 realm.
test('lookup discovery takes the client\'s methods once and refuses a client without get before anything is read', async () => {
  const { clientPortAnswers } = require('../../../engine/tests/helpers/lookup-metadata-vectors.js');
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const node = JSON.parse(JSON.stringify(await clientPortAnswers(require('../../../../../../plugins/model-apps/engine/read/lookup-metadata.js'))));
  for (const name of ['noGetOneTable', 'noGetNoTable', 'getNotCallableOneTable', 'getNotCallableNoTable']) {
    assert.deepEqual({ threw: node[name].threw, code: node[name].code, ports: node[name].ports, log: node[name].log },
      { threw: 'TypeError', code: 'PORT_MISSING', ports: ['dataverse.get'], log: [] }, name);
  }
  assert.ok(node.stable.value && node.stable.log.some((line) => line.startsWith('GET absolute ')), 'the stable read pages');
  assert.deepEqual(node.onceThenNull.value, node.stable.value);
  assert.deepEqual(node.onceThenNull.log, node.stable.log);
  assert.deepEqual(node.onceThenNull.reads, { get: 1, getAbsolute: 1, apiUrl: 1, receiver: [true, true] });
  assert.deepEqual(node.onlyGet.value.tables, [node.stable.value.tables[1]]);
  const hosted = createHostedRealm({
    entries: { lookup: 'read/lookup-metadata.js' },
    helpers: { vectors: 'lookup-metadata-vectors.js', hosted: 'lookup-metadata-hosted.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  assert.deepEqual(JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.hosted.hostedClientPorts)())), node);
  assert.deepEqual(hosted.trespass(), []);
});
