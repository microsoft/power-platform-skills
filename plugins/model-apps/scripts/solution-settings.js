#!/usr/bin/env node
'use strict';
// solution-settings: the deployment settings of a solution - the file that says which connection each connection reference binds to and
// which value each environment variable takes in the environment a solution is imported into - and the import that applies it. Replaces
// `pac solution create-settings` and `pac solution import --settings-file` (skills/genpage/SKILL.md, Phase 6.7: the deployer supplies each
// ConnectionId at import).
//
//   template  writes the settings file for a solution package: every environment variable (`SchemaName`, an empty `Value`, and pac's
//             informational `DefaultValue`, `TypeId`, `IsRequired`) and every connection reference (`LogicalName`, an empty `ConnectionId`,
//             `ConnectorId`) the package holds, sorted by name, in pac's own format - so a settings file pac wrote, and one this wrote, are
//             read alike by both. The package is read the way the platform reads it: staged in the environment (`StageSolution`; nothing is
//             imported, and the staging copy is deleted), so `--env` is the environment to stage in - the one the solution was exported
//             from, when it can be, because a package with a missing dependency does not stage. With `--solution` the script exports the
//             solution from `--env` first; with `--package` it reads a zip you already have. Without `--env` there is nothing to stage in,
//             and the zip is read by pac, offline (`pac solution create-settings --solution-zip`).
//   import    imports a package into `--env` and applies the settings file IN the import (`ComponentParameters`), after checking that every
//             filled entry names a variable or connection reference of the package (the platform would otherwise apply it to whatever the
//             environment holds under that name). An entry left empty overrides nothing.
//
// pac's defaults, for the flags `pac solution import` takes: a plain synchronous import that overwrites no unmanaged customizations
// (--force-overwrite off), activates no plug-ins or workflows (--activate-plugins off), skips no dependency check, is not a holding
// solution or an upgrade, does not publish the changes afterwards, and skips nothing for a lower version. None of them is a flag here.
//
// SDK first, pac as the fallback - only where the SDK REFUSES (host/sdk-first.js is the rule):
//   template  SOLUTION_STAGING_FAILED, SOLUTION_STAGING_UNREADABLE: the platform's staging would not take, or answered what the SDK cannot
//             read with certainty. pac reads the zip itself, offline.
//   import    SOLUTION_STAGING_UNREADABLE, and a settings file with a feature pac applies and the SDK does not (a non-empty Workflows,
//             CanvasApps or CopilotAgents list, a ConnectionInstance): pac imports it. The feature is found in the FILE, and the SDK's error
//             is taken for this refusal only when it is exactly the sentence the SDK words for that feature - a settings key or a name that
//             merely contains the phrase is a failure, not a feature. A package that did not pass staging
//             (SOLUTION_STAGING_FAILED, with the dependencies it is missing) is NOT retried by pac - the platform has said it cannot be
//             imported there.
//             What pac is given of the settings is a PRIVATE COPY of the bytes this run read (importThroughPac), in a folder of the run's own that is removed afterwards - never the path: the staging that
//             comes before the SDK's refusal takes as long as the platform takes, and a file saved in that time is one the sanitizer was not built from. An edit made during the run is neither applied nor
//             printed; `applied` names the entries of the file that was read, which is the file pac imported. The copy holds the filled values, so it is its OWNER'S ALONE before a byte is written and that is
//             read back, or pac is not run (PAC_SETTINGS_COPY_FAILED): on Windows an access list with the current user as its one entry whatever the temp folder grants others, on POSIX the modes 0700 and
//             0600 (host/private-folder.js). It is removed however the run ends - success, failure, `process.exit`, an uncaught error, Ctrl+C or a terminated terminal (host/node/exit-cleanup.js). A process that is
//             KILLED runs nothing, so a copy such a run made stays, in its folder in the plugin's own temp folder (host/temp-workspace.js), which a later run's sweep removes once the run is gone and the folder is old.
// Any other failure is reported with the SDK's own code and is never answered by pac.
//
// ExportSolution, StageSolution and ImportSolution are sent EXACTLY ONCE (solutionHttpClient): they are long-running, a gateway can answer 502, 504 or 401
// for work the platform accepted and is still doing, and a second send is a second import of the same job, a second staging copy, or a refusal that hides what the
// first one did. The first answer is the SDK's, with its status and code. When it does not say how the import ended (no answer, 401, 408, any 5xx) the failure says
// the import was sent once and names its job, and the job's log is read once for the platform's own reason (never failing the report if it cannot be read).
//
// The one exception is an ImportSolution the platform REFUSED TO START: a publish, or another import, holds the environment's customization lock. Such an import is sent again, under a NEW job id, when the refused
// send's import job proves that nothing of the package was applied. Two answers are refusals to start, each with its own proof:
//   - HTTP 429 with a customization-lock Dataverse error code whose documented text says the operation "Cannot start" - "Cannot start the requested operation ... because there is another ... running at this moment"
//     (for 0x8004F063: "Cannot start another ... because there is a previous ... running") - (LOCK_REFUSAL_CODES: 0x8004F061, 0x8004F062, 0x8004F063, 0x8004F064, 0x8004F067). Its proof is `GET importjobs(<id>)`
//     for the id the refused send carried answering 404 - which proves it never started - read after the wait;
//   - HTTP 429 with the generic solution-concurrency code 0x80071151 (SolutionConcurrencyFailure) and a message that begins "Cannot start": what the platform was measured to answer an import that meets another
//     import or a publish. The code alone does not say that nothing started - its documented text says an installation or removal FAILED - so the refused send's job is read ONCE and AT ONCE (the row is final
//     when the answer arrives), and the rule of engine/features/solution/import-job-proof.js decides: the job does not exist (404), or it is finished and its log - read as one XML document, strictly - says that the import failed
//     with that error (`errorcode="-2147020463"`, `succeeded="failure"`) with the solution manifest and every component unprocessed (only the package's own checks processed). A job that is still running, one
//     that failed after it began, a log that is not exactly that, or a read that fails is NOT proof: the import is sent once, and the failure says why, and to look up the import job before importing again.
// At most five sends in all, after 10, 20, 40 and 60 s, or the platform's Retry-After when that asks for longer - waited WHOLE, in either of its forms - and inside one budget of five minutes of elapsed time from
// the first refusal to the last send (IMPORT_RETRY_BUDGET_MS: the waits and the proof reads together; the time an accepted import takes is not in it). A wait that does not fit in what is left of the budget ends the
// retry there: the platform's refusal is the failure, with the sends so far, and the import is never sent early to make it fit. The budget is asked again when a wait is over, for either refusal - a timer can
// resume later than it was asked to - so a wait that ENDED past the five minutes ends the retry too, before the send. The fifth send's refusal is the sends running out and its job is not read: for a lock code
// the failure says what it always said, and for 0x80071151 - whose job alone could show that nothing was applied - it says what to look up before the import is run again, never to run it again outright.
// Any other answer - another status, another kind of 429, 0x80071151 with any other words, a gateway's 5xx, no answer, a job that exists or a read that fails - is the first and the last send, as above. See `sendImport`.
//
// What the output holds of the settings file: entry NAMES, and what the sanitizer lets through of a text that quotes a value - which is less than every value, as follows. The file is read from
// and written to disk only, and every text another party wrote - the SDK's, the platform's, pac's, a job log's - goes through `sanitizer`, WHOLE, before it is shown. What it does with a value depends
// on what is KNOWN of the variable (secrecyOf): the package's own definition - the type the staging reply the SDK reads gives it - decides, never the file's optional `TypeId`, which can only add secrecy.
//   - a SECRET (the package says so, or the file's TypeId does): a text that quotes the value, at any length, as it is or in any form decoding it gives (JSON string escapes, XML character
//     references, percent-encoding), in any case, is withheld whole;
//   - a variable the package was not read for (the pac fallback, a staging reply that could not be read, a name the package does not define): the same from six characters on - what a Secret-type
//     variable holds is the location of a Key Vault secret, far longer - and, for a shorter value, a text that has it as a WHOLE WORD is withheld (edges that are letters, digits, marks or
//     underscores must not touch another one: a one-letter value would otherwise withhold every message that holds the letter);
//   - a variable the package says is not a secret, and a connection id: replaced by `<redacted>` where the text spells it as it is (the text is withheld whole when only a decoded form holds it).
//     A value of that kind shorter than six characters is NOT hidden: it is a word as much as a value, and by the package's own definition there is nothing in it to protect.
// A token is never printed or written: the Dataverse HttpClient (host/sdk-http-client.js) takes the access token out of every answer that is not a success and out of a transport failure's text, and what a success says is the caller's data,
// which that client never alters. An HTTP 200 can still carry a diagnostic - StageSolution answers 200 with a status of "Failed", and the SDK's message for it quotes the dependencies and validation results it was given; a job's log is a 200 too -
// so a text of another party is cleaned where it is shown: the sanitizer an import builds takes every token the run has sent (recordingTokens) out of it, whole and by part, before it looks for the file's values. And behind that sits ONE
// function, scrubTokens, applied to everything the script writes, so that a path nobody thought of cannot miss it: both its streams (guardOutput wraps them, so what code the script does not own prints, a library's console.error, is cleaned
// on the way out as well), the file `template` writes at --out, and the note a process that is ending leaves on stderr (writeNote). What remains is stated, not hidden: a value of the second kind that is shorter than six characters is printed when a text quotes it glued to word characters or inside an
// escape the decoders do not read (`\042`, `%u0022`, `&#x22` without its `;`), and any value is printed when a text quotes only part of it, hashes or base64-encodes it, writes it as a named HTML
// entity beyond XML's five, normalizes its Unicode or nests the encodings more than three deep (a text of more than 1 MiB is withheld, not read). The whole-word rule has a cost too: a short value of the
// second kind that is itself a whole word of the SDK's own sentence about an entry (`none`, `is`, `the`) still withholds that sentence, and with it which entry is wrong - its status and code stay. A sentence
// the plugin builds itself - pac's label
// and exit status, the feature sentence that sends a file to pac - is not another party's text and is not looked at again. An import's failure is rebuilt from its parts (message, status, code, job),
// so nothing attached to the SDK's own error object travels with it.
//
// Usage:
//   node scripts/solution-settings.js template --env <envUrl> --solution <uniqueName> --out <settings.json> [--force]
//   node scripts/solution-settings.js template --package <solution.zip> --out <settings.json> [--env <envUrl>] [--force]
//   node scripts/solution-settings.js import --env <envUrl> --package <solution.zip> --settings <settings.json>
//   --env       the environment's https origin, e.g. https://contoso.crm.dynamics.com
//   --solution  the unique name of an unmanaged solution in --env
//   --package   a solution .zip
//   --out       where the settings file is written; an existing file is not replaced unless --force is given (pac replaced it silently,
//               and with it every value already filled in)
//   --settings  the settings file to apply
//
// Output (stdout, one pure-ASCII JSON line), exit 0:
//   template  { "ok": true, "source": "sdk", "out": "<absolute path>", "environmentVariables": 2, "connectionReferences": 1 }
//   import    { "ok": true, "source": "sdk", "importJobId": "<guid>", "applied": { "environmentVariables": ["new_Url"], "connectionReferences": ["new_Dataverse"] } }
//   and, when the platform refused the import (another operation held its lock) and it was sent again: the same, with `importJobId` the job of the send that ran, "importAttempts": <sends>, and
//   "importRefusals": [ { "importJobId": "<guid>", "status": 429, "code": "0x8004F064", "waitedMs": 10000 } ] - each refused send and the wait the run made after it; a refusal with 0x80071151 also says
//   how its job proved that nothing was applied - "proof": "job-absent" (the job does not exist) or "proof": "job-refused-before-any-component" (its log says the import was refused at the lock before it
//   processed anything). A first send that is taken prints none of these two.
//   and, when pac answered because the SDK refused, "source": "pac" and "fallback": { "code": "<the SDK's code>", "message": "..." } - the SDK's own words, so
//   the "Nothing was imported" in one is about the SDK's attempt, which stopped before any request; pac then did the work;
//   "warnings": [...] when something the run made could not be cleaned up: the SDK could not delete the staged copy of the package it made, or `template` could not remove the temporary name its
//   file was written under (the file is complete; until that name is removed the file has two names, and writing it again is refused as a hard link), or the folder a pac fallback worked in
//   could not be removed (after the bounded retry a Windows lock needs; the warning names its path and what is in it - the package the SDK exported, pac's template, the copy of the settings file pac
//   was given, each emptied first so that what stays keeps no value, and the warning says whether that worked - to delete). For pac `applied` lists the entries the file filled (pac does not report what it applied).
//
// Exit codes: 0 done; 1 usage error (stderr names the flag, stdout stays empty) or a failure - stdout then holds
//   { "ok": false, "error": "<message>", "code": "<the SDK's or the PAC step's code>" [, "status": <HTTP status of the answer>] [, "fallback": { ... }, "importJobId": "<guid>"]
//     [, "importAttempts": <sends>, "importRefusals": [ ... ] - when the import was sent again after a refusal, the same two fields as on success; the failure is then the platform's own refusal or the
//     failure of the last send, with the count added - and, when the sends ran out on a refusal, or the retry ended because the wait the platform asked for did not fit in its five minutes (or a wait ended
//     after them), or because the job of a refusal with 0x80071151 did not prove that nothing was applied (and what to do then: look up the import job before importing again), a sentence of the plugin's
//     own that says which - when the sends ran out on a refusal with 0x80071151, what the job of that last send must show before the import is run again]
//     [, "warnings": [...]] } and stderr the message. `warnings` is the same cleanup note as on success: a failed run that staged a copy and could not delete it says so.
//
// Where it lives: this file is the command line - the arguments (readRequest), the printing and the exit code (main). The work is the engine
// operation `solution.settings` (engine/operations/solution-settings.js; the run is engine/features/solution/settings-run.js, the file and
// settings rules settings-file.js, the long-action policy settings-transport.js), and its ports are the Node host's
// (scripts/host/solution-settings-node.js: the files, the az-token client - solutionHttpClient -, pac, the tokens and guardOutput).
const path = require('node:path');
const { makeWritesBlocking, composedText } = require('./host/output-redaction.js');
const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./host/dataverse-auth.js');
const { settingsProblem, parseSettings, settingsOf, filledNames, sanitizer, decodedViews, secrecyOf, recordStagedTypes, sdkLead, MAX_PACKAGE_BYTES, MAX_SETTINGS_BYTES, MAX_SANITIZED_CHARS, MIN_HIDDEN_LENGTH, SECRET_TYPE_ID } = require('../engine/features/solution/settings-file.js');
const { templateRefusal, importRefusal, pacOnlyFeatureMessages, lockRefusalOf, concurrencyRefusalOf, LOCK_REFUSAL_CODES, IMPORT_MAX_SENDS, IMPORT_RESEND_WAITS_MS, IMPORT_RETRY_BUDGET_MS, lookUpJob } = require('../engine/features/solution/settings-transport.js');
const { describeFailure, jobLogFailure, oneLine } = require('../engine/features/solution/settings-run.js');
const { inspectPackage, solutionHttpClient, readImportJobFailure, guardOutput, writeNote, settingsPorts } = require('./host/solution-settings-node.js');

