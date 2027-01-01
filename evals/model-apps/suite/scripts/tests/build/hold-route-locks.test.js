'use strict'; // @test area=build layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Locks on the exact-epoch hold (host/managed-epoch-hold.js through engine/gates/epoch-hold.js) that a change granting a managed
// attempt's late sends must leave as they are:
//   - today's (ambient) route never asks a store to hold an epoch: its attempt is counted by the ambient send observer, and its
//     sends are never fenced, so a grant can change nothing there; nor does it load the engine route's lifecycle, build
//     dispatch or lease ports, where every family-facing facet lives;
//   - a fence with no grant reaches the store's `holdEpoch` as exactly three arguments, as before grants existed;
//   - a workflow family's keyed apply facet keeps its members, order and arity;
//   - the assertions that prove the strict hold refuses a late send (a trailing window after a failed commit, another run's
//     claim, an attempt no longer sending), the keyed facet's shape, both grant matchers and the witness key rule stay word
//     for word as they are: a grant that made one of them pass by editing it would hide the very refusal it must keep.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { runManagedFeature, createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { holdThrough } = require('../../../../../../plugins/model-apps/engine/gates/epoch-hold.js');
const { grantLease, settled } = require('../helpers/epoch-grant-lease.js');
const { checkBuildRouteEdges, BUILD_ROUTE_SELECTION, BUILD_ROUTE_SITES } = require('../helpers/architecture.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const H = (c) => c.repeat(64);
const MAIN = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = { type: 'table', table: 'account' };
const KEY = 'account/main';
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null };
const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}`), { phase, code, cause });

test('today\'s route: an ambient managed attempt that sends in its window and again from its membership step asks the store to hold no epoch', async () => {
  const barrier = createPublicationBarrier();
  const real = openManagedContext({ workspaceDir: makeTempDir('hold-route-'), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier }).store;
  const asked = [];
  const store = new Proxy(real, { get(t, k) { if (k === 'holdEpoch') asked.push(k); const v = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v; } });
  const observer = createAttemptSendObserver();
  const sent = [];
  const send = observer.wrap(async (req) => { sent.push(req.method); return { statusCode: 204, headers: {}, body: '' }; });
  const post = () => send({ method: 'POST', url: `${ENV}/api/data/v9.2/accounts`, headers: {}, body: '{}' });
  await runManagedFeature({
    phase: 'forms', family: 'form', key: KEY, knownScopes: [ACCOUNT], knownIds: [MAIN], halt, store, barrier, sendObserver: observer,
    preflight: async () => undefined,
    resolve: async () => ({}),
    plan: async () => ({ root: { kind: 'form', key: KEY, id: MAIN }, expected: { proofVersion: 1, proofSchema: 'form-v1', rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] }, declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } }),
    apply: async () => { await post(); return { sent: true }; },
    prove: async () => ({
      savedProof: { savedSha256: H('1') }, acknowledgedRoot: true, proof: PROOF, consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' },
      records: [{ formatVersion: 1, appUniqueName: APP, environmentFingerprint: environmentFingerprint(ENV), kind: 'form', key: KEY, id: MAIN, intentSha256: H('a'), origin: 'created' }],
      publication: { scope: ACCOUNT, state: 'owed', desiredSha256: H('d'), dispatchToken: null },
    }),
    ensureMembership: async (...args) => { assert.equal(args.length, 1, 'the membership step is handed its one argument'); await post(); },
  });
  assert.deepEqual(sent, ['POST', 'POST'], 'both sends left');
  assert.equal(real.snapshot().envelope.attempts.length, 0, 'committed');
  assert.deepEqual(asked, [], 'no epoch was held');
});

test('a fence with no grant is held through the store\'s holdEpoch with exactly the token, the epoch and the hand-off', () => {
  const calls = [];
  const store = { holdEpoch(...args) { calls.push(args); return args[2](); } };
  assert.equal(holdThrough([{ store, token: 't', epoch: 1 }, { store, token: 't', epoch: null }], (why) => new Error(why), () => 'sent'), 'sent');
  assert.deepEqual(calls.map((a) => [a.length, a[0], a[1], typeof a[2]]), [[3, 't', 1, 'function'], [3, 't', null, 'function']]);
});

// Today's route must never load the engine route's managed lifecycle, its build dispatch or its lease ports: what they hand a
// family (a keyed facet, a receipt, a window record) exists only on a build lease, so nothing added there can reach a build
// that runs as today. Read off the source, not off one run. The build command reaches the engine route only through the one
// lazy edge (its host selection's `engine` callback, which requires the engine host, whose `make` requires the root), checked
// site by site first; with that one edge cut, every production module (tests excluded) that requires one of them, directly or
// through others, must be one of the engine route's own or the engine host, and the engine host is the one module that requires
// the build root.
const PLUGIN = path.join(PLUGIN_ROOT);
const ENGINE_ONLY = ['engine/gates/build-dispatch.js', 'engine/build/managed-lifecycle.js', 'engine/build/apply-lease-ports.js'];
// The root's and its leases' rules are made over a host by the Node binding at each path the plugin always loaded: both are listed.
const ENGINE_ROUTE = [...ENGINE_ONLY, 'scripts/host/build-root-leases.js', 'engine/build/apply-root-leases.js', 'scripts/host/build-root.js', 'engine/build/apply-root.js', 'scripts/host/engine-build-host.js'].sort();
function requireGraph() {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'tests' && e.name !== 'node_modules') walk(p); } else if (/\.c?js$/.test(e.name)) files.push(p);
    }
  };
  for (const d of ['scripts', 'engine', 'hooks']) walk(path.join(PLUGIN, d));
  // A relative require as the modules write one: require('./x.js'), require('../lib/x') or a folder's index.
  const RE = /require\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;
  const graph = new Map();
  for (const f of files) {
    const out = new Set();
    for (const m of fs.readFileSync(f, 'utf8').matchAll(RE)) {
      let t = path.resolve(path.dirname(f), m[2]);
      if (!fs.existsSync(t) && fs.existsSync(`${t}.js`)) t = `${t}.js`;
      else if (fs.existsSync(t) && fs.statSync(t).isDirectory()) t = path.join(t, 'index.js');
      out.add(t);
    }
    graph.set(f, out);
  }
  return graph;
}
const rel = (f) => path.relative(PLUGIN, f).split(path.sep).join('/');

test('today\'s route loads none of the engine route\'s lifecycle, build dispatch or lease ports: only the engine route\'s own modules and the engine host require them once the one engine edge is cut, and only the engine host requires the build root', () => {
  assert.deepEqual(checkBuildRouteEdges().failures, [], 'the engine edge is the one selection site and the engine host\'s make');
  const graph = requireGraph();
  assert.ok(graph.size > 300, 'the production modules were read');
  const root = path.join(PLUGIN, 'scripts/host/build-root.js');
  assert.deepEqual([...graph].filter(([, deps]) => deps.has(root)).map(([f]) => rel(f)), [BUILD_ROUTE_SELECTION.target], 'the engine host alone requires the root');
  assert.ok(graph.get(path.join(PLUGIN, BUILD_ROUTE_SELECTION.importer)).delete(path.join(PLUGIN, BUILD_ROUTE_SELECTION.target)), 'the selection edge is cut');
  // The Node engine host's app.build reaches the engine host by its own sanctioned edge (helpers/architecture.js BUILD_ROUTE_SITES
  // `node-apply`), never through the build command: cut it too, and nothing else reaches the engine route.
  const nodeApply = BUILD_ROUTE_SITES.find((s) => s.site === 'node-apply');
  assert.ok(graph.get(path.join(PLUGIN, nodeApply.importer)).delete(path.join(PLUGIN, nodeApply.target)), 'the Node engine host\'s apply edge is cut');
  // The apply the command line makes itself loads the leases beside its sign-in (build-model-app.js LOADED_BESIDE_SIGN_IN), which it takes on the engine route
  // only: that edge is cut by its name, and it has to be there.
  assert.ok(graph.get(path.join(PLUGIN, BUILD_ROUTE_SELECTION.importer)).delete(path.join(PLUGIN, 'scripts/host/build-root-leases.js')), 'the edge that loads the leases beside the sign-in is cut');
  const reach = new Set(ENGINE_ONLY.map((f) => path.join(PLUGIN, f)));
  for (let grew = true; grew;) {
    grew = false;
    for (const [f, deps] of graph) if (!reach.has(f) && [...deps].some((d) => reach.has(d))) { reach.add(f); grew = true; }
  }
  assert.deepEqual([...reach].map(rel).sort(), ENGINE_ROUTE);
});

// The keyed apply facet a workflow family's apply is handed on its base selection stays exactly as it is: its two members,
// the six store members in order, each member's arity, all frozen — a family-facing facet added for another family must not
// reshape it.
test('a rule\'s and a business process flow\'s apply on a base selection is handed the keyed facet as it stands: two arguments, the same members, order and arity', async () => {
  const seen = {};
  for (const [family, kind] of [['rule', 'business-rule'], ['bpf', 'bpf']]) {
    await grantLease(async (ctx) => {
      await settled(ctx.runFeature(ctx.feature({
        family, key: KEY, knownScopes: [],
        plan: async () => ({ root: { kind, key: KEY, id: MAIN }, expected: { proofVersion: 1, proofSchema: `${kind}/declared-1`, rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] }, declarationSha256: H('e') }),
        apply: async function apply(...args) {
          const [, keyed] = args;
          const arity = (o) => Reflect.ownKeys(o).map((k) => `${String(k)}/${typeof o[k] === 'function' ? o[k].length : typeof o[k]}`);
          seen[family] = { n: args.length, keyed: arity(keyed), store: arity(keyed.store), frozen: Object.isFrozen(keyed) && Object.isFrozen(keyed.store) };
          return { sent: true };
        },
      })));
    });
  }
  const want = { n: 2, keyed: ['store/object', 'effect/2'], store: ['readGroup/2', 'noteSaved/2', 'recordWorkflowEffect/1', 'recordFulfilledEffect/2', 'confirmEffect/2', 'noteEffectOutcome/2'], frozen: true };
  assert.deepEqual(seen, { rule: want, bpf: want });
});

// Each pinned test, found by the start of its title, from that line to its closing `});`, hashed as it stands.
const PINS = [
  ['engine-core/managed-owner-window.test.js', 'with the owner half, a commit that fails leaves the window trailing', 'a45abf73'],
  ['build/build-managed-lifecycle.test.js', 'a failed durable commit leaves the window trailing', '2e62ff1f'],
  ['engine-core/managed-epoch-hold.test.js', 'another run\\\'s claim since the mark', 'b536de19'],
  // The keyed facet's shape, both matchers of a grant and the witness key rule.
  ['engine-core/epoch-grant-activation.test.js', 'through the apply\\\'s keyed facet, its own state effect PATCHes its row once', '691bed6d'],
  ['engine-core/epoch-grant-activation.test.js', 'the matcher grants only an armed, unended window\\\'s own state effect', 'df7e9048'],
  ['engine-core/epoch-grant-membership.test.js', 'the membership matcher grants only its window\\\'s own scope', 'bb613c7d'],
  ['engine-core/managed-epoch-witness.test.js', 'the witness is the claiming key\\\'s', '6a91265c'],
];
const blockOf = (file, title) => {
  const lines = fs.readFileSync(path.join(SORTED_TESTS_DIR, file), 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`test('${title}`));
  assert.ok(start >= 0, `${file}: ${title}`);
  const end = lines.indexOf('});', start);
  return lines.slice(start, end + 1).join('\n');
};

test('the strict hold\'s refusals stay pinned as they stand: the failed-commit pair and the store\'s refusal of another epoch', () => {
  for (const [file, title, sha] of PINS) {
    assert.equal(crypto.createHash('sha256').update(blockOf(file, title)).digest('hex').slice(0, 8), sha, `${file}: "${title}" is unchanged`);
  }
});
