'use strict';
// What a gate run's refusal of a call proves about the push it interrupted. A call is refused before the socket — by a view
// of the run (context/scope-lineage.js bindView) once its scope closed or its attempt is over, or by the run itself at the
// fence or the final leave when that happens after the call was admitted — as a plain Error coded `gate-scope-refused`. A
// push (one SDK member: an environment variable's definition and then its value, a rule's save and then its publish) makes
// several calls through ONE view, so the refusal of a later call says nothing about an earlier one — which may have left and
// committed. Only the run sees what physically leaves, so the run counts it: at the last hand-off to the port, after every
// check and just before the port is entered, each admitted request whose method is not a read is counted for the scope it
// was admitted in and for every scope above it. A retry and a 401 re-send pass through that hand-off again and count again,
// whatever the server answers; a request refused before it is never counted, and a wrapper that turns a view's `get` into a
// POST is counted by the method that left, not the one it was called by. A refusal is marked with the count of its scope (a
// view's: the scope it was made in; the run's: the scope the request was admitted in). A count of zero proves that no
// mutation of the push left: all of a push's calls go through the view it was made on, so its scope holds every send it made.
// A refusal whose scope the run cannot name is marked with an unknown count (null), never zero.
//
// The mark is a record under a registered symbol, not a word of the message: the compatibility layer requires nothing of the
// engine (it re-types a marked refusal as the SDK's GATE_SCOPE_REFUSED and carries the record on; transport/dataverse-shim.js),
// and the configuration classifier (scripts/host/configuration-artifacts.js) reads the same key to class a write as one that
// sent nothing only when the count is zero. It is defined, non-enumerable, on the refusal where it is made, before the
// refusal is told to anyone; a refusal already marked keeps its first mark through every later exit.
//
// Only the run of a build's write root counts and marks (write-root.js createBuildWriteRoot makes it `typedRefusals`): a build
// classes what its pushes left by the mark. Every other run — a read or download session, a teardown's apply, an ordinary
// write root — makes counts that count and mark nothing, so its refusals reach their callers as the plain `gate-scope-refused`
// they always were and no compatibility exit re-types them.
const { lineageAncestry } = require('../context/scope-lineage.js');
const { READS } = require('./request-snapshot.js');

const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');

/**
 * The counts of one gate run. `handedOff(lineage, method)` counts one physical hand-off of a request admitted in `lineage`;
 * `mark(error, lineage)` puts on a refusal the number of mutations handed off in that scope and every scope beneath it, and
 * answers the refusal. Without `typed`, both do nothing (and `mark` answers the refusal as it was).
 */
function createRefusalCounts({ typed = false } = {}) {
  if (!typed) return Object.freeze({ handedOff() {}, mark: (error) => error });
  // lineage -> the mutations handed off in that scope and every scope beneath it, kept cumulative along the ancestor chain
  // at the hand-off so a refusal reads one entry instead of scanning every scope. Weak: a scope nobody holds is never marked.
  const handed = new WeakMap();
  return Object.freeze({
    handedOff(lineage, method) {
      if (READS.has(method)) return;
      for (const at of lineageAncestry(lineage) || []) handed.set(at, (handed.get(at) || 0) + 1);
    },
    mark(error, lineage) {
      const sentBefore = lineageAncestry(lineage) === null ? null : handed.get(lineage) || 0;
      if (error !== null && typeof error === 'object' && Object.isExtensible(error) && !Object.prototype.hasOwnProperty.call(error, GATE_REFUSAL)) {
        Object.defineProperty(error, GATE_REFUSAL, { value: Object.freeze({ sentBefore }) });
      }
      return error;
    },
  });
}

module.exports = { createRefusalCounts, GATE_REFUSAL };
