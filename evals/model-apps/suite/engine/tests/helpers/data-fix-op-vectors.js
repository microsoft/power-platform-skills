'use strict';
// The data fix's vectors (data-fix-port-vectors.js) run through the engine itself (engine/index.js createEngine) as the data.fix
// operation, over the same in-memory folder, clock, leases and stand-in SDK: the steps, their answers, the files written and every port
// call must be the runner's own, call for call. Plain ECMAScript, so the SAME vectors run in Node and inside a hosted realm
// (helpers/hosted-realm.js). Under the command line's full diagnostics a refusal the runner throws rides the envelope as its cause,
// and is thrown again here as the command line's host does (host/engine-node-core.js rethrow).
//
// Then a host missing a port the operation declares: refused CAPABILITY_UNAVAILABLE, naming it, before any file is read, any lease
// taken or any request sent.

const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
// The engine these vectors run through: the public entry's, unless a caller hands another for the length of its call (a test of what
// the command line is answered hands the command line's: helpers/command-line-engine.js). One call at a time.
let makeEngine = createEngine;
async function withEngine(given, body) {
  const before = makeEngine;
  makeEngine = given || createEngine;
  try {
    return await body();
  } finally {
    makeEngine = before;
  }
}
const { createDataFixRunner, canonical } = require('../../../../../../plugins/model-apps/engine/data/fix-runner.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const { dataFixSteps, memoryPorts, standInSdk, plan, APP, ORIGIN, USER, ORG, PLAN } = require('./data-fix-port-vectors.js');

const CAPABILITIES = ['environment', 'files', 'journal'];

// The engine's ports over the runner's: the session through environment.withSession, a plan's request through
// environment.planRequest (the host's own object, as the command line hands it), the clock's now() on the journal.
function enginePorts(ports, session, request) {
  return {
    environment: { withSession: (work) => work(session), planRequest: () => request.current },
    files: ports.files,
    journal: { ...ports.operations, now: ports.clock.now },
  };
}

function rethrown(envelope) {
  if (envelope.ok) return envelope.result;
  const { error } = envelope;
  if (error.cause !== undefined) throw error.cause;
  throw Object.assign(new Error(`${error.code}: ${error.message}`), { code: error.code });
}

function opRunner(ports, session) {
  const request = { current: undefined };
  const engine = makeEngine(enginePorts(ports, session, request), { profile: 'local', capabilities: CAPABILITIES, diagnostics: 'full', services: {} });
  const verb = (name) => async (args) => {
    const input = { verb: name, appDir: args.appDir };
    request.current = args.request;
    for (const key of ['planId', 'approve', 'appUniqueName', 'workspaceDir', 'options']) if (args[key] !== undefined) input[key] = args[key];
    return rethrown(await engine.run({ op: 'data.fix', input }));
  };
  return { planDataFix: verb('plan'), applyApprovedPlan: verb('apply'), resumeRemaining: verb('resume'), revertApplied: verb('revert') };
}

// A host that hands the operation every port but one method: what the engine answers, and every I/O the run made (none).
async function missingPort(port, method) {
  const log = [];
  const { ports } = memoryPorts(log, { leaseHeld: false, buildHeld: false });
  const session = { origin: ORIGIN, httpClient: { get: async (url) => { log.push(`GET ${url}`); return { status: 200, body: {} }; } }, makeSdk: () => standInSdk(log) };
  const given = enginePorts(ports, session, { current: FILTER_REQUEST });
  if (method === null) given[port] = null;
  else {
    given[port] = { ...given[port] };
    delete given[port][method];
  }
  const engine = makeEngine(given, { profile: 'local', capabilities: CAPABILITIES, diagnostics: 'full', services: {} });
  const envelope = await engine.run({ op: 'data.fix', input: { verb: 'plan', appDir: APP } });
  return { ok: envelope.ok, code: envelope.ok ? null : envelope.error.code, message: envelope.ok ? null : String(envelope.error.message), log };
}

const dataFixOpVectors = ({ createEngine: given } = {}) => withEngine(given, allVectors);
async function allVectors() {
  const steps = await dataFixSteps(opRunner);
  const refusals = {
    'no withSession on the environment port': await missingPort('environment', 'withSession'),
    'no planRequest on the environment port': await missingPort('environment', 'planRequest'),
    'no now on the journal port': await missingPort('journal', 'now'),
    'no createPrivate on the journal port': await missingPort('journal', 'createPrivate'),
    'no appendPrivate on the journal port': await missingPort('journal', 'appendPrivate'),
    'no readLines on the journal port': await missingPort('journal', 'readLines'),
    'a null files port': await missingPort('files', null),
  };
  return JSON.parse(JSON.stringify({ steps, refusals }));
}

// One verb of the operation over a fresh in-memory folder that already holds what the verb reads: `ports()` makes the folder each time
// it is called, and the earlier verbs run (through the runner itself) when the operation opens its session, before its own work.
// The input is the command line's: the digest a maker approves is the plan's, as `plan` printed it.
const FILTER_REQUEST = { table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 };
const PLAN_DIGEST = sha256(canonical({ environment: { origin: ORIGIN, organizationId: ORG }, actor: { userId: USER }, plan: plan() }));
function dataFixVerbCase(verb, before = [], { appDir = APP } = {}) {
  const input = verb === 'plan' ? { verb, appDir }
    : { verb: verb === 'revert review' ? 'revert' : verb, appDir, planId: PLAN, ...(verb === 'revert review' ? {} : { approve: PLAN_DIGEST }), options: {} };
  const ports = () => {
    const log = [];
    const memory = memoryPorts(log, { leaseHeld: false, buildHeld: false });
    const httpClient = { get: async () => ({ status: 200, body: { UserId: USER, OrganizationId: ORG } }) };
    const session = { origin: ORIGIN, httpClient, makeSdk: () => standInSdk(log) };
    const given = enginePorts(memory.ports, session, { current: verb === 'plan' ? FILTER_REQUEST : undefined });
    given.environment.withSession = async (work) => {
      const runner = createDataFixRunner(memory.ports);
      for (const step of before) {
        if (step === 'plan') await runner.planDataFix({ ...session, appDir, request: FILTER_REQUEST });
        else await runner.applyApprovedPlan({ ...session, appDir, planId: PLAN, approve: PLAN_DIGEST });
      }
      return work(session);
    };
    return given;
  };
  return { input, ports };
}

module.exports = { dataFixOpVectors, dataFixVerbCase };
