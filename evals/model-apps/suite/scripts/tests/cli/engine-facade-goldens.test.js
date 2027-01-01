'use strict'; // @test area=cli layer=recorded kind=golden
// Pins what the CLIs routed through the engine facade print, byte for byte, over an offline corpus (helpers/cli-characterization.js).
//
// The goldens golden/facade-*.json were written by the CLIs BEFORE they became thin shims over engine.run, so this is the proof
// that the facade changes no stdout, stderr, exit status or written file. Regenerate (only for an intended change) with
// UPDATE_GOLDENS=1.
require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { assertGolden } = require('../helpers/golden.js');
const { characterize, VARIANTS } = require('../helpers/cli-characterization.js');

test('the facade CLIs print exactly what they printed before they were re-pointed (offline corpus)', { timeout: 15 * 60 * 1000 }, async () => {
  const { results, corpusUnchanged, corpusSize } = await characterize(makeTempDir('facade-goldens-'));
  assert.ok(corpusSize >= 40, `the corpus holds every committed App Spec and the invalid mutations (got ${corpusSize})`);
  assert.ok(corpusUnchanged, 'no CLI wrote next to the spec it read');
  for (const variant of Object.keys(VARIANTS)) {
    assertGolden(`facade-${variant}.json`, JSON.stringify(results[variant], null, 2) + '\n');
  }
});
