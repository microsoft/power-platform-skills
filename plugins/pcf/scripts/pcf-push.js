#!/usr/bin/env node
'use strict';

// Asked before this command loads any module of its own (lib/pcf-entry.js says why): was the output guard's module loaded already?
const GUARD_LOADED_BEFORE_ENTRY = require('./lib/pcf-entry.js').guardLoadedBeforeEntry();
const fs = require('node:fs');
const path = require('node:path');
const nodeProcess = require('node:process');
const { parseArgs, validateFlags, emitResult } = require('./host/dataverse-auth.js');
const { redactOutput, makeWritesBlocking, composedValue, guardCommand } = require('./host/output-redaction.js');
// This command reads what it prints itself (lib/pcf-report.js), so the stream guard goes on where it always did: at the first token, or before the first program.
guardCommand.declined = true;
const { runPac } = require('./lib/pac-exec.js');
const { validatePublisherPrefix, validateSolutionUniqueName, validateNamespace, validateControlName, orgControlName } = require('./lib/pcf-names.js');
const { findControlProject } = require('./lib/pcf-build.js');
const { pcfprojBuildMode } = require('./lib/pcf-doctor.js');
const { makePcfSdk, findCustomControl, solutionPrefix } = require('./lib/pcf-dataverse.js');
const { errorText, scrubSecrets } = require('./lib/pcf-error-text.js');
const { finishedRecord, installLastStep } = require('./lib/pcf-report.js');
const { parseManifest } = require('./lib/pcf-manifest.js');
const { booleanFlagError } = require('./lib/pcf-cli-flags.js');
const { isPublishStepDeadlock, publishOnceClient, retryPublishAll } = require('./lib/pcf-publish-retry.js');
const { emitSkillCompleted } = require('./lib/telemetry/skill-completed.js');

const USAGE = `Usage:
  node scripts/pcf-push.js --project <dir> --env <url> (--solution <uniqueName> | --publisher-prefix <p>) [--incremental] [--verbosity minimal|normal|detailed|diagnostic] [--allow-dev-bundle] [--no-verify]

Deploys with pac pcf push and publishes all pending customizations in the target environment. The skill must obtain consent before running this script; this script never prompts.`;

const KNOWN = ['project', 'env', 'solution', 'publisher-prefix', 'incremental', 'verbosity', 'allow-dev-bundle', 'no-verify'];
const NEED_VALUE = ['project', 'env', 'solution', 'publisher-prefix', 'verbosity'];
const VERBOSITIES = new Set(['minimal', 'normal', 'detailed', 'diagnostic']);
const PUSH_TIMEOUT_MS = 15 * 60 * 1000;

const HINTS = [
  {
    // Observed text: "Missing required tool dotnet".
    match: 'Missing required tool',
    hint: 'Install or update the missing tool reported by pac, then retry the push.',
  },
  {
    // Observed text: "... was not found in the directory ...".
    match: 'was not found in the directory',
    hint: 'Run from the PCF project root, pass --project <dir>, and confirm package restore/build outputs exist.',
  },
  {
    // Observed text: "Could not find solution with unique name <name>".
    match: 'Could not find solution with unique name',
    hint: 'Create the unmanaged solution first or pass its exact unique name to --solution.',
  },
  {
    // Observed text: "Solution <name> is managed".
    match: 'is managed',
    hint: 'pac pcf push requires an unmanaged target. Choose an unmanaged solution or publisher prefix.',
  },
  {
    // Observed text: "... but is Managed".
    match: 'but is Managed',
    hint: 'The target solution/control is managed. Push to an unmanaged layer that you own.',
  },
  {
    // Observed text: "platform library fluent_9_68_0 with version 9.68.0 is not supported by the platform.".
    match: 'is not supported by the platform',
    hint: 'The target platform rejected a platform-library version. Run pcf-doctor.js and pcf-upgrade.js --apply --steps PLATFORM_LIB_VERSION, then see references/pcf-troubleshooting.md.',
  },
  {
    // Observed during pac's "Publishing All Customizations..." step, after the import succeeded:
    //   "Error:  Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"
    // SQL Server error 1205 means the server chose this transaction as a deadlock victim, which on a
    // shared environment happens when another import or publish is running at the same time. It is
    // transient, and the control has usually been imported already, so the remedy is to wait and
    // re-run rather than to change the project.
    // See: https://learn.microsoft.com/sql/relational-databases/errors-events/mssqlserver-1205-database-engine-error
    match: 'Sql Number: 1205',
    hint: 'Dataverse chose this publish as a deadlock victim (SQL 1205), usually because another import or publish was running in the same environment. The control may already be imported: check with pcf-inventory.js --env <url> --control <name>, wait a minute, then re-run the same push.',
  },
];

