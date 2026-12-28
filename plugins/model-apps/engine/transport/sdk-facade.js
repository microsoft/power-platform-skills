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
const GOVERNED_PUBLISH = Symbol.for('power-platform-skills.model-apps.governed-publish'); // sdk-session.js GOVERNED_PUBLISH
const REFUSED_WRITES = Symbol.for('power-platform-skills.model-apps.refused-writes'); // sdk-session.js REFUSED_WRITES
const HOLD_APP_RECORD = Symbol.for('power-platform-skills.model-apps.hold-app-record'); // sensitive-configuration.js holdAppRecords
const APP_SENT_RECORD = Symbol.for('power-platform-skills.model-apps.app-sent-record'); // as above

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
 * @param {object} deps   `{ parseUrl(text), host, isProxy }` - the host's WHATWG URL parser (`(text) => new URL(text)` in Node), which decides
 *   whether a next-page link is same-origin; optionally, the SDK's host functions (transport/sdk-host.js sdkHostFunctions), which every
 *   connection a session of this factory makes is given; and optionally the host's test for a live proxy (Node's util.types.isProxy),
 *   with which a `hostHash` opt-in that is a proxy is refused (transport/sdk-host-digest.js)
 * @returns {(options: object) => object} the factory of that call shape; its `options` may carry `hostHash`, a session's opt-in to a host
 *   digest (sessionHost below)
 */
function createMakerSdkFactory(core, { parseUrl, host, isProxy } = {}) {
  assertSessionDeps(core, parseUrl);
  // One reader of push results per factory, as there always was; every session this factory opens reads its pushes through it.
  const pushResults = createPushResultAdapter(core);
  // The retired SDK's one object over a view of the session, in the order the retired call shape listed it: the settings (this object's
  // own copy), the `dataverse` client, `withTransport`, the request port, each bound member, the source connection and the guarded-delete mark.
  // `keys`: the session module's own keys (CONNECTION, AUTHORIZED_VIEW), read from it at the first SDK made.
  const flat = (view, keys) => {
    const { CONNECTION, AUTHORIZED_VIEW } = keys;
    const sdk = {
      ...view.settings,
      dataverse: view.dataverse,
      withTransport: (wrap) => flat(view.withTransport(wrap), keys),
    };
    Object.defineProperty(sdk, REQUEST_PORT, { value: view[REQUEST_PORT] });
    Object.defineProperty(sdk, GOVERNED_PUBLISH, { value: view[GOVERNED_PUBLISH] }); // sdk-session.js `governing`, under its registered key
    Object.defineProperty(sdk, HOLD_APP_RECORD, { value: view[HOLD_APP_RECORD] }); // the session's hold of a new app's synced record
    Object.defineProperty(sdk, REFUSED_WRITES, { value: view[REFUSED_WRITES] }); // sdk-session.js, under its registered key
    Object.defineProperty(sdk, APP_SENT_RECORD, { value: view[APP_SENT_RECORD] }); // and its record of what that app's create sent
    Object.assign(sdk, view.members);
    Object.defineProperty(sdk, CONNECTION, { value: view[CONNECTION] }); markGuardedDeletes(sdk, pushResults.typed); // push-result.js guardedDeletesOf
    // The view's families (engine/support/sdk-families.js familiesOf): a caller that has left this call shape reads a member where the
    // SDK places it, and finds the very function this object holds under the member's retired name.
    Object.defineProperty(sdk, FAMILIES, { value: view[FAMILIES], configurable: true });
    // The engine's own derivation of a view that keeps the session's write permission (sdk-session.js AUTHORIZED_VIEW): non-enumerable,
    // under a key nothing outside the engine can spell. Writable, as `withTransport` is, so a test's recorder can observe the views made.
    Object.defineProperty(sdk, AUTHORIZED_VIEW, { value: (wrap) => flat(view[AUTHORIZED_VIEW](wrap), keys), writable: true });
    return sdk;
  };
  return function createMakerSdk(options) {
    // Required here, at the first SDK made, not when this module loads: the command line loads this module before the SDK session's
    // (scripts/host/sdk-bundle.js, then scripts/host/maker-sdk.js), and the session's module loads its decorations, so loading it here would
    // load them earlier than a command always loaded them. By the first SDK the session's module is loaded already.
    // The session is opened without a second check of the bundle and the parser: this factory checked them once, when it was made.
    const keys = require('./sdk-session.js');
    const opened = keys.openCheckedSession(core, { parseUrl, pushResults, host: sessionHost(options) }, options);
    const root = flat(opened, keys);
    // The session's installer of a write permission (write-outcome.js), on the root only: a view never takes one of its own.
    Object.defineProperty(root, keys.INSTALL_WRITE_PERMISSION, { value: opened[keys.INSTALL_WRITE_PERMISSION] });
    // The root's `dispose` is the session's, set last as it always was: a view has none, and shares the lifetime of the SDK it came from.
    root.dispose = opened.dispose;
    return root;
  };
  // `hostHash`: a session's opt-in to a host digest - the engine `hash` port whose sha256Hex every connection of THIS session is handed
  // as the SDK host's `sha256` (transport/sdk-host-digest.js). Only a caller that asks gets it (the command line's apply, for its two build
  // bases, build-root-bases.js makeApplyBases, and its page backend, engine-build-parts.js `genpage`), so nothing is decided for the process by whichever session came first, and
  // a session that does not ask keeps this factory's host (none on the command line) and the SDK's own digest, and loads no maker.
  // It is read as an own data property of the options, once; an accessor is refused unread. The port itself must hold an own data
  // sha256Hex function, and neither may be a proxy the host can tell (transport/sdk-host-digest.js); one that is not is refused here,
  // PORT_MISSING, before the session is opened. These hold at this facade, the raw factory scripts/host/sdk-bundle.js exports. A caller
  // of the decorated factory (scripts/host/maker-sdk.js, through sdk-session.js `decorate`) has its options copied first by a rest
  // spread: an enumerable getter `hostHash` is run once there and its value arrives here as data, and an inherited one is dropped (no
  // opt-in). Every shipped command builds plain options, so nothing it passes is changed by that copy.
  function sessionHost(given) {
    const slot = given !== null && typeof given === 'object' ? Object.getOwnPropertyDescriptor(given, 'hostHash') : undefined;
    if (slot === undefined || ('value' in slot && slot.value === undefined)) return host;
    const { portMissing } = require('../support/required-ports.js');
    if (!('value' in slot)) throw portMissing('createMakerSdk: hostHash must be an own data property, the hash port itself', ['hostHash'], { port: 'hostHash', member: null });
    const digest = require('./sdk-host-digest.js').sdkHostDigest({ hash: slot.value }, { isProxy });
    if (digest === undefined) throw portMissing('createMakerSdk: hostHash is not a hash port of an own data sha256Hex function', ['hostHash.sha256Hex'], { port: 'hostHash', member: 'sha256Hex' });
    // A record of its own, on no prototype, so the SDK sees only the members put on it: the factory's host functions, if any, and the digest.
    return Object.freeze(Object.assign(Object.create(null), host, digest));
  }
}

module.exports = { createMakerSdkFactory, PLACEMENT, LABELLED_OPERATIONS, isMetadataPath };
