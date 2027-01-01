'use strict';
// The body of an APPLY of a build (build-model-app.js buildModelApp with --apply), run once the spec has been validated, under the
// app's build lease the caller holds (`buildLease`, which every attempt borrows): the destructive-approval record a run binds itself to,
// the partial-apply and command-state refusals, the pre-flight safety gate (apply-preflight.js), the whole-build retry loop with its
// waits, the settlement of what a halted run owes, the inline verify, the journal's close and the approval record's clean-up.
//
// Made over a host (createApplyBody); the text below is the entry's as it was, kept at its indent inside the factory. Its caller's
// `deps` are read member by member as the build always read them. What it may not reach for itself it takes from the host, every member
// at the entrance of a run, before its first effect (portsOnUse):
//   readApprovalRecord(ws), approvalFingerprint(ws), writeApprovalRecord(ws, removals, runId), deleteApprovalRecord(ws)
//                        the approval record's file I/O (read with the fingerprint of its bytes, the atomic write, the removal);
//   applySnapshotStore   { acquireLease(ws), releaseLease(lease) }: the workspace lease the approval record is changed under;
//   randomUUID()         the run's id (an approval record names the run that wrote it);
//   wait(ms)             a wait, when `deps` has no sleep; clock() the clock function itself (called bare, as Date.now was), when `deps`
//                        has no `now`; random() the draw function itself, handed to a retry's backoff at each wait;
//   url                  { parse(text) }: the parser a publish the customization lock refused is read with;
//   discoverOpDiffState(spec, provision)  the gate's read-only discovery, when `deps` has none;
//   createPassthroughCreates(), readConnections(env), createPublicationBarrier()  what a build with no root makes for itself;
//   describeWithheld, openBuildBindingGroups, collectOwedPublishes, settleOwedPublishes, settleOwedLengths, appUniqueName,
//   normalizePageSource, readVerifyManifest, applyWorkspaceOf, openerPorts, normalizeFormId  the Node bindings the build called them
//                        through, so that each is called as it always was.

