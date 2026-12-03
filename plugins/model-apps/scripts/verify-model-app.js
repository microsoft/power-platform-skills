#!/usr/bin/env node
'use strict';
// verify-model-app: reconcile an App Spec against the DEPLOYED app and report any missing artifacts
// (entities/columns/views/charts/forms/sitemap subareas + icons). Read-only: it only READS the org — no
// create/update/delete — and writes nothing into the app folder. Its SDK works in a throwaway temporary
// workspace, removed when the run ends, so it never opens the folder's persistent `.maker-workspace` (which belongs
// to the environment it was first opened for, and is the build's). `--workspace` (default
// <spec-dir>/.maker-workspace) names only where the build's baseline, `last-applied.json`, is READ from.
// Exit non-zero if anything declared is missing — catches silent partial builds.
//
// Usage: node verify-model-app.js --env <orgUrl> --spec @<app-folder>/app-spec.json [--language-code|--languageCode <lcid>] [--workspace <dir>]
//
// `--language-code <lcid>` (or `--languageCode`) is the flag the build takes (build-model-app.js), and is read the same way: pass it when the build was
// run with it. A form's tab and section labels are written in the build's authoring language — that flag, else the spec's `languageCode`, else the
// organization's base language — and verify holds the labels the spec writes as strings to the same one, so a build run with the flag in an organization
// whose base language is another one is verified only when verify is given the flag too (or the spec pins `languageCode`). Without either, verify
// uses the organization's base language. When it can establish no language at all — the organization cannot be read — those labels are neither passed
// nor failed: they are listed under `unverified`, in the output and in the result JSON, with the reason and the flag that settles it.
//
// A language is also one the form's READ may not carry. The platform decides which languages' labels go into the FormXML a caller reads, and it can
// return fewer than the form stores (live: a form built with Spanish captions in an English-language organization, the Spanish captions stored, reads
// back with every label in English). When no label of the form's FormXML is in the language a label is compared in, that label is not missing — the read
// cannot show it — so it is read from a TRANSLATION EXPORT of the app's solution instead: one `ExportTranslation` request (readerFor's translationLabels,
// lib/translation-labels.js), made only when such a caption is there to check and shared by the whole run, which carries every provisioned language — the
// published layer — keyed by the id of each tab and section. A caption it shows right passes and one it shows different, or not at all, is a mismatch.
// What it cannot settle (the export fails or cannot be read, or has no row for the element) is listed under `unverified` as before, with the reason, the
// languages the read does carry and what to do (check it in Power Apps with that language, or, for a label written as a string, verify in a language the
// read carries); a label map is compared at the languages the read carries, and for the others the same way. A language the read does carry is compared
// strictly, as ever, from the read. COST: the export is one request — 7.5–11.2 s for a solution of one table, more as the solution grows, because it
// exports every label of it — sent once and never again on a throttled or unavailable answer; a run with no such caption makes none.
//
// Result JSON: { ok, present, total, missing, errors } and, only when a check could not be decided, `unverified: [ "<kind>:<name> (<reason>)" ]`.
// `unverified` does not change `ok` or the exit status.
//
// Every `WARNING:` line this prints on stderr is also in the result, as the optional `warnings: [ "<message>" ]`: the same messages, without the prefix,
// in the order they were printed, and left out when there is none. They are the spec's own (validateAppSpec's — among them the findings that verification
// alone downgrades from errors to warnings: a relationship-name collision and the two column rules) and, last, a page workspace the run could not remove.
// A caller that reads only the JSON would otherwise lose what a person reads on stderr. `warnings` does not change `ok` or the exit status, and it is there
// on a failed verification and on a refused spec ({ ok: false, errors, warnings }) as on a passed one. A run that stops on an unexpected error prints that
// error on stderr and no JSON, as ever.
//
// The result is pure ASCII: every character above U+007E — the em dash of a warning, a Spanish label or a Japanese form name in a message, an accented folder name — is a `\uXXXX`
// escape, which any JSON parser reads back as the original text. A raw one is garbled by the code page of the console that captures it (Windows PowerShell 5.1 reads a child's
// stdout as OEM text), and an agent reads this off a console. stderr is for people and is not escaped.

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, validateFlags, readLanguageCodeFlag, readJsonArg, emitResult, dataverseOrigin } = require('./lib/dataverse-auth.js');
const { createAzHttpClient } = require('./lib/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { standaloneClient } = require('./host/standalone-read.js');
const { readTranslationLabels, isTranslationExport } = require('./lib/translation-labels.js');
require('./lib/lexer-alone.js'); /* MODEL_APPS_LEXER_ALONE is sampled as this entry loads, as when it loaded the page readers */ const { lazyFunctions } = require('../engine/support/lazy-functions.js'); const { verifySpec } = lazyFunctions(() => require('./lib/verify-spec.js'));
const { readBaseline } = lazyFunctions(() => require('./lib/deployed-baseline.js'));
const { readVerifyManifest, readLiveForm } = lazyFunctions(() => require('./lib/declared-form-io.js'));
const { readLiveDashboard } = lazyFunctions(() => require('./lib/declared-dashboard-io.js'));
const { readLiveRule } = lazyFunctions(() => require('./lib/declared-rule-io.js'));
const { readLiveBpf } = lazyFunctions(() => require('./lib/declared-bpf-io.js'));
const { appUniqueName } = require('../engine/contract/app-unique-name.js');
const { enginePluginVersion, ownVersionWords } = lazyFunctions(() => require('./lib/app-spec.js'));
const { createNodeVerifyEngine, ownVerifyCheck, rethrow } = require('./host/engine-node-core.js'); const { heldRequest } = require('./host/engine-node-core.js'); /* this command's check, handed to the host once as this entry is first evaluated; the host calls that binding, never the export (ownVerifyCheck) */ const ownCheck = ownVerifyCheck(module, verifyDeployment);
const { makeGenpageSdk } = lazyFunctions(() => require('./lib/genpage-sdk.js'));
const { leftOnDiskWarning } = require('../engine/support/left-on-disk.js');
const { makeTempWorkspace, sdkWorkspace } = require('./lib/temp-workspace.js');
const { assertSafeOutputDir } = require('./lib/safe-fs.js');
// The app's id and the ids of the roles associated with it live in engine/features/app/app-roles.js: the design document reads the same relationship. Still exported from here.
const { appIdFor, appRoleIdsFor } = require('../engine/features/app/app-roles.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { componentTargetsFor } = require('../engine/verify/component-targets.js');
const { sitemapXmlFor, createVerifyReader, PAGE_READS_END_WAIT_MS } = require('../engine/verify/verify-reader.js');
const { verifyReaderHost } = require('./host/verify-node.js');
// What the reader takes from this command's own bindings, as they are: the translation export (taken as this entry loads) and the declared
// artifacts' readers (each lazy group loaded at its first call). The reader calls each bare, as this file called them.
const readerHost = verifyReaderHost({ readTranslationLabels, readLiveForm, readLiveDashboard, readLiveRule, readLiveBpf });

// An SDK on a THROWAWAY workspace — a temporary folder `dispose()` removes — and never on the app folder's own.
//
// For the run's own reads: every one of them goes to the server (queries, catalog and relationship reads,
// the privilege and setting reads), so nothing in the app folder's workspace could answer them, and opening it
// would only tie a read-only verify to the environment that workspace was first opened for (the SDK refuses a
// workspace for another one, WORKSPACE_ORG_MISMATCH) — a folder built in one environment and imported into another
// could not be verified there — and bind a folder that has no workspace yet to whichever environment verified first.
//
// For a dashboard read (readerFor's dashboardComponents) the tiles verify checks must be the server's: read
// through the build's own workspace, a copy holding unpushed edits — or one another writer changed mid-read — was
// what got verified, and a forced refresh there could discard a concurrent writer's edit. A fresh workspace has no
// local copy to read, discard or race with, and a fresh SDK no cached read to hand back. One per read, not per run:
// a second read of the same dashboard must not come from the first one's cache.
async function throwawaySdk(env, httpClient, prefix, sdkOptions) {
  const dir = makeTempWorkspace(prefix);
  const { holdSdk, cleanup } = sdkWorkspace(dir);
  try {
    return { sdk: await makeProvision(env, dir, httpClient, sdkOptions, holdSdk), dispose: () => cleanup({ quietly: true }) };
  } catch (e) {
    cleanup({ quietly: true });
    throw e;
  }
}

// The reader for ONE dashboard read: a throwaway SDK (throwawaySdk), deleted after it. The HTTP client — and with it
// the Azure CLI token — is shared: `opts.httpClient` (the run's own), else one made on the first read. A client per
// read ran `az account get-access-token` once per dashboard. `opts.makeClient` is a test seam.
function isolatedReaderFor(env, opts = {}) {
  let client = opts.httpClient || null;
  const makeClient = opts.makeClient || createAzHttpClient;
  // sdkOptions.themeReads: the theme's read (readerFor's appTheme), strict theme policy (lib/app-theme-reads.js), `verify-theme-` folder, read where it always was. Without it, `throwawayPrefix` names the folder ALONE (the engine's lease judges its own theme reads): one of the two names, else refused before a folder is made.
  const nameOnly = (options) => { const named = options ? options.throwawayPrefix : undefined; if (named === undefined) return 'verify-dashboard-'; if (['verify-theme-', 'verify-dashboard-'].includes(named)) return named; throw new TypeError('verify: a throwaway folder is named verify-theme- or verify-dashboard-'); };
  return async (sdkOptions) => throwawaySdk(env, client || (client = makeClient(env, nodeTransport(env))), sdkOptions && sdkOptions.themeReads ? 'verify-theme-' : nameOnly(sdkOptions), sdkOptions);
}

async function makeProvision(env, workspaceDir, httpClient = createAzHttpClient(env, nodeTransport(env)), sdkOptions = {}, holdSdk = (sdk) => sdk) {
  // A link at the workspace root would make the SDK storage follow it. Refuse before the
  // factory runs. An explicit real directory is created if missing, then re-checked.
  // The module's own fs, not a second copy: a caller that replaced fs must see the same create.
  assertSafeOutputDir(workspaceDir, { create: true, fs });
  const { createMakerSdk, createNodeWorkspaceStorage } = require('./lib/maker-sdk.js');
  const sdk = holdSdk(createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(workspaceDir), instanceUrl: env, httpClient, ...(sdkOptions && sdkOptions.themeReads ? { themeReads: true } : {}) }));
  await sdk.initWorkspace();
  // Only the SDK is returned. The raw `httpClient` used to come back with it because the role
  // privilege check had no SDK surface to read `EntityDefinitions(...)?$select=Privileges`; the
  // vendored bundle now exposes `getEntityPrivileges`, so that escape hatch is gone. Handing the
  // raw transport back with no caller is worse than useless — it advertises a bypass of the SDK
  // that this file deliberately no longer takes.
  return sdk;
}

