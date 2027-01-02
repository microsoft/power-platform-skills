'use strict'; // @test area=build layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The final-push veto (engine/managed/final-outcome-veto.js) on the provisioning SDK a build attempt is actually handed: the lease's
// fenced holder (engine/gates/build-ports.js fence, engine/build/apply-root-leases.js), not a direct SDK. The SDK here is the shipped
// one, typed, over a real write root and a loopback Dataverse; the veto is installed where the writer installs it (sdk-build.js
// createCallInputs). A final answer through the holder, flat or through its session family, must reach the invocation's registry and
// block its table before the caller sees it; a second install must not throw; a retired holder must still refuse before any read. Two
// stand-in SDKs, fenced at the lease port as the shipped one is, cover answer shapes the loopback does not give and an SDK that is not typed.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const H = require('../helpers/push-result-bundles.js');
const S = require('../helpers/push-result-scenarios.js');
const W = require('../helpers/build-root-witness.js');
const BMA = require('../helpers/build-host-for-test.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { appFolder, command } = require('../helpers/build-command-harness.js');
const { secureBuildRoot, ORG } = require('../helpers/secure-build-root.js');
const { createCallInputs, nodeWriterPorts, BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { ConnectionError } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
const { settleNet } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
const { familiesOf } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');
const { finalOutcomesOf, pushFactsOf, neverResend } = require('../../../../../../plugins/model-apps/engine/support/push-facts.js');
const { takeRefusedUnsent } = require('../../../../../../plugins/model-apps/engine/transport/answer-evidence.js');
const { mapLimit } = require('../../../../../../plugins/model-apps/engine/support/map-limit.js');
const { markGuardedDeletes } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');

const { A, B } = S;
const TASK = Object.freeze({ type: 'table', table: 'new_task' });
const PUSHES = ['pushArtifact', 'pushPrepared', 'pushAll'];
// The registered symbol through which an attempt's provisioning holder takes the veto's push wrapper (build-ports.js fence).
const LEASED = Symbol.for('power-platform-skills.model-apps.leased-pushes');
const VETO = Symbol.for('power-platform-skills.model-apps.final-outcome-veto');
const DESK = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, '../../../../../plugins/model-apps/samples/app-spec.support-desk.json'), 'utf8'));
const SURFACES = Object.freeze({ flat: (holder) => holder, family: (holder) => familiesOf(holder).session });
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const registry = (barrier) => finalOutcomesOf(barrier).map((e) => [e.id, e.code, e.scope]);
const writes = (svc) => svc.log.filter((e) => e.method !== 'GET');

// A loopback Dataverse over S's two new_task views. `how(id, nth)` answers the nth PATCH of a view: 'ok', 'lost' (the bytes are
// received, then the socket is dropped) or 'held-ok' / 'held-lost' (answered only once `gate.release` resolves; `gate.seen` resolves
// when it arrives). `onPatch` runs as a PATCH arrives. Every request is logged with its full body digest.
function service(how, { gate, onPatch } = {}) {
  const log = [];
  const nth = {};
  const serverAnswer = async (req, n, drop) => {
    const at = req.path.replace(/^\/api\/data\/v9\.\d+/, '');
    const id = (/savedqueries\(([0-9a-f-]{36})\)/.exec(at) || [])[1];
    log.push({ method: req.method, path: at, ifMatch: req.headers['if-match'] || null, sha256: crypto.createHash('sha256').update(req.body).digest('hex') });
    if (req.method === 'GET' && id && S.VIEWS[id]) return { status: 200, body: S.VIEWS[id] };
    if (req.method === 'GET' && /^\/savedqueries\?/.test(at)) return { status: 200, body: { value: [S.VIEWS[A], S.VIEWS[B]] } };
    if (req.method === 'PATCH' && id && S.VIEWS[id]) {
      nth[id] = (nth[id] || 0) + 1;
      if (onPatch) onPatch(id);
      let answer = how(id, nth[id]);
      if (answer.startsWith('held-')) { gate.seen.resolve(); await gate.release.promise; answer = answer.slice(5); }
      if (answer === 'lost') { drop(); return { status: 204 }; }
      return { status: 204, headers: { etag: 'W/"2"' } };
    }
    return W.answer(req);
  };
  return { serverAnswer, log };
}

