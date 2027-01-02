'use strict';
// The one private folder of this user's two accounts on this machine: of the first builds of apps (first-build-account.js) and of what their builds made (made-here-account.js). It is made and
// locked down once for both, by create-intent-store.js privateFolder (host/private-folder.js), and holds the second account's journal of this run: one file, whose own list is read back
// while it is empty and into which each note is then written. So a build starts a fixed number of programs for all it notes, not one for each page.
//
// BESIDE THE BUILD (Windows). Those programs take some tenths of a second - with Windows PowerShell, where the profile's folder needs it, a second and more - and the first note must be on the disk before
// its create is sent. So a build that will make an app says so as soon as it knows (`prepare`), and the same work, by the same synchronous code, is done in a thread of its own
// (private-account-worker.js) while the tables are made. Whoever needs the folder waits for that thread; where none can be had, it is done here, as it is anywhere but on Windows, where it costs nothing.
// What the thread answers is taken on the word of this process's own thread, and no further: the folder's identity is compared again at every later check of a file in it
// (reopenPrivateFolder), and the journal is opened by its name only as the very file that was read back (notTheFile).
const fs = require('node:fs');
const path = require('node:path');
const { configRoot } = require('./config-root.js');
const store = () => require('./create-intent-store.js');

// The records of both accounts are told apart by their names: `<sha256>.json` and `made-here.<n>.jsonl`.
const folderPath = () => path.join(configRoot(), 'model-apps', 'first-build');
const JOURNAL = /^made-here\.(\d+)\.jsonl$/;
// Long past every bound of the lock-down's own steps (private-folder.js, windows-access-helper.js): a thread that is not done then is not waited for any more.
const THREAD_MS = 3 * 60 * 1000;
// A thread that has not begun by then never will (a file loaded into every thread of the process can fail there first). Its end is heard while the build goes on (`gone`); this bound is for a thread that
// ends while this one waits, and hears nothing.
const START_MS = 5000;
// Every wait here is counted on the process's own clock, which only runs forward. This thread sleeps while it waits, so nothing else could end a wait for a thread that is gone: counted on the
// computer's clock, one set back meanwhile, or standing still, would make it last.
const { performance } = require('node:perf_hooks');
// How long a wait stays unsaid (windows-access-helper.js NOTICE has the same; its thread's own words would come only after this wait).
const NOTICE_MS = 5000;
const NOTICE = 'Still working: waiting for Windows to make a private folder yours alone. This can take a minute or two on a new or busy machine.\n';
// A run that ends before it noted anything waits this long for the thread, to remove the empty journal.
const LEAVING_MS = 3000;

/** A new, empty journal in `folder`, its access list read back: `{ file, marks }`. Numbered, so that two runs at once have one each. */
function makeJournal(folder) {
  let last = Math.max(0, ...fs.readdirSync(folder.dir).map((name) => Number((JOURNAL.exec(name) || [0, 0])[1])));
  for (;;) {
    last += 1;
    const file = path.join(folder.dir, `made-here.${last}.jsonl`);
    let fd;
    try {
      fd = fs.openSync(file, 'wx', 0o600);
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      throw e;
    }
    try {
      folder.verifyFile(file, fd);
      const marks = store().marksOf(() => fs.fstatSync(fd, { bigint: true }));
      if (!marks) throw new Error('the journal\'s file identity could not be read');
      return { file, marks };
    } finally {
      fs.closeSync(fd);
    }
  }
}

// dir -> { thread?, folder?, journal? }: what this process has of it.
const states = new Map();
const stateOf = (dir) => { if (!states.has(dir)) states.set(dir, {}); return states.get(dir); };

