'use strict';
// The current-membership check of the explicit managed download (--include-managed): the host-free half of
// scripts/host/managed-restore-report.js, which keeps what needs the host (the binding store's bytes and their fingerprint)
// and re-exports this. It reads only through the SDK it is handed, so it runs unchanged where the engine runs.
const { createSolutionMembership } = require('./membership.js');
const { tableRefs } = require('./app-components.js');
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

/**
 * The current-membership check a restore makes before it accepts a row: the store proves the build created the row in the app's
 * solution once, not that the solution still holds it (a maker can remove it, or turn the table into a shell). Answers a function
 * `(componentId, componentType, table) => null | 'not-in-solution' | 'membership-unknown'`: null when the solution is proven to hold
 * the row now, by a component row of its own or by its table held with ALL its subcomponents (`rootcomponentbehavior` 0; a table held
 * as a shell or without subcomponents does not carry its views and charts). It reuses the build's own reader (engine/managed/membership.js)
 * so the restore accepts exactly what a build would count as a member, reads the solution once per family restore, and sends nothing:
 * a restore never repairs membership. A read that fails, a solution that cannot prove membership, or a table whose MetadataId cannot
 * be resolved answers 'membership-unknown', never 'not-in-solution', and never acceptance.
 */
function solutionMembershipCheck({ sdk, solutionUniqueName, componentTypes }) {
  const resolveTableId = async (logical) => (await tableRefs(requestClientOf(sdk), [logical])).get(String(logical).toLowerCase()).metadataId;
  const membership = createSolutionMembership({ read: sdk, solutionUniqueName, componentTypes, resolveTableId });
  return async (componentId, componentType, table) => {
    const status = await membership.status(componentId, componentType, { table });
    if (status === 'held') return null;
    return status === 'absent' ? 'not-in-solution' : 'membership-unknown';
  };
}

module.exports = { solutionMembershipCheck };
