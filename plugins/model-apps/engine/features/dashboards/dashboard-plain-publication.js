'use strict';
// dashboard-plain-publication.js - the create, publication and solution membership of a dashboard the build makes on the plain path (one the
// spec does not declare under `reconcile: "declared"`), licensed by the record of it (dashboard-create-journal.js), and the recovery of one an
// interrupted build left (the older creation record, dashboard-creation-records.js).
//
// Why a publish at all. After a create the published layer of a type-0 dashboard was seen to differ from the saved one for a minute or more
// (live-verified: its captions showed the table's plural name, not what the create sent) until a dashboard publish. A verify inside that window
// reports the dashboard as not published, so the build reads both layers of each dashboard IT created and, when they differ, publishes that one
// dashboard (PublishXml), then reads it back. A create whose published layer already reads as the saved one sends nothing.
//
// The licence. Only the record licenses a publish or an add - never the look of the layers, solution membership or a name:
//   - the record entry is written, read back and verified BEFORE the create leaves (the create pin of the publication barrier calls `prepare` with
//     the body the transport is about to send). No complete entry => the create is not sent: no gate, a body that cannot be projected, a full or
//     unreadable record, a write that failed or cannot be verified;
//   - the pin lets exactly ONE physical create through and is told what the transport answered (publication-barrier.js `onAnswer`). The
//     classification reads that answer, never what a client retry or the SDK made of it: a definite refusal retires the entry; 412 0x80040237
//     to the sole create holds the name (`occupied`); an answer naming another id holds both (`rekey`); anything lost, throttled without a
//     proven refusal, or a 2xx without the id is `unknown`, and the saved layer decides;
//   - no create is ever sent again for an id (its layout ids are minted inside the bundled SDK, so it cannot be repeated byte for byte), and no
//     dashboard is ever deleted: a refused or unconfirmed add keeps the row and its entry, and a later build checks membership first;
//   - an entry leaves only by proof (both owed steps done, a proven deletion of a created row, a changed saved row already in the solution) or by
//     the maker's decision (`--authorize`, dashboard-create-journal.js applyDashboardDecision).
// Every write and every publish happens inside the app's build lease, which a second build or a decision of the same app in the same workspace
// cannot take while this one holds it. This does not lock Dataverse, another copy of the workspace, or a file changed by hand.
//
// Limits: PublishXml takes no precondition - a save landing between the read and the publish is published with it (the window is kept small by
// publishing straight after the read); a row deleted and re-created by someone else under the same id with identical content cannot be told
// apart; the proof and the add are not atomic.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/publishxml

