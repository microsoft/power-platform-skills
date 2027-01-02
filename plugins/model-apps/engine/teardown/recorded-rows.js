'use strict';
// The views, forms and dashboards of a teardown, found as the build finds them: by name, which the service compares in the signed-in user's language, or by the id the last build
// from this workspace recorded for them (state/deployed-baseline.js), where that row has another name in this language (features/stored-texts.js recordedRows).
const { readBaseline, recordedFor, namesAnother } = require('../state/deployed-baseline.js');
const { appUniqueName, missingAppParts } = require('../contract/app-unique-name.js');

/** `(step) -> target` of a run's view, form and dashboard steps: with `recorded`, what the record says of it (recordedFor), where that is something, or `unproven`, why nothing is deleted that is not found by an id the spec states. The record is read at the first of them. */
function recordedTargets({ spec, opts, url, records }) {
  let baseline;
  return (step) => {
    if (baseline === undefined) {
      // A spec that names no app has no record of one: what it lists is found by its name.
      const at = opts.workspaceDir && opts.env && !missingAppParts(spec).length ? url.parse(opts.env) : null;
      baseline = at ? readBaseline(opts.workspaceDir, { environment: at.origin, appUniqueName: appUniqueName(spec) }, records) : null;
    }
    const recorded = recordedFor(baseline, step.kind, step.target, spec);
    if (!recorded) return step.target;
    // One row for two entries: the record does not say whose it is, and a name does not either.
    if (recorded.shared) return { ...step.target, unproven: `the last build recorded one ${step.kind} for ${recorded.shared.map((name) => `'${name}'`).join(' and ')}, so which of them it is cannot be told \u2014 it is not deleted; delete it in Power Apps if it is this app's, or build the app again first` };
    // A build takes a row that was renamed in every language for the entry with the new name. A delete does not: what is recorded under another name stays.
    return { ...step.target, recorded: { id: recorded.id, others: recorded.others.map((o) => ({ ...o, always: true })) } };
  };
}

/** The views a step deletes, of the `items` its name found: the recorded one alone, as any other of the name is somebody else's; and none that is recorded under another name. */
async function viewsToDelete(sdk, { entity, name, recorded }, items) {
  const found = items.map((x) => x.id);
  const ids = namesAnother(recorded, found) ? await require('../features/stored-texts.js').recordedViews(sdk, { table: entity, name }, found, recorded) : found;
  return ids.map((id) => ({ id, name: (items.find((x) => x.id === id) || { name }).name }));
}

module.exports = { recordedTargets, viewsToDelete };
