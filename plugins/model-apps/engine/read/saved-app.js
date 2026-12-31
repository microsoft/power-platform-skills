'use strict';
// One app of an environment, found by the word a person has for it - its id, its unique name or its display name - in the SAVED layer, so that an
// app its maker saved and never published is found too (read/app-identity.js, the command line's lookup, reads the published layer). For a
// hosted engine (operations/app-list-hosted.js).
//
// An id is only an id. Any other word is a unique name first; only when a whole answer has no app of that name is it a display name, which is
// not unique. The search never chooses: two apps are 'ambiguous', with what tells them apart, and an answer that is not whole never proves
// that there is one app or none - it is 'undecided', unless it already shows two. A pending edit makes the platform answer one app with both of
// its layers, so rows are counted by app, not one by one.
//
// The published layer is asked the same questions only once every answer of the saved one was whole and had no such app. It can so add an app the
// saved layer did not show, and never settle what the saved layer left open.

const { dashboardNameKey } = require('../contract/app-spec.js');
const { navigationHolds, NO_TABLE_FINDING } = require('../contract/app-navigation.js');
const { describeApp, deletedBetweenReads } = require('../features/app/app-list.js');
const { goesOn, runEnded } = require('../features/tables/sample-row-reads.js');
const { nextPageOf } = require('../transport/data-plan-reads.js');
const { lookupsOf, lookupPath, publishedPath, GUID } = require('../transport/app-find-reads.js');

const MAX_PAGES = 20;
const MAX_CANDIDATES = 50; // shown of an ambiguous name; `count` is of all that were read
const lower = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
const whyOf = (status) => (status === 401 || status === 403 ? 'forbidden' : status >= 200 && status < 300 ? 'partial' : 'failed');

// The rows of one lookup, page after page: { rows, complete, why }. `complete` only when its last page was read; else `why` says what stopped it,
// and `rows` are those read till then, which may already show two apps:
//   forbidden, failed   a page was refused (401, 403), or failed in another way
//   partial             a page is no list, or its link is not the next page of this lookup (data-plan-reads.js nextPageOf), goes round, or is one
//                       the session would refuse - which is not followed, since following it would end the run
//   limit               there are more pages than a search reads
async function rowsOf(dataverse, path) {
  const chain = dataverse.chain();
  const first = chain.apiUrl(path);
  const followed = new Set();
  const rows = [];
  const stopped = (why) => ({ rows, complete: false, why });
  try {
    let link;
    for (let page = 1; ; page += 1) {
      let answer;
      try {
        answer = page === 1 ? await chain.get(path) : await chain.getAbsolute(link);
      } catch (thrown) {
        if (runEnded(thrown)) throw thrown; // a cancellation says nothing about the app
        return stopped(whyOf(thrown && thrown.statusCode));
      }
      const body = answer && answer.status === 200 ? answer.body : null;
      if (!body || !Array.isArray(body.value)) return stopped(whyOf(answer && answer.status));
      rows.push(...body.value);
      link = body['@odata.nextLink'];
      if (link === undefined) return goesOn(body) ? stopped('partial') : { rows, complete: true, why: null };
      const next = nextPageOf(first, link);
      if (next === null || followed.has(next) || chain.refusalOf(link) !== null) return stopped('partial');
      if (page === MAX_PAGES) return stopped('limit');
      followed.add(next);
    }
  } finally {
    chain.release();
  }
}

// Whether a row is what was asked for. The service compares names by its collation (letter case, most accents and trailing spaces aside), which
// the fold follows. A row the service answered and the fold does not know is not left out in silence: it could be the second app of that name.
const carries = {
  id: (row, reference) => lower(row.appmoduleid) === lower(reference),
  uniqueName: (row, reference) => typeof row.uniquename === 'string' && dashboardNameKey(row.uniquename) === dashboardNameKey(reference),
  displayName: (row, reference) => typeof row.name === 'string' && dashboardNameKey(row.name) === dashboardNameKey(reference),
};