// One root over that Dataverse; `work(lease, ctx)` runs inside one attempt lease, `after(ctx)` once it has retired (before the root
// settles). The root always settles and its socket closes.
async function onRoot(how, work, { after, gate, onPatch, under, barrier = createPublicationBarrier() } = {}) {
  const svc = service(how, { gate, onPatch });
  const w = await W.witness({ writeRootExtra: { barrier }, serverAnswer: svc.serverAnswer, workspaceDir: makeTempDir('leased-veto-'), ...(under ? { bases: underBases(under) } : {}) });
  const ctx = { barrier, svc, w, kept: {} };
  try {
    assert.equal(w.error, null, 'the root was made');
    await w.built.withAttempt('attempt', (lease) => work(lease, ctx));
    if (after) await after(ctx);
  } finally {
    try { await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); }
  }
  return ctx;
}
// The shipped provisioning SDK beneath the lease, recorded into `seen`: the view of it each lease is handed (`withTransport`) gets
// recorders for its push members and getArtifact, flat and in its session family (the family map is replaced, its other members kept),
// each keeping the input it was handed and the SDK's own promise. A table read is attributed by the veto frame on its stack:
// `before` (tableBefore, as the push is sent), `scope` (scopeOf, after the answer), else `other`.
const RECORDED = ['pushArtifact', 'pushPrepared', 'pushAll', 'getArtifact'];
const FAM = Symbol.for('power-platform-skills.model-apps.sdk-families');
function underBases(seen) {
  const rec = (fn, name) => function recorded(...args) {
    const stack = name === 'getArtifact' ? new Error().stack : '';
    const entry = { name, args, by: /\btableBefore\b/.test(stack) ? 'before' : /\bscopeOf\b/.test(stack) ? 'scope' : 'other' };
    seen.push(entry);
    entry.p = fn.apply(this, args);
    return entry.p;
  };
  const swap = (obj, make) => Object.freeze(Object.defineProperties(Object.create(Object.getPrototypeOf(obj)), Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(obj)).map(([k, d]) => [k, make(k, d)]))));
  return async (...a) => {
    const b = await makeBuildBases(...a);
    const view = b.provisionSdk.withTransport;
    b.provisionSdk.withTransport = function viewed(...x) {
      const v = view.apply(this, x);
      for (const name of RECORDED) v[name] = rec(v[name], name);
      const fam = Object.getOwnPropertyDescriptor(v, FAM);
      const session = swap(fam.value.session, (k, d) => (RECORDED.includes(k) ? { ...d, value: rec(d.value, k) } : d));
      Object.defineProperty(v, FAM, { ...fam, value: swap(fam.value, (k, d) => (k === 'session' ? { ...d, value: session } : d)) });
      return v;
    };
    return b;
  };
}
const rejectionOf = (entry) => Promise.resolve(entry.p).then(() => null, (e) => e);
const readsBy = (seen) => ({ before: seen.filter((e) => e.by === 'before').length, scope: seen.filter((e) => e.by === 'scope').length });
const install = (lease, barrier, ctx, spec = {}) => createCallInputs(spec, { sdk: lease.sdk, provisionSdk: lease.provisionSdk, apply: true, workspaceDir: ctx.w.workspaceDir, env: ctx.w.server.origin }, undefined, barrier, nodeWriterPorts()).provision;

// The caller's first callback sees the registry and the barrier as they are when the answer reaches it.
async function firstCallback(promise, barrier) {
  let first;
  const settled = await promise.then((value) => { first = { registry: registry(barrier), task: barrier.blocks('new_task'), contact: barrier.blocks('contact') }; return { value }; },
    (error) => { first = { registry: registry(barrier), task: barrier.blocks('new_task'), contact: barrier.blocks('contact') }; return { error }; });
  const again = await promise.then((v) => v === settled.value, (e) => e === settled.error);
  return { ...settled, first, again };
}

// The operations the Node workspace store makes on files under `dir` while `fn` runs, in order, each as `op path` relative to `dir`. A
// store write goes to a temporary sibling and is renamed over the file, e.g. `writeFile views/.<id>.json.1734000000000.9f3c.tmp` then
// `rename views/.<id>.json.1734000000000.9f3c.tmp>views/<id>.json`; the time and random parts are kept as `<tmp>` so two runs compare.
const STORE_OPS = ['readFile', 'writeFile', 'appendFile', 'copyFile', 'rename', 'mkdir', 'unlink', 'rm', 'rmdir', 'readdir', 'lstat', 'stat', 'open'];
async function opsUnder(dir, fn) {
  const real = {};
  const seen = [];
  const under = (file) => typeof file === 'string' && file.startsWith(dir);
  const name = (file) => path.relative(dir, file).replace(/\\/g, '/').replace(/\.\d+\.[0-9a-f]+\.tmp$/, '.<tmp>');
  for (const op of STORE_OPS) {
    real[op] = fs.promises[op];
    fs.promises[op] = function counted(file, ...rest) {
      if (under(file)) seen.push(`${op} ${name(file)}${op === 'rename' && under(rest[0]) ? `>${name(rest[0])}` : ''}`);
      return real[op].call(this, file, ...rest);
    };
  }
  try { await fn(); } finally { Object.assign(fs.promises, real); }
  return seen;
}
// `ops`' operations beyond `base`, with `base` kept in its order: `base` is matched in order as a subsequence of `ops`, `extra` is what
// is left of `ops` (in `ops`' order: the first is the first extra or changed operation) and `missing` what is left of `base`.
function opsBeyond(base, ops) {
  const extra = [];
  let at = 0;
  for (const op of ops) { if (op === base[at]) at += 1; else extra.push(op); }
  return { extra, missing: base.slice(at) };
}

