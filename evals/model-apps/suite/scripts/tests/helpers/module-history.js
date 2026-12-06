'use strict';
// Where a module that moved while the writer was folded into engine/ lives now. Records made at an older commit (captures, goldens,
// route oracle recordings, base-commit extractions) keep the paths that commit had; the tests that hold today's tree to them translate
// on this side, through the frozen table in scripts/tests/fixtures/module-history.json:
//   { "moves":  { "scripts/lib/a.js": "engine/x/a.js", … },          old path -> where that module is now
//     "splits": { "scripts/host/b.js": "scripts/lib/b.js", … } }     each path of a module cut into parts -> the file it was cut from
// The table is history, not a rule: nothing writes it, and a module moved from now on needs no entry (its readers name it where it is).
const HISTORY = require('../fixtures/module-history.json');

let moves;
let splits;

/** Every recorded move, old plugin-relative path -> where that module is now. @returns {Map<string, string>} */
function readMoves() {
  if (!moves) moves = new Map(Object.entries(HISTORY.moves));
  return moves;
}

/** Every path of a module cut into parts (its source, its products) -> the source it was cut from. @returns {Map<string, string>} */
function readSplits() {
  if (!splits) splits = new Map(Object.entries(HISTORY.splits));
  return splits;
}

/** Where a module a record names by an older path is now: its recorded move, or the path itself. */
function currentPath(rel, table = readMoves()) {
  return table.get(rel) || rel;
}

module.exports = { readMoves, readSplits, currentPath };
