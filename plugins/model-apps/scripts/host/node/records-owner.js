'use strict';
// The owner service of the Node `records` port (./records.js; engine/ports/records-owner.js defines it): this process's stamp,
// the verdict on another's, the expiry rule and today's distrust-marker names.
//
// judge reads a plain-data copy of the stamp (an accessor, a cycle or a stamp that throws is unknown, never a throw) and decodes
// only the two shapes this host writes, EXACTLY: a stamp of lib/process-owner.js (v, pid, at, host, platform, and — only when this host runs
// on Linux — ns and start; no other field), judged by its rule (another machine, platform or pid namespace: unknown; gone: dead); and an
// older token of { pid, at } and nothing else, judged by the single-machine pid rule (probeProcess: a pid that cannot be
// checked is unknown). Either may carry the string `rnd` every lock token adds beside its stamp (lib/safe-fs.js,
// lib/apply-snapshot-store.js: `{ ...stamp, rnd }`), so a lock read back is judged as it was written. Anything else — another machine's token in the older shape, a stamp with a field this host never
// writes, a later version — is unknown: a pid this machine does not run proves nothing about a process it did not stamp.

const { ownerExpired, RECORD_NAMESPACE } = require('../../../engine/ports/records.js');
const { plainDataCopy } = require('../../../engine/ports/shape.js');
const { ownerStamp, isOwnerStamp, ownerState, probeProcess } = require('../../lib/process-owner.js');

const DISTRUST_ROW = RECORD_NAMESPACE.find((row) => row.kind === 'distrust-marker');
// lib/process-owner.js ownerStamp adds `ns` and `start` only on Linux, so only there are they fields of a shape this host writes.
const STAMP_FIELDS = new Set(['v', 'pid', 'at', 'host', 'platform', ...(process.platform === 'linux' ? ['ns', 'start'] : [])]);

function judge(stamp) {
  try {
    const read = plainDataCopy(stamp);
    if (read === undefined || read === null || typeof read !== 'object' || Array.isArray(read)) return 'unknown';
    const { rnd, ...copy } = read;
    if ('rnd' in read && typeof rnd !== 'string') return 'unknown';
    const fields = Object.keys(copy);
    if (fields.length === 2 && 'pid' in copy && 'at' in copy) {
      if (!(Number.isInteger(copy.pid) && copy.pid > 0 && typeof copy.at === 'number')) return 'unknown';
      const probed = probeProcess(copy.pid);
      return probed === 'alive' ? 'alive' : probed === 'gone' ? 'dead' : 'unknown';
    }
    if (!fields.every((field) => STAMP_FIELDS.has(field)) || !isOwnerStamp(copy)) return 'unknown';
    const { state } = ownerState(copy);
    return state === 'gone' ? 'dead' : state === 'alive' ? 'alive' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * @param {{ clock: { now: () => number }, misuseNow: (message: string) => never, mints?: boolean }} options `mints`: whether
 *   the port grants 'create' on the distrust marker (a name is minted only for a kind granted 'create')
 */
function createNodeOwner({ clock, misuseNow, mints = true }) {
  return Object.freeze({
    stamp: () => ownerStamp({ now: clock.now }),
    judge,
    expired: (at, now) => ownerExpired(at, now),
    // Today's markDistrusted id: '<pid>.<ms>.<random>', unique to this call.
    uniqueName(kind) {
      if (kind !== DISTRUST_ROW.kind || !mints) return misuseNow(`records.owner.uniqueName: ${kind} is not a kind granted 'create'`);
      const id = `${process.pid}.${clock.now()}.${Math.random().toString(36).slice(2)}`;
      return Object.freeze({ name: DISTRUST_ROW.names.replace('<id>', id), id });
    },
  });
}

module.exports = { createNodeOwner, judgeOwner: judge };
