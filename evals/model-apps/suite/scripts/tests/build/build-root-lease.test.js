'use strict'; // @test area=build layer=root kind=behaviour
// The attempt lease (engine/gates/build-ports.js `createAttemptLeases`) over a real write root: the state machine every port and
// task of one build attempt reaches the root through. Each lease holds the run's attempt scope (gate-run.js `attempt`) beneath
// the root's view: an inert facet minted in the run's current attempt, so a handle minted before the run moved to a new attempt
// opens nothing, and every send of a lease is of the attempt it was opened in. Each test drives a schedule that can happen in the build: a retry while a task's read is still in flight, a cancel
// while the lease opens or drains, a task that settles before its lease, a projection whose making fails half-way.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAttemptLeases, LEASE_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { evidencedRoot, serve } = require('../helpers/write-root-probe.js');
const { tick, signal, arrives } = require('../helpers/arrival.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-lease';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const codeOf = (p) => failure(p).then((e) => (e && e.code) || (e && e.message) || e);
// A sibling `withAttempt` is refused synchronously (its refusal is decided from the state it finds), so it settles within the
// microtasks of the call. Raced against the next turn of the event loop, a sibling that was let in instead — and now waits on the
// lease the harness holds open — is still pending when the turn comes, and the race says so rather than hanging the test.
const PENDING = 'still pending after one turn';
const promptly = (p) => Promise.race([codeOf(p), tick().then(() => PENDING)]);

// A Dataverse that answers every GET with an empty page, except one held until the test releases it.
async function org() {
  const holds = new Map();
  const arrivals = new Map();
  const arrival = (name) => { if (!arrivals.has(name)) arrivals.set(name, signal()); return arrivals.get(name); };
  const server = await serve((s) => {
    const name = s.path.replace(/^\/api\/data\/v9\.\d+\//, '').replace(/\?.*$/, '');
    arrival(name).arrive();
    const hold = holds.get(name);
    if (hold) return hold.promise.then(() => ({ status: 200, body: { value: [{ name }] } }));
    return { status: 200, body: { value: [] } };
  });
  const hold = (name) => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    holds.set(name, { promise, release });
    return () => { holds.delete(name); release(); };
  };
  const url = (name) => `${server.origin}/api/data/v9.2/${name}`;
  const sent = (name) => server.seen.filter((s) => s.path.includes(`/${name}`)).length;
  // Held gates are released when the server closes, so a test that fails half-way leaves no request waiting.
  const close = () => { for (const name of [...holds.keys()]) { const h = holds.get(name); holds.delete(name); h.release(); } return server.close(); };
  return { ...server, close, hold, url, sent, arrived: (name) => arrival(name).arrived };
}

// A root over the server, its root view, a counting run, a fake compat connection and the leases over them. `project` makes the
// members of each lease; the default hands the work the scope's dataverse client. `closed[i]` is the i-th lease's scope promise.
function compose(server, { project = async (view) => ({ dv: view.dataverse }) } = {}) {
  const root = evidencedRoot(server.origin, sources());
  root.connect('dataverse');
  const top = root.views();
  const closed = [];
  const counts = { newAttempt: 0, seal: 0, end: 0, compat: 0 };
  const order = [];
  const run = Object.freeze({
    newAttempt: () => { counts.newAttempt += 1; order.push('newAttempt'); root.run.newAttempt(); },
    seal: (view, snapshot) => { counts.seal += 1; return root.run.seal(view, snapshot); },
  });
  const compat = Object.freeze({ get: async () => { counts.compat += 1; return { status: 200, headers: {}, body: { value: [] } }; } });
  const leases = createAttemptLeases({
    run, compat, project,
    top: Object.freeze({ withScope: (handle, fn) => { const p = top.withScope(handle, fn); closed.push(p); return p; } }),
    scope: () => { order.push('attempt'); return root.run.attempt(); },
    end: () => { counts.end += 1; return root.end(); },
  });
  return { root, top, leases, counts, closed, order };
}

test('a retry while a task\'s read is in flight: no new attempt and no send until the old lease retires; its retained members are then refused unsent and the new attempt sends', async () => {
  const server = await org();
  try {
    const { root, top, leases, counts, order } = compose(server);
    const release = server.hold('contoso_held');
    const retained = {};
    let task = null;
    const workDone = signal();
    const first = leases.withAttempt('attempt', async (lease) => {
      try {
        retained.lease = lease;
        retained.handle = root.run.configurationWrite();
        retained.attempt = root.run.attempt();
        // The task reads twice, with other work between: the second read must still be admitted, so the lease joins its tasks BEFORE
        // it seals (the seal alone drains what was admitted, and closes the scope the moment nothing is in flight).
        task = lease.task('metadata', async (ctx) => {
          const a = await ctx.client.get(server.url('contoso_held'));
          await tick();
          return [a, await ctx.client.get(server.url('contoso_after'))];
        });
        await arrives(server.arrived('contoso_held'), task, 'the task\'s held read');
        throw Object.assign(new Error('a retryable halt'), { code: 'retry-halt' });
      } finally {
        workDone.arrive();
      }
    });
    await arrives(workDone.arrived, first, 'the work');
    // The finish starts in the microtasks after the work settles (no I/O between): one turn later the lease is draining.
    await tick();
    assert.equal(leases.state(), 'finishing');
    // The retry loop asks for the next attempt now: refused, no new attempt of the run, nothing sent.
    const before = server.seen.length;
    assert.equal(await promptly(leases.withAttempt('attempt', async () => { throw new Error('a busy lease ran its sibling'); })), LEASE_CODES.BUSY);
    assert.equal(counts.newAttempt, 0);
    assert.deepEqual(order, ['attempt'], 'no attempt scope is minted while the lease drains');
    assert.equal(await codeOf(retained.lease.dv.get(server.url('contoso_retained'))), LEASE_CODES.FINISHING, 'a retained member while the lease drains');
    assert.equal(await codeOf(retained.lease.getOnly.get('https://api.powerapps.com/x')), 'lease-finishing', 'a retained SDK\'s Power Apps read while the lease drains');
    assert.equal(server.seen.length, before, 'nothing was sent meanwhile');
    assert.equal(counts.compat, 0);
    release();
    assert.equal((await failure(first)).code, 'retry-halt', 'the work\'s own error reaches its caller');
    assert.equal(leases.state(), 'finished-ok', 'the lease retired cleanly');
    assert.equal((await task).length, 2, 'both of the task\'s reads were answered');
    assert.equal(server.sent('contoso_after'), 1);
    assert.equal(server.sent('contoso_held'), 1, 'the held read was sent once and answered once');
    // Old callbacks after the lease: refused, none sent.
    const sentBefore = server.seen.length;
    assert.equal(await codeOf(retained.lease.dv.get(server.url('contoso_old'))), LEASE_CODES.FINISHED);
    assert.equal(await codeOf(retained.lease.getOnly.get('https://api.powerapps.com/x')), 'lease-finished');
    assert.equal(await codeOf(retained.lease.task('late', async () => 'ran')), LEASE_CODES.FINISHED);
    assert.equal(server.seen.length, sentBefore);
    // The new attempt: the run moves first, a handle of the old attempt no longer opens a scope, and the first send is the new lease's.
    const second = await leases.withAttempt('attempt', (lease) => failure(lease.dv.get(server.url('contoso_new'))));
    assert.equal(second, null, 'the new lease\'s read was sent and answered');
    assert.equal(counts.newAttempt, 1);
    assert.deepEqual(order, ['attempt', 'newAttempt', 'attempt'], 'the new lease\'s scope is minted after the run moved, so its first send is of the new attempt');
    assert.equal(server.sent('contoso_new'), 1);
    assert.equal(server.sent('contoso_old') + server.sent('contoso_retained'), 0);
    assert.equal(await codeOf(Promise.resolve().then(() => top.withScope(retained.handle, () => 'opened'))), 'gate-scope-refused', 'a handle of the old attempt opens nothing');
    assert.equal(await codeOf(Promise.resolve().then(() => top.withScope(retained.attempt, () => 'opened'))), 'gate-scope-refused', 'an attempt scope minted in the old attempt opens nothing');
    assert.equal(server.sent('contoso_held'), 1, 'no second reply for the held read');
    await leases.settle();
  } finally {
    await server.close();
  }
});

test('overlapping leases: a sibling is refused while one opens, runs or finishes, and its work is never called', async () => {
  const server = await org();
  try {
    let openGate;
    const opened = new Promise((resolve) => { openGate = resolve; });
    const { leases } = compose(server, { project: async (view) => { await opened; return { dv: view.dataverse }; } });
    let siblingRan = 0;
    const sibling = () => leases.withAttempt('post', async () => { siblingRan += 1; });
    let inWork;
    const working = new Promise((resolve) => { inWork = resolve; });
    let finishWork;
    const first = leases.withAttempt('pre', (lease) => { inWork(lease); return new Promise((resolve) => { finishWork = resolve; }); });
    assert.equal(leases.state(), 'opening');
    assert.equal(await promptly(sibling()), LEASE_CODES.BUSY, 'refused while the lease opens (the harness still holds the open)');
    openGate();
    await working;
    assert.equal(leases.state(), 'ready');
    assert.equal(await promptly(sibling()), LEASE_CODES.BUSY);
    finishWork('done');
    assert.equal(await first, 'done');
    assert.equal(siblingRan, 0);
    assert.equal(await sibling(), undefined, 'after the lease retired, the next one opens');
    assert.equal(siblingRan, 1);
    await leases.settle();
  } finally {
    await server.close();
  }
});

test('cancel while the lease opens: the open fails, what it made is released once, its scope closes, and no further lease opens', async () => {
  const server = await org();
  try {
    let openGate;
    const opened = new Promise((resolve) => { openGate = resolve; });
    const released = [];
    let captured = null;
    const inProject = signal();
    const { leases } = compose(server, {
      project: async (view, made) => {
        captured = view;
        inProject.arrive();
        made.adopt(() => { released.push('isolate'); });
        await opened;
        return { dv: view.dataverse };
      },
    });
    let ran = 0;
    const lease = leases.withAttempt('attempt', async () => { ran += 1; });
    await arrives(inProject.arrived, lease, 'the projection');
    leases.cancel();
    openGate();
    assert.equal(await codeOf(lease), LEASE_CODES.CANCELLED);
    assert.equal(ran, 0, 'the work of a cancelled lease never runs');
    assert.deepEqual(released, ['isolate']);
    assert.equal(leases.state(), 'failed-open');
    assert.equal(await codeOf(captured.dataverse.get(server.url('contoso_leak'))), 'gate-scope-refused', 'the scope of the failed open is closed');
    assert.equal(server.sent('contoso_leak'), 0);
    assert.equal(await codeOf(leases.withAttempt('attempt', async () => { ran += 1; })), LEASE_CODES.FAILED);
    await leases.settle();
  } finally {
    await server.close();
  }
});

test('a projection that fails half-way: what it made before the failure is released once, newest first, and the failure is what the caller is told', async () => {
  const server = await org();
  try {
    const released = [];
    const { leases } = compose(server, {
      project: async (_view, made) => {
        made.adopt(() => { released.push('base'); });
        made.adopt(() => { released.push('isolate'); throw new Error('a release that fails is not the outcome'); });
        throw Object.assign(new Error('the SDK could not be made'), { code: 'make-failed' });
      },
    });
    assert.equal(await codeOf(leases.withAttempt('attempt', async () => 'ran')), 'make-failed');
    assert.deepEqual(released, ['isolate', 'base']);
    assert.equal(leases.state(), 'failed-open');
    await leases.settle();
    assert.deepEqual(released, ['isolate', 'base'], 'the end does not release again');
  } finally {
    await server.close();
  }
});

test('a task\'s context is revoked when THE TASK settles; its lease and a sibling task go on', async () => {
  const server = await org();
  try {
    const { leases } = compose(server);
    const out = await leases.withAttempt('attempt', async (lease) => {
      const kept = {};
      await lease.task('short', async (ctx) => { kept.short = ctx; });
      let finishLong;
      const longDone = new Promise((resolve) => { finishLong = resolve; });
      const inLong = signal();
      const long = lease.task('long', async (ctx) => { kept.long = ctx; inLong.arrive(); await longDone; });
      await arrives(inLong.arrived, long, 'the long task');
      const shortCall = await codeOf(kept.short.client.get(server.url('contoso_short')));
      const shortRead = await codeOf(kept.short.getOnly.get('https://api.powerapps.com/x'));
      const longCall = await failure(kept.long.client.get(server.url('contoso_long')));
      const leaseCall = await failure(lease.dv.get(server.url('contoso_lease')));
      finishLong();
      await long;
      return { shortCall, shortRead, longCall, leaseCall };
    });
    assert.deepEqual(out, { shortCall: LEASE_CODES.TASK_SETTLED, shortRead: 'task-settled', longCall: null, leaseCall: null });
    assert.equal(server.sent('contoso_short'), 0);
    assert.equal(server.sent('contoso_long') + server.sent('contoso_lease'), 2);
    await leases.settle();
  } finally {
    await server.close();
  }
});

test('a call arriving while the lease drains is refused unsent; the read admitted before it settles with its answer before the lease is sealed', async () => {
  const server = await org();
  try {
    const { leases, counts } = compose(server);
    const release = server.hold('contoso_inflight');
    const seen = {};
    const lease = leases.withAttempt('attempt', async (l) => {
      const inflight = l.dv.get(server.url('contoso_inflight'));
      await arrives(server.arrived('contoso_inflight'), inflight, 'the in-flight read');
      leases.cancel();
      assert.equal(l.cancelled(), true);
      seen.during = await codeOf(l.dv.get(server.url('contoso_during')));
      seen.task = await codeOf(l.task('late', async () => 'ran'));
      release();
      seen.inflight = (await inflight).body;
      return 'drained';
    });
    assert.equal(await lease, 'drained');
    assert.equal(seen.during, LEASE_CODES.FINISHING);
    assert.equal(seen.task, LEASE_CODES.FINISHING);
    assert.deepEqual(seen.inflight, { value: [{ name: 'contoso_inflight' }] }, 'the seal drained the admitted read rather than cutting it');
    assert.equal(server.sent('contoso_during'), 0);
    assert.equal(counts.seal, 1, 'one finish, though both the cancel and the work\'s settling asked for it');
    await leases.settle();
  } finally {
    await server.close();
  }
});

test('a lease that does not retire cleanly: its release failure is reported, never in place of the work\'s value, and no further lease opens; the end runs once', async () => {
  const server = await org();
  try {
    let releases = 0;
    const { leases, counts } = compose(server, {
      project: async (view, made) => {
        made.adopt(() => { releases += 1; throw Object.assign(new Error('the isolate would not stop'), { code: 'isolate-stuck' }); });
        return { dv: view.dataverse };
      },
    });
    let kept = null;
    const e = await failure(leases.withAttempt('attempt', async (l) => { kept = l; return 'value'; }));
    assert.equal(e.code, LEASE_CODES.FAILED);
    assert.deepEqual(e.cleanup.map((c) => [c.step, c.error.code]), [['release', 'isolate-stuck']]);
    assert.equal(leases.state(), 'finished-failed');
    assert.equal(await codeOf(leases.withAttempt('attempt', async () => 'ran')), LEASE_CODES.FAILED);
    await Promise.all([leases.settle(), leases.settle()]);
    assert.equal(counts.end, 1);
    assert.equal(releases, 1, 'released once, at the finish');
    assert.equal(leases.state(), 'ended');
    assert.equal(await codeOf(leases.withAttempt('attempt', async () => 'ran')), LEASE_CODES.CLOSED);
    assert.equal(await codeOf(kept.dv.get(server.url('contoso_after_end'))), LEASE_CODES.CLOSED);
    assert.equal(server.sent('contoso_after_end'), 0);
  } finally {
    await server.close();
  }
});

// ── Owner callbacks and caller code met during a transition ──
// The lease over doubles: what each owner callback is called with, and when the scope it holds closes, in one log.
function doubles(extra = {}) {
  const log = [];
  const parts = {
    run: { newAttempt() { log.push('newAttempt'); }, async seal() { log.push('seal'); } },
    top: { withScope: (_handle, use) => Promise.resolve().then(() => use(Object.freeze({}))).then(() => { log.push('scope-closed'); }) },
    scope: () => ({}),
    project: async () => ({}),
    end: async () => { log.push('end'); },
    ...extra,
  };
  return { log, parts };
}

test('a projection whose member getter throws: the open fails, what it made is released once, its scope closes, and the end completes', async () => {
  const server = await org();
  try {
    const released = [];
    let captured = null;
    const { leases } = compose(server, {
      project: async (view, made) => {
        captured = view;
        made.adopt(() => { released.push('isolate'); });
        return { get dv() { throw Object.assign(new Error('the projection could not be read'), { code: 'projection-failed' }); } };
      },
    });
    let ran = 0;
    assert.equal(await codeOf(leases.withAttempt('attempt', async () => { ran += 1; })), 'projection-failed');
    assert.equal(ran, 0);
    assert.equal(leases.state(), 'failed-open', 'the failure is the open\'s, not a lease left opening');
    assert.deepEqual(released, ['isolate']);
    assert.equal(await codeOf(captured.dataverse.get(server.url('contoso_leak'))), 'gate-scope-refused', 'the held scope closed');
    assert.equal(server.sent('contoso_leak'), 0);
    await leases.settle();
    assert.equal(leases.state(), 'ended');
    assert.deepEqual(released, ['isolate']);
  } finally {
    await server.close();
  }
});

test('settle() called inside the owner\'s scope callback: the opening lease is cancelled, and the end waits for its scope to close', async () => {
  let leases = null;
  let settling = null;
  const { log, parts } = doubles({ scope: () => { settling = leases.settle(); log.push('scope'); return {}; } });
  leases = createAttemptLeases(parts);
  let ran = 0;
  const first = leases.withAttempt('attempt', async () => { ran += 1; });
  assert.equal(await codeOf(leases.withAttempt('attempt', async () => { ran += 1; })), LEASE_CODES.CLOSED, 'no lease opens once the end has begun');
  assert.equal(await codeOf(first), LEASE_CODES.CANCELLED);
  await settling;
  assert.equal(ran, 0);
  assert.equal(leases.state(), 'ended', 'the lease\'s own outcome does not overwrite the end');
  assert.deepEqual(log, ['scope', 'scope-closed', 'end']);
});

test('settle() called inside the run\'s newAttempt: the next lease is cancelled before its work runs, and the end waits for it', async () => {
  let leases = null;
  let settling = null;
  let asked = 0;
  const { log, parts } = doubles({ run: { newAttempt() { asked += 1; log.push('newAttempt'); settling = leases.settle(); }, async seal() {} } });
  leases = createAttemptLeases(parts);
  assert.equal(await leases.withAttempt('pre', async () => 'pre'), 'pre');
  let ran = 0;
  assert.equal(await codeOf(leases.withAttempt('attempt', async () => { ran += 1; })), LEASE_CODES.CANCELLED);
  await settling;
  assert.equal(asked, 1);
  assert.equal(ran, 0, 'the work of the lease the end cancelled never runs');
  assert.equal(leases.state(), 'ended');
  assert.deepEqual(log, ['scope-closed', 'newAttempt', 'scope-closed', 'end']);
});

test('cancel retires the lease\'s scope while its work still runs: no sibling opens until the work has returned too', async () => {
  const server = await org();
  try {
    const { leases, counts, closed } = compose(server);
    let finishWork;
    const blocked = new Promise((resolve) => { finishWork = resolve; });
    const inWork = signal();
    let siblingRan = 0;
    const first = leases.withAttempt('attempt', () => { inWork.arrive(); return blocked; });
    try {
      await arrives(inWork.arrived, first, 'the work');
      leases.cancel();
      // The finish runs to its last step without the work: the held scope closes, then the lease's state is decided.
      await arrives(closed[0], first, 'the lease\'s scope closing');
      await tick();
      assert.equal(await promptly(leases.withAttempt('attempt', async () => { siblingRan += 1; })), LEASE_CODES.BUSY, 'the work of the cancelled lease still runs');
      assert.equal(siblingRan, 0);
      assert.equal(counts.newAttempt, 0);
    } finally {
      finishWork('done');
    }
    assert.equal(await first, 'done');
    assert.equal(leases.state(), 'finished-ok');
    assert.equal(await leases.withAttempt('attempt', async () => { siblingRan += 1; return 'next'; }), 'next');
    assert.equal(siblingRan, 1);
    await leases.settle();
  } finally {
    await server.close();
  }
});

test('a task that rejects with a non-Error before its lease joins it leaves no unobserved rejection; the work\'s own non-Error throw reaches its caller unchanged', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const { parts } = doubles();
    const leases = createAttemptLeases(parts);
    const value = await leases.withAttempt('attempt', async (lease) => {
      lease.task('ignored', async () => { throw undefined; }); // eslint-disable-line no-throw-literal
      // The lease stays ready across event-loop turns after the task settled: its rejection is not joined until the finish.
      await tick();
      await tick();
      return 'value';
    });
    assert.equal(value, 'value');
    await tick();
    assert.equal(unhandled.length, 0, 'the task\'s rejection was observed');
    const thrown = await leases.withAttempt('attempt', async () => { throw undefined; }).then(() => 'resolved', (e) => ({ e })); // eslint-disable-line no-throw-literal
    assert.deepEqual(thrown, { e: undefined });
    await leases.settle();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('a task named by something that cannot be made a string still answers its settled refusal as a rejected promise, never a throw', async () => {
  const server = await org();
  try {
    const { leases } = compose(server);
    const name = { toString() { throw new Error('the name was coerced'); } };
    let kept = null;
    await leases.withAttempt('attempt', async (lease) => { await lease.task(name, async (ctx) => { kept = ctx; }); });
    let answer;
    assert.doesNotThrow(() => { answer = kept.client.get(`${server.origin}/api/data/v9.2/contoso_x`); });
    assert.equal(await codeOf(answer), LEASE_CODES.TASK_SETTLED);
    await leases.settle();
  } finally {
    await server.close();
  }
});

// An SDK a lease hands out carries its families (engine/support/sdk-families.js): the same members by the family the SDK places each
// in. Each family is fenced as the SDK is, so a read through a family after the lease ends is refused unsent, as the same read by its
// retired name is; while the lease runs, it reaches the SDK's own family.
test('an SDK\'s families are fenced with it: a family read inside the lease runs, and one kept past it is refused unread, as by name', async () => {
  const { FAMILIES, familiesOf } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');
  const server = await org();
  try {
    const ran = [];
    const read = (how) => async (set) => { ran.push(`${how} ${set}`); return []; };
    const sdk = { queryRecords: read('by name') };
    Object.defineProperty(sdk, FAMILIES, { value: { records: { queryRecords: read('placed') } } });
    const { leases } = compose(server, { project: async () => ({ sdk }) });
    let kept;
    await leases.withAttempt('attempt', async (lease) => {
      kept = lease.sdk;
      assert.deepEqual(await familiesOf(lease.sdk).records.queryRecords('appmodule'), []);
      assert.deepEqual(await lease.sdk.queryRecords('appmodule'), []);
    });
    assert.deepEqual(ran, ['placed appmodule', 'by name appmodule']);
    assert.equal(await codeOf(familiesOf(kept).records.queryRecords('sitemap')), LEASE_CODES.FINISHED);
    assert.equal(await codeOf(kept.queryRecords('sitemap')), LEASE_CODES.FINISHED);
    assert.deepEqual(ran, ['placed appmodule', 'by name appmodule'], 'nothing kept past the lease was called');
    await leases.settle();
  } finally {
    await server.close();
  }
});

// The fence binds a family member to its family without reading the member's `bind`, on the ordinary route as on the own-data route: a
// callable with no `bind` of its own runs either way, on its family.
test('a fenced family member is bound without reading its `bind`: a callable with none runs on either route, on its family', async () => {
  const { FAMILIES, familiesOf, memberAt } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');
  const server = await org();
  try {
    const receivers = [];
    const getRecord = function getRecord(set, id) { receivers.push(this); return Promise.resolve({ id }); };
    Object.setPrototypeOf(getRecord, null);
    assert.equal(getRecord.bind, undefined);
    const records = { getRecord };
    const sdk = Object.defineProperty({}, FAMILIES, { value: { records } });
    const { leases } = compose(server, { project: async () => ({ sdk }) });
    await leases.withAttempt('attempt', async (lease) => {
      assert.deepEqual(await familiesOf(lease.sdk).records.getRecord('account', '1'), { id: '1' }, 'the ordinary route');
      const [fn, owner] = memberAt(lease.sdk, 'getRecord');
      assert.deepEqual(await Reflect.apply(fn, owner, ['account', '2']), { id: '2' }, 'the own-data route');
    });
    assert.deepEqual(receivers, [records, records]);
    await leases.settle();
  } finally {
    await server.close();
  }
});

// Verify's single-flight (engine/verify/single-flight-reads.js) over the SDK a lease hands out: the reader takes the leased records
// family's record read once, through the lease's own fence, and schedules it. While the lease runs, two reads of one table go one after the
// other, across two ways into a verify reader as well, each on the leased family - whether the family holds the read as own data or a Proxy
// answers it. The scheduled read kept past the lease, and the reader's, are refused with the lease's own refusal, and nothing more is sent.
test('single-flight over the lease\'s fence: one table\'s reads queue, run on the leased family, and are refused unsent once the lease ends', async () => {
  const { FAMILIES } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');
  const { singleFlightFirstReads, createVerifyReader } = require('../../../../../../plugins/model-apps/engine/verify/verify-reader.js');
  const { READER_HOST_MEMBERS } = require('../../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');
  const host = Object.fromEntries(READER_HOST_MEMBERS.map((member) => [member, () => async () => []]));
  for (const how of ['own data', 'answered by a Proxy']) {
    const server = await org();
    try {
      const sent = [];
      const held = [];
      const receivers = [];
      const queryRecords = function queryRecords(set) {
        sent.push(set);
        receivers.push(this);
        return new Promise((resolve) => held.push(() => resolve(set === 'appmodule' ? [{ appmoduleid: '33333333-3333-3333-3333-333333333333' }] : [])));
      };
      const records = how === 'own data' ? { queryRecords } : new Proxy({}, { get: (t, key, r) => (key === 'queryRecords' ? queryRecords : Reflect.get(t, key, r)) });
      const sdk = Object.defineProperty({}, FAMILIES, { value: { records } });
      const { leases } = compose(server, { project: async () => ({ sdk }) });
      const release = async (until) => { for (let turn = 0; turn < 400 && !until(); turn += 1) { if (held.length) held.shift()(); await tick(); } };
      let scheduled;
      let read;
      await leases.withAttempt('attempt', async (lease) => {
        scheduled = singleFlightFirstReads(lease.sdk);
        assert.equal(typeof scheduled, 'function', `${how}: one scheduled record read`);
        const both = Promise.all([scheduled('account', {}), scheduled('account', {})]);
        for (let turn = 0; turn < 20; turn += 1) await tick();
        assert.deepEqual(sent, ['account'], `${how}: the second read of the table waits for the first`);
        let done = false;
        both.then(() => { done = true; });
        await release(() => done);
        assert.deepEqual(sent, ['account', 'account']);
        read = createVerifyReader(lease.sdk, 'contoso_app', {}, host);
        const across = Promise.all([read.queryRecords('appmodule', {}), read.appRoleIds()]);
        for (let turn = 0; turn < 20; turn += 1) await tick();
        assert.deepEqual(sent, ['account', 'account', 'appmodule'], `${how}: across two ways into a reader, the app's roles wait for the public read`);
        done = false;
        across.then(() => { done = true; });
        await release(() => done);
        assert.deepEqual(sent, ['account', 'account', 'appmodule', 'appmodule']);
        assert.ok(receivers.every((self) => self === records), `${how}: every read on the leased family`);
      });
      const before = sent.length;
      assert.equal(await codeOf(scheduled('account', {})), LEASE_CODES.FINISHED, `${how}: the scheduled read kept past the lease, of a table already read`);
      assert.equal(await codeOf(scheduled('contact', {})), LEASE_CODES.FINISHED, `${how}: and of a table not read yet`);
      assert.equal(await codeOf(read.queryRecords('account', {})), LEASE_CODES.FINISHED, `${how}: the reader's read kept past the lease`);
      assert.equal(sent.length, before, `${how}: nothing more was sent`);
      await leases.settle();
    } finally {
      await server.close();
    }
  }
});
