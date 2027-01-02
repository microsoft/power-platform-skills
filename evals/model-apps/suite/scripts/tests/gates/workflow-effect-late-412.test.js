'use strict'; // @test area=gates layer=unit kind=behaviour

// A 412 to a business rule's or process flow's conditional workflow write, on the ambient route (the command line's
// clients, host/workflow-effect-context.js): the gate notes it for the dispatch it answers. A 412 that comes back after the
// record stopped holding that dispatch — another handle marked it unconfirmed, a newer dispatch replaced it, or the
// effect was confirmed and committed away (and perhaps a new attempt began) — changes nothing and is kept as evidence;
// it must not reopen the effect as unsent, or a later run would send the change again although the first may have run,
// and the caller still receives its 412. A 412 for the record's current dispatch still says the write was not applied.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const LIVE = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');

const ENV = 'https://contoso.crm.dynamics.com';
const TOKEN = 'test-token-0123456789abcdef';
const RULE = '33333333-3333-4333-8333-333333333333';
const VERSION = 'W/"7"';
const URL_OF_ROW = `${ENV}/api/data/v9.2/workflows(${RULE})`;
const H = (c) => c.repeat(64);
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: H('4') };
const PRECONDITION = { statusCode: 412, headers: {}, body: '{"error":{"code":"0x80060882","message":"The version of the existing record doesn\'t match"}}' };
const answered = (p) => p.then((r) => `answered ${r.status}`, (e) => `failed ${e.code || e.message}`);

