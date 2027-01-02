#!/usr/bin/env node
'use strict';
// apps: the model-driven apps of an environment, and a new app that opens on generative pages - through the vendored SDK.
// It does what `pac model list` and `pac model create` do, without the Power Platform CLI.
//
//   list    every app, drafts included: { id, name, uniqueName, description, published, unpublishedChanges }.
//           The SDK's own `fetchArtifactList('app')` reads the same collection but keeps only each app's id and name, and the
//           skill also needs the unique name and whether the app is published, so this reads the collection itself:
//             GET /appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename,description,componentstate
//           (the current layer of every app, one that was never published included), and then the published layer, for the apps users can open:
//             GET /appmodules?$select=appmoduleid
//           A row of the first looks like
//             { "appmoduleid": "11111111-...", "name": "Contoso Sales", "uniquename": "contoso_sales", "description": null, "componentstate": 0 }
//           `componentstate` is 0 (Published) or 1 (Unpublished) -
//           https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appmodule.
//
//           Two facts are reported apart, because neither is the other's reverse:
//             published           the app has a row in the published layer: users can open it
//             unpublishedChanges  it has a saved row that is not published (componentstate 1); null when its rows name no state
//           Measured on a real environment:
//             a draft app                                     one saved row (1), no published row               published false, unpublishedChanges true
//             a published app with a saved edit               one saved row (1), its published row still there   published true,  unpublishedChanges true
//             a published app                                 one row (0), and a published row                  published true,  unpublishedChanges false
//             a managed app a solution import brought in      one row (0), a published row with no `publishedon`  published true,  unpublishedChanges false
//           `pac model list` printed "(Saved - Not Published)" after the name of an app whose published row has no `publishedon`, a time that only a
//           publish (PublishXml) sets. That is neither fact: a managed app an import brought in, which is live, carried the mark, and a published app with
//           a saved edit did not. For the apps a skill makes the mark meant "never published", which is `published === false`; `unpublishedChanges` is
//           something `pac` never said. The mark is never part of `name`.
//           The two layers are read one after the other, the saved one first. An app published between the reads is then listed as published with
//           changes, a pair real apps have (a published app with a saved edit), and never as neither; the cost is that an app DELETED between them is
//           in the first answer, as published, and not in the second, which reads as neither - a pair no app has - so it is left out of the list.
//           Retire the first read for `fetchArtifactList('app')` once the SDK's list carries the columns it needs.
//
//   create  an app that opens on the given generative pages: one area, "Main", one group, "Pages" (what `pac model create` named
//           them), and one sub-area per page, titled with the page's stored name. It takes at least one page because Dataverse
//           refuses a navigation whose group is empty (HTTP 400, "SiteMap needs to have a non-empty Area with a non-empty Group"),
//           and `pac model create` got round that with an empty group, which the SDK does not write. So the order is: create the
//           first page (it needs no app), then create the app with it.
//
//           Nothing is written until every check has passed, and each check that fails says why: no --page-id, a page id that is not
//           a page in the environment, a solution that does not exist (or is managed, and takes no new components), a page table whose
//           solution component type the environment cannot say (it is read only for a solution that is not a system one), a unique name
//           that is taken (by an app, or by a site map an app was deleted without), a name or unique name the platform would refuse.
//           A refusal prints { ok: false, code, error, written: false } and exits 1.
//
//           Writes, in order: the app row and its sitemap (the SDK's create and push - which also pin the sitemap as an app
//           component, give the app the System Administrator role so it can be opened, and write one app setting: see below), then the app
//           (component 80), its sitemap (62) and each of its pages join the solution - adding the app module alone leaves its sitemap only in
//           the default solution, and neither the app's add nor the sitemap's brings the pages its navigation opens (engine/features/pages/solution.js says
//           how a page is added, and why) - and, only with --publish, the publish. A system solution (Default, Active, Basic) holds every
//           component already, so nothing is added to it: the output says `systemSolution: true`, and `inSolution` is empty, which is not a failure.
//
//           The app setting. The SDK's create makes every new app with the new header and navigation ON (`headerAndNavigationRefresh` is
//           true unless the definition says false; a public preview) and writes that as the app setting HeaderAndNavigationRefresh = 2:
//           `POST appsettings`, bound to the app and to the environment's setting definition of that name, in the push, after the role
//           and before the SDK's own publish step and everything below. It is written at create only (an edit or a publish never writes it),
//           and only when the environment has that setting definition: without it the SDK adds a warning ("App setting
//           'HeaderAndNavigationRefresh' was not applied ...", in `warnings`) and the app is made all the same. The row is saved, not
//           published: `RetrieveUnpublishedMultiple` (and the SDK's `getAppSettings`) read it, and a plain read of `appsettings` finds none until
//           the app is published - so a draft app made here has no setting row for a plain read (measured), and an app made with --publish gets
//           it with the app. `pac model create` wrote no such setting, and this script never adds the setting to the solution (only the app
//           and its sitemap).
//
//           The app is created UNPUBLISHED (`published: false`; the SDK publishes inside the create otherwise) so that --publish
//           means what it meant to `pac model create`: without it the app stays in draft. The build never does this, because its
//           own probes cannot see a draft. After a create that worked nothing here looks the app up by name or id - the ids are minted
//           before the first write (the app's by the SDK, the sitemap's below) - so a draft costs nothing; a create that failed reads
//           the platform back to say what it left, recognising its rows by those ids (see the output below).
//
//           Unique name. `pac model create` derived `<display name lower-cased, spaces as underscores>_<8 hex digits>` (an app named
//           "Account Metrics" got `account_metrics_1a2b3c4d`) - no publisher prefix; the hex digits make two apps of one name differ.
//           --unique-name replaces it. A unique name holds at most 40 characters (live-verified; its column says 100, as the name's does, and the
//           description's 2000: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appmodule) and "can only have English
//           characters and numbers" (an underscore is what the platform's own names use):
//           https://learn.microsoft.com/power-apps/developer/model-driven-apps/create-manage-model-driven-apps-using-code
//           That page also says that on creating an app "the name is automatically prefixed with your solution publisher prefix (for
//           example 'new_')". The names `pac model create` made were measured (three apps, in a live environment) and none carries a
//           prefix, so the derivation above follows what was measured, not that sentence. Do not "correct" it to add one: compare the
//           `uniqueName` this prints with the platform's row for a create made through this script before changing it.
//
//           Icon. The app's icon is a required column. The system's default icon web resource is used, as the Power Apps documentation
//           does (https://learn.microsoft.com/power-apps/developer/model-driven-apps/create-manage-model-driven-apps-using-code): a
//           component of the platform itself, so the app depends on nothing in the environment. Left to the SDK, an app is given
//           whatever image web resource it finds first, which makes the app depend on another solution's.
//
//           Language. Navigation titles carry a language code. Written in a language the environment has not provisioned, a title does
//           not show, so the titles use the environment's base language (read from the organization), never an assumed 1033.
//
//           Views. `pac model genpage upload --app-id` pinned the default public view of every table a page reads into the app, so that the
//           maker's "/" picker lists the table; a page made with no app and put in one afterwards by this create had nothing to pin them. So the create
//           does: it reads each page's tables (the page backend's `describe`: the `dataSources` of its config.json) and the default public view of each
//           (the page backend's `defaultViews` - the same definition the placement of a page in an app that exists pins), and the views join the app's
//           components in the create itself: the SDK's `components.views` of the app it creates, written by its AddAppComponents with the sitemap, so a
//           view the platform refuses undoes the create like any other write. A table with no default public view is left out and named in `warnings`; a page
//           the SDK holds as raw files has no configuration to read its tables from, which `warnings` says too. These reads come last of the checks, and a
//           page that cannot be read refuses the create before anything is written. The output says what was pinned (`pinnedViews`, and `dataSources`, the
//           tables the pages read).
//
// Like every script here it emits no telemetry of its own (the plugin's hooks do), and it never prints a token.
//
// Usage:
//   node scripts/apps.js list --env <envUrl> [--search <text>]
//   node scripts/apps.js create --env <envUrl> --name <display name> --solution <solution unique name>
//        --page-id <guid> [--page-id <guid> ...] [--unique-name <name>] [--description <text>] [--publish]
//   --env          the environment's https origin, e.g. https://contoso.crm.dynamics.com
//   --search       list: keeps the apps whose name or unique name holds the text (any letter case)
//   --name         create: the app's display name (at most 100 characters)
//   --solution     create: the UNIQUE name of an existing unmanaged solution; the app, its sitemap and its pages join it
//   --page-id      create: a generative page's id; repeat it, or comma-separate, for more pages (their order is the navigation's)
//   --unique-name  create: the app's unique name, instead of the derived one
//   --description  create: the app's description (at most 2000 characters)
//   --publish      create: publish the app (a bare flag); without it the app is left unpublished
//
// Output (stdout, one pure-ASCII JSON line; every character beyond ASCII is a \uXXXX escape any JSON parser reads back):
//   list    { "ok": true, "count": 1, "apps": [ { "id": "11111111-...", "name": "Contoso Sales", "uniqueName": "contoso_sales",
//             "description": "", "published": true, "unpublishedChanges": false } ] }   `unpublishedChanges` is null when the platform did not say
//   create  { "ok": true, "appId": "22222222-...", "uniqueName": "account_metrics_1a2b3c4d", "name": "Account Metrics", "published": false,
//             "unpublishedChanges": true, "solution": "ContosoCore", "addedToSolution": true, "inSolution": ["app", "sitemap", "pages"],
//             "sitemapId": "33333333-...", "languageCode": 1033,
//             "navigation": { "area": "Main", "group": "Pages", "pages": [ { "pageId": "44444444-...", "title": "Overview" } ] },
//             "dataSources": ["account"], "pinnedViews": ["55555555-..."] }
//             `published` and `unpublishedChanges` are the two facts of `list`: with --publish true and false, without it false and true.
//             In a system solution `inSolution` is empty and "systemSolution": true says why (it holds every component already).
//             `dataSources` are the tables the pages read, each once, and `pinnedViews` the ids of the default public views that joined the app's components with them
//             (empty when the pages read no table, or a table has no default public view - a warning then says so).
//             "warnings": [ ... ] - the notes on the views, the SDK's notes on the push, and a page workspace the page backend could not remove (page source may still be in
//             the temp directory; on stderr alone when the create is refused) - are added when there are some
//   a refusal, or a failure to read:  { "ok": false, "code": "PAGE_NOT_FOUND", "error": "<message>", "written": false }
//   a failure after the push began, when something may exist: `code` and `error` are the SDK's own, and the rest is READ BACK from the
//             platform, not inferred from how far the run got - the SDK rolls a partial create back when it can, and a rollback can be refused
//             or lost. A row is this create's when it has this create's ID: the app's (the SDK mints it before the first write and sends it as
//             the row's key) or the site map's (this script chooses it). The unique name alone does not make a row this create's: a row that
//             holds it under another id belongs to another create.
//               { "ok": false, "code": ..., "error": ..., "written": true, "stage": "create" | "solution" | "publish", "uniqueName": ...,
//                 "appId": "...", "sitemapId": "...", "left": { "app": true, "sitemap": true }, "published": false, "unpublishedChanges": true,
//                 "addedToSolution": false, "inSolution": ["app"] }
//             `written` is true when something of this create exists (its app or its site map), false when the read-back found neither, and null
//             when no row is known to exist and one could not be read. `left` says of each row whether it exists: true, false, or null when it
//             could not be read and nothing else says. `appId` is only this create's app, and only when it exists (with its two facts, `published` and
//             `unpublishedChanges`, when both layers were read); `sitemapId` is always the id the script chose before its first write.
//             A row that holds the unique name under another id is neither written nor left: it is named apart, as
//             "nameTakenBy": { "appId": ..., "sitemapId": ... } (each only when found), and a retry with that name is refused while it exists.
//             The reads are the app in the saved layer, the app in the published layer, then the site map by that name, in that order, and the first
//             that fails ends them: "readBackError" says why, and "lookFor": { uniqueName, appId (the id the create used), sitemapId } what to look
//             for. A read-back that cannot be made keeps what the run knows. A push the SDK reported as saved (stage "solution" or "publish")
//             wrote both rows, and a row that a read found before a later read failed is there, so "written" is true then, with "left" saying what
//             is known and null for the rest; "written" is null only when nothing is known to exist, and then "left" is absent (nothing was read)
//             or has a false and a null. `inSolution` is each of "app", "sitemap" and "pages" as it joined, in that order ("pages" once every page
//             has: a failure among the pages has ["app", "sitemap"], and adding them again is safe - a component the solution holds already is
//             accepted); `addedToSolution` is true only when all three did, `systemSolution` is as for a success, and the SDK's `warnings`, if it gave any, are
//             also written to stderr.
//   a failure before the push (in the workspace only this run sees): the same as a refusal, "written": false
//
// Exit codes: 0 done; 1 usage error (stderr names the flag and the usage, stdout stays empty), a refusal or a failure.

