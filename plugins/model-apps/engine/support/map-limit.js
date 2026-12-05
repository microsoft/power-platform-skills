'use strict';
// The bounded-concurrency map every fan-out of build, verify and download goes through.
// Kept out of entity-provision.js so a reader that only fans out does not load the build's provisioning code.

const { neverResend } = require('./push-facts.js');

// Whether a later in-flight failure replaces the one chosen so far: a final one over one that is not; otherwise, with
// `firstInOrder`, the lower index.
function outranks(err, idx, chosen, chosenIndex, firstInOrder) {
  const final = neverResend(err);
  const chosenFinal = neverResend(chosen);
  if (final !== chosenFinal) return final;
  return firstInOrder && idx < chosenIndex;
}

// Bounded-concurrency map — parallelize independent ops without flooding Dataverse (which
// raises SQL-deadlock risk). Preserves input order in the result.
//
// On the first failure, no further item is STARTED, and the failure is reported only after every
// item already in flight has settled. Rejecting at once (a plain Promise.all over the workers) left
// the other workers running — still writing — after the phase had already failed. The build's
// transient retry then re-ran the phase while one of those writes was still pending; its discovery
// found no row yet and created the same view a second time under a new id, which the next fetch
// then refused as an ambiguous match. Only the first error is rethrown; a later in-flight failure is
// the same phase failing again and adds nothing the first did not already report.
//
// `firstInOrder` picks WHICH failure is reported when several in-flight items fail: the one of the
// lowest-indexed item rather than the first to settle. Items start in index order, so every item below
// a failed one has already started, and once they have drained the reported error is the one a
// sequential loop over the same items would have met first — independent of response timing. Read-only
// fan-outs whose report must not depend on which request answered first (verify, download) opt in; the
// build's write fan-outs keep the first failure in time, which is the one that stopped the phase.
//
// A FINAL failure outranks both rules: a write whose outcome may stand unknown to the workspace (push-facts.js neverResend — an
// answer lost, a save the workspace did not record) must never be sent again, so when an in-flight sibling of it fails too — a
// first-in-time timeout, say, which runs the attempt again — the final one is reported, and the attempt ends never-retry naming
// that write. Only an SDK that answers typed outcomes marks a failure final, and the check runs only when a SECOND failure meets a
// first, so a fan-out of the vendored bundle reports exactly the failure it always did.
async function mapLimit(items, limit, fn, { firstInOrder = false } = {}) {
  const out = new Array(items.length);
  let i = 0;
  let failed = false;
  let firstError;
  let firstErrorIndex = -1;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && i < items.length) {
      const idx = i++;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch (err) {
        if (!failed) { failed = true; firstError = err; firstErrorIndex = idx; }
        else if (outranks(err, idx, firstError, firstErrorIndex, firstInOrder)) { firstError = err; firstErrorIndex = idx; }
        return;
      }
    }
  });
  await Promise.all(workers);
  if (failed) throw firstError;
  return out;
}

module.exports = { mapLimit };
