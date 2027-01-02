'use strict';
// The binding store's record of what a declared view's, chart's or form's create sent (contract/sent-create.js), kept on its attempt from before the request leaves
// until the attempt is committed or let go:
//   "sentCreate": { "description": "<sha256>", "fetchxml": "<sha256>", "isdefault": "<sha256>", "layoutxml": "<sha256>", "name": "<sha256>", "querytype": "<sha256>", "returnedtypecode": "<sha256>" }
// Written in the write that counts the send (managed-bindings.js noteAttemptDispatch), so a healthy build writes the file no more often than before.
// Beside it, once a later build looked at the row (build/writer/sent-creates.js):
//   "foundRow": true      the row was there exactly as it was sent. It is a look and no answer, so the read that proves the create compares it again (exactRead)
//   "shownRow": "<sha256>" the row as the maker was shown it, which is what an approval counts for
//   "replaced": { ... }   on the attempt that takes the row over: the create it stands for, back in its place until that take-over is committed
const { FAMILIES, isColumns, selectOf, differencesOf } = require('../contract/sent-create.js');
const { canonicalJson, normalizeGuid } = require('../contract/canonical.js');

// A create of a new root that no answer has acknowledged (a look is none), under an attempt that was marked sending.
const isOpenCreate = (a) => Boolean(FAMILIES[a.family]) && a.phase === 'sending' && a.baseGeneration === null && Boolean(a.expected) && a.expected.baseObservation === null
  && (!a.acknowledgedRoot || a.foundRow === true) && a.savedObservation === null && Boolean(a.sendWindow);

/** Write `sent` (sentCreateOf) down on the attempt whose root it creates; any other request on its way in the attempt's window leaves no mark. */
function noteOn(a, sent) {
  if (sent.family === a.family && sent.id === normalizeGuid(a.root.id) && isOpenCreate(a)) a.sentCreate = sent.columns;
}

/** The binding store's operations on such creates (its `savedCreates()`, null while it holds no attempt), over the store's own `mutate` and refusals (managed-bindings.js). */
function storeOperations({ mutate, requireAttempt, attempts, moved, ended, held }) {
  // One change of the attempt `seen` (openCreates), refused where it moved since it was looked at.
  const change = (seen, apply) => mutate((env, disk) => {
    const a = requireAttempt(env, disk, seen.token);
    const same = isOpenCreate(a) && a.sendWindow.epoch === seen.sendWindow.epoch && canonicalJson(a.sentCreate || null) === canonicalJson(seen.sentCreate || null);
    if (!same) throw moved(`the managed ${a.family} "${a.key}" attempt changed since its row was read; it stays as it is`);
    apply(a, env);
  });
  // A take-over that sent nothing: it was prepared only, or its send window, open from before anything could leave, counts no request that may have been carried out.
  const neverSent = (a) => Boolean(a.replaced) && (a.phase === 'prepared' || (Boolean(a.sendWindow) && a.sendWindow.possible === 0));
  return {
    /** Whether there is anything to look at: an open create, or one under a take-over that sent nothing. */
    waiting: () => attempts().some((a) => neverSent(a) || isOpenCreate(a)),
    /**
     * Put back every create whose take-over ended without a request of its own, whatever ended it (a proof that could not be read, a killed run): what it was approved
     * for may have changed since, and recovering it would compare nothing with what was shown. So it is looked at, and asked for again where it changed.
     */
    putBack() {
      for (const a of attempts().filter(neverSent)) {
        mutate((env, disk) => { const now = requireAttempt(env, disk, a.token); if (neverSent(now)) env.attempts = [...env.attempts.filter((x) => x !== now), now.replaced]; });
        ended(a.token);
        held(a.replaced);
      }
    },
    /** Copies of the attempts whose create left, or may have left, and is neither acknowledged nor committed. */
    openCreates: () => attempts().filter((a) => isOpenCreate(a) && a.sendWindow.possible + a.sendWindow.notStarted > 0),
    /**
     * A fresh read found the row of the create `attempt` (openCreates) exactly as it was sent: this app made it, whatever its answer said. It is then
     * recovered as a create an answer acknowledged: proved, added to its solution, committed as created.
     */
    acknowledgeSavedCreate: (attempt) => change(attempt, (a) => { a.acknowledgedRoot = true; a.foundRow = true; }),
    /** The row of `attempt` as the maker was shown it (a hash), which is what an approval to take it over is given for. */
    noteShownRow: (attempt, shownRow) => change(attempt, (a) => { a.shownRow = shownRow; a.acknowledgedRoot = false; delete a.foundRow; }),
    /** Let go of `attempt`, whose row is there exactly as it was sent and whose entry the spec no longer has. Its hold ends. */
    releaseSavedCreate(attempt) {
      change(attempt, (a, env) => { env.attempts = env.attempts.filter((x) => x !== a); });
      ended(attempt.token);
    },
  };
}

