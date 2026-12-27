'use strict';
// A view or chart of a table by its name, in the layer it is in. The SDK's lookup (`findArtifact`) reads the published layer only, and a
// view or chart that was saved and never published is not in it: a build that stops between saving one and publishing its table (a publish
// the customization lock refused, a run cut off) leaves exactly that, and the same command run again would create it a second time, after
// which every later build stops on two rows of one name. So a lookup that finds nothing asks the saved layer, with the SDK's own query and
// its own refusal of two rows, sent to RetrieveUnpublishedMultiple, which answers every row:
//   GET /savedqueries?$select=savedqueryid&$filter=...                                                           the published layer
//   GET /savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid&$filter=...      the saved one
// A table this run made holds nothing an earlier run saved, so nothing more is asked for one (`madeHere`).
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublishedmultiple
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

const COLLECTION = /\/(savedqueries|savedqueryvisualizations)\?/;
const savedLayer = (transport) => Object.create(transport, {
  get: { enumerable: true, configurable: true, value: (url, ...rest) => transport.get(String(url).replace(COLLECTION, '/$1/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?'), ...rest) },
});

/**
 * The id of the `type` ('view' or 'chart') named `by.name` on the table `by.entity`, published or only saved, or null.
 * @param {object} provision - the build's provisioning SDK
 * @param {string} type
 * @param {{ name: string, entity: string }} by
 * @param {{ madeHere?: boolean }} [options] - `madeHere`: this attempt of the build created the table
 */
async function findNamedArtifact(provision, type, by, { madeHere = false } = {}) {
  const published = await familiesOf(provision).discovery.findArtifact(type, by);
  if (published || madeHere || typeof provision.withTransport !== 'function') return published;
  return familiesOf(provision.withTransport(savedLayer)).discovery.findArtifact(type, by);
}

/** Whether this attempt's data model created the table: only the answer of its own create carries a MetadataId. */
const madeByDataModel = (dataModel, logical) => Object.values((dataModel && dataModel.entities) || {}).some((t) => t && t.metadataId && t.logicalName === logical);

module.exports = { findNamedArtifact, madeByDataModel };