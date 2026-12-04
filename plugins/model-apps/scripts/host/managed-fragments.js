'use strict';
// The Node binding of the managed download's fragments file: its logic is engine/managed/managed-fragments.js, which takes its I/O
// as ports; this file hands it the Node ones so every caller keeps the API it had. What the file is, and why it is made the way it is,
// is said there.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { assertSafeOutputDir } = require('../lib/safe-fs.js');
const { redactFileData } = require('../lib/output-redaction.js');
const { createExclusiveFile } = require('../lib/exclusive-file.js');
const { FRAGMENTS_KIND, FRAGMENTS_FORMAT, createManagedFragments, fragmentsText, stubWebResource, stubPersona } = require('../../engine/managed/managed-fragments.js');

// Taken when this module loads and found when called, as the module took and found them before it moved: the folder guard and the
// output guard are the functions read at load (a later replacement of safe-fs.js's or output-redaction.js's export is not seen); the
// `fs`, `path` and `crypto` members, and the global Date, are read at each call (a test's `t.mock.method(fs, 'openSync')` or mocked
// timers are). Each is handed as an arrow that calls the function bare, as the module called it. `joinResolved` reads path.join
// before path.resolve, and the clock makes a zero-argument Date, as the module did (`path.join(path.resolve(out), ...)`, `new Date()`).
const { settleFragments } = createManagedFragments({
  files: {
    joinResolved: (base, ...parts) => path.join(path.resolve(base), ...parts),
    join: (...parts) => path.join(...parts),
    safeDir: (dir, options) => assertSafeOutputDir(dir, options),
    createNew: (file, text) => createExclusiveFile(fs, file, text, (data) => redactFileData(data)),
  },
  clock: { now: () => new Date().getTime() },
  entropy: { bytes: (n) => crypto.randomBytes(n) },
});

// One object literal of names, in the order the module had before it moved: Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape. settleFragments stays a writable data property: a test preload replaces it
// (scripts/tests/helpers/fragments-name-preload.js) before download-model-app.js takes it.
module.exports = {
  FRAGMENTS_KIND,
  FRAGMENTS_FORMAT,
  settleFragments,
  fragmentsText,
  stubWebResource,
  stubPersona,
};
