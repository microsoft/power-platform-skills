'use strict'; // @test area=build layer=root kind=behaviour

// The managed create context a real build root hands each lease's set drivers (scripts/host/build-root.js `protectedContext`) is
// the hookup's own context, the very object the hookup cell verified when it was made — not a copy, a wrapper or one made per
// lease. A checked run is found by that object's identity (host/managed-checked-run.js checkedRunOf), so any other object leaves a
// lease's ordinary sets uncomposed; and the claim the cell bound is that same context's.
//
// Both module members are wrapped BEFORE anything requires them: the create drivers and the hookup cell destructure them at load,
// so a wrapper installed later would never see their calls.

require('../helpers/own-temp-folder.js');
const checkedRuns = require('../../../../../../plugins/model-apps/scripts/host/managed-checked-run.js');
const protectedSets = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');

const contexts = [];
const realCheckedRunOf = checkedRuns.checkedRunOf;
checkedRuns.checkedRunOf = (ctx) => { contexts.push(ctx); return realCheckedRunOf(ctx); };
const leaseBindings = [];
const realLeasePort = protectedSets.protectedLeasePort;
protectedSets.protectedLeasePort = (hookup, args, given) => { leaseBindings.push(given); return realLeasePort(hookup, args, given); };

const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../helpers/gate-pairs.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { witness, TERMINAL, failure } = require('../helpers/build-root-witness.js');

const ENV = 'https://contoso.crm.dynamics.com';
const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });

test('each lease\'s ordinary set runs under the hookup\'s own verified context: the same object the cell verified, across leases, never a per-lease replacement', async () => {
  const made = [];
  const real = engineBuildParts(ENV).terminal.protectedConfigurationFor;
  const terminal = Object.freeze({ ...TERMINAL, protectedConfigurationFor: (...args) => { const hookup = real(...args); made.push(hookup); return hookup; } });
  const w = await witness({ managed: true, terminal, configuration: CONFIGURATION, writeRootExtra: { barrier: createPublicationBarrier(), managedCreate: G.MC_KIT } });
  const store = openManagedContext({ workspaceDir: makeTempDir('root-context-identity-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;
  try {
    w.built.latchBindingGroups({ store });
    for (const kind of ['attempt', 'post']) {
      await w.built.withAttempt(kind, async () => {
        const bound = w.counts.sealed[w.counts.sealed.length - 1].ref.bound;
        bound.configurationView();
        const given = leaseBindings[leaseBindings.length - 1];
        // A checked run found for the context answers the set's own argument check; none found answers "not composed" first.
        const e = await failure(given.managedPort.set({}, undefined));
        assert.ok(e instanceof TypeError && /inner function is required/.test(e.message), `${kind}: the lease's ordinary set found its checked run (${e && e.message})`);
      });
    }
    assert.equal(made.length, 1, 'one hookup');
    assert.equal(leaseBindings.length, 2, 'one selection per lease');
    assert.ok(contexts.length >= 3, 'verified once by the cell, then asked by each lease');
    for (const ctx of contexts) assert.equal(ctx, made[0].ctx, 'every checked run is asked of the hookup\'s own context');
  } finally {
    try { await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); }
  }
});
