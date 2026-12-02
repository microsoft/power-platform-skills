'use strict';
// One route: what still stands between the plugin and one construction per operation — the old (ambient) build route's names, the
// places that build their own SDK or HTTP client, the two-argument build body, the hosts' importers and the recordings replayed on the
// old route — measured from the code and the committed recordings, against architecture-baselines/one-route.json.
//
// WHY NOT A RATCHET IN architecture.js: the ratchets lower their own baselines (`--lower`). This list is the work left to remove the old
// route, so a number that falls is edited out of the JSON by the change that removed it, by hand, where a reviewer sees what went. Every
// group may only shrink: a new key or a higher number fails; a lower number or a key gone fails too, until the JSON says so.
//
// It also holds the read / write table of the transport-only entry scripts: the ones that send on the Node socket (they require
// host/node-transport.js) and are not one of the four engine operations. They have no old module to delete; a script that writes is
// listed with the line that writes (its `site`), and the list of writers may only shrink. A script listed as a reader is held to that by
// transport-entry-socket.test.js, which runs its recorded cases under the dispatch spy.
const fs = require('node:fs');
const path = require('node:path');
const arch = require('./architecture.js');
const fold = require('./fold-switch.js');

const BASELINE = path.join(__dirname, '..', 'architecture-baselines', 'one-route.json');

// Production sources: the entry scripts, scripts/host and scripts/lib (architecture.js SKIP_DIRS leaves out tests and the vendored
// bundles, which are not authored here), the engine without its tests, and the hooks.
function productSources(root) {
  return [
    ...arch.listSources(path.join(root, 'scripts')),
    ...arch.listSources(path.join(root, 'engine'), arch.ENGINE_SKIP_DIRS),
    ...arch.listSources(path.join(root, 'hooks')),
  ].map((abs) => ({ abs, rel: path.relative(root, abs).split(path.sep).join('/') }));
}

// The old route's names. A module name is matched inside a string (a require spec, a path in a message); the rest as identifiers.
// `old-route-host` and `old-route-seam` are the old build host and its installer, kept as test code for a while and now deleted.
const OLD_MODULES = ['ambient-build-host', 'ambient-ports', 'old-route-host', 'old-route-seam'];
const OLD_NAMES = new Set(['makeAmbientBuild', 'ambientBuildHost', 'ambientPorts', 'selectBuildHost', 'ambientRoute', 'ambientCaptured', 'runOlder', 'olderPlan', 'legacyRead',
  'LEGACY_ONLY_SEAMS', 'makeDownloadSdk', 'runDownload', 'downloadApp']);
// What has been removed for good: a product source naming one of these again fails whatever the baseline says, so a seam that reached a
// second construction (the old standalone client, the teardown's older entry, the download's own SDK and its handed-SDK read, the old
// build host, the selector that chose it and the build body's `deps.route` choice) cannot come back by a baseline edit. The download's
// handed-SDK read lives on as a test seam under scripts/tests/helpers, where no product module can reach it; the old build host is gone.
const GONE = new Set([...OLD_MODULES, ...OLD_NAMES, "route: 'ambient'", 'deps.route']);
// The injection point the old build host had in a product module (build-model-app.js runBuildCommand): a host that said it was the
// test seam (`testSeam`) was handed the entry's own edges (`seamEdges`). Both are removed; the `testSeam` group still counts them per
// file and may only shrink, so a seam brought back shows up here.
const SEAM_SITES = new Set(['testSeam', 'seamEdges']);
// Every way a test file could reach the old build host (removed, with its seam): the opt-ins of helpers/old-route-seam.js (a file-wide `useOldRouteSeam(reason)`,
// a one-run `oldRouteSeam(reason)`, the recorder's child preload `SEAM_PRELOAD`), the seam's other exports and the old host's own
// (taken directly they skip the opt-in and its reason), and a string naming the seam's files (a preload or host passed as a path to
// run, or read as text). Counted per test file in the `seamUsers` group, which may only shrink: a test that passes on the engine route
// leaves the list, and no new one joins it.
const SEAM_USES = new Set(['useOldRouteSeam', 'oldRouteSeam', 'SEAM_PRELOAD', 'oldRouteHost', 'seamBuildHostOf', 'seamSelector', 'seamRequires',
  'makeAmbientBuild', 'ambientBuildHost']);
