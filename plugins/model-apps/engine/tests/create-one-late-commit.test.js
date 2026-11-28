'use strict';
// A create (or a publish) that completes AFTER recovery read its absence — the in-flight request that outlives the
// settle window (engine/operations/create-one.js).
//
// The engine's settle window is the transport's patience with a write: the plugin's HTTP client gives a write
// WRITE_TIMEOUT_MS before it answers "timed out" (engine/transport/http-client.js). A timed-out write is not a write that
// did not happen: a proxy or a server queue can still deliver it. Here a transport HOLDS the first request between the
// engine and the stateful fake Dataverse, an injected clock lets the window elapse with no real waiting, recovery runs in
// fresh engines on the same node-files journal (as a new process would), and only THEN is the held request released so
// it commits.
//
// What must hold while the outcome is unproved: no re-send of a create whose kind's duplicate-id refusal is not proven,
// no second row under the id, no publish, and no hold released except by reading the row at the id. A kind whose
// refusal IS proven (the register's `resendWhenAbsent` for the kind) may re-send — whichever of the late request and the
// re-send arrives second is refused, in either order. A kind whose refusal is not proven stays held even after the row
// appears: the request may still arrive, and nothing proves it cannot make a second row.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOneOperation } = require('../operations/create-one.js');
const { createNodeFilesJournal, jsonFamily } = require('../../scripts/lib/journal-node-files.js');
const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');
const { createFakeDataverse } = require('../../scripts/tests/helpers/fake-dataverse.js');
const { ENTITY, KEY, BODY, ID, sha256Hex, idOf, environmentOver } = require('./helpers/create-one-fixture.js');
const REGISTER = require('../contract/create-kinds.json');

// A register with one more kind, which exists only in a test.
const registerWith = (kind, entry) => ({ ...REGISTER, clientIds: { ...REGISTER.clientIds, [kind]: entry } });
// A kind whose duplicate-id refusal is not proven: an absent row is never re-sent.
const UNPROVEN = registerWith('probe-unproven', { liveVerified: false, resendWhenAbsent: false });

// The plugin's HTTP client write timeout (engine/transport/http-client.js, WRITE_TIMEOUT_MS).
const WRITE_TIMEOUT_MS = 300000;

function fakeClock() {
  const timers = [];
  let now = 0;
  return {
    now: () => now,
    after(ms) { return new Promise((resolve) => timers.push({ at: now + ms, resolve })); },
    advance(ms) {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now)) { timers.splice(timers.indexOf(t), 1); t.resolve(); }
    },
  };
}

// The network between the engine and the environment. `hold(op, n)` answers true to keep the n-th `create`/`publish`
// from reaching the server until the test releases it; the engine that sent it hears "timed out" when the clock passes
// the write timeout, and never hears the real answer (its life is over by then, as a process that gave up).
function inFlightTransport(env, clock, hold) {
  const counts = { create: 0, publish: 0 };
  const held = [];
  const sent = [];
  const wrap = (op) => (...args) => {
    const n = ++counts[op];
    sent.push(op);
    if (!hold(op, n)) return env[op](...args);
    let reach;
    const reached = new Promise((resolve) => { reach = resolve; });
    const landed = reached.then(() => env[op](...args));
    landed.catch(() => {});
    held.push({ op, release() { reach(); return landed.then(() => 'committed', (e) => `refused ${e.status}`); } });
    const timedOut = clock.after(WRITE_TIMEOUT_MS).then(() => { throw Object.assign(new Error(`the ${op} timed out`), { code: 'ETIMEDOUT' }); });
    timedOut.catch(() => {});
    return Promise.race([landed, timedOut]);
  };
  return { environment: { ...env, create: wrap('create'), publish: wrap('publish') }, held, sent };
}

// One environment, one workspace, and a way to start a fresh engine on them.
function world({ hold, envOf = environmentOver } = {}) {
  const dv = createFakeDataverse();
  const clock = fakeClock();
  const workspaceDir = makeTempDir('create-one-late-');
  const net = inFlightTransport(envOf(dv), clock, hold);
  const journal = () => createNodeFilesJournal({ workspaceDir, family: jsonFamily({ prefix: 'create-one.' }) });
  const life = ({ kind = 'view', register } = {}) => createOneOperation({ journal: journal(), environment: net.environment, idOf, sha256Hex, now: clock.now, kind, ...(register ? { register } : {}) })({ key: KEY, entity: ENTITY, body: BODY });
  const phase = async () => { const r = await journal().read(`create-one:${KEY}`); return r && r.value.phase; };
  const rows = () => dv.rows('savedqueries').map((r) => r.data.savedqueryid);
  // Starts the first life, waits until its create is on the wire and held, then lets the settle window elapse.
  const firstLifeTimesOut = async (opts) => {
    const pending = life(opts);
    while (!net.held.length) await new Promise((r) => setImmediate(r));
    clock.advance(WRITE_TIMEOUT_MS);
    return pending;
  };
  return { dv, net, life, phase, rows, firstLifeTimesOut };
}

const holdFirstCreate = (op, n) => op === 'create' && n === 1;

