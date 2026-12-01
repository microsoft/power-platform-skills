'use strict';
// The managed lifecycle of one build lease: the bound runner a family's managed settle calls in place of
// runManagedFeature (lib/managed-feature-contract.js). That function is handed in (the root's terminal part), never required
// here: its module reaches the host's file system, processes and network, which the root's own modules must not load.
// This module alone holds the lease publication's owner taker; nothing it answers carries the taker, an owner half or the
// registration channel, so a family that is handed a runner can run an attempt but can neither open a window of its own,
// end one its commit never earned, nor register a selection.
//
// Why the owner is not simply handed to the family as `args.dispatchOwner`: a key on family input is not authority — the
// family could hand any object there, and runManagedFeature checks only its shape (managed-send-ports.js sendWindowOf).
// So the runner refuses a caller's own `dispatchOwner` and `sendObserver` (by presence, so a getter never runs, and even
// when it is `undefined`), refuses a store that is not the one the build latched, and builds a FRESH invocation record in
// which its own fields are written last: a caller's field can never stand in for the owner's, the store or the preflight.
//
// Which selection's owner an attempt uses is fixed after the family's preflight, not when runManagedFeature first reads
// the owner's members (it does so before preflight): a dashboard's preflight may move its work into an isolated workspace
// (dashboard-reconcile.js preflightDashboard → activateIsolated), and the attempt must then count on the isolate's dispatch,
// not its source's. The owner half is taken at the first window, once per selection for the lease's life.
//
// The fence on the taken owner (engine/gates/build-dispatch.js fences liveness at `window` only):
//   - a window opens only while the lease is ready and its selection is still registered: the selection is looked up again at
//     every window, so a cached owner never outlives its registration (a scope closed or a source replaced after an earlier
//     attempt took the owner opens nothing, while a commit and end of a window already opened still drain as below);
//   - a commit is admitted only while the lease is ready and not retired; refused, its callback (the durable commit) is
//     never run, so a runner kept past its lease cannot write the store;
//   - a window is ended only after ITS OWN commit, run through this owner, succeeded; a failed commit leaves it trailing
//     (it still counts the attempt's sends, so the next run does not read them as unsent);
//   - a commit admitted before the lease retired is drained with its end as one unit: retiring mid-commit does not strand
//     a committed attempt with its window open.
const { TERMINAL_CODES } = require('../../engine/gates/build-ports.js');
const { DISPATCH_CODES } = require('../../engine/gates/build-dispatch.js');
const { keyedWorkflowEffect } = require('../../engine/context/workflow-effect-gate.js');
const { normalizeGuid } = require('../../engine/contract/canonical.js');
const { viewCreateWitnesses } = require('../../engine/gates/view-create-refusal.js');
// The store's `CODES.pending` (lib/managed-bindings.js), named by its value as engine/gates/managed-create-set.js does: the
// lifecycle reaches the store only through the latched handle it is given, so it imports none of the store's file I/O.
const PENDING = 'managed-settlement-pending';

const coded = (code, message) => Object.assign(new Error(message), { code });
const notComposed = (why) => coded(TERMINAL_CODES.NOT_COMPOSED, `the managed lifecycle was not composed: ${why}`);
const finished = () => coded(TERMINAL_CODES.LEASE, 'the lease that made this managed runner has finished');
const refused = (why) => coded(TERMINAL_CODES.REFUSED, `the managed attempt was not run: ${why}`);
const storeMissing = () => coded(TERMINAL_CODES.STORE_MISSING, 'the managed attempt was not run: the managed binding store is not latched');
// The keys only the lifecycle writes into the invocation record (runManagedFeature's window source), refused when a caller
// names them; `store` is screened separately, since a caller may name the latched store itself.
const OWNER_KEYS = Object.freeze(['dispatchOwner', 'sendObserver']);
const BASES = Object.freeze(['provision', 'sdk']);
// The families whose apply on a base selection is handed the keyed facet (its workflow effects' records and one send).
const isWorkflow = (family) => family === 'rule' || family === 'bpf';
// The families whose create on a base selection goes through the stable composite create port (creates-stable-build.js).
const isStable = (family) => family === 'view' || family === 'chart';
const BASE_SELECTION = Object.freeze({ base: true, purpose: 'base' });
const isObject = (o) => o !== null && (typeof o === 'object' || typeof o === 'function');
// A claim that creates its root: a new root has no base observation (managed-bindings.js prepareAttempt).
const isFresh = (claim) => isObject(claim.expected) && claim.expected.baseObservation === null;
const RECEIPT_KEYS = Object.freeze(['rootId', 'draftSha256', 'bodySha256']);
const HEX64 = /^[0-9a-f]{64}$/;
// `fn()`'s answer, with `end()` run once it settles — or at once, when `fn` throws before answering.
function settling(end, fn) {
  try {
    return Promise.resolve(fn()).finally(end);
  } catch (error) {
    end();
    throw error;
  }
}

