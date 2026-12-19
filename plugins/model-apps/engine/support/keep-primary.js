'use strict';
// Keeping the error that stopped a run when another failure is met while ending or releasing something after it.
//
// The `report` port: `report(line)`, a function the host gives, called with ONE line of text (ending in '\n') the maker should see
// beside the run's own error. It is a diagnostic, not a record: the engine never reads it back, never waits on it, and calls it at
// most once per kept failure. The Node host writes the line to stderr as it is (scripts/host/keep-primary.js reportToStderr); an
// embedding host may print, collect or drop it. memoryReport() below is the in-memory implementation (tests, a host that collects).
const { requirePorts } = require('./required-ports.js');

/**
 * Records `secondary` (a failure met while ending or releasing something after `primary` had already stopped the work) on `primary`,
 * as a non-enumerable `key`, so the caller still sees the error that stopped the run. A primary that cannot carry it (not an object,
 * frozen or already carrying one) has it reported as one line through `report` instead.
 * The report port is checked before anything else, even when this call would not use it: a host composed without one fails here, by
 * name, rather than only on the rare failure that cannot be kept.
 * @param {unknown} primary
 * @param {string} key
 * @param {unknown} secondary
 * @param {(line: string) => void} report
 * @returns {unknown} primary
 */
function keepPrimary(primary, key, secondary, report) {
  requirePorts('keepPrimary', { report }, { report: null });
  if (secondary === primary) return primary;
  if (primary !== null && typeof primary === 'object' && Object.isExtensible(primary) && !Object.prototype.hasOwnProperty.call(primary, key)) {
    Object.defineProperty(primary, key, { value: secondary, enumerable: false, configurable: true, writable: false });
  } else {
    report(`\u26a0 ${key}: ${secondary && secondary.message ? secondary.message : String(secondary)}\n`);
  }
  return primary;
}

// The in-memory report: keeps every line it is handed, in order.
function memoryReport() {
  const lines = [];
  return Object.freeze({ report: (line) => { lines.push(line); }, lines: () => lines.slice() });
}

module.exports = { keepPrimary, memoryReport };
