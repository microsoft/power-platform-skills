#!/usr/bin/env node
'use strict';
// download-model-app: pull the SERVER-CURRENT app (including saved unpublished edits) into an
// editable app-spec + page codeFiles. The vendored appApi.get uses RetrieveUnpublishedMultiple for
// both header and sitemap, so membership must use that same current state, not the published layer.
// Reconstructs the app (sitemap -> appShell), ALL its generative
// pages (read through the SDK, incl. Maker-authored), its entities (minimal — the build reuses
// existing tables idempotently), the icon web resources, and its solution, via hydrate-spec.
//
// Usage: node download-model-app.js --env <orgUrl> --app <appId|uniqueName|displayName> --out <dir> [--allow-lossy-download] [--reset-page-keys] [--language-code <lcid>] [--include-capabilities] [--include-managed --managed-manifest <file>]
//
// `--include-capabilities` also reads, per downloaded table, the Date and Time behaviours of its columns and its search, change tracking
// and duplicate detection flags (one read each, and the date read only for a table with a Date and Time column), and writes the
// non-default ones into the spec (downloadedColumnFeatures, downloadedTableFlags). Off by default, so a download makes the reads it
// always made.
//
// `--include-managed --managed-manifest <file>` (both, or neither) restores the declared forms (forms[].reconcile "declared") a build
// settled: <file> is that build's managed binding store, `<app folder>/.maker-workspace/managed-bindings.<hash>.json`, read only and
// refused unless it is the store of this app and solution on this environment. Each committed form group is restored as the
// declaration it was built from only when a fresh read of its form still shows exactly what its last proof saw; any other is named
// on stderr and in the result's `managedForms.stale`, and left out of forms[] as every form is without the flags. The declared
// dashboards (dashboards[].reconcile "declared") the store holds are restored the same way, each in place of the plain dashboards[]
// entry the download reconstructs for its id, only when a fresh read of it still certifies its last proof; any other is named in
// `managedDashboards.stale` and kept as that plain entry. The declared business rules (businessRules[].reconcile "declared"), which
// a plain download leaves out, are restored the same way into businessRules[] (`managedRules`), and the declared business process
// flows (businessProcessFlows[].reconcile "declared"), which it leaves out too, into businessProcessFlows[] (`managedBpfs`). The download writes
// no binding store, so the downloaded folder holds no bindings: a rebuild from it finds each form by name and needs adopt:form:<key>
// (each dashboard: adopt:dashboard:<key>; each business rule: adopt:rule:<table>/<name>; each flow: adopt:bpf:<table>/<name>).
// A declared form's handler library the spec does not declare is downloaded with the form, as an `external` web resource, when it is
// this publisher's own unmanaged script (lib/declared-form-io.js libraryEntry; `managedForms.libraries`).
// A persona a declared flow's securityRoles name that the downloaded spec lacks is read from its role and written into personas[] only
// when a rebuild provably leaves that role exactly as it is (lib/persona-restore.js; `managedBpfs.personas`).
// A declared view (views[].reconcile "declared") a stable build (createIdentity "stable-v1") created, settled and still proves is
// written into views[] as a declaration inverted from the row, pinned to its id, only when it compiles back to the row exactly and
// the build's planner answers noChange for it (lib/declared-view-io.js; `managedViews`), and is then no longer named as left out;
// any other is named in `managedViews.omitted` and stays in the not-round-tripped report.
// A declared chart a stable build created is restored the same way into charts[], without an id (a chart declaration has none: the
// store's key selects the row), only when verify's content checks pass on its published row and the planner answers noChange
// (lib/declared-chart-io.js; `managedCharts`); any other is named in `managedCharts.omitted`.
// A declared form or flow that is proved but left out only for what the download cannot bring (the script library a form handler
// calls, the persona a flow's securityRoles name) is written ready to paste, with what it still needs, to
// a NEW file `<out>/.maker-workspace/managed-fragments-<UTC time>-<random>.json` (`managedFragments.file` in the result;
// lib/managed-fragments.js). It is created exclusively, so it never replaces, moves or removes a file, and with nothing to write
// nothing is written. So that a failure to write it leaves the folder as it was, the download (every CLI download) writes the
// page tree to a staging folder inside <out> and publishes it only after the restore, the validation and the fragments file have succeeded.
// Off by default, so a download without them makes the reads it always made.
//
// A page's key is its identity in a rebuild, so a download keeps the key each page already has: the one the app's page manifest binds to it, then the one an
// earlier download of the SAME app gave it (the app-spec.json already in --out, when its app.uniqueName is this app's). If that earlier spec gives a page keys that
// cannot be told apart — one key to two pages, or two keys to one page — and the manifest does not bind the page, the download stops without writing anything:
// `{ ok: false, code: 'page-keys-ambiguous', error, pages }`. Correct the file and download again, or pass --reset-page-keys to give exactly those pages fresh
// keys (minted in page-id order; every other page keeps its key). The switch is a decision about every environment that holds a copy of the earlier spec: it
// binds each key to the page it built there, so a fresh key can make that copy update another page.
//
// The app's navigation titles are written in the language a rebuild resolves, and a download writes them only in a language it KNOWS: --language-code <lcid> (read as the build and verify
// read it), else the `languageCode` the app-spec.json already in --out pins, else the environment's base language. When none of the three gives one — the base language could not be read —
// the download stops without writing anything, `{ ok: false, code: 'navigation-language-unknown', error }`: titles read in a guessed language could overwrite the right ones on the next
// rebuild. Run it again, or pass --language-code. The flag only decides the language the titles are read in: it is not written into the spec (a pin there is the author's), and a flag that
// names another language than the spec on disk pins is refused (`navigation-language-conflict`).
//
// A page's connector and Custom API bindings are written into the spec (`pages[].connectorBindings`, `pages[].actionBindings`) when the spec can state a list WHOLE — every key one of the properties the
// references document, every value of a shape known to be safe (lib/page-bindings.js, which holds the threat model and every sink) — so a rebuild keeps them in this environment and writes them into another
// one. A list holding anything else (a connection id, a credential, a property this plugin does not know) is left out whole, named by its place and the vetted property, never a value or an unrecognized key,
// and stays on the page. What a rebuild cannot make in another environment — the connection references and the connections behind them, the Custom APIs, the service resources a connector binding points at
// — is said on stderr and in the JSON result as `pageBindings` (pageBindingsReport): { pages, neededInTarget, notCarried?, note }. It is left out of the result when no page holds a binding and none had to be left out; a list the spec cannot state is never a refusal (see parseDownloadedPages).

