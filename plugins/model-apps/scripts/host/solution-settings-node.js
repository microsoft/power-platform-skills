'use strict';
// The Node side of the `solution.settings` operation (engine/operations/solution-settings.js): its two ports as scripts/solution-settings.js
// composes them for one run (settingsPorts), and what only a Node process can do for it - the local files (the package's check and read,
// the settings file's, the out file's), the az-token client with the long-action policy laid over it (solutionHttpClient), pac in a work
// folder of the run's own (templateThroughPac, importThroughPac), the read of a failed import's job log (readImportJobFailure), the access
// tokens the run sends (recordingTokens) and the guard on the streams that takes them out of what the script prints (guardOutput).
//
// The test seams are the script's, unchanged - a run's `deps`: `http` (getToken, request, sleep, now), `pac`, `process`, `privateFile`,
// `sdkFirst`, `sdkModule` and the SDK's other seams (host/sdk-first.js), `readCleanupWarnings`, `readJobLog`, `jobLogTimeoutMs`,
// `importJobId` and `tokens`.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { webApiUrl, getAuthToken } = require('./dataverse-auth.js');
const { nodeTransport } = require('./node-transport.js');
const { createAzHttpClient } = require('./sdk-http-client.js');
const { MIN_SCRUBBED_TOKEN_LENGTH } = require('../../engine/support/token-scrub.js');
const { sdkFirst } = require('./sdk-first.js');
const { runPac } = require('./pac-fallback.js');
const { assertPlainFileTarget, assertSafeOutputDir, writeFileSafe, removeTreeWithRetry } = require('./safe-fs.js');
const { makeTempWorkspace, pruneWorkspaceParents } = require('./temp-workspace.js');
const { createPrivateFile, makePrivateTempFolder } = require('./private-folder.js');
const { onProcessEnd } = require('./node/exit-cleanup.js');
const { MAX_PACKAGE_BYTES, MAX_SETTINGS_BYTES, fail, parseSettings, outExists } = require('../../engine/features/solution/settings-file.js');
const { COMPOSED_MESSAGE, JOB_LOG_TIMEOUT_MS, longActionHandlers } = require('../../engine/features/solution/settings-transport.js');
const { jobLogFailure, leavingWith } = require('../../engine/features/solution/settings-run.js');
// Every ZIP's first entry starts with a local file header, `PK\x03\x04`: a file that does not is not a solution package.
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

