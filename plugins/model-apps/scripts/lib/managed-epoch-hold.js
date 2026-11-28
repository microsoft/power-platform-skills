'use strict';
// The managed binding store's hold of one attempt's send epoch through a synchronous hand-off (managed-bindings.js
// `holdEpoch`). A write gate checks, just before a request leaves, that the attempt it was marked for is still sending in
// the epoch it was marked under. A check made by rereading the file is a pre-check: another run can claim the attempt
// between that read and the socket. Holding the record lease (record-lease.js) from the check through the port call closes
// that gap — another build of this workspace cannot claim the attempt while the request is being handed to the port —
// and releasing it as soon as the port call returns keeps the lease from being held while the reply is awaited.
// In a module of its own so the store's file stays within its size budget; it reads the file the way the store does.

const path = require('node:path');
const { withRecordLease } = require('./record-lease.js');

// The store files this process holds the lease of right now (their full paths). One request can be marked for two attempts
// of one store (a create set's row inside another attempt's send window), and the lease is not re-entrant: a nested hold of
// a file already held here rereads it under the outer hold rather than waiting on a lease it holds itself. Non-empty only
// during a synchronous hand-off.
const HELD = new Set();

// The owner continuity witness of the invocation that claimed an attempt. Held per store handle (by its `ctx`, fresh for
// each openManagedBindings), but owned by a KEY: a fresh private object the claiming invocation mints and passes with its own
// writes (scripts/host/build-managed-lifecycle.js), never stored. Why not the handle alone: two invocations of one group share
// the build's latched handle, so a second one's write for the same attempt would read as the first's own. For each attempt
// claimed with a key and a real epoch: { key, at: the revision its own last write left }. A write keeps it only when it is
// made with that key, for the attempt (spends for it), and directly follows it under the lease; every other write —
// unkeyed, another key's, another process's, another attempt's — loses it for good: neither a refresh nor a later write
// with the key arms it again (only a new claim does). Kept in memory, never in the file, because it witnesses what this
// invocation wrote, which no file another process can write could vouch for.
const WITNESS = new WeakMap();
function arm(ctx, token, epoch, revision, key) {
  if (key === undefined || !(Number.isSafeInteger(epoch) && epoch >= 1)) return;
  if (!WITNESS.has(ctx)) WITNESS.set(ctx, new Map());
  WITNESS.get(ctx).set(token, { key, at: revision });
}
// No epoch is kept: only a claim moves it, and a claim arms afresh, so an unbroken run of the key's writes is under its epoch.
function carry(ctx, before, spenders, revision, key) {
  const seen = WITNESS.get(ctx);
  for (const [token, w] of seen || []) {
    if (w.key === key && w.at === before && spenders.includes(token)) w.at = revision;
    else seen.delete(token);
  }
}
// Whether `key` (the claiming invocation's) still holds the witness of `token` at `revision`, the file's revision read under
// the lease. A keyed family write asks this BEFORE it writes (managed-bindings.js mutate `fenced`): `carry` after a write only
// decides what the next write may claim, and a write that already left cannot be taken back.
const witnessedAt = (ctx, token, key, revision) => { const w = (WITNESS.get(ctx) || new Map()).get(token); return !!w && w.key === key && w.at === revision; };

// The claim a keyed workflow effect mark carries (managed-bindings.js markEffectDispatching): `{ token, epoch }` of the window
// the claiming invocation sends in, handed by the lifecycle's sealed ingress (scripts/host/build-managed-lifecycle.js), never
// read from the family, the effect or the file. Why the mark needs it: the invocation's own checks (its state-pending note,
// the facet's lifetime) are reads made before the mark, and a rival can claim the attempt between such a read and the mark;
// a mark written then would hold a stale dispatch token another invocation can neither send nor settle. So the mark's own
// change, under the record lease it writes in, rereads the file and proves the claim there (`fenced` for the witness, `owns`
// for the attempt): a stale claim writes nothing. A keyed mark with a missing or malformed claim, or a claim without a key,
// is refused (`refuse(why)`, a typed store error) — never taken for the unkeyed mark of the older apply route, which holds
// no claim at all. Each field is read once, so a claim object that answers differently on a second read changes nothing.
function markClaim(key, claim, refuse) {
  const token = claim !== null && typeof claim === 'object' ? claim.token : undefined;
  const epoch = token === undefined ? undefined : claim.epoch;
  if (key === undefined || !named(token) || !(Number.isSafeInteger(epoch) && epoch >= 1)) throw refuse('a keyed workflow effect mark carries its claim: the key, the attempt token and the exact send epoch of its window');
  // `a` is the attempt checkEffectOwner proved the effect `e` belongs to (its generation, its root row), read under the lease.
  // The phases are holdAttemptEpoch's: any effect while its attempt is sending, the attempt's own activation (`state`) once
  // its create is noted state-pending; the final hand-off fence checks them again, with the witness, before the request leaves.
  const owns = (a, e) => a.token === token && e.attemptToken === token && e.dispatchToken === null
    && !!a.sendWindow && a.sendWindow.epoch === epoch && (a.phase === 'sending' || (a.phase === GRANTED.activation && e.effect === 'state'));
  return Object.freeze({ token, epoch, owns });
}

