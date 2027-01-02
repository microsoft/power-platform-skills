'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard's apply on the engine route (engine/build/managed-lifecycle.js), through the physical port: on its
// fixed dashboard selection, a create of a new root is handed `{prepareDashboardReceipt}`. Called once with exactly its reserved
// root and its draft's and body's hashes, it notes the draft and answers `runReceipt(work)`, which takes — once, while the apply
// and its window are live — the receipt the build's dispatch paired with that window (engine/gates/build-dispatch.js). Every note
// of the receipt carries the claiming invocation's key, so the attempt's owner continuity survives it: the membership the
// owner grants in `saved` still leaves. Nothing a caller names — a store, a token, an epoch — reaches the receipt.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { grantLease, sent, settled, ENV, APP, SOL, H, BASES } = require('../helpers/epoch-grant-lease.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const G = require('../helpers/gate-pairs.js');

const KEY = 'main';
const ROOT = D.ROOT;
const BODY = G.sha256Of(D.FORM);
const DRAFT = H('d');
const DASHBOARD = Object.freeze({ type: 'dashboard', id: ROOT });
const REFUSED = TERMINAL_CODES.REFUSED;
const MEMBER = { componentId: ROOT, componentType: 60, solutionUniqueName: SOL };
const codeOf = (fn) => { try { fn(); return 'no refusal'; } catch (e) { return e.code || `${e.name}: ${e.message}`; } };

// The runner of the lease's dashboard scope (its first workspace, the provision base), naming its declared create target.
function dashboardRunner(ctx, target = ROOT) {
  const scope = ctx.lc.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision', target });
  scope.register(Object.freeze({}), BASES.provision);
  return scope.runFeature;
}
// A declared dashboard's feature for root ROOT (a new root unless `edit`): `body({ arg, facet, n })` is its apply; its membership
// sends the root's AddSolutionComponent through the owner's child, so a broken continuity shows as a membership refused.
function dashboardOf(ctx, { edit = false, body, member = true }) {
  const r = { membership: null };
  const feature = ctx.feature({
    family: 'dashboard', key: KEY, knownScopes: [DASHBOARD], knownIds: [ROOT],
    plan: async () => ({
      root: { kind: 'dashboard', key: KEY, id: ROOT },
      expected: { proofVersion: 1, proofSchema: 'dashboard-v1', rootId: ROOT, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: edit ? { rowVersion: '1', savedSha256: H('1') } : null, children: [] },
      declarationSha256: H('e'), publication: { scope: DASHBOARD, state: 'owed' },
    }),
    apply: async (...args) => body({ arg: args[0], facet: args[1], n: args.length }),
    prove: async () => ({
      savedProof: { savedSha256: H('1') }, acknowledgedRoot: true,
      proof: { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null }, consumerState: { declaration: {}, children: {}, proofSchema: 'dashboard-v1' },
      records: [{ formatVersion: 1, appUniqueName: APP, environmentFingerprint: environmentFingerprint(ENV), kind: 'dashboard', key: KEY, id: ROOT, intentSha256: H('a'), origin: 'created' }],
      publication: { scope: DASHBOARD, state: 'owed', desiredSha256: H('d'), dispatchToken: null },
    }),
    ensureMembership: async (arg, m) => { if (member) r.membership = m ? await settled(m.addSolutionComponent(MEMBER)) : 'no child'; },
  });
  return { feature, r };
}
const receiptOf = (ctx) => { const a = ctx.real.snapshot().envelope.attempts.find((x) => x.key === KEY); return a ? a.dashboardCreate || null : null; };
const attemptOf = (ctx) => ctx.real.snapshot().envelope.attempts.find((x) => x.key === KEY);
// The dashboard workspace's fork over a gate child, as the lease's `forkOf` hands it: its push sends `form` over that child's
// Dataverse client. Declared work is handed its receipt facet `{pushArtifact}`, never the child (engine/build/dashboard-facet.js).
const forkWith = (form, pushes = []) => (child, ws, url) => (ws === BASES.provision ? Object.freeze({ pushArtifact: (kind, id) => { pushes.push(`${kind} ${id}`); return child.dataverse.post(url('systemforms'), form); } }) : null);
const FACET = Object.freeze({ receipts: true, fork: forkWith(D.FORM) });
const push = (f) => f.pushArtifact('dashboard', ROOT);
const spec = (over = {}) => ({ rootId: `{${ROOT.toUpperCase()}}`, draftSha256: DRAFT, bodySha256: BODY, ...over });
// A write placed just before a keyed note, each breaking the claim's continuity: a raw write of the build's own handle, a write
// carrying another key (another invocation's), and another process's write of the same file.
const interposers = {
  'a raw write of the same handle': (ctx, a) => ctx.real.noteAttemptDispatch(a.token, a.sendWindow.epoch),
  'another key\'s write': (ctx, a) => ctx.real.noteAttemptDispatch(a.token, a.sendWindow.epoch, Object.freeze({})),
  'another process\'s write': (ctx, a) => openManagedContext({ workspaceDir: ctx.dir, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL }).store.noteAttemptDispatch(a.token, a.sendWindow.epoch),
};
// The loopback server's answer, running `hook.at` (once) when the create's POST arrives: the store is written between the
// receipt's dispatch note and its answer note.
const answerWith = (hook) => (req) => { if (hook.at && req.method === 'POST' && req.url.endsWith('/systemforms')) { const at = hook.at; hook.at = null; at(); } return 204; };

