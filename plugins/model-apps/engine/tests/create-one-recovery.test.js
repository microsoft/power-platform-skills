'use strict';
// Recovery after a lost answer (engine/operations/create-one.js) on the three journal adapters, against the stateful
// fake Dataverse (scripts/tests/helpers/fake-dataverse.js). Each kill point ends the engine there — every port of the
// dead engine rejects from then on, as a process that is gone does nothing more — and a FRESH engine is started on the
// same journal storage and the same environment.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createOneOperation } = require('../operations/create-one.js');
const { createMemoryJournal, createMemoryStore } = require('../journal/memory.js');
const { createRowJournal } = require('../journal/row.js');
const { createJsonCodec } = require('../journal/json-codec.js');
const { JOURNAL_NOT_DURABLE, JOURNAL_WRITE_FAILED } = require('../ports/journal.js');
const { createFakeRows } = require('./helpers/fake-rows.js');
const { createNodeFilesJournal, jsonFamily } = require('../../scripts/lib/journal-node-files.js');
const { writeFileAtomic } = require('../../scripts/lib/apply-snapshot-store.js');
const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');
const { createFakeDataverse } = require('../../scripts/tests/helpers/fake-dataverse.js');
const { BASE, ENTITY, KEY, BODY, ID, sha256Hex, idOf, environmentOver } = require('./helpers/create-one-fixture.js');

class Crash extends Error {}
// A life killed inside a send ends either by the kill itself or, because create-one treats any failed send as an
// answer it did not get, by holding: both leave the request outstanding in the journal.
const endsAfterSend = (life) => life.then((r) => assert.equal(r.status, 'held'), (e) => assert.ok(e instanceof Crash, e));

// One engine's life: its ports, with a kill point. `killAt(event)` is asked after each port call ('begin', 'replace:<phase>',
// 'create', 'publish') and answers true to end the engine just after that call took effect — its answer never returned.
// `lose` makes a call end the engine BEFORE it took effect instead.
// The fake refuses a second create under an id it holds (412), as the platform was observed to for a view, and these
// lives create a `view`, the register's kind whose refusal is proven — so it is re-sent on absence; a kind whose refusal
// is not proven holds instead (create-one-late-commit.test.js).
function engineLife({ journal, environment, killAt = () => false, loseBefore = () => false }) {
  let dead = false;
  const guard = (name, fn) => async (...args) => {
    if (dead) throw new Crash('the engine is gone');
    if (loseBefore(name, args)) { dead = true; throw new Crash(`killed before ${name}`); }
    const result = await fn(...args);
    if (killAt(name, args)) { dead = true; throw new Crash(`killed after ${name}`); }
    return result;
  };
  const j = {
    durable: journal.durable,
    begin: guard('begin', journal.begin),
    read: guard('read', journal.read),
    renew: guard('renew', journal.renew),
    release: guard('release', journal.release),
    replace: guard('replace', (scope, rev, next) => journal.replace(scope, rev, next)),
    mayDispatch: guard('mayDispatch', journal.mayDispatch),
  };
  const e = Object.fromEntries(Object.entries(environment).map(([name, fn]) => [name, guard(name, fn)]));
  return createOneOperation({ journal: j, environment: e, idOf, sha256Hex, now: () => 0, kind: 'view' });
}

const ADAPTERS = {
  memory() {
    const store = createMemoryStore();
    return { open: () => createMemoryJournal({ codec: createJsonCodec(), store }) };
  },
  'environment row (fake)'() {
    const fake = createFakeRows();
    return { open: () => createRowJournal({ codec: createJsonCodec(), rows: fake.rows }), failNextWrite: () => fake.failNext('update') };
  },
  'node files'() {
    const workspaceDir = makeTempDir('create-one-');
    let fail = false;
    const writeFile = (file, text) => { if (fail) { fail = false; throw new Error('the disk refused the write'); } writeFileAtomic(file, text); };
    return {
      open: () => createNodeFilesJournal({ workspaceDir, family: jsonFamily({ prefix: 'create-one.' }), writeFile }),
      failNextWrite: () => { fail = true; },
      files: () => fs.readdirSync(workspaceDir).filter((f) => f.startsWith('create-one.') && !f.endsWith('.lock')).map((f) => path.join(workspaceDir, f)),
    };
  },
};

const posts = (dv, resource) => dv.requests.filter((r) => r.method === 'POST' && r.path === `/${resource}`).length;
const rowsAt = (dv) => dv.requests.filter((r) => r.method === 'POST' && r.path === '/savedqueries').map((r) => r.body.savedqueryid);
const phaseOf = async (adapter) => { const r = await adapter.open().read(`create-one:${KEY}`); return r && r.value.phase; };

test('memory: refused before anything is dispatched — a lost answer could not be recovered on it', async () => {
  const dv = createFakeDataverse();
  const adapter = ADAPTERS.memory();
  await assert.rejects(engineLife({ journal: adapter.open(), environment: environmentOver(dv) })({ key: KEY, entity: ENTITY, body: BODY }), { code: JOURNAL_NOT_DURABLE });
  assert.deepEqual(dv.requests, []);
  assert.equal(await phaseOf(adapter), null);
});