// The crypto defaults, the throwaway SDK workspace and the transport are destructured here, when the entry is required, as the script
// always did: an export replaced afterwards is not the one a run uses, and each is called bare (scripts/tests/fixtures/write-scripts-captures.json).
const { randomBytes, randomUUID } = require('node:crypto');
const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./host/dataverse-auth.js');
const { makeWritesBlocking, composedText } = require('./host/output-redaction.js');
const { withThrowawaySdk } = require('./host/throwaway-sdk.js');
const { nodeTransport } = require('./host/node-transport.js');
const { lazyFunctions } = require('../engine/support/lazy-functions.js');
// The engine and the page backend load at the point of use: `--help` and a usage error load neither. The page backend is required here,
// by the entry, so that a module a test stubs at the entry is the one the run uses. Its factory is read off the module once in the
// process, at the moment the script took it with the title decoder (one lazy group, read when the first page title was decoded): before
// a derived name's random suffix is drawn - the create's port takes it there, a named page or not (scripts/host/app-create-node.js).
let pageBackendFactory = null;
const takePageBackend = () => pageBackendFactory || (pageBackendFactory = require('./host/genpage-sdk.js').makeGenpageSdk);
const { createNodeEngine } = lazyFunctions(() => require('./host/engine-node-core.js'));
const { failure, uniqueNameOf } = lazyFunctions(() => require('../engine/features/app/app-create.js'));