test('a new dashboard\'s apply prepares its receipt once and runs it once: the draft, dispatch and answer are noted with the claim\'s key, and the owner\'s membership still leaves', async () => {
  await grantLease(async (ctx) => {
    const r = {};
    const { feature, r: m } = dashboardOf(ctx, { body: async ({ facet, n }) => {
      r.handed = { n, keys: Reflect.ownKeys(facet), frozen: Object.isFrozen(facet) && Object.isFrozen(facet.prepareDashboardReceipt) };
      const runReceipt = facet.prepareDashboardReceipt(spec());
      r.again = codeOf(() => facet.prepareDashboardReceipt(spec()));
      r.status = await settled(runReceipt(push));
      r.twice = await settled(runReceipt(push));
      return { sent: true };
    } });
    await settled(dashboardRunner(ctx)(feature));
    const d = receiptOf(ctx);
    assert.deepEqual(r, { handed: { n: 2, keys: ['prepareDashboardReceipt'], frozen: true }, again: REFUSED, status: 204, twice: REFUSED });
    assert.deepEqual({ ...d, dispatchToken: typeof d.dispatchToken }, { formatVersion: 1, rootId: ROOT, sendEpoch: d.sendEpoch, draftSha256: DRAFT, bodySha256: BODY, dispatchToken: 'string', acknowledged: true });
    assert.equal(m.membership, 204, 'the claim\'s continuity survived every receipt note');
    assert.deepEqual(sent(ctx.seen), ['POST systemforms', 'POST AddSolutionComponent']);
  }, { ...FACET });
});

test('a receipt is prepared only with exactly its own reserved root and lowercase hashes, given as values; a refusal notes nothing and sends nothing', async () => {
  const getter = Object.defineProperty(spec({}), 'rootId', { enumerable: true, get: () => ROOT });
  const { bodySha256, ...missing } = spec();
  const cases = {
    'another root': [spec({ rootId: '66666666-6666-4666-8666-666666666666' })],
    'an uppercase hash': [spec({ bodySha256: BODY.toUpperCase() })],
    'a short hash': [spec({ draftSha256: 'a'.repeat(63) })],
    'an extra key': [spec({ store: {} })],
    'a missing key': [missing],
    'a getter': [getter],
    'two arguments': [spec(), {}],
    'no argument': [],
    'a root that is not a string': [spec({ rootId: { toString: () => ROOT } })],
  };
  const r = {};
  for (const [name, args] of Object.entries(cases)) {
    await grantLease(async (ctx) => {
      let code;
      const { feature } = dashboardOf(ctx, { member: false, body: async ({ facet }) => { code = codeOf(() => facet.prepareDashboardReceipt(...args)); return { sent: true }; } });
      await settled(dashboardRunner(ctx)(feature));
      r[name] = { code, receipt: receiptOf(ctx), sent: ctx.seen.length };
    }, { ...FACET });
  }
  const none = { code: REFUSED, receipt: null, sent: 0 };
  assert.deepEqual(r, Object.fromEntries(Object.keys(cases).map((k) => [k, none])));
  assert.equal(bodySha256, BODY);
});

