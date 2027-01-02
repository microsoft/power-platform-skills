'use strict'; // @test area=build layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The build's retry policy, held halt by halt (host/retry-policy.js, build-model-app.js isTransientHalt).
//
// The build runs itself again — every earlier phase, up to three more times — when a halt reads as a transient service error. It used to decide that by matching
// the halt's TEXT, and a halt's text quotes what the maker named: a view called "SQL Timeout Reader", a workspace folder, a persona. A deterministic refusal then
// "retried", and the log blamed the service. So every halt now DECLARES its policy where it is raised, from the structure of what failed:
//   never        a run again cannot change the answer (a refusal of the spec, an identity or ownership conflict, an approval, a prerequisite, a local file)
//   by-failure   the halt wraps a failure of the service: its HTTP status (429, 502, 503, 504), a timeout or reset of the transport, the SDK's own typed
//                classification, and — as a fallback — the SERVICE's own words decide. Never the halt's message, and never what the maker named.
//
// This file does three things.
//   1. It ENUMERATES the halts from the source (tests/helpers/halt-sites.js describes the pattern) and fails for any code that is not in POLICY below, for a table row
//      the source no longer raises, and for a site that declares no policy or another one. A halt added on another branch without a policy therefore fails here,
//      when the branches meet, instead of silently inheriting a reading of its own text.
//   2. For every halt it can reach with small doubles, it raises the REAL halt from the production code with a label that reads as a transient error
//      ("SQL Timeout 503 try again later") and holds the policy: a `never` halt is not retried by the real retry loop, and a `by-failure` halt is retried exactly
//      when the failure it wraps is a genuine one (a 429, a 503), however the maker's label reads. The page-phase halts need the page doubles of
//      sdk-build-pages-deploy.test.js, which holds them the same way (`via`).
//   3. It holds the retry rule for failures that are not halts: the errors the build's engine raises itself are made by `refusal` and `serviceFailure`.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scanHaltSites, scanBareErrors, haltSitesOf } = require('../helpers/halt-sites.js');
const { WRITER_DIRS } = require('../helpers/fresh-writer.js');
// An apply that names no app folder and no workspace gets an app folder of its own: it holds its build lease in its workspace (helpers/own-app-folder.js).
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const {
  runSdkBuild: runSdkBuildInPlace, haltOnUnpublishedAppHeader, acquireAppPagesLease, refuseUnpushedAppCopy, assertAuthorizedSitemapRewrite, reconciledPublishHalt,
} = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const runSdkBuild = inOwnFolder(runSdkBuildInPlace);
const { BuildHalt, makeRunner, requireSuccessfulPush, findExistingTable, resolveLanguageCode, checkLocalizedLabelLanguages } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { decideUnkeyedSampleRows } = require('../../../../../../plugins/model-apps/engine/features/tables/unkeyed-sample-rows.js');
const { buildModelApp, isTransientHalt } = require('../helpers/build-host-for-test.js');
const { SdkError, ConnectionError, createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { serviceFailure } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { acquireLease } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { createFakeDataverse } = require('../helpers/fake-dataverse.js');
const { directWriterRoute } = require('../helpers/direct-writer-route.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
// What a maker may call anything — a view, a role, a persona, a flow, a folder — and what no halt may be judged by.
const LABEL = 'SQL Timeout 503 try again later';
const ENV = 'https://contoso.crm.dynamics.com';
const ROLE = '33333333-3333-4333-8333-333333333333';
const BU = '44444444-4444-4444-4444-444444444444';
const APP = '55555555-5555-4555-8555-555555555555';

// ── The policy table ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// `kinds`: what the halt's construction(s) may declare. `via`: the test file that holds the halt with the page doubles (or the halt's own fixtures); every other
// halt is held by a row of ROWS below.
const PAGES = 'genpage/sdk-build-pages-deploy.test.js';
const POLICY = {
  'language-not-provisioned': { kinds: ['never'] },
  'localized-label-language-not-provisioned': { kinds: ['never'] },
  'already-exists': { kinds: ['never'] },
  // An ordinary form or view create answered 408/425/429/502/503/504 or ended by a timeout once it could have left (host/push-outcome.js unansweredCreateHalt): it may have landed, and a run
  // again drafts it under a new id, so it is final whatever the answer would say. The SDK raises the same code for a create whose answer it sees was lost.
  'ARTIFACT_CREATE_OUTCOME_UNKNOWN': { kinds: ['never'] },
  // A rerun that found the record of a view create an earlier run stopped, and cannot prove it may send that create again at its id (host/ordinary-view-continuation.js):
  // a run again finds the same record, draft and row, and only the maker's check of that id changes them (lost-create-resend.test.js holds each refusal end to end).
  'view-continuation-refused': { kinds: ['never'] },
  'version-conflict': { kinds: ['never'] },
  'table-probe-inconclusive': { kinds: ['by-failure'] },
  // Sample rows with no key (engine/features/tables/unkeyed-sample-rows.js): their table could not be read, and rows that bind to rows left out.
  'SAMPLE_DATA_STATE_UNREAD': { kinds: ['by-failure'] },
  'SAMPLE_DATA_PARENT_NOT_ADDED': { kinds: ['never'] },
  'SAMPLE_DATA_ROWS_NOT_THERE': { kinds: ['never'], via: 'build/sample-rows-once.test.js' },
  // Two sample rows whose key is one value in the text column a read has just shown it to be: a run again reads the same rows.
  'SAMPLE_DATA_KEY_REPEATED': { kinds: ['never'], via: 'build/unkeyed-sample-rows.test.js' },
  // The table list the build falls back to, answered with a success that is no list of tables (engine/transport/collection-answers.js): a run again reads the same answer, and signing in
  // again is the maker's. Its message quotes the table's name in lower case, so it is held by a test of its own below rather than by a row of ROWS.
  'table-list-unreadable': { kinds: ['never'], via: 'cli/unreadable-table-list-callers.test.js' },
  // The alternate key that waited for its table's name column length, when that length could not be set: the stop is as transient as the failure of the length step it wraps
  // (a 429, a lock or a 503 is run again, and the run sets the length and makes the key; a refusal, or a failure that says it must not be retried, is final). Held failure by
  // failure, through the real data-model phase, beside its doubles.
  'alt-key-name-length-not-set': { kinds: ['by-failure'], via: 'build/table-columns-in-create.test.js' },
  'relationship-name-taken': { kinds: ['never'], via: 'build/entity-provision.test.js' },
  'app-name-taken': { kinds: ['never'], via: 'build/unfinished-app-build.test.js' },
  'view-filter-label-unresolved': { kinds: ['by-failure'], via: 'features/view-filter-labels.test.js' },
  'pages-locked': { kinds: ['never'] },
  // The build lease (host/app-operation-lease.js): another build of the app holds the workspace, or a lease handed to an apply is not a live one for it.
  // Running the phases again releases neither, and the refusal quotes the lock's path, which holds the maker's folder.
  'build-locked': { kinds: ['never'] },
  'build-lease-invalid': { kinds: ['never'] },
  // The workspace's lease is held at a build's start: by a --clear-workspace that is moving the folder, or by a writer that does not let go within the bounded wait.
  // Running the phases again takes it no sooner, and the refusal quotes the lease's path, which holds the maker's folder.
  'workspace-busy': { kinds: ['never'] },
  // The managed binding store (host/managed-bindings.js) exists and cannot be trusted: a run again reads the same file. Held through the real engine and CLI openers.
  'managed-binding-store-unreadable': { kinds: ['never'], via: 'build/create-stable-identities.test.js' },
  'publication-risk-accepted': { kinds: ['never'], via: 'features/sdk-build-declared-forms.test.js' },
  'publication-risk-record-unconfirmed': { kinds: ['never'], via: 'features/sdk-build-declared-forms.test.js' },
  'app-header-unpublished': { kinds: ['never'] },
  'app-copy-unpushed-edits': { kinds: ['never'] },
  // A save that would undo a change made meanwhile, or a record of one that cannot be used (engine/features/app/save-conflict.js): the maker's to settle.
  'save-conflict': { kinds: ['never'] },
  // A default view whose save was sent and never answered, and that does not hold what was sent or could not be read (engine/features/views/default-view-release.js).
  'default-view-held': { kinds: ['never'] },
  'save-conflict-unreadable': { kinds: ['never'] },
  // The workspace's own copy of a form or view that cannot be read, before a build edits it (engine/managed/push-outcome.js unreadableCopyHalt): the maker frees the file.
  'workspace-copy-unreadable': { kinds: ['never'] },
  'sitemap-removal-unapproved': { kinds: ['never'] },
  'reconciled-publish-failed': { kinds: ['by-failure'] },
  // A governed publish that was sent and left open by its answer (engine/build/writer/publication.js owedPublishHalt): it may still take effect, so it is
  // never sent again - by a later attempt, a cleanup or a run of the phases - and the maker checks it once the cause is cleared.
  'publish-owed': { kinds: ['never'], via: 'build/publish-once-build.test.js' },
  'publication-withheld': { kinds: ['never'], via: 'build/publication-barrier-real-bundle.test.js' },
  'bpf-unique-name-conflict': { kinds: ['never'] },
  'pages-sitemap-read-failed': { kinds: ['by-failure'], via: 'build/sdk-build.test.js' },
  'pages-removed': { kinds: ['never'], via: 'build/sdk-build.test.js' },
  'pages-requires-app': { kinds: ['never'], via: PAGES },
  'pages-existence-failed': { kinds: ['by-failure'], via: PAGES },
  // The host handed the build a page reader with no parser and a page's source needs one (engine/build/writer/pages-create.js refuseParserlessReader):
  // a run again hands the same reader the same source, so only a host with a parser changes it. Raised before the pages phase writes anything.
  'pages-parser-unavailable': { kinds: ['never'], via: 'build/pages-reader-boundary.test.js' },
  'pages-source-unreadable': { kinds: ['never'], via: 'build/pages-parserless-entry.test.js' },
  'pages-source-not-utf8': { kinds: ['never'], via: 'build/pages-parserless-entry.test.js' },
  // The read of a page a pending create left behind, throttled until the run's budget had no room to wait for it: a run again may find the service ready (the build's loop turns it into the budget's halt).
  'pages-read-throttled': { kinds: ['by-failure'], via: PAGES },
  'pages-manifest-corrupt': { kinds: ['never'], via: 'build/sdk-build.test.js' },
  'pages-identity-conflict': { kinds: ['never'], via: PAGES },
  'pages-creation-receipt-failed': { kinds: ['never'], via: PAGES },
  'pages-duplicate-name-create': { kinds: ['never'], via: PAGES },
  // A generative page requested on a form that was refused, or whose outcome is unknown: a refusal (a section that is not there, a page embedded
  // elsewhere) is the spec's to change, and an unknown (a form or page not built) waits on what the maker builds first. Held with the embed doubles there.
  'form-page-embeds-incomplete': { kinds: ['never'], via: 'features/form-page-embeds.test.js' },
  'pages-shared-check-failed': { kinds: ['by-failure', 'never'], via: 'build/sdk-build.test.js' },
  'pages-shared-across-apps': { kinds: ['never'], via: PAGES },
  'pages-blank-provenance': { kinds: ['never'], via: PAGES },
  'pages-source-not-utf8': { kinds: ['never'], via: PAGES },
  'pages-malformed-navref': { kinds: ['never'], via: PAGES },
  'pages-nav-parity': { kinds: ['never'], via: PAGES },
  'pages-stray-pageref': { kinds: ['never'], via: PAGES },
  'pages-griffel-shorthand': { kinds: ['never'], via: PAGES },
  'pages-publish-failed': { kinds: ['by-failure'], via: PAGES },
  'pages-dangling-navref': { kinds: ['never'], via: PAGES },
  'pages-update-identity-mismatch': { kinds: ['never'], via: PAGES },
  // The page table's component type, which a page needs to join the spec's solution (engine/features/pages/solution.js), could not be read: raised before any page is written, and as transient as
  // the read it wraps (a 503 is run again; a refusal, or an answer with no type in it, is the service's to say). Held failure by failure beside the page doubles.
  'pages-solution-type-unreadable': { kinds: ['by-failure'], via: PAGES },
  // A connector binding whose connection reference in the environment written to is for another connector (engine/features/pages/page-binding-targets.js): raised at preflight, before anything is
  // written, and a run again reads the same reference. Held with the doubles of a target environment, under a page name that reads as a transient error.
  'pages-binding-reference-conflict': { kinds: ['never'], via: 'genpage/page-bindings.test.js' },
  'security-role-failed': { kinds: ['by-failure'] },
  'role-grant-unresolved': { kinds: ['by-failure'] },
  'role-grant-persona-overlap': { kinds: ['never'] },
  'role-grant-duplicate-target': { kinds: ['never'] },
  'role-grant-failed': { kinds: ['by-failure'] },
  // A flow's persona with no role id in this build. A persona role's answer is checked by the view the security phase sends it through
  // (engine/build/writer/grant-boundary.js) before the flow grant reads it, so on the real route an answer without an id meets the view's
  // refusal first: the test below holds both.
  'bpf-role-unresolved': { kinds: ['never'], via: 'build/halt-retry-policy.test.js' },
  // A grant the security phase cannot send through a view over the provisioning SDK's own client (one with no `withTransport`): nothing
  // is sent, and a run again meets the same SDK.
  'grant-view-unavailable': { kinds: ['never'] },
  'bpf-role-grant-failed': { kinds: ['by-failure'] },
  // The build's own loop stops with it when the next wait a throttle costs does not fit the run's budget (build-model-app.js), and the engine's runner when a step would start after the budget refused a wait (entity-provision.js,
  // makeRunner; throttle-engine-stop.test.js): held beside the loop's doubles.
  'throttle-budget-exhausted': { kinds: ['by-failure'], via: 'build/build-model-app.test.js' },
  // "exact" Main forms on an app that existed before the run, without --allow-destructive (sdk-build.js appWriters.push): a removal from the app's membership that needs
  // the maker's authority. Raised before the push writes anything, and a run again has no more authority than this one, so it is never run again. Held with the real app SDK.
  'APP_MAIN_FORMS_EXACT_UNAUTHORIZED': { kinds: ['never'], via: 'build/app-pin-recovery-build.test.js' },
  // The configuration kinds (host/configuration-build.js): a spec that declares an item twice stops at preflight, before any write; a page that names a connection
  // reference or a Custom API the configuration step did not leave usable stops before the first page write. A run again reads the same spec and the same items.
  'configuration-intent-invalid': { kinds: ['never'], via: 'build/configuration-artifacts-real-bundle.test.js' },
  'configuration-prerequisite-not-applied': { kinds: ['never'], via: 'build/configuration-artifacts-real-bundle.test.js' },
  // On the engine route the build opens by having the lease's workflow port bind the store its owner latched, when a rule or flow is declared or the store
  // holds a workflow effect (host/workflow-drive.js bindWorkflowPort). A port that cannot bind — nothing latched, a lease no longer running — stops it before
  // any request: running the phases again in the same attempt meets the same port. The phases' own stop of this code is managedStop's (DYNAMIC, never).
  'workflow-state-path-unavailable': { kinds: ['never'], via: 'features/workflow-engine-build.test.js' },
};
// The sites whose code is an expression, on purpose: the code is decided at run time, so the policy cannot be read off a literal.
// The build writer's are in the parts host/sdk-build.js was cut into (lib/build-writer/), each where its phase is.
const DYNAMIC = [
  { file: '../engine/build/writer/run-feature-state.js', expr: 'stopCode', kind: 'by-failure', what: 'a declared artifact that did not settle (managedStop): the code of its own first finding; never retried, save an identity read that met the metadata-cache lag of a table this invocation created (isFreshTableReadLag, #796), which the build\'s bounded retry rides out' },
  { file: '../engine/features/tables/entity-provision.js', expr: 'shown.code', kind: 'by-failure', what: 'the runner wraps every failed step with the code of what failed (command-state-contract.js checkedDisplay: the error\'s own, or `sdk-error`; a table publication\'s error in a build with commandStates keeps its own only when it has a system code\'s shape)' },
  { file: '../engine/managed/push-outcome.js', expr: 'sdkCode', kind: 'by-failure', what: 'a push the SDK refused by value, with the code the SDK gave' },
  { file: '../engine/managed/push-outcome.js', expr: 'haltCode', kind: 'never', what: 'a push whose write may stand on the server unknown to the workspace (its answer lost, or saved and not recorded — the push facts say never send it again), with the code the push answered: a run again would send it again' },
  { file: '../engine/build/writer/page-checks.js', expr: 'verdict.code', kind: 'never', what: 'the navigation verdict (app-navigation-empty): a re-run reads the same spec' },
  { file: '../engine/build/writer/run.js', expr: 'incomplete[0].code', kind: 'never', what: 'the end of a build that ran every phase and saved its changes, but left a publication owed or an exact Main-form list unproven (error.incomplete): running the phases again would push the saved change again and cannot settle what is withheld or unknown; the maker re-runs once the cause is cleared' },
  { file: '../engine/build/build-halts.js', expr: 'err.code', kind: 'never', what: 'a halt that stops service writes (the retirement the build could not confirm, managed-not-settled), said again on a later attempt of the run (stoppedAfterEarlierAttempts): the code of the halt it says again; never retried, as that halt is not' },
  { file: '../engine/features/configuration/configuration-build.js', expr: 'haltCode', kind: 'never', what: 'the configuration step left work undone (configuration-incomplete, a refusal or an unknown outcome): an unknown write is inspected, never replayed' },
  { file: '../engine/contract/command-state-contract.js', expr: 'error.code', kind: 'never', what: 'a commandStates refusal or unknown outcome (commandStateHalt, a CommandStateError: approval required or stale, version conflict, not confirmed, publish unconfirmed, …): an unknown write is read back, never sent again, and a refusal reads the same rows again (command-state-build.test.js)' },
  { file: '../engine/build/writer/run.js', expr: 'commandStateModeOfRun.code', kind: 'never', what: 'a run that cannot apply commandStates (command-state-phase-unsupported, -publish-required, -keyed-unsupported), refused before anything is read or written: the same options stop again' },
  { file: '../engine/build/writer/commands.js', expr: 'COMMAND_STATE_CODES.legacyCreateConflict', kind: 'never', what: 'commands[] would create a bar on a table whose rows commandStates edits (command-state-legacy-create-conflict), refused before the create: the same spec stops again' },
  { file: '../engine/features/configuration/configuration-create-guard.js', expr: 'error.code', kind: 'never', what: 'the configuration create receipt guard every entry runs before configuration work (toBuildHalt of a ConfigurationCreateHalt: an open, deferred, quarantined, unreadable or foreign receipt, configuration-create-*): a run again reads the same receipt, and only an explicit recovery or acknowledgment changes it (configuration-create-guard.test.js)' },
  { file: '../engine/build/grant-admission.js', expr: 'ROLE_GRANT_UNAUTHORIZED', kind: 'never', what: 'an apply whose writer would grant security privileges without a verdict admission minted (requireAdmission, at the writer\'s entry and before its first build step): nothing was sent, and the same entry stops again' },
  { file: '../engine/build/entry-pair.js', expr: 'ROLE_GRANT_UNAUTHORIZED', kind: 'never', what: 'an apply that grants security privileges handed to the ambient entry, which belongs to no invocation that admitted anything: refused before the body reads or sends anything, and the same entry refuses again' },
  { file: '../engine/build/writer/grant-boundary.js', expr: 'ROLE_GRANT_UNAUTHORIZED', kind: 'never', what: 'the security phase\'s view refused a grant (an approval missing, a table it could not confirm it created, a request other than the one admitted): the run is incomplete and only the maker\'s approval or check changes it' },
  { file: '../engine/features/configuration/configuration-build.js', expr: 'preflightCode', kind: 'never', what: 'the protected configuration preflight, before any write (configuration-edit-unsupported, create-identity-unverified, create-identity-opt-in-required, managed-settlement-pending for an attempt the binding store holds for an item the App Spec no longer declares, and the other codes of the first item it stops): the same plan stops again' },
];
// Object literals that carry `phase`, `code` and `recoverable` and are not halts.
const NOT_HALTS = [
  { file: '../engine/build/apply-body.js', what: 'the journal record of a halt, written after the retry decision' },
  { file: '../engine/build/plan-body.js', what: 'the same journal record, in the plan body the build entry hands a plan to' },
];
// The files whose errors are all made by host/retry-policy.js (see the scan): the engine and the table provisioning, and every module
// whose body was moved out of either unchanged (the readers, projections, scheduler and leaves the build and verify share). The engine is
// the facade host/sdk-build.js and EVERY part it was cut into, listed from both of the writer's folders — host/build-writer/ and the parts
// moved from it into engine/build/writer/ (helpers/fresh-writer.js WRITER_DIRS) — so a part a later cut adds, or a move carries into the
// engine, is scanned too. Named from scripts/, as ENGINE_FILES names them.
const WRITER_PARTS = WRITER_DIRS.flatMap((dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort().map((f) => path.relative(SCRIPTS, path.join(dir, f)).split(path.sep).join('/')));
const ENGINE_FILES = [
  'host/sdk-build.js', ...WRITER_PARTS, '../engine/features/tables/entity-provision.js', 'host/dashboard-plain-publication.js', '../engine/features/forms/dashboard-create-projection.js',
  '../engine/features/process-flows/bpf-def.js', '../engine/transport/halt.js', '../engine/features/process-flows/business-rule-filter.js', '../engine/features/commands/commands-by-entity.js', '../engine/features/dashboards/dashboard-lookup.js', '../engine/features/views/default-view-enrichment.js',
  '../engine/features/forms/form-lookup.js', '../engine/features/tables/language-code.js', '../engine/support/map-limit.js', '../engine/features/app/persona-role-spec.js', '../engine/managed/push-outcome.js', '../engine/features/security/role-lookup.js',
  '../engine/contract/solution-component-types.js', '../engine/features/tables/status-reason-targets.js', '../engine/features/views/view-def.js', '../engine/features/charts/visualization-support.js', '../engine/features/web-resources/web-resource-content.js',
];

// ── 1. The enumeration ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// A module moved into engine/ raises its halts there, so both trees are read; an engine file is named from scripts/, as ENGINE_FILES names it.
const sites = [...scanHaltSites(SCRIPTS), ...scanHaltSites(path.join(PLUGIN_ROOT, 'engine')).map((site) => ({ ...site, file: `../engine/${site.file}` }))];

test('the scan finds the halts the build raises today — if it found fewer, it would be the scan that is broken, not the table that is complete', () => {
  const found = new Set(sites.filter((s) => s.code).map((s) => s.code));
  for (const code of Object.keys(POLICY)) assert.ok(found.has(code), `the scan did not find the halt "${code}", which this table knows (tests/helpers/halt-sites.js)`);
  assert.ok(sites.length >= 50, `the scan found ${sites.length} halt sites; there are more than fifty`);
  assert.ok(sites.filter((s) => s.how === 'new BuildHalt').length >= 50, 'the constructor calls are what it reads');
});

test('every halt the source raises has a policy in the table — a halt added without one fails here, instead of silently reading its own text', () => {
  const unknown = [...new Set(sites.filter((s) => s.code && !POLICY[s.code]).map((s) => `${s.code} (${s.file}:${s.line})`))];
  assert.deepStrictEqual(unknown, [], `these halts have no entry in POLICY (tests/halt-retry-policy.test.js): give each its policy there, and declare it where it is raised (retry: RETRY.NEVER, or a retry decided from the failure it wraps)`);
  const gone = Object.keys(POLICY).filter((code) => !sites.some((s) => s.code === code));
  assert.deepStrictEqual(gone, [], 'these rows of POLICY name a halt the source no longer raises');
});

test('every halt is raised with a retry policy of its own, and the one the table allows for its code', () => {
  const problems = [];
  for (const s of sites.filter((x) => x.how === 'new BuildHalt')) {
    const where = `${s.file}:${s.line}`;
    const allowed = s.code ? (POLICY[s.code] || {}).kinds : (DYNAMIC.find((d) => d.file === s.file && d.expr === s.codeExpr) || {}).kind && [DYNAMIC.find((d) => d.file === s.file && d.expr === s.codeExpr).kind];
    if (!s.declared) problems.push(`${where} ${s.code || s.codeExpr}: no retry policy is declared (retry: RETRY.NEVER, or one decided from the failure it wraps)`);
    else if (allowed && !allowed.includes(s.declared)) problems.push(`${where} ${s.code || s.codeExpr}: declares "${s.declared}", the table allows ${allowed.join(' or ')}`);
  }
  assert.deepStrictEqual(problems, []);
  // A row that lists a kind no site uses is a row that has rotted.
  for (const [code, row] of Object.entries(POLICY)) {
    for (const kind of row.kinds) assert.ok(sites.some((s) => s.code === code && s.declared === kind), `"${code}": no site declares "${kind}", which the table allows`);
  }
});

test('a halt whose code is an expression is listed on purpose, and every listed one still exists', () => {
  const dynamic = sites.filter((s) => s.how === 'new BuildHalt' && !s.code);
  const unlisted = dynamic.filter((s) => !DYNAMIC.some((d) => d.file === s.file && d.expr === s.codeExpr)).map((s) => `${s.file}:${s.line} code: ${s.codeExpr}`);
  assert.deepStrictEqual(unlisted, [], 'a halt with a computed code needs an entry in DYNAMIC (what it is, and its policy)');
  for (const d of DYNAMIC) assert.ok(dynamic.some((s) => s.file === d.file && s.codeExpr === d.expr), `DYNAMIC lists a site that is gone: ${d.file} ${d.expr}`);
});

test('a halt built without the constructor (an object with phase, code and recoverable) is not hiding from the table', () => {
  const shaped = sites.filter((s) => s.how === 'halt-shaped literal' && !NOT_HALTS.some((n) => n.file === s.file));
  assert.deepStrictEqual(shaped.map((s) => `${s.file}:${s.line} ${s.code || s.codeExpr}`), [], 'raise it with `new BuildHalt(…, { …, retry })`, or list it in NOT_HALTS if it is not a halt');
});

test('the build\'s engine makes no bare `new Error(`: every failure it raises says what a run again may do (refusal, serviceFailure)', () => {
  // The scan reads the parts in both of the writer's folders: one moved into the engine is still read, not dropped from the list.
  for (const dir of ['host/build-writer/', '../engine/build/writer/']) assert.ok(WRITER_PARTS.some((f) => f.startsWith(dir)), `no writer part read from ${dir}`);
  const bare = scanBareErrors(SCRIPTS, ENGINE_FILES).map((b) => `${b.file}:${b.line}`);
  assert.deepStrictEqual(bare, [], 'use refusal(message) for a deterministic refusal and serviceFailure(message, …) for a failure of the service (host/retry-policy.js)');
});

// The scan is what keeps a halt added later from inheriting a reading of its own text, so what it can and cannot see is pinned on sources written for the purpose: the shapes a halt is written in, and the prose that is not one.
test('the scan itself: it reads a halt wherever it is written — by the pattern tests/helpers/halt-sites.js documents — and not one that is mentioned in a comment, a string or a template', () => {
  const read = (src) => haltSitesOf('x.js', src, 'x.js').map((s) => [s.code || s.codeExpr, s.declared, s.how]);
  const head = "throw new BuildHalt(`m`, { phase: 'p', code: 'a-code', recoverable: false";
  // A halt with no policy declares none; one that says never, or decides from the failure, declares that.
  assert.deepStrictEqual(read(`${head} });`), [['a-code', null, 'new BuildHalt']]);
  assert.deepStrictEqual(read(`${head}, retry: RETRY.NEVER });`), [['a-code', 'never', 'new BuildHalt']]);
  assert.deepStrictEqual(read(`${head}, retry: retryPolicyFor(err) });`), [['a-code', 'by-failure', 'new BuildHalt']]);
  assert.deepStrictEqual(read(`${head}, ...retryFrom(err, words) });`), [['a-code', 'by-failure', 'new BuildHalt']]);
  assert.deepStrictEqual(read(`${head}, retry: slow ? RETRY.NEVER : RETRY.SERVICE });`), [['a-code', 'by-failure', 'new BuildHalt']]);
  // A conditional spread declares one only when EVERY branch does: a branch that says nothing would leave its halt to the text.
  assert.strictEqual(read(`${head}, ...(x ? { cause: e, retry: retryPolicyFor(e) } : { retry: RETRY.SERVICE, retryText: w, ...(s ? { statusCode: s } : {}) }) });`)[0][1], 'by-failure');
  assert.strictEqual(read(`${head}, ...(x ? { retry: RETRY.NEVER } : { retry: RETRY.NEVER }) });`)[0][1], 'never');
  assert.strictEqual(read(`${head}, ...(x ? { retry: RETRY.NEVER } : { cause: e }) });`)[0][1], null, 'a branch with no policy');
  assert.strictEqual(read(`${head}, ...(x ? { retry: RETRY.NEVER } : {}) });`)[0][1], null, 'an empty branch');
  // Words that only look like a policy are not one: they are in a string or a comment, which are not code.
  assert.strictEqual(read(`${head}, note: 'retry: RETRY.NEVER' });`)[0][1], null);
  assert.strictEqual(read(`${head}, /* retry: RETRY.NEVER */ });`)[0][1], null);
  assert.strictEqual(read(`${head}, note: \`retry: \${RETRY.NEVER}\` });`)[0][1], null);
  assert.strictEqual(read(`${head} }); const retry = RETRY.NEVER;`)[0][1], null, 'a policy declared elsewhere is not the halt\'s');
  // Wherever it is written: over several lines, with a message that holds braces and substitutions, nested in other calls.
  assert.deepStrictEqual(read("run(() => {\n  throw new BuildHalt(\n    `a ${ { x: 1 }.x } {b} (c)`,\n    {\n      phase: 'p', code: \"double-quoted\",\n      recoverable: true,\n      retry: RETRY.NEVER,\n    },\n  );\n});"), [['double-quoted', 'never', 'new BuildHalt']]);
  assert.deepStrictEqual(read(`f(${head}, retry: RETRY.NEVER }), g(${head.replace('a-code', 'b-code')}, retry: RETRY.NEVER }));`).map((r) => r[0]), ['a-code', 'b-code']);
  // A halt mentioned in prose is not a site.
  assert.deepStrictEqual(read("// throw new BuildHalt('x', { code: 'in-a-comment' })\n/* new BuildHalt('x', { code: 'in-a-block' }) */\nconst a = \"new BuildHalt('x', { code: 'in-a-string' })\";\nconst b = `new BuildHalt(\\`x\\`, { code: 'in-a-template' })`;\nconst c = /new BuildHalt\\(/;\n"), []);
  // A code that is not a literal is listed as an expression, and options that are not a literal are said so: neither can be read off the source, and the test makes each a decision.
  assert.deepStrictEqual(read("throw new BuildHalt('m', { phase: 'p', code: (err && err.code) || 'x', recoverable: false, retry: RETRY.NEVER });"), [["(err && err.code) || 'x'", 'never', 'new BuildHalt']]);
  assert.deepStrictEqual(read("throw new BuildHalt('m', options);"), [['<options: options>', null, 'new BuildHalt']]);
  assert.deepStrictEqual(read("throw new BuildHalt('m');"), [[null, null, 'new BuildHalt']]);
  // A halt written another way — an error with the halt's own keys — is a site too.
  assert.deepStrictEqual(read("throw Object.assign(new Error('m'), { phase: 'p', code: 'sneaky', recoverable: false });"), [['sneaky', null, 'halt-shaped literal']]);
  assert.deepStrictEqual(read("return { phase: 'p', code: 'plain-record', recoverable: true };"), [['plain-record', null, 'halt-shaped literal']]);
  assert.deepStrictEqual(read(`${head}, retry: RETRY.NEVER });`).length, 1, 'the options of the constructor are not also a halt-shaped literal');
});

test('the scan\'s bare-error check reads code only, and finds a `new Error(` wherever the engine writes one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halt-sites-'));
  try {
    fs.writeFileSync(path.join(dir, 'engine.js'), "// new Error('in a comment')\nconst s = \"new Error('in a string')\";\nthrow new Error('here');\nfn(() => new Error(`and ${1} here`));\nthrow refusal('fine');\n");
    assert.deepStrictEqual(scanBareErrors(dir, ['engine.js']), [{ file: 'engine.js', line: 3 }, { file: 'engine.js', line: 4 }]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── 2. The halts, raised by the production code ─────────────────────────────────────────────────────────────────────────────────────────────────
const dirs = [];
test.after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
const tempDir = (what) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${what}-`)); dirs.push(dir); return dir; };

// The SDK's ConnectionError, as the bundle builds it: a code, the status the service answered (0 for a transport failure), the request's url, and a message that opens
// with where the request went (`HTTP <status> from <url>: <the service's words>`).
function connectionError(statusCode, words, url = `${ENV}/api/data/v9.2/roles?$filter=name eq '${LABEL}'`) {
  const lead = statusCode > 0 ? `HTTP ${statusCode} from ${url}: ` : `Transport failure reaching ${url}: `;
  return Object.assign(new Error(`${lead}${words}`), { code: 'CONNECTION_ERROR', statusCode, url });
}
// The failure of the transport as the plugin raises it: the HTTP client throws an Error that carries Node's own code beside the message (when Node gave one), and the SDK keeps it as the cause of its ConnectionError of status 0.
const transportFailure = (words, code) => {
  const thrown = Object.assign(new Error(`Request failed: ${words}`), code ? { code } : {});
  return new ConnectionError(`${ENV}/api/data/v9.2/roles`, 0, thrown.message, thrown);
};
// What Node says when a certificate does not name the host: the names it quotes can be any text, a transport code included.
const ALTNAME_FAILURE = "Hostname/IP does not match certificate's altnames: Host: contoso.crm.dynamics.com. is not in the cert's altnames: DNS:ECONNRESET.example.com";
// The answer to a unique-key violation (SQL 2627) when the value that collided is a name a maker gave, spelled like the deadlock's signature: the platform writes its own diagnostic after the SQL text that quotes the name, and it says 2627.
const ECHOED_UNIQUE_KEY = " Sql error: Violation of UNIQUE KEY constraint 'ndx_name'. Cannot insert duplicate key. The duplicate key value is (Sql Number: 1205). CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627";
// Failures a run again cannot change, as the SDK, the service and the machine report them — every one with a label that reads as transient where a label can be.
// What `enrichDefaultViews` raises when the publish of the views it saved fails: an SdkError of its own code, the publish error's message inside it, and no cause.
const wrappedPublish = (answer, table = 'contoso_order') => new SdkError('ENRICH_DEFAULT_VIEWS_PUBLISH_FAILED', `enrichDefaultViews: 2 view(s) on '${table}' were saved but the publish FAILED, so none of them is live (${answer}). Re-publish the entity to make them visible; the saves themselves are unaffected.`);
const unconfirmedResource = (cause) => Object.assign(new Error(`Web resource '${LABEL}' has unconfirmed published content`, cause ? { cause } : undefined), { code: 'WEB_RESOURCE_UNVERIFIED' });
// What the build's engine words around an answer it read with a request of its own (host/entity-provision.js statusError: a column's length, which table answers to a name, the update of a
// column by its ids): the answer's OData `error` rides on the failure (`answered`), and the rule reads its code as it reads the code the SDK's ConnectionError keeps.
const engineAnswer = (status, message, code) => serviceFailure(`the update of the column was refused (HTTP ${status}: ${message})`, { status, words: `HTTP ${status}: ${message}`, answered: { ...(code ? { code } : {}), message } });
const REFUSALS = [
  ['a refusal in the SDK\'s words', () => new Error('same-name role is managed and cannot be adopted')],
  ['a typed validation error that quotes the label', () => Object.assign(new Error(`View '${LABEL}' is invalid`), { code: 'VALIDATION_ERROR' })],
  ['a 403 from the service whose url carries the label', () => connectionError(403, 'permission denied')],
  ['an unconfirmed web resource whose non-enumerable cause refuses publication (403)', () => unconfirmedResource(connectionError(403, 'permission denied'))],
  ['a local file error that quotes the path', () => Object.assign(new Error(`EACCES: permission denied, open '/work/${LABEL}/page.json'`), { code: 'EACCES', syscall: 'open' })],
  ['an SDK error that wraps a publish the service refused (a 403), on a table called like a timeout', () => wrappedPublish(`HTTP 403 from ${ENV}/api/data/v9.2/PublishXml: permission denied`, 'contoso_sql_timeout')],
  // A logical name has no space, but it can be a word of the rule: `CustomizationLockException` is one word, and `contoso_customizationlockexception` is a valid name.
  ['an SDK error that wraps a publish the service refused (a 403), on a table whose logical name holds a word of the retry rule', () => wrappedPublish(`HTTP 403 from ${ENV}/api/data/v9.2/PublishXml: permission denied`, 'contoso_customizationlockexception')],
  // A status that says no is final: the words of its answer are the maker's as much as the service's (host/retry-policy.js, rule 5), so a lock or a timeout that only the WORDS name, on a status that is not transient, is not run again.
  ['a lock named only by its words, on a 409', () => connectionError(409, 'CustomizationLockException: another solution install is running')],
  ['SQL timeout named only by its words, under the code every SQL failure shares', () => new ConnectionError(`${ENV}/api/data/v9.2/roles`, 500, 'SQL timeout expired.', { error: { code: '0x80044150', message: 'SQL timeout expired.' } })],
  // A SQL deadlock victim is the generic SQL error code AND the platform's signature in the service's own answer: neither alone is, and a url that quotes the signature is the maker's.
  ['the deadlock signature in a 500 that names no code', () => connectionError(500, 'Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205')],
  ['the generic SQL error code beside another SQL number (a constraint), on a url that quotes the deadlock signature', () => new ConnectionError(`${ENV}/api/data/v9.2/roles?$filter=name eq 'Sql Number: 1205'`, 500, ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 547', { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 547' } })],
  ['the generic SQL error code beside a unique-key violation (2627) whose message quotes a name spelled like the deadlock signature', () => new ConnectionError(`${ENV}/api/data/v9.2/roles`, 500, ECHOED_UNIQUE_KEY, { error: { code: '0x80044150', message: ECHOED_UNIQUE_KEY } })],
  ['a 403 whose answer names a privilege derived from a table called like a lock', () => new ConnectionError(`${ENV}/api/data/v9.2/roles`, 403, 'Principal user is missing prvReadcontoso_customizationlockexception privilege.', { error: { code: '0x80040220', message: 'Principal user is missing prvReadcontoso_customizationlockexception privilege.' } })],
  // A certificate that does not verify is a fact about this machine's trust store: its names quote anything, and no word in them — a reset, a timeout — makes it a blip. Decided by Node's code when the error carries one, and by the certificate's own phrases when it does not.
  ['a certificate that does not name the host, whose alternative name spells a transport code (Node\'s code on the error)', () => transportFailure(ALTNAME_FAILURE, 'ERR_TLS_CERT_ALTNAME_INVALID')],
  ['the same failure from a transport that reports no code', () => transportFailure(ALTNAME_FAILURE)],
  // An answer the engine read itself is judged as the SDK's: a status that says no is final, and a code merely NAMED in its words, or a deadlock's number that a name quotes, is not the code.
  ['an answer the engine read itself: a 400 under a code that names no condition, whose words say to try again', () => engineAnswer(400, `The attribute ${LABEL} cannot be changed right now. Please try again later.`, '0x80040203')],
  ['an answer the engine read itself: a 500 whose message names the SQL timeout\'s code under another code', () => engineAnswer(500, 'An unexpected error occurred (0x80044151). SQL timeout expired.', '0x80040216')],
  ['an answer the engine read itself: the generic SQL error code beside a unique-key violation whose message quotes the deadlock signature', () => engineAnswer(500, ECHOED_UNIQUE_KEY, '0x80044150')],
];
// Failures that ARE the service's to say, whatever anything is called.
const GENUINE = [
  ['a 503', () => connectionError(503, 'The service is unavailable.')],
  ['a 429', () => connectionError(429, 'Too many requests.')],
  ['a reset of the connection', () => connectionError(0, 'Request failed: read ECONNRESET')],
  ['an unconfirmed web resource whose non-enumerable cause is a refused publish (429)', () => unconfirmedResource(connectionError(429, 'another customization is running'))],
  ['an unconfirmed web resource whose published read-back differs, with no cause', () => unconfirmedResource()],
  ['an SDK error that wraps a publish the service could not take (a 503)', () => wrappedPublish(`HTTP 503 from ${ENV}/api/data/v9.2/PublishXml: Service Unavailable`)],
  ['an SDK error that wraps a publish the service throttled (a 429), on a table whose logical name holds a word of the retry rule', () => wrappedPublish(`HTTP 429 from ${ENV}/api/data/v9.2/PublishXml: Too many requests.`, 'contoso_customizationlockexception')],
  ['an SDK error that wraps a publish the service refused for a customization lock, which is a throttle (a 429), in its words', () => wrappedPublish(`HTTP 429 from ${ENV}/api/data/v9.2/PublishXml: CustomizationLockException: another solution install is running`)],
  // A condition the service names by the code of its answer is run again on any status.
  ['a customization lock, named by the code of its answer', () => new ConnectionError(`${ENV}/api/data/v9.2/roles`, 409, 'Cannot start the requested operation [Publish] because there is another [EntityCustomization] running at this moment.', { error: { code: '0x8004F064', message: 'Cannot start the requested operation [Publish] because there is another [EntityCustomization] running at this moment.' } })],
  ['SQL giving up waiting, named by the code of its answer', () => new ConnectionError(`${ENV}/api/data/v9.2/roles`, 500, 'SQL timeout expired.', { error: { code: '0x80044151', message: 'SQL timeout expired.' } })],
  // SQL chose the request as a deadlock victim and rolled it back: the generic SQL error code, and the platform's signature in the service's own answer.
  ['a SQL deadlock victim, named by the generic SQL error code and the platform\'s signature in its answer', () => new ConnectionError(`${ENV}/api/data/v9.2/roles`, 500, ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205', { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } })],
  ['a reset of the connection, with Node\'s code on the error the client raised', () => transportFailure('read ECONNRESET', 'ECONNRESET')],
  // The same conditions in an answer the engine read with a request of its own: the code of that answer rides on the engine's failure, and is read as the SDK's is.
  ['an answer the engine read itself: a customization lock, named by the code of its answer', () => engineAnswer(409, 'Cannot start the requested operation [Update] because there is another [EntityCustomization] running at this moment.', '0x8004F064')],
  ['an answer the engine read itself: SQL giving up waiting, named by the code of its answer', () => engineAnswer(500, 'SQL timeout expired.', '0x80044151')],
  ['an answer the engine read itself: a SQL deadlock victim, the generic SQL error code and the platform\'s signature in its own message', () => engineAnswer(500, ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205', '0x80044150')],
];

// The spec every row's retry loop runs on: valid, and not the point.
const loopSpec = () => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Contoso' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
});

// How often the REAL retry loop runs the build when every attempt ends with `halt`.
async function attemptsFor(halt) {
  let attempts = 0;
  const lines = [];
  const sdk = {};
  try {
    await buildModelApp(loopSpec(), { apply: true, env: ENV, retryDelayMs: 0, appDir: tempDir('halt-policy-app') }, {
      sdk, provisionSdk: sdk, sleep: async () => {}, log: (m) => lines.push(String(m)), warn: () => {}, verify: async () => ({ ok: true }),
      discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }),
      runBuild: async () => { attempts += 1; throw halt; },
    });
  } catch (e) { if (e !== halt) throw e; }
  return { attempts, retried: lines.filter((l) => /retrying/.test(l)).length };
}

const haltOf = (promiseOrFn) => Promise.resolve().then(promiseOrFn).then(
  () => { throw new Error('expected a halt, and the code finished'); },
  (e) => e,
);
const buildHalt = (spec, sdk, phases) => haltOf(() => runSdkBuild(spec, { sdk, provisionSdk: sdk, apply: true, phases }));

// The security phase's doubles.
const orderSpec = (extra) => ({ ...loopSpec(), ...extra });
const persona = (name) => ({ persona: name, jobs: [{ name: 'Read', privileges: [{ entity: 'contoso_order', access: ['read'] }] }] });
const grant = (extra) => ({ privileges: [{ entity: 'contoso_order', access: ['read'] }], ...extra });
// The security phase grants privileges, so its halts are raised over the route a maker's apply takes (helpers/direct-writer-route.js): the
// real SDK over the fake environment, admitted first. The order table is made in the same run, so its grants need no key. A failure no HTTP
// answer can carry (a typed refusal, a local error) is raised by the SDK method it replaces (`failing`), which sends nothing.
const ORDER_PHASES = ['solution', 'data-model', 'security'];
const BPF_PHASES = ['solution', 'data-model', 'business-process-flows', 'security'];
const SDK_ROLE_MARK = 'Authored by @maker-studio/cds-maker-sdk (persona/security role).';
// A role named LABEL in the root business unit, made by the caller (the fake's maker).
const seedRole = (extra = {}) => (org) => org.seedRow('roles', { roleid: ROLE, name: LABEL, description: null, _businessunitid_value: org.IDS.businessUnit, ismanaged: false, _createdby_value: org.IDS.user, _modifiedby_value: org.IDS.user, ...extra });
async function securityHalt(spec, phases, failing, seed) {
  const route = directWriterRoute({ failing, orgOptions: { processFlowTables: true } });
  if (seed) seed(route.org);
  const run = await route.apply(spec, { phases, emit: () => {}, warn: () => {} });
  if (run.result) throw new Error('expected a halt, and the build finished');
  return run.error || run.refusal;
}
// The business process flow rows: a persona named in the flow's securityRoles is granted on the flow's backing table.
const bpfSpec = (name) => ({
  ...loopSpec(),
  // The persona's order table is declared and made in the same run, so its grant needs no key.
  entities: [...loopSpec().entities, { schemaName: 'contoso_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_notes', type: 'Text' }] }],
  personas: [persona('Dispatcher')],
  businessProcessFlows: [{ name, entity: 'contoso_ticket', status: 'Active', stages: [{ name: 'Triage', steps: [{ name: 'Notes', field: 'contoso_notes' }] }], securityRoles: { personas: ['Dispatcher'] } }],
});
// The SDK as the flow phase alone uses it.
const flowDouble = (over = {}) => ({
  queryRecords: async (entity) => (entity === 'businessunit' ? [{ businessunitid: BU }] : []),
  createArtifact: (type, def) => ({ id: '66666666-6666-6666-6666-666666666666', type, def }),
  pushArtifact: async (type, id) => ({ ok: true, id }),
  activateArtifact: async () => ({ ok: true }),
  updateRecord: async () => ({}),
  addSolutionComponent: async () => ({}),
  ...over,
});

