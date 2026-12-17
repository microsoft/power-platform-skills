'use strict';
// A `node --require` preload that notes every path the process hands `node:fs` - reads, looks and writes alike, in the sync, callback and
// promise forms, as a first or second argument (a rename's or copy's target) - and writes them, one per line, to PATH_ACCESS_LOG as the
// process exits. What a process touched on disk, not only what it left: a folder it only listed or a file it only read is in the list too.
// Descriptor calls (read, write, fstat) carry no path and are not noted; the open that made the descriptor is.
const fs = require('node:fs');

const LOG = process.env.PATH_ACCESS_LOG;
const seen = new Set();
const note = (value) => {
  if (typeof value === 'string') seen.add(value);
  else if (value instanceof URL) seen.add(value.pathname);
  else if (Buffer.isBuffer(value)) seen.add(value.toString('utf8'));
};
// The wrapper keeps the original's own properties (realpathSync.native, the promisify.custom of exists / read / write), so code that reaches
// for them finds them.
function wrap(holder, name) {
  const original = holder[name];
  if (typeof original !== 'function' || /^[A-Z]/.test(name)) return;
  const wrapped = function pathNoted(...args) {
    note(args[0]);
    note(args[1]);
    return original.apply(this, args);
  };
  for (const key of Reflect.ownKeys(original)) {
    if (key === 'length' || key === 'name' || key === 'prototype') continue;
    Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(original, key));
  }
  holder[name] = wrapped;
}

if (LOG) {
  const { writeFileSync } = fs;
  for (const name of Object.keys(fs.promises)) wrap(fs.promises, name);
  for (const name of Object.keys(fs)) if (name !== 'promises') wrap(fs, name);
  process.on('exit', () => writeFileSync(LOG, [...seen].map((p) => `${p}\n`).join('')));
}
