'use strict';
// The ports of the `entities.provision` operation (engine/operations/entities-provision.js), by port and method: data only, so the
// descriptor reads them without loading the run (engine/features/tables/entities-provision.js, which takes the same lists).
//   environment - the platform, as the host holds it (the one port: the Node host binds an operation's methods on its environment):
//     emit(event) - one step's narration ({ phase, status, label, n, total }), as the runner makes it;
//     checkLocalizedLabelLanguages(spec) - refuses (throws) a label in a language the organization has not provisioned, before
//       anything is written; an unreadable language list does not stop the run;
//     checkSampleRows(spec) - stops on a row to add with an inactive status reason (engine/features/tables/inactive-sample-rows.js), then says
//       which tables' sample rows without a key this run adds (engine/features/tables/unkeyed-sample-rows.js),
//       asked before anything is written; answers what provisionSampleData takes as `unkeyed`. Needed only by a run whose sample rows
//       include some without a key, two that state one id, or some with an inactive status reason (ENTITIES_PROVISION_ROW_CHECK, apart): a host that lacks it does every other run;
//     provisionSolution({ runner, solution }) - the publisher and the solution;
//     provisionDataModel({ runner, spec, apply, languageCode, localizedLabelsChecked }) - tables, columns, choices, keys and
//       relationships; answers the data model ({ entities, columns, relationships }) the result is assembled from;
//     provisionSampleData({ runner, spec, dataModel, unkeyed }) - the sample rows; answers { records }.
//   The host's methods are the shared provisioning core (scripts/host/entity-provision.js) over its two maker SDK clients.
const ENTITIES_PROVISION_PORTS = Object.freeze({
  environment: Object.freeze(['emit', 'checkLocalizedLabelLanguages', 'provisionSolution', 'provisionDataModel', 'provisionSampleData']),
});

const ENTITIES_PROVISION_ROW_CHECK = Object.freeze({ environment: Object.freeze(['checkSampleRows']) });

module.exports = { ENTITIES_PROVISION_PORTS, ENTITIES_PROVISION_ROW_CHECK };
