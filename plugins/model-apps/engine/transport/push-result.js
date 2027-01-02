'use strict';
// THE PUSH RESULT IN THE SHAPE THE PLUGIN READS - the one place a newer SDK's typed push outcome is turned back into the result
// the plugin's callers were written against.
//
// The vendored SDK answers `pushArtifact`, `pushPrepared`, each `pushAll` item and each deferred `enrichDefaultViews` result with
//   { type, id, saved, shipped, publish, publishScope?, error?, warnings?, refreshed?, adoptedExisting?, appMainForms? }
// where `saved` is the single commit flag. A newer SDK drops `saved` for a discriminated `outcome`, e.g.
//   { type, id, outcome: 'saved', local: { kind: 'recorded' }, followUp: { kind: 'complete' }, publish, ... }
//   { type, id, outcome: 'unknown', error, knownEffects: [ ... ], primary: 'unknown', local, publish }
//   { type, id, outcome: 'notAttempted', reason: 'batchPreparationFailed', error }          (a pushAll item only)
// and an outcome is NOT one-to-one with `saved`: "saved" with a lost local record, "unknown" after a lost answer, and "partial"
// after a later row refused each need an answer of their own, and that answer differs by entry point. A single push may THROW
// (the plugin's callers expect a failure that is not one of four by-value refusals to be thrown); a batch item never does (a
// throw would lose every other item's result, and with them the saves the batch made).
//
// WHICH SDK. The mode is fixed when the adapter is made: a bundle that exports WorkspaceManifestNotRecordedError (the newer SDK's
// error for a batch whose manifest update failed; the vendored bundle has no such class) answers typed outcomes, and only then is
// the adapter wired in (engine/transport/sdk-facade.js). On the vendored bundle every function here returns what it is given,
// and the facade does not call it at all, so a push settles on exactly the job it did before. In the typed mode a legacy-shaped
// result is NOT accepted: it is not what that SDK makes, and `{ saved: true }` is not evidence of anything.
//
// The rules, row by row as the code below applies them (`legacy` = the shape above; R/N/- = local recorded/notRecorded/notAttempted):
//   saved - R                      saved:true. A follow-up step that failed or whose answer was lost keeps the save and warns -
//                                  never a throw, which a caller would answer by sending the committed create again. A publish
//                                  whose answer was lost stays `publish: { kind: 'unknown' }`, shipped:false, and warns that
//                                  whether the published version changed is not known: it is never reported as failed (which
//                                  would assert the old version is live) nor as shipped.
//   saved/adopted/unchanged - N    FINAL. The server holds the artifact; the workspace does not say so. single: throws
//                                  PUSH_SAVED_NOT_RECORDED; item: saved:false with it, and a warning naming the id. Either way the
//                                  error is `transient:false` and its facts say `resend: 'never'`, so no reading of the legacy
//                                  fields - saved:false, an error, no adoptedExisting - is a reason to push it again.
//   adopted - R                    saved:false, adoptedExisting:true, no error: an interrupted create's row, proven and kept.
//   unchanged - R                  saved:true; the facts say `unchanged`, so it is never evidence that this push created a row.
//   refused/failed/partial         by the error's CODE: one of the four the vendored SDK reported by value (BY_VALUE_CODES) is
//                                  saved:false with the error; any other is thrown by a single push and saved:false in a batch.
//                                  A partial whose local recording failed (N) keeps the remote error's code, made `transient:false`.
//   unknown                        never saved:true and never sent again: PUSH_OUTCOME_UNKNOWN (`transient:false`, the SDK's error
//                                  as its cause) - a 408, 429 or 5xx after a write would otherwise be read as a service blip and
//                                  the whole build run again. single: thrown; item: saved:false with it.
//   notAttempted                   item: saved:false with the SDK's PUSH_NOT_ATTEMPTED error. single: refused (a batch-only outcome).
//   anything else                  COMPAT_UNKNOWN_PUSH_RESULT (`transient:false`). A single push throws it; a batch item or an
//                                  enrichment result becomes a saved:false row carrying it, so the other items' receipts - saves
//                                  the server acknowledged - are kept. A result is read as plain data and checked against the
//                                  closed schema of its outcome (push-result-reading.js), not by its tag: a "saved" with no
//                                  follow-up, with a field it does not declare (`saved:false`, `error`), or with a getter, is not
//                                  a save this file can vouch for.
//
// The four by-value codes, and one change made knowingly. The vendored SDK threw a refusal its PREPARATION raised and returned by
// value only what its write raised. The newer SDK's `pushArtifact` (and only it) catches a preparation refusal and returns it as a
// zero-write `refused` result, which says nothing of the phase it came from - so it is read by its code like any other. The real
// case is a VERSION_CONFLICT: a view or app fetched clean and published in the session, the server's version moved since, pushed
// without an edit - the newer SDK refuses it before sending anything, where the vendored one sent the write and returned the
// server's refusal of it; both reach the caller as the same by-value `saved:false` row, the newer one having sent no write. A
// preparation refusal the vendored SDK threw (its published-token check) is a by-value row here too. Not every path is changed:
// `preparePush` still throws its preparation refusals, and a push refused at admission still rejects, so a caller that reaches
// those sees a throw as before. Nor do the callers read a row and a throw alike - the build halts a version-conflict row for good
// where a throw unwinds before that check, a declared reconcile reads the row as refused and the throw as unknown - which is why
// each caller's reading is settled where that caller is switched to the newer SDK, not assumed here.
//
// What the legacy fields cannot say rides beside them, non-enumerable (so JSON, a spread and a deep-equal of the legacy fields see
// nothing new), as `pushFacts` on the result or on the thrown error:
//   { type, id, outcome, local?, followUp?, effects?, knownEffects?, primary?, publish?, publishScope?, reason?, error?, resend? }
// with `publish` the SDK's own (a non-success legacy row says `notRequested`, as the vendored SDK said) and `resend: 'never'` on
// every result whose write may stand without the workspace knowing it (unknown, and any N).
//
// Engine rules: no Node API and no module state; the SDK (for its error classes and its partial-enrichment receipt) is injected.

