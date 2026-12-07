'use strict';
// The download's handed-SDK read: a TEST seam, not a route. The command line reads every app through the engine's `app.read`
// (download-model-app.js main → host/app-read-download.js), which makes its own SDK inside the run's read session. The tests here
// hand readModelApp an SDK of their own (a stand-in, a fake organisation's real bundle) and drive the same assembly, page sink and
// staged publish the download makes, so a read, a page tree or a refusal can be pinned without a socket. It lives under
// scripts/tests so no product module can reach it: helpers/one-route.js fails a product source that names any of these again, and
// fails the download entry if it makes an SDK or a client of its own.
const fs = require('node:fs');
const path = require('node:path');
const { assertSafeOutputDir, assertPlainFileTarget, writeFileSafe } = require('../../../../../../plugins/model-apps/scripts/host/safe-fs.js');
const {
  writePageTree, assertPageTreeReplaceable, makePageStage, removePageStage, stagedReadbackRefused,
} = require('../../../../../../plugins/model-apps/scripts/host/node/page-tree-swap.js');
const { requireDataverseOrigin, webApiUrl } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { nodeTransport } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { nodeReadServices, loadPageParser } = require('../../../../../../plugins/model-apps/scripts/host/download-read.js');
const { makeTempWorkspace, sdkWorkspace } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
const { validatedDownloadConcurrency } = require('../../../../../../plugins/model-apps/engine/read/download-basics.js');
const { readModelApp } = require('../../../../../../plugins/model-apps/engine/read/model-app.js');
const { readNavigationLanguage: readNavigationLanguageFrom } = require('../../../../../../plugins/model-apps/engine/read/navigation-language.js');
const { parseDownloadedPages, specFileReaders } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');

// The language the SDK reads the app in (engine/read/navigation-language.js), its base-language read made through the same HTTP
// client. The client takes a FULL URL under the environment and refuses anything else (it attaches the access token), so the query
// is put under the Web API root the way `dataverseRequest` puts it.
function readNavigationLanguage(env, httpClient, options) {
  return readNavigationLanguageFrom((query) => httpClient.get(webApiUrl(requireDataverseOrigin(env), query)), options);
}

// An SDK on a THROWAWAY workspace that is removed afterwards — never the output folder's `.maker-workspace`, which a later build in
// that folder uses: a copy holding unpushed edits would make the SDK throw LOCAL_EDITS_WOULD_BE_LOST, or describe edits that were
// never deployed. Construction happens INSIDE the guard, because the constructor builds the filesystem adapter and can throw.
// `deps`: the bundle's factories, the HTTP client, the temp-directory calls, `languageCode` (the flag) and `authoredLanguageCode`
// (the spec's pin). The result says where the language came from, or that there is none (`languageUnresolved`).
async function makeDownloadSdk(env, deps = {}) {
  const workspaceDir = makeTempWorkspace('model-app-download-', { mkdtempSync: deps.mkdtempSync });
  const { holdSdk, cleanup } = sdkWorkspace(workspaceDir, { rmSync: deps.rmSync });
  try {
    const { createMakerSdk, createNodeWorkspaceStorage } = (deps.createMakerSdk && deps.createNodeWorkspaceStorage)
      ? deps
      : require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
    const transport = deps.transport || nodeTransport(env);
    // A theme capture goes through the explicit theme read session (helpers/download-theme-reads.js), every request sent through its run;
    // a client made elsewhere (`deps.httpClient`) cannot be put under its fence, so there the capture is refused (no port).
    const theme = deps.themeReads && !deps.httpClient ? require('./download-theme-reads.js').openDownloadThemeReads(transport, (more) => (deps.createHttpClient || createAzHttpClient)(env, { ...transport, ...more })) : null;
    const httpClient = theme ? theme.client : deps.httpClient || (deps.createHttpClient || createAzHttpClient)(env, transport);
    const language = await readNavigationLanguage(env, httpClient, { flag: deps.languageCode, authored: deps.authoredLanguageCode });
    const made = holdSdk(createMakerSdk({
      workspaceStorage: createNodeWorkspaceStorage(workspaceDir),
      instanceUrl: env,
      ...(theme ? { httpClient: theme.base, callEntryOf: theme.callEntryOf } : { httpClient }),
      // The App, Form and Dashboard adapters bake the language in at construction, as the build's own SDK does.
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

// Reads the app through the handed `sdk` and `genpage` into `outDir`: { ok:true, spec, pages, ... } or { ok:false, error } (and
// `page-keys-ambiguous` before anything is written). With `stagePages` the page tree is written to a staging folder inside <out>,
// read back from there and the folder removed; the real pages/ is left alone and the result's `stagedPages` checks and publishes it
// later — as the command line does. Without it, pages/ is written directly.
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
  // The staging folder found replaced at any check, its removal included: what was read from it cannot be told from what the link
  // supplied, so none of it is published nor reported as the app's pages. Nothing has been written to pages/ yet.
  if (left === 'UNSAFE_OUTPUT' || stage.refused()) throw stagedReadbackRefused(stage.dir);
  const pagesRoot = path.join(path.resolve(options.outDir), 'pages');
  const pages = stage.pages;
  return { ...result, stagedPages: { check: () => assertPageTreeReplaceable(pagesRoot), publish: () => writePageTree(pagesRoot, pages) } };
}

// The page sink and prior-spec readers around readModelApp: it checks the folder named, writes the page tree to pages/ or the
// staging folder and reads it back, and prints each warning to stderr as it arises. Every remote read is readModelApp's.
async function downloadApp({ sdk, genpage, outDir, appId, appUnique, allowLossy = false, resetPageKeys = false, concurrency, languageCode, includeCapabilities = false, captureTheme = includeCapabilities, themeReads, stage = null, deferReport = false }) {
  concurrency = validatedDownloadConcurrency(concurrency);
  // A link at the named folder's final component would make every page and the spec land outside it.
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
    // Staged: the staging folder stands in for <out>, so each page's codeFile (relative to it) is the one a direct download gives.
    if (stage) Object.assign(stage, makePageStage(outDir));
    const treeRoot = stage ? path.join(stage.dir, 'pages') : pagesRoot;
    const writeRoot = stage ? stage.dir : outDir;
    // Every read and write under the staging folder goes through its guarded fs: what is read back is what is published.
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
    // The staged tree as it now is on disk, read back whole, for runDownload to publish.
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

module.exports = { makeDownloadSdk, runDownload, downloadApp };