for (const surface of Object.keys(SURFACES)) {
  for (const member of ['pushArtifact', 'pushPrepared']) {
    test(`a leased typed final is recorded and scoped before settlement (${member}, ${surface})`, async () => {
      let call;
      let prepared = null;
      const under = [];
      const ctx = await onRoot(() => 'lost', async (lease, c) => {
        await S.editViews(lease.provisionSdk, [A]);
        const provision = install(lease, c.barrier, c);
        assert.equal(provision, lease.provisionSdk, 'the writer keeps the holder it was handed');
        const on = SURFACES[surface](provision);
        prepared = member === 'pushPrepared' ? await on.preparePush('view', A) : null;
        c.before = writes(c.svc).length;
        c.from = under.length;
        call = await firstCallback(member === 'pushPrepared' ? on.pushPrepared(prepared) : on.pushArtifact('view', A), c.barrier);
      }, { under });
      assert.equal(writes(ctx.svc).length - ctx.before, 1, 'one write, the conditional PATCH of A');
      assert.equal(ctx.svc.log.filter((e) => e.method === 'PATCH' && e.path.includes(A)).length, 1);
      assert.ok(call.error && call.again, 'a second await of the caller\'s promise sees the same rejection');
      assert.equal(call.error.code, 'PUSH_OUTCOME_UNKNOWN');
      assert.equal(call.error.transient, false);
      assert.ok(neverResend(call.error));
      assert.equal(Object.getOwnPropertyDescriptor(call.error, 'pushFacts').enumerable, false);
      assert.deepEqual(call.first, { registry: [[A, 'PUSH_OUTCOME_UNKNOWN', TASK]], task: true, contact: false }, 'noted and blocked at the first callback');
      assert.deepEqual(registry(ctx.barrier), [[A, 'PUSH_OUTCOME_UNKNOWN', TASK]], 'noted once');
      const during = under.slice(ctx.from);
      const sent = during.filter((e) => e.name === member);
      assert.equal(sent.length, 1, 'the SDK beneath the lease is called once');
      assert.equal(call.error, await rejectionOf(sent[0]), 'the caller gets the SDK\'s own rejection, the very object');
      if (prepared) assert.equal(sent[0].args[0], prepared, 'the SDK is handed the very input the caller prepared');
      assert.deepEqual(readsBy(during), { before: member === 'pushArtifact' ? 1 : 0, scope: 1 }, 'the veto reads the table as the push is sent (pushArtifact) and after the answer');
    });
  }
  test(`a leased typed final is recorded and scoped before settlement (saved, not recorded, ${surface})`, async () => {
    // The workspace store fails its write once the server has the PATCH, as a full disk does: the server saved it, the workspace did not record it.
    const real = fs.promises.writeFile;
    let armed = false;
    let call;
    let ws;
    fs.promises.writeFile = function faulty(file, ...rest) { if (armed && String(file).startsWith(ws)) return Promise.reject(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })); return real.call(this, file, ...rest); };
    try {
      await onRoot(() => 'ok', async (lease, c) => {
        ws = c.w.workspaceDir;
        await S.editViews(lease.provisionSdk, [A]);
        const provision = install(lease, c.barrier, c);
        call = await firstCallback(SURFACES[surface](provision).pushArtifact('view', A), c.barrier);
        armed = false;
      }, { onPatch: () => { armed = true; } });
    } finally { fs.promises.writeFile = real; }
    assert.equal(call.error && call.error.code, 'PUSH_SAVED_NOT_RECORDED');
    assert.deepEqual([pushFactsOf(call.error).outcome, pushFactsOf(call.error).local.kind, pushFactsOf(call.error).resend], ['saved', 'notRecorded', 'never'], 'committed on the server, not in the workspace');
    assert.deepEqual(call.first, { registry: [[A, 'PUSH_SAVED_NOT_RECORDED', TASK]], task: true, contact: false });
  });

  test(`only the final batch member is registered (${surface})`, async () => {
    let call;
    const ctx = await onRoot((id) => (id === A ? 'ok' : 'lost'), async (lease, c) => {
      await S.editViews(lease.provisionSdk, [A, B]);
      c.before = writes(c.svc).length;
      call = await firstCallback(SURFACES[surface](install(lease, c.barrier, c)).pushAll(), c.barrier);
    });
    assert.deepEqual(writes(ctx.svc).slice(ctx.before).map((e) => [e.method, e.path.includes(A) ? 'A' : 'B']), [['PATCH', 'A'], ['PATCH', 'B']]);
    const rows = call.error ? call.error.results : call.value;
    assert.deepEqual(rows.map((r) => [r.id, neverResend(r) || neverResend(r.error)]), [[A, false], [B, true]], 'both rows as the SDK answered them');
    assert.deepEqual(call.first, { registry: [[B, 'PUSH_OUTCOME_UNKNOWN', TASK]], task: true, contact: false }, 'B alone, before the caller sees the batch');
  });
}

// A push member taken from the holder BEFORE the writer installs the veto - by name, as own data or through the session family - is a push of the same
// attempt: its final answer is recorded and its table blocked as any other's, and a healthy one sends the very request.
for (const [how, take] of Object.entries({
  'by name': (holder, member) => holder[member], 'as own data': (holder, member) => Object.getOwnPropertyDescriptor(holder, member).value,
  'through the family': (holder, member) => familiesOf(holder).session[member],
})) {
  test(`a push member taken before the veto is installed reports to it (${how})`, async () => {
    for (const member of PUSHES) {
      let call;
      const ctx = await onRoot(() => 'lost', async (lease, c) => {
        await S.editViews(lease.provisionSdk, [A]);
        const taken = take(lease.provisionSdk, member);
        const provision = install(lease, c.barrier, c);
        const input = member === 'pushPrepared' ? [await provision.preparePush('view', A)] : member === 'pushArtifact' ? ['view', A] : [];
        call = await firstCallback(taken(...input), c.barrier);
      });
      assert.equal(ctx.svc.log.filter((e) => e.method === 'PATCH').length, 1, `${member}: sent once`);
      assert.ok(call.error ? neverResend(call.error) : call.value.some((row) => neverResend(row) || neverResend(row.error)), `${member}: a final answer`);
      assert.deepEqual(call.first, { registry: [[A, 'PUSH_OUTCOME_UNKNOWN', TASK]], task: true, contact: false }, `${member}: noted and blocked before the caller sees it`);
    }
  });
}
test('a healthy push through a member taken before the veto is installed sends the request one taken after it sends, and notes nothing', async () => {
  const sent = [];
  for (const early of [false, true]) {
    const ctx = await onRoot(() => 'ok', async (lease, c) => {
      await S.editViews(lease.provisionSdk, [A]);
      const taken = early ? lease.provisionSdk.pushArtifact : null;
      const provision = install(lease, c.barrier, c);
      c.before = c.svc.log.length;
      c.saved = await (taken || provision.pushArtifact)('view', A);
    });
    assert.equal(ctx.saved.saved, true);
    assert.deepEqual([registry(ctx.barrier), ctx.barrier.blocks('new_task')], [[], false]);
    sent.push(ctx.svc.log.slice(ctx.before));
  }
  assert.deepEqual(sent[1], sent[0]);
});

