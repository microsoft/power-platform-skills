'use strict';
// How a build reads the halt it stopped on: whether it may run again (isTransientHalt), how long it waits first (backoffMs, lockWaitMs),
// what it says of a managed publish no read could confirm (offerPublicationRisk), the maker's acceptance of that risk as a run starts
// (acceptPublicationRiskAtStart), and what a halt after an earlier attempt says of what that attempt left (stoppedAfterEarlierAttempts).
// Rules only: the build command's entry (scripts/build-model-app.js) and the engine's plan (engine/build/plan-run.js) read the same
// ones. Nothing here reads a clock or draws a random number: the jitter of a wait is the caller's `random` (Node's Math.random on the
// command line).
const { BuildHalt } = require('../transport/halt.js');
const { RETRY, judgeFailure, causeChain } = require('../transport/retry-policy.js');
const { appCreated } = require('../transport/write-outcome.js');
const { SQL_DEADLOCK_VICTIM } = require('../transport/http-client.js');
const { authorizeFlag } = require('../contract/cli-failure.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { publicationRiskApproval } = lazyFunctions(() => require('../managed/binding-facts.js'));
const { specDeclaresAttribute } = lazyFunctions(() => require('../contract/app-spec.js'));

// A managed publish whose answer was lost, and that no fresh read can settle (it carried only layers that were already live),
// blocks its scope across runs until the maker accepts the risk (managed-bindings.js acceptUncertainPublication). Every refusal
// over it carries the blocked dispatch as DATA (managed-bindings.js blockedPublication): { dispatchToken, approval:
// 'publication-risk:<scopeKey>/<dispatchToken>', remedy } - on the error itself when the publish protocol or the store threw it,
// on a cause when a feature's or the table publisher's halt wraps it (err.cause, err.cause.cause, ...). So the dispatch is read
// from those properties and never parsed out of a message. Answers { scope, dispatchToken, approval, remedy } or null.
function blockedPublicationOf(err) {
  const seen = new Set();
  for (let e = err, depth = 0; e && typeof e === 'object' && depth < 8 && !seen.has(e); e = e.cause, depth += 1) {
    seen.add(e);
    if (typeof e.dispatchToken !== 'string' || !e.dispatchToken || typeof e.remedy !== 'string' || typeof e.approval !== 'string') continue;
    // publication-risk:table:new_ticket/<dispatch> | publication-risk:dashboard:00000000-0000-0000-0000-000000000000/<dispatch>
    const m = /^publication-risk:(table|dashboard):([^/]+)\//.exec(e.approval);
    if (!m) continue;
    const scope = m[1] === 'table' ? { type: 'table', table: m[2] } : { type: 'dashboard', id: m[2] };
    // Only an approval that spells exactly this scope AND the dispatch the refusal carries: the round trip is the store's
    // spelling, so a refusal can never offer one dispatch's decision for another.
    if (publicationRiskApproval(scope, e.dispatchToken) !== e.approval) continue;
    return { scope, dispatchToken: e.dispatchToken, approval: e.approval, remedy: e.remedy, sent: e.sent };
  }
  return null;
}

const scopeLabel = (scope) => (scope.type === 'table' ? `table ${scope.table}` : `dashboard ${scope.id}`);

// A build that stops on a publish the customization lock refused (a solution import or another publish was running) says, last, where that
// leaves the maker: a run of the same command publishes it and does the steps this one did not reach. The governed publish's own stop names
// what was not published, so the instruction is added to its words; the SDK's words for its push of the app ("fetch the app and reconcile it
// before the next push") are another instruction and are replaced - the halt's cause keeps them. Only a refused PublishXml: a create the lock
// refused has its own words. The lock can answer after the publish ran, so what it was to publish is said to be unconfirmed, never not published
// (transport/governed-answer.js, the rule). Changes the halt's message; answers the halt.
function sayRunAgainAfterLock(halted, err) {
  // Told by the code first, so no other halt's chain of causes is read here: the governed publish's own stop, or the app's push, whose request
  // its cause names. (A web resource's and a page's publish the lock refused already say to run the command again.)
  const publish = halted.code === 'publish-owed'
    || (halted.code === 'PUSH_OUTCOME_UNKNOWN' && causeChain(err).some((e) => typeof e.url === 'string' && /\/PublishXml$/.test(e.url)));
  if (publish && require('../transport/governed-answer.js').lockHeld(err)) {
    const { RUN_AGAIN_AFTER_LOCK, notConfirmed, lookAt } = require('../support/publication-withheld-text.js');
    // e.g. "app-shell failed: push app 55555555-...: a write was sent and its answer was lost or ambiguous, ..."
    const pushed = halted.code === 'PUSH_OUTCOME_UNKNOWN' ? /\bpush (\w+) /.exec(halted.message) : null;
    halted.message = halted.code === 'publish-owed'
      ? `${halted.message}${/[.!?]$/.test(halted.message) ? '' : '.'} Everything saved before that publish stays saved; whether it took effect is not confirmed. ${RUN_AGAIN_AFTER_LOCK}`
      : `${halted.phase ? `${halted.phase} failed: ` : ''}the publish of the ${pushed ? pushed[1] : 'change'} was refused by the customization lock (HTTP 429) and was not sent again, and the build stopped. `
        + `Everything saved before it stays saved; ${notConfirmed(`the ${pushed ? pushed[1] : 'change'}`)}. ${lookAt(`the ${pushed ? pushed[1] : 'change'}`)} ${RUN_AGAIN_AFTER_LOCK}`;
  }
  return halted;
}

// What a halt over such a publish offers the maker: the remedy and the typed approval the refusal names, exactly as the
// refusal carries them, for the NEXT run. It records nothing. The approval names the dispatch it is printed for, and a run
// accepts it only as it starts, against the publishes its store holds unconfirmed then (acceptPublicationRiskAtStart). A key
// this run was given that matched none of those grants nothing later in the run: a dispatch made during the run has a token
// no earlier stop printed, so recording it here could only act on a decision the maker never saw. Never throws: the halt is
// what this run reports.
function offerPublicationRisk(err, { say } = {}) {
  const blocked = blockedPublicationOf(err);
  if (!blocked || typeof say !== 'function') return null;
  say(`a managed publish of ${scopeLabel(blocked.scope)} ${blocked.sent === false ? 'may have been sent' : 'was sent'} and could not be confirmed (dispatch ${blocked.dispatchToken}): ${blocked.remedy}. Check what is live there; to accept that this lost publish may still complete, run the build again with ${authorizeFlag(blocked.approval)}`);
  return blocked;
}

// Record the maker's typed acceptance of one blocked dispatch ({ scope, dispatchToken, approval }) and say what it did.
// Answers what the store answered ({ released }), or null when the store refused it before writing anything (the
// dispatch settled or changed under the lease, the store busy or full), so nothing was recorded and the scope stays
// blocked. Any other failure (the replacement was attempted and its answer or read-back failed: refusedBeforeWrite is
// not true) leaves the acceptance perhaps durable and perhaps not; the run must not go on as if nothing were recorded,
// nor say the scope stayed blocked, so it ends the invocation with a halt that sends nothing more and is never retried.
// The next build reads the store afresh and finds the dispatch either accepted or still blocked.
function recordPublicationRisk(store, blocked, say) {
  const detail = (e) => diagnosticText((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 300);
  try {
    const out = store.acceptUncertainPublication({ scope: blocked.scope, dispatchToken: blocked.dispatchToken, approval: blocked.approval });
    say(`accepted the risk of dispatch ${blocked.dispatchToken} (${blocked.approval}); ${(out && out.released ? out.released.length : 0)} managed group(s) owe their publish again. This run stays stopped: run the build again to publish it after the usual checks`);
    return out;
  } catch (e) {
    if (e && e.refusedBeforeWrite === true) {
      say(`--authorize ${blocked.approval} was not recorded: the store refused it before writing anything (${detail(e)}); dispatch ${blocked.dispatchToken} stays blocked`);
      return null;
    }
    const halt = new BuildHalt(`the build could not confirm whether it recorded the accepted risk of dispatch ${blocked.dispatchToken} (${blocked.approval}): the store's replacement was attempted and its answer was lost (${detail(e)}), so the acceptance may or may not be recorded. The build stopped before writing anything to the environment and sends nothing more in this run. Run the build again: it reads the store afresh and finds that publish either accepted (owed again, and published after the usual checks) or still unconfirmed, with the same approval to give.`, {
      phase: 'preflight', code: 'publication-risk-record-unconfirmed', recoverable: true, retry: RETRY.NEVER, cause: e,
    });
    // Nothing of this invocation may be sent after it (this is the first attempt, before any phase), so the final cleanup sends nothing.
    Object.defineProperty(halt, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
    throw halt;
  }
}

// The maker's decision, taken as the run starts and only then: every publish the store holds as sent and unconfirmed
// ('dispatching' or 'unconfirmed') whose exact typed approval (its scope AND its dispatch token) this run was given is
// accepted right after the store opens, before any phase and any service write. Waiting for a phase to stop on it is not
// enough: the stop does not always carry the dispatch as data. With --publish a declared form's table is confirmed only in
// the publish phase, so the app write, which the store's quarantine withholds, stops the build first; a removed
// declaration, or a run without the phase that would confirm it, stops the same way. The scope, dispatch token and approval
// are the store's own data (the same the printed remedy was made from), never parsed out of an earlier run's text. Only a
// key the CLI parsed into `publicationRisk` (authorizationKeys) counts: --allow-destructive, --approve all and every other key
// never do. A key for an earlier dispatch of the same scope, one already settled, or one for a dispatch that does not
// exist matches nothing here and grants nothing for the rest of the run (offerPublicationRisk only prints); it is reported
// as unused. A store that refuses before writing is said, and the run goes on as it would have; one whose write cannot be
// confirmed halts (recordPublicationRisk). Answers the dispatches it recorded.
function acceptPublicationRiskAtStart(store, accepted, say) {
  if (!(accepted instanceof Set) || !accepted.size) return [];
  const due = new Map();
  const readable = store && typeof store.snapshot === 'function' && typeof store.acceptUncertainPublication === 'function';
  if (readable) {
    for (const unit of store.snapshot().units()) {
      const pub = !unit.invalid && unit.group && unit.group.publication;
      if (!pub || (pub.state !== 'dispatching' && pub.state !== 'unconfirmed') || !pub.scope || typeof pub.dispatchToken !== 'string' || !pub.dispatchToken) continue;
      const approval = publicationRiskApproval(pub.scope, pub.dispatchToken);
      if (!accepted.has(approval)) continue;
      due.set(approval, { scope: { ...pub.scope }, dispatchToken: pub.dispatchToken, approval });
    }
  }
  for (const key of accepted) {
    if (due.has(key) || key.startsWith('publication-unseen:')) continue; // that one is decided where the table is published, by what is saved then
    say(`--authorize ${key} was not used: ${readable ? 'no publish this run\'s managed binding store holds unconfirmed is that dispatch (it may have settled, or the key was printed for another one)' : 'this run has no managed binding store to accept it in'}; it grants nothing in this run`);
  }
  const recorded = [];
  for (const blocked of due.values()) if (recordPublicationRisk(store, blocked, say)) recorded.push(blocked);
  return recorded;
}

// What a run says when a halt that ends the invocation before any service write (`stopsServiceWrites`, sdk-build.js
// haltOnUnconfirmedRetirements) stops it. The final cleanup sends nothing after such a halt (buildModelApp), so what an
// EARLIER attempt of this run left unsettled is warned about instead, with what recovers it:
//  - a table publish it deferred (`owedPublishes`, `[type, id, names?]` targets): the change is saved and not live, and the
//    next build publishes it (it reconciles the same views and forms and publishes their tables, unchanged ones too);
//  - a name column length it owed for a table it created (`owedLengths`, `{ table, column, asked, tried }`; one marked
//    `tried` already had its own warning): a later build leaves the column of a table it finds as it is, so the maker sets it.
// The halt's own words ("the build stopped before writing anything") are true of the attempt that raised it. A run past its
// first attempt had an earlier one end on a transient failure, and what that attempt sent stays sent, so from the second
// attempt on the halt is said again with that told apart. Its code, phase, findings and signal are the halt's own, so nothing
// that reads them changes, and it is never retried, like the halt it says again (only the retirement halt,
// managed-not-settled, the start-of-run publication-risk-accepted and publication-risk-record-unconfirmed halts, and the
// app pin halt APP_PIN_UNCONFIRMED, all RETRY.NEVER, carry the signal); on the first attempt the halt is returned as it is.
function stoppedAfterEarlierAttempts(err, attempt, owedPublishes, owedLengths, warn) {
  const say = (message) => { if (typeof warn === 'function') warn(message); };
  // The halt of an app whose component pin stayed unconfirmed (writer/run-publish-app.js finishPinHalt) stops the build after it has written, so what it owes
  // may be this attempt's own as well as an earlier one's: it is said of this build. Every other halt here stops before writing, as above.
  const pinHalt = !!err && err.code === 'APP_PIN_UNCONFIRMED' && err.stopsServiceWrites === true;
  const who = pinHalt ? 'this build' : 'an earlier attempt of this run';
  const nameOf = (t) => (Array.isArray(t[2]) && t[2].length ? t[2].join(', ') : `${t[0]} ${t[1]}`);
  const publishes = (Array.isArray(owedPublishes) ? owedPublishes : []).filter((t) => Array.isArray(t) && t[0] && t[1]);
  if (publishes.length) {
    say(`the build stopped before its publish phase and sends nothing more in this run; ${who} saved and did not publish ${publishes.map(nameOf).join('; ')} \u2014 the change is SAVED but the runtime still serves the previously published copy until the next build publishes it`);
  }
  for (const d of (Array.isArray(owedLengths) ? owedLengths : []).filter((x) => x && typeof x.table === 'string' && x.tried !== true)) {
    say(`table ${d.table}, which ${who} created, may not have its name column ${d.column} at ${d.asked} characters: the environment may have given it another length, and this run did not check (it sends nothing more); a later build leaves the column of a table it finds as it is, so check ${d.column} in Maker and set it to ${d.asked} characters if it differs`);
  }
  if (!(attempt > 1)) return err;
  const halt = new BuildHalt(`${err.message} That is attempt ${attempt} of this run: an earlier attempt ended on a transient failure and was retried, and what it had already sent stays as it is; nothing more is sent in this run.`, {
    phase: err.phase, code: err.code, recoverable: !!err.recoverable, retry: RETRY.NEVER, cause: err,
  });
  Object.defineProperty(halt, 'findings', { value: err.findings, enumerable: false, configurable: true });
  Object.defineProperty(halt, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
  // The pin halt's facts ride on the halt said again: the incomplete work, what the attempt owes, and what its steps left (disposal, command states).
  if (pinHalt) {
    for (const key of Object.getOwnPropertyNames(err)) {
      const fact = Object.getOwnPropertyDescriptor(err, key);
      if (!fact.enumerable && !Object.prototype.hasOwnProperty.call(halt, key)) Object.defineProperty(halt, key, fact);
    }
  }
  return halt;
}

// A build that stops with its app made, or half made, says to run the same command again; this adds, in one text for every such stop, what that run does with the app and what it needs besides.
// An app whose own first publish is not confirmed (`sent`): the next run finishes it unasked, live or not (features/app/unfinished-app.js), unless somebody changed it since. A publish
// left owed after the app's create was confirmed (`live`): unattended, the next run is an overwrite, which the preflight refuses without --allow-destructive (apply-preflight.js).
// A stop before the security phase also leaves the roles' access to be granted on tables the next run did not create, which needs approval by key (grant-admission.js, whose refusal lists them)
// but for a persona's access to a table this first build made (grant-first-build.js).
// `lost`: the push of an app that has no answer (transport/push-result.js), which names no next step of its own; `locked`: that step is said already (sayRunAgainAfterLock).
function nameWhatRerunNeeds(halted, createdTables, spec) {
  if (!halted) return;
  const made = appCreated(createdTables);
  const lost = halted.code === 'PUSH_OUTCOME_UNKNOWN' && /\b(?:push app |the publish of the app )/.test(halted.message);
  const { RUN_AGAIN, RUN_AGAIN_AFTER_LOCK } = require('../support/publication-withheld-text.js');
  const locked = halted.message.endsWith(RUN_AGAIN_AFTER_LOCK);
  const CHANGED = ' If somebody changed the app since, that run updates an app that exists: a run without prompts (--non-interactive) refuses that unless it is given --allow-destructive.';
  if (made && (halted.withheld || []).some((record) => /was deleted|\bneeds the maker's approval\b/.test(record.reason))) {
    // The roles' stop over a table made again, or one given rows (writer/grant-boundary.js, grant-recreated.js), says to run the command again, and that run can stop
    // twice more, once for each approval. Both are named here, so the maker is asked once.
    halted.message += ` That run can need two approvals from the maker: for access to a table that was made again or whose rows changed, by the --authorize key it lists, and for updating the app, which ${made === 'live' ? 'is already published' : 'counts as one that exists if somebody changed it since'} (--allow-destructive, for a run without prompts). Pass either only when the maker has approved it.`;
    return;
  }
  if (halted.code === 'publish-owed' && made === 'sent') {
    halted.message += ` This build created the app, so the next run finishes it.${CHANGED}`;
  } else if (halted.code === 'publish-owed' && made) {
    halted.message += ' This build created the app, so the next run updates an app that exists: a run without prompts (--non-interactive) refuses that unless it is given --allow-destructive. Pass that flag only when the maker has approved updating this app, or run the build interactively.';
  } else if (lost && !locked) {
    halted.message += made === 'sent'
      ? ` ${RUN_AGAIN}: it finishes the app this build created, or makes it when it is not there.${CHANGED}`
      : ` ${RUN_AGAIN}: it reads the app and writes what is missing.`;
  } else if (lost && made === 'sent') {
    halted.message += CHANGED;
  } else if (halted.code === 'metadata-not-ready' && made === 'sent') {
    halted.message += CHANGED;
  } else if (halted.code === 'metadata-not-ready' && made === 'live') {
    halted.message += ' The app is already published. An unattended rerun updates an existing app and needs --allow-destructive; pass it only with the maker\u2019s approval.';
  } else if (!(halted.code === 'app-name-taken' || halted.code === 'metadata-not-ready' || (lost && made) || (made === 'sent' && halted.message.includes(RUN_AGAIN)))) return;
  if ((made || halted.code === 'app-name-taken' || halted.code === 'metadata-not-ready') && ((spec.personas || []).length || (spec.roleGrants || []).length)) halted.message += ' If this build stopped before it gave the spec\u2019s roles their access, the next run can ask for approval of that access, and then lists the --authorize keys. It does not ask for a persona\u2019s access to a table this build made, unless somebody else has added rows to it since.';
}

// A failure is transient (safe to auto-retry, since the build is idempotent) when the SERVICE said so, by the
// structure of its answer: the HTTP status it answered (429, 502, 503, 504), a timeout or a reset of the
// transport, or a condition it names by the `error.code` of its answer (a customization or solution lock, SQL
// giving up waiting, a concurrent request on the same record, a SQL deadlock victim - the generic SQL error code
// with the platform's deadlock signature in the service's own answer - the lag of a column the spec creates). A
// status that is not one of those - a 403, a 404, a 400, a 500 - is final, whatever the answer says: an answer
// echoes what the maker named, and "SQL Timeout Reader" is a legal name for a view, a role, a persona, a flow,
// a page, and - `contoso_customizationlockexception` - a table. Only a failure that carries no HTTP status at
// all (a plain error, the words a helper reported by value) is read by the service's own words as a fallback:
// customization lock, concurrent-op guard, SQL timeout, "try again later". What the build or the maker named
// is never read: a halt's message quotes views, roles, personas, flows, pages, paths and the workspace's
// folder. So the decision is made from the STRUCTURE of the failure first, and the plugin's own text is out of
// it - host/retry-policy.js holds the rule (`judgeFailure`), and tests/halt-retry-policy.test.js holds every
// halt the build raises to a policy of its own. A failure that says it must not be retried (`transient: false`
// anywhere along its causes) or that the SDK or the plugin types as a refusal (VALIDATION_ERROR,
// VERSION_CONFLICT, a file system error) is never retried, whatever it quotes.
// NOTE: the engine's `recoverable` flag means "re-runnable phase", NOT "transient error", so it is
// deliberately NOT used here.
//
// `spec` (optional) enables the one condition that depends on what the build itself creates - the lag of a
// column the spec declares (see MISSING_ATTRIBUTE_CODES in host/retry-policy.js). Without it that condition never
// fires, so a caller that passes no spec gets exactly the classification it always had.
function isTransientHalt(err, { spec } = {}) {
  if (!err) return false;
  // A dashboard the build could neither add to its solution nor remove again says `transient: false`
  // (sdk-build.js): its message quotes the causes verbatim - a customization lock, "try again later" -
  // but the add and its undo were both refused just now, which is a person's to look at, and a dashboard
  // the build could not record (host/dashboard-creation-records.js) would be found by a retry as a lone name
  // match and reused outside the solution, the state the undo exists to prevent. One it recorded is added by
  // the maker's next run. `never` is that, and the typed refusals, and a status that says no.
  const judgement = judgeFailure(err, spec ? { declares: (table, column) => specDeclaresAttribute(spec, table, column) } : {});
  if (judgement.never) return false;
  if (judgement.transient) return true;
  // Here the failure carries no HTTP status at all. `text` is only what the service said - a halt's own
  // message, and what an error says of its url, are not in it - unless an error declares its own words
  // (`retryText`), and then those alone are.
  const msg = judgement.text;
  return (
    /CustomizationLockException|another solution (install|removal)|try again later|SQL timeout|concurrent [dD]elete/i.test(msg) ||
    // A SQL deadlock victim was rolled back, so the idempotent build can simply run again - the same
    // footing as the "SQL timeout" above, with a less ambiguous outcome (see SQL_DEADLOCK_VICTIM).
    SQL_DEADLOCK_VICTIM.test(msg)
  );
}

// Exponential backoff with jitter: ~3s, 6s, 12s (capped at 30s).
function backoffMs(attempt, random) {
  return Math.min(30000, 3000 * Math.pow(2, attempt - 1)) + Math.floor(random() * 1000);
}

// The wait before the next run after a web-resource publish the customization lock refused (host/retry-policy.js, publishLockRefusalOf): ~30 s, 60 s, 90 s, with the same jitter. The
// lock is held for as long as the operation that holds it runs - a solution import, another publish - which is a minute and more, so the ordinary backoff spent all
// three runs while it was still held (#848). The runs are the same three: only the wait before each is longer. 180 s in all, inside the five-minute budget a run
// allows itself for waiting out a throttle (engine/transport/throttle-budget.js), which a 429 draws from.
const LOCK_WAITS_MS = Object.freeze([30000, 60000, 90000]);
function lockWaitMs(attempt, random) {
  return LOCK_WAITS_MS[Math.min(attempt, LOCK_WAITS_MS.length) - 1] + Math.floor(random() * 1000);
}

module.exports = { sayRunAgainAfterLock, blockedPublicationOf, offerPublicationRisk, recordPublicationRisk, acceptPublicationRiskAtStart, stoppedAfterEarlierAttempts, nameWhatRerunNeeds, isTransientHalt, backoffMs, lockWaitMs };
