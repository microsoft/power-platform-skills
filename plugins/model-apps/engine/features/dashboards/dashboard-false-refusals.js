'use strict';

// dashboard-false-refusals.js - a dashboard an earlier release refused, or its maker then chose to keep, over captions the service had added to it
// in another language (engine/features/forms/dashboard-create-projection.js says which). Loaded only for such an entry of the record
// (dashboard-plain-publication.js recoverOne), so no other build pays for it.

const { readSystemFormPublication } = require('../../managed/systemform-published.js');
const { savedDashboardLanguage, isPublishedIn, captionedByService } = require('../forms/dashboard-create-projection.js');

/**
 * Both layers of the entry's dashboard when it was refused without cause - the saved one is what the create sent, and shows such a caption - as
 * { read, published }; else null, a failed read included: what was decided about the entry stands. This is the one proof: nothing is read again.
 */
async function falselyRefused(dataverse, e) {
  try {
    const read = await readSystemFormPublication(dataverse, e.id, { rootFields: true, tablet: e.tablet });
    const language = savedDashboardLanguage(read.saved, e);
    return language !== null && captionedByService(read.saved.formxml, language) ? { read, published: isPublishedIn(read, language) } : null;
  } catch { return null; }
}

/**
 * The one thing a dashboard the maker kept can still lack: its place in the solution. Answers '' once it is there, else why it is not. Nothing else
 * is ever sent for it: no publish, no create.
 */
async function joinSolution(e, { members, add }) {
  try {
    const set = await members([e.id]);
    if (!set.has(e.id)) await add(e.id);
    return '';
  } catch (err) { return (err && err.message) || String(err); }
}

module.exports = { falselyRefused, joinSolution };