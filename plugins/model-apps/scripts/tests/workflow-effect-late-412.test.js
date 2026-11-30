'use strict'; // @test area=gates layer=unit kind=behaviour

// A 412 to a business rule's or process flow's conditional workflow write, on the ambient route (the command line's
// clients, lib/workflow-effect-context.js): the gate notes it for the dispatch it answers. A 412 that comes back after the
// record stopped holding that dispatch — another handle marked it unconfirmed, a newer dispatch replaced it, or the
// effect was confirmed and committed away (and perhaps a new attempt began) — changes nothing and is kept as evidence;
// it must not reopen the effect as unsent, or a later run would send the change again although the first may have run,
// and the caller still receives its 412. A 412 for the record's current dispatch still says the write was not applied.
//
// The differential runs the live gate and the gate as it was before over the same binding store, client and fake
// socket, and requires the same ordered sends, answers, failures and durable state in every scenario but a 412 for a
// dispatch the record no longer holds.
//
// The gate before: fixtures/workflow-effect-gate.base.js is a FROZEN ORACLE — do not edit. It is, byte for byte (line
// ends aside), engine/context/workflow-effect-gate.js as it was before a 412 on the ambient route was noted for the
// dispatch it answers; its SHA-256 is pinned below, so any edit to it fails. Its relative require is resolved by the
// loader here, as if it sat beside the live module. Kept as a file (not read from Git at test time) because CI clones
// are shallow. Remove it once the ambient workflow effect context is retired.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { openManagedBindings } = require('../lib/managed-bindings.js');
const { environmentFingerprint } = require('../lib/page-ownership-records.js');
const { createAzHttpClient } = require('../lib/sdk-http-client.js');
const LIVE = require('../../engine/context/workflow-effect-gate.js');

const BASE_FILE = path.join(__dirname, 'fixtures', 'workflow-effect-gate.base.js');
const BASE_SHA256 = 'cfd9b124180ca0e6cba756e8de74b8628136a50ef22a77a0f2fde83478fa3857';
const baseText = () => fs.readFileSync(BASE_FILE, 'utf8').replace(/\r\n/g, '\n');
// Compiled under a name beside the live module, so `require('../contract/canonical.js')` resolves to the live contract.
function loadBase() {
  const filename = path.join(path.dirname(require.resolve('../../engine/context/workflow-effect-gate.js')), 'workflow-effect-gate.base.js');
  const m = new Module(filename, module);
  m.filename = filename;
  m.paths = Module._nodeModulePaths(path.dirname(filename));
  m._compile(baseText(), filename);
  return m.exports;
}
const BASE = loadBase();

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
// Dispatch tokens are counted, not random, so the two modules' durable states compare as they are.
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
  'success': async (w) => [await w.run(answer({ statusCode: 204, headers: {}, body: '' }))],
  'refused before any send (another row version)': async (w) => [await w.run(answer({ statusCode: 204, headers: {}, body: '' }), { headers: { 'If-Match': 'W/"6"' } })],
  'refused before any send (no If-Match)': async (w) => [await w.run(answer(PRECONDITION), { headers: {} })],
  'the dispatching mark fails': async (w) => [await w.run(answer({ statusCode: 204, headers: {}, body: '' }), {
    over: { ...w.open(), markEffectDispatching: () => { throw Object.assign(new Error('the records port is down'), { code: 'records-port-down' }); } },
  })],
  'a 503': async (w) => [await w.run(answer({ statusCode: 503, headers: {}, body: '' }))],
  'a 429': async (w) => [await w.run(answer({ statusCode: 429, headers: { 'retry-after': '1' }, body: '' }))],
  'a 500': async (w) => [await w.run(answer({ statusCode: 500, headers: {}, body: '' }))],
  'a lost answer': async (w) => [await w.run(() => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); })],
  'a 401': async (w) => [await w.run(answer({ statusCode: 401, headers: {}, body: '' }))],
  'a 412 in time, then a whole-attempt retry': async (w) => {
    const first = await w.run(answer(PRECONDITION));
    const again = w.open();
    return [first, await w.run(answer({ statusCode: 204, headers: {}, body: '' }), { over: again, of: w.pendingRecord() })];
  },
  'a 412 in time over a remote store': async (w) => [await w.run(answer(PRECONDITION))],
  // A note the store fails for another reason than lateness is a failure, as it always was: never kept as late.
  'the 412 note fails': async (w) => [await w.run(answer(PRECONDITION), {
    over: { ...w.open(), noteEffectOutcome: () => { throw Object.assign(new Error('the records port is down'), { code: 'records-port-down' }); } },
  })],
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
const DIFFERENT = new Set([
  'a 412 after the dispatch was marked unconfirmed, then a fresh run',
  'a 412 after the dispatch was marked unconfirmed, over a remote store',
  'a 412 after a newer dispatch',
  'a 412 after the effect was confirmed and committed',
  'a 412 after the effect was committed and a new attempt dispatched',
]);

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

  const before = await play(BASE, 'a 412 after the dispatch was marked unconfirmed, then a fresh run');
  assert.deepEqual(before.answers, ['answered 412', 'answered 204'], 'before: the effect was reopened, and sent again');
  assert.deepEqual(before.sent, [PATCH, PATCH]);
  assert.deepEqual(before.after, { state: 'dispatching', dispatch: 'dispatch-2' }, 'before: the second run dispatched it again');
});