// One scenario's world over gate module `mod`: a persisted state effect of a business rule, waiting to be sent at VERSION.
// Dispatch tokens are counted, not random, so durable states compare as they are.
function world(mod, { storeOf = (s) => s } = {}) {
  let minted = 0;
  const kit = mod.createWorkflowEffectKit({
    sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
    newToken: () => `dispatch-${++minted}`,
    decodeText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)),
    pathnameOf: (url) => { try { return new URL(url, ENV).pathname; } catch { return null; } },
  });
  const folder = makeTempDir('wf-late412-');
  const open = () => openManagedBindings({ workspaceDir: folder, environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution' });
  const store = open();
  const key = 'account/hide';
  const attempt = store.prepareAttempt({ family: 'rule', key, baseGeneration: null, root: { kind: 'business-rule', key, id: RULE }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(attempt, { proofVersion: 1, proofSchema: 'rule-v1', rootId: RULE, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
  const effect = store.recordWorkflowEffect({ attemptToken: attempt, baseGeneration: null, family: 'rule', key, rowId: RULE, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: VERSION });
  const sent = [];
  const messages = [];
  const gates = [];
  const extra = {};
  const record = () => {
    const e = open().snapshot().envelope.workflowEffects.find((x) => x.token === effect.token);
    return e ? { state: e.state, dispatch: e.dispatchToken || null } : { state: null, dispatch: null };
  };
  const pendingRecord = () => open().snapshot().envelope.workflowEffects.find((x) => x.token === effect.token);
  // One run: a handle (`over`), its gate and client, the PATCH inside the effect's ambient context. Each gate has its
  // own ambient lookup (as runWithWorkflowEffect keeps one per async call), so two runs may be out at once.
  async function run(socket, { over = store, headers = { 'If-Match': VERSION }, of = effect } = {}) {
    let ambient = null;
    const gate = kit.createWorkflowEffectGate({ store: storeOf(over), ambient: () => ambient });
    gates.push(gate);
    const client = createAzHttpClient(ENV, {
      getToken: () => TOKEN, sleep: async () => {}, workflowEffectGate: gate,
      request: async (req) => { sent.push(`${req.method} ${new URL(req.url).pathname}`); return socket(req); },
    });
    ambient = mod.openWorkflowEffect(of);
    const patched = client.patch(URL_OF_ROW, { statecode: 1, statuscode: 2 }, { headers });
    try {
      return await answered(patched.catch((e) => { messages.push(e.message); throw e; }));
    } finally {
      ambient = null;
    }
  }
  const late = () => gates.map((g) => (typeof g.lateAnswers === 'function' ? g.lateAnswers().map((x) => [x.status, x.dispatchToken]) : null));
  // Another handle confirms the effect (a read proved its state, as recovery does) and commits the group: the commit
  // removes the effect and its attempt from the journal.
  const commitAway = (other) => {
    other.confirmEffect(effect.token, { observedState: 'Active' });
    other.noteSaved(attempt, { proof: null, acknowledgedRoot: true });
    other.commitGroup({
      token: attempt, baseGeneration: null, proof: PROOF, consumerState: { declaration: {}, slots: [] }, publication: null,
      records: [{ formatVersion: 1, appUniqueName: 'contoso_app', environmentFingerprint: environmentFingerprint(ENV), kind: 'business-rule', key, id: RULE, intentSha256: H('a'), origin: 'created' }],
    });
  };
  // A new attempt of the same rule at the committed generation, with its own state effect waiting to be sent.
  const beginAttempt = (other) => {
    const base = other.readGroup('rule', key).committed.generation;
    const next = other.prepareAttempt({ family: 'rule', key, baseGeneration: base, root: { kind: 'business-rule', key, id: RULE }, knownScopes: [], declarationSha256: H('f') });
    other.markSending(next, { proofVersion: 1, proofSchema: 'rule-v1', rootId: RULE, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
    return other.recordWorkflowEffect({ attemptToken: next, baseGeneration: base, family: 'rule', key, rowId: RULE, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: VERSION });
  };
  const recordOf = (token) => {
    const e = open().snapshot().envelope.workflowEffects.find((x) => x.token === token);
    return e ? { state: e.state, dispatch: e.dispatchToken || null } : { state: null, dispatch: null };
  };
  const journal = () => JSON.stringify(open().snapshot().envelope);
  return { effect, open, record, recordOf, pendingRecord, run, sent, messages, late, extra, commitAway, beginAttempt, journal };
}

// A store over a remote records port: its writes answer promises, and a refusal arrives as a rejection.
const remote = (s) => ({
  ...s,
  markEffectDispatching: (...a) => Promise.resolve().then(() => s.markEffectDispatching(...a)),
  noteEffectOutcome: (...a) => Promise.resolve().then(() => s.noteEffectOutcome(...a)),
});
const answer = (res) => () => res;

// Each scenario: what its runs answered (and the messages of their failures), what left, in order, and what the binding
// store holds at the end.
const SCENARIOS = {
  'a 412 in time, then a whole-attempt retry': async (w) => {
    const first = await w.run(answer(PRECONDITION));
    const again = w.open();
    return [first, await w.run(answer({ statusCode: 204, headers: {}, body: '' }), { over: again, of: w.pendingRecord() })];
  },
  'a 412 in time over a remote store': async (w) => [await w.run(answer(PRECONDITION))],
  'a 412 after the dispatch was marked unconfirmed, then a fresh run': async (w) => {
    const first = await w.run(() => { w.open().noteEffectOutcome(w.effect.token, 'unconfirmed'); return PRECONDITION; });
    return [first, await w.run(answer({ statusCode: 204, headers: {}, body: '' }), { over: w.open(), of: w.pendingRecord() })];
  },
  'a 412 after the dispatch was marked unconfirmed, over a remote store': async (w) => [
    await w.run(() => { w.open().noteEffectOutcome(w.effect.token, 'unconfirmed'); return PRECONDITION; }),
  ],
  'a 412 after a newer dispatch': async (w) => [await w.run(() => {
    // While the PATCH is out, another writer's timely 412 returned the effect to unsent and a newer run dispatched it.
    const other = w.open();
    other.noteEffectOutcome(w.effect.token, 'definite-no-start');
    other.markEffectDispatching(w.effect.token, 'dispatch-newer');
    return PRECONDITION;
  })],
  'a 412 after the effect was confirmed and committed': async (w) => {
    const first = await w.run(() => {
      w.commitAway(w.open());
      w.extra.journal = w.journal();
      return PRECONDITION;
    });
    w.extra.journalUnchanged = w.journal() === w.extra.journal;
    return [first];
  },
  'a 412 after the effect was committed and a new attempt dispatched': async (w) => {
    let releaseB;
    const heldB = new Promise((resolve) => { releaseB = resolve; });
    let bOut;
    const bIsOut = new Promise((resolve) => { bOut = resolve; });
    let b = null;
    let bRun = null;
    const first = await w.run(async () => {
      const other = w.open();
      w.commitAway(other);
      b = w.beginAttempt(other);
      // B runs through its own gate and client and is out, its answer held, when A's 412 arrives.
      bRun = w.run(() => { bOut(); return heldB; }, { over: w.open(), of: b });
      await bIsOut;
      return PRECONDITION;
    });
    w.extra.bWhileOut = w.recordOf(b.token);
    releaseB(PRECONDITION);
    const second = await bRun;
    w.extra.bAfter = w.recordOf(b.token);
    return [first, second];
  },
};
const REMOTE = new Set(['a 412 in time over a remote store', 'a 412 after the dispatch was marked unconfirmed, over a remote store']);
async function play(mod, name) {
  const w = world(mod, { storeOf: REMOTE.has(name) ? remote : (s) => s });
  const answers = await SCENARIOS[name](w);
  return { answers, messages: w.messages.slice(), sent: w.sent.slice(), after: w.record(), late: w.late(), ...w.extra };
}

const PATCH = `PATCH /api/data/v9.2/workflows(${RULE})`;

test('a 412 after the dispatch was marked unconfirmed is kept as evidence and changes nothing: the effect stays unconfirmed and a fresh run sends nothing', async () => {
  const live = await play(LIVE, 'a 412 after the dispatch was marked unconfirmed, then a fresh run');
  assert.deepEqual(live.answers, ['answered 412', 'failed managed-workflow-effect-mismatch'], 'the caller gets the 412; the fresh run is refused before anything leaves');
  assert.deepEqual(live.sent, [PATCH], 'one physical send');
  assert.deepEqual(live.after, { state: 'unconfirmed', dispatch: 'dispatch-1' });
  assert.deepEqual(live.late, [[[412, 'dispatch-1']], []], 'the late answer is kept by the gate that sent it, for the dispatch it answered');
});

test('a 412 after a newer dispatch leaves the newer dispatch in place; over a remote store a late 412 is refused the same way', async () => {
  const newer = await play(LIVE, 'a 412 after a newer dispatch');
  assert.deepEqual([newer.answers, newer.sent, newer.after, newer.late], [['answered 412'], [PATCH], { state: 'dispatching', dispatch: 'dispatch-newer' }, [[[412, 'dispatch-1']]]]);

  const far = await play(LIVE, 'a 412 after the dispatch was marked unconfirmed, over a remote store');
  assert.deepEqual([far.answers, far.sent, far.after, far.late], [['answered 412'], [PATCH], { state: 'unconfirmed', dispatch: 'dispatch-1' }, [[[412, 'dispatch-1']]]]);
});

test('a 412 for the record\'s current dispatch still returns the effect to unsent, and a whole-attempt retry sends it again, as before', async () => {
  const live = await play(LIVE, 'a 412 in time, then a whole-attempt retry');
  assert.deepEqual(live, {
    answers: ['answered 412', 'answered 204'], messages: [], sent: [PATCH, PATCH], after: { state: 'dispatching', dispatch: 'dispatch-2' }, late: [[], []],
  });
  const far = await play(LIVE, 'a 412 in time over a remote store');
  assert.deepEqual([far.answers, far.after, far.late], [['answered 412'], { state: 'definitely-unsent', dispatch: null }, [[]]]);
});

test('a 412 after the effect was confirmed and committed away is late: the journal is unchanged, the caller gets its 412, the dispatch is kept as evidence', async () => {
  const live = await play(LIVE, 'a 412 after the effect was confirmed and committed');
  assert.deepEqual([live.answers, live.messages, live.sent, live.after], [['answered 412'], [], [PATCH], { state: null, dispatch: null }]);
  assert.equal(live.journalUnchanged, true, 'nothing was written after the commit');
  assert.deepEqual(live.late, [[[412, 'dispatch-1']]]);
});

test('a 412 for a committed effect that arrives while a new attempt is out leaves the new attempt dispatching, and its own answer is noted as usual', async () => {
  const live = await play(LIVE, 'a 412 after the effect was committed and a new attempt dispatched');
  assert.deepEqual([live.answers, live.sent], [['answered 412', 'answered 412'], [PATCH, PATCH]]);
  assert.deepEqual(live.bWhileOut, { state: 'dispatching', dispatch: 'dispatch-2' }, 'the old 412 did not touch the new attempt\'s dispatch');
  assert.deepEqual(live.bAfter, { state: 'definitely-unsent', dispatch: null }, 'the new attempt\'s own timely 412 returned it to unsent');
  assert.deepEqual(live.late, [[[412, 'dispatch-1']], []], 'the old answer is kept by its gate; the new one is not late');
});
