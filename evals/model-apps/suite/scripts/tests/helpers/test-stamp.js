'use strict';
// The stamp on line 1 of a test file (AGENTS.md "Test stamps"): the labels it may carry and the one parser that reads it. Two readers need it:
// the stamp guard and the test map (test-stamps.js, beside this file), and the runner's selection of the files to run by stamp (test-select.js,
// scripts/run-tests.js). It is a file of its own rather than part of test-stamps.js because that helper finds the test files through
// run-tests.js: the runner requiring it back would be a require cycle, in which one of the two sees the other's exports still empty. It is pure (the caller
// reads the file and passes its text), so it reaches no I/O.

const LABELS = Object.freeze({
  area: Object.freeze(['architecture', 'build', 'cli', 'download', 'engine-core', 'features', 'gates', 'genpage', 'hosts', 'skills', 'support', 'teardown']),
  layer: Object.freeze(['unit', 'root', 'entry', 'recorded']),
  kind: Object.freeze(['behaviour', 'golden', 'guard', 'pin', 'transition']),
});
const KEYS = Object.keys(LABELS);

// Line 1 is the stamp, after the `'use strict';` directive or alone (a comment before the directive keeps it a directive):
//   'use strict'; // @test area=build layer=root kind=behaviour
//   // @test area=build layer=root kind=behaviour
const STAMP = /^(?:'use strict';[ \t]*)?\/\/ @test area=(\S+) layer=(\S+) kind=(\S+)[ \t]*$/;
const TEMPLATE = `'use strict'; // @test ${KEYS.map((k) => `${k}=<${LABELS[k].join('|')}>`).join(' ')}`;

// { stamp: { area, layer, kind } } for a valid stamp, { problem } for a line 1 that tries to be one and is not, {} for none.
function readStamp(text) {
  const first = String(text).split('\n', 1)[0].replace(/\r$/, '');
  if (!first.includes('@test')) return {};
  const m = STAMP.exec(first);
  if (!m) return { problem: `line 1 is not a stamp of the form: ${TEMPLATE}` };
  const stamp = { area: m[1], layer: m[2], kind: m[3] };
  const bad = KEYS.filter((k) => !LABELS[k].includes(stamp[k]));
  if (bad.length) return { problem: bad.map((k) => `${k}=${stamp[k]} is not one of ${LABELS[k].join(', ')}`).join('; ') };
  return { stamp };
}

module.exports = { LABELS, KEYS, TEMPLATE, readStamp };