const SEAM_FILES = /old-route-(seam|host)/;
const SEAM_HOME = /^scripts\/tests\/helpers\/old-route-(seam|seam-preload|host)\.js$/;
// Entry scripts that make no SDK or HTTP client of their own any more: theirs comes from scripts/host, through the engine.
const NO_OWN_CONSTRUCTION = new Set(['scripts/download-model-app.js']);
const CONSTRUCTORS = new Set(['createMakerSdk', 'createAzHttpClient']);
// The host's one SDK factory (scripts/host/node/maker-ports.js): the place construction is meant to collect in, so it is not a site of its own.
// What still constructs outside it is counted, and only shrinks.
const FACTORY_HOMES = new Set(['scripts/host/node/maker-ports.js']);
const BODY_CALLS = new Set(['buildModelApp', 'teardownModelApp']);
// The two-argument build body is defined in engine/build/writer/entry.js, and named by the facade that exports it (sdk-build.js) and the
// entries over it (engine/build/entry-pair.js), and re-exported by the binding at its old path (lib/build-writer/entry.js); any other
// reference is a caller that hands it an SDK.
const BODY_HOMES = new Set(['scripts/lib/sdk-build.js', 'engine/build/entry-pair.js', 'engine/build/writer/entry.js', 'scripts/lib/build-writer/entry.js']);
const HOSTS = ['scripts/host/engine-build-host.js'];
const ENGINE_ENTRIES = new Set(['scripts/build-model-app.js', 'scripts/download-model-app.js', 'scripts/teardown-model-app.js', 'scripts/verify-model-app.js']);
const NODE_TRANSPORT = /^\.\/host\/node-transport(?:\.js)?$/;
const WRITE_ROOT = 'engine/gates/write-root.js';

const isPunct = (tok, value) => !!tok && tok.type === 'punct' && tok.value === value;
const isText = (tok) => !!tok && (tok.type === 'string' || tok.type === 'template' || tok.type === 'template-head');
const bump = (group, key) => { group[key] = (group[key] || 0) + 1; };

// A call `name(`, not its definition `function name(` (a method shorthand `name(…) {` at a class or object is not written in these files).
const isCall = (tokens, k) => isPunct(tokens[k + 1], '(') && !(tokens[k - 1] && tokens[k - 1].type === 'name' && tokens[k - 1].value === 'function');

function scanTokens(rel, tokens, groups) {
  tokens.forEach((t, k) => {
    if (isText(t)) for (const name of OLD_MODULES) if (String(t.value).includes(name)) bump(groups.oldRouteNames, `${rel} ${name}`);
    if (t.type !== 'name' && !isText(t)) return;
    // `route: 'ambient'` (and `'route': 'ambient'`): the old route named to a selector.
    if (t.value === 'route' && isPunct(tokens[k + 1], ':') && isText(tokens[k + 2]) && tokens[k + 2].value === 'ambient') bump(groups.oldRouteNames, `${rel} route: 'ambient'`);
    if (t.type !== 'name') return;
    if (OLD_NAMES.has(t.value)) bump(groups.oldRouteNames, `${rel} ${t.value}`);
    // `deps.route`: the build body choosing its arms by a route it is told, rather than by what it is handed.
    if (t.value === 'route' && isPunct(tokens[k - 1], '.') && tokens[k - 2] && tokens[k - 2].type === 'name' && tokens[k - 2].value === 'deps') bump(groups.oldRouteNames, `${rel} deps.route`);
    if (SEAM_SITES.has(t.value)) bump(groups.testSeam, `${rel} ${t.value}`);
    if (CONSTRUCTORS.has(t.value) && isCall(tokens, k) && !FACTORY_HOMES.has(rel)) bump(groups.construction, `${rel} ${t.value}`);
    if (t.value === 'runSdkBuild' && !BODY_HOMES.has(rel)) bump(groups.bodyEntry, `${rel} runSdkBuild`);
    if (BODY_CALLS.has(t.value) && isCall(tokens, k)) bump(groups.bodyEntry, `${rel} ${t.value}(`);
  });
}