// The reader verifySpec reads the deployed app through, and the app's sitemap XML, are engine/verify/verify-reader.js's; this command
// hands the reader the Node work it cannot do itself (readerHost, below). Both are still exported from here.
function readerFor(sdk, appUnique, opts) {
  return createVerifyReader(sdk, appUnique, opts, readerHost);
}

// Runs the inspection with the run's SDK (GETs of the tables' `appaction` rows only) and answers what verify prints: `ok`,
// the counts and one line per control that did not pass. It never throws: an inspection that cannot run is a failed
// requested check, reported by its code and HTTP status (findingOf — never the service's words). The helper is loaded only
// here, so a verify without the flag reads nothing it did not read before.
async function inspectComponents(sdk, spec) {
  const commands = componentTargetsFor(spec);
  if (!commands.length) return { ok: true, summary: { pass: 0, fail: 0, unverified: 0 }, problems: [], note: 'the spec declares no command controls, so there was nothing to inspect' };
  const { verifyFeatures, describeFeatureCheck } = require('../engine/verify/feature-verify.js');
  try {
    const fv = await verifyFeatures(sdk, { commands, dashboards: [] });
    return { ok: fv.ok, summary: fv.summary, problems: fv.checks.filter((c) => c.status !== 'pass').map(describeFeatureCheck) };
  } catch (err) {
    const { findingOf } = require('../engine/support/readonly-operations.js');
    const f = findingOf(err, 'INSPECTION_FAILED');
    return { ok: false, summary: null, problems: [`UNVERIFIED component inspection could not run: ${f.code}${f.statusCode !== undefined ? ` (HTTP ${f.statusCode})` : ''}: ${f.message}`] };
  }
}

