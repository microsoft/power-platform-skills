'use strict';
// The Node binding of the ordinary view proof: its logic is engine/features/views/ordinary-view-proof.js, which takes the maker SDK as a port
// (`makerSdk`, { load() }); this file hands it the module the library required before it was split — ./maker-sdk.js, loaded only when
// the proof reaches the point it was required at — or the SDK module a test passes as `make`, so every caller keeps the API it had.
// What the proof does, and why, is said there.
const engine = require('../../engine/features/views/ordinary-view-proof.js');

const NODE_MAKER_SDK = Object.freeze({ load: () => require('./maker-sdk.js') });

// Not async: the engine's own promise is answered, so a caller waits exactly the turns it waited before the split. An argument that
// cannot be read is a rejection, as the async function's parameter pattern made it.
/**
 * @param {{client: object, env: string, language?: number, def: object, id: string, draftSha256: string, make?: object}} args - as
 *   the engine's, but `make` (tests) replaces the SDK module instead of a `makerSdk` port.
 * @returns {Promise<string|null>}
 */
function proveViewCreate(args) {
  let call;
  try {
    const { client, env, language, def, id, draftSha256, make } = args;
    call = { client, env, language, def, id, draftSha256, makerSdk: make ? Object.freeze({ load: () => make }) : NODE_MAKER_SDK };
  } catch (error) {
    return Promise.reject(error);
  }
  return engine.proveViewCreate(call);
}

module.exports = { proveViewCreate };
