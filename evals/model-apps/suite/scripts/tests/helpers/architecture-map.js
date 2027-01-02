'use strict';
// Generates docs/architecture/current-structure.md from the code, so the map of today's layers is measured,
// not remembered. architecture-docs.test.js fails when the committed doc drifts from what this prints.
//
//   node scripts/tests/helpers/architecture-map.js           print the doc
//   node scripts/tests/helpers/architecture-map.js --write   rewrite docs/architecture/current-structure.md
//
// Module counts are exact. Line counts are written as `~N` (rounded to the nearest 100, or 10 below 1,000)
// and the test accepts 10% either way, so an ordinary change does not force a doc edit but a real shift does.
//
// The folder decides every row: under engine/ the unit ENGINE_GRAPH_RULES rules (one row per folder or feature kind), under
// scripts/lib and scripts/host the folder a module sits in. A module that moves needs no edit here, only a regenerated doc, and
// no module is ever left unclassified. Two lists cut across folders: the files kept at paths a released version told makers to
// run or read (released-paths.js), and the sources the pcf plugin copies (the repository's scripts/validate-plugin-copies.js).

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const arch = require('./architecture');
const { KEPT_PATHS } = require('./released-paths.js');
const { writeGenerated } = require('./write-generated.js');

const DOC = path.join(arch.PLUGIN_ROOT, 'docs', 'architecture', 'current-structure.md');
const SDK = 'scripts/vendor/cds-maker-sdk.core.cjs';

const TELEMETRY = 'scripts/lib/telemetry/';
// A file kept at a path a released version told makers to run or read (released-paths.js) is a re-export with no logic, so it is
// counted on its own row rather than in its folder's.
const KEPT = 'Kept for released commands and references (re-exports, no logic; helpers/released-paths.js)';
const COPIES = path.join(arch.PLUGIN_ROOT, '..', '..', 'scripts', 'validate-plugin-copies.js');

// Every file under scripts/ sits in one of these places, the first that holds it. architecture-docs.test.js fails on any other
// file, tracked or new: the rows below are measured from these places, so a file elsewhere would be in no row, and regenerating
// this doc or lowering the ratchets would not notice it. A new kind of place is a row here, added in review.
// There is no row for tests: they live in evals/model-apps/suite (an install carries none), so a test file put back under scripts/
// is in no place and fails here, as no-tests-in-plugin.test.js fails it too.
const SCRIPT_PLACES = Object.freeze([
  { where: 'scripts/*.js', what: 'entry scripts', holds: (rel) => /^scripts\/[^/]+\.js$/.test(rel) },
  { where: 'scripts/playwright-mcp-fullscreen.config.json', what: 'the browser settings `scripts/launch-playwright-mcp.js` reads', holds: (rel) => rel === 'scripts/playwright-mcp-fullscreen.config.json' },
  { where: 'scripts/lib/telemetry/', what: 'telemetry (copied from the repository\'s shared/telemetry)', holds: (rel) => rel.startsWith(TELEMETRY) },
  { where: 'scripts/lib/', what: 'only the files kept at released paths (helpers/released-paths.js)', holds: (rel) => KEPT_PATHS.has(rel) },
  { where: 'scripts/host/', what: 'the Node host: the engine\'s Node adapters and bindings', holds: (rel) => rel.startsWith('scripts/host/') },
  { where: 'scripts/vendor/', what: 'vendored bundles and their provenance', holds: (rel) => rel.startsWith('scripts/vendor/') },
  { where: 'scripts/_vendor-build/', what: 'the maintainer tool that builds the vendored bundles', holds: (rel) => rel.startsWith('scripts/_vendor-build/') },
]);

// Every file under scripts/ that is tracked, or new and not ignored, plugin-relative with '/'. Git lists them, so a build's
// ignored output (the vendor build's node_modules) is left out while a file not yet committed is not. Example of the raw
// `git ls-files -z` output this splits: 'scripts/apps.js\0scripts/host/sdk-bundle.js\0'. A tracked file deleted in the working
// tree is still listed by git, so only files that exist are kept.
function scriptFiles(root = arch.PLUGIN_ROOT) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'scripts'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(out.split('\0').filter(Boolean))].filter((rel) => fs.existsSync(path.join(root, rel))).sort();
}

// The files in `files` (plugin-relative, '/') that no place holds, sorted, each with a message naming it and what to do.
function unclassifiedScripts(files) {
  return files.filter((rel) => !SCRIPT_PLACES.some((place) => place.holds(rel))).sort().map((file) => ({
    file,
    message: `${file} is outside every classified place under scripts/ (${SCRIPT_PLACES.map((p) => p.where).join(', ')}). `
      + 'Move it into one: an entry script at scripts/<name>.js, a Node adapter or binding in scripts/host/, logic in engine/. '
      + 'If it is a new kind of place, add a row to SCRIPT_PLACES in scripts/tests/helpers/architecture-map.js, say why in the change, '
      + 'and run `node scripts/tests/helpers/architecture-map.js --write` from evals/model-apps/suite.',
  }));
}