// The codes the vendored SDK's single push returned by value (`saved:false` + error) instead of throwing, at SDK commit
// 4b8ec0d4d065: every other failure of a single push was thrown.
const BY_VALUE_CODES = Object.freeze(new Set([
  'ARTIFACT_ALREADY_EXISTS',
  'BUSINESS_RULE_API_UNAVAILABLE',
  'BUSINESS_RULE_LEFT_DEACTIVATED',
  'VERSION_CONFLICT',
]));

const NOT_REQUESTED = Object.freeze({ kind: 'notRequested' });

const {
  isObject, isText, hasOwn, malformed, lookup, dataOf, codeOf, messageOf, problemOf, canDefine, ownData, text, list,
  PENDING_PUBLISH, EAGER_ENRICHMENT, readResult, slots,
} = require('./push-result-reading.js');

// The refusals the host's own client makes of a write before it hands it to the transport, so they never leave the process:
// GATE_SCOPE_REFUSED, the compat facade's refusal of a call whose gate scope has closed (transport/dataverse-shim.js gateRefusal), and
// APP_HEADER_NOT_PLAIN_TEXT, the app header guard's refusal of a text that is not plain (engine/transport/app-header-writes.js).
const REFUSED_BEFORE_SEND = new Set(['GATE_SCOPE_REFUSED', 'APP_HEADER_NOT_PLAIN_TEXT']);

// NOT CLIENT_VERB_MISSING, the engine's refusal of a request whose required HTTP verb the host's client lacks (transport/request-port.js
// verbRefusal). It is made before the request leaves, but it says only that the ENGINE sent nothing for that one request, not that
// the push sent nothing: a transport view above the engine (a `withTransport` wrap) can send the request on its own and re-throw the
// refusal, a client's own method can reject with a copy of it or with the very object after sending, and an app push makes two
// POSTs. The SDK's `unknown` result names no dispatch that would tell these apart, so a push that ends in it is PUSH_OUTCOME_UNKNOWN,
// with the refusal as its cause (outcomeUnknown below).
const { dispatchVerb, declinable } = require('./request-port.js'); // the send-once transport's verbs decline as the worded transport's do

// The newer SDK, by the one export that only it has (see WHICH SDK above).
const answersTypedOutcomes = (core) => (isObject(core) || typeof core === 'function') && typeof core.WorkspaceManifestNotRecordedError === 'function';