const USAGE = [
  'Usage:',
  '  node scripts/apps.js list --env <envUrl> [--search <text>]',
  '  node scripts/apps.js create --env <envUrl> --name <display name> --solution <solution unique name>',
  '       --page-id <guid> [--page-id <guid> ...] [--unique-name <name>] [--description <text>] [--publish]',
].join('\n');

/**
 * The values of every `--page-id`, read from argv. `parseArgs` keeps only the LAST of a repeated flag, and this one repeats (one per
 * page), so its occurrences are collected here. A value may also list several ids, comma-separated, as the other scripts' page lists do.
 * @returns {{ ids: string[] } | { problem: string }}
 */
function pageIdArguments(argv) {
  const raw = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--page-id') {
      const next = argv[i + 1];
      // `--page-id --name x` is a flag with no value, which parseArgs would hide when another `--page-id` follows it.
      if (next === undefined || next.startsWith('--')) return { problem: '--page-id requires a value' };
      raw.push(next);
      i += 1;
    } else if (arg.startsWith('--page-id=')) {
      raw.push(arg.slice('--page-id='.length));
    }
  }
  if (raw.some((value) => !value.trim())) return { problem: '--page-id requires a value' };
  return { ids: raw.flatMap((value) => value.split(',')).map((id) => id.trim()).filter(Boolean) };
}