test('one invocation installs once without violating proxy invariants', async () => {
  for (const surface of Object.keys(SURFACES)) {
    const second = createPublicationBarrier();
    let saved;
    const ctx = await onRoot(() => 'ok', async (lease, c) => {
      await S.editViews(lease.provisionSdk, [A]);
      const provision = install(lease, c.barrier, c);
      assert.equal(Object.getOwnPropertyDescriptor(provision, VETO), undefined, 'the leased install marks nothing on the holder');
      saved = await SURFACES[surface](provision).pushArtifact('view', A);
      assert.equal(install(lease, second, c), provision, `a second install over the same holder answers it (${surface})`);
      assert.equal(Object.getOwnPropertyDescriptor(provision, VETO), undefined);
    });
    assert.equal(saved && saved.saved, true);
    assert.deepEqual([registry(ctx.barrier), ctx.barrier.blocks('new_task'), registry(second)], [[], false, []], 'a healthy push notes nothing');
  }
});

test('one invocation installs once without violating proxy invariants: a push keeps the barrier it was sent under, a later one the new one', async () => {
  const gate = { seen: deferred(), release: deferred() };
  const [b1, b2] = [createPublicationBarrier(), createPublicationBarrier()];
  await onRoot((id) => (id === A ? 'held-lost' : 'lost'), async (lease, c) => {
    await S.editViews(lease.provisionSdk, [A, B]);
    const provision = install(lease, b1, c);
    const held = provision.pushArtifact('view', A).then(() => null, (e) => e);
    await gate.seen.promise;
    try { install(lease, b2, c); } finally { gate.release.resolve(); }
    assert.equal((await held).code, 'PUSH_OUTCOME_UNKNOWN');
    await familiesOf(provision).session.pushArtifact('view', B).catch(() => null);
  }, { gate, barrier: b1 });
  assert.deepEqual(registry(b1), [[A, 'PUSH_OUTCOME_UNKNOWN', TASK]], 'the held push belongs to the barrier it was sent under');
  assert.deepEqual(registry(b2), [[B, 'PUSH_OUTCOME_UNKNOWN', TASK]], 'the later push to the new one, once (no second wrapper)');
});

test('one invocation installs once without violating proxy invariants: only the attempt\'s provisioning holder takes the wrapper, for its three push members', async () => {
  const kinds = {};
  const calls = [];
  const planted = () => 'planted';
  await onRoot(() => 'ok', async (lease) => {
    const provision = lease.provisionSdk;
    assert.equal(typeof provision[LEASED], 'function', 'the attempt\'s provisioning holder takes it');
    assert.equal(familiesOf(provision).session[LEASED], undefined, 'its family does not offer it');
    for (const key of Object.keys(lease)) if (key !== 'provisionSdk' && lease[key] !== null && typeof lease[key] === 'object') assert.notEqual(typeof lease[key][LEASED], 'function', `lease.${key} does not offer it`);
    const wrap = (sdk, state, key, live) => { assert.equal(sdk, provision); return (...args) => { calls.push(key); return live(...args); }; };
    const state = { mine: true };
    assert.equal(provision[LEASED](wrap, state), state);
    assert.equal(provision[LEASED](wrap, { other: true }), state, 'the same wrapper gets its own state back');
    assert.equal(provision[LEASED](() => {}, state), null, 'another wrapper gets nothing');
    for (const key of ['getArtifact', 'createArtifact', 'fetchArtifact', '__proto__', 'toString']) kinds[key] = typeof provision[key];
    // sdk-async-ok: the SDK promise is awaited through Promise.resolve().catch().
    await Promise.resolve(provision.getArtifact('view', A)).catch(() => null);
    // sdk-async-ok: the SDK promise is awaited through Promise.resolve().catch().
    await Promise.resolve(familiesOf(provision).session.getArtifact('view', A)).catch(() => null);
    assert.deepEqual(calls, [], 'no other member is routed');
    for (const on of [provision, familiesOf(provision).session]) {
      for (const key of PUSHES) {
        await on[key]().catch(() => null);
        await Object.getOwnPropertyDescriptor(on, key).value().catch(() => null);
      }
    }
    assert.deepEqual(calls, [...PUSHES.flatMap((k) => [k, k]), ...PUSHES.flatMap((k) => [k, k])], 'flat, family and own-data reads of each push member are routed');
    Reflect.defineProperty(provision, 'getArtifact', { value: planted, configurable: true, writable: true });
    Reflect.defineProperty(provision, 'pushArtifact', { value: planted, configurable: true, writable: true });
    assert.notEqual(provision.getArtifact, planted, 'a definition on the holder does not replace its members');
    assert.notEqual(provision.pushArtifact, planted);
  });
  for (const kind of ['pre', 'post']) {
    const w = await W.witness({ workspaceDir: makeTempDir('leased-veto-') });
    let checked = 0;
    try {
      await w.built.withAttempt(kind, async (lease) => {
        for (const key of Object.keys(lease)) if (lease[key] !== null && typeof lease[key] === 'object') { checked += 1; assert.notEqual(typeof lease[key][LEASED], 'function', `a ${kind} lease's ${key} does not offer it`); }
      });
    } finally { try { await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); } }
    assert.ok(checked > 0, `a ${kind} lease was opened and its holders checked`);
  }
});

