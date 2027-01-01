'use strict';
// Two-host parity of the engine's authoring operations (spec.validate, spec.lint, spec.render): the same App Spec, the same
// request, answered by two hosts and two profiles, compared.
//
//   host independence   the `hosting` profile through the shipped engine bundle in a strict realm (nothing but the ECMAScript
//                       language around it: engine/tests/helpers/strict-realm.js) and the same profile through the engine
//                       `require`d in Node give byte-identical envelopes. This is what a host other than Node (a service, a
//                       browser) would answer, and the reason these operations may not reach for anything of Node's.
//   profile agreement   `local` (the command line's engine, full diagnostics) and `hosting` (safe diagnostics) agree on the
//                       verdict, on the number, codes and paths of the findings, and on every authored text (the preview,
//                       the wireframes and the document, byte for byte). Where `hosting` refuses what `local` allows, the
//                       refusal must be one of the named refusal codes, and it is counted, not hidden.
//
// The profile comparison itself, and the operations each App Spec is put through, are the plugin's own
// (evals/model-apps/suite/scripts/tests/helpers/profile-agreement.js), which its test suite runs on a few specs; this eval runs them
// on every App Spec, and adds the strict realm and the list of known crashes.
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..', '..', '..', '..');
const PLUGIN = path.join(REPO, 'plugins', 'model-apps');
const pluginFile = (...parts) => path.join(PLUGIN, ...parts);
// The plugin's tests and their helpers live in the suite, beside this evaluation, not in the plugin a maker installs.
const SUITE = path.join(REPO, 'evals', 'model-apps', 'suite');
const suiteFile = (...parts) => path.join(SUITE, ...parts);

const { bundleEngine } = require(pluginFile('scripts', 'host', 'bundle-engine.js'));
const { parse: nodeParse } = require(pluginFile('scripts', 'host', 'node', 'url.js'));
const { createStrictRealm } = require(suiteFile('engine', 'tests', 'helpers', 'strict-realm.js'));
const { readCorpus } = require(suiteFile('scripts', 'tests', 'helpers', 'app-spec-contract-corpus.js'));
const {
  NAMED_REFUSALS, OPERATION_COUNT, OPERATION_LABELS, RESULT_SHAPE, CRASH, operationsFor, envelopeProblem, agree, expectedFinding,
  createProfileEngines,
} = require(suiteFile('scripts', 'tests', 'helpers', 'profile-agreement.js'));

// ---------------------------------------------------------------------------------------------------------------------------
// Fixtures: every App Spec the model-apps evals and tests ship.

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const rel = (file) => path.relative(REPO, file).split(path.sep).join('/');
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function jsonFilesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort(byName)) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsonFilesUnder(full));
    else if (entry.name.endsWith('.json')) out.push(full);
  }
  return out;
}

/**
 * The App Spec files committed beside the evals and in the plugin: each app-builder fixture's specs (its app-spec.json and the
 * baseline and edit specs some fixtures keep beside it) and the plugin's samples. Read from disk, so a fixture edited since the
 * contract corpus was frozen is compared as it is now.
 */
function specFiles() {
  const fixtures = path.join(REPO, 'evals', 'model-apps', 'app-builder', 'fixtures');
  const samples = path.join(PLUGIN, 'samples');
  return [
    ...jsonFilesUnder(fixtures).filter((f) => path.basename(f).endsWith('app-spec.json')),
    ...fs.readdirSync(samples).filter((n) => /^app-spec\..+\.json$/.test(n)).sort().map((n) => path.join(samples, n)),
  ];
}

/**
 * The fixtures to compare, as { name, spec, source }:
 *   'smoke'  the committed App Spec files (specFiles above);
 *   'full'   those and every spec of the App Spec contract corpus (evals/model-apps/suite/scripts/tests/golden/app-spec-contract.json.gz):
 *            the samples and eval fixtures as they were frozen, deterministic mutations of them that reach the error paths, and
 *            the specs the plugin's test suite itself hands the contract;
 *   default  the committed files and every `stride`-th corpus spec: the same set, cut to a size CI runs on every system.
 * A corpus spec equal (as JSON) to a committed file is compared once, under the file's name. `dir` replaces all of this with
 * every .json file under a folder of the caller's.
 * @param {{ tier?: 'smoke'|'full'|null, dir?: string|null, stride?: number }} [options]
 */