test('unproven kind: absence after the window holds — no re-send, no publish — and the late commit does not release it', async () => {
  const w = world({ hold: holdFirstCreate });
  const unproven = { kind: 'probe-unproven', register: UNPROVEN };

  // Life 1: the create is in flight; the window elapses; the read finds nothing. It does not conclude "not made".
  const first = await w.firstLifeTimesOut(unproven);
  assert.equal(first.status, 'unknown');
  assert.equal(await w.phase(), 'sending', 'the intent stays recorded');

  // Life 2 (a new process): still nothing at the id. It must not send again, and must not publish.
  const second = await w.life(unproven);
  assert.equal(second.status, 'held');
  assert.match(second.reason, /may still be in flight/);
  assert.deepEqual(w.net.sent, ['create'], 'one create on the wire, from life 1');
  assert.deepEqual(w.dv.publishes, []);
  assert.equal(await w.phase(), 'sending', 'the hold is not released');

  // The held request now reaches the server and commits.
  assert.equal(await w.net.held[0].release(), 'committed');

  // Life 3: the row is at the id with the intended content, but nothing specific to the request says it is no longer in
  // flight, and for this kind nothing proves a second arrival would be refused: it stays held for a person.
  const third = await w.life(unproven);
  assert.equal(third.status, 'held');
  assert.match(third.reason, /may still arrive/);
  assert.deepEqual(w.rows(), [ID], 'one row, under the deterministic id');
  assert.deepEqual(w.net.sent, ['create'], 'still one create in all three lives, and no publish');
  assert.deepEqual(w.dv.publishes, []);
  assert.equal(await w.phase(), 'sending');
});

test('proven kind, late request lands second: the re-send makes the row and the late request is refused', async () => {
  const w = world({ hold: holdFirstCreate });
  assert.equal((await w.firstLifeTimesOut()).status, 'unknown', 'life 1 never re-sends in the same life');

  assert.deepEqual(await w.life(), { status: 'published', id: ID });
  assert.equal(await w.net.held[0].release(), 'refused 412', 'the platform refuses the duplicate id');
  assert.deepEqual(w.rows(), [ID]);
  assert.deepEqual(w.net.sent, ['create', 'create', 'publish']);
  assert.deepEqual(w.dv.publishes, [ENTITY]);
});

test('proven kind, late request lands first: the re-send is refused, the row is read by id, and it settles once', async () => {
  // The held first create reaches the server just before the re-send does.
  let w;
  const hold = (op, n) => {
    if (op === 'create' && n === 2) w.net.held[0].release();
    return holdFirstCreate(op, n);
  };
  w = world({ hold });
  await w.firstLifeTimesOut();
  await new Promise((r) => setImmediate(r));

  assert.deepEqual(await w.life(), { status: 'published', id: ID });
  assert.deepEqual(w.rows(), [ID]);
  assert.deepEqual(w.dv.publishes, [ENTITY]);
  assert.equal(await w.phase(), 'published');
});

test('why the re-send is only for a proven kind: on a kind that ignores the client id, re-sending on absence makes a second row', async () => {
  // A kind whose create mints its own id (the client id is dropped): a read by the client id never finds the row.
  const ignoresId = (dv) => { const env = environmentOver(dv); let n = 0; return { ...env, create: (id, body) => env.create(idOf(`${id}#server-${++n}`), body) }; };

  const unproven = world({ hold: holdFirstCreate, envOf: ignoresId });
  const asUnproven = { kind: 'probe-unproven', register: UNPROVEN };
  await unproven.firstLifeTimesOut(asUnproven);
  assert.equal((await unproven.life(asUnproven)).status, 'held');
  await unproven.net.held[0].release();
  assert.equal((await unproven.life(asUnproven)).status, 'held', 'the row is never at the id, so it stays held for a person — never adopted, never re-sent');
  assert.equal(unproven.rows().length, 1);
  assert.deepEqual(unproven.dv.publishes, []);

  // A register entry that wrongly claims the refusal is proven for such a kind.
  const wronglyProven = { kind: 'probe-wrongly-proven', register: registerWith('probe-wrongly-proven', { liveVerified: 'test', resendWhenAbsent: true, live: { idHonoured: true, class: 'deterministic-id' } }) };
  const optedIn = world({ hold: holdFirstCreate, envOf: ignoresId });
  await optedIn.firstLifeTimesOut(wronglyProven);
  await optedIn.life(wronglyProven);
  await optedIn.net.held[0].release();
  assert.equal(optedIn.rows().length, 2, 'the late request and the re-send each made a row: resendWhenAbsent is only for a kind whose refusal is proven live');
});

test('a publish in flight past the window is held, never sent again, and stays held after the late publish lands: only a person releases it', async () => {
  const w = world({ hold: (op, n) => op === 'publish' && n === 1 });
  const first = await w.firstLifeTimesOut();
  assert.equal(first.status, 'held', 'the publish timed out and the published layer does not show it');
  assert.equal(await w.phase(), 'publish-dispatched');

  assert.equal((await w.life()).status, 'held');
  assert.deepEqual(w.net.sent, ['create', 'publish'], 'the publish is not dispatched again');

  assert.equal(await w.net.held[0].release(), 'committed');
  // The published layer now shows the content, but it cannot tell this request's effect from another writer's publish.
  assert.equal((await w.life()).status, 'held');
  assert.equal(await w.phase(), 'publish-dispatched');
  assert.deepEqual(w.dv.publishes, [ENTITY], 'one publish in all lives');
  assert.deepEqual(w.rows(), [ID]);
});