// The check before a save of the app, over one record of an earlier refused save.
const conflictHalt = (text) => haltOf(() => require('../../../../../../plugins/model-apps/engine/features/app/save-conflict.js').createSaveConflicts(
  { list: () => [{ name: LABEL, text }], fileOf: (name) => name, header: () => null, displaced: () => [] },
  { environment: ENV, sha256Hex: (whole) => require('node:crypto').createHash('sha256').update(whole).digest('hex') },
).guard({ getArtifact: async () => ({ name: 'Now' }), diffArtifact: async () => ({ changes: [{ pointer: '/name', type: 'modified', oldValue: 'There', newValue: 'Now' }] }) }, 'app', APP, { key: 'app:contoso_app', label: () => LABEL, about: {} }).check());

// Each row raises one halt. `make({ failure })` — `failure` is the error a `by-failure` halt wraps, absent for a halt with none or for the refusal the production
// code itself makes — returns the halt. `quotes` says the halt's message holds the label (the control: its words alone read as transient).
const ROWS = {
  'security-role-failed': ({ failure }) => securityHalt(orderSpec({ personas: [persona(LABEL)] }), ORDER_PHASES, { view: { createPersonaRole: () => async () => { throw failure || new Error('same-name role is managed and cannot be adopted'); } } }),
  'role-grant-unresolved': ({ failure }) => securityHalt(orderSpec({ roleGrants: [grant({ role: LABEL })] }), ORDER_PHASES, { provision: { queryRecords: (real) => async (entity, query) => { if (entity !== 'role') return real(entity, query); if (failure) throw failure; return []; } } }, seedRole()),
  'role-grant-persona-overlap': () => securityHalt(orderSpec({ personas: [persona(LABEL)], roleGrants: [grant({ roleId: ROLE })] }), ORDER_PHASES, undefined, seedRole({ description: SDK_ROLE_MARK })),
  'role-grant-duplicate-target': () => securityHalt(orderSpec({ roleGrants: [grant({ role: LABEL }), grant({ roleId: ROLE })] }), ORDER_PHASES, undefined, seedRole()),
  'role-grant-failed': ({ failure }) => securityHalt(orderSpec({ roleGrants: [grant({ role: LABEL })] }), ORDER_PHASES, { view: { addEntityPrivilegesToRole: () => async () => { throw failure || new Error('entity does not support share access'); } } }, seedRole()),
  'bpf-role-grant-failed': ({ failure }) => securityHalt(bpfSpec(LABEL), BPF_PHASES, { view: { addEntityPrivilegesToRole: () => async () => { throw failure || new Error('read access unavailable on backing table'); } } }),
  'grant-view-unavailable': () => securityHalt(orderSpec({ personas: [persona(LABEL)] }), ORDER_PHASES, { provision: { withTransport: () => () => null } }),
  'bpf-unique-name-conflict': () => {
    let asked = 0;
    // The reuse query finds nothing; the query by the derived unique name finds a flow of another table, which a create would collide with.
    // The flow phase alone grants nothing, so it runs on a double of the SDK.
    return buildHalt(bpfSpec(LABEL), flowDouble({ queryRecords: async (entity) => { if (entity === 'workflow') { asked += 1; return asked === 1 ? [] : [{ workflowid: ROLE, name: 'Another flow', primaryentity: 'contoso_other' }]; } return entity === 'businessunit' ? [{ businessunitid: BU }] : []; } }), ['business-process-flows']);
  },
  'already-exists': () => haltOf(() => requireSuccessfulPush({ saved: false, error: Object.assign(new Error('permanent refusal'), { code: 'ARTIFACT_ALREADY_EXISTS' }) }, `view ${LABEL}`)),
  'ARTIFACT_CREATE_OUTCOME_UNKNOWN': () => haltOf(async () => { throw require('../../../../../../plugins/model-apps/scripts/host/push-outcome.js').unansweredCreateHalt(new ConnectionError(`${ENV}/api/data/v9.0/savedqueries?$select=savedqueryid`, 503, 'Service Unavailable', 'Service Unavailable'), { type: 'view', id: ROLE, name: LABEL }); }),
  'view-continuation-refused': () => haltOf(async () => { throw require('../../../../../../plugins/model-apps/scripts/host/push-outcome.js').viewContinuationRefused(LABEL, ROLE, 'its record of that create cannot be read'); }),
  'workspace-copy-unreadable': () => haltOf(async () => { throw require('../../../../../../plugins/model-apps/engine/managed/push-outcome.js').unreadableCopyHalt('view', ROLE, { name: LABEL, entityLogicalName: 'contoso_project' }, new Error(LABEL)); }),
  'version-conflict': () => haltOf(() => requireSuccessfulPush({ saved: false, error: Object.assign(new Error('permanent refusal'), { code: 'VERSION_CONFLICT' }) }, `view ${LABEL}`)),
  'app-header-unpublished': () => haltOf(() => haltOnUnpublishedAppHeader({ fetchArtifact: async () => ({}) }, APP, { saved: false, error: Object.assign(new Error('publish first'), { code: 'APP_DRAFT_HEADER_NOT_WRITABLE' }) }, LABEL)),
  'app-copy-unpushed-edits': () => haltOf(() => refuseUnpushedAppCopy({ listArtifacts: async () => [{ id: APP, isDirty: true }] }, APP, LABEL)),
  'save-conflict': () => conflictHalt(JSON.stringify({ version: 1, environment: ENV, type: 'app', id: APP, base: { name: 'Before' }, local: { name: LABEL } })),
  'save-conflict-unreadable': () => conflictHalt('{'),
  'default-view-held': () => haltOf(() => require('../../../../../../plugins/model-apps/engine/features/views/default-view-release.js').releaseHeldViews(
    { dataverse: { get: async () => ({ status: 200, body: { savedqueryid: ROLE, name: LABEL, description: null, fetchxml: '', layoutxml: '', returnedtypecode: 'contoso_project' } }) } },
    [{ logical: 'contoso_project', id: ROLE, sent: null }], { environment: ENV, sha256Hex: () => '0'.repeat(64) })),
  'sitemap-removal-unapproved': () => {
    const live = { siteMap: { areas: [{ groups: [{ subAreas: [{ type: 'URL', url: `https://contoso.example/help?q=${LABEL}` }] }] }] } };
    return haltOf(() => assertAuthorizedSitemapRewrite({ fetchArtifact: async () => ({}), getArtifact: async () => live }, APP, { areas: [] }, new Set(), 'app-shell'));
  },
  'reconciled-publish-failed': async ({ failure }) => reconciledPublishHalt([{ target: ['view', ROLE, [`view ${LABEL}`]], error: failure || Object.assign(new Error('permission denied'), { statusCode: 403 }) }]),
  'pages-locked': () => {
    const workspace = path.join(tempDir('halt-policy-lease'), LABEL);
    const held = acquireAppPagesLease(workspace, 'contoso_app');
    dirs.push(path.dirname(workspace));
    return haltOf(() => acquireAppPagesLease(workspace, 'contoso_app')).finally(() => held.release());
  },
  // Raised by the real entries: a second apply of the app while a first holds its lease, in a folder whose name reads as a transient error; and an
  // apply handed a lease that is no lease — the label itself.
  'build-locked': async () => {
    const workspace = path.join(tempDir('halt-policy-build'), LABEL);
    let halt;
    await buildModelApp(loopSpec(), { apply: true, workspaceDir: workspace, retryDelayMs: 0 }, {
      runBuild: async (s, o) => { halt = await haltOf(() => runSdkBuild(s, { ...o, buildLease: undefined, phases: [] })); return { ok: true, dryRun: false, created: {} }; },
    });
    return halt;
  },
  'build-lease-invalid': () => haltOf(() => runSdkBuild(loopSpec(), { apply: true, workspaceDir: path.join(tempDir('halt-policy-build'), LABEL), buildLease: LABEL, phases: [] })),
  // A --clear-workspace holding the workspace's lease while it moves the folder: the lease, and its claim reserved with the lease's own token.
  'workspace-busy': () => {
    const workspace = path.join(tempDir('halt-policy-build'), LABEL);
    const clearing = acquireLease(workspace);
    fs.writeFileSync(`${clearing.path}.reclaim`, clearing.token);
    return haltOf(() => runSdkBuild(loopSpec(), { apply: true, workspaceDir: workspace, phases: [] }));
  },
  'language-not-provisioned': () => haltOf(() => resolveLanguageCode({ spec: {}, languageCode: 1031, provisionedLanguages: async () => [1033] })),
  'localized-label-language-not-provisioned': () => haltOf(() => checkLocalizedLabelLanguages({ entities: [{ schemaName: LABEL, displayName: { 1033: 'Name', 3082: 'Nombre' }, columns: [] }] }, async () => [1033])),
  'table-probe-inconclusive': ({ failure }) => haltOf(() => findExistingTable({ dataverse: { get: async () => { throw failure || Object.assign(new Error('bad request'), { statusCode: 400 }); } } }, LABEL, { hasLocalizedLabels: true, attempts: 1 })),
  'SAMPLE_DATA_STATE_UNREAD': ({ failure }) => haltOf(() => decideUnkeyedSampleRows({ spec: keylessSpec(), provision: { dataverse: { get: async () => { throw failure || Object.assign(new Error('bad request'), { statusCode: 400 }); } } } })),
  'SAMPLE_DATA_PARENT_NOT_ADDED': () => haltOf(() => decideUnkeyedSampleRows({ spec: keylessSpec(), provision: { dataverse: { get: async (url) => ({ status: 200, body: /EntityDefinitions/.test(url) ? { EntitySetName: 'contoso_logs', PrimaryIdAttribute: 'contoso_logid' } : { '@odata.count': 1, value: [{ contoso_logid: APP }] } }) } } })),
};
// A table named as a transient error reads, whose one sample row has no key, and a row of another table bound to it.
function keylessSpec() {
  const table = (schemaName) => ({ schemaName, displayName: schemaName, primaryAttribute: { schemaName: 'contoso_name' }, columns: [] });
  return {
    entities: [table(LABEL), table('contoso_entry')],
    relationships: [{ type: 'OneToMany', referenced: LABEL, referencing: 'contoso_entry', lookup: { schemaName: 'contoso_parentid' } }],
    sampleData: { [LABEL]: [{ contoso_note: 'first' }], contoso_entry: [{ contoso_name: 'E', $parent: { entity: LABEL, match: { contoso_note: 'first' } } }] },
  };
}