function usageError(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`${USAGE}\n${message}\n`);
  process.exit(1);
}

async function main(argv = process.argv.slice(2)) {
  const startedAt = Date.now();
  const parsed = parseArgs(argv);
  const flagError = validateFlags(argv, {
    known: KNOWN,
    needValue: NEED_VALUE,
    hints: {
      project: 'path to a PCF project directory',
      env: 'absolute https:// Dataverse environment origin, for example https://contoso.crm.dynamics.com',
      verbosity: 'one of: minimal, normal, detailed, diagnostic',
    },
  });
  if (flagError) usageError(flagError);

  const flags = parsed.flags;
  const booleanError = booleanFlagError(flags, ['incremental', 'allow-dev-bundle', 'no-verify']);
  if (booleanError) usageError(booleanError);
  if (!flags.project) usageError('--project is required');
  if (!flags.env) usageError('--env is required');
  const hasSolution = flags.solution !== undefined;
  const hasPrefix = flags['publisher-prefix'] !== undefined;
  if (hasSolution === hasPrefix) usageError('exactly one of --solution or --publisher-prefix is required');

  const envOrigin = normalizeEnvOrigin(flags.env);
  const verbosity = flags.verbosity ? String(flags.verbosity) : 'minimal';
  if (!VERBOSITIES.has(verbosity)) usageError(`--verbosity must be one of: ${[...VERBOSITIES].join(', ')}`);

  if (hasPrefix) {
    const prefixError = validatePublisherPrefix(String(flags['publisher-prefix']));
    if (prefixError) usageError(prefixError);
  } else {
    const solutionError = validateSolutionUniqueName(String(flags.solution));
    if (solutionError) usageError(solutionError);
  }

  const found = findControlProject(path.resolve(String(flags.project)));
  if (found.error) usageError(found.error);
  const projectDir = found.projectDir;
  const pcfprojText = fs.readFileSync(found.pcfproj, 'utf8');
  // `pac pcf push` builds Debug, and Microsoft documents that development PCF bundles should not be
  // deployed to Dataverse because they can violate solution-checker rules such as dynamic `eval`.
  // The doctor owns the offset-sensitive MSBuild detection so this deploy wrapper cannot drift from
  // the repair guidance.
  // See: https://learn.microsoft.com/power-apps/developer/component-framework/code-components-best-practices#avoid-deploying-development-builds-to-dataverse
  const buildMode = pcfprojBuildMode(pcfprojText);
  if (!flags['allow-dev-bundle'] && buildMode.status !== 'production') {
    usageError(buildModeError(buildMode));
  }

  const manifest = readSingleManifest(found.manifests);
  validateControlIdentity(manifest.model.control);

  const selectorArgs = hasSolution
    ? ['--solution-unique-name', String(flags.solution)]
    : ['--publisher-prefix', String(flags['publisher-prefix'])];
  const pacArgs = [
    'pcf', 'push',
    '--environment', envOrigin,
    ...selectorArgs,
    ...(flags.incremental ? ['--incremental'] : []),
    '--verbosity', verbosity,
  ];

  const push = runPac(pacArgs, { cwd: projectDir, timeoutMs: PUSH_TIMEOUT_MS });
  // From here the push has run, so every exit reports skill_completed before the result is printed (emitResult exits the process).
  const finish = async (ok, payload, facts) => {
    await reportPush({ envOrigin, startedAt, incremental: !!flags.incremental, noVerify: !!flags['no-verify'], ...facts });
    return emitResult(ok, payload);
  };
  if (timedOut(push)) {
    // On Windows, process-runner starts a pac.cmd batch shim under checked cmd.exe arguments. Killing
    // that wrapper on timeout is best-effort and may leave the MSBuild child running, so report the
    // diagnostic log path and never claim the push was aborted.
    return finish(false, {
      ok: false,
      stage: 'push',
      timedOut: true,
      log: buildLogPath(projectDir),
      message: 'pac pcf push timed out; the push or its MSBuild child may still be running. Inspect the build log before retrying.',
    }, { stage: 'push', timedOut: true });
  }

  // A push that failed only because its final publish lost a SQL deadlock has already built and imported the control, so only that
  // publish is sent again (lib/pcf-publish-retry.js). Every other failure, and a publish that still fails, is reported as before, with
  // the number of publish attempts added when a re-send was tried.
  let publishRetry = null;
  if (isPublishStepDeadlock(push)) publishRetry = await resendDeadlockedPublish(envOrigin);

  if ((push.status || 0) !== 0 && !(publishRetry && publishRetry.published)) {
    return finish(false, {
      ok: false,
      stage: 'push',
      status: push.status,
      ...(push.error ? { error: scrubSecrets(errorReason(push.error)) } : {}),
      hints: pushHints(push),
      ...(publishRetry ? { publishAttempts: 1 + publishRetry.retries } : {}),
      ...(publishRetry && publishRetry.reason ? { publishRetryError: scrubSecrets(publishRetry.reason) } : {}),
      logTail: readBuildLogTail(projectDir),
      stdout: scrubbedTail(push.stdout, 60),
      stderr: scrubbedTail(push.stderr, 60),
    }, { stage: 'push' });
  }

  const expectedVersion = manifest.model.control.version || null;
  let registered = { ok: false, reason: 'not verified' };
  if (!flags['no-verify']) {
    registered = await readRegistration({ envOrigin, solution: flags.solution, publisherPrefix: flags['publisher-prefix'], manifest });
  }

  const knownPrefix = flags['publisher-prefix'] ? String(flags['publisher-prefix']) : registered.prefix;
  const controlName = knownPrefix
    ? orgControlName(knownPrefix, manifest.model.control.namespace, manifest.model.control.constructor)
    : `${manifest.model.control.namespace}.${manifest.model.control.constructor}`;
  let receipt;
  try {
    receipt = writeReceipt(projectDir, {
      envOrigin,
      control: controlName,
      version: expectedVersion,
      solution: flags.solution ? String(flags.solution) : undefined,
      publisherPrefix: flags['publisher-prefix'] ? String(flags['publisher-prefix']) : undefined,
      incremental: !!flags.incremental,
      registered,
    });
  } catch (err) {
    return finish(false, {
      ok: false,
      stage: 'receipt',
      reason: errorReason(err),
      registered: stripPrivateRegistration(registered),
    }, { stage: 'receipt', registered: !!registered.ok });
  }

  const ok = !!registered.ok || !!flags['no-verify'];
  return finish(ok, {
    ok,
    stage: 'done',
    control: controlName,
    version: expectedVersion,
    registered: stripPrivateRegistration(registered),
    receipt,
    ...(publishRetry ? { publishAttempts: 1 + publishRetry.retries } : {}),
  }, { stage: 'done', ok, registered: !!registered.ok });
}

