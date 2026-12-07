'use strict';
// A build root's witness (engine/tests/helpers/build-host-for-test.js) over a loopback Dataverse, for the tests that state what
// the root does with each composed part. Nothing leaves the machine: the write root is pinned to a 127.0.0.1 origin.

const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { makers: PRODUCTION } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { createBuildHostForTest } = require('../../../engine/tests/helpers/build-host-for-test.js');
const { makeTempDir } = require('./temp-dirs.js');
const { evidencedBuildRoot, serve } = require('./write-root-probe.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-witness';
// The Power Apps source is given only when a test reserves the connectivity role: the compat connection is made from it.
const sources = (connectivity) => ({
  dataverse: { audience: 'dataverse', getToken: () => TOKEN },
  // The compat connection's GET: a Power Apps read is answered with an empty page and never leaves the process.
  ...(connectivity ? { powerapps: { audience: 'powerapps', get: async () => ({ status: 200, headers: {}, body: { value: [] } }) } } : {}),
});
const SPEC = Object.freeze({ schemaVersion: 2, solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Lease Root' } });
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
// Dataverse over loopback: the solution table's metadata (the SDK resolves a table's set before reading it), else an empty page.
const answer = (s) => (/EntityDefinitions\(LogicalName='solution'\)/.test(s.path)
  ? { status: 200, body: { EntitySetName: 'solutions', LogicalName: 'solution', PrimaryIdAttribute: 'solutionid' } }
  : { status: 200, body: { value: [] } });
const reads = (server) => server.seen.filter((s) => /\/solutions/.test(s.path)).length;

// The terminal part's managed feature runner for a test that runs no managed attempt: a call is a failure the test would see.
const noManagedRun = () => Promise.reject(new Error('no managed attempt is run in this test'));

// The terminal part's protected hookup maker for a test that makes no hookup: a call is a failure the test would see.
const noHookup = () => { throw new Error('no protected hookup is made in this test'); };

// The terminal part's test-owned members: the value POST over the session it is handed, factories that classify nothing, a
// managed feature runner no attempt reaches, a hookup maker no build calls, the production plain creation port's maker (the
// pass-through port, which sends nothing itself) and an ordinary registration check that admits nothing.
const TERMINAL = Object.freeze({
  postValue: (dataverse, planned) => dataverse.post(planned.url, planned.body), deleteCode: 'configuration-protected-removal-unsupported',
  classifierFor: () => () => null, acceptValueResult: () => () => true, runManagedFeature: noManagedRun, protectedConfigurationFor: noHookup,
  plainCreates: () => Object.freeze(createPassthroughCreates()), consumeOrdinaryClaim: () => false,
});

// The readers part's dry create maker for a test that works out no create: made per lease as the root mints it, sending nothing;
// a call is a failure the test would see.
const noDryCreate = () => () => Promise.reject(new Error('no create is worked out in this test'));
// The readers part's root reads for a test that proves no edit's row, checks no local draft and reclaims no workflow activation:
// a call is a failure the test would see (the reclaim's maker throws inside the lease's task, so its operation rejects). Spread
// beside the other reader makers.
const noRootReads = Object.freeze({
  exactRow: () => Promise.reject(new Error('no row is proved in this test')),
  localDraft: () => Promise.reject(new Error('no local draft is checked in this test')),
  workflowReclaim: () => { throw new Error('no workflow activation is reclaimed in this test'); },
});

// The six lease families, in the order the root asks their makers.
const FAMILIES = Object.freeze(['configuration', 'managed', 'workflow', 'publication', 'theme', 'plain']);
// A member no test runs: the default ports are shapes for the root to check and seal, not a family's work.
const unwired = (what) => () => { throw new Error(`${what} is not wired in this witness`); };
// Each family's default port, fresh per call and frozen at every level: exactly the members the root checks for that family.
const RESULTS = Object.freeze({
  configuration: () => Object.freeze({
    run: unwired('run'), claimValue: unwired('claimValue'), valueWrite: unwired('valueWrite'),
    creates: Object.freeze({ run: unwired('creates.run') }), edits: Object.freeze({ run: unwired('edits.run') }),
  }),
  managed: () => Object.freeze({ set: unwired('set'), creates: Object.freeze({ run: unwired('creates.run') }) }),
  workflow: () => Object.freeze({ effect: unwired('effect'), bindStore: unwired('bindStore') }),
  publication: () => Object.freeze(unwired('publication')),
  theme: () => Object.freeze({ open: unwired('open') }),
  plain: () => Object.freeze({
    provision: Object.freeze({
      dataverse: Object.freeze({ get: unwired('get'), getAbsolute: unwired('getAbsolute'), apiUrl: unwired('apiUrl') }),
      createWebResource: unwired('createWebResource'), updateWebResource: unwired('updateWebResource'),
    }),
  }),
});
// What a family left out answers: its default port, or, for a family whose port the root builds itself (the managed one projects the
// root's set and creation port), the production maker, which answers that port as handed.
const DEFAULTS = Object.freeze({ ...RESULTS, publication: PRODUCTION.publication, plain: PRODUCTION.plain, managed: PRODUCTION.managed });

/**
 * A witness host over a loopback Dataverse, made and answered. `makers` overrides any of the six family makers, each called as
 * `(input, n)` with `n` counting that family's calls; a family left out answers its default (DEFAULTS). Every maker's calls (and their
 * order), inputs and results are counted per family. `seal` counts its calls and records what it was handed. `readers` and `connections` are composed only when given; `writeRootExtra` is merged into the write root's parts
 * (its publication barrier); `roles` are the input's reservations. `factory` is the witness factory unless a test makes the production
 * host over the same parts. `terminal` is the terminal part, required of both factories. `managed` is the input's protected eligibility.
 * `serverAnswer` answers the loopback Dataverse in place of the empty one (a test's fake page service, say). `workflow` is the input's workflow mode.
 * `configuration` is the input's protected configuration carrier (absent unless given).
 * `workspaceDir` is the input's durable workspace: a fresh folder unless given (a rerun over one maker workspace keeps it).
 */
async function witness({
  makers = {}, whoAmI = { status: 200, data: {} }, sealThrows = false, bases = makeBuildBases,
  readers, connections, writeRootExtra = {}, roles = {},   factory = createBuildHostForTest, terminal = TERMINAL, managed = false,
  serverAnswer = answer, workflow = 'off', configuration, workspaceDir: kept = null,
} = {}) {
  const server = await serve(serverAnswer);
  const perFamily = (value) => Object.fromEntries(FAMILIES.map((f) => [f, value()]));
  const counts = { makers: perFamily(() => 0), order: [], receivers: [], inputs: perFamily(() => []), answered: perFamily(() => []), seal: 0, sealed: [], writeRoots: [] };
  const counted = Object.fromEntries(FAMILIES.map((f) => [f, function counted(given) {
    counts.makers[f] += 1;
    counts.order.push(f);
    counts.receivers.push(this);
    counts.inputs[f].push(given);
    const result = (makers[f] || DEFAULTS[f])(given, counts.makers[f]);
    counts.answered[f].push(result);
    return result;
  }]));
  const reserved = { commandState: false, translationExport: false, connectivity: false, ...roles };
  // A composition the factory refuses throws here; the server opened for it is closed first, so the refusal fails its test rather
  // than leaving the run waiting on an open socket.
  let host;
  try {
    host = factory({
      makers: counted,
      writeRoot: () => {
        const { parts } = evidencedBuildRoot(server.origin, sources(reserved.connectivity), { extra: writeRootExtra });
        counts.writeRoots.push(parts);
        return parts;
      },
      bases,
      terminal,
      ...(readers ? { readers } : {}),
      ...(connections ? { connections } : {}),
    });
  } catch (error) {
    await server.close();
    throw error;
  }
  const workspaceDir = kept || makeTempDir('ma-build-root-witness-');
  const input = {
    route: 'engine', env: server.origin, spec: SPEC, workspaceDir, authoringLanguageCode: 1033, throttle: Object.freeze({}), persistent: true,
    apply: true, previewPush: false, roles: reserved, workflow, managed, ...(configuration ? { configuration } : {}),
    seal: (ops, ref) => { counts.seal += 1; if (sealThrows) throw new Error('not sealed'); const sealed = Object.freeze({ sealedFor: counts.seal }); counts.sealed.push({ ops, ref, sealed }); return sealed; },
    bootstrap: Object.freeze({ whoAmI: async () => whoAmI, provisionedLanguages: async () => null }),
  };
  // A refused make is answered, not thrown, so the caller still holds the server to close.
  let built;
  let error = null;
  try { built = await host.make(input); } catch (e) { error = e; }
  if (error && !error.code) { await server.close(); throw error; }
  return { server, built, error, counts, workspaceDir, host, input };
}

// Every value reachable from the given roots (the build, a lease, a port the root hands out), walked by own property and by
// prototype (getters are not run).
function reachable(...roots) {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const value = stack.pop();
    if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) continue;
    seen.add(value);
    stack.push(Object.getPrototypeOf(value));
    for (const key of Reflect.ownKeys(value)) {
      const d = Object.getOwnPropertyDescriptor(value, key);
      if (d && 'value' in d) stack.push(d.value);
    }
  }
  return seen;
}

module.exports = { witness, RESULTS, DEFAULTS, FAMILIES, failure, reads, answer, reachable, SPEC, TERMINAL, noDryCreate, noRootReads, noManagedRun };
