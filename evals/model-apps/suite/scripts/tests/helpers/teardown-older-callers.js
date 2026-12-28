'use strict';

const path = require('node:path');

// Every test file that runs the teardown's shared body in process with an SDK of its own (no engine host), or names it, each with
// why. The command line's --apply runs on the engine route only (teardown-model-app.js main → runEntry with the process socket); the
// older apply route is deleted, and the body under it stays exported for callers that hand their own SDK. A test that runs that
// body without saying so measures the body, not the route a maker runs, so teardown-older-callers.test.js fails for a file that
// reaches it and is not listed here, and for a listed file that no longer does. A file reaches it in one of two ways (reachers):
//   it names the older body in code, not comments (MARKERS):
//     teardownModelApp      the teardown body with no engine host (runTeardownApp with no ending), the SDK handed in;
//   or it IMPORTS a helper that reaches it — requires it, resolves it, or names its file to run it — whatever it then calls
//   (a harness's `teardown` destructured under another name, a helper that re-exports one under its own). Which helpers reach
//   it is derived, from each helper's own code, not listed: a helper reaches it as any file does. A file that only names the
//   body (kind `shipped`) passes nothing on.
// Kinds (OLDER_CALLERS):
//   older    a control: it measures the shared teardown body on purpose, and says what for;
//   both     it measures the shipped engine route beside the shared body;
//   shipped  it names a marker but runs the shipped route (a spawned command line).
// IMPORTERS: the files that reach it only by importing such a helper, by the helper they import, with why they import it.
// The lifecycle suites tear down through lifecycle-harness.js, which calls the shared teardown body (runTeardownApp, which both
// routes run) with the harness's own SDK over the fake organisation: the route is chosen above that function, so what these pin —
// what is deleted, in what order, what is left — is the body's, and the engine route's own wiring is pinned by its socket suites.
const HARNESS = 'tears down through lifecycle-harness.js (the shared teardown body with the harness\'s SDK); the route sits above it';
const BODY = 'calls teardownModelApp with an SDK of its own: pins the shared teardown body (runTeardownApp), which the engine route runs too';

const OLDER_CALLERS = Object.freeze({
  'helpers/lifecycle-harness.js': { kind: 'older', reason: 'the in-process command set of the lifecycle suites; its teardown is the shared body with the harness\'s SDK, not a route' },
  'helpers/lifecycle-trail-format.js': { kind: 'older', reason: HARNESS },
  'helpers/teardown-plan-replay.js': { kind: 'older', reason: HARNESS },
  'build-lease-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'dashboard-creation-recovery-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'dashboard-plain-publication-real-bundle.test.js': { kind: 'older', reason: 'builds through lifecycle-harness.js and never tears down; it is listed because it imports the harness, whose teardown is the shared body' },
  'lifecycle-matrix-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'lifecycle-no-tables-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'lifecycle-pages-first-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'lifecycle-recovery-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'lifecycle-scenarios-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'prototype-member-names-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'publish-once-build.test.js': { kind: 'older', reason: `${HARNESS}; it tears down to show a reset publish whose answer was lost is read back, not sent again` },
  'teardown-chunked-refusal-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'teardown-dangling-sitemap-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'workspace-upgrade-entry-real-bundle.test.js': { kind: 'older', reason: HARNESS },
  'download-rebuild-teardown.test.js': { kind: 'older', reason: BODY },
  'sdk-build-declared.test.js': { kind: 'older', reason: BODY },
  'teardown-page-readers.test.js': { kind: 'older', reason: `${BODY}; the page readers' refusals on the engine route are teardown-apply-page-readers.test.js's` },
  'teardown-row-summary-removal.test.js': { kind: 'older', reason: BODY },
  'teardown-helper-reads.test.js': { kind: 'older', reason: 'pins what the exported teardownModelApp reads before a refusal (the spec first; never the options or the SDK), as the command line\'s run always read it' },
  'teardown-model-app.test.js': { kind: 'older', reason: 'pins the shared body through teardownModelApp with its own SDK; the entry\'s wiring (its SDK workspace, lease and clear) runs through main with the teardown root stood in for' },
  'helpers/op-closure.js': { kind: 'both', reason: 'records teardownModelApp (app.teardown, the older body) beside runEntry with a host (app.teardown.engine, shipped)' },
  'helpers/op-closure-baseline.js': { kind: 'both', reason: 'the closure baselines of app.teardown (older) and app.teardown.engine (shipped)' },
  'helpers/op-closure-driver.js': { kind: 'both', reason: 'drives app.teardown through lifecycle-harness.js and app.teardown.engine through the entry over an in-memory socket' },
  'helpers/op-closure-wide.js': { kind: 'both', reason: 'the wide closure scan names teardownModelApp among the entries it attributes' },
  'helpers/cli-cases-env-writes.js': { kind: 'shipped', reason: 'a golden case named teardownModelApp: it spawns the command line, the shipped route' },
  'helpers/one-route.js': { kind: 'shipped', reason: 'counts the older route\'s names (runOlder, teardownModelApp) as words in the one-route list; it runs no teardown' },
  'cli-goldens-env-writes-apps.test.js': { kind: 'shipped', reason: 'runs the golden case named teardownModelApp: a spawned command line, the shipped route' },
});

