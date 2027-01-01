#!/usr/bin/env node
'use strict';
// genpage-upload: deploy ONE generative page through the SDK, from a code file and the files that carry its text.
//
// WHY THIS SCRIPT EXISTS (#589). A prompt is arbitrary user text: it carries quotes, newlines, `%VAR%`, `&`, `|` and non-ASCII, and it used to reach the deploy
// as part of a command line the /genpage skill composed in Markdown - observed live to fail with
//
//   Error: Not a valid command.
//   Parse failed on: Inspection
//   Was it quote wrapped? No, be sure to wrap values that contain spaces.
//
// ...for a prompt containing an ASCII-quoted multiword page name. The workaround people reach for is to EDIT the approved prompt (swap in typographic quotes),
// which silently breaks prompt provenance - the page is then built from text the user never approved.
//
// So this script is the one entry point both skills use, and the prompt never becomes part of a command line: it is read from a FILE and handed to the page
// backend (host/genpage-sdk.js) as a value. The page is written through the SDK, so there is no longer a `pac` process whose arguments could mangle anything;
// the file inputs stay, because the agent that runs this writes text to files.
//
// Usage:
//   node scripts/genpage-upload.js --env <orgUrl> --code-file <path> --prompt-file <path> --agent-message-file <path>
//        [--app-id <guid>] [--page-id <guid>] [--name <text>] [--data-sources <csv>]
//
//   `--app-id` is optional for a CREATE: a page needs no app, and one created without it is placed later (by the app that is built around it, or by a later
//   `--add-to-sitemap` upload of another). An UPDATE (`--page-id`) needs it: the page must be proven to be in that app's navigation. A create that PLACES its page
//   (`--add-to-sitemap`) first reads the titles of the pages in the app's saved navigation, in the base language, and one that already has the page's name refuses it, nothing
//   written (`code: "page-name-taken"`, `existingPageId`): run without `--page-id` a second time, it made a second page under the same title (engine/features/pages/page-name-taken.js).
//
//   With `--app-id` the upload takes the app's pages lease (host/standalone-page-lease.js) for the whole write and placement, in the app folder's
//   .maker-workspace - `--app-dir <folder>`, default the current folder, as a build of the spec in that folder uses - so a build of the app, or another
//   edit of it from that folder, refuses with `pages-locked` (exit 1, `outcome: "nothing"`) instead of interleaving its writes. It costs one read (the
//   app's unique name, which names the lock); an app whose name cannot be read is `GENPAGE_APP_LEASE_UNRESOLVED`, nothing written. A single-machine
//   advisory lock in that folder, not a compare-and-swap on the service. A create with no `--app-id` touches no app and takes no lease.
//
//   One update is different: `--page-id` for a page THIS TOOL created and did not finish - its publish failed, or the
//   `--add-to-sitemap` placement it was asked for did - completes it. The base marker beside the code file records that
//   (`unfinished`), the page is published and, with `--add-to-sitemap`, placed, and the proof of the page's place in the app's
//   navigation that every other update makes is replaced by that marker, for that page only. A page someone changed since the create, in any field it sent, stops it (`deployed-changed`,
//   nothing written), and what is live already is not published again. So does an update run again after its publish failed (engine/features/app/finishing-page.js). The failure that leaves a page unfinished says to run the same command again with `--page-id <id>` added.
//
//   `--add-to-sitemap` writes the page's entry in the app's navigation with a title in the environment's BASE language (read with the
//   backend's `baseLanguage()`, as `genpage.js add-to-app` does; also when this completes a placement an earlier run began): a title in a
//   language the environment has not provisioned does not show. A create reads it before it writes (the name check above reads the titles in it), so a language
//   that cannot be read stops the create with nothing made (`page-names-unreadable`). A run that completes a placement reads it at the placement: unreadable, it fails
//   the placement before the app is touched, and the report says only what is known - the page is written and published, its placement is unfinished, this run changed
//   nothing in the app's navigation, and it did not look at what the earlier run saved there - and the page is completed by the same command with `--page-id` added.
//
//   `--prompt` / `--agent-message` are accepted for short, shell-safe text, but `--prompt-file` is the documented path precisely because it cannot be mangled by
//   a shell. `--compiled-code-file` is refused (see main): the page is compiled from the checked `--code-file` itself.
//
//   `--solution <unique name>` is the solution the page joins (AB#6443257). A page made through the SDK joins none on its own, and nothing
//   else brings it into one - the add of an app brings its sitemap, never the pages its navigation opens - so a run that was given a
//   solution and made pages left them out of it. The solution is read BEFORE anything is written (a name that is no unmanaged solution, or
//   an environment that cannot say the page table's component type, refuses the upload with nothing made), and the page is added LAST,
//   once it is written, published and placed: the result then says `solution` and `addedToSolution: true`. A system solution (Default,
//   Active, Basic) holds every component already, so it is neither read nor added to (`addedToSolution: false`, `systemSolution: true`).
//   An add that fails is a failure (exit 1, `code: "solution-add-failed"`, the page's id): the page works and is not in the solution, and
//   the error names the one command that adds it (add-page-to-solution.js) - never a second create. An update may name it too: the page
//   then joins the solution once it is saved, which is how a create that did not finish, run again with `--page-id`, still joins it.
//
//   `--draft` saves the page and publishes NOTHING (host/genpage-sdk.js `publish: false`): the app that runs keeps serving what was published until a
//   publish - a build, the designer, or the same upload without `--draft`. Every placement the upload makes is a draft too - the `--add-to-sitemap`
//   entry, and the default views of the page's tables - so the app is neither published nor asked to publish anything before its write. The answer is
//   the backend's: `draft: true`, `saved`, `pendingPublish` (null when nothing new was saved), `draftFingerprint` (never `fingerprint`: a draft is no
//   proof of a publish, and nothing that records what was published is advanced from it), `publish: { kind: 'skipped', reason: 'draft' }` and, when it
//   placed, `placementState`. A draft is finished as asked, so its base marker records no `unfinished` state; a placement that fails names
//   `genpage.js add-to-app --draft`. A page this tool created and did not finish is completed by PUBLISHING it, so `--draft` is refused for it.
//
//   `--turn-id <guid>` (with `--app-dir`, whose `.maker-workspace\turns` holds the turn's record) names ONE complete intended upload, for a caller that retries it - a
//   host that may lose an answer, or one that correlates the page's history turn. The id is kept before the first send and given again, with the same files and flags,
//   when that upload is retried: the turn's record decides what the run is (a create it began stays that create, with or without `--page-id`), the page's history holds
//   one turn, and anything the retry would do differently (content, title, tables, app, placement, draft or publish) is refused with nothing written. A resumed create's
//   placement is reported finished only once the app's published navigation is seen to show the page (`GENPAGE_APP_PUBLISH_UNPROVEN` when it cannot be read). Without
//   `--turn-id` nothing of this runs.
// The upload's rules are the engine's (engine/features/pages/page-upload.js: every check, then the deploy), over this machine's ports
// (host/page-upload-node.js). What this script keeps is its own: the arguments, the backend's construction and removal, the managed write
// fence and the pages lease, the throttle's warnings, telemetry and the printing. The functions it hands on are the ones it captured here,
// when it was loaded, as it always did, each called bare.
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, validateFlags, emitResult } = require('./host/dataverse-auth.js');
const { makeGenpageSdk, readTurnRecord } = require('./host/genpage-sdk.js');
const { nodeTransport } = require('./host/node-transport.js');
const { appTurnStore } = require('./host/page-turn-store.js');
const { withStandalonePagesLease } = require('./host/standalone-page-lease.js');
const { openStandaloneAppWriteFence } = require('./host/managed-standalone-fence.js');
const { makeThrottleBudget } = require('../engine/transport/throttle-budget.js');
const { leftOnDiskWarning } = require('../engine/support/left-on-disk.js');
const genpageBase = require('./host/genpage-base.js');
const { writeFileSafe } = require('./host/safe-fs.js');
const { makeWritesBlocking, writeWarning } = require('./host/output-redaction.js');
const { emitSkillCompleted } = require('./lib/telemetry/skill-completed.js');
const pageUpload = require('../engine/features/pages/page-upload.js');
const { beginUpload, classifyRun, finishUpload, takeRunPorts, deployUpload, textInput, KNOWN, NEED_VALUE, USAGE } = pageUpload;
const uploadHost = require('./host/page-upload-node.js');
const { backendPort, filesPort, recordArgs } = uploadHost;

