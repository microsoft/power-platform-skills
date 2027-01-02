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
//     acknowledged: no approval and no second send. A corrected entry is an ordinary change after that. This is a look and no answer, so the read that proves the create
//     compares the row again, and what is published is the row it compared (managed/sent-creates.js exactRead).
//   - It DIFFERS, or the store does not say what was sent (a version before this one left it): the build stops, says in what, and asks once. A local draft is no proof of what
//     was sent: it can be changed like the row. The approval counts for exactly the row that was shown (`shownRow` in the store), by its id and its content, asked again right
//     before anything is prepared for it. The create keeps its place until the take-over of that very row is committed. What the spec says otherwise is then compared with it
//     as with any row the spec did not make.
//   - The entry NAMES ANOTHER ROW by then: a new question, which no approval of this one answers. The build stops.
//   - It is NOT THERE: as before (refused-creates.js lets a refused create go, and a lost one keeps its protection).
//   - It CANNOT BE READ: the build stops, with everything kept.
// An entry the spec no longer has asks nothing: what is exactly as it was sent is settled, and the phases say what stays pending.
// Loaded only for a build whose store holds such a create. See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
const { FAMILIES, columnsOf, selectOf, differencesOf, shownOf, namedInstead } = require('../../contract/sent-create.js');
const { canonicalJson, normalizeGuid } = require('../../contract/canonical.js');
const { isApproved, approvalIdIn, localCopyFile } = require('../../contract/declared-reconcile.js');
const { authorizeFlag } = require('../../contract/cli-failure.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { refusal } = require('../../transport/retry-policy.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { CHANGED_SINCE } = require('../../managed/sent-creates.js');
const { entryOf } = require('./refused-creates.js');

const ROW_MISSING = '0x80040217'; // "<table> With Id = <id> Does Not Exist"
// What to read of a row whose create an older version left no record of: what a create always sends.
const UNRECORDED = Object.fromEntries(Object.entries({
  view: ['description', 'fetchxml', 'isdefault', 'layoutxml', 'name', 'querytype', 'returnedtypecode'],
  chart: ['charttype', 'datadescription', 'description', 'isdefault', 'name', 'presentationdescription', 'primaryentitytypecode'],
  form: ['description', 'formxml', 'name', 'objecttypecode', 'type'],
}).map(([family, names]) => [family, Object.fromEntries(names.map((name) => [name, null]))]));
// The phase that goes on from such a create: a run without it leaves the create as it is, and holds its table as ever.
const PHASE_OF = { view: 'views', chart: 'charts', form: 'forms' };
// The columns as a maker knows them.
const WORDS = {
  charttype: 'its type', isdefault: 'whether it is the default', returnedtypecode: 'its table', querytype: 'its type', objecttypecode: 'its table', primaryentitytypecode: 'its table', type: 'its type',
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
 * @param {object} run the attempt's shared state (run.js). `run.featureCtx.takeOver` then answers, by `<family>:<key>`, what was approved to be taken over (common.js takeOverOf)
 * @param {{ putBack: Function, openCreates: Function, acknowledgeSavedCreate: Function, noteShownRow: Function, releaseSavedCreate: Function }} saved
 */
async function lookAtSentCreates(run, saved) {
  const { spec, provision, opts, featureCtx } = run;
  const client = requestClientOf(provision);
  if (!client) return;
  saved.putBack();
  featureCtx.takeOver = new Map();
  const stops = [];
  const takeCopy = (family, id) => familiesOf(provision).session.fetchArtifact(family, id, { overwrite: true });
  for (const attempt of saved.openCreates().filter(({ family }) => run.has(PHASE_OF[family]))) {
    const { family, key, root } = attempt;
    const sent = attempt.sentCreate || null;
    const names = selectOf(family, sent || UNRECORDED[family]);
    const { row, absent, unread } = await rowOf(client, attempt, names);
    if (absent) continue;
    const { entry } = entryOf(spec, attempt);
    const declared = Boolean(entry);
    const what = `declared ${family} "${key}"`;
    const stop = (message) => { if (declared) stops.push({ key, label: what, code: 'create-completion-required', message: `${what}: ${message}` }); };
    if (unread) {
      stop(`an earlier build sent its create and never saw it done, and whether it is there could not be read now (${unread}). Run the same command again`);
      continue;
    }
    const other = namedInstead(family, entry, root.id);
    if (other) {
      stop(`an earlier build sent its create as ${root.id} and never saw it done. It is in Dataverse, and the App Spec now names another ${family} for this entry, ${other}. Neither is touched: an approval counts for one ${family} only. To go on with the one that build made, take that id out of the entry; to use the other one, give it an entry of its own`);
      continue;
    }
    const draft = await draftOf(run, attempt);
    // Nothing of a draft is lost where it would still send what was sent, or, where nobody wrote that down, where it is what is there.
    const kept = draft.pending && (sent ? canonicalJson(draft.columns) === canonicalJson(sent) : Boolean(draft.columns) && !differencesOf(family, draft.columns, row).length);
    if (draft.changed || (draft.pending && !kept)) {
      stop(`it is in Dataverse, and its local copy holds something else than what ${sent ? 'was sent' : 'is there'}, which a build never throws away. Put anything you want to keep of it into the App Spec, delete the file ${localCopyFile(opts.workspaceDir, family, root.id)}, then run the same command again`);
      continue;
    }
    const differs = sent ? differencesOf(family, sent, row) : null;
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
    const shownRow = shownOf(names, row);
    if (attempt.shownRow === shownRow && isApproved(featureCtx.authorizedAdoption, family, key)) {
      if (draft.pending) await takeCopy(family, root.id);
      const matches = (now) => shownOf(names, now) === shownRow;
      featureCtx.takeOver.set(`${family}:${key}`, {
        token: attempt.token, id: root.id, names, matches,
        still: async () => { const now = await rowOf(client, attempt, names); if (!now.row || !matches(now.row)) throw refusal(`${what}: ${CHANGED_SINCE}`, { code: 'create-completion-required' }); },
      });
      continue;
    }
    saved.noteShownRow(attempt, shownRow);
    const now = differs ? `but not as it was sent. What differs: ${differs.map((name) => (name === 'name' ? `the name, now ${quoted(row.name)}` : WORDS[name] || name)).join('; ')}`
      : `under the name ${quoted(row.name)}, and the version that sent it did not write down what it sent`;
    stop(`an earlier build sent its create and never saw it done. It is in Dataverse, ${now}. Somebody may have changed it since; Power Apps also rewrites some of it when it is saved there. Look at it in Power Apps, and publish there what was changed, or undo it. To go on with it as it is then, run the same command again with ${authorizeFlag(`adopt:${family}:${approvalIdIn(spec, family, key)}`)}: what the App Spec says otherwise is then compared with it as with any ${family} the build did not make. If it is changed again, the build shows it again`);
  }
  if (!stops.length) return;
  const message = `${stops.map((s) => s.message).join('. ')}. Nothing was written in the environment`;
  throw run.managedStop('preflight', stops.map((s) => s.label).join(', '), 'create-completion-required', {
    cause: Object.assign(refusal(message, { code: 'create-completion-required' }), { orderedSteps: true }), ...(stops.length > 1 ? { findings: stops } : {}),
  });
}

module.exports = { lookAtSentCreates };
