'use strict';
// The state and value each declared status reason is built at. Moved unchanged out of entity-provision.js, which re-exports it, so
// that verify holds a deployed reason to the same pair without loading the provisioning engine.

const STATE_CODE = { Active: 0, Inactive: 1 };

// The state and the value the build gives each of a table's declared status reasons, in the spec's order: the declared state (Active
// unless it says Inactive; any other word has always read as Active) and the declared `value`, else 100000000 + the reason's place in the
// list. The data-model phase inserts each at these, and verify (lib/status-reasons-keys.js) holds a deployed reason to the same two.
// The state is the spec's own word, read as an own key of STATE_CODE: `constructor` or `toString` is another word, and reads as Active
// too — never as the inherited function, which no request can carry.
function statusReasonTargets(entity) {
  return ((entity && entity.statusReasons) || []).map((statusReason, index) => ({
    statusReason,
    stateCode: Object.hasOwn(STATE_CODE, statusReason.state) ? STATE_CODE[statusReason.state] : 0,
    value: typeof statusReason.value === 'number' ? statusReason.value : 100000000 + index,
  }));
}

module.exports = { statusReasonTargets };