const CAPTURED = {
  writeFileSafe: (...args) => writeFileSafe(...args),
  readTurnRecord: (...args) => readTurnRecord(...args),
  appTurnStore: (...args) => appTurnStore(...args),
};

// Resolve one text input that may arrive inline or by file (engine/features/pages/page-upload.js textInput), read with `readFile` as
// `readFile(path, 'utf8')`. Returns { ok, value } or { ok:false, error }.
function resolveText(flags, inlineFlag, fileFlag, readFile) {
  return textInput(flags, inlineFlag, fileFlag, { resolve: (p) => path.resolve(p), linkProblem: (abs) => notPlainFile(abs), readText: (abs) => readFile(abs, 'utf8') });
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const startedAt = Date.now();
  const emit = deps.emit || emitResult;
  const readFile = deps.readFile || fs.readFileSync;
  const makeBackend = deps.makeGenpageSdk || makeGenpageSdk;

  const flagError = validateFlags(argv, { known: KNOWN, needValue: NEED_VALUE });
  if (flagError) return emit(false, { error: `${flagError}\n${USAGE}` });
  const { flags } = parseArgs(argv);

  // Every check before the environment is asked anything: a refusal is printed with nothing sent. The base-marker store is a test's
  // own (`deps.base`) or host/genpage-base.js, chosen when the rule opens it, after the turn id is read.
  // The checks run in their three steps here (engine/features/pages/page-upload-checks.js prepareUpload): a refusal before what the run is
  // has been read is printed before main() returns, and the only wait before the rest is reading what the run is.
  const files = filesPort({ path, readFile, chooseBase: () => deps.base || genpageBase, captured: CAPTURED });
  const begun = beginUpload(flags, { files });
  if (begun.refused) return emit(false, begun.refused);
  const checked = finishUpload(flags, begun, await classifyRun({ flags, base: begun.files, turnId: begun.turnId }));
  if (checked.refused) return emit(false, checked.refused);
  const { prepared } = checked;
  const { turnId } = prepared;

  // The waiting a run does for a throttled service is bounded at five minutes (engine/transport/throttle-budget.js): this one budget is the page write's and the backend's HTTP client's alike - its reads and its publish wait out a throttle too. A wait of more
  // than a few seconds is announced on stderr - stdout carries the JSON result - so that a command that is silent for minutes is not mistaken for a hung one.
  const recoveryWarnings = [];
  const warn = (message, options) => {
    if (options?.flush) {
      recoveryWarnings.push(message);
      return writeWarning(message, options);
    }
    return process.stderr.write(`WARNING: ${message}\n`);
  };
  // An upload that names an app writes in it and publishes it, which puts live the saved forms the app holds. So the managed debt of the app's workspace
  // (host/managed-standalone-fence.js) is read as a build reads it: while a build's managed change is unproved, or may have been sent and is not
  // confirmed, the upload is refused with nothing written. It is read now, so an upload that cannot run builds no backend, and again under the app's
  // leases before the deploy reads or writes anything (`underLease`, in `run` below) - the read that decides, and the one that fills the barrier the
  // backend's transport is gated by. No store changes nothing.
  let fence = null;
  if (typeof flags['app-id'] === 'string' && flags['app-id']) {
    try {
      fence = openStandaloneAppWriteFence({ environment: flags.env, appDir: flags['app-dir'] || deps.appDir, appId: flags['app-id'] });
    } catch (e) {
      return emit(false, { ok: false, appId: flags['app-id'], code: (e && e.code) || 'managed-binding-store-unreadable', outcome: 'nothing', error: String((e && e.message) || e) });
    }
  }
  const genpage = makeBackend(flags.env, { ...nodeTransport(flags.env), warn, throttle: makeThrottleBudget({ warn }), ...(turnId ? { turnBindings: appTurnStore(flags['app-dir']) } : {}), ...(fence && fence.barrier ? { publicationBarrier: fence.barrier } : {}) });
  const runPorts = takeRunPorts({ environment: backendPort(genpage, ...recordArgs(flags, () => require('./host/page-create-record.js'), warn)), files });
  // The backend's workspace is removed BEFORE anything is reported: emitResult calls process.exit, so a cleanup placed after an emit never
  // runs, and that workspace holds the page's source. dispose() answers when the storage calls the backend had under way have settled and the
  // folder is gone - or says, in `{ left }`, which folder is not (a handle a scanner holds), and that is reported with the result: a success that left
  // the page's source in the temp directory says so.
  let outcome;
  let leftOnDisk = null;
  // skill_completed telemetry covers an upload that was ATTEMPTED - from here on - not a refusal of the command line or its files above.
  const report = deps.reportCompletion || emitSkillCompleted;
  // An upload that names an app writes in it (its navigation, or the views of the page's tables), so the whole deploy runs under the app's pages lease.
  // A refusal of the lease comes before the deploy reads or writes anything, and is a result like any other refusal (`entered` tells it from a deploy's throw).
  let entered = false;
  const appId = typeof flags['app-id'] === 'string' && flags['app-id'] ? flags['app-id'] : null;
  const run = async ({ appUniqueName } = {}) => {
    // Under the leases, before anything is read for the deploy or written: the managed fence that decides (see above). Its refusal comes before
    // `entered`, so it is reported like the lease's own, with nothing done.
    if (fence) fence.underLease({ appUniqueName });
    entered = true;
    // The run's steps (engine/features/pages/page-upload.js runUpload), here: under a turn, what the run is is read again under the leases.
    const now = turnId ? await classifyRun({ flags, base: runPorts.files, turnId }) : null;
    return deployUpload(prepared, runPorts, now);
  };
  try {
    outcome = appId ? await withStandalonePagesLease({ genpage, appId, appDir: flags['app-dir'] || deps.appDir, warn }, run) : await run();
  } catch (e) {
    // Before the deploy is entered nothing has been read for it or written: the lease was refused (`build-locked`, `pages-locked`), the app it is keyed by
    // could not be named (GENPAGE_APP_LEASE_UNRESOLVED, which a failed read of that name is too), or the managed fence under the leases refused
    // (`publication-withheld`, `managed-binding-store-unreadable`). Any such failure is a refusal with one JSON result, never a throw with
    // nothing on stdout. A failure inside the deploy keeps its own handling: it may have written, so it is never relabelled "nothing".
    if (!entered && appId) {
      const code = e && typeof e.code === 'string' && e.code ? e.code : 'GENPAGE_APP_LEASE_UNRESOLVED';
      outcome = { ok: false, payload: { ok: false, appId, code, outcome: 'nothing', error: String((e && e.message) || e) } };
    } else {
      await reportUpload(report, flags, startedAt, { error: e });
      throw e;
    }
  } finally {
    try { leftOnDisk = leftOnDiskWarning(await genpage.dispose()); } catch { /* the backend's own folder; nothing to say when it cannot even answer */ }
    // A deploy that threw has no result to carry it: that failure reaches the caller as it is, so the warning goes to stderr beside it.
    if (leftOnDisk && !outcome) process.stderr.write(`WARNING: ${leftOnDisk}\n`);
  }
  if (recoveryWarnings.length || leftOnDisk) outcome.payload = { ...outcome.payload, warnings: [...recoveryWarnings, ...(outcome.payload.warnings || []), ...(leftOnDisk ? [leftOnDisk] : [])] };
  await reportUpload(report, flags, startedAt, outcome);
  return emit(outcome.ok, outcome.payload);
}

async function reportUpload(report, flags, startedAt, result) {
  try {
    const { outcome, errorClass, eventInfo } = uploadCompletion(result);
    await report({ skillName: 'genpage', outcome, errorClass, eventInfo, envUrl: flags.env, durationMs: Date.now() - startedAt });
  } catch { /* telemetry never changes the upload's result */ }
}

if (require.main === module) {
  main().catch((e) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`${e && e.message ? e.message : e}\n`);
    process.exit(1);
  });
}
// The entry's own exports, as it always had them: functions of this module (their bodies are now the engine's and the host's).
function notPlainFile(abs) { return uploadHost.notPlainFile(abs); }
function uploadCompletion(...args) { return pageUpload.uploadCompletion(...args); }

module.exports = { main, resolveText, notPlainFile, uploadCompletion };