test('a receipt kept past its apply is refused: neither prepared nor run, its notes refused, nothing sent; an edit is handed its one argument', async () => {
  const r = {};
  await grantLease(async (ctx) => {
    let kept;
    const { feature } = dashboardOf(ctx, { member: false, body: async ({ facet }) => { kept = facet; return { sent: true }; } });
    await settled(dashboardRunner(ctx)(feature));
    r.prepare = codeOf(() => kept.prepareDashboardReceipt(spec()));
    r.receipt = receiptOf(ctx);
  }, { ...FACET });
  await grantLease(async (ctx) => {
    let run;
    const { feature } = dashboardOf(ctx, { member: false, body: async ({ facet }) => { run = facet.prepareDashboardReceipt(spec()); return { sent: true }; } });
    await settled(dashboardRunner(ctx)(feature));
    r.run = await settled(run(push));
    r.ran = { dispatched: receiptOf(ctx).dispatchToken, sent: ctx.seen.length };
  }, { ...FACET });
  await grantLease(async (ctx) => {
    const { feature } = dashboardOf(ctx, { member: false, edit: true, body: async ({ n }) => { r.edit = n; return { sent: true }; } });
    await settled(dashboardRunner(ctx)(feature));
  }, { ...FACET });
  assert.deepEqual(r, { prepare: REFUSED, receipt: null, run: REFUSED, ran: { dispatched: null, sent: 0 }, edit: 1 });
});

test('a write that breaks the claim\'s continuity just before a receipt note: the note is refused as lost ownership, before anything is written, and nothing more leaves', async () => {
  const r = {};
  for (const [name, interpose] of Object.entries(interposers)) {
    for (const at of ['draft', 'dispatch', 'answer']) {
      const hook = { at: null };
      await grantLease(async (ctx) => {
        const o = {};
        const before = (fn) => { interpose(ctx, attemptOf(ctx)); o.revision = ctx.real.snapshot().envelope.revision; return fn(); };
        const { feature } = dashboardOf(ctx, { member: false, body: async ({ facet }) => {
          if (at === 'draft') { o.code = before(() => codeOf(() => facet.prepareDashboardReceipt(spec()))); o.written = ctx.real.snapshot().envelope.revision !== o.revision; return { sent: true }; }
          const runReceipt = facet.prepareDashboardReceipt(spec());
          if (at === 'answer') hook.at = () => before(() => null);
          o.code = await (at === 'dispatch' ? before(() => settled(runReceipt(push))) : settled(runReceipt(push)));
          o.written = ctx.real.snapshot().envelope.revision !== o.revision;
          return { sent: true };
        } });
        await settled(dashboardRunner(ctx)(feature));
        const d = receiptOf(ctx);
        r[`${at}, after ${name}`] = { code: o.code, written: o.written, receipt: d && { dispatched: typeof d.dispatchToken, acknowledged: d.acknowledged }, sent: sent(ctx.seen) };
      }, { ...FACET, answer: answerWith(hook), ends: at === 'draft' ? 'ok' : 'failed' });
    }
  }
  const lost = { code: 'managed-settlement-pending', written: false };
  const expected = {
    draft: { ...lost, receipt: null, sent: [] },
    dispatch: { ...lost, receipt: { dispatched: 'object', acknowledged: false }, sent: [] },
    answer: { ...lost, receipt: { dispatched: 'string', acknowledged: false }, sent: ['POST systemforms'] },
  };
  assert.deepEqual(r, Object.fromEntries(Object.keys(interposers).flatMap((name) => Object.entries(expected).map(([at, v]) => [`${at}, after ${name}`, v]))));
});

