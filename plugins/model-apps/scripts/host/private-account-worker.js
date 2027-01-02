'use strict';
// The thread that makes the private folder of this user's accounts while the build goes on (host/private-account-folder.js BESIDE THE BUILD): the same lock-down by the same code, and a journal in it.
// workerData: { dir, port, signal }. Two messages, the signal raised after each, whatever happened:
//   1  { dir, proof }, { unavailable: reason } where the folder cannot be made private, which is an answer too, or {} where this thread itself failed: whoever needs the folder makes it
//   2  { journal }, null where there is none: whoever needs one makes it, and meets the reason
const { isMainThread, workerData } = require('node:worker_threads');

const or = (otherwise, work) => { try { return work(); } catch { return otherwise; } };

function serve({ dir, port, signal: shared }) {
  const signal = new Int32Array(shared);
  Atomics.store(signal, 1, 1); // begun
  const say = (message) => {
    port.postMessage(message);
    Atomics.add(signal, 0, 1);
    Atomics.notify(signal, 0);
  };
  const made = or({}, () => require('./create-intent-store.js').privateFolder(dir));
  say(made.folder ? { dir: made.folder.dir, proof: made.folder.proof } : { unavailable: made.unavailable });
  say({ journal: or(null, () => made.folder && require('./private-account-folder.js').makeJournal(made.folder)) || null });
}

if (!isMainThread && workerData && workerData.port) serve(workerData);

// The entry file of a thread: it exports nothing.
module.exports = {};
