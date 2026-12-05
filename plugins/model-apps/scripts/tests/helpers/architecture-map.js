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
// Buckets group scripts/lib by responsibility, by module name. A new module whose name matches no bucket
// lands in "Not yet classified": add it to the right pattern below when that bucket grows, so the map
// stays useful. Under engine/ the folder decides the bucket (the unit ENGINE_GRAPH_RULES rules, one row per
// folder or feature kind), so a module that moves into the engine needs no edit here: the parallel fold units
// move modules without touching this file, and its doc is regenerated once, when they are integrated.

const fs = require('node:fs');
const path = require('node:path');
const arch = require('./architecture');
const { KEPT_PATHS } = require('./released-paths.js');

const DOC = path.join(arch.PLUGIN_ROOT, 'docs', 'architecture', 'current-structure.md');
const SDK = 'scripts/vendor/cds-maker-sdk.v2.core.cjs';

const BUCKETS = [
  ['App Spec contract: validate, lint, shape, input checks', /^(app-spec|spec-lint|spec-shape|provision-input|schema-feature-contract|declared-features|command-state-contract|surface-resolver|app-navigation|app-access|nearest-name|own-keys|unique-keys|custom-api-kinds|dataverse-operations|page-bindings|role-privileges|app-unique-name|date-behavior|creates-capabilities)\.js$/],
  ['Intent compile and pure layout rules', /^(artifact-intent|form-(occupancy|timeline|subgrid-placement|order|container-match)|dashboard-tiles|bpf-stages|sitemap-merge|genpage-subarea|page-plan|ai-candidates|ai-prompt|ai-app-settings|stages|_graph|phase-diff|classify-changes|op-diff|projection|lcid-cultures|compare-text|hash|odata|content-hash|supported-dependencies)\.js$/],
  ['Build orchestration and data model', /^(sdk-build|entity-provision|configuration-build|table-publish|publish-xml|app-components|app-pin-recovery|app-publication-policy|app-theme|app-theme-reads|app-component-scope|field-security|lookup-(labels|cell-labels)|view-filter-labels|solution-membership|page-solution|unsynced-edits|relationship-metadata|table-schema-metadata|system-solutions|workflow-drive|form-page-embeds|page-binding-targets|command-state-(read|run|transport)|changed-only-flow|page-manifest|sitemap-pages|page-reference-guard|app-sitemap-dangling|app-roles|status-reasons-keys)\.js$/],
  ['Declared and managed reconcile, stable creates', /^((view|chart|command|dashboard|form-layout|web-resource)-reconcile|quick-find|reconcile-common|rule-settlement|bpf-settlement|managed-.*|creates-.*|create-request-body|configuration-(artifacts|create-bindings|protected|transport|value-entrance)|declared-.*-io|publication-barrier|workflow-effect-context|deferred-workflow-gate|persona-restore|savedquery-published|systemform-published|formxml-layers|form-caption-diagnostics|query-completeness|dashboard-recovery-workspace)\.js$/],
  ['Verify, download, teardown and read-only operations', /^(verify-spec|chart-verify|feature-verify|translation-labels|hydrate-spec|download-column-options|sdk-teardown|push-preview|solution-inventory|promotion-plan|data-fix-runner|readonly-operations|lookup-metadata|schema-facts|import-job-proof)\.js$/],
  ['Transport: HTTP, retry, throttling, auth, compiler', /^(sdk-http-client|retry-policy|throttle-budget|batch-request|collection-answers|dataverse-auth|power-apps-service-client|maker-sdk|throwaway-sdk|dataverse-origin|sdk-first|pac-fallback|typescript-(compiler|provider|views)|compiler-refresh|workspace-storage-guard|workspace-configuration-memory)\.js$/],
  ['Local state: workspace records, leases, file safety', /^(app-operation-lease|record-lease|standalone-page-lease|apply-snapshot.*|deployed-baseline|.*-records|page-turn-(store|intent)|workspace-(binding|paths)|safe-fs|rename-retry|temp-workspace|process-owner|private-folder|windows-folder-acl|exit-cleanup|left-on-disk|app-source-path|build-journal|genpage-base|page-file-targets)\.js$/],
  ['Generative page backend and page analysis', /^(genpage-sdk|genpage-plan-semantics|plan-sections|prepare-genpage|source-literals|griffel-styles|page-scroll|page-structure|page-nesting|page-content|page-name-taken|pageref-resolver|strict-xml|zip-read)\.js$/],
  ['Previews and document rendering', /^(app-preview|form-preview|app-spec-doc)\.js$/],
  ['CLI, process and host plumbing', /^(cli-failure|contract-host|output-redaction|process-runner|interaction-mode|feature-flags|detect-browser|modelapps-hook-utils|utf8-stream)\.js$/],
];
const TELEMETRY = 'Telemetry (scripts/lib/telemetry/, a copy of the repository\'s shared library plus routing)';
// A file kept at a path a released version told makers to run or read (released-paths.js) is a re-export with no logic, so it is
// counted on its own row rather than in the bucket its name would match, and never as unclassified.
const KEPT = 'Kept for released commands and references (re-exports, no logic; helpers/released-paths.js)';
const UNCLASSIFIED = 'Not yet classified';