/**
 * @param {{publication: (sel: object) => object, takeOwner: (publication: Function, sel: object) => object,
 *   workspaces: (scope: object) => {register: Function, close: Function}, ordinary: Function, retire: () => void, store: () => object|null,
 *   live: () => boolean, bases: {provision: object, sdk: object}, operation: string, runManagedFeature: (args: object, reclaim?: Function|null) => Promise<object>, effects?: Function}} parts - the lease publication's members
 *   (build-lease-ports.js createLeasePublication), the build's latched store, the lease's liveness, its two base SDKs and
 *   the maker's kind its base workspaces are registered under, the real `runManagedFeature` the runners call, and the lease's workflow effect entrance (`effects`, build-lease-ports.js runEffect) a keyed apply sends through.
 *   `reclaimWorkspace(op, family, rowId, ...given)` (an attempt lease's only, build-root-leases.js) runs one private reclaim operation; a reclaim it was not composed with is refused. `ordinary` (an ordinary publish's registration, which no managed
 *   attempt runs) is handed back unchanged, so the root holds nothing of the publication but what this answers.
 * @returns {Readonly<{producer: Function, workspaces: (scope: object) => Readonly<{register: Function, close: Function, runFeature: Function}>,
 *   managed: (base: 'provision'|'sdk') => (featureArgs: object) => Promise<object>, ordinary: Function, retire: () => void}>}
 */
