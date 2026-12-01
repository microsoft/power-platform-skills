'use strict';
// One create's pin scope, for creates-stable-build.js: the pins its `materialised` sets while that create runs, and their end.
// Kept apart so the stable create adapter stays within its size budget; the scope's carrier (the ambient store, or the
// create's own handle on the explicit route) stays in creates-stable-build.js, which reads it.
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

module.exports = { openPins, releasePins };