// Re-sends the publish pac lost to a deadlock. A client that cannot be made (no token, for example) sent nothing, so it reports the
// reason with no re-send rather than throwing out of the push.
// The client sends each PublishAllXml exactly once and counts the sends (publishOnceClient), so `retries` — and the publishAttempts
// reported from it — is the number of publishes that reached the wire, never more re-sends hidden behind one loop turn.
// The maker SDK has no member for PublishAllXml (its publishing family sends only scoped PublishXml envelopes, and re-sends a deadlock
// victim itself, which would multiply the attempts here), so the publish goes through this client directly, to the URL and with the
// body the SDK's raw `dataverse.post` sent before, and its answer is read the same way ({ status, headers, body }, thrown only when the
// transport fails):
//   POST <envOrigin>/api/data/v9.0/PublishAllXml  {}
async function resendDeadlockedPublish(envOrigin) {
  let wire;
  try {
    wire = publishOnceClient(envOrigin);
  } catch (err) {
    return { published: false, retries: 0, outcome: 'error', reason: errorReason(err) };
  }
  const dataverse = { post: (relativePath, body) => wire.httpClient.post(`${envOrigin}/api/data/v9.0${relativePath}`, body) };
  return retryPublishAll(dataverse, { sends: wire.sends });
}

// What a push's result says, in the closed vocabulary of lib/telemetry/skill-completed.js — never a control, solution or environment name.
//   done, ok                   → success; registration verified | skipped (--no-verify)
//   done, registration not read back → verify-failed      push timed out → timeout
//   pac pcf push failed        → deploy-failed           the receipt could not be written → unexpected
function pushCompletion({ stage, ok, timedOut: timedOutPush, registered, incremental, noVerify } = {}) {
  const pushed = stage === 'done' || stage === 'receipt';
  const eventInfo = {
    operation: 'control-push',
    incremental: !!incremental,
    registration: noVerify ? 'skipped' : registered ? 'verified' : 'not-verified',
    steps: { push: pushed ? { ok: 1 } : { error: 1 } },
  };
  if (stage === 'done' && ok) return { outcome: 'success', eventInfo };
  if (stage === 'done') return { outcome: 'failure', errorClass: 'verify-failed', eventInfo };
  if (stage === 'receipt') return { outcome: 'failure', errorClass: 'unexpected', eventInfo };
  return { outcome: 'failure', errorClass: timedOutPush ? 'timeout' : 'deploy-failed', eventInfo: { ...eventInfo, haltPhase: 'push' } };
}

