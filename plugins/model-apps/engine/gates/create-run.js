'use strict';
// The create run handle of the explicit write gates: not an HTTP facet, but the lifetime a stable create's pins belong to
// — threaded into the hook the view and chart reconcilers call between `createArtifact` and the push. It stands beside
// the ambient route (host/creates-stable-build.js `port.runScoped`, `materialised`, `releasePins`, the pin scope each
// create is handed), which every caller still uses; engine/gates/gate-run.js is the only module that makes one (`createRun()`).
//
// The rule (the ambient one): each create runs in its own pin scope; the pin its draft gets (the publication barrier's
// pinCreate, holding the body the push must carry) belongs to that scope alone and is released when the scope ends,
// after its push and every retry the push awaited — whatever a create running alongside does; a scope opened beneath
// another one owns FRESH pins (the inner create's end releases only its own). A managed draft of a protected family is
// pinned only inside an active scope; without a store, or for a family that is not protected, nothing is pinned and the
// draft passes, as today. The pins themselves are checked on every client, by the barrier's socket wrapper — above the
// run's fences, and independent of any scope, so a write of a sibling, of the root or of another client meets them too.
//
// Where it is stronger than the ambient route (the ambient code is not changed):
//   - a pin is never installed in a scope that has already ended. The hook awaits the evidence (the local draft, the
//     body the push will serialise — a metadata read), and the ambient hook sets the pin after that await whatever
//     happened meanwhile: a create whose scope ended during the read leaves a pin nobody releases, which holds the row
//     for the rest of the run. Here the draft is refused instead (`its create ended before its draft was pinned`);
//   - nothing is sent through a view of a scope that ended (the run's lineage rule), so a push or a retry left running
//     after its create's end does not leave unpinned;
//   - the create's authority is asked before the evidence is read, again after it and after the body is normalised, and
//     once more after the barrier made the pin: a create that ended, was cancelled or rolled over to a new attempt
//     meanwhile pins nothing (a pin made meanwhile is released at once), and its reader is no longer `active` either;
//   - a draft materialised twice in one create keeps its one pin, as the ambient hook's stable create does; a second
//     materialisation with another body is refused.
//
// The rule both create facets keep (see also engine/gates/managed-create-set.js): every callback or await that hands
// control to code outside the gate — here the evidence (`prepare`), the body's normalisation, the family's fields and the
// barrier's pinCreate; at the handoff the pins' matchers — is followed by a full re-validation (the create's scope open
// and current, not cancelled, not rolled over) before the next effect: a pin, or a request handed to the socket. The
// points are read from the source, not listed by hand (engine/tests/helpers/hand-off-points.js: every `await` and every
// call of a function not defined in engine/gates/), and the hand-off table test fails for one with no row.

const { canonicalJson, normalizeGuid } = require('../contract/canonical.js');
const { runCleanup } = require('./cleanup.js');

const DRAFT_CHANGED = 'create-local-draft-changed';

const coded = (code, message) => Object.assign(new Error(message), { code });
// Why a draft gets no pin (see createMaterialisedHook): not pushed in a create scope at all, or in one that has ended.
const NOT_UNDER = 'the create request cannot be tied to the draft this build made (it is not pushed under the build\'s create port)';
const ENDED = 'the create request cannot be tied to the draft this build made (its create ended before its draft was pinned)';
const draftKey = (kind, id) => `${kind}\u0000${normalizeGuid(id) || String(id)}`;

/** The pins of one create (one handle's scope), and the body each draft was pinned to (canonical JSON). */
function createPinScope() {
  return { pins: new Map(), wants: new Map(), released: false };
}

/**
 * End `scope`: release every pin it set, recording in `refusals` (a Map of draft key -> error, the run's) each pin that
 * refused a request and has no refusal recorded yet — as host/creates-stable-build.js releasePins does. Each release and
 * each read of a pin's `refused` is its own clean-up step (engine/gates/cleanup.js): a barrier's release that throws, or
 * a `refused` that cannot be read, is reported once the scope is cleared, never in place of the pins after it.
 */
function releasePinScope(scope, refusals) {
  scope.released = true;
  const pins = [...scope.pins];
  try {
    runCleanup('a create\'s pins were not all released', pins.flatMap(([k, pin], i) => [
      { name: `pin ${i + 1} release`, run: () => pin.release() },
      {
        name: `pin ${i + 1} refusal`,
        run: () => {
          if (!pin.refused || refusals.has(k)) return;
          const [kind, id] = k.split('\u0000');
          refusals.set(k, coded(DRAFT_CHANGED, `${kind} ${id}: the create request the push dispatched was not the draft this build made (the local draft changed while the build pushed it), so it was not sent; the local copy was kept as it is`));
        },
      },
    ]));
  } finally {
    scope.pins.clear();
    scope.wants.clear();
  }
}

