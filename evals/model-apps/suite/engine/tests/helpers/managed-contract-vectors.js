'use strict';
// Scenarios for the managed feature contract (runManagedFeature and its send observer): what a managed feature sends, in what
// order, what it reads and writes on its binding store at every step (the receipts), and what each run answers or how it
// halts. Each runs over a fresh in-memory store and barrier (memory-managed-store.js) and a scripted memory transport that the
// contract's send observer wraps, so the same scenarios run on the library route (host/managed-feature-contract.js) and on the
// engine's own instance inside the bare-V8 realm (helpers/hosted-realm.js), and must answer the same:
//   create          a managed create, acknowledged;
//   lostAnswer      a create whose answer is lost: halted possibly applied; the rerun proves it and needs the adoption approval
//                   (no answer acknowledged the create), then commits it with the approval;
//   notStarted      a create the service refused before carrying it out: a new process's rerun continues it under the same
//                   token, a new claim and epoch; the same process's is refused at its first window's stale count;
//   halts           a halt mid-way: a preflight refusal before anything is prepared, and a proof that fails after the send;
//   twoFeatures     two managed features of one run over one observer, concurrently: a sibling's send counts on both windows;
//   secondAttempt   a second run of a committed feature in the same process: a no-op plan, then an edit committed over it;
//   receiptView     a dashboard create receipt over a run's view: the receipt's dispatch and answer, and a lost answer.
// Beside them (publicationAnswers, workflowEffectAnswers): a scope publish read back after a settle wait, already live, with a lost
// answer then confirmed read-only, and not started; the settle wait; and the workflow effect write on each of its routes.
// Plain JavaScript with no host API; every input is made here, in the realm the scenarios run in.
const { createMemoryManagedStore } = require('./memory-managed-store.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { encodeUtf8 } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
const { transferRequestScope, facetOf } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');

const ORG = 'https://contoso.crm.dynamics.com';
const FORMS = `${ORG}/api/data/v9.2/systemforms`;
const H = (c) => c.repeat(64);
const MAIN = '11111111-1111-4111-8111-111111111111';
const SECOND = '22222222-2222-4222-8222-222222222222';
const DASH = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = { type: 'table', table: 'account' };
const CONTACT = { type: 'table', table: 'contact' };

// A transport that answers from `script`, in order, and lists what reached it. An answer `{ lost: true }` throws as a socket
// reset does after the request left; a missing one is a scenario's mistake, answered 599 so it shows in the record.
function memoryTransport(script, sent) {
  return async (req) => {
    sent.push(`${req.method} ${String(req.url).slice(ORG.length)} ${req.body === undefined ? '-' : sha256Hex(String(req.body)).slice(0, 12)}`);
    const a = script.shift();
    if (!a) return { statusCode: 599, headers: {}, body: '' };
    if (a.lost) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    return { statusCode: a.statusCode, headers: a.headers || {}, body: a.body === undefined ? '' : a.body };
  };
}

const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}`), { phase, code, cause });
async function settled(p) {
  try {
    const out = await p;
    return { result: out.result, generation: out.committedGroup ? out.committedGroup.generation : null };
  } catch (e) {
    return { halted: e.code || e.name, phase: e.phase || null, cause: e.cause ? (e.cause.code || e.cause.name) : null };
  }
}

// One managed form feature over `transport` (the observer-wrapped one). `opts` changes one port for a scenario.
function formFeature(store, observer, transport, { key = 'account/main', id = MAIN, scope = ACCOUNT, declaration = { name: 'Main' }, steps, ...opts } = {}) {
  const step = (name) => { if (steps) steps.push(`${key} ${name}`); };
  const body = JSON.stringify({ formid: id, name: key });
  return {
    phase: 'forms', family: 'form', key, knownScopes: [scope], knownIds: [id], store, halt, sendObserver: observer,
    preflight: async (a) => { step(`preflight recovering=${a.recovering}`); },
    resolve: async (a) => { step(`resolve${a.continuing ? ' continuing' : ''}`); return { live: null }; },
    plan: async (a) => {
      step(`plan${a.continuing ? ' continuing' : ''}`);
      return {
        root: { kind: 'form', key, id },
        expected: { proofVersion: 1, proofSchema: 'form-v1', rootId: id, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] },
        declarationSha256: H('e'), declaration, publication: { scope, state: 'owed' },
      };
    },
    apply: async (a) => {
      step(`apply epoch=${a.sendEpoch}${a.continuing ? ' continuing' : ''}`);
      const res = await transport({ method: 'POST', url: FORMS, headers: { 'content-type': 'application/json' }, body });
      if (res.statusCode >= 300) throw Object.assign(new Error(`create answered ${res.statusCode}`), { code: 'form-create-refused' });
      return { sent: true, created: true };
    },
    prove: async (a) => {
      step(`prove recovering=${a.recovering}`);
      return {
        savedProof: { savedSha256: H('1') }, acknowledgedRoot: !!(a.applied && a.applied.created),
        proof: { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null },
        consumerState: { declaration: a.declaration || null, children: {}, proofSchema: 'form-v1' },
        records: [{ kind: 'form', key, id, origin: a.applied && a.applied.created ? 'created' : 'adopted' }],
        publication: { scope, state: 'owed', desiredSha256: H('d'), dispatchToken: null },
      };
    },
    ensureMembership: async (a) => { step(`membership recovering=${a.recovering}`); },
    ...opts,
  };
}

function world(M, script) {
  const store = createMemoryManagedStore();
  const sent = [];
  const steps = [];
  const observer = M.createAttemptSendObserver();
  const transport = observer.wrap(memoryTransport(script, sent));
  return { store, sent, steps, observer, transport };
}
const record = (w, runs) => ({ runs, sent: w.sent, steps: w.steps, store: w.store.trace });
const DV_ERROR = JSON.stringify({ error: { code: '0x80040203', message: 'Invalid argument.' } });

async function create(M) {
  const w = world(M, [{ statusCode: 204 }]);
  return record(w, [await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps })))]);
}

async function lostAnswer(M) {
  const w = world(M, [{ lost: true }]);
  const runs = [await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps })))];
  runs.push(await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps }))));
  runs.push(await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps, adoptionApproved: true }))));
  return record(w, runs);
}

// The rerun of a not-started create, by a new process (a new observer, the store as the first left it) and by the same
// process, whose first window still trails under the epoch the continuation's claim moved past: its count is refused, unsent.
async function notStarted(M, sameProcess) {
  const w = world(M, [{ statusCode: 400, body: DV_ERROR }, { statusCode: 204 }]);
  const runs = [await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps })))];
  let { observer, transport } = w;
  if (!sameProcess) {
    observer = M.createAttemptSendObserver();
    transport = observer.wrap(memoryTransport([{ statusCode: 204 }], w.sent));
  }
  runs.push(await settled(M.runManagedFeature(formFeature(w.store, observer, transport, { steps: w.steps }))));
  return record(w, runs);
}

async function halts(M) {
  const w = world(M, [{ statusCode: 204 }]);
  const refuse = async () => { throw Object.assign(new Error('the local copy has unsent edits'), { code: 'create-completion-required' }); };
  const runs = [await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps, preflight: refuse })))];
  const failProof = async () => { throw Object.assign(new Error('the saved layer did not read back'), { code: 'form-proof-failed' }); };
  runs.push(await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps, prove: failProof }))));
  return record(w, runs);
}

async function twoFeatures(M) {
  const w = world(M, [{ statusCode: 204 }, { statusCode: 204 }]);
  const a = formFeature(w.store, w.observer, w.transport, { steps: w.steps });
  const b = formFeature(w.store, w.observer, w.transport, { steps: w.steps, key: 'contact/main', id: SECOND, scope: CONTACT });
  return record(w, await Promise.all([settled(M.runManagedFeature(a)), settled(M.runManagedFeature(b))]));
}

async function secondAttempt(M) {
  const w = world(M, [{ statusCode: 204 }, { statusCode: 204 }]);
  const runs = [await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps })))];
  const noop = async () => ({ noop: true });
  runs.push(await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps, plan: noop }))));
  runs.push(await settled(M.runManagedFeature(formFeature(w.store, w.observer, w.transport, { steps: w.steps, declaration: { name: 'Main (edited)' } }))));
  return record(w, runs);
}

// A dashboard create's receipt over a view: the exact create (its formid and body hash) is the receipt's, recorded before it
// leaves and acknowledged by its answer; a lost answer leaves only the dispatch. `open` is the observer's receipt entry under test.
async function receiptRuns(M, open) {
  const w = world(M, [{ statusCode: 204, headers: { 'OData-EntityId': `${FORMS}(${DASH})` } }, { lost: true }]);
  const runs = [];
  const body = JSON.stringify({ formid: DASH, name: 'Declared Dashboard', type: 0 });
  const receipt = { store: w.store, token: 'attempt-9', sendEpoch: 1, rootId: DASH, bodySha256: sha256Hex(canonicalJson(JSON.parse(body))) };
  for (let i = 0; i < 2; i += 1) {
    try {
      const res = await open(w, receipt, body);
      runs.push({ statusCode: res.statusCode });
    } catch (e) {
      runs.push({ threw: e.code || e.name });
    }
  }
  return record(w, runs);
}
// The least client a view wraps (engine/context/request-scope.js scopedClient): it hands each request to the transport with the
// scope its options carry, as the build's HTTP client stamps a raw request.
const clientOver = (transport) => ({
  get: (url, options = {}) => transport(transferRequestScope(options, { method: 'GET', url, headers: {} })),
  post: (url, body, options = {}) => transport(transferRequestScope(options, { method: 'POST', url, headers: { 'content-type': 'application/json' }, body })),
});
const receiptView = (M) => receiptRuns(M, (w, receipt, body) => w.observer.withDashboardReceiptView(receipt, (view) => view(clientOver(w.transport)).post(FORMS, body)));

// The not-started answer rules and the receipt's own create, over the same request and answer shapes.
function answerRules(M) {
  const post = { method: 'POST', url: FORMS, headers: {} };
  return {
    notStarted: [
      M.notStartedAnswer(post, { statusCode: 400, body: DV_ERROR }),
      M.notStartedAnswer(post, { statusCode: 400, body: '{}' }),
      M.notStartedAnswer({ ...post, headers: { 'If-Match': '*' } }, { statusCode: 412, body: '' }),
      M.notStartedAnswer({ ...post, url: `${ORG}/api/data/v9.2/%24batch` }, { statusCode: 400, body: DV_ERROR }),
      M.notStartedAnswer({ ...post, url: 'not a url' }, { statusCode: 400, body: DV_ERROR }),
      M.notStartedAnswer(post, { statusCode: 500, body: DV_ERROR }),
    ],
    errorCode: [M.dataverseErrorCode(DV_ERROR), M.dataverseErrorCode('{"error":{"code":"x"}}'), M.dataverseErrorCode('not json'), M.dataverseErrorCode({ error: { code: '0x80040203' } })],
    answered: [
      M.createAnswered({ statusCode: 204, headers: {}, body: '' }, DASH),
      M.createAnswered({ statusCode: 201, headers: {}, body: JSON.stringify({ formid: SECOND }) }, DASH),
      M.createAnswered({ statusCode: 204, headers: { 'OData-EntityId': `${FORMS}(${SECOND})` }, body: '' }, DASH),
      M.createAnswered({ statusCode: 202, headers: {}, body: '' }, DASH),
    ],
    refused: M.receiptRefused('a test refusal'),
  };
}

// The same receipt and answer rules over a plain Uint8Array (not a Buffer), the one representation every host reads as bytes:
// the receipt's own create sent as bytes records its dispatch and acknowledgement (and only its dispatch when the answer is lost),
// and a 201 whose byte body names another form acknowledges nothing. `M` the contract, the bodies encoded here as UTF-8.
async function bytesAnswers(M) {
  const body = JSON.stringify({ formid: DASH, name: 'Declared Dashboard', type: 0 });
  const receipts = await receiptRuns(M, (w, receipt) => w.observer.withDashboardReceiptView(receipt, (view) => view(clientOver(w.transport)).post(FORMS, encodeUtf8(body))));
  return {
    receipts,
    answered: [
      M.createAnswered({ statusCode: 201, headers: {}, body: encodeUtf8(JSON.stringify({ formid: SECOND })) }, DASH),
      M.createAnswered({ statusCode: 201, headers: {}, body: encodeUtf8(JSON.stringify({ formid: DASH })) }, DASH),
      M.createAnswered({ statusCode: 201, headers: {}, body: new Uint8Array(0) }, DASH),
    ],
  };
}

// The publication of a scope and the confirmation of an uncertain one (publishManagedScope, confirmUncertainPublication), and the
// wait between read-backs (settleSleep), over a seeded store: what each reads, journals and confirms, how each settles, every
// layer read and every wait. `advance(ms)` moves the host's clock (Node's timers run by themselves: a no-op there).
const OWED = (desired) => ({ generation: 1, root: { kind: 'form', key: 'account/main', id: MAIN }, records: [], publication: { scope: ACCOUNT, state: 'owed', desiredSha256: desired, dispatchToken: null } });
async function outcomeOf(p) {
  try {
    return { value: await p };
  } catch (e) {
    return { threw: e.code || e.name, sent: e.sent === undefined ? null : e.sent, dispatchToken: e.dispatchToken === undefined ? null : e.dispatchToken, cause: e.cause ? (e.cause.code || e.cause.name) : null };
  }
}
function publicationWorld(answers) {
  const store = createMemoryManagedStore();
  store.seed('form', 'account/main', OWED(H('d')));
  const reads = [];
  const client = { get: async (url) => { reads.push(`client.get ${url}`); return { statusCode: 599, headers: {}, body: '' }; } };
  const readers = {
    form: async (c, group) => {
      const a = answers.shift();
      reads.push(`read form ${group.root.id} ${a && a.throws ? 'throws' : a ? `${a.savedSha256.slice(0, 4)}/${a.publishedSha256.slice(0, 4)}` : 'none'}`);
      if (!a || a.throws) throw Object.assign(new Error('the layer read failed'), { code: 'ECONNRESET' });
      return a;
    },
  };
  return { store, reads, client, readers };
}
const layers = (saved, published) => ({ savedSha256: H(saved), publishedSha256: H(published) });

async function publicationAnswers(M, advance) {
  const out = {};
  // Owed debt published: the first read-back does not show it yet, the second (after one wait) does; one confirmation.
  {
    const w = publicationWorld([layers('d', '0'), layers('d', '0'), layers('d', 'd')]);
    const waits = [];
    const publish = async () => { w.reads.push('publish'); return { publish: { kind: 'submitted' } }; };
    const res = await outcomeOf(M.publishManagedScope({ store: w.store, scope: ACCOUNT, groups: [{ family: 'form', key: 'account/main' }], client: w.client, readers: w.readers,
      publish, newToken: () => 'publish-1', settle: { delaysMs: [3, 4], sleep: async (ms) => { waits.push(ms); } } }));
    out.published = { res, waits, reads: w.reads, store: w.store.trace };
  }
  // Already live as desired: confirmed from the read, nothing sent.
  {
    const w = publicationWorld([layers('d', 'd')]);
    const res = await outcomeOf(M.publishManagedScope({ store: w.store, scope: ACCOUNT, groups: [{ family: 'form', key: 'account/main' }], client: w.client, readers: w.readers,
      publish: async () => { w.reads.push('publish'); }, newToken: () => 'publish-2' }));
    out.alreadyLive = { res, reads: w.reads, store: w.store.trace };
  }
  // A publish whose answer is lost: unconfirmed and blocked. A confirmation whose read fails leaves it so; one whose read shows the
  // shipped layer confirms it; a publish of the scope after that has nothing owed and sends nothing.
  {
    const w = publicationWorld([layers('d', '0'), { throws: true }, layers('d', 'd')]);
    const runs = [];
    runs.push(await outcomeOf(M.publishManagedScope({ store: w.store, scope: ACCOUNT, groups: [{ family: 'form', key: 'account/main' }], client: w.client, readers: w.readers,
      publish: async () => { w.reads.push('publish'); throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }, newToken: () => 'publish-3' })));
    runs.push(await outcomeOf(M.confirmUncertainPublication({ store: w.store, scope: ACCOUNT, client: w.client, readers: w.readers })));
    runs.push(await outcomeOf(M.confirmUncertainPublication({ store: w.store, scope: ACCOUNT, client: w.client, readers: w.readers, once: true })));
    runs.push(await outcomeOf(M.publishManagedScope({ store: w.store, scope: ACCOUNT, groups: [{ family: 'form', key: 'account/main' }], client: w.client, readers: w.readers,
      publish: async () => { w.reads.push('publish'); }, newToken: () => 'publish-4' })));
    out.lostAnswer = { runs, reads: w.reads, store: w.store.trace };
  }
  // A publish that did not start (definiteNoStart): back to owed, the scope not blocked.
  {
    const w = publicationWorld([layers('d', '0')]);
    const res = await outcomeOf(M.publishManagedScope({ store: w.store, scope: ACCOUNT, groups: [{ family: 'form', key: 'account/main' }], client: w.client, readers: w.readers,
      publish: async () => { throw Object.assign(new Error('refused before it started'), { code: 'publish-not-started', definiteNoStart: true }); }, newToken: () => 'publish-5' }));
    out.notStarted = { res, reads: w.reads, store: w.store.trace };
  }
  // The wait between read-backs: a caller's own sleep is used as it is; otherwise the host's timer.
  const own = async () => {};
  const pause = M.settleSleep(undefined);
  const waited = pause(5);
  await advance(5);
  out.settle = { own: M.settleSleep({ sleep: own }) === own, hostWhenNone: typeof M.settleSleep({ delaysMs: [1] }) === 'function', hostTimer: (await waited) === undefined };
  return out;
}

// withWorkflowEffect over a store: an edit the switch refuses (nothing recorded), a change the attempt already found made
// (recorded once, never sent), the engine route's lease port (ops.workflow.effect), the view of the ambient route, and a lease
// without the port, refused. Every request the write sends and the scope it carries are listed.
async function workflowEffectAnswers(M) {
  const FLOW = '44444444-4444-4444-8444-444444444444';
  const effect = (kind, extra) => ({ family: 'rule', key: 'account/rule', attemptToken: 'attempt-1', rowId: FLOW, effect: kind, ...extra });
  const store = createMemoryManagedStore();
  store.seed('rule', 'account/rule', null, [{ ...effect('state', { desiredState: 'Active' }), state: 'fulfilled', dispatchToken: null }]);
  const sent = [];
  const transport = async (req) => { sent.push(`${req.method} ${String(req.url).slice(ORG.length)} effect=${facetOf(req, 'workflowEffect') ? 'carried' : 'none'}`); return { statusCode: 204, headers: {}, body: '' }; };
  const runs = [];
  runs.push(await outcomeOf(M.withWorkflowEffect({ store, effect: effect('body'), workflowConditionalEdits: false }, async () => 'sent')));
  const fulfilled = await outcomeOf(M.withWorkflowEffect({ store, effect: effect('state', { desiredState: 'Active' }) }, async () => 'sent'));
  runs.push(fulfilled);
  const ops = { workflow: { effect: async (record, fn) => { sent.push(`ops.workflow.effect ${record.effect} ${record.state}`); return fn('lease-child'); } } };
  runs.push(await outcomeOf(M.withWorkflowEffect({ store, effect: effect('create'), ops }, async (record, child) => `${record.effect} ${record.dispatchToken} ${child}`)));
  runs.push(await outcomeOf(M.withWorkflowEffect({ store, effect: effect('body'), workflowConditionalEdits: true }, async (record, child, view) => {
    await view(clientOver(transport)).post(`${ORG}/api/data/v9.2/workflows(${FLOW})`, '{"clientdata":"{}"}');
    return `${record.effect} ${child === undefined ? 'no child' : child} ${typeof view}`;
  })));
  runs.push(await outcomeOf(M.withWorkflowEffect({ store, effect: effect('body'), ops: {} }, async () => 'sent')));
  return { runs, sent, store: store.trace };
}

async function contractAnswers(M) {
  return {
    create: await create(M),
    lostAnswer: await lostAnswer(M),
    notStarted: await notStarted(M, false),
    notStartedSameProcess: await notStarted(M, true),
    halts: await halts(M),
    twoFeatures: await twoFeatures(M),
    secondAttempt: await secondAttempt(M),
    receiptView: await receiptView(M),
    answerRules: answerRules(M),
  };
}

module.exports = { contractAnswers, bytesAnswers, publicationAnswers, workflowEffectAnswers, receiptRuns, ORG, FORMS, DASH };
