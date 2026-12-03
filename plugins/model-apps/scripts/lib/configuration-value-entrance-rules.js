'use strict';
// The one trusted judgement of a value-only completion's single POST (configuration-protected.js completeValueOnce): which
// request the managed run may send, and which answer settles it. Both are per-record factories, so whoever records the
// claim makes them for exactly that record and nothing it holds is reused for another:
//   classifierFor({ token, planned, key, id })     -> classify(req)          the managed run's `classify`
//   acceptValueResult({ token, planned, key, id }) -> (answer) => boolean    the managed run's `acceptResult`
// `key` and `id` are the VALUE ROW's, not the item's: `key` is the value row's own key (the plan row's JSON
// [portKey, slot], the completion's `value.key`), not the item's planned key, and `id` is the value row's id already
// normalised to lower case, because it is compared as-is against the normalised id the request names. A record carrying
// the item's key, or an id in any other casing, gets every value POST refused unsent, and nothing reports why.
// Each factory reads the record once, when it is made, and closes over that copy, so a later change to the record changes
// no decision. (The checks this replaces read the claim and the value row at each call; nothing changes either between
// the factory call and the run.)
//
// The rules are made over a host (createConfigurationValueEntrance), whose one member is taken when the instance is made — the
// moment the module took it when it loaded:
//   bindings   the configuration create bindings module, held whole: createSetClassifier is read off it at each call, so the
//              classifier is always that module's current export
const { takePorts, HELD } = require('../../engine/support/required-ports.js');
const { normalizeGuid } = require('../../engine/contract/declared-reconcile.js');

const HOST = Object.freeze({ bindings: HELD });

function createConfigurationValueEntrance(host) {
const { bindings: B } = takePorts('createConfigurationValueEntrance', host, HOST);

const VALUE_ROW_KIND = 'environmentVariableValue';

// Only the value row's own create: the definition, a PATCH, a $batch, a membership or any other row is refused unsent.
function classifierFor(recorded) {
  const { token, planned, key, id } = recorded;
  const base = B.createSetClassifier([{ token, planned }]);
  return (req) => {
    const d = base(req);
    return d && d.type === 'rows' && d.token === token && d.rows.length === 1 && d.rows[0].kind === VALUE_ROW_KIND
      && d.rows[0].key === key && normalizeGuid(d.rows[0].id) === id ? d : null;
  };
}

// The service answers the created row (Prefer: return=representation); a body naming another row is not this create. The
// SDK's client hands the run its envelope { status, headers, body }, which names no row at the top level: the gate proves
// the answered row itself (the descriptor's expectTable / expectKey) before the run is checked.
function acceptValueResult(recorded) {
  const { id } = recorded;
  return (res) => res === undefined || res === null || res === ''
    || (typeof res === 'object' && !Array.isArray(res) && !res.error && (res.environmentvariablevalueid === undefined || normalizeGuid(res.environmentvariablevalueid) === id));
}

return Object.freeze({ classifierFor, acceptValueResult });
}

module.exports = { createConfigurationValueEntrance };
