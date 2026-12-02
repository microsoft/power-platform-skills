'use strict';
// Generative pages through the bundled SDK: the plugin's one page backend. Its logic — every operation, and what each proves before it
// answers — is engine/features/app/genpage-backend.js, which reaches nothing of the host; this file is its Node binding: it hands the backend the Node
// bindings it works with, the files it reads (the committed provenance of the vendored compiler) and the Node globals the backend read
// when it used them, then exports what the backend answers under the names and in the order this module always had. What the backend
// does, and why, is said there.
//
// It makes ONE backend when it loads, so every caller of this path shares its state (PRE_WRITE_REFUSALS, the turns a create continues), as
// they shared the module's before. Every hand-in keeps the moment and the receiver the backend had before it was split
// (scripts/tests/fixtures/genpage-backend-captures.json, probed by genpage-backend-captures.test.js):
//   - a library function, isDeepStrictEqual and the page reads are taken here, at load;
//   - the compiler identity is read when the backend is made, which is this file's load, through genpage-compiler-identity.js;
//   - a module an operation needs (the maker SDK, the HTTP client, the CLI failure words, the app components) is required at the call;
//   - a global (crypto.randomUUID, Date.now, Math.random, the timers, structuredClone, fs.rmSync, Buffer.from, TextDecoder) is looked up
//     when the backend uses it. Date.now, Math.random and fs.rmSync are answered as values, which the backend calls with no receiver, as
//     it called `deps.now || Date.now` and `(deps.rmSync || fs.rmSync)(…)`.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { makeAppComponentScope } = require('./app-component-scope.js');
const { makeTempWorkspace } = require('./temp-workspace.js');
const { withCause } = require('./retry-policy.js');
const { mergeBindings } = require('./page-bindings.js');
// A caller-held page turn id: the complete request it is bound to (lib/page-turn-intent.js) and the caller's store of those bindings (lib/page-turn-store.js).
const { normalizeTurnId, normalizeTurnRequest, hashEffectiveInputs, makeTurnRecord, validateTurnRecord, turnDifference } = require('./page-turn-intent.js');
const { makeTurnBindingStore } = require('./page-turn-store.js');
const { retiredCompilerRecord } = require('./genpage-compiler-identity.js');
const { GUID_RE, enumerateGenPages, readServerPage, presentServerPage, readGenPage } = require('../../engine/read/genpage-view.js');
const { createGenpageBackend } = require('../../engine/features/app/genpage-backend.js');
const { genpageError, sourceText, dataSourcesOf, contentFingerprint } = require('../../engine/features/pages/content.js');
const { unescapePacName, promptTranscript, configJson, pageFolderFiles } = require('../../engine/features/pages/page-folder.js');
const { suppliedButBlank, missingTableOf, holdsWhatWasSent, describeDivergence, genPagesOfSiteMap, entityTablesOfSiteMap } = require('../../engine/features/app/genpage-sdk.js');

// One committed provenance file under scripts/vendor, parsed: what the vendored compiler's identity is read from.
const readVendorJson = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vendor', file), 'utf8'));

// A file's content as bytes. The plugin's HTTP client answers a `$value` read with the Buffer it arrived as, never decoded (lib/sdk-http-client.js); a client that answers a string means its UTF-8.
function bytesOf(body) {
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (Object.prototype.toString.call(body) === '[object ArrayBuffer]') return Buffer.from(body);
  return null;
}

const backend = createGenpageBackend({
  library: {
    makeAppComponentScope, makeTempWorkspace, withCause, mergeBindings, normalizeTurnId, normalizeTurnRequest, hashEffectiveInputs, makeTurnRecord, validateTurnRecord,
    turnDifference, retiredCompilerRecord, isDeepStrictEqual,
  },
  pageView: { enumerateGenPages, readServerPage, presentServerPage, readGenPage },
  compiler: { vendoredCompiler: () => require('./genpage-compiler-identity.js').vendoredCompiler(readVendorJson) },
  modules: {
    makerSdk: () => require('./maker-sdk.js'),
    // These two paths are bindings of moved modules: each member is named where it is required (the leaf-alias ratchet counts the uses
    // of such a path member by member), and still read from the module when the backend asks for it, as before.
    httpClient: () => {
      const { retryAfterMs, batchRetryAfterMs, isBatchThrottled, completeBatchStatus, createAzHttpClient, throttleBackoffMs, RETRY_AFTER_CAP_MS } = require('./sdk-http-client.js');
      return { retryAfterMs, batchRetryAfterMs, isBatchThrottled, completeBatchStatus, createAzHttpClient, throttleBackoffMs, RETRY_AFTER_CAP_MS };
    },
    cliFailure: () => require('./cli-failure.js'),
    appComponents: () => {
      const { currentAppLayer, appComponentRows, collectionRows } = require('./app-components.js');
      return { currentAppLayer, appComponentRows, collectionRows };
    },
  },
  ambient: {
    randomUUID: () => crypto.randomUUID(),
    currentDateNow: () => Date.now,
    currentMathRandom: () => Math.random,
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (timer) => clearTimeout(timer),
    cloneStructured: (value) => structuredClone(value),
    currentRmSync: () => fs.rmSync,
    bytesOf,
    // `fatal`: a byte that is not UTF-8 is an error, not U+FFFD; `ignoreBOM`: a mark at the start is content, as the SDK's own read of the row keeps it.
    decodeUtf8Fatal: (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
  },
});
const { makeGenpageSdk, writeOutcome, PRE_WRITE_REFUSALS, draftOf, readTurnRecord, watchThrottles } = backend;

// The names are exported as one object literal of names, in the order the module always had: Node finds a CommonJS module's named
// exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  makeGenpageSdk, unescapePacName, suppliedButBlank, sourceText, dataSourcesOf, promptTranscript, configJson, pageFolderFiles,
  genPagesOfSiteMap, entityTablesOfSiteMap, writeOutcome, PRE_WRITE_REFUSALS, genpageError, holdsWhatWasSent, describeDivergence, contentFingerprint, watchThrottles, GUID_RE,
  missingTableOf, draftOf, makeTurnBindingStore, normalizeTurnId, readTurnRecord,
};