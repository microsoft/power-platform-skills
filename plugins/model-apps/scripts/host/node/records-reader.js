'use strict';
// A READ-ONLY `records` port for a Node host (engine/ports/records-reader.js): the reads of ONE workspace folder on this
// machine, and nothing else — no lease, no write, no grant, no owner service. Its first caller is the teardown preview
// (engine/operations/app-teardown-plan.js), which reads the page-ownership receipts a build left and writes nothing anywhere.
//
//   const { port } = createNodeRecordReader({ root: '/abs/app/.maker-workspace', clock: createNodeClock() });
//   await port.list('page-ownership.');   // { entries, complete: true } | { overflow: true, bound } | { unreadable }
//   await port.read(name);                // { bytes, version } | null | { unreadable }
//
// THE FOLDER IS LOOKED AT LAZILY. Making the port touches nothing: a host composes it before it knows whether the run will read a
// record (an admission that refuses reads no folder). The first read or listing looks at the root:
//   - positively missing (lstat answers ENOENT, and again when looked at a second time): no workspace was ever made, so there is no
//     record — an empty, complete listing, or null — FOR THAT OBSERVATION only. The next call looks again;
//   - there: it is bound, once, to the full adapter (./records.js createNodeRecords), which refuses a link or a junction and anchors
//     the folder's identity, and every later call goes through it — a folder that is then replaced, moved or removed is refused
//     (RECORDS_ROOT), never read as "no records";
//     LIMIT: the identity is the folder's (device, inode), compared before and after each read and listing. A folder deleted and
//     made again whose new inode is the one the volume freed is the same identity, so that replacement is not detected. A handle
//     held on the folder is not used instead: Node opens every file by path (it has no open-relative-to-a-folder call), so a held
//     handle would not confine any read, and the port has no end of session at which it could be released. What a re-made folder
//     holds is still checked record by record (a plain file, one link, the descriptor's identity, the record's own name and hash);
//     an inode reused in that window is the one case not excluded.
//   - denied (EACCES/EPERM, on the folder or while listing it): the port's own answer, { unreadable: 'denied' } — the engine names
//     what it could not read and why, and Node's error (which carries this machine's path) never reaches a result;
//   - anything else (ENOTDIR, a file where the folder should be): the call rejects. None of those is absence.
// The full adapter is made with `unguarded: {}` — its default grants every unguarded action — and only its `read` and `list` are
// ever called; its leases and writes are unreachable from this port. Its listing classifies names by the page-ownership receipts'
// one classifier (`receiptNames`, engine/contract/page-ownership-names.js), the same the engine's reader judges them by: a name that
// may be a receipt under another spelling is listed (as unknown) for the engine to refuse; any other name is not listed, so it never
// counts against the listing's match or bytes bound. Nothing here creates the folder or anything in it: no mkdir,
// not even a transient one.

const fs = require('node:fs');
const path = require('node:path');
const { createNodeRecords } = require('./records.js');

const ABSENT = 'ENOENT';
const DENIED = new Set(['EACCES', 'EPERM']);

/**
 * @param {{ root: string, clock: { now: () => number, sleep: Function }, limits?: object, warn?: (message: string) => void }} options
 * @returns {{ port: Readonly<{ readOnly: true, persistent: true, coordination: 'workspace', read: Function, list: Function }> }}
 */
function createNodeRecordReader(options) {
  const { root, clock, limits, warn } = options || {};
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('createNodeRecordReader: root is an absolute folder path');
  if (!clock || typeof clock.now !== 'function' || typeof clock.sleep !== 'function') throw new TypeError('createNodeRecordReader: clock is a clock port');
  let bound = null;

  // The full adapter over the folder, once it is there; null while it is positively missing. A root that was bound stays bound:
  // the adapter's own check refuses it once it is gone, so a removed workspace is never read as an empty one.
  function observe() {
    if (bound) return bound;
    try {
      fs.lstatSync(root);
    } catch (error) {
      if (error && error.code === ABSENT) return null;
      throw error;
    }
    bound = createNodeRecords({ root, clock, ...(limits ? { limits } : {}), ...(warn ? { warn } : {}), unguarded: {}, overflowBounds: true, receiptNames: true });
    return bound;
  }
  // Absent twice in a row, or the folder that appeared in between, bound and asked.
  const absentOr = (call, absent) => {
    const first = observe();
    if (first) return call(first.port);
    const second = observe();
    return second ? call(second.port) : absent;
  };
  // A denial thrown now or rejected later is the port's 'denied' answer; every other failure rejects as it was.
  const deniedOr = (error) => (DENIED.has(error && error.code) ? { unreadable: 'denied' } : Promise.reject(error));
  const settle = (work) => { try { return Promise.resolve(work()).catch(deniedOr); } catch (error) { return deniedOr(error); } };

  const port = Object.freeze({
    readOnly: true,
    persistent: true,
    coordination: 'workspace',
    read(name) {
      if (typeof name !== 'string' || name.length === 0) return Promise.reject(new TypeError('records.read: name is non-empty text'));
      return settle(() => absentOr((inner) => inner.read(name), null));
    },
    list(prefix) {
      if (typeof prefix !== 'string') return Promise.reject(new TypeError('records.list: prefix is text'));
      return settle(() => absentOr((inner) => inner.list(prefix), { entries: [], complete: true }));
    },
  });
  return { port };
}

module.exports = { createNodeRecordReader };
