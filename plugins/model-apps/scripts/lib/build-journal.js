'use strict';
// The Node binding of build-journal: the journal's logic is state/build-journal.js (bound for engine/state/), which takes its files,
// clock and warning line as ports; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had.
// The warning goes to the process's stderr, written at the time of the warning so a test that replaces the stream still sees it.
// What the journal is, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createBuildJournal } = require('./state/build-journal.js');

const warn = (text) => process.stderr.write(text);
const nodeJournal = createBuildJournal({ ...nodePorts(), warn });

// `deps.fs` (tests): a caller's own fs. Read as before the split — any value that is not truthy is "none" — and, when given, the
// journal's EVERY file call goes to it (its folder check, its appends, its status), never one step to it and the next to the real disk.
function openJournal(dir, meta = {}, deps = {}) {
  if (!deps.fs) return nodeJournal.openJournal(dir, meta);
  return createBuildJournal({ ...nodePorts({ fs: deps.fs }), warn }).openJournal(dir, meta);
}

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = { openJournal };
