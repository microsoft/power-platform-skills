'use strict';

// The bound runner a family's build site takes from the engine route's carrier, and the refusal it gets when the carrier
// answers none (scripts/host/dashboard-recovery-workspace.js keeps the workspace coordinators, which refuse the same way).
// It reads nothing but the carrier it is handed.

// The composition's own refusal code: the same string as engine/gates/build-ports.js TERMINAL_CODES.NOT_COMPOSED, kept a literal
// so this module loads nothing (the refusal tests of both sites, form-layout-runner.test.js and publication-selection.test.js, pin the
// two equal). The build's halt types it as the stop's own code.
const CARRIER_INCOMPLETE = 'not-composed';

const incomplete = (why, cause) => Object.assign(new Error(`the build's managed lifecycle is incomplete: ${why}`, cause ? { cause } : undefined), { code: CARRIER_INCOMPLETE });

/**
 * A runner that refuses every attempt it is handed: it calls the attempt's own halt factory, as the managed contract's stop does,
 * so the build prints the family's typed stop; without a halt factory it throws the coded error itself.
 * @param {Error} err - the coded cause
 * @returns {(args: {phase?: string, label?: string, halt?: Function}) => Promise<never>}
 */
const refusingRunner = (err) => Object.freeze(async (args) => {
  const halted = args && typeof args.halt === 'function' ? args.halt(args.phase, args.label, CARRIER_INCOMPLETE, { cause: err }) : null;
  throw halted instanceof Error ? halted : err;
});

/**
 * The bound runner of one lease base, as the carrier answers it, or a refusing runner when it answers none.
 * @param {object} bound - the engine route's carrier
 * @param {string} base
 * @returns {Function}
 */
function boundRunner(bound, base) {
  if (typeof bound.runners !== 'function') return refusingRunner(incomplete('it hands no managed runners'));
  let runner;
  try {
    runner = bound.runners(base);
  } catch (err) {
    return refusingRunner(incomplete(`it answers no managed runner for the '${base}' base`, err));
  }
  return typeof runner === 'function' ? runner : refusingRunner(incomplete(`it answers no managed runner for the '${base}' base`));
}

module.exports = { CARRIER_INCOMPLETE, incomplete, refusingRunner, boundRunner };
