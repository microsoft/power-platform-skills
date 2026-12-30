#!/usr/bin/env node
'use strict';
// genpage-shared-check: before /genpage uploads an edit to a page, name the OTHER apps whose navigation shows that page, and stop until the user has confirmed them.
//
// WHY. A page is an environment-level record: any app's navigation can name it, and an upload (genpage-upload.js with --page-id) replaces that record itself, so the edit reaches every app that
// shows the page - apps the user never opened, possibly another team's. The edit flow is app-scoped, so nothing in it says so. The app build already refuses to update a page another app's
// navigation names (`pages-shared-across-apps`); this is the same scan, run from the edit flow, which asks instead of refusing: reusing a page across apps is often deliberate.
//
// Usage: node scripts/genpage-shared-check.js --env <envUrl> --app-id <guid> --page-id <guid> [--confirmed-apps <uniqueName>[,<uniqueName>...]]
//   --app-id   the app the edit is made from (the one Edit Phase 1 selected): it is the app the edit is expected to change, so it is never named as "another app"
//   --confirmed-apps  the unique names (the `uniqueName` of the answer below) of the apps the USER confirmed this change may reach
//
// Output (stdout, one JSON line of pure ASCII). Every refusal is a line of its own, never a missing field, so a caller branches on the exit status and reads the rest:
//   exit 0  { "ok": true, "shared": false, "pageId": "<guid>", "appId": "<guid>", "apps": [] }
//             no other app's navigation, published or saved, names the page: say nothing, and go on to the upload.
//   exit 0  { "ok": true, "shared": true, "confirmed": true, "pageId": ..., "appId": ..., "apps": [ { "uniqueName": "contoso_ops", "name": "Operations", "appId": "<guid>", "savedOnly": false }, ... ] }
//             other apps name it, and --confirmed-apps names every one of them: go on to the upload.
//   exit 2  { "ok": false, "code": "GENPAGE_SHARED_PAGE_UNCONFIRMED", "error": "<message>", "pageId": ..., "appId": ..., "apps": [ ...every other app... ], "unconfirmed": ["contoso_ops"], "outcome": "nothing" }
//             other apps name it and the user has not confirmed all of them: ask, or - unattended - stop and report them. The exit status is 2, apart from the failures' 1, so a caller cannot take a
//             refusal that is a question for a failure of the scan, or the reverse. `unconfirmed` are the apps --confirmed-apps does not name, which is every app when the flag is absent.
//   exit 1  { "ok": false, "code": "GENPAGE_APPS_UNREADABLE" | <the backend's>, "error": "<message>", ... }  or a usage error (stderr only, stdout stays empty)
//             the scan could not tell: an app's navigation could not be read, or the scan could not run. The page is NOT taken to be unshared (fail closed, as the app build does).
//
// A confirmation covers the apps it names and no other: an app that began to show the page after the user was asked is not in --confirmed-apps, so this refuses again and names it. An app
// confirmed that no longer shows the page changes nothing. This reads the environment and writes nothing; it is not a lock, so an app that takes the page in between this check and the upload is not
// covered (the same gap the deployed-page check documents).
//
// Like every script here it emits no telemetry of its own (the plugin's hooks do), and it never prints a token.

const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./host/dataverse-auth.js');
const { GUID_RE } = require('../engine/read/genpage-view.js'); const { lazyFunctions } = require('../engine/support/lazy-functions.js'); const { makeGenpageSdk } = lazyFunctions(() => require('./host/genpage-sdk.js')); // the page backend loads when a check runs
const { nodeTransport } = require('./host/node-transport.js');
const { makeWritesBlocking, composedText } = require('./host/output-redaction.js');
const { leftOnDiskWarning } = require('../engine/support/left-on-disk.js');
const { createNodeEngine } = require('./host/engine-node-core.js');
const { decide, unconfirmedMessage } = require('../engine/features/app/page-shared-check.js');

// How long the backend's cleanup is waited for before the process ends: a storage call that never settles must not keep the script alive.
const DISPOSE_WAIT_MS = 10000;
// Exit status of a refusal that is a question for the user (see above); 1 stays the status of every failure.
const UNCONFIRMED_EXIT = 2;

const FLAGS = {
  known: ['env', 'app-id', 'page-id', 'confirmed-apps'],
  needValue: ['env', 'app-id', 'page-id', 'confirmed-apps'],
  required: ['env', 'app-id', 'page-id'],
};
const USAGE = 'Usage: node scripts/genpage-shared-check.js --env <envUrl> --app-id <guid> --page-id <guid> [--confirmed-apps <uniqueName>[,<uniqueName>...]]';

class UsageError extends Error {}

function repeatedFlag(argv) {
  // `parseArgs` keeps only the last of a repeat and drops the others without a word, and a confirmation must never be the half of a list.
  const seen = new Set();
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.startsWith('--')) continue;
    const name = arg.slice(2).split('=')[0];
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return null;
}

const idOf = (flag, value) => {
  // Also held to in the engine (page.sharedCheck), with the engine's words: this one keeps the command line's.
  if (!GUID_RE.test(value)) throw new UsageError(`--${flag} '${value}' is not an id: expected a GUID such as 0f8fad5b-d9cb-469f-a165-70867728950e`);
  return value.toLowerCase();
};

