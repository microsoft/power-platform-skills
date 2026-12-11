'use strict';
// A TEST helper, not a route: the theme read session of engine/gates/theme-read-session.js made over a Node transport, so a test can
// run a theme capture on a handed SDK (helpers/handed-sdk-download.js, app-theme.test.js) and pin that session's own behaviour. The
// command line's download does not use it: it captures through the theme reads port its read session hands the engine's app.read
// (`themes.app`, engine/gates/session-root.js), which download-theme-route.test.js runs. The ambient route (host/app-theme-reads.js)
// stays for the build and verify, which open their theme scopes around work that is not a read.
const { createThemeReadSession } = require('../../../../../../plugins/model-apps/engine/gates/theme-read-session.js');
const { createRunWorkflowEffectGate } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');

// A managed binding store that holds no workflow effect and no attempt (host/managed-bindings.js has the envelope's shape): the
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
  const { SdkError } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  return createThemeReadSession({
    socket,
    makeClient,
    workflowEffectGate: createRunWorkflowEffectGate({ store: noEffectStore() }),
    // The SDK's own error, as the ambient guard's is (host/maker-sdk.js makeError): the bundle rethrows it as it is.
    makeError: (code, message) => new SdkError(code, message),
  });
}

module.exports = { openDownloadThemeReads };
