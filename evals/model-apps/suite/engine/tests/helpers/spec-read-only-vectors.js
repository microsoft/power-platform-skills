'use strict';
// The spec operations read the App Spec they are handed as it is — the engine's frozen snapshot, never a second copy of their own
// (engine/snapshot.js) — so each must change nothing in it, nor in anything it hands the spec to inside the engine; and every port
// a host injects is handed, as it always was, a mutable copy of its own, save a port method the command line's own host names as
// its stock read-only one (engine/support/local-inputs.js). Proved here as data, not by reading: every operation that reads a spec
// (spec.validate, spec.lint, spec.render's three views, app.verify, app.plan and app.teardown.plan) runs on each spec of the
// caller's corpus, once with no port named read-only (`trusted: false`) and once with the host's two named (`trusted: true`):
//   - through the engine itself (engine/index.js createEngine, the local profile), whose snapshot is deeply frozen, twice — first
//     on a deeply frozen request, then on a mutable one, after the caller wrote into every object of the first answer;
//   - directly (`op.run`) on a deeply frozen copy, so any write in the engine's strict code throws;
//   - directly on a mutable copy, which must be the same afterwards, and answer as the frozen run did.
// The in-memory ports stand in for the host's implementations: each notes whether the spec it is handed is deeply frozen and
// whether an earlier call's write shows in it; each port not named read-only WRITES into the spec it is handed (a strict-mode
// write, so a frozen spec makes it throw and the operation fail); and the deployment check and the environment's roles answer
// with a piece of that spec, so an answer that kept a frozen piece of the snapshot shows. They are stand-ins: the real build plan
// (app.plan's build), the real deployment check and the real roles read are the recorders' to show (scripts/tests/record-*.js
// --check), and the real page-file check is run on frozen specs in scripts/tests/engine-core/spec-read-only.test.js.
//
// Pure, so a hosted realm (helpers/hosted-realm.js) runs it on the engine's own bundled copy and Node runs it on the modules: the two
// lists are the same (scripts/tests/engine-core/spec-read-only.test.js). The corpus crosses as data and the URL parser as JSON text.
//
//   await specReadOnlyVectors(urlText, corpus) → [{ name, op, trusted, engine, engineAgain, frozen, mutable, unchanged, handed, answerFrozen }]
//     corpus: [{ name, spec }]; `engine` / `engineAgain`: the two envelopes (null for app.teardown.plan, a native operation run
//     directly only); `frozen` / `mutable`: each direct run's answer and warnings (or what it threw), as JSON text; `unchanged`: the
//     mutable copy is as it was; `handed`: for each port call of the engine and frozen runs, [port, the spec was deeply frozen, no earlier write shows in it];
//     `answerFrozen`: some object in an answer (direct or the engine's result) is frozen.

const { createEngine, CAPABILITIES, CODES } = require('../../../../../../plugins/model-apps/engine/index.js');
const { readServices } = require('../../../../../../plugins/model-apps/engine/services.js');
const { copyWithoutSnapshot } = require('../../../../../../plugins/model-apps/engine/snapshot.js');
const { LocalInputs } = require('../../../../../../plugins/model-apps/engine/support/local-inputs.js');
const OPS = {
  'spec.validate': require('../../../../../../plugins/model-apps/engine/operations/spec-validate.js'),
  'spec.lint': require('../../../../../../plugins/model-apps/engine/operations/spec-lint.js'),
  'spec.render': require('../../../../../../plugins/model-apps/engine/operations/spec-render.js'),
  'app.verify': require('../../../../../../plugins/model-apps/engine/operations/app-verify.js'),
  'app.plan': require('../../../../../../plugins/model-apps/engine/operations/app-plan.js'),
  'app.teardown.plan': require('../../../../../../plugins/model-apps/engine/operations/app-teardown-plan.js'),
};
// The port methods the command line's host names as its own read-only ones (scripts/host/engine-node-core.js readOnlyPorts).
const READ_ONLY = ['files.appSourceFileErrors', 'environment.verifyDeployment'];
// The member each read-only name stands for, where it is not itself handed the spec: a verification hands the spec to the comparison pass,
// and the host names its environment read-only by the command line's own deployment check beside it (engine/operations/app-verify.js).
const READ_ONLY_AS = { 'environment.verifySpec': 'environment.verifyDeployment' };
const ENV = 'https://contoso.crm.dynamics.com';
const clone = (value) => JSON.parse(JSON.stringify(value));
const deepFreeze = (value) => {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
};
const deeplyFrozen = (value) => value === null || typeof value !== 'object'
  || (Object.isFrozen(value) && Object.keys(value).every((key) => deeplyFrozen(value[key])));