function createManagedLifecycle({ publication, takeOwner, workspaces, ordinary, retire, receiptFrom = null, store, live, bases, operation, runManagedFeature, effects, reclaimWorkspace } = {}) {
  if (reclaimWorkspace !== undefined && typeof reclaimWorkspace !== 'function') throw notComposed('reclaimWorkspace is not a function');
  for (const [name, fn] of Object.entries({ publication, takeOwner, workspaces, ordinary, retire, store, live, runManagedFeature })) {
    if (typeof fn !== 'function') throw notComposed(`${name} is not a function`);
  }
  if (!isObject(bases) || !BASES.every((b) => isObject(bases[b])) || typeof operation !== 'string' || !operation) {
    throw notComposed('it needs the lease\'s two base SDKs and the operation they are registered for');
  }
  let retired = false;
  const viewWitnesses = viewCreateWitnesses(refused);
  const open = () => !retired && live() === true;
  // One private reclaim operation for one attempt's row and family, fixed here: called once, with exactly its own arguments
  // (none for the read, the declaration-derived draft for the preparation), while it is live and the lease open; `end()` revokes
  // it. Neither the row, the family nor the operation can be chosen by its caller.
  const once = (op, family, rowId) => {
    const cell = { live: true, used: false };
    const arity = op === 'readBody' ? 0 : 1;
    const fn = Object.freeze((...given) => {
      if (!cell.live || cell.used || !open() || given.length !== arity) return Promise.reject(refused(`a private reclaim ${op} is called once, while its phase is live`));
      cell.used = true;
      return reclaimWorkspace(op, family, rowId, ...given);
    });
    return { fn, end: () => { cell.live = false; } };
  };
  // One take per selection for the lease's life: a later attempt on the same selection opens its own window (its own token
  // and epoch) on the owner already taken, never a second take, which the publication refuses.
  const owners = new WeakMap();
  const ownerOf = (sel) => {
    if (!owners.has(sel)) owners.set(sel, takeOwner(publication, sel));
    return owners.get(sel);
  };

  // A selection's runner. `current()` answers the selection to use, read only once the family's preflight has completed;
  // `where` is where the runner was minted (a base selection, or a workspace scope and its purpose), which with the attempt
  // claimed under the apply's window chooses what the family's `apply` is handed.
  function bindTo(current, where) {
    async function runFeature(featureArgs) {
      if (!open()) throw finished();
      if (!isObject(featureArgs)) throw refused('a managed feature is described by an object');
      const named = OWNER_KEYS.find((k) => Object.hasOwn(featureArgs, k));
      if (named) throw refused(`'${named}' is the build's to supply, not the feature's`);
      // An unreadable store throws here, as it is: a store that cannot be read is not a store known to be absent.
      const latched = store();
      if (!latched) throw storeMissing();
      if (Object.hasOwn(featureArgs, 'store')) {
        const d = Object.getOwnPropertyDescriptor(featureArgs, 'store');
        if (!('value' in d) || d.value !== latched) throw refused('its store is not the one the build latched');
      }
      const { preflight, ensureMembership, plan, apply, sealApply, family, key: group, activationPending } = featureArgs;
      // A stable view or chart runner on a base selection that writes must be composed with its create port's observer
      // (`sealApply`): without it no answer of its create can be attributed to its apply, so it is refused before its attempt
      // is prepared, marked or sent. A runner that plans nothing (a recovery) is not a writer and is not refused.
      const stable = where.base && isStable(family);
      let sealing = null; // this invocation's seal of its stable runner, made when its plan writes
      let [fixed, opened] = [null, null]; // `opened`: this invocation's own window, the one its membership runs over
      const handles = new WeakMap();
      // This invocation's private key (managed-epoch-hold.js WITNESS): its claim arms the witness of a late send, and only its
      // own claim, saved note and window notes carry it. Fresh per invocation, so another invocation on this lease — or any
      // write through the latched store itself — breaks the continuity instead of passing for this one's.
      const key = Object.freeze({});
      // The attempt and epoch this invocation's own reclaim claim (`claim: 'reclaim'`) succeeded for, or null: the duplicate
      // state-pending note its claimed apply then makes is that claim's checked read (managed-bindings noteSaved `fence`
      // 'reclaim'), which writes nothing when the note is the one already held. Only the successful claim sets it, so no
      // request, feature or family can ask for the read; any other claim of this invocation clears it.
      let reclaimed = null;
      // The replan this invocation's reclaim armed (a Draft at the held version): its one private draft preparation, or null.
      let armed = null;
      // A create the released plugin marked sending with no send window, read absent by its reserved id in this invocation:
      // { token, observation }, the store's fingerprint taken BEFORE that read, which this invocation's own observed resume
      // claim (markSending 'resume') then carries, so the store opens the attempt's window only over the file exactly as read
      // (managed-epoch-hold.js admitUnwindowed). One-shot: any mark of this invocation spends it, so the file is never observed
      // twice. Only a fingerprint taken here reaches the store: a resume handed any other observation than the dashboard's own
      // receipt string (observeDashboardCreateResume, which the store checks) is refused before the store is asked.
      let unwindowed = null;
      const keyed = Object.freeze(Object.create(latched, {
        markSending: { value: (token, expected, o) => {
          reclaimed = null;
          const u = unwindowed;
          unwindowed = null;
          if (isObject(o) && o.claim === 'resume' && o.resumeObservation !== undefined && typeof o.resumeObservation !== 'string') throw refused('a resume carries only the fingerprint this run took before its own absence read');
          const opens = u && u.token === token && isObject(o) && o.claim === 'resume' && o.observed === true && o.resumeObservation === undefined;
          const r = latched.markSending(token, expected, opens ? { ...o, resumeObservation: u.observation } : o, key);
          if (isObject(o) && o.claim === 'reclaim' && isObject(r)) reclaimed = { token, epoch: r.epoch };
          return r;
        } },
        noteSaved: { value: (token, note) => latched.noteSaved(token, note, key) },
      }));
      const dispatchOwner = Object.freeze({
        window(...args) {
          if (!open()) throw finished();
          if (!fixed) throw refused('a window opens only after the feature\'s preflight');
          publication(fixed);
          const owner = ownerOf(fixed);
          // A declared dashboard's window on its fixed dashboard selection carries the receipt its apply may prepare (dashboardApply), and a
          // stable view's window its create's refusal witness: the dispatch pairs it, by its descriptor's identity, with this window
          // (build-dispatch.js), and takes it once; prepared, it is frozen.
          const desk = (where.purpose === 'dashboard' && family === 'dashboard')
            || (stable && family === 'view' && typeof sealApply === 'function' && typeof receiptFrom === 'function') ? { descriptor: {}, spec: null } : null;
          // The window counts and holds through notes of its own carrying the key (a hold with no grant stays three-argument).
          const notes = Object.freeze({
            noteAttemptDispatch: (token, epoch) => latched.noteAttemptDispatch(token, epoch, key),
            noteAttemptNotStarted: (token, epoch) => latched.noteAttemptNotStarted(token, epoch, key),
            holdEpoch: (token, epoch, handOff, ...grant) => latched.holdEpoch(token, epoch, handOff, ...(grant.length ? [grant[0], key] : [])),
            ...(desk ? { receipt: Object.freeze({ descriptor: desk.descriptor, take: () => desk.spec }) } : {}),
          });
          const real = args.length < 2 ? owner.window(...args) : owner.window(args[0], args[1], notes);
          const record = { owner, real, commit: 'none', closed: false, token: args[0], epoch: args[1], desk };
          const handle = Object.freeze({ close() { real.close(); record.closed = true; } });
          handles.set(handle, opened = record);
          return handle;
        },
        commit(handle, fn) {
          const record = handles.get(handle);
          if (!record) return Promise.reject(coded(DISPATCH_CODES.FOREIGN, 'the window is not one this attempt opened'));
          if (!open()) return Promise.reject(finished());
          record.commit = 'admitted';
          return record.owner.commit(record.real, fn).then(
            (value) => { record.commit = 'ok'; return value; },
            (error) => { record.commit = 'failed'; throw error; },
          );
        },
        endCommitted(handle) {
          const record = handles.get(handle);
          if (!record || record.commit !== 'ok') throw coded(DISPATCH_CODES.NOT_COMMITTED, 'the window was not ended: its own commit has not succeeded, so it stays trailing');
          record.owner.endCommitted(record.real);
        },
      });
      // A workflow family's `apply(arg, keyed)` on a base selection, over this invocation's own window, open under its claim (recovery, `prove` and no-op paths
      // get none): `keyed.store` takes the writes its work makes — its `state-pending` note, its own effects' records and notes
      // — and `keyed.effect` its effect's one send, all carrying this invocation's key, so only its own writes keep the witness
      // of its late send. Each refuses, before an argument is read, once `apply` settled, the window closed or the lease
      // finished; only a reply already admitted may still note its own dispatch's outcome.
      const keyedApply = (own, live, lost) => {
        const claim = Object.freeze({ token: own.token, epoch: own.epoch });
        const check = () => { if (!live()) throw refused('its apply has settled, its window closed or its lease finished'); };
        const mine = (token) => {
          const e = latched.snapshot().envelope.workflowEffects.find((x) => x.token === token);
          if (!e || e.attemptToken !== own.token) throw refused('the workflow effect is not one of its own attempt');
        };
        const ours = (rec) => {
          const r = isObject(rec) ? { ...rec } : {};
          if (r.attemptToken !== own.token || r.family !== family || r.key !== group) throw refused('a workflow effect it records is its own attempt\'s');
          return r;
        };
        const store = Object.freeze({
          readGroup: (f, k) => { check(); if (f !== family || k !== group) throw refused('it reads its own group only'); return latched.readGroup(f, k); },
          noteSaved: (token, note) => {
            const exact = check() || (token === own.token && isObject(note) && Object.keys(note).length === 3 && note.proof === null && note.acknowledgedRoot === true && note.phase === 'state-pending');
            if (!exact) throw refused('it notes only its own acknowledged create as state-pending');
            const checked = reclaimed && reclaimed.token === own.token && reclaimed.epoch === own.epoch;
            return latched.noteSaved(token, { proof: null, acknowledgedRoot: true, phase: 'state-pending', epoch: own.epoch }, key, ...(checked ? ['reclaim'] : []));
          },
          recordWorkflowEffect: (rec) => { check(); return latched.recordWorkflowEffect(ours(rec), key); },
          recordFulfilledEffect: (rec, observation) => { check(); return latched.recordFulfilledEffect(ours(rec), observation, key); },
          confirmEffect: (token, proof) => { check(); return mine(token) || latched.confirmEffect(token, proof, key); },
          noteEffectOutcome: (token, outcome) => {
            check();
            if (outcome !== 'definite-no-start') throw refused('it notes only that its own effect never started');
            return mine(token) || latched.noteEffectOutcome(token, outcome, undefined, key);
          },
        });
        // The lease's own effect entrance (the workflow port's) over a copy of the record, read once: the copy carries a private
        // ingress, which the gate alone reads and calls only for that copy's effect — its mark (refused once this facet is
        // revoked) and its own dispatch's reply (an admitted reply is still noted). A replay of a record through the port has none.
        // The mark carries this window's claim (its attempt token and epoch, fixed when the window opened): `check()` only proves the
        // facet is still live, and a rival may claim the attempt after this invocation's last look, so the store proves the claim
        // inside the mark's own write, under its lease, and refuses a stale one with nothing written.
        const effect = (rec, work) => {
          check();
          const r = isObject(rec) ? { ...rec } : {};
          mine(r.token);
          return effects(keyedWorkflowEffect(r, {
            markEffectDispatching: (t, d) => {
              check();
              try {
                return latched.markEffectDispatching(t, d, key, claim);
              } catch (err) {
                // Kept, by identity, only for the refusal of its own activation's mark: the apply's stop is told from it (lostClaim).
                if (err && err.code === PENDING && t === r.token && r.effect === 'state' && r.desiredState === 'Active') lost.mark = { err, rowId: r.rowId };
                throw err;
              }
            },
            noteEffectOutcome: (t, outcome, expect) => latched.noteEffectOutcome(t, outcome, expect, key),
          }), work);
        };
        return Object.freeze({ store, effect });
      };
      // The maker's stop when this invocation's own activation mark was refused for its claim (above). The family reads that
      // refusal as an activation the service did not apply (workflow-drive.js activateOwnCreate) and says a later run sends it
      // again; but nothing left this run, and whether a rerun may send depends on who holds the attempt now, which only the
      // lifecycle knows. So the apply's pending stop caused by that very refusal (found by identity in its cause chain, never
      // by its text) is told again here, its code and fields kept and the original as its cause: the family's halt, the failed
      // scope and the lease's cleanup see the same stop. A later claim of the attempt (its epoch moved past this window's) is
      // another invocation's live reclaim, whose activation a maker's must not race; otherwise a write that was not this
      // invocation's own broke the claim, and the maker finishes it. Only what this run did is said: never that no other run sent.
      const lostClaim = (err, lost, own) => {
        let link = err;
        for (let i = 0; i < 8 && link && link !== lost.mark?.err; i += 1) link = link.cause;
        if (!lost.mark || link !== lost.mark.err || !err || err.code !== PENDING) return err;
        // Who holds the attempt now is on disk, not in the handle's copy (the refused mark read the file under its lease and
        // wrote nothing). The refresh only brings that copy up to the file: every store write rereads the file under its own
        // lease, never this copy. An unreadable file says nothing of who holds the attempt, so it is told as another run's.
        let a = null;
        try { a = latched.refresh().envelope.attempts.find((x) => x.token === own.token); } catch { a = null; }
        const noun = family === 'rule' ? 'rule' : 'process flow';
        const said = `the activation of the ${noun} ${lost.mark.rowId} was refused before it was sent, so this run sent no activation, and the attempt is kept`;
        const message = a && a.sendWindow && a.sendWindow.epoch === own.epoch
          ? `${said}: a write that was not this run's own changed the attempt after this run claimed it. Activate the ${noun} yourself if it is as declared, then rerun.`
            + ' The rerun proves the Active row by reading, and the activation is not sent again'
          : `${said} for another run, which claimed it after this one did. Wait for that run to finish, then rerun before any manual action`;
        return Object.assign(new Error(message), { ...err, code: err.code, cause: err });
      };
      // The activation reclaim (engine/managed/managed-activation-reclaim.js), handed to runManagedFeature as its second argument — never a
      // field of the feature's, so no family can switch it on or stand in for it — and only for a workflow family on a base
      // selection whose feature reads its Draft (`activationPending`, a read that sends nothing). The store is fingerprinted
      // (digest and revision) BEFORE that read, from the reading the attempt is being recovered from: the claim compares both
      // under the record lease, so a write since — another invocation's claim, another group's write, a change undone — refuses
      // the send. Only an attempt whose own refused, unsent activation the pure check finds is read at all; any other answer
      // than a Draft at the held version leaves the recovery to `prove`, which sends nothing.
      const reclaim = where.base && isWorkflow(family) && typeof activationPending === 'function' ? async ({ token }) => {
        const { fingerprint, reclaimableActivation } = require('../../engine/managed/managed-activation-reclaim.js');
        const { envelope } = latched.snapshot();
        const observation = fingerprint(envelope, family, group);
        const a = envelope.attempts.find((x) => x.token === token && x.family === family && x.key === group);
        const s = a && reclaimableActivation(envelope.groups.find((g) => g.family === family && g.key === group) || null, a, envelope.workflowEffects);
        if (!s) return null;
        // The deciding read and the replan run in the lease's private workspace, never over the maker's durable copy (a process
        // killed mid-staging there left a declaration-derived draft where the maker's copy was); a lease composed without one
        // refuses before anything is read, claimed or sent. Only a Draft at the held version arms the replan's preparation.
        if (!reclaimWorkspace) throw notComposed('a reclaim of a refused activation reads and replans in the lease\'s private workspace, and it has none');
        const phase = once('readBody', family, s.rowId);
        let seen;
        try {
          seen = await activationPending(Object.freeze({ token, rowId: s.rowId, expectedVersion: s.expectedVersion, expected: a.expected, readBody: phase.fn }));
        } finally {
          phase.end();
        }
        if (seen !== 'draft-at-version') return null;
        armed = once('prepareDraft', family, s.rowId);
        return Object.freeze({ observation });
      } : null;
      // A stable view's or chart's runner on a base selection is sealed once per invocation, when its plan writes — before its
      // attempt is prepared: its `sealApply` is called with a binder of its own, binds its actual composite create port to it,
      // once and synchronously, and answers its apply; a runner that binds no port with its own `run` and `protects`, or
      // answers no apply, is not composed. The paired `run` delegates each create once and hands back the port's own answer;
      // only a normal return, while this invocation's apply and window are live, of a create of the claim's own kind and group
      // the port protects, answered `created` at the claim's reserved root, records the observation — in the apply's own cell,
      // never found by kind, key or id afterwards.
      const seal = () => {
        const s = { cell: null, port: null, done: false };
        const bindCreated = Object.freeze((port) => {
          if (s.done || s.port) throw refused('a create port is bound once, while its runner is sealed');
          const [run, protects] = isObject(port) ? [port.run, port.protects] : [];
          if (typeof run !== 'function' || typeof protects !== 'function') throw notComposed('a create port is bound with its own run and protects');
          s.port = port;
          return Object.freeze(async (request, execute) => {
            const cell = s.cell;
            if (!cell || !cell.live()) throw refused('its apply has settled, its window closed or its lease finished');
            const [kind, rkey] = isObject(request) ? [request.kind, request.key] : [];
            const mine = kind === cell.kind && rkey === group && protects.call(port, kind, rkey) === true;
            const out = await run.call(port, request, execute);
            if (mine && cell.live() && isObject(out) && out.outcome === 'created' && normalizeGuid(out.id) === cell.reserved && cell.reserved) cell.created = true;
            return out;
          });
        });
        try { s.sealed = sealApply(bindCreated); } finally { s.done = true; }
        if (typeof s.sealed !== 'function' || !s.port) throw notComposed('a stable runner\'s sealApply binds its create port and answers its apply');
        return s;
      };
      // Its apply, over this invocation's own window. A create of a new root is handed `{acknowledgeFailedCreate}`: called once,
      // with no argument, while the observation stands, it spends it and notes the root acknowledged, fenced by the claim's epoch
      // and, before it writes, by this invocation's unbroken witness of its claim; anything else is refused and writes nothing.
      // Spent, it answers the failure path only: a normal return after it is refused before the saved note or membership.
      // An edit is handed its one argument.
      const stableApply = (own, claim, arg) => {
        const s = sealing || seal();
        if (s.cell) throw refused('a sealed runner applies once');
        const cell = s.cell = { settled: false, used: false, created: false, kind: claim.root.kind, reserved: normalizeGuid(claim.root.id), live: () => !cell.settled && open() && !own.closed };
        const acknowledgeFailedCreate = Object.freeze((...given) => {
          if (!cell.live()) throw refused('its apply has settled, its window closed or its lease finished');
          if (given.length !== 0 || cell.used || !cell.created) throw refused('it acknowledges, once and with no argument, only a create its own apply saw answered created at its reserved root');
          [cell.used, cell.created] = [true, false];
          return latched.noteSaved(own.token, { acknowledgedRoot: true, epoch: own.epoch }, key, true);
        });
        // A fresh view create's refusal witness (engine/gates/view-create-refusal.js): a 429 to it is noted on this window alone.
        const unwitness = own.desk && family === 'view' && isFresh(claim) && cell.reserved ? viewWitnesses.arm({ live: cell.live, desk: own.desk,
          rootId: cell.reserved, holdEpoch: (t, e, handOff) => latched.holdEpoch(t, e, handOff), port: s.port,
          open: (descriptor, child, work) => receiptFrom(fixed, child, descriptor, work) }) : () => {};
        const end = () => {
          [cell.settled, cell.created] = [true, false];
          unwitness();
        };
        return settling(end, () => (isFresh(claim) ? s.sealed(arg, Object.freeze({ acknowledgeFailedCreate })) : s.sealed(arg))).then((out) => {
          if (cell.used) throw refused('an acknowledged failed create cannot answer a normal return');
          return out;
        });
      };
      // A declared dashboard's apply on its fixed dashboard selection, over this invocation's own window. A create of a new root
      // is handed `{prepareDashboardReceipt}`: called once, synchronously, with exactly its root (the claim's reserved one) and
      // its draft's and body's lowercase SHA-256, it notes the draft carrying this invocation's key and answers `runReceipt(work)`,
      // which takes — once, while the apply and its window are live — the receipt the dispatch paired with this window: its
      // dispatch and answer notes carry the key, fixed to the attempt's token, epoch and body, and its hold stays three-argument.
      // Each of its three notes is refused before it writes unless this invocation's witness of its claim is unbroken (any other write since).
      const dashboardApply = (own, claim, arg) => {
        const reserved = normalizeGuid(claim.root.id);
        const cell = { settled: false, prepared: false, ran: false };
        const check = () => { if (cell.settled || !open() || own.closed) throw refused('its apply has settled, its window closed or its lease finished'); };
        const prepareDashboardReceipt = Object.freeze((...given) => {
          check();
          const spec = given.length === 1 && isObject(given[0]) && Reflect.ownKeys(given[0]).length === 3 ? given[0] : null;
          const d = spec ? RECEIPT_KEYS.map((k) => Reflect.getOwnPropertyDescriptor(spec, k)) : [];
          const [rootId, draftSha256, bodySha256] = d.length === 3 && d.every((x) => x && 'value' in x) ? d.map((x) => x.value) : [];
          if (cell.prepared || !own.desk || Object.isFrozen(own.desk.descriptor) || !reserved || typeof rootId !== 'string' || normalizeGuid(rootId) !== reserved || ![draftSha256, bodySha256].every((h) => typeof h === 'string' && HEX64.test(h))) {
            throw refused('a receipt is prepared once, with exactly its own reserved root and its draft\'s and body\'s hashes');
          }
          cell.prepared = true;
          // The descriptor claims its root as its own frozen field: the selected receipt pushes that row only (engine/build/dashboard-facet.js).
          Object.freeze(Object.defineProperty(own.desk.descriptor, 'rootId', { value: reserved, enumerable: true }));
          latched.noteDashboardCreateDraft(own.token, { sendEpoch: own.epoch, rootId: reserved, draftSha256, bodySha256 }, key);
          const mine = (t, o) => { check(); if (t !== own.token || !isObject(o) || o.sendEpoch !== own.epoch || o.bodySha256 !== bodySha256) throw refused('a receipt notes only its own create'); return o; };
          own.desk.spec = Object.freeze({ rootId: reserved, bodySha256, store: Object.freeze({
            noteDashboardCreateDispatch: (t, o) => latched.noteDashboardCreateDispatch(own.token, { sendEpoch: mine(t, o).sendEpoch, bodySha256 }, key),
            noteDashboardCreateAnswer: (t, o) => latched.noteDashboardCreateAnswer(own.token, { sendEpoch: own.epoch, dispatchToken: mine(t, o).dispatchToken, bodySha256 }, key),
            holdEpoch: (t, e, handOff, ...more) => { check(); if (more.length) throw refused('a receipt is held without a grant'); return latched.holdEpoch(t, e, handOff); },
          }) });
          return Object.freeze((work) => {
            try {
              check();
              if (cell.ran) throw refused('a receipt is run once');
              cell.ran = true;
              return publication(fixed).receipt(own.desk.descriptor, work);
            } catch (error) {
              return Promise.reject(error);
            }
          });
        });
        const end = () => { cell.settled = true; if (own.desk) own.desk.spec = null; };
        return settling(end, () => (isFresh(claim) ? apply(arg, Object.freeze({ prepareDashboardReceipt })) : apply(arg)));
      };
      // The spread's place is not what keeps a caller's field out: an own owner or send observer, and a store other than the
      // latched one, were refused above, so no caller field can stand in for the build's fields written after it.
      try {
        return await runManagedFeature({
          ...featureArgs,
          store: keyed,
          dispatchOwner,
          // A workflow family's resume on a base selection: an attempt with no send window (the released plugin's, sent unobserved)
          // is fingerprinted before its root is read, and only an `absent` answer keeps that observation for the claim (above).
          // Present, a failed read or any other answer leaves it unset, and the recovery takes its proof / refusal path as before.
          ...(where.base && isWorkflow(family) && typeof featureArgs.resumeCreate === 'function' ? { resumeCreate: async (o) => {
            unwindowed = null;
            const { envelope } = latched.snapshot();
            const a = isObject(o) ? envelope.attempts.find((x) => x.token === o.token && x.family === family && x.key === group) : null;
            const observation = a && !a.sendWindow ? require('../../engine/managed/managed-activation-reclaim.js').fingerprint(envelope, family, group) : null;
            const seen = await featureArgs.resumeCreate(o);
            if (observation && isObject(seen) && seen.root === 'absent') unwindowed = { token: a.token, observation };
            return seen;
          } } : {}),
          preflight: typeof preflight !== 'function' ? preflight : async (...args) => {
            const answer = await preflight(...args);
            const sel = current();
            // Looked up, never registered: a selection revoked (its scope closed, its source replaced) or the lease retired
            // is refused here, before the attempt is prepared, marked or sent.
            publication(sel);
            // Fixed here, after the preflight, whatever an earlier read answered; a window before this is refused above.
            fixed = sel;
            return answer;
          },
          // runManagedFeature calls `apply` only inside the window it has just opened, and closes that window the moment `apply`
          // settles or throws (its commit comes later), so the window's `closed` is the facet's end. What `apply` is handed is
          // chosen by the attempt the store holds claimed under that window, not by the family name the caller wrote: a caller
          // whose name answers one family here and another to the claim is refused before its apply runs. A workflow family on a
          // base selection is handed its keyed facet, a sealed stable view or chart there its create acknowledgement (above);
          // every other apply is handed its one argument.
          apply: typeof apply !== 'function' && typeof sealApply !== 'function' ? apply : (arg) => {
            const own = opened;
            const claim = own && latched.snapshot().envelope.attempts.find((a) => a.token === own.token);
            if (!claim || claim.family !== family || claim.key !== group) throw refused('its window is not over a claim of its own family and group');
            if (stable && typeof sealApply === 'function') return stableApply(own, claim, arg);
            if (typeof apply !== 'function') throw notComposed('a feature\'s apply is a function');
            if (where.base && isWorkflow(family)) {
              const lost = {};
              return Promise.resolve(apply(arg, keyedApply(own, () => open() && !own.closed, lost))).catch((err) => { throw lostClaim(err, lost, own); });
            }
            if (own.desk) return dashboardApply(own, claim, arg);
            return apply(arg);
          },
          ...(stable && typeof plan === 'function' ? { plan: async (...a) => {
            const planned = await plan(...a);
            if (planned && planned.noop !== true) {
              if (typeof sealApply !== 'function') throw notComposed(`a ${family} runner that writes is composed with its create port's observer`);
              sealing = sealing || seal();
            }
            return planned;
          } } : {}),
          // Over this invocation's own closed, uncommitted window the owner grants its membership's requests in `saved`; else (nothing applied, a recovery) as before.
          ensureMembership: typeof ensureMembership !== 'function' ? ensureMembership : (arg) => {
            if (!opened || !opened.closed || opened.commit !== 'none' || typeof opened.owner.membership !== 'function') return ensureMembership(arg);
            const ids = [arg && arg.root && arg.root.id, ...(arg && Array.isArray(arg.records) ? arg.records.map((x) => x && x.id) : [])];
            return opened.owner.membership(opened.real, { ids: ids.filter((id) => typeof id === 'string' && id) }, (m) => ensureMembership(arg, m));
          },
          // A reclaim's replan (runManagedFeature sendAgain, `reclaiming`) is handed the preparation its positive answer armed, once:
          // the next plan call takes the arm whatever it is, and only a reclaiming one is handed it; it is revoked when that plan settles.
          ...(reclaim && typeof plan === 'function' ? { plan: async (input, ...rest) => {
            const prep = armed;
            armed = null;
            if (!prep || !isObject(input) || input.reclaiming !== true) {
              if (prep) prep.end();
              return plan(input, ...rest);
            }
            return settling(prep.end, () => plan({ ...input, prepareDraft: prep.fn }, ...rest));
          } } : {}),
        }, reclaim);
      } finally {
        if (armed) armed.end();
        armed = null;
      }
    }
    return Object.freeze(runFeature);
  }

  // The base workspaces' selections: private keys of this lifecycle, one per base, for managed lifecycles that have no
  // workspace scope of their own (creates, forms, rules, process flows).
  const managedOf = {};
  for (const base of BASES) {
    const sel = Object.freeze(Object.create(null));
    workspaces({ purpose: 'base', operation, base }).register(sel, bases[base]);
    managedOf[base] = bindTo(() => sel, BASE_SELECTION);
  }
  const managed = Object.freeze((base) => {
    if (!Object.hasOwn(managedOf, base)) throw notComposed(`the lease has no '${String(base)}' base`);
    return managedOf[base];
  });

  // A workspace scope's coordinator, for its trusted factory: `register` and `close` as the publication's, and the runner of
  // whichever workspace the scope registered last (its source, or its isolate once activated). The factory hands a family only
  // the runner, never `register`.
  const scoped = Object.freeze((scope) => {
    const coordinator = workspaces(scope);
    const where = Object.freeze({ base: false, purpose: scope.purpose });
    let last = null;
    const register = (sel, workspace) => { coordinator.register(sel, workspace); last = sel; };
    const runFeature = bindTo(() => {
      if (last === null) throw refused('its workspace scope has registered no workspace');
      return last;
    }, where);
    return Object.freeze({ register: Object.freeze(register), close: coordinator.close, runFeature });
  });

  const retireAll = Object.freeze(() => { retired = true; retire(); });
  // The producer selector is the publication itself, answered so the root need never hold the publication's owner taker.
  return Object.freeze({ producer: publication, workspaces: scoped, managed, ordinary, retire: retireAll, viewWitness: viewWitnesses.find });
}

module.exports = { createManagedLifecycle };
