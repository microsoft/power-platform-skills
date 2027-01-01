'use strict'; // @test area=build layer=root kind=behaviour
// How the engine build root ends: one shared end, awaited by the command's settle and by its outer net, with the bases released
// exactly once whichever way the build left — success, a returned refusal, a thrown error, a failed end, a failed certification
// read, or a cancel. A failed end never leaves a success standing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { witness, failure } = require('../helpers/build-root-witness.js');

// The Node bases, with each release counted (and made to fail when asked), so a test can say how often the root released them.
function countedBases(log, { releaseFails = false } = {}) {
  const count = { made: 0, released: 0 };
  const bases = async (input, client) => {
    count.made += 1;
    const made = await makeBuildBases(input, client);
    return Object.freeze({ ...made, release: () => {
      count.released += 1;
      log.push('release');
      made.release();
      if (releaseFails) throw new Error('the workspace could not be removed');
    } });
  };
  return { count, bases };
}

async function rooted(options = {}) {
  const log = [];
  const { count, bases } = countedBases(log, options);
  const w = await witness({ ...options, bases });
  return { ...w, log, count };
}

const firstLease = (w) => w.built.withAttempt('attempt', async () => 'built');

// `p`'s value, or 'still pending' once `ms` passed: an end that never completes is a failed assertion, never a hung run.
function within(p, ms = 1500) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve('still pending'), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}
const refusalOf = async (p) => { const settled = await within(Promise.resolve(p).then(() => 'answered', (e) => e)); return typeof settled === 'string' ? settled : settled.code; };

test('the bases are released exactly once on every way out of the build, and every way ends the root once', async () => {
  const paths = {
    'settled, then the outer net': async (w) => {
      const settled = await w.built.settle({ r: { ok: true }, thrown: null });
      assert.equal(settled.status, 'ok');
      const r = { ok: true };
      assert.equal(await w.built.settleOuter({ r, thrown: null }), r);
    },
    'settled twice': async (w) => {
      const first = w.built.settle({ r: { ok: true }, thrown: null });
      assert.equal(w.built.settle({ r: { ok: true }, thrown: null }), first, 'the second settle awaits the same end');
      await first;
    },
    'a returned refusal through the outer net alone': async (w) => {
      const r = { ok: false, code: 'refused' };
      assert.equal(await w.built.settleOuter({ r, thrown: null }), r);
    },
    'a thrown error through the outer net alone': async (w) => {
      const primary = new Error('the build failed');
      assert.equal(await failure(w.built.settleOuter({ r: null, thrown: { error: primary } })), primary);
    },
    'a cancel, then a settle': async (w) => {
      w.built.cancel(new Error('interrupted'));
      await w.built.settle({ r: null, thrown: { error: new Error('interrupted') } });
    },
    'a certification read that fails': async (w) => {
      await w.built.settle({ r: { ok: true }, thrown: null }, async () => { throw new Error('not certified'); });
    },
  };
  for (const [name, run] of Object.entries(paths)) {
    const w = await rooted();
    try {
      assert.equal(await firstLease(w), 'built');
      await run(w);
      assert.equal(w.count.made, 1, `${name}: made once`);
      assert.equal(w.count.released, 1, `${name}: released once`);
    } finally { await w.server.close(); }
  }
  const failed = await rooted({ releaseFails: true });
  try {
    await firstLease(failed);
    const error = await failure(failed.built.settleOuter({ r: { ok: false, code: 'refused' }, thrown: null }).then(() => null));
    assert.equal(error, null, 'a refusal is answered, not thrown');
    assert.equal((await failed.built.settle({ r: { ok: false, code: 'refused' }, thrown: null })).status, 'failed');
    assert.equal(failed.count.released, 1, 'a release that fails is not tried again');
  } finally { await failed.server.close(); }
});

