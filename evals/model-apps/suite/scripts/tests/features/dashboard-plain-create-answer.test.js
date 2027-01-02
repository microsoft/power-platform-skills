'use strict'; // @test area=features layer=root kind=behaviour
// What a plain dashboard's record (host/dashboard-plain-publication.js `classify`) makes of its one create on the engine route: the
// answer of the one physical send that left, told once to the pin that let it through, where the gate hands the send to the port
// (engine/gates/effect-handle.js attemptReply) — never what the SDK, a retry the pin refused, or a sibling's reply made of it. A
// veto after the record was prepared sends nothing and tells nothing. Each case runs on the sealed engine root, the service's
// answers given by `hold`.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { plainDashboardBuild } = require('../helpers/plain-dashboard-root.js');

const OTHER = '49e760bb-590e-41e6-beee-efcaba37234c';
const isCreate = (request) => request.method === 'POST' && /^\/api\/data\/v9\.\d\/systemforms\?/.test(request.path);
const creates = (seen) => seen.filter(isCreate);
const failure = (r) => r.errors.map((e) => e.message).join('\n');

// One build whose plain create's pin is watched: each answer told to it (`told`), and the id it pins (`id`). `create(request, n)`
// answers the n-th create to reach the wire (null: the service's own). `veto` places a sibling pin of the same row as the
// record is prepared, before the create leaves. `published`: the service publishes the create itself (no publish is owed).
async function watched({ create = () => null, veto = false, published = false } = {}) {
  const told = [];
  let id = null;
  let n = 0;
  const { renameSync } = fs;
  const r = await plainDashboardBuild({
    published,
    hold: async (request) => (isCreate(request) ? create(request, (n += 1)) : null),
    before: ({ root }) => {
      const barrier = root.built.publicationBarrier;
      const pinCreate = barrier.pinCreate.bind(barrier);
      barrier.pinCreate = (spec) => {
        if (spec.collection !== 'systemforms') return pinCreate(spec);
        id = spec.id;
        return pinCreate({ ...spec, onAnswer: (answer) => { told.push(answer); spec.onAnswer(answer); } });
      };
      if (veto) {
        fs.renameSync = function rename(from, to, ...rest) {
          const out = renameSync.call(this, from, to, ...rest);
          if (/dashboard-publication\.[0-9a-f]{64}\.json$/.test(String(to)) && id && veto === true) {
            veto = 'placed';
            barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id, matches: () => false });
          }
          return out;
        };
      }
    },
  }).finally(() => { fs.renameSync = renameSync; });
  return { ...r, told, id };
}
const statusOf = (answer) => (answer && (answer.statusCode != null ? answer.statusCode : answer.status));

test('the create answered with the id it sent: told once, the transport\'s 204, and the dashboard is created (its layers already equal)', async () => {
  const r = await watched({ published: true });
  assert.deepEqual(r.errors, [], failure(r));
  assert.equal(creates(r.seen).length, 1);
  assert.deepEqual(r.told.map(statusOf), [204], 'the one physical answer, told once');
});

test('the create answered with another id: held as a re-key, though the SDK carried on', async () => {
  const r = await watched({ create: () => ({ status: 204, headers: { 'OData-EntityId': `https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(${OTHER})` } }) });
  assert.equal(creates(r.seen).length, 1);
  assert.match(failure(r), new RegExp(`answered with another id, ${OTHER}`), 'a re-key');
});

test('a physical 401: a definite refusal, though the client\'s retry is answered 409 by the pin', async () => {
  const r = await watched({ create: (request, n) => (n === 1 ? { status: 401, body: { error: { code: '0x80048306', message: 'Unauthorized' } } } : null) });
  assert.equal(creates(r.seen).length, 1, 'the retry never reaches the wire');
  assert.deepEqual(r.told.map(statusOf), [401], 'the physical answer, not the retry\'s local 409');
  assert.match(failure(r), /was refused \(HTTP 401\)/);
});