async function reportPush(facts, emit = emitSkillCompleted) {
  try {
    const { outcome, errorClass, eventInfo } = pushCompletion(facts);
    await emit({
      skillName: 'pcf', outcome, errorClass, eventInfo, envUrl: facts.envOrigin, durationMs: Date.now() - facts.startedAt,
    });
  } catch { /* telemetry never changes the push's result */ }
}

function normalizeEnvOrigin(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:' || (url.pathname && url.pathname !== '/') || url.search || url.hash) {
      throw new Error('bad env');
    }
    return url.origin;
  } catch {
    usageError('--env must be an absolute https:// Dataverse environment origin with no path, query, or fragment (for example https://contoso.crm.dynamics.com)');
  }
}

function buildModeError(mode) {
  const base = 'Refusing to run pac pcf push because Debug builds otherwise ship a development bundle that fails the solution checker eval rule.';
  if (mode.status === 'ineffective' && mode.reason === 'conditioned') {
    return `${base} PcfBuildMode is set but ineffective — pac pcf push builds Debug, so make the production setting unconditional below the Microsoft.Common.props import.`;
  }
  if (mode.status === 'ineffective') {
    return `${base} PcfBuildMode is set but ineffective — move it below the Microsoft.Common.props import.`;
  }
  if (mode.status === 'missing') {
    return `${base} Add <PcfBuildMode>production</PcfBuildMode> after the Microsoft.Common.props import, or pass --allow-dev-bundle intentionally.`;
  }
  return `${base} PcfBuildMode is '${mode.value || mode.status}', not production; set it to production after the Microsoft.Common.props import, or pass --allow-dev-bundle intentionally.`;
}

