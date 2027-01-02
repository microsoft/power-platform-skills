'use strict'; // @test area=features layer=root kind=behaviour

// A declared business rule and a declared business process flow settled on the engine route's terms: every write opened through
// the lease's workflow port (`effect`) and sent through the two members of the child it hands over, the store screened only once
// the port has bound the latched one, and every read on the lease's own provision SDK. The build body still refuses rules and
// flows on that route, so these drive the settlements over the lease's port directly.

const test = require('node:test');
const assert = require('node:assert/strict');
const { witness } = require('../helpers/build-root-witness.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { makers: { workflow } } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');
const { AS, leaseRoot, wireAnswer, writes, end, settleOver } = require('../helpers/workflow-port-settle.js');
const { MISMATCH } = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');
const { requestClientOf } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');

for (const kind of ['rule', 'bpf']) {
  const as = AS[kind];
  test(`a new declared ${kind} over the lease's workflow port: one prepared push and one conditional activation, each through the port's child, its reads on the lease's SDK`, async () => {
    const wire = createWorkflowWire();
    const w = await witness({ makers: { workflow }, workflow: 'deferred', ...leaseRoot(), serverAnswer: wireAnswer(wire) });
    try {
      await w.built.withAttempt('attempt', async (lease) => {
        const out = await settleOver(w, lease, as);
        assert.ifError(out.error);
        assert.deepEqual(out.sent, ['provision.pushPrepared', 'raw.patchIfMatch']);
        const made = writes(w.server).slice();
        assert.equal(made.length, 2, `${made}`);
        assert.match(made[0], as.create);
        assert.match(made[1], /^PATCH \/workflows\([0-9a-f-]{36}\)$/);
        assert.ok(w.server.seen.filter((s) => s.method === 'PATCH').every((s) => s.headers['if-match']), 'the activation is conditional');
        assert.ok(out.read.includes('queryRecords'), 'the rows are read on the lease\'s SDK');
        assert.ok(!out.read.includes('pushPrepared'), 'nothing is pushed on the lease\'s own SDK');
        assert.ok(out.store.readGroup(as.family, as.key).committed.records.length > 0, 'the settlement committed');
      });
    } finally { await end(w); }
  });

  // The port's PATCH takes an absolute URL, so the instance's origin is still the settlement's to hand it. Anything but an
  // http(s) origin with a host and no credentials is refused before the create: the activation could not follow it.
  for (const [what, instanceUrl] of [['no instance origin', null], ['an empty instance URL', ''], ['an instance URL with no scheme', 'contoso.crm.dynamics.com'],
    ['an instance URL with another scheme', 'ftp://contoso.crm.dynamics.com'], ['a relative instance path', '/api/data/v9.2'],
    ['credentials in the instance URL', 'https://maker:secret@contoso.crm.dynamics.com']]) {
    test(`a declared ${kind} over the port with ${what} is refused before anything is sent`, async () => {
      const wire = createWorkflowWire();
      const w = await witness({ makers: { workflow }, workflow: 'deferred', ...leaseRoot(), serverAnswer: wireAnswer(wire) });
      try {
        await w.built.withAttempt('attempt', async (lease) => {
          const out = await settleOver(w, lease, as, { instanceUrl });
          assert.equal(out.error && out.error.code, 'workflow-state-path-unavailable', out.error && out.error.message);
          assert.deepEqual([writes(w.server), out.sent], [[], []], 'nothing sent: no create left that its activation could not follow');
          assert.deepEqual(out.store.readGroup(as.family, as.key).effects.filter((e) => e.state !== 'definitely-unsent'), [], 'nothing recorded as started');
        });
      } finally { await end(w); }
    });
  }

  test(`a declared ${kind} whose port has not bound the latched store is refused at its first write, and nothing is sent`, async () => {
    const wire = createWorkflowWire();
    const w = await witness({ makers: { workflow }, workflow: 'deferred', ...leaseRoot(), serverAnswer: wireAnswer(wire) });
    try {
      await w.built.withAttempt('attempt', async (lease) => {
        const out = await settleOver(w, lease, as, { bind: false });
        assert.ok(out.error, 'the settlement stops');
        const cause = (e) => (e && e.code === MISMATCH ? e : e && e.cause && cause(e.cause));
        assert.ok(cause(out.error), `refused as a write the unbound gate screens: ${out.error.code} ${out.error.message}`);
        assert.deepEqual(writes(w.server), [], 'nothing was sent');
      });
    } finally { await end(w); }
  });

  test(`a declared ${kind} whose port's child lacks a member is refused before anything is sent or started`, async () => {
    for (const lacks of ['pushPrepared', 'patch']) {
      // The lease's bases with the provision SDK's push, or its client's PATCH, taken away: the maker leaves that member out of the
      // child. The PATCH is taken off the client the child's view sends the state PATCH through (the SDK's own client, not the
      // session's pieces, which the SDK itself requires to have one).
      const bases = async (...args) => {
        const real = await makeBuildBases(...args);
        const provision = real.provisionSdk;
        const without = (sdk) => new Proxy(sdk, {
          get: (t, key) => (lacks === 'pushPrepared' && key === 'pushPrepared' ? undefined : Reflect.get(t, key)),
          has: (t, key) => !(lacks === 'pushPrepared' && key === 'pushPrepared') && Reflect.has(t, key),
        });
        const client = requestClientOf(provision).httpClient;
        const noPatch = (transport) => new Proxy(transport, { get: (h, m) => (m === 'patch' ? undefined : Reflect.get(h, m)) });
        const bound = (bind) => (lacks === 'patch' ? (transport) => (transport === client ? noPatch(bind(transport)) : bind(transport)) : bind);
        return { ...real, provisionSdk: Object.freeze({ withTransport: (bind) => without(provision.withTransport(bound(bind))) }) };
      };
      const wire = createWorkflowWire();
      const w = await witness({ makers: { workflow }, workflow: 'deferred', ...leaseRoot(), serverAnswer: wireAnswer(wire), bases });
      try {
        await w.built.withAttempt('attempt', async (lease) => {
          const out = await settleOver(w, lease, as);
          assert.equal(out.error && out.error.code, 'workflow-port-incomplete', `${lacks}: ${out.error && out.error.message}`);
          assert.deepEqual([writes(w.server), out.sent], [[], []], `${lacks}: nothing sent`);
          const started = out.store.readGroup(as.family, as.key).effects.filter((e) => e.state !== 'definitely-unsent');
          assert.deepEqual(started, [], `${lacks}: nothing recorded as started`);
        });
      } finally { await end(w); }
    }
  });
}
