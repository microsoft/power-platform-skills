'use strict';
// The SDK's typed outcome of a write, as the engine reads it. The vendored SDK attaches to the error of a failed or unknown write
// a record it keeps privately and answers only through its own readers
// (`readSchemaWriteOutcome`, `readRecordWriteOutcome`, `readRemoteDeleteOutcome`), for example, for a table create whose answer
// was lost:
//   { outcome: 'unknown', operation: 'create', component: 'table', names: ['contoso_ticket'], code: 'SCHEMA_WRITE_UNKNOWN',
//     status: 0, retryable: false }
// The thrown error itself stays the transport's ConnectionError (code CONNECTION_ERROR, status 0), so a decision that reads only
// the error's own code sees a transport blip. The engine does not load the bundle, so the SDK facade, which holds it, binds the
// readers to the error it makes (dataverse-shim.js transportFailure) and this module answers what they say. The binding is a private
// field: the error prints, serializes and compares exactly as before, and nothing outside the facade can forge it.
// Engine rules: no Node API and no module state.
const { writeAnswerLost } = require('./answer-evidence.js');
const { scopeOf } = require('../context/request-scope.js');

// The SDK's errors for a write it SENT and whose answer it lost: the write may have committed, and the SDK never sends it again. Each keeps the
// failure the write met - a 503, a 429, a reset - as its `cause` (and a status of its own), which rule 2 or 4 would read as "run the build again":
// that is the re-send the SDK refuses to make, so the retry policy treats these as NEVER, as an explicit `transient: false` is (retry-policy.js rule 1). Typed by the bundled SDK:
//   UPSERT_OUTCOME_UNKNOWN       upsertRecord: "the row MAY have been written; never re-read or re-sent"
//   APP_UPDATE_OUTCOME_UNKNOWN   an app update whose change set's answer proves nothing
//   BPF_CREATE_ROLLBACK_OUTCOME_UNKNOWN / BPF_DEACTIVATE_OUTCOME_UNKNOWN / BPF_REACTIVATE_OUTCOME_UNKNOWN
//                                a process step whose effect could not be confirmed; inspect it, do not replay it
//   ARTIFACT_CREATE_OUTCOME_UNKNOWN
//                                a form or view create whose answer was lost (its cause the transport's reset): the row may exist at the
//                                id the create sent, so a rerun must compare that id first - a whole-build retry would mint a new one. The build
//                                raises the same code itself for an ordinary create answered 502/503/504 or ended by a timeout or a reset
//                                that the SDK cannot see as lost (managed/push-outcome.js unansweredCreateHalt; unanswered-create.js unansweredCreateOf)
//   PUSH_SAVED_NOT_RECORDED      a push the service SAVED whose workspace record could not be written: the write committed, so a run again
//                                would send it a second time over a stale baseline; fetch the artifact again instead
//   WORKSPACE_MANIFEST_NOT_RECORDED
//                                the workspace's files changed after a write but its manifest update could not be confirmed: what the
//                                workspace says was sent is not known, so the write is not sent again
//   SCHEMA_WRITE_UNKNOWN / RECORD_WRITE_UNKNOWN / ARTIFACT_DELETE_UNKNOWN / CHANGE_SET_OUTCOME_UNKNOWN
//                                a schema write, record write, remote delete or change set the SDK sent and whose answer does not prove
//                                it applied ("whether it was applied is not known"; the SDK marks each `retryable: false`). Raised
//                                where the older bundle resolved, or kept the answer's own error, so a run again would re-send it
const OUTCOME_UNKNOWN_CODES = Object.freeze(new Set(['UPSERT_OUTCOME_UNKNOWN', 'APP_UPDATE_OUTCOME_UNKNOWN',
  'BPF_CREATE_ROLLBACK_OUTCOME_UNKNOWN', 'BPF_DEACTIVATE_OUTCOME_UNKNOWN', 'BPF_REACTIVATE_OUTCOME_UNKNOWN', 'ARTIFACT_CREATE_OUTCOME_UNKNOWN',
  'PUSH_SAVED_NOT_RECORDED', 'WORKSPACE_MANIFEST_NOT_RECORDED',
  'SCHEMA_WRITE_UNKNOWN', 'RECORD_WRITE_UNKNOWN', 'ARTIFACT_DELETE_UNKNOWN', 'CHANGE_SET_OUTCOME_UNKNOWN']));

