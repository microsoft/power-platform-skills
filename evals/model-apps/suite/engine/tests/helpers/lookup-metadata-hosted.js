'use strict';
// The lookup discovery scenarios (lookup-metadata-vectors.js) on the engine's own reader inside the bare-V8 realm
// (helpers/hosted-realm.js): the in-memory SDK each scenario reads through is made in the realm, so nothing of Node is handed in.
const lookupMetadata = require('../../../../../../plugins/model-apps/engine/read/lookup-metadata.js');
const { lookupMetadataAnswers, clientPortAnswers } = require('./lookup-metadata-vectors.js');

function hostedLookupMetadata() {
  return lookupMetadataAnswers(lookupMetadata);
}

function hostedClientPorts() {
  return clientPortAnswers(lookupMetadata);
}

module.exports = { hostedLookupMetadata, hostedClientPorts };