test('a 412 after a newer dispatch leaves the newer dispatch in place; over a remote store a late 412 is refused the same way', async () => {
  const newer = await play(LIVE, 'a 412 after a newer dispatch');
  assert.deepEqual([newer.answers, newer.sent, newer.after, newer.late], [['answered 412'], [PATCH], { state: 'dispatching', dispatch: 'dispatch-newer' }, [[[412, 'dispatch-1']]]]);
  const newerBefore = await play(BASE, 'a 412 after a newer dispatch');
  assert.deepEqual(newerBefore.after, { state: 'definitely-unsent', dispatch: null }, 'before: the 412 for the first dispatch cleared the newer one');

  const far = await play(LIVE, 'a 412 after the dispatch was marked unconfirmed, over a remote store');
  assert.deepEqual([far.answers, far.sent, far.after, far.late], [['answered 412'], [PATCH], { state: 'unconfirmed', dispatch: 'dispatch-1' }, [[[412, 'dispatch-1']]]]);
  const farBefore = await play(BASE, 'a 412 after the dispatch was marked unconfirmed, over a remote store');
  assert.deepEqual(farBefore.after, { state: 'definitely-unsent', dispatch: null });
});

test('a 412 for the record\'s current dispatch still returns the effect to unsent, and a whole-attempt retry sends it again, as before', async () => {
  const live = await play(LIVE, 'a 412 in time, then a whole-attempt retry');
  assert.deepEqual(live, {
    answers: ['answered 412', 'answered 204'], messages: [], sent: [PATCH, PATCH], after: { state: 'dispatching', dispatch: 'dispatch-2' }, late: [[], []],
  });
  const far = await play(LIVE, 'a 412 in time over a remote store');
  assert.deepEqual([far.answers, far.after, far.late], [['answered 412'], { state: 'definitely-unsent', dispatch: null }, [[]]]);
});

test('differential: the gate before and after answer, send and record the same in every scenario but a 412 for a dispatch the record no longer holds', async () => {
  const same = Object.keys(SCENARIOS).filter((n) => !DIFFERENT.has(n));
  // What every unchanged scenario gives, so the comparison is not of two empty runs: answers, sends, the state left.
  const EXPECTED = {
    'success': [['answered 204'], 1, 'dispatching'],
    'refused before any send (another row version)': [['failed managed-workflow-effect-mismatch'], 0, 'definitely-unsent'],
    'refused before any send (no If-Match)': [['failed managed-workflow-effect-mismatch'], 0, 'definitely-unsent'],
    'the dispatching mark fails': [['failed records-port-down'], 0, 'definitely-unsent'],
    'a 503': [['answered 503'], 1, 'unconfirmed'],
    'a 429': [['answered 429'], 1, 'unconfirmed'],
    'a 500': [['answered 500'], 1, 'unconfirmed'],
    'a lost answer': [['failed ECONNRESET'], 1, 'unconfirmed'],
    'a 401': [['answered 401'], 1, 'unconfirmed'],
    'a 412 in time, then a whole-attempt retry': [['answered 412', 'answered 204'], 2, 'dispatching'],
    'a 412 in time over a remote store': [['answered 412'], 1, 'definitely-unsent'],
    'the 412 note fails': [['failed records-port-down'], 1, 'dispatching'],
  };
  assert.deepEqual(same, Object.keys(EXPECTED), 'the unchanged scenarios compared');
  for (const name of same) {
    const [before, after] = [await play(BASE, name), await play(LIVE, name)];
    const strip = ({ late, ...rest }) => rest;
    assert.deepEqual(strip(after), strip(before), name);
    assert.deepEqual([after.answers, after.sent.length, after.after.state], EXPECTED[name], name);
    assert.ok(after.late.every((l) => Array.isArray(l) && l.length === 0), `${name}: no late answer kept`);
  }
  // The only differences, each as [answers, physical sends, state of the first effect] before → after. In the first
  // three the gate before reopened (or cleared) the effect; in the last two, where the effect had been committed away, the
  // gate before handed its caller a store error instead of the 412. In none does the gate after send more.
  const CHANGED = {
    'a 412 after the dispatch was marked unconfirmed, then a fresh run': [[['answered 412', 'answered 204'], 2, 'dispatching'], [['answered 412', 'failed managed-workflow-effect-mismatch'], 1, 'unconfirmed']],
    'a 412 after the dispatch was marked unconfirmed, over a remote store': [[['answered 412'], 1, 'definitely-unsent'], [['answered 412'], 1, 'unconfirmed']],
    'a 412 after a newer dispatch': [[['answered 412'], 1, 'definitely-unsent'], [['answered 412'], 1, 'dispatching']],
    'a 412 after the effect was confirmed and committed': [[['failed managed-not-settled'], 1, null], [['answered 412'], 1, null]],
    'a 412 after the effect was committed and a new attempt dispatched': [[['failed managed-not-settled', 'answered 412'], 2, null], [['answered 412', 'answered 412'], 2, null]],
  };
  assert.deepEqual([...DIFFERENT], Object.keys(CHANGED), 'the changed scenarios');
  for (const name of DIFFERENT) {
    const [before, after] = [await play(BASE, name), await play(LIVE, name)];
    const shape = (r) => [r.answers, r.sent.length, r.after.state];
    assert.deepEqual([shape(before), shape(after)], CHANGED[name], name);
  }
});

