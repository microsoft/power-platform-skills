'use strict'; // @test area=architecture layer=unit kind=guard
// The fold's ship gate. While FOLD_IN_PROGRESS is true the ratchets may pass when a number got better, recordings compare with
// moved provenance paths renamed, and generated documents are not compared (helpers/fold-switch.js). That is only safe while
// units are still moving modules, and the moves they record (scripts/tests/fold-moves/) are what the relaxed checks read. So
// the switch and the records live and die together: the last unit turns the switch off and deletes the records in one change,
// and a switch left on after the records are gone (or records left behind with the switch off) fails here instead of
// shipping a plugin whose guards are quietly relaxed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fold = require('./helpers/fold-switch.js');

test('the fold switch is on exactly while the fold\'s move records exist', () => {
  assert.equal(fold.FOLD_IN_PROGRESS, fs.existsSync(fold.MOVES_DIR), `FOLD_IN_PROGRESS is ${fold.FOLD_IN_PROGRESS} but ${fold.MOVES_DIR} ${fs.existsSync(fold.MOVES_DIR) ? 'exists' : 'does not exist'}`);
});