const { portsOnUse } = require('../support/required-ports.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { PHASES, STAGES } = require('../support/stages.js');
const { cliEmit, printDryRunSummary, printCommandStateResult, reportCommandStatesOfHalt } = require('./build-console.js');
const { BuildHalt } = require('../transport/halt.js');
const { sayRunAgainAfterLock, offerPublicationRisk, acceptPublicationRiskAtStart, stoppedAfterEarlierAttempts, nameWhatRerunNeeds, isTransientHalt, backoffMs, lockWaitMs } = require('./build-halts.js');
const { RETRY, retryPolicyFor, throttleAskOf, publishLockRefusalOf, causeChain, runStopped } = require('../transport/retry-policy.js');
const { noteAppJudged } = require('../transport/write-outcome.js');
const { makeThrottleBudget, waitDoesNotFit } = require('../transport/throttle-budget.js');
const { finalOutcomesOf } = require('../support/push-facts.js');
const { DESTRUCTIVE_APPROVAL_FILE } = require('./apply-approvals.js');
const { destructivePreflight } = require('./apply-preflight.js');
const REFUSED_WRITES = Symbol.for('power-platform-skills.model-apps.refused-writes'); // transport/sdk-session.js: the session's own place for what a build keeps of its writes
// Loaded at the first call that needs them, as the entry loaded them.
const { commandStateMode, createCommandStatePublicationObserver } = lazyFunctions(() => require('../features/commands/command-state-run.js'));
const { specTables } = lazyFunctions(() => require('../managed/table-publish.js'));

const HOST = Object.freeze({
  readApprovalRecord: null, approvalFingerprint: null, writeApprovalRecord: null, deleteApprovalRecord: null,
  applySnapshotStore: Object.freeze(['acquireLease', 'releaseLease']), randomUUID: null, wait: null, clock: null, random: null,
  url: Object.freeze(['parse']), discoverOpDiffState: null, createPassthroughCreates: null, readConnections: null, createPublicationBarrier: null,
  describeWithheld: null, openBuildBindingGroups: null, collectOwedPublishes: null, settleOwedPublishes: null, settleOwedLengths: null,
  appUniqueName: null, normalizePageSource: null, readVerifyManifest: null, applyWorkspaceOf: null, openerPorts: Object.freeze([]), normalizeFormId: null,
});
const BODY_MEMBERS = Object.freeze(Object.keys(HOST));

function createApplyBody(host) {
const take = portsOnUse('createApplyBody', host, HOST);

// The body of buildModelApp, run once the spec has been validated - under the build lease `buildLease` for an apply, which every attempt below borrows.
async function buildModelAppHeld(spec, opts, deps, v, buildLease) {
  // Every host member this body (and the preflight it runs) uses, taken before its first effect and before it reads its arguments.
  const { readApprovalRecord, approvalFingerprint, writeApprovalRecord, deleteApprovalRecord, randomUUID, applySnapshotStore, wait, clock, random, url, discoverOpDiffState, createPassthroughCreates, readConnections, createPublicationBarrier, describeWithheld, openBuildBindingGroups, collectOwedPublishes, settleOwedPublishes, settleOwedLengths, appUniqueName, normalizePageSource, readVerifyManifest, applyWorkspaceOf, openerPorts: OPENER_PORTS, normalizeFormId } = take(...BODY_MEMBERS);
  const log = deps.log || (() => undefined);
  // Surface non-blocking validation advisories (e.g. a PRE-EXISTING duplicate page name the build does
  // not create - see validateAppSpec). These no longer HALT the build; they are narrated so the maker
  // knows about the ambiguity but an unrelated edit still applies.
  for (const w of v.warnings || []) log(`\u26a0 ${w}`);
  const counts = { ok: 0, skip: 0, error: 0 };
  const journal = deps.journal;
  // Tee the engine's progress events into the durable journal without touching the pure engine.
  const baseEmit = deps.emit || cliEmit(log, { apply: opts.apply, counts });
  // skill_completed telemetry counts an apply's steps per phase from the same events (lib/telemetry/skill-completed.js).
  const stepTally = opts.apply ? deps.stepTally : null;
  const emit = journal || stepTally
    ? (e) => { baseEmit(e); if (journal) journal.record(e); if (stepTally) stepTally.record(e); }
    : baseEmit;
  const sleep = deps.sleep || wait;
  // One budget for all the waiting a run does when a service throttles - the HTTP client's waits before it sends a throttled read, publish, delete or column create again, the page backend's waits between the sends of a page write (a `$batch` the
  // client never re-sends) and this loop's own waits before it runs a phase again - so the run can neither wait twenty silent minutes for one page nor forget, where one layer hands over to the other, what the service asked (engine/transport/throttle-budget.js).
  // main() makes it before the SDK and hands it to the client the SDK is made over, to the page backend (through the engine's `throttle`) and here (`deps.throttle`); a caller that gives none gets one of its own, which only the layers it is handed to
  // draw from. The waits that are not for a throttle - a 5xx, a reset connection, a deadlock victim - keep the clients' own schedules and are not drawn. `now` is the clock the page backend stamps the moment before which nothing may be sent on
  // (`retryNotBefore`): a test seam, with `sleep`.
  const throttle = deps.throttle || makeThrottleBudget({ warn: deps.warn });
  const now = deps.now || clock(); // the clock itself, read here and called bare, as the build took Date.now
  let authorizedFormRemovals;
  let authorizedSitemapRemovals;
  let currentDestructiveApproval;
  // The approval record binds the run that SHOWED a list. Two builds can share a workspace, so this run
  // consumes or replaces only a record it found at its start (`seen`) or wrote itself (`owned`), by
  // content fingerprint, and does the check and the change under the workspace lease the apply snapshot
  // uses (host/apply-snapshot-store.js). Without that, a build that finished with nothing kept deleted
  // the record another build had just written for its refusal, and that build's approved re-run was
  // bound to nothing. Captured before any discovery, from the same read the gate compares with.
  const approvalAtStart = opts.apply && opts.workspaceDir ? readApprovalRecord(opts.workspaceDir) : { exists: false, fingerprint: null };
  const approvalRun = { id: randomUUID(), seen: approvalAtStart.fingerprint, owned: new Set() };
  // What a record on disk is to this run: 'none'; 'ours' (the one it started with, or one it wrote);
  // 'unreadable', whose content is unknown, so it never proves ownership (two unreadable reads say
  // nothing about whether it is the same file); or 'foreign', another build's.
  const approvalOwnership = (fingerprint) => {
    if (fingerprint === null) return 'none';
    if (typeof fingerprint === 'string' && fingerprint.startsWith('unreadable:')) return 'unreadable';
    return fingerprint === approvalRun.seen || approvalRun.owned.has(fingerprint) ? 'ours' : 'foreign';
  };
  // Every writer holds the lease for milliseconds, so a few short waits ride out a collision. A lease
  // that stays held is reported, and each caller decides what is safe without it.
  const withApprovalLease = async (fn) => {
    const attempts = deps.approvalLeaseAttempts || 10;
    let reason = 'held';
    for (let i = 0; i < attempts; i += 1) {
      const lease = applySnapshotStore.acquireLease(opts.workspaceDir);
      if (lease.ok) {
        try { return { locked: true, value: fn() }; } finally { applySnapshotStore.releaseLease(lease); }
      }
      reason = lease.reason || reason;
      if (i < attempts - 1) await sleep(200);
    }
    return { locked: false, reason };
  };
  // Write this run's record under the lease. `ifOurs` refuses to replace another build's record, or one
  // it cannot read.
  const recordApproval = (record, { ifOurs = false } = {}) => withApprovalLease(() => {
    const owner = ifOurs ? approvalOwnership(approvalFingerprint(opts.workspaceDir)) : 'none';
    if (owner === 'unreadable' || owner === 'foreign') return owner;
    approvalRun.owned.add(writeApprovalRecord(opts.workspaceDir, record, approvalRun.id));
    return 'written';
  });
  // Only the forms and app-shell phases remove anything, and a changed-only fast apply runs neither.
  const runsRemovalPhases = (opts.phases || PHASES).includes('forms') && (opts.phases || PHASES).includes('app-shell')
    && !(opts.changedOnly && opts.changedOnly.fastApply);

  // Partial-apply guard: on APPLY, the ONLY safe phase selections are the FULL build or EXACTLY the `data` stage
  // (solution+data-model+sample-data). Every other partial range (--from/--to/--only/--skip, or any other
  // --stage) is dry-run-only (design section 14): its range is not dependency-closed and the app id is not carried
  // across runs, so applying it would run phases against an incomplete result map. Recovery from a halt is
  // a FULL rerun (idempotent), never --from pages.
  if (opts.apply) {
    const active = opts.phases || PHASES;
    const sameSet = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
    // Exception: a `--changed-only` pages-only FAST apply is the ONE sanctioned partial range. It is
    // pre-gated by the changed-only flow (snapshot eligibility + identity match + classify proved every
    // change is a pure page-content re-upload) and self-hydrates the app id via
    // opts.changedOnly.resolvedAppId (the sdk-build seam), so it does NOT hit the cross-phase-id hazard this guard
    // guards against. Any other partial range on --apply is still refused.
    const isChangedOnlyPages = !!(opts.changedOnly && opts.changedOnly.fastApply) && sameSet(active, ['pages']);
    if (!isChangedOnlyPages && !sameSet(active, PHASES) && !sameSet(active, STAGES.data)) {
      const msg = `refusing to apply a partial phase range (${active.join(',')}) \u2014 on --apply only a FULL build or exactly --stage data is allowed (design \u00a714). The app id is not carried across runs, so recover from a halt with a FULL rerun (idempotent), not --from/--to/--only/--skip.`;
      log(`\n\u2717 ${msg}`);
      if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'partial-apply-range', detail: active.join(',') });
      return { ok: false, errors: [msg] };
    }
  }
  // commandStates (engine/features/commands/command-state-run.js commandStateMode): an apply that cannot apply them - a partial range, no --publish, keyed
  // commands[] - is refused here, before anything is read. The engine refuses the same (sdk-build.js), for a caller that does not come this way.
  const commandStateModeOfRun = commandStateMode(spec, { apply: !!opts.apply, publish: !!opts.publish, phases: opts.phases || PHASES, changedOnlyFast: !!(opts.changedOnly && opts.changedOnly.fastApply) });
  if (commandStateModeOfRun.mode === 'error') {
    const msg = `${commandStateModeOfRun.code}: ${commandStateModeOfRun.message}`;
    log(`\n\u2717 ${msg}`);
    if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'command-state-mode', detail: commandStateModeOfRun.code });
    return { ok: false, errors: [msg] };
  }
  // One publication observer for the whole invocation, handed to every attempt: a table published by an earlier attempt stays confirmed until a
  // later attempt writes a row on it again.
  const commandStateObserver = commandStateModeOfRun.mode === 'apply' ? createCommandStatePublicationObserver() : null;

  // The pre-flight safety gate (apply-preflight.js): a refusal ends the run here; otherwise it answers the removals this run may make.
  const found = {};
  const refused = await destructivePreflight(spec, opts, deps, { log, journal, counts, approvalAtStart, recordApproval, runsRemovalPhases, discoverOpDiffState, normalizeFormId }, found);
  if (refused) return refused;
  ({ authorizedFormRemovals, authorizedSitemapRemovals, currentDestructiveApproval } = found);
  // Transient env errors (429 EntityCustomization lock, 503 SQL timeout, concurrent-op guards) are
  // retried automatically on --apply: the build is idempotent, so a retry reuses everything already
  // created. Non-transient halts (e.g. a bad spec / genuine 400) are NOT retried.
  const maxRetries = opts.maxRetries != null ? opts.maxRetries : (opts.apply ? 3 : 0);
  // The runner is always handed in (runBuildCommand gives the host's `built.runBuild`); with no default, no caller reaches the old two-argument
  // entry (host/sdk-build.js runSdkBuild) by leaving it out. A test that drives this directly takes its runner from tests/helpers/build-host-for-test.js.
  const runBuild = typeof deps.runBuild === 'function' ? deps.runBuild : (() => { throw new TypeError('buildModelApp: deps.runBuild is the build runner the host hands in'); })();
  // The create port feature creates go through (a field security profile today). A plain pass-through: it gives no fence, so a
  // whole-build retry after a lost answer to a create can create a second row of the same name, as for every other create.
  const creates = deps.creates || createPassthroughCreates();
  // The connections a declared connection reference may be bound to, read as list-connections.js reads them. A function, called by the
  // configuration step only when a binding or a page's readiness needs proof (once per pass), so a spec without references never reads them.
  // Without an environment (a test double) there is no reader, and a bound reference stays unproven rather than assumed bound.
  // A build over a run's root (an apply: engine-build-deps.js hands its end as `complete`) has the root's connections, barrier and end; one with no root makes its own.
  const rooted = typeof deps.complete === 'function';
  const connections = deps.connections || (!rooted && opts.env ? async () => (await readConnections(opts.env)).value : undefined);
  // What failed attempts still owe for the views and forms they saved and deferred (sdk-build.js: the default-view
  // enrichment 4b, the reconcile of existing views and forms), by target. Every attempt re-runs every phase, but a
  // later one can halt before the step an earlier one owed from, so each debt is kept until a publish phase pays it
  // (`owedPaid`), and the final halt settles the rest.
  const owedAcrossAttempts = new Map();
  const publicationBarrier = deps.publicationBarrier || (!rooted ? createPublicationBarrier() : undefined);
  // What failed attempts still owe for the primary name column of a table they created and did not finish setting the length of
  // (sdk-build.js: `owedLengths` on the halt, the records the data-model phase keeps). Handed to every attempt, which pays what it can
  // at the end of its own data-model phase; what a halt carries replaces it, being everything that is still owed. A halt that carries
  // no list (one thrown before the engine, or by a stand-in for it) leaves it as it was.
  let owedLengths = [];
  // The tables an attempt of THIS invocation created, by the acknowledged answer of the create (entity-provision.js, provisionDataModelSteps). The set itself is handed to every attempt and lives as long as
  // the invocation, because the retry runs the whole build again: the next attempt finds the table and reuses it, and only this set remembers that this build made it. It decides whether the platform's
  // metadata-cache lag on a table's default views is the lag of a table just created (retry-policy.js, markFreshTable): the server's answers, and the build's own stop before a default view whose copy
  // names no table is sent (the SDK's enrichDefaultViews, answered by sdk-build.js defaultViewStop), which that lag causes when it reaches the view's read. The retry loop below bounds the invocation, so the set adds no retries of its own.
  const createdTables = new Set(), seededSamples = new Map(), sampleKeyTypes = new Map(); if (found.judgedApp) noteAppJudged(createdTables, found.judgedApp); // seededSamples: the keyless sample inserts an attempt of THIS invocation proved ran, which a later attempt does not send again (engine/transport/insert-outcome.js)
  // The ONE retry allowance of this invocation (`maxRetries`), spent by the whole-build retry below and by a read of a table this
  // invocation created that met the table's metadata-cache lag (#796). Such a read is read again where it failed (sdk-build.js
  // readFresh), not by running the whole build again: a whole-build retry resends every save and publish an earlier attempt already
  // made. Each wait takes one retry from the same count, with the same backoff, so a lag never earns retries of its own; once the count
  // is spent the read fails as it did, and the build stops with the service's answer.
  let retriesUsed = 0;
  // The runs that ended on a publish the customization lock refused, and what the loop waited for it: said when the build stops on one (#848).
  let lockRefusals = 0;
  let lockWaitedMs = 0;
  const retryFreshRead = async (err, table) => {
    if (retriesUsed >= maxRetries) return false;
    retriesUsed += 1;
    const delay = opts.retryDelayMs != null ? opts.retryDelayMs : backoffMs(retriesUsed, random());
    if (journal) journal.record({ phase: err && err.phase, status: 'retry', label: `table ${table} not readable yet (retry ${retriesUsed}/${maxRetries}) \u2014 reading again in ${delay}ms`, detail: String((err && err.message) || err) });
    log(`\n\u27f3 table ${table} was created moments ago and is not readable yet \u2014 reading it again (retry ${retriesUsed}/${maxRetries}) after ${delay}ms\u2026`);
    await sleep(delay);
    return true;
  };
  // The managed binding store (sdk-build.js openBuildBindingGroups: the one opener, read-only discovery), opened once for the whole
  // invocation on its first attempt and handed to every attempt as `bindingGroups`, so no attempt opens a second writer. Its debt is
  // installed on the barrier every attempt shares. Opened inside the attempt so that a store the build cannot trust halts like any
  // other halt (managed-binding-store-unreadable, never retried).
  let bindingGroups = deps.bindingGroups || null;
  let riskCheckedAtStart = false;
  const hasImplementedPages = (spec.pages || []).some((p) => { const s = normalizePageSource(p); return s && s.kind === 'tsx' && s.codeFile; });
  // Mandatory trigger: pages are implemented AND the pages phase was part of this apply.
  // A --stage data apply (STAGES.data) excludes the pages phase, so it must not trigger.
  const appliedPagesPhase = opts.apply && (opts.phases || PHASES).includes('pages');
  const mustVerifyPages = hasImplementedPages && appliedPagesPhase;
  // A verify at the end of this invocation (below) judges what the build sent for its forms: only then does anything listen to the sessions, each attempt anew.
  const listening = opts.apply && deps.verify && (opts.verify || mustVerifyPages) ? [deps.sdk, deps.provisionSdk].map((session) => session && session[REFUSED_WRITES]).filter(Boolean) : [];
  let formWrites;
  let r;
  // How many waits the HTTP client has been refused by the budget (engine/transport/throttle-budget.js, `declined`): the count at the start of a run of the phases says whether one happened in it.
  const declinedCount = () => (typeof throttle.declined === 'function' ? throttle.declined().count : 0);
  for (let attempt = 1; ; attempt++) {
    counts.ok = counts.skip = counts.error = 0; // summary reflects the final (successful) attempt
    delete counts.withheld; // a withheld step ends its run, so only a halted attempt counts one
    if (stepTally) stepTally.reset();
    const declinedBefore = declinedCount();
    try {
      if (!bindingGroups) {
        bindingGroups = openBuildBindingGroups(spec, { apply: opts.apply, env: opts.env, workspaceDir: opts.workspaceDir, appDir: opts.appDir, barrier: publicationBarrier, ports: OPENER_PORTS });
        if (deps.latchBindingGroups) deps.latchBindingGroups(bindingGroups); // once, as it opens: the engine's root binds its ports to it
      }
      // A typed publication-risk approval is taken once, as the store opens and before the first phase, and never later in
      // the run (acceptPublicationRiskAtStart). A run that records one stops here: the store's quarantine of that scope was
      // installed when it opened, so this run could only be withheld by it. One whose recording cannot be confirmed halts
      // inside it, before any phase, and sends nothing.
      if (!riskCheckedAtStart) {
        riskCheckedAtStart = true;
        const accepted = acceptPublicationRiskAtStart(bindingGroups && bindingGroups.store, opts.publicationRisk, deps.warn || log);
        if (accepted.length) {
          const halt = new BuildHalt(`the build recorded the accepted risk of ${accepted.length} unconfirmed managed publish(es) (${accepted.map((a) => a.approval).join(', ')}) and stopped before writing anything. Their publish is owed again: run the build again, without the approval, to publish them after the usual checks (a dashboard whose declaration the spec no longer holds stays owed, and its stop says so, until the declaration is restored).`, {
            phase: 'preflight', code: 'publication-risk-accepted', recoverable: true, retry: RETRY.NEVER,
          });
          // Nothing of this invocation may be sent after it, the settlement of an earlier attempt included (there is none:
          // this is the first attempt), so the final cleanup below sends nothing.
          Object.defineProperty(halt, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
          throw halt;
        }
      }
      if (listening.length) formWrites = require('../features/forms/form-writes.js').createFormWrites();
      for (const slot of listening) slot.formWrites = formWrites;
      r = await runBuild(spec, {
        publicationBarrier,
        ...(bindingGroups ? { bindingGroups } : {}),
        ...(deps.sendObserver ? { sendObserver: deps.sendObserver } : {}), ...(deps.publicationSettle ? { publicationSettle: deps.publicationSettle } : {}), // a test's read-back pacing (sdk-build.js)
        // The client's workflow effect gate the test seam's old host hands (host/deferred-workflow-gate.js), bound to this store.
        ...(deps.workflowEffectGate ? { workflowEffectGate: deps.workflowEffectGate } : {}),
        // Protected configuration's managed-create gate (made only while protected configuration is in play), which the engine binds
        // to this store and builds the configuration hookup over, and the maker's adopt:<configuration kind>:... row approvals.
        ...(deps.managedCreateGate ? { managedCreateGate: deps.managedCreateGate } : {}),
        ...(opts.configurationApprovals ? { configurationApprovals: opts.configurationApprovals } : {}),
    ...(opts.configurationRetirements ? { configurationRetirements: opts.configurationRetirements } : {}),
        // #807: the in-process quarantine acknowledgment the command validated, for the FIRST attempt only: it lets one attempt do
        // configuration work beside the acknowledged quarantines, and an automatic re-run asks again (the engine spends it as well).
        ...(attempt === 1 && opts.configurationQuarantineAcknowledgment ? { configurationQuarantineAcknowledgment: opts.configurationQuarantineAcknowledgment } : {}),
        // commandStates: the exact --authorize tokens of the feature, the raw client its rows are read and written through, and the invocation's observer.
        ...(opts.commandStateApprovals ? { commandStateApprovals: opts.commandStateApprovals } : {}),
        ...(deps.commandStateClient ? { commandStateClient: deps.commandStateClient } : {}),
        ...(commandStateObserver ? { commandStateObserver } : {}),
        sdk: deps.sdk,
        provisionSdk: deps.provisionSdk,
        owedLengths,
        createdTables, seededSamples, sampleKeyTypes,
        // The read-only admission's verdict (engine/build/grant-admission.js), which the security phase requires of an apply that grants.
        ...(opts.grantAdmission ? { grantAdmission: opts.grantAdmission } : {}),
        ...(opts.apply ? { retryFreshRead } : {}),
        apply: opts.apply,
        sampleData: opts.sampleData,
        publish: opts.publish,
        livePlan: opts.livePlan, ...(!opts.apply && opts.nonInteractive === true && opts.allowDestructive !== true ? { probeAppExistence: true } : {}), // the collision gate's question, for a dry run
        phases: opts.phases,
        appDir: opts.appDir, // resolves web-resource `contentPath` relative to the app folder
        env: opts.env, // for the pages phase (its page backend is made for this environment)
        languageCode: opts.languageCode,
        // Forwarded explicitly because this is a fresh literal, not a spread of `opts`: without it
        // the data-model phase re-resolves, and on a transient org-read failure that fallback lands
        // on 1033 while the SDK is already baked at the resolved LCID - the exact split-language
        // build (translated FormXML, English columns) this threading exists to prevent.
        preResolvedLanguageCode: opts.preResolvedLanguageCode,
        // Injected so the pure lib stays free of transport. Consulted for an EXPLICIT language override, and by a declared
        // dashboard write that creates a tile (each new tile is sent with its caption in every one of these languages).
        provisionedLanguages: deps.provisionedLanguages,
        warn: deps.warn,
        genpage: deps.genpage, // injectable seam for tests (host/genpage-sdk.js's shape); else made from env
        transport: deps.transport, // the socket that page backend sends on (host/node-transport.js); absent, host/dataverse-auth.js makeRequest
        typescript: deps.typescript, // the caller's TypeScript provider (engine/features/pages/typescript-provider.js); absent -> the vendored compiler, loaded lazily
        workspaceDir: opts.workspaceDir, // lease/staging live under the real workspace dir
        // The build lease this apply holds (or borrowed from its caller): every attempt borrows it, so none of them takes a second one.
        buildLease,
        authorizedFormRemovals,
        authorizedSitemapRemovals,
        allowDestructive: opts.allowDestructive, // pages phase gates destructive page removals
        // The `--authorize` keys: consent to exactly the destructive schema changes they name, and to nothing else (authorizationKeys).
        authorizedDestructive: opts.authorizedDestructive,
        // The adopt:/overwrite: keys: approvals for exactly the declared views, charts and Quick Find views they name, stored under
        // their family-typed keys (authorizationKeys).
        ...(opts.authorizedAdoption ? { authorizedAdoption: opts.authorizedAdoption } : {}),
        ...(opts.authorizedOverwrite ? { authorizedOverwrite: opts.authorizedOverwrite } : {}),
        // The adopt:webresource:/overwrite:webresource: keys: approvals for exactly the declared web resources they name, kept apart from
        // the view and chart approvals above (authorizationKeys).
        ...(opts.authorizedWebResourceAdoption ? { authorizedWebResourceAdoption: opts.authorizedWebResourceAdoption } : {}),
        ...(opts.authorizedWebResourceOverwrite ? { authorizedWebResourceOverwrite: opts.authorizedWebResourceOverwrite } : {}),
        creates,
        changedOnly: opts.changedOnly, // #changed-only: pages-only fast-apply seams (resolvedAppId + skipSitemapFinalize)
        // The configuration kinds: the --deployment-settings bindings, the managed-artifact recorder a caller may supply (none at this base, so
        // no management record is written), and the connection inventory (B5).
        configurationBindings: opts.configurationBindings,
        managed: deps.managed,
        connections,
        // AB#6726727: the spec last applied to, or downloaded from, this environment - lets the sitemap
        // rewrite keep a nav change made in the designer since then instead of reverting it.
        baselineSpec: opts.baselineSpec,
        // The budget of waiting the page backend spends from, one for every attempt of this run.
        throttle,
        emit,
        // --preview-push (a dry run with the live plan only): the read-only client the preview reads through. Spread
        // in only when asked, so a run without the flag hands the engine exactly the options it did before.
        ...(opts.previewPush === true && !opts.apply ? { previewPush: true, httpClient: deps.previewHttpClient } : {}),
      });
      break;
    } catch (err) {
      if (err && err.owedPaid) owedAcrossAttempts.clear();
      collectOwedPublishes(owedAcrossAttempts, err && err.owedPublishes);
      if (err && Array.isArray(err.owedLengths)) owedLengths = err.owedLengths;
      let halted = err;
      const transient = !runStopped(createdTables) && isTransientHalt(err, { spec }) && !finalOutcomesOf(publicationBarrier).length; // a stop on an uncertain metadata create registered on this invocation (write-outcome.js runStopped) ends it, whatever error the attempt reports; a push answered final (push-facts.js, filled by engine/managed/final-outcome-veto.js) vetoes every further attempt, whichever error this one reports
      const ask = transient ? throttleAskOf(err) : null;
      // The words of the halt for a wait that does not fit: stop, and say what the service asked. The build is idempotent, so a later run goes on from here.
      const budgetHalt = (askedMs, waitMs) => new BuildHalt(`${err && err.phase ? `${err.phase} stopped` : 'the build stopped'}: ${waitDoesNotFit(throttle, { askedMs, waitMs })}`, {
        phase: err && err.phase, code: 'throttle-budget-exhausted', recoverable: true, cause: err, retry: retryPolicyFor(err), statusCode: 429,
      });
      // A throttle that stopped a request in THIS run of the phases: the HTTP client draws its waits from the budget too, and a wait that does not fit is not taken - the answer comes back as the 429 it is, which carries nothing of what the service
      // asked (the SDK's error holds no headers), and the client tells the budget instead (`declined`, engine/transport/throttle-budget.js). The service said it was not ready for longer than the run may wait, so running the phases again would meet the
      // same answer: stop here, as for a wait of the build's own that does not fit - and so on the last run as on the first.
      const refused = transient && ask.throttled && declinedCount() > declinedBefore ? throttle.declined() : null;
      // A publish the customization lock refused (host/retry-policy.js, publishLockRefusalOf: a 429 with a lock's code, to the publish of a web resource the build
      // could not confirm): the next run waits for the lock, longer than the ordinary backoff (LOCK_WAITS_MS), and for what the answer's Retry-After asked when that is
      // longer still. It is the same run again, and no run is added. Before that run publishes the web resource again it writes it again by id, or reads the page
      // manifest's copy and writes it again by id where it differs - the only publishes the classifier admits, so no publish follows the wait unproven. A generative
      // page's publish, and every other, keeps the ordinary backoff.
      const lock = transient ? publishLockRefusalOf(err, url) : null;
      if (lock) lockRefusals += 1;
      if (refused) {
        halted = budgetHalt(Math.max(ask.askedMs, refused.askedMs), refused.waitMs);
      } else if (retriesUsed < maxRetries && transient) {
        retriesUsed += 1;
        const ordinary = backoffMs(retriesUsed, random());
        // The lock's own wait takes no more than what is left of the budget, and never less than the ordinary backoff: a lock that outlasts the budget then stops the
        // run as any throttle does. A wait the caller set (`retryDelayMs`) is the wait, for the lock as for anything else.
        const left = typeof throttle.remainingMs === 'function' ? throttle.remainingMs() : Infinity;
        const backoff = opts.retryDelayMs != null ? opts.retryDelayMs : lock ? Math.max(ordinary, Math.min(lockWaitMs(retriesUsed, random()), left)) : ordinary;
        // What the service asked of the next send, carried across the layers (retry-policy.js, throttleAskOf): when the page backend's sends ran out it handed over the moment before which nothing may be
        // sent. The wait is what is LEFT of it - the layers between did work - in whole seconds, the unit `Retry-After` counts in, and never less than the build's own backoff.
        const leftOf = (askedMs, notBefore) => (notBefore > 0 ? Math.ceil(Math.min(askedMs || Infinity, Math.max(0, notBefore - now())) / 1000) * 1000 : 0);
        const asked = leftOf(ask.askedMs, ask.notBefore);
        // The Retry-After of the lock's answer (host/sdk-http-client.js records the ask and the moment it was read) is honoured whole, never clamped: what is left of it.
        const lockAsked = lock ? leftOf(lock.askedMs, lock.notBefore) : 0;
        const delay = Math.max(backoff, asked, lockAsked);
        if (ask.throttled && !throttle.fits(delay)) {
          // The wait does not fit what is left of the run's budget.
          halted = budgetHalt(ask.askedMs || (lock && lock.askedMs) || asked, delay);
        } else {
          if (ask.throttled) throttle.spend(delay);
          if (lock) lockWaitedMs += delay;
          const why = lock ? 'a publish was refused because another customization is running' : 'transient error';
          if (journal) journal.record({ phase: err && err.phase, status: 'retry', label: `${why} (attempt ${retriesUsed}/${maxRetries}) \u2014 retrying in ${delay}ms`, detail: String((err && err.message) || err) });
          const askedOf = lockAsked > asked ? lock.askedMs || lockAsked : ask.askedMs || asked;
          const askNote = Math.max(asked, lockAsked) > 0 ? ` (the service asked to wait ${Math.ceil(askedOf / 1000)} s)` : '';
          log(`\n\u27f3 ${why} in ${err && err.phase} \u2014 retrying (attempt ${retriesUsed}/${maxRetries}) after ${delay}ms${askNote}\u2026`);
          await sleep(delay);
          continue;
        }
      }
      // The build stops on a publish the lock refused: the halt is what it always was, and this says what it was and what to do.
      if (lock) {
        log(`\n\u2716 a publish was refused ${lockRefusals} time${lockRefusals === 1 ? '' : 's'} because another customization (a solution import or another publish) was running; the build waited ${Math.round(lockWaitedMs / 1000)} s for it. Run the same command again once that operation has finished.`);
      }
      // A non-transient (or retries-exhausted, or out-of-budget) halt - journal where/why it stopped, then propagate.
      // Resume by re-running the same command (idempotent): a partial range (--from and the like) is
      // refused on --apply.
      //
      // First publish the views and forms this build's attempts had saved and no publish phase paid: no
      // retry follows now (see settleOwedPublishes, sdk-build.js). Best-effort, so the halt below is still
      // what this run reports. The spec's tables ride along so the settle can say what they still hold saved and
      // not published - but only for a build that stopped BEFORE a publish phase it has: an apply with --publish
      // and the phase in its range, not a halt before anything was written, and not one after the phase completed
      // (`owedPaid`: the halt of a step that runs after it, the AI features' re-confirmation, say). What the phase
      // published is live, and a line that says the build stopped before it would be false.
      const hadPublishPhase = opts.apply && opts.publish && (opts.phases || PHASES).includes('publish') && !(err && err.phase === 'preflight') && !(err && err.owedPaid);
      // A halt that ends the invocation before any service write (`stopsServiceWrites`: a dashboard or form retirement the build could not confirm, sdk-build.js haltOnUnconfirmedRetirements, or a publication risk accepted as the run
      // started, or whose recording could not be confirmed, acceptPublicationRiskAtStart, or an app whose component pin stayed unconfirmed, writer/run-publish-app.js finishPinHalt) sends nothing here either: neither the publish an EARLIER attempt of this run deferred, nor the name column length it owed. The store that attempt and
      // this one read can no longer be trusted, so this run stops sending. What is left is said instead, and stays recoverable: the next build reconciles the same views and forms and publishes their tables again (publishReconciled,
      // which publishes a form or view it finds unchanged too); a name column length it cannot set, because a build never
      // rewrites the column of a table it finds (provisionDataModel), so the warning says the length to set. Every other
      // halt settles as before. Over a root it settles in a post lease of the run's own root (engine-build-deps.js settleHalt), and the root then ends before the journal closes (deps.complete).
      const writesStopped = runStopped(createdTables) || !!(err && err.stopsServiceWrites === true) || !publicationBarrier; // a stop on an uncertain metadata create registered on this invocation (write-outcome.js runStopped), read first so that its error is not asked, or the halt's own flag
      if (writesStopped) {
        halted = stoppedAfterEarlierAttempts(err, attempt, [...owedAcrossAttempts.values()], owedLengths, deps.warn);
      } else if (rooted) {
        const settleOptions = hadPublishPhase ? { tables: specTables(spec) } : undefined, owed = [...owedAcrossAttempts.values()].filter((t) => publicationBarrier.allowTarget(t, 'settle after a halt'));
        await deps.settleHalt(err, halted, { owed, tables: settleOptions && settleOptions.tables, lengths: owedLengths, warn: deps.warn }, { publish: (provision) => settleOwedPublishes(provision, owed, deps.warn, commandStateObserver ? { ...settleOptions, checked: true } : settleOptions), withheld: () => { if (typeof deps.warn === 'function') for (const w of publicationBarrier.withheld()) deps.warn((causeChain(err).map((e) => e.withheldText).find(Boolean) || describeWithheld)(w)); }, lengths: (sdk, provision) => settleOwedLengths({ sdk, provision, spec, owed: owedLengths, warn: deps.warn, sleep }) });
      } else {
        // A build with commandStates (the run made the feature's observer) has the settle say a failed publish by its checked facts only.
        const settleOptions = hadPublishPhase ? { tables: specTables(spec) } : undefined;
        await settleOwedPublishes(deps.provisionSdk || deps.sdk, [...owedAcrossAttempts.values()].filter((t) => publicationBarrier.allowTarget(t, 'settle after a halt')), deps.warn, commandStateObserver ? { ...settleOptions, checked: true } : settleOptions);
      }
      if ((!rooted || writesStopped) && typeof deps.warn === 'function' && publicationBarrier) for (const w of publicationBarrier.withheld()) deps.warn((causeChain(err).map((e) => e.withheldText).find(Boolean) || describeWithheld)(w)); // Both walks read only the in-memory halt error's own chain (.cause, statusCode, withheldText): no turn, request, write or output.
      // And set the name column length of a table whose debt no attempt got as far as paying (the last one halted before its data-model phase).
      if (!rooted && !writesStopped) await settleOwedLengths({ sdk: deps.sdk, provision: deps.provisionSdk || deps.sdk, spec, owed: owedLengths, warn: deps.warn, sleep });
      // A managed publish no fresh read can settle: say what the maker may decide, for the next run (offerPublicationRisk). Nothing
      // is recorded here: an approval is accepted only as a run starts (acceptPublicationRiskAtStart). The halt stands.
      offerPublicationRisk(halted, { say: deps.warn || log });
      reportCommandStatesOfHalt(err, halted, deps.warn || log);
      sayRunAgainAfterLock(halted, err);
      nameWhatRerunNeeds(halted, createdTables, spec); // last: what the run the line above asks for needs, when it is not the bare command
      if (journal) journal.close({ status: 'halt', phase: halted && halted.phase, code: halted && halted.code, recoverable: !!(halted && halted.recoverable), message: String((halted && halted.message) || halted), ...counts });
      if (rooted) await deps.complete({ r: null, thrown: { error: halted } }); // the root ends; a failed end is recorded on the halt
      throw halted;
    } finally {
      for (const slot of listening) slot.formWrites = null;
    }
  }
  // #559: a dry run closes with what an apply would DO (build-console.js printDryRunSummary).
  printDryRunSummary(r, spec, opts, () => deps.changedOnlyPlan, log);
  if (opts.apply && r && r.ok && !r.dryRun) {
    log(`\n\u2713 build complete \u2014 ${counts.ok} created, ${counts.skip} skipped, ${counts.error} failed (${counts.ok + counts.skip + counts.error} steps)`);
    if (r.commandStates) printCommandStateResult(r.commandStates, log);
    // Auto-verify: reconcile the spec against what actually deployed so a silent partial build
    // (an artifact created but not wired, or a phase that quietly produced nothing) surfaces now
    // instead of only when the user opens the app. Read-only; injected (deps.verify) so tests drive it.
    // A verify failure does NOT undo the build (it already ran) - it is reported and returned in
    // r.verify so the CLI can exit non-zero.
    //
    // MANDATORY + FAIL-CLOSED for page-bearing specs (design section 13.1):
    //   - Page verify runs even without --verify when the spec has implemented pages AND the pages
    //     phase was applied (appliedPagesPhase). A --stage data apply (pages NOT selected) must NOT
    //     trigger mandatory verify.
    //   - A verify that CANNOT run (no verifier wired, or verifySpec throws) yields
    //     r.verify={ok:false,unableToRun:true} -> non-zero exit. An unverifiable page set never passes
    //     silently - distinguish reader-incapacity (unableToRun) from ordinary miss (ok:false only).
    //   - A page-LESS spec keeps the opt-in (--verify) behavior: a verify that throws is a warning.
    if (opts.verify || mustVerifyPages) {
      if (!deps.verify) {
        if (mustVerifyPages) {
          // Fail-closed: page verify is required but no verifier is wired. Signal unableToRun so
          // the caller and the exit-code gate (`r.verify.ok===false`) surface a non-zero exit.
          log('\n\u2717 page verification is required but no verifier is wired \u2014 cannot confirm the deployed pages');
          r.verify = { ok: false, present: 0, total: 0, missing: ['verify-unrunnable:no verifier'], unableToRun: true };
          if (journal) journal.record({ phase: 'verify', status: 'error', label: 'verify could not run', detail: 'no verifier wired' });
        }
        // opts.verify without mustVerifyPages and no verifier -> silently skip (no pages to enforce).
      } else {
        try {
          // Hand verify what the BUILD could not do on this environment, and which phases actually
          // ran. Without the first, an environment-gated business-rule skip reports `not deployed`
          // and drives `verify.ok` false forever - and that value gates the exit code,
          // `.last-applied.json` AND the `--changed-only` snapshot, so the baseline would never be
          // written and every later run would fall back to a full build. Without the second, the
          // `--changed-only` FAST path (which runs `phases: ['pages']`, so it produces no skip list
          // at all) fails the same way on every run after the first.
          // The language the build wrote its labels in goes too: the flag it was given and what its SDK was made for. A build run with
          // `--language-code` in an organization whose base language is another one publishes its captions in the flag's language, and a
          // verify that does not know it holds them to the organization's and reports the captions it was just given as missing. And the app
          // folder, from which a web resource's `contentPath` is read to compare its deployed content (verify-spec.js, the web-resource check).
          // And the managed bindings the same workspace holds, read afresh after the build, exactly as the standalone verify reads them
          // (verify-model-app.js): a bound view or chart is held to its bound id, a bound declared form, dashboard, business rule or
          // business process flow to its declaration and last proof, and a pending or unusable group is listed as unverified.
          const managedManifest = spec.solution && spec.solution.uniqueName
            ? readVerifyManifest({ workspaceDir: applyWorkspaceOf(opts), environment: opts.env, appUniqueName: appUniqueName(spec), solutionUniqueName: spec.solution.uniqueName })
            : undefined;
          const vr = await deps.verify(spec, { environmentSkipped: r.skipped, phases: opts.phases, baselineSpec: opts.baselineSpec, languageCode: opts.languageCode, preResolvedLanguageCode: opts.preResolvedLanguageCode, appDir: opts.appDir, configurationBindings: opts.configurationBindings, managedManifest, insideBuild: true, formWrites });
          const present = vr.checks.length - vr.missing.length;
          log(`\n${vr.ok ? '\u2713 verify PASS' : `\u2717 verify FAIL \u2014 ${vr.missing.length} missing`} (${present}/${vr.checks.length} present)`);
          // Named explicitly rather than folded into the pass, so a green verify never reads as
          // "everything the spec asked for is deployed" when part of it could not be. Two distinct
          // causes get two distinct messages: telling an operator on a HEALTHY environment that it
          // cannot host business rules - which is what a single shared message did on every
          // `--changed-only` fast apply - is worse than saying nothing.
          if (vr.environmentSkipped && vr.environmentSkipped.length) {
            log(`  \u2298 ${vr.environmentSkipped.length} check(s) not applicable on this environment: ${vr.environmentSkipped.join(', ')}`);
          }
          if (vr.phaseSkipped && vr.phaseSkipped.length) {
            log(`  \u2298 ${vr.phaseSkipped.length} check(s) not verified because their phase did not run in this build: ${vr.phaseSkipped.join(', ')}`);
          }
          // A check verify could not DECIDE is neither of those and neither a pass nor a failure: named beside the PASS, with its reason, so a
          // green verify never reads as "everything the spec declares is deployed" while a label was not compared.
          if (vr.unverified && vr.unverified.length) {
            log(`  \u2298 ${vr.unverified.length} check${vr.unverified.length === 1 ? '' : 's'} could not be verified \u2014 ${vr.unverified.length === 1 ? 'it is' : 'they are'} neither passed nor failed:`);
            for (const u of vr.unverified) log(`      \u2298 ${u}`);
          }
          // What the verify command fails on, and this build goes on past (verify-spec.js `warning`): said each time, with what to do.
          const warned = vr.checks.filter((c) => c.warning);
          for (const c of warned) log(`  \u26a0 ${c.kind}: ${c.name} \u2014 ${c.warning}`);
          // Include `detail` on a failure so a READ that failed (throttling, auth expiry, a 5xx) is
          // not reported identically to an artifact that is genuinely absent.
          if (!vr.ok) for (const m of vr.missing) log(`  \u2717 ${m.kind}: ${m.name}${m.detail ? ` \u2014 ${m.detail}` : ''}`);
          // Propagate unableToRun from verifySpec: verifySpec itself sets
          // unableToRun when the reader lacks pages/pageCode methods. Only include the property
          // when truthy so existing callers using deepStrictEqual are not affected on the normal path.
          r.verify = { ok: vr.ok, present, total: vr.checks.length, missing: vr.missing.map((m) => `${m.kind}:${m.name}${m.detail ? ` (${m.detail})` : ''}`), ...(vr.unableToRun ? { unableToRun: true } : {}), ...(vr.environmentSkipped && vr.environmentSkipped.length ? { environmentSkipped: vr.environmentSkipped } : {}), ...(vr.phaseSkipped && vr.phaseSkipped.length ? { phaseSkipped: vr.phaseSkipped } : {}), ...(vr.unverified && vr.unverified.length ? { unverified: vr.unverified } : {}), ...(warned.length ? { warnings: warned.map((c) => `${c.kind}:${c.name} (${c.warning})`) } : {}) };
          if (journal) journal.record({ phase: 'verify', status: vr.ok ? 'ok' : 'error', label: `verify ${present}/${vr.checks.length} present`, ...(vr.ok ? {} : { detail: r.verify.missing.join(', ') }) });
        } catch (e) {
          if (mustVerifyPages) {
            // Fail-closed: enumeration/download failure is fatal for a page-bearing applied build.
            log(`\n\u2717 page verification could not run (build applied, but the deployed pages are unverifiable): ${(e && e.message) || e}`);
            r.verify = { ok: false, present: 0, total: 0, missing: [`verify-unrunnable:${(e && e.message) || e}`], unableToRun: true };
            if (journal) journal.record({ phase: 'verify', status: 'error', label: 'verify could not run', detail: String((e && e.message) || e) });
          } else {
            // opts.verify (opt-in), no pages -> verify that throws is a warning, not a build failure.
            log(`\n\u26a0 verify step could not run (build itself succeeded): ${(e && e.message) || e}`);
          }
        }
      }
    }
    if (journal) journal.close({ status: 'complete', ...counts, appId: r.created && r.created.app, ...(r.verify ? { verify: r.verify.ok ? 'pass' : 'fail' } : {}) });
    if (rooted) r = await deps.complete({ r, thrown: null }, !r.verify || r.verify.ok ? deps.before : undefined); // the root ends; a failed end replaces r
  } else if (journal) {
    journal.close({ status: r && r.dryRun ? 'dry-run' : 'done', ...counts });
  }
  if (opts.apply && r && r.ok && !r.dryRun && (!r.verify || r.verify.ok) && opts.workspaceDir) {
    const kept = (((r.skipped || {}).unauthorizedRemovals) || []);
    if (kept.length) {
      const record = currentDestructiveApproval || { formRemovals: {}, sitemapRemovals: [] };
      const names = kept.map((x) => `${x.form || x.formId || 'form'}:${x.field}`).join(', ');
      try {
        const lock = await recordApproval(record, { ifOurs: true });
        if (!lock.locked) {
          log(`\n\u26a0 kept unauthorized form removal(s) (${names}), but could not lock the workspace to record them (${lock.reason}).`);
        } else if (lock.value === 'unreadable') {
          log(`\n\u26a0 kept unauthorized form removal(s) (${names}), but ${DESTRUCTIVE_APPROVAL_FILE} could not be read, so it was left as it is.`);
        } else if (lock.value === 'foreign') {
          // That build's list binds its own approval; any kept field it does not name is still new to it.
          log(`\n\u26a0 kept unauthorized form removal(s) (${names}); ${DESTRUCTIVE_APPROVAL_FILE} was written by another build since this one started, so it was left as it is.`);
        } else {
          log(`\n\u26a0 kept unauthorized form removal(s) (${names}); ${DESTRUCTIVE_APPROVAL_FILE} was left for review, so the next run will ask about them before removing anything.`);
        }
      } catch (err) {
        log(`\n\u26a0 kept unauthorized form removal(s), but could not write ${DESTRUCTIVE_APPROVAL_FILE}: ${(err && err.message) || err}`);
      }
    } else if (runsRemovalPhases) {
      try {
        const lock = await withApprovalLease(() => {
          const owner = approvalOwnership(approvalFingerprint(opts.workspaceDir));
          if (owner !== 'ours') return owner;
          deleteApprovalRecord(opts.workspaceDir);
          return 'deleted';
        });
        if (!lock.locked) log(`\n\u26a0 could not lock the workspace to consume ${DESTRUCTIVE_APPROVAL_FILE} (${lock.reason}); it was left, so the next run may ask about its removals again.`);
        else if (lock.value === 'unreadable') log(`\n\u26a0 left ${DESTRUCTIVE_APPROVAL_FILE}: it could not be read, so this build cannot tell whose it is.`);
        else if (lock.value === 'foreign') log(`\n\u26a0 left ${DESTRUCTIVE_APPROVAL_FILE}: another build wrote it after this one started.`);
      } catch (err) { log(`\n\u26a0 could not delete ${DESTRUCTIVE_APPROVAL_FILE}: ${(err && err.message) || err}`); }
    }
  }
  // Attach non-blocking validation advisories to the result JSON so programmatic callers see them too
  // (they were already narrated via `log` above). Never overrides an error result's shape.
  if (r && typeof r === 'object' && (v.warnings || []).length) r.warnings = v.warnings;
  return r;
}

return { buildModelAppHeld };
}

module.exports = { createApplyBody, HOST };
