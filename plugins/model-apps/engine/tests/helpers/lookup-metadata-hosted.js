'use strict';
// The lookup discovery scenarios (lookup-metadata-vectors.js) on the engine's own reader inside the bare-V8 realm
// (helpers/hosted-realm.js): the in-memory SDK each scenario reads through is made in the realm, so nothing of Node is handed in.
const lookupMetadata = require('../../read/lookup-metadata.js');
const { lookupMetadataAnswers } = require('./lookup-metadata-vectors.js');

function hostedLookupMetadata() {
  return lookupMetadataAnswers(lookupMetadata);
}

module.exports = { hostedLookupMetadata };
