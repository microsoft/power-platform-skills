'use strict';

// Records `secondary` (a failure met while ending or releasing something after `primary` had already stopped the work) on `primary`, as a
// non-enumerable `key`, so the caller still sees the error that stopped the run. A primary that cannot carry it (not an object, frozen or
// already carrying one) has it reported as a line on stderr instead.
function keepPrimary(primary, key, secondary, report = (line) => process.stderr.write(line)) {
  if (secondary === primary) return primary;
  if (primary !== null && typeof primary === 'object' && Object.isExtensible(primary) && !Object.prototype.hasOwnProperty.call(primary, key)) {
    Object.defineProperty(primary, key, { value: secondary, enumerable: false, configurable: true, writable: false });
  } else {
    report(`⚠ ${key}: ${secondary && secondary.message ? secondary.message : String(secondary)}\n`);
  }
  return primary;
}

module.exports = { keepPrimary };
