'use strict';
// app.teardown — remove what an App Spec declares from an environment: the command line's `teardown-model-app.js --apply`
// (and the exported teardownModelApp a caller hands its own SDK to), as an engine operation. It DELETES the app and what it owns.
//
// The order is the command line's, unchanged:
//   1. the spec is validated at the structural profile; an invalid one answers { ok: false, errors } and nothing is read or changed;
//   2. an apply not authorized (`options.allowDestructive` not true) is refused, naming the first eight of what it would delete
//      (engine/features/app/op-diff.js, over the pure plan engine/teardown/apply.js planTeardown), nothing changed;
//   3. the configuration kinds and field security profiles a teardown never deletes are named, as warnings, before any fence;
//   4. with a workspace, under the app's build lease (journal.withLease): a workspace holding configuration create evidence is refused
//      (journal.unresolved), the managed fence is read again (environment.rereadFence), then the fenced teardown below; the host's own
//      work that must exclude a build (environment.underLease) runs before the lease is let go, and a workspace folder this teardown
//      made is removed after it;
//   5. the fenced teardown: the changed-only snapshot is tombstoned (journal.tombstone) — a tombstone that cannot be written stops
//      the run before it deletes —, its entry kept fresh (journal.beat) while the run deletes (environment.runTeardown: the steps, the
//      host's SDK), and then released (journal.release), the snapshot deleted only by a clean run that is the last to finish;
//   6. an apply that ran closes with its count and the kept publisher (engine/teardown/lines.js).
//
// Its I/O is its two ports, each method pinned once by the engine before run() (bindings.js pinPorts): a host that lacks one is
// refused CAPABILITY_UNAVAILABLE, naming it, before anything is read or changed.
//   environment — this run's side of the environment, as the host holds it:
//     runTeardown(spec, { apply, workspaceDir, env }, { emit, warn }) → the run's result: the steps, on the host's SDK, with the
//       managed fence and the page-ownership readers the host holds (engine/teardown/run.js runTeardown);
//     applying() → the caller's `apply` option as it stands now: read again at each moment the command line's run read it (below);
//     rereadFence() — the managed fence read again under the lease (scripts/lib/managed-standalone-fence.js rereadManagedFence);
//     log(line), warn(message), emit(event) — the host's printer; `emit` is not called when the host asks the operation to count
//       (`options.tally`: it handed no printer of its own, so the steps are printed and counted here, as the command line does);
//     underLease(result, { workspaceCreated }) — the host's work that must still exclude a build (the command line's --clear-workspace);
//     endFenced(ran, tombstoned), endLeased(work), endWarned(warn) — the host's end of the run under the lease (engine/teardown/apply-end.js
//       leaseSettlement); a host that ends nothing hands them through (`ran`, `work`, `warn` as they are);
//   journal — the workspace's durable state:
//     missingTop(dir) — the highest missing folder on the way to `dir`, or null; unresolved(dir) — throws the configuration create
//     evidence a teardown is refused on; withLease({ workspaceDir, appUniqueName, warn }, work); tombstone(dir); beat(dir, teardownId)
//     → stop(); release(dir, teardownId, { keep? }); removeCreatedDir(dir, createdDir).
//
// Apply or preview is decided where the command line's run decided it: `options.apply` is the caller's option as the host first read it
// (the printer's, when the steps are counted here; else the authorization's), and `environment.applying()` reads it again at each later
// moment the run read it — the authorization (when the printer took the first read), the lease, the fence, the steps and the summary — so
// a caller that withdraws `apply` before the steps start (a warning's handler, a getter) gets a preview and nothing deleted. A run the
// authorization admitted as a preview stays one: a later read that says apply is answered as no apply.
//
// `options.engineRoute` says the host ends the run (`endFenced` & co. are its lease settlement): the page-ownership readers are then
// handed to the run, and a kept snapshot is worded for that route (engine/teardown/apply-end.js keptSnapshot).