test('a 412 after the effect was confirmed and committed away is late: the journal is unchanged, the caller gets its 412, the dispatch is kept as evidence', async () => {
  const live = await play(LIVE, 'a 412 after the effect was confirmed and committed');
  assert.deepEqual([live.answers, live.messages, live.sent, live.after], [['answered 412'], [], [PATCH], { state: null, dispatch: null }]);
  assert.equal(live.journalUnchanged, true, 'nothing was written after the commit');
  assert.deepEqual(live.late, [[[412, 'dispatch-1']]]);
  const before = await play(BASE, 'a 412 after the effect was confirmed and committed');
  assert.deepEqual([before.answers, before.messages], [['failed managed-not-settled'], ['the workflow effect was not dispatched']], 'before: a store error instead of the 412');
  assert.equal(before.journalUnchanged, true);
});

test('a 412 for a committed effect that arrives while a new attempt is out leaves the new attempt dispatching, and its own answer is noted as usual', async () => {
  const live = await play(LIVE, 'a 412 after the effect was committed and a new attempt dispatched');
  assert.deepEqual([live.answers, live.sent], [['answered 412', 'answered 412'], [PATCH, PATCH]]);
  assert.deepEqual(live.bWhileOut, { state: 'dispatching', dispatch: 'dispatch-2' }, 'the old 412 did not touch the new attempt\'s dispatch');
  assert.deepEqual(live.bAfter, { state: 'definitely-unsent', dispatch: null }, 'the new attempt\'s own timely 412 returned it to unsent');
  assert.deepEqual(live.late, [[[412, 'dispatch-1']], []], 'the old answer is kept by its gate; the new one is not late');
  const before = await play(BASE, 'a 412 after the effect was committed and a new attempt dispatched');
  assert.deepEqual([before.answers[0], before.bWhileOut, before.bAfter], ['failed managed-not-settled', { state: 'dispatching', dispatch: 'dispatch-2' }, { state: 'definitely-unsent', dispatch: null }]);
});

test('the frozen copy is the gate before the change, byte for byte: its SHA-256 is pinned', () => {
  assert.equal(crypto.createHash('sha256').update(baseText(), 'utf8').digest('hex'), BASE_SHA256, 'the frozen copy was edited');
  const live = fs.readFileSync(require.resolve('../../engine/context/workflow-effect-gate.js'), 'utf8');
  assert.match(baseText(), /if \(status === 412 && conditional\) return note\('definite-no-start', expect\);/);
  assert.match(live, /if \(status === 412 && conditional\) return noteNoStart\(expect\);/);
  // The live gate adds one export, the keyed entrance a lease's apply facet sends its own effect through.
  assert.deepEqual(Object.keys(BASE).sort(), Object.keys(LIVE).filter((k) => k !== 'keyedWorkflowEffect').sort(), 'the same exports');
});
