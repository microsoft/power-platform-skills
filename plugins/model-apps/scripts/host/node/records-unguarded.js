'use strict';
// The unguarded writes of the Node `records` port (./records.js; engine/ports/records.js "Unguarded writes" and "Outer scope"):
// publish and retire, over the files today's writers write without a lock of their own, each the way its writer writes it.
//
//   'distrust-marker'   create  as markDistrusted: '<name>.tmp' written, then renamed with renameWithRetry. Same bytes there:
//                               done (a lost reply); other bytes: conflict.
//                       retire  as clearDistrust: unlink; absent is done.
//   'page-ownership'    create-if-absent  as saveRecord (lib/page-ownership-records.js): the record read first; absent →
//                               writeFileAtomic (fsynced temporary, renamed with renameWithRetry), done; the same bytes there →
//                               kept; other bytes → conflict (today's saveRecord returns the record there, or throws for a
//                               creation receipt with another name: the caller decides, from a read).
//                       retire  as completePendingCreations / completePageDeletions: unlink; absent is done.
//   'page-published'    replace  as writePublishedPages (host/page-publish-records.js): writeFileAtomic, no read first.
//   'deployed-baseline' replace  as writeBaseline (host/deployed-baseline.js): writeFileAtomic { retryLock: false } — one
//                               rename, never retried; best-effort, as today.
// Each commits at its rename (a retirement at its unlink); a rename that fails answers `uncertain`, any earlier failure rejects.
// The bytes are written masked (./records.js onDisk); a create-if-absent whose input that masking would change is refused as
// misuse, so its kept and conflict never depend on the tokens this process noted (engine/ports/records.js, "Canonical bytes").
//
// THE OUTER SCOPE. A page-ownership record is written only under a live pages or app lease, a published-pages record under a
// live pages lease, as today's build and teardown write them: `under` must be a handle in THIS adapter's own lease table, still
// active, of a family the row names; anything else — none, an ended lease, another adapter's, another family's, an object of the
// same shape — is misuse, and nothing is written. It is checked again right before the rename or unlink, in the same
// synchronous step (no await between), so a lease that ended first refuses and writes nothing. A row without an outer scope
// (the distrust marker, the deployed baseline) refuses `under`.
//
// THE GRANT is fixed when the adapter is made (a frozen copy): an action it does not name is misuse, under any lease.

const { unguardedAllows, identityProblem, recordRule, PUBLISH_ACTIONS } = require('../../../engine/ports/records.js');
const { readableBytes } = require('../../../engine/ports/shape.js');
const { ownedCopy } = require('../../../engine/support/bytes.js');
const fs = require('node:fs');
const { writeFileAtomic } = require('../../lib/apply-snapshot-store.js');
const { renameWithRetry } = require('../../lib/rename-retry.js');

// Every unguarded action the adapter can serve, per kind: the namespace's rows, all of them.
const FULL_GRANT = Object.freeze({
  'distrust-marker': Object.freeze(['create', 'retire']),
  'page-ownership': Object.freeze(['create-if-absent', 'retire']),
  'page-published': Object.freeze(['replace']),
  'deployed-baseline': Object.freeze(['replace']),
});

// A grant as a frozen copy; one of the wrong shape as it is, for the records checker to refuse.
function frozenGrant(grant) {
  if (grant === undefined) return FULL_GRANT;
  if (grant === null || typeof grant !== 'object' || Array.isArray(grant)) return grant;
  const copy = {};
  for (const [kind, actions] of Object.entries(grant)) copy[kind] = Array.isArray(actions) ? Object.freeze([...actions]) : actions;
  return Object.freeze(copy);
}

/**
 * The publish and retire methods for `grant`, each present exactly when the grant names an action it serves.
 * @param {object} io the adapter's own helpers: handles (its lease table), checkRoot, physicalOf, fileOf, readRecord, inspect,
 *   unlinkRecord, onDisk, bounded, misuse, misuseNow, settle, renameFailed, sha256
 */