// Why each group imports its helper. Each helper below reaches the shared body through lifecycle-harness.js; the files that import
// it use it for what is said here.
const WHY = Object.freeze({
  'helpers/lifecycle-harness.js': 'uses the lifecycle harness for its fake organisation and its build, download or read commands',
  'helpers/app-read-replay.js': 'replays the app read or the teardown plan (helpers/app-read-replay.js, over the lifecycle harness)',
  'helpers/download-oracle.js': 'the download recordings (helpers/download-oracle.js, over the lifecycle harness)',
  'helpers/replay-lifecycle.js': 'the schedule replays (helpers/replay-lifecycle.js, over the lifecycle harness)',
  'helpers/replay-trace.js': 'reads schedule replay traces (helpers/replay-trace.js, which formats the harness\'s trail)',
  'helpers/op-closure.js': 'the closure recorder (helpers/op-closure.js), which records the older body beside the shipped route',
  'helpers/read-closure-driver.js': 'drives the read closures (over the lifecycle harness)',
  'helpers/lifecycle-trail-format.js': 'formats the lifecycle harness\'s trail',
  'helpers/op-closure-baseline.js': 'the closure baselines, which include the older body\'s',
  'helpers/read-closure-baseline.js': 'the read closure baselines (over the lifecycle harness)',
  'helpers/teardown-plan-oracle.js': 'the teardown-plan recordings (helpers/teardown-plan-oracle.js, over the lifecycle harness)',
  'helpers/replay-set-tests.js': 'the schedule replay sets (helpers/replay-set-tests.js, over the lifecycle harness)',
  'helpers/replay-plant-child.js': 'the planted schedule replay child (over the lifecycle harness)',
  'helpers/read-recording.js': 'reads a schedule recording (helpers/read-recording.js, from the schedule replays)',
  'helpers/teardown-plan-effects-child.js': 'the teardown-plan effects child (over the app-read replay)',
  'helpers/publish-once-env.js': 'the publish-once build environment (helpers/publish-once-env.js, over the lifecycle harness); it builds and never tears down',
  'helpers/cli-sdk-host-probe.js': 'the command line\'s SDK-connection probe (helpers/cli-sdk-host-probe.js): a download over the lifecycle harness and a teardown plan, in a process of its own',
  'helpers/publish-refresh-runs.js': 'the refused-refresh publish runs (helpers/publish-refresh-runs.js, over the publish-once build environment): a build, an app create and a teardown\'s reset publish',
  'helpers/publish-fault-world.js': 'the builds with one answer spoiled (helpers/publish-fault-world.js, over the lifecycle harness\'s spec and organisation); it builds and never tears down',
});
const IMPORTED = {
  'helpers/lifecycle-harness.js': [
    'ambient-reach.test.js', 'app-access-unlink-real-bundle.test.js', 'app-component-recovery-build.test.js', 'bpf-security-roles.test.js', 'build-halt-settlement.test.js', 'dashboard-route-lock.test.js', 'download-command-inventory-real-bundle.test.js',
    'download-engine-route.test.js', 'download-file-image-columns-real-bundle.test.js', 'download-label-language-real-bundle.test.js',
    'download-lookup-label-language-real-bundle.test.js', 'download-managed-lifecycle.test.js', 'download-model-app.test.js', 'download-on-demand.test.js', 'download-option-label-language-real-bundle.test.js',
    'download-outcome-words.test.js', 'download-page-keys.test.js', 'download-partial-list-real-bundle.test.js', 'download-plural-name-real-bundle.test.js', 'download-portable-detail-real-bundle.test.js',
    'download-prior-spec.test.js', 'download-retry-parity.test.js', 'download-schema-options-real-bundle.test.js',
    'download-sign-in.test.js', 'fake-lifecycle-org-contract.test.js', 'feature-verify.test.js',
    'fresh-table-read-lag-real-bundle.test.js', 'genpage-app-edit-real-bundle.test.js', 'helpers/app-component-recovery-build.js', 'helpers/app-read-replay.js',
    'helpers/cli-sdk-host-probe.js', 'helpers/download-oracle.js', 'helpers/publish-fault-world.js', 'helpers/publish-once-env.js', 'helpers/publish-refresh-runs.js', 'helpers/read-closure-driver.js', 'helpers/replay-lifecycle.js',
    'helpers/teardown-plan-oracle.js', 'helpers/workspace-upgrade.js', 'lifecycle-trail-golden-real-bundle.test.js',
    'lock-refused-page-publish-real-bundle.test.js', 'metadata-create-settlement.test.js', 'offline-plan-composition.test.js', 'push-preview.test.js', 'returned-ids-real-bundle.test.js', 'role-grant-approval.test.js',
    'role-grant-approval-keyed.test.js', 'role-grant-boundary.test.js', 'role-grant-lost-create.test.js', 'sample-insert-once-real-bundle.test.js', 'sample-row-keys.test.js', 'sdk-options-real-bundle.test.js',
    'sdk-publication-real-bundle.test.js', 'table-create-lost-answer.test.js', 'teardown-apply-page-readers.test.js', 'teardown-apply-routes.test.js',
    'teardown-managed-debt.test.js', 'transport-entry-socket.test.js', 'unfinished-app-build.test.js', 'verify-theme-root.test.js', 'unkeyed-sample-rows.test.js', 'verify-theme-spec.test.js', 'view-key-refusal.test.js',
    'workspace-upgrade-format.test.js', 'workspace-upgrade-real-bundle.test.js',
  ],
  'helpers/publish-fault-world.js': ['app-pin-damaged-answer-real-bundle.test.js', 'publish-completeness-real-bundle.test.js'],
  'helpers/app-read-replay.js': [
    'app-read-business-rules.test.js', 'app-read-cancel.test.js', 'app-read-chain-settlement.test.js',
    'app-read-fault-commit.test.js', 'app-read-fault-sink.test.js', 'app-read-first-fault.test.js',
    'app-read-identity.test.js', 'app-read-masking.test.js', 'app-read-publication.test.js',
    'app-read-secured-columns.test.js', 'app-read-server-failure.test.js', 'app-read-settlement.test.js',
    'helpers/teardown-plan-effects-child.js', 'result-schema-answers.test.js', 'result-schema-markers.test.js',
    'strict-app-read.test.js', 'strict-teardown-plan-shapes.test.js', 'strict-teardown-plan.test.js',
    'teardown-plan-bounds.test.js', 'teardown-plan-composed-evidence.test.js', 'teardown-plan-engine.test.js',
    'teardown-plan-native-differential.test.js', 'teardown-plan-retry.test.js',
  ],
  'helpers/download-oracle.js': [
    'build-root-containment-scan.test.js', 'download-oracle-managed.test.js', 'download-oracle.test.js', 'download-plugin-version.test.js',
    'record-download-oracle.js',
  ],
  'helpers/replay-lifecycle.js': [
    'download-theme-route.test.js', 'helpers/read-recording.js', 'helpers/replay-plant-child.js',
    'helpers/replay-set-tests.js', 'helpers/replay-witness-scenarios.js', 'read-policy-download-wire.test.js',
    'record-schedule-replays.js', 'replay-trace-comparisons.test.js', 'schedule-replay.test.js',
  ],
  'helpers/replay-trace.js': [
    'gate-replay.test.js', 'replay-retried-rename.test.js', 'schedule-replay-host.test.js', 'schedule-replay-pid.test.js',
    'schedule-replay-witnesses.test.js',
  ],
  'helpers/op-closure.js': [
    'architecture-engine-layers.test.js', 'helpers/als-census.js', 'helpers/op-closure-coverage.js', 'helpers/op-closure-preload.js',
    'helpers/read-closure.js',
  ],
  'helpers/read-closure-driver.js': [
    'helpers/read-closure-baseline.js',
  ],
  'helpers/lifecycle-trail-format.js': [
    'helpers/replay-trace.js',
  ],
  'helpers/op-closure-baseline.js': [
    'op-closure.test.js',
  ],
  'helpers/read-closure-baseline.js': [
    'read-closure.test.js',
  ],
  'helpers/teardown-plan-oracle.js': [
    'record-teardown-plan-oracle.js', 'teardown-plan-command-pairs.test.js', 'teardown-plan-command-records.test.js',
    'teardown-plan-oracle.test.js',
  ],
  'helpers/replay-set-tests.js': [
    'schedule-replay-in-order.test.js', 'schedule-replay-seeded.test.js', 'schedule-replay-theme.test.js',
  ],
  'helpers/replay-plant-child.js': [
    'schedule-replay-planted.test.js',
  ],
  'helpers/read-recording.js': [
    'strict-read-model-app.test.js',
  ],
  'helpers/teardown-plan-effects-child.js': [
    'teardown-plan-effects.test.js',
  ],
  'helpers/cli-sdk-host-probe.js': [
    'cli-sdk-defaults.test.js',
  ],
  'helpers/publish-once-env.js': [
    'busy-publish-rerun.test.js', 'governed-raw-publish-evidence.test.js', 'publish-answer-shapes.test.js', 'publish-first-credential.test.js', 'publish-refresh-refused.test.js',
    'refusal-proof.test.js',
  ],
};
const IMPORTERS = Object.freeze(Object.fromEntries(Object.entries(IMPORTED).map(([helper, files]) => [helper, Object.freeze({ kind: 'imports', reason: WHY[helper], files: Object.freeze(files) })])));

