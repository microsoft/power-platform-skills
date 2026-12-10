'use strict';
// THE RETIRED SDK'S CALL SHAPE OVER THE SDK - the engine's SDK facade, the compatibility call shape for remaining by-name callers.
//
// The retired SDK's facade, `createMakerSdk(options)`, was one object: every method on it, a solution header applied to every
// write, a default label language of 1033, and a private `dataverse` client the plugin reads through. The SDK splits that into
// a connection (`createDataverseConnection`), solution VIEWS of it (`withSolution`), ten API families (`create<Family>Api`) and an
// authoring session (`createAuthoringSession`) that owns the workspace and must be disposed. This module rebuilds the retired call shape
// over those pieces, so the plugin took the SDK WITHOUT changing what reaches Dataverse; the retired bundle is no longer vendored,
// and the features move to the SDK's families natively, one at a time.
//
// What it is NOT: the whole retired SDK. The retired facade's private members (executePrepared, prepareArtifactUnlocked, withArtifactLock,
// schemaWrite) are not exposed or faked: the plugin's callers now use the session's public prepared push (preparePush,
// pushPrepared) and the identity-bound updateColumn, so reaching for one of them is a TypeError, never a different behaviour.
// Engine rules: no Node API, no `process`, no clock, no random source and no module state. The SDK bundle and a `parseUrl` (a WHATWG URL parser, which a bare V8 host does not have as a global) are injected by
// the caller, so this file can be loaded in any host the SDK itself runs in.
const { createPushResultAdapter, markGuardedDeletes } = require('./push-result.js');
// The table of members, the operations whose label language is filled, the metadata path test and the check of what opening needs: the
// session's, named here as this module always named them. Required before the request port's module, as the shim requires it first, so
// the AI preflight still loads the request port and the write outcome before the host's TypeScript compiler, as it always did
// (evals/model-apps/suite/scripts/tests/sdk-build-entry.test.js pins that order; fixtures/entry-load-order.json pins the build command's).
const { PLACEMENT, LABELLED_OPERATIONS, isMetadataPath, assertSessionDeps } = require('./dataverse-shim.js');
const { REQUEST_PORT } = require('./request-port.js');
const { FAMILIES } = require('../support/sdk-families.js');

// The retired SDK's `schemaWrite(logicalNames, write)` is deliberately NOT exposed (nor faked): it ran a raw `dataverse` write under its schema
// lock and then dropped what it had cached of those tables. The plugin's one use (the identity-bound PUT of a name column's
// MaxLength) now calls the SDK's home for that write, the identity-bound
// `updateColumn({ tableId, columnId, entityLogicalName, columnLogicalName }, { maxLength })` (entity-provision.js
// updateTextColumnLengthById), which goes through the session's connection, so the session's metadata cache hears of it.

// Where each member lives (PLACEMENT), the label language a schema call leaves out (labelledFor) and the check of what opening needs are
// in engine/transport/dataverse-shim.js; the members' binding, the settings and the raw `dataverse` client are the SDK session's
// (engine/transport/sdk-session.js openSdkSession).

// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * `createMakerSdk` with the retired SDK's call shape, over the SDK bundle.
 *
 * Every behaviour the SDK is given on top of the bundle - the raw `dataverse` client, the worded transport, the lifetime, each member as it
 * is called (its label language, its push result read back into the shape the plugin's callers know, the one synchronous member), the
 * settings, the request port, the transport views - is the SDK session's (engine/transport/sdk-session.js openSdkSession). This lays a view
 * of the session out as the retired SDK's one object: its settings, the `dataverse` client, the request port, each bound member under its
 * retired name, and the source connection a compat SDK carries for `planPromotion`.
 *
 * @param {object} core   the SDK bundle's exports (createDataverseConnection, withSolution, create*Api, createAuthoringSession, errors)
 * @param {object} deps   `{ parseUrl(text), host }` - the host's WHATWG URL parser (`(text) => new URL(text)` in Node), which decides whether a
 *   next-page link is same-origin; and, optionally, the SDK's host functions (transport/sdk-host.js sdkHostFunctions), which every
 *   connection a session of this factory makes is given
 * @returns {(options: object) => object} the factory of that call shape
 */
function createMakerSdkFactory(core, { parseUrl, host } = {}) {
  assertSessionDeps(core, parseUrl);
  // One reader of push results per factory, as there always was; every session this factory opens reads its pushes through it.
  const pushResults = createPushResultAdapter(core);
  // The retired SDK's one object over a view of the session, in the order the retired call shape listed it: the settings (this object's
  // own copy), the `dataverse` client, `withTransport`, the request port, each bound member, the source connection and the guarded-delete mark.
  const flat = (view, CONNECTION) => {
    const sdk = {
      ...view.settings,
      dataverse: view.dataverse,
      withTransport: (wrap) => flat(view.withTransport(wrap), CONNECTION),
    };
    Object.defineProperty(sdk, REQUEST_PORT, { value: view[REQUEST_PORT] });
    Object.assign(sdk, view.members);
    Object.defineProperty(sdk, CONNECTION, { value: view[CONNECTION] }); markGuardedDeletes(sdk, pushResults.typed); // push-result.js guardedDeletesOf
    // The view's families (engine/support/sdk-families.js familiesOf): a caller that has left this call shape reads a member where the
    // SDK places it, and finds the very function this object holds under the member's retired name.
    Object.defineProperty(sdk, FAMILIES, { value: view[FAMILIES], configurable: true });
    return sdk;
  };
  return function createMakerSdk(options) {
    // Required here, at the first SDK made, not when this module loads: the command line loads this module before the SDK session's
    // (scripts/host/sdk-bundle.js, then scripts/host/maker-sdk.js), and the session's module loads its decorations, so loading it here would
    // load them earlier than a command always loaded them. By the first SDK the session's module is loaded already.
    // The session is opened without a second check of the bundle and the parser: this factory checked them once, when it was made.
    const { openCheckedSession, CONNECTION } = require('./sdk-session.js');
    const opened = openCheckedSession(core, { parseUrl, pushResults, host }, options);
    const root = flat(opened, CONNECTION);
    // The root's `dispose` is the session's, set last as it always was: a view has none, and shares the lifetime of the SDK it came from.
    root.dispose = opened.dispose;
    return root;
  };
}

module.exports = { createMakerSdkFactory, PLACEMENT, LABELLED_OPERATIONS, isMetadataPath };
