'use strict';
// The Node binding of page-turn-intent: its logic is engine/features/pages/page-turn-intent.js, where the two readers of an
// environment URL take the host's `url` port; this file hands them Node's (scripts/host/node/ports.js) so every caller keeps the API it
// had (the page backend's Node binding, host/genpage-sdk.js, hands its members to engine/features/app/genpage-backend.js). What the module does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const {
  createTurnIntent, TURN_RECORD_FORMAT, TURN_REQUEST_DOMAIN, TURN_INTENT_DOMAIN, MIGRATION_ADVICE, normalizeTurnId, hashTurnRequest, incompleteRecord,
  hashEffectiveInputs, finalTurnIntent, makeTurnRecord, validateTurnRecord, turnDifference, strictJsonCopy, canonicalJson,
} = require('../../engine/features/pages/page-turn-intent.js');

const { environmentFingerprint, normalizeTurnRequest } = createTurnIntent(nodePorts());

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  TURN_RECORD_FORMAT, TURN_REQUEST_DOMAIN, TURN_INTENT_DOMAIN, MIGRATION_ADVICE, normalizeTurnId, normalizeTurnRequest, hashTurnRequest, incompleteRecord,
  hashEffectiveInputs, finalTurnIntent, makeTurnRecord, validateTurnRecord, turnDifference, strictJsonCopy, canonicalJson, environmentFingerprint,
};
