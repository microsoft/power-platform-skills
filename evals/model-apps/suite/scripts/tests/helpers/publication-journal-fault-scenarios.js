'use strict';
// A managed publication (host/managed-feature-contract.js publishManagedScope) whose dispatch journal fails ONCE, on a real
// binding store in a workspace folder, through the plugin's real HTTP client and the publication barrier's real gate,
// with a publisher that swallows that failure and publishes again — on both sides of the write boundary:
//   pre-write   the journal write throws before anything is written (the store still owes the publication);
//   post-write  the journal write lands and then throws (the store holds the dispatch, uncertain, with its token).
// The publisher swallows both answers and returns nothing, returns the second, local answer (a 409), or throws its own
// error. Two more: a publish that never reaches the barrier (no fault), and the stock checked table route while another
// build holds the store's lease.
// Each scenario answers what the run saw, what the store holds — in the run, and reopened by a fresh run — and what
// that fresh, checked run does with it: pay an owed publication once, or read the layers of an uncertain one and send
// nothing. Scenarios take the modules under test, so one set of scenarios can be run over two versions of the modules.

const { makeTempDir } = require('./temp-dirs.js');
const { createManagedWire, sdkOver } = require('./managed-wire.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { postPublishXml } = require('../../../../../../plugins/model-apps/engine/codec/publish-xml.js');
const { publishTablesXml, tablesPublishXml } = require('../../../../../../plugins/model-apps/engine/managed/table-publish.js');
const { systemFormLayerSha256 } = require('../../../../../../plugins/model-apps/engine/managed/systemform-published.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { acquireLease, releaseLease } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { ownerStamp } = require('../../../../../../plugins/model-apps/scripts/host/process-owner.js');
const { createTablePublication } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createManagedTablePublisher } = require('../../../../../../plugins/model-apps/scripts/host/managed-scope-publisher.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const MAIN = '11111111-1111-4111-8111-111111111111';
const KEY = 'account/main';
const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
const GROUP = Object.freeze({ family: 'form', key: KEY });
const H = (c) => c.repeat(64);
const TOKEN = 'publish-1';

const context = (dir, barrier, deps) => openManagedContext({ workspaceDir: dir, environment: ENV, appUniqueName: APP, solutionUniqueName: 'contoso_solution', barrier, deps });
const failure = () => Object.assign(new Error('no space left on the device'), { code: 'ENOSPC' });
const codeOf = (p) => Promise.resolve(p).then((v) => ({ value: v }), (e) => ({ code: e && e.code, message: e && e.message }));

// A form an earlier run saved and committed, owing its publish: saved <form v="2"/>, published <form v="1"/>.
function committedOwed(wire, store) {
  wire.putForm({ formid: MAIN, name: 'Main', objecttypecode: 'account', type: 2, formxml: '<form v="1"/>' }, { publishedToo: true });
  wire.saved.get(MAIN).formxml = '<form v="2"/>';
  const t = store.prepareAttempt({ family: 'form', key: KEY, baseGeneration: null, root: { kind: 'form', key: KEY, id: MAIN }, knownScopes: [ACCOUNT], declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } });
  store.markSending(t, { proofVersion: 1, proofSchema: 'form-v1', rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
  store.noteSaved(t, { proof: null, acknowledgedRoot: true });
  const record = { formatVersion: 1, appUniqueName: APP, environmentFingerprint: environmentFingerprint(ENV), kind: 'form', key: KEY, id: MAIN, intentSha256: H('a'), origin: 'created' };
  store.commitGroup({
    token: t, baseGeneration: null, records: [record],
    proof: { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null },
    consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' },
    publication: { scope: ACCOUNT, state: 'owed', desiredSha256: systemFormLayerSha256(wire.saved.get(MAIN)), dispatchToken: null },
  });
}

const publicationOf = (store) => {
  const p = store.readGroup(GROUP.family, GROUP.key).committed.publication;
  return { state: p.state, dispatchToken: p.dispatchToken };
};

// The publishers. `swallowed` and `returned` publish the table twice, the first failure swallowed: `returned` answers the
// second, local answer as it came (a 409 the barrier made), `swallowed` answers nothing. `fails` swallows the first failure
// and then throws its own error, which is the failure the run must report. `bypasses` sends nothing through the barrier.
// Each sends through the permit's view of the client publishManagedScope hands it (`view`; none under an ambient permit).
const OWN_FAILURE = 'the publisher failed on its own after the first publish';
const viewed = (client, view) => (view ? view(client) : client);
const PUBLISHERS = {
  swallowed: (given) => async (_facet, view) => { const client = viewed(given, view); await publishTablesXml(client, ['account']); await publishTablesXml(client, ['account']); },
  returned: (given) => async (_facet, view) => {
    const client = viewed(given, view);
    try { await postPublishXml(client, tablesPublishXml(['account'])); } catch { /* swallowed */ }
    return postPublishXml(client, tablesPublishXml(['account']));
  },
  fails: (given) => async (_facet, view) => {
    const client = viewed(given, view);
    try { await postPublishXml(client, tablesPublishXml(['account'])); } catch { /* swallowed */ }
    throw Object.assign(new Error(OWN_FAILURE), { code: 'EAFTER' });
  },
  bypasses: () => async () => undefined,
};

async function run({ publishManagedScope, confirmUncertainPublication, createPublicationBarrier }, side, publisher) {
  const wire = createManagedWire();
  const barrier = createPublicationBarrier();
  const { sdk } = await sdkOver(wire, { barrier });
  const dir = makeTempDir('mp-fault-');
  const { store } = context(dir, barrier);
  committedOwed(wire, store);
  const real = store.markPublishDispatch.bind(store);
  let marks = 0;
  store.markPublishDispatch = (args) => {
    marks += 1;
    if (marks > 1 || side === 'none') return real(args);
    if (side === 'post-write') real(args);
    throw failure();
  };
  const first = await codeOf(publishManagedScope({ store, barrier, scope: ACCOUNT, groups: [GROUP], client: sdk.dataverse, newToken: () => TOKEN, publish: PUBLISHERS[publisher](sdk.dataverse) }));
  const inRun = { first, sends: wire.publishes('account').length, marks, stored: publicationOf(store) };

  // The run ends; a fresh, checked run reopens the store from the folder.
  const nextBarrier = createPublicationBarrier();
  const next = context(dir, nextBarrier);
  const n = await sdkOver(wire, { barrier: nextBarrier });
  const reopened = { debt: next.debt.map((d) => d.kind), stored: publicationOf(next.store) };
  const recovery = await codeOf(confirmUncertainPublication({ store: next.store, barrier: nextBarrier, scope: ACCOUNT, client: n.sdk.dataverse }));
  const pay = await codeOf(publishManagedScope({
    store: next.store, barrier: nextBarrier, scope: ACCOUNT, groups: [GROUP], client: n.sdk.dataverse, newToken: () => 'publish-2',
    publish: async (_facet, view) => { const r = await publishTablesXml(viewed(n.sdk.dataverse, view), ['account']); if (!r.ok) throw Object.assign(new Error(r.reason), { code: 'publish-failed' }); },
  }));
  return { ...inRun, reopened, recovery: recovery.value || recovery.code, pay: pay.value || pay.code, sendsAfter: wire.publishes('account').length, final: publicationOf(next.store) };
}

// The stock checked table route (sdk-build.js createTablePublication({ checked: true }).managed over the real managed
// table publisher) while another build of the workspace holds the binding store's lease: the dispatch journal cannot be
// written, the client fails the PublishXml before it is sent, and the publisher reports that failure in its checked words.
// The halt the build is given (its code, and its cause's code and message) is what the command line prints.
async function checkedRouteLeaseHeld(m) {
  const wire = createManagedWire();
  const barrier = m.createPublicationBarrier();
  const { sdk } = await sdkOver(wire, { barrier });
  const dir = makeTempDir('mp-lease-');
  const { store } = context(dir, barrier, { lease: { attempts: 1, sleep() {} } });
  committedOwed(wire, store);
  barrier.route('account', 'a managed form of the table');
  const halts = [];
  const halt = (phase, label, code, extra) => {
    halts.push({ phase, label, code, cause: { code: extra.cause && extra.cause.code, message: extra.cause && extra.cause.message } });
    return Object.assign(new Error(`${phase} ${label} ${code}`), { code });
  };
  const managedTables = createManagedTablePublisher({ store, barrier, client: sdk.dataverse, halt });
  const pub = createTablePublication({ checked: true, provision: {}, runner: { mapLimit: async (items, n, fn) => Promise.all(items.map(fn)) }, managedTables, warn: () => {} });
  const held = acquireLease(dir, { file: `${require('node:path').basename(store.file)}.lock`, stamp: ownerStamp(), isStale: () => false });
  if (!held.ok) throw new Error('the test could not take the binding store lease');
  let out;
  try {
    out = await codeOf(pub.managed(['account'], { phase: 'publish', path: 'managed publication' }));
  } finally {
    releaseLease(held);
  }
  return { out: out.code, halts, sends: wire.publishes('account').length, stored: publicationOf(store) };
}

const PUBLISHER_WORDS = {
  swallowed: 'swallows both answers',
  returned: 'returns the second, local 409',
  fails: 'throws its own error after swallowing the first',
};
const SCENARIOS = {};
for (const side of ['pre-write', 'post-write']) {
  for (const publisher of Object.keys(PUBLISHER_WORDS)) {
    SCENARIOS[`the journal throws ${side}, the publisher ${PUBLISHER_WORDS[publisher]}`] = (m) => run(m, side, publisher);
  }
}
SCENARIOS['no fault, the publisher sends nothing through the barrier'] = (m) => run(m, 'none', 'bypasses');
SCENARIOS['the checked table route, the binding store lease held by another build'] = checkedRouteLeaseHeld;

module.exports = { SCENARIOS, TOKEN, GROUP, OWN_FAILURE };
