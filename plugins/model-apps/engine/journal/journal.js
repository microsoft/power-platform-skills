'use strict';
// The journal over a store of cells: the port's rules (engine/ports/journal.js) written once, so the adapters differ
// only in where a cell's text lives. A cell store answers:
//   load(scope)                    -> { revision, text } | null
//   insert(scope, text)            -> revision, or null when the scope already has a cell (atomic create-if-absent)
//   swap(scope, expected, text)    -> the new revision (null when text is null: the cell is removed), or false when the
//                                     cell's revision is not `expected` (compare-and-set)
// A cell store throws `{ uncertain: true }` when a write may have reached storage and its answer was lost.

const {
  JOURNAL_VERSION_UNKNOWN, JOURNAL_CAPACITY, JOURNAL_WRITE_FAILED, JOURNAL_RELEASE_REFUSED, journalError, encodeWithin, assertCodec,
} = require('../ports/journal.js');

const PASS_THROUGH = new Set([JOURNAL_VERSION_UNKNOWN, JOURNAL_CAPACITY, JOURNAL_WRITE_FAILED, JOURNAL_RELEASE_REFUSED]);

/**
 * @param {{ codec: import('../ports/journal.js').JournalCodec, cells: object, durable: boolean }} options
 * @returns {import('../ports/journal.js').Journal}
 */
function createJournal({ codec, cells, durable }) {
  assertCodec(codec);
  for (const f of ['load', 'insert', 'swap']) if (!cells || typeof cells[f] !== 'function') throw new TypeError(`a journal's cell store needs ${f}`);

  async function write(scope, what, fn) {
    try {
      return await fn();
    } catch (e) {
      if (e && PASS_THROUGH.has(e.code)) throw e;
      const uncertain = Boolean(e && e.uncertain);
      throw journalError(JOURNAL_WRITE_FAILED, `the ${what} of the record of ${scope} ${uncertain ? 'may or may not have been written' : 'was not written'}`, { uncertain, cause: e });
    }
  }

  async function read(scope) {
    const cell = await cells.load(scope);
    return cell ? { revision: cell.revision, value: codec.decode(scope, cell.text) } : null;
  }

  return {
    durable: Boolean(durable),
    read,
    async begin(scope, initial) {
      const text = encodeWithin(codec, scope, initial);
      if (text === null) throw new TypeError('a journal record begins with a value that is not empty');
      const revision = await write(scope, 'begin', () => cells.insert(scope, text));
      if (revision !== null) return { acquired: true, record: { revision, value: codec.decode(scope, text) } };
      return { acquired: false, record: await read(scope) };
    },
    async replace(scope, expectedRevision, next) {
      const text = encodeWithin(codec, scope, next);
      const revision = await write(scope, 'replace', () => cells.swap(scope, expectedRevision, text));
      if (revision === false) return { ok: false, current: await read(scope) };
      return { ok: true, revision };
    },
    // A record never expires by time, so renewing it changes nothing: it proves the caller's revision is still the
    // record's, which is what a caller holding it needs before it acts.
    async renew(scope, revision) {
      const current = await read(scope);
      return { ok: Boolean(current) && current.revision === revision, current };
    },
    async release(scope, expectedRevision) {
      const revision = await write(scope, 'release', () => cells.swap(scope, expectedRevision, null));
      if (revision === false) return { ok: false, current: await read(scope) };
      return { ok: true, current: null };
    },
    // A cell store with a holder (the run record) answers whether that holder may still send; one without (files,
    // memory) has nobody else to lose authority to.
    async mayDispatch(scope) {
      if (typeof cells.mayDispatch === 'function') await cells.mayDispatch(scope);
    },
  };
}

module.exports = { createJournal };
