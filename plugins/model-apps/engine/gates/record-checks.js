'use strict';
// THE RECORD CHECKS every page-ownership records answer goes through before a reader sees it, for the teardown preview's records
// view (native-views.js) and the teardown apply's checked port (teardown/page-readers.js checkedRecords) alike, so the preview
// reads the records by the rules its apply reads them by:
//   listRefusal(prefix)  a listing of the page-ownership prefix only;
//   listing(answer)      the answer the port contract accepts (ports/records.js takeRecordList), bounded by the host's `limits.matches`
//                        - an overflow says which bound it met - and every listed name under the prefix; it carries the limits in
//                        force and, when the host named it, the records folder's own name, so a refusal can say the number and where;
//   readRefusal(name)    a read of a record's exact name only (or of what a build still owes the solution's creation record: contract/creation-record.js OWED_FILE);
//   record(answer)       the answer the port contract accepts (takeRecordRead).
// `refuse(code, message)` makes the error each refusal throws (or, for an argument, answers): the read session's records view keeps
// it as the run's fault, the apply's checked port just throws it.
//   SESSION_ARGUMENT_UNAPPROVED a prefix other than the page-ownership one, a name that is not exactly a record's;
//   SESSION_RESULT_UNAPPROVED   an answer the port contract refuses (a listing longer than the bound counts), or a listed name
//                               outside the prefix.

const { PREFIX, RECORD_FILE, OVERFLOW_BOUNDS, underPrefix } = require('../contract/page-ownership-names.js');
const isOwed = (name) => require('../contract/creation-record.js').OWED_FILE.test(name); // asked by a teardown alone: a download, which reads records too, does not load it
const { takeRecordList, takeRecordRead } = require('../ports/records.js');

// A name the host could not classify may differ from the prefix in any way the receipts' one classifier folds away
// (contract/page-ownership-names.js underPrefix): its `problem: 'unknown'` is the reader's to refuse as ambiguous.
const listedName = (entry) => (entry.problem === 'unknown' ? underPrefix(entry.name, PREFIX) : entry.name.startsWith(PREFIX));

/**
 * @param {{ limits: { matches: number }, folder: string | null, refuse: (code: string, message: string) => Error }} options
 */
function recordChecks({ limits, folder, refuse }) {
  return Object.freeze({
    listRefusal: (prefix) => (prefix !== PREFIX ? refuse('SESSION_ARGUMENT_UNAPPROVED', 'The records view lists only the page-ownership records.') : null),
    listing(answer) {
      // The bound an overflow met is asked for, so the preview can say which; only these checks do (no other caller of the port
      // contract sees a `bound`).
      const taken = takeRecordList(answer, { max: limits.matches, bounds: OVERFLOW_BOUNDS });
      if (taken.problems.length) throw refuse('SESSION_RESULT_UNAPPROVED', `The records listing is not one the contract accepts (${taken.problems.map((p) => p.at).join(', ')}).`);
      if (taken.value.entries && !taken.value.entries.every(listedName)) throw refuse('SESSION_RESULT_UNAPPROVED', 'The records listing named a record outside the page-ownership records.');
      return { ...taken.value, limits, ...(folder !== null ? { folder } : {}) };
    },
    readRefusal: (name) => (typeof name !== 'string' || !(RECORD_FILE.test(name) || isOwed(name)) ? refuse('SESSION_ARGUMENT_UNAPPROVED', 'The records view reads only a page-ownership record, or what a build still owes the list of what it created, by its exact name.') : null),
    record(answer) {
      const taken = takeRecordRead(answer);
      if (taken.problems.length) throw refuse('SESSION_RESULT_UNAPPROVED', `The record read is not one the contract accepts (${taken.problems.map((p) => p.at).join(', ')}).`);
      return taken.value;
    },
  });
}

module.exports = { recordChecks };