// An agent reads the result off a console, and Windows PowerShell 5.1 decodes a child's stdout with the OEM code page: the UTF-8 bytes of an em dash in a warning reach it as three other
// characters, and a Spanish label or a Japanese form name in a message as others still. `ascii` writes every character above U+007E as a `\uXXXX` escape instead — the same JSON to any
// parser, and nothing a code page can garble (asciiJson in lib/dataverse-auth.js). It is for the result only: stderr is for people and is written as it is.
const RESULT_AS_ASCII = { ascii: true };

// The workspace refusals verifyDeployment throws, which main() reports itself (emitResult) and does not leave to main().catch — as when the check
// was inline in main(). Identity only: a WeakSet holds nothing alive and carries nothing from one run to the next.
const workspaceRefusals = new WeakSet();

// The verification itself, for a spec the engine's app.verify accepted: the workspace check, the reads and the comparison, and the disposal of what
// the run opened. It prints nothing but its warnings (through `warn`) and returns what main() prints: `report` is verifySpec's, `components`
// the --inspect-components answer (undefined without it). It is the environment port of the engine's `app.verify`
// (host/engine-node-host.js); a refused workspace link is thrown, which main() reports exactly as it did when it was inline. `getToken` is the one-process
// dispatcher's: the engine's token for this run, in place of this process's own memo; the CLI gives none.
async function verifyDeployment({ env, spec, specPath, workspaceDir, languageCode, inspectComponents: inspect }, { warn, getToken }) {
  // Only the build's baseline is READ from here, so nothing is created: a folder that does not exist (or cannot be
  // inspected) is simply one with no baseline. A LINK at the folder is still refused, as everywhere else the plugin
  // takes a workspace — the baseline would be read from wherever the link points.
  try {
    assertSafeOutputDir(workspaceDir, { fs });
  } catch (err) {
    if (!(err && err.reason === 'uninspectable')) {
      const refusal = err instanceof Error ? err : new Error(String(err));
      workspaceRefusals.add(refusal);
      throw refusal;
    }
  }
  // The one request this run sends once whatever answers it is the translation export (isTranslationExport): a long action, which a re-send would run a second time.
  const httpClient = standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce: isTranslationExport, getToken });
  // The SDK works in a throwaway workspace (see throwawaySdk), never the app folder's `.maker-workspace`: verify
  // must run against any environment the app is deployed to, whichever one that folder was built against.
  const session = await throwawaySdk(env, httpClient, 'verify-');
  let r;
  let components;
  let genpage;
  try {
    // The page backend works in a throwaway workspace of its own, made when the first page is read (an app with no pages makes none) — not
    // in this run's. A page read the pass gave up on can still be running when the pass ends, and only a workspace the backend made itself is
    // one it can close: through lib/genpage-sdk.js dispose() that read can neither write into the folder once it is removed nor put it back.
    // The run's HTTP client is shared, so the Azure CLI token is too.
    genpage = makeGenpageSdk(env, { httpClient });
    // The spec's baseline for this environment and app, when the workspace has one: an icon the build
    // kept because it was changed in the designer since then is not a failure (AB#6726727). It is keyed by
    // environment, so a folder built against another one yields none.
    const baselineSpec = readBaseline(workspaceDir, { environment: dataverseOrigin(env), appUniqueName: appUniqueName(spec) }) || undefined;
    // The managed bindings recorded in the same workspace for this environment, app and solution (lib/managed-bindings.js), read only:
    // a bound view or chart is held to its bound id by a fresh read, a bound declared form to its declaration and last proof (with the
    // group's consumer state, readVerifyManifest), a bound declared dashboard, business rule or business process flow likewise, and a pending or unusable group is listed as unverified.
    const managedManifest = spec.solution && spec.solution.uniqueName
      ? readVerifyManifest({ workspaceDir, environment: dataverseOrigin(env), appUniqueName: appUniqueName(spec), solutionUniqueName: spec.solution.uniqueName })
      : undefined;
    // `appDir`: a web resource's `contentPath` is read relative to the spec's folder, as the build reads it, to compare its content.
    r = await verifySpec(spec, readerFor(session.sdk, appUniqueName(spec), { genpage, workspaceDir, commandStateClient: httpClient, isolatedReader: isolatedReaderFor(env, { httpClient }) }), { baselineSpec, languageCode, appDir: path.dirname(specPath), managedManifest });
    // Only when asked, and before the SDK's workspace is disposed below.
    if (inspect === true) components = await inspectComponents(session.sdk, spec);
  } finally {
    // Before the result is printed: emitResult ends the process, so a cleanup placed after it never ran.
    // The backend first, and awaited: a page read the pass gave up on can still be running, and its workspace is closed and removed once the storage
    // calls it had under way have settled — so nothing it does later can put the page's source back in the temp directory. dispose() joins the cleanup
    // endPageReads started and gave up waiting for, so this answers only once every workspace is gone — or, at the bound, says which is not (a backend that
    // cannot answer must not hold the process for ever, and must not be reported as done while a page's source is on disk).
    try {
      if (genpage && typeof genpage.dispose === 'function') {
        const leftOnDisk = leftOnDiskWarning(await genpage.dispose({ waitMs: PAGE_READS_END_WAIT_MS }));
        if (leftOnDisk) warn(leftOnDisk);
      }
    } catch { /* best-effort */ }
    session.dispose();
  }
  return { report: r, components };
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node verify-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--language-code|--languageCode <lcid>] [--workspace <dir>] [--inspect-components]';
  // Reject an unknown or value-less flag before any network work: an unrecognised flag is dropped
  // by parseArgs AND swallows the token after it, so `--workspce x` would silently verify against
  // the default workspace and report drift the caller cannot explain.
  const flagError = validateFlags(argv, {
    known: ['env', 'spec', 'workspace', 'language-code', 'languageCode', 'inspect-components'],
    needValue: ['env', 'spec', 'workspace', 'language-code', 'languageCode'],
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  // Each is now either absent or a non-empty string, so a boolean can no longer reach
  // createAzHttpClient / path.resolve / fs.mkdirSync.
  const env = flags.env;
  const specArg = flags.spec || positional[0];
  const workspaceArg = flags.workspace;
  if (!env || !specArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  // The language the build was run with, read exactly as the build reads it. A value that is no LCID, or a pair that disagrees, is refused here,
  // before anything is opened: verifying in a language the caller did not mean would report a correct form as wrong.
  let languageCode;
  try {
    languageCode = readLanguageCodeFlag(flags);
  } catch (err) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${err.message}\n${USAGE}\n`);
    process.exit(1);
  }
  const specPath = path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg);
  const workspaceDir = workspaceArg || path.join(path.dirname(specPath), '.maker-workspace');
  // A verification is the engine's `app.verify`: it migrates the spec, validates it the way verification does (engine/operations/app-verify.js
  // VERIFY_LENIENCY) and then reads the environment (verifyDeployment). A warning is printed for a person as it is found and kept for the result
  // JSON in one step, so the two cannot differ: a caller that reads only the JSON must not lose what stderr says. The spec's are found before it is
  // judged, so a spec that is refused reports the warnings it also has — and since it ends the run right after them, every warning is written
  // blocking (lib/output-redaction.js): which run a warning belongs to is not known until the spec is judged, and the bytes are the same either way.
  const onWarning = (message) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`WARNING: ${message}\n`);
  };
  const request = heldRequest({ op: 'app.verify', input: {
    spec: readJsonArg('@' + specPath), env, specPath, workspaceDir,
    ...(languageCode !== undefined ? { languageCode } : {}),
    ...(flags['inspect-components'] === true ? { inspectComponents: true } : {}),
  } });
  // The engine judges a spec's `minimumPluginVersion` against the version it is handed: this plugin's own as the engine compares it, '0' when
  // the manifest cannot be read (lib/app-spec.js enginePluginVersion), and a refusal made with that stand-in is put back in this plugin's own
  // words (ownVersionWords) — so the command answers a spec as it did when it judged the spec itself.
  // The request is held in a holder the host opens at the call (host/engine-node-core.js heldRequest): no frame here holds the spec beside the engine's copy.
  const envelope = await createNodeVerifyEngine({ env: process.env, pluginVersion: enginePluginVersion() }, ownCheck)
    .run(request, { onWarning });
  const warnings = envelope.warnings;
  if (!envelope.ok && envelope.error.code === 'SPEC_INVALID') {
    emitResult(false, { ok: false, errors: ownVersionWords(envelope.error.details.errors), ...(warnings.length ? { warnings } : {}) }, RESULT_AS_ASCII);
    return;
  }
  if (!envelope.ok) {
    if (workspaceRefusals.has(envelope.error.cause)) { emitResult(false, envelope.error.cause); return; }
    // An implementation's own error is thrown again, to reach main().catch as it did before; a refusal by the engine as an Error naming its code.
    rethrow(envelope);
  }
  const { report: r, components } = envelope.result;
  // Show `detail` on a failing check. Without it a READ that failed (throttling, auth expiry, a 5xx)
  // is indistinguishable from an artifact that is genuinely absent — verifySpec records the cause
  // but the operator saw only "✗ view: Active Orders" and would chase a phantom deployment drift.
  // The run's last writes: these lines, then the result and the exit, with no turn of the event loop between them — made blocking (lib/output-redaction.js).
  makeWritesBlocking(process.stdout, process.stderr);
  // A passing check's `note` qualifies what it proves (a same-named declared view present only as a distinct row: #845); every
  // other passing line prints as it always did.
  for (const c of r.checks) process.stderr.write(`  ${c.present ? '✓' : '✗'} ${c.kind}: ${c.name}${!c.present && c.detail ? ` — ${c.detail}` : ''}${c.present && c.note ? ` — ${c.note}` : ''}\n`);
  // `--inspect-components` adds its own requested checks: one that did not pass fails the run like a missing artifact. Without the flag
  // `components` is undefined and every line and field below is what it was.
  const ok = r.ok && (!components || components.ok);
  if (components) {
    process.stderr.write(`\n${components.ok ? '✓' : '✗'} component inspection (--inspect-components)${components.summary ? `: ${components.summary.pass} passed, ${components.summary.fail} failed, ${components.summary.unverified} unverified` : ''}${components.note ? ` — ${components.note}` : ''}\n`);
    for (const p of components.problems) process.stderr.write(`  ✗ ${p}\n`);
  }
  const componentFailure = components && !components.ok ? `, ${components.problems.length} component check${components.problems.length === 1 ? '' : 's'} not passed` : '';
  process.stderr.write(`\n${ok ? '✓ verify PASS' : `✗ verify FAIL — ${r.missing.length} missing${componentFailure}`} (${r.checks.length - r.missing.length}/${r.checks.length} present)\n`);
  // What verify could not DECIDE is neither a pass nor a failure: listed beside the verdict, with its reason, so a green run never reads as
  // "everything the spec declares is deployed" while a label was not compared. It changes neither `ok` nor the exit status.
  const unverified = r.unverified || [];
  if (unverified.length) {
    process.stderr.write(`⊘ ${unverified.length} check${unverified.length === 1 ? '' : 's'} could not be verified — ${unverified.length === 1 ? 'it is' : 'they are'} neither passed nor failed:\n`);
    for (const u of unverified) process.stderr.write(`  ⊘ ${u}\n`);
  }
  // Include `errors` (alias of missing) so emitResult's failure note reports an accurate count.
  const missing = r.missing.map((m) => `${m.kind}:${m.name}${m.detail ? ` (${m.detail})` : ''}`);
  // `warnings` repeats the `WARNING:` lines printed above for a caller that reads only this JSON. Like `unverified` it is left out when there is none, and it changes
  // neither `ok` nor the exit status.
  // `components` (only with --inspect-components) carries the inspection's counts and lines, and its lines join `errors` so the failure note counts them.
  const componentProblems = components ? components.problems : [];
  emitResult(ok, { ok, present: r.checks.length - r.missing.length, total: r.checks.length, missing, errors: components ? [...missing, ...componentProblems] : missing, ...(unverified.length ? { unverified } : {}), ...(components ? { components: { ok: components.ok, summary: components.summary, problems: componentProblems, ...(components.note ? { note: components.note } : {}) } } : {}), ...(warnings.length ? { warnings } : {}) }, RESULT_AS_ASCII);
}

module.exports = { sitemapXmlFor, readerFor, verifyDeployment, appIdFor, appRoleIdsFor, isolatedReaderFor, componentTargetsFor, inspectComponents };

if (require.main === module) {
  main().catch((err) => emitResult(false, err));
}
