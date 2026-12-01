'use strict';
// The Node binding of build-journal: the journal's logic is state/build-journal.js (bound for engine/state/), which takes its files,
// clock and warning line as ports; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had.
// The warning goes to the process's stderr, written at the time of the warning so a test that replaces the stream still sees it.
// What the journal is, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createBuildJournal } = require('./state/build-journal.js');

module.exports = createBuildJournal({ ...nodePorts(), warn: (text) => process.stderr.write(text) });
