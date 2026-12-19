'use strict';
// The natural-key scenarios (natural-key-vectors.js) on the engine's own modules inside the bare-V8 realm (helpers/hosted-realm.js): the
// in-memory SDK each scenario reads through is made in the realm, so nothing of Node is handed in.
const personaRestore = require('../../../../../../plugins/model-apps/engine/features/app/persona-restore.js');
const { SDK_ROLE_MARKER } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { overlapAnswers, readerAnswers } = require('./natural-key-vectors.js');

function hostedOverlap() {
  return overlapAnswers(personaRestore, SDK_ROLE_MARKER);
}

// The readers are required when asked for, so a realm that loads only the persona scenario need not bundle them.
function hostedReaders() {
  return readerAnswers(require('../../../../../../plugins/model-apps/engine/read/natural-key.js'));
}

module.exports = { hostedOverlap, hostedReaders };