// Where state lives on disk. Each row names the module that owns it and a literal that module must still
// contain, so the row fails the drift test when the code moves on. A scripts/host module that only binds an
// engine module to Node ports owns its state through that engine module, so the literal may also sit in a
// module the named one requires directly by a relative path (one level, never further).
const STATE = [
  { where: '`<app folder>/.maker-workspace/`', what: 'the SDK workspace of one app (its `manifest.json` proves it is one)', module: 'scripts/host/workspace-paths.js', literal: '.maker-workspace' },
  { where: '`.maker-workspace/last-applied.json`', what: 'the spec last applied or downloaded, stamped with its environment and app', module: 'scripts/host/deployed-baseline.js', literal: 'last-applied.json' },
  { where: '`.maker-workspace/apply-snapshot.json`', what: 'the identity-bound snapshot a `--changed-only` apply is gated on, written under `apply-snapshot.lock`', module: 'scripts/host/apply-snapshot-store.js', literal: 'apply-snapshot.json' },
  { where: '`<dir>/build-status.json`', what: 'a best-effort snapshot of the running build, overwritten each step', module: 'scripts/host/build-journal.js', literal: 'build-status.json' },
  { where: '`<workspace>/save-conflicts/<type>.<id>.<random>.json`', what: 'one save of an app, a view or a form that the service refused because the row had moved: what the build had read and the copy it could not save; the next build saves only when neither that edit nor the other change would be lost, and removes the record once it has', module: 'scripts/host/save-conflicts.js', literal: 'save-conflicts' },
  { where: '`<workspace>/default-view-holds.json`', what: 'per environment, the default views that may hold a write the workspace did not record (newer SDK bundle only); with what each was sent; their table is neither enriched nor published, and a teardown stops, until a build finds the view as it was sent or the maker approves going on from what is there', module: 'scripts/host/default-view-holds.js', literal: 'default-view-holds.json' },
  { where: '`<workspace>/default-view-columns.json`', what: 'per environment and table, the columns a build set out to give the default views, and which view has been seen to: written before the columns are made, and taken out once both views are done, so that a build after one that stopped adds them', module: 'scripts/host/default-view-holds.js', literal: 'default-view-columns.json' },
  { where: 'lease files in the workspace folder', what: 'keep two builds of one app from writing at the same time', module: 'scripts/host/app-operation-lease.js', literal: 'lease' },
  { where: '`~/.power-platform-skills/`', what: 'per-user telemetry choice, region cache and local diagnostic mirror', module: 'scripts/lib/telemetry/region/region-cache.js', literal: '.power-platform-skills' },
];

// e.g. `const pure = require('../../engine/state/deployed-baseline.js');` in a binding; only './' or '../'
// specifiers are followed, so a package or built-in name is never read.
function ownsLiteral(abs, literal) {
  const text = fs.readFileSync(abs, 'utf8');
  if (text.includes(literal)) return true;
  for (const [, spec] of text.matchAll(/require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)) {
    const dep = path.resolve(path.dirname(abs), spec);
    if (fs.existsSync(dep) && fs.statSync(dep).isFile() && fs.readFileSync(dep, 'utf8').includes(literal)) return true;
  }
  return false;
}

const approx = (n) => {
  const step = n >= 1000 ? 100 : 10;
  return `~${(Math.round(n / step) * step).toLocaleString('en-US')}`;
};