class Stamp {
  constructor(target) { return target; }
}
class OutcomeReader extends Stamp {
  #read;
  constructor(target, read) { super(target); this.#read = read; }
  static read(target) { return target !== null && typeof target === 'object' && #read in target ? target.#read : null; }
}

/** Bind `read` (error -> the SDK's typed outcome, or undefined) to `error`, the facade's own ConnectionError. Answers `error`. */
function bindWriteOutcome(error, read) {
  if (error !== null && typeof error === 'object' && typeof read === 'function' && OutcomeReader.read(error) === null) new OutcomeReader(error, read);
  return error;
}

// The bundle's own readers of a failed write's typed outcome, one per write family, tried in turn: the first that recognises the
// error answers. A bundle with none of them (an older one) gives null, so nothing is bound and the error reads as untyped.
const OUTCOME_READERS = ['readSchemaWriteOutcome', 'readRecordWriteOutcome', 'readRemoteDeleteOutcome'];
function bundleOutcomeReader(core) {
  const readers = OUTCOME_READERS.map((name) => core[name]).filter((read) => typeof read === 'function');
  return readers.length === 0 ? null : (error) => {
    for (const read of readers) {
      const outcome = read(error);
      if (outcome) return outcome;
    }
    return undefined;
  };
}

/** The SDK's typed outcome of the write `error` failed, when one is attached: { outcome, retryable, sent?, code, status, ... }, or null. */
function writeOutcomeOf(error) {
  const read = OutcomeReader.read(error);
  if (read === null) return null;
  let outcome;
  try { outcome = read(error); } catch { return null; }
  return outcome !== null && typeof outcome === 'object' && typeof outcome.outcome === 'string' ? outcome : null;
}

/** Whether the SDK says the write `error` failed must not be sent again: its outcome is not known and it is marked `retryable: false`. */
const mustNotResend = (error) => {
  const outcome = writeOutcomeOf(error);
  return outcome !== null && outcome.outcome === 'unknown' && outcome.retryable === false;
};

// How far down a failure's chain of causes a decision looks. Deeper than any failure the build raises (a halt, a step's wrapper, the SDK's error, the system error under it).
const MAX_CHAIN = 8;

/**
 * The errors of a failure, outermost first: the error and its causes. A cause that is not an object (a response body held as a string)
 * ends it; so does an SDK ConnectionError that carries an HTTP status, whose `cause` is the response body and not an error - and a body
 * is never read as one. The one walk the retry policy (retry-policy.js) and the lost-write readings below share, so both look exactly as deep.
 */
function causeChain(error) {
  const chain = [];
  const seen = new Set();
  let current = error;
  while (current !== null && typeof current === 'object' && !seen.has(current) && chain.length < MAX_CHAIN) {
    seen.add(current);
    chain.push(current);
    current = current.code === 'CONNECTION_ERROR' && current.statusCode > 0 ? null : current.cause;
  }
  return chain;
}

/**
 * Whether `error`, or an error of its `cause` chain, is a write whose answer was LOST (answer-evidence.js writeAnswerLost: the transport
 * Error the client threw, which the SDK keeps as the cause of its ConnectionError) that the SDK calls unknown and not to be sent again
 * (mustNotResend: on the SDK's own error). Both are needed: a timeout or a 5xx the SDK also calls unknown is no lost answer.
 */
function lostUnknownWrite(error) {
  const chain = causeChain(error);
  return chain.some(writeAnswerLost) && chain.some(mustNotResend);
}

// A lost write (lostUnknownWrite) whose caller read back what it would have produced, did not find it, and decided to stop: a run again
// of the build would send it a second time while the service may still be showing the first. Only that caller's decision stops the run
// again (retry-policy.js judgeFailure); a lost write no caller read back keeps the verdict it always had, so its step is run again and
// reads first. Held in a private field on the error the caller throws: it prints, serializes and compares as before, and nothing else can forge it.
class LostWriteStopMark extends Stamp {
  #stopped;
  constructor(target) { super(target); this.#stopped = true; }
  static has(target) { return target !== null && typeof target === 'object' && #stopped in target; }
}
/** Mark `error`, the failure of a lost write its caller read back and stopped on (above). Answers `error`. */
function markLostWriteStopped(error) {
  if (error !== null && typeof error === 'object' && !LostWriteStopMark.has(error)) new LostWriteStopMark(error);
  return error;
}
/** Whether the error `e` itself is a lost write its caller stopped on (markLostWriteStopped). */
const lostWriteStopped = (e) => LostWriteStopMark.has(e);

/** Whether the error `e` itself (not its causes) carries an outcome of 'unknown': the SDK's typed outcome, or the plain `outcome` field. */
function outcomeUnknown(e) {
  if (e === null || typeof e !== 'object') return false;
  if (e.outcome === 'unknown') return true;
  const typed = writeOutcomeOf(e);
  return typed !== null && typed.outcome === 'unknown';
}

// The codes that name a write whose outcome is unknown form one family, made by the SDK (UPSERT_OUTCOME_UNKNOWN,
// ARTIFACT_CREATE_OUTCOME_UNKNOWN, CHANGE_SET_OUTCOME_UNKNOWN, ...) and by the plugin (PUSH_OUTCOME_UNKNOWN, create-outcome-unknown,
// DATA_FIX_OUTCOME_UNKNOWN, ...). A code is an identifier the SDK or the plugin chose, never the service's words, so the family is
// matched on the code; codes the service sends (0x8004...) never match.
const UNKNOWN_OUTCOME_CODE = /outcome[-_ ]?unknown/i;

/**
 * Whether the error `e` itself says the write it failed may have applied: its outcome is unknown (outcomeUnknown) or its code names an
 * unknown outcome. The one reading the rule and flow guards ask of each link of a cause chain.
 */
const outcomeLeftOpen = (e) => outcomeUnknown(e) || (e !== null && typeof e === 'object' && UNKNOWN_OUTCOME_CODE.test(String(e.code || '')));

// The stop of a metadata create whose answer was uncertain (features/tables/lost-table-read-back.js): it holds for the rest of the invocation.
// Marked by a private key, so only a stop made here is one (ownSettled) - a `stopsServiceWrites` flag some
// other error under a halt carries is not this mark - and flagged `stopsServiceWrites` itself for the phase runner and the halt cleanup
// (build/apply-body.js). `kept` holds the create's failure (`createFailure`) and the read's (`readFailure`) apart from the stop's words.
const SETTLED = Symbol('settledStop');
const STOPPED = Symbol('runStopped');
const settledStop = (err, kept = {}, claims) => {
  for (const [key, value] of Object.entries(kept)) if (value !== undefined) Object.defineProperty(err, key, { value, enumerable: false, configurable: true });
  Object.defineProperty(err, SETTLED, { value: true, enumerable: false, configurable: true });
  Object.defineProperty(err, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
  if (claims instanceof Map) Object.defineProperty(claims, STOPPED, { value: true, enumerable: false, configurable: true });
  return err;
};
// Whether `err` is itself such a stop: its own mark only, no cause read.
const ownSettled = (err) => err !== null && typeof err === 'object' && Object.hasOwn(err, SETTLED);
// The claims of one invocation (lost-table-read-back.js claim), kept on `createdTables`, which outlives each attempt of the build; a run handed
// no such set keeps them for this attempt only. A settled stop registers itself on them (settledStop's `claims`), so the phase runner and the
// halt cleanup (build/apply-body.js) ask the invocation's own state whether a decision stopped the run (runStopped) - never a failure's chain,
// whose links an unrelated error may hold behind a getter, and which a wrapper of the stop need not keep.
const CLAIMS = Symbol('uncertainCreateClaims');
function invocationClaims(createdTables) {
  if (!(createdTables instanceof Set)) return new Map();
  if (!(createdTables[CLAIMS] instanceof Map)) Object.defineProperty(createdTables, CLAIMS, { value: new Map(), enumerable: false });
  return createdTables[CLAIMS];
}
// Whether the invocation made its app: `sent` before its create, or before a create an earlier run left unfinished is finished, and `live` once that ended in its publish. Noted by the one
// writer that creates it (build/writer/run-publish-app.js), and read once the build stops.
const APP_CREATED = Symbol('appCreated');
const noteAppCreated = (createdTables, state, id) => {
  const judged = id && appJudged(createdTables);
  if (judged) judged.id = String(id).toLowerCase(); // the app of a later attempt is this one
  Object.defineProperty(invocationClaims(createdTables), APP_CREATED, { value: state, enumerable: false, configurable: true });
};
// The app of the spec's unique name the preflight judged: `{ id, sent, approved }`, `id` null when there was none, `approved` whether the run may update an app that exists, `sent` what the create of a live app this run may finish unasked sent
// (features/app/unfinished-app.js). One object for every attempt; null when no preflight ran, or it could not read.
const APP_JUDGED = Symbol('appJudged');
const noteAppJudged = (createdTables, judged) => { Object.defineProperty(invocationClaims(createdTables), APP_JUDGED, { value: judged, enumerable: false, configurable: true }); };
const appJudged = (createdTables) => invocationClaims(createdTables)[APP_JUDGED] || null;
const appCreated = (createdTables) => invocationClaims(createdTables)[APP_CREATED] || null;
// The ledger of one invocation, kept on its claims but apart from them: every id it took for something it made or found, both ways, lower-case id ->
// intent and intent -> id, whoever stated it - the answer of a create (insert-outcome.js acknowledgedCreate), a global choice made or reused, or a read
// after an uncertain, refused or unconfirmed create (lost-table-read-back.js). No id is two things and nothing has two ids, across the attempts of the
// build; the same pair again is the same thing. Apart from the claims, because a later attempt reads everything those name again by its key
// (features/tables/entity-provision.js `earlier`), which what is only in the ledger does not need.
const LEDGER = Symbol('idsTaken');
// Takes `id` for `intent` and answers null; or answers what the ledger holds instead and takes nothing: `{ owner }`, the other thing with that id, or
// `{ had }`, the id `intent` has. `ask` looks only.
function takeId(claims, id, intent, ask = false) {
  if (!(claims[LEDGER] instanceof Map)) Object.defineProperty(claims, LEDGER, { value: new Map(), enumerable: false });
  const [ledger, key] = [claims[LEDGER], id.toLowerCase()];
  const [owner, had] = [ledger.get(key), ledger.get(intent)];
  if (owner !== undefined && owner !== intent) return { owner: owner.replace(/^[a-z]+:/, '') };
  if (had !== undefined && had !== key) return { had };
  if (!ask) ledger.set(key, intent).set(intent, key);
  return null;
}
// What the ledger holds for an intent (its id) or an id (its intent), or null.
const taken = (claims, key) => (claims instanceof Map && claims[LEDGER] instanceof Map && claims[LEDGER].get(key)) || null;
// The lookups the invocation's own acknowledged creates made, `contoso_task|contoso_ProjectId` (the lookup as it was spelled, which a bind must match), kept on what outlives the step that made them: the invocation's `createdTables`, or the
// data model's result where a caller has no such set. One found, or adopted after an answer that was lost, is not among them.
const keptOn = (name, make) => {
  const key = Symbol(name);
  return (holder) => {
    if (!Object.hasOwn(holder, key)) Object.defineProperty(holder, key, { value: make() });
    return holder[key];
  };
};
const lookupsMade = keptOn('lookupsMade', () => new Set());
// Kept the same way: every column this invocation made, lookups included, by its logical name (`contoso_task|contoso_projectid`); and what the waits for each new table have used
// (features/tables/new-metadata-lag.js), one budget a table for the whole invocation.
// A column adopted after a create whose answer was lost counts as made too: the worst of it is a wait.
const columnsMade = keptOn('columnsMade', () => new Set());
const waitsFor = keptOn('waitsFor', () => new Map());
// What the invocation's acknowledged creates made of the kinds the solution's creation record lists (build/writer/creation-record.js), each by the
// id its create was answered with, and that writer's own state beside them. Only the place that sent the create notes it, once it was answered:
// never something found, adopted after a lost answer, or answered with no usable id.
const creationsKept = keptOn('creations', () => ({ created: [] }));
const creationsOf = (createdTables) => creationsKept(invocationClaims(createdTables));
// When the service answered a create, by the id its answer names, on the service's own clock:
//   HTTP 204  OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(70816501-edb9-4740-a16c-6a5efbc05d84)   Date: Tue, 05 Jan 2027 12:00:01 GMT
// A process flow's create asks for the row (Prefer: return=representation), and that answer has no OData-EntityId: the row names it (measured). So may another part's.
//   HTTP 201  { "@odata.etag": "...", "workflowid": "70816501-edb9-4740-a16c-6a5efbc05d84", ... }   Date: Tue, 05 Jan 2027 12:00:01 GMT
// An answer without an id or a time - a part of a batch - says nothing. The time is kept by that id, so only the entry of the create this run made under it has it.
const ROW_IDS = ['workflowid', 'formid', 'appactionid', 'controlconfigurationid'];
const noteAnswer = (createdTables, sent, part = null) => Promise.resolve(sent).then((answer) => {
  const { 'odata-entityid': made, date } = Object((answer || {}).headers);
  const [, id] = /\(([0-9a-f-]{36})\)$/i.exec(String(made)) || (answer.status === 201 && /^([0-9a-f-]{36})$/i.exec(ROW_IDS.map((key) => Object(answer.body)[key]).find(Boolean))) || [];
  const at = Date.parse(String(date));
  if (id && answer.status < 300 && !Number.isNaN(at)) (creationsOf(createdTables).answered ||= new Map()).set(id.toLowerCase(), new Date(at).toISOString());
  // Noted here, as its one create is sent from several places.
  if (id && part && answer.status < 300) noteCreation(createdTables, part.kind, id, part.name, { table: part.table });
}).catch(() => undefined);
const noteCreation = (createdTables, kind, id, name, more) => {
  if (typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) creationsOf(createdTables).created.push({ kind, id: id.toLowerCase(), name: String(name), ...more });
};
// The answer to a write that was refused until those waits ran out carries the words of the stop, under this key on its body, which the SDK's error keeps as its cause.
const NOT_READY = Symbol('what the service does not know yet');
// What such a stop says to do. It promises nothing: a table or a column somebody removed meanwhile is answered in the same words as one the service is late with.
const RUN_AGAIN = 'Run the same command again in a few minutes: it goes on from what is already there. If it stops here again, check in Power Apps that the table, and the column or lookup, are still there.';
// The words of such an answer below `error`, or null; a stop that is worded already keeps its own.
const notReadyOf = (error) => (Object(error).code === 'metadata-not-ready' ? null : causeChain(error).map((e) => Object(e.cause)[NOT_READY]).find((words) => typeof words === 'string') || null);
// A single write may be retried after a definitive metadata refusal. Publishes, change sets, metadata creates and sealed dashboard creates use their own rules.
const ONE_WRITE = /\/v9\.\d\/(?:(?:savedqueries|savedqueryvisualizations|systemforms|appactions)(?:\([^)]*\))?|AddAppComponents|RelationshipDefinitions|EntityDefinitions\([^)]*\)\/Keys|\w+\/Microsoft\.Dynamics\.CRM\.CreateMultiple)(?:\?.*)?$/;
// A create of one of the kinds the solution's creation record lists: those whose own place notes them, and the parts that are told by what was sent.
const RECORDED_CREATE = /\/(EntityDefinitions|RelationshipDefinitions|workflows|appmodules|systemforms|appactions|controlconfigurations)(?:\?.*)?$/;
const PARTS = { systemforms: ['dashboard', null], appactions: ['button', 'contextvalue'], controlconfigurations: ['visualization', 'entitylogicalname'] };
// { kind, name, table } of such a part's create, e.g. POST /systemforms { name: 'Desk overview', type: 0, objecttypecode: 'none' }, or null. A form of a table is not listed.
function partOf(url, body) {
  const [, set] = RECORDED_CREATE.exec(url);
  if (!PARTS[set] || !body || typeof body !== 'object') return null;
  const [kind, of] = PARTS[set];
  if (kind === 'dashboard' && Number(body.type) !== 0) return null;
  return { kind, name: body.buttonlabeltext || body.name || body.uniquename || kind, table: (of && String(body[of] || '').toLowerCase()) || null };
}
// `sent`, the answer to a session's write (`args`: its url, body and options), handed when it is a 400 to what the build gave the session for one (`refusals.retry`, sdk-session.js
// REFUSED_WRITES). A request that carries a scope is one a gate made of its caller's and lets through once: it is looked at where the caller sent it, above that gate, so that what is sent
// again (`send`) passes every gate anew. One looked at below, and refused for good, is not asked again.
function refusedWrite(refusals, sent, verb, args, send) {
  const retry = refusals.retry;
  if (!retry || (verb !== 'post' && verb !== 'patch') || scopeOf(args[2])) return sent;
  if (verb === 'post' && RECORDED_CREATE.test(String(args[0]))) retry.answered(sent, partOf(String(args[0]), args[1])); // looked at beside the caller, who has the answer as it came
  if (!ONE_WRITE.test(String(args[0])) || (/\/systemforms(?:\?|$)/.test(args[0]) && String(args[1]?.type) === '0') || !retry.hasNewMetadata()) return sent;
  return Promise.resolve(sent).then((answer) => (refusals.retry === retry && answer && answer.status === 400 && !(NOT_READY in Object(answer.body)) ? retry.later(answer, verb, args, send, refusals.copyOf) : answer));
}
const runStopped = (held) => {
  const claims = held instanceof Set ? held[CLAIMS] : held;
  return claims instanceof Map && claims[STOPPED] === true;
};

// The write permission of ONE stock apply invocation. After a change set that creates a new table's ordinary columns fails, the build
// may create the columns one at a time, read the table's columns once, or send the change set again when the table is still settling
// (features/tables/lost-table-read-back.js decideBatch) - and each of those can create a column twice unless the build knows what was
// sent. It knows only when every layer the change set went through is the plugin's own, chosen by the plugin itself: the command line's
// apply (build-model-app.js, provision-entities.js), the exported runBuildCommand's apply and the Node engine host's `app.build` with
// its own defaults. Those compositions, and no other, mint a permission here when they start: on the engine input of the build root they
// make (permitWrites; build/apply-root.js reads it for the engine command's root only), or installed privately on the sessions they make
// themselves (transport/sdk-session.js INSTALL_WRITE_PERMISSION). Without one, a failed change set is settled by reading each column by its key.
//
// The permission is not a flag on a client, an option or a wrapper, so nothing a caller is handed carries it: a session made by any
// other composition, a client or a recorder a caller supplies, or a view a caller derives through the public `withTransport`, starts
// without one and can never be given one. Its proof is a private field, so a copy of its shape is not a permission. It lives in this
// module, which every session and transport already loads, so holding one loads nothing a command did not load before.
class WritePermission {
  #held = true;
  static holds(value) { return value !== null && typeof value === 'object' && #held in value; }
}
// Minted once per invocation, by the stock compositions only (pinned by scripts/tests/write-authority-graph.test.js).
const mintWritePermission = () => Object.freeze(new WritePermission());
// Whether `value` is a permission: checked where one is handed over or installed, so anything else is refused before it is kept.
const holdsWritePermission = (value) => WritePermission.holds(value);
// The verdict, read where the fallback is decided: by a session before it hands a change set's dispatch a receipt, and by the
// change set's recorder when it seals its evidence (transport/dataverse-requests.js openRecorder).
const writeAuthorized = (value) => WritePermission.holds(value);
// The private keys: the engine input's member a stock composition's build root reads its permission from (permitWrites), a session's
// installer of a minted permission on a session the composition has just made, and a session's derivation of a view over one of the
// engine's own transport layers that keeps the session's permission. Unregistered symbols, so only a module that requires this one can
// name them. None of them does anything without a permission: a session that holds none derives only views that hold none.
const WRITE_PERMISSION = Symbol('write permission');
const INSTALL_WRITE_PERMISSION = Symbol('install write permission');
const AUTHORIZED_VIEW = Symbol('authorized view');
// The engine input a stock composition hands its build root: the input as the command made it, with a permission minted for this make alone.
const permitWrites = (input) => Object.freeze({ ...input, [WRITE_PERMISSION]: mintWritePermission() });
// The permission an engine input carries (build/apply-root.js, the engine command's root only), or null.
const inputPermission = (input) => { const held = input !== null && typeof input === 'object' ? input[WRITE_PERMISSION] : null; return WritePermission.holds(held) ? held : null; };

// A GOVERNED PUBLISH that failed (build/writer/publication.js, teardown/reset-publishes.js): whether it was refused before anything was
// sent. Whether one that was sent may still have been applied is read from its answer by governed-answer.js (leftOpen).
//
// Whether a publish made by witnessPublish that failed was refused before anything was sent: true only when the session bound the tap and its
// own client was handed no write while the call ran, or when a lease refused the call before any transport and marked it so
// (answer-evidence.js markRefusedUnsent). A session that does not bind the tap (a test double, a view of the public `withTransport`) leaves
// the publish started: nothing shows it was not sent. A throw, a short answer or a shared failure says nothing of it either way.
function publishUnstarted(witnessed) {
  const evidence = witnessed.recorder.seal(witnessed.thrown ? witnessed.error : undefined);
  return evidence.bound ? evidence.writes.length === 0 : evidence.refused;
}

// Whether a raw PublishXml (sent through the engine's request client, not the SDK's publish) that threw `error` never left this
// process: the transport proved it never dispatched (answer-evidence.js markWriteNotSent), or a lease refused it before any transport
// (markRefusedUnsent, taken here: this is the call that made the write). Nothing else shows it.
function rawUnstarted(error) {
  const { writeNotDispatched, takeRefusedUnsent } = require('./answer-evidence.js');
  return causeChain(error).some((e) => writeNotDispatched(e) || takeRefusedUnsent(e) !== false);
}

module.exports = { bindWriteOutcome, bundleOutcomeReader, writeOutcomeOf, mustNotResend, causeChain, lostUnknownWrite, markLostWriteStopped, lostWriteStopped, outcomeUnknown, outcomeLeftOpen, OUTCOME_UNKNOWN_CODES, settledStop, ownSettled, invocationClaims, takeId, taken, lookupsMade, columnsMade, waitsFor, creationsOf, noteAnswer, noteCreation, NOT_READY, notReadyOf, RUN_AGAIN, refusedWrite, noteAppCreated, appCreated, noteAppJudged, appJudged, runStopped, mintWritePermission, holdsWritePermission, writeAuthorized, permitWrites, inputPermission, WRITE_PERMISSION, INSTALL_WRITE_PERMISSION, AUTHORIZED_VIEW,
  publishUnstarted, rawUnstarted };