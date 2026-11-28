'use strict';
// The edit terminal's exact route: a protected exact edit on the engine route. When the build hands its own write scope and edit terminal
// (configuration-artifacts.js editsOf), the configuration writer does not call the protected port's update itself: an update
// opened outside the terminal's operation is refused there (create-port-set-unsupported). It enters the lease's edit terminal
// (engine/gates/edit-writer.js `edits.run`) instead, whose exact route mints the operation, has the protected driver run the
// port's own update and prove the row, and only then hands the work its writer, that operation set's grant and the plan's
// `{childIds}`. This adapter gives the writer that call in the shape of the port's `update(target, fn)`, so its one edit
// callback serves both routes: `fn(plan, push)`, where `push()` is the writer's one push under the grant.
//
// The terminal takes the id as the lowercase normalized GUID and never normalizes it itself (a braced or upper-case id is
// refused unsent there), so it is normalized here; anything that is not a GUID is handed on as it is, for the terminal to refuse.

const { normalizeGuid } = require('../../engine/contract/canonical.js');

/**
 * @param {{run: (target: object, work: Function) => Promise<{result: *}>}} edits - the lease's edit terminal
 * @param {object} through - the writer's own helpers (configuration-artifacts.js), so a refusal is typed as every route types it
 * @param {(writer: object, grant: *) => Promise<*>} through.pushThrough - the writer's one push, a refusal unsent typed as the gate's
 * @param {(error: *) => *} through.unsentAsGate - a terminal's refusal before any push, re-typed GATE_SCOPE_REFUSED
 * @param {(message: string) => never} through.refuseUnsent - throws a refusal that sent nothing
 * @returns {Readonly<{update: (target: {kind: string, key: string, id: string}, fn: Function) => Promise<{result: *}>}>}
 */
function exactEditOf(edits, { pushThrough, unsentAsGate, refuseUnsent }) {
  return Object.freeze({
    update({ kind, key, id }, fn) {
      // Only the terminal's exact route hands a plan; an ordinary or covered one (two or fewer arguments) would push this row
      // without the port's own update, so the work refuses it before anything is pushed. Never chosen on the writer or the grant.
      const work = (writer, grant, plan) => (plan !== null && typeof plan === 'object'
        ? fn(plan, () => pushThrough(writer, grant))
        : refuseUnsent('an exact edit was refused unsent: its edit terminal did not run it as one'));
      return edits.run({ kind, key, id: normalizeGuid(id) || id }, work).catch((error) => { throw unsentAsGate(error); });
    },
  });
}

module.exports = { exactEditOf };
