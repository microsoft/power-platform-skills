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
const { assertSafeOutputDir, assertPlainFileTarget, assertFileReplaceable, writeFileSafe } = require('./lib/safe-fs.js');
const {
  writePageTree, assertPageTreeReplaceable, makePageStage, removePageStage, stagedReadbackRefused, generatedFolders,
} = require('./host/node/page-tree-swap.js');
const { parseArgs, validateFlags, emitResult, preflightAuth, dataverseOrigin, requireDataverseOrigin, webApiUrl, readLanguageCodeFlag } = require('./lib/dataverse-auth.js');
const { writeBaseline } = require('./lib/deployed-baseline.js');
const { createAzHttpClient } = require('./lib/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { makeGenpageSdk } = require('./lib/genpage-sdk.js');
const { restoreManagedForms } = require('./lib/declared-form-io.js');
const { restoreManagedDashboards } = require('./lib/declared-dashboard-io.js');
const { restoreManagedRules } = require('./lib/declared-rule-io.js');
const { restoreManagedBpfs } = require('./lib/declared-bpf-io.js');
const { restoreManagedViews } = require('./lib/declared-view-io.js');
const { restoreManagedCharts } = require('./lib/declared-chart-io.js');
const { restoreManagedConfiguration } = require('./lib/declared-configuration-io.js');
const { readConnections } = require('./list-connections.js');
const { storeRevision, assertStoreUnchanged } = require('./lib/managed-restore-report.js');
const { subtractRestored } = require('../engine/contract/managed-restore-report.js');
const { settleFragments } = require('./lib/managed-fragments.js');
const { normalizeLanguageCode } = require('../engine/contract/app-spec.js');
const { validateAppSpec } = require('./lib/app-spec.js');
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
const { readNavigationLanguage: readNavigationLanguageFrom, navigationLanguageRefusal } = require('../engine/read/navigation-language.js');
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

// `error` with `sequel` (what the refusal or failure means for the app folder) added to its message. Its code and reason are kept, so a
// caller that tells one failure from another by them still can; the original is its cause.
function withSequel(error, sequel) {
  if (!error || typeof error.message !== 'string') return error;
  const told = new Error(`${error.message.replace(/\.\s*$/, '')}. ${sequel}`, { cause: error });
  if (error.code !== undefined) told.code = error.code;
  if (error.reason !== undefined) told.reason = error.reason;
  return told;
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
    makeDownloadSdk: deps.makeDownloadSdk || makeDownloadSdk,
    makeGenpageSdk: deps.makeGenpageSdk || makeGenpageSdk,
    runDownload: deps.runDownload || runDownload,
    validateAppSpec: deps.validateAppSpec || validateAppSpec,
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
  // The spec this download may overwrite, and the language it pins (readAuthoredLanguageCode): the other source of the language the titles are read in.
  const specOnDisk = path.join(outDir, 'app-spec.json');
  // Every download, the managed one too, reads through the engine's `app.read`; only a test's `legacyRead` keeps this script's own read (host/app-read-download.js).
  const legacyRoute = deps.legacyRead === true;
  const prior = legacyRoute ? null : await engineRoutePrior(deps, outDir, io, { managed: includeManaged });
  if (!legacyRoute && !prior) return; // an earlier spec that cannot be read refused the run, and said so
  const pinnedLanguage = legacyRoute ? readAuthoredLanguageCode(specOnDisk) : prior.pinned;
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
  const { auth, source } = await signInCheck({ io, env, transport, engineRoute: !legacyRoute && !deps.transport });
  if (!auth.ok && !auth.inconclusive) { io.emitResult(false, { ok: false, ...(auth.code ? { code: auth.code } : {}), error: auth.error }); return; }
  // An INCONCLUSIVE probe must not block: it goes through a client with a weaker retry policy than
  // the one the download itself uses, so a transient 5xx here would otherwise fail a run that would
  // have succeeded. Surface it and continue.
  if (auth.inconclusive) io.stderr.write(`⚠ ${auth.error}\n`);
  if (!legacyRoute) return downloadThroughEngine({ env, appArg, outDir, prior, transport: deps.transport, source, io, options: { languageCode: languageFlag, allowLossy: allowLossyDownload, resetPageKeys, includeCapabilities, includeManaged }, ...(includeManaged ? { managedManifestFile, connections: deps.connections } : {}) });
  // Results are only RECORDED inside the guarded region and printed in `finally`, after the throwaway
  // workspace is removed: the real printer ends the process (emitResult calls process.exit), so a
  // cleanup placed after it never ran — every download used to leave its temp workspace behind.
  let session;
  let outcome = null;
  const finish = (ok, payload) => { outcome = [ok, payload]; };
  try {
    session = await io.makeDownloadSdk(env, { ...deps, transport, languageCode: languageFlag, authoredLanguageCode: pinnedLanguage, themeReads: includeCapabilities });
    // No language known — the flag, the spec on disk and the environment all gave none — means nothing has been read with a guess yet, and nothing is: the refusal is the result, before the app is
    // resolved, and the spec and baseline on disk are as they were (navigationLanguageRefusal says how to go on).
    if (typeof session.languageUnresolved === 'string') {
      finish(false, { ok: false, code: 'navigation-language-unknown', error: navigationLanguageRefusal(session.languageUnresolved, specOnDisk) });
      return;
    }
    const sdk = session.sdk;
    const resolved = await resolveAppId(sdk, appArg);
    if (resolved.error) { finish(false, { ok: false, error: resolved.error }); return; }
    const appId = resolved.appId;
    // Narrate a display-name match so the operator learns the app's stable identity: the unique name
    // is what every later build/teardown must be given, and it survives a rename of the display name.
    if (resolved.matchedBy === 'displayName') {
      io.stderr.write(`(resolved display name '${appArg}' to app unique name '${resolved.uniqueName}' — prefer the unique name, it is immutable)\n`);
    }

    // Resolve the app's unique name early — needed for fetchSitemap (MEMBERSHIP) + manifest lookup.
    const appRows = await sdk.queryRecords('appmodule', { select: ['uniquename'], filter: `appmoduleid eq ${appId}`, top: 1 });
    const appUnique = appRows && appRows[0] && appRows[0].uniquename;
    // The page backend reads through the download's own throwaway SDK, lent to it: nothing of its own to make or remove.
    const genpage = io.makeGenpageSdk(env, { sdk });

    // Every download stages its page tree (runDownload `stagePages`): it is checked and published below, after everything that can still
    // stop the download, so a refusal or a failure before then leaves the maker's pages/ exactly as it was.
    const result = await io.runDownload({ sdk, genpage, outDir, appId, appUnique, allowLossy: allowLossyDownload, resetPageKeys, languageCode: session.languageCode, includeCapabilities, themeReads: session.themeReads, stagePages: true, ...(includeManaged ? { deferReport: true } : {}) });
    // The run's last writes: these lines, then the result and the exit, with no turn of the event loop between them — made blocking (lib/output-redaction.js).
    makeWritesBlocking(process.stdout, io.stderr);
    if (!result.ok) { finish(false, result); return; }

    const { spec, pages, entities, webResources, droppedSubareas, droppedSubareaDetails, dashboardReconstructionError, dashboardWarnings, solutionCandidates, navIdsLeft, pageBindings, fieldSecurityProfiles } = result;
    let { notRoundTripped } = result;
    if (droppedSubareas > 0 || dashboardReconstructionError) {
      const droppedList = (droppedSubareaDetails || [])
        .map((d) => `${d.type}${d.id ? `:${d.id}` : ''}${d.title ? ` (${d.title})` : ''}`)
        .join(', ');
      const dashboardMessage = dashboardReconstructionError ? ` Dashboard reconstruction failed: ${dashboardReconstructionError}.` : '';
      // Per-dashboard reasons, when there are any. Naming the subarea without saying WHY it dropped
      // sends the reader looking at their sitemap when the cause is an unreadable artifact.
      const causeMessage = (dashboardWarnings && dashboardWarnings.length)
        ? ` Cause: ${dashboardWarnings.join('; ')}.`
        : '';
      const message = `${droppedSubareas} sitemap subarea(s) could not be round-tripped${droppedList ? `: ${droppedList}` : ''}.${dashboardMessage}${causeMessage} A rebuild from this spec will DROP them from the app nav.`;
      if (!allowLossyDownload) {
        io.stderr.write(`ERROR: ${message}\nPass --allow-lossy-download to write the partial spec anyway.\n`);
        finish(false, { ok: false, error: message, droppedSubareas, droppedSubareaDetails, dashboardReconstructionError, ...(dashboardWarnings && dashboardWarnings.length ? { dashboardWarnings } : {}) });
        return;
      }
      io.stderr.write(`WARNING: ${message}\n`);
    }
    // `reconstructed: true` — this spec was rebuilt from a DEPLOYED app, not authored. Authoring-only
    // rules become warnings, because refusing to write a description of an app that already exists
    // leaves the author with no artifact at all (see the pageInput producer rule).
    const specPath = path.join(outDir, 'app-spec.json');
    // Preserve the author's higher capability floor BEFORE validation, never after the version gate.
    preserveAuthoredLanguageCode(spec, specPath);
    // The explicit managed download: each declared form a committed group of the named binding store proves is restored into forms[]
    // as the declaration it was built from (lib/declared-form-io.js restoreManagedForms), and each declared dashboard likewise into
    // dashboards[], in place of the plain entry the download reconstructed for it (lib/declared-dashboard-io.js restoreManagedDashboards),
    // and each declared business rule into businessRules[] (lib/declared-rule-io.js restoreManagedRules), which the plain download leaves out;
    // and each declared business process flow into businessProcessFlows[] (lib/declared-bpf-io.js restoreManagedBpfs), which it leaves out too;
    // and each declared view a stable build created into views[] (lib/declared-view-io.js restoreManagedViews), which it leaves out too;
    // and each declared chart a stable build created into charts[] (lib/declared-chart-io.js restoreManagedCharts), which it leaves out too;
    // every other is named, never silently dropped. A store file that is not this app's on this environment stops the download before
    // anything is written.
    let managedForms = null;
    let managedDashboards = null;
    let managedRules = null;
    let managedBpfs = null;
    let managedViews = null;
    let managedCharts = null;
    let managedConfiguration = null;
    // The proved items the restore leaves out only for what the download cannot bring (lib/managed-fragments.js).
    const fragments = [];
    // The store's bytes as the restore first reads them: every family below reads the file on its own, so a build that rewrote it
    // in between would have them prove against two revisions. Rechecked before anything is published (assertStoreUnchanged). A
    // store that cannot be read here is left to the restore, which names a missing or foreign file in its own words.
    let storeRev = null;
    // The ids the restore put back into the spec, by inventory class (lib/managed-restore-report.js subtractRestored).
    const restoredIds = {};
    if (includeManaged) {
      try { storeRev = storeRevision(managedManifestFile); } catch { /* named by the restore below */ }
      const source = {
        sdk,
        spec,
        file: managedManifestFile,
        environment: dataverseOrigin(env),
        appUniqueName: appUnique,
        solutionUniqueName: spec.solution && spec.solution.uniqueName,
        validate: (s) => io.validateAppSpec(s, { profile: 'plan', reconstructed: true }),
        fragments,
        publisher: result.publisher,
        // The environment's connections, read as a build reads them (list-connections.js readConnections), and only when a page names a
        // connection reference whose row holds a connection: such a reference is restored only when they prove it bound to its connector,
        // the proof the rebuild's page gate asks for (lib/declared-configuration-io.js acceptReference). A failed read proves nothing, so
        // the reference is left out (page-unready); it never stops the download. Handed the process end: Ctrl+C stops its token reads (lib/sdk-first.js).
        connections: deps.connections || (async () => (await readConnections(dataverseOrigin(env), { onProcessEnd: require('./lib/exit-cleanup.js').onProcessEnd })).value),
      };
      try {
        managedForms = await restoreManagedForms(source);
        managedDashboards = await restoreManagedDashboards(source);
        managedRules = await restoreManagedRules(source);
        managedBpfs = await restoreManagedBpfs(source);
        managedViews = await restoreManagedViews(source);
        managedCharts = await restoreManagedCharts(source);
        managedConfiguration = await restoreManagedConfiguration(source);
      } catch (e) {
        finish(false, { ok: false, code: (e && e.code) || 'managed-manifest-unusable', error: `${(e && e.message) || e}. Nothing was written.` });
        return;
      }
      for (const s of managedForms.stale) io.stderr.write(`WARNING: managed form ${s.key} was not restored: ${s.reason}. It is left out of forms[], as every form is without --include-managed.\n`);
      for (const l of managedForms.libraries || []) io.stderr.write(`NOTE: handler library '${l.name}' of managed form ${l.forms.join(', ')} was downloaded into webResources[] as external: a build reuses it where it exists without writing its content, creates it where it is missing, and a teardown never deletes it.\n`);
      for (const s of managedDashboards.stale) io.stderr.write(`WARNING: managed dashboard ${s.key} was not restored: ${s.reason}. Its dashboard is downloaded as every dashboard is without --include-managed.\n`);
      for (const s of managedRules.stale) io.stderr.write(`WARNING: managed business rule ${s.key} was not restored: ${s.reason}. It is left out of businessRules[], as every business rule is without --include-managed.\n`);
      for (const s of managedBpfs.stale) io.stderr.write(`WARNING: managed business process flow ${s.key} was not restored: ${s.reason}. It is left out of businessProcessFlows[], as every process flow is without --include-managed.\n`);
      for (const p of managedBpfs.personas || []) io.stderr.write(`NOTE: persona '${p.name}' was written from its role as it is now; a build owns a persona's role, so a privilege added to that role outside the spec is removed by the next build.\n`);
      for (const o of managedViews.omitted) io.stderr.write(`WARNING: managed view ${o.key || o.id} was not restored: ${o.reason}. It is left out of views[], as every view is without --include-managed.\n`);
      restoredIds.views = managedViews.restored.map((r) => r.id);
      for (const o of managedCharts.omitted) io.stderr.write(`WARNING: managed chart ${o.key || o.id} was not restored: ${o.reason}. It is left out of charts[], as every chart is without --include-managed.\n`);
      restoredIds.charts = managedCharts.restored.map((r) => r.id);
      // Protected configuration (lib/declared-configuration-io.js): an item left out is named as every family's is; an item restored
      // without some of its parts (a default, a value, a connection) names those parts, never their values.
      for (const [list, r] of Object.entries(managedConfiguration)) {
        for (const o of r.omitted) io.stderr.write(`WARNING: managed ${o.kind} ${o.key || o.id} was not restored: ${o.reason}. It is left out of ${list}[], as every ${o.kind} is without --include-managed.\n`);
        for (const w of r.withheld) io.stderr.write(`NOTE: managed ${w.kind} ${w.key || w.id} was restored without ${w.fields.join(', ')}: ${w.reason}.\n`);
      }
      // The report runDownload deferred (`deferReport`), less what was restored, printed once. A runDownload that hands back no
      // deferred parts printed its own report already (or had none), so nothing is printed twice.
      if (result.deferredReport) {
        notRoundTripped = notRoundTrippedReport(subtractRestored(result.deferredReport.inventory, restoredIds), spec, result.deferredReport.membershipNotes);
        if (notRoundTripped) io.stderr.write(notRoundTrippedWarning(notRoundTripped));
      }
    }
    const validation = io.validateAppSpec(spec, { profile: 'plan', reconstructed: true });
    if (!validation.ok) {
      finish(false, { ok: false, error: 'downloaded App Spec failed validation', errors: validation.errors });
      return;
    }
    for (const w of validation.warnings || []) io.stderr.write(`WARNING: ${w}\n`);
    // A defaulted `directEntry` must not be silent. hydrateSpec injects a conservative `emptyState` for
    // pages that predate the field (otherwise this download would have hard-failed above and written no
    // spec at all), but the author has to know a behaviour was chosen for them so they can change it.
    const defaulted = spec.directEntryDefaulted || [];
    if (defaulted.length) {
      io.stderr.write(
        `WARNING: ${defaulted.length} page(s) declare pageInput but predate directEntry — defaulted to `
        + `{ "behavior": "emptyState" }: ${defaulted.join(', ')}.\n`
        + '  Review each: change to "selector" if opening the page from the navigation should show a record picker.\n'
      );
    }
    // The staged page tree is published here, for every download, after validation and everything else that can stop the download: its
    // checks first (writePageTree's own refusals, made without writing, and the refusals writeFileSafe would make of app-spec.json —
    // a link, a folder, a hard link, a read-only file or a folder where no new file can be made), then, for the managed download, the
    // fragments file, then the tree, and only then the spec and the baseline. So a refusal or a failed write before this point leaves
    // pages/, the spec and the baseline as they were, and a tree or a spec that cannot be replaced stops the managed download before its
    // fragments file is written, with or without a page tree: a managed download of an app with no generative pages has no tree to check,
    // but its fragments file is still written before the spec. The spec is still written after the tree, and the two are not one transaction: a write of it that
    // fails for a reason no look beforehand can see (a full disk, a lock taken meanwhile) comes after the tree is published.
    let managedFragments = null;
    if (includeManaged) {
      try {
        assertStoreUnchanged(managedManifestFile, storeRev);
      } catch (e) {
        finish(false, { ok: false, code: e.code, error: `${e.message}. Nothing was written.` });
        return;
      }
    }
    if (result.stagedPages || includeManaged) {
      if (result.stagedPages) result.stagedPages.check();
      try {
        assertFileReplaceable(specPath);
      } catch (e) {
        throw withSequel(e, `The download stopped before replacing anything: ${path.join(outDir, 'pages')} and ${specPath} are as they were`);
      }
    }
    if (includeManaged) {
      try {
        managedFragments = settleFragments(outDir, { app: appUnique, items: fragments });
      } catch (e) {
        finish(false, { ok: false, code: (e && e.code) || 'managed-fragments-unwritable', error: (e && e.message) || String(e) });
        return;
      }
      if (managedFragments) {
        io.stderr.write(`WARNING: ${managedFragments.keys.length} managed item(s) left out only for what the download could not bring are written ready to paste in ${managedFragments.file}: add each "paste" entry to app-spec.json together with what its "needs" lists (from the spec it was built from), then build.\n`);
      }
    }
    if (result.stagedPages) result.stagedPages.publish();
    try {
      writeFileSafe(specPath, JSON.stringify(spec, null, 2));
    } catch (e) {
      if (!result.stagedPages) throw e;
      // Only what is known is said: the page tree was published, and then the write of the spec reported an error. What the spec on
      // disk is now, and whether it matches the pages, is not: the app may be unchanged (the spec already matched), a rename can take
      // effect and still report an error, and the swap keeps the previous tree when it cannot remove its folder (writePageTree warns
      // of that itself). Running the same download again writes both once the cause is resolved.
      throw withSequel(e, `This download had already published its page tree to ${path.join(outDir, 'pages')} when the write of ${specPath} reported this error, so whether ${specPath} matches those pages has not been confirmed: resolve the error and run the same download again`);
    }
    // AB#6726727: the spec just written is this app's server-current edit snapshot, so it is the baseline a later build lines the live
    // sitemap up against — a nav change made in the designer after this download is then kept, not reverted by the now-stale spec. Its
    // dashboard and page ids were read from this environment, so they are recorded as its deployed ids. Best-effort: a spec with no
    // baseline still builds, and the build then reports each nav change it makes. It is named by `appUnique`, the published row's name,
    // as before; a draft app has none there (a `null` stamp the next build refuses), so it takes the spec's name, from the saved layer.
    try {
      // Best-effort, like the baseline write itself: a missing snapshot does not fail the
      // download. A link at .maker-workspace must still be named, not followed.
      const baselineDir = path.join(outDir, '.maker-workspace');
      assertSafeOutputDir(baselineDir, { create: true });
      writeBaseline(baselineDir, spec, { appDir: outDir, environment: dataverseOrigin(env), appUniqueName: appUnique || (spec.app && spec.app.uniqueName) || appUnique, fromSpec: true });
    } catch (e) {
      if (e && e.code === 'UNSAFE_OUTPUT') io.stderr.write(`WARNING: ${e.message}\n`);
    }
    // A view or chart restore says something only when it restored or left out a group: a store with neither family answers the
    // result a managed download gave before views and charts were restored, byte for byte.
    const familyResult = (r) => (r && (r.restored.length || r.omitted.length) ? { restored: r.restored.map((x) => x.key), omitted: r.omitted } : null);
    const viewsResult = familyResult(managedViews);
    const chartsResult = familyResult(managedCharts);
    // A configuration list says something only when it restored, left out or withheld part of an item, under its own key, so a store
    // without protected configuration answers the result a managed download gave before it was restored, byte for byte.
    const CONFIGURATION_RESULTS = { environmentVariables: 'managedEnvironmentVariables', connectionReferences: 'managedConnectionReferences', customApis: 'managedCustomApis', duplicateDetectionRules: 'managedDuplicateDetectionRules' };
    const configurationResults = {};
    for (const [list, r] of Object.entries(managedConfiguration || {})) {
      if (!r.restored.length && !r.omitted.length && !r.withheld.length) continue;
      configurationResults[CONFIGURATION_RESULTS[list]] = { restored: r.restored.map((x) => x.key), omitted: r.omitted, ...(r.withheld.length ? { withheld: r.withheld } : {}) };
    }
    // Each optional field is in the result only when it has something to say. `navIdsLeft` is absent in the usual case (runDownload leaves it out when no id is
    // left) and could be an empty list from another producer, so it is checked for both: an empty list is no finding.
    finish(true, { ok: true, spec: specPath, pages: pages.length, entities: entities.length, webResources: webResources.length, droppedSubareas, ...(notRoundTripped ? { notRoundTripped } : {}), ...(defaulted.length ? { directEntryDefaulted: defaulted } : {}), ...(navIdsLeft && navIdsLeft.length ? { navIdsLeft } : {}), ...    (pageBindings ? { pageBindings } : {}), ...(solutionCandidates ? { solutionCandidates } : {}), ...(managedForms ? { managedForms } : {}), ...(managedDashboards ? { managedDashboards } : {}), ...(managedRules ? { managedRules } : {}), ...(managedBpfs ? { managedBpfs } : {}), ...(viewsResult ? { managedViews: viewsResult } : {}), ...(chartsResult ? { managedCharts: chartsResult } : {}), ...configurationResults, ...(managedFragments ? { managedFragments } : {}), ...(fieldSecurityProfiles ? { fieldSecurityProfiles } : {}) });
  } finally {
    try { if (session) session.cleanup(); } catch { /* best-effort: the result below matters more */ }
    if (outcome) io.emitResult(...outcome);
  }
}

// The `languageCode` the spec already at `specPath` pins, or undefined when there is no such spec or it pins none (or a value that is no LCID). It is the value preserveAuthoredLanguageCode (below)
// carries into the spec this download writes, read first because the SDK has to be built with it: it is the language a rebuild resolves before the environment's, so it is the one the
// navigation titles are written in. Best-effort like that function: a missing, unreadable or malformed spec just pins nothing.
function readAuthoredLanguageCode(specPath) {
  try {
    if (!fs.existsSync(specPath)) return undefined;
    const lcid = normalizeLanguageCode(JSON.parse(fs.readFileSync(specPath, 'utf8')).languageCode);
    return lcid === null ? undefined : lcid;
  } catch {
    return undefined;
  }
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
