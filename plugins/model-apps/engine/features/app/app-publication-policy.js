'use strict';

// The build's ONE way to owe and to make an app publication - the port features use (`ctx.publication`).
//
// Features never publish the app themselves. They `queue` what they leave owed (a page placed as a draft, a view's
// table). Every app publish of the build - its own existing ones and the final flush - goes through `publishApp`
// (the publish phase, which publishes the app itself, reports its answer instead: see noteAppPublication below),
// which calls `appWrite.publish`: the build's own app writers (sdk-build.js appWriters), which
// publish through the SAME SDK instance as every other write of the app. So one publish pays everything queued for the
// app before it, and the flush publishes only what no publish has paid yet. Going through that instance is also what
// keeps an exact Main-form obligation binding: the SDK withholds (APP_MAIN_FORM_PUBLISH_WITHHELD) or refuses
// (APP_MAIN_FORM_PUBLISH_CONFLICT) any publish of an app whose exact membership it has not yet seen published, and only a
// publish through that instance is subject to it. A raw PublishXml (appWriters.publishPinned) or a second SDK client
// would not be, so once an app holds an exact obligation they are refused here.
//
// An exact obligation is settled by proof, never by a publish having happened: after EVERY app publish that was accepted,
// the port reads the app's PUBLISHED layer back (publishedMainFormsProof) and settles only on 'matches'. A proof
// holds for one publish only: a publish ships whatever the app's unpublished layer holds at that moment, and another
// writer can change the membership between two publishes of one build (the SDK releases its own exact guard once it has
// seen the list published, so its later publish is a plain PublishXml). So each later publish proves again, and an
// earlier match does not survive a later 'differs' or 'unreadable'.
//
// Because the SDK's guard is gone by then, such a later publish is also checked HERE first (withheldByDrift): the app's SAVED layer
// must still hold exactly the listed Main forms, or nothing is sent and the answer is the SDK's own withheld one. Without it a Main form
// another maker added since, and had not published, went live with this build's publish and was only reported afterwards. The check and the
// publish are two requests, so a change that lands between them is still caught only by the proof after the publish.
//
// A publish that was NOT accepted proves nothing about what the server now publishes, and may still have published:
//   - a throw (its answer was lost);
//   - kind 'failed' BY VALUE: the SDK catches every PublishXml error and answers it this way, so a connection dropped
//     after the server ran the publish arrives as { publish: { kind: 'failed', error: { code: 'CONNECTION_ERROR' } } };
//   - no answer, or any other kind.
// Each of these un-proves the app until a later accepted publish proves it again. The earlier proof is NOT re-read
// instead: a PublishXml the client gave up on can still be running on the server, so a read now could match and the
// publish land after it. Only the SDK's two refusals that send nothing keep the proof: APP_MAIN_FORM_PUBLISH_WITHHELD
// (no publish request was sent) and APP_MAIN_FORM_PUBLISH_CONFLICT (the guarded change set was refused with 412, so its
// PublishXml never ran). Every app publish of the build is judged this way, through `noteAppPublication`: publishApp
// and the flush call it, and the build's publish phase, which publishes the app itself, hands it the answer it got.
//
// A queued non-app target (a table whose view or form changed) is handed to its scope, in `scopes[kind]`:
//   owe(target)     -> true when the build's own publication of that scope will publish it (phase 8, for a table). The
//                      debt stays HERE, marked deferred, until the build reports that publication's outcome
//                      (noteScopePublished); a deferred target the build never reported on is published by the flush.
//   publish(target) -> publishes it, at flush, and answers the SDK's PublishResult
//                      ({ type, id, shipped, publish: { kind, error? } }); a throw is a failure too.
// The answer is typed: a debt is paid only by publish.kind 'submitted' | 'verified' | 'unverifiable' (PublishXml was
// accepted; 'unverifiable' only means its read-back was not possible, as publishTargets in sdk-build.js reads it).
// 'failed' - which the SDK answers BY VALUE, never as a throw; a 403 PublishXml comes back as
//   { publish: { kind: 'failed', error: { code: 'CONNECTION_ERROR', statusCode: 403 } } }
// - and any other answer keep the target owed and report it in flush().failed, so a requested feature's publication
// never reads as done when it was not.
// A kind with no scope is never silently dropped: it stays owed and `unsettled` reports it (PUBLICATION_SCOPE_UNBRIDGED).

