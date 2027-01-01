'use strict'; // @test area=build layer=root kind=behaviour
// The build root's reader and connection parts. A lease's isolated reader opener is asked of the composed `readers` part when the
// lease is minted, over a GET-only client of that lease's own session and the environment, and sends nothing until it is opened;
// what the lease carries is the root's own opener, never the maker's. A lease's page backend is made by the same part as a
// registered task of the lease, handed only the lease's client and the environment, so the lease's end waits for it.
// build-root-reader-ports.test.js drives both over a real backend and SDK.
// The connection read is the composed `connections` part, run as a registered task of a pre-build lease, with its fallback a
// second registered task. A part the witness leaves out is `undefined` on what the root hands back, never a stand-in.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { witness, reads, noDryCreate, noRootReads } = require('../helpers/build-root-witness.js');

const ended = { r: { ok: true }, thrown: null };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const VERBS = ['delete', 'get', 'patch', 'patchRaw', 'post', 'postRaw', 'put'];

// A readers part whose makers record what they were handed; an opened session reads the solutions through the client it was made over.
function recordingReaders() {
  const seen = { isolated: [], openers: [], opened: [], genpage: [] };
  const readers = {
    isolatedReader: (client, env, ...rest) => {
      seen.isolated.push({ client, env, rest });
      const opener = async () => {
        const session = { disposed: 0 };
        seen.opened.push(session);
        return { sdk: { read: () => client.get(`${env}/api/data/v9.2/solutions?$top=1`) }, dispose: () => { session.disposed += 1; } };
      };
      seen.openers.push(opener);
      return opener;
    },
    genpage: async (client, env, ...rest) => { seen.genpage.push({ client, env, rest }); return { dispose: () => ({ left: [] }) }; },
    dryCreate: noDryCreate, ...noRootReads,
  };
  return { readers, seen };
}