test('a failed end fails a success but keeps everything it reported, keeps a refusal with the end beside it, and rides on a thrown error that can carry it', async () => {
  const applied = { ok: true, appId: 'a1', created: Object.freeze({ tables: ['contoso_site'], forms: ['f1', 'f2'] }), counts: { tables: 1, forms: 2 }, verify: { pages: 0 } };
  for (const [name, outcome, check] of [
    ['a success', { r: applied, thrown: null }, (out, settled) => {
      assert.deepEqual(out, { ...applied, ok: false, code: 'root-end-failed', rootEnd: settled });
      assert.equal(out.created, applied.created, 'what the build applied is reported as it was');
    }],
    ['no result at all', { r: undefined, thrown: null }, (out, settled) => {
      assert.deepEqual(out, { ok: false, code: 'root-end-failed', rootEnd: settled });
    }],
    ['a refusal', { r: { ok: false, code: 'refused', detail: 'kept' }, thrown: null }, (out, settled) => {
      assert.deepEqual(out, { ok: false, code: 'refused', detail: 'kept', rootEnd: settled });
    }],
  ]) {
    const w = await rooted({ releaseFails: true });
    try {
      await firstLease(w);
      const settled = await w.built.settle(outcome);
      assert.equal(settled.status, 'failed', name);
      assert.deepEqual(settled.cleanup.map((c) => c.step), ['bases'], name);
      check(await w.built.settleOuter(outcome), settled);
    } finally { await w.server.close(); }
  }
  const w = await rooted({ releaseFails: true });
  try {
    await firstLease(w);
    const primary = new Error('the build failed');
    assert.equal(await failure(w.built.settleOuter({ r: null, thrown: { error: primary } })), primary, 'the primary is rethrown as it is');
    assert.deepEqual(primary.cleanup.map((c) => c.step), ['bases'], 'the end\'s failure rides on the primary');
    const frozen = Object.freeze(new Error('frozen'));
    const v = await rooted({ releaseFails: true });
    try {
      await firstLease(v);
      assert.equal(await failure(v.built.settleOuter({ r: null, thrown: { error: frozen } })), frozen, 'a frozen primary keeps its shape');
      assert.deepEqual((await v.built.settle({ r: null, thrown: { error: frozen } })).cleanup.map((c) => c.step), ['bases'], 'its end keeps the cleanup');
    } finally { await v.server.close(); }
  } finally { await w.server.close(); }
});

test('a falsy thrown value ends the root as a failure, and the outer net hands back the value that was thrown', async () => {
  for (const value of [undefined, null, 0]) {
    const w = await rooted();
    try {
      await firstLease(w);
      const settled = await w.built.settle({ r: null, thrown: { error: value } });
      assert.equal(settled.status, 'failed', String(value));
      assert.ok(settled.error instanceof Error, 'the end was handed an error it can read by presence');
      assert.equal(settled.error.cause, value);
      let rethrown = Symbol('none');
      try { await w.built.settleOuter({ r: null, thrown: { error: value } }); } catch (e) { rethrown = e; }
      assert.equal(rethrown, value, 'the value the build threw is the one handed back');
      assert.equal(w.count.released, 1);
    } finally { await w.server.close(); }
  }
});

test('a success that reaches the outer net without being settled is refused, after the root is ended', async () => {
  const w = await rooted();
  try {
    await firstLease(w);
    const error = await failure(w.built.settleOuter({ r: { ok: true }, thrown: null }));
    assert.equal(error && error.code, 'build-unsettled');
    assert.equal(error.rootEnd.status, 'ok');
    assert.equal(w.count.released, 1, 'the root was still ended, once');
  } finally { await w.server.close(); }
});

test('the certification read runs in a post lease before the end, and its failure is the end\'s', async () => {
  const w = await rooted();
  try {
    await firstLease(w);
    let handed = null;
    const settled = await w.built.settle({ r: { ok: true }, thrown: null }, async (lease) => { handed = lease; w.log.push('before'); });
    assert.equal(settled.status, 'ok');
    assert.deepEqual(w.log, ['before', 'release'], 'before the bases are released');
    assert.equal(w.counts.sealed.at(-1).ref.kind, 'post', 'its lease is a post lease');
    assert.equal(handed.ops, w.counts.sealed.at(-1).sealed, 'it is handed that lease');
  } finally { await w.server.close(); }
  const f = await rooted();
  try {
    await firstLease(f);
    const reason = new Error('not certified');
    const settled = await f.built.settle({ r: { ok: true }, thrown: null }, async () => { throw reason; });
    assert.equal(settled.status, 'failed');
    assert.deepEqual(settled.cleanup.map((c) => [c.step, c.error]), [['before', reason]]);
    assert.equal(f.built.settle({ r: { ok: true }, thrown: null }, async () => { f.log.push('second before'); }), f.built.settle({ r: { ok: true }, thrown: null }));
    await f.built.settle({ r: { ok: true }, thrown: null });
    assert.ok(!f.log.includes('second before'), 'a later settle runs no certification of its own');
    assert.deepEqual(await f.built.settleOuter({ r: { ok: true }, thrown: null }), { ok: false, code: 'root-end-failed', rootEnd: settled });
  } finally { await f.server.close(); }
});

test('a cancel tells the running lease\'s tasks at once, and the settle after it ends the root once', async () => {
  const w = await rooted();
  try {
    const seen = [];
    let release;
    const holding = new Promise((resolve) => { release = resolve; });
    let started;
    const running = new Promise((resolve) => { started = resolve; });
    const work = w.built.withAttempt('attempt', (lease) => lease.task('long', async (t) => {
      started();
      await holding;
      seen.push(t.cancelled());
    }));
    await running;
    w.built.cancel(new Error('interrupted'));
    release();
    await work;
    assert.deepEqual(seen, [true], 'told by the cancel itself, before any settle');
    await w.built.settle({ r: null, thrown: { error: new Error('interrupted') } });
    assert.equal(w.count.released, 1);
  } finally { await w.server.close(); }
});

