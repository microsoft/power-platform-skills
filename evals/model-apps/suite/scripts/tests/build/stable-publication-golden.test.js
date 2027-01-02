'use strict'; // @test area=build layer=recorded kind=golden
// The stable creates' publication side, pinned as recorded from the code before it moved into the engine: the managed table
// publisher (host/managed-scope-publisher.js) routing a view's table, reading both layers, sending ONE PublishXml and confirming
// the debt; a PublishXml the service refused and the halt it makes (its finding, its cause, what `onHalt` is told) and the table
// refused again after it; a wiring with a part missing and a publisher without its store, refused before any work; the recovery
// of a view publish an earlier run lost (host/view-publication-recovery.js) proved, unproved and unreadable, with every word it
// says and the halt the publisher then throws; the catalog intents of a spec's declared views and charts and the bound on the
// bytes one view or chart change may add to the binding store (host/creates-stable-build.js, its pure facts in
// engine/managed/stable-create-facts.js), for keys with astral characters,
// lone surrogates and control characters (helpers/stable-publication-vectors.js). A changed answer can publish a table twice,
// put an unproved saved layer live or drop the approval a halt names, so the record is never regenerated to make this pass: a
// difference is a behaviour change to explain. One was: `recoveryProved` is today's answer, since a publish proved live no longer withholds
// its table for the rest of the run.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('../fixtures/stable-publication-golden.json');
const EDGES = require('../fixtures/stable-publication-edges.json');
const V = require('../../../engine/tests/helpers/stable-publication-vectors.js');

const plain = (v) => JSON.parse(JSON.stringify(v));

test('the managed table publisher routes, reads, sends one PublishXml, confirms, and halts exactly as recorded', async () => {
  assert.deepStrictEqual(plain(await V.publisherAnswers(require('../../../../../../plugins/model-apps/scripts/host/managed-scope-publisher.js'))), GOLDEN.publisher);
});

test('the recovery of a lost view publish proves, refuses and words each outcome exactly as recorded', async () => {
  const answers = await V.recoveryAnswers({ ...require('../../../../../../plugins/model-apps/scripts/host/managed-scope-publisher.js'), ...require('../../../../../../plugins/model-apps/scripts/host/view-publication-recovery.js') });
  assert.deepStrictEqual(plain(answers), GOLDEN.recovery);
});

test('the catalog intents of the declared views and charts are the recorded ones', () => {
  assert.deepStrictEqual(V.intentAnswers(require('../../../../../../plugins/model-apps/scripts/host/creates-stable-build.js')), GOLDEN.intents);
});

test('the completion bound of a view or chart change is the recorded number of bytes, astral, lone-surrogate and long keys included', () => {
  const { completionBytesFor, FAMILY } = require('../../../../../../plugins/model-apps/engine/managed/stable-create-facts.js');
  assert.deepStrictEqual({ view: FAMILY.view.mod.PARTS, chart: FAMILY.chart.mod.PARTS }, GOLDEN.parts);
  for (const c of GOLDEN.completionBytes) {
    assert.strictEqual(completionBytesFor(c.kind, c.key, c.table, c.app === '<undefined>' ? undefined : c.app, GOLDEN.parts[c.parts]), c.bytes, JSON.stringify(c.key).slice(0, 60));
  }
});

