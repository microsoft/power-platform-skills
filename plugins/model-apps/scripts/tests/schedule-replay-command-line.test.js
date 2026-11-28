'use strict';
// SCHEDULE REPLAY, THE COMMAND LINE'S OWN DOWNLOAD: the stored schedules of the lifecycle and of the theme downloads, replayed with the
// command line's download as a maker runs it (app.read through the Node host), in both sets — the held one included — against the
// recordings of the older read. Each phase must give the recorded trace but for the one difference inside the download's hidden staging
// folder that helpers/replay-set-tests.js names and pins, its invariants must hold, and its requests and capture must be the recorded
// ones. The other schedule-replay tests replay the older read itself (the command line keeps it for --include-managed).
const { replaySetTests } = require('./helpers/replay-set-tests.js');

replaySetTests('in-order', { route: 'command line' });
replaySetTests('seed1', { route: 'command line' });
replaySetTests('in-order', { family: 'theme', route: 'command line' });
replaySetTests('seed1', { family: 'theme', route: 'command line' });
