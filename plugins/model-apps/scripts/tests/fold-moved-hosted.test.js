'use strict'; // @test area=architecture layer=unit kind=guard
// Every module the fold has moved INTO engine/ (scripts/tests/fold-moves/*.json, followed through later moves) loads in the
// hosting worker's realm (engine/tests/helpers/hosted-realm.js: one bundled script, no Node built-ins, no host globals) with the
// same exports Node's require gives, reading nothing outside the realm while it loads. A move that passes on Node can still
// break the hosted bundle: the bundler wraps each module in `function (exports, require, module)`, so a local binding named
// `require`, `module`, `exports`, `__dirname` or `__filename` is refused there, and a load-time read of a host global shows
// up only in that realm.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const fold = require('./helpers/fold-switch.js');
const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');

const PLUGIN = path.resolve(__dirname, '..', '..');
const moved = () => [...new Set([...fold.readMoves().values()].filter((to) => to.startsWith('engine/') && to.endsWith('.js')))].sort();

test('the fold has moved modules into the engine (control: an empty list would hold nothing)', () => {
  assert.ok(moved().length > 0);
});

for (const to of moved()) {
  test(`${to} loads in the hosted realm with Node's exports and touches nothing outside it`, () => {
    assert.ok(fs.existsSync(path.join(PLUGIN, to)), `${to} is where the fold's moves say`);
    const hosted = createHostedRealm({ entries: { moved: to.slice('engine/'.length) } });
    assert.deepStrictEqual(Object.keys(hosted.engine.moved).sort(), Object.keys(require(path.join(PLUGIN, to))).sort());
    assert.deepStrictEqual(hosted.trespass(), []);
  });
}
