'use strict';
// Runs one operation descriptor (engine/operations/<file>.js) against the ports a caller hands it, the way the engine's dispatcher
// (create-with-profile.js) does for a registered one, for the operations that are not yet in the generated registry
// (engine/operations/index.js is written from engine/operations/catalog/*.json by the integrator, not by the unit that adds an
// operation). Once an operation is registered, a caller can run it through createEngine(...).run(id, input) instead and get the
// same refusals; until then both its command-line entry script and its bare-V8 proof run it through here.
//
// What it keeps of the dispatcher, in the same order:
//   1. Every capability the descriptor names is checked BEFORE the run starts: a port that is missing, or that lacks a method the
//      descriptor's `calls` lists, is a CAPABILITY_UNAVAILABLE refusal naming the port and the missing methods, with outcome
//      'nothing' — no request was sent, because no port was called.
//   2. The run gets `{ input, ports, warn, failure, CODES, copy }`: the members the descriptors in this folder's family use.
//   3. A `failure(...)` the run returns is the refusal; a throw is OPERATION_FAILED with the thrown text (the command line's 'full'
//      diagnostics: the message is kept and the thrown value rides along as a non-enumerable `cause`), its outcome 'unknown' for an
//      operation that mutates (a write may have landed) and 'nothing' for one that does not.
// Pure: no Node, no clock, no randomness, so it runs unchanged in the hosting worker's V8.
const { CODES, engineError } = require('./errors.js');
const { clonePlain } = require('./support/clone.js');

const FAILURE = Symbol('direct-run.failure');
const failure = (code, message, extra) => ({ [FAILURE]: engineError(code, message, extra) });

/** The capabilities `op` needs that `ports` does not supply in full: [{ capability, missing: [method…] }]. */
function missingPorts(op, ports) {
  const out = [];
  for (const capability of op.capabilities || []) {
    const port = ports && Object.prototype.hasOwnProperty.call(ports, capability) ? ports[capability] : undefined;
    const methods = (op.calls && op.calls[capability]) || [];
    if (port === null || (typeof port !== 'object' && typeof port !== 'function')) {
      out.push({ capability, missing: methods.slice() });
      continue;
    }
    const missing = methods.filter((m) => typeof port[m] !== 'function');
    if (missing.length) out.push({ capability, missing });
  }
  return out;
}

/**
 * @param {object} op an operation descriptor
 * @param {{ input: object, ports: object, warn?: (message: string) => void }} request
 * @returns {Promise<{ ok: true, result: unknown } | { ok: false, error: import('../errors.js').EngineError }>}
 */
async function runDirect(op, { input, ports, warn = () => {} }) {
  const absent = missingPorts(op, ports);
  if (absent.length) {
    const named = absent.map((a) => (a.missing.length ? `${a.capability} (${a.missing.join(', ')})` : a.capability)).join('; ');
    return { ok: false, error: engineError(CODES.CAPABILITY_UNAVAILABLE, `${op.id} needs the ${named} port, which the host did not supply`, { details: { operation: op.id, ports: absent } }) };
  }
  let answer;
  try {
    answer = await op.run({ input, ports, warn, failure, CODES, copy: (value) => clonePlain(value) });
  } catch (error) {
    const message = error && typeof error.message === 'string' ? error.message : String(error);
    return { ok: false, error: engineError(CODES.OPERATION_FAILED, message, { outcome: op.mutates ? 'unknown' : 'nothing', cause: error }) };
  }
  if (answer && typeof answer === 'object' && FAILURE in answer) return { ok: false, error: answer[FAILURE] };
  return { ok: true, result: answer };
}

module.exports = { runDirect, missingPorts };
