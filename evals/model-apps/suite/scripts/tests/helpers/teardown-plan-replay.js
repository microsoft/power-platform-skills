'use strict';
// app.teardown.plan REPLAYED FROM THE COMMAND LINE'S OWN PLAN, for the proofs that hold the registered operation to it
// (scripts/tests/teardown/teardown-plan-engine.test.js, strict-teardown-plan.test.js, and the app.teardown.plan row of the engine parity eval).
//
//   recordPlan(name, { root })   one case of the plan's differential oracle (teardown-plan-oracle.js CASES), run IN PROCESS: the
//                                kitchen-sink app built into the stateful fake environment (the oracle's seeded GUIDs, so every
//                                label is the one its golden recorded), the case's environment change, the case's workspace made
//                                beside a spec as the maker has it, and then the command line's own dry run (teardown-model-app.js
//                                teardownModelApp, apply off) over the production client: every request in order with its answer,
//                                the lines it printed, and its result. Its files go under `root`, the caller's to remove.
//                                `spec(spec)`, when given, changes the spec the plan is run with, after the case's own change;
//                                `workspace(built, ws)`, when given, makes the workspace instead of the case (a corpus of its own).
//                                `fault(sent, index)`, when given, is asked before each request of the dry run is sent, with the
//                                number of requests answered so far, and may answer it instead (a failure the client then retries
//                                or reports); a request it answers is not recorded. `clientDeps` go to the production client
//                                (lifecycle-harness.js observer.clientDeps). `environment(org)`, when given, is the environment change
//                                instead of the case's. `serve(sent, served)`, when given, answers each request of the dry run and IS
//                                recorded: `served(sent)` is the environment's own answer (a case that has the service page, refuse or say
//                                something the fake does not, and the follow-ups it then gets). `builds`, when given (planBuilds), is
//                                where the built environment comes from instead of a build of the case's own.
//   planBuilds(root)             the builds a test file's cases share, one per environment change (see there).
//   runPlanInNode(answering, recorded, { diagnostics, ports, records, onWarning })
//                                the registered operation, `require`d in Node, over the vendored core loaded in Node, handed the
//                                case's spec and a READ-ONLY records port over the case's workspace (scripts/host/node/
//                                records-reader.js — the Node adapter a command line will hand it); `records(port)`, when given,
//                                answers the records port instead (a case that acts at its boundary wraps it).
//   runPlanInStrictRealm(answering, recorded)  the engine BUNDLE in the strict engine realm, the SDK core in a realm of its own.
//   wire(url)                    a recorded request's URL as it left the process (its query encoded as the HTTP client encodes it).
// `answering` is app-read-replay.js hostAnswering over the recording: ONE GLOBAL ORDER, so the n-th request the operation sends must
// be the n-th the command line sent — method, URL, body and every header but the token — or it is refused unsent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const download = require('./download-oracle.js'); // seeds the GUID stream before the fakes load (see there)
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('./lifecycle-harness.js');
const { CASES } = require('./teardown-plan-oracle.js');
const { ORG, sharedEngine, PLUGIN_VERSION } = require('./app-read-replay.js');
const { sdkRealm, settleThenJudge } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { createSdkAdapter } = require('../../../engine/tests/helpers/sdk-marshalling-adapter.js');
const { createNodeRecordReader } = require('../../../../../../plugins/model-apps/scripts/host/node/records-reader.js');
const { migrateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');

const OP = 'app.teardown.plan';

// A request as it left the process: the transport the in-process plan is recorded at sees the URL before the HTTP client encodes the
// query's quotes and spaces, e.g. `$filter=name eq 'x'` → `$filter=name%20eq%20%27x%27` (a path's `LogicalName='x'` is left as is).
const wire = (url) => { const at = url.indexOf('?'); return at < 0 ? url : `${url.slice(0, at + 1)}${url.slice(at + 1).replace(/ /g, '%20').replace(/'/g, '%27')}`; };

async function recordPlan(name, { root, spec: specOf = null, workspace: workspaceOf = null, fault = null, clientDeps = null, environment = null, serve = null, builds = null }) {
  const def = CASES[name];
  assert.ok(def, `no plan oracle case '${name}'`);
  const change = environment || def.environment || null;
  let exchanges = null;
  let answers = null;
  const observer = {
    ...(clientDeps ? { clientDeps } : {}),
    transport: (request) => async (sent) => {
      const faulted = exchanges && fault ? fault(sent, exchanges.length) : null;
      if (faulted) return faulted;
      const served = (req) => (answers ? answers(req) : request(req));
      const answer = serve && exchanges ? await serve(sent, served) : await served(sent);
      if (exchanges) {
        exchanges.push({
          method: sent.method, url: sent.url, headers: { ...sent.headers }, body: sent.body === undefined || sent.body === null ? null : Buffer.from(sent.body),
          status: answer.statusCode, replyHeaders: { ...answer.headers },
          replyBody: Buffer.isBuffer(answer.body) ? Buffer.from(answer.body) : Buffer.from(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), 'utf8'),
        });
      }
      return answer;
    },
  };
  let harness;
  let builtWorkspace;
  if (builds) {
    // One build per environment change, shared by the file's cases (planBuilds); this case's own harness over it, so its client, its
    // transport and its folders are its own. A dry run sends no write, and the GUID stream is put back where the build left it, so the
    // case is planned over what a build of its own would have left (planBuilds says how that is held).
    const shared = await builds.built(change);
    download.restartGuids(shared.guids);
    harness = createLifecycleHarness(shared.org, path.join(root, 'env'), { observer });
    builtWorkspace = shared.workspace;
  } else {
    download.restartGuids();
    const org = createLifecycleOrg({});
    assert.equal(org.origin, ORG);
    harness = createLifecycleHarness(org, path.join(root, 'env'), { observer });
    const built = await harness.build(kitchenSinkSpec());
    assert.ok(built.result && built.result.ok, `the app is built: ${JSON.stringify(built.result && (built.result.steps || built.result))}`);
    download.exchangeDrawn(org, appUniqueName(kitchenSinkSpec()));
    if (change) change(org);
    builtWorkspace = harness.workspaceDir;
  }
  const app = path.join(root, 'case', 'app');
  fs.mkdirSync(app, { recursive: true });
  const workspace = path.join(app, '.maker-workspace');
  try {
    (workspaceOf || def.workspace)({ workspace: builtWorkspace }, workspace);
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES')) return { skipped: `the case's workspace cannot be made here (${error.code})` };
    throw error;
  }
  // `specOf`, when given, changes the spec the plan is run with (a test plants markers in its names), after the case's own change.
  const cased = def.spec ? def.spec(kitchenSinkSpec()) : kitchenSinkSpec();
  const raw = specOf ? specOf(cased) : cased;
  // The command line migrates what it read (teardown-model-app.js main) before the dry run; the operation is handed what was read.
  const spec = migrateAppSpec(JSON.parse(JSON.stringify(raw)));
  if (def.answers) answers = def.answers();
  exchanges = [];
  // `log`: each line the command line printed to stderr (cliEmit's phases and steps, and the warnings), in order.
  const { result, log } = await harness.teardown(spec, { apply: false, workspace });
  const sent = exchanges;
  exchanges = null;
  answers = null;
  // The build is shared only because a dry run changes nothing in the environment: a write that reached it would reach every later case.
  if (builds) for (const x of sent) assert.equal(x.method, 'GET', `a dry run over a shared build sent ${x.method} ${x.url}`);
  return { sent, result, log, spec: raw, workspace, appUnique: appUniqueName(kitchenSinkSpec()) };
}

// planBuilds(root): the builds a test file's cases share (recordPlan's `builds`), one per environment change — the case's own function, by
// identity, so a case whose change is a closure of its own gets a build of its own — each made as recordPlan makes one (the GUID stream
// started again, the kitchen-sink app built, the change made) under `root`, which the caller removes. A case then plans over it with a
// harness of its own. That this is what a build of its own gives is held by teardown-plan-native-differential.test.js (a case on each
// environment change the oracle has, recorded both ways and compared).
function planBuilds(root) {
  const made = new Map();
  return {
    built(change) {
      if (!made.has(change)) {
        made.set(change, (async () => {
          download.restartGuids();
          const org = createLifecycleOrg({});
          assert.equal(org.origin, ORG);
          const harness = createLifecycleHarness(org, path.join(root, `build-${made.size}`, 'env'));
          const built = await harness.build(kitchenSinkSpec());
          assert.ok(built.result && built.result.ok, `the app is built: ${JSON.stringify(built.result && (built.result.steps || built.result))}`);
          download.exchangeDrawn(org, appUniqueName(kitchenSinkSpec()));
          if (change) change(org);
          return { org, workspace: harness.workspaceDir, guids: download.guidPosition() };
        })());
      }
      return made.get(change);
    },
  };
}

const ATTESTATION = Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 });
let nodeCore = null;
function planInvocation(answering, recorded, records) {
  const { host, http } = answering;
  const reader = createNodeRecordReader({ root: recorded.workspace, clock: host.ports.clock });
  return {
    ports: { ...host.ports, http, records: records ? records(reader.port) : reader.port },
    target: ORG, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 8 * 1024 * 1024,
    app: { uniqueName: recorded.appUnique },
  };
}

function runPlanInNode(answering, recorded, { diagnostics, ports: portsOf = null, records = null, onWarning, input = null } = {}) {
  if (!nodeCore) {
    // The Node adapters first, in the order host/sdk-bundle.js loads them.
    require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
    nodeCore = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
  }
  const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
  const invocation = planInvocation(answering, recorded, records);
  invocation.ports.sdk = { core: nodeCore, attestation: ATTESTATION };
  if (portsOf) invocation.ports = portsOf(invocation.ports);
  const warnings = [];
  const engine = createEngine({}, { profile: 'local', ...(diagnostics ? { diagnostics } : {}), services: { url: answering.host.ports.url, facts: { pluginVersion: PLUGIN_VERSION } } });
  return engine.run({ op: OP, input: input || { spec: recorded.spec } }, { invocation, onWarning: (w) => { warnings.push(w); if (onWarning) onWarning(w); } })
    .then((answer) => ({ answer: JSON.parse(JSON.stringify(answer)), warnings }));
}

// The run, IN THE ENGINE REALM (app-read-replay.js driveInEngineRealm, the same membrane), answering JSON text.
async function runPlanInStrictRealm(answering, recorded) {
  const { driveInEngineRealm } = require('./app-read-replay.js');
  const { realm: outer, sdk, scheduler } = sdkRealm();
  const engine = sharedEngine();
  const { host } = answering;
  const invocation = planInvocation(answering, recorded, null);
  const driver = engine.realm.evaluate(`(${driveInEngineRealm.toString()})`, { filename: 'strict-teardown-plan-driver.js', owner: 'driver' });
  const bridged = engine.bridge.toInner({ url: host.ports.url, invocation, pluginVersion: PLUGIN_VERSION });
  const adapter = createSdkAdapter({ realm: engine.realm, bridge: engine.bridge, core: sdk, sdkContext: outer.context });
  const sdkMark = outer.events.length;
  const globalsBefore = outer.newGlobals();
  const answer = JSON.parse(await driver({ engineApi: engine.engineApi, url: bridged.url, invocation: bridged.invocation, pluginVersion: PLUGIN_VERSION, sdkCore: adapter.core })(JSON.stringify({ op: OP, input: { spec: recorded.spec } })));
  // No global is made in the SDK's realm by this run, nor by any earlier one: the core binds its XML library to the module it
  // imports, so `globalsBefore` is empty too (an earlier run that made one fails its own judgement).
  assert.deepStrictEqual(globalsBefore, []);
  const verdict = await settleThenJudge({ engine: engine.realm, sdk: outer, sdkMark, scheduler, api: host.http, storageTrail: [], expectedStorage: [], expectedGlobals: [] });
  return { answer, verdict };
}

module.exports = { OP, recordPlan, planBuilds, runPlanInNode, runPlanInStrictRealm, wire };