function createUnguarded(grant, io) {
  const { handles, checkRoot, physicalOf, fileOf, readRecord, inspect, unlinkRecord, onDisk, bounded, misuse, misuseNow, settle, renameFailed, sha256 } = io;
  // Why `under` does not give the outer scope `name` needs, or null.
  function outerProblem(name, under) {
    const { outer } = recordRule(name);
    if (!outer.length) return under === undefined ? null : `${name} is written under no lease`;
    const held = under !== null && typeof under === 'object' ? handles.get(under) : undefined;
    if (held === undefined || !held.active) return `${name} is written only under a live ${outer.join(' or ')} lease this store lent`;
    return outer.includes(held.family) ? null : `a ${held.family} lease does not cover ${name}`;
  }
  const stillUnder = (call, name, under) => {
    const outside = outerProblem(name, under);
    if (outside) misuseNow(`records.${call}: ${outside}`);
  };

  function publish(name, bytes, options) {
    const action = options !== null && typeof options === 'object' ? options.action : undefined;
    if (typeof name !== 'string' || !name || !readableBytes(bytes) || !PUBLISH_ACTIONS.includes(action)) return misuse('records.publish: (name, bytes, { action, under? })');
    if (!unguardedAllows(grant, name, action)) return misuse(`records.publish: ${action} of ${name} is not granted unguarded`);
    const { under } = options;
    const outside = outerProblem(name, under);
    if (outside) return misuse(`records.publish: ${outside}`);
    const body = ownedCopy(bytes);
    const unbound = identityProblem(name, body);
    if (unbound) return misuse(`records.publish: ${unbound}`);
    return settle(() => {
      const data = bounded(onDisk(body), 'publish');
      // An answer by byte equality must not depend on the tokens this process noted (engine/ports/records.js, "Canonical bytes").
      if (action === 'create-if-absent' && !data.equals(Buffer.from(body))) misuseNow(`records.publish: masking changes the bytes of ${name}`);
      checkRoot();
      const physical = physicalOf(name);
      if (physical === null) return { kind: 'unreadable', unreadable: 'unsafe' };
      if (action !== 'replace') {
        const current = readRecord(physical);
        if (current !== null && current.unreadable) return { kind: 'unreadable', unreadable: current.unreadable };
        if (current !== null) {
          if (!Buffer.from(current.bytes).equals(data)) return { kind: 'conflict' };
          return { kind: action === 'create' ? 'done' : 'kept', version: current.version };
        }
      }
      const target = fileOf(physical);
      stillUnder('publish', name, under);
      try {
        if (action === 'create') {
          const tmp = `${target}.tmp`;
          try {
            fs.writeFileSync(tmp, data);
            renameWithRetry(fs, tmp, target);
          } catch (error) {
            try { fs.rmSync(tmp, { force: true }); } catch { /* the staging file names itself; today's sweeps remove it */ }
            throw error;
          }
        } else writeFileAtomic(target, data, recordRule(name).rename === 'once' ? { retryLock: false } : undefined);
      } catch (error) {
        if (renameFailed(error)) return { kind: 'uncertain' };
        throw error;
      }
      return { kind: 'done', version: sha256(data) };
    });
  }

  function retire(name, options) {
    if (typeof name !== 'string' || !name || !(options === undefined || (options !== null && typeof options === 'object'))) return misuse('records.retire: (name, { under? }?)');
    if (!unguardedAllows(grant, name, 'retire')) return misuse(`records.retire: retire of ${name} is not granted unguarded`);
    const under = options && options.under;
    const outside = outerProblem(name, under);
    if (outside) return misuse(`records.retire: ${outside}`);
    return settle(() => {
      checkRoot();
      const physical = physicalOf(name);
      if (physical === null) return { kind: 'unreadable', unreadable: 'unsafe' };
      const seen = inspect(physical);
      if (seen.absent) return { kind: 'done' };
      if (seen.unreadable === 'not-a-file' || seen.unreadable === 'denied') return { kind: 'unreadable', unreadable: seen.unreadable };
      stillUnder('retire', name, under);
      return unlinkRecord(physical);
    });
  }

  const actions = grant !== null && typeof grant === 'object' ? Object.values(grant).flat() : [];
  return {
    ...(actions.some((action) => PUBLISH_ACTIONS.includes(action)) ? { publish } : {}),
    ...(actions.includes('retire') ? { retire } : {}),
  };
}

module.exports = { createUnguarded, frozenGrant, FULL_GRANT };