test('a lease carries the root\'s reader openers when the parts are composed, never the maker\'s, and undefined when the witness leaves them out', async () => {
  const bare = await witness();
  try {
    assert.equal(bare.built.connections, undefined, 'no connection part: no connection read');
    await bare.built.withAttempt('pre', async (lease) => {
      assert.ok(Object.hasOwn(lease, 'isolatedReader') && Object.hasOwn(lease, 'genpage'), 'the members exist on every lease');
      assert.equal(lease.isolatedReader, undefined);
      assert.equal(lease.genpage, undefined);
    });
  } finally { await bare.built.settle(ended); await bare.server.close(); }

  const { readers, seen } = recordingReaders();
  const w = await witness({ readers, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    for (const kind of ['pre', 'attempt', 'post']) {
      await w.built.withAttempt(kind, async (lease) => {
        const handed = seen.isolated[seen.isolated.length - 1];
        assert.equal(typeof lease.isolatedReader, 'function');
        assert.ok(Object.isFrozen(lease.isolatedReader) && Object.isFrozen(lease.genpage), `${kind}: frozen`);
        assert.notEqual(lease.isolatedReader, seen.openers[seen.openers.length - 1], `${kind}: the root's opener, not the maker's`);
        assert.deepEqual(Object.keys(handed.client).sort(), VERBS, `${kind}: a client of the lease's session, its verbs only`);
        assert.deepEqual([handed.env, handed.rest], [w.server.origin, []], `${kind}: and the environment, nothing more`);
        assert.equal(typeof lease.genpage, 'function');
      });
    }
    assert.equal(seen.isolated.length, 3, 'one opener per lease, every kind');
  } finally { await w.built.settle(ended); await w.server.close(); }
});

test('a lease\'s isolated reader opener is only asked for when the lease is minted: nothing is sent until a session is opened and read', async () => {
  const { readers, seen } = recordingReaders();
  const w = await witness({ readers, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    await w.built.withAttempt('attempt', async (lease) => {
      assert.equal(reads(w.server), 0, 'minting sent nothing');
      assert.equal(seen.opened.length, 0, 'and opened nothing');
      const session = await lease.isolatedReader();
      assert.ok(Object.isFrozen(session));
      assert.deepEqual(Object.keys(session).sort(), ['dispose', 'sdk']);
      assert.equal(reads(w.server), 0, 'opening sent nothing');
      await session.sdk.read();
      assert.equal(reads(w.server), 1);
      await session.dispose();
    });
    assert.equal(seen.opened[0].disposed, 1);
  } finally { await w.built.settle(ended); await w.server.close(); }
});

test('a lease\'s page backend is made as a registered task of the lease: its end waits for it, a backend made in time is the caller\'s, a late one is released and refused', async () => {
  const barrier = createPublicationBarrier();
  const gate = deferred();
  const started = deferred();
  const handed = [];
  const disposed = [];
  const readers = {
    isolatedReader: () => async () => ({ sdk: {}, dispose: () => {} }),
    genpage: async (...args) => {
      const n = handed.push(args) - 1;
      disposed[n] = 0;
      if (n === 1) { started.resolve(); await gate.promise; }
      return { read: () => 'page', dispose: () => { disposed[n] += 1; return { left: [] }; } };
    },
    dryCreate: noDryCreate, ...noRootReads,
  };
  const w = await witness({ readers, writeRootExtra: { barrier } });
  try {
    let face;
    await w.built.withAttempt('attempt', async (lease) => { face = await lease.genpage(); });
    assert.deepEqual(handed[0].slice(1), [w.server.origin], 'the client and the environment: no task context, no barrier');
    assert.ok(Object.isFrozen(face));
    assert.equal(face.read(), 'page');
    assert.equal(disposed[0], 1, 'a backend the caller never disposed is released when its lease ends');
    assert.deepEqual(await face.dispose(), { left: [] }, 'and a later dispose answers that one release');
    assert.equal(disposed[0], 1);

    let page;
    let leaseDone = false;
    const leased = w.built.withAttempt('attempt', async (lease) => { page = lease.genpage(); }).then(() => { leaseDone = true; });
    await started.promise;
    await new Promise((r) => setImmediate(r));
    assert.equal(leaseDone, false, 'the lease has not ended while its page task runs');
    gate.resolve();
    await leased;
    assert.equal(await page.then(() => 'delivered', (e) => e.code), 'lease-finishing', 'made while its lease drained: not delivered');
    assert.equal(disposed[1], 1, 'and released once');
  } finally { gate.resolve(); await w.built.settle(ended); await w.server.close(); }
});
// A reader whose own clean-up fails is a failed clean-up step of the build's end, as a failed release of the bases is: the lease
// it belonged to and every later lease still work, the disposal is tried once, and the end reports it failed under the root's end
// rule — a success becomes `root-end-failed` with its result kept, a refusal keeps its code, a thrown primary carries the clean-up.
function failingDisposal() {
  const cleanup = { backend: new Error('the page backend\'s clean-up failed'), session: new Error('the isolated session\'s clean-up failed') };
  const count = { backend: 0, session: 0 };
  const readers = {
    isolatedReader: () => async () => ({ sdk: {}, dispose: () => { count.session += 1; throw cleanup.session; } }),
    genpage: async () => ({ dispose: () => { count.backend += 1; throw cleanup.backend; } }),
    dryCreate: noDryCreate, ...noRootReads,
  };
  return { readers, cleanup, count };
}
// Sorted: the lease releases what it adopted in its own order, which is not what this pins.
const steps = (settled) => settled.cleanup.map((c) => [c.step, c.error.message]).sort();

test('a reader whose clean-up fails leaves its lease and the next one working, is disposed once, and fails the end under the root\'s end rule', async () => {
  const applied = { ok: true, appId: 'a1', counts: { tables: 1 } };
  for (const [name, outcome, check] of [
    ['a success', { r: applied, thrown: null }, async (w, settled) => {
      assert.deepEqual(await w.built.settleOuter({ r: applied, thrown: null }), { ...applied, ok: false, code: 'root-end-failed', rootEnd: settled });
    }],
    ['a refusal', { r: { ok: false, code: 'refused', detail: 'kept' }, thrown: null }, async (w, settled) => {
      assert.deepEqual(await w.built.settleOuter({ r: { ok: false, code: 'refused', detail: 'kept' }, thrown: null }), { ok: false, code: 'refused', detail: 'kept', rootEnd: settled });
    }],
    ['a thrown primary', null, null],
  ]) {
    const { readers, cleanup, count } = failingDisposal();
    const w = await witness({ readers, writeRootExtra: { barrier: createPublicationBarrier() } });
    try {
      const done = await w.built.withAttempt('attempt', async (lease) => { await lease.genpage(); await lease.isolatedReader(); return 'done'; });
      assert.equal(done, 'done', `${name}: the lease's result is kept`);
      assert.equal(await w.built.withAttempt('pre', async () => 'next'), 'next', `${name}: a later lease is not refused`);
      assert.deepEqual(count, { backend: 1, session: 1 }, `${name}: each disposed once`);
      const expected = [['isolated-reader', cleanup.session.message], ['page-backend', cleanup.backend.message]];
      if (outcome === null) {
        const primary = new Error('the build failed');
        assert.equal(await w.built.settleOuter({ r: null, thrown: { error: primary } }).then(() => null, (e) => e), primary, 'rethrown as it was');
        assert.deepEqual(steps(primary), expected, 'with the clean-up on it');
      } else {
        const settled = await w.built.settle(outcome);
        assert.equal(settled.status, 'failed', name);
        assert.deepEqual(steps(settled), expected, name);
        await check(w, settled);
      }
      assert.deepEqual(count, { backend: 1, session: 1 }, `${name}: and never again`);
    } finally { await w.server.close(); }
  }
});

test('a caller\'s own dispose that fails is the caller\'s to see, and the same one failure is the end\'s clean-up step, once', async () => {
  const { readers, cleanup, count } = failingDisposal();
  const w = await witness({ readers, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    const seen = await w.built.withAttempt('attempt', async (lease) => {
      const backend = await lease.genpage();
      return [await backend.dispose().then(() => null, (e) => e), await backend.dispose().then(() => null, (e) => e)];
    });
    assert.deepEqual(seen, [cleanup.backend, cleanup.backend], 'one settlement, seen by every caller');
    assert.equal(count.backend, 1);
    const settled = await w.built.settle(ended);
    assert.deepEqual(steps(settled), [['page-backend', cleanup.backend.message]]);
  } finally { await w.server.close(); }
});

test('reader parts composed over a write root with no publication barrier are refused before anything is made or sent', async () => {
  let made = 0;
  const { readers } = recordingReaders();
  const w = await witness({ readers, bases: (input, client) => { made += 1; return makeBuildBases(input, client); } });
  try {
    assert.equal(w.error && w.error.code, 'not-composed');
    assert.match(w.error.message, /publication barrier/);
    assert.equal(made, 0);
    assert.equal(w.server.seen.length, 0);
  } finally { await w.server.close(); }
});

test('reader parts over a publication barrier that lacks any of its functions are refused as not composed, before the write root is made', async () => {
  const whole = createPublicationBarrier();
  const malformed = {
    'an empty barrier': Object.freeze({}),
    'a barrier with no pinCreate': Object.freeze({ publishScreen: whole.publishScreen, pinScreen: whole.pinScreen }),
  };
  for (const [what, barrier] of Object.entries(malformed)) {
    let made = 0;
    const { readers } = recordingReaders();
    const w = await witness({ readers, writeRootExtra: { barrier }, bases: (input, client) => { made += 1; return makeBuildBases(input, client); } });
    try {
      assert.equal(w.error && w.error.code, 'not-composed', what);
      assert.match(w.error.message, /publication barrier/, what);
      assert.equal(made, 0, what);
      assert.equal(w.server.seen.length, 0, what);
    } finally { await w.server.close(); }
  }
});

test('the connection read runs as a pre-build lease\'s task; its fallback is a second registered task that an end waits for and that sees the cancel', async () => {
  const gate = deferred();
  const fallbackStarted = deferred();
  const record = {};
  const connections = async (t, task) => {
    record.first = t;
    return task('connections-pac', async (pac) => {
      record.pac = pac;
      fallbackStarted.resolve();
      await gate.promise;
      record.cancelledAtEnd = pac.cancelled();
      return Object.freeze(['row']);
    });
  };
  const w = await witness({ connections, roles: { connectivity: true } });
  let settled = false;
  try {
    const rows = w.built.connections();
    await fallbackStarted.promise;
    assert.equal(typeof record.first.getOnly.get, 'function', 'the read is handed the lease\'s GET-only client');
    assert.equal(record.first.cancelled(), false);
    const ending = w.built.settle(ended).then((s) => { settled = true; return s; });
    await new Promise((r) => setImmediate(r));
    assert.equal(settled, false, 'the end waits for the fallback task');
    assert.equal(record.pac.cancelled(), true, 'the fallback sees the cancel');
    gate.resolve();
    assert.deepEqual(await rows, ['row']);
    assert.equal((await ending).status, 'ok');
    assert.equal(record.cancelledAtEnd, true);
  } finally { gate.resolve(); await w.built.settle(ended); await w.server.close(); }
});
