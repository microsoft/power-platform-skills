'use strict';
// The views and forms of a teardown, found as the build finds them: by name, which the service compares in the signed-in user's language, or by the id the last build
// from this workspace recorded for them (state/deployed-baseline.js), where that row has another name in this language (features/stored-texts.js recordedRow).
const { readBaseline, recordedIdOf } = require('../state/deployed-baseline.js');
const { appUniqueName, missingAppParts } = require('../contract/app-unique-name.js');

/** `(step) -> target` of a run's view and form steps: with `recorded`, its recorded id, where there is one. The record is read at the first of them. */
function recordedTargets({ spec, opts, url, records }) {
  let baseline;
  return (step) => {
    if (baseline === undefined) {
      // A spec that names no app has no record of one: what it lists is found by its name.
      const at = opts.workspaceDir && opts.env && !missingAppParts(spec).length ? url.parse(opts.env) : null;
      baseline = at ? readBaseline(opts.workspaceDir, { environment: at.origin, appUniqueName: appUniqueName(spec) }, records) : null;
    }
    const recorded = recordedIdOf(baseline, step.kind, step.target, spec);
    return recorded ? { ...step.target, recorded } : step.target;
  };
}

/** The views a step deletes, of the `items` its name found: the recorded one alone where that is another row, as a view of the spec's name is then somebody else's. */
async function viewsToDelete(sdk, { entity, name, recorded }, items) {
  const bare = (id) => String(id || '').replace(/[{}]/g, '').toLowerCase();
  const id = recorded && !items.some((x) => bare(x.id) === bare(recorded)) ? await require('../features/stored-texts.js').recordedView(sdk, { table: entity, name }, null, recorded) : null;
  return id ? [{ id, name }] : items.map((x) => ({ id: x.id, name: x.name }));
}

module.exports = { recordedTargets, viewsToDelete };
