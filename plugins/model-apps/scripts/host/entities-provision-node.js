'use strict';
// The Node side of the `entities.provision` operation (engine/operations/entities-provision.js): its environment port as
// scripts/provision-entities.js composes it for one run (engine/contract/entities-provision-ports.js) - the shared provisioning
// core (host/entity-provision.js) over the two maker SDK clients the entry made, with the entry's narration, warnings and
// provisioned-language read. The core's functions are the ones the entry destructured when it was required, and every function - the
// core's and the caller's own `emit` - is called bare, the callback with its event only, as the script called them.
//
// The test seam is the script's export's, unchanged: `deps` ({ log, emit, warn, sdk, provision, provisionedLanguages }). It is read
// as the script read it: log, emit, warn, sdk and provision once each, in that order, when the run first reaches the environment (the
// script read them just past its dry-run check, so a dry run and a refused document read none), each function falling back to a
// no-op; `provisionedLanguages` where it is handed on, for the language check and for the data model.

/**
 * @param {object} deps - { log?, emit?, warn?, sdk, provision, provisionedLanguages? }
 * @param {object} core - { provisionSolution, provisionDataModel, provisionSampleData, checkLocalizedLabelLanguages }: the entry's
 *   captures of host/entity-provision.js
 * @returns {object} the environment port
 */
function entitiesProvisionPorts(deps, { provisionSolution, provisionDataModel, provisionSampleData, checkLocalizedLabelLanguages }) {
  let taken = null;
  let identity = null; // the run's one WhoAmI, for the look before the first write and the rows' own step
  let settledRows = null; // the tables that look settled; null when the run made none, which has no such row
  const whoAmI = () => { identity = identity || require('../../engine/features/tables/unkeyed-sample-rows.js').identityReader(take().provision); return identity(); };
  const take = () => {
    if (taken) return taken;
    const log = deps.log || (() => undefined);
    const emit = deps.emit || (() => undefined);
    const warn = deps.warn || (() => undefined);
    const sdk = deps.sdk;
    const provision = deps.provision;
    taken = { log, emit, warn, sdk, provision };
    return taken;
  };
  return {
    emit: (event) => {
      const { emit } = take();
      return emit(event);
    },
    checkLocalizedLabelLanguages: (spec) => {
      take();
      return checkLocalizedLabelLanguages(spec, deps.provisionedLanguages);
    },
    checkSampleRows: async (spec) => {
      const { provision } = take();
      settledRows = new Set();
      await require('../../engine/features/tables/inactive-sample-rows.js').refuseInactiveSampleRows({ spec, provision, settled: settledRows });
      return require('../../engine/features/tables/unkeyed-sample-rows.js').decideUnkeyedSampleRows({ spec, provision, stage: 'run', bindsOf: require('../../engine/features/tables/entity-provision.js').sampleBinds(spec), whoAmI });
    },
    provisionSolution: ({ runner, solution }) => {
      const { sdk, provision } = take();
      return provisionSolution({ sdk, provision, runner, solution });
    },
    provisionDataModel: ({ runner, spec, apply, languageCode, localizedLabelsChecked }) => {
      const { sdk, provision, warn } = take();
      return provisionDataModel({
        sdk,
        provision,
        runner,
        spec,
        apply,
        languageCode,
        // Same guard as the build path: an explicit override the org has not provisioned fails here, before any write, rather than
        // half-succeeding (labels silently coerced to the base language, then a hard 400 on the first DateTime/Memo column).
        provisionedLanguages: deps.provisionedLanguages,
        localizedLabelsChecked,
        warn,
      });
    },
    provisionSampleData: async ({ runner, spec, dataModel, unkeyed }) => {
      const { sdk, provision } = take();
      if (settledRows) {
        // A table has its MetadataId only from the acknowledged answer of this run's own create of it.
        const made = (logical) => Object.values(dataModel.entities).some((t) => t && t.metadataId && t.logicalName === logical);
        await require('../../engine/features/tables/inactive-sample-rows.js').refuseInactiveSampleRows({ spec, provision, settled: settledRows, made, seeding: true, captured: dataModel.statusReasonValues });
      }
      return provisionSampleData({ sdk, provision, runner, spec, dataModel, unkeyed, whoAmI: identity ? whoAmI : Object.assign(() => whoAmI(), { sends: true }) });
    },
  };
}

module.exports = { entitiesProvisionPorts };