test('everything kept past its lease is refused unsent: as finished while the root lives, as closed once it has ended', async () => {
  const w = await rooted({ roles: { commandState: true } });
  try {
    let kept = null;
    await w.built.withAttempt('attempt', async (lease) => { kept = lease; });
    assert.ok(Object.isFrozen(kept), 'the lease cannot be given a member of the caller\'s');
    assert.ok(kept.commandStateClient, 'the command-state role was reserved');
    const sent = w.server.seen.length;
    const asks = [() => kept.sdk.queryRecords('solution', { top: 1 }), () => kept.provisionSdk.queryRecords('solution', { top: 1 }),
      () => kept.commandStateClient.get('/api/data/v9.2/solutions?$top=1')];
    const codes = async () => Promise.all(asks.map(async (ask) => (await failure(Promise.resolve().then(ask)))?.code));
    assert.deepEqual(await codes(), ['lease-finished', 'lease-finished', 'lease-finished']);
    await w.built.settle({ r: { ok: true }, thrown: null });
    assert.deepEqual(await codes(), ['WRITE_ROOT_CLOSED', 'WRITE_ROOT_CLOSED', 'WRITE_ROOT_CLOSED']);
    assert.equal(w.server.seen.length, sent);
  } finally { await w.server.close(); }
});

test('a settle from inside the end\'s certification read is refused at once, and the end it would have joined still completes once', async () => {
  const cases = {
    'settle inside the certification read': async (w, inner) => {
      const outer = w.built.settle({ r: { ok: true }, thrown: null }, async () => { inner.push(await refusalOf(w.built.settle({ r: { ok: true }, thrown: null }))); });
      assert.equal((await within(outer)).status, 'ok', 'the end the certification read runs in completes');
    },
    'the outer net inside the certification read': async (w, inner) => {
      const outer = w.built.settle({ r: { ok: true }, thrown: null }, async () => { inner.push(await refusalOf(w.built.settleOuter({ r: { ok: true }, thrown: null }))); });
      assert.equal((await within(outer)).status, 'ok');
      const r = { ok: true };
      assert.equal(await within(w.built.settleOuter({ r, thrown: null })), r, 'the net after the body joins the end');
    },
  };
  for (const [name, run] of Object.entries(cases)) {
    const w = await rooted();
    try {
      await firstLease(w);
      const inner = [];
      await run(w, inner);
      assert.deepEqual(inner, ['settle-reentrant'], name);
      assert.equal(w.count.released, 1, `${name}: released once`);
    } finally { await w.server.close(); }
  }
});

test('a release that answers with a rejected promise fails the end rather than escaping it', async () => {
  const escaped = [];
  const onEscape = (e) => { escaped.push(e); };
  process.on('unhandledRejection', onEscape);
  const reason = new Error('the workspace could not be removed');
  const w = await witness({ bases: async (input, client) => {
    const made = await makeBuildBases(input, client);
    return Object.freeze({ ...made, release: async () => { made.release(); throw reason; } });
  } });
  try {
    await firstLease(w);
    const settled = await w.built.settle({ r: { ok: true }, thrown: null });
    assert.equal(settled.status, 'failed');
    assert.deepEqual(settled.cleanup.map((c) => [c.step, c.error]), [['bases', reason]]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(escaped, []);
  } finally {
    process.off('unhandledRejection', onEscape);
    await w.server.close();
  }
});

test('the binding groups are latched once; a second latch is refused', async () => {
  const w = await rooted();
  try {
    const groups = { store: { snapshot: () => ({}) } };
    w.built.latchBindingGroups(groups);
    assert.throws(() => w.built.latchBindingGroups(groups), { code: 'workflow-store-latched' });
    await w.built.settle({ r: { ok: true }, thrown: null });
  } finally { await w.server.close(); }
});

test('the engine build is exactly what the command consumes, with nothing of the ambient route\'s', async () => {
  const w = await rooted();
  try {
    assert.ok(Object.isFrozen(w.built));
    assert.deepEqual(Object.keys(w.built).sort(), ['bootstrap', 'cancel', 'connections', 'folderNote', 'latchBindingGroups', 'previewHttpClient',
      'publicationBarrier', 'route', 'runBuild', 'settle', 'settleOuter', 'withAttempt', 'withheld']);
    assert.equal(w.built.route, 'engine');
    for (const name of ['folderNote']) assert.equal(w.built[name], null, name);
    for (const name of ['previewHttpClient', 'runBuild', 'connections']) assert.equal(w.built[name], undefined, name);
    assert.equal(w.built.publicationBarrier, undefined, 'its barrier is its write parts\' own, and these carry none (build-root-barrier.test.js hands one)');
    await w.built.settle({ r: { ok: true }, thrown: null });
  } finally { await w.server.close(); }
});
