'use strict';
// An engine folder whose operation registry lists every operation in engine/operations/catalog/*.json, for the tests of an
// operation that is declared in the catalogue but not yet in the generated lists (engine/operations/index.js,
// engine/contract/request-operations.js, the operation rows of engine/profiles/*.json). Those lists are regenerated from the
// catalogue with `node scripts/tests/helpers/operations-catalog.js --write`; a tree in which they are current is used as it is.
// Otherwise the engine folder (without its tests) is copied under a fresh temporary directory and the lists are generated THERE,
// by the same generator, so the test runs the engine exactly as it runs once the lists are regenerated — and the tree is left as it is.
//
//   const { engineDir, engine } = registeredEngine();          // engine = require(<engineDir>/index.js)
//   registeredEngine({ plant: { 'operations/x.js': '…', 'operations/catalog/x.json': '…' } })   // files added before generating
//   registeredEngine({ hostingOn: ['app.list'] })               // the hosting profile with these cells turned on
//   hostingWith(DEPLOYMENT)                                     // a copy of the registered hosting profile, those cells on
//
// A `plant` always takes a copy, so a deliberate violation never touches the tree. So does `hostingOn`: the registered hosting
// profile has every read, plan and verify 'later' and every write 'off' (engine/tests/hosted-scope.test.js pins each cell), so a
// test that proves how an operation answers under hosting — safe diagnostics, a bare V8 realm, the host's own ports — runs it in a
// copy whose hosting profile has that cell on, as a later change that opens it will have. Its reason goes with it (a profile carries
// no reason nothing needs), except for an operation hosting keeps policy only, whose reason is required even when it is on.
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT } = require('../../../scripts/tests/helpers/plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('../../../scripts/tests/helpers/operations-catalog.js');
const { makeTempDir } = require('../../../scripts/tests/helpers/temp-dirs.js');

const PLUGIN_ROOT = path.resolve(MODEL_APPS_PLUGIN_ROOT);
const ENGINE = path.join(MODEL_APPS_PLUGIN_ROOT, 'engine');

// The entry of an engine folder as the COMMAND LINE's host composes its engine (scripts/host/engine-node-core.js: the internal
// factory, handed the command line's reading of what a run hands back, scripts/host/command-line-redaction.js), for a test that pins
// what a command line is answered: the thrown text, the very thrown value as the cause, the very result. A test asks for it BY NAME.
// `registeredEngine().engine` is the public entry as it is, under either diagnostics level: a host that embeds the engine, read by
// the engine's own rule (engine/redaction.js). The profile is named and checked as the entry does (capability-object.js).
function commandLineEntry(engineDir = ENGINE) {
  const entry = require(path.join(engineDir, 'index.js'));
  const { openCommandLineReading } = require(path.join(MODEL_APPS_PLUGIN_ROOT, 'scripts', 'host', 'command-line-redaction.js'));
  const { takeCapabilities, profileNamed } = require(path.join(engineDir, 'capability-object.js'));
  const { createEngineWithProfile } = require(path.join(engineDir, 'create-with-profile.js'));
  function createEngine(host, options) {
    if (arguments.length < 2) {
      const taken = takeCapabilities(host);
      return createEngineWithProfile(taken.ports, taken.profile, taken.options, { redaction: openCommandLineReading });
    }
    const named = profileNamed(options && options.profile);
    const { profile, ...rest } = options || {};
    return createEngineWithProfile(host, named, rest, { redaction: openCommandLineReading });
  }
  return { ...entry, createEngine };
}

function registeredEngine({ plant = null, hostingOn = [] } = {}) {
  if (!plant && hostingOn.length === 0 && catalog.stale(PLUGIN_ROOT).length === 0) return { engineDir: ENGINE, engine: require(path.join(ENGINE, 'index.js')) };
  const root = makeTempDir('registered-engine-');
  fs.cpSync(ENGINE, path.join(root, 'engine'), { recursive: true, filter: (src) => path.relative(ENGINE, src).split(path.sep)[0] !== 'tests' });
  for (const [file, text] of Object.entries(plant || {})) fs.writeFileSync(path.join(root, 'engine', ...file.split('/')), text);
  catalog.write(root);
  const engineDir = path.join(root, 'engine');
  // After the generator, which writes the operation rows from the catalogue (and would put the registered cells back).
  if (hostingOn.length) openHosting(engineDir, hostingOn);
  return { engineDir, engine: require(path.join(engineDir, 'index.js')) };
}

function openHosting(engineDir, ids) {
  const file = path.join(engineDir, 'profiles', 'hosting.json');
  const profile = openCells(JSON.parse(fs.readFileSync(file, 'utf8')), ids, policyOnlyHosting(engineDir));
  fs.writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`);
}

function policyOnlyHosting(engineDir) {
  const { POLICY_ONLY_OPERATIONS, POLICY_ONLY_IN_PROFILE } = require(path.join(engineDir, 'contract', 'request-operations.js'));
  return [...POLICY_ONLY_OPERATIONS, ...(POLICY_ONLY_IN_PROFILE.hosting || [])];
}

// A copy of `profile` with each named operation cell on: its reason dropped, unless the operation is policy only there.
function openCells(profile, ids, policyOnly) {
  const copy = JSON.parse(JSON.stringify(profile));
  for (const id of ids) {
    if (!Object.prototype.hasOwnProperty.call(copy.operations, id)) throw new Error(`registeredEngine: hosting has no operation cell '${id}'`);
    copy.operations[id] = 'on';
    if (!policyOnly.includes(id)) delete copy.reasons[id];
  }
  return copy;
}

// The deployment operations, which the registered hosting profile has 'later': a hosted request for one is refused by its operation
// cell before any rule. The hosted rules, kinds, feature and variant cells, and the admission steps after the operation cell, are what
// such a request gets once they are on, so the tests of those decide over hostingWith(DEPLOYMENT) — through decideRequest, or
// createEngineWithProfile for run() — not over the registered profile. Their variants (changed-only) stay 'later'.
const DEPLOYMENT = Object.freeze(['app.plan', 'app.build', 'app.verify']);
const hostingWith = (ids) => openCells(require(path.join(ENGINE, 'profiles', 'index.js')).hosting, ids, policyOnlyHosting(ENGINE));

// createEngine's two-argument form, except that `profile: 'hosting'` names hostingWith(DEPLOYMENT): for a test file that proves
// admission, diagnostics or answers under hosting through a deployment operation. The one-argument form is the registered engine's.
function deploymentEngine() {
  const open = hostingWith(DEPLOYMENT);
  const { createEngine } = require(path.join(ENGINE, 'index.js'));
  const { createEngineWithProfile } = require(path.join(ENGINE, 'create-with-profile.js'));
  return function createEngineDeploymentOpen(ports, options) {
    if (arguments.length < 2) return createEngine(ports);
    if (!options || options.profile !== 'hosting') return createEngine(ports, options);
    const { profile, ...rest } = options;
    return createEngineWithProfile(ports, open, rest, { earlyCheck: () => require(path.join(ENGINE, 'contract', 'unsupported-items.js')), findings: () => require(path.join(ENGINE, 'contract', 'finding-rules.js')) }); // as the public entry hands them
  };
}

module.exports = { registeredEngine, commandLineEntry, hostingWith, DEPLOYMENT, deploymentEngine };
