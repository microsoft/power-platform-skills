'use strict';
// The declared form layout scenarios (form-layout-vectors.js) on the engine's own settlement inside the bare-V8 realm
// (helpers/hosted-realm.js), handed the engine's own managed feature contract as a host without Node builds it
// (managed-contract-hosted.js hostedContract: no ambient receipts, the hosted clock and entropy, a url parse from outside). The
// settlement is made once and its one contract instance runs every scenario, as the Node binding's one library instance does.
const { createFormLayoutSettlement, FAMILY, formLayoutKey, formCatalogIntent } = require('../../../../../../plugins/model-apps/engine/features/forms/form-layout-reconcile.js');
const { hostedContract } = require('./managed-contract-hosted.js');
const { formLayoutAnswers } = require('./form-layout-vectors.js');

// `parse(text)` → the url-facts of an absolute URL, or null (helpers/node-url-facts.js, handed in by the test through realm-copy).
async function hostedFormLayout(parse) {
  const settlement = createFormLayoutSettlement(hostedContract(parse));
  return formLayoutAnswers({ FAMILY, formLayoutKey, formCatalogIntent, ...settlement });
}

module.exports = { hostedFormLayout };