function collectFixtures({ tier = null, dir = null, stride = 10 } = {}) {
  if (dir) return jsonFilesUnder(dir).map((f) => ({ name: path.relative(dir, f).split(path.sep).join('/'), spec: readJson(f), source: 'dir' }));
  const out = [];
  const seen = new Set();
  for (const file of specFiles()) {
    const spec = readJson(file);
    seen.add(JSON.stringify(spec));
    out.push({ name: rel(file), spec, source: 'file' });
  }
  if (tier === 'smoke') return out;
  const step = tier === 'full' ? 1 : stride;
  readCorpus().specs.forEach((text, index) => {
    if (index % step !== 0) return;
    const spec = JSON.parse(text);
    const key = JSON.stringify(spec);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name: `corpus#${index}`, spec, source: 'corpus' });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The hosts.

// The realm's side, compiled in the realm beside the bundle. Only strings cross: a request comes in as JSON text and the answer
// (the envelope and what onWarning was told) goes out as JSON text. Its engine services are the host's: Node's URL parser behind
// a string bridge (the answer as JSON text, a primitive, so nothing of Node crosses) and the plugin version.
const REALM_HOST = `(function (engineApi, hostUrl, pluginVersion, rolloutText) {
  'use strict';
  const parse = (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base)));
  const engine = engineApi.createEngine({}, { profile: 'hosting', services: { url: { parse }, facts: { pluginVersion } }, rollout: JSON.parse(rolloutText) });
  return function run(text) {
    const warnings = [];
    return engine.run(JSON.parse(text), { onWarning: (w) => warnings.push(w) })
      .then((r) => JSON.stringify({ r, warnings }), (e) => JSON.stringify({ rejected: String(e && e.message) }));
  };
})`;

/**
 * The three engines, built once:
 *   realm    `hosting`: the engine bundle evaluated in a strict realm that throws on any global outside the language;
 *   hosting  `hosting`: the engine required in Node, given the Node host's own services (scripts/host/node/url.js);
 *   local    the command line's engine (scripts/host/engine-node-core.js createNodeEngine) with no port: these operations need
 *            none.
 * All three get the same rollout flags, the committed ones (no environment override), so a feature switch is never the
 * difference between them.
 */
function createHosts() {
  const profiles = createProfileEngines();
  const { rollout, version } = profiles;
  const realm = createStrictRealm({ mode: 'throw' });
  const bundle = bundleEngine();
  const engineApi = realm.evaluate(bundle.code, { filename: 'engine.bundle.js', owner: 'engine', modules: bundle.modules });
  const hostUrl = (text, base) => JSON.stringify(nodeParse(text, base));
  const inRealm = realm.evaluate(REALM_HOST, { filename: 'parity-host.js', owner: 'driver' })(engineApi, hostUrl, version, JSON.stringify(rollout));
  return {
    realm,
    realmText: (request) => inRealm(JSON.stringify(request)),
    hostingText: async (request) => JSON.stringify(await profiles.hosting(request)),
    local: profiles.local,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// One fixture.

/**
 * Put one App Spec through every operation on the three engines. Returns a row per operation — { label, independent (true, or
 * the two texts where they differ), agreement (agree()'s answer), verdict (the hosting answer's, for the tally) } — and what the
 * realm recorded meanwhile (a global it reached for; in 'throw' mode that also fails the call, so it shows as a difference too).
 */
async function compareFixture(hosts, spec) {
  const rows = [];
  const before = hosts.realm.leaks().length;
  for (const { label, request } of operationsFor(spec)) {
    const realmText = await hosts.realmText(request);
    const hostingText = await hosts.hostingText(request);
    const hosting = JSON.parse(hostingText);
    rows.push({
      label,
      independent: realmText === hostingText ? true : { realm: realmText.slice(0, 300), node: hostingText.slice(0, 300) },
      agreement: agree(await hosts.local(request), hosting, label),
      verdict: !hosting.r ? 'rejected' : !hosting.r.ok ? hosting.r.error.code : hosting.r.result && hosting.r.result.ok === false ? 'ok (spec invalid)' : 'ok',
    });
  }
  return { rows, leaks: hosts.realm.leaks().slice(before) };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Known crashes.

// The App Specs on which an operation crashes under both profiles (agree() status 'crash'), committed in known-crashes.json as
// '<fixture> | <operation> | OPERATION_FAILED' -> the error the operation threw. Each is a malformed spec the renderer or
// validator does not guard against; the command line crashes on it the same way (scripts/tests/cli/cli-crash-stderr.test.js pins
// what it prints). The list only shrinks: a crash not on it fails the fixture, and so does a listed crash that no longer
// happens, until it is taken off the list.
const KNOWN_CRASHES_FILE = path.join(__dirname, '..', 'known-crashes.json');
const crashKey = (fixture, label) => `${fixture} | ${label} | ${CRASH}`;

/** The committed list, as a Map from key to the error text recorded with it. */
function readKnownCrashes(file = KNOWN_CRASHES_FILE) {
  return new Map(Object.entries(readJson(file).crashes));
}

/**
 * One fixture's crashes against the list: `known` (listed, and crashed with the error listed), `changed` (listed, and crashed
 * with another error, as `<key>: listed "…", now "…"`), `fresh` (crashed, not listed) and `gone` (listed for this fixture, and
 * did not crash). Every listed crash that happens is checked against its recorded error, so a key cannot stand for a crash it
 * does not name.
 * @param {string} fixture the fixture's name
 * @param {{ label: string, agreement: { status: string, message?: string } }[]} rows compareFixture()'s rows for it
 * @param {Map<string, string>} list readKnownCrashes()
 */
function crashAccounting(fixture, rows, list) {
  const crashed = new Map(rows.filter((r) => r.agreement.status === 'crash').map((r) => [crashKey(fixture, r.label), r.agreement.message]));
  const listed = OPERATION_LABELS.map((label) => crashKey(fixture, label)).filter((key) => list.has(key));
  const keys = [...crashed.keys()];
  return {
    known: keys.filter((key) => list.has(key) && list.get(key) === crashed.get(key)),
    changed: keys.filter((key) => list.has(key) && list.get(key) !== crashed.get(key))
      .map((key) => `${key}: listed ${JSON.stringify(list.get(key))}, now ${JSON.stringify(crashed.get(key))}`),
    fresh: keys.filter((key) => !list.has(key)),
    gone: listed.filter((key) => !crashed.has(key)),
  };
}

module.exports = {
  NAMED_REFUSALS, OPERATION_COUNT, OPERATION_LABELS, RESULT_SHAPE, KNOWN_CRASHES_FILE, operationsFor, specFiles, collectFixtures,
  createHosts, agree, envelopeProblem, expectedFinding, compareFixture, crashKey, readKnownCrashes, crashAccounting,
};