// Where state lives on disk. Each row names the module that owns it and a literal that module must still
// contain, so the row fails the drift test when the code moves on. A scripts/host module that only binds an
// engine module to Node ports owns its state through that engine module, so the literal may also sit in a
// module the named one requires directly by a relative path (one level, never further).
const STATE = [
  { where: '`<app folder>/.maker-workspace/`', what: 'the SDK workspace of one app (its `manifest.json` proves it is one)', module: 'scripts/host/workspace-paths.js', literal: '.maker-workspace' },
  { where: '`.maker-workspace/last-applied.json`', what: 'the spec last applied or downloaded, stamped with its environment and app', module: 'scripts/host/deployed-baseline.js', literal: 'last-applied.json' },
  { where: '`.maker-workspace/apply-snapshot.json`', what: 'the identity-bound snapshot a `--changed-only` apply is gated on, written under `apply-snapshot.lock`', module: 'scripts/host/apply-snapshot-store.js', literal: 'apply-snapshot.json' },
  { where: '`<dir>/build-status.json`', what: 'a best-effort snapshot of the running build, overwritten each step', module: 'scripts/host/build-journal.js', literal: 'build-status.json' },
  { where: '`<workspace>/default-view-holds.json`', what: 'per environment, the default views that may hold a write the workspace did not record (newer SDK bundle only); their table is neither enriched nor published, and a teardown stops, until the maker fetches each view with overwrite, reviews it, and removes its entry by hand', module: 'scripts/host/default-view-holds.js', literal: 'default-view-holds.json' },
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

  const buckets = new Map([...BUCKETS.map(([name]) => [name, { modules: 0, lines: 0 }]), [TELEMETRY, { modules: 0, lines: 0 }], [KEPT, { modules: 0, lines: 0 }], [UNCLASSIFIED, { modules: 0, lines: 0, names: [] }]]);
  for (const abs of arch.listSources(path.join(root, 'scripts', 'lib'))) {
    const key = rel(abs);
    const base = path.basename(abs);
    const hit = key.startsWith('scripts/lib/telemetry/') ? [TELEMETRY] : KEPT_PATHS.has(key) ? [KEPT] : BUCKETS.find(([, re]) => re.test(base)) || [UNCLASSIFIED];
    const b = buckets.get(hit[0]);
    b.modules++;
    b.lines += lineCount(abs);
    if (b.names) b.names.push(base);
  }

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
    buckets: [...buckets].map(([name, b]) => ({ name, ...b })).filter((b) => b.modules > 0 || b.name !== UNCLASSIFIED),
    libModules: [...buckets.values()].reduce((a, b) => a + b.modules, 0),
    libLines: [...buckets.values()].reduce((a, b) => a + b.lines, 0),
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
  p('`node scripts/tests/helpers/architecture-map.js --write`; `scripts/tests/architecture-docs.test.js` fails');
  p('when the numbers here drift from the code. Module counts are exact; `~` line counts are rounded and allowed');
  p('10% of drift. Do not edit this file by hand: change the generator and regenerate.');
  p();
  p('## Layers today');
  p();
  p('| Layer | Where | Modules | Lines |');
  p('|---|---|---:|---:|');
  p(`| Entry scripts (one CLI each, called by skills and agents) | \`scripts/*.js\` | ${m.entries.count} | ${approx(m.entries.lines)} |`);
  p(`| Library | \`scripts/lib/**\` | ${m.libModules} | ${approx(m.libLines)} |`);
  if (m.engine.count) p(`| Engine (no Node, no ambient state; see guardrails.md) | \`engine/**\` | ${m.engine.count} | ${approx(m.engine.lines)} |`);
  p(`| Hooks (run by the plugin host) | \`hooks/*.js\` | ${m.hooks.count} | ${approx(m.hooks.lines)} |`);
  p(`| Vendored bundles (not authored here) | \`scripts/vendor/\` | ${m.vendored} | n/a |`);
  p();
  p(`The largest entry script has ${approx(m.entries.largest)} lines and the median one ${approx(m.entries.median)}: much of the`);
  p('orchestration still lives in entry scripts rather than in the library.');
  p();
  p('## Library by responsibility');
  p();
  p('| Responsibility | Modules | Lines |');
  p('|---|---:|---:|');
  for (const b of m.buckets) p(`| ${b.name} | ${b.modules} | ${approx(b.lines)} |`);
  p();
  p('Buckets are assigned by module name in the generator; a module that matches none is listed as not yet');
  p('classified.');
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
  p('`scripts/vendor/cds-maker-sdk.v2.core.cjs` is the headless maker SDK\'s hosted core, which requires no module, and');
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

module.exports = { DOC, measureStructure, renderStructure };

if (require.main === module) {
  const text = renderStructure(measureStructure());
  if (process.argv[2] === '--write') {
    fs.writeFileSync(DOC, text);
    process.stdout.write(`wrote ${path.relative(process.cwd(), DOC)}\n`);
  } else {
    process.stdout.write(text);
  }
}