test('one invocation installs once without violating proxy invariants: a holder another wrapper took fails closed', async () => {
  const calls = [];
  await onRoot(() => 'lost', async (lease, c) => {
    await S.editViews(lease.provisionSdk, [A]);
    const other = (sdk, state, key, live) => (...args) => { calls.push(key); return live(...args); };
    assert.deepEqual(lease.provisionSdk[LEASED](other, { other: true }), { other: true });
    assert.throws(() => install(lease, c.barrier, c), TypeError, 'the veto refuses a holder whose pushes it cannot read');
    await lease.provisionSdk.pushArtifact('view', A).catch(() => null);
  });
  assert.deepEqual(calls, ['pushArtifact'], 'the push still went through the wrapper that took the holder');
});

// The lag build-model-app.test.js captured live on the support-desk sample, as the SDK throws it.
const LAG_WORDS = "The column, fetchxml, has invalid fetch.  Error : 'new_ticket' entity doesn't contain attribute with Name = 'new_customerid' and NameMapping = 'Logical' (look up";
const lagError = () => new ConnectionError('https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid', 400, LAG_WORDS, { error: { code: '0x80041103', message: LAG_WORDS } });

// Two workers under the real limiter: one pushes A and keeps its answer as a result (never rethrown), the other fails with the lag once
// the PATCH is on the wire; A is answered after that. The production outer reader decides whether to run the attempt again.
async function consumedSibling(answer, surface) {
  const gate = { seen: deferred(), release: deferred() };
  const barrier = createPublicationBarrier();
  const svc = service(() => `held-${answer}`, { gate });
  const w = await W.witness({ writeRootExtra: { barrier }, serverAnswer: svc.serverAnswer, workspaceDir: makeTempDir('leased-veto-') });
  const lag = lagError();
  assert.equal(BMA.isTransientHalt(lag, { spec: DESK }), true, 'the lag alone is retryable');
  const seen = { attempts: 0, sentinel: false, barriers: [], journal: [] };
  const runBuild = async (spec, opts) => {
    seen.attempts += 1;
    seen.barriers.push(opts.publicationBarrier);
    if (seen.attempts > 1) { seen.sentinel = true; throw Object.assign(new Error('second attempt reached'), { code: 'SECOND_ATTEMPT', transient: false }); }
    return w.built.withAttempt('attempt', async (lease) => {
      await S.editViews(lease.provisionSdk, [A]);
      const provision = createCallInputs(DESK, { sdk: lease.sdk, provisionSdk: lease.provisionSdk, apply: true, workspaceDir: w.workspaceDir, env: w.server.origin }, undefined, barrier, nodeWriterPorts()).provision;
      await mapLimit([0, 1], 2, async (item) => {
        if (item === 0) return SURFACES[surface](provision).pushArtifact('view', A).then((v) => ({ v }), (e) => ({ e }));
        await gate.seen.promise;
        setTimeout(() => gate.release.resolve(), 20);
        throw lag;
      });
      return { ok: true };
    });
  };
  const deps = { runBuild, publicationBarrier: barrier, journal: { path: 'journal', record: (e) => seen.journal.push(e), close: () => {} }, connections: async () => [], log: () => {}, warn: () => {}, sleep: async () => {} };
  try {
    seen.error = await BMA.buildModelApp(DESK, { apply: true, env: w.server.origin, workspaceDir: makeTempDir('leased-veto-build-'), maxRetries: 1, retryDelayMs: 0 }, deps).then(() => null, (e) => e);
  } finally {
    try { await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); }
  }
  return { ...seen, barrier, lag, patches: svc.log.filter((e) => e.method === 'PATCH').length };
}

for (const surface of Object.keys(SURFACES)) {
  test(`a consumed final sibling vetoes a retryable reported halt (${surface})`, async () => {
    const vetoed = await consumedSibling('lost', surface);
    assert.equal(vetoed.attempts, 1, 'the registry vetoes the retry the lag would have bought');
    assert.equal(vetoed.sentinel, false);
    assert.equal(vetoed.patches, 1);
    assert.ok(vetoed.error === vetoed.lag || (vetoed.error && vetoed.error.cause === vetoed.lag), 'the reported error is still the lag');
    assert.deepEqual(registry(vetoed.barrier), [[A, 'PUSH_OUTCOME_UNKNOWN', TASK]]);
    assert.deepEqual(vetoed.barriers, [vetoed.barrier], 'the reader reads the barrier the writer noted on');
    const retried = await consumedSibling('ok', surface);
    assert.equal(retried.attempts, 2, 'a saved sibling leaves the lag retryable');
    assert.equal(retried.sentinel, true);
    assert.deepEqual(registry(retried.barrier), []);
  });
}