const USAGE = [
  'Usage:',
  '  node scripts/solution-settings.js template --env <envUrl> --solution <uniqueName> --out <settings.json> [--force]',
  '  node scripts/solution-settings.js template --package <solution.zip> --out <settings.json> [--env <envUrl>] [--force]',
  '  node scripts/solution-settings.js import --env <envUrl> --package <solution.zip> --settings <settings.json>',
].join('\n');

const COMMAND_FLAGS = {
  template: { known: ['env', 'solution', 'package', 'out', 'force'], needValue: ['env', 'solution', 'package', 'out'] },
  import: { known: ['env', 'package', 'settings'], needValue: ['env', 'package', 'settings'] },
};

// The flag of each of the operation's inputs (engine/contract/solution-settings-request.js names them by input key).
const FLAG_OF = { env: 'env', solution: 'solution', packagePath: 'package', outPath: 'out', settingsPath: 'settings' };

// ---------------------------------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The request an argv asks for, or `{ error }` naming what is wrong with it - before any file is written, process started or request sent.
 */
function readRequest(argv) {
  const [command, ...rest] = argv;
  if (command !== 'template' && command !== 'import') {
    return { error: command === undefined ? 'a command is required: template or import' : `unknown command '${command}': use template or import` };
  }
  const contract = COMMAND_FLAGS[command];
  const flagError = validateFlags(rest, contract);
  if (flagError) return { error: flagError };
  const { positional, flags } = parseArgs(rest);
  if (positional.length > 0) return { error: `unexpected argument '${positional[0]}'` };
  // A boolean flag takes no value, and parseArgs gives one to whatever follows it: `--force --out x` is fine, `--force x` is not.
  if (flags.force !== undefined && flags.force !== true) return { error: `--force takes no value (got '${flags.force}')` };

  let env;
  if (flags.env !== undefined) {
    try {
      env = requireDataverseOrigin(flags.env);
    } catch (err) {
      return { error: err.message };
    }
  }
  // What each command needs is the operation's own rule (one definition), said here in the command line's words: its flags.
  const { settingsRequestProblem } = require('../engine/contract/solution-settings-request.js');
  const problem = settingsRequestProblem(command, { env: flags.env, solution: flags.solution, packagePath: flags.package, outPath: flags.out, settingsPath: flags.settings }, (key) => `--${FLAG_OF[key]}`);
  if (problem) return { error: problem.message };
  if (command === 'import') {
    return { request: { command, env, packagePath: path.resolve(flags.package), settingsPath: path.resolve(flags.settings) } };
  }
  return {
    request: {
      command,
      env,
      solution: flags.solution,
      packagePath: flags.package === undefined ? undefined : path.resolve(flags.package),
      outPath: path.resolve(flags.out),
      force: flags.force === true,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The run: the engine operation
// ---------------------------------------------------------------------------------------------------------------------

/**
 * One run of `command` through the engine (engine/operations/solution-settings.js), over this run's ports (host/solution-settings-node.js
 * settingsPorts, from the run's `given` seams). Under 'full' diagnostics a throw is kept as the envelope's `cause` (the thrown value
 * itself), so what the run threw is what this throws - its message, code, status, import job and warnings as they were - and this host
 * gives the engine no token source, so no redaction scope rewrites a result (engine-node-core.js); the answer is the run's own.
 * The engine is loaded here, at the first run: `--help` and a usage error never load it.
 *
 * The request is a caller's plain object as the CommonJS functions always took it: only the keys `command` reads are copied
 * (COMMAND_INPUTS), each read once - a property the command never used is never touched, a getter included - and one that is null
 * or undefined is absent, as the run's own truthiness tests read it; `force` is a yes or no, as `!request.force` read it. The seams
 * in `given` are read when the run first needs them (settingsPorts), after the file preflights, as they were.
 *
 * The file a command checks first is read from the request and checked BEFORE its other keys, as the script did: a template's out
 * file (outPath and force, checkOutTarget), an import's settings file (settingsPath, read and parsed). A refusal there is thrown with
 * the rest of the request unread; a file that passed is handed to the run as already checked (preflightedFiles), so it is checked and
 * read once, as it was.
 */
async function runThroughEngine(command, request, given) {
  const { COMMAND_INPUTS } = require('../engine/contract/solution-settings-request.js');
  const input = { command };
  const take = (key) => {
    const value = request[key];
    if (value !== undefined && value !== null) input[key] = key === 'force' ? Boolean(value) : value;
  };
  const first = PREFLIGHT_KEYS[command];
  first.forEach(take);
  const { environment, files } = settingsPorts(given);
  const checked = await preflightedFiles(command, input, files);
  for (const key of COMMAND_INPUTS[command]) if (!first.includes(key)) take(key);
  const { createNodeEngine } = require('./host/engine-node-core.js');
  const engine = createNodeEngine({ env: process.env, capabilities: ['environment', 'files'], environment, files: checked });
  const answer = await engine.run({ op: 'solution.settings', input });
  if (answer.ok) return answer.result;
  const { error } = answer;
  if ('cause' in error) throw error.cause;
  throw Object.assign(new Error(error.message), { code: error.code });
}

// The keys of the file each command checks first, in the order the script read them (runTemplate: checkOutTarget(outPath, force);
// runImport: the settings file).
const PREFLIGHT_KEYS = Object.freeze({ template: Object.freeze(['outPath', 'force']), import: Object.freeze(['settingsPath']) });

/**
 * The command's first file check, run now; and the `files` port the run is then handed, whose first call of that check - the run's
 * own, with the same arguments - answers what this one found instead of checking again. A value that is not a path the run takes (none,
 * blank, not a string) is not checked here: the operation refuses the request (INVALID_INPUT) before any port is called.
 */
async function preflightedFiles(command, input, files) {
  const file = command === 'template' ? input.outPath : input.settingsPath;
  if (typeof file !== 'string' || file.trim() === '') return files;
  if (command === 'template') {
    const force = input.force === true;
    await files.checkOutTarget(file, force);
    let pending = true;
    return { ...files, checkOutTarget: (outPath, again) => {
      if (pending && outPath === file && again === force) { pending = false; return undefined; }
      return files.checkOutTarget(outPath, again);
    } };
  }
  let read = await files.readSettingsBytes(file);
  // Parsed here too, so a file that is not a deployment-settings file is refused (SETTINGS_INVALID) before the request's other keys
  // are read; the run parses the same reading again.
  settingsOf(read, file);
  return { ...files, readSettingsBytes: (settingsPath) => {
    if (read !== null && settingsPath === file) { const answer = read; read = null; return answer; }
    return files.readSettingsBytes(settingsPath);
  } };
}

/** `template`: the settings file for a package, written to `--out`. `given` are the run's test seams (host/solution-settings-node.js). */
async function runTemplate(request, given = {}) {
  return runThroughEngine('template', request, given);
}

/** `import`: the package into `--env`, with the settings file applied in the same import. */
async function runImport(request, given = {}) {
  return runThroughEngine('import', request, given);
}

async function main() {
  // The tokens this run sends are recorded in `tokens` (recordingTokens, through the `deps` given to the run), and the streams are guarded with the same set from the first line: nothing the script writes - a result, the
  // usage error, what a library prints - goes round the function that takes them out (guardOutput).
  const tokens = new Set();
  guardOutput(tokens);
  const { request, error } = readRequest(process.argv.slice(2));
  if (error) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${composedText(error)}\n${USAGE}\n`);
    process.exit(1);
  }
  // emitResult() ends the process, so the outcome is settled first and emitted outside the try: an exit inside it would be caught as a failure.
  let outcome;
  let failure;
  try {
    outcome = request.command === 'template' ? await runTemplate(request, { tokens }) : await runImport(request, { tokens });
  } catch (err) {
    failure = err;
  }
  if (failure) {
    const { readCleanupWarnings } = require('./host/maker-sdk.js');
    emitResult(false, describeFailure(failure, readCleanupWarnings), { ascii: true });
    return;
  }
  emitResult(true, { ok: true, ...outcome }, { ascii: true });
}

module.exports = {
  readRequest,
  settingsProblem,
  parseSettings,
  filledNames,
  sanitizer,
  decodedViews,
  secrecyOf,
  recordStagedTypes,
  sdkLead,
  oneLine,
  inspectPackage,
  MAX_PACKAGE_BYTES,
  MAX_SETTINGS_BYTES,
  MAX_SANITIZED_CHARS,
  MIN_HIDDEN_LENGTH,
  SECRET_TYPE_ID,
  templateRefusal,
  importRefusal,
  pacOnlyFeatureMessages,
  solutionHttpClient,
  lockRefusalOf,
  concurrencyRefusalOf,
  LOCK_REFUSAL_CODES,
  IMPORT_MAX_SENDS,
  IMPORT_RESEND_WAITS_MS,
  IMPORT_RETRY_BUDGET_MS,
  jobLogFailure,
  readImportJobFailure,
  lookUpJob,
  runTemplate,
  runImport,
  describeFailure,
  guardOutput,
  writeNote,
};

if (require.main === module) {
  main().catch((err) => {
    // Only the kind of failure: the message of an unexpected one is not known to be free of what the settings file holds, and this runs where no sanitizer exists.
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`Error: solution-settings.js failed unexpectedly (${(err && err.name) || 'Error'}).\n`);
    process.exit(1);
  });
}
