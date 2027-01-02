'use strict'; // @test area=build layer=unit kind=behaviour
// What a family's `apply` is handed on the engine route (engine/build/managed-lifecycle.js), through the physical port: the
// projection is chosen by where the runner was minted (a base selection, or a workspace scope and its purpose) and by the attempt
// the store holds claimed under the apply's own window — never by the family name the caller wrote. A workflow family (a
// business rule, a business process flow) on a base selection is handed its keyed facet as before; a stable view's or chart's on a
// base selection, sealed over its create port, is handed for a new root its create acknowledgement (stable-create-ack-facet.test.js);
// a declared dashboard's on its dashboard scope, for a new root, its receipt (dashboard-receipt-facet.test.js); every other apply
// is handed its one argument, so no family-facing facet reaches a family it was not made for.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { grantLease, settled, MAIN, H, BASES } = require('../helpers/epoch-grant-lease.js');

const KIND = Object.freeze({ form: 'form', view: 'view', chart: 'chart', dashboard: 'dashboard', rule: 'business-rule', bpf: 'bpf' });
const WORKFLOW = new Set(['rule', 'bpf']);
const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
const KEYED = ['store', 'effect'];
const KEYED_STORE = ['readGroup', 'noteSaved', 'recordWorkflowEffect', 'recordFulfilledEffect', 'confirmEffect', 'noteEffectOutcome'];
const STABLE = new Set(['view', 'chart']);
// A stable runner's apply, sealed over a stand-in create port as the stable create port is bound: `apply` is what it runs.
const sealOver = (apply) => (bind) => { bind({ run: async () => ({ outcome: 'saved' }), protects: () => true }); return apply; };

// A stand-in feature of `family` for one new root: its plan's root is the kind its family's group binds, a publishing family's
// publication is owed, and `apply` is given.
function featureOf(ctx, family, extra = {}) {
  const kind = KIND[family];
  const key = family === 'dashboard' ? 'main' : 'account/main';
  const scope = family === 'dashboard' ? { type: 'dashboard', id: MAIN } : ACCOUNT;
  const publishing = !WORKFLOW.has(family);
  return ctx.feature({
    family, key, knownScopes: publishing ? [scope] : [],
    plan: async () => ({
      root: { kind, key, id: MAIN },
      expected: { proofVersion: 1, proofSchema: `${kind}-v1`, rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] },
      declarationSha256: H('e'),
      ...(publishing ? { publication: { scope, state: 'owed' } } : {}),
    }),
    ...extra,
  });
}
// The runner a family is handed: a base's, or a workspace scope's of `purpose` (its first workspace, the provision base).
function runnerOf(ctx, purpose) {
  if (purpose === 'base') return ctx.runFeature;
  const scope = ctx.lc.workspaces({ purpose, operation: 'build', base: 'provision' });
  scope.register(Object.freeze({}), BASES.provision);
  return scope.runFeature;
}
const shapeOf = (args) => (args.length === 1 ? 'one argument' : {
  n: args.length, keyed: Reflect.ownKeys(args[1]), ...(args[1].store ? { store: Reflect.ownKeys(args[1].store) } : {}),
});

test('a form apply is handed its one argument, a view\'s or chart\'s its create acknowledgement, a dashboard\'s on its dashboard scope its receipt; a rule\'s or a process flow\'s apply on a base selection its keyed facet, and on a workspace scope its one argument', async () => {
  const seen = {};
  const cases = [['form', 'base'], ['view', 'base'], ['chart', 'base'], ['dashboard', 'dashboard'], ['dashboard', 'base'], ['rule', 'base'], ['bpf', 'base'], ['rule', 'dashboard'], ['form', 'dashboard']];
  for (const [family, purpose] of cases) {
    await grantLease(async (ctx) => {
      const apply = async (...args) => { seen[`${family} on ${purpose}`] = shapeOf(args); return { sent: true }; };
      await settled(runnerOf(ctx, purpose)(featureOf(ctx, family, STABLE.has(family) && purpose === 'base' ? { sealApply: sealOver(apply) } : { apply })));
    });
  }
  const keyed = { n: 2, keyed: KEYED, store: KEYED_STORE };
  const acknowledging = { n: 2, keyed: ['acknowledgeFailedCreate'] };
  assert.deepEqual(seen, {
    'form on base': 'one argument', 'view on base': acknowledging, 'chart on base': acknowledging,
    'dashboard on dashboard': { n: 2, keyed: ['prepareDashboardReceipt'] }, 'dashboard on base': 'one argument',
    'rule on base': keyed, 'bpf on base': keyed, 'rule on dashboard': 'one argument', 'form on dashboard': 'one argument',
  });
});

// A caller whose family answers one name to the lifecycle and another to the attempt it claims: the claim is what the store holds,
// so the facet the caller's first answer would earn is not handed — the apply is refused before it runs, and nothing is sent.
test('a family named one way to the runner and claimed as another is refused before its apply runs: the projection follows the claim, not the caller\'s name', async () => {
  const r = {};
  for (const [told, claimed] of [['rule', 'view'], ['view', 'rule'], ['form', 'rule']]) {
    await grantLease(async (ctx) => {
      let reads = 0;
      let ran = false;
      const apply = async () => { ran = true; return { sent: true }; };
      const feature = featureOf(ctx, claimed, { apply, sealApply: sealOver(apply) });
      Object.defineProperty(feature, 'family', { enumerable: true, get: () => (reads++ === 0 ? told : claimed) });
      const status = await settled(ctx.runFeature(feature));
      r[`${told} as ${claimed}`] = { status, ran, sent: ctx.seen.length };
    });
  }
  const no = { status: TERMINAL_CODES.REFUSED, ran: false, sent: 0 };
  assert.deepEqual(r, { 'rule as view': no, 'view as rule': no, 'form as rule': no });
});