/** Starts the folder's lock-down and a journal in it, for a build that will note something, and returns at once. Nothing to wait for anywhere but on Windows. */
function prepare({ platform = process.platform } = {}) {
  const dir = folderPath();
  const state = stateOf(dir);
  if (platform !== 'win32' || state.thread || state.folder) return;
  const { Worker, MessageChannel } = require('node:worker_threads');
  const { port1, port2 } = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(8));
  let worker;
  try {
    // stderr is this thread's to write (waitFor).
    worker = new Worker(path.join(__dirname, 'private-account-worker.js'), { workerData: { dir, port: port2, signal: signal.buffer }, transferList: [port2], stderr: true });
  } catch {
    port1.close();
    return;
  }
  worker.unref();
  port1.unref();
  worker.on('error', () => {});
  worker.on('exit', () => { if (state.thread && state.thread.port === port1) state.thread.gone = true; });
  state.thread = { port: port1, signal, taken: [], started: performance.now() };
  if (!leaving) { leaving = true; process.once('exit', leave); }
}

// Waits until the thread has said `count` things (it counts them in the signal's first place), and answers the last; null when that is not so in time, or it has not begun (the second place).
function waitFor(thread, count, ms) {
  const { receiveMessageOnPort } = require('node:worker_threads');
  const began = performance.now();
  let said = false;
  for (let seen = Atomics.load(thread.signal, 0); seen < count; seen = Atomics.load(thread.signal, 0)) {
    const waited = performance.now() - began;
    const begun = Atomics.load(thread.signal, 1) === 1;
    // Counted from the thread's own start: a build that comes for it later has waited by then.
    const starting = began + waited - thread.started;
    if (waited >= ms || thread.gone || (!begun && starting >= START_MS)) return null;
    if (!said && waited >= NOTICE_MS) { said = true; process.stderr.write(NOTICE); }
    Atomics.wait(thread.signal, 0, seen, Math.max(1, Math.min(ms - waited, begun ? ms : START_MS - starting, said ? ms : NOTICE_MS - waited)));
  }
  while (thread.taken.length < count) thread.taken.push(receiveMessageOnPort(thread.port).message);
  return thread.taken[count - 1];
}
// Takes the folder the thread made, once; and the journal, once.
function takeFolder(state, ms = THREAD_MS) {
  if (!state.thread || state.folder) return;
  const answer = waitFor(state.thread, 1, ms);
  if (answer && answer.unavailable) state.folder = { unavailable: answer.unavailable };
  else if (answer && answer.proof) state.folder = { folder: require('./private-folder.js').reopenPrivateFolder(answer.dir, answer.proof) };
  else {
    // What ended this thread before it began can end the one that asks Windows PowerShell too, each time it is started: that one is waited for shortly then, not a minute and more.
    if (state.thread.gone && Atomics.load(state.thread.signal, 1) !== 1) require('./windows-access-helper.js').threadEnded();
    dropThread(state);
  }
}
function takeJournal(state, ms = THREAD_MS) {
  takeFolder(state, ms);
  if (!state.thread) return;
  const answer = waitFor(state.thread, 2, ms);
  state.journal = (answer && answer.journal) || null;
  dropThread(state);
}
const dropThread = (state) => { state.thread.port.close(); state.thread = null; };

/** The folder, made the user's alone once for this process: as create-intent-store.js privateFolder answers it. */
function folder() {
  const dir = folderPath();
  const state = stateOf(dir);
  takeFolder(state);
  if (!state.folder) state.folder = store().privateFolder(dir);
  return state.folder;
}

/** This run's journal, `{ file, marks }`; the caller keeps `marks` at what it wrote last. Throws when there can be none. */
function journal() {
  const made = folder();
  if (!made.folder) throw new Error(made.unavailable);
  const state = stateOf(folderPath());
  takeJournal(state);
  if (!state.journal) state.journal = makeJournal(made.folder);
  state.journal.used = true;
  return state.journal;
}

// A journal made ahead and never used is removed as the run ends: only the empty file the thread made, and only while the name is still that file.
let leaving = false;
function leave() {
  for (const state of states.values()) {
    try {
      takeJournal(state, LEAVING_MS);
      if (!state.journal || state.journal.used) continue;
      const { file, marks } = state.journal;
      if (!store().notTheFile(fs.lstatSync(file, { bigint: true }), marks) && fs.lstatSync(file).size === 0) fs.unlinkSync(file);
    } catch { /* an empty journal says nothing */ }
  }
}

module.exports = { folderPath, folder, journal, makeJournal, prepare, JOURNAL };
