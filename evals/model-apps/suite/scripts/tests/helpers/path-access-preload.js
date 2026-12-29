'use strict';
// A `node --require` preload that notes every path the process hands `node:fs` - reads, looks and writes alike, in the sync, callback and
// promise forms, as a first or second argument (a rename's or copy's target) - and writes them, one JSON `[call, path]` a line, to PATH_ACCESS_LOG
// as the process exits; `<call>` is the function's name, and an open that may write is `open for writing`. What a process touched
// on disk, not only what it left: a folder it only listed or a file it only read is in the list too.
// Descriptor calls (read, write, fstat) carry no path and are not noted; the open that made the descriptor is.
const fs = require('node:fs');

const LOG = process.env.PATH_ACCESS_LOG;
const seen = new Set();
const note = (call, value) => {
  if (typeof value === 'string') seen.add(JSON.stringify([call, value]));
  else if (value instanceof URL) seen.add(JSON.stringify([call, value.pathname]));
  else if (Buffer.isBuffer(value)) seen.add(JSON.stringify([call, value.toString('utf8')]));
};
const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = fs.constants;
const mayWrite = (flags) => (typeof flags === 'number' ? (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)) !== 0 : /[wa+]/.test(String(flags || 'r')));
// Only these calls take two paths. For read/write and writeFile, the second argument can be a buffer of arbitrary data
// (including uninitialized bytes for read), not a path.
const TWO_PATHS = /^(?:rename|copyFile|cp|link|symlink)(?:Sync)?$/;
const WITH_PATH = /^(?:access|appendFile|chmod|chown|copyFile|cp|createReadStream|createWriteStream|exists|lchmod|lchown|link|lstat|lutimes|mkdir|mkdtemp|readFile|readdir|readlink|realpath|rename|rm|rmdir|stat|statfs|symlink|truncate|unlink|utimes|writeFile)(?:Sync)?$/;
// The wrapper keeps the original's own properties (realpathSync.native, the promisify.custom of exists / read / write), so code that reaches
// for them finds them.
function wrap(holder, name) {
  const original = holder[name];
  if (typeof original !== 'function' || /^[A-Z]/.test(name)) return;
  const wrapped = function pathNoted(...args) {
    if (/^open/.test(name)) note(mayWrite(args[1]) ? 'open for writing' : name, args[0]);
    else if (WITH_PATH.test(name)) {
      note(name, args[0]);
      if (TWO_PATHS.test(name)) note(name, args[1]);
    }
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