test('a receipt\'s hold stays three-argument and its notes are fixed to the attempt\'s own token, epoch and body: the work cannot widen what it notes', async () => {
  const holds = [];
  let real = null;
  await grantLease(async (ctx) => {
    const r = {};
    const { feature } = dashboardOf(ctx, { member: false, body: async ({ facet }) => {
      const runReceipt = facet.prepareDashboardReceipt(spec());
      // Another body through the receipt is not its create: the gate notes nothing for it (dispatch-facets.js ownsReceipt).
      r.status = await settled(runReceipt(push));
      return { sent: true };
    } });
    await settled(dashboardRunner(ctx)(feature));
    assert.deepEqual({ ...r, dispatched: receiptOf(ctx).dispatchToken, acknowledged: receiptOf(ctx).acknowledged }, { status: 204, dispatched: null, acknowledged: false });
  }, { ...FACET, fork: forkWith({ ...D.FORM, name: 'Another' }) });
  // The store's own hold is wrapped by the override below: every hold the receipt takes reaches it with exactly three arguments.
  await grantLease(async (ctx) => {
    real = ctx.real;
    const { feature } = dashboardOf(ctx, { member: false, body: async ({ facet }) => {
      await settled(facet.prepareDashboardReceipt(spec())(push));
      return { sent: true };
    } });
    await settled(dashboardRunner(ctx)(feature));
    assert.equal(receiptOf(ctx).acknowledged, true);
  }, { ...FACET, override: { holdEpoch: (...args) => { holds.push(args.length); return real.holdEpoch(...args); } } });
  assert.ok(holds.length > 0 && holds.every((n) => n === 3), `holds: ${holds}`);
});

test('a receipt run whose work reaches its mark only after its apply settled is refused at the mark: nothing noted, nothing sent', async () => {
  const r = {};
  await grantLease(async (ctx) => {
    let [release, pending] = [null, null];
    const reached = new Promise((resolve) => { release = resolve; });
    const { feature } = dashboardOf(ctx, { member: false, body: async ({ facet }) => {
      pending = facet.prepareDashboardReceipt(spec())(async (f) => { await reached; return push(f); });
      return { sent: true };
    } });
    const prove = feature.prove;
    await settled(dashboardRunner(ctx)({ ...feature, prove: async (...a) => { release(); r.status = await settled(pending); return prove(...a); } }));
    r.receipt = { dispatched: receiptOf(ctx).dispatchToken, acknowledged: receiptOf(ctx).acknowledged };
    r.sent = sent(ctx.seen);
  }, { ...FACET, ends: 'failed' });
  assert.deepEqual(r, { status: REFUSED, receipt: { dispatched: null, acknowledged: false }, sent: [] });
});

test('a write between the receipt and the membership breaks the claim: the membership is refused, unsent', async () => {
  await grantLease(async (ctx) => {
    const { feature, r } = dashboardOf(ctx, { body: async ({ facet }) => {
      await facet.prepareDashboardReceipt(spec())(push);
      const a = attemptOf(ctx);
      ctx.real.noteAttemptDispatch(a.token, a.sendWindow.epoch);
      return { sent: true };
    } });
    await settled(dashboardRunner(ctx)(feature));
    assert.deepEqual({ membership: r.membership, acknowledged: receiptOf(ctx).acknowledged, sent: sent(ctx.seen) }, { membership: 'gate-scope-refused', acknowledged: true, sent: ['POST systemforms'] });
  }, { ...FACET });
});

test('a create retried inside its receipt (a deadlock victim, then 204) keeps one dispatch token, holds with three arguments, runs its work once, and is acknowledged', async () => {
  // A deadlock victim (final SQL number 1205) was rolled back, so the client re-sends the create; after a 503, which may
  // sit in front of a create that ran, it would not.
  const deadlock = { status: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }) };
  let real = null;
  const [tokens, holds, works] = [[], [], []];
  let posts = 0;
  await grantLease(async (ctx) => {
    real = ctx.real;
    const { feature, r } = dashboardOf(ctx, { member: false, body: async ({ facet }) => {
      r.status = await settled(facet.prepareDashboardReceipt(spec())((f) => { works.push(f); return push(f); }));
      return { sent: true };
    } });
    await settled(dashboardRunner(ctx)(feature));
    assert.deepEqual({ status: r.status, works: works.length, tokens: new Set(tokens).size, marks: tokens.length, acknowledged: receiptOf(ctx).acknowledged, sent: sent(ctx.seen) },
      { status: 204, works: 1, tokens: 1, marks: 2, acknowledged: true, sent: ['POST systemforms', 'POST systemforms'] });
  }, { ...FACET, answer: (req) => (req.url.endsWith('/systemforms') && (posts += 1) === 1 ? deadlock : 204), override: {
    noteDashboardCreateDispatch: (...a) => { const out = real.noteDashboardCreateDispatch(...a); tokens.push(out.dispatchToken); return out; },
    holdEpoch: (...a) => { holds.push(a.length); return real.holdEpoch(...a); },
  } });
  assert.ok(holds.length > 0 && holds.every((n) => n === 3), `holds: ${holds}`);
});