test('the publisher and the recovery take the managed feature contract as a port: read once, refused when absent, and the one every publish and confirmation runs on', async () => {
  const { managedScopePublisher } = require('../../../../../../plugins/model-apps/engine/managed/managed-scope-publisher.js');
  const { viewPublicationRecovery } = require('../../../../../../plugins/model-apps/engine/managed/view-publication-recovery.js');
  for (const [make, member] of [[managedScopePublisher, 'publishManagedScope'], [viewPublicationRecovery, 'confirmUncertainPublication']]) {
    const boom = () => { throw new Error('a getter that throws'); };
    for (const ports of [undefined, null, {}, { contract: null }, { contract: {} }, { get contract() { return boom(); } }, { contract: { get [member]() { return boom(); } } }]) {
      assert.throws(() => make(ports), (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.join() === `contract.${member}`);
    }
  }
  const calls = [];
  const unit = { family: 'view', key: 'contoso_item/Active Items', group: { publication: { state: 'unconfirmed', dispatchToken: 'dispatch-1', scope: { type: 'table', table: 'account' } } } };
  const store = { snapshot: () => ({ units: () => [unit] }) };
  const barrier = { route() {}, routedTables: () => ['account'], routePaid() {}, routedWanted: () => [] };
  // Each member is read once, as its factory is called, and never again by the publishes and confirmations that use it.
  const reads = { publishManagedScope: 0, confirmUncertainPublication: 0 };
  const contract = {
    get publishManagedScope() { reads.publishManagedScope += 1; return async (o) => { calls.push(['publish', o.scope.table, o.carry]); return {}; }; },
    get confirmUncertainPublication() { reads.confirmUncertainPublication += 1; return async (o) => { calls.push(['confirm', o.scope.table, o.once]); }; },
  };
  const publisher = managedScopePublisher({ contract }).createManagedTablePublisher({ store, barrier, client: {}, halt: () => new Error('halt') });
  assert.deepStrictEqual(await publisher.flush(['ACCOUNT']), { published: ['account'], withheld: [] });
  const told = [];
  const words = await viewPublicationRecovery({ contract }).visit({ store, barrier, client: {}, units: [unit], publisher: { visit: (t) => told.push(t) } });
  assert.deepStrictEqual(calls, [['publish', 'account', true], ['confirm', 'account', true]]);
  assert.deepStrictEqual(told, ['account']);
  assert.match(words.says('account'), /an earlier publish may still complete \(dispatch dispatch-1\)/);
  await publisher.flush(['account']);
  assert.deepStrictEqual(reads, { publishManagedScope: 1, confirmUncertainPublication: 1 });
});

// The old paths are a released module surface: a direct Node consumer may call, construct or inspect an export. Every export of
// the three keeps the shape it had before the fold — its type and, for a function, its arity, name, tag, own prototype and
// whether `new` accepts it — as recorded from that code (helpers/record-stable-publication-edges.js; fixture `source` is the commit).
// The fixture names each by its path in that commit; today's module is read where the recorded moves put it.
test('every export of the old paths keeps the shape it had before the fold: type, arity, name, tag, prototype and constructibility', () => {
  const { currentPath } = require('../helpers/module-history.js');
  for (const [rel, shapes] of Object.entries(EDGES.shapes)) {
    assert.deepStrictEqual(V.exportShapes(require(`../../../../../../plugins/model-apps/${currentPath(rel)}`)), shapes, rel);
  }
});

// The publisher was an ordinary function: `new createManagedTablePublisher(args)` answered the publisher itself, so every
// recorded scenario answers the same through `new`.
test('the old-path publisher constructed with `new` publishes, refuses and recovers exactly as when it is called', async () => {
  const { createManagedTablePublisher: C } = require('../../../../../../plugins/model-apps/scripts/host/managed-scope-publisher.js');
  const constructed = (...args) => new C(...args);
  assert.deepStrictEqual(plain(await V.publisherAnswers({ createManagedTablePublisher: constructed })), GOLDEN.publisher);
  const answers = await V.recoveryAnswers({ ...require('../../../../../../plugins/model-apps/scripts/host/view-publication-recovery.js'), createManagedTablePublisher: constructed });
  assert.deepStrictEqual(plain(answers), GOLDEN.recovery);
});

// The old-path recovery's `visit` was an async function declaration, and `util.types.isAsyncFunction` (which a bound function does
// not pass, whatever its target) tells it apart from a function that returns a promise: it stays a real async function, closed over
// the contract its factory was handed, with the name, arity, tag and refusal of `new` it had.
test('the recovery\'s `visit` is a real async function, on the old path and from the factory', () => {
  const { types } = require('node:util');
  const { viewPublicationRecovery } = require('../../../../../../plugins/model-apps/engine/managed/view-publication-recovery.js');
  const contract = { confirmUncertainPublication: async () => {} };
  for (const visit of [require('../../../../../../plugins/model-apps/scripts/host/view-publication-recovery.js').visit, viewPublicationRecovery({ contract }).visit]) {
    assert.strictEqual(types.isAsyncFunction(visit), true);
    assert.deepStrictEqual([visit.name, visit.length, Object.prototype.toString.call(visit)], ['visit', 1, '[object AsyncFunction]']);
    assert.throws(() => new visit({}), TypeError);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(visit, 'prototype'), false);
  }
});

