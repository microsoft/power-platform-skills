'use strict';
// Ending an SDK instance this plugin made (host/maker-sdk.js).
//
// The bundled SDK's authoring session claims the workspace storage it is given until it is disposed, and stays subscribed to its
// connection's writes until then (the SDK's AuthoringSession.dispose: "It releases the session's store and its subscription to the
// connection's writes"). The plugin makes a fresh storage object for every instance, so a second instance is never refused
// (SESSION_STORAGE_IN_USE) — but an instance that is dropped without disposal keeps its claim and its subscription for the life of
// the process. So every place that makes one ends it where it removes the instance's folder: in the same finally, before the folder.
//
// Best-effort by design: it runs in a cleanup, after the work succeeded or failed. The SDK refuses a disposal while a call of the
// session is still running (SESSION_IN_USE, nothing changed) — an operation a caller gave up waiting for — and that refusal must
// neither hide the run's own failure nor turn a finished run into one. It answers whether the instance was ended.
// A test double without `dispose` (the v1 shape had none) is left as it is.
function disposeSdk(sdk) {
  if (!sdk || typeof sdk.dispose !== 'function') return false;
  try {
    sdk.dispose();
    return true;
  } catch {
    return false;
  }
}

module.exports = { disposeSdk };