for (const [name, makeAdapter] of Object.entries(ADAPTERS).filter(([n]) => n !== 'memory')) {
  test.describe(`recovery on ${name}`, () => {
    const run = async (adapter, dv, opts = {}) => engineLife({ journal: adapter.open(), environment: environmentOver(dv), ...opts })({ key: KEY, entity: ENTITY, body: BODY });

    test('no kill: one row, one publish, published', async () => {
      const dv = createFakeDataverse();
      const adapter = makeAdapter();
      assert.deepEqual(await run(adapter, dv), { status: 'published', id: ID });
      assert.deepEqual(rowsAt(dv), [ID]);
      assert.deepEqual(dv.publishes, [ENTITY]);
      const again = dv.mark();
      assert.deepEqual(await run(adapter, dv), { status: 'published', id: ID }, 'a finished record answers without a request');
      assert.deepEqual(dv.since(again), []);
    });

    const killPoints = [
      ['after begin', (n) => n === 'begin'],
      ['after the pre-send replace', (n, a) => n === 'replace' && a[2].phase === 'sending'],
      ['after the server committed and the answer was dropped', (n) => n === 'create'],
      ['after publish dispatch', (n) => n === 'publish'],
    ];
    for (const [label, killAt] of killPoints.slice(0, 3)) {
      test(`killed ${label}: the fresh engine makes one row and never re-sends the publish`, async () => {
        const dv = createFakeDataverse();
        const adapter = makeAdapter();
        await assert.rejects(run(adapter, dv, { killAt }), Crash);
        const publishedBefore = dv.publishes.length;
        assert.deepEqual(await run(adapter, dv), { status: 'published', id: ID });
        assert.deepEqual(rowsAt(dv).filter((id) => id === ID).length, 1, 'no second create of the row');
        assert.equal(posts(dv, 'PublishXml'), 1, 'exactly one publish in both lives');
        if (publishedBefore) assert.equal(dv.publishes.length, publishedBefore, 'the fresh engine proved the publish by reading; it did not send it again');
        assert.equal(await phaseOf(adapter), 'published');
      });
    }

    test('killed after the publish took effect, its answer lost: the fresh engine holds and does not send it again', async () => {
      const dv = createFakeDataverse();
      const adapter = makeAdapter();
      await endsAfterSend(run(adapter, dv, { killAt: killPoints[3][1] }));
      // The published layer shows the content, but cannot tell this request's effect from another writer's publish,
      // and the request is not known to be answered: a person releases it.
      const r = await run(adapter, dv);
      assert.equal(r.status, 'held');
      assert.match(r.reason, /may still arrive/);
      assert.equal(posts(dv, 'PublishXml'), 1, 'exactly one publish in both lives');
      assert.deepEqual(rowsAt(dv), [ID]);
      assert.equal(await phaseOf(adapter), 'publish-dispatched');
    });

    test('a publish dispatched and lost before it took effect is held, not sent again', async () => {
      const dv = createFakeDataverse();
      const adapter = makeAdapter();
      await endsAfterSend(run(adapter, dv, { loseBefore: (n) => n === 'publish' }));
      assert.equal(await phaseOf(adapter), 'publish-dispatched');
      const r = await run(adapter, dv);
      assert.equal(r.status, 'held');
      assert.equal(posts(dv, 'PublishXml'), 0, 'no publish without proof it is needed and was not made');
      assert.deepEqual(rowsAt(dv), [ID]);
    });

    test('a create lost before it reached the server is sent again under the same id, once', async () => {
      const dv = createFakeDataverse();
      const adapter = makeAdapter();
      await assert.rejects(run(adapter, dv, { loseBefore: (n) => n === 'create' }), Crash);
      assert.equal(await phaseOf(adapter), 'sending');
      assert.deepEqual(await run(adapter, dv), { status: 'published', id: ID });
      assert.deepEqual(rowsAt(dv), [ID]);
    });

    test('a row at the deterministic id with no recorded intent is never adopted', async () => {
      const dv = createFakeDataverse();
      await dv.httpClient.post(`${BASE}/savedqueries`, { ...BODY, savedqueryid: ID }, { headers: {} });
      const mark = dv.mark();
      const r = await run(makeAdapter(), dv);
      assert.equal(r.status, 'held');
      assert.match(r.reason, /no intent/);
      assert.deepEqual(dv.since(mark).filter((q) => q.method !== 'GET'), [], 'nothing written: no create, no publish');
    });

    test('a row at the id with other content after a lost answer is held, not adopted', async () => {
      const dv = createFakeDataverse();
      const adapter = makeAdapter();
      await assert.rejects(run(adapter, dv, { loseBefore: (n) => n === 'create' }), Crash);
      // Something else made a row under the id meanwhile.
      await dv.httpClient.post(`${BASE}/savedqueries`, { ...BODY, name: 'Not ours', savedqueryid: ID }, { headers: {} });
      const r = await run(adapter, dv);
      assert.equal(r.status, 'held');
      assert.equal(posts(dv, 'PublishXml'), 0);
    });

    test('a journal write failure before the send means the request is not sent', async () => {
      const dv = createFakeDataverse();
      const adapter = makeAdapter();
      const journal = adapter.open();
      // Fail the next write: begin is an insert, so the first update is the pre-send replace.
      const op = createOneOperation({
        journal: { ...journal, durable: true, begin: async (...a) => { const r = await journal.begin(...a); adapter.failNextWrite(); return r; } },
        environment: environmentOver(dv), idOf, sha256Hex, now: () => 0, kind: 'view',
      });
      await assert.rejects(op({ key: KEY, entity: ENTITY, body: BODY }), { code: JOURNAL_WRITE_FAILED });
      assert.equal(posts(dv, 'savedqueries'), 0);
      assert.equal(await phaseOf(adapter), 'begun');
    });
  });
}
