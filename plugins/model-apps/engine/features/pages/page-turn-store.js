'use strict';
// Where a caller keeps its page turn records: one small JSON file per turn id, written once and never replaced, deleted or repaired by this code.
//
// The store is the caller's, not the page's: it says "under this turn id, this complete request was intended for this page" (host/page-turn-intent.js), and the first record
// written for an id wins. Two runs that race to bind one id both read the winner back, so the loser compares against the winner rather than its own wish. A record this code
// cannot read as a complete current one (an earlier format, a hand-edited or truncated file) is left exactly where it is and refused - never overwritten, never taken as "no
// record" - because the attempt that wrote it may have been an unfinished create.
//
// A host that keeps turns elsewhere (a database, its own workspace) passes an adapter with the same two methods; the SDK holds what it returns to the same closed record
// shape, so an adapter cannot widen what a record means.
//   get(turnId)          -> record | null (null ONLY when no record exists)
//   bind(turnId, record) -> the record now held for the id (the caller's, or one that was there first)
// An adapter is only ever called with those arguments. Whether a bind's own write made the record is known for the store made here alone (createdByBind below).
// The store's logic takes its files as a port (`files`: the host's path math, reads and its exclusive write); scripts/host/page-turn-store.js
// binds it to Node's.
const { normalizeTurnId, validateTurnRecord, incompleteRecord } = require('./page-turn-intent.js');

// The folder an app's turns are kept in, inside the app's workspace (the upload passes its --app-dir). The workspace is the caller's own, and nothing else writes here.
const appTurnsDir = (appDir, { files }) => files.join(appDir, '.maker-workspace', 'turns');

// Which answers a store made here gave from a bind whose own exclusive write made the file. The page backend reports an intent refused after its bind saved the record as
// partial, and cannot learn that from the answer: a racing run of the same request writes the same bytes, and finding the file proves nothing about who made it. The
// evidence is a private field each store made here is given before it is frozen (a base constructor that returns the object it is handed lets a subclass add its private
// fields to that very object, prototype and members unchanged). It is not a property: reflection, spreading, structured cloning and an adapter that wraps the store neither
// see nor carry it, and an adapter is called with the contract's two arguments only, so a caller's own store keeps such a refusal at nothing. It is the store's own, never
// module-wide (the engine keeps no module state): what one caller's store wrote says nothing about another's.
class Given { constructor(target) { return target; } }
class BindEvidence extends Given {
  #wrote = new WeakSet();
  static wrote(store, answer) { store.#wrote.add(answer); }
  static has(store, answer) { return store !== null && typeof store === 'object' && #wrote in store && store.#wrote.has(answer); }
}
const createdByBind = (store, answer) => BindEvidence.has(store, answer);

function makeTurnBindingStore(folder, { files, redact }) {
  if (typeof folder !== 'string' || !folder.trim()) throw new TypeError('makeTurnBindingStore needs the folder to keep turn records in');
  const root = files.resolve(folder);
  const fileOf = (turnId) => {
    const id = normalizeTurnId(turnId);
    if (id === undefined) throw new TypeError('a turn record needs a turn id');
    return { id, file: files.join(root, `${id}.json`) };
  };
  function get(turnId) {
    const { id, file } = fileOf(turnId);
    let text;
    try {
      text = files.readText(file);
    } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      throw e;
    }
    let record;
    try {
      record = JSON.parse(text);
    } catch {
      throw incompleteRecord(id, 'it is not valid JSON');
    }
    return validateTurnRecord(record, id);
  }
  function bind(turnId, record) {
    const { id, file } = fileOf(turnId);
    const valid = validateTurnRecord(record, id);
    files.mkdirp(root);
    let made = true;
    try {
      // `exclusive`: created by a hard link from a finished sibling, so the file either appears whole or not at all, and a name that is taken - by a racing run's record or
      // anything else - is never replaced. A file system without hard links fails here (reason 'no-hard-links') rather than lose that promise.
      files.writeSafe(file, redact.text(`${JSON.stringify(valid, null, 2)}\n`), { exclusive: true });
    } catch (e) {
      if (!(e && e.reason === 'exists')) throw e;
      made = false;
    }
    const held = get(id);
    if (!held) throw incompleteRecord(id, 'it vanished right after it was written');
    if (made) BindEvidence.wrote(store, held);
    return held;
  }
  const store = Object.freeze(new BindEvidence({ get, bind, folder: root }));
  return store;
}

const appTurnStore = (appDir, ports) => makeTurnBindingStore(appTurnsDir(appDir, ports), ports);

module.exports = { makeTurnBindingStore, appTurnStore, appTurnsDir, createdByBind };