test('a duplicate-key 412: the id is held as occupied', async () => {
  const r = await watched({ create: () => ({ status: 412, body: { error: { code: '0x80040237', message: 'A record with matching key values already exists.' } } }) });
  assert.equal(creates(r.seen).length, 1);
  assert.match(failure(r), /refused because a dashboard with that id already existed/, 'occupied');
});

test('a lost answer: told as a failure, never as a refusal, and the create is not sent again', async () => {
  const r = await watched({ create: () => ({ drop: true }) });
  assert.equal(creates(r.seen).length, 1);
  assert.equal(r.told.length, 1);
  assert.ok(r.told[0].error, 'a failure, with no status');
  assert.doesNotMatch(failure(r), /was refused \(HTTP/);
});

test('a veto after the record was prepared: nothing reaches the wire and nothing is told', async () => {
  const r = await watched({ veto: true });
  assert.equal(creates(r.seen).length, 0);
  assert.deepEqual(r.told, []);
  assert.doesNotMatch(failure(r), /was refused \(HTTP/);
});

// Two creates in flight on one barrier, each let through under its own attempt's token, their replies coming back in the other
// order. The admissions stand in for the gate's books (create-facets.js handedOff keeps `leftAs` as each send leaves).
test('two creates in flight: each pin is told its own attempt\'s reply, whatever order the replies come in', async () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { attemptReply } = require('../../../../../../plugins/model-apps/engine/gates/effect-handle.js');
  const barrier = createPublicationBarrier();
  const screen = barrier.pinScreen();
  const told = { a: [], b: [] };
  const ids = { a: '19e760bb-590e-41e6-beee-efcaba37234c', b: '29e760bb-590e-41e6-beee-efcaba37234c' };
  const tokens = { a: Object.freeze({}), b: Object.freeze({}) };
  const settle = {};
  const replies = {};
  const sent = {};
  for (const k of ['a', 'b']) {
    barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id: ids[k], perAttempt: true, matches: () => true, onAnswer: (x) => told[k].push(statusOf(x)) });
    const req = { method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/systemforms', headers: {}, body: JSON.stringify({ formid: ids[k], name: k }) };
    assert.equal(screen(req, tokens[k]), null, `${k} let through`);
    replies[k] = new Promise((resolve) => { settle[k] = resolve; });
  }
  for (const k of ['a', 'b']) {
    const admission = { sends: 0, reply: null, leftAs: null };
    sent[k] = attemptReply(admission, () => { admission.sends += 1; admission.leftAs = Object.freeze({ token: tokens[k], answerTo: screen.answerTo }); return replies[k]; });
  }
  settle.b({ statusCode: 412 });
  await sent.b;
  settle.a({ statusCode: 204 });
  await sent.a;
  assert.deepEqual(told, { a: [204], b: [412] });
});

// A token the books kept from an earlier send that no reply boundary read stays out of a later leave that never reached the
// books: that leave's outcome (here a local refusal) is not the earlier attempt's answer.
test('a leave stopped before the books: an earlier attempt\'s token is not told this leave\'s outcome', async () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { attemptReply } = require('../../../../../../plugins/model-apps/engine/gates/effect-handle.js');
  const barrier = createPublicationBarrier();
  const screen = barrier.pinScreen();
  const told = [];
  const id = '39e760bb-590e-41e6-beee-efcaba37234c';
  const token = Object.freeze({});
  barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id, perAttempt: true, matches: () => true, onAnswer: (x) => told.push(statusOf(x)) });
  const req = { method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/systemforms', headers: {}, body: JSON.stringify({ formid: id }) };
  assert.equal(screen(req, token), null, 'let through');
  const admission = { sends: 1, reply: null, leftAs: Object.freeze({ token, answerTo: screen.answerTo }) };
  await assert.rejects(attemptReply(admission, () => Promise.reject(new Error('it was held before it left'))), /held before it left/);
  assert.deepEqual(told, []);
});