// The same two workers through the production build: the command's buildModelApp over the engine build dependencies of a sealed write
// root (engineBuildDeps), its own retry loop and journal, one retry allowed. A's PATCH is held until the lag has been thrown.
async function sealedSibling(how, surface) {
  const folder = appFolder(DESK);
  const barrier = createPublicationBarrier();
  const gate = { seen: deferred(), release: deferred() };
  const seen = { attempts: 0, writers: [], journal: [], patches: 0 };
  const lag = lagError();
  const answer = async (request) => {
    const id = (/savedqueries\(([0-9a-f-]{36})\)/.exec(request.path) || [])[1];
    if (request.method === 'GET' && id && S.VIEWS[id]) return { status: 200, body: S.VIEWS[id] };
    if (request.method !== 'PATCH' || id !== A) return null;
    seen.patches += 1;
    gate.seen.resolve();
    await gate.release.promise;
    return how === 'lost' ? { drop: true } : { status: 204, headers: { etag: 'W/"2"' } };
  };
  const pair = entriesOver(async (spec, o) => {
    seen.attempts += 1;
    seen.writers.push(o.publicationBarrier);
    if (seen.attempts > 1) throw Object.assign(new Error('second attempt reached'), { code: 'SECOND_ATTEMPT', transient: false });
    const provision = createCallInputs(spec, { sdk: o.sdk, provisionSdk: o.provisionSdk, apply: true, workspaceDir: folder.workspaceDir, env: ORG }, undefined, o.publicationBarrier, nodeWriterPorts()).provision;
    await S.editViews(provision, [A]);
    await mapLimit([0, 1], 2, async (item) => {
      if (item === 0) return SURFACES[surface](provision).pushArtifact('view', A).then((v) => ({ v }), (e) => ({ e }));
      await gate.seen.promise;
      setTimeout(() => gate.release.resolve(), 20);
      throw lag;
    });
  }).createEngineEntry();
  const r = await secureBuildRoot({ managed: false, barrier, seal: pair.seal, answer });
  const net = settleNet(r.built, { report: () => {} });
  try {
    const journal = net.closing({ path: 'journal', record: (e) => seen.journal.push(e), close: () => {} });
    const deps = { log: () => {}, warn: () => {}, ...engineBuildDeps(r.built, pair.run, { opts: { checkCollisions: false }, disposed: () => {}, journal, complete: net.complete }), publicationBarrier: r.built.publicationBarrier, latchBindingGroups: r.built.latchBindingGroups };
    seen.error = await command(folder).cli.exports.buildModelApp(JSON.parse(JSON.stringify(DESK)), { apply: true, maxRetries: 1, retryDelayMs: 0, checkCollisions: false, env: ORG, appDir: folder.appDir, workspaceDir: folder.workspaceDir }, deps).then(() => null, (e) => e);
    Object.assign(seen, { reader: deps.publicationBarrier, settled: r.built.publicationBarrier, blocked: r.built.publicationBarrier.blocks('new_task') });
  } finally { await r.close().catch(() => {}); }
  return { ...seen, barrier, lag, retries: seen.journal.filter((e) => e.status === 'retry').length };
}

for (const surface of Object.keys(SURFACES)) {
  test(`a consumed final sibling vetoes a retryable reported halt through the build's own retry loop (${surface})`, async () => {
    const vetoed = await sealedSibling('lost', surface);
    assert.deepEqual([vetoed.attempts, vetoed.retries, vetoed.patches], [1, 0, 1], 'the registry vetoes the retry the lag would have bought');
    assert.ok(vetoed.error === vetoed.lag || (vetoed.error && vetoed.error.cause === vetoed.lag), 'the reported error is still the lag');
    assert.deepEqual([vetoed.writers[0] === vetoed.barrier, vetoed.reader === vetoed.barrier, vetoed.settled === vetoed.barrier], [true, true, true], 'one barrier at the writer, the retry reader and settlement');
    assert.deepEqual([registry(vetoed.barrier), vetoed.blocked], [[[A, 'PUSH_OUTCOME_UNKNOWN', TASK]], true]);
    const retried = await sealedSibling('ok', surface);
    assert.deepEqual([retried.attempts, retried.retries, retried.error && retried.error.code], [2, 1, 'SECOND_ATTEMPT'], 'a saved sibling leaves the lag retryable');
    assert.deepEqual([retried.writers.every((b) => b === retried.barrier), retried.reader === retried.barrier, registry(retried.barrier), retried.blocked], [true, true, [], false]);
  });
}

