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
//   - It DIFFERS: the build stops, says in what, and asks once. The approval counts for exactly the row that was shown (`shownRow` in the store): the row is then
//     taken over as it is, and what the spec says otherwise is compared with it as with any row the spec did not make.
//   - It is NOT THERE: as before (refused-creates.js lets a refused create go, and a lost one keeps its protection).
//   - It CANNOT BE READ: the build stops, with everything kept.
// An entry the spec no longer has asks nothing: what is exactly as it was sent is settled, and the phases say what stays pending.
// A record an older version left does not say what was sent. For a view or chart its local draft does; for a form nothing does, so it asks.
// Loaded only for a build whose store holds such a create. See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
const { FAMILIES, columnsOf, selectOf, differencesOf } = require('../../contract/sent-create.js');
const { canonicalJson, normalizeGuid } = require('../../contract/canonical.js');
const { isApproved, localCopyFile } = require('../../contract/declared-reconcile.js');
const { authorizeFlag } = require('../../contract/cli-failure.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { refusal } = require('../../transport/retry-policy.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { sha256 } = require('../../support/hash.js');
const { entryOf } = require('./refused-creates.js');

const ROW_MISSING = '0x80040217'; // "<table> With Id = <id> Does Not Exist"
// What to read of a form an older version left no record of: what its create always sends.
const UNRECORDED = { form: ['name', 'description', 'type', 'objecttypecode', 'formxml'], view: ['name', 'description', 'fetchxml', 'layoutxml'], chart: ['name', 'description', 'datadescription', 'presentationdescription'] };
// The phase that goes on from such a create: a run without it leaves the create as it is, and holds its table as ever.
const PHASE_OF = { view: 'views', chart: 'charts', form: 'forms' };
// The columns as a maker knows them.
const WORDS = {
  isdefault: 'whether it is the default', returnedtypecode: 'its table', querytype: 'its type', objecttypecode: 'its table', primaryentitytypecode: 'its table', type: 'its type',
  fetchxml: 'the columns, the filter or the sorting', layoutxml: 'the order or the width of the columns', formxml: 'the layout', description: 'the description',
  datadescription: 'the data', presentationdescription: 'the look', statecode: 'it is deactivated', formactivationstate: 'it is deactivated',
};
const quoted = (text) => JSON.stringify(String(text === undefined || text === null ? '' : text));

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
 * Settle every open create of `saved` (the store's savedCreates, managed/sent-creates.js) whose row a fresh read shows, before the build writes anything.
 * @param {object} run the attempt's shared state (run.js). `run.featureCtx.savedForms` then answers the id of a form that was taken over, by its key
 * @param {{ openCreates: Function, acknowledgeSavedCreate: Function, releaseSavedCreate: Function }} saved
 */
async function lookAtSentCreates(run, saved) {
  const { spec, provision, opts, featureCtx } = run;
  const client = requestClientOf(provision);
  if (!client) return;
  featureCtx.savedForms = new Map();
  const stops = [];
  const takeCopy = (family, id) => familiesOf(provision).session.fetchArtifact(family, id, { overwrite: true });
  for (const attempt of saved.openCreates().filter(({ family }) => run.has(PHASE_OF[family]))) {
    const { family, key, root } = attempt;
    const draft = await draftOf(run, attempt);
    const columns = attempt.sentCreate || draft.columns || null;
    const names = columns ? selectOf(family, columns) : [FAMILIES[family].id, ...UNRECORDED[family], ...(FAMILIES[family].active ? [FAMILIES[family].active[0]] : [])];
    const { row, absent, unread } = await rowOf(client, attempt, names);
    if (absent) continue;
    const declared = Boolean(entryOf(spec, attempt).entry);
    const what = `declared ${family} "${key}"`;
    const stop = (message) => { if (declared) stops.push({ key, label: what, code: 'create-completion-required', message: `${what}: ${message}` }); };
    if (unread) {
      stop(`an earlier build sent its create and never saw it done, and whether it is there could not be read now (${unread}). Run the same command again`);
      continue;
    }
    if (draft.changed || (draft.pending && canonicalJson(draft.columns) !== canonicalJson(columns))) {
      stop(`it is in Dataverse, and its local copy holds something else than what was sent, which a build never throws away. Put anything you want to keep of it into the App Spec, delete the file ${localCopyFile(opts.workspaceDir, family, root.id)}, then run the same command again`);
      continue;
    }
    const differs = columns ? differencesOf(family, columns, row) : null;
    if (differs && !differs.length && !declared && family === 'form') {
      // No phase settles a form the spec no longer has (a view and a chart are: creates-stable-build.js recoverUndeclared), and nothing of it is owed: it is there, whole.
      saved.releaseSavedCreate(attempt);
      if (typeof opts.warn === 'function') opts.warn(`${what}: an earlier build made it, and it is in Dataverse as it was sent. The App Spec no longer has it, so the build leaves it as it is.`);
      continue;
    }
    if (differs && !differs.length) {
      // The draft is the row now, so the copy is read again over it, before the store says so: a run that ends in between finds the same again.
      if (draft.pending) await takeCopy(family, root.id);
      saved.acknowledgeSavedCreate(attempt);
      continue;
    }
    if (!declared) continue;
    const shownRow = sha256(canonicalJson(Object.fromEntries(names.map((name) => [name, row[name] === undefined ? null : row[name]]))));
    if (attempt.shownRow === shownRow && isApproved(featureCtx.authorizedAdoption, family, key)) {
      if (draft.pending) await takeCopy(family, root.id);
      saved.releaseSavedCreate(attempt);
      if (family === 'form') featureCtx.savedForms.set(key, root.id);
      continue;
    }
    saved.noteShownRow(attempt, shownRow);
    const now = differs ? `but not as it was sent. What differs: ${differs.map((name) => (name === 'name' ? `the name, now ${quoted(row.name)}` : WORDS[name] || name)).join('; ')}`
      : `under the name ${quoted(row.name)}, and the version that sent it did not write down what it sent`;
    stop(`an earlier build sent its create and never saw it done. It is in Dataverse, ${now}. Somebody may have changed it since; Power Apps also rewrites some of it when it is saved there. Look at it in Power Apps, and publish there what was changed, or undo it. To go on with it as it is then, run the same command again with ${authorizeFlag(`adopt:${family}:${key}`)}: what the App Spec says otherwise is then compared with it as with any ${family} the build did not make. If it is changed again, the build shows it again`);
  }
  if (!stops.length) return;
  const message = `${stops.map((s) => s.message).join('. ')}. Nothing was written in the environment`;
  throw run.managedStop('preflight', stops.map((s) => s.label).join(', '), 'create-completion-required', {
    cause: Object.assign(refusal(message, { code: 'create-completion-required' }), { orderedSteps: true }), ...(stops.length > 1 ? { findings: stops } : {}),
  });
}

module.exports = { lookAtSentCreates };