// Each committed route-oracle recording replayed on the old route, by operation: a recording of the build command line that names no
// route of its own (record-route-oracle.js buildRouteOf) is replayed with the ambient preload.
function ambientRecordings() {
  const { buildRouteOf } = require('../record-route-oracle.js');
  const root = require('./recordings-dir.js').recordingsDir('route-oracle');
  const out = {};
  for (const operation of fs.readdirSync(root).filter((name) => fs.statSync(path.join(root, name)).isDirectory()).sort()) {
    for (const file of fs.readdirSync(path.join(root, operation)).filter((name) => name.endsWith('.jsonl'))) {
      const text = fs.readFileSync(path.join(root, operation, file), 'utf8');
      const header = JSON.parse(text.slice(0, text.indexOf('\n')));
      if (header.source.entry === 'scripts/build-model-app.js' && buildRouteOf(header) === undefined) bump(out, operation);
    }
  }
  return out;
}

// The test files (and helpers) that put a build on the old build host, by how many times each names a way onto it (SEAM_USES).
function seamUsers(root) {
  const out = {};
  for (const abs of arch.listSources(path.join(root, 'scripts', 'tests'), new Set(['node_modules', 'fixtures']))) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (SEAM_HOME.test(rel)) continue;
    for (const t of arch.tokenize(fs.readFileSync(abs, 'utf8'))) {
      if ((t.type === 'name' && SEAM_USES.has(t.value)) || (isText(t) && SEAM_FILES.test(String(t.value)))) bump(out, rel);
    }
  }
  return out;
}

/** Everything one-route.json holds, measured from the plugin at `root`. */
function measureOneRoute(root = arch.PLUGIN_ROOT) {
  const groups = { oldRouteNames: {}, construction: {}, bodyEntry: {}, hostImporters: {}, testSeam: {} };
  const transportOnly = {};
  for (const { abs, rel } of productSources(root)) {
    const src = fs.readFileSync(abs, 'utf8');
    scanTokens(rel, arch.tokenize(src), groups);
    if (/^scripts\/[^/]+\.js$/.test(rel) && !ENGINE_ENTRIES.has(rel) && arch.scanSource(src).requires.some((r) => NODE_TRANSPORT.test(r.spec))) transportOnly[rel] = true;
  }
  const graph = arch.buildGraph(root);
  for (const node of graph.values()) for (const host of HOSTS) if (node.edges.has(host)) groups.hostImporters[`${host} <- ${node.key}`] = 1;
  // Whether each transport-only script reaches the engine's write gate at all (a writer that does is on its way to being gated).
  for (const rel of Object.keys(transportOnly)) transportOnly[rel] = { reachesWriteRoot: arch.closureOf(graph, rel).has(WRITE_ROOT) };
  return { groups: { ...groups, ambientRecordings: ambientRecordings(), seamUsers: seamUsers(root) }, transportOnly };
}

// While relaxed, the committed list is read through the moves recorded during the fold (fold-switch.js); the strict run reads it as
// committed. A fixture file is read as it is.
function readOneRoute(file = BASELINE) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  return file === BASELINE ? fold.baselineOf(list) : list;
}

/**
 * Compares a measurement with the baseline: { worse, stale }. `worse`: a new key or a higher number, a transport-only script the table
 * does not list, a reader that now writes, or a cited write site the script no longer holds. `stale`: what got better and must be taken
 * out of the JSON by hand.
 */
