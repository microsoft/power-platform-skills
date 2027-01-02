'use strict';
// An apply of the build command (--apply), as the command line's runBuildCommand hands it over once the plan cut is behind it
// (scripts/build-model-app.js): the identity proven, the authoring language resolved, the configuration create receipt and the
// legacy copies checked, the construction made, the journal opened, the build run (or the changed-only flow), the construction
// settled and the baseline kept. Answers { ok, payload } exactly as runBuildCommand answered an apply: a refusal of the identity as
// the `{ ok: false, error }` it has always printed, and otherwise the build's result, `ok` only when the build and its verify succeeded.
//
// Pure: what it reads of the machine and the environment is its ports (engine/contract/app-apply-ports.js), all taken here before the
// first effect and before the input is read. The order of what it does is the command line's, step for step.

const { takePorts, HELD } = require('../support/required-ports.js');
const { APPLY_PORTS } = require('../contract/app-apply-ports.js');
const { makeThrottleBudget } = require('../transport/throttle-budget.js');
const { leftOnDiskWarning } = require('../support/left-on-disk.js');
const { engineInput, engineBootstrap, settleNet } = require('./host-select.js');
const { ENGINE_MADE } = require('./apply-deps.js');
const { forwardedHeaders } = require('./privilege-map.js');
const { missingAppParts } = require('../contract/app-unique-name.js');

// The answer of a refused grant admission: the command line prints `payload` and exits 1, as it does an identity refusal. `admission`
// carries the refusal itself (with the brand its caller minted), never printed, so the native operation can tell this refusal (which
// sent only reads and wrote nothing a later run trusts) from every other failure by identity.
const admissionRefused = (refusal) => ({
  ok: false,
  payload: { ok: false, code: refusal.code, error: refusal.message },
  admission: refusal,
});

// What the run takes of its ports: every method of `files` and `environment` bound to its port, except the build and its preflight
// read, which are held as the host gave them: the build's dependencies and the changed-only flow are handed those very functions, as
// the command line handed its own (their identity and arity are what the build and the flow see).
const HELD_BUILD = Object.freeze(['buildModelApp', 'discoverOpDiffState']);
const TAKEN = Object.freeze({
  files: APPLY_PORTS.files,
  ...Object.fromEntries(APPLY_PORTS.environment.map((m) => [`environment.${m}`, HELD_BUILD.includes(m) ? HELD : null])),
});
// The run's tokens (engine/tokens.js tokensForCall), taken with the ports when whole and never refused: the command line has none.
const SIGNING = Object.freeze({ tokens: Object.freeze(['get', 'failure']) });

/**
 * @param {{ env: string, spec: object, languageCode?: unknown, changedOnly?: boolean, workspaceDir: string, acknowledgeQuarantined?: string,
 *   opts: object, stepTally?: object }} input `opts` the build options of an apply, owned by this call (it sets `preResolvedLanguageCode`,
 *   `configurationQuarantineAcknowledgment` and `baselineSpec` on it, as runBuildCommand did). Each member is read once.
 * @param {{ files: object, environment: object, tokens?: object }} ports APPLY_PORTS, and the run's tokens when an operation runs it
 * @returns {Promise<{ ok: boolean, payload: object }>}
 */
