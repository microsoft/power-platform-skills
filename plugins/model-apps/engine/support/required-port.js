'use strict';
// The refusal a pure engine half throws when the host that made it left out a port it needs. It is checked where the half is made
// (or, for a single function, where it is entered), BEFORE any port is called, so a missing port is never mistaken for an answer:
// not a spec error, not a refused URL, not a failure after reads were already made. The local route's bindings hand every port,
// so it never meets this; a host that does is told which port by name (`details.port`), never by the shape of a later TypeError.
const { SUPPORT_CODES, supportError } = require('./errors.js');

/**
 * @param {string} owner who needs the port, for the message (a code-controlled name, never host text)
 * @param {string} port the port's name, as the half's options name it
 * @param {unknown} value what the host handed for it
 * @returns {Function} the value, when it is a function
 */
function requiredPort(owner, port, value) {
  if (typeof value === 'function') return value;
  throw supportError(SUPPORT_CODES.MISSING_PORT, `${owner}: the ${port} port is required (a function the host provides)`, { port });
}

module.exports = { requiredPort };