// The one capability a caller reads to know that a compat SDK's remote deletes are GUARDED, and the same mark read for what it also says:
// the SDK answers typed push outcomes. Its home is the contract (engine/contract/typed-outcomes.js), so a module below this facade reads
// it without requiring the facade; these are that module's own objects, so the mark the facade sets (transport/sdk-facade.js) is the one every
// caller reads, whichever path it names.
const { GUARDED_DELETES, markGuardedDeletes, guardedDeletesOf, typedOutcomesOf } = require('../contract/typed-outcomes.js');

// The write mark of a typed SDK (engine/transport/answer-evidence.js, THE SEND RULE OF A TYPED SDK'S WRITE): the client sends a marked
// write once but for the documented throttle, so the SDK's one answer is the answer of its one send. The facade puts `sendsWritesOnce`
// between the host's client and the SDK's connection; with `typed` false (today's bundle) it hands the client back untouched. Each verb
// but `get` is a write; its options are its last argument, after the body for all but `delete`. They are marked IN PLACE: on the engine
// route they carry the call's ticket, which a gate admits only on that same object (engine/context/scope-lineage.js), so a copy would be
// refused, and a copy would lose the request scope stamped on them. Options that cannot take the mark (frozen) are refused before
// anything is sent: sent unmarked, the write could be sent twice under the SDK's one answer.
const WRITE_ONCE = Symbol.for('power-platform-skills.model-apps.typed-write-once');
const WRITE_VERBS = ['post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
function markWriteOnce(options) {
  const marked = options === undefined || options === null ? {} : options;
  if (typeof marked !== 'object' || !Object.isExtensible(marked)
    || !Reflect.defineProperty(marked, WRITE_ONCE, { value: true, enumerable: true, writable: false, configurable: false })) {
    throw new TypeError('a typed SDK\u2019s write was not sent: its request options cannot carry the send-once mark');
  }
  return marked;
}
function sendsWritesOnce(client, typed) {
  if (typed !== true || !client || typeof client !== 'object') return client;
  const marking = {};
  // Looked up on each read, as the facade's wordedClient reads a verb, so a verb the host's client gains or drops later is seen as it is.
  // Each verb is declinable (transport/request-port.js dispatchVerb): called with the refusal of a required verb's dispatch, its own
  // read of the client's verb declines too - read where it always was, before a write's options are marked, which can fail first.
  for (const verb of ['get', ...WRITE_VERBS]) {
    const at = verb === 'delete' ? 0 : 1;
    const marked = (url, given) => [url, ...Object.assign([...given], { [at]: markWriteOnce(given[at]) })];
    const send = verb === 'get'
      ? declinable((...args) => client.get(...args), (decline, ...args) => dispatchVerb(client, 'get', () => args, decline))
      : declinable(
        (url, ...given) => client[verb](url, ...Object.assign([...given], { [at]: markWriteOnce(given[at]) })),
        (decline, url, ...given) => dispatchVerb(client, verb, () => marked(url, given), decline),
      );
    Object.defineProperty(marking, verb, { get: () => (typeof client[verb] === 'function' ? send : undefined), enumerable: true });
  }
  return marking;
}

const identity = (value) => value;
const INERT = Object.freeze({ typed: false, single: identity, item: identity, batch: identity, publication: identity, enrichment: identity, enrichmentError: identity, batchError: identity });

function createPushResultAdapter(core, { typed = answersTypedOutcomes(core) } = {}) {
  if (!typed) return INERT;
  const sdkError = (code, message) => (core && typeof core.SdkError === 'function' ? new core.SdkError(code, message) : Object.assign(new Error(message), { code }));
  const byValue = (error) => BY_VALUE_CODES.has(codeOf(error));

  // A value the caller may read but a spread, JSON or an equality of the legacy fields does not carry.
  function attach(target, name, value) {
    if (!isObject(target) || !canDefine(target, name)) return false;
    Object.defineProperty(target, name, { value, enumerable: false, configurable: true, writable: false });
    return true;
  }
  const hidden = (target, name, value) => Object.defineProperty(target, name, { value, enumerable: false, configurable: true, writable: true });

  // What a refusal may say of a value it could not read: its own string keys and plain-data type and id, read without running
  // anything; a value whose very keys cannot be read says only that.
  function describe(value) {
    if (!isObject(value)) return { shape: value === null ? 'null' : typeof value };
    try {
      const keys = Reflect.ownKeys(value).filter((key) => typeof key === 'string');
      const tag = (key) => { const own = Object.getOwnPropertyDescriptor(value, key); return own && hasOwn(own, 'value') && isText(own.value) ? own.value : undefined; };
      return { shape: `{ ${keys.slice(0, 8).join(', ')} }`, type: tag('type'), id: tag('id') };
    } catch {
      return { shape: 'an object that could not be read' };
    }
  }

  // A shape this file does not know: never guessed at, never run again. The value is kept by reference as the SDK gave it.
  function refuse(what, value, problem) {
    const seen = describe(value);
    const error = sdkError('COMPAT_UNKNOWN_PUSH_RESULT', `${what} answered a push result this plugin does not know (${seen.shape}${problem ? `: ${problem}` : ''}); it is refused rather than read as saved or not, and nothing is sent again until the artifact is fetched and reviewed.`);
    hidden(error, 'transient', false);
    const facts = { outcome: 'unrecognised', problem: problem || 'shape', resend: 'never', result: value };
    if (seen.type) facts.type = seen.type;
    if (seen.id) facts.id = seen.id;
    attach(error, 'pushFacts', Object.freeze(facts));
    return error;
  }

  // A batch item or an enrichment result that is not a variant: a row that is plainly not a success, so the items beside it keep
  // their receipts.
  function refusalRow(value, what, problem) {
    const error = refuse(what, value, problem);
    const row = { type: error.pushFacts.type, id: error.pushFacts.id, saved: false, shipped: false, publish: NOT_REQUESTED, error };
    attach(row, 'pushFacts', error.pushFacts);
    return row;
  }

  // `result` is always an owned copy (readResult) from here on.
  function factsOf(result, extra) {
    const facts = { type: result.type, id: result.id, outcome: result.outcome };
    for (const key of ['local', 'followUp', 'effects', 'knownEffects', 'primary', 'publish', 'publishScope', 'reason', 'error']) {
      if (hasOwn(result, key)) facts[key] = result[key];
    }
    if (result.outcome === 'unknown' || (isObject(result.local) && result.local.kind === 'notRecorded')) facts.resend = 'never';
    return Object.freeze({ ...facts, ...extra });
  }

  // The legacy fields, in the vendored SDK's order. A non-success row is `shipped:false, publish:notRequested`, as it was there.
  function legacyRow(result, { saved, error, adoptedExisting, warnings }) {
    const success = saved === true;
    const published = success ? result.publish : NOT_REQUESTED;
    const row = { type: result.type, id: result.id, saved, shipped: success && published.kind === 'verified', publish: published };
    if (success && result.publishScope) row.publishScope = result.publishScope;
    if (error) row.error = error;
    const allWarnings = [...(result.warnings || []), ...(warnings || [])];
    if (allWarnings.length) row.warnings = allWarnings;
    if (result.refreshed) row.refreshed = result.refreshed;
    if (adoptedExisting) row.adoptedExisting = true;
    if (result.appMainForms) row.appMainForms = result.appMainForms;
    attach(row, 'pushFacts', factsOf(result));
    return row;
  }

  const said = (warnings, message) => message && warnings.some((w) => message.includes(w) || w.includes(message));

  // A save whose follow-up step failed or went unanswered, or whose publish went unanswered: the save stands, and each is a
  // warning - unless the SDK already worded it as one (it builds such an error from its warnings).
  function savedWarnings(result) {
    const own = result.warnings || [];
    const added = [];
    const followUp = result.followUp;
    if (followUp.kind !== 'complete') {
      const message = messageOf(followUp.error);
      if (!said(own, message)) added.push(`${result.type} ${result.id} was saved, but a step after the save ${followUp.kind === 'unknown' ? 'went unanswered' : 'failed'}${message ? `: ${message}` : ''}`);
    }
    if (result.publish.kind === 'unknown') {
      const message = messageOf(result.publish.error);
      added.push(`${result.type} ${result.id} was saved, but its publish went unanswered${message ? ` (${message})` : ''}: whether the published version changed is not known \u2014 read its published state before relying on it`);
    }
    return added;
  }

  // The error a push whose write may or may not have been applied ends in. NEVER run again: a lost answer to a 503 is not a blip
  // to retry but a write that may already stand, so `transient:false` (the plugin's retry policy reads it first, through the
  // cause chain) wins over the status of the SDK's error beneath it.
  //
  // But for a write the host's own client refused before it left (REFUSED_BEFORE_SEND). The typed SDK records every rejected dispatch as
  // `uncertain`, since a transport has no way to tell it the request never left, so it answers `unknown`. Such a refusal is handed on as
  // itself instead: it is as final (`transient:false`, never run again), and the maker reads the refusal, which says what to change,
  // rather than a lost answer that never happened. The compat facade's GATE_SCOPE_REFUSED keeps the gate run's marker, which the
  // configuration classifier (host/configuration-artifacts.js classifyFailure) reads to call it `nothing` ONLY when no mutation of its
  // scope was handed off, and `unknown` otherwise (an unmarked one included) - so it claims nothing the SDK's `unknown` did not.
  // The engine's CLIENT_VERB_MISSING is not among them (see REFUSED_BEFORE_SEND): it is the cause of the PUSH_OUTCOME_UNKNOWN, and a
  // write the push made before it stays named by the push facts (`knownEffects`), as on every result.
  // Of an app, what to do next is said by who pushed it: a build finishes or updates it when it is run again (build/build-halts.js nameWhatRerunNeeds). A form or a
  // view the next build reads back itself (build/writer/run-save-conflicts.js).
  const READ_BACK = { __proto__: null, app: '', form: '. Run the same command again: it reads the form first', view: '. Run the same command again: it reads the view first' };
  function outcomeUnknown(result) {
    if (typeof core.SdkError === 'function' && result.error instanceof core.SdkError && REFUSED_BEFORE_SEND.has(codeOf(result.error))) return withFacts(result.error, result, { final: true });
    const error = sdkError('PUSH_OUTCOME_UNKNOWN', `push ${result.type} ${result.id}: a write was sent and its answer was lost or ambiguous, so whether it was applied is not known. It is not sent again${READ_BACK[result.type] ?? `: fetch the ${result.type} and reconcile it before the next push`}.`);
    hidden(error, 'cause', result.error);
    hidden(error, 'transient', false);
    attach(error, 'pushFacts', factsOf(result));
    return error;
  }

  // An error the SDK made, carrying the facts of the result it came with; one that cannot take them is wrapped, never lost.
  // `final` makes it `transient:false`: an error already marked transient (or whose `transient` is not plain data) is wrapped
  // rather than rewritten, so the SDK's own object never says two things. `owned` always wraps.
  function withFacts(error, result, { final = false, code, message, owned = false } = {}) {
    const transient = (() => { try { return lookup(error, 'transient'); } catch { return { get: true }; } })();
    const reusable = !owned && isObject(error) && canDefine(error, 'pushFacts') && (!code || codeOf(error) === code)
      && (!final || (canDefine(error, 'transient') && (!transient || (hasOwn(transient, 'value') && transient.value !== true))));
    let target = error;
    if (!reusable) {
      target = sdkError(code || codeOf(error) || 'PUSH_FAILED', message || messageOf(error) || String(code || 'push failed'));
      hidden(target, 'cause', error);
    }
    if (final) hidden(target, 'transient', false);
    attach(target, 'pushFacts', factsOf(result));
    return target;
  }

  const ON_SERVER = { saved: 'was saved on the server', adopted: 'exists on the server (adopted)', unchanged: 'already matches the server' };
  // saved/adopted/unchanged with the workspace's record lost: final, whatever the local failure beneath it says.
  function notRecorded(result, options) {
    return withFacts(result.local.error, result, {
      ...options,
      final: true,
      code: 'PUSH_SAVED_NOT_RECORDED',
      message: `push ${result.type} ${result.id}: it ${ON_SERVER[result.outcome]}, but the workspace could not record it (${messageOf(result.local.error) || 'local failure'}). It is never pushed again: fetch it with overwrite and review it first.`,
    });
  }
  const notRecordedWarning = (result) => `${result.type} ${result.id} ${ON_SERVER[result.outcome] || 'may stand on the server'}, but the workspace did not record it: never push it again before fetchArtifact('${result.type}', '${result.id}', { overwrite: true })`;
  const unrecorded = (result) => isObject(result.local) && result.local.kind === 'notRecorded';

  // The legacy row of one valid typed result in a batch or an enrichment: never throws.
  function itemRow(result) {
    switch (result.outcome) {
      case 'saved':
      case 'adopted':
      case 'unchanged':
        if (unrecorded(result)) return legacyRow(result, { saved: false, error: notRecorded(result), warnings: [notRecordedWarning(result)] });
        if (result.outcome === 'adopted') return legacyRow(result, { saved: false, adoptedExisting: true });
        return legacyRow(result, { saved: true, warnings: result.outcome === 'saved' ? savedWarnings(result) : [] });
      case 'unknown':
        return legacyRow(result, { saved: false, error: outcomeUnknown(result) });
      case 'partial':
        return unrecorded(result)
          ? legacyRow(result, { saved: false, error: withFacts(result.error, result, { final: true }), warnings: [notRecordedWarning(result)] })
          : legacyRow(result, { saved: false, error: withFacts(result.error, result) });
      default: // refused, failed, notAttempted
        return legacyRow(result, { saved: false, error: withFacts(result.error, result) });
    }
  }

  // A single or prepared push's answer for one valid result: `{ row }`, or `{ error }` to be thrown.
  function singleAnswer(result) {
    switch (result.outcome) {
      case 'saved':
      case 'adopted':
      case 'unchanged':
        return unrecorded(result) ? { error: notRecorded(result) } : { row: itemRow(result) };
      case 'unknown':
        return { error: outcomeUnknown(result) };
      default: // refused, failed, partial
        return byValue(result.error) ? { row: itemRow(result) } : { error: withFacts(result.error, result, { final: unrecorded(result) }) };
    }
  }

  /** A batch item or an enrichment result: its legacy row; a malformed one is a refusal row, never a throw. */
  function item(value, what = 'pushAll') {
    const read = readResult(value, 'item');
    if (read.problem) return refusalRow(value, what, read.problem);
    try {
      return itemRow(read.result);
    } catch (thrown) {
      return refusalRow(value, what, problemOf(thrown));
    }
  }

  /** A single or prepared push: the legacy row, or the failure the plugin expects thrown. */
  function single(value, what = 'pushArtifact') {
    const read = readResult(value, 'single');
    if (read.problem) throw refuse(what, value, read.problem);
    let answer;
    try {
      answer = singleAnswer(read.result);
    } catch (thrown) {
      throw refuse(what, value, problemOf(thrown));
    }
    if (answer.error) throw answer.error;
    return answer.row;
  }

  const rows = (read, what) => read.map((slot) => (slot.problem ? refusalRow(slot.value, what, slot.problem) : item(slot.value, what)));

  /** A `pushAll` answer: every item by the item rule. Only an answer that is not a readable list is refused as a whole. */
  function batch(results) {
    let read;
    try {
      read = slots(results, 'pushAll');
    } catch (thrown) {
      throw refuse('pushAll', results, problemOf(thrown));
    }
    return rows(read, 'pushAll');
  }

  // A deferred enrichment record ({ updated, results, pendingPublish }) read into an owned copy: `results` slot by slot (the raw
  // list kept as `raw`), the other fields by the schema. A record that is not one says why as `problem` - and still hands over
  // the slots of any results list it could read, so the saves among them are not lost with it.
  function readRecord(value) {
    let raw;
    let read;
    try {
      const fields = new Map(ownData(value, 'record', false));
      raw = fields.get('results');
      read = slots(raw, 'record.results');
      for (const key of fields.keys()) if (key !== 'updated' && key !== 'results' && key !== 'pendingPublish') malformed(`record.${key} is not one of its fields`);
      const updated = list(text)(fields.get('updated'), 'record.updated');
      const pendingPublish = list(PENDING_PUBLISH)(fields.get('pendingPublish'), 'record.pendingPublish');
      return { updated, results: read, pendingPublish, raw };
    } catch (thrown) {
      return { problem: problemOf(thrown), results: read, raw };
    }
  }

  // The legacy record of a read one: its results mapped by the item rule. A pending publish that names a view whose save the
  // workspace did not record (`workspace: 'reconciliationRequired'`) keeps that field, and `pushFacts.reconciliationRequired`
  // lists those views; holding the table's publish back is the caller's decision.
  function mappedRecord(read) {
    const mapped = { updated: read.updated, results: rows(read.results, 'enrichDefaultViews'), pendingPublish: read.pendingPublish };
    const owed = [];
    for (const pending of read.pendingPublish) {
      for (const artifact of pending.artifacts) if (artifact.workspace === 'reconciliationRequired') owed.push({ type: artifact.type, id: artifact.id });
    }
    attach(mapped, 'pushFacts', Object.freeze({ results: read.raw, reconciliationRequired: Object.freeze(owed) }));
    return mapped;
  }

  // A refusal of a record that carries what its results list held: raw as `partialResults`, mapped as `legacyResults`.
  function carrying(error, read) {
    if (read.results) {
      hidden(error, 'partialResults', read.raw);
      hidden(error, 'legacyResults', Object.freeze(rows(read.results, 'enrichDefaultViews')));
    }
    return error;
  }

  /**
   * An `enrichDefaultViews` answer, read by the call that made it: with `{ publish: false }` the deferred record, mapped; otherwise
   * the publishing form `{ updated }`, as an owned copy. A record that is neither is refused, carrying any results it did hold -
   * raw as `partialResults`, mapped as `legacyResults` - so a save the server acknowledged is never lost with it.
   */
  function enrichment(answer, args = []) {
    const options = args[2];
    if (!(isObject(options) && options.publish === false)) {
      try {
        return EAGER_ENRICHMENT(answer, 'answer');
      } catch (thrown) {
        throw refuse('enrichDefaultViews', answer, problemOf(thrown));
      }
    }
    const read = readRecord(answer);
    if (!read.problem) return mappedRecord(read);
    throw carrying(refuse('enrichDefaultViews', answer, read.problem), read);
  }

  // The result whose error ended an enrichment: the SDK stops on a failed, partial or unknown result's own error, or on the
  // local error of a result the workspace did not record (SDK commit ac96a6ebc8eb, enrichDefaultViews' `enrichmentStop`).
  function stopOf(error, read) {
    for (let i = read.length - 1; i >= 0; i -= 1) {
      if (read[i].problem) continue;
      const { result } = readResult(read[i].value, 'item');
      if (!result) continue;
      if (result.error === error) return result;
      if (unrecorded(result) && result.local.error === error) return result;
    }
    return undefined;
  }

  // `thrown` carrying the mapped receipt. The SDK's own error is never written to: one this file did not make - and one that
  // would not take the receipt - is carried by a new error with the same code and message, `cause` the error beneath it (the
  // retry policy and the receipt readers both walk the cause chain, so neither reads it differently).
  function withReceipt(thrown, record, sdkOwn) {
    if (typeof core.withPartialEnrichment !== 'function') return thrown;
    const put = (target) => {
      try {
        core.withPartialEnrichment(target, record);
        return typeof core.readPartialEnrichment !== 'function' || core.readPartialEnrichment(target) === record;
      } catch {
        return false;
      }
    };
    if (!sdkOwn && put(thrown)) return thrown;
    const carrier = sdkError(codeOf(thrown) || 'PUSH_FAILED', messageOf(thrown) || 'enrichDefaultViews stopped');
    hidden(carrier, 'cause', thrown);
    const facts = dataOf(thrown, 'pushFacts');
    if (isObject(facts)) attach(carrier, 'pushFacts', facts);
    put(carrier);
    return carrier;
  }

  /**
   * An error `enrichDefaultViews` threw: its partial-enrichment receipt mapped and carried again, and the stop read by the result
   * it came from - a lost answer is PUSH_OUTCOME_UNKNOWN, a save the workspace did not record is PUSH_SAVED_NOT_RECORDED, both
   * final; any other stop is the SDK's error, wrapped with its result's facts. A receipt that is not a record is refused, its
   * results carried as a refused record's are.
   */
  function enrichmentError(error) {
    let thrown = batchError(error, 'enrichDefaultViews');
    let receipt;
    try {
      receipt = typeof core.readPartialEnrichment === 'function' ? core.readPartialEnrichment(error) : undefined;
    } catch {
      receipt = undefined;
    }
    if (receipt === undefined || receipt === null) return thrown;
    const read = readRecord(receipt);
    if (read.problem) {
      const refusal = carrying(refuse('enrichDefaultViews', receipt, read.problem), read);
      hidden(refusal, 'cause', thrown);
      return refusal;
    }
    const stop = stopOf(error, read.results);
    if (stop) {
      if (stop.outcome === 'unknown') thrown = outcomeUnknown(stop);
      else if (unrecorded(stop) && stop.local.error === error && stop.outcome !== 'partial') thrown = notRecorded(stop, { owned: true });
      else thrown = withFacts(error, stop, { final: unrecorded(stop), owned: true });
    }
    return withReceipt(thrown, mappedRecord(read), thrown === error);
  }

  /**
   * The answer of `publishArtifact` or, a list, of `publishArtifacts`. The SDK can report a publish as
   *   { type, id, shipped: false, publish: { kind: 'unknown', error: { code: 'CONNECTION_ERROR', statusCode: 503, url, cause: <the answer's body> } } }
   * The SDK can also report `unknown` for a definite 403 or 404 on a multi-target publish: a missing app can be refused after
   * the tables were published. The kind is not proof of publication and does not by itself rule out the existing per-target fallback.
   * It is handed on as `failed`, the kind every publisher here reads.
   *
   * The error decides what the publisher may do. The SDK sees one answer; the plugin's transport saw every send and classified each answer
   * (governed-answer.js), so it knows that a service protection 429 or a send that never left was not applied and may be made again, and which 429 is
   * the customization lock's. The client also distinguishes a definite HTTP refusal from a lost answer or an ambiguous status.
   * That evidence is on, or keyed by, the SDK's own error, so that error is handed on untouched. A success over an OData error
   * (statusCode 0, that body as the cause) is the exception: the client took it for a success, so nothing classed it. It, and an
   * answer with no error, are marked `publish-owed`: open whatever else they carry. Other answers stay untouched.
   */
  const contradicts = (error) => error.statusCode === 0 && isObject(error.cause) && !(error.cause instanceof Error) && (hasOwn(error.cause, 'error') || hasOwn(error.cause, 'Error'));
  function publication(answer) {
    const one = (result) => {
      if (result?.publish?.kind !== 'unknown') return result;
      const cause = result.publish.error;
      if (isObject(cause) && !contradicts(cause)) return { ...result, publish: { ...result.publish, kind: 'failed' } };
      const error = Object.assign(new Error(messageOf(cause) || 'The publish answer did not show whether it was applied.', { cause }), { code: 'publish-owed', transient: false });
      hidden(error, Symbol.for('power-platform-skills.model-apps.sdk-unknown-publish'), true);
      return { ...result, publish: { ...result.publish, kind: 'failed', error } };
    };
    return Array.isArray(answer) ? answer.map(one) : one(answer);
  }

  /**
   * An error a batch threw. WORKSPACE_MANIFEST_NOT_RECORDED is answered with a NEW error this file owns - the SDK's own is never
   * written to, and a frozen one could not be - of the same class, code and fields where the bundle exports the class, carrying
   * the SDK's error as its `cause`, the batch's `partialResults` as the SDK made them and their legacy rows (non-enumerable) as
   * `legacyResults`, read slot by slot so one malformed item never takes the others' receipts. It is `transient:false`: the batch
   * wrote, so running it again would send its saves twice.
   */
  function batchError(error, what = 'pushAll') {
    if (codeOf(error) !== 'WORKSPACE_MANIFEST_NOT_RECORDED') return error;
    const raw = dataOf(error, 'partialResults');
    let read;
    try {
      read = slots(raw, 'partialResults');
    } catch {
      read = undefined;
    }
    const operation = dataOf(error, 'operation');
    let owned;
    try {
      owned = new core.WorkspaceManifestNotRecordedError(isText(operation) ? operation : what, raw, dataOf(error, 'manifestError'), dataOf(error, 'primaryError'));
    } catch {
      owned = undefined;
    }
    if (!isObject(owned) || codeOf(owned) !== 'WORKSPACE_MANIFEST_NOT_RECORDED') {
      owned = sdkError('WORKSPACE_MANIFEST_NOT_RECORDED', messageOf(error) || `${what} changed workspace files, but their manifest update could not be confirmed.`);
      hidden(owned, 'partialResults', raw);
    }
    hidden(owned, 'cause', error);
    hidden(owned, 'transient', false);
    if (read) hidden(owned, 'legacyResults', Object.freeze(rows(read, what)));
    return owned;
  }

  return { typed: true, single, item, batch, publication, enrichment, enrichmentError, batchError };
}

module.exports = { createPushResultAdapter, answersTypedOutcomes, BY_VALUE_CODES, GUARDED_DELETES, markGuardedDeletes, guardedDeletesOf, typedOutcomesOf, markWriteOnce, sendsWritesOnce };