// The package, checked as far as a file can be: a regular file, not empty, not absurdly large, and a ZIP by its first bytes. The whole file is
// read only for a caller that sends it (`withBytes`). `maxBytes` is a seam for the test of the limit, which a 128 MiB file would otherwise need.
function inspectPackage(packagePath, { withBytes, maxBytes = MAX_PACKAGE_BYTES }) {
  let stat;
  try {
    stat = fs.statSync(packagePath);
  } catch (err) {
    throw fail('PACKAGE_UNREADABLE', `--package: ${packagePath} could not be read (${err.code || err.message}).`);
  }
  if (!stat.isFile()) throw fail('PACKAGE_UNREADABLE', `--package: ${packagePath} is not a file.`);
  if (stat.size === 0) throw fail('PACKAGE_UNREADABLE', `--package: ${packagePath} is empty.`);
  if (stat.size > maxBytes) throw fail('PACKAGE_UNREADABLE', `--package: ${packagePath} is larger than ${maxBytes / (1024 * 1024)} MiB, which this script does not read into memory.`);
  let bytes;
  let head;
  try {
    if (withBytes) {
      bytes = fs.readFileSync(packagePath);
      head = bytes.subarray(0, ZIP_SIGNATURE.length);
    } else {
      const fd = fs.openSync(packagePath, 'r');
      try {
        head = Buffer.alloc(ZIP_SIGNATURE.length);
        fs.readSync(fd, head, 0, head.length, 0);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch (err) {
    throw fail('PACKAGE_UNREADABLE', `--package: ${packagePath} could not be read (${err.code || err.message}).`);
  }
  if (!head.equals(ZIP_SIGNATURE)) {
    throw fail('PACKAGE_UNREADABLE', `--package: ${packagePath} is not a solution package: it is not a .zip file (it does not begin with PK).`);
  }
  return withBytes ? { bytes, base64: bytes.toString('base64') } : {};
}

// The problem with a settings object, naming the entry and the field and never the value: a file may hold a secret and this text is printed.

// The settings file's bytes, read ONCE (engine/features/solution/settings-file.js settingsOf parses them): a plain file, of a size the run reads.
function readSettingsBytes(settingsPath) {
  let stat;
  try {
    stat = fs.statSync(settingsPath);
  } catch (err) {
    throw fail('SETTINGS_UNREADABLE', `--settings: ${settingsPath} could not be read (${err.code || err.message}).`);
  }
  if (!stat.isFile()) throw fail('SETTINGS_UNREADABLE', `--settings: ${settingsPath} is not a file.`);
  if (stat.size > MAX_SETTINGS_BYTES) throw fail('SETTINGS_UNREADABLE', `--settings: ${settingsPath} is larger than ${MAX_SETTINGS_BYTES / (1024 * 1024)} MiB.`);
  return fs.readFileSync(settingsPath);
}
// Where a run's settings file is written: checked BEFORE anything is read from the environment, so a refusal costs nothing. (The check is repeated at the
// moment the file is installed - see writeTemplate - because the work in between takes minutes and the file can appear meanwhile.)
function checkOutTarget(outPath, force) {
  assertSafeOutputDir(path.dirname(outPath));
  assertPlainFileTarget(outPath);
  if (fs.existsSync(outPath) && !force) throw outExists(outPath);
}

// A client for ONE read: `sendOnce`, so a read that fails is not read again and the 401 refresh is not attempted. Both reads of an import job - the proof that a refused send did not start
// (importJobIsAbsent) and the log of a failed one (readImportJobFailure) - are made through it, over the same seams as the import's own client (`http`: getToken, request, sleep, now).
const readOnceClient = (env, http = {}) => createAzHttpClient(env, { ...nodeTransport(env), ...http, sendOnce: () => true });

/**
 * The az-token client of `env` with the long-action policy laid over it (engine/features/solution/settings-transport.js longActionHandlers:
 * the three solution actions given an hour to answer and sent once, but for an import the platform refused to start). `deps` are the HTTP
 * seams (getToken, request, sleep, now); `observe` is the policy's listeners. The reads of an import job it makes are one read each (readOnceClient).
 */
function solutionHttpClient(env, deps = {}, observe = {}) {
  const host = {
    send: deps.request || nodeTransport(env).request,
    sleep: deps.sleep || delay,
    // The same clock reads the HTTP-date form of Retry-After, and the budget: a test moves both at once.
    now: deps.now || Date.now,
    parseDate: (text) => Date.parse(text),
    newId: () => crypto.randomUUID(),
    readJob: (importJobId, select) => readOnceClient(env, deps).get(webApiUrl(env, `importjobs(${importJobId})?$select=${select}`)),
    pathname: (url) => new URL(url).pathname,
  };
  return createAzHttpClient(env, { ...deps, ...longActionHandlers(host, observe) });
}
function pacError(code, message, refusal) {
  const error = fail(code, message);
  if (refusal) error.fallback = refusal;
  return error;
}

// The name every folder a pac fallback works in starts with: the maker (host/temp-workspace.js) adds the run's pid and six characters, so that the folder a KILLED run left behind (nothing runs when a process is killed:
// see host/node/exit-cleanup.js) says whose it was, and a later run's sweep of the plugin's own temp folder can tell whether its run is gone.
const WORK_FOLDER_PREFIX = 'solution-settings-';

// Removes a work folder, with the bounded retry a Windows lock needs, and answers the note of one that STAYS - its path, the code, what is in it - else null. What is in a folder that stays can be sensitive,
// so the files in `empty` (relative to the folder: the ones that hold values) are EMPTIED first, and the note says whether that worked. Never throws; removing a folder that is already gone is not a failure.
function removeWorkFolder(dir, holds, empty) {
  const stopped = removeTreeWithRetry(dir);
  if (!stopped) return null;
  const emptied = empty.map((name) => {
    try {
      fs.writeFileSync(path.join(dir, name), '');
      return true;
    } catch {
      return false;
    }
  });
  const kept = empty.length === 0 ? '' : emptied.every(Boolean) ? ' (emptied, so it keeps no value)' : ' (it could not be emptied either, so it may still hold values)';
  return `The folder ${dir} could not be removed (${stopped}); it holds ${holds}${kept}. Delete it.`;
}

// The note a process that is ENDING leaves about a folder that stayed. It has no stream to put it in and no way to wait for one, so it is written to stderr's descriptor, synchronously, and given up on if that cannot be
// done. Like everything else the script writes it goes through `leaving`, the one function that takes the access tokens the run sent out of a text (the note is the plugin's own sentence, a path and a code, but what is written
// does not rest on that).
function writeNote(note, leaving) {
  try {
    fs.writeSync(2, `${leaving(note)}\n`);
  } catch {
    // Nothing is left to say it to.
  }
}

// A folder of this run's own under the temp directory - for what pac reads or writes - removed however `work(dir)` ends: its value, or its failure, which is rethrown. The removal has the bounded retry a
// Windows lock needs (a scanner or a sync client holding a file pac has just written: removeTreeWithRetry), and a folder that STILL stays is never left unsaid. What it holds - pac's template, the package the SDK
// exported, the copy of the settings file pac was given - is not worth keeping and can be sensitive (a template's defaults can be values; a settings file's values are), so a leftover is reported with its path: as
// `leftover` beside the value of a run that worked, and on the error (`leftoverWarnings`, see withLeftover) of one that did not. `holds` says what is in the folder, for that note. The folder is made by
// host/temp-workspace.js in the plugin's own temp folder, named WORK_FOLDER_PREFIX, the run's pid and six characters - or, where that folder cannot be used, in the temp folder itself as `WORK_FOLDER_PREFIX` and six characters,
// with no owner record, so that no sweep finds it (everything below holds there too).
// pac is another process and is given paths in this folder (the zip it reads, the file it writes, the settings copy it imports with). On POSIX it outlives a run that is killed (SIGKILL, an agent's timeout),
// and a sweep that takes the folder because this run is gone would remove it from under pac. So the folder is made LENT - recorded as such once, when it is made - and a sweep keeps it for as long as it is
// young, whether or not this run is still going (host/temp-workspace.js). Nothing is recorded about pac itself, and nothing about the folder is changed after pac has started.
// It is removed too when the process ends while the work is still going - `process.exit`, an error nothing catches, Ctrl+C, a terminated terminal or job (host/node/exit-cleanup.js): the cleanup runs, synchronously, and
// the process ends as it would have. A process that is KILLED runs nothing, and what it made stays: that limit is host/node/exit-cleanup.js's to state, and the leftover is for a later run's sweep (host/temp-workspace.js),
// which removes a folder lent to pac once it is old.
// `empty` names the files (relative to the folder) that hold values: when the folder cannot be removed they are EMPTIED, so that what stays on disk is at least not the values, and the note says whether that worked. It is
// required, so that a file that holds a value cannot be left out of the list by a caller that did not think of it: every file this script or pac writes in a folder is either named there or known to hold none.
// `prepare(dir)` makes the folder ready for the work - for the settings copy, restricts it to its owner and writes the file. Making the folder and preparing it are ONE guarded step: a failure of either - the
// folder could not be made, or could not be made private, or the file could not be written - is `prepareFailure(error)`, the error the caller throws instead, and the work is not started. A folder that was made
// is removed first, as after any failure. `leaving(text)` is the one function everything the script writes goes through (the note of a folder that stays, when the process ends, is written with it: writeNote); it is
// required, so that a caller that forgets it fails at once instead of writing a note nothing cleaned. `proc` is the test seam of host/node/exit-cleanup.js: a stand-in for the process the cleanup is registered on.
// `makeFolder(start)` makes the folder in place of `fs.mkdtempSync` - the same name, `start` and six characters - for a folder that must be PRIVATE from its first moment (the settings copy's:
// host/private-folder.js makePrivateTempFolder). A folder made that way is one the lock-down has itself just made, which on Windows is the folder it can lock down with one call of icacls; one
// made by mkdtemp and locked down afterwards is a folder that was there, whose list is replaced whole by Windows PowerShell - which an import would then depend on.
async function inWorkFolder(holds, work, { empty, prepare = null, prepareFailure = (error) => error, leaving, proc, makeFolder = null } = {}) {
  if (typeof leaving !== 'function') throw new TypeError('inWorkFolder needs `leaving`, the function everything the script writes goes through');
  if (!Array.isArray(empty)) throw new TypeError('inWorkFolder needs `empty`, the files of the folder that hold values (an empty list when none does)');
  let dir;
  try {
    dir = makeTempWorkspace(WORK_FOLDER_PREFIX, makeFolder ? { lent: true, mkdtempSync: makeFolder } : { lent: true });
  } catch (err) {
    throw prepareFailure(err);
  }
  const releaseCleanup = onProcessEnd(() => {
    const note = removeWorkFolder(dir, holds, empty);
    if (note) writeNote(note, leaving);
    // This runs after the maker's own listener for the end of the process (host/temp-workspace.js registered it first), which found this LENT workspace in the plugin's folder and left the folder. The workspace is gone now,
    // so the folder is taken too when nothing else is in it - the same plain `rmdir`, which takes a folder only when it is empty, so nothing that is not this run's is touched. A signal ends a POSIX process with no `exit` event
    // at all, and then this is all that takes the folder.
    pruneWorkspaceParents();
  }, proc ? { process: proc } : undefined);
  let value;
  let failure;
  let failed = false;
  try {
    if (prepare) {
      try {
        await prepare(dir);
      } catch (err) {
        throw prepareFailure(err);
      }
    }
    value = await work(dir);
  } catch (err) {
    failed = true;
    failure = err;
  }
  releaseCleanup();
  const leftover = removeWorkFolder(dir, holds, empty);
  if (failed) throw leftover ? withLeftover(failure, leftover) : failure;
  return { value, leftover };
}

// The note of a folder that stayed, on the error of a run that failed. It is the plugin's own sentence - a path and a code - so no sanitizer looks at it, and it is kept apart from the SDK's cleanup
// warnings, which are another party's text and are looked at (describeFailure puts the two together).
function withLeftover(error, text) {
  const failure = error instanceof Error ? error : new Error(String(error));
  failure.leftoverWarnings = [...(failure.leftoverWarnings || []), text];
  return failure;
}

// `pac solution create-settings` reads the zip offline and writes the settings file; here it writes into a throwaway folder, and what it wrote is
// read back and checked before it goes anywhere, so a failed or odd run cannot leave a half-made file at --out. `packageBytes` is the package when
// only its bytes are at hand (it was exported by the SDK); pac needs a file. Answers `{ text, settings }`, and `warnings` when the folder stayed.
// What the folder holds can hold values: an environment variable's default - typed by a maker, a token among them - is in the package the SDK exported and in the template pac made of it, and the package can carry current
// values too (https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables: "the values are also separated into separate JSON files within the exported solution.zip file"). So when the folder cannot be
// removed, both files are EMPTIED (inWorkFolder's `empty`) and the warning says whether that worked. A package the caller named (`packagePath`) is the caller's own file, outside the folder, and is never touched.
async function templateThroughPac({ packagePath, packageBytes }, refusal, deps = {}) {
  // The names of the two files this folder can hold, said once: the list of files to empty below has to name what the work writes.
  const exportedPackage = 'solution.zip';
  const template = 'settings.json';
  const { value, leftover } = await inWorkFolder(`${packageBytes ? 'the solution package this run exported and ' : ''}the settings template pac wrote`, async (dir) => {
    let zip = packagePath;
    if (!zip) {
      zip = path.join(dir, exportedPackage);
      fs.writeFileSync(zip, packageBytes);
    }
    const file = path.join(dir, template);
    const label = 'pac solution create-settings';
    const run = await runPac(['solution', 'create-settings', '--solution-zip', zip, '--settings-file', file], { label, ...(deps.pac || {}) });
    if (!run.ok) throw pacError(`PAC_${run.failure.toUpperCase()}`, run.message, refusal);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      throw pacError('PAC_OUTPUT_UNREADABLE', `\`${label}\` exited 0 but wrote no settings file.`, refusal);
    }
    try {
      return { text, settings: parseSettings(text, `The file \`${label}\` wrote`) };
    } catch (err) {
      throw pacError('PAC_OUTPUT_UNREADABLE', err.message, refusal);
    }
  }, { empty: [template, ...(packageBytes ? [exportedPackage] : [])], leaving: deps.leaving, proc: deps.process });
  return leftover ? { ...value, warnings: [leftover] } : value;
}

// `pac solution import` is given the settings the run READ, never the path they were read from. The SDK's refusal comes after the staging, which takes as long as the platform takes, and a file a maker or a
// deployment saves in that time is a file the sanitizer was not built from and `applied` does not describe: read by its path, its values would reach pac - and pac's own words about them, which are
// printed - with nothing that knows them. So pac gets a private copy of the BYTES already read (`settingsBytes`: byte order mark and line ends as they were) in a folder of the run's own.
// PRIVATE: the copy holds the values the maker filled in, and the folder is in the temp directory, whose permissions everything inside it inherits. So the folder is restricted to its owner before a byte is
// written, and what was set is read back, or the copy is not made (host/private-folder.js: on Windows an access list with the current user's SID as its one entry - whatever the temp folder grants other
// accounts - on POSIX the modes 0700 and 0600; the file is created exclusively, `wx`, and empty, and checked before its bytes are written). Anything that cannot be established is PAC_SETTINGS_COPY_FAILED and pac is
// not run: the folder is made, restricted and filled in ONE guarded step (inWorkFolder's `prepare`), and a failure of any part of it is that failure, with the reason pac was asked and a message that names the
// system's code or the step that failed and never a value. A copy was chosen over refusing a file that changed: the import still happens, of what the run checked, and an edit made meanwhile is neither applied
// nor printed. The package is still read by pac from its path: it is not a secret, and the run checked it without keeping it.
// The folder goes however pac ends - and when the process is ended while pac runs, by anything that can be caught - with the bounded retry (inWorkFolder); one that stays is emptied of the values and said:
// `warnings` on the answer, `leftoverWarnings` on the error. `deps.privateFile(dir, name, bytes)` is the test seam for making the copy; it answers the copy's path. `deps.process` is the seam of host/node/exit-cleanup.js: a stand-in for the process.
async function importThroughPac({ env, packagePath, settingsBytes }, redact, refusal, deps = {}) {
  const label = 'pac solution import';
  // The reason is the system's code alone (EACCES, ENOSPC, ...) or, for a step of the private folder, the plugin's own words - a tool, a step, a number: never a path or a value. The error's own text is not the
  // plugin's sentence, and this message is marked as composed, so no sanitizer looks at it again.
  const copyFailed = (err) => {
    const reason = (err && err.code === 'PRIVATE_FOLDER' && typeof err.reason === 'string' && err.reason) || (err && (err.code || err.name)) || 'Error';
    const error = pacError('PAC_SETTINGS_COPY_FAILED', `\`${label}\` was not run: a private copy of the settings file could not be made (${reason}).${err && err.late ? ' Nothing was imported. Run the same command again. If this keeps happening, find out what slows Windows PowerShell down, such as antivirus or a busy machine.' : ''}`, refusal);
    COMPOSED_MESSAGE.add(error);
    return error;
  };
  let copy;
  const { leftover } = await inWorkFolder('the copy of the settings file that pac was given, which can hold secrets', async () => {
    const run = await runPac(
      ['solution', 'import', '--path', packagePath, '--environment', env, '--settings-file', copy],
      { label, kind: 'import', redact, ...(deps.pac || {}) }
    );
    if (!run.ok) {
      const error = pacError(`PAC_${run.failure.toUpperCase()}`, run.message, refusal);
      // `run.message` is the plugin's own sentence - the command, its exit status, how a timeout ended - around the only text pac wrote, which `runPac` has already given to `redact`, where it is
      // read. So it holds nothing that was not looked at, and it is not looked at again: for a value of `1` the "(exit 1)" of the plugin's own words would be found and withheld, and with it the
      // one thing that says how pac failed.
      COMPOSED_MESSAGE.add(error);
      throw error;
    }
  }, {
    empty: ['settings.json'],
    // The folder is made private by its maker, and the copy finds it so. A caller that makes the copy its own way (`privateFile`: a test's) gets the folder as any workspace is made.
    makeFolder: deps.privateFile ? null : makePrivateTempFolder,
    prepare: (dir) => { copy = (deps.privateFile || createPrivateFile)(dir, 'settings.json', settingsBytes); },
    prepareFailure: copyFailed,
    leaving: deps.leaving,
    proc: deps.process,
  });
  return leftover ? { warnings: [leftover] } : {};
}


/**
 * The reason a failed import's job log gives - read once, never retried, and never a failure of its own: the log only explains a failure that is already known,
 * so a log that cannot be read (the job does not exist, the answer is not what it should be, the environment is slow) is null and the failure stands as it was.
 * `deps.readJobLog(env, id)` stands in for the read in a test; `deps.http` is the client's own seam; `deps.jobLogTimeoutMs` shortens the wait.
 */
async function readImportJobFailure(env, importJobId, deps = {}) {
  let timer;
  try {
    if (deps.readJobLog) return jobLogFailure(await deps.readJobLog(env, importJobId));
    // `sendOnce`: a read that fails is not read again, and the 401 refresh is not attempted - one request, on the failure path.
    const client = readOnceClient(env, deps.http);
    const answer = await Promise.race([
      client.get(webApiUrl(env, `importjobs(${importJobId})?$select=data`)),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), Number.isFinite(deps.jobLogTimeoutMs) ? deps.jobLogTimeoutMs : JOB_LOG_TIMEOUT_MS);
      }),
    ]);
    const data = answer && answer.status === 200 && answer.body && typeof answer.body === 'object' ? answer.body.data : undefined;
    return typeof data === 'string' ? jobLogFailure(data) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// The HTTP seams of the run (`getToken`, `request`, `sleep`, `now`), with `getToken` made to remember every token it hands out, in `tokens`. Every client the run makes - the SDK's, the one that reads a refused