for (const [code, make] of Object.entries(ROWS)) {
  const row = POLICY[code];
  test(`halt policy: ${code} is raised with a label that reads as a transient error, and ${row.kinds.includes('by-failure') ? 'follows the failure it wraps' : 'is never run again'}`, async () => {
    assert.ok(row, `${code} needs an entry in POLICY`);
    if (!row.kinds.includes('by-failure')) {
      const halt = await make({});
      assert.strictEqual(halt.code, code);
      assert.strictEqual(isTransientHalt(halt, { spec: loopSpec() }), false, 'a refusal a run again cannot change is not taken for a transient error');
      assert.strictEqual(isTransientHalt(new Error(halt.message)), halt.message.includes(LABEL), 'the control: where the halt quotes the label, its words alone would have read as transient');
      const { attempts, retried } = await attemptsFor(halt);
      assert.deepStrictEqual({ attempts, retried }, { attempts: 1, retried: 0 }, 'the real retry loop runs the build once');
      return;
    }
    for (const [what, failureOf] of REFUSALS) {
      const halt = await make({ failure: failureOf() });
      assert.strictEqual(halt.code, code, what);
      assert.strictEqual(isTransientHalt(halt, { spec: loopSpec() }), false, `${what}: a refusal is not a transient error, whatever the halt quotes`);
    }
    // The halt's own refusal — the one the production code makes when the doubles give no failure to wrap — is final too.
    const own = await make({});
    assert.strictEqual(isTransientHalt(own, { spec: loopSpec() }), false, 'the refusal the production code itself makes');
    assert.deepStrictEqual(await attemptsFor(own), { attempts: 1, retried: 0 });
    for (const [what, failureOf] of GENUINE) {
      const halt = await make({ failure: failureOf() });
      assert.strictEqual(halt.code, code, what);
      assert.strictEqual(isTransientHalt(halt, { spec: loopSpec() }), true, `${what}: a failure of the service is run again, for any label`);
      assert.ok(halt.message.includes(LABEL) || code === 'reconciled-publish-failed' || code === 'table-probe-inconclusive', `${what}: the halt quotes the label, and the label did not decide`);
    }
    const retried = await attemptsFor(await make({ failure: GENUINE[0][1]() }));
    assert.deepStrictEqual(retried, { attempts: 4, retried: 3 }, 'a 503 is run again, three times, as it always was');
  });
}