/**
 * The check a command line asks for, or a UsageError saying what is wrong with it. Nothing is read from the environment.
 * @returns {{ env: string, pageId: string, appId: string, confirmed: string[] }}
 */
function parseCommand(argv) {
  const { positional, flags } = parseArgs(argv);
  const flagError = validateFlags(argv, { known: FLAGS.known, needValue: FLAGS.needValue });
  if (flagError) throw new UsageError(flagError);
  if (positional.length) throw new UsageError(`unexpected argument '${positional[0]}'`);
  const repeated = repeatedFlag(argv);
  if (repeated) throw new UsageError(`--${repeated} was given more than once${repeated === 'confirmed-apps' ? ': give one --confirmed-apps with the unique names separated by commas' : ''}`);
  for (const name of FLAGS.required) if (flags[name] === undefined) throw new UsageError(`--${name} is required`);
  let env;
  try {
    env = requireDataverseOrigin(flags.env);
  } catch (error) {
    throw new UsageError(error.message);
  }
  let confirmed = [];
  if (flags['confirmed-apps'] !== undefined) {
    confirmed = String(flags['confirmed-apps']).split(',').map((name) => name.trim());
    // An empty entry (`a,,b`, or a bare `--confirmed-apps ''`) is a list somebody mangled: it confirms nothing, and a guess at what was meant must not become a confirmation.
    if (!confirmed.length || confirmed.some((name) => !name)) throw new UsageError(`--confirmed-apps '${flags['confirmed-apps']}' has an empty app name: give the unique names of the apps the user confirmed, separated by commas`);
  }
  return { env, pageId: idOf('page-id', flags['page-id']), appId: idOf('app-id', flags['app-id']), confirmed };
}

/**
 * Runs one command line and reports its outcome: the scan and its judgement are the engine read operation page.sharedCheck
 * (engine/operations/page-shared-check.js), run through the one pipeline with this process's page backend bound as its port. `deps` is
 * a test seam: `makeGenpageSdk(env)` (the page backend), `emit(ok, payload, options)`, `usageError(message)` and `waits` (the scan's
 * waits between its tries when an app cannot be read).
 */
async function main(argv = process.argv.slice(2), deps = {}) {
  const emit = deps.emit || ((ok, payload, options) => emitResult(ok, payload, { ascii: true, ...options }));
  let command;
  try {
    command = parseCommand(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return (deps.usageError || exitWithUsage)(error.message);
  }
  const genpage = (deps.makeGenpageSdk || makeGenpageSdk)(command.env, nodeTransport(command.env));
  // The backend's workspace is removed BEFORE anything is reported: emitResult ends the process, so a cleanup placed after it never runs.
  let outcome;
  let leftOnDisk = null;
  try {
    // The local profile with full diagnostics: a failed scan comes back as the envelope's cause, the thrown value itself, and is
    // rethrown, so its code and the apps it names print as they always did (engine-node-core.js). The port is an arrow that looks the
    // backend's method up at call time, as the script's own call did.
    const engine = createNodeEngine({
      env: process.env,
      capabilities: ['environment'],
      environment: { pageSharedWith: (pageId, appId) => genpage.sharedWith(pageId, appId, deps.waits ? { waits: deps.waits } : {}) },
    });
    const answer = await engine.run({ op: 'page.sharedCheck', input: { pageId: command.pageId, appId: command.appId, confirmed: command.confirmed } });
    if (!answer.ok) throw 'cause' in answer.error ? answer.error.cause : Object.assign(new Error(answer.error.message), { code: answer.error.code });
    const found = answer.result;
    if (found.shared && !found.confirmed) {
      outcome = { ok: false, options: { failureExitCode: UNCONFIRMED_EXIT }, payload: { ok: false, error: found.message, code: 'GENPAGE_SHARED_PAGE_UNCONFIRMED', pageId: found.pageId, appId: found.appId, apps: found.apps, unconfirmed: found.unconfirmed, outcome: 'nothing' } };
    } else {
      outcome = { ok: true, payload: { ok: true, shared: found.shared, ...(found.shared ? { confirmed: true } : {}), pageId: found.pageId, appId: found.appId, apps: found.apps } };
    }
  } catch (error) {
    const known = {};
    for (const key of ['pageId', 'appId', 'outcome', 'apps', 'unreadableApps']) if (error && error[key] !== undefined) known[key] = error[key];
    outcome = { ok: false, payload: { ok: false, error: String((error && error.message) || error), ...(error && typeof error.code === 'string' && error.code ? { code: error.code } : {}), ...known } };
  } finally {
    try { leftOnDisk = leftOnDiskWarning(await genpage.dispose({ waitMs: DISPOSE_WAIT_MS })); } catch { /* the backend's own throwaway folder; nothing to say when it cannot even answer */ }
  }
  if (leftOnDisk) (deps.stderr || ((text) => process.stderr.write(text)))(`\u26a0 ${leftOnDisk}\n`);
  return emit(outcome.ok, outcome.payload, outcome.options);
}

function exitWithUsage(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`\u2717 ${composedText(message)}\n${USAGE}\n`);
  process.exit(1);
}

module.exports = { main, parseCommand, decide, unconfirmedMessage, UsageError, UNCONFIRMED_EXIT };

if (require.main === module) {
  main().catch((error) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`Error: ${error && error.message ? error.message : error}\n`);
    process.exit(1);
  });
}
