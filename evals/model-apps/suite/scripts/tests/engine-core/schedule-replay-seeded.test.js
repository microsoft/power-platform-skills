'use strict'; // @test area=engine-core layer=recorded kind=golden
// SCHEDULE REPLAY, SEEDED: the whole lifecycle replayed with every phase HELD — no answer is given until the controller releases it —
// and its completions released in the order of a stored schedule that a seeded chooser once picked among the completions outstanding at
// the same time (helpers/replay-lifecycle.js, set seed1). The same program, under an interleaving the in-order replay never produces:
// each phase must give its recorded merged trace, and every invariant (helpers/replay-trace.js) must hold. A phase that never has two
// completions outstanding at once replays the in-order schedule, held. The checks are in helpers/replay-set-tests.js; the recordings
// are written only by scripts/tests/record-schedule-replays.js.
const { replaySetTests } = require('../helpers/replay-set-tests.js');

replaySetTests('seed1');
