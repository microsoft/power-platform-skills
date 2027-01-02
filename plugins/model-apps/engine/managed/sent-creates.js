'use strict';
// The binding store's record of what a declared view's, chart's or form's create sent (contract/sent-create.js), kept on its attempt from before the request leaves
// until the attempt is committed or let go:
//   "sentCreate": { "description": "<sha256>", "fetchxml": "<sha256>", "isdefault": "<sha256>", "layoutxml": "<sha256>", "name": "<sha256>", "querytype": "<sha256>", "returnedtypecode": "<sha256>" }
// Written in the write that counts the send (managed-bindings.js noteAttemptDispatch), so a healthy build writes the file no more often than before.
const { FAMILIES, isColumns } = require('../contract/sent-create.js');
const { canonicalJson, normalizeGuid } = require('../contract/canonical.js');

// A create of a new root that no answer has acknowledged, under an attempt that was marked sending.
const isOpenCreate = (a) => Boolean(FAMILIES[a.family]) && a.phase === 'sending' && a.baseGeneration === null && Boolean(a.expected) && a.expected.baseObservation === null
  && !a.acknowledgedRoot && a.savedObservation === null && Boolean(a.sendWindow);

/** Write `sent` (sentCreateOf) down on the attempt whose root it creates; any other request on its way in the attempt's window leaves no mark. */
function noteOn(a, sent) {
  if (sent.family === a.family && sent.id === normalizeGuid(a.root.id) && isOpenCreate(a)) a.sentCreate = sent.columns;
}

/** The binding store's operations on such creates (its `savedCreates()`, null while it holds no attempt), over the store's own `mutate` and refusals (managed-bindings.js). */
function storeOperations({ mutate, requireAttempt, attempts, moved, ended }) {
  // One change of the attempt `seen` (openCreates), refused where it moved since it was looked at.
  const change = (seen, apply) => mutate((env, disk) => {
    const a = requireAttempt(env, disk, seen.token);
    const same = isOpenCreate(a) && a.sendWindow.epoch === seen.sendWindow.epoch && canonicalJson(a.sentCreate || null) === canonicalJson(seen.sentCreate || null);
    if (!same) throw moved(`the managed ${a.family} "${a.key}" attempt changed since its row was read; it stays as it is`);
    apply(a, env);
  });
  return {
    /** Copies of the attempts whose create left, or may have left, and is neither acknowledged nor committed. */
    openCreates: () => attempts().filter((a) => isOpenCreate(a) && a.sendWindow.possible + a.sendWindow.notStarted > 0),
    /**
     * A fresh read found the row of the create `attempt` (openCreates) exactly as it was sent: this app made it, whatever its answer said. It is then
     * recovered as a create an answer acknowledged: proved, added to its solution, committed as created.
     */
    acknowledgeSavedCreate: (attempt) => change(attempt, (a) => { a.acknowledgedRoot = true; }),
    /** The row of `attempt` as the maker was shown it (a hash), which is what an approval to take it over is given for. */
    noteShownRow: (attempt, shownRow) => change(attempt, (a) => { a.shownRow = shownRow; }),
    /** Let go of `attempt`, whose row is there and is taken over as it is, as one the spec did not make: with the maker's approval for the row that was shown. Its hold ends. */
    releaseSavedCreate(attempt) {
      change(attempt, (a, env) => { env.attempts = env.attempts.filter((x) => x !== a); });
      ended(attempt.token);
    },
  };
}

/** What is wrong with the record of a create on the attempt `a` of a file that was read, or null. */
function problemOf({ sentCreate, shownRow }) {
  if (sentCreate !== undefined && !isColumns(sentCreate)) return 'keeps no record of the columns its create sent';
  return shownRow === undefined || (typeof shownRow === 'string' && /^[0-9a-f]{64}$/.test(shownRow)) ? null : 'keeps no hash of the row that was shown';
}

module.exports = { problemOf, noteOn, storeOperations };
