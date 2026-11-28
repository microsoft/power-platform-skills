'use strict';
// SCHEDULE REPLAY, THEME DOWNLOADS: the kitchen-sink app downloaded again once a theme is in place for it — without the theme capture,
// with it (palette and header; a header logo; the theme's setting definitions in two pages; a failed second page, which the strict
// download refuses) — each download a phase replayed in both sets (helpers/replay-lifecycle.js THEME_PHASES). Each must give its
// recorded merged trace, request trail and capture, and every invariant must hold. They pin how the older read (which the command line
// keeps for --include-managed) reads and writes a theme, so a change to the route its reads take shows here as a difference; the
// command line's own download is held to the same recordings by schedule-replay-command-line.test.js. The checks are in helpers/replay-set-tests.js;
// the recordings are written only by scripts/tests/record-schedule-replays.js.
const { replaySetTests } = require('./helpers/replay-set-tests.js');

replaySetTests('in-order', { family: 'theme' });
replaySetTests('seed1', { family: 'theme' });