function compareOneRoute(measured, baseline, root = arch.PLUGIN_ROOT, { relaxed = fold.relaxed(), splits = relaxed ? fold.readSplits() : new Map() } = {}) {
  const worse = [];
  const stale = [];
  const fileOf = (key) => key.slice(0, key.indexOf(' '));
  const nameOf = (key) => key.slice(key.indexOf(' ') + 1);
  // A split's budget is its source's: `<source> <name>`. Only a file recorded as a product of that split may spend it.
  const budgetOf = (key) => `${splits.get(fileOf(key)) || fileOf(key)} ${nameOf(key)}`;
  for (const [group, values] of Object.entries(measured.groups)) {
    const base = baseline.groups[group] || {};
    // While the fold is relaxed, a module split into a logic half and a binding carries its sites into a file the list has
    // never seen. A recorded move cannot say so (the old file stays), so the split is recorded with its products
    // (fold-moves { "splits": { source: [products] } }), and a new key of a product passes when the same name in that split
    // went down by at least as much. A file that is not a recorded product of the split never spends its budget, so a drop in
    // one file cannot pay for a new site in an unrelated one. The integrator's --write records the new file.
    const freed = new Map();
    if (relaxed) {
      for (const [key, was] of Object.entries(base)) {
        const drop = was - (values[key] || 0);
        if (drop > 0 && splits.has(fileOf(key))) freed.set(budgetOf(key), (freed.get(budgetOf(key)) || 0) + drop);
      }
    }
    const carried = (key, value) => {
      if (key in base || !splits.has(fileOf(key))) return false;
      const left = freed.get(budgetOf(key)) || 0;
      if (value <= left) { freed.set(budgetOf(key), left - value); return true; }
      return false;
    };
    for (const [key, value] of Object.entries(values)) {
      // A key is `<file> <name>`: the file has no space, the name may (`route: 'ambient'`).
      const [file, name] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1)];
      if (group === 'ambientRecordings') worse.push(`${group} › ${key}: ${value} (no recording is replayed on the old route any more)`);
      else if (group === 'oldRouteNames' && GONE.has(name)) worse.push(`${group} › ${key}: ${value} (removed for good; no product source may name it again)`);
      else if (group === 'construction' && NO_OWN_CONSTRUCTION.has(file)) worse.push(`${group} › ${key}: ${value} (this entry makes no SDK or client of its own)`);
      else if (!(key in base) && !carried(key, value)) worse.push(`${group} › ${key}: ${value} (new)`);
      else if (!(key in base)) stale.push(`${group} › ${key}: ${value} (carried by a split)`);
      else if (value > base[key]) worse.push(`${group} › ${key}: ${base[key]} -> ${value}`);
      else if (value < base[key]) stale.push(`${group} › ${key}: ${base[key]} -> ${value}`);
    }
    for (const key of Object.keys(base)) if (!(key in values)) stale.push(`${group} › ${key}: gone (was ${base[key]})`);
  }
  for (const group of Object.keys(baseline.groups)) if (!(group in measured.groups)) worse.push(`${group}: no longer measured`);
  const table = baseline.transportOnly || {};
  for (const [rel, fact] of Object.entries(measured.transportOnly)) {
    const row = table[rel];
    if (!row) { worse.push(`transportOnly › ${rel}: a transport-only entry script the table does not list (add it as R or W, with its evidence)`); continue; }
    if (row.reachesWriteRoot !== fact.reachesWriteRoot) (fact.reachesWriteRoot ? stale : worse).push(`transportOnly › ${rel}: reachesWriteRoot ${row.reachesWriteRoot} -> ${fact.reachesWriteRoot}`);
    if (row.mode === 'W') {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      if (!row.site || !src.includes(row.site)) worse.push(`transportOnly › ${rel}: its write site is not in the script any more: ${row.site}`);
    } else if (row.mode !== 'R') worse.push(`transportOnly › ${rel}: mode is R or W, not ${row.mode}`);
  }
  for (const rel of Object.keys(table)) if (!(rel in measured.transportOnly)) stale.push(`transportOnly › ${rel}: no longer a transport-only entry script`);
  return { worse, stale };
}

const readers = (baseline = readOneRoute()) => Object.keys(baseline.transportOnly).filter((rel) => baseline.transportOnly[rel].mode === 'R');

module.exports = { BASELINE, measureOneRoute, readOneRoute, compareOneRoute, readers, ENGINE_ENTRIES, HOSTS, GONE, NO_OWN_CONSTRUCTION, SEAM_SITES, SEAM_USES };

if (require.main === module) process.stdout.write(`${JSON.stringify(measureOneRoute(), null, 2)}\n`);