// 'bpf-role-unresolved' is raised when a flow's persona has no role id in this build. On the real route a persona role's answer is checked by
// the view the security phase sends it through before the flow grant reads it, so an answer without an id stops there, never retried.
test('halt policy: a persona role answered with no id (bpf-role-unresolved) is stopped by the security phase\'s view first, and is never run again', async () => {
  const halt = await securityHalt(bpfSpec(LABEL), BPF_PHASES, { view: { createPersonaRole: () => async (s) => ({ name: s.name }) } });
  assert.strictEqual(halt.code, 'ROLE_GRANT_UNAUTHORIZED');
  assert.match(halt.message, /The refused request was not sent\./);
  assert.strictEqual(isTransientHalt(halt, { spec: loopSpec() }), false);
  assert.deepStrictEqual(await attemptsFor(halt), { attempts: 1, retried: 0 });
});

// The halts without a row here are held beside their own doubles: the table must say where, and the file must hold them.
test('every halt without a row in this file names the test file that holds it, and that file raises it', () => {
  for (const [code, row] of Object.entries(POLICY)) {
    if (ROWS[code]) { assert.ok(!row.via || fs.existsSync(path.join(SORTED_TESTS_DIR, row.via)), `${code}: ${row.via}`); continue; }
    assert.ok(row.via, `"${code}" has no row in this file and names no other file that holds it`);
    const file = path.join(SORTED_TESTS_DIR, row.via);
    assert.ok(fs.existsSync(file), `${code}: ${row.via} does not exist`);
    assert.ok(fs.readFileSync(file, 'utf8').includes(`'${code}'`), `${code}: ${row.via} does not raise it`);
  }
});