test('settlement cannot publish the affected table', async () => {
  const SPEC = { schemaVersion: 2, solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Veto Probe', uniqueName: 'contoso_vetoprobe' }, entities: [{ schemaName: 'contoso_item', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }], appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] } };
  const publish = (table) => `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>`;
  for (const surface of Object.keys(SURFACES)) {
    const folder = appFolder(SPEC);
    const barrier = createPublicationBarrier();
    const answer = (request) => {
      const id = (/savedqueries\(([0-9a-f-]{36})\)/.exec(request.path) || [])[1];
      if (request.method === 'GET' && id && S.VIEWS[id]) return { status: 200, body: S.VIEWS[id] };
      if (request.method === 'PATCH' && id === A) return { drop: true };
      return null;
    };
    const answers = [];
    const pair = entriesOver(async (spec, o) => {
      const provision = createCallInputs(spec, { sdk: o.sdk, provisionSdk: o.provisionSdk, apply: true, workspaceDir: folder.workspaceDir, env: ORG }, undefined, o.publicationBarrier, nodeWriterPorts()).provision;
      await S.editViews(provision, [A]);
      answers.push(await SURFACES[surface](provision).pushArtifact('view', A).then(() => 'saved', (e) => e.code));
      for (const table of ['new_task', 'contact']) answers.push(await provision.dataverse.post('/PublishXml', { ParameterXml: publish(table) }).then(() => 'published', (e) => e.code || e.message));
      throw new BuildHalt('the run stopped after its publishes', { phase: 'publish', retry: RETRY.NEVER });
    }).createEngineEntry();
    const r = await secureBuildRoot({ managed: false, barrier, seal: pair.seal, answer });
    const net = settleNet(r.built, { report: () => {} });
    try {
      const deps = { log: () => {}, warn: () => {}, ...engineBuildDeps(r.built, pair.run, { opts: { checkCollisions: false }, disposed: () => {}, journal: net.closing(null), complete: net.complete }), publicationBarrier: r.built.publicationBarrier, latchBindingGroups: r.built.latchBindingGroups };
      await command(folder).cli.exports.buildModelApp(JSON.parse(JSON.stringify(SPEC)), { apply: true, maxRetries: 0, checkCollisions: false, env: ORG, appDir: folder.appDir, workspaceDir: folder.workspaceDir }, deps).catch(() => null);
      const published = r.posts().filter((p) => /PublishXml/.test(p.path)).map((p) => /<entity>([^<]+)<\/entity>/.exec(JSON.parse(p.body).ParameterXml)[1]);
      assert.equal(answers[0], 'PUSH_OUTCOME_UNKNOWN', `${surface}: ${JSON.stringify(answers)}`);
      assert.deepEqual(published, ['contact'], `${surface}: no publish of new_task left; the unrelated one did: ${JSON.stringify(answers)}`);
      assert.deepEqual(registry(barrier), [[A, 'PUSH_OUTCOME_UNKNOWN', TASK]]);
      assert.deepEqual(r.built.withheld().map((x) => x.table), ['new_task'], 'the root reports what it withheld');
    } finally { await r.close().catch(() => {}); }
  }
});

test('lease retirement and authority remain effective', async () => {
  const kept = [];
  const probe = { calls: [] };
  const ctx = await onRoot(() => 'ok', async (lease, c) => {
    await S.editViews(lease.provisionSdk, [A]);
    const provision = install(lease, c.barrier, c);
    for (const on of [provision, familiesOf(provision).session]) for (const key of PUSHES) kept.push(on[key], Object.getOwnPropertyDescriptor(on, key).value);
  }, {
    after: async (c) => {
      const before = c.svc.log.length;
      const args = new Proxy({}, { get: (_, k) => { probe.calls.push(k); return undefined; } });
      const codes = async () => Promise.all(kept.map((fn) => fn('view', args).then(() => 'RESOLVED', (e) => [e.code, Boolean(takeRefusedUnsent(e))])));
      c.reads = await opsUnder(c.w.workspaceDir, async () => { c.retired = await codes(); });
      await c.w.built.withAttempt('attempt', async () => { c.second = await codes(); });
      c.sent = c.svc.log.length - before;
    },
  });
  assert.equal(kept.length, 12, 'six members, each by name and as own data');
  const finished = kept.map(() => ['lease-finished', true]);
  assert.deepEqual(ctx.retired, finished, 'each retained handle refuses, marked unsent');
  assert.deepEqual(ctx.second, finished, 'a later lease revives none of them');
  assert.deepEqual([ctx.sent, ctx.reads, probe.calls], [0, [], []], 'nothing sent, no artifact read, no argument read');
});

test('lease retirement and authority remain effective: the liveness check runs before the push wrapper', async () => {
  const calls = [];
  const kept = [];
  await onRoot(() => 'ok', async (lease) => {
    const provision = lease.provisionSdk;
    provision[LEASED]((sdk, state, key, live) => (...args) => { calls.push(key); return live(...args); }, {});
    for (const on of [provision, familiesOf(provision).session]) for (const key of PUSHES) kept.push(on[key]);
  }, {
    after: async () => {
      const codes = await Promise.all(kept.map((fn) => fn('view', A).then(() => 'RESOLVED', (e) => e.code)));
      assert.deepEqual(codes, kept.map(() => 'lease-finished'));
    },
  });
  assert.deepEqual(calls, [], 'a retired handle never reaches the wrapper');
});

test('the correction changes only the approved final-outcome cases: a healthy leased push sends the same request', async () => {
  const sent = [];
  const reads = [];
  for (const veto of [false, true]) {
    const ctx = await onRoot(() => 'ok', async (lease, c) => {
      await S.editViews(lease.provisionSdk, [A]);
      const provision = veto ? install(lease, c.barrier, c) : lease.provisionSdk;
      c.before = c.svc.log.length;
      reads.push(await opsUnder(c.w.workspaceDir, async () => { c.saved = await provision.pushArtifact('view', A); }));
    });
    assert.equal(ctx.saved.saved, true);
    sent.push(ctx.svc.log.slice(ctx.before).map((e) => [e.method, e.path, e.ifMatch, e.sha256]));
  }
  assert.deepEqual(sent[1], sent[0], 'the veto adds no request and changes none');
  assert.equal(sent[0].filter((e) => e[0] === 'PATCH').length, 1);
  // The veto reads the artifact's table beside the push (final-outcome-veto.js tableBefore): one getArtifact, which the store answers from
  // the view's file and its metadata file. No other workspace operation is added, changed, dropped or reordered.
  const beyond = opsBeyond(reads[0], reads[1]);
  assert.deepEqual({ extra: beyond.extra.slice().sort(), missing: beyond.missing }, { extra: [`readFile .metadata/views/${A}.meta.json`, `readFile views/${A}.json`], missing: [] }, `one added artifact read, nothing else: ${JSON.stringify(beyond)}`);
  assert.ok(reads[0].some((op) => op.startsWith('rename ')), `the store's own writes are observed: ${JSON.stringify(reads[0])}`);
});

// An attempt lease over a stand-in provisioning SDK, fenced as a root fences the shipped one (build-ports.js createAttemptLeases, the
// `fence(value, true)` a root's projection uses for the provisioning SDK), with no root and no service: for an answer shape the shipped
// SDK does not give over a loopback, and for an SDK that does not answer typed outcomes. `work(holder, install)`: `install(barrier)` is
// the writer's install (createCallInputs).
async function standInLease(standIn, work) {
  const { createAttemptLeases } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
  const leases = createAttemptLeases({ run: { newAttempt() {}, seal: async () => {} }, top: { withScope: (h, fn) => fn({ dataverse: null }) }, scope: () => ({}),
    project: async (view, made) => ({ provisionSdk: made.asIs(made.fence(standIn, true)) }), end: async () => {} });
  const workspaceDir = makeTempDir('leased-veto-');
  const install = (lease) => (barrier) => createCallInputs({}, { provisionSdk: lease.provisionSdk, apply: true, workspaceDir, env: ORG }, undefined, barrier, nodeWriterPorts()).provision;
  return leases.withAttempt('attempt', (lease) => work(lease.provisionSdk, install(lease)));
}
const withFacts = (value, facts) => Object.defineProperty(value, 'pushFacts', { value: Object.freeze(facts) });
const unknownOf = (id) => withFacts(Object.assign(new Error('the answer was lost'), { code: 'PUSH_OUTCOME_UNKNOWN' }), { type: 'view', id, outcome: 'unknown', resend: 'never' });

test('only the final batch member is registered: a final returned by value and a thrown batch\'s rows, through a leased holder', async () => {
  const partial = { type: 'view', id: A, saved: false, error: withFacts(Object.assign(new Error('a later step failed'), { code: 'PUSH_SAVED_NOT_RECORDED' }), { type: 'view', id: A, outcome: 'partial', resend: 'never' }) };
  const batch = Object.assign(new Error('a batch member failed'), { code: 'PUSH_BATCH_FAILED', results: [{ type: 'view', id: A, saved: true }, { type: 'view', id: B, saved: false, error: unknownOf(B) }] });
  const standIn = { getArtifact: async (type, id) => ({ id, entityLogicalName: 'new_task' }), pushArtifact: async () => partial, pushAll: async () => { throw batch; } };
  markGuardedDeletes(standIn, true);
  const seen = {};
  await standInLease(standIn, async (holder, install) => {
    const [returned, thrown] = [createPublicationBarrier(), createPublicationBarrier()];
    assert.equal(install(returned), holder, 'the writer keeps the holder it was handed');
    seen.returned = await firstCallback(holder.pushArtifact('view', A), returned);
    assert.equal(install(thrown), holder);
    seen.thrown = await firstCallback(holder.pushAll(), thrown);
  });
  assert.equal(seen.returned.value, partial, 'the SDK\'s own value');
  assert.deepEqual(seen.returned.first, { registry: [[A, 'PUSH_SAVED_NOT_RECORDED', TASK]], task: true, contact: false }, 'the final returned by value, noted before the caller sees it');
  assert.equal(seen.thrown.error, batch, 'the SDK\'s own error');
  assert.deepEqual(seen.thrown.first, { registry: [[B, 'PUSH_OUTCOME_UNKNOWN', TASK]], task: true, contact: false }, 'B alone of the thrown batch\'s rows, before the caller sees it');
});

test('the correction changes only the approved final-outcome cases: an untyped leased holder neither loads the veto nor gives it its pushes', async () => {
  const vetoPath = require.resolve('../../../../../../plugins/model-apps/engine/managed/final-outcome-veto.js');
  const calls = [];
  const failed = unknownOf(A);
  const standIn = { getArtifact: async () => { calls.push('getArtifact'); return { entityLogicalName: 'new_task' }; }, pushArtifact: async () => { calls.push('pushArtifact'); throw failed; } };
  const barrier = createPublicationBarrier();
  const kept = require.cache[vetoPath];
  delete require.cache[vetoPath];
  try {
    await standInLease(standIn, async (holder, install) => {
      assert.equal(typeof holder[LEASED], 'function', 'an attempt\'s provisioning holder, open to the wrapper');
      assert.equal(install(barrier), holder, 'the writer keeps the holder it was handed');
      assert.equal(require.cache[vetoPath], undefined, 'the writer does not load the veto for an SDK that is not typed');
      assert.equal(require(vetoPath).vetoFinalPushes(holder, barrier), holder);
      assert.equal(await holder.pushArtifact('view', A).catch((e) => e), failed, 'the SDK\'s own error');
      assert.deepEqual([calls, registry(barrier), barrier.blocks('new_task')], [['pushArtifact'], [], false], 'nothing read beside the push, nothing noted');
      const mine = {};
      assert.equal(holder[LEASED](() => {}, mine), mine, 'the holder\'s pushes were given to no wrapper');
    });
  } finally { if (kept) require.cache[vetoPath] = kept; }
});