// send's job, the one that reads a failed import's log - is given its token through the one function, so the set is every token the run sent, a refreshed one included, for scrubbing a success's text where it is
// extracted (scrubTokens). Only a token long enough to be one is kept: the floor of the Dataverse client's own scrubbing.
function recordingTokens(http, tokens) {
  const getToken = (http && http.getToken) || ((url, options) => getAuthToken(url, options));
  return {
    ...http,
    getToken: (url, options) => {
      const token = getToken(url, options);
      if (typeof token === 'string' && token.length >= MIN_SCRUBBED_TOKEN_LENGTH) tokens.add(token);
      return token;
    },
  };
}

// What one run needs to keep its tokens out of what it shows and writes: the set they are recorded in (`deps.tokens` when the caller gives one - main does, because it also guards the streams with it - else one of its own),
// the function that takes them out of a text (`leaving`) and the HTTP seams that record them (recordingTokens).
function withLeaving(deps) {
  const tokens = deps.tokens || new Set();
  return { ...deps, tokens, leaving: leavingWith(tokens), http: recordingTokens(deps.http, tokens) };
}

/**
 * The operation's two ports for one run, over the run's `given` seams (the script's `deps`): engine/contract/solution-settings-ports.js
 * says what each method is. Each is an arrow that reads the seam when it is called, as the script's own calls did. `given` itself is
 * read (withLeaving) when an environment method is first called - the run asks for its tokens after its file preflights - so a
 * missing out folder or an unreadable settings file is refused before any seam, `given.tokens` included, is read, as it was.
 */
