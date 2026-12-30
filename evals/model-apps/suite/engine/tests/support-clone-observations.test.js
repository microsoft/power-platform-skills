'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/clone.js must stay the same walk however it allocates: for every case in helpers/clone-observation-cases.js
// (hostile shapes, Proxies, planted prototypes, replaced globals, each bound at, under and over its limit, and the callers' own
// option shapes and routes), what the copy returns or throws, every trap / getter / replaced global it reaches in order, how
// many exceptions it throws (caught ones included), what `unread` is told and what the caller's sets hold afterwards must equal
// fixtures/support-clone-observations.golden.json, which was recorded from the copy before it was changed to allocate less
// (helpers/clone-observations.js says how to record it again). The cases plant only what each one names, so this holds the walk
// on the runtime's own intrinsics plus those plants. It is not a claim over every mutation of the runtime: a frame-rewriting
// setter on Array.prototype[0], or an Object.freeze wrapped before the module loads, can tell the two copies apart (clone.js `look`).

const test = require('node:test');
const assert = require('node:assert/strict');
const golden = require('./fixtures/support-clone-observations.golden.json');
const { observe } = require('./helpers/clone-observations.js');
const { CASES, pluginModules } = require('./helpers/clone-observation-cases.js');

const modules = pluginModules();

test('the golden file holds exactly the cases there are, by name', () => {
  assert.deepEqual(CASES.map((kase) => kase.name), Object.keys(golden));
});

for (const kase of CASES) {
  test(`observed as recorded: ${kase.name}`, async () => {
    assert.deepEqual(await observe(kase, modules), golden[kase.name]);
  });
}
