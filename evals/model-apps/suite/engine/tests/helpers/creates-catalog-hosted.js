'use strict';
// Runs the creates-catalog scenarios (creates-catalog-vectors.js) on the engine modules alone, inside the bare-V8 realm
// (helpers/hosted-realm.js): every intent, forged entry and forged catalog is made here, in the realm.
const catalog = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const capabilities = require('../../../../../../plugins/model-apps/engine/contract/creates-capabilities.js');
const pinScope = require('../../../../../../plugins/model-apps/engine/managed/create-pin-scope.js');
const V = require('./creates-catalog-vectors.js');

async function hostedAnswers() {
  return {
    catalog: V.catalogAnswers(catalog),
    capabilities: V.capabilityAnswers(capabilities),
    pinScope: await V.pinScopeAnswers(pinScope),
  };
}

module.exports = { hostedAnswers };