test('the publisher\'s and the recovery\'s edges answer as recorded: a lost or worded PublishXml, a carried group, the wired route, an unsent dispatch, pending words', async () => {
  const lib = { ...require('../../../../../../plugins/model-apps/scripts/host/managed-scope-publisher.js'), ...require('../../../../../../plugins/model-apps/scripts/host/view-publication-recovery.js') };
  assert.deepStrictEqual(plain(await V.publisherEdgeAnswers(lib)), EDGES.publisher);
  assert.deepStrictEqual(plain(await V.recoveryEdgeAnswers(lib)), EDGES.recovery);
});

// The same scenarios on the engine's own modules in a bare-V8 realm (helpers/hosted-realm.js: no Node built-in, no Buffer, no URL,
// no timers of Node's), each handed the engine's own instance of the managed feature contract as a port (helpers/stable-publication-hosted.js),
// against Node's library route over its one process-wide instance: every request, store receipt, decision and halt text must be
// the recorded one, and nothing may reach outside the realm.
test('the stable creates\' intents, completion bound, scope publish and view publication recovery answer exactly as recorded in a bare-V8 realm with the contract handed in', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const hosted = createHostedRealm({
    entries: {
      contract: 'managed/managed-feature-contract.js',
      answers: 'managed/dashboard-create-answers.js',
      effect: 'managed/workflow-effect-context.js',
      facts: 'managed/binding-facts.js',
      sha256: 'support/sha256.js',
      utf8: 'support/utf8.js',
      entropy: 'ports/entropy.js',
      compiler: 'ports/compiler.js',
      shape: 'ports/shape.js',
      records: 'ports/records.js',
      reconcile: 'contract/declared-reconcile.js',
      scope: 'context/request-scope.js',
      layers: 'managed/savedquery-published.js',
      publisher: 'managed/managed-scope-publisher.js',
      recovery: 'managed/view-publication-recovery.js',
      stable: 'managed/stable-create-facts.js',
    },
    helpers: {
      ports: 'hosted-ports.js', store: 'memory-managed-store.js', vectors: 'managed-contract-vectors.js', hosted: 'managed-contract-hosted.js',
      stableVectors: 'stable-publication-vectors.js', stableHosted: 'stable-publication-hosted.js',
    },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const bare = plain(await copy.toHost(hosted.helpers.stableHosted.hostedStablePublication)((text) => nodeUrlFacts(text), GOLDEN.completionBytes));
  assert.deepStrictEqual(bare.publisher, GOLDEN.publisher);
  assert.deepStrictEqual(bare.recovery, GOLDEN.recovery);
  assert.deepStrictEqual(bare.intents, GOLDEN.intents);
  assert.deepStrictEqual(bare.parts, GOLDEN.parts);
  assert.deepStrictEqual(bare.bytes, GOLDEN.completionBytes.map((c) => c.bytes));
  assert.deepStrictEqual(bare.publisherEdges, EDGES.publisher);
  assert.deepStrictEqual(bare.recoveryEdges, EDGES.recovery);
  assert.deepStrictEqual(hosted.trespass(), []);
});