const fs = require('node:fs');
const path = require('node:path');
const { assertSafeOutputDir, assertPlainFileTarget, writeFileSafe } = require('./lib/safe-fs.js');
const {
  writePageTree, assertPageTreeReplaceable, makePageStage, removePageStage, stagedReadbackRefused, generatedFolders,
} = require('./host/node/page-tree-swap.js');
const { parseArgs, validateFlags, emitResult, preflightAuth, requireDataverseOrigin, webApiUrl, readLanguageCodeFlag } = require('./lib/dataverse-auth.js');
const { createAzHttpClient } = require('./lib/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { nodeReadServices, loadPageParser } = require('./host/download-read.js');
const { appComponentEntities } = require('./lib/app-components.js');
const { compareText } = require('../engine/contract/compare-text.js');
const { makeTempWorkspace, sdkWorkspace } = require('./lib/temp-workspace.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { validatedDownloadConcurrency, labelFromDataverse, columnDisplayName } = require('../engine/read/download-basics.js');
const { readRelationships, relationshipsSkippedWarning } = require('../engine/read/relationships.js');
const { readDashboards } = require('../engine/read/dashboards.js');
const { collectSitemap, readAppShellSettings, readDescriptionInventory, fieldSecurityProfileOmissions, fieldSecurityProfilesNote, isRoleRestrictedFormXml } = require('../engine/read/app-inventory.js');
const { parsePageTree, pageBindingsReport, pageBindingsNote, memoryPageSink } = require('../engine/read/page-tree.js');
const { pageKeysRead, priorSpecReaders, assignPageKeys, preserveAuthoredLanguageCodeFrom } = require('../engine/read/prior-spec.js');
const { missingDownloads } = require('../engine/read/app-pages.js');
const { collectGlobalChoices, finalizeGlobalChoices, untypedColumnNames, untypedColumnWarnings } = require('../engine/read/table-columns.js');
const { entityFromMetadata, readEntityWithDescriptions } = require('../engine/read/tables.js');
const { notRoundTrippedSummary, roundTrippedAware, notRoundTrippedReport, notRoundTrippedWarning } = require('../engine/read/omissions-report.js');
const { iconWebResources, droppedSubareaCount, recoverAppSolution } = require('../engine/read/app-assets.js');
const { readModelApp } = require('../engine/read/model-app.js');
const { readNavigationLanguage: readNavigationLanguageFrom } = require('../engine/read/navigation-language.js');
const { resolveAppId } = require('../engine/read/app-identity.js');
const { engineRoutePrior, signInCheck, downloadThroughEngine } = require('./host/app-read-download.js');

// The language the download's SDK reads the app in (engine/read/navigation-language.js), its base-language read made through the download's own HTTP client, so one set of
// credentials, retries and test seams serves the download. The client takes a FULL URL under the environment and refuses anything else (it attaches the access token), so the query is
// put under the Web API root the way `dataverseRequest` puts it.
function readNavigationLanguage(env, httpClient, options) {
  return readNavigationLanguageFrom((query) => httpClient.get(webApiUrl(requireDataverseOrigin(env), query)), options);
}

// The SDK a download reads through, on a THROWAWAY workspace that is removed afterwards — never the
// output folder's `.maker-workspace`, which is the workspace a later build in that folder uses. A
// download must describe what is DEPLOYED, and reading through that workspace could not promise it: a
// copy an interrupted build left holding unpushed edits made the SDK throw LOCAL_EDITS_WOULD_BE_LOST
// once the server had moved (the download failed), and was returned as if it were the app when the
// server had not (the download silently described edits that were never deployed). Nothing a download
// fetches is of use to the next build either: its plain fetch replaces a clean copy with the server's.
//
// Construction happens INSIDE the guard: the constructor builds the filesystem adapter and can throw,
// and the caller's `finally` is not reachable until this function returns (as in build-model-app.js).
// `deps` is a test seam: the bundle's factories, the HTTP client, and the temp-directory calls.
// `deps.languageCode` is the `--language-code` the operator gave and `deps.authoredLanguageCode` the language the spec on disk pins, if either is there (readNavigationLanguage). The result
// says where the language came from (`languageCode`, `languageSource`) or that there is none (`languageUnresolved`, the reason): the SDK is made either way, in the SDK's own default when there
// is none, and it is the caller's to refuse — whatever it reads with that default is a guess.
async function makeDownloadSdk(env, deps = {}) {
  const workspaceDir = makeTempWorkspace('model-app-download-', { mkdtempSync: deps.mkdtempSync });
  const { holdSdk, cleanup } = sdkWorkspace(workspaceDir, { rmSync: deps.rmSync });
  try {
    const { createMakerSdk, createNodeWorkspaceStorage } = (deps.createMakerSdk && deps.createNodeWorkspaceStorage)
      ? deps
      : require('./lib/maker-sdk.js');
    const transport = deps.transport || nodeTransport(env);
    // --include-capabilities reads the app's theme (Preview) through the explicit theme read route (lib/download-theme-reads.js): every request of the download is sent through its run, and
    // `themeReads` is the port the capture reads with. A client made elsewhere (`deps.httpClient`) cannot be put under its fence, so the capture is refused there (no port).
    const theme = deps.themeReads && !deps.httpClient ? require('./lib/download-theme-reads.js').openDownloadThemeReads(transport, (more) => (deps.createHttpClient || createAzHttpClient)(env, { ...transport, ...more })) : null;
    const httpClient = theme ? theme.client : deps.httpClient || (deps.createHttpClient || createAzHttpClient)(env, transport);
    const language = await readNavigationLanguage(env, httpClient, { flag: deps.languageCode, authored: deps.authoredLanguageCode });
    const made = holdSdk(createMakerSdk({
      workspaceStorage: createNodeWorkspaceStorage(workspaceDir),
      instanceUrl: env,
      ...(theme ? { httpClient: theme.base, callEntryOf: theme.callEntryOf } : { httpClient }),
      // The App, Form and Dashboard adapters bake the language in at construction, as the build gives its own SDK (build-model-app.js).
      ...(language.languageCode ? { languageCode: language.languageCode } : {}),
    }));
    const { sdk, themeReads } = theme ? theme.adopt(made) : { sdk: made };
    await sdk.initWorkspace();
    return { sdk, themeReads, workspaceDir, cleanup,
      ...(language.languageCode ? { languageCode: language.languageCode, languageSource: language.source } : { languageUnresolved: language.unresolved }),
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

// The page keys an earlier download of this app left in the output folder: { keys, conflicts, problem, unidentified }, read from the app-spec.json this
// download is about to replace (the working folder of an edit session holds it). A key is a page's identity in a rebuild — a copy of that spec deployed to
// another environment binds each key to the page it created there — so a page whose id is read again keeps the key it had, whatever it is called now or
// however the names sort, instead of being given one afresh (assignPageKeys).
//
// What is read of the file is each page's `pageId` and `key`, and `app.uniqueName` to tell this app's spec from any other:
//   { "app": { "uniqueName": "contoso_app" }, "pages": [ { "key": "work-order", "pageId": "10000000-0000-4000-8000-000000000001", ... }, ... ] }
// A page id does not say which app a key belongs to — a page can be in several apps, each with its own page manifest and so its own keys — so the file is
// this app's only when it SAYS so: `app.uniqueName` is a text and is this app's unique name. The name is read as the build reads an app's identity
// (appUniqueName, engine/contract/app-unique-name.js) and compared without case, as Dataverse compares unique names (lib/deployed-baseline.js readBaseline does the same).
// A gap is never a wildcard. A spec that names another app is skipped. One that names none is skipped too — an authored spec derives its identity from its
// publisher prefix and name and writes none, and a hand edit can leave a null, a blank or a number — and is reported (`unidentified`) when it held keys that
// could have been used. (The identity appUniqueName derives for such a spec is a guess at what the build would create, not something the file says.)
//
// `keys` (Map<lower-cased page id, key>) holds the entries that are clear. An entry with no id or no key, or a key outside the key grammar, is skipped.
// A key given to two pages, or a page given two keys, is ambiguous — the file was edited by hand — and is kept for none of them; each such group is in
// `conflicts` as { keys, pageIds }: one page and the keys it is given, or one key and the pages it is given to. With `livePageIds`, only the rows of those
// pages are read at all: a row of a page the app no longer has says nothing about a page it has, so it neither voids a clear key nor makes a conflict.
//
// Best-effort, like the other things read back from this file (preserveAuthoredLanguageCode): a missing file keeps nothing and says nothing; one that
// cannot be read keeps nothing and says so (`problem`), because the keys are then minted afresh and may differ from the ones a deployed copy was built
// with. `problem` never quotes the file: a parse error carries a piece of the text, and a link planted at this name could point at any file.
function readPreviousPageKeys(specPath, appUnique, { livePageIds } = {}) {
  return pageKeysRead(() => {
    assertPlainFileTarget(specPath); // a missing file passes; a link, a folder or a hard link is refused, unread
    return fs.readFileSync(specPath, 'utf8');
  }, appUnique, livePageIds);
}

// The prior-data readers readModelApp is handed (`prior`), over the earlier app-spec.json at `specPath`: each does, when readModelApp calls it, exactly the
// read the download always made at that point. `pageKeys(appUnique, { livePageIds })` is readPreviousPageKeys (the keys-only read, which refuses a link, a
// folder or a hard link unread); `exists()` and `text()` are the late read of the authored options (preserveAuthoredLanguageCode), which follows a link.
function specFileReaders(specPath) {
  return {
    path: specPath,
    pageKeys: (appUnique, options) => readPreviousPageKeys(specPath, appUnique, options),
    exists: () => fs.existsSync(specPath),
    text: () => fs.readFileSync(specPath, 'utf8'),
  };
}

// Injectable download helper: all live-Dataverse work happens here so tests can inject mock deps.
// `sdk`        — the MakerSDK (fetchArtifact, queryRecords, fetchEntityMetadata)
// `genpage`    — the page backend (lib/genpage-sdk.js: enumerateEnv, read)
// `outDir`     — output directory root
// `appId`      — the app's GUID (used for download + solution lookup)
// `appUnique`  — the app's unique name (for fetchSitemap + manifest lookup); may be undefined for
//                apps not found by unique name, in which case the sitemap read fails gracefully.
// `resetPageKeys` — the maker's decision to give the pages whose earlier keys cannot be told apart fresh keys instead of stopping (see the header of this file)
// Returns { ok:true, spec, pages, entities, webResources, droppedSubareas, droppedSubareaDetails,
// dashboardReconstructionError } or { ok:false, error } — and, when the earlier spec's page keys cannot be told apart, { ok:false, code:'page-keys-ambiguous',
// error, pages, conflicts }, answered before anything is written.
// Logical failures (no sitemap, enumeration down, missing download) return { ok:false } without
// throwing. Unexpected I/O errors propagate as thrown exceptions (caught by main().catch).
// `stagePages` (main, for every download it runs): the page tree is written to a staging folder inside <out> (makePageStage) and read
// back from there exactly as a download writes it — the same files, the same reverse-resolved page.tsx — and the folder is removed.
// The real pages/ folder is not touched: the result's `stagedPages` publishes it later (`check` makes writePageTree's checks without
// writing, `publish` writes the tree with writePageTree). main publishes it only after everything that can still stop the download
// has succeeded, so a refusal there leaves a maker's page edits as they were. Without the option (a library caller) the download
// writes pages/ itself, as it always did.
async function runDownload(options = {}) {
  if (!options.stagePages) return downloadApp(options);
  const stage = { dir: null, fs: null, refused: () => false, pages: null };
  let result;
  let left = null;
  try {
    result = await downloadApp({ ...options, stage });
  } finally {
    // Best-effort: the pages are in memory by now. A folder that stays is named, so the maker can delete it.
    left = stage.dir ? removePageStage(stage, (line) => process.stderr.write(line)) : null;
  }
  if (!result.ok || !stage.pages) return result;
  // The staging folder found replaced at any check, its removal included (after the last read): what was read from it cannot be told
  // from what the link supplied, so none of it is published nor reported as the app's pages. Nothing has been written to pages/ yet.
  if (left === 'UNSAFE_OUTPUT' || stage.refused()) throw stagedReadbackRefused(stage.dir);
  const pagesRoot = path.join(path.resolve(options.outDir), 'pages');
  const pages = stage.pages;
  return { ...result, stagedPages: { check: () => assertPageTreeReplaceable(pagesRoot), publish: () => writePageTree(pagesRoot, pages) } };
}

// The download's host: it checks the folder the maker named, hands readModelApp the readers of the earlier app-spec.json there
// (specFileReaders, which read it when readModelApp asks, at the points the download always read it) and the vendored compiler's
// loader (loadPageParser), writes the page tree to pages/ or to the staging folder and reads it back (the page sink below), and prints
// each warning readModelApp gives to stderr as it arises. Every remote read and all the assembly are readModelApp's; the result is the
// one it answers, without `warnings`.
async function downloadApp({ sdk, genpage, outDir, appId, appUnique, allowLossy = false, resetPageKeys = false, concurrency, languageCode, includeCapabilities = false, captureTheme = includeCapabilities, themeReads, stage = null, deferReport = false }) {
  concurrency = validatedDownloadConcurrency(concurrency);
  // The caller named this directory. A link at its final component would make every page and
  // the spec land outside it. Ancestors are the caller's choice and are not inspected.
  assertSafeOutputDir(outDir);
  const pagesRoot = path.join(outDir, 'pages');
  const services = nodeReadServices();
  let tree = null;
  function preparePages() {
    // Refuse a link already at pages/ before removing it or creating children through it.
    try {
      fs.lstatSync(pagesRoot);
      assertSafeOutputDir(pagesRoot);
    } catch (e) {
      if (e && e.code === 'UNSAFE_OUTPUT') throw e;
      if (!(e && e.code === 'ENOENT')) throw e;
    }
  }
  function receivePages(read, nameById) {
    // Staged (see runDownload): the tree is written, read back and reverse-resolved under the staging folder, which stands in for
    // <out> so each page's codeFile (relative to it) is the one a direct download gives.
    if (stage) Object.assign(stage, makePageStage(outDir));
    const treeRoot = stage ? path.join(stage.dir, 'pages') : pagesRoot;
    const writeRoot = stage ? stage.dir : outDir;
    // Every read and write under the staging folder goes through its guarded fs (generatedFolders): what is read back from it is what
    // is published and stated in the spec. Unstaged (a library caller), the download reads and writes pages/ itself.
    const pageTreeFs = stage ? stage.fs : fs;
    writePageTree(treeRoot, read.pages, { fs: pageTreeFs });

    const unreadableConfigs = [];
    const unkeptModels = [];
    const unkeptBindings = [];
    const pages = parseDownloadedPages(treeRoot, writeRoot, nameById, unreadableConfigs, unkeptModels, unkeptBindings, pageTreeFs, services.parseUrl);
    // A read error names the file it read; name the one the maker will find.
    if (stage) for (const u of unreadableConfigs) u.reason = String(u.reason).split(stage.dir).join(path.resolve(outDir));
    tree = { read, treeRoot, writeRoot, pageTreeFs };
    return { pages, unreadableConfigs, unkeptModels, unkeptBindings };
  }
  function pageSource(codeFile) {
    const { writeRoot, pageTreeFs } = tree;
    const abs = path.join(writeRoot, codeFile);
    assertPlainFileTarget(abs, { fs: pageTreeFs });     // FAIL on a planted link (no swallow, no write)
    return pageTreeFs.readFileSync(abs, 'utf8');        // FAIL on a read error (no swallow)
  }
  function replacePageSource(codeFile, text) {
    const { writeRoot, pageTreeFs } = tree;
    writeFileSafe(path.join(writeRoot, codeFile), text, { encoding: 'utf8', fs: pageTreeFs }); // FAIL on a write error (no swallow)
  }
  function settlePages() {
    const { read, treeRoot, pageTreeFs } = tree;
    // The staged tree as it now is on disk, read back whole, for runDownload to publish: the bytes the tree's writer will write again.
    if (stage) {
      stage.pages = read.pages.map(({ pageId, files }) => ({
        pageId,
        files: Object.fromEntries(Object.keys(files).map((name) => [name, pageTreeFs.readFileSync(path.join(treeRoot, pageId, name), 'utf8')])),
      }));
    }
  }
  const print = (text) => process.stderr.write(text);
  const { warnings, ...result } = await readModelApp(sdk,
    { genpage, outDir, appId, appUnique, allowLossy, resetPageKeys, concurrency, languageCode, includeCapabilities, captureTheme, deferReport },
    { prior: specFileReaders(path.join(outDir, 'app-spec.json')), parser: loadPageParser, warn: print, progress: print, services, themeReads, pageSink: { prepare: preparePages, receive: receivePages, source: pageSource, replaceSource: replacePageSource, settle: settlePages } });
  return result;
}

async function main(deps = {}) {
  const argv = deps.argv || process.argv.slice(2);
  // Test seam: every side effect of main() — the process streams and exit, the result printer, the
  // auth probe, and the helpers that reach Dataverse — can be replaced. Each call still names the
  // real function (`io.emitResult(...)`), so a reader, and the source-level contract tests, see which runs.
  const io = {
    stderr: deps.stderr || process.stderr,
    exit: deps.exit || process.exit,
    emitResult: deps.emitResult || emitResult,
    preflightAuth: deps.preflightAuth || preflightAuth,
  };
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node download-model-app.js --env <url> --app <appId|uniqueName|displayName> --out <dir> [--allow-lossy-download] [--reset-page-keys] [--language-code <lcid>] [--include-capabilities] [--include-managed --managed-manifest <managed binding store file>]';
  // `--allow-lossy-download`, `--reset-page-keys`, `--include-capabilities` and `--include-managed` are real boolean switches, so they stay out of needValue; everything else
  // feeds a URL, an app id, a path or an LCID and must not receive `true`.
  const flagError = validateFlags(argv, {
    known: ['env', 'app', 'out', 'output', 'allow-lossy-download', 'reset-page-keys', 'language-code', 'languageCode', 'include-capabilities', 'include-managed', 'managed-manifest'],
    needValue: ['env', 'app', 'out', 'output', 'language-code', 'languageCode', 'managed-manifest'],
  });
  if (flagError) { makeWritesBlocking(io.stderr); io.stderr.write(`✗ ${flagError}\n${USAGE}\n`); io.exit(1); return; }
  const env = flags.env;
  const appArg = flags.app || positional[0];
  const outArg = flags.out || flags.output;
  const allowLossyDownload = flags['allow-lossy-download'] === true;
  // Off unless it is given: it is a decision about every environment that holds a copy of the earlier spec (see the header), never a default.
  const resetPageKeys = flags['reset-page-keys'] === true;
  const includeCapabilities = flags['include-capabilities'] === true;
  // The explicit managed download (declared forms and dashboards, reconcile "declared"): both flags or neither. `--include-managed` alone would
  // have to guess which binding store to trust, and `--managed-manifest` alone would be a store read for nothing, so either alone is a
  // usage error, before anything is opened. Without them the download is exactly what it always was.
  const includeManaged = flags['include-managed'] === true;
  const managedManifestFile = typeof flags['managed-manifest'] === 'string' ? flags['managed-manifest'] : '';
  if (includeManaged !== !!managedManifestFile) {
    makeWritesBlocking(io.stderr);
    io.stderr.write(`✗ --include-managed and --managed-manifest <file> are given together: --include-managed names what to restore, --managed-manifest the binding store it is restored from\n${USAGE}\n`);
    io.exit(1);
    return;
  }
  if (!env || !appArg) {
    io.stderr.write(USAGE + '\n');
    io.exit(1);
    return;
  }
  // The language the navigation titles are read in, when the operator names one: read exactly as the build and verify read the flag. A value that is no LCID, or a pair that disagrees, is refused
  // here, before anything is opened — titles read in a language the operator did not mean would be written into the spec as if they were the app's.
  let languageFlag;
  try {
    languageFlag = readLanguageCodeFlag(flags);
  } catch (e) {
    makeWritesBlocking(io.stderr);
    io.stderr.write(`✗ ${e.message}\n${USAGE}\n`);
    io.exit(1);
    return;
  }
  const outDir = path.resolve(outArg || '.');
  // Before auth and before the SDK. A link at --out would make the spec and the pages land outside the directory that was named; a real directory is created if it is missing.
  try {
    assertSafeOutputDir(outDir, { create: true });
  } catch (e) {
    io.emitResult(false, { ok: false, error: (e && e.message) || String(e) });
    return;
  }
  // Every download, the managed one too, reads through the engine's `app.read` (host/app-read-download.js).
  const prior = await engineRoutePrior(deps, outDir, io, { managed: includeManaged });
  if (!prior) return; // an earlier spec that cannot be read refused the run, and said so
  const pinnedLanguage = prior.pinned;
  // The flag outranks the pin, as it does for the build, but the spec this download writes keeps the pin (preserveAuthoredLanguageCode) and the flag is not written into it: titles read in the
  // flag's language and a spec that pins another would be rebuilt in the pin's, which writes one language's text as the other's. So the two must agree.
  if (languageFlag && pinnedLanguage && languageFlag !== pinnedLanguage) {
    io.emitResult(false, {
      ok: false,
      code: 'navigation-language-conflict',
      error: `--language-code ${languageFlag} names another language than the one the app-spec.json in ${outDir} pins ("languageCode": ${pinnedLanguage}): the titles would be read in one language and a rebuild `
        + 'would write them in the other. Pass the same language, or change the pin. Nothing was written.',
    });
    return;
  }
  // AB#6686427 — prove the ambient Azure CLI identity can actually reach this org BEFORE any read.
  // Every read below is best-effort by design (a tenant without a setting definition, or a caller
  // without access to one artifact class, must still produce a usable spec), so an auth failure does
  // not surface as an error here — it degrades to an EMPTY spec: no forms, no views, no columns, and
  // guessed primary attributes, reported as a success. That is AB#6686423's symptom, and this is the
  // gate that stops it being mistaken for a round-trip gap.
  // The socket the run's Dataverse requests go out on (host/node-transport.js): this check's, and the download SDK's.
  const transport = deps.transport || nodeTransport(env);
  const { auth, source } = await signInCheck({ io, env, transport, engineRoute: !deps.transport });
  if (!auth.ok && !auth.inconclusive) { io.emitResult(false, { ok: false, ...(auth.code ? { code: auth.code } : {}), error: auth.error }); return; }
  // An INCONCLUSIVE probe must not block: it goes through a client with a weaker retry policy than
  // the one the download itself uses, so a transient 5xx here would otherwise fail a run that would
  // have succeeded. Surface it and continue.
  if (auth.inconclusive) io.stderr.write(`⚠ ${auth.error}\n`);
  return downloadThroughEngine({ env, appArg, outDir, prior, transport: deps.transport, source, io, options: { languageCode: languageFlag, allowLossy: allowLossyDownload, resetPageKeys, includeCapabilities, includeManaged }, ...(includeManaged ? { managedManifestFile, connections: deps.connections } : {}) });
}

// The page tree on disk, read with node's fs and path (parsePageTree): what the download reads back from the tree it wrote.
function parseDownloadedPages(pagesRoot, outDir, nameById, unreadable, unkeptModels, unkeptBindings, fsImpl = fs, parseUrl = nodeReadServices().parseUrl) {
  return parsePageTree(pagesRoot, outDir, nameById, unreadable, unkeptModels, unkeptBindings, fsImpl, parseUrl, path);
}

// preserveAuthoredLanguageCodeFrom over the file at `specPath` with node's fs, warning on stderr; a caller may hand in its own readers or warn.
function preserveAuthoredLanguageCode(spec, specPath, deps = {}) {
  return preserveAuthoredLanguageCodeFrom(spec, specPath, {
    existsSync: deps.existsSync || fs.existsSync,
    readFileSync: deps.readFileSync || fs.readFileSync,
    warn: deps.warn || ((message) => process.stderr.write(`WARNING: ${message}\n`)),
  });
}

if (require.main === module) {
  main().catch((err) => emitResult(false, err));
}

module.exports = { untypedColumnNames, untypedColumnWarnings, collectGlobalChoices, finalizeGlobalChoices, roundTrippedAware, isRoleRestrictedFormXml, notRoundTrippedSummary, notRoundTrippedReport, notRoundTrippedWarning, relationshipsSkippedWarning, labelFromDataverse, columnDisplayName, resolveAppId, collectSitemap, appComponentEntities, parseDownloadedPages, pageBindingsReport, pageBindingsNote, readPreviousPageKeys, specFileReaders, priorSpecReaders, assignPageKeys, missingDownloads, entityFromMetadata, readEntityWithDescriptions, readDescriptionInventory, fieldSecurityProfileOmissions, fieldSecurityProfilesNote, readAppShellSettings, iconWebResources, readDashboards, readRelationships, droppedSubareaCount, recoverAppSolution, runDownload, readModelApp, nodeReadServices, loadPageParser, memoryPageSink, writePageTree, generatedFolders, preserveAuthoredLanguageCode, makeDownloadSdk, compareText, main };