const { R } = require('../contract/result-schema.js');
const { validateAppSpec } = require('../contract/app-spec.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { configurationTeardownNotes } = require('../contract/configuration-artifacts.js');
const fieldSecurityTeardownNotes = (...args) => require('../contract/field-security-notes.js').fieldSecurityTeardownNotes(...args);
const classifyOps = (...args) => require('../features/app/op-diff.js').classifyOps(...args);
const planTeardown = (...args) => require('../teardown/apply.js').planTeardown(...args);
const keptSnapshot = (...args) => require('../teardown/apply-end.js').keptSnapshot(...args);
const cliEmit = (...args) => require('../teardown/lines.js').cliEmit(...args);
const summaryLines = (...args) => require('../teardown/lines.js').summaryLines(...args);
const destructiveRefusal = (...args) => require('../teardown/lines.js').destructiveRefusal(...args);
const configurationRefusal = (...args) => require('../teardown/lines.js').configurationRefusal(...args);

const ENVIRONMENT = ['applying', 'runTeardown', 'rereadFence', 'log', 'warn', 'emit', 'underLease', 'endFenced', 'endLeased', 'endWarned'];
const JOURNAL = ['missingTop', 'unresolved', 'withLease', 'tombstone', 'beat', 'release', 'removeCreatedDir'];

module.exports = {
  id: 'app.teardown',
  summary: 'Tear down an App Spec\'s app: delete what the spec declares from the environment, in dependency-safe order.',
  mutates: true,
  capabilities: ['environment', 'journal'],
  conditionalCapabilities: [],
  calls: { environment: ENVIRONMENT, journal: JOURNAL },
  // The App Spec contract's URL rules need the host's parser, and validation the running plugin's version (services.js).
  services: ['url', 'facts'],
  conditionalServices: [],
  uses: [],
  // Every App Spec feature the spec uses must be allowed (the profile's feature cells and rollout flags): under the command line's
  // 'local' profile every cell is on and every flag the detector reads is a committed constant that is on, so no spec is refused there.
  features: 'spec',
  input: {
    type: 'object',
    required: ['spec'],
    properties: {
      spec: { type: 'any', description: 'the App Spec, as the command line read and migrated it' },
      options: { type: 'any', description: '{ apply, allowDestructive, workspaceDir, env, engineRoute, tally }: what to do, where, and how the host prints' },
    },
  },
  async run({ input, ports, facts }) {
    const opts = input.options && typeof input.options === 'object' ? input.options : {};
    const spec = input.spec;
    const v = validateAppSpec(spec, { profile: 'structural' }, facts);
    if (!v.ok) return { ok: false, errors: v.errors };
    const log = (line) => ports.environment.log(line);
    const warn = (message) => ports.environment.warn(message);
    const engineRoute = opts.engineRoute === true;
    const counts = { ok: 0, skip: 0, error: 0 };
    const tally = opts.tally === true;
    const emit = tally ? cliEmit(log, { apply: opts.apply, counts }) : (event) => ports.environment.emit(event);
    const applyingNow = () => ports.environment.applying();
    // The authorization's read: the input's when the printer did not take it, else a read of its own.
    const admitted = tally ? applyingNow() : opts.apply;
    const apply = () => {
      const now = applyingNow();
      return admitted || !now ? now : false;
    };
    // Fail-closed: a teardown --apply DELETES real artifacts (app, tables, solution), so it requires explicit --allow-destructive — the
    // same authorization the builder's destructive gate uses. Dry-run is unaffected (it only prints the plan). The op set is the pure
    // planTeardown, reused via op-diff so the gate and the steps can never disagree about what will be deleted.
    if (admitted && opts.allowDestructive !== true) {
      const diff = classifyOps(spec, {}, { teardown: true, teardownPlan: planTeardown(spec) });
      if (diff.hasDestructive) {
        const refused = destructiveRefusal(diff.destructive);
        log(refused.line);
        return refused.result;
      }
    }
    // The configuration kinds are never deleted by a teardown: nothing proves this app owns an environment variable, a connection reference,
    // a Custom API or a duplicate rule (configurationTeardownNotes). Each declared item is named as kept — names only, never a value — and a
    // Custom API bound to a table the spec makes is called out, because Dataverse refuses that table's delete while the API exists. Named
    // before the fence below is taken, so nothing here can leave the fence or its heartbeat behind. Nor is a field security profile
    // deleted: users and teams can hold one beyond this app (fieldSecurityTeardownNotes), named as kept the same way, by name only.
    for (const note of configurationTeardownNotes(spec)) warn(note);
    for (const note of fieldSecurityTeardownNotes(spec)) warn(note);
    const workspaceDir = opts.workspaceDir;
    let createdWorkspaceDir = null;
    let teardownId = null;
    let stopBeat = null;
    let removeWorkspaceAfter = false;
    // The fenced part of an apply: the tombstone, the deletes and the release. Run under the app's build lease when there is a workspace.
    //
    // The tombstone (eligible:false, teardown-in-progress debt, a rotated generation) is written BEFORE any delete, so a partial or
    // crashed teardown leaves it, a surviving artifact can never be rebaselined as an eligible fast-path source, and a changed-only run
    // already in flight is fenced off. It IS the fence, so failing to write it stops the teardown before it mutates. A workspace with no
    // snapshot gets a fresh tombstone too, its folder made when it has to be; `createdDir` is what to remove again once the teardown is clean.
    const fencedTeardown = async () => {
      if (apply() && workspaceDir) {
        const tomb = ports.journal.tombstone(workspaceDir);
        if (!tomb.ok) {
          const msg = `could not fence the changed-only snapshot before teardown (${tomb.reason}) — nothing was deleted. Let any running build of this app finish, then re-run the teardown.`;
          log(`\n✗ ${msg}`);
          return { ok: false, errors: [msg] };
        }
        createdWorkspaceDir = tomb.createdDir || createdWorkspaceDir;
        teardownId = tomb.teardownId || null;
        // While it runs, the teardown keeps its entry fresh: an entry counts as running only while it keeps being seen, so one a killed
        // teardown left behind stops counting within minutes. Stopped the moment the teardown ends.
        if (teardownId) stopBeat = ports.journal.beat(workspaceDir, teardownId);
      }
      let r;
      try {
        const ran = ports.environment.runTeardown(spec, { apply: apply(), workspaceDir, env: opts.env }, { emit, warn });
        // The host's end is awaited HERE, before the release below reads whether the run was clean: a request still in flight, or a send
        // the end could not account for, keeps the tombstone and the workspace.
        r = await ports.environment.endFenced(ran, teardownId !== null);
      } finally {
        if (stopBeat) stopBeat();
        // Every teardown that FINISHES drops its entry from the tombstone's list of teardowns in flight — a clean one, one that finished
        // with errors, and one that threw. Only a CLEAN teardown may also delete the snapshot — the app is gone, so a fresh rebuild must
        // start a new baseline — and then only as the last one to finish: an overlapping teardown still deleting keeps its fence. One that
        // failed or threw keeps the tombstone (`keep`: a surviving artifact must not be rebaselined), in a folder it created too.
        if (teardownId) {
          const clean = !!(r && r.ok && !r.dryRun && !r.survivors);
          const rel = ports.journal.release(workspaceDir, teardownId, clean ? {} : { keep: true });
          if (clean && rel.ok && !rel.left) {
            // The folders this teardown made are removed once the build lease is let go too: its lock lives in them.
            if (createdWorkspaceDir) removeWorkspaceAfter = true;
          } else if (clean) {
            // On the result, so the host leaves the workspace alone: --clear-workspace would delete the fence.
            log(`\n▸ ${keptSnapshot(r, rel, engineRoute)}`);
          } else if (!rel.ok) {
            log(`\n▸ could not drop this teardown from the changed-only fence (${rel.reason}); the snapshot stays tombstoned, and a later teardown may keep it until this process has exited.`);
          }
        }
      }
      return r;
    };
    let r;
    if (apply() && workspaceDir) {
      // An apply runs under the app's build lease, the one a build of the app holds, so a teardown and a build of the same app in this
      // workspace never run at once, and the configuration create receipt it checks cannot change under it. A held lease is refused
      // (`build-locked`) before anything is fenced or deleted. The lease makes the workspace folder when it is missing, so the folders
      // above it that did not exist are noted first, to be removed again after a clean teardown.
      createdWorkspaceDir = ports.journal.missingTop(workspaceDir);
      const leased = async () => {
        // A workspace holding configuration create evidence — an open or deferred unit, an unreadable or unknown receipt file, a
        // quarantine marker or archive — is refused before the fence and before any delete: only configuration recovery may settle it.
        const refused = configurationRefusal(() => ports.journal.unresolved(workspaceDir), log);
        if (refused) return refused;
        ports.environment.rereadFence();
        const result = await fencedTeardown();
        // The host's work that must still exclude a build of this app runs here, before the lease is let go (the command line's
        // --clear-workspace). `workspaceCreated` says this teardown made the workspace folder itself: that folder is removed below, once
        // the lock in it is let go, not cleared.
        await ports.environment.underLease(result, { workspaceCreated: removeWorkspaceAfter });
        return result;
      };
      try {
        r = await ports.journal.withLease({ workspaceDir, appUniqueName: appUniqueName(spec), warn: ports.environment.endWarned(warn) }, ports.environment.endLeased(leased));
      } finally {
        if (removeWorkspaceAfter) ports.journal.removeCreatedDir(workspaceDir, createdWorkspaceDir);
      }
    } else {
      r = await fencedTeardown();
    }
    if (apply() && r && !r.dryRun) for (const line of summaryLines(spec, r, counts)) log(line);
    return r;
  },
  // The answer (result-schema.js): the verdict, and what was deleted, skipped, failed, warned or survived, counted (a dry run's plan
  // too); a refusal's code, retry, unit and next step, and why a clean run's release kept the changed-only snapshot, as present or not.
  result: R.object({
    ok: R.boolean,
    dryRun: R.boolean,
    plan: R.counted,
    deleted: R.presence,
    skipped: R.counted,
    errors: R.counted,
    warnings: R.counted,
    survivors: R.counted,
    settled: R.counted,
    code: R.presence,
    retry: R.presence,
    unitId: R.presence,
    nextStep: R.presence,
    snapshotKept: R.presence,
  }),
};