function readSingleManifest(manifests) {
  const manifestPath = Array.isArray(manifests) && manifests[0];
  if (!manifestPath) usageError('No ControlManifest.Input.xml file was found in the PCF project.');
  const parsed = parseManifest(fs.readFileSync(manifestPath, 'utf8'));
  if (parsed.errors && parsed.errors.length) usageError(parsed.errors.map((item) => item.message || item.code).join('\n'));
  return parsed;
}

function validateControlIdentity(control) {
  const namespaceError = validateNamespace(control.namespace, control.constructor);
  if (namespaceError) usageError(namespaceError);
  const controlError = validateControlName(control.constructor, control.namespace);
  if (controlError) usageError(controlError);
}

function timedOut(result) {
  return !!(result && result.error && result.error.code === 'ETIMEDOUT');
}

function pushHints(result) {
  const text = [result && result.stdout, result && result.stderr].filter(Boolean).join('\n');
  const hints = [];
  for (const entry of HINTS) {
    if (text.includes(entry.match) && !hints.includes(entry.hint)) hints.push(entry.hint);
  }
  if (hints.length === 0) hints.push('Review the pac pcf push output and obj/pcf-push-build.log for the failing MSBuild or Dataverse step.');
  return hints;
}

function buildLogPath(projectDir) {
  return path.join(projectDir, 'obj', 'pcf-push-build.log');
}

function readBuildLogTail(projectDir) {
  const file = buildLogPath(projectDir);
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    return lines.slice(-40).map(scrubSecrets);
  } catch {
    return [];
  }
}

function scrubbedTail(text, maxLines) {
  return String(text || '')
    .split(/\r?\n/)
    .map(scrubSecrets)
    .slice(-maxLines);
}

// An error's message, with the reason the SDK keeps out of it when Dataverse could not be reached at all (errorText, lib/pcf-error-text.js).
// The reason goes through scrubSecrets as well as the output guard, as every reason this script reports does.
function errorReason(err) {
  return errorText(err, { scrub: scrubSecrets });
}

async function readRegistration({ envOrigin, solution, publisherPrefix, manifest }) {
  try {
    const sdk = await makePcfSdk(envOrigin);
    const prefix = publisherPrefix ? String(publisherPrefix) : await solutionPrefix(sdk, String(solution));
    const expectedName = orgControlName(prefix, manifest.model.control.namespace, manifest.model.control.constructor);
    const expectedVersion = manifest.model.control.version || null;
    const row = await findCustomControl(sdk, expectedName);
    if (!row) return { ok: false, version: null, expected: expectedVersion, reason: scrubSecrets(`Custom control '${expectedName}' was not found after push.`), prefix };
    const ok = !expectedVersion || row.version === expectedVersion;
    return {
      ok,
      version: row.version || null,
      expected: expectedVersion,
      ...(ok ? {} : { reason: scrubSecrets('Registered version does not match the manifest; Dataverse caching or the push/publish may not have taken effect yet.') }),
      prefix,
    };
  } catch (err) {
    const reason = errorReason(err);
    const split = verifiedHttpReason(err, reason);
    if (!split) return { ok: false, reason: scrubSecrets(reason) };
    const scrubbed = scrubSplit(split);
    const registered = { ok: false, reason: joinSplit(scrubbed) };
    verifiedReasons.set(registered, scrubbed);
    return registered;
  }
}

// From SDK commit 49ea472bb2626ceda10de0094d0ad38d578b72b0 on, the message of an SDK HTTP error names the url without its query:
//   HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/customcontrols: Principal lacks read access
// scrubSecrets cuts a url to its host, and its url pattern takes a `:` that ends the url with it (a query used to end the url before
// the separator), so the scrubbed reason would read `…/… Principal lacks read access`. For such an error the lead is rebuilt from the
// error's own `statusCode` and `url` with the SDK's expression - never read out of the prose, so a service text that merely looks like
// a lead is not split - and the lead and the service's text are scrubbed apart and joined with `: `. The split is kept in this map,
// keyed by the registration object, so each later sanitize pass keeps the separator too; nothing in the output marks it.
const verifiedReasons = new WeakMap();

