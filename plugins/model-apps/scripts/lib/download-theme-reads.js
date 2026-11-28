'use strict';
// The download's theme capture (--include-capabilities, app.theme Preview) on Node, over the explicit route: the theme read
// session of engine/gates/theme-read-session.js, given what only the host has — the socket the run's requests leave on, the HTTP
// client made with Node's defaults (lib/sdk-http-client.js), the workflow screen over a store that holds no effect (a download
// starts none) and the SDK's error. The ambient route (lib/app-theme-reads.js) stays for the build and verify, which open their
// theme scopes around work that is not a read.
const { createThemeReadSession } = require('../../engine/gates/theme-read-session.js');
const { createRunWorkflowEffectGate } = require('./workflow-effect-context.js');

// A managed binding store that holds no workflow effect and no attempt (lib/managed-bindings.js has the envelope's shape): the
// screen every client of a run is given finds nothing to dispatch, so each request the download sends passes it as a read does.
const NO_EFFECTS = Object.freeze({ envelope: Object.freeze({ workflowEffects: Object.freeze([]), attempts: Object.freeze([]) }) });
const noEffectStore = () => ({ snapshot: () => NO_EFFECTS });

/**
 * The theme read session of one download. `transport` is what the download's client is made with (`{ request, … }`, the entry
 * script's `nodeTransport(env)` or a test's); its `request` is the socket, and there is no default, so the capture never falls back
 * to the built-in socket. `makeClient(deps)` makes that client over `deps` merged on top of it.
 * @returns {{ client, base, adopt }} as createThemeReadSession answers
 */
function openDownloadThemeReads(transport, makeClient) {
  const socket = transport && transport.request;
  const { SdkError } = require('./maker-sdk.js');
  return createThemeReadSession({
    socket,
    makeClient,
    workflowEffectGate: createRunWorkflowEffectGate({ store: noEffectStore() }),
    // The SDK's own error, as the ambient guard's is (lib/maker-sdk.js makeError): the bundle rethrows it as it is.
    makeError: (code, message) => new SdkError(code, message),
  });
}

module.exports = { openDownloadThemeReads };
