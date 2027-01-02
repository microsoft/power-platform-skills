'use strict';
// The creates of declared views, charts and forms that an earlier build sent and never saw done: their answer was lost, or it was a refusal although Dataverse saved
// the row. An answer says nothing about whether the row is there; only a fresh read does. So before anything of the build is written, the saved row is read under the
// id the create was sent with (`Consistency: Strong`):
//   GET /savedqueries(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid,name,fetchxml,...
//
//   - It is THIS APP'S when the store wrote the create down, with what it sent, before it left; when every column that was sent is there as it was sent, the name among
//     them, and the row is switched on (contract/sent-create.js); and when the local draft of a view or chart, where one is left, still makes that very request, so
//     nothing of it is lost. The id alone would not do: it is made from the app and the key, so a colleague's build of the same app has the same one. But where the
//     row is exactly what was sent, nothing of anybody's is written over or put live, whoever sent it. The phases then recover the create as one that was
//     acknowledged: no approval and no second send. A corrected entry is an ordinary change after that.
//   - Otherwise (it differs, cannot be read, or is not there) nothing is decided here: the phases stop or go on as they always did.
// An entry the spec no longer has asks nothing: what is exactly as it was sent is settled, and the phases say what stays pending.
// A record an older version left does not say what was sent. For a view or chart its local draft does; for a form nothing does.
// Loaded only for a build whose store holds such a create. See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
const { FAMILIES, columnsOf, selectOf, differencesOf } = require('../../contract/sent-create.js');
const { canonicalJson, normalizeGuid } = require('../../contract/canonical.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { entryOf } = require('./refused-creates.js');

const ROW_MISSING = '0x80040217'; // "<table> With Id = <id> Does Not Exist"
// The phase that goes on from such a create: a run without it leaves the create as it is, and holds its table as ever.
const PHASE_OF = { view: 'views', chart: 'charts', form: 'forms' };

// What the local copy of a view or chart at the create's id would send: { columns, pending } | {} where there is none to lose | { changed: true } where it holds
// edits, or cannot be read.
async function draftOf(run, { family, root }) {
  if (family === 'form' || !run.stable) return {};
  try {
    const local = await require('../../managed/creates-local.js').readLocalCreateState(run.provision, family, root.id);
    if (local.state === 'fresh' || (local.state === 'synced' && !local.dirty)) return {};
    if (local.state !== 'pending') return { changed: true };
    return { columns: columnsOf(family, await run.stable.requestOf(family, root.id, local.draft), root.id), pending: true };
  } catch { return { changed: true }; }
}

// The saved row: { row } | { absent: true }, which the answer must say itself, a proxy's 404 does not | { unread: why }.
async function rowOf(client, { family, root }, names) {
  const { set, id } = FAMILIES[family];
  let res;
  try { res = await client.get(`/${set}(${root.id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=${names.join(',')}`, { headers: { Consistency: 'Strong' } }); } catch { return { unread: 'no answer' }; }
  const { status, body } = res || {};
  const error = body && (body.error || body.Error);
  if (status === 200 && body && !error && normalizeGuid(body[id]) === normalizeGuid(root.id)) return { row: body };
  if (status === 404 && error && String(error.code).toLowerCase() === ROW_MISSING) return { absent: true };
  return { unread: `HTTP ${status}` };
}

/**
 * Settle every open create of `saved` (the store's savedCreates, managed/sent-creates.js) whose row a fresh read shows exactly as it was sent, before the build writes anything.
 * @param {object} run the attempt's shared state (run.js)
 * @param {{ openCreates: Function, acknowledgeSavedCreate: Function, releaseSavedCreate: Function }} saved
 */
async function lookAtSentCreates(run, saved) {
  const { spec, provision, opts } = run;
  const client = requestClientOf(provision);
  if (!client) return;
  for (const attempt of saved.openCreates().filter(({ family }) => run.has(PHASE_OF[family]))) {
    const { family, key, root } = attempt;
    const draft = await draftOf(run, attempt);
    const columns = attempt.sentCreate || draft.columns || null;
    if (!columns || draft.changed || (draft.pending && canonicalJson(draft.columns) !== canonicalJson(columns))) continue;
    const { row } = await rowOf(client, attempt, selectOf(family, columns));
    if (!row || differencesOf(family, columns, row).length) continue;
    if (family === 'form' && !entryOf(spec, attempt).entry) {
      // No phase settles a form the spec no longer has (a view and a chart are: creates-stable-build.js recoverUndeclared), and nothing of it is owed: it is there, whole.
      saved.releaseSavedCreate(attempt);
      if (typeof opts.warn === 'function') opts.warn(`declared form "${key}": an earlier build made it, and it is in Dataverse as it was sent. The App Spec no longer has it, so the build leaves it as it is.`);
      continue;
    }
    // The draft is the row now, so the copy is read again over it, before the store says so: a run that ends in between finds the same again.
    if (draft.pending) await familiesOf(provision).session.fetchArtifact(family, root.id, { overwrite: true });
    saved.acknowledgeSavedCreate(attempt);
  }
}

module.exports = { lookAtSentCreates };
