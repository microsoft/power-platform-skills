'use strict';
// The calls the strict checks drive through the bundled engine, shared by check (a) (strict-bundle.test.js) and check (b)
// (strict-sdk.test.js): one driver, compiled once in a strict realm and once in Node, makes the same calls on both sides,
// and `compareWithNode` runs every step through both and reports what differs. Only strings cross between a realm and the
// host.
const { PLUGIN_ROOT } = require('../../../scripts/tests/helpers/plugin-root.js');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { readCorpus } = require('../../../scripts/tests/helpers/app-spec-contract-corpus.js');
const { nodeUrlFacts } = require('./node-url-facts.js');

const PLUGIN_VERSION = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.plugin', 'plugin.json'), 'utf8')).version;

// The host's URL parser, as the engine's url service answers it (engine/ports/url.js): the eleven facts as JSON text (a
// primitive, so nothing of Node crosses), 'null' where the URL Standard says parsing fails.
const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));

// The engine services the realm gives its engine: the host's URL parser behind the string bridge, and the plugin version.
const REALM_SERVICES = `(function (hostUrl, pluginVersion) {
  'use strict';
  const parse = (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base)));
  return { url: { parse }, facts: { pluginVersion } };
})`;

// The one driver, compiled once in the realm and once in Node, so both sides make the same calls. Only strings cross between
// the realm and the host: a step comes in as JSON text and its answer goes out as JSON text. Every step runs the engine's own
// code: validate, lint and render need no port, so nothing is handed to the host. Port kinds:
//   'none'     no port and no service: the engine as a caller with nothing to give it builds it;
//   'services' no port, the engine services (URL parser, plugin version), as every real host gives them;
//   'files'    the services and a files port whose one method lint calls when an app folder is given (the local-only seam),
//              answered in the driver itself;
//   'throws'   the services and a plan whose build throws: an offline plan is the one operation a failure can be planted in
//              without a network, and it answers OPERATION_FAILED as any operation does.
const DRIVER = `(function (engineApi, services) {
  'use strict';
  function engineFor(profile, kind) {
    if (kind === 'none') return engineApi.createEngine({}, { profile });
    if (kind === 'services') return engineApi.createEngine({}, { profile, services });
    if (kind === 'files') {
      const files = { appSourceFileErrors: (spec, appDir) => [appDir + '/pages/missing.html is not in the app folder'] };
      return engineApi.createEngine({ files }, { profile, services, capabilities: ['files'] });
    }
    // app.plan's files port (engine/contract/app-plan-ports.js) over a clean workspace whose plan host cannot be made.
    const files = {
      report: () => {}, appSourceFileErrors: () => [], acknowledgeQuarantines: (w, raw) => raw, assertConfigurationCreatesClear: () => {},
      assertLegacyConfigurationCopiesClean: () => {}, contentReaderFor: () => () => null, lastApplied: () => () => undefined,
      annotateContentHashes: (spec) => spec, runId: () => 'run', creates: () => null, connections: () => undefined, publicationBarrier: () => null,
      openPlanHost: () => ({ make: () => { throw new Error('the planted build failed'); } }),
    };
    return engineApi.createEngine({ files }, { profile, services, capabilities: ['files'] });
  }
  const engines = new Map();
  function engine(profile, kind) {
    const key = profile + ' ' + kind;
    if (!engines.has(key)) engines.set(key, engineFor(profile, kind));
    return engines.get(key);
  }
  return function step(text) {
    const s = JSON.parse(text);
    let built;
    try { built = engine(s.profile, s.ports); } catch (e) { return Promise.resolve(JSON.stringify({ threw: String(e && e.message) })); }
    if (s.describe) return Promise.resolve(JSON.stringify({ describe: built.describe() }));
    const warnings = [];
    return built.run({ op: s.op, input: s.input }, { onWarning: (w) => warnings.push(w) })
      .then((r) => JSON.stringify({ r, warnings }), (e) => JSON.stringify({ rejected: String(e && e.message) }));
  };
})`;
function steps() {
  const { PROFILES } = require('../../../../../../plugins/model-apps/engine/index.js');
  const { VALIDATION_PROFILES } = require('../../../../../../plugins/model-apps/engine/operations/spec-validate.js');
  const corpus = readCorpus();
  // Every 50th corpus spec: valid and invalid ones, legacy and current, a few seconds' work.
  const specs = corpus.specs.filter((_, i) => i % 50 === 0).map((text) => JSON.parse(text));
  const out = [];
  for (const ports of ['none', 'services', 'files']) for (const profile of Object.keys(PROFILES)) out.push({ profile, ports, describe: true });
  out.push({ profile: 'no-such-profile', ports: 'none', describe: true });
  const first = specs[0];
  for (const profile of Object.keys(PROFILES)) {
    for (const [op, input] of [['spec.validate', { spec: first }], ['spec.lint', { spec: first }], ['spec.render', { spec: first, view: 'app' }],
      ['no.such.op', {}], ['spec.validate', {}], ['spec.render', { spec: first, view: 'bogus' }], ['spec.render', { spec: first, view: 'app', entity: 'x' }]]) {
      out.push({ profile, ports: 'none', op, input });
    }
    out.push({ profile, ports: 'services', op: 'spec.validate', input: { spec: first } });
    // Without the files capability the seam is refused; with it, lint asks the port and reports its answer.
    out.push({ profile, ports: 'services', op: 'spec.lint', input: { spec: first, appDir: 'app' } });
    out.push({ profile, ports: 'files', op: 'spec.lint', input: { spec: first, appDir: 'app' } });
  }
  out.push({ profile: 'local', ports: 'throws', op: 'app.plan', input: { spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks' }, entities: [{ schemaName: 'contoso_Task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_Name', displayName: 'Name' } }] }, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false } } });
  for (const spec of specs) {
    for (const profile of Object.keys(PROFILES)) {
      for (const strictness of VALIDATION_PROFILES) out.push({ profile, ports: 'services', op: 'spec.validate', input: { spec, profile: strictness } });
      out.push({ profile, ports: 'services', op: 'spec.lint', input: { spec } });
      for (const view of ['app', 'form', 'doc']) out.push({ profile, ports: 'services', op: 'spec.render', input: { spec, view } });
    }
  }
  return out.map((s) => JSON.stringify(s));
}

// The answer kinds a comparison must reach for it to prove anything.
const REQUIRED_KINDS = ['describe', 'createEngine refused', 'validate ok:true', 'validate ok:false', 'error OPERATION_FAILED', 'error SPEC_INVALID',
  'error INVALID_INPUT', 'error UNKNOWN_OPERATION', 'error CAPABILITY_UNAVAILABLE', 'spec.lint report', 'spec.render app', 'spec.render form',
  'spec.render doc'];

function kindOf(a) {
  if (a.describe) return 'describe';
  if (a.threw) return 'createEngine refused';
  if (!a.r.ok) return `error ${a.r.error.code}`;
  if (a.r.op === 'spec.validate') return `validate ok:${a.r.result.ok}`;
  return `${a.r.op} ${a.r.result.view || 'report'}`;
}

/**
 * Evaluate the engine services and the driver in `realm` (beside an engine bundle already evaluated there), the same driver in
 * Node over `require` with Node's own URL parser, run every step through both, and return what differs and which answer kinds
 * were seen.
 */
async function compareWithNode(realm, { engineApi }) {
  const services = realm.evaluate(REALM_SERVICES, { filename: 'realm-services.js', owner: 'driver' })(hostUrl, PLUGIN_VERSION);
  const inRealm = realm.evaluate(DRIVER, { filename: 'driver.js', owner: 'driver' })(engineApi, services);
  const nodeServices = { url: { parse: nodeUrlFacts }, facts: { pluginVersion: PLUGIN_VERSION } };
  const inNode = vm.runInThisContext(DRIVER, { filename: 'driver.js' })(require('../../../../../../plugins/model-apps/engine/index.js'), nodeServices);
  const all = steps();
  const differ = [];
  const kinds = new Set();
  for (const s of all) {
    const [got, expected] = [await inRealm(s), await inNode(s)];
    kinds.add(kindOf(JSON.parse(expected)));
    try { assert.deepStrictEqual(JSON.parse(got), JSON.parse(expected)); } catch { differ.push(`${s.slice(0, 120)}\n  realm: ${got.slice(0, 300)}\n  node:  ${expected.slice(0, 300)}`); }
  }
  return { total: all.length, differ, kinds, missingKinds: REQUIRED_KINDS.filter((k) => !kinds.has(k)) };
}

module.exports = { PLUGIN_VERSION, REQUIRED_KINDS, hostUrl, REALM_SERVICES, DRIVER, steps, compareWithNode };