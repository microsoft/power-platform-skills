'use strict';
// What every SDK this plugin makes is given on top of what its caller names: the decorations of one SDK session, with no host API.
// The host (scripts/host/maker-sdk.js on Node) injects what only it has — the error type, the compiler, the url port, the token redaction,
// the lister of a workspace's leftover files, where a warning goes — and gets back `decorate(create)`: `create` with every decoration
// applied, in the order below. Nothing here adds or changes a request; each decoration looks at one kind of request or write and leaves
// every other one as it is.
//
// The compiler. The SDK compiles a page's source whenever a push changes it, and refuses the push without a compiler. It is handed the
// host's, lazily (only a page compile loads it), behind guardPageNesting (engine/support/page-nesting.js): a page nested too deeply to
// compile is refused with a code (PAGE_NESTING_TOO_DEEP), not a bare RangeError. A `typescript` the caller names wins.
//
// The `httpClient` the caller names, innermost first:
//   theme reads   only for a caller that asks (`themeReads`, app.theme, Preview): the strict theme read policy, which the host supplies
//                 (scripts/host/app-theme-reads.js on Node, scoped by each request's view), innermost so it judges an answer exactly as the
//                 service sent it. The SDK made over it is marked, and the theme operations run only on a marked SDK. Every other SDK neither
//                 loads that policy nor sends a read through it.
//   table lists   engine/transport/collection-answers.js: the read of the environment's table list must answer a list. The SDK's findTables()
//                 used to read a 2xx with no `value` list — a sign-in or proxy page, `{}`, `null` — as "no tables", and every caller turns "no
//                 tables" into a conclusion (a table is missing, create it; nothing clashes; delete it). The bundled SDK now refuses such an answer
//                 itself, but as a ConnectionError with no word of what to do; this answers first with TABLES_UNREADABLE and its remedy.
//   app header    engine/transport/app-header-writes.js: a PATCH of an app module row whose name or description is not a string — through `patch`,
//                 `patchRaw`, or in a change set sent raw — is refused before it is sent (APP_HEADER_NOT_PLAIN_TEXT). The SDK's push of an app writes
//                 every text its copy holds whenever its own comparison read cannot be made, so the request is the last place to stop one.
// Each refusal is the host's SDK error type, which the bundle rethrows as it is; every other member of the client runs on the client itself.
//
// The `workspaceStorage` the caller names:
//   stored text   engine/transport/stored-text-scrub.js: every text the storage is asked to write has the host's access tokens taken out of it
//                 (the SDK writes each workspace file through `writeTextAtomic` and nothing else, so a token a service repeated in an answer
//                 cannot land in a file).
//   configuration engine/transport/sensitive-configuration.js, outermost, so a sensitive copy never reaches the token scrub's write: the SDK's
//                 copies of environment variables and connection references stay in this session's memory and never reach the storage
//                 (#846/#847). A copy an earlier plugin version left there is never deleted or hidden: one the SDK's own metadata proves clean is
//                 left in place and never used, anything else is refused (WORKSPACE_LEGACY_CONFIGURATION_COPY) at the SDK's first touch of it.
//   The caller's storage stays the wrapper's prototype, so `instanceof` and the SDK's own look for a file-system storage still hold.
//   The folders still holding such leftovers are named in ONE warning per workspace folder per decorator (the host keeps one decorator per
//   process): a build makes several SDKs over one folder, and the maker needs the warning once.
//
// `connectivity: true` asks for the host's Power Apps service client (`powerAppsServiceClient`), made only then; one the caller names wins.
// `themeReads` is the host's client guard (scoped by each request's theme read view), which the build and verify use. The download captures
// a theme through the explicit scope instead — the gate run's `themeRead` facet (engine/gates/gate-run.js), composed for it by
// engine/gates/theme-read-session.js — and so does not ask for `themeReads`. The rules of both are engine/gates/theme-read.js.

const { guardPageNesting } = require('../support/page-nesting.js');
const { guardTableLists } = require('./collection-answers.js');
const { guardAppHeaderWrites } = require('./app-header-writes.js');
const { scrubStoredText } = require('./stored-text-scrub.js');
const { keepSensitiveConfigurationInMemory, legacyCopyWarning } = require('./sensitive-configuration.js');

const REQUIRED = ['makeError', 'loadCompiler', 'parseUrl', 'redact', 'listLegacyCopies', 'warn'];

/**
 * @param {object} host
 *   makeError(code, message)  the SDK's error for a refusal
 *   loadCompiler()            the TypeScript compiler (called only when a page is compiled)
 *   parseUrl(text, base?)     the url port (engine/ports/url.js)
 *   redact(text)              `text` with the access tokens this process obtained taken out
 *   listLegacyCopies(storage) the sensitive folders of `storage` still holding files an earlier version wrote (names only)
 *   warn(text)                where the maker is told
 *   loadThemeReads()          { guardAppThemeReads(client, makeError), markThemeReadGuarded(sdk, client) }; only for `themeReads`
 *   createServiceClient()     the Power Apps service client; only for `connectivity`
 * @returns {{ decorate: (create: Function) => Function }}
 */
function createSessionDecorator(host) {
  for (const name of REQUIRED) {
    if (!host || typeof host[name] !== 'function') throw new TypeError(`createSessionDecorator: host.${name} is required`);
  }
  const { makeError, loadCompiler, parseUrl, redact, listLegacyCopies, warn, loadThemeReads, createServiceClient } = host;
  // Workspace folders already warned about by this decorator.
  const warned = new Set();

  // Telling the maker must never stop an SDK from being made, so a failure is ignored.
  function warnLegacyCopies(storage) {
    try {
      const root = typeof storage.getRoot === 'function' ? storage.getRoot() : null;
      if (typeof root !== 'string' || warned.has(root)) return;
      const folders = listLegacyCopies(storage);
      if (folders.length === 0) return;
      warned.add(root);
      warn(legacyCopyWarning(root, folders));
    } catch { /* the warning is advice; the SDK is made regardless */ }
  }

  function decorate(create) {
    return (options) => {
      const { connectivity, themeReads, ...forSdk } = options || {};
      const made = { typescript: () => guardPageNesting(loadCompiler(), makeError), ...forSdk };
      let themeGuard = null;
      let theme = null;
      if (themeReads && made.httpClient) {
        if (typeof loadThemeReads !== 'function') throw new TypeError('themeReads needs host.loadThemeReads');
        theme = loadThemeReads();
        made.httpClient = themeGuard = theme.guardAppThemeReads(made.httpClient, makeError);
      }
      if (made.httpClient) made.httpClient = guardTableLists(made.httpClient, makeError);
      if (made.httpClient) made.httpClient = guardAppHeaderWrites(made.httpClient, makeError, { parseUrl });
      if (made.workspaceStorage) {
        const own = made.workspaceStorage;
        made.workspaceStorage = keepSensitiveConfigurationInMemory(scrubStoredText(own, redact), { prototype: own, refuse: makeError });
        warnLegacyCopies(own);
      }
      if (connectivity && made.powerAppsServiceClient === undefined) {
        if (typeof createServiceClient !== 'function') throw new TypeError('connectivity needs host.createServiceClient');
        made.powerAppsServiceClient = createServiceClient();
      }
      const sdk = create(made);
      if (themeGuard) theme.markThemeReadGuarded(sdk, themeGuard);
      return sdk;
    };
  }

  return { decorate };
}

module.exports = { createSessionDecorator };
