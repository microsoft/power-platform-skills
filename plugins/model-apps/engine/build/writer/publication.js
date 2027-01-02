'use strict';
// Publishing the tables and the app a build saved, and what a halted attempt still owes of it.
// Moved from host/sdk-build.js unchanged.

const { makeRunner, reportPartialPush } = require('../../features/tables/entity-provision.js');
const { publishTablesXml, readSavedNotPublished, describeSavedNotPublished } = require('../../managed/table-publish.js');
const { RETRY, isTransientStatus, judgeFailure, retryPolicyFor, lockRefusalText, witnessPublish, runStopped, failureWords, publishedCopy, answersEachTarget, missingAttributeOf } = require('../../transport/retry-policy.js');
const { notReadyOf } = require('../../transport/write-outcome.js');
const { serviceAnswerText, withCheckedDisplay } = require('../../contract/command-state-contract.js');
const { BuildHalt } = require('./common.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

// PublishXml is not idempotent in what it shows the maker: each one ships every saved layer of its scope live, and one the service is still
// running when its answer is lost, cut or refused by the customization lock may yet complete. Sending it again - per target after a failed
// envelope, from the cleanup after a halt, or from another attempt of the build - can publish a layer twice, or publish what another maker
// saved meanwhile. So every governed publish of the build is made with a write recorder's tap (retry-policy.js witnessPublish; sdk-session.js
// binds it), or, raw, as the session's governed publish (sdk-session.js GOVERNED_PUBLISH); either way the HTTP client classes each of its
// unsuccessful answers once (transport/governed-answer.js), and the class decides both whether the client sends it again and what the build
// does next. One that was SENT and whose answer is the customization lock's or proves nothing (governed-answer.js leftOpen: no answer, a cut
// or malformed one, a 408, a 5xx that is not a deadlock victim, a 429 that is not the service protection refusal) may have published its
// scope, and one the service is still running may yet do so: it is OWED, never sent again - not per target, not by the halt cleanup, not by
// another attempt of the build (owedPublishHalt). A publish refused before anything was sent (publishUnstarted), or by a definite
// answer (a definitive 4xx, a deadlock victim or a service protection refusal), takes the existing path. For an envelope, a
// definite refusal does not establish what happened to every scope.
const OWED = Symbol('owed');
// The key of a view's governed raw publish (transport/sdk-session.js GOVERNED_PUBLISH; registered, so nothing is loaded for it). A client
// without one - a test double, a view of the public `withTransport` - sends the publish as it always did.
const GOVERNED_PUBLISH = Symbol.for('power-platform-skills.model-apps.governed-publish');
const governed = (provision, send) => (provision && typeof provision[GOVERNED_PUBLISH] === 'function' ? provision[GOVERNED_PUBLISH](send) : send());
// How a failed publish is read (transport/governed-answer.js), and whether it was refused before anything was sent (transport/write-outcome.js):
// both taken by name only once a governed publish has failed, so a build whose publishes are answered loads neither.
const answerOf = () => require('../../transport/governed-answer.js');
const owe = {
  leftOpen: (failure, owner) => answerOf().leftOpen(failure, owner),
  lockHeld: (failure) => answerOf().lockHeld(failure),
  failureWords,
  publishUnstarted: (witnessed) => require('../../transport/write-outcome.js').publishUnstarted(witnessed),
  rawUnstarted: (error) => require('../../transport/write-outcome.js').rawUnstarted(error),
};
const LOCK_WORDS = 'was refused by the customization lock (HTTP 429)';
const sentAndOpen = (witnessed, failure) => failure?.code === 'publish-owed' || (owe.leftOpen(failure, witnessed.recorder.tap) && !owe.publishUnstarted(witnessed));
// A plain publish's failure (managed/table-publish.js publishTablesXml: `{ ok: false, reason }`, not enumerably carrying the error it threw,
// `thrown`, or the answer it got, under PUBLISH_RESPONSE, and its status and code, `answered`), as the error the stop reads and words.
const plainFailure = (outcome) => (outcome.thrown !== undefined ? outcome.thrown : Object.defineProperty(
  { statusCode: (outcome.answered || {}).status, dataverseCode: (outcome.answered || {}).dataverseCode }, answerOf().PUBLISH_RESPONSE, { value: outcome[answerOf().PUBLISH_RESPONSE] }));
// The stop of the governed publishes of one call site. `owed(open, proved)`: publishes left owed, `[label, error]` each (`proved`: the
// labels the same request proved published) - the publish phase stops on them, registered on the claims of `createdTables` (the
// invocation's set, or a function answering it: write-outcome.js invocationClaims), so no later attempt or cleanup sends them; the halt
// cleanup (`keepGoing`) only says each. `before(labels)`, asked before each publish: once the invocation is stopped (runStopped - by an
// owed publish or any other decision), no governed publish is sent, so a step that caught the stop and went on cannot send the scope again.
function owedPublishes({ keepGoing = false, warn, phase = 'publish', createdTables } = {}) {
  const held = () => (typeof createdTables === 'function' ? createdTables() : createdTables);
  // A lock's refusal is said in the same words whatever else its answer carried (its envelope's casing, its headers, its other fields).
  const words = (error) => (error === undefined ? 'its answer did not account for it' : owe.lockHeld(error) ? LOCK_WORDS : owe.failureWords(error));
  return {
    before(labels) {
      if (runStopped(held())) throw stoppedPublishHalt({ phase, owed: labels, createdTables: held() });
    },
    owed(open, proved) {
      if (!keepGoing) {
        throw owedPublishHalt({
          phase, owed: open.map(([label]) => label), why: [...new Set(open.map(([, error]) => words(error)))].join('; '), locked: open.some(([, error]) => error !== undefined && owe.lockHeld(error)),
          proved, cause: open.map(([, error]) => error).find((error) => error !== undefined), createdTables: held(),
        });
      }
      for (const [label, error] of open) {
        if (typeof warn === 'function') warn(`publish ${label} was sent and ${words(error)}, so it may still take effect; it was not sent again \u2014 the change is SAVED; ${error !== undefined && owe.lockHeld(error) ? `${answerOf().LOCK_ADVICE} Re-running the build publishes it again.` : 'check the app once the cause is cleared, and re-run the build, which publishes it again'}`);
      }
    },
  };
}
// The stop after a publish whose scopes are owed: `owed` the labels of what it was to publish (a table's saved views and forms, the
// app), `why` what the failure said (failureWords), `proved` the labels of the targets of the same request whose own answers proved
// them published, `locked` that the customization lock refused one (governed-answer.js lockHeld; its advice is LOCK_ADVICE). Never run again: a
// later attempt would send the publish again (markLostWriteStopped), and it is registered on the claims of the invocation's
// `createdTables` (write-outcome.js invocationClaims), so the build neither retries nor settles what an earlier attempt deferred
// (build/apply-body.js runStopped): nothing more is sent.
function owedPublishHalt({ phase, owed, why, locked = false, proved = [], cause, createdTables }) {
  const names = owed.join('; ');
  const kept = proved.length ? ` What the same request proved published stays published: ${proved.join('; ')}.` : '';
  const halt = new BuildHalt(`publish of ${names} was sent and ${why}, so it may still take effect; it was not sent again, and the build stopped.${kept} `
    + 'No read in this build can show whether it went live: a table\'s publish also ships its table and column labels and its charts, and an app\'s publish its navigation, and none of them is read back. '
    + (locked ? `The changes are saved. ${answerOf().LOCK_ADVICE} Re-running the build publishes them again.`
      : 'The changes are saved. Check the app once the cause is cleared, then publish it or re-run the build, which publishes it again.'), {
    phase, code: 'publish-owed', recoverable: true, retry: RETRY.NEVER, ...(cause !== undefined ? { cause } : {}),
  });
  return stopOwed(halt, typeof createdTables === 'function' ? createdTables() : createdTables);
}
// `halt`, made the stop of an owed publish: registered on the claims of the invocation, so nothing sends a publish after it.
function stopOwed(halt, createdTables) {
  const { markLostWriteStopped, settledStop, invocationClaims } = require('../../transport/write-outcome.js');
  markLostWriteStopped(halt);
  return settledStop(halt, {}, invocationClaims(createdTables));
}

// The stop of a governed publish asked for after the invocation stopped (write-outcome.js runStopped): a step that caught the stop and went
// on, or a later publish of the same scope, sends nothing. `owed` the labels of what it was to publish.
function stoppedPublishHalt({ phase, owed, createdTables }) {
  const halt = new BuildHalt(`publish of ${owed.join('; ')} was not sent: the build had already stopped on a publish it could not account for, and sends no publish after it. `
    + 'The changes are saved. Check the app once the cause is cleared, then publish it or re-run the build, which publishes it again.', {
    phase, code: 'publish-owed', recoverable: true, retry: RETRY.NEVER,
  });
  return stopOwed(halt, createdTables);
}

// The SDK's publish of one artifact (`send(tap)`: the SDK's publishArtifact with the tap as its last argument), witnessed: its own answer,
// or its own error thrown - but one sent and left open by its answer, or answered with a kind that does not account for it (`{ shipped: false,
// publish: { kind: 'unknown' } }`: managed/publish-answer.js publishAnswerUnaccounted), is handed to `stop` (owedPublishes) under `label`, and
// answers OWED when that returns.
// A publish answered 400 may be one Dataverse refused only because it does not know yet what this build has just made: then it is waited out (`sendLater`, steps.js publishLater), else answered as it came.
const refused400 = (outcome) => (outcome && outcome.publish && outcome.publish.kind === 'failed' ? Object(outcome.publish.error).statusCode : outcome && outcome.ok === false ? Object(outcome.answered).status : 0) === 400;
// Called only for such an answer, so a publish that is accepted makes no step more.
const waitedOut = (outcome, send, sendLater) => { const later = sendLater ? sendLater() : null; return later && later.names(outcome) ? later.again(outcome, send) : outcome; };
const unaccountedFor = (answer) => require('../../managed/publish-answer.js').publishAnswerUnaccounted(answer);
const sdkPublish = (provision, [type, id]) => (tap) => provision.publishArtifact(type, id, undefined, tap);
async function publishWitnessed(send, label, stop) {
  stop.before([label]);
  const witnessed = await witnessPublish(send);
  const { value } = witnessed;
  const unaccounted = !witnessed.thrown && unaccountedFor(value);
  const failure = witnessed.thrown ? witnessed.error : unaccounted || (value && value.publish && value.publish.kind === 'failed') ? (value.publish || {}).error : null;
  if (unaccounted || (failure !== null && sentAndOpen(witnessed, failure))) {
    stop.owed([[label, failure]], []);
    return OWED;
  }
  if (witnessed.thrown) throw witnessed.error;
  if (failure !== null) require('../../managed/publish-answer.js').noteNotApplied(value.publish);
  return value;
}

// Publish `entityTargets` (one artifact per table, `[type, id]`) and then the app, in ONE PublishXml
// envelope when the SDK offers `publishArtifacts`. MEASURED by the SDK: a PublishXml costs ~2-2.5 s
// even with nothing pending and parallel ones queue on the server - four one-table publishes took
// 10-19 s, one envelope 3.6-3.8 s, and folding the app into it saved ~2 s more.
//
// A failed envelope can report the same error for every target even if some scopes went live.
// For a definite refusal, such as HTTP 403 or a missing-record 404, keep the existing per-target
// fallback even if the SDK labels its results `unknown`. An answer that leaves the send open instead
// keeps its unproved targets owed; none is sent again. A preflight refusal (a target the workspace
// does not hold) throws before anything is published; when the session witnessed that nothing was sent,
// the per-target path then runs exactly as it did before this opt-in, and reports what it always did.
//
// `keepGoing` is for the halt path (settleOwedPublishes): there a target whose own publish THROWS is
// reported and the others are still published, because nothing else will publish them. The publish
// phase keeps the old behaviour - a thrown publish halts it - so a build reports that as it always did.
//
// A target is `[type, id]` plus an optional third element that names what the publish is FOR: the app's own
// label, or - for a table - the names of what its one publish ships. The publish phase fills it with the saved
// views and forms whose publishes were deferred onto the table (`publishReconciled`), its enriched default views,
// and the views, forms and charts this run created there and a chart whose description it wrote (`noteSaved`); the
// owed record a halted build hands to settleOwedPublishes carries only what was deferred. One artifact stands for
// its whole table in the envelope, so a
// bare `form <guid>` would name the table's untouched Main form in a "publish ... FAILED" or "could not be
// CONFIRMED" line, and say nothing about the view that is actually not live.
//
// Returns `{ appPublished, failed }`. `appPublished`: whether the app's own publish went through (a failed one, or no
// app target, is false). The ai-features re-confirmation reads it - an override saved in the app's unpublished layer is
// in force once the app is published, and the publish phase is what does that. `failed`: `{ target, error }` for each
// TABLE target whose last publish the SDK refused by value (`publish.kind === 'failed'`, after the retry below), so its
// saved changes are not live. This function only reports one (a warning); publishReconciledTables, which must not let
// the app be published ahead of such a table, halts on it. `publishedTargets`: each TABLE target (the same array) whose last
// publish answered with positive proof that it was sent and succeeded (`proves` below, after the retry) - what publishReconciledTables
// tells the commandStates observer was published; a caller that does not read it sees nothing new. `answers`: each target (the same
// array) -> the answer its last publish gave (the envelope's, or its retry's), which createTablePublication reads for the table the
// publish named (publishScope).
//
// `checked` is for a build with commandStates (createTablePublication passes it): every line it prints about a failed publish says only
// the checked facts of the answer (reportTablePush), never its text. Without it every line is the one 2.23.0 printed. `onProven(target,
// answer)`: told of each table target as soon as its answer proves its publication (createTablePublication's observer), so a later throw
// cannot take back what was proven; it is only told, and never changes a request, an answer or what is thrown. `withholdApp(earlier)`: asked right
// before EVERY send that holds the app - the envelope, and the app alone after a definite refusal or after its tables, which can be
// seconds later - and answers what the app's publish is answered with instead of being sent, or null to send it (app-publication-policy.js withheldByDrift).
// `earlier` is what the envelope that held the app came to, { answer } or { error }, once there was one: it was not accepted, and may have reached the server.
async function publishTargets(provision, runner, concurrency, entityTargets, askedApp, warn, { keepGoing = false, checked = false, onProven = null, phase = 'publish', createdTables, withholdApp = null, sendLater = null } = {}) {
  const labelOf = targetLabel;
  const report = (result, label) => reportTablePush(result, label, warn, checked);
  const stop = owedPublishes({ keepGoing, warn, phase, createdTables });
  // `instead`, of a publish that holds the app: what it is answered with instead of being sent, asked before every send, so also after a wait (waitedOut), in which another maker may have changed the app.
  const publishOne = async (target, label, instead = null) => {
    const send = () => publishWitnessed(sdkPublish(provision, target), label, stop);
    let value = instead ? await instead() : null;
    const again = async () => {
      if (instead) earlier = { answer: value };
      const held = instead ? await instead() : null;
      return held || (value = await send());
    };
    try {
      value = value || await send();
      if (refused400(value)) value = await waitedOut(value, again, sendLater);
    } catch (e) {
      if (!keepGoing) throw e;
      const why = checked ? serviceAnswerText(publishFailureFacts(e)) : (e && e.message) || e;
      // Thrown on by publishWitnessed, so this failure is one the witness showed was not applied: the old copy is served.
      if (typeof warn === 'function') warn(`publish ${label} FAILED: ${why} \u2014 the change is SAVED but the runtime still serves the previously published copy; the build is idempotent, so re-run it once the cause is cleared`);
      return undefined;
    }
    return value === OWED ? undefined : report(value, label);
  };
  const refused = (result) => !!(result && result.publish && result.publish.kind === 'failed');
  // The one proof of a publish, the app's own (appPublished) included: only a kind that says the request was sent and answered success
  // (engine/managed/publish-answer.js publishAnswerProvesPublication: submitted, verified, unverifiable: PublishXml answered 2xx, and only
  // the read-back that would confirm it was not possible). A no-request kind (`none`, `notApplicable`) and an answer that says nothing of
  // publishing prove nothing; a kind that does not account for the publish leaves its target owed (unaccountedFor).
  const { publishAnswerProvesPublication: proves } = require('../../managed/publish-answer.js');
  const failed = [];
  const publishedTargets = [];
  const together = typeof provision.publishArtifacts === 'function' && entityTargets.length + (askedApp ? 1 : 0) > 1;
  let earlier;
  const appAnswerInstead = async () => (askedApp && withholdApp ? withholdApp(earlier) : null);
  // Withheld before the envelope, the app is left out of it and answered so; the tables are published without it.
  const heldApp = together ? await appAnswerInstead() : null;
  if (heldApp) report(heldApp, labelOf(askedApp));
  const appTarget = heldApp ? null : askedApp;
  const publishAppAlone = () => publishOne(['app', askedApp[1]], askedApp[2], appAnswerInstead);
  const all = appTarget ? [...entityTargets, appTarget] : entityTargets;
  const isApp = (target) => !!appTarget && target[0] === 'app' && target[1] === appTarget[1];
  const answers = new Map();
  // Each table target whose answer proves its publication, told as it is received: a later target (or the retry of one) that THROWS ends
  // this call before it returns anything, and must not take back what was already proven (createTablePublication). Told once per target,
  // only when it proves (a refused, a notApplicable or a missing answer is never told), and the app never.
  const prove = (target, outcome) => {
    if (typeof onProven === 'function' && !isApp(target) && !refused(outcome) && proves(outcome)) onProven(target, outcome);
  };
  if (all.length > 1 && typeof provision.publishArtifacts === 'function') {
    // One envelope fails every target with the shared error and may already have published some of their scopes, so a target the envelope
    // left open is owed, not published again on its own. When it accounts for every target and none is left open, publish each
    // refused target once on its own. If it threw or answered short, fall back only if it did not leave a send open.
    stop.before(all.map(labelOf));
    const witnessed = await witnessPublish((tap) => provision.publishArtifacts(all.map(([type, id]) => ({ type, id })), undefined, tap));
    const results = witnessed.thrown ? null : witnessed.value;
    const whole = answersEachTarget(results, all);
    const anyOpen = whole && results.some((outcome) => refused(outcome) && owe.leftOpen(outcome.publish.error, witnessed.recorder.tap));
    const explicitlyOwed = whole && results.some((outcome) => refused(outcome) && outcome.publish.error?.code === 'publish-owed');
    const settled = whole && (explicitlyOwed || results.some(unaccountedFor)) ? false : whole ? !anyOpen || owe.publishUnstarted(witnessed) : witnessed.thrown ? !sentAndOpen(witnessed, witnessed.error) : owe.publishUnstarted(witnessed);
    if (appTarget && witnessed.thrown) earlier = { error: witnessed.error };
    if (whole && settled) {
      const retry = [];
      let appResult = heldApp || undefined;
      results.forEach((outcome, i) => {
        if (refused(outcome)) {
          retry.push(all[i]);
          if (isApp(all[i])) earlier = { answer: outcome };
        } else {
          report(outcome, labelOf(all[i]));
          answers.set(all[i], outcome);
          prove(all[i], outcome);
          if (isApp(all[i])) appResult = outcome;
          else if (proves(outcome)) publishedTargets.push(all[i]);
        }
      });
      for (const target of retry) {
        const retried = isApp(target) ? await publishAppAlone() : await publishOne(target, labelOf(target));
        answers.set(target, retried);
        prove(target, retried);
        if (isApp(target)) appResult = retried;
        else if (refused(retried)) failed.push({ target, error: retried.publish.error });
        else if (proves(retried)) publishedTargets.push(target);
      }
      return { appPublished: proves(appResult), appResult, failed, publishedTargets, answers };
    }
    if (!settled) {
      // Sent and left open: what a whole answer proves stays proved (and told), and every other target is owed. A short answer, or one
      // whose entries name other targets, is no answer: nothing in it is read.
      const open = [];
      let appResult;
      all.forEach((target, i) => {
        const outcome = whole ? results[i] : undefined;
        if (outcome && !refused(outcome) && !unaccountedFor(outcome)) {
          report(outcome, labelOf(target));
          answers.set(target, outcome);
          prove(target, outcome);
          if (isApp(target)) appResult = outcome;
          else if (proves(outcome)) publishedTargets.push(target);
        } else {
          open.push([labelOf(target), outcome ? (outcome.publish || {}).error : witnessed.error]);
          answers.set(target, undefined);
        }
      });
      stop.owed(open, publishedTargets.map(labelOf));
      return { appPublished: proves(appResult), appResult, failed, publishedTargets, answers };
    }
    if (!earlier) earlier = { answer: undefined };
  }
  const outcomes = await runner.mapLimit(entityTargets, concurrency, (async (target) => {
    const outcome = await publishOne(target, labelOf(target));
    prove(target, outcome);
    return outcome;
  }));
  entityTargets.forEach((target, i) => {
    const outcome = (outcomes || [])[i];
    answers.set(target, outcome);
    if (refused(outcome)) failed.push({ target, error: outcome.publish.error });
    else if (proves(outcome)) publishedTargets.push(target);
  });
  const appResult = appTarget ? await publishAppAlone() : heldApp || undefined;
  return { appPublished: proves(appResult), appResult, failed, publishedTargets, answers };
}

// What a publish target is FOR, in the words a warning or a halt prints: the names the target carries (a table's
// deferred and saved artifacts, the app's own label), else `type id`.
function targetLabel([type, id, label]) {
  return (Array.isArray(label) ? label.join(', ') : label) || `${type} ${id}`;
}

// The checked facts of a publication the SDK refused, for a build with commandStates (host/command-state-contract.js serviceAnswerText). The
// SDK answers a refused PublishXml BY VALUE ({ kind: 'failed', error }), its error made by the vendored SDK as, e.g.:
//   { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: 503, url: 'https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml',
//     message: 'HTTP 503 from https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml: <the service's text>',
//     cause: { error: { code: '0x80040220', message: '<the service's text>' } } }
// and a transport that got no answer as { code: 'CONNECTION_ERROR', statusCode: 0, message: 'Transport failure reaching ...: <text>' }.
// Only the status (an HTTP status, 100-599), the Dataverse code and the error's own code are taken, and serviceAnswerText checks each again
// (a 0x code, an upper-case system code); no message is, since every one of them can carry the service's text.
function publishFailureFacts(error) {
  const e = error && typeof error === 'object' ? error : {};
  const status = answerOf().answeredStatusOf(error); // only of an answer, never a number on an error that ended the request
  const body = e.cause && typeof e.cause === 'object' && e.cause.error && typeof e.cause.error === 'object' ? e.cause.error : {};
  return {
    problem: 'publish-refused',
    ...(status ? { status } : {}),
    ...(typeof body.code === 'string' ? { dataverseCode: body.code } : {}),
    ...(typeof e.code === 'string' ? { systemCode: e.code } : {}),
  };
}

// reportPartialPush for a publication, worded for the build it runs in. `checked` (a build with commandStates): a failed publish is said by
// its checked facts (publishFailureFacts), and one whose read-back could not confirm it by a fixed reason, since the SDK's reason can quote
// the service (e.g. `the publish step failed: <its message>`). The answer handed back is the SDK's own, untouched: what decides a retry, an
// app's proof or a halt reads its structured error. Without `checked` this IS reportPartialPush, so a build without commandStates prints
// what 2.23.0 printed.
function reportTablePush(result, label, warn, checked, sentLater = false) {
  if (!checked || !result || !result.publish || (result.publish.kind !== 'failed' && result.publish.kind !== 'unverifiable')) return reportPartialPush(result, label, warn, false, sentLater);
  const { noteNotApplied, notedNotApplied } = require('../../managed/publish-answer.js');
  const publish = result.publish.kind === 'failed'
    ? { kind: 'failed', error: { message: serviceAnswerText(publishFailureFacts(result.publish.error)), cause: result.publish.error } }
    : { kind: 'unverifiable', reason: 'the published layer was not read back' };
  reportPartialPush({ ...result, publish: notedNotApplied(result.publish) ? noteNotApplied(publish) : publish }, label, warn, false, sentLater);
  return result;
}

// ONE way the build publishes a table, and tells commandStates' observer (host/command-state-run.js createCommandStatePublicationObserver)
// what it published, so a table publication can no longer be added that the observer never hears about: every PublishXml of
// sdk-build.js that can name a table goes through a member of this (the contract test in command-state-publication-build.test.js reads
// this file and fails on one that does not; only the app's own publish, whose request names no table, is outside it).
//   plain    a PublishXml that names the tables (table-publish.js publishTablesXml): the envelope before the app
//   managed  the managed publisher's flush (managed-scope-publisher.js): one table's PublishXml each, `published` named; on a halt, what it
//            settled before it (`onHalt`)
//   sdk      publishTargets: one artifact per table, in one envelope when the SDK offers it, and the app
//   one      the SDK's publish of one artifact (a reconcile, the app publication's table scope, when no publish phase follows)
// Only a publication whose request named the table confirms it (the design: a real publication of the table after its latest row write).
// For the SDK that is an answer of a kind that proves the request was sent and answered (engine/managed/publish-answer.js
// publishAnswerProvesPublication) whose `publishScope` is the table's own entity envelope. The vendored SDK, run over a fake transport,
// sends a view's, a chart's, a form's and a table-bound dashboard's publish as `<entities><entity>t</entity></entities>` and answers
// `publishScope: { envelope: 'entity', entityLogicalName: 't' }`, also for each artifact of one batch; an unbound dashboard's as
// `<dashboards>` (envelope 'dashboard') and the app's as `<appmodules>` (envelope 'appmodule'), which name no table and confirm none.
//
// `observer` is null for a build without commandStates (and for a dry run): then nothing is told, and every request and every line is the
// one 2.23.0 made. With it (or with `checked`, which settleOwedPublishes passes after the build's proof is over), every line about a failed
// publication is said by its checked facts (host/command-state-contract.js
// serviceAnswerText), never the service's text. `observed` names the call site in the observer's snapshot (`path`). The observer only
// records; what it does or throws never changes a publication or a halt.
function createTablePublication({ observer = null, checked = !!observer, provision, runner, concurrency = 1, managedTables = null, warn, createdTables, refusals = null, sendLater = null } = {}) {
  const tell = (fn) => {
    if (!observer) return;
    try { fn(observer); } catch { /* told only */ }
  };
  const lc = (value) => String(value || '').toLowerCase();
  const names = (answer, table) => {
    if (!table || !answer || !answer.publishScope) return false;
    const { publishAnswerProvesPublication: proves } = require('../../managed/publish-answer.js');
    return proves(answer) && answer.publishScope.envelope === 'entity' && lc(answer.publishScope.entityLogicalName) === lc(table);
  };
  const sayRefusal = (outcome) => serviceAnswerText({ problem: 'publish-refused', ...((outcome && outcome.facts) || {}) });
  // An error a publication THROWS (the SDK's preflight of an artifact its workspace does not hold, a provider, a callback) is thrown on as
  // it is; with `checked` it carries, beside it, the checked words the halt says of it instead of its message (command-state-contract.js
  // withCheckedDisplay). A BuildHalt is the build's own words already (a throttle budget's stop), and is left as it is.
  const thrown = async (fn) => {
    if (!checked) return fn();
    try {
      return await fn();
    } catch (e) {
      if (!(e && e.name === 'BuildHalt')) withCheckedDisplay(e, serviceAnswerText(publishFailureFacts(e)));
      throw e;
    }
  };
  return {
    checked,
    // A plain publish, sent as the session's governed publish, that was sent and left open by its answer (governed-answer.js leftOpen; not one
    // that had no client to go out with, nor one proved never to have left: write-outcome.js rawUnstarted) stops the build owed: the caller
    // does not send its tables again through the SDK.
    async plain(client, tables, { observed = 'plain-before-app' } = {}) {
      const labels = (tables || []).map((logical) => `table ${logical}`);
      const stop = owedPublishes({ warn, createdTables });
      // `send` is each publish's own: the session keeps by it what it knows of the failure (governed-answer.js leftOpen's owner).
      let send;
      const publish = () => {
        if (labels.length) stop.before(labels);
        send = () => publishTablesXml(client, tables, { facts: checked });
        return governed(provision, send);
      };
      let outcome = await publish();
      if (refused400(outcome)) outcome = await waitedOut(outcome, publish, sendLater);
      tell((o) => o.observePlain(tables, outcome, observed));
      if (labels.length && !outcome.ok && outcome.unsent !== true && !(outcome.thrown !== undefined && owe.rawUnstarted(outcome.thrown)) && owe.leftOpen(outcome, send)) {
        stop.owed(labels.map((label) => [label, plainFailure(outcome)]), []);
      }
      return outcome;
    },
    async managed(tables, { phase, path, observed = 'managed-before-app' } = {}) {
      const flushed = await managedTables.flush(tables, {
        phase, path, ...(checked ? { onHalt: (partial) => tell((o) => o.observeManaged(partial, observed)), sayRefusal } : {}),
      });
      tell((o) => o.observeManaged(flushed, observed));
      return flushed;
    },
    async sdk(targets, appTarget, { tableOf = () => null, observed = 'sdk-before-app', keepGoing = false, phase, withholdApp = null } = {}) {
      // Each table is told as its answer proves it (publishTargets' onProven), not once the call returns: a later target that throws
      // ends the call, and the tables already proven stay told.
      const onProven = (target, answer) => {
        const table = tableOf(target);
        if (names(answer, table)) tell((o) => o.observeSdk([table], observed));
      };
      return thrown(() => publishTargets(provision, runner, concurrency, targets, appTarget, warn, { keepGoing, checked, onProven, withholdApp, createdTables, sendLater, ...(phase ? { phase } : {}) }));
    },
    // The app's own publish (run-publish-app.js appWriters.publish), witnessed as the tables' are; its answer is its caller's to report.
    app(label, send) {
      return publishWitnessed(send, label, owedPublishes({ warn, createdTables }));
    },
    // The app's publish the page backend made with an SDK of its own (run-publish-app.js placeViews), which failed with `cause`: one that may have
    // been applied (retry-policy.js maybeApplied) stops the build owed, as every other app publish does, so no later step sends it again.
    placed(label, cause) {
      if (cause?.code === 'publish-owed' || require('../../transport/retry-policy.js').maybeApplied(cause)) this.owed(label, cause, 'pages');
    },
    owed(label, error, phase) {
      owedPublishes({ warn, createdTables, phase }).owed([[label, error]], []);
    },
    // The same stop in the caller's own words, for what publishing the app does not finish: a page is published by its own publish.
    stopped: (halt) => stopOwed(halt, typeof createdTables === 'function' ? createdTables() : createdTables),
    // A raw PublishXml through the engine's request client (`send`: publishAppComponents), sent as the session's governed publish: one that
    // threw after it may have been sent and applied (governed-answer.js leftOpen, and not write-outcome.js rawUnstarted) stops the build owed
    // instead of being thrown on as it came.
    async raw(labels, send) {
      const stop = owedPublishes({ warn, createdTables });
      stop.before(labels);
      try {
        return await governed(provision, send);
      } catch (error) {
        if (owe.leftOpen(error, send) && !owe.rawUnstarted(error)) stop.owed(labels.map((label) => [label, error]), []);
        throw error;
      }
    },
    // One artifact's publish, witnessed as publishTargets' are: one sent and left open by its answer stops the build owed. A table refused here is kept (`refusals.tables`: refused-tables.js, loaded at the first), but for one its caller keeps (`keptElsewhere`: the app publication's own queue).
    async one(type, id, table, label, { observed, phase, keptElsewhere = false } = {}) {
      const keeps = refusals && table && !keptElsewhere, before = keeps && refusals.tables?.target(lc(table));
      const stop = owedPublishes({ warn, createdTables, ...(phase ? { phase } : {}) });
      const publish = () => publishWitnessed(sdkPublish(provision, [type, id]), label || `${type} ${id}`, stop);
      let outcome = await thrown(publish);
      if (refused400(outcome)) outcome = await thrown(() => waitedOut(outcome, publish, sendLater));
      const answer = reportTablePush(outcome, label, warn, checked, Boolean(keeps));
      if (names(answer, table)) tell((o) => o.observeSdk([table], observed));
      if (keeps && (refusals.tables || answer?.publish?.kind === 'failed')) (refusals.tables ||= require('./refused-tables.js').createRefusedTables()).note(lc(table), [type, id, label || `${type} ${id}`], answer, before);
      return answer;
    },
  };
}

// The halt for tables whose publish was refused before the app was written. `failed` is publishTargets' `{ target, error }` per table. The message names the saved artifacts, which are the maker's (a
// view called "SQL Timeout Reader"), and the service's answer to each. What decides whether a run again can help is each refusal's own structure - its status, its type, whether it says it must not be run
// again - never the names: it is run again for a 429 or a 503 (the build re-runs a throttled publish as it did before this publish moved ahead of the app), and NEVER when any one table's refusal is final,
// since the run would stop at that table again. The words that may decide are the answers' own (`retryText`, cut of the url each carries), never the names. The runner wraps this halt once more
// (makeRunner); the policy, the status and the words are read through that wrapper. `checked` (a build with commandStates): the message
// says each refusal by its checked facts (publishFailureFacts), never the service's text; the cause, the policy, the status and the words
// that decide a retry are the same.
function reconciledPublishHalt(failed, { checked = false } = {}) {
  const names = failed.map(({ target }) => targetLabel(target)).join('; ');
  const errors = failed.map(({ error }) => error);
  // The step says only that Dataverse has not caught up (entity-provision.js makeRunner) of a halt whose cause is such a refusal. That is the whole truth
  // only when every table's is one: with another beside it the cause is that one, and the text names them all.
  const cause = errors.find((error) => !notReadyOf(error)) || errors[0];
  const detail = errors.map((error) => (notReadyOf(error) || '').replace(/\.$/, '') || (checked ? serviceAnswerText(publishFailureFacts(error)) : (error && error.message) || 'refused') + lockRefusalText(error)).join('; ');
  // A column somebody removed, or one another maker's view or form names: the same answer as above, for what this build did not make.
  const missing = checked ? [] : [...new Set(errors.filter((error) => !notReadyOf(error)).map(missingAttributeOf).filter(Boolean).map(([table, column]) => `column ${column} of table ${table}`))];
  const final = errors.some((error) => retryPolicyFor(error) === RETRY.NEVER);
  const status = errors.map((error) => error && (error.statusCode || error.status)).find(isTransientStatus);
  const words = errors.map((error) => (error && typeof error === 'object' ? judgeFailure(error).text : '')).filter(Boolean).join('; ');
  return new BuildHalt(`publish ${names} FAILED before the app was written: ${detail} \u2014 the build stopped there, because the app's publish would leave the labels saved on these tables unpublished for good. The changes are saved. ${missing.length ? `Dataverse does not know ${missing.join(', ')}: put it back, or take it out of the view, chart or form that uses it. ` : ''}${require('../../support/publication-withheld-text.js').RUN_AGAIN}: it publishes these tables first, and then the app.`, {
    phase: 'app-shell', code: 'reconciled-publish-failed', recoverable: true, cause, retry: final ? RETRY.NEVER : RETRY.SERVICE, retryText: words, ...(status ? { statusCode: status } : {}),
  });
}

// The publishes a build still OWED when it stopped: the tables whose saved views and forms - the default
// views its deferred enrichment (4b) saved, and the existing views and forms its reconcile paths pushed -
// no completed publish phase (8) covered. `runSdkBuild` attaches them
// to the halt (`owedPublishes`) instead of publishing them there, because only its caller knows
// whether the halt is final: the CLI retries a transient one (a 429, a customization lock) at once,
// the retry saves those views again and owes their publish again, and a publish sent into that
// throttling would only fail the same way. The CLI keeps what each failed attempt owed, because a later
// attempt can halt before the step an earlier one owed from, until a publish phase pays it (`owedPaid`).
//
// On a FINAL halt the caller publishes them with this (`owed`: `[type, id, names?]` targets, see
// publishTargets). Before the publish was batched, the enrichment and every reconcile published each table
// as it went, so a build that stopped in a later phase left those tables live (live-verified, before and
// after the batching). Without this they would wait, saved but unpublished, for the full re-run that
// recovers from the halt - which saves them again and owes their publish again - and nothing makes an
// operator start one.
// Best-effort and per target: the halt is what the operator must see, so a failure is a warning, never a
// throw, and a target that cannot be published does not keep the others back.
//
// This runs only for a halt the build THROWS. A process killed outright (Ctrl-C, a crash, a closed
// terminal) settles nothing: what a reconcile had saved and deferred stays saved but unpublished until the
// next build, which publishes it (a clean workspace copy is still published, see publishReconciled). No marker
// outlives the process to say it is owed, and the CLI installs no signal handler that could write one. The
// default-view enrichment (4b), whose publish was deferred the same way first, has the same exposure.
//
// What this publishes is what the build DEFERRED, so the warning for a publish that failed names that. It is not all that is saved and
// not live: a table's publish ships everything saved on the table, so one that failed leaves every form, view and chart there not
// live; and what the build CREATED (a first build creates all of it) defers no publish and is owed none here. So after the publishes
// `tables` (the spec's: specTables) are read for what they hold saved and not published, and the warning says what that is - or that it
// could not be read, and which tables to publish. It is read AFTER the publishes, so what they made live is not claimed, and only for
// forms, views and charts (table-publish.js): a column or command saved and not published is not covered, and the line says so. Without
// `tables`, as the CLI passes none for a dry run or a build with no publish phase, nothing is read.
// `checked`: the halted build declared commandStates (build-model-app.js passes it when the run made the feature's observer), so a failed
// publish here is said by its checked facts too (createTablePublication), and so is a failed read of what is still saved and not published
// (describeSavedNotPublished `checked`); nothing is observed, since the build's proof is over.
async function settleOwedPublishes(provision, owed, warn, { tables, checked = false } = {}) {
  const targets = Array.isArray(owed) ? owed.filter((target) => Array.isArray(target) && target[0] && target[1]) : [];
  const say = (message) => { if (typeof warn === 'function') warn(`the build stopped before its publish phase; ${message}`); };
  if (provision && targets.length) {
    try {
      const settle = createTablePublication({ observer: null, provision, runner: makeRunner({ emit: () => undefined, total: 0 }), concurrency: 1, warn: say, checked });
      await settle.sdk(targets, null, { keepGoing: true });
    } catch (e) {
      say(`publishing the views and forms it had already saved FAILED: ${checked ? serviceAnswerText(publishFailureFacts(e)) : (e && e.message) || e} \u2014 the change is SAVED ${publishedCopy(e)}; the build is idempotent, so re-run it once the cause is cleared`);
    }
  }
  // An SDK with no raw client to read with is a test double: the real one always has it, so there is nothing to say about its absence.
  const client = provision && requestClientOf(provision);
  if (typeof warn !== 'function' || !Array.isArray(tables) || !tables.length || !client || typeof client.get !== 'function') return;
  try {
    const text = checked
      ? describeSavedNotPublished(await readSavedNotPublished(client, tables, { facts: true }), tables, { checked: true })
      : describeSavedNotPublished(await readSavedNotPublished(client, tables), tables);
    if (text) say(text);
  } catch { /* the halt is what the operator must see; a report on what else is not live never hides it */ }
}

// Fold the targets one halted attempt still owes (`err.owedPublishes`) into `byTarget`, keyed by `type:id`, for the
// CLI to settle once no retry follows. A later attempt can stop before a step an earlier one owed from, so the
// names an attempt recorded for a target are UNIONED with what the earlier ones recorded - "last attempt wins"
// would drop the names of whatever only the earlier attempt reached, and a failed settle would name too little.
function collectOwedPublishes(byTarget, owed) {
  for (const target of Array.isArray(owed) ? owed : []) {
    if (!Array.isArray(target)) continue;
    const key = `${target[0]}:${target[1]}`;
    const namesOf = (t) => (Array.isArray(t && t[2]) ? t[2] : []);
    const names = [...new Set([...namesOf(byTarget.get(key)), ...namesOf(target)])];
    byTarget.set(key, names.length ? [target[0], target[1], names] : target);
  }
  return byTarget;
}

// What a build says at its end of a table whose publish Dataverse refused (publish.js: the envelope and the table's own publish, both). The build goes on after such a refusal, and a later publish can have made the changes
// live all the same - the app's publish ships the forms it holds - so what is live is read, once for all such tables and only then: a build whose publishes went through asks nothing.
const MAX_NAMED = 10;
const named = (rows) => `${rows.slice(0, MAX_NAMED).map((row) => `${row.kind} '${row.name}'`).join(', ')}${rows.length > MAX_NAMED ? ` and ${rows.length - MAX_NAMED} more` : ''}`;

/**
 * Whether a refusal is one to look behind: the service answered the publish and refused it. Not one the customization lock refused, which leaves the build unfinished already (publish.js TABLE_PUBLISH_LOCKED), nor a sign-in
 * that lapsed (401) or a publish with no answer: the read would fail the same way, and the line printed when the publish failed says what is known.
 */
const isRefusal = (error) => { const status = answerOf().answeredStatusOf(error); return status >= 400 && status < 600 && status !== 401 && !require('../../transport/retry-policy.js').lockRefusalText(error); };

/**
 * Only what this run wrote counts as its own, by collection and id (transport/collection-answers.js WRITTEN_ROWS): a colleague's draft on the same table is not the build's to fail for, and a name can have changed since. What
 * else is saved and not live there is named, and not claimed to be this run's: an earlier run of the same spec that was refused too may have saved it.
 * @param {Map<string, { error: unknown }>} refused by table
 * @param {{ client: object, warn?: Function, markIncomplete: Function, checked: boolean }} port `checked`: a build with commandStates prints no text of the service
 */
async function settleRefusedPublishes(refused, { client, warn, markIncomplete, checked }) {
  const tables = [...refused].filter(([, { error }]) => isRefusal(error));
  if (!tables.length) return;
  const { WRITTEN_ROWS } = require('../../transport/collection-answers.js');
  const written = client && client.httpClient ? client.httpClient[WRITTEN_ROWS] : undefined;
  const read = written ? await readSavedNotPublished(client, tables.map(([table]) => table), { ids: true }) : { ok: false, reason: 'the client does not say what this run saved' };
  const say = (line) => { if (typeof warn === 'function') warn(line); };
  for (const [table, { error }] of tables) {
    if (!read.ok) {
      say(`table ${table}: its publish was refused above, and whether what this build saved there is live could not be read${checked ? '' : ` (${read.reason})`}. Look at it in the app, or run the same command again.`);
      continue;
    }
    const pending = read.byTable.get(table) || [];
    const own = pending.filter(({ row }) => written.has(row));
    // Whether it is this run's, no answer said: not called somebody else's, and not passed over. The next run knows its rows by their ids again.
    const maybe = own.length ? [] : pending.filter(({ row }) => written.mayHave(row, table));
    if (own.length || maybe.length) markIncomplete({ phase: 'publish', code: 'TABLE_PUBLISH_REFUSED', message: `table ${table}: its publish was refused (HTTP ${answerOf().answeredStatusOf(error)}), so ${own.length ? `these changes of this build are saved but not live: ${named(own)}.` : `what is saved there is not live: ${named(maybe)}. This run may have saved it: the answer to a create was lost.`} ${require('../../support/publication-withheld-text.js').RUN_AGAIN}.` });
    else if (pending.length) say(`table ${table}: its publish was refused above. What this run saved there is live, but not ${named(pending)}: an earlier run or somebody else saved that. The next publish of the table makes it live.`);
    else say(`table ${table}: its publish was refused above, but everything this build saved there is live now.`);
  }
}

module.exports = { collectOwedPublishes, createTablePublication, publishTargets, reconciledPublishHalt, settleOwedPublishes, settleRefusedPublishes };