test('a receipt whose answer note fails, or whose mark is refused, rejects with that failure: no acknowledgement and no membership', async () => {
  const r = {};
  for (const at of ['answer', 'dispatch']) {
    await grantLease(async (ctx) => {
      const { feature, r: m } = dashboardOf(ctx, { body: async ({ facet }) => facet.prepareDashboardReceipt(spec())(push).then(() => ({ sent: true })) });
      const status = await settled(dashboardRunner(ctx)(feature));
      r[at] = { status, membership: m.membership, acknowledged: receiptOf(ctx).acknowledged, sent: sent(ctx.seen) };
    }, { ...FACET, ends: 'failed', override: { [`noteDashboardCreate${at === 'answer' ? 'Answer' : 'Dispatch'}`]: () => { throw Object.assign(new Error('the note failed'), { code: 'note-failed' }); } } });
  }
  assert.deepEqual(r, {
    answer: { status: 'note-failed', membership: null, acknowledged: false, sent: ['POST systemforms'] },
    dispatch: { status: 'note-failed', membership: null, acknowledged: false, sent: [] },
  });
});

test('runReceipt hands its work exactly what the selected receipt hands — the frozen receipt facet, as its only argument — through that receipt and its own descriptor, by identity', async () => {
  const [calls, given] = [[], []];
  await grantLease(async (ctx) => {
    const { feature, r } = dashboardOf(ctx, { member: false, body: async ({ facet }) => {
      r.status = await settled(facet.prepareDashboardReceipt(spec())(function work(...a) { given.push(a); return push(a[0]); }));
      return { sent: true };
    } });
    await settled(dashboardRunner(ctx)(feature));
    // The dispatch takes a prepared receipt only by its descriptor's identity: a copy is no key, so it is never acknowledged.
    assert.deepEqual({ status: r.status, acknowledged: receiptOf(ctx).acknowledged, sent: sent(ctx.seen) }, { status: 204, acknowledged: true, sent: ['POST systemforms'] });
  }, { ...FACET, selected: (receipt) => (...a) => { calls.push(a); return receipt(...a); } });
  assert.deepEqual({ calls: calls.map((a) => a.length), n: given.map((a) => a.length) }, { calls: [2], n: [1] });
  const [[descriptor], [[facet]]] = [calls[0], given];
  assert.ok(Object.isFrozen(facet) && Object.isFrozen(descriptor));
  assert.deepEqual(Reflect.ownKeys(facet), ['pushArtifact'], 'the receipt facet alone: no child, no SDK, no dry');
  assert.deepEqual(Object.getOwnPropertyDescriptor(descriptor, 'rootId'), { value: ROOT, writable: false, enumerable: true, configurable: false }, 'the descriptor claims its reserved root');
});

test('the keyed receipt through the declared facet: one POST of the pinned body between its keyed notes, the membership leaves; under the family\'s pin, an altered body sends nothing', async () => {
  const run = async (form) => {
    const out = { pushes: [] };
    await grantLease(async (ctx) => {
      const { feature, r } = dashboardOf(ctx, { member: form === D.FORM, body: async ({ facet }) => {
        const pin = ctx.barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id: ROOT, matches: (b) => G.sha256Of(b) === BODY });
        try { out.status = await settled(facet.prepareDashboardReceipt(spec())(push)); } finally { pin.release(); }
        out.refused = pin.refused;
        return { sent: true };
      } });
      await settled(dashboardRunner(ctx)(feature));
      const d = receiptOf(ctx);
      Object.assign(out, { membership: r.membership, receipt: { dispatched: typeof d.dispatchToken, acknowledged: d.acknowledged }, sent: sent(ctx.seen), bodies: ctx.seen.filter((x) => x.path.endsWith('/systemforms')).map((x) => G.sha256Of(JSON.parse(x.body))) });
    }, { ...FACET, fork: forkWith(form, out.pushes) });
    return out;
  };
  const matching = await run(D.FORM);
  assert.deepEqual(matching, { pushes: [`dashboard ${ROOT}`], status: 204, refused: false, membership: 204, receipt: { dispatched: 'string', acknowledged: true }, sent: ['POST systemforms', 'POST AddSolutionComponent'], bodies: [BODY] });
  const altered = await run({ ...D.FORM, name: 'Another' });
  assert.deepEqual({ ...altered, status: undefined }, { pushes: [`dashboard ${ROOT}`], status: undefined, refused: true, membership: null, receipt: { dispatched: 'object', acknowledged: false }, sent: [], bodies: [] });
  assert.notEqual(altered.status, 204);
});