const MARKERS = Object.freeze([
  ['teardownModelApp', /\bteardownModelApp\b/],
]);

// A file's code: its lines that are not comments.
const codeOf = (text) => text.split(/\r?\n/).filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');

/**
 * The markers a file's code carries.
 * @param {string} text
 * @returns {string[]}
 */
function markersOf(text) {
  const code = codeOf(text);
  return MARKERS.filter(([, re]) => re.test(code)).map(([name]) => name);
}

// The files a file's code imports, by base name: `require('./helpers/x.js')`, `require.resolve('./x')`, or a file named in a quoted
// path with no spaces in it (`path.join(__dirname, 'helpers', 'x.js')`, to run it). A message that mentions a file in words is not
// an import.
//   require('./helpers/lifecycle-harness.js')      → lifecycle-harness
//   'helpers', 'teardown-socket-child.js'          → teardown-socket-child
//   'see helpers/lifecycle-harness.js for more'    → (none: words around it)
// Given the importing file (`from`, relative to scripts/tests), a relative path is resolved from it and dropped when it leaves
// scripts/tests: a test helper that requires a product module sharing a helper's base name does not import that helper.
//   from helpers/lifecycle-harness.js, require('../../host/node/workspace-upgrade.js') → (none: scripts/host/node, not a helper)
// So is a module of the plugin named by its path in the plugin, as the tests that measure the plugin's modules name them:
//   'scripts/host/node/workspace-upgrade.js', 'engine/state/workspace-upgrade.js' → (none: not under scripts/tests)
function importedNames(code, from) {
  const names = new Set();
  const outside = (spec) => /^(?:engine|scripts\/(?!tests\/)[^/]+)\//.test(spec) || (from !== undefined && spec.startsWith('.')
    && path.posix.join(path.posix.dirname(from), spec.replace(/\\/g, '/')).startsWith('../'));
  for (const [, spec] of code.matchAll(/require(?:\.resolve)?\(\s*['"`]([^'"`\n]+)['"`]\s*\)/g)) if (!outside(spec)) names.add(path.posix.basename(spec.replace(/\\/g, '/'), '.js'));
  for (const [, spec, file] of code.matchAll(/['"`]((?:[^'"`\s]*[\\/])?([^'"`\s\\/]+)\.js)['"`]/g)) if (!outside(spec)) names.add(file);
  return names;
}

/**
 * Whether `code` imports the helper at `helper` (a path relative to scripts/tests).
 * @param {string} code
 * @param {string} helper
 */
function importsHelper(code, helper) {
  return importedNames(code).has(path.posix.basename(helper, '.js'));
}
/**
 * Which files reach the older body, and how: `{ markers }` for one that names it, `{ via }` (the helpers it imports that reach
 * it) for one that imports. A helper (any file not a `.test.js`) that reaches it passes it on to the files that import it, unless
 * it only names it (`shipped`).
 * @param {Record<string, string>} texts file (relative to scripts/tests, '/' separators) → its text
 * @param {Record<string, { kind: string }>} [named] the kinds of files that name the body (OLDER_CALLERS)
 * @returns {Map<string, { markers?: string[], via?: string[] }>}
 */
function reachers(texts, named = OLDER_CALLERS) {
  const code = Object.fromEntries(Object.entries(texts).map(([file, text]) => [file, codeOf(text)]));
  const reached = new Map();
  for (const file of Object.keys(code)) {
    const markers = markersOf(texts[file]);
    if (markers.length) reached.set(file, { markers });
  }
  const passes = (file) => !file.endsWith('.test.js') && !(Object.hasOwn(named, file) && named[file].kind === 'shipped');
  const helpers = Object.keys(code).filter(passes);
  const importsOf = Object.fromEntries(Object.keys(code).map((file) => {
    const names = importedNames(code[file], file);
    return [file, helpers.filter((helper) => helper !== file && names.has(path.posix.basename(helper, '.js')))];
  }));
  for (let grew = true; grew;) {
    grew = false;
    for (const file of Object.keys(code)) {
      if (!reached.has(file) && importsOf[file].some((helper) => reached.has(helper))) { reached.set(file, {}); grew = true; }
    }
  }
  // Every reaching helper a file imports, once all are known (a file can be met before a helper it imports is).
  for (const [file, how] of reached) if (!how.markers) how.via = importsOf[file].filter((helper) => reached.has(helper)).sort();
  return reached;
}

/**
 * What the lists get wrong about `reached` (reachers' answer): a file that reaches the older body and is listed nowhere, or twice;
 * a listed file that no longer reaches it; a file that names it listed as a mere importer; an importer that no longer imports the
 * helper it is listed under.
 * @returns {{ unlisted: string[], twice: string[], stale: string[], misplaced: string[] }}
 */
function audit(reached, callers = OLDER_CALLERS, importers = IMPORTERS) {
  const listed = [...Object.keys(callers), ...Object.values(importers).flatMap(({ files }) => files)];
  const twice = [...new Set(listed.filter((file, i) => listed.indexOf(file) !== i))].sort();
  const unlisted = [...reached.keys()].filter((file) => !listed.includes(file)).sort();
  const stale = [...new Set(listed)].filter((file) => !reached.has(file)).sort();
  const misplaced = Object.entries(importers).flatMap(([helper, { files }]) => files
    .filter((file) => reached.has(file) && (reached.get(file).markers || !reached.get(file).via.includes(helper)))
    .map((file) => `${file} (under ${helper})`)).sort();
  return { unlisted, twice, stale, misplaced };
}
module.exports = { OLDER_CALLERS, IMPORTERS, MARKERS, markersOf, importsHelper, reachers, audit };