const { currentAppLayer, exactMembershipOutcome, publishedMainFormsProof, readMainFormMembership } = require('../../managed/app-components.js');
const { lockRefusalText } = require('../../transport/retry-policy.js');

const WITHHELD = new Set(['APP_MAIN_FORM_PUBLISH_WITHHELD', 'APP_MAIN_FORM_PUBLISH_CONFLICT']);
const PUBLISHED = new Set(['submitted', 'verified', 'unverifiable']);

// Why a scope's publish answer does not pay its debt; undefined when it does (the answer shape: see the file header).
function scopeFailure(answer) {
  const kind = answer && answer.publish && answer.publish.kind;
  if (PUBLISHED.has(kind)) return undefined;
  if (kind === 'failed') return { code: (answer.publish.error && answer.publish.error.code) || 'PUBLISH_FAILED' };
  return { code: 'PUBLICATION_UNCONFIRMED' };
}
const guidKey = (id) => String(id || '').replace(/^\{|\}$/g, '').toLowerCase();

function policyError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// client: the DataverseClient of the build's SDK (provision.dataverse), for the published-layer proof.
function createAppPublication({ appWrite, client, scopes = {} } = {}) {
  // Owed publications, in queue order, one per kind+id; each keeps every reason it was queued for.
  const owed = new Map();
  // Apps whose exact Main-form membership was requested this run: appId -> { done, reason, name, mainFormsByTable, released }.
  // `released`: a publish since the last exact push may have reached the server, so the SDK may have let its guard go.
  const exact = new Map();
  const scopeOf = (kind) => (scopes && typeof scopes[kind] === 'object' ? scopes[kind] : null);

  async function notePublished(appId) {
    const key = guidKey(appId);
    owed.delete(`app:${key}`);
    const entry = exact.get(key);
    if (!entry) return null;
    // This publish is proven on its own (see the file header): an earlier match does not carry over, and if the read
    // below cannot be made the app stays unproven.
    entry.done = false;
    entry.reason = `app '${entry.name}': exact Main forms were published, but the published layer was not read back`;
    if (!client || typeof client.get !== 'function' || !entry.mainFormsByTable) {
      entry.reason = `app '${entry.name}': exact Main forms were published, but this build cannot read the published layer back to prove them; re-run to verify`;
      return { done: false, reason: entry.reason };
    }
    const proof = await publishedMainFormsProof(client, appId, entry.mainFormsByTable);
    if (proof.published === 'matches') {
      entry.done = true;
      entry.reason = undefined;
      return { done: true };
    }
    entry.reason = `app '${entry.name}': exact Main forms were published but the published layer read back as ${proof.published}${proof.reason ? ` (${proof.reason})` : ''}; publish the app and re-run`;
    return { done: false, reason: entry.reason };
  }

  // What one app publish answered, whichever path made it (see the file header). outcome: { error } for a throw, else
  // { answer } - the SDK's PublishResult, or undefined. Answers { accepted: true } or { accepted: false, code }: whether the
  // answer confirms the publish, not what the server holds (`published: false` is also the app definition's draft flag, which
  // tests/sdk-opt-ins.test.js allows in apps.js only).
  // Published pays what was owed for the app and proves an exact obligation again; anything else leaves both as they
  // are, except that a publish which may have reached the server un-proves the app.
  async function noteAppPublication(appId, outcome = {}) {
    const thrown = Object.prototype.hasOwnProperty.call(outcome, 'error');
    const publish = !thrown && outcome.answer && outcome.answer.publish;
    const kind = publish && publish.kind;
    const listed = exact.get(guidKey(appId));
    if (listed && !(kind === 'failed' && WITHHELD.has(publish.error && publish.error.code))) listed.released = true;
    if (PUBLISHED.has(kind)) {
      await notePublished(appId);
      return { accepted: true };
    }
    let code;
    let why;
    if (thrown) {
      code = (outcome.error && outcome.error.code) || 'APP_PUBLISH_FAILED';
      why = `its publish was not answered (${code})`;
    } else if (kind === 'failed') {
      code = (publish.error && publish.error.code) || 'APP_PUBLISH_FAILED';
      if (WITHHELD.has(code)) return { accepted: false, code };
      why = `its publish failed (${code}) and may have reached the server`;
    } else {
      code = 'PUBLICATION_UNCONFIRMED';
      why = 'its publish was not confirmed';
    }
    const entry = exact.get(guidKey(appId));
    if (entry) {
      entry.done = false;
      entry.reason = `app '${entry.name}': ${why}, so its published Main forms are unproven; re-run`;
    }
    return { accepted: false, code };
  }

  // Why the app's saved Main forms are not known to be exactly the listed ones, or null when they are.
  // `savedLayer`: a form that was never published (a Quick Create the maker is still drafting) is in the saved component list and in no plain read, which
  // answers the published forms only, so its type is read where the form is; else a healthy app would read as one with an unknown form:
  //   GET /systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,name,type,objecttypecode&$filter=formid eq 33333333-...
  // A form with a pending edit may come back once per layer; both rows name the same type and table.
  async function savedDrift(appId, mainFormsByTable) {
    if (!client || typeof client.get !== 'function' || !mainFormsByTable) return 'its saved Main forms cannot be read by this build';
    const layer = await currentAppLayer(client, appId);
    const read = layer.ok ? await readMainFormMembership(client, layer.appModuleIdUnique, mainFormsByTable, { strict: true, savedLayer: true }) : { reason: layer.reason };
    if (read.kind !== 'read') return `its saved Main forms could not be read (${read.reason})`;
    const off = read.tables.filter((row) => row.extras.length || row.missing.length);
    return off.length ? `its saved Main forms are no longer the listed ones: ${off.map((row) => `'${row.table}' (${row.extras.length} extra, ${row.missing.length} missing)`).join(', ')}` : null;
  }

  // The answer of an app publish that must not be sent, or null when it may be (see the file header). It is the SDK's withheld answer: nothing
  // was sent, so what is published stays proven, and the app stays owed for the flush. `why` rides on its error for the flush to report.
  async function withheldByDrift(appId) {
    const entry = exact.get(guidKey(appId));
    if (!entry || !entry.released) return null;
    if (typeof entry.mainFormsByTable === 'function') entry.mainFormsByTable = await entry.mainFormsByTable();
    const why = await savedDrift(appId, entry.mainFormsByTable);
    if (!why) return null;
    port.queue({ kind: 'app', id: appId, reason: 'exact Main forms' });
    return { type: 'app', id: appId, shipped: false, publish: { kind: 'failed', error: Object.assign(policyError('APP_MAIN_FORM_PUBLISH_WITHHELD', `app '${entry.name}': its publish was withheld and no publish request was sent, because ${why}. The change is saved; re-run the build to set the listed Main forms again and publish it`), { why }) } };
  }

  // One app publish through the build's app writer, noted. A throw is noted, then propagates.
  async function attemptApp(appId) {
    if (!appWrite || typeof appWrite.publish !== 'function') {
      throw policyError('APP_PUBLICATION_UNAVAILABLE', `app '${appId}' cannot be published: the build has no app writer`);
    }
    let answer = await withheldByDrift(appId);
    if (answer) return { answer, noted: { ...await noteAppPublication(appId, { answer }), why: answer.publish.error.why } };
    try {
      answer = await appWrite.publish(appId);
    } catch (error) {
      await noteAppPublication(appId, { error });
      throw error;
    }
    return { answer, noted: await noteAppPublication(appId, { answer }) };
  }

  // The SDK's PublishResult: { type, id, shipped, publish: { kind: 'submitted'|'verified'|'unverifiable'|'failed', error? } }.
  // It is handed back unchanged, so the caller's own reading of it (the build's partial-push report) still works. A
  // withheld exact publish comes back as kind 'failed' with the SdkError, not as a throw; a throw propagates.
  async function publishApp(appId) {
    return (await attemptApp(appId)).answer;
  }

  const port = {
    appWrite,
    // target: { kind: 'app'|'table'|..., id, reason, artifact? }.
    queue(target) {
      if (!target || !target.kind || !target.id) throw policyError('PUBLICATION_TARGET_INVALID', 'a queued publication needs a kind and an id');
      const scope = target.kind === 'app' ? null : scopeOf(target.kind);
      const key = `${target.kind}:${guidKey(target.id)}`;
      const entry = owed.get(key) || { kind: target.kind, id: target.id, reasons: [] };
      if (target.reason && !entry.reasons.includes(target.reason)) entry.reasons.push(target.reason);
      if (target.artifact && !entry.artifact) entry.artifact = target.artifact;
      // Handed to the build's own publication of the scope, but still owed here until that publication's outcome is
      // reported: a deferral is a promise to publish, not a publish. Queued again after a refusal, it is attempted again.
      delete entry.failure;
      if (!entry.deferred && scope && typeof scope.owe === 'function' && scope.owe(target) === true) entry.deferred = true;
      owed.set(key, entry);
    },
    owed: () => [...owed.values()].map((entry) => ({ ...entry, reasons: [...entry.reasons] })),
    // The ids of `kind` deferred to the build's own publication (scope.owe answered true) and not yet reported on.
    deferred: (kind) => [...owed.values()].filter((entry) => entry.kind === kind && entry.deferred).map((entry) => entry.id),
    // The build's own publication of a deferred target ran: `error` is its refusal (sdk-build.js publishTargets'
    // failed[].error), absent when it was published. Published pays the debt; a refusal keeps it owed, and the flush
    // reports it as failed without publishing it again (the build's publication already made its attempt and retry).
    noteScopePublished(kind, id, { error } = {}) {
      const key = `${kind}:${guidKey(id)}`;
      const entry = owed.get(key);
      if (!entry || !entry.deferred) return;
      entry.deferred = false;
      if (error === undefined) owed.delete(key);
      else entry.failure = { code: (error && error.code) || 'PUBLISH_FAILED' };
    },
    // Record what an exact-mode push proved (PushResult.appMainForms). Called for EVERY push of an app that asked for
    // exact membership; the last answer stands. A push that published the proven layer settles the app's publication.
    // The third argument is the app's name, or { name, mainFormsByTable } - the list the published-layer proof compares
    // with after a later publish; without it a later publish cannot settle the obligation.
    recordExact(appId, pushed, nameOrOptions = appId) {
      const options = nameOrOptions && typeof nameOrOptions === 'object' ? nameOrOptions : { name: nameOrOptions };
      const name = options.name || appId;
      const outcome = exactMembershipOutcome(pushed, name);
      exact.set(guidKey(appId), { ...outcome, name, mainFormsByTable: options.mainFormsByTable, released: outcome.done === true });
      if (outcome.done) owed.delete(`app:${guidKey(appId)}`);
      return outcome;
    },
    // For a run that publishes an app whose exact list an EARLIER build set, without pushing the app itself (a pages-only changed-only run): the list still holds, so each
    // publish is checked first and proven after, as one after this run's own push. `mainFormsByTable` is a function, asked at the first publish: a run that makes none reads nothing.
    expectExact(appId, { name, mainFormsByTable }) {
      if (!exact.has(guidKey(appId))) exact.set(guidKey(appId), { done: true, name, mainFormsByTable, released: true });
    },
    // The raw PublishXml of an app (publishPinned) skips the SDK's exact-membership guard, so it is refused for an app
    // that holds an exact obligation; the caller publishes through publishApp instead.
    assertRawPublishAllowed(appId) {
      if (exact.has(guidKey(appId))) {
        throw policyError('APP_PUBLISH_BYPASS_REFUSED', `app '${appId}' holds an exact Main-form obligation, so it is published only through the build's SDK writer`);
      }
    },
    // Whether the app holds an exact Main-form obligation (recordExact ran for it): a writer that publishes the app with
    // its own SDK hands that publish to publishApp instead, so the SDK's guard decides it before any PublishXml is sent.
    holdsExact: (appId) => exact.has(guidKey(appId)),
    publishApp,
    // For the publish phase, which sends the app's publish itself: asked first, as publishApp asks for its own.
    withheldByDrift,
    // For an app publish the build made outside publishApp (its publish phase's own target list): every attempt is
    // reported here, a throw as { error } and an answer - whatever it was, or undefined - as { answer }, so a publish
    // made elsewhere is judged by the same rule. There is deliberately no way to note an app published without its answer.
    noteAppPublication,
    // What makes the build nonzero: exact obligations not yet proven published, and owed targets nothing can publish.
    unsettled: () => [
      ...[...exact.entries()].filter(([, entry]) => !entry.done).map(([appId, entry]) => ({ appId, code: 'APP_MAIN_FORMS_NOT_EXACT', reason: entry.reason })),
      ...[...owed.values()].filter((entry) => entry.kind !== 'app' && !(scopeOf(entry.kind) && typeof scopeOf(entry.kind).publish === 'function'))
        .map((entry) => ({ kind: entry.kind, id: entry.id, code: 'PUBLICATION_SCOPE_UNBRIDGED', reason: `a ${entry.kind} publication of '${entry.id}' was queued, but this build has no way to publish it` })),
    ],
    // Publish every owed target once: apps through the build's app writer, bridged kinds through their scope. Answers
    // { published, withheld, failed }, a withheld app with `why` when this port withheld it: an app is published only by an accepted answer (as a scope is: a failed answer
    // reports its code, no answer PUBLICATION_UNCONFIRMED); a withheld app publish stays owed (the saved change is on the
    // app's pending layer) and is reported by code, never retried here. An unbridged kind is not attempted (see unsettled).
    async flush() {
      const out = { published: [], withheld: [], failed: [] };
      for (const [key, entry] of [...owed.entries()]) {
        if (entry.kind === 'app') {
          let code;
          let why;
          try {
            const { noted } = await attemptApp(entry.id);
            if (!noted.accepted) ({ code, why } = noted);
          } catch (error) {
            // A publish the build sent and could not account for stops the build (build/writer/publication.js owedPublishHalt): it is not a failure to report and go on from.
            if (error && error.stopsServiceWrites === true) throw error;
            code = (error && error.code) || 'APP_PUBLISH_FAILED';
          }
          if (!code) { out.published.push(entry.id); continue; }
          (WITHHELD.has(code) ? out.withheld : out.failed).push({ id: entry.id, code, ...(why ? { why } : {}) });
          continue;
        }
        const scope = scopeOf(entry.kind);
        if (!scope || typeof scope.publish !== 'function') continue;
        const reasons = [...entry.reasons];
        if (entry.failure) { out.failed.push({ kind: entry.kind, id: entry.id, code: entry.failure.code, reasons }); continue; }
        // A deferred target reaches this point only when the build never reported its own publication of it.
        let failed;
        try {
          failed = scopeFailure(await scope.publish({ kind: entry.kind, id: entry.id, artifact: entry.artifact, reasons }));
        } catch (error) {
          if (error && error.stopsServiceWrites === true) throw error;
          failed = { code: (error && error.code) || 'PUBLISH_FAILED' };
        }
        entry.deferred = false;
        if (!failed) { owed.delete(key); out.published.push(entry.id); continue; }
        entry.failure = failed;
        out.failed.push({ kind: entry.kind, id: entry.id, code: failed.code, reasons });
      }
      return out;
    },
  };
  return port;
}

// An app publish's answer (the SDK's PublishResult, { publish: { kind, error? } }) or the error its publish threw, kept on the build's `skipped` (sdk-build.js) as
// `appPublishLocked`, the lock's clause (engine/transport/retry-policy.js lockRefusalText; not enumerable: never printed or compared). A publish the customization lock refused
// sets it; only an answer that shows the service took a publish (PUBLISHED) clears it; any other answer proves nothing either way and leaves it. A lock's 429 is
// not sent again (engine/transport/http-client.js: it is not proven unsent), so the build ends incomplete on it (APP_PUBLISH_LOCKED). Answers what it was given.
function noteAppPublishLock(skipped, answer) {
  const publish = answer && typeof answer === 'object' && answer.publish && typeof answer.publish === 'object' ? answer.publish : null;
  if (publish && PUBLISHED.has(publish.kind)) delete skipped.appPublishLocked;
  else if (publish ? publish.kind === 'failed' : answer instanceof Error) {
    const locked = lockRefusalText(publish ? publish.error : answer);
    if (locked) Object.defineProperty(skipped, 'appPublishLocked', { value: locked, enumerable: false, configurable: true });
  }
  return answer;
}

module.exports = { createAppPublication, noteAppPublishLock };
