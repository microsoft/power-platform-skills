'use strict';
// A create whose answer is lost on the wire, sent through the plugin's REAL HTTP client (scripts/lib/sdk-http-client.js)
// over the stateful fake Dataverse — the transport the engine's environment adapter will use.
//
// The client re-sends a read whose connection failed before a status line arrived (a reset, a timeout). create-one's
// recovery is built on "intent before send, then read by id"; a second POST underneath it, which the engine never asked
// for, is exactly what recovery after a lost answer requires never to happen once the first committed. The adapter sends
// the create `sendOnce`, and the client itself never re-sends a view or form create whose answer may have been applied,
// so the engine settles the unknown outcome by reading either way. `sendOnce` still matters for the answers the client
// otherwise re-sends a create after (a service-protection 429, a deadlock victim): these tests pin both.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOneOperation } = require('../operations/create-one.js');
const { createMemoryJournal, createMemoryStore } = require('../journal/memory.js');
const { createJsonCodec } = require('../journal/json-codec.js');
const { createNodeFilesJournal, jsonFamily } = require('../../scripts/lib/journal-node-files.js');
const { createAzHttpClient } = require('../../scripts/lib/sdk-http-client.js');
const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');
const { createFakeDataverse } = require('../../scripts/tests/helpers/fake-dataverse.js');
const { ENTITY, KEY, BODY, ID, sha256Hex, idOf, environmentOver } = require('./helpers/create-one-fixture.js');

const ORG = 'https://contoso.crm.dynamics.com';
const isCreate = (method, url) => method === 'POST' && /\/savedqueries$/.test(new URL(url).pathname);

// The raw `request` seam of createAzHttpClient, answered by the fake. `dropAnswerOf(n)` makes the n-th view create reach
// the fake (it commits) and then answers as a connection reset before the status line, as makeRequest reports one:
//   { error: 'read ECONNRESET', code: 'ECONNRESET' }   (lib/dataverse-auth.js makeRequest; no incompleteResponse)
// `refuseFirst`: the first view create is answered with that refusal without reaching the fake (nothing committed).
function wire(dv, dropAnswerOf, refuseFirst = null) {
  const log = [];
  let creates = 0;
  async function request({ url, method, headers, body }) {
    const verb = method.toUpperCase();
    if (refuseFirst && isCreate(verb, url) && creates === 0) {
      creates += 1;
      log.push({ method: verb, path: new URL(url).pathname, status: refuseFirst.statusCode, dropped: false });
      return refuseFirst;
    }
    const res = await dv.httpClient[verb.toLowerCase()](url, body ? JSON.parse(body) : undefined, { headers });
    const dropped = isCreate(verb, url) && dropAnswerOf(++creates);
    log.push({ method: verb, path: new URL(url).pathname, status: res.status, dropped });
    if (dropped) return { error: 'read ECONNRESET', code: 'ECONNRESET' };
    return { statusCode: res.status, headers: res.headers || {}, body: res.body === undefined ? '' : JSON.stringify(res.body) };
  }
  return { request, log, posts: () => log.filter((e) => e.method === 'POST' && e.path.endsWith('/savedqueries')) };
}

function lifeOver({ dv, net, workspaceDir, sendOnce, journal }) {
  const httpClient = createAzHttpClient(ORG, { getToken: () => 'token', request: net.request, sleep: async () => {}, ...(sendOnce ? { sendOnce: isCreate } : {}) });
  const environment = environmentOver({ ...dv, httpClient });
  const j = journal || createNodeFilesJournal({ workspaceDir, family: jsonFamily({ prefix: 'create-one.' }) });
  return createOneOperation({ journal: j, environment, idOf, sha256Hex, now: () => 0, kind: 'view' })({ key: KEY, entity: ENTITY, body: BODY });
}

test('a create sent once: the answer is lost after the server committed, the engine reads the row and never sends a second POST', async () => {
  const dv = createFakeDataverse();
  const net = wire(dv, (n) => n === 1);
  const workspaceDir = makeTempDir('create-one-wire-');
  assert.deepEqual(await lifeOver({ dv, net, workspaceDir, sendOnce: true }), { status: 'published', id: ID });
  assert.equal(net.posts().length, 1, 'one POST on the wire');
  assert.deepEqual(dv.rows('savedqueries').map((r) => r.data.savedqueryid), [ID]);
  assert.equal(net.log.filter((e) => e.path.endsWith('/PublishXml')).length, 1);
});

test('without sendOnce the client still sends the committed create once: the engine reads the row by id, the same result as with sendOnce', async () => {
  const dv = createFakeDataverse();
  const net = wire(dv, (n) => n === 1);
  const workspaceDir = makeTempDir('create-one-wire-');
  assert.deepEqual(await lifeOver({ dv, net, workspaceDir, sendOnce: false }), { status: 'published', id: ID });
  assert.equal(net.posts().length, 1, 'the transport did not re-send a create whose answer was lost');
  const afterPost = net.log.slice(net.log.findIndex((e) => e.dropped) + 1);
  assert.ok(afterPost.some((e) => e.method === 'GET' && e.path.endsWith(`/savedqueries(${ID})`)), 'the outcome is settled by reading the row by id');
  assert.deepEqual(dv.rows('savedqueries').map((r) => r.data.savedqueryid), [ID]);
  assert.equal(net.log.filter((e) => e.path.endsWith('/PublishXml')).length, 1);
});

test('sendOnce overrides a re-send the client would otherwise make: a create refused by the service protection limits', async () => {
  const SP429 = { statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) };
  const results = {};
  for (const sendOnce of [false, true]) {
    const dv = createFakeDataverse();
    const net = wire(dv, () => false, SP429);
    const out = await lifeOver({ dv, net, workspaceDir: makeTempDir('create-one-wire-'), sendOnce }).then((v) => v, (e) => ({ thrown: e.code || e.message }));
    results[sendOnce] = { posts: net.posts().map((p) => p.status), rows: dv.rows('savedqueries').length, out };
  }
  // Refused before it ran, so the client re-sends it: the second send commits.
  assert.deepEqual(results.false, { posts: [429, 204], rows: 1, out: { status: 'published', id: ID } }, 'the client re-sends a create the service refused before running it');
  // sendOnce: the refusal reaches the engine, which reads no row at the id and holds the create for the next run.
  assert.deepEqual(results.true.posts, [429], 'sendOnce: nothing is re-sent');
  assert.equal(results.true.rows, 0);
  assert.equal(results.true.out.status, 'held');
});

test('a memory journal: refused before the client sends anything at all', async () => {
  const dv = createFakeDataverse();
  const net = wire(dv, () => false);
  await assert.rejects(lifeOver({ dv, net, sendOnce: true, journal: createMemoryJournal({ codec: createJsonCodec(), store: createMemoryStore() }) }), (e) => e.code === 'JOURNAL_NOT_DURABLE');
  assert.deepEqual(net.log, [], 'zero requests on the wire');
});