function settingsPorts(given = {}) {
  let taken;
  const seams = () => taken || (taken = withLeaving(given));
  return {
    environment: {
      sdkFirst: (env, plan) => { const deps = seams(); return (deps.sdkFirst || sdkFirst)(env, plan, deps); },
      httpClient: (env, observe) => solutionHttpClient(env, seams().http, observe),
      readJobLogFailure: (env, importJobId) => readImportJobFailure(env, importJobId, seams()),
      readCleanupWarnings: (error) => (seams().readCleanupWarnings || require('./maker-sdk.js').readCleanupWarnings)(error),
      // pac reads a file: a package the SDK exported reaches it as the base64 the SDK answered, and is written into pac's work folder.
      templateThroughPac: (source, refusal) => templateThroughPac(source.packageBase64 === undefined ? { packagePath: source.packagePath } : { packageBytes: Buffer.from(source.packageBase64, 'base64') }, refusal, seams()),
      importThroughPac: (request, sanitize, refusal) => importThroughPac(request, sanitize, refusal, seams()),
      newImportJobId: () => seams().importJobId || crypto.randomUUID(),
      tokens: () => seams().tokens,
      pathname: (url) => new URL(url).pathname,
    },
    files: {
      checkOutTarget: (outPath, force) => checkOutTarget(outPath, force),
      inspectPackage: (packagePath, options) => inspectPackage(packagePath, options),
      // With its text, read by Node's own decoder as Buffer#toString('utf8') read it (host/node/ports/utf8.js decodeReplace): the
      // engine's portable decoder would need about twice the text's size in heap (engine/features/solution/settings-file.js settingsOf).
      readSettingsBytes: (settingsPath) => {
        const bytes = readSettingsBytes(settingsPath);
        return { bytes, text: require('./node/ports/utf8.js').utf8Port().decodeReplace(bytes) };
      },
      writeOut: (outPath, text, options) => writeFileSafe(outPath, text, options),
    },
  };
}