// The one claim that opens a send window over an attempt that has none (managed-bindings.js markSending 'resume' with an
// observation): a rule or process-flow create of a new root the RELEASED plugin marked sending unobserved, which the engine read
// absent by its reserved id and planned again identically. Why a claim is needed at all: with no window the attempt has no epoch,
// so a keyed mark of its effects has no claim to carry and is refused, and the create could never be finished on the engine route.
// The observation is the file's fingerprint (managed-activation-reclaim.js) taken BEFORE that absence read; anything written since —
// a rival's claim, the release's own late mark, a change undone — moved it, and the claim is refused (`conflict`) with nothing
// written, never observed again in this invocation. Then the shape, on the record reread under the lease (`resumable`: the store's
// resumableCreate): otherwise `pending`. The window opens possibly sent — `possible: 1`, the release's own uncounted send — never at
// zero: a zero would let a not-started answer to the NEW send, or no send at all, read as proof that nothing was ever carried out
// (attemptProvenUnsent), and unlock a continue or a retirement over a create that may still land. Only a keyed claim opens it: the
// engine's own, whose witness then guards its sends; an older route's or any caller's unkeyed mark is refused with nothing written.
function admitUnwindowed(a, resumable, { keyed, observed, observedNow, resumeObservation, fail }) {
  if (!observedNow || observedNow.digest !== resumeObservation.digest || observedNow.revision !== resumeObservation.revision) {
    throw fail('conflict', 'changed since its root was read absent; it is not sent again in this run');
  }
  if (!keyed) throw fail('pending', 'attempt is opened only by the keyed claim of the run that read its root absent; it is not sent');
  if (!(observed === true && resumable && !a.sendWindow && (a.family === 'rule' || a.family === 'bpf'))) throw fail('pending', 'attempt is no longer a create with no send window that no answer acknowledged; it is not sent again');
  return { possible: 1, notStarted: 0, epoch: 1 };
}

// The two late sends a live lifecycle grants an attempt that has left `sending`, by the phase each is granted in: the
// workflow activation (the attempt's own `state` effect, after noteSaved 'state-pending') and the solution membership
// (the AddSolutionComponent requests of its membership step, after noteSaved 'saved').
const GRANTED = { activation: 'state-pending', membership: 'saved' };
const named = (v) => typeof v === 'string' && v !== '';
const grantShaped = (g) => !!g && Object.hasOwn(GRANTED, g.kind) && typeof g.live === 'function'
  && (g.kind === 'activation' ? named(g.rowId) : named(g.componentId) && named(g.solution));

/**
 * Run `handOff()` while holding the store's record lease, once the file reread under that lease shows the attempt `token`
 * still sending in exactly `epoch`: the epoch its send window has now, `null` when it has none (an attempt marked sending
 * with no window; a window opened over it since is another run's, and is refused). `handOff` is called once, synchronously,
 * and must not use the store (the lease is held); what it answers (the port's pending reply) is answered once the lease is
 * released. A refusal sends nothing: `managed-settlement-pending` (another epoch, the attempt gone or no longer sending),
 * `managed-binding-store-busy` (the lease not taken), or the store's read error.
 * `store`: { root (the workspace folder, or null when the store was never written), ctx, read (readStoreFile), error
 * (storeError), CODES }; `leaseDeps`: the record-lease.js deps.
 * `grant` (only on the engine route, from engine/gates/epoch-grants.js): `{ kind, rowId | componentId + solution, live }`
 * lets the attempt send in the kind's phase (GRANTED) instead of `sending`, and only when, also under the lease: its epoch
 * is a real one, its group is valid, the witness of `key` (the claiming invocation's) is the file's revision under that epoch, the activation is for the
 * attempt's own root row or the membership for the store's own solution, and `live()` answers exactly true.
 */
function holdAttemptEpoch(store, token, epoch, handOff, leaseDeps, grant, key) {
  const { root, ctx, read, error, CODES } = store;
  if (typeof token !== 'string' || !token || !(epoch === null || (Number.isSafeInteger(epoch) && epoch >= 1)) || typeof handOff !== 'function') {
    throw new TypeError('holdEpoch: the attempt token, the exact send epoch it was marked under (null for none) and the hand-off are required');
  }
  if (grant !== undefined && !grantShaped(grant)) throw new TypeError('holdEpoch: a grant is { kind, rowId | componentId and solution, live }');
  const refused = (why) => error(CODES.pending, `the managed attempt ${why}; the request was not sent`);
  if (!root) throw refused('is not in the store');
  const full = path.join(root, ctx.file);
  const lower = (v) => String(v).toLowerCase();
  // The grant's own `key` (the claiming invocation's) must be the one that armed the witness, at the file's revision now.
  const witnessed = (revision) => witnessedAt(ctx, token, key, revision);
  // Every term of a grant is read here, under the lease, from the file reread just before the hand-off.
  const grantedNow = (disk, a) => a.phase === GRANTED[grant.kind] && epoch !== null && !disk.invalidGroups.has(`${a.family}\u0000${a.key}`)
    && witnessed(disk.envelope.revision)
    && (grant.kind === 'activation' ? lower(grant.rowId) === lower(a.root.id) : lower(grant.solution) === lower(disk.envelope.solutionUniqueName))
    && grant.live() === true;
  const held = () => {
    const disk = read({ ...ctx, root, full });
    const a = disk ? disk.envelope.attempts.find((x) => x.token === token) : null;
    if (!a) throw refused('is not in the store');
    if (grant === undefined ? a.phase !== 'sending' : !grantedNow(disk, a)) throw refused(`is no longer sending (${String(a.phase)})`);
    if ((a.sendWindow ? a.sendWindow.epoch : null) !== epoch) throw refused('was claimed by another run since it was marked');
    return handOff();
  };
  if (HELD.has(full)) return held();
  const lease = withRecordLease(root, ctx.file, () => {
    HELD.add(full);
    try {
      return held();
    } finally {
      HELD.delete(full);
    }
  }, leaseDeps);
  if (!lease.ok) throw error(CODES.busy, `the managed binding store is busy: ${lease.reason}; the request was not sent`);
  return lease.value;
}

module.exports = { holdAttemptEpoch, arm, carry, witnessedAt, markClaim, admitUnwindowed };
