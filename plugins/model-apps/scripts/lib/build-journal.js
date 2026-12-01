'use strict';
// The Node binding of build-journal: the journal's logic is engine/state/build-journal.js, which takes its files,
// clock and warning line as ports; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had.
// The warning goes to the process's stderr, written at the time of the warning so a test that replaces the stream still sees it.
// What the journal is, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createBuildJournal } = require('../../engine/state/build-journal.js');

const warn = (text) => process.stderr.write(text);
// The spread reads every key of the set, so this binding loads every composed adapter when it loads, as it did before the factory
// made its keys lazily: accepted, because the set is handed to the journal's logic whole and narrowing it to the keys that logic
// reads is a change of its own, with its own proof.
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