function measureStructure(root = arch.PLUGIN_ROOT) {
  const rel = (abs) => path.relative(root, abs).split(path.sep).join('/');
  const lineCount = (abs) => arch.countLines(fs.readFileSync(abs, 'utf8'));

  const entryDir = path.join(root, 'scripts');
  const entries = fs.readdirSync(entryDir).filter((f) => f.endsWith('.js')).map((f) => path.join(entryDir, f));
  const entryLines = entries.map(lineCount).sort((a, b) => b - a);

  // One row per folder of scripts/lib and scripts/host; a kept released path is a row of its own, never its folder's.
  const folders = new Map();
  const add = (name, abs) => {
    const row = folders.get(name) || { name, modules: 0, lines: 0 };
    row.modules++;
    row.lines += lineCount(abs);
    folders.set(name, row);
  };
  const lib = arch.listSources(path.join(root, 'scripts', 'lib'));
  for (const abs of lib) add(KEPT_PATHS.has(rel(abs)) ? KEPT : rel(abs).startsWith(TELEMETRY) ? TELEMETRY : `${path.posix.dirname(rel(abs))}/`, abs);
  const host = arch.listSources(path.join(root, 'scripts', 'host'));
  for (const abs of host) add(`${path.posix.dirname(rel(abs))}/`, abs);
  // The plugin's files the pcf plugin carries copies of (the sources of its copy sets), when the repository's validator is beside
  // the plugin (it is not in an installed plugin).
  const pluginPrefix = `plugins/${path.basename(root)}/`;
  const copies = fs.existsSync(COPIES) ? require(COPIES) : null;
  const shared = copies
    ? [...new Set(copies.COPY_SETS.flatMap((set) => copies.copySetPaths(set).sources))].filter((s) => s.startsWith(pluginPrefix)).map((s) => s.slice(pluginPrefix.length)).sort()
    : [];

  const hooks = arch.listSources(path.join(root, 'hooks'));
  const engineDir = path.join(root, 'engine');
  const engine = fs.existsSync(engineDir) ? arch.listSources(engineDir, arch.ENGINE_SKIP_DIRS) : [];
  // A vendored bundle is one shipped code file: the maker SDK bundle(s) at the top of scripts/vendor, and the compiler folder.
  const vendorDir = path.join(root, 'scripts', 'vendor');
  const vendored = fs.readdirSync(vendorDir, { withFileTypes: true }).filter((e) => e.isDirectory() || /\.c?js$/.test(e.name)).length;
  const nodes = arch.buildGraph(root);
  const sources = arch.sourceKeys(nodes);
  const sdkDirect = sources.filter((k) => nodes.get(k).edges.has(SDK));
  const sdkReach = sources.filter((k) => arch.closureOf(nodes, k).has(SDK));
  const cycles = arch.cycleStats(nodes);
  const clean = sources.filter((k) => arch.hardIoOf(nodes, k).length === 0);

  const state = STATE.map((row) => {
    const abs = path.join(root, ...row.module.split('/'));
    const ok = fs.existsSync(abs) && ownsLiteral(abs, row.literal);
    return { ...row, ok };
  });

  return {
    entries: { count: entries.length, lines: entryLines.reduce((a, b) => a + b, 0), largest: entryLines[0], median: entryLines[Math.floor(entryLines.length / 2)] },
    folders: [...folders.values()].sort((a, b) => (a.name === KEPT) - (b.name === KEPT) || a.name.localeCompare(b.name)),
    lib: { count: lib.length, lines: lib.map(lineCount).reduce((a, b) => a + b, 0) },
    host: { count: host.length, lines: host.map(lineCount).reduce((a, b) => a + b, 0) },
    shared,
    hooks: { count: hooks.length, lines: hooks.map(lineCount).reduce((a, b) => a + b, 0) },
    engine: { count: engine.length, lines: engine.map(lineCount).reduce((a, b) => a + b, 0), folders: engineFolders(engine.map((abs) => ({ unit: arch.engineUnitOf(rel(abs)), lines: lineCount(abs) }))) },
    vendored,
    sdk: { direct: sdkDirect, reach: sdkReach.length, sources: sources.length },
    cycles,
    clean: clean.length,
    state,
  };
}

// One row per engine unit, highest tier first, then by name; root files are one row, the facade.
function engineFolders(files) {
  const rows = new Map();
  for (const { unit, lines } of files) {
    const rule = arch.ENGINE_GRAPH_RULES[unit];
    const name = rule && rule.root ? '(root files: the facade)' : `engine/${unit}/`;
    const row = rows.get(name) || { name, tier: rule && rule.tier !== undefined ? rule.tier : rule && rule.root ? 99 : -1, modules: 0, lines: 0 };
    row.modules++;
    row.lines += lines;
    rows.set(name, row);
  }
  return [...rows.values()].sort((a, b) => b.tier - a.tier || a.name.localeCompare(b.name));
}