test('a keyed receipt for a root that is not its scope\'s declared target is refused before its work: nothing dispatched, nothing sent', async () => {
  const r = { works: 0 };
  await grantLease(async (ctx) => {
    const { feature } = dashboardOf(ctx, { member: false, body: async ({ facet }) => {
      r.status = await settled(facet.prepareDashboardReceipt(spec())((f) => { r.works += 1; return push(f); }));
      return { sent: true };
    } });
    await settled(dashboardRunner(ctx, '66666666-6666-4666-8666-666666666666')(feature));
    r.receipt = { dispatched: receiptOf(ctx).dispatchToken, acknowledged: receiptOf(ctx).acknowledged };
    r.sent = sent(ctx.seen);
  }, { ...FACET });
  assert.deepEqual(r, { works: 0, status: REFUSED, receipt: { dispatched: null, acknowledged: false }, sent: [] });
});

// The permit's facet fetches the dashboard through the forked child's SESSION family (support/sdk-families.js), where the SDK places the
// read, and publishes by name (a publish is no read); a receipt's push stays by name. A fork whose families claim the route but hold no
// fetch is not composed, even with a fetch by name; a fork with no families is its own session family, as every holder is.
test('a declared dashboard\'s permit fetches through the fork\'s session family and publishes by name; a claimed fork with no family fetch is not composed', async () => {
  const { createDeclaredDashboard } = require('../../../../../../plugins/model-apps/engine/build/dashboard-facet.js');
  const { FAMILIES } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');
  const ROW = '66666666-6666-4666-8666-666666666666';
  const calls = [];
  const flat = () => ({
    fetchArtifact(type, row) { calls.push(['fetch by name', type, row, this]); return Promise.resolve('fetched by name'); },
    publishArtifact(type, row) { calls.push(['publish by name', type, row, this]); return Promise.resolve('published'); },
  });
  const session = { fetchArtifact(type, row) { calls.push(['fetch through the session family', type, row, this]); return Promise.resolve('fetched'); } };
  const permitOver = (ws) => {
    const declared = createDeclaredDashboard({
      forkOf: () => ws, closed: () => null, live: () => true, active: () => true, ingress: () => null,
      refused: (why) => Object.assign(new Error(`refused: ${why}`), { code: 'REFUSED' }),
      notComposed: (why) => Object.assign(new Error(`not composed: ${why}`), { code: 'NOT_COMPOSED' }),
    });
    const work = async (facet) => [await facet.fetchArtifact('dashboard', ROW), await facet.publishArtifact('dashboard', ROW)];
    return declared({ scope: {}, workspace: 'ws' }, 'permit', { scope: { type: 'dashboard', id: ROW } }, work, (args, adapter) => adapter({}));
  };
  const claimed = Object.defineProperty(flat(), FAMILIES, { value: Object.freeze({ session: Object.freeze(session) }) });
  assert.deepEqual(await permitOver(claimed), ['fetched', 'published']);
  assert.deepEqual(calls, [['fetch through the session family', 'dashboard', ROW, session], ['publish by name', 'dashboard', ROW, claimed]], 'the family\'s fetch once, none by name');
  calls.length = 0;
  const lacking = Object.defineProperty(flat(), FAMILIES, { value: Object.freeze({ session: Object.freeze({}) }) });
  await assert.rejects(permitOver(lacking), { code: 'NOT_COMPOSED', message: 'not composed: the selected workspace has no fetchArtifact or publishArtifact over this scope' });
  assert.deepEqual(calls, [], 'nothing fetched or published');
  const unclaimed = flat();
  assert.deepEqual(await permitOver(unclaimed), ['fetched by name', 'published']);
  assert.deepEqual(calls.map(([what, , , self]) => [what, self === unclaimed]), [['fetch by name', true], ['publish by name', true]], 'a fork with no families is its own session family');
});
