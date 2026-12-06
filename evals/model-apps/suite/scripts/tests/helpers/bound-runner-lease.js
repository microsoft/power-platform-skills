'use strict';
// One build lease for a managed family's settle on the engine route, as the build root makes it: the REAL runManagedFeature
// over the REAL lease publication (engine/build/apply-lease-ports.js), the managed lifecycle (engine/build/managed-lifecycle.js), the
// build dispatch and the binding store, on a write root over the memory host. The lifecycle's `runManagedFeature` records the
// arguments a family's settle handed it and runs the real one; for the families named in `replaced`, the family's resolve /
// plan / apply / prove and membership are replaced by `drive.parts` (`apply` sends one change through the run's view), since
// what is pinned is which runner, selection and keys a settle hands the attempt, not what it writes. `drive.beforePreflight`
// runs inside the attempt's preflight, before the family's own.
const assert = require('node:assert/strict');
const { createManagedLifecycle } = require('../../../../../../plugins/model-apps/engine/build/managed-lifecycle.js');
const { createLeasePublication } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { makeTempDir } = require('./temp-dirs.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const D = require('./gate-pairs-dispatch.js');
const S = require('./request-scope-scenarios.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const FP = environmentFingerprint(ENV);
const H = (c) => c.repeat(64);
const ID = '33333333-3333-4333-8333-333333333333';
const ACCOUNTS = '/api/data/v9.2/accounts';
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null };
const NO_EFFECTS = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
// The source workspace: the provision SDK a dashboard scope opens over, also the lease's provision base.
const SOURCE = Object.freeze({ dataverse: Object.freeze({ instanceUrl: ENV, httpClient: Object.freeze({}) }) });
const BASES = Object.freeze({ provision: SOURCE, sdk: Object.freeze({ name: 'sdk' }) });
const NAMES = ['markSending', 'noteAttemptDispatch', 'noteSaved', 'commitGroup'];
const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}`), { phase, code, cause });
const errorOf = async (p) => { try { await p; } catch (e) { return e; } return null; };
const codesOf = (e) => { const out = []; for (let x = e; x && out.length < 6; x = x.cause) out.push(x.code); return out; };
const settled = (p) => Promise.resolve(p).then((r) => (r && r.status) || r, (e) => e.code || `${e.name}: ${e.message}`);

// The trivial parts of an attempt of `family`/`key` on row `id`: one POST through the run's view in `apply`.
function parts(trace, post, [family, key, id], { tag = '' } = {}) {
  const scope = family === 'dashboard' ? { type: 'dashboard', id } : { type: 'table', table: 'account' };
  return {
    resolve: async () => ({}),
    plan: async () => ({ root: { kind: family, key, id }, expected: { proofVersion: 1, proofSchema: `${family}-v1`, rootId: id, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] }, declarationSha256: H('e'), publication: { scope, state: 'owed' } }),
    apply: async () => { trace.push(`${tag}apply`); trace.push(`${tag}POST ${await post()}`); return { sent: true }; },
    prove: async () => {
      trace.push(`${tag}prove`);
      return {
        savedProof: { savedSha256: H('1') }, acknowledgedRoot: true, proof: PROOF, consumerState: family === 'dashboard' ? { declaration: {} } : { declaration: {}, children: {}, proofSchema: 'form-v1' },
        records: [{ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind: family, key, id, intentSha256: H('a'), origin: 'created' }],
        publication: { scope, state: 'owed', desiredSha256: H('d'), dispatchToken: null },
      };
    },
    ensureMembership: async () => undefined,
  };
}

async function lease(body, { replaced = ['dashboard'] } = {}) {
  const host = createMemoryHost({ credentials: 'engine' });
  const attempts = [];
  const binding = offerBinding();
  const port = { ...host.ports.http, send: (call) => { binding.offerOf(call); attempts.push(call.method); return host.ports.http.send(call); } };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === S.ORG ? S.ORG : null),
    target: S.ORG, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => [], offers: binding.offers };
  const root = createWriteRoot({ transport, evidence, effects: NO_EFFECTS, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => 'bound-runner-token-0123456789abcdef' } } });
  root.connect('dataverse');
  const top = root.views();
  const trace = [];
  const takes = [];
  const seen = [];
  const tokens = [];
  const marks = [];
  const barrier = createPublicationBarrier();
  const real = openManagedContext({ workspaceDir: makeTempDir('bound-runner-'), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier }).store;
  const store = new Proxy(real, {
    get(t, k) {
      const v = Reflect.get(t, k, t);
      if (typeof v !== 'function') return v;
      if (!NAMES.includes(k)) return v.bind(t);
      return (...a) => { trace.push(k); if (k === 'markSending') marks.push(a[2]); const r = v.apply(t, a); tokens.push(`${k}:${String(a[0]).slice(-8)}${k === 'markSending' ? `@${r && r.epoch}` : ''}`); return r; };
    },
  });
  // The run's barrier as the build hands it to the settle: its releases are traced.
  const runBarrier = new Proxy(barrier, { get: (t, k) => (k === 'release' ? (tok) => { trace.push('release'); return t.release(tok); } : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
  const post = (status = 204) => { host.http.expect({ method: 'POST', path: ACCOUNTS, anyBody: true, reply: { status } }); return settled(top.dataverse.post(`${S.ORG}${ACCOUNTS}`, { name: 'a' })); };
  const drive = { parts: (args) => parts(trace, post, [args.family, args.key, ID]), beforePreflight: async () => undefined };
  try {
    await top.withScope(root.run.attempt(), async (view) => {
      const lp = createLeasePublication({ run: root.run, store: () => store, live: () => true, from: view, bases: BASES });
      const takeOwner = (pub, sel) => {
        takes.push(sel);
        const owner = lp.takeOwner(pub, sel);
        return {
          window: (...a) => { trace.push('window'); return owner.window(...a); },
          commit: (h, fn) => { trace.push('owner.commit'); return owner.commit(h, fn); },
          endCommitted: (h) => { trace.push('owner.endCommitted'); return owner.endCommitted(h); },
        };
      };
      const runner = (args) => {
        seen.push(args);
        const { preflight } = args;
        return runManagedFeature({ ...args, ...(replaced.includes(args.family) ? { ...drive.parts(args), beforeCommit: undefined } : {}), preflight: async (...a) => { await drive.beforePreflight(); return preflight(...a); } });
      };
      const lc = createManagedLifecycle({ ...lp, takeOwner, store: () => store, live: () => true, bases: BASES, operation: 'build', runManagedFeature: runner });
      await body({ lc, lp, drive, trace, takes, seen, attempts, store, runBarrier, post, tokens, marks });
    });
  } finally {
    assert.equal((await root.end()).status, 'ok');
  }
  host.assertDone();
}

module.exports = { lease, parts, halt, errorOf, codesOf, H, ID, APP, FP, SOURCE };