const { dashboardNameKey } = require('../../contract/app-spec.js');
const { takeHandIns } = require('./hand-ins.js');
const { judgeFailure, refusal, serviceFailure } = require('../../transport/retry-policy.js');
const { settleDelays } = require('../../managed/managed-feature-contract.js');
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { readSystemFormPublication, readSystemFormRootPresence } = require('../../managed/systemform-published.js');
const { sentDashboardDigest, savedDashboardLanguage, missingSavedField, isPublishedIn } = require('../forms/dashboard-create-projection.js');
const { postPublishXml } = require('../../codec/publish-xml.js');
const { scopedClient } = require('../../context/request-scope.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

// One systemform row read by its id in the SAVED layer, through the SDK's own client:
//   GET /systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,type
//   200 { "@odata.etag": "W/\"1234567\"", "formid": "11111111-1111-4111-8111-111111111111", "name": "Ops Overview", "type": 0 }
//   404 { "error": { "code": "0x80040217", "message": "systemform With Id = 11111111-... Does Not Exist" } }
// The saved layer answers for a row whether or not it was ever published - MEASURED by the bundled SDK, whose readSystemFormType reads the same function:
// a never-published form, a new dashboard and an out-of-box form all answer with their type, and a missing id answers 404 0x80040217. Plain identity
// reads can also find a never-published type-0 dashboard (live-verified); recovery uses the saved read to validate the exact recorded id, type and name.
// It is not read through the build workspace either: a fetch into it can hand back the local copy the interrupted run left there, which
// is not the service's word. `dataverse.get` answers a non-2xx as a response (it throws only when no answer came), so the status is read here, and only
// the documented "Does Not Exist" proves the row absent - any other answer, a 404 without that code included, proves nothing either way.
// Answers { state: 'present', id, name, type } | { state: 'absent', id } | { state: 'unreadable', id, why, status?, answered?, error? }.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
async function readSavedSystemForm(provision, id) {
  const client = provision && requestClientOf(provision);
  if (!client || typeof client.get !== 'function') return { state: 'unreadable', id, why: 'the SDK has no reader of the saved layer' };
  let response;
  try {
    response = await client.get(`/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,type`);
  } catch (error) {
    return { state: 'unreadable', id, why: (error && error.message) || String(error), error };
  }
  const status = response && response.status;
  const body = response && response.body;
  const answered = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error : undefined;
  if (status === 404 && answered && answered.code === '0x80040217') return { state: 'absent', id };
  if (status >= 200 && status < 300 && body && typeof body === 'object' && String(body.formid || '').replace(/[{}]/g, '').toLowerCase() === id) {
    return { state: 'present', id, name: typeof body.name === 'string' ? body.name : '', type: body.type };
  }
  return { state: 'unreadable', id, status, answered, why: `HTTP ${status}${answered && typeof answered.message === 'string' ? `: ${answered.message}` : ' with no row the build can read'}` };
}

// A systemform `type` as the integer it is, strictly (the platform answers a number; a text of digits is read as one). Anything else is NaN, never 0 -
// 0 is a real type, the standard dashboard the build creates.
function systemFormType(raw) {
  if (typeof raw === 'number') return Number.isInteger(raw) ? raw : NaN;
  return typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
}

// The dashboard an earlier, interrupted run of this build created for `dash` and never saw join the solution (engine/state/dashboard-creation-records.js), settled
// before any dashboard is looked up by name. `ids` are what the record holds: `sent`, the id the create was sent with, then `reported`, the one its push
// reported when that was another. The two are not equal evidence: after such a re-key the reported row is the one the create made, and the sent id was
// never seen to make anything. Each is read in the saved layer (readSavedSystemForm):
//   - none is there: the create never committed, or the row was deleted since - the record is cleared and the build goes on as it always did, looking the
//     dashboard up by name (answers undefined). Unless another build sharing the workspace has changed the entry since this build read it - recorded the
//     id its push reported, say, which names the row its create made: then the absence of the ids THIS build read proves nothing, the entry is left, and
//     the step stops without creating a dashboard;
//   - the row the create made is (the sent one, or the reported one after a re-key), a standard dashboard with this name: THAT row is added to the
//     solution - idempotent: a component the solution already holds is not added twice - and reused, and the record cleared (answers its id). Its tiles
//     are what the interrupted run pushed, and are not repaired;
//   - anything else - a read that fails, a row of another kind, a dashboard renamed since, both ids answering, or, after a re-key, only the SENT id
//     answering (a row the build never saw its create make: another maker can have made it since, and adding it would give teardown the authority to
//     delete it): nothing is added and nothing deleted, no dashboard is created, the record is kept, and the step stops with what a maker can do -
//     never asking for a row to be deleted that may be another app's. Creating a dashboard there could make the second one this record exists to
//     prevent, and adding the row could adopt what the build does not know to be its own.
// Never deletes anything: the record proves which ids the build sent and was answered with, not that a row which answers to one now is used by nobody else.
async function recoverRecordedDashboard(provision, { dash, ids, sol, runner, creations, guard }) {
  const [sent, reported] = ids;
  const reads = [];
  for (const id of ids) reads.push(await readSavedSystemForm(provision, id));
  const label = `dashboard "${dash.name}"`;
  const created = reported ? `${sent} (the service reported ${reported})` : sent;
  const stop = (error) => runner.run('dashboards', label, async () => { throw error; });
  const unreadable = reads.find((r) => r.state === 'unreadable');
  if (unreadable) {
    // A run again may settle it: whether it does follows what the service answered (its status and its own error), never the dashboard's name.
    return stop(serviceFailure(`dashboard "${dash.name}": an earlier build created it as ${created} and stopped before adding it to solution '${sol.uniqueName}', and whether it still exists could not be read (${unreadable.why}). Nothing was added to the solution or deleted, and no second dashboard was created; run the build again.`, { status: unreadable.status, answered: unreadable.answered, cause: unreadable.error }));
  }
  const present = reads.filter((r) => r.state === 'present');
  if (!present.length) {
    // Absent by the ids this build read: an older record keeps no copy of what was sent, so that create may still land; the name is held
    // (`older` below) and never created afresh on that record's word.
    return stop(guard(false));
  }
  // The way out names the row the service reported and asks for no delete: either row may be another app's, and this record is no authority over it.
  if (present.length > 1) {
    return stop(refusal(`dashboard "${dash.name}": an earlier build stopped after creating it, and both ids it recorded for it name a row now \u2014 ${sent}, the id its create was sent with, and ${reported}, the id the service reported for the dashboard it made \u2014 so it cannot tell on its own which one is this app's. Nothing was added to the solution or deleted. Do not delete either dashboard to settle this: the other one may be another app's. Check in Maker which one this app's build made (the service reported ${reported}), add that one to solution '${sol.uniqueName}' and publish it there, then remove the entry '${dash.name}' from ${creations.path()} and run the build again: it then reuses the dashboard the solution holds and leaves the other as it is.`));
  }
  const [row] = present;
  if (reported && row.id !== reported) {
    return stop(refusal(`dashboard "${dash.name}": an earlier build stopped after creating it. Its create was sent as ${sent}, but the service reported the dashboard it made as ${reported}, which is gone now, and ${sent} names a row this build never saw its create make. Nothing was added to the solution or deleted, and no dashboard was created. That row is not known to be this app's: do not delete or change it on this build's account. Find out whose it is, then remove the entry '${dash.name}' from ${creations.path()} and run the build again: it then finds the dashboard by name, as it does when nothing is recorded.`));
  }
  const type = systemFormType(row.type);
  if (type !== 0) {
    return stop(refusal(`dashboard "${dash.name}": an earlier build recorded ${row.id} for it before it stopped, and that id now names ${Number.isNaN(type) ? 'a systemform whose type could not be read' : `a systemform of type ${type}`}, not a dashboard of the kind the build creates (type 0). Nothing was added to the solution or deleted. Check the id, then remove the entry '${dash.name}' from ${creations.path()} and run the build again.`));
  }
  if (dashboardNameKey(row.name) !== dashboardNameKey(dash.name)) {
    return stop(refusal(`dashboard "${dash.name}": an earlier build created it as ${row.id} and stopped before adding it to solution '${sol.uniqueName}', and that dashboard is now named '${row.name}'. Nothing was added to the solution or deleted. If it is this app's, rename it back to '${dash.name}' in Maker and run the build again: it is then added to the solution and reused. If it is not wanted, delete it in Maker and run the build again: that build holds '${dash.name}' and prints a --authorize relinquish:dashboard-create:\u2026 key that gives ${created} up; run the build with that key (it records the choice and stops), and the build after it creates '${dash.name}' afresh.`));
  }
  const g = guard(true);
  if (g) return stop(g);
  await runner.run('dashboards', `${label} (created by an interrupted build as ${row.id} \u2014 added to the solution, and reused)`, async () => {
    try {
      await provision.addSolutionComponent({ componentId: row.id, componentType: COMPONENT_TYPE.dashboard, solutionUniqueName: sol.uniqueName });
    } catch (err) {
      // Kept, and not undone: deleting the row on this record's word is what it must never do. A run again tries the add again.
      throw serviceFailure(`dashboard "${dash.name}" (${row.id}), which an earlier build created and stopped before adding to solution '${sol.uniqueName}', could not be added to it now (${(err && err.message) || err}). Nothing was deleted, and the record of it is kept: run the build again to add it.`, {
        status: err && (err.statusCode || err.status), words: judgeFailure(err).text, cause: err,
      });
    }
    creations.clear(dash.name);
  });
  return row.id;
}

const EARLIER = ' An earlier create or publish of it may still take effect.';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const bare = (value) => String(value == null ? '' : value).toLowerCase().trim().replace(/^\{|\}$/g, '');
const hold = (message, code = 'dashboard-create-held') => refusal(message, { code });
const key = (verb, e) => `--authorize ${verb}:dashboard-create:${e.id}/${e.decision}`;
// Dataverse's answer to a create under an id a row already has (live-verified: HTTP 412, in every state tried, the row unchanged).
const DUPLICATE = '0x80040237';

// What the transport answered the one create the pin let through (publication-barrier.js `onAnswer`), as the record's next state:
//   2xx naming the sent id (OData-EntityId header or a `formid` in the body)  created
//   2xx naming another id                                                       rekey (held: two ids, neither proven)
//   2xx naming no id, 409, 412 other than 0x80040237, 429, 5xx, no answer      unknown (it may have been applied; the saved layer decides)
//   412 with 0x80040237 to this, the only create sent under the id             occupied (the id was someone else's row before this create)
//   any other 4xx (401 included: refused before it was processed)               refused (nothing was committed)
function classify(answer, id) {
  const status = answer && Number(answer.statusCode != null ? answer.statusCode : answer.status);
  if (!answer || answer.error || !Number.isInteger(status) || status <= 0) return { state: 'unknown' };
  if (status >= 200 && status < 300) {
    const h = answer.headers || {};
    const entity = typeof h.get === 'function' ? h.get('odata-entityid') : (h['odata-entityid'] || h['OData-EntityId']);
    let body = answer.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
    const named = bare((String(entity || '').match(/\(([^)]+)\)\s*$/) || [])[1] || (body && body.formid) || '');
    if (!named) return { state: 'unknown' };
    return named === id ? { state: 'created' } : { state: 'rekey', reported: named };
  }
  const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body || '');
  if (status === 412 && text.toLowerCase().includes(DUPLICATE)) return { state: 'occupied' };
  if (status === 409 || status === 412 || status === 429 || status >= 500) return { state: 'unknown' };
  return { state: 'refused', status };
}