// What a stream is given, with the tokens taken out: a string as it is, and bytes (a Buffer or another typed array) only when they hold a token as text - bytes that are not text, or hold none, are passed on as they are,
// never decoded into something else.
function chunkWithout(chunk, leaving) {
  if (typeof chunk === 'string') return leaving(chunk);
  if (!ArrayBuffer.isView(chunk)) return chunk;
  const text = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('utf8');
  const clean = leaving(text);
  return clean === text ? chunk : Buffer.from(clean, 'utf8');
}

/**
 * Takes the access tokens in `tokens` out of everything written to stdout and stderr from now on - as it is written, so it covers what `emitResult` prints, the usage error, and whatever code the script does not own writes with
 * `console.error` or `process.stderr.write` (the SDK's XML parser reports with `console.warn` and `console.error`). The tokens are looked up when each chunk is written, so one a run is given later is taken out too, and a
 * run that has been given none writes every chunk as it is. A token is also taken out of a chunk that holds it only in part (scrub: each part of 24 characters or more); a token split across two writes is not seen, and the
 * script writes its result in one.
 */
function guardOutput(tokens, streams = [process.stdout, process.stderr]) {
  const leaving = leavingWith(tokens);
  for (const stream of streams) {
    const write = stream.write;
    stream.write = function guardedWrite(chunk, ...rest) {
      return write.call(this, chunkWithout(chunk, leaving), ...rest);
    };
  }
}

module.exports = {
  inspectPackage,
  readSettingsBytes,
  checkOutTarget,
  solutionHttpClient,
  writeNote,
  inWorkFolder,
  templateThroughPac,
  importThroughPac,
  readImportJobFailure,
  recordingTokens,
  settingsPorts,
  guardOutput,
};