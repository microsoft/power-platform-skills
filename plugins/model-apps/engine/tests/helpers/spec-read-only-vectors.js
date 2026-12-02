'use strict';
// The spec operations read the App Spec they are handed as it is — the engine's frozen snapshot, never a second copy of their own
// (engine/snapshot.js), save app.plan, whose delegate is handed a copy it may change — so each must change nothing in it, nor in
// anything it hands the spec to inside the engine. Proved here as
// data, not by reading: every operation that reads a spec (spec.validate, spec.lint, spec.render's three views, app.verify, app.plan
// and app.teardown.plan) runs on each spec of the caller's corpus three ways —
//   - through the engine itself (engine/index.js createEngine, the local profile), whose snapshot is deeply frozen, with in-memory
//     ports that note whether the spec each is handed is deeply frozen;
//   - directly (`op.run`) on a deeply frozen copy, so any write in the engine's strict code throws;
//   - directly on a mutable copy, which must be the same afterwards, and answer as the frozen run did.
// The ports stand in for the host's implementations (the legacy build, the deployment check, the environment's app roles, the page
// source files); what those do with a frozen spec is the recorders' to show, since the command line's host hands them the frozen
// snapshot too (scripts/tests/record-*.js --check).
//
// Pure, so a hosted realm (helpers/hosted-realm.js) runs it on the engine's own bundled copy and Node runs it on the modules: the two
// lists are the same (scripts/tests/spec-read-only.test.js). The corpus crosses as data and the URL parser as JSON text.
//
//   await specReadOnlyVectors(urlText, corpus) → [{ name, op, engine, frozen, mutable, unchanged, handed }]
//     corpus: [{ name, spec }]; `engine`: the envelope (null for app.teardown.plan, a native operation run directly only); `frozen` /
//     `mutable`: each direct run's answer and warnings (or what it threw), as JSON text; `unchanged`: the mutable copy is as it was;
//     `handed`: for each port call, whether the spec it was handed was deeply frozen.

const { createEngine, CAPABILITIES, CODES } = require('../../index.js');
const { readServices } = require('../../services.js');
const OPS = {
  'spec.validate': require('../../operations/spec-validate.js'),
  'spec.lint': require('../../operations/spec-lint.js'),
  'spec.render': require('../../operations/spec-render.js'),
  'app.verify': require('../../operations/app-verify.js'),
  'app.plan': require('../../operations/app-plan.js'),
  'app.teardown.plan': require('../../operations/app-teardown-plan.js'),
};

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

// The in-memory ports: each that is handed the spec notes whether it was deeply frozen, and answers from the spec alone.
function memoryPorts(handed) {
  const note = (port, spec) => { handed.push([port, deeplyFrozen(spec)]); };
  return {
    legacy: { planBuild: (command) => { note('legacy.planBuild', command.spec); return { ok: true, payload: { app: command.spec.app } }; } },
    environment: {
      verifyDeployment: (input) => { note('environment.verifyDeployment', input.spec); return { ok: true, report: { app: input.spec.app } }; },
      readAppAccess: (envUrl, spec) => { note('environment.readAppAccess', spec); return { ok: true, roles: [] }; },
    },
    files: { appSourceFileErrors: (spec) => { note('files.appSourceFileErrors', spec); return []; } },
    records: { list: () => [], read: () => null },
    session: {
      read: async (use) => {
        const value = await use({ app: emptySdk() }, null, () => true, ENV, { guardedDeletes: false });
        return { status: 'ok', value, leaks: [], retained: [], quarantined: [] };
      },
    },
  };
}

const answerText = async (run) => {
  try {
    return JSON.stringify(await run());
  } catch (err) {
    return JSON.stringify({ threw: String(err && err.message) });
  }
};

async function direct(op, input, facts) {
  const handed = [];
  const warnings = [];
  const failure = (code, message, extra) => ({ failure: code, message, ...(extra || {}) });
  const ports = memoryPorts(handed);
  const answer = await answerText(() => op.run({ input, ports, facts, warn: (m) => warnings.push(m), failure, CODES, copy: clone, safe: false }));
  return { text: JSON.stringify({ answer: JSON.parse(answer), warnings }), handed };
}

async function specReadOnlyVectors(urlText, corpus) {
  const services = {
    url: { parse: (text, base) => JSON.parse(urlText(String(text), base === undefined ? undefined : String(base))) },
    facts: { pluginVersion: '2.25.0' },
  };
  const { facts } = readServices(services);
  const out = [];
  for (const { name, spec } of corpus) {
    for (const [opId, inputOf] of CASES) {
      const op = OPS[opId];
      const handed = [];
      let engine = null;
      if (!op.native) {
        const run = createEngine(memoryPorts(handed), { profile: 'local', capabilities: [...CAPABILITIES, 'legacy'], services });
        engine = JSON.stringify(await run.run({ op: opId, input: inputOf(clone(spec)) }));
      }
      const frozen = await direct(op, deepFreeze(inputOf(clone(spec))), facts);
      const mutableInput = inputOf(clone(spec));
      const before = JSON.stringify(mutableInput);
      const mutable = await direct(op, mutableInput, facts);
      out.push({
        name: `${name} · ${opId} ${JSON.stringify(Object.keys(inputOf({})).filter((k) => k !== 'spec').map((k) => inputOf({})[k]))}`,
        op: opId,
        engine,
        frozen: frozen.text,
        mutable: mutable.text,
        unchanged: JSON.stringify(mutableInput) === before,
        handed: [...handed, ...frozen.handed],
      });
    }
  }
  return out;
}

module.exports = { specReadOnlyVectors };