// Each operation's requests over one spec: every view, profile and conditional port it has.
const CASES = [
  ['spec.validate', (spec) => ({ spec })],
  ['spec.validate', (spec) => ({ spec, profile: 'deploy' })],
  ['spec.lint', (spec) => ({ spec })],
  ['spec.lint', (spec) => ({ spec, profile: 'structural', appDir: 'C:/work/app' })],
  ['spec.render', (spec) => ({ spec, view: 'app' })],
  ['spec.render', (spec) => ({ spec, view: 'form' })],
  ['spec.render', (spec) => ({ spec, view: 'doc', envUrl: ENV })],
  ['app.verify', (spec) => ({ spec, env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' })],
  ['app.plan', (spec) => ({ spec, env: ENV, workspaceDir: 'w', options: { livePlan: false } })],
  ['app.teardown.plan', (spec) => ({ spec })],
];

// An SDK that answers every read with nothing found, so a teardown preview reads the whole spec and finds no artifact to remove.
const emptySdk = () => {
  const surface = (prefix) => new Proxy({}, {
    get(target, name) {
      if (typeof name !== 'string' || name === 'then') return undefined;
      if (name === 'dataverse' && prefix === '') return surface('dataverse.');
      return async () => (/^(query|resolve|list|retrieve|find|read|fetch)/i.test(name) ? [] : undefined);
    },
  });
  return surface('');
};

// The in-memory ports: each that is handed the spec notes what it was handed, writes into it unless it is named read-only, and
// answers from the spec alone.
function memoryPorts(handed, trusted) {
  const note = (port, spec) => {
    handed.push([port, deeplyFrozen(spec), spec.portWrote === undefined]);
    if (trusted && READ_ONLY.includes(READ_ONLY_AS[port] || port)) return;
    spec.portWrote = port;
    if (spec.solution) spec.solution.portWrote = port;
  };
  return {

    environment: {
      // A verification's members (engine/contract/app-verify-ports.js): they open nothing, and only the comparison pass is handed the spec.
      ...Object.fromEntries(OPS['app.verify'].calls.environment.map((member) => [member, () => undefined])),
      openClient: () => ({}),
      openSession: async () => ({ sdk: {}, dispose() {} }),
      openPageBackend: () => ({}),
      specFolder: () => '.',
      readerHost: () => new Proxy({}, { get: () => () => undefined, has: () => true }),
      verifySpec: async (spec) => { note('environment.verifySpec', spec); return { ok: true, app: spec.app, solution: spec.solution }; },
      readAppAccess: (envUrl, spec) => { note('environment.readAppAccess', spec); return { ok: true, roles: [] }; },
    },
    // app.plan's files port (engine/contract/app-plan-ports.js): a clean workspace, and a plan host whose build notes the spec it plans.
    files: {
      appSourceFileErrors: (spec) => { note('files.appSourceFileErrors', spec); return []; },
      report: () => {},
      acknowledgeQuarantines: (dir, raw) => raw,
      assertConfigurationCreatesClear: () => {},
      assertLegacyConfigurationCopiesClean: () => {},
      contentReaderFor: () => () => null,
      lastApplied: () => () => undefined,
      annotateContentHashes: (spec) => spec,
      runId: () => 'run',
      creates: () => null,
      connections: () => undefined,
      publicationBarrier: () => null,
      openPlanHost: () => ({ make: async (request) => {
        note('files.openPlanHost', request.spec);
        const built = {
          made: { cleanup() {} },
          runBuild: async (spec) => { note('files.runBuild', spec); return { ok: true, app: spec.app }; },
          settleOuter: ({ r, thrown }) => (thrown ? thrown.error : r),
        };
        return { built, transport: {}, provisionedLanguages: async () => [] };
      } }),
    },
    records: { list: () => [], read: () => null },
    session: {
      read: async (use) => {
        const value = await use({ app: emptySdk() }, null, () => true, ENV, { guardedDeletes: false });
        return { status: 'ok', value, leaks: [], retained: [], quarantined: [] };
      },
    },
  };
}

// Whether any object in an answer is frozen (the answer the caller owns has none), and the caller writing into every object of it.
const anyFrozen = (value) => value !== null && typeof value === 'object'
  && (Object.isFrozen(value) || Object.keys(value).some((key) => anyFrozen(value[key])));
const writeAll = (value) => {
  if (value === null || typeof value !== 'object') return;
  for (const key of Object.keys(value)) writeAll(value[key]);
  value.callerWrote = true;
};

const answerOf = async (run) => {
  try {
    return await run();
  } catch (err) {
    return { threw: String(err && err.message) };
  }
};

async function direct(op, input, facts, trusted) {
  const handed = [];
  const warnings = [];
  const failure = (code, message, extra) => ({ failure: code, message, ...(extra || {}) });
  const ports = memoryPorts(handed, trusted);
  const answer = await answerOf(() => op.run({ input, ports, facts, warn: (m) => warnings.push(m), failure, CODES, copy: copyWithoutSnapshot, safe: false }));
  return { text: JSON.stringify({ answer, warnings }), handed, answerFrozen: anyFrozen(answer) };
}
async function specReadOnlyVectors(urlText, corpus) {
  const services = {
    url: { parse: (text, base) => JSON.parse(urlText(String(text), base === undefined ? undefined : String(base))) },
    facts: { pluginVersion: '2.25.0' },
  };
  const { facts } = readServices(services);
  const out = [];
  for (const trusted of [false, true]) {
    const factsOf = trusted ? Object.freeze({ ...facts, readOnlyPorts: Object.freeze([...READ_ONLY]) }) : facts;
    for (const { name, spec } of corpus) {
      for (const [opId, inputOf] of CASES) {
        const op = OPS[opId];
        const handed = [];
        let engine = null;
        let engineAgain = null;
        let engineFrozen = false;
        if (!op.native) {
          const ownedInputs = trusted ? { ownedInputs: new LocalInputs({ readOnlyPorts: READ_ONLY }) } : {};
          const run = createEngine(memoryPorts(handed, trusted), { profile: 'local', capabilities: [...CAPABILITIES, 'legacy'], services, ...ownedInputs });
          const first = await run.run({ op: opId, input: deepFreeze(inputOf(clone(spec))) });
          engine = JSON.stringify(first);
          engineFrozen = anyFrozen(first.result);
          writeAll(first.result);
          engineAgain = JSON.stringify(await run.run({ op: opId, input: inputOf(clone(spec)) }));
        }
        const frozen = await direct(op, deepFreeze(inputOf(clone(spec))), factsOf, trusted);
        const mutableInput = inputOf(clone(spec));
        const before = JSON.stringify(mutableInput);
        const mutable = await direct(op, mutableInput, factsOf, trusted);
        out.push({
          name: `${name} · ${opId} ${JSON.stringify(Object.keys(inputOf({})).filter((k) => k !== 'spec').map((k) => inputOf({})[k]))}${trusted ? ' · read-only ports named' : ''}`,
          op: opId,
          trusted,
          engine,
          engineAgain,
          frozen: frozen.text,
          mutable: mutable.text,
          unchanged: JSON.stringify(mutableInput) === before,
          handed: [...handed, ...frozen.handed],
          answerFrozen: engineFrozen || frozen.answerFrozen || mutable.answerFrozen,
        });
      }
    }
  }
  return out;
}
module.exports = { specReadOnlyVectors };
