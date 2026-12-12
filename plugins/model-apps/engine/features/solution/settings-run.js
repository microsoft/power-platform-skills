'use strict';
// The two commands of the `solution.settings` operation (engine/operations/solution-settings.js): `template`, the settings file of a
// package written to a file, and `import`, a package imported with a settings file applied in the same import - and what a run that
// failed says (importFailure, describeFailure). scripts/solution-settings.js is the command line over it.
//
// Pure: everything the run reads or changes goes through `deps`, the operation's ports as one object (see the operation for each
// member): the settings file's bytes, the package's check, the out file, the SDK-first rule, the long-action client, pac, the read of a
// failed import's log, the SDK's cleanup warnings, a new import job id, the URL parser, and the access tokens the run has sent
// (`deps.tokens`, live: the host records each one its clients are given, and `deps.leaving` takes them out of whatever the run writes).
const { settingsOf, filledNames, sanitizer, recordStagedTypes, sdkLead, decodeXml, outExists } = require('./settings-file.js');
const { templateRefusal, importRefusal, pacOnlyFeatureMessages, lookUpJob, COMPOSED_MESSAGE, CONCURRENCY_REFUSAL_CODE, IMPORT_MAX_SENDS, IMPORT_RETRY_BUDGET_MS } = require('./settings-transport.js');
const { PROOF_LOG } = require('./import-job-proof.js');
const { scrub } = require('../../support/token-scrub.js');
const { takePorts, portMissing } = require('../../support/required-ports.js');
const { SETTINGS_PORTS, PORT_REFUSED } = require('../../contract/solution-settings-ports.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
// The reason pac was asked, as it is shown. The sentence for a feature of pac's that the file holds is the plugin's own: pacOnlyFeatureMessages builds it from the file's KEYS and the SDK's wording, and
// importRefusal sent the file to pac only because the SDK's error was exactly it. It holds no value, so it is shown as it is; looked at by the sanitizer, "en" would be found in "deployment" and the
// reason pac was asked withheld, on a successful import too. Any other reason is the SDK's own account of a staging reply it could not read - another party's text - and is sanitized like any other.
function shownRefusal(refusal, settings, sanitize) {
  const own = pacOnlyFeatureMessages(settings).includes(refusal.message);
  return { ...refusal, message: own ? refusal.message : sanitize(refusal.message, 'message') };
}

// ---------------------------------------------------------------------------------------------------------------------
// The two commands
// ---------------------------------------------------------------------------------------------------------------------

const countOf = (settings, list) => (Array.isArray(settings[list]) ? settings[list].length : 0);

// What the run already knows when the last step fails: the SDK's cleanup warnings (a staged copy it could not delete, with its upload id), the note of a pac folder that stayed, and what the write itself could not
// clean up. They are what the maker has left in the environment and on the disk, and a failure to INSTALL the file - the name was taken while the run worked, or the file system refused - must not make the
// run forget them. They are carried on the error as they were written, once each, in the order a success prints them: `describeFailure` prints `warnings` as it finds it and does not read them from the SDK
// again. Nothing here is sanitized: `template` reads no settings file, so there is no value for a sanitizer to know, and the plugin's own note is a path and a code.
function withKnownWarnings(error, warnings) {
  if (warnings.length === 0) return error;
  const failure = error instanceof Error ? error : new Error(String(error));
  failure.warnings = [...(Array.isArray(failure.warnings) ? failure.warnings : []), ...warnings];
  return failure;
}

// Writes the settings file and describes it: where, and how many entries - never what they hold. The text goes through `leaving`, the one function that takes the access tokens the run sent out of what the script writes: the
// template is made of a package's own data - names, defaults - and holds no token, but what is written does not rest on that.
async function writeTemplate(request, text, settings, extra, deps) {
  const { leaving } = deps;
  const writeWarnings = [];
  try {
    // Without --force the file must still be absent when it is INSTALLED, not only when the run began: the export, staging or pac work in between takes minutes, and a
    // file a maker started filling in meanwhile - or another run's - is exactly what the refusal at the start protects. The file system decides, in one step
    // (writeFileSafe's `exclusive`), so there is no gap between a look and a write. A host's write may answer a promise: the file is written when it settles, and
    // its rejection is this write's failure, so the run reports success only once the file is installed.
    await deps.writeOut(request.outPath, leaving(text), { encoding: 'utf8', exclusive: !request.force, onWarning: (warning) => writeWarnings.push(warning) });
  } catch (err) {
    let failure = err;
    if (err && err.code === 'IO_ERROR' && err.reason === 'exists') failure = outExists(request.outPath, err.leftoverNote);
    // The exclusive write needs a hard link (host/safe-fs.js), which a FAT or exFAT volume and some network shares do not have. --force does not: it renames a finished copy over the target, which
    // is also what lets it replace a file, so it works there - and a file system that cannot link says so only to a run that did not ask for that.
    else if (err && err.code === 'IO_ERROR' && err.reason === 'no-hard-links') err.message += ' Or pass --force: it replaces the file at --out by renaming a finished copy over it, which needs no hard link.';
    throw withKnownWarnings(failure, [...((extra && extra.warnings) || []), ...writeWarnings]);
  }
  // The file is written and complete. What could not be cleaned up beside it - the SDK's staging copy, the write's temporary name - is said with it, as a warning: the run did what was asked.
  const warnings = [...((extra && extra.warnings) || []), ...writeWarnings];
  return {
    out: request.outPath,
    environmentVariables: countOf(settings, 'EnvironmentVariables'),
    connectionReferences: countOf(settings, 'ConnectionReferences'),
    ...extra,
    ...(warnings.length ? { warnings } : {}),
  };
}

/** `template`: the settings file for a package, written to `--out`. */
async function runTemplate(request, ports) {
  // The file preflights first, each awaited (a host's check may answer a promise): a refused one is the run's failure, with nothing
  // asked of the environment and nothing written.
  await ports.checkOutTarget(request.outPath, request.force);
  if (request.packagePath) await ports.inspectPackage(request.packagePath, { withBytes: false });
  // A template reads no settings file, so there is no sanitizer to build; what the run writes is cleaned of the tokens it sends by `deps.leaving`, and what it prints by the guard on the streams (main).
  const deps = withTokens(ports);

  // No environment, nothing to stage a package in: pac reads the zip, offline.
  if (!request.env) {
    const made = await deps.templateThroughPac({ packagePath: request.packagePath }, null);
    return { source: 'pac', ...(await writeTemplate(request, made.text, made.settings, made.warnings ? { warnings: made.warnings } : undefined, deps)) };
  }

  let exported; // the package as the SDK exported it, when it did: pac needs it should the SDK refuse to stage it
  const outcome = await deps.sdkFirst(request.env, {
    refusal: templateRefusal,
    httpClient: (env) => deps.httpClient(env),
    fromSdk: async (sdk) => {
      let base64;
      if (request.packagePath) {
        base64 = (await deps.inspectPackage(request.packagePath, { withBytes: true })).base64;
      } else {
        // Unmanaged: an installed managed solution cannot be exported, and the settings are the same either way.
        base64 = (await familiesOf(sdk).solutions.exportSolution({ solutionName: request.solution, managed: false })).base64;
        exported = base64;
      }
      return familiesOf(sdk).solutions.getDeploymentSettingsTemplate({ base64 });
    },
    // The exported package goes to pac as the base64 the SDK answered: the host makes it the file pac reads.
    fromPac: async (refusal) => deps.templateThroughPac(request.packagePath ? { packagePath: request.packagePath } : { packageBase64: exported }, refusal),
  });

  if (outcome.source === 'sdk') {
    const { settings, warnings } = outcome.value;
    return {
      source: 'sdk',
      ...(await writeTemplate(request, `${JSON.stringify(settings, null, 2)}\n`, settings, warnings && warnings.length ? { warnings } : {}, deps)),
    };
  }
  // The SDK's cleanup warnings of the attempt it refused (carried across the fallback: host/sdk-first.js) come first, then the note of the folder pac worked in, should it have stayed.
  const warnings = [...(outcome.warnings || []), ...(outcome.value.warnings || [])];
  return { source: 'pac', ...(await writeTemplate(request, outcome.value.text, outcome.value.settings, warnings.length ? { warnings } : undefined, deps)), fallback: outcome.fallback };
}

// ---------------------------------------------------------------------------------------------------------------------
// What became of an import
// ---------------------------------------------------------------------------------------------------------------------

// Whether `error` is the answer to the ImportSolution request itself - or the lack of one - and not a refusal made before it was sent (the settings checked, the
// package staged): the SDK's ConnectionError names the URL it was reaching.
function importRequestFailed(error, pathname) {
  if (!error || error.code !== 'CONNECTION_ERROR' || typeof error.url !== 'string') return false;
  try {
    return /\/ImportSolution$/.test(pathname(error.url));
  } catch {
    return false;
  }
}

// An answer that does not say the import was refused: one that reached a gateway or a server that did not serve it (408, 5xx - a gateway answers 502, 503 or 504 for work the
// platform has accepted and is running), or an authentication answer (401), which is not trusted to mean the work never started. No answer at all (status 0) is
// reported by solutionHttpClient with its own sentence, which names the job; a status 0 without it is a failure before the request left (no token could be had), which says
// nothing about the import.
const outcomeUnknown = (status) => status === 401 || status === 408 || status >= 500;

// The attributes in the text of one start tag - ` result="failure" errortext="..."` - by lower-case name, in either quote, their XML character references decoded.
function xmlAttributes(tagText) {
  const attributes = {};
  for (const match of tagText.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attributes[match[1].toLowerCase()] = decodeXml(match[2] !== undefined ? match[2] : match[3]);
  }
  return attributes;
}
/**
 * One line, cut to what a message can carry: a job's log is written for a table, and its text can hold line breaks and run long. This is the LAST thing done to a text that
 * has been through the sanitizer, never the first: collapsing white space changes what a value that holds white space looks like, and a cut can fall inside a value - either
 * would let a secret past a search that ran on what was left.
 */
function oneLine(text, max = 600) {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}\u2026` : line;
}

/**
 * What an import job's log says went wrong: the COMPLETE text of the FIRST failing result's `errortext` (its character references decoded), else `its status is <the status of
 * the document's root>`, else null. Nothing is collapsed or cut here - the caller sanitizes this whole text first and only then makes it one line (importFailure, oneLine).
 * The log is the XML of the `data` column of the job (`importjobs(<id>)?$select=data`); a failed import's holds, abridged:
 *   <importexportxml start="..." stop="..." progress="..." processed="true" succeeded="failure" status="...">
 *     <solutionManifests><solutionManifest> ... <result result="failure" errorcode="0x80048d19" errortext="Could not find connection '...' for API 'shared_sharepointonline'" /> ...
 *     </solutionManifest></solutionManifests> ...
 *   </importexportxml>
 * The log is read as text, not parsed as a document: its shape varies by component, and all that is looked for is the attribute a failure's words sit in. A root that
 * says the job succeeded is not a failure's status (the log is only read for an import that failed, but it must never be quoted against what it says itself).
 */
function jobLogFailure(log) {
  const text = String(log == null ? '' : log);
  for (const tag of text.matchAll(/<result\b([^>]*)>/gi)) {
    const attributes = xmlAttributes(tag[1]);
    if (/^failure$/i.test(attributes.result || '') && (attributes.errortext || '').trim() !== '') return attributes.errortext;
  }
  const root = /<importexportxml\b([^>]*)>/i.exec(text);
  if (root) {
    const attributes = xmlAttributes(root[1]);
    const failed = attributes.succeeded === undefined || /^failure$/i.test(attributes.succeeded);
    if (failed && (attributes.status || '').trim() !== '') return `its status is ${attributes.status}`;
  }
  return null;
}

// Whether `error`'s message is entirely the plugin's own composition - and so holds no text of another party that has not been looked at: a message it composed and marked (importThroughPac), or the
// SDK's status line followed by the message of an error the plugin's action client threw (solutionHttpClient). The SDK keeps what a client threw as the `cause` of its transport failure and writes
// `<status line><cause's message>`; the second case is believed only when the message IS exactly that - the status line built from the error's own fields (sdkLead), then the marked error's own
// message - so nothing the SDK or the platform added can be passed as the plugin's.
function isComposed(error) {
  if (COMPOSED_MESSAGE.has(error)) return true;
  const cause = error.cause;
  return cause instanceof Error && COMPOSED_MESSAGE.has(cause) && error.message === `${sdkLead(error)}${cause.message}`;
}

/**
 * The error an import leaves this module with: a NEW error whose every text another party wrote has been through `sanitize` - the message, the reason pac was asked, the SDK's cleanup
 * warnings, the job log's words - so nothing the SDK, the platform or pac said reaches an output with a filled value, or an access token the run sent, in it. (The SDK's own error is not passed on: its `cause`
 * holds the raw answer of the service and its attached warnings are unfiltered.) It keeps the code, the status and the reason pac was asked, and - for a failure of the SDK path -
 * names the import job. For a request that was SENT, the job's log is read once for the real reason (the platform's own answer is often only "An unexpected error
 * occurred"), and an outcome that is not known (see outcomeUnknown) says that the request was not repeated and where to look.
 * Every text is sanitized WHOLE, ONCE, and only text that another party wrote. The one thing kept in front of a text that is withheld is the SDK's own status line, built from the SDK error's
 * `statusCode` and `url` (sdkLead) - never found by looking at how a text begins, because the text of a job log, a warning or pac can begin with anything. What the plugin composed itself is not looked
 * at again: a pac failure's message (the command and exit status around pac's text, which runPac redacted where it read it; COMPOSED_MESSAGE), the sentence for a feature of pac's (shownRefusal) and the
 * "got no answer" sentence of the action client (solutionHttpClient), whose transport words were cleaned where they were read.
 * What this function sanitizes: the SDK's own message (it quotes names, and can quote what the platform said), the SDK's staging-reply reason, its cleanup warnings, and a job log's reason (which is
 * appended to the plugin's own sentence AFTER it is sanitized, and the sentence around it is not looked at).
 */
async function importFailure(err, { sanitize, settings, importJobId, env, deps, sends }) {
  const original = err instanceof Error ? err : new Error(String(err));
  const failure = new Error(isComposed(original) ? original.message : sanitize(original.message, 'message', sdkLead(original)));
  if (typeof original.code === 'string') failure.code = original.code;
  if (Number.isInteger(original.statusCode)) failure.statusCode = original.statusCode;
  if (original.fallback) failure.fallback = shownRefusal(original.fallback, settings, sanitize);
  const warnings = deps.readCleanupWarnings(original);
  if (warnings && warnings.length) failure.warnings = warnings.map((warning) => sanitize(warning, 'warning'));
  // The notes of a folder this run made and could not remove (withLeftover) are the plugin's own sentences - a path and a code - so they are carried as they are, beside the cleaned warnings.
  if (Array.isArray(original.leftoverWarnings) && original.leftoverWarnings.length) failure.leftoverWarnings = [...original.leftoverWarnings];
  // The job is the SDK's: pac mints its own and never sees this one, so a failure of the pac import (it carries the reason pac was asked) names none.
  if (original.fallback) return failure;
  // After a refusal that was sent again `importJobId` is the LAST send's, the one whose outcome there is to look up; the sends before it are listed, each with the wait that followed it.
  const resent = sends && sends.refusals.length > 0;
  failure.importJobId = importJobId;
  if (resent) Object.assign(failure, resendReport(sends));
  if (importRequestFailed(original, deps.pathname)) {
    const reason = await deps.readJobLogFailure(env, importJobId);
    if (reason) {
      // The log was read with a request that SUCCEEDED, so the client handed it back as it came (a success is the caller's data) and what it says is extracted here - and sanitized like every other text of another party, which
      // takes every access token the run sent out of it first, whole and by part, and only then the settings file's values (runImport builds `sanitize` so). A log is the platform's account of components and no way is known for
      // it to hold a token, but what is printed does not rest on that.
      failure.message += ` The import job's log (importjobs(${importJobId})) says: ${oneLine(sanitize(reason, "the job log's text"))}`;
    } else if (outcomeUnknown(original.statusCode)) {
      failure.message += `${resent ? ' The last send was not sent again' : ' The request was sent once and was not sent again'}: the environment may have accepted it.${lookUpJob(importJobId)}`;
    }
  }
  // The plugin's own sentences, appended after the platform's words were sanitized and, like the ones above, not looked at again: they hold counts, ids it minted and the code it matched - no value.
  if (resent) failure.message += ` ${resendSentence(sends)}`;
  if (sends && sends.exhausted) failure.message += ` ${exhaustedSentence(sends.exhausted)}`;
  if (sends && sends.stopped) failure.message += ` ${stoppedSentence(sends.stopped)}`;
  if (sends && sends.unproven) failure.message += ` ${unprovenSentence(sends.unproven)}`;
  return failure;
}

// What a run that sent its import again reports, in the output: how many sends it took (`importAttempts`), and each send that was refused and waited out (`importRefusals`) - the job it carried,
// the status and the code of the refusal, how long the run waited before the next send and, for a refusal with SolutionConcurrencyFailure, how its job proved that nothing was applied (`proof`: PROOF_ABSENT
// or PROOF_LOG, see engine/features/solution/import-job-proof.js). The last send is the output's own `importJobId`. Nothing but numbers, ids the plugin minted and the code it matched: no word of the platform's, so nothing in it
// needs the sanitizer.
const resendReport = (sends) => (sends.refusals.length > 0 ? { importAttempts: sends.refusals.length + 1, importRefusals: sends.refusals } : {});
const secondsOf = (ms) => `${Math.round(ms / 100) / 10} s`;
// Why each send before the last was safe to repeat. A refusal whose job did not exist says what it always said. One whose job EXISTED - two imports that started together: the job is made once the lock is held
// for the first time and says, in its log, that the import failed with the concurrency error before it processed the solution or any component - says that, and a run that met both says both.
const LOG_SHOWED = 'held the log of an import that failed with that error before it processed the solution or any component';
const resendSentence = (sends) => {
  const codes = [...new Set(sends.refusals.map((refusal) => refusal.code))].join(', ');
  const waits = sends.refusals.map((refusal) => secondsOf(refusal.waitedMs)).join(', ');
  const total = sends.refusals.length + 1;
  if (!sends.refusals.some((refusal) => refusal.proof === PROOF_LOG)) {
    return `ImportSolution was sent ${total} times. Each send before the last was refused before it started (HTTP 429, code ${codes}: another operation held the environment's customization lock) and the job it named did not exist (importjobs(<id>) answered 404). The run waited ${waits} before sending again.`;
  }
  const alsoAbsent = sends.refusals.some((refusal) => refusal.proof !== PROOF_LOG);
  const shown = alsoAbsent ? `importjobs(<id>) answered 404, or ${LOG_SHOWED}` : `importjobs(<id>) ${LOG_SHOWED}`;
  return `ImportSolution was sent ${total} times. Each send before the last was refused at the environment's customization lock (HTTP 429, code ${codes}: another operation held it) before any of the package was applied, and its import job showed it: ${shown}. The run waited ${waits} before sending again.`;
};
// Why a retry that the platform's refusal asked for was not made: the wait it asks for does not fit in what is left of IMPORT_RETRY_BUDGET_MS (`waitMs`), or the time ran out during the wait itself (a timer that
// resumed late) or the read after it that proves a lock code's refused send did not start (`waitMs` null). Numbers only, like the sentences above. Its advice holds for both kinds of refusal: the job of a refusal with
// SolutionConcurrencyFailure is read and proven BEFORE the wait (one that proves nothing is unprovenSentence's), and for a lock code it is the advice the retry always gave.
const RETRY_BUDGET_TEXT = `${IMPORT_RETRY_BUDGET_MS / 60000} minutes`;
const stoppedSentence = ({ waitMs, spentMs }) => `ImportSolution was not sent again: ${waitMs === null
  ? `the ${RETRY_BUDGET_TEXT} this run spends in all on sending it again were used up (${secondsOf(spentMs)}) before the next send`
  : `the next wait, ${secondsOf(waitMs)}, does not fit in what is left of the ${RETRY_BUDGET_TEXT} this run spends in all on sending it again (${secondsOf(spentMs)} are spent)`}. Run the import again when the other operation has finished.`;
// Why a refusal with SolutionConcurrencyFailure was not sent again: the platform refused it, but its job does not prove that the refused send applied nothing of the package (`reason`: engine/features/solution/import-job-proof.js, fixed
// words and numbers only). The sentence says what to do - look at the job, and import again only when it shows nothing was imported - because the import may have started: sending it again would be a second copy.
const unprovenSentence = ({ importJobId, code, reason }) => `ImportSolution was not sent again: the platform refused it (HTTP 429, code ${code}: another operation held the environment's customization lock), but ${reason}, so it is not proven that the refused send applied nothing of the package. Look up import job ${importJobId} (importjobs(${importJobId}) in the Web API, or the solution history in Maker) and run the import again only when that shows nothing was imported and the other operation has finished.`;
// What a failure says when the sends ran out (IMPORT_MAX_SENDS) on a refusal - the fifth send's, whose job is not read, since the reads are for the refusals that can still be sent again, and the proofs of the sends
// before it are of other jobs. It depends on what the code says of that send:
//   - a lock code: the documented text of those codes says the operation could not be STARTED, and this is the advice a retry that ran out of sends has always ended with;
//   - SolutionConcurrencyFailure: its documented text says an installation FAILED, and only the job of the send could say that nothing was applied. Nothing looked at it, so the failure never says "run the import again"
//     outright: it says what to look up, and by what rule - the one that decided every earlier send (engine/features/solution/import-job-proof.js: the job does not exist, or it is finished and its log says the import failed with this error
//     before it processed the solution or any component) - and that anything else means the import may be running or may have applied the package, which a second copy would repeat.
// A fifth answer of any other kind (another 429, the code with other words) is not a refusal the retry knows: it is told of nothing and is judged like a first send, with the platform's own words and no advice.
const exhaustedSentence = ({ importJobId, code }) => (code === CONCURRENCY_REFUSAL_CODE
  ? `The last send was refused too (code ${code}), but this run sends the import ${IMPORT_MAX_SENDS} times at most and did not look at its import job, so it is not proven that it applied nothing of the package. Look up import job ${importJobId} (importjobs(${importJobId}) in the Web API, or the solution history in Maker) and run the import again only when that job does not exist (a 404), or is finished and its log says the import failed with that error before it processed the solution or any component, and the other operation has finished. Anything else means that the import may be running or may have applied the package: do not run it again.`
  : `It sends at most ${IMPORT_MAX_SENDS} times: run the import again when the other operation has finished.`);

// `text` with every access token in `tokens` taken out of it, whole and by each long part of it (the Dataverse client's own scrubber: host/sdk-http-client.js).
const scrubTokens = (text, tokens) => [...tokens].reduce((out, token) => scrub(out, token), String(text));

// An HTTP 200 is not always a success: StageSolution answers 200 with a status of "Failed" and the SDK's message for it quotes the dependencies and validation results it was given, and the HTTP client hands a 200 back
// untouched (a success is the caller's data: a package, a log). So the access tokens a run has sent are taken out where another party's words are shown (withoutTokens), and - so that a path nobody thought of cannot
// miss them - out of everything the script writes: `leavingWith(tokens)` is the ONE function that does it, and what it is given leaves through nothing else. The run's `tokens` are the set recordingTokens fills.

// The function everything a run shows or writes leaves through: `text` with every access token in `tokens` taken out of it, whole and by part.
const leavingWith = (tokens) => (text) => scrubTokens(text, tokens);

// `sanitize` (the settings file's: `sanitizer`) made to take every access token the run has sent out of a text of another party FIRST - whole and by part - and only then look for the file's values: the SDK's message for
// a staging that failed, the reason pac was asked, a warning, a job log's reason, pac's own words and the transport's all pass through it, so each is clean wherever it is shown from. `lead` is the SDK's status line, which
// holds no token and is still found at the start of what is left.
function withoutTokens(sanitize, tokens) {
  return (text, what, lead) => sanitize(text === null || text === undefined ? text : scrubTokens(text, tokens), what, lead);
}

/** `import`: the package into `--env`, with the settings file applied in the same import. */
async function runImport(asked, ports) {
  // The settings file is read ONCE, as bytes: the sanitizer, the SDK's import, `applied` and - should the SDK refuse - the copy pac is given (importThroughPac) all come from this one reading, so
  // nothing that reaches an output or pac is a value the sanitizer was not built from. The path is never read again. A host's read may answer a promise.
  const { settings, bytes } = settingsOf(await ports.readSettingsBytes(asked.settingsPath), asked.settingsPath);
  const request = { ...asked, settingsBytes: bytes };
  const deps = withTokens(ports);
  // What the package's own definitions say each variable is: filled in as the SDK reads the package (the StageSolution reply that passes through the client below), and looked at
  // by the sanitizer each time it is asked - see secrecyOf for why the file's `TypeId` is not what decides whether a value is a secret.
  const definitions = new Map();
  // The run's tokens: recorded as its clients are given them (recordingTokens), and taken out of every text of another party before the file's values are looked for (withoutTokens) and out of everything the run writes (`deps.leaving`).
  const sanitize = withoutTokens(sanitizer(settings, definitions), deps.tokens);
  const { base64 } = await deps.inspectPackage(request.packagePath, { withBytes: true });
  const importJobId = deps.newImportJobId();
  // The import's sends, as the client tells of them (solutionHttpClient's `onImportRefused`): `jobId` is the job the last send carried - the first send's until a refusal is sent again. `stopped` is what it
  // says when the retry ends for want of time (`onImportRetryStopped`), `unproven` what it says when it ends because the job of a refusal proves nothing (`onImportRetryUnproven`): the refusal it ended on
  // is then the failure, and the sentence that says why is added to it (importFailure) - and `exhausted` what it says when the sends run out on a refusal whose job was not read (`onImportRetryExhausted`).
  const sends = { jobId: importJobId, refusals: [], stopped: null, unproven: null, exhausted: null };
  const onImportRefused = ({ importJobId: refused, status, code, waitedMs, nextImportJobId, proof }) => {
    sends.refusals.push({ importJobId: refused, status, code, waitedMs, ...(proof ? { proof } : {}) });
    sends.jobId = nextImportJobId;
  };
  const onImportRetryStopped = (event) => { sends.stopped = event; };
  const onImportRetryUnproven = (event) => { sends.unproven = event; };
  const onImportRetryExhausted = (event) => { sends.exhausted = event; };
  try {
    const outcome = await deps.sdkFirst(request.env, {
      refusal: (error) => importRefusal(error, settings),
      httpClient: (env) => deps.httpClient(env, { onStageReply: (body) => recordStagedTypes(definitions, body), sanitize, onImportRefused, onImportRetryStopped, onImportRetryUnproven, onImportRetryExhausted }),
      fromSdk: (sdk) => sdk.importSolution({
        base64,
        // pac's defaults: --force-overwrite and --activate-plugins are off. Both are required by the SDK, which no longer defaults them.
        overwriteUnmanagedCustomizations: false,
        publishWorkflows: false,
        importJobId,
        deploymentSettings: settings,
      }),
      fromPac: async (refusal) => deps.importThroughPac(request, sanitize, refusal),
    });
    if (outcome.source === 'sdk') {
      const { appliedSettings, warnings } = outcome.value;
      return {
        source: 'sdk',
        importJobId: sends.jobId,
        applied: appliedSettings || { environmentVariables: [], connectionReferences: [] },
        ...(warnings && warnings.length ? { warnings: warnings.map((warning) => sanitize(warning, 'warning')) } : {}),
        ...resendReport(sends),
      };
    }
    // pac did the work, and the SDK's refused attempt may have left something behind it (a staged copy it could not delete): its cleanup warnings were carried across the fallback (host/sdk-first.js) and
    // are cleaned here, ONCE, like the ones of an SDK run - they are another party's text. After them comes the note of the folder pac's copy of the settings was in, should it have stayed: the plugin's
    // own sentence, a path and a code, which no sanitizer looks at. A pac run that succeeded stays a success.
    const warnings = [
      ...(outcome.warnings || []).map((warning) => sanitize(warning, 'warning')),
      ...((outcome.value && outcome.value.warnings) || []),
    ];
    return { source: 'pac', applied: filledNames(settings), fallback: shownRefusal(outcome.fallback, settings, sanitize), ...(warnings.length ? { warnings } : {}) };
  } catch (err) {
    throw await importFailure(err, { sanitize, settings, importJobId: sends.jobId, env: request.env, deps, sends });
  }
}

// The failure a run prints: the message, the SDK's or the PAC step's code, the HTTP status of the answer that failed it, the reason pac was asked, the import job, how many times the import was
// sent when it was sent again (and each refused send), and the warnings the SDK attached about what it could not clean up (a staged copy of the package) - each only when there is one. An import's
// error arrives with its warnings already read and cleaned (importFailure); any other reads them here.
function describeFailure(error, readWarnings = () => undefined) {
  const code = error && typeof error.code === 'string' ? error.code : undefined;
  // The SDK's cleanup warnings (read from the error, or already read and cleaned - an import's) and, after them, the notes of a folder this run made and could not remove (withLeftover).
  const warnings = [
    ...((error && Array.isArray(error.warnings) ? error.warnings : readWarnings(error)) || []),
    ...(error && Array.isArray(error.leftoverWarnings) ? error.leftoverWarnings : []),
  ];
  return {
    ok: false,
    error: String((error && error.message) || error),
    ...(code ? { code } : {}),
    ...(error && Number.isInteger(error.statusCode) && error.statusCode > 0 ? { status: error.statusCode } : {}),
    ...(error && error.fallback ? { fallback: error.fallback } : {}),
    ...(error && error.importJobId ? { importJobId: error.importJobId } : {}),
    ...(error && Number.isInteger(error.importAttempts) ? { importAttempts: error.importAttempts, importRefusals: error.importRefusals } : {}),
    ...(warnings && warnings.length ? { warnings } : {}),
  };
}

/**
 * The run's deps once its file preflights are done: the two ports' methods side by side, the host's live set of the tokens the run
 * has sent (`environment.tokens()`, asked once, here - the host adds to the same set as its clients are given tokens - and asked only
 * now, after the preflights, as the command line read its seams), and `leaving`, the one function that takes them out of what the run
 * writes. A tokens() that answers anything but a Set is refused here, typed (PORT_REFUSED: CAPABILITY_UNAVAILABLE), before the
 * environment is asked anything or a file written: met later, it would fail as "not iterable" after an import was sent, or replace the
 * failure the run had. The Set is checked by USE - the one Set operation the run needs (values), called as the intrinsic on what
 * was answered, which reads the Set's own internal slot - so a Set of a host's realm is one, and a proxy around a Set or an object
 * that only carries the Set tag is not. The run then reads the tokens through that same intrinsic, never through what the answer
 * says its iterator is, so what was checked is what is used.
 */
const SET_VALUES = Set.prototype.values;
function withTokens(ports) {
  const tokens = ports.tokens();
  try {
    Reflect.apply(SET_VALUES, tokens, []);
  } catch {
    const got = tokens === null ? 'null' : Array.isArray(tokens) ? 'an array' : typeof tokens === 'object' ? 'an object that is not a Set' : typeof tokens;
    // The one refusal shape of a missing port (support/required-ports.js portMissing), with the list the settings facade reads (missing).
    throw Object.assign(portMissing(`environment.tokens() must answer the live Set of the access tokens the run sends; it answered ${got}. Nothing was sent or written.`, ['environment.tokens']), {
      missing: ['environment.tokens'], [PORT_REFUSED]: true,
    });
  }
  const live = Object.freeze({ [Symbol.iterator]: () => Reflect.apply(SET_VALUES, tokens, []) });
  return Object.freeze({ ...ports, tokens: live, leaving: leavingWith(live) });
}

/**
 * The two commands over the operation's ports, each method read once here (takePorts); the tokens are taken when a command has done
 * its file preflights (withTokens).
 */
function createSettingsRun(ports) {
  const { environment, files } = takePorts('createSettingsRun', ports, SETTINGS_PORTS);
  const taken = Object.freeze({ ...environment, ...files });
  return Object.freeze({
    runTemplate: (request) => runTemplate(request, taken),
    runImport: (request) => runImport(request, taken),
  });
}

module.exports = {
  createSettingsRun,
  describeFailure,
  jobLogFailure,
  oneLine,
  leavingWith,
  scrubTokens,
};