/**
 * One plain dashboard publication: the record of each invocation (keyed by its build lease) and the ordinary claims it issued are
 * kept by the instance, never by this module. A host makes one and keeps it for the process: a claim issued by one instance is
 * unknown to another's consumeOrdinaryClaim, and a lease seen by one instance starts afresh in another.
 *   contract  { settleSleep } of the managed feature contract instance the host keeps: the wait between a publish and its read-back
 *   journal   { openDashboardJournal, declarationOf } the record of the plain dashboards (dashboard-create-journal.js)
 * @param {{ contract: { settleSleep: Function }, journal: { openDashboardJournal: Function, declarationOf: Function } }} ports
 */
function createDashboardPlainPublication(ports) {
  const { contract, journal: dashboardJournal } = takeHandIns('createDashboardPlainPublication', ports, {
    contract: ['settleSleep'],
    journal: ['openDashboardJournal', 'declarationOf'],
  }, ['contract', 'journal']);
  // The per-invocation state of the dashboard record: what this invocation may no longer rely on, and the hold each entry was given by its one
  // recovery decision. Keyed by the build lease the invocation holds - the CLI takes it once, above the build's whole-run retry loop, and every
  // attempt borrows it - so a retry re-applies a hold without reading or sending again, and a new invocation starts afresh.
  const invocations = new WeakMap();
  // The ordinary claims this module has issued and not yet seen consumed, each keyed by the very frozen claim `publish` minted (so a
  // copy of its two strings is no key) and recording what it was issued for: the lease's port, its fresh selection, the barrier, the
  // dashboard, the hold token and the identity of the hold placed for it. Nothing else adds to it, and nothing outside reads it.
  const issued = new WeakMap();

  /**
   * The root's check of an ordinary registration (host/build-root-leases.js, handed in as the terminal part's member): answers the
   * identity of the hold `claim` was issued under, and spends the claim, when it is one this module issued and has not yet seen
   * spent, for exactly `port`, `sel`, `barrier` (the root's installed one), `dashboardId` and `token`, and that barrier's hold of
   * this one dashboard under that token is still that very hold; else false, spending nothing. Never reads a caller's object.
   */
  function consumeOrdinaryClaim(claim, { port, sel, barrier, dashboardId, token } = {}) {
    const r = claim !== null && typeof claim === 'object' ? issued.get(claim) : undefined;
    if (!r || r.port !== port || r.sel !== sel || r.barrier !== barrier || r.dashboardId !== dashboardId || r.token !== token) return false;
    if (barrier === null || typeof barrier !== 'object' || barrier.publishScreen().ordinaryHold(token, dashboardId) !== r.hold) return false;
    issued.delete(claim);
    return r.hold;
  }
  const invocationOf = (lease) => {
    if (!lease || typeof lease !== 'object') return { revoked: new Set(), decided: new Map() };
    if (!invocations.has(lease)) invocations.set(lease, { revoked: new Set(), decided: new Map() });
    return invocations.get(lease);
  };

  /**
   * The plain dashboards of one build of one app and solution, through the record (dashboard-create-journal.js):
   *   recover(dashboards, isDeclared)  the one recovery decision per entry of this invocation, names gone from the spec included
   *   outcomeFor(dash)                 { hold: Error } | { use: id } | null (nothing recorded: the ordinary path)
   *   claimed(id)                      whether the record holds, keeps or gave up `id`: never adopted by pin, older record or name
   *   create(dash, artId, push)        the guarded create, its publication and its solution add; answers the id
   *   leftover()                       [label, hold] for entries whose name the spec no longer has
   * `otherLanguages()`, asked only for an entry a build refused or the maker kept: whether another language than the one the build writes can be in play (writer/dashboards.js; true, false or a
   * promise of one). Without one no entry was refused over a caption of the service in another language, so none is looked at again.
   */
  function openPlainDashboardPublication({ workspaceDir, environment, appUniqueName, solutionUniqueName, barrier, dataverse, warn, markIncomplete, settle, buildLease, leaseOk = () => false, recordLease, creations, members, add, ordinary, retained, otherLanguages = () => false } = {}) {
    const invocation = invocationOf(buildLease);
    const journal = (0, dashboardJournal.openDashboardJournal)({ workspaceDir, environment, appUniqueName, solutionUniqueName, revoked: invocation.revoked, leaseOk, recordLease });
    const gated = () => Boolean(barrier) && typeof barrier.pinCreate === 'function' && typeof barrier.gatesTransport === 'function' && barrier.gatesTransport();
    const tell = (message) => { if (typeof warn === 'function') warn(message); };
    const incomplete = (code, message) => { if (typeof markIncomplete === 'function') markIncomplete({ phase: 'dashboards', code, message }); };
    const outcomes = new Map();
    const did = (e) => `${journal.scope}|${e.id}`;
    const label = (e) => `dashboard "${e.name}"`;
    const earlier = (e) => (e.state !== 'created' || e.pub === 'may-have-been-applied' ? EARLIER : '');

    // One write of the entry; on a failure the invocation's authority over the name and its ids is already revoked (journal cas).
    const write = (e, next, opts) => journal.cas(e.name, e, next, opts);
    const revokedHold = (e, why) => hold(`${label(e)}: this build can no longer rely on its record of the create under ${e.id} (${why}), so nothing more is sent for it in this run. Run the build again to check it.${earlier(e)}`);
    const heldHold = (e, more = '') => {
      const d = e.held && e.held.reason;
      const either = `${key('keep', e)} to use it as it is, or ${key('relinquish', e)} to give it up (a later build may then create "${e.name}" again)`;
      if (d === 'conflict') return hold(`${label(e)}: the dashboard with the id ${e.id} does not read as the create this build recorded for it, so it is not published or added. Check it in Maker, then run the build with ${either}.${earlier(e)}`);
      if (d === 'occupied') return hold(`${label(e)}: the create was sent as ${e.id} and refused because a dashboard with that id already existed, which this create did not make. Run the build with ${either}.`);
      if (d === 'rekey') return hold(`${label(e)}: the create was sent as ${e.id} and the service answered with another id, ${e.reported}; neither is used, published or added. Check both in Maker, then run the build with ${key('relinquish', e)} to give both up (a later build may then create "${e.name}" again).${EARLIER}`);
      if (d === 'missing') return hold(`${label(e)}: the saved read of ${e.id} carried no ${e.held.detail}, so whether it is the dashboard of the create this build recorded is not known; it is not published or added. Run the build again to check it, or run it with ${either}.${earlier(e)}`);
      if (d === 'suspended') return hold(`${label(e)}: the create recorded under ${e.id} was recorded for a declaration of it that has since ${e.held.detail === 'absent' ? 'been removed from the spec' : 'changed'}, so it is not finished on its own. Run the build with ${key('resume', e)} to finish it as recorded, or ${key('relinquish', e)} to give it up (a later build may then create "${e.name}" again).${earlier(e)}`);
      if (d === 'older') {
        const found = e.held.detail === 'present' ? 'a dashboard has that id, but nothing proves it is the one that create made' : e.held.detail === 'unread' ? 'that id is read on the next build' : 'no dashboard had that id when it was read';
        return hold(`${label(e)}: an earlier build recorded a create of it as ${e.id} that may have been sent, and did not see it join solution '${solutionUniqueName}'; that record keeps no copy of what was sent, and ${found}. It is not created, published or added until you decide: run the build with ${e.held.detail === 'present' ? `${key('keep', e)} to use it as it is, or ` : ''}${key('relinquish', e)} to give ${e.id} up (a later build may then create "${e.name}" again).${more}${EARLIER}`);
      }
      return hold(`${label(e)}: the create of it under ${e.id} may have been sent and is not confirmed, and no dashboard with that id could be read; it may still be created. "${e.name}" is not created again until you decide: run the build with ${key('relinquish', e)} to give ${e.id} up (if it appears later, the build will not use it), and a later build may create "${e.name}".${EARLIER}`);
    };
    const quarantineHold = (name) => {
      const q = journal.quarantined();
      return hold(`dashboard "${name}": the build's dashboard record ${q.file ? `${q.file} ` : ''}could not be read (${q.why}), so no plain dashboard is created, published or added. Set it aside with --authorize relinquish:dashboard-record:${q.hash || '<unreadable>'}; that gives up every protection it holds, and a later build may create those dashboards again.${EARLIER}`);
    };
    // A hold given to the entry, as its outcome for this invocation (a retry re-applies it without a read or a send).
    const held = (e, err) => { invocation.decided.set(did(e), err); outcomes.set(dashboardNameKey(e.name), { hold: err }); return err; };

    // The older creation record's `ids` for `name` (sent, then reported) taken into this record as a hold in place of `prev` (undefined: no
    // entry), then the older entry cleared. `detail` says what a read of the id found: present | absent | unread. Answers the hold.
    function takeOlder(prev, name, ids, detail, decl) {
      const [id, reported] = ids.map(bare);
      const e = journal.next({ name: String(name), id, state: 'unknown', pub: 'owed', mem: 'owed', held: reported ? { reason: 'rekey' } : { reason: 'older', detail }, ...(reported ? { reported } : {}), decl }, {});
      if (!journal.cas(e.name, prev, e).ok) return { e, err: revokedHold(e, 'it could not be written') };
      let cleared;
      try { cleared = creations.clear(name) === true && !creations.idsOf(name); } catch { cleared = false; }
      return { e, err: heldHold(e, cleared ? '' : ` Its older record (${creations.path()}) could not be cleared; this build's record guards that id now.`) };
    }

    // Retire an entry whose owed steps are done: the older creation record of its name is cleared and read back first, so it is never left
    // without the guard of this entry; a clear that fails keeps the entry, and the next build retires it. An older id this entry does not hold
    // (another create of the name, made by an earlier release, that may still land) is never cleared unguarded: it becomes this name's hold.
    function retire(e) {
      const olderIds = creations && creations.idsOf(e.name);
      if (olderIds) {
        const other = olderIds.map(bare).filter((id) => id !== bare(e.id) && id !== bare(e.reported || '') && !journal.claims(id));
        if (other.length) {
          const t = takeOlder(e, e.name, other, 'unread', e.decl);
          tell(`${e.pub === 'done' && e.mem === 'done' ? `${label(e)} (${e.id}) is published and in solution '${solutionUniqueName}'. ` : ''}${t.err.message}`);
          return false;
        }
        let gone;
        try { gone = creations.clear(e.name) === true; } catch { gone = false; }
        if (!gone || creations.idsOf(e.name)) return false;
      }
      return write(e, undefined).ok;
    }

    // Both layers of `e.id`, read now. Answers { entry, published } (the proof: saved reads as the create sent it, and the entry is `created`), or a hold.
    // `given`: both layers as they were just read for this entry, instead.
    async function prove(e, given) {
      let read = given;
      try {
        if (!read) read = await readSystemFormPublication(dataverse, e.id, { rootFields: true, tablet: e.tablet });
      } catch (err) {
        let presence = null;
        try { presence = await readSystemFormRootPresence(dataverse, e.id); } catch { presence = null; }
        if (presence === 'absent' && e.state === 'created') {
          // Both layers answered "does not exist" for a create the service confirmed: a proven deletion. The entry leaves, and the name is free.
          const gone = write(e, undefined);
          return gone.ok ? { gone: true } : { err: revokedHold(e, gone.why) };
        }
        if (presence === 'absent' && e.state !== 'created') {
          const next = e.state === 'unknown' ? e : journal.next(e, { state: 'unknown' });
          if (next !== e && !write(e, next).ok) return { err: revokedHold(e, 'its record could not be written') };
          return { err: held(next, heldHold(next)) };
        }
        if (e.pub === 'may-have-been-applied') barrier.blockScope({ type: 'dashboard', id: e.id }, `${label(e)} (a publish an earlier run sent is not confirmed: it may have been applied \u2014 and may still take effect)`);
        return { err: hold(`${label(e)} (${e.id}): its layers could not be read now (${(err && err.message) || err}); nothing was published or added. Run the build again to check it.${earlier(e)}`, 'dashboard-publication-unconfirmed') };
      }
      // A row that reads as another kind of form is not this create's dashboard, whatever else it lacks.
      const missing = read.saved.type != null && Number(read.saved.type) !== 0 ? null : missingSavedField(read.saved, { tablet: e.tablet });
      if (missing) {
        const next = journal.next(e, { held: { reason: 'missing', detail: missing } });
        return { err: write(e, next).ok ? held(next, heldHold(next)) : revokedHold(e, 'its record could not be written') };
      }
      const language = savedDashboardLanguage(read.saved, e);
      if (language === null) {
        if (e.state === 'created' && e.mem === 'done') {
          // In the solution already and changed since: the maker's dashboard now. Nothing is owed on the build's account.
          const gone = write(e, undefined);
          tell(`${label(e)} (${e.id}): its saved content no longer reads as this build's create sent it, so no publish was sent for it; it is in solution '${solutionUniqueName}' and is left as it is.${earlier(e)}`);
          return gone.ok ? { gone: true, kept: e.id } : { err: revokedHold(e, gone.why) };
        }
        const next = journal.next(e, { held: { reason: 'conflict' } });
        return { err: write(e, next).ok ? held(next, heldHold(next)) : revokedHold(e, 'its record could not be written') };
      }
      const published = isPublishedIn(read, language);
      const patch = { ...(e.state !== 'created' ? { state: 'created' } : {}), ...(e.held ? { held: undefined } : {}), ...(published && e.pub !== 'done' ? { pub: 'done' } : {}) };
      if (!Object.keys(patch).length) return { entry: e, published };
      const next = journal.next(e, patch);
      return write(e, next).ok ? { entry: next, published } : { err: revokedHold(e, 'its record could not be written') };
    }

    // PublishXml of the one dashboard and its read-back, owed only for a matching saved layer whose published one reads differently or not at all.
    // On the engine route (`ordinary`: the root's `register(sel, claim)`, its `publication(sel)` selector and `dataverseOf(child)`, the
    // connection a permit's scope hands its work) it is an ordinary publish: registered with the root for this dashboard and a hold token
    // of its own - a re-publish under this build lease is a new claim, so the token counts them - then sent under that selection's permit
    // on the run's barrier, through the permit's scope. A registration the root refuses throws: nothing is marked or sent. It is asked
    // only from `finish`, just after the saved layer was read back as the record's own, and never for a dashboard a managed declaration
    // holds by id or name (`retained`: the spec's declarations and every dashboard binding of the store, whatever its state): recovery
    // runs before the body checks those rows, so it is checked here.
    // On that route there is no other send: a lease that carried no opener (`ordinary` null) or an incomplete port is refused unsent.
    // The claim it registers is minted here alone (`issued`, below): only for a live, unrevoked entry just proven created, whose hold is
    // the barrier's hold of this one dashboard, and valid only for the synchronous `register` call; erased however that call ends.
    const portOk = () => ordinary !== null && typeof ordinary === 'object' && ['register', 'publication', 'dataverseOf'].every((k) => typeof ordinary[k] === 'function');
    const ordinaryPermit = (e, args, xml) => {
      if (typeof retained === 'function' && retained(e.id, e.name)) throw refusal(`a managed declaration holds its id ${e.id} or its name "${e.name}"`);
      if (!leaseOk() || journal.isRevoked(e.name, e.id) || e.state !== 'created' || e.held) throw refusal('its record is not a live one proven created');
      const hold = barrier.publishScreen().ordinaryHold(args.token, e.id);
      if (hold === null) throw refusal('the barrier holds no publish of this dashboard alone under its token');
      const sel = Object.freeze({});
      const claim = Object.freeze({ dashboardId: e.id, token: args.token });
      issued.set(claim, Object.freeze({ port: ordinary, sel, barrier, dashboardId: e.id, token: args.token, hold }));
      try { ordinary.register(sel, claim); } finally { issued.delete(claim); }
      return ordinary.publication(sel).permit(args, (child) => postPublishXml(ordinary.dataverseOf(child), xml));
    };
    async function publish(e) {
      const scope = { type: 'dashboard', id: e.id };
      const token = ordinary !== undefined ? `dashboard-plain-publication:${e.id}#${invocation.ordinary = (invocation.ordinary || 0) + 1}` : `dashboard-plain-publication:${e.id}`;
      let dispatched = false;
      let withheld = false;
      let current = e;
      let answer;
      let failure;
      let delays;
      let sleep;
      let permitted;
      try { delays = settleDelays(settle); sleep = (0, contract.settleSleep)(settle); } catch (err) { failure = err; }
      if (!failure && ordinary !== undefined && !portOk()) failure = refusal('the lease carries no complete ordinary publish port');
      if (!failure) barrier.hold(token, [scope], [e.id], `${label(e)} (its publish is being sent)`);
      try {
        const permit = {
          token, scope,
          // Written and read back synchronously before the request leaves: a run stopped from here on finds `may-have-been-applied`.
          onDispatch: () => {
            // Written even when it already says so: the whole-entry compare under the lease is the re-read that proves the record is still there.
            const next = journal.next(current, { pub: 'may-have-been-applied' });
            const w = write(current, next);
            if (!w.ok) throw refusal(`its record could not be written before the publish (${w.why})`);
            current = next;
            dispatched = true;
          },
          onWithheld: () => { withheld = true; },
          onRefused: () => { withheld = true; },
        };
        const xml = `<importexportxml><dashboards><dashboard>${e.id}</dashboard></dashboards></importexportxml>`;
        // The permit rides on the publish request itself (a view of the client scoped with the permit's facet), not on an ambient
        // store around the call: the barrier reads it from the request (publication-permits.js permitFacets). It ends with this publish,
        // in the `finally` below, so ending it schedules nothing the send did not.
        if (!failure) answer = await (ordinary !== undefined ? ordinaryPermit(e, permit, xml) : postPublishXml(scopedClient(dataverse, (permitted = barrier.sendPermitFacets(permit)).facets), xml));
      } catch (err) {
        failure = err;
      } finally {
        if (permitted) permitted.end();
        if (delays) barrier.release(token);
      }
      if (!dispatched || withheld) {
        if (current.pub === 'may-have-been-applied') barrier.blockScope(scope, `${label(e)} (a publish an earlier run sent is not confirmed)`);
        return { err: hold(`${label(e)} (${e.id}): its publish was not sent in this run (${withheld ? 'the publication barrier withheld it' : (failure && failure.message) || 'it was stopped before the send'}); its record is kept. Run the build again to publish it.${earlier(current)}`, 'dashboard-publication-not-sent'), entry: current };
      }
      const status = answer && answer.status;
      if (!failure && Number.isInteger(status) && status >= 200 && status < 300) {
        for (let attempt = 0; attempt <= delays.length; attempt += 1) {
          if (attempt) { try { await sleep(delays[attempt - 1]); } catch { break; } }
          let back;
          try { back = await readSystemFormPublication(dataverse, e.id, { rootFields: true, tablet: e.tablet }); } catch { continue; }
          if (missingSavedField(back.saved, { tablet: e.tablet })) continue;
          const language = savedDashboardLanguage(back.saved, e);
          if (language === null) {
            // Changed during the build: the earlier proof no longer holds, so nothing is added on it.
            const next = journal.next(current, { held: { reason: 'conflict' } });
            return { err: write(current, next).ok ? held(next, heldHold(next)) : revokedHold(current, 'its record could not be written'), entry: current };
          }
          if (isPublishedIn(back, language)) {
            const next = journal.next(current, { pub: 'done' });
            return write(current, next).ok ? { entry: next } : { err: revokedHold(current, 'its record could not be written'), entry: current };
          }
        }
      }
      // Refused by the customization lock, the maker's next step is known: the same command, once the other customization has finished.
      if (require('../../transport/governed-answer.js').lockHeld(failure || answer)) {
        const { LOCK_REFUSED, RUN_AGAIN_AFTER_LOCK, NOT_CONFIRMED } = require('../../support/publication-withheld-text.js');
        barrier.blockScope(scope, `${label(e)} ${LOCK_REFUSED}`);
        incomplete('dashboard-publication-unconfirmed', `${label(e)} (${e.id}) is saved ${LOCK_REFUSED}, and ${NOT_CONFIRMED}. ${RUN_AGAIN_AFTER_LOCK}`);
        return { entry: current, unconfirmed: true };
      }
      barrier.blockScope(scope, `${label(e)} (its publish was sent and is not confirmed: it may have been applied \u2014 and may still take effect)`);
      incomplete('dashboard-publication-unconfirmed', `${label(e)} (${e.id}): its publish was sent and is not confirmed (${failure ? (failure.message || failure) : `HTTP ${status}`}): it may have been applied \u2014 and may still take effect. Run the build again to check it.`);
      return { entry: current, unconfirmed: true };
    }

    // The owed steps of an entry whose saved layer was just proven: publish (when its published layer differs), then the solution add.
    // `fresh`: the create was sent in this run and its add has never been tried, so it is added without asking membership first.
    async function finish(e, published, fresh) {
      let cur = e;
      if (cur.pub !== 'done' && !published) {
        const p = await publish(cur);
        if (p.err) return { err: p.err };
        cur = p.entry;
      }
      if (cur.mem !== 'done') {
        let present = false;
        if (!fresh) {
          let set;
          try { set = await members([cur.id]); } catch (err) { set = null; }
          if (!set) return { err: hold(`${label(cur)} (${cur.id}): whether it is in solution '${solutionUniqueName}' could not be read, so it was not added. Its record is kept; run the build again to check it.`, 'dashboard-membership-unconfirmed') };
          present = set.has(cur.id);
        }
        if (!present) {
          const before = journal.next(cur, { mem: 'uncertain' });
          if (!write(cur, before).ok) return { err: revokedHold(cur, 'its record could not be written') };
          cur = before;
          try {
            await add(cur.id);
          } catch (err) {
            const why = (err && err.message) || String(err);
            return { err: hold(`${label(cur)} was created (${cur.id}) but could not be added to solution '${solutionUniqueName}' (${why}). It was not removed: its record is kept, and the next build checks whether it is in the solution and adds it if not.${cur.pub === 'may-have-been-applied' ? EARLIER : ''}`, 'dashboard-add-unconfirmed') };
          }
        }
        const done = journal.next(cur, { mem: 'done' });
        if (!write(cur, done).ok) return { err: revokedHold(cur, 'its record could not be written') };
        cur = done;
      }
      if (cur.pub === 'done') retire(cur);
      return { id: cur.id };
    }

    // The one recovery decision of an entry in this invocation.
    async function recoverOne(e, dash, isDeclared) {
      if (invocation.decided.has(did(e))) return { hold: invocation.decided.get(did(e)) };
      if (journal.isRevoked(e.name, e.id)) return { hold: held(e, revokedHold(e, 'an earlier write of it failed in this invocation')) };
      const now = dash && !isDeclared(dash) ? (0, dashboardJournal.declarationOf)(dash) : (dash ? 'declared' : 'absent');
      // Refused or kept over captions of the service alone (dashboard-false-refusals.js)? One proof decides; without it, what was decided stands.
      const again = e.held && (e.held.reason === 'conflict' || (e.held.reason === 'kept' && e.mem !== 'done')) && e.state === 'created' && e.sha256 !== undefined && now === e.decl && leaseOk() && gated() && await otherLanguages();
      const refused = again ? await require('./dashboard-false-refusals.js').falselyRefused(dataverse, e) : null;
      if (e.held && e.held.reason === 'kept') {
        const why = refused && refused.published ? await require('./dashboard-false-refusals.js').joinSolution(e, { members, add }) : null;
        if (why) tell(`${label(e)} (${e.id}) is used as it is, and could not be added to solution '${solutionUniqueName}' (${why}). The next build tries again.`);
        // The choice stands: the entry names the dashboard for good, whatever it is called later. Only that the solution has it is noted.
        if (why === '') write(e, journal.next(e, { mem: 'done' }));
        return { use: e.id };
      }
      if (e.held && e.held.reason === 'older') {
        // Read again on every build, so the hold says what is there now (keep is offered only for a row that exists). No read: no change.
        let now = null;
        try { now = await readSystemFormRootPresence(dataverse, e.id); } catch { now = null; }
        if (!now || now === e.held.detail) return { hold: held(e, heldHold(e, now ? '' : ' It could not be read now.')) };
        const next = journal.next(e, { held: { reason: 'older', detail: now } });
        return { hold: held(next, write(e, next).ok ? heldHold(next) : revokedHold(e, 'its record could not be written')) };
      }
      if (e.held && e.held.reason !== 'missing' && !refused) return { hold: held(e, heldHold(e)) };
      if (now !== e.decl) {
        const next = journal.next(e, { held: { reason: 'suspended', detail: now } });
        return { hold: held(next, write(e, next).ok ? heldHold(next) : revokedHold(e, 'its record could not be written')) };
      }
      if (!leaseOk() || !gated()) return { hold: held(e, revokedHold(e, 'this run holds no build lease or gated transport to settle it with')) };
      const p = await prove(e, refused ? refused.read : undefined);
      if (p.err) return { hold: p.err };
      if (p.gone) return p.kept ? { use: p.kept } : null;
      const f = await finish(p.entry, p.published, false);
      return f.err ? { hold: held(p.entry, f.err) } : { use: f.id };
    }

    return {
      claimed: (id) => Boolean(journal.claims(id)),
      // The older creation record's entry for `dash` (its unclaimed `ids`: sent, then reported), whose saved reads found no row (`present` false)
      // or the row by name and type (true). Absent - or present once this scope's record was set aside - the older word is not enough: the entry
      // is taken into this record as a hold (that record kept no copy of the body, so no row is ever proven to be its create's), and the older
      // entry is cleared only once this one guards it. Answers the hold, or null when the older recovery goes on (present, nothing set aside).
      older(dash, ids, present) {
        if (present && !journal.setAside()) return null;
        if (journal.quarantined()) return quarantineHold(dash.name);
        const t = takeOlder(undefined, dash.name, ids, present ? 'present' : 'absent', (0, dashboardJournal.declarationOf)(dash));
        return held(t.e, t.err);
      },
      async recover(dashboards = [], isDeclared = () => false) {
        if (journal.quarantined()) { blockPriorRisk(journal, barrier); return; }
        for (const e of journal.entries()) {
          const dash = dashboards.find((d) => d && d.name && dashboardNameKey(d.name) === dashboardNameKey(e.name));
          let out;
          try { out = await recoverOne(e, dash, isDeclared); } catch (err) { out = { hold: held(e, revokedHold(e, (err && err.message) || String(err))) }; }
          outcomes.set(dashboardNameKey(e.name), out || null);
        }
        // An entry held in this run (a retry re-applies the hold without a read) whose earlier publish is unconfirmed keeps the app withheld.
        blockPriorRisk(journal, barrier, (e) => { const o = outcomes.get(dashboardNameKey(e.name)); return Boolean(o && o.hold); });
      },
      outcomeFor(dash) {
        if (journal.quarantined()) return { hold: quarantineHold(dash.name) };
        const out = outcomes.get(dashboardNameKey(dash.name));
        if (out) return out;
        const e = journal.entry(dash.name);
        if (e) return { hold: held(e, revokedHold(e, 'it changed during this run')) };
        // A pin naming an id the record holds for another name, or gave up, is not adopted by that pin either.
        const pin = dash.dashboardId ? journal.claims(dash.dashboardId) : null;
        if (pin) return { hold: hold(`dashboard "${dash.name}": its dashboardId ${bare(dash.dashboardId)} is ${pin === 'vetoed' ? 'an id a build was told to give up' : `held by this build's record for "${pin.name}"`}, so it is not used for "${dash.name}". Set the spec's dashboardId to the dashboard it is meant to be.`, 'dashboard-id-claimed') };
        return null;
      },
      leftover(dashboards = []) {
        const names = new Set(dashboards.map((d) => d && d.name && dashboardNameKey(d.name)));
        return [...outcomes].filter(([k, o]) => !names.has(k) && o && o.hold).map(([k, o]) => [`dashboard record entry "${k}"`, o.hold]);
      },
      // The guarded create: the pin writes and reads back a `prepared` entry before the one physical create leaves, and is told its answer.
      async create(dash, artId, push) {
        const id = bare(artId);
        const name = dash.name;
        if (!gated() || !GUID.test(id)) throw hold(`The create for dashboard "${name}" was not sent: this build cannot record it before it is sent (its requests do not pass the publication barrier).`, 'dashboard-create-withheld');
        if (journal.quarantined()) throw quarantineHold(name);
        let tried = false;
        let entry;
        let by;
        let unsent;
        let answer;
        const pin = barrier.pinCreate({
          collection: 'systemforms', idField: 'formid', id, perAttempt: true,
          // Called with the parsed body the transport is about to send; true lets exactly this one send through. The explicit
          // gate screens one send more than once and shows each screen its attempt's token (`attempt`): the record is prepared
          // on the first, and a later screen of the same attempt passes only while the record still holds what it prepared
          // (the pin screen has already refused any other attempt, address or body). A check made while the record is being
          // prepared, or after its preparation failed, finds no entry and is refused. The identity is decided first, then the build
          // lease: awaited marks can sit between the preparation and the leave, and a lease lost there sends nothing.
          matches: (body, attempt) => {
            if (tried) {
              if (attempt === undefined || attempt !== by || !entry || !leaseOk()) return false;
              const now = !journal.quarantined() && !journal.isRevoked(name, id) ? journal.entry(name) : undefined;
              return Boolean(now) && now.id === entry.id && now.decision === entry.decision;
            }
            tried = true;
            let digest = null;
            try { digest = sentDashboardDigest(body); } catch { digest = null; }
            if (!digest) { journal.revoke(name, [id]); unsent = 'its body could not be read as a dashboard'; return false; }
            if (journal.entry(name) || journal.claims(id) || journal.isRevoked(name, id)) { journal.revoke(name, [id]); unsent = 'the record already holds this name or id'; return false; }
            const draft = journal.draft(name, id, digest, dash);
            const w = journal.cas(name, undefined, draft);
            if (!w.ok) { unsent = w; return false; }
            entry = draft;
            by = attempt;
            return true;
          },
          onAnswer: (res) => { answer = res; },
        });
        let thrown;
        try { await push(); } catch (err) { thrown = err; } finally { pin.release(); }
        if (!entry) {
          if (unsent && unsent.full) throw hold(`The record of this build's dashboard creates is full. The create for dashboard "${name}" was not sent.`, 'dashboard-create-withheld');
          if (unsent && unsent.uncertain) throw hold(`The create for dashboard "${name}" was not sent, though its record may now hold it as about to be (${unsent.why}). The next build reads the record again: holding nothing for "${name}", it creates it; holding the entry, it checks that id first and, finding no dashboard, asks you to decide.`, 'dashboard-create-withheld');
          if (unsent) throw hold(`The create for dashboard "${name}" was not sent: its record could not be written and read back (${unsent.why || unsent}).`, 'dashboard-create-withheld');
          if (thrown) throw thrown;
          throw hold(`The create for dashboard "${name}" was not sent: its request never reached the record's check.`, 'dashboard-create-withheld');
        }
        const c = classify(answer, id);
        if (c.state === 'refused') {
          // A definite refusal of the only create sent under the id: nothing was committed, so the entry leaves and a re-run creates afresh.
          retire(entry);
          throw serviceFailure(`The create for dashboard "${name}" was refused (HTTP ${c.status})${thrown ? ` (${thrown.message || thrown})` : ''}.`, { status: c.status, words: judgeFailure(thrown || {}).text, cause: thrown });
        }
        if (c.state === 'occupied' || c.state === 'rekey') {
          const next = journal.next(entry, { held: { reason: c.state }, ...(c.reported ? { reported: c.reported } : {}) });
          throw write(entry, next).ok ? held(next, heldHold(next)) : revokedHold(entry, 'its record could not be written');
        }
        const next = journal.next(entry, { state: c.state });
        if (!write(entry, next).ok) throw revokedHold(entry, 'its record could not be written');
        const p = await prove(next);
        if (p.err) throw p.err;
        if (p.gone) throw hold(`${label(next)}: the dashboard this build created as ${id} is gone again; a later build may create "${name}".`);
        const f = await finish(p.entry, p.published, true);
        if (f.err) throw f.err;
        return f.id;
      },
    };
  }

  return Object.freeze({ openPlainDashboardPublication, recoverRecordedDashboard, readSavedSystemForm, classifyCreateAnswer: classify, consumeOrdinaryClaim });
}

// A publish an earlier run sent and did not confirm keeps the app's publish withheld until a recovery proves it - also on every retry in this
// invocation of a run whose recovery held its entry (the hold is re-applied without a read). An unreadable record may hide such a publish, so
// it withholds the app as well. Read-only: nothing is written or sent.
function blockPriorRisk(journal, barrier, only = () => true) {
  if (!barrier || typeof barrier.blockScope !== 'function') return;
  const q = journal.quarantined();
  if (q) { barrier.blockScope({ type: 'dashboard', id: '00000000-0000-0000-0000-000000000000' }, `the build's dashboard record (it could not be read: a publish an earlier run sent may not be confirmed)`); return; }
  for (const e of journal.entries()) if (e.pub === 'may-have-been-applied' && only(e)) barrier.blockScope({ type: 'dashboard', id: e.id }, `dashboard "${e.name}" (a publish an earlier run sent is not confirmed: it may have been applied \u2014 and may still take effect)`);
}

module.exports = { recoverRecordedDashboard, readSavedSystemForm, classifyCreateAnswer: classify, createDashboardPlainPublication };