async function runApplyCommand(input, ports) {
  const { files, environment, tokens } = takePorts('runApplyCommand', ports, TAKEN, SIGNING);
  // `signing`: the run's own tokens (an operation's, handed by the engine), which the host turns into the signer of every request this
  // apply sends: the socket's reads and the SDK clients over it, the sign-in check, the page backends and the build's write root. The
  // command line hands none, and each of those calls is then made exactly as it always was, with the process's own sign-in.
  const signing = tokens ? Object.freeze({ tokens }) : undefined;
  const { buildModelApp, discoverOpDiffState } = environment;
  const { env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined, opts, stepTally } = input;
  // An app without its solution or its name cannot be named, and everything below is kept under its name: refused first, in the validation's
  // words, before the sign-in or any record. (The command line refuses it before its lease; this is for every other caller.)
  if (missingAppParts(spec).length) return { ok: false, payload: { ok: false, errors: environment.validateForBuild(spec, opts).errors } };
  // `files.report` takes a line producer: the host chooses its writer first and makes the line after, as `process.stderr.write(...)`
  // read the writer before it evaluated its argument.
  const report = (line) => files.report(line);
  // The engine entry pair, made once for this invocation (engine/build/entry-pair.js): its sealer goes to the host, its runner stays here.
  // It is opened with what its admission reads and decides over - THIS invocation's GET-only reader and caller, the maker's approval keys,
  // the environment this apply writes to and its workspace folder - and admits over nothing else (entry-pair.js createEngineEntry). The
  // reader and caller are made below, before the admission is asked; they are called only from it.
  const engineEntry = environment.openEntry({
    environment: env,
    // The only caller-supplied extra header this reader forwards is `Consistency: Strong`, on the map request and a read of several tables' definitions.
    read: (apiPath, options) => { const headers = forwardedHeaders(apiPath, options); return dataverseRead(env, 'GET', apiPath, null, headers ? { extraHeaders: headers } : {}); },
    callerId: async () => { const who = await boot.bootstrap.whoAmI(); return who && who.data ? who.data.UserId : undefined; },
    approved: opts.authorizedRoleGrants || new Set(),
    workspaceDir,
  });
  // The writer's ports and default makers this invocation will use, as far as the spec and the options show them now, checked before
  // the sign-in check, the first read or request, the journal or the snapshot's invalidation (engine/build/entry-pair.js check): a host
  // that left one out is refused by name (PORT_MISSING, never retried). The pair takes them here, once, and its runs use what was taken.
  // What the start cannot show (the binding store's members, which the apply's own opener asks for; a composition with no check of its
  // own) is refused where it is called, as before. Either refusal is earlier than the first request, not proof that nothing changed:
  // the run is already inside the host's lease. A changed-only apply is not checked here: it may end in a no-op that never calls the
  // writer, and the build checks what it calls itself when it runs.
  if (!changedOnly && typeof engineEntry.check === 'function') engineEntry.check(spec, opts);
  // The socket every Dataverse request of this run goes out on: the SDK's clients, the page backend's, and the bootstrap reads. On an
  // apply only the reads made before the root use it (engine/build/host-select.js onceEach says which, and why they are allowed).
  const transport = signing ? environment.transport(env, signing) : environment.transport(env);
  // The command line's own token reader for this run, held to the account it signed in as (host/build-apply-ports.js
  // heldToOneAccount). Once that account has changed, every request of the run fails, and each reader below would say in its own words
  // that something could not be read: until the root is made, the run says why instead. It has only read by then.
  const { getToken, accountChanged = () => null } = signing ? {} : transport;
  const accountStop = () => { const error = accountChanged(); return error ? { ok: false, payload: { ok: false, error } } : null; };
  const dataverseRequest = (...args) => environment.dataverseRequest(...args);
  const dataverseRead = (u, method, apiPath, body, options) => environment.dataverseRequest(u, method, apiPath, body, { ...options, ...transport });
  const boot = engineBootstrap(dataverseRequest, () => environment.readProvisionedLanguages(env, dataverseRead));
  // #455: the App, Form and Dashboard adapters bake the authoring LCID in at CONSTRUCTION, so it has to be resolved before the SDK
  // exists - which is why this reads over the transport hatch rather than through `provision.queryRecords`. Resolving here also means
  // the provisioned-language halt fires once, before anything is constructed or written.
  //
  // Resolution never guesses: an organization language it cannot read, or a missing value, stops the build before anything is written
  // (LANGUAGE_UNRESOLVED; no 1033 default), and only a failed probe is best-effort (it skips the check). It is deliberately NOT
  // best-effort in one direction - an EXPLICIT `--language-code` / spec `languageCode` that the organization has not provisioned halts
  // here (#456), before the SDK is constructed and before any label is written: Dataverse would otherwise accept some labels under the
  // wrong language and reject others mid-build, phases away from the flag that caused it.
  // AB#6686427 - prove the ambient Azure CLI identity can reach this org BEFORE anything else on an apply. Everything below (the
  // language read, the destructive-apply safety probe, every phase) authenticates through that identity, and when it is wrong they each
  // fail in their own vocabulary, none of which names the actual cause. An INCONCLUSIVE verdict never blocks; see preflightAuth.
  {
    const authDeps = { identityOnSuccess: false, transport, request: boot.request, ...(getToken ? { getToken } : {}) };
    const auth = await (signing ? environment.preflightAuth(env, authDeps, signing) : environment.preflightAuth(env, authDeps));
    if (accountStop()) return accountStop();
    // A single, already-explained failure uses `error`, not `errors: [...]`: the command line's printer reserves the array for a
    // genuine PARTIAL failure and summarises it as a COUNT, which would replace a message written to tell the operator which identity
    // to sign in as (the download command reports the identical failure the same way).
    if (!auth.ok && !auth.inconclusive) return { ok: false, payload: { ok: false, error: auth.error } };
    if (auth.inconclusive) report(() => `\u26a0 ${auth.error}\n`);
  }
  let authoringLanguageCode;
  try {
    authoringLanguageCode = await environment.resolveAuthoringLanguage({ envUrl: env, languageCode, spec, warn: (m) => report(() => `\u26a0 ${m}\n`), readOrg: (u, failed) => environment.readOrgLanguageCode(u, dataverseRead, failed), refusedFirst: () => environment.probeWorkspaceBinding({ env, workspaceDir }), provisionedLanguages: boot.bootstrap.provisionedLanguages });
  } catch (error) {
    if (accountStop()) return accountStop();
    throw error;
  }
  // Reuse the SAME resolved value for the data-model phase instead of repeating the org read and the provisioned-languages probe: a
  // disagreement between the two would label columns in one language and FormXML / sitemap titles in another.
  opts.preResolvedLanguageCode = authoringLanguageCode;
  // #807: the configuration create receipt guard, a local read that sends nothing, run before the SDK is made, the journal opened or any
  // shortcut taken (changed-only, the protected path, a phase-only apply): an open create unit, an unreadable receipt, a receipt of
  // another environment, solution, app or language, a deferred unit's root brought back, or an unacknowledged quarantine stops an apply
  // with a retry-never halt naming configuration-recovery.js. The acknowledgment is validated here, under the lease, once; it is handed
  // on in-process only. (A dry run's warning and `configurationCreate` note are the plan's: ./plan-run.js.)
  if (acknowledgeQuarantined !== undefined) opts.configurationQuarantineAcknowledgment = files.acknowledgeQuarantines(workspaceDir, acknowledgeQuarantined);
  files.assertConfigurationCreatesClear(workspaceDir, { spec, env, languageCode: authoringLanguageCode, phases: opts.phases, quarantineAcknowledgment: opts.configurationQuarantineAcknowledgment });
  // #807: copies of environment variables and connection references an earlier plugin version left in this app's DURABLE workspace.
  // The build's configuration step works in the solution-scoped SDK's own throwaway workspace, so its in-memory overlay, which checks
  // such a pair only when the SDK touches it, never meets one here: a draft the maker edited and never sent would be passed over while
  // the build PATCHes the same item from the App Spec. So every pair on disk is checked here, under the lease and before the SDK, the
  // journal or any shortcut: a dirty, malformed or orphaned pair stops an apply with WORKSPACE_LEGACY_CONFIGURATION_COPY (nothing sent,
  // the files kept as they are); a proven-clean pair changes nothing.
  await files.assertLegacyConfigurationCopiesClean(workspaceDir);
  // #2 (content-aware diff): resolve a page codeFile / web-resource contentPath the SAME way the build engine does - relative to the
  // app folder (opts.appDir) - confined to it.
  const appDirAbs = files.resolvePath(() => opts.appDir || '.');
  const readContent = files.confinedReader(appDirAbs);
  // The environment and app a baseline must describe to count.
  const baselineIdentity = { environment: environment.dataverseOrigin(env), appUniqueName: environment.appUniqueName(spec) };
  // The run's budget for waiting out a throttled service (../transport/throttle-budget.js), made before anything that sends so that
  // every layer draws from the one: the HTTP client the SDK is made over, the page backend and the build's own retry loop
  // (`deps.throttle`). A wait of more than a few seconds is announced on stderr - stdout carries the JSON result.
  const throttle = makeThrottleBudget({ warn: (m) => report(() => `\u26a0 ${m}\n`) });
  const engineIn = engineInput({ env, spec, workspaceDir, authoringLanguageCode, throttle, opts, seal: engineEntry.seal, gates: environment.gates({ spec, env, workspaceDir, opts }), bootstrap: boot.bootstrap, ...(signing ? { tokens: signing.tokens } : {}), ...(getToken ? { getToken } : {}) });
  // What the build refuses of its spec, asked before anything a refusal would leave behind: before the maker is asked to approve a grant of a
  // build that then stops on its rows, and before the journal is opened and the snapshot invalidated below, which would make the next
  // --changed-only run build everything after a run that wrote nothing. The build asks the same again when it starts. An ordinary changed-only
  // apply is checked where it is decided, below: what is asked of the spec depends on the branch it takes.
  if (!changedOnly || engineIn.managed) {
    const gate = environment.validateForBuild(spec, opts);
    if (!gate.ok) {
      // A changed-only run over protected configuration says which build it is, also when it is refused.
      if (changedOnly) report(() => `\u25b8 changed-only: FULL \u2014 ${files.protectedConfigurationFull()}\n`);
      return { ok: false, payload: { ok: false, errors: gate.errors, ...(changedOnly ? { changedOnly: { decision: 'full', reason: files.protectedConfigurationFull() } } : {}) } };
    }
  }
  // Grant admission (./grant-admission.js): every privilege this build would grant on a table it cannot show it created in THIS
  // invocation needs the maker's exact `--authorize grant:role:...` key. It is decided here, before the workspace is opened or upgraded
  // (environment.make), before the journal, the baseline, the snapshot or any write, from GET requests alone: discovery is handed a
  // read and nothing else, so a refusal leaves Dataverse and every file a later run trusts as they were. A refusal is answered here, on
  // every branch; no branch keeps it and goes on.
  //   Which runs are admitted is decided by what the WRITER will execute. A plain or protected (managed) apply passes its own phases: the
  // full list is admitted, and anything else (exactly the data stage, or a partial list the build refuses before its writer) is not. The
  // ordinary changed-only flow decides no-op, pages-only or full from its snapshot, so it is CLASSIFIED first, read-only (changed-only/
  // flow.js classifyChangedOnlyHeld: the same content hashes, snapshot, markers, teardowns, live identity and overrides it executes on), and
  // only a full build - which drops the phases it was handed - is admitted. The classification is handed to the flow, which stops rather
  // than switch branches when anything it was decided on has moved. A spec that declares no grant is not classified and runs as before.
  const { declaresGrants, admittedBuild } = require('../support/stages.js');
  let classified = null;
  let observed = null;
  if (declaresGrants(spec) && changedOnly && !engineIn.managed) {
    // An invalid spec builds nothing (it is refused below, as before), so it is neither classified nor admitted.
    if (environment.validateForBuild(spec, opts, Boolean(opts.sampleData)).ok) {
      // The live identity the classification decides on, read as the flow reads it (changed-only/flow.js resolveLiveIdentity) but over the
      // GET-only transport, before any client exists: the cached WhoAmI and the SDK's own app lookup, sent as the SDK sends it, e.g.
      //   appmodules?$select=appmoduleid&$filter=uniquename%20eq%20%27contoso_app%27&$top=1
      // An answer that is not a 200 with a `value` array throws, which resolveLiveIdentity records as `appIdKnown: false` - a lookup that
      // did not answer is not a proven absence.
      const appLookup = Object.freeze({
        queryRecords: async (entity, { select, filter, top }) => {
          if (entity !== 'appmodule') throw new Error(`the classification reads only the app lookup, not ${entity}`);
          const answer = await dataverseRead(env, 'GET', `appmodules?$select=${select.join(',')}&$filter=${encodeURIComponent(filter).replace(/'/g, '%27')}&$top=${top}`, null, {});
          if (!answer || answer.status !== 200 || !answer.data || !Array.isArray(answer.data.value)) throw new Error('the app lookup did not answer');
          return answer.data.value;
        },
      });
      classified = await environment.runChangedOnlyApply({
        spec, opts, classifyOnly: true,
        deps: {
          warn: (m) => report(() => `\u26a0 ${m}\n`),
          readContent,
          resolveLiveIdentity: () => environment.resolveLiveIdentity({ sdk: appLookup, envUrl: env, appUniqueName: environment.appUniqueName(spec), whoAmI: engineIn.bootstrap.whoAmI }),
        },
      });
    }
  } else if (declaresGrants(spec) && changedOnly) {
    // The protected branch builds in full with its own phases and decides nothing from the snapshot; what it observed there fences the
    // invalidation it makes before it builds (below), inside the store's own operation.
    observed = await environment.runChangedOnlyApply({ spec, opts, classifyOnly: true, managed: true, deps: { warn: (m) => report(() => `\u26a0 ${m}\n`) } });
  }
  // A snapshot file the run could not read when it first looked is refused here, on both branches, before admission and anything behind
  // it: what it says the last apply did is unknown, so no decision, claim or invalidation may rest on it.
  if ((classified || observed || {}).observedState === 'unreadable') return admissionRefused({ code: 'changed-only-snapshot-unreadable', message: `${require('./grant-admission.js').GUARD_HEADLINE}\nThe changed-only snapshot file in this workspace could not be read, so this run cannot tell what the last apply changed. Delete it to re-baseline, then re-run.`, brand: input.admissionBrand });
  const admitted = changedOnly && !engineIn.managed ? !!classified && classified.decision === 'full' : admittedBuild(spec, opts.phases);
  if (classified?.decision === 'full' && opts.sampleData) {
    const gate = environment.validateForBuild(spec, { ...opts, phases: undefined });
    if (!gate.ok) return { ok: false, payload: { ok: false, errors: gate.errors } };
  }
  // Admission is loaded only for a build that grants, so one that grants nothing loads exactly the modules it always did.
  if (admitted) {
    // Through this invocation's own entry pair (engine/build/entry-pair.js admit): the decision stays in the pair's private record, and
    // the build is handed only a handle its run resolves, so a decision cannot reach another invocation's build or this one's from
    // elsewhere. A host entry with no admission cannot run a build that grants.
    if (typeof engineEntry.admit !== 'function') throw new TypeError('the build was not run: this host\'s build entry cannot admit the grants this apply makes');
    const answer = await engineEntry.admit(spec, { brand: input.admissionBrand });
    if (!answer.handle) return accountStop() || admissionRefused(answer.refusal);
    opts.grantAdmission = answer.handle;
    for (const line of answer.takes || []) report(() => `\u26a0 ${line}\n`);
  }
  if (accountStop()) return accountStop();
  const built = await environment.make(engineIn);
  // From here a host construction (a root) is made: whatever throws below, the journal's open included, reaches `net`, which ends it
  // once with the outcome; a failure to end it is recorded on the error that stopped the run, never in its place.
  const net = settleNet(built, { report: (line) => report(() => line) });
  const { made = ENGINE_MADE, publicationBarrier, sendObserver, workflowEffectGate, managedCreateGate } = built;
  const { sdk, provisionSdk, cleanup, folderNote, previewHttpClient, commandStateClient } = made;
  if (folderNote) report(() => `\u26a0 ${folderNote}\n`);
  let r;
  try {
    // Durable build journal (apply runs only): a per-run record of steps + where a run halted, written to
    // <workspace>/build-log.jsonl. Resume = re-run the same command (idempotent). Opened here, after the SDK exists, so a refusal
    // still runs cleanup.
    const journal = files.openJournal(workspaceDir, { app: spec.app && spec.app.name, solution: spec.solution && spec.solution.uniqueName, apply: true, phases: opts.phases });
    // Surface the live-progress files so a long build is observable even if this process's stdout is buffered by the launching
    // shell: `build-status.json` holds the current step; `build-log.jsonl` is the full trace.
    if (journal && journal.statusPath) {
      report(() => `\u25b8 live progress: read "${journal.statusPath}" for the current step (or tail "${journal.path}").\n`);
    }
    // AB#6726727: the same snapshot is the sitemap rewrite's baseline. Read BEFORE the apply, which replaces it on success; a missing
    // or mismatched one just means the spec wins and the build says so. Only what the build reads of it is held.
    opts.baselineSpec = files.baselineForBuild(files.readBaseline(workspaceDir, baselineIdentity)) || undefined;
    // deps.verify: the real reconcile, wired to the live provision SDK. Only invoked when opts.verify AND the build applied
    // successfully. Constructed here (not in the build) so the core stays free of SDK-reader wiring and fully injectable for tests.
    const deps = {
      log: (m) => report(() => m + '\n'),
      warn: (m) => report(() => `\u26a0 ${m}\n`),
      sdk, provisionSdk, journal, throttle, stepTally, publicationBarrier, sendObserver, latchBindingGroups: built.latchBindingGroups, runBuild: built.runBuild,
      ...(commandStateClient ? { commandStateClient } : {}),
      ...(workflowEffectGate ? { workflowEffectGate } : {}),
      ...(managedCreateGate ? { managedCreateGate } : {}),
      ...(previewHttpClient ? { previewHttpClient } : {}),
      // The role-privileges check must actually RUN here: verify skips it unless BOTH `rolePrivileges` and `entityPrivileges` readers
      // are present, and omitting them once degraded silently, so `--apply --verify` reported a clean PASS having never checked what
      // any persona's role grants. The reader takes its privilege read off the SDK, so there is nothing left to forget.
      verify: async (s, verifyOpts) => {
        // The page reads go through a backend of their own, in a throwaway workspace - not the app folder's `.maker-workspace`, which
        // would be left holding a copy of every page read - removed as soon as this verify ends.
        const genpage = environment.makeGenpageSdk(env, { throttle, ...transport });
        try {
          return await environment.verifySpec(s, environment.inlineVerifyReader(made, s, { genpage, workspaceDir }), verifyOpts);
        } finally {
          // Awaited: a read the pass gave up on can still be running, and the workspace is removed only once the storage calls it had
          // under way have settled. A folder it could not remove holds page source, so it is a warning: the verify result is not
          // changed by it.
          const leftOnDisk = leftOnDiskWarning(await genpage.dispose());
          if (leftOnDisk) deps.warn(leftOnDisk);
        }
      },
      // The set of LCIDs this organization actually has, consulted for an EXPLICIT `--language-code` / spec `languageCode`, and by a
      // declared dashboard write that creates a tile.
      provisionedLanguages: () => environment.readProvisionedLanguages(env, dataverseRead),
      // The socket the pages phase's own page backend sends on.
      transport,
      ...environment.engineBuildDeps(built, engineEntry.run, { opts, bootstrap: engineIn.bootstrap, discoverOpDiffState, journal: net.closing(journal), complete: net.complete, disposed: (left) => { const w = leftOnDiskWarning(left); if (w) report(() => `\u26a0 ${w}\n`); },
        verifyOver: (s, lease, genpage, verifyOpts, { isolateOnly, ...readers }) => environment.verifySpec(s, isolateOnly(environment.inlineVerifyReader(lease, s, { genpage, workspaceDir, ...readers })), verifyOpts) }),
    };
    // Protected configuration in play (the managed-create gate exists) takes no changed-only shortcut: its debt sweep, its
    // opt-in-removed stop and its read-only preflight run in the engine before the build's first service change, and the snapshot a
    // no-op or a fast apply would trust does not describe the configuration rows. So such a --changed-only apply is the full build
    // below, which also applies the edits; a pending obligation stops it, never a success.
    if (changedOnly && !engineIn.managed) {
      // #changed-only: the flow decides fast (pages-only) vs full, gated on the persisted snapshot's eligibility + a live identity check
      // (WhoAmI orgId + app discovery). It calls the build itself (injected) and manages the snapshot lifecycle (invalidate-before-write
      // + re-bless-on-success).
      // Check the rules common to all branches first. Only a full apply can seed rows; check that branch before it changes the snapshot.
      const gate = environment.validateForBuild(spec, opts, Boolean(opts.sampleData));
      if (!gate.ok) r = { ok: false, errors: gate.errors };
      else r = await environment.runChangedOnlyApply({
        spec, opts,
        ...(classified ? { classified } : {}),
        ...(opts.sampleData ? { checkDecision: (selected) => environment.validateForBuild(spec, selected) } : {}),
        deps: {
          ...deps,
          buildModelApp,
          buildDeps: deps,
          readContent,
          resolveLiveIdentity: (lease) => (deps.inLease || ((read) => read(provisionSdk)))((sdk) => environment.resolveLiveIdentity({
            sdk,
            envUrl: env,
            appUniqueName: environment.appUniqueName(spec),
            whoAmI: engineIn.bootstrap.whoAmI,
          }), lease),
        },
      });
      if (r.noop && gate.warnings?.length && !r.warnings) {
        for (const warning of gate.warnings) deps.warn(warning);
        r = { ...r, warnings: gate.warnings };
      }
    } else {
      // Invariant: EVERY state-changing apply must invalidate the changed-only snapshot BEFORE it writes. A plain `--apply` (or
      // `--stage data --apply`) mutates the app outside the changed-only flow, so a stale eligible snapshot would otherwise describe
      // pre-apply state.
      //
      // FAIL CLOSED (#587 item 3): "the snapshot could not be invalidated" is not cosmetic - the snapshot is exactly what a later
      // `--changed-only` run trusts to decide what it may SKIP. If a full apply mutates the environment while an ELIGIBLE snapshot
      // survives (lease contention from a concurrent run, an unwritable workspace), that later run certifies pre-apply state and can
      // skip work this apply just made necessary.
      //
      // A protected changed-only apply of a spec that grants observed the snapshot before admission (above) as absent, readable with its
      // generation, or unreadable, and invalidates only that state, compared inside the store's own operation (`expectObserved`). A
      // snapshot that moved since, or one this run could not read when it looked, stops it here, before it builds.
      if (observed) files.invalidateSnapshot(workspaceDir, { expectObserved: { state: observed.observedState, generation: observed.observedGeneration } });
      else files.invalidateSnapshot(workspaceDir);
      if (changedOnly) deps.log(`\u25b8 changed-only: FULL \u2014 ${files.protectedConfigurationFull()}`);
      r = await buildModelApp(spec, opts, deps);
      if (changedOnly && r && typeof r === 'object') r = { ...r, changedOnly: { decision: 'full', reason: files.protectedConfigurationFull() } };
    }
    r = await net.ok(r); // a root that fails to end replaces a success
  } catch (error) {
    throw await net.thrown(error);
  } finally {
    cleanup();
  }
  // Still under the build lease: the baseline is this build's to write, and no other build of the app may write it meanwhile.
  files.persistAppliedBaseline(r, { spec, opts, workspaceDir, appDirAbs, baselineIdentity });
  // The command line prints this once the lease is let go. A build that applied cleanly but whose auto-verify found missing artifacts
  // exits NON-ZERO (the silent-partial signal auto-verify exists to raise), while r still carries the full build + verify detail.
  const ok = r.ok && (!r.verify || r.verify.ok);
  return { ok, payload: r };
}

module.exports = { runApplyCommand };