/**
 * The create a take-over of the same row stands for: taken out of `env` and answered, to be kept on the attempt that takes the row over (`replaced`) until that is
 * committed; undefined where the key has none. Called inside the write that prepares that attempt. Anything but a take-over of exactly that row is refused.
 */
function takenOver(env, { family, key, root }, refused) {
  const old = env.attempts.find((a) => a.family === family && a.key === key);
  if (!old) return undefined;
  if (!isOpenCreate(old) || !old.shownRow || normalizeGuid(old.root.id) !== normalizeGuid(root && root.id)) throw refused(`the managed ${family} "${key}" has a create of ${old.root.id} that was never seen done; nothing else is prepared in its place`);
  env.attempts = env.attempts.filter((a) => a !== old);
  return old;
}

/**
 * `client` for the read of both layers that proves a create or a take-over, and whether the saved row it then answers is the one that was looked at. No request more: the read
 * of the saved layer asks for the columns to compare too, and the same answer gives the publication its hash. `matches(row)` decides.
 */
function exactRead(client, { family, root }, names, matches) {
  const saved = `/${FAMILIES[family].set}(${normalizeGuid(root.id)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=`;
  let row = null;
  return {
    client: { get: async (path, ...rest) => {
      const mine = typeof path === 'string' && path.startsWith(saved);
      const res = await client.get(mine ? `${saved}${[...new Set([...path.slice(saved.length).split(','), ...names])].join(',')}` : path, ...rest);
      if (mine) row = res && res.status === 200 ? (typeof res.body === 'string' ? JSON.parse(res.body) : res.body) : null;
      return res;
    } },
    same: () => row !== null && typeof row === 'object' && matches(row),
  };
}
/** exactRead for a create a look found exactly as it was sent (`foundRow`), or null for any other attempt. */
const exactCreate = (client, a) => (a && a.foundRow === true ? exactRead(client, a, selectOf(a.family, a.sentCreate), (row) => !differencesOf(a.family, a.sentCreate, row).length) : null);
/** What is said where it is not the same any more. */
const CHANGED_SINCE = 'it was changed after this build looked at it, so nothing of it is published. Run the same command again: that build shows what changed';

/** What is wrong with the record of a create on the attempt `a` of a file that was read, or null. */
function problemOf({ family, key, root, sentCreate, shownRow, foundRow, acknowledgedRoot, replaced }) {
  if (sentCreate !== undefined && !isColumns(sentCreate)) return 'keeps no record of the columns its create sent';
  if (foundRow !== undefined && (foundRow !== true || acknowledgedRoot !== true || sentCreate === undefined)) return 'says that its row was found without what was sent for it';
  if (replaced !== undefined && !(isOpenCreate(replaced) && replaced.shownRow && replaced.replaced === undefined && replaced.family === family && replaced.key === key && replaced.root.id === root.id)) return 'keeps no create of its own row in its place';
  return shownRow === undefined || (typeof shownRow === 'string' && /^[0-9a-f]{64}$/.test(shownRow)) ? null : 'keeps no hash of the row that was shown';
}

module.exports = { problemOf, noteOn, storeOperations, takenOver, exactRead, exactCreate, CHANGED_SINCE };