/**
 * The unique name `pac model create` derived: the display name lower-cased, every run of characters other than a-z and 0-9 an
 * underscore, then `_` and 8 hex digits - "Account Metrics" gave `account_metrics_1a2b3c4d`. A name with nothing in it that
 * survives (all punctuation, or another script) is `app_<hex>` (engine/features/app/app-create.js uniqueNameOf).
 * @param {string} name - the display name
 * @param {() => string} [randomHex] - 8 hex digits; a test seam
 */
function deriveUniqueName(name, randomHex = () => randomBytes(4).toString('hex')) {
  return uniqueNameOf(name, randomHex());
}

// --- list ------------------------------------------------------------------------------------------------------------------

/**
 * `list`: runs the engine operation app.list (engine/operations/app-list.js; the reads are engine/features/app/app-list.js) through
 * the engine's one pipeline - the command line's `local` profile, full diagnostics - with the throwaway SDK's request client as
 * its environment port. Answers as this script always has: { ok: true, search?, count, apps }.
 *
 * Why what it prints cannot change: under 'full' a thrown read error is the envelope's `cause`, the very error the reads threw, and
 * it is thrown again here, inside withThrowawaySdk, so the cleanup and main's `failure(err)` see it as before; this host gives the
 * engine no token source, so no redaction scope rewrites the apps. A search that is not text is not handed on: it never filtered.
 * @param {string} env - a Dataverse https origin
 * @param {{ search?: string }} args
 * @param {object} [httpClient] - the SDK's HttpClient; the az-token one for `env` when omitted (a test seam)
 */