// The failure the runner wraps, with its code: the one halt every failed step of the engine becomes.
test('halt policy: the runner\'s halt follows the failure it wraps — typed refusals, files and marked errors are final; a 429, a 503, a reset and the service\'s words are run again', async () => {
  const wrap = async (failure) => {
    const runner = makeRunner({ emit: () => {}, total: 1 });
    return haltOf(() => runner.run('data-model', `view ${LABEL}`, async () => { throw failure; }));
  };
  for (const [what, failureOf] of REFUSALS) {
    const halt = await wrap(failureOf());
    assert.strictEqual(isTransientHalt(halt), false, what);
    assert.ok(halt instanceof BuildHalt);
  }
  const refused = await wrap(require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js').refusal(`could not find "${LABEL}"`));
  assert.strictEqual(isTransientHalt(refused), false, 'an error the engine itself marks as a refusal');
  for (const [what, failureOf] of GENUINE) assert.strictEqual(isTransientHalt(await wrap(failureOf())), true, what);
  assert.strictEqual(isTransientHalt(await wrap(new Error('Microsoft.Crm.ObjectModel.CustomizationLockException: try again later'))), true, 'the service\'s words, in an error with no status');
  assert.strictEqual(isTransientHalt(await wrap(new Error('Sql error: Generic SQL error. Sql Number: 1205'))), true, 'a deadlock victim, in an error with no status');
  assert.strictEqual(isTransientHalt(await wrap(connectionError(500, 'Sql error: Generic SQL error. Sql Number: 1205'))), false, 'the deadlock signature in a 500 that names no code is words, and a status that says no is final: a deadlock victim is the generic SQL error code AND the signature, in the service\'s own answer');
  assert.strictEqual(isTransientHalt(await wrap(new ConnectionError(`${ENV}/api/data/v9.2/roles`, 500, ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205', { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }))), true, 'a deadlock victim the service answered with a 500 is run again: the generic SQL error code and the signature');
  assert.strictEqual(isTransientHalt(await wrap(connectionError(500, 'Internal server error', `${ENV}/api/data/v9.2/x?$filter=name eq '${LABEL}'`))), false, 'a url is not the service\'s words');
});

// The SDK writes a failed request's url in its message; from SDK commit 49ea472bb2626ceda10de0094d0ad38d578b72b0 on it writes it WITHOUT the query (everything from the first `?` up to a `#`),
// while `url` and a hidden transport reason's `diagnosticMessage` keep it whole:
//   earlier bundle   Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.2/contoso_tasks(contoso_code='timed out')?$select=contoso_name: <the transport's words>
//   that SDK         Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.2/contoso_tasks(contoso_code='timed out'): <the transport's words>
// The build's retry loop must run a failure as often in either case: the real bundle's own errors (whichever bundle this tree vendors), then the same failures in the shorter spelling, made as
// that SDK makes them so this holds on any bundle. A reset is run again three times; a sign-in failure on a path that names a timeout, and a 500 on a path that quotes the deadlock's signature, once.
test('halt policy: the real retry loop runs a failure the SDK words with the url without its query exactly as often as the same failure worded with the whole url', async () => {
  const PATH_WORDS = `${ENV}/api/data/v9.2/contoso_tasks(contoso_code='timed out')?$select=contoso_name`;
  const DEADLOCK_PATH = `${ENV}/api/data/v9.2/roles(name='Sql Number: 1205')?$select=roleid`;
  const WITH_LABEL = `${ENV}/api/data/v9.2/roles?$filter=name eq '${LABEL}'`;
  const SIGN_IN = "Failed to get Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.";
  const GENERIC = 'Sql error: Generic SQL error.';
  const DEADLOCK = ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205';
  const own = (error, name, value) => Object.defineProperty(error, name, { value, enumerable: false, writable: false, configurable: true });
  // As the bundle makes them: a reason it hides (the cause handed to its constructor), the plugin's transport (engine/transport/dataverse-shim.js: the cause attached after), an answer's body.
  const real = {
    reset: () => new ConnectionError(WITH_LABEL, 0, 'Request failed: read ECONNRESET', new Error('Request failed: read ECONNRESET')),
    signIn: () => own(new ConnectionError(PATH_WORDS, 0, SIGN_IN), 'cause', new Error(SIGN_IN)),
    generic: () => new ConnectionError(DEADLOCK_PATH, 500, GENERIC, { error: { code: '0x80044150', message: GENERIC } }),
    deadlock: () => new ConnectionError(DEADLOCK_PATH, 500, DEADLOCK, { error: { code: '0x80044150', message: DEADLOCK } }),
  };
  const shown = (url) => url.replace(/^([^?#]*)\?[^#]*/, '$1');
  const sdkShaped = (message, statusCode, url) => Object.assign(new Error(message), { code: 'CONNECTION_ERROR', statusCode, url });
  const shorter = {
    reset: () => own(own(sdkShaped(`Transport failure reaching ${shown(WITH_LABEL)}.`, 0, WITH_LABEL), 'diagnosticMessage', `Transport failure reaching ${WITH_LABEL}: Request failed: read ECONNRESET`), 'cause', new Error('Request failed: read ECONNRESET')),
    signIn: () => own(sdkShaped(`Transport failure reaching ${shown(PATH_WORDS)}: ${SIGN_IN}`, 0, PATH_WORDS), 'cause', new Error(SIGN_IN)),
    generic: () => own(sdkShaped(`HTTP 500 from ${shown(DEADLOCK_PATH)}: ${GENERIC}`, 500, DEADLOCK_PATH), 'cause', { error: { code: '0x80044150', message: GENERIC } }),
    deadlock: () => own(sdkShaped(`HTTP 500 from ${shown(DEADLOCK_PATH)}: ${DEADLOCK}`, 500, DEADLOCK_PATH), 'cause', { error: { code: '0x80044150', message: DEADLOCK } }),
  };
  const RUN_AGAIN = { attempts: 4, retried: 3 };
  const ONCE = { attempts: 1, retried: 0 };
  for (const [what, made] of [['the bundle', real], ['the url without its query', shorter]]) {
    assert.deepStrictEqual(await attemptsFor(made.reset()), RUN_AGAIN, `${what}: a reset with no code, its reason hidden, is run again`);
    assert.deepStrictEqual(await attemptsFor(made.signIn()), ONCE, `${what}: a sign-in failure is not, whatever the path names`);
    assert.deepStrictEqual(await attemptsFor(made.generic()), ONCE, `${what}: a 500 under the generic SQL code is not, whatever the path quotes`);
    assert.deepStrictEqual(await attemptsFor(made.deadlock()), RUN_AGAIN, `${what}: a deadlock victim is`);
  }
});

// The table list the build falls back to when the narrow read of a table is inconclusive, answered with a success that is no list of tables — a sign-in page, here — through the
// guard every SDK a script makes carries (engine/transport/collection-answers.js guardTableLists): the build cannot tell whether the table exists, and stops before any create.
test('halt policy: table-list-unreadable is raised for a table named like a transient error, and is never run again', async () => {
  const { guardTableLists } = require('../../../../../../plugins/model-apps/engine/transport/collection-answers.js');
  const tableList = guardTableLists({ get: async () => ({ status: 200, headers: {}, body: '<html><title>Sign in to your account</title></html>' }) });
  const provision = {
    dataverse: { get: async () => ({ status: 500, headers: {}, body: { error: { message: 'An unexpected error occurred.' } } }) },
    findTables: () => tableList.get(`${ENV}/api/data/v9.2/EntityDefinitions?$select=LogicalName,SchemaName,EntitySetName,DisplayName,IsCustomEntity`),
  };
  const halt = await haltOf(() => findExistingTable(provision, LABEL));
  assert.strictEqual(halt.code, 'table-list-unreadable');
  assert.strictEqual(halt.recoverable, true, 'a run after signing in again goes on from here');
  assert.strictEqual(isTransientHalt(halt, { spec: loopSpec() }), false, 'a success that is no list of tables is a verdict, whatever the table is called');
  assert.strictEqual(isTransientHalt(new Error(halt.message)), true, 'the control: the halt quotes the table\'s name, and its words alone would have read as transient');
  assert.deepStrictEqual(await attemptsFor(halt), { attempts: 1, retried: 0 }, 'the real retry loop runs the build once');
});

// A push the SDK refused by value, with the code the SDK gave: the halt it becomes follows the failure.
test('halt policy: a push refused by value follows the SDK\'s failure — a code it gave is final, a 503 is run again — and the label cannot change either', () => {
  const push = (error) => { try { requireSuccessfulPush({ saved: false, error }, `view ${LABEL}`); } catch (e) { return e; } return null; };
  assert.strictEqual(isTransientHalt(push(Object.assign(new Error('permanent refusal'), { code: 'VALIDATION_ERROR' }))), false);
  assert.strictEqual(isTransientHalt(push(connectionError(503, 'The service is unavailable.'))), true);
  assert.strictEqual(isTransientHalt(push(connectionError(400, 'Bad request'))), false);
  assert.strictEqual(push(connectionError(503, 'x')).code, 'CONNECTION_ERROR', 'the halt keeps the code the SDK gave, which a phase\'s skipIf matches on');
});

// The SDK's own sentence, from the bundle. `enrichDefaultViews` of a build without --publish picks the table's default views, saves each and publishes them, and when that publish fails it throws an SdkError of
// its own — a sentence that names the table and holds the publish error's message, with no cause. The service's answer is in it and the maker's table is too, and a logical name is any word, with a prefix
// (`contoso_customizationlockexception`): so what the rule reads out of it is checked on the error the real bundle builds, not on one written to look like it. The bundle reads and saves the table's
// platform-made default views on the stateful fake Dataverse (helpers/fake-dataverse.js); only the answer to the publish is replaced:
//   POST /PublishXml  → `statusCode` > 0: { status, body: { error: { message } } }, the service's answer, which the SDK turns into its ConnectionError;
//                       `statusCode` 0: the transport throws the words after the SDK's "Request failed: ", which the SDK adds again.
async function bundleWrapper(table, publishError) {
  const fake = createFakeDataverse({ entities: { [table]: { attributes: { contoso_name: 'String', contoso_description: 'String' } } } });
  fake.seedDefaultViews(table, 'Items');
  const httpClient = {
    ...fake.httpClient,
    post: async (url, body, options) => {
      if (!/\/PublishXml$/.test(new URL(url).pathname)) return fake.httpClient.post(url, body, options);
      // The case's own words: its ConnectionError's message is "HTTP <status> from <url>: <words>" or "Transport failure reaching <url>: <words>".
      const words = publishError.message.slice(publishError.message.indexOf(`${publishError.url}: `) + publishError.url.length + 2);
      if (publishError.statusCode > 0) return { status: publishError.statusCode, headers: {}, body: { error: { message: words } } };
      throw new Error(words.replace(/^Request failed: /, ''));
    },
  };
  const sdk = createMakerSdk({ instanceUrl: ENV, workspaceStorage: createNodeWorkspaceStorage(tempDir('halt-policy-sdk')), httpClient });
  await sdk.initWorkspace();
  return sdk;
}
const defaultViewsSpec = (table) => ({
  ...loopSpec(),
  entities: [{ schemaName: table, primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_description', displayName: 'Description', type: 'Text' }] }],
});

test('halt policy: the real SDK\'s sentence around a failed publish of the default views is read through — a table called like a lock does not make a 403 run again, a throttle, a lock and a reset still do', async () => {
  const publishUrl = `${ENV}/api/data/v9.2/PublishXml`;
  const CASES = [
    ['a 403', new ConnectionError(publishUrl, 403, 'permission denied'), 1],
    ['a 400', new ConnectionError(publishUrl, 400, 'The request is not valid'), 1],
    ['a 404', new ConnectionError(publishUrl, 404, 'Not found'), 1],
    ['a certificate nobody trusts', new ConnectionError(publishUrl, 0, 'Request failed: unable to verify the first certificate'), 1],
    ['a 429', new ConnectionError(publishUrl, 429, 'Too many requests.'), 4],
    ['a 503', new ConnectionError(publishUrl, 503, 'Service Unavailable'), 4],
    ['a lock, in the service\'s words alone, on a 500 — the wrapped publish carries no code, and a status that says no is final', new ConnectionError(publishUrl, 500, 'CustomizationLockException: another solution install is running'), 1],
    ['a reset of the connection', new ConnectionError(publishUrl, 0, 'Request failed: read ECONNRESET'), 4],
  ];
  for (const table of ['contoso_item', 'contoso_customizationlockexception']) {
    for (const [what, publishError, attempts] of CASES) {
      const enriching = await bundleWrapper(table, publishError);
      const sdk = { enrichDefaultViews: enriching.enrichDefaultViews.bind(enriching) };
      // On a table the run made itself: the SDK publishes what it saved only there.
      const halt = await haltOf(() => runSdkBuild(defaultViewsSpec(table), { sdk, provisionSdk: sdk, apply: true, phases: ['views'], createdTables: new Set([table]) }));
      assert.strictEqual(halt.code, 'ENRICH_DEFAULT_VIEWS_PUBLISH_FAILED', `${what}, ${table}: the halt the runner raises for the SDK's own error`);
      assert.match(halt.cause.message, new RegExp(`^enrichDefaultViews: 2 view\\(s\\) on '${table}' were saved but the (?:publish FAILED, so none of them is live|answer to the publish did not show whether it applied, so they may not be live) \\(`), `${what}, ${table}: the sentence is the bundle's`);
      assert.strictEqual(isTransientHalt(halt), attempts > 1, `${what}, ${table}`);
      assert.deepStrictEqual(await attemptsFor(halt), { attempts, retried: attempts - 1 }, `${what}, ${table}: how often the real retry loop runs the build`);
    }
  }
});

// The answer a service gives to a READ the real SDK makes — and echoes the table in. The SDK builds its own ConnectionError for it (the status, the url, and the body as its cause), the real views phase raises the halt, and the
// real retry loop is counted: what runs the build four times is what the service said by status or by code, and never a word of an answer that quotes the maker's table.
async function viewsReadFailing(answer) {
  const sdk = createMakerSdk({
    instanceUrl: ENV,
    workspaceStorage: createNodeWorkspaceStorage(tempDir('halt-policy-sdk')),
    httpClient: { get: async () => answer },
  });
  await sdk.initWorkspace();
  return sdk;
}
// `made`: the run made the table itself, so the SDK reads its default views; of a table that was there the build reads them (default-view-additions.js).
async function attemptsOfTheLoop(spec, sdk, phases, { made = false } = {}) {
  let attempts = 0;
  const lines = [];
  try {
    await buildModelApp(spec, { apply: true, env: ENV, retryDelayMs: 0, appDir: tempDir('halt-policy-app') }, {
      sdk, provisionSdk: sdk, sleep: async () => {}, log: (m) => lines.push(String(m)), warn: () => {}, verify: async () => ({ ok: true }),
      discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }),
      runBuild: async (s, o) => { attempts += 1; if (made) s.entities.forEach((e) => o.createdTables.add(e.schemaName)); return runSdkBuild(s, { ...o, phases }); },
    });
  } catch { /* the halt the loop ends with */ }
  return attempts;
}

test('halt policy: the real SDK\'s read of a table called like a lock is run once for a 403, a 400 or a 404 that echoes it — and again for a throttle, an unavailable service and a condition the service names by its code', async () => {
  for (const table of ['contoso_item', 'contoso_customizationlockexception']) {
    const body = (message, code) => ({ error: { ...(code ? { code } : {}), message } });
    const CASES = [
      ['a 403 that names the privilege derived from the table', 403, body(`Principal user is missing prvRead${table} privilege.`), 1],
      ['a 400 that names the table', 400, body(`The entity '${table}' does not contain the specified attribute 'contoso_missing'.`), 1],
      ['a 404 that names the segment', 404, body(`Resource not found for the segment '${table}s'.`), 1],
      ['a 500 whose words say SQL timeout, under the code every SQL failure shares', 500, body('SQL timeout expired.', '0x80044150'), 1],
      ['a 500 under the code every SQL failure shares, beside another SQL number (a constraint)', 500, body(' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 547', '0x80044150'), 1],
      ['a 500 that carries the deadlock signature and no code', 500, body(' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205'), 1],
      ['a 500 that carries the deadlock signature under the code of a missing privilege', 500, body(' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205', '0x80040220'), 1],
      ['a 403 that holds the words of a lock, under the code of a missing privilege', 403, body(`Principal user is missing prvRead${table} privilege. CustomizationLockException: try again later`, '0x80040220'), 1],
      ['a 429', 429, body('Too many requests.'), 4],
      ['a 502', 502, body('Bad gateway'), 4],
      ['a 503', 503, body('Service Unavailable'), 4],
      ['a 504', 504, body('Gateway timeout'), 4],
      ['a 500 the service names as a SQL timeout by its code', 500, body('SQL timeout expired.', '0x80044151'), 4],
      // SQL rolled the request back as a deadlock victim: the generic SQL error code, and the platform's signature in the service's own answer. The build runs again, three times, as it did before the retry read the structure of a failure.
      ['a 500 the service names as a SQL deadlock victim by its code and the platform\'s signature', 500, body(' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205', '0x80044150'), 4],
      // The number that counts is the last the answer gives: a name quoted in the SQL text is not the platform's diagnostic, before another number or before the deadlock's.
      ['a 500 under the code every SQL failure shares whose message quotes a name spelled like the deadlock signature, before the platform\'s own SQL 2627', 500, body(ECHOED_UNIQUE_KEY, '0x80044150'), 1],
      ['the same before the platform\'s own deadlock diagnostic', 500, body(ECHOED_UNIQUE_KEY.replace('Sql Number: 2627', 'Sql Number: 1205'), '0x80044150'), 4],
      ['a 409 the service names as a customization lock by its code', 409, body('Cannot start the requested operation [Publish] because there is another [EntityCustomization] running at this moment.', '0x8004F064'), 4],
    ];
    for (const [what, status, answerBody, attempts] of CASES) {
      const sdk = await viewsReadFailing({ status, headers: {}, body: answerBody });
      for (const made of [true, false]) assert.strictEqual(await attemptsOfTheLoop(defaultViewsSpec(table), sdk, ['views'], { made }), attempts, `${what}, ${table}, ${made ? 'the SDK\'s read' : 'the build\'s'}`);
    }
  }
});

// A persona's role is created by the REAL SDK (`createPersonaRole` posts the role under the persona's name), in the real security phase and the real retry loop. The name a maker gives a persona is the role's name, and a role whose name is
// taken is refused with a SQL unique-key violation (2627) that QUOTES the name: so a persona called `Sql Number: 1205` is in the answer to a failure that no run again can change. The platform's own diagnostic comes after the name.
async function personaRoleRefused(label, messageFor) {
  const names = [];
  // The real SDK's role create, answered by the service with `messageFor(name)`; everything else is the fake environment's.
  const route = directWriterRoute({ transport: (request) => async (req) => {
    if (req.method !== 'POST' || !/\/roles$/.test(new URL(req.url).pathname)) return request(req);
    const { name } = JSON.parse(req.body);
    names.push(name);
    return { statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80044150', message: messageFor(name) } }) };
  } });
  const spec = orderSpec({ personas: [persona(label)] });
  // The order table is made by an earlier run, so each attempt of this one is admitted afresh with the keys the refusal prints for it.
  assert.ok((await route.apply(loopSpec(), { phases: ['solution', 'data-model'] })).result);
  const asked = await route.apply(spec, { phases: ['security'] });
  const authorize = asked.refusal.lines.filter((l) => /^\s*--authorize /.test(l)).map((l) => l.trim().slice('--authorize '.length));
  let attempts = 0;
  try {
    await buildModelApp(spec, { apply: true, env: ENV, retryDelayMs: 0, appDir: tempDir('halt-policy-app') }, {
      sdk: {}, provisionSdk: {}, sleep: async () => {}, log: () => {}, warn: () => {}, verify: async () => ({ ok: true }),
      discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }),
      runBuild: async () => {
        attempts += 1;
        const run = await route.apply(spec, { phases: ['security'], authorize, emit: () => {}, warn: () => {} });
        if (run.error || run.refusal) throw run.error || run.refusal;
        return run.result;
      },
    });
  } catch { /* the halt the loop ends with */ }
  return { attempts, sends: names.length, names };
}

// A role create is a grant-bearing write: it is sent once, and whatever answer it gets ends the run without running the phase again
// (a deadlock too), so the run never sends it twice. What this still pins is that the name cannot make the halt read as anything else.
test('halt policy: a persona named like the deadlock signature does not make the unique-key violation its role gets a deadlock — through the real SDK\'s role create, the real security phase and the real loop — and a genuine deadlock on that create is not sent again either', async () => {
  const unique = (name) => ` Sql error: Violation of UNIQUE KEY constraint 'ndx_name'. Cannot insert duplicate key. The duplicate key value is (${name}). CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627`;
  const constraint = (name) => unique(name).replace('Sql Number: 2627', 'Sql Number: 547');
  const deadlock = () => ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205';
  const CASES = [
    ['an ordinary name, a unique-key violation (SQL 2627)', 'Dispatcher', unique, 1],
    ['a name spelled like the deadlock signature, a unique-key violation (SQL 2627)', 'Sql Number: 1205', unique, 1],
    ['the same name, a constraint (SQL 547)', 'Sql Number: 1205', constraint, 1],
    ['an ordinary name, a genuine deadlock (SQL 1205)', 'Dispatcher', deadlock, 1],
    ['a name spelled like the deadlock signature, a genuine deadlock (SQL 1205)', 'Sql Number: 1205', deadlock, 1],
  ];
  for (const [what, label, messageFor, attempts] of CASES) {
    const out = await personaRoleRefused(label, messageFor);
    assert.ok(out.names.length > 0 && out.names.every((name) => name.includes(label)), `${what}: the real SDK sent the name the maker gave`);
    assert.strictEqual(out.attempts, attempts, `${what}: how often the real loop runs the security phase`);
    assert.strictEqual(out.sends, attempts, `${what}: one role create for each`);
  }
});

// The transport's own failures, through the PRODUCTION HTTP client, the real SDK (which wraps what the client throws in a ConnectionError of status 0 and keeps it as the cause) and the real retry loop. A certificate that does not verify
// quotes the names it carries, and a name can spell a transport code: it is a fact about this machine, never a blip — by Node's code when the transport gave one, and by the certificate's own phrases when it did not.
test('halt policy: a certificate failure whose names spell a transport code is run once through the real HTTP client, the real SDK and the real loop — and a reset, with or without Node\'s code, is run again', async () => {
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const CASES = [
    ['a certificate that does not name the host, with its code', { error: ALTNAME_FAILURE, code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, 1],
    ['the same failure from a transport that reports no code', { error: ALTNAME_FAILURE }, 1],
    ['a certificate nobody trusts', { error: 'unable to verify the first certificate', code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }, 1],
    ['an unknown host', { error: 'getaddrinfo ENOTFOUND contoso.invalid', code: 'ENOTFOUND' }, 1],
    ['a reset, with its code', { error: 'read ECONNRESET', code: 'ECONNRESET' }, 4],
    ['a reset, from a transport that reports no code', { error: 'read ECONNRESET' }, 4],
  ];
  for (const table of ['contoso_item', 'contoso_customizationlockexception']) {
    for (const [what, failure, attempts] of CASES) {
      const httpClient = createAzHttpClient(ENV, { getToken: () => 'TOK', sleep: async () => {}, random: () => 0, request: async () => failure });
      const sdk = createMakerSdk({ instanceUrl: ENV, workspaceStorage: createNodeWorkspaceStorage(tempDir('halt-policy-sdk')), httpClient });
      await sdk.initWorkspace();
      for (const made of [true, false]) assert.strictEqual(await attemptsOfTheLoop(defaultViewsSpec(table), sdk, ['views'], { made }), attempts, `${what}, ${table}, ${made ? 'the SDK\'s read' : 'the build\'s'}`);
    }
  }
});