// Whether the app has a published row: true, false, or null when that could not be read. It is told beside the app and decides nothing.
async function publishedOf(dataverse, id) {
  let answer;
  try {
    answer = await dataverse.get(publishedPath(id));
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return null;
  }
  const rows = answer && answer.status === 200 && answer.body ? answer.body.value : null;
  if (!Array.isArray(rows) || goesOn(answer.body) || !rows.every((row) => row && lower(row.appmoduleid) === id)) return null;
  return rows.length > 0;
}

// One lookup in one layer: 'ambiguous', 'undecided', one app as { id, rows }, or null for a whole answer without one.
async function lookUp(dataverse, layer, by, reference) {
  const read = await rowsOf(dataverse, lookupPath(layer, by, reference));
  const apps = new Map();
  let known = true;
  for (const row of read.rows) {
    const id = row === null || typeof row !== 'object' ? '' : lower(row.appmoduleid);
    if (!GUID.test(id) || !carries[by](row, reference)) known = false;
    else apps.set(id, [...(apps.get(id) || []), row]);
  }
  const complete = read.complete && known;
  if (apps.size > 1) return { status: 'ambiguous', matchedBy: by, count: apps.size, complete, candidates: [...apps].slice(0, MAX_CANDIDATES).map(([id, rows]) => namesOf(id, rows)) };
  if (!complete) return { status: 'undecided', why: read.why || 'partial' };
  const [found] = apps;
  return found ? { id: found[0], rows: found[1] } : null;
}
const namesOf = (id, rows) => { const { name, uniqueName } = describeApp(id, rows, new Set()); return { id, name, uniqueName }; };

/**
 * The app `reference` names, over a read session's Dataverse client. One of:
 *   { status: 'found', matchedBy, app: { id, name, uniqueName, published?, unpublishedChanges? } }   a state that could not be read is not there
 *   { status: 'none' }                                       every answer was whole, and none has it
 *   { status: 'ambiguous', matchedBy, count, complete, candidates: [{ id, name, uniqueName }] }
 *   { status: 'undecided', why }                             forbidden, failed, partial, limit (rowsOf), or
 *                                                            changed: the app was deleted between the search and the read of its published row
 */
async function findSavedApp(dataverse, reference) {
  for (const layer of ['saved', 'published']) {
    for (const by of lookupsOf(reference)) {
      const match = await lookUp(dataverse, layer, by, reference);
      if (match === null) continue;
      if (match.status) return match;
      const { id, rows } = match;
      if (layer === 'published') return { status: 'found', matchedBy: by, app: { ...namesOf(id, rows), published: true } };
      const published = await publishedOf(dataverse, id);
      const app = describeApp(id, rows, new Set(published ? [id] : []));
      if (published === false && deletedBetweenReads(app)) return { status: 'undecided', why: 'changed' };
      return { status: 'found', matchedBy: by, app: { ...namesOf(id, rows), ...(published === null ? {} : { published }), ...(app.unpublishedChanges === null ? {} : { unpublishedChanges: app.unpublishedChanges }) } };
    }
  }
  return { status: 'none' };
}

/**
 * Whether a spec read back from an app is an EMPTY SHELL: an app its maker just created, with no table and nothing in its navigation. The validator
 * refuses such a spec, for exactly that, since nothing can be built from it; tables can still be added to it, so a read of it is good. Only when
 * the validator finds nothing else: with any other finding beside it, the spec is not valid for another reason, which must not be hidden.
 * @param {object} spec the spec as read
 * @param {{ ok: boolean, errors?: string[] }} validation the validator's answer for it
 */
function isEmptyShell(spec, validation) {
  return validation.ok === false && Array.isArray(validation.errors) && validation.errors.length > 0 && validation.errors.every((error) => error === NO_TABLE_FINDING)
    && !(Array.isArray(spec.entities) && spec.entities.length > 0) && navigationHolds(spec).entries === 0;
}

module.exports = { findSavedApp, isEmptyShell, MAX_PAGES, MAX_CANDIDATES };