async function listApps(env, args = {}, httpClient) {
  const listed = await withThrowawaySdk({ env, httpClient, clientDeps: nodeTransport(env), prefix: 'apps-' }, async (make) => {
    const dataverse = require('../engine/transport/dataverse-requests.js').requestClientOf(make()); // reads go out as the raw client sent them
    const engine = createNodeEngine({
      env: process.env,
      capabilities: ['environment'],
      environment: { get: (p) => dataverse.get(p), getAbsolute: (url) => dataverse.getAbsolute(url), apiUrl: (p) => dataverse.apiUrl(p) },
    });
    const answer = await engine.run({ op: 'app.list', input: typeof args.search === 'string' ? { search: args.search } : {} });
    if (answer.ok) return answer.result;
    if ('cause' in answer.error) throw answer.error.cause;
    throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
  });
  return { ok: true, ...listed };
}

// --- create ----------------------------------------------------------------------------------------------------------------

/**
 * Creates the app: runs the engine operation app.create (engine/operations/app-create.js; the checks, reads and writes are
 * engine/features/app/app-create.js) through the engine's one pipeline - the command line's `local` profile, full diagnostics - with
 * scripts/host/app-create-node.js as its environment port. Resolves with what the CLI prints - a refusal and a failed read or write
 * included. It rejects only when the run cannot begin at all (no throwaway folder, no SDK module), which main() prints in the same shape.
 *
 * Why what it prints cannot change: a refused check or a failed run is the operation's failure carrying the printed outcome as its
 * details, which 'full' keeps; a throw is the envelope's `cause`, the very error, thrown again here; this host gives the engine no
 * token source, so no redaction scope rewrites the outcome. Each property of `args` is read once, and one that is undefined is not
 * handed on (the engine takes plain data only).
 * @param {object} args - { env, name, solution, pageIds, uniqueName?, description?, publish }
 * @param {object} [httpClient] - the SDK's HttpClient; the az-token one for `args.env` when omitted (a test seam)
 * @param {object} [seams] - { randomHex(), newId(), makeGenpageSdk(env, deps) }: the unique name's hex digits, the sitemap's id and the page backend, for a test
 */
async function createApp(args, httpClient, seams = {}) {
  const input = {};
  for (const key of ['env', 'name', 'solution', 'pageIds', 'uniqueName', 'description', 'publish']) {
    const value = args[key];
    // The script read the description and the publish by their truthiness, so a null one was absent; the engine's input takes no null.
    if (value !== undefined && !(value === null && (key === 'description' || key === 'publish'))) input[key] = value;
  }
  const { appCreatePorts } = require('./host/app-create-node.js');
  const engine = createNodeEngine({
    env: process.env,
    capabilities: ['environment'],
    environment: appCreatePorts(httpClient, seams, { withThrowawaySdk, takePageBackend, nodeTransport, randomBytes, randomUUID, writeStderr: (text) => process.stderr.write(text), createRecord: require.main === module && !httpClient && input.uniqueName === undefined ? (ports) => require('./host/app-create-record.js').recordedPorts(ports, input) : null }),
  });
  const answer = await engine.run({ op: 'app.create', input });
  if (answer.ok) return answer.result;
  if ('cause' in answer.error) throw answer.error.cause;
  const { details } = answer.error;
  if (details && details.outcome) return details.outcome;
  return failure(Object.assign(new Error(answer.error.message), { code: answer.error.code }), { written: false });
}

// --- the command line ------------------------------------------------------------------------------------------------------

function usageError(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`\u2717 ${composedText(message)}\n${USAGE}\n`);
  process.exit(1);
}

// A boolean flag carries no value: `parseArgs` would take the next word for one (`--publish yes` publishes nothing and swallows `yes`).
function requireBare(flags, name) {
  if (flags[name] !== undefined && flags[name] !== true) usageError(`--${name} takes no value (got '${flags[name]}')`);
}

const COMMANDS = {
  list: { known: ['env', 'search'], needValue: ['env', 'search'] },
  create: {
    known: ['env', 'name', 'solution', 'page-id', 'unique-name', 'description', 'publish'],
    needValue: ['env', 'name', 'solution', 'page-id', 'unique-name', 'description'],
  },
};

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const command = positional[0];
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, command)) {
    usageError(command === undefined ? 'a command is required: list or create' : `unknown command '${command}': list or create`);
  }
  const flagError = validateFlags(argv, COMMANDS[command]);
  if (flagError) usageError(flagError);
  if (positional.length > 1) usageError(`unexpected argument '${positional[1]}'`);
  if (!flags.env) usageError('--env is required');
  let env;
  try {
    env = requireDataverseOrigin(flags.env);
  } catch (err) {
    usageError(err.message);
  }

  let args;
  if (command === 'create') {
    for (const name of ['name', 'solution']) if (!flags[name]) usageError(`--${name} is required`);
    requireBare(flags, 'publish');
    const pageIds = pageIdArguments(argv);
    if (pageIds.problem) usageError(pageIds.problem);
    args = {
      env,
      name: flags.name.trim(),
      solution: flags.solution.trim(),
      pageIds: pageIds.ids,
      ...(flags['unique-name'] !== undefined ? { uniqueName: flags['unique-name'].trim() } : {}),
      ...(flags.description !== undefined ? { description: flags.description } : {}),
      publish: flags.publish === true,
    };
  }

  // emitResult() ends the process, so the outcome is settled first and emitted outside the try: an exit inside it would be caught as a failure.
  let result;
  try {
    result = command === 'list' ? await listApps(env, { search: flags.search }) : await createApp(args);
  } catch (err) {
    result = failure(err, command === 'create' ? { written: false } : {});
  }
  // The SDK's notes on the push, for a run that finished and for one that failed after it: the failed run is the one that most needs them.
  // The run's last writes: these lines, then the result and the exit, with no turn of the event loop between them - made blocking (host/output-redaction.js).
  makeWritesBlocking(process.stdout, process.stderr);
  for (const warning of result.warnings || []) process.stderr.write(`\u26a0 ${warning}\n`);
  emitResult(result.ok, result, { ascii: true });
}

// `COMMANDS` is the flag contract the eval graders read (evals/model-apps/genpage/lib/evidence-utils.js, scriptSwitches): which flags take no value, from the script itself rather than from a copy that
// could drift, as genpage.js exports its `VERBS`.
module.exports = { listApps, createApp, deriveUniqueName, pageIdArguments, COMMANDS };

if (require.main === module) {
  main().catch((err) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  });
}
