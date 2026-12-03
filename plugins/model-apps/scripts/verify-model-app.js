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
const { makeTempWorkspace, sdkWorkspace } = require('./lib/temp-workspace.js');
const { assertSafeOutputDir } = require('./lib/safe-fs.js');
// The app's id and the ids of the roles associated with it live in engine/features/app/app-roles.js: the design document reads the same relationship. Still exported from here.
const { appIdFor, appRoleIdsFor } = require('../engine/features/app/app-roles.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { componentTargetsFor } = require('../engine/verify/component-targets.js');
const { sitemapXmlFor: readSitemapXml, createVerifyReader } = require('../engine/verify/verify-reader.js');
const { verifyReaderHost, nodeVerifyEnvironment } = require('./host/verify-node.js');
const { verifyDeployment: runVerification, inspectComponents: inspectWith } = require('../engine/verify/verify-run.js');
// What the reader takes from this command's own bindings, as they are: the translation export (taken as this entry loads) and the declared
// artifacts' readers (each lazy group loaded at its first call). The reader calls each bare, as this file called them.
const readerHost = verifyReaderHost({ readTranslationLabels, readLiveForm, readLiveDashboard, readLiveRule, readLiveBpf });

// The environment port of the engine's app.verify (engine/contract/app-verify-ports.js) over what this command took from its modules, as it took
// them: the HTTP client and transport, the throwaway SDK workspaces (an SDK never on the app folder's own `.maker-workspace`: host/verify-node.js
// says why), the page backend, the workspace's records and the comparison pass. The maker SDK is loaded through this command's own require, at the
// first SDK it opens, as it always was.
const { environment: verifyEnvironment, isWorkspaceRefusal, isolatedReaderFor } = nodeVerifyEnvironment(module, {
  fs, createAzHttpClient, nodeTransport, standaloneClient, isTranslationExport, dataverseOrigin, readBaseline, readVerifyManifest, makeGenpageSdk, verifySpec,
  makeTempWorkspace, sdkWorkspace, assertSafeOutputDir, loadMakerSdk: () => require('./lib/maker-sdk.js'), readerHost,
});

// The reader verifySpec reads the deployed app through, and the app's sitemap XML, are engine/verify/verify-reader.js's; this command
// hands the reader the Node work it cannot do itself (readerHost, below). Both are still exported from here.
function readerFor(sdk, appUnique, opts) {
  return createVerifyReader(sdk, appUnique, opts, readerHost);
}
async function sitemapXmlFor(sdk, appUnique) {
  return readSitemapXml(sdk, appUnique);
}

// The component inspection --inspect-components runs is the engine's too (engine/verify/verify-run.js). Still exported from here.
async function inspectComponents(sdk, spec) {
  return inspectWith(sdk, spec);
}

// An agent reads the result off a console, and Windows PowerShell 5.1 decodes a child's stdout with the OEM code page: the UTF-8 bytes of an em dash in a warning reach it as three other
// characters, and a Spanish label or a Japanese form name in a message as others still. `ascii` writes every character above U+007E as a `\uXXXX` escape instead — the same JSON to any
// parser, and nothing a code page can garble (asciiJson in lib/dataverse-auth.js). It is for the result only: stderr is for people and is written as it is.
const RESULT_AS_ASCII = { ascii: true };

// The verification itself — the workspace check, the reads and the comparison, and the disposal of what the run opened — is the engine's
// (engine/verify/verify-run.js), over this command's environment port; the engine's `app.verify` calls it there. Still exported from here: it
// prints nothing but its warnings (through `warn`), returns { report, components }, and throws a refused workspace link. `getToken` is a
// caller's token source in place of this process's own memo.
async function verifyDeployment({ env, spec, specPath, workspaceDir, languageCode, inspectComponents: inspect }, { warn, getToken }) {
  return runVerification({ env, spec, specPath, workspaceDir, languageCode, inspectComponents: inspect }, { warn, auth: { getToken } }, verifyEnvironment);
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
  const envelope = await createNodeVerifyEngine({ env: process.env, pluginVersion: enginePluginVersion(), environment: verifyEnvironment }, ownCheck)
    .run(request, { onWarning });
  const warnings = envelope.warnings;
  if (!envelope.ok && envelope.error.code === 'SPEC_INVALID') {
    emitResult(false, { ok: false, errors: ownVersionWords(envelope.error.details.errors), ...(warnings.length ? { warnings } : {}) }, RESULT_AS_ASCII);
    return;
  }
  if (!envelope.ok) {
    if (isWorkspaceRefusal(envelope.error.cause)) { emitResult(false, envelope.error.cause); return; }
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
