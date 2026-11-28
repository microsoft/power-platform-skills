'use strict';
// The fixture's operations: `outer` runs `inner` (another operation) inside its own work; `makeReader` returns a reader of its own code,
// and `check` reads through whichever reader it is given.
const util = require('./util.js');

async function outer(label) {
  util.used(1, 2);
  await inner();
  return label;
}

async function inner() {
  await null;
  return util.innerOnly();
}

function makeReader() {
  return { get: () => util.madeOnly() };
}

async function check(read) {
  return read.get();
}

module.exports = { outer, inner, makeReader, check };
