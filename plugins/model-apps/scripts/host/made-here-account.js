'use strict';
// This user's own account, on this machine, of the pages and apps a build of theirs sent the create of, by environment, app and id
// (engine/state/page-ownership-records.js, THE SECOND PROOF). A workspace folder can come from anybody, so what it says of itself is no proof; this is kept
// outside it, in the user's private folder, beside the account of first builds (private-account-folder.js). Nothing in it is ever changed or removed.
//
// A run that makes something has one file there, made-here.<n>.jsonl, a note a line, each on the disk before the create it is of is sent:
//   {"environment":"<sha256 of the origin>","app":"contoso_orders","id":"77777777-7777-4777-8777-777777777777"}
// The file's own access list is read back once, while it is empty; each note after that goes into the very file that was checked. A line a stopped run left half written is no note.
const fs = require('node:fs');
const path = require('node:path');
const accounts = require('./private-account-folder.js');

const MEMBERS = ['environment', 'app', 'id'];
const keyOf = (identity) => JSON.stringify(MEMBERS.map((member) => identity[member]));

// dir -> the notes in it, each with the file that holds it, read once: a teardown asks of every record in a workspace, which may hold 65,536. One another process adds later is not seen, which vouches
// for less, never for more.
const known = new Map();
function notes() {
  const dir = accounts.folderPath();
  if (!known.has(dir)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const found = new Map();
    for (const name of names.filter((n) => accounts.JOURNAL.test(n))) {
      for (const line of fs.readFileSync(path.join(dir, name), 'utf8').split('\n').slice(0, -1)) {
        let note;
        try { note = JSON.parse(line); } catch { continue; }
        if (note && MEMBERS.every((member) => typeof note[member] === 'string')) found.set(keyOf(note), path.join(dir, name));
      }
    }
    known.set(dir, found);
  }
  return known.get(dir);
}

/** The note of `identity`, or null when there is none: a note whose file is gone is gone with it. Throws when that is not known. */
function read(identity) {
  const file = notes().get(keyOf(identity));
  return file && fs.existsSync(file) ? identity : null;
}

/** Notes `identity`, on the disk when this returns; one that is noted stays as it is. Throws when it could not be. */
function keep(identity) {
  if (read(identity)) return;
  const journal = accounts.journal();
  const { marksOf, notTheFile } = require('./create-intent-store.js');
  // By its name, never made here (`r+`), and only as the very file whose access list was read back, with nothing in it but this run's notes.
  const fd = fs.openSync(journal.file, 'r+');
  try {
    const now = fs.fstatSync(fd, { bigint: true });
    if (notTheFile(now, journal.marks) || now.size !== journal.marks.size) throw new Error('the journal is not the file that was made');
    const line = Buffer.from(`${JSON.stringify(identity)}\n`, 'utf8');
    for (let at = 0; at < line.length;) at += fs.writeSync(fd, line, at, line.length - at, Number(now.size) + at);
    fs.fsyncSync(fd);
    journal.marks = marksOf(() => fs.fstatSync(fd, { bigint: true }));
  } finally {
    fs.closeSync(fd);
  }
  notes().set(keyOf(identity), journal.file);
}

/** This build will make an app or a page: what its first note needs is made ready while it goes on. */
const expect = () => accounts.prepare();

/** Whether a build of this user sent the create of this app, for a caller that has not handed the records this account (the build's preflight). */
function appMadeHere(app, id, environment) {
  const records = require('./page-ownership-records.js');
  records.useAccount(() => module.exports);
  return records.appMadeHere(app, id, environment);
}

module.exports = { read, keep, expect, appMadeHere };