function verifiedHttpReason(err, reason) {
  try {
    const { statusCode, url } = err;
    if (!Number.isInteger(statusCode) || statusCode <= 0 || typeof url !== 'string') return null;
    const lead = `HTTP ${statusCode} from ${url.replace(/^([^?#]*)\?[^#]*/, '$1')}`;
    if (!reason.startsWith(`${lead}: `)) return null;
    return { lead, text: reason.slice(lead.length + 2) };
  } catch {
    return null;
  }
}

function scrubSplit(split) {
  return { lead: scrubSecrets(split.lead), text: scrubSecrets(split.text) };
}

function joinSplit(split) {
  return `${split.lead}: ${split.text}`;
}

function stripPrivateRegistration(registered) {
  const copy = sanitizeRegistration(registered);
  delete copy.prefix;
  return copy;
}

function sanitizeRegistration(registered) {
  const clean = {};
  // A reason readRegistration split (verifiedReasons) is scrubbed by its parts, while it is still the text they were joined into.
  const split = registered ? verifiedReasons.get(registered) : undefined;
  for (const [key, value] of Object.entries(registered || {})) {
    if (['ok', 'version', 'expected', 'componentState', 'reason', 'prefix'].includes(key)) {
      if (key === 'reason' && split && value === joinSplit(split)) {
        const scrubbed = scrubSplit(split);
        clean.reason = joinSplit(scrubbed);
        verifiedReasons.set(clean, scrubbed);
      } else {
        clean[key] = typeof value === 'string' ? scrubSecrets(value) : value;
      }
    }
  }
  return clean;
}

function writeReceipt(projectDir, data) {
  const receiptPath = path.join(projectDir, 'pcf-receipt.json');
  const tempPath = path.join(projectDir, `.pcf-receipt-${nodeProcess.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  const receipt = {
    schemaVersion: 1,
    pushedAt: new Date().toISOString(),
    envOrigin: data.envOrigin,
    control: data.control,
    version: data.version,
    ...(data.solution ? { solution: data.solution } : { publisherPrefix: data.publisherPrefix }),
    incremental: data.incremental,
    tool: {
      pac: 'pac pcf push',
      node: nodeProcess.version,
    },
    registered: stripPrivateRegistration(data.registered),
  };
  let fd = null;
  try {
    fd = fs.openSync(tempPath, 'wx');
    // The receipt carries the service's own words (`registered.reason` is the text of a refused read), and a service may repeat the access token it was sent in them — folded onto several lines or with a JSON escape,
    // which `scrubSecrets` does not read. So the whole text goes through the one function that keeps every token this process obtained out of what it writes (host/output-redaction.js), as model-apps' file writers do.
    // The receipt is pcf's own record of its work, not a maker's file: each string value is also read for a token's shape before it is serialised (composedValue).
    // Last, on the finished text (lib/pcf-report.js finishedRecord): a member the service answered under a credential's name, and the
    // value after `AccountKey=`, `SharedAccessKey=` and a query's `sig=` in a string, are withheld. Nothing reads the text after it.
    fs.writeFileSync(fd, finishedRecord(redactOutput(`${JSON.stringify(receipt, composedValue, 2)}\n`)), 'utf8');
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tempPath, receiptPath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* best-effort cleanup after a failed receipt write */ }
    }
    try { fs.unlinkSync(tempPath); } catch { /* the temp may not have been created yet */ }
    throw err;
  }
  return receiptPath;
}

if (require.main === module) {
  // Before anything is written: the last step reads every text this process writes to stdout and stderr, after everything else
  // has — emitResult's composing, the output guard, the guards on the streams (lib/pcf-report.js installLastStep). It withholds the
  // same two things as in the receipt, and can only put a marker where characters stood.
  installLastStep({ names: true, guardLoadedBeforeEntry: GUARD_LOADED_BEFORE_ENTRY });
  main().catch((err) => emitResult(false, err));
}

module.exports = { main, pushCompletion, readRegistration, sanitizeRegistration };