function renderStructure(m) {
  const out = [];
  const p = (s = '') => out.push(s);
  p('# Current structure');
  p();
  p('A measured map of the plugin\'s code as it is today. Generated by');
  p('`node scripts/tests/helpers/architecture-map.js --write`; `scripts/tests/architecture/architecture-docs.test.js` fails');
  p('when the numbers here drift from the code. Module counts are exact; `~` line counts are rounded and allowed');
  p('10% of drift. Do not edit this file by hand: change the generator and regenerate.');
  p();
  p('## Layers today');
  p();
  p('| Layer | Where | Modules | Lines |');
  p('|---|---|---:|---:|');
  p(`| Entry scripts (one CLI each, called by skills and agents) | \`scripts/*.js\` | ${m.entries.count} | ${approx(m.entries.lines)} |`);
  p(`| Library (telemetry and the paths kept for released commands) | \`scripts/lib/**\` | ${m.lib.count} | ${approx(m.lib.lines)} |`);
  p(`| Node host (the engine's Node adapters and bindings) | \`scripts/host/**\` | ${m.host.count} | ${approx(m.host.lines)} |`);
  if (m.engine.count) p(`| Engine (no Node, no ambient state; see guardrails.md) | \`engine/**\` | ${m.engine.count} | ${approx(m.engine.lines)} |`);
  p(`| Hooks (run by the plugin host) | \`hooks/*.js\` | ${m.hooks.count} | ${approx(m.hooks.lines)} |`);
  p(`| Vendored bundles (not authored here) | \`scripts/vendor/\` | ${m.vendored} | n/a |`);
  p();
  p(`The largest entry script has ${approx(m.entries.largest)} lines and the median one ${approx(m.entries.median)}: much of the`);
  p('orchestration still lives in entry scripts rather than in the engine.');
  p();
  p('## Library and Node host by folder');
  p();
  p('| Folder | Modules | Lines |');
  p('|---|---:|---:|');
  for (const f of m.folders) p(`| ${f.name === KEPT ? f.name : `\`${f.name}\``} | ${f.modules} | ${approx(f.lines)} |`);
  p();
  p('The folder decides the row, so no module is left unclassified; a file kept at a released path is counted on its own row.');
  p();
  if (m.shared.length) {
    p('### Shared with pcf');
    p();
    p('The pcf plugin carries copies of these files; `scripts/validate-plugin-copies.js` at the repository root holds each copy to');
    p('its source, so a change here is copied there in the same change.');
    p();
    for (const s of m.shared) p(`- \`${s}\``);
    p();
  }
  p('## Every file under scripts/');
  p();
  p('Every file under `scripts/` sits in one of these places; `scripts/tests/architecture/architecture-docs.test.js` fails on a file anywhere');
  p('else, tracked or new, whatever this doc says.');
  p();
  p('| Place | What it holds |');
  p('|---|---|');
  for (const place of SCRIPT_PLACES) p(`| \`${place.where}\` | ${place.what} |`);
  p();
  if (m.engine.count) {
    p('## Engine by folder');
    p();
    p('| Folder | Tier | Modules | Lines |');
    p('|---|---:|---:|---:|');
    for (const f of m.engine.folders) p(`| \`${f.name}\` | ${f.tier === 99 ? 'top' : f.tier < 0 ? 'side' : f.tier} | ${f.modules} | ${approx(f.lines)} |`);
    p();
    p('The folder decides the row: a module is counted where it lives, and its tier is the one ENGINE_GRAPH_RULES gives the');
    p('folder (see guardrails.md).');
    p();
  }
  p('## The vendored SDK boundary');
  p();
  p('`scripts/vendor/cds-maker-sdk.core.cjs` is the headless maker SDK\'s hosted core, which requires no module, and');
  p('`scripts/vendor/cds-maker-sdk.node.cjs` its Node adapters (the file-system workspace store and the compiler loader; see');
  p('`scripts/vendor/cds-maker-sdk.provenance.json`). Both are reached only through `scripts/host/sdk-bundle.js`, which gives them the call shape of the retired SDK');
  p('the scripts still use (`engine/transport/sdk-facade.js`). The adapters require Node\'s `fs`, so every module that reaches the SDK');
  p('can touch the file system. `scripts/vendor/typescript/` holds a compressed TypeScript compiler, loaded only through');
  p('`scripts/host/typescript-compiler.js`.');
  p();
  p(`- Modules that require the SDK directly: ${m.sdk.direct.length}`);
  for (const k of m.sdk.direct) p(`  - \`${k}\``);
  p(`- Modules whose require closure reaches the SDK: ${m.sdk.reach} of ${m.sdk.sources}`);
  p();
  p('## Coupling at a glance');
  p();
  p(`- Require cycles: ${m.cycles.cycleGroups} strongly connected group(s), ${m.cycles.modulesInCycles} modules, ${m.cycles.edgesInCycles} requires inside them.`);
  p(`- Modules whose require closure reaches no hard I/O built-in: ${m.clean} of ${m.sdk.sources}.`);
  p();
  p('[guardrails.md](guardrails.md) explains how these numbers are measured and kept from growing.');
  p();
  p('## Where state lives on disk');
  p();
  p('| Location | What it holds | Owner |');
  p('|---|---|---|');
  for (const s of m.state) p(`| ${s.where} | ${s.what} | \`${s.module}\`${s.ok ? '' : ' (MISSING: the module no longer mentions it)'} |`);
  p();
  return `${out.join('\n')}`;
}

module.exports = { DOC, SCRIPT_PLACES, measureStructure, renderStructure, scriptFiles, unclassifiedScripts };

if (require.main === module) {
  const text = renderStructure(measureStructure());
  if (process.argv[2] === '--write') {
    const wrote = writeGenerated(DOC, text);
    process.stdout.write(`${wrote ? 'wrote' : 'unchanged'} ${path.relative(process.cwd(), DOC)}\n`);
  } else {
    process.stdout.write(text);
  }
}
