'use strict'; // @test area=engine-core layer=recorded kind=golden
// SCHEDULE REPLAY, IN ORDER (EAGER — A DIAGNOSTIC): the whole lifecycle (helpers/lifecycle-harness.js, the real vendored SDK over the
// stateful fake Dataverse) replayed under the completion controller (helpers/schedule-replay.js), every request answered as soon as it
// is asked, as the lifecycle trail test runs it. Each phase must give its recorded merged trace — every request, answer, file write,
// ownership record, lock and printed line, in program order (helpers/replay-trace.js) — and match the request trail
// lifecycle-trail-golden-real-bundle.test.js pins (compared as that test compares it). An eager replay's history follows real promise
// turns, so it is not evidence that a change is order-neutral (the held set, schedule-replay-seeded.test.js, is). The checks are in
// helpers/replay-set-tests.js; the recordings are written only by scripts/tests/record-schedule-replays.js.
const { replaySetTests } = require('../helpers/replay-set-tests.js');

replaySetTests('in-order');
