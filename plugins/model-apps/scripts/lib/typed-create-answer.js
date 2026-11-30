'use strict';
// How the readers of a lost or unanswered create (lib/push-outcome.js, lib/ordinary-view-continuation.js) see an SDK that answers
// typed outcomes. Inert on the vendored bundle: it never throws PUSH_OUTCOME_UNKNOWN, and an adoption carries no push facts there.
//
// 1. The SDK's own error beneath the adapter's. A typed bundle answers a create whose outcome is unknown by value
//      { type: 'view', id: '<id>', outcome: 'unknown', error: <the SDK's error>, … }
//    and the push-result adapter (engine/compat/push-result.js outcomeUnknown) throws that as its own
//      PUSH_OUTCOME_UNKNOWN "push view <id>: a write was sent and its answer was lost or ambiguous, …"
//    with the SDK's error as its non-enumerable `cause` and as its facts' `error`. That SDK error is exactly what the vendored bundle
//    throws itself: ARTIFACT_CREATE_OUTCOME_UNKNOWN (its cause the create's status-0 ConnectionError, the loss the HTTP client marked)
//    or the create's own ConnectionError (an HTTP 408/425/429/502/503/504 or a timeout, with the create's `url`). A reader that looked
//    only at the top error found neither, so a stopped view kept no record and a rerun minted a second view.
//
// 2. Whose create an adoption ended. A typed bundle reports an adopted row as `outcome: 'adopted'`, which "proves nothing about who
//    wrote the row" (the SDK's AdoptedPushResult): a declared id can meet another writer's row. The build knows better for an ORDINARY
//    create only — the id this run's SDK just minted, or the one a stopped run kept for this rerun (lib/sdk-build.js pushes both
//    through `viewCreates.push`). A row at such an id can only be that create's own, landed by an earlier attempt whose answer was lost.
const pushFacts = require('../../engine/support/push-facts.js');

const ADAPTER_CODE = 'PUSH_OUTCOME_UNKNOWN';

const isObject = (value) => value !== null && (typeof value === 'object' || typeof value === 'function');

// `code` is the error's code as the caller already read it, so a caller on the vendored bundle reads nothing more than it did.
// Read through own data properties only (lib/push-facts.js): a getter is never run.
function sdkErrorOf(error, code) {
  if (code !== ADAPTER_CODE) return null;
  const facts = pushFacts.pushFactsOf(error);
  if (!facts || facts.outcome !== 'unknown') return null;
  let inner;
  try {
    const d = Object.getOwnPropertyDescriptor(facts, 'error');
    inner = d && Object.prototype.hasOwnProperty.call(d, 'value') ? d.value : undefined;
  } catch {
    inner = undefined;
  }
  return isObject(inner) && inner !== error ? inner : null;
}

// The ids of this process's ordinary creates. A minted id is a fresh GUID, and a kept id is the stopped run's own, so one set
// for the process cannot make another create's row look like this build's.
const ownCreates = new Set();
const keyOf = (id) => String(id).toLowerCase();
function noteOrdinaryCreate(what) {
  if (what && typeof what.id === 'string' && what.id) ownCreates.add(keyOf(what.id));
}
const isOrdinaryCreate = (id) => typeof id === 'string' && ownCreates.has(keyOf(id));

module.exports = { sdkErrorOf, noteOrdinaryCreate, isOrdinaryCreate };