/**
 * What a create scope's function reads: whether it is still active (not released, and `live()`: its scope open in the
 * run's current attempt), and how its draft is pinned in it.
 */
function pinReader(scope, live) {
  return Object.freeze({
    get active() { return !scope.released && live(); },
    get pinned() { return scope.pins.size; },
  });
}

/**
 * The hook between draft and push, for one run: `materialised(view, { kind, id, artifact })`, where `view` is the view the
 * create's push runs in (its `createRun` is the scope's reader; absent outside a create scope), answers the canonical JSON it
 * pinned (a view's refusal witness hashes it, view-create-refusal.js), or undefined.
 *   store       the managed binding store, or null (nothing is pinned without one);
 *   families    kind -> { collection, idField } of the protected families (view, chart);
 *   prepare     async ({ kind, id, artifact, family, view }, refuse) -> the body the push must carry: the host's evidence
 *               half (the local draft is the one just made, the barrier gates a transport, the body the SDK serialises —
 *               its reads through `view`); it calls `refuse(why)` to refuse the draft;
 *   pinCreate   the barrier's pinCreate (its pin holds the body the push must carry, compared as canonical JSON, as the
 *               ambient hook compares it);
 *   refusals    the run's Map of draft key -> error; authority: view -> { scope } (its create's pins) or { why }.
 */
function createMaterialisedHook({ store, families, prepare, pinCreate, refusals, authority }) {
  return async function materialised(view, { kind, id, artifact } = {}) {
    if (!store || !Object.prototype.hasOwnProperty.call(families, kind)) return;
    const family = families[kind];
    const k = draftKey(kind, id);
    const refuse = (why, cleanup = null) => {
      const err = coded(DRAFT_CHANGED, `${kind} ${id}: ${why}, so it was not sent; the local copy was kept as it is`);
      if (cleanup) err.cleanup = cleanup;
      refusals.set(k, err);
      throw err;
    };
    // Asked first, so a draft that cannot be pinned is refused before any evidence is read for it.
    const before = authority(view);
    if (before.why) refuse(before.why);
    const expected = await prepare({ kind, id, artifact, family, view }, (why) => refuse(why));
    // Everything the pin is made from is read now, before the create's authority is asked again: the body's
    // normalisation (canonicalJson runs its toJSON and getters) and the family's fields are code outside the gate, and
    // one that ended the create, cancelled the run or rolled it over must be seen by the check below, not after it.
    const want = canonicalJson(expected);
    const collection = family.collection;
    const idField = family.idField;
    // Asked again after the await and the reads above, with nothing awaited from here to the pin: a create that ended,
    // was cancelled or rolled over meanwhile gets no pin nobody would release.
    const after = authority(view);
    if (after.why) refuse(after.why);
    const { scope } = after;
    // One pin per draft of a create: the same body again pins nothing more, so no pin is ever replaced and left set.
    const had = scope.wants.get(k);
    if (had === want) return want;
    if (had !== undefined) refuse('the create request cannot be tied to the draft this build made (it was materialised again in its create with another body than the one already pinned)');
    const pin = pinCreate({ collection, idField, id, matches: (body) => canonicalJson(body) === want });
    if (!pin || typeof pin.release !== 'function') refuse('the create request cannot be tied to the draft this build made (its barrier answered no pin to release)');
    // pinCreate is the barrier's code: the create is asked once more before the pin is kept. A pin made for a create that
    // ended meanwhile, or for a draft pinned again while it ran, is released here, at once — never left for nobody.
    const again = authority(view);
    if (again.why || again.scope !== scope || scope.wants.has(k)) {
      // Released as a clean-up step: a release that throws is carried on the refusal (`cleanup`), never in its place —
      // the draft's refusal is still recorded.
      let cleanup = null;
      try {
        runCleanup('a pin made for a create that ended was not released', [{ name: 'pin release', run: () => pin.release() }]);
      } catch (e) {
        cleanup = e;
      }
      refuse(again.why || 'the create request cannot be tied to the draft this build made (it was pinned again while its pin was made)', cleanup);
    }
    scope.wants.set(k, want);
    scope.pins.set(k, pin);
    return want;
  };
}

module.exports = { DRAFT_CHANGED, NOT_UNDER, ENDED, createPinScope, releasePinScope, pinReader, createMaterialisedHook };
