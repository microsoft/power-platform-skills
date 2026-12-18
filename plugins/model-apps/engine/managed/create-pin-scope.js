'use strict';
// One create's pin scope, for creates-stable-build.js: the pins its `materialised` sets while that create runs, and their end.
// Kept apart so the stable create adapter stays within its size budget; the scope's carrier (the create's own handle,
// handed by `runScoped` or the explicit route) stays in creates-stable-build.js, which reads it.
//
// A scope ends with its create's run, by value or by throw (port.run / port.runScoped's `finally`), on either carrier: once
// ended it holds no pin, and a `materialised` that still reaches it is refused (a pin set then would never be released and
// would answer 409 to every later create of the row for the rest of the build).

const coded = (code, message) => Object.assign(new Error(message), { code });

// `wants`: the canonical body each pin in `pins` was made for, by the same key.
const openPins = () => ({ pins: new Map(), wants: new Map(), ended: false });

// Ends the pins `materialised` set in one create's scope, recording a refused one in `draftRefusals`: called by that create's
// run once it has run, whatever its outcome. Only `own`'s pins: another create's pins, and its refusals, stay as they are.
function releasePins(own, draftRefusals) {
  own.ended = true;
  for (const [k, pin] of own.pins) {
    pin.release();
    if (pin.refused && !draftRefusals.has(k)) {
      draftRefusals.set(k, coded('create-local-draft-changed', `${k.split('\0')[0]} ${k.split('\0')[1]}: the create request the push dispatched was not the draft this build made (the local draft changed while the build pushed it), so it was not sent; the local copy was kept as it is`));
    }
  }
  own.pins.clear();
  own.wants.clear();
}

// The pushes a scoped create (port.runScoped) handed out and admitted, while each is in flight, on the create's own scope: one
// entry { kind, id } per admission, never keyed by its promise — several admitted pushes may share one completion (work a batch
// coordinator joins), and each of their rows must be fenced. Answers the push as it is. The settle handler goes on the push's
// own promise, never a copy (Promise.resolve of a promise from another realm, or of a thenable, makes one that settles turns
// later), and before the caller can wait for it: a fence the create's end set is released by the time that caller resumes.
function trackPush(own, kind, id, sent) {
  if (!sent || typeof sent.then !== 'function') return sent;
  if (!own.flying) own.flying = new Set();
  const admitted = { kind, id };
  own.flying.add(admitted);
  const done = () => {
    own.flying.delete(admitted);
    if (own.fences && !own.flying.size) {
      for (const f of own.fences) f.release();
      own.fences = null;
    }
  };
  sent.then(done, done);
  return sent;
}

// As a scoped create ends and before its pins are released (port.runScoped's `finally`, creates-stable-build.js runCreate), fences the
// pushes it admitted that are still in flight. Such a push would otherwise reach the transport after its create, with the pin
// it was admitted under gone. So each such push's row gets a pin whose body check matches nothing — its create, and every
// other write of the row, is answered 409 unsent at the barrier (publication-barrier.js pinCreate) — released once every push
// the create admitted has settled. Not drained instead: a caller may wait for the create before it lets the push go on. A
// row that cannot be pinned (no barrier, a family or id the barrier does not take) had no pin to outlive either. The
// ambient route (port.run) is not fenced: it keeps its behaviour.
// `family`: kind -> { collection, idField } (creates-stable-build.js FAMILY). Synchronous, in the create's own `finally`: the scoped route
// makes no promise more than the ambient one did (the build's turn locks count them).
function fenceLate(own, barrier, family) {
  const late = own.flying ? [...own.flying] : [];
  if (late.length && barrier && typeof barrier.pinCreate === 'function') {
    const fences = [];
    for (const { kind, id } of late) {
      if (!family[kind]) continue;
      try {
        fences.push(barrier.pinCreate({ collection: family[kind].collection, idField: family[kind].idField, id, matches: () => false }));
      } catch {
        // pinCreate refuses an id it cannot read as a row id: such a push names no row a pin could have held.
      }
    }
    own.fences = fences;
  }
}

module.exports = { openPins, releasePins, trackPush, fenceLate };
