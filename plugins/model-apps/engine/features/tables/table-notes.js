'use strict';
// Notes on a table whose App Spec asks for them (`hasNotes: true`): the Timeline of its forms takes notes only when the table has them.
//
// The SDK's create asks for them, and Dataverse drops that without a word when the same create asks for no activities (measured live:
// `HasNotes: true` beside `HasActivities: false` reads back false, a minute later too). What turns them on is an update of the finished
// definition. Metadata is replaced, not patched, so the whole definition is read, and sent back with the one member changed:
//   GET /EntityDefinitions(LogicalName='new_ticket')   ->  { "@odata.context": "...", "MetadataId": "<id>", "HasNotes": false, "DisplayName": {...}, ... }
//   PUT /EntityDefinitions(<id>)                          MSCRM.MergeLabels: true, which keeps the labels in the languages the body does not name
// The Timeline shows at once, before any publish (measured live).
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-update-entity-definitions-using-web-api#update-table-definitions
//
// Notes can never be turned off again, so the build turns them on only where the App Spec asks, and only on a table that is its own: one this
// run made, or one an earlier build made (2.32.0 and older left them off). Any other table is named, and its owner decides.
const { odataLit, odataFilterLiteral } = require('../../contract/odata.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { isRestrictedSolution } = require('../../managed/system-solutions.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { refusal, serviceFailure } = require('../../transport/retry-policy.js');

const asksForNotes = (entity) => !!entity && entity.hasNotes === true;
const notesStepLabel = (entity) => `notes ${entity.schemaName}`;
const tablePath = (logical, select) => `/EntityDefinitions(LogicalName='${odataLit(logical)}')${select ? `?$select=${select}` : ''}`;
const BY_HAND = "Turn on 'Enable attachments (including notes and files)' in the table's properties in Power Apps if you want them; they can never be turned off again. Until then the Timeline takes no notes.";

/** The body of a 200 answer, or a failure that says what was asked. */
async function bodyOf(what, send) {
  const res = await send();
  if (res && res.status >= 200 && res.status < 300 && res.body && typeof res.body === 'object') return res.body;
  const error = res && res.body && res.body.error;
  const words = (error && error.message) || `HTTP ${res && res.status}`;
  throw serviceFailure(`could not read ${what} (${words})`, { status: res && res.status, words, answered: error });
}

/** Whether the table has notes: true or false, or undefined when that could not be read. One scalar read, without labels. */
async function readTableNotes(provision, logical) {
  const client = requestClientOf(provision);
  if (!client || typeof client.get !== 'function') return undefined;
  try {
    const { HasNotes } = await bodyOf('the table', () => client.get(tablePath(logical, 'HasNotes')));
    return typeof HasNotes === 'boolean' ? HasNotes : undefined;
  } catch { return undefined; }
}

/**
 * Whether an earlier build of this app made the table. A build makes its tables inside the app's solution, which then holds them with all their
 * parts (`rootcomponentbehavior` 0) and is older than they are; a table that was there is held, if at all, without them (1 or 2) once a build adds a
 * column to it. A table somebody put into the solution whole is told by its age. Component type 1 is a table:
 * https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent
 */
async function madeByEarlierBuild(client, spec, entity, seen, solutionOf) {
  if (entity.existing === true || seen.IsManaged !== false || seen.IsCustomEntity !== true) return false;
  const solution = await solutionOf();
  if (!solution || !(Date.parse(seen.CreatedOn) >= Date.parse(solution.createdon))) return false;
  const held = await bodyOf('what the solution holds', () => client.get(`/solutioncomponents?$select=rootcomponentbehavior&$filter=_solutionid_value eq ${odataGuid(solution.solutionid)} and componenttype eq 1 and objectid eq ${odataGuid(seen.MetadataId)}`));
  return Array.isArray(held.value) && held.value.length === 1 && held.value[0].rootcomponentbehavior === 0;
}

async function turnOn(client, provision, logical) {
  const definition = await bodyOf('the table', () => client.get(tablePath(logical)));
  if (definition.HasNotes === true) return; // an environment that keeps what the create asked
  const body = Object.fromEntries(Object.entries(definition).filter(([key]) => !key.startsWith('@odata.')));
  const res = await client.put(`/EntityDefinitions(${odataGuid(definition.MetadataId)})`, { '@odata.type': 'Microsoft.Dynamics.CRM.EntityMetadata', ...body, HasNotes: true }, { headers: { 'MSCRM.MergeLabels': 'true' } });
  if (!res || res.status < 200 || res.status >= 300) {
    const error = res && res.body && res.body.error;
    const words = (error && error.message) || `HTTP ${res && res.status}`;
    throw serviceFailure(words, { status: res && res.status, words, answered: error });
  }
  // What the create did - a success that changed nothing - is not taken on trust a second time.
  if (await readTableNotes(provision, logical) === false) throw refusal('Dataverse accepted the change and the table still has none');
}

/**
 * One narrated step for each table that asks for notes, and none, with no request, for any other. Nothing here stops a build.
 * `unprovenTables` are the tables this attempt found, `createdTables` those the run has made in any attempt; `runBestEffort` (entity-provision.js) runs a step whose
 * failure is a warning.
 */
async function setTableNotes({ runner, provision, spec, warn, unprovenTables, createdTables, runBestEffort }) {
  const client = requestClientOf(provision);
  const made = (logical) => !unprovenTables.has(logical) || (createdTables instanceof Set && createdTables.has(logical));
  const say = (line) => { if (typeof warn === 'function') warn(line); };
  let solution;
  const solutionOf = () => {
    const name = spec.solution && spec.solution.uniqueName;
    if (!name || isRestrictedSolution(name)) return null; // a container of everything says nothing of who made a table
    solution = solution || bodyOf('the solution', () => client.get(`/solutions?$select=solutionid,createdon&$filter=uniquename eq ${odataFilterLiteral(name)}`)).then((body) => (Array.isArray(body.value) && body.value.length === 1 ? body.value[0] : null));
    return solution;
  };
  for (const entity of (spec.entities || []).filter(asksForNotes)) {
    const logical = entity.schemaName.toLowerCase();
    const label = notesStepLabel(entity);
    const leave = (why, line) => { runner.skip('data-model', `${label} (${why})`); if (line) say(line); };
    if (!made(logical)) {
      let seen;
      try { seen = await bodyOf('the table', () => client.get(tablePath(logical, 'MetadataId,HasNotes,IsManaged,IsCustomEntity,CreatedOn'))); } catch (err) {
        leave('not read \u2014 kept', `whether table ${logical} has the notes the App Spec asks for could not be read (${err.message}); nothing was changed`);
        continue;
      }
      if (seen.HasNotes === true) { leave('already on'); continue; }
      let own;
      try { own = await madeByEarlierBuild(client, spec, entity, seen, solutionOf); } catch (err) {
        leave('not changed', `the App Spec asks for notes on table ${logical}, which has none, and whether an earlier build made the table could not be told (${err.message}), so they were not turned on. ${BY_HAND}`);
        continue;
      }
      if (!own) {
        leave('there before this app \u2014 not changed', `the App Spec asks for notes on a table that has none: ${logical} was there before this app, as far as the build can tell, so it does not turn them on. ${BY_HAND}`);
        continue;
      }
    }
    await runBestEffort(runner, 'data-model', label, () => turnOn(client, provision, logical), warn, `notes could not be turned on for table ${logical}, so the Timeline takes none; the next build tries again`);
  }
}

module.exports = { asksForNotes, notesStepLabel, readTableNotes, setTableNotes };
