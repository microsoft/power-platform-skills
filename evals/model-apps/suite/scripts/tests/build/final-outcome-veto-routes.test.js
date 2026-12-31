'use strict'; // @test area=build layer=root kind=behaviour
// Every SDK a build pushes through reports a FINAL push outcome to the invocation (engine/managed/final-outcome-veto.js), not only the attempt's own
// provisioning SDK: a scope opened beneath the lease pushes through an SDK of its own (a view or chart create, a dashboard's receipt, a workflow step),
// the solution SDK is a second one, and an SDK used with no lease also answers its pushes through its session family. A push lost on any of them must be
// in the registry and hold its table before the caller sees the answer, so no publish of that table leaves afterwards.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { secureBuildRoot, ORG, DEFS } = require('../helpers/secure-build-root.js');
const { createCallInputs, nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { finalOutcomesOf } = require('../../../../../../plugins/model-apps/engine/support/push-facts.js');
const { FAMILIES, familiesOf } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');
const { vetoFinalPushes } = require('../../../../../../plugins/model-apps/engine/managed/final-outcome-veto.js');
const { markGuardedDeletes } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const STORE = Object.freeze({ snapshot: () => ({}) });
const TABLE = 'contoso_item';
const registry = (barrier) => finalOutcomesOf(barrier).map((e) => [e.type, e.id, e.code, e.scope]);
const publishXml = (table) => ({ ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` });
const publishedTables = (r) => r.posts().filter((p) => /PublishXml/.test(p.path)).map((p) => /<entity>([^<]+)<\/entity>/.exec(JSON.parse(p.body).ParameterXml)[1]);

// One attempt lease with the veto installed where the writer installs it. `push(lease, r, kind)` creates one row; `lose` drops the answer to that create.
async function attempt(kind, push, { lose }) {
  const barrier = createPublicationBarrier();
  const collection = kind === 'view' ? /\/savedqueries(\?|$)/ : /\/savedqueryvisualizations(\?|$)/;
  const r = await secureBuildRoot({ barrier, answer: (request) => (lose && request.method === 'POST' && collection.test(request.path) ? { drop: true } : null) });
  const seen = {};
  try {
    r.built.latchBindingGroups({ store: STORE });
    await r.built.withAttempt('attempt', async (lease) => {
      createCallInputs({}, { sdk: lease.sdk, provisionSdk: lease.provisionSdk, apply: true, workspaceDir: makeTempDir('veto-routes-'), env: ORG }, undefined, barrier, nodeWriterPorts());
      seen.code = await push(lease, r, kind).then(() => 'saved', (error) => {
        seen.first = [registry(barrier), barrier.blocks(TABLE)];
        return error.code;
      });
      for (const table of [TABLE, 'contact']) await lease.provisionSdk.dataverse.post('/PublishXml', publishXml(table)).catch(() => null);
    });
    seen.published = publishedTables(r);
    seen.creates = r.posts().filter((p) => collection.test(p.path)).length;
    seen.registry = registry(barrier);
    return seen;
  } finally { await r.close(); }
}

const ROUTES = {
  'a create scope beneath the lease': async (lease, r, kind) => {
    const artifact = await lease.provisionSdk.createArtifact(kind, DEFS[kind]);
    return r.inputs[0].runCreate({ kind, key: 'items', id: DEFS[kind].id }, async (face) => {
      await face.materialised({ kind, id: DEFS[kind].id, artifact });
      return face.pushArtifact(kind, DEFS[kind].id);
    });
  },
  'the lease\'s solution SDK': async (lease, r, kind) => {
    await lease.sdk.createArtifact(kind, DEFS[kind]);
    return lease.sdk.pushArtifact(kind, DEFS[kind].id);
  },
  'the solution SDK\'s session family': async (lease, r, kind) => {
    const { session } = familiesOf(lease.sdk);
    await session.createArtifact(kind, DEFS[kind]);
    return session.pushArtifact(kind, DEFS[kind].id);
  },
};

for (const [route, push] of Object.entries(ROUTES)) {
  for (const kind of ['view', 'chart']) {
    test(`a lost ${kind} create through ${route} is noted and its table is not published`, async () => {
      const lost = await attempt(kind, push, { lose: true });
      const entry = [kind, DEFS[kind].id, lost.code, { type: 'table', table: TABLE }];
      assert.equal(lost.code, 'PUSH_OUTCOME_UNKNOWN');
      assert.deepEqual(lost.first, [[entry], true], 'noted and blocked before the caller sees the answer');
      assert.deepEqual(lost.registry, [entry], 'noted once');
      assert.deepEqual(lost.published, ['contact'], 'no publish of its table left; the unrelated one did');
      assert.equal(lost.creates, 1);
    });
    test(`a saved ${kind} create through ${route} notes nothing and its table is published`, async () => {
      const saved = await attempt(kind, push, { lose: false });
      assert.deepEqual([saved.code, saved.registry, saved.published, saved.creates], ['saved', [], [TABLE, 'contact'], 1]);
    });
  }
}

// An SDK with no lease: its members by name and its session family are two ways to the same push.
function typedSdk(final) {
  const session = Object.freeze({
    getArtifact: async (type, id) => ({ id, entityLogicalName: TABLE }),
    pushArtifact: async (type, id) => { if (final) throw Object.defineProperty(Object.assign(new Error('the answer was lost'), { code: 'PUSH_OUTCOME_UNKNOWN' }), 'pushFacts', { value: Object.freeze({ type, id, outcome: 'unknown', resend: 'never' }) }); return { type, id, saved: true }; },
  });
  const records = Object.freeze({ queryRecords: async () => [] });
  const sdk = { ...session, ...records };
  Object.defineProperty(sdk, FAMILIES, { value: Object.freeze({ session, records }), configurable: true });
  markGuardedDeletes(sdk, true);
  return { sdk, records };
}
test('a push through the session family of an SDK with no lease reports to the invocation it is sent under', async () => {
  const { sdk, records } = typedSdk(true);
  const [first, second] = [createPublicationBarrier(), createPublicationBarrier()];
  assert.equal(vetoFinalPushes(sdk, first), sdk);
  assert.equal(familiesOf(sdk).records, records, 'every other family is the SDK\'s own');
  await assert.rejects(familiesOf(sdk).session.pushArtifact('view', DEFS.view.id), { code: 'PUSH_OUTCOME_UNKNOWN' });
  assert.deepEqual([registry(first).length, first.blocks(TABLE)], [1, true]);
  vetoFinalPushes(sdk, second);
  await assert.rejects(familiesOf(sdk).session.pushArtifact('view', DEFS.view.id), { code: 'PUSH_OUTCOME_UNKNOWN' });
  assert.deepEqual([registry(first).length, registry(second).length, second.blocks(TABLE)], [1, 1, true], 'a later invocation has its own');
  const saved = typedSdk(false).sdk;
  const barrier = createPublicationBarrier();
  assert.equal((await familiesOf(vetoFinalPushes(saved, barrier)).session.pushArtifact('view', DEFS.view.id)).saved, true);
  assert.deepEqual([registry(barrier), barrier.blocks(TABLE)], [[], false]);
});
// A gate that closed refuses a push before the socket, and marks how many writes its scope had handed on: with none, nothing of the row was sent or saved.
test('a push refused before anything of it was sent is not sent again and holds no table; one whose scope had handed writes on does', async () => {
  const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
  const refused = async (sentBefore, { knownEffects = [], beneath = false } = {}) => {
    const { sdk } = typedSdk(false);
    const gate = Object.defineProperty(Object.assign(new Error('its scope has closed'), { code: 'GATE_SCOPE_REFUSED' }), GATE_REFUSAL, { value: Object.freeze({ sentBefore }) });
    const thrown = beneath ? Object.assign(new Error('the push ended', { cause: gate }), { code: 'PUSH_OUTCOME_UNKNOWN' }) : gate;
    Object.defineProperty(thrown, 'pushFacts', { value: Object.freeze({ type: 'view', id: DEFS.view.id, outcome: 'unknown', primary: 'unknown', knownEffects, resend: 'never', error: gate }) });
    sdk.pushArtifact = async () => { throw thrown; };
    const barrier = createPublicationBarrier();
    vetoFinalPushes(sdk, barrier);
    await assert.rejects(sdk.pushArtifact('view', DEFS.view.id), { code: thrown.code });
    return [registry(barrier).length, barrier.blocks(TABLE)];
  };
  assert.deepEqual(await refused(0), [1, false]);
  assert.deepEqual(await refused(0, { beneath: true }), [1, false]);
  assert.deepEqual(await refused(1), [1, true]);
  assert.deepEqual(await refused(null), [1, true], 'a count that is not known proves nothing');
  assert.deepEqual(await refused(0, { knownEffects: [{ phase: 'primary', operation: 'create' }] }), [1, true], 'nor does it beside a write that committed');
});
test('both SDKs of an invocation that holds no lease carry the veto', async () => {
  const [provision, solution] = [typedSdk(true).sdk, typedSdk(true).sdk];
  const barrier = createPublicationBarrier();
  createCallInputs({}, { sdk: solution, provisionSdk: provision, apply: true, workspaceDir: makeTempDir('veto-routes-'), env: ORG }, undefined, barrier, nodeWriterPorts());
  for (const sdk of [provision, solution]) await assert.rejects(sdk.pushArtifact('view', DEFS.view.id), { code: 'PUSH_OUTCOME_UNKNOWN' });
  assert.equal(registry(barrier).length, 2);
});
