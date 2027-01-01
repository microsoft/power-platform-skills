'use strict'; // @test area=build layer=root kind=behaviour
// REAL BUNDLE: whatever happens to one publish of a build - refused, throttled, answered with an error under a success status, its answer lost before or after it ran - nothing the build saved stays
// unpublished behind a success. Each case is one build through the real entry over the lifecycle organisation (helpers/publish-fault-world.js): every
// request the organisation applied goes into a ledger of what is saved and what a later PublishXml made live (helpers/publish-ledger.js), and then
//   - a build that ends well leaves nothing pending, or its warnings name each thing that is;
//   - a build that stops names each pending thing it changed in its warnings or its failure;
//   - the next healthy build publishes the rest, and leaves nothing pending;
//   - no app publish goes out while a component the app is to hold is missing.
// The cases of the rebuild share one organisation, as a maker's repeated builds do; each starts from a healthy build and edits every kind of item.
const test = require('node:test');
const assert = require('node:assert/strict');
const { publishFaultWorld, PUBLISH_FAULTS } = require('../helpers/publish-fault-world.js');

const names = (scopes, ...kinds) => kinds.every((kind) => scopes.some((s) => s.startsWith(`${kind}:`)));
const only = (scopes, kind) => scopes.length > 0 && scopes.every((s) => s.startsWith(`${kind}:`));
// The publish to spoil, once: the first one `which` picks.
const once = (which, fault) => { let done = false; return (scopes) => (!done && which(scopes) ? (done = true, fault) : null); };

const TABLES = (scopes) => only(scopes, 'table') && scopes.length > 1; // the tables' one publish before the app
const PAGE = (scopes) => only(scopes, 'page');
const APP = (scopes) => only(scopes, 'app');
const TOGETHER = (scopes) => names(scopes, 'table', 'app'); // the last publish: the tables and the app in one request
const DASHBOARD = (scopes) => only(scopes, 'dashboard');
const WEB_RESOURCE = (scopes) => only(scopes, 'webresource');

function checkBuild(world, run, components) {
  assert.ok(run.publishes.some((p) => p.fault), `the publish to spoil was sent (${run.publishes.map((p) => p.scopes.join('+')).join(' | ')})`);
  for (const scope of run.pending) {
    const called = world.ledger.names(scope).filter(Boolean);
    assert.ok(called.some((name) => run.unfinished.includes(name)), `exit ${run.exit}: ${scope} is saved and not published, and the build names none of ${called.join(', ')}:\n${run.unfinished}`);
  }
  for (const p of run.publishes) if (components && p.scopes.some((s) => s.startsWith('app:'))) assert.deepEqual(components.filter((c) => !p.componentsBefore.includes(c)), [], 'the app is published with a component missing');
}
function checkHealthy(world, run, components, label) {
  assert.equal(run.exit, 0, `${label}: ${run.thrown?.message || run.payload?.error || run.stderr}`);
  // But for the solution's creation record: a stop after which nothing may be sent leaves it saved and says so (checkBuild), and a build that creates
  // nothing itself sends nothing for it. What it then lacks counts as not known (engine/build/writer/creation-record.js).
  const owed = run.pending.filter((scope) => !world.ledger.names(scope).some((name) => /_buildrecord_/.test(String(name))));
  assert.deepEqual(owed, [], `${label}: everything saved is published`);
  if (components) assert.deepEqual(world.components().filter((c) => /^(26|59|60):[^-]+$/.test(c)), components, `${label}: the app holds what it held`);
}
const held = (world) => world.components().filter((c) => /^(26|59|60):[^-]+$/.test(c));

const REBUILD = [
  ['the tables before the app', TABLES, 'refused'],
  ['the tables before the app', TABLES, 'lost before it ran'],
  ['the tables before the app', TABLES, 'an error under HTTP 200'],
  ['the app', APP, 'an error under HTTP 200'],
  ['the tables and the app together', TOGETHER, 'an error under HTTP 200'],
  ['the page', PAGE, 'throttled'],
  ['the page', PAGE, 'an error under HTTP 200'],
  ['the page', PAGE, 'lost after it ran'],
  ['the app', APP, 'lost before it ran'],
  ['the tables and the app together', TOGETHER, 'refused'],
  ['the tables and the app together', TOGETHER, 'lost before it ran'],
];
test('REAL BUNDLE: a rebuild with one publish spoiled publishes everything it saved or names what is not live, and the next build finishes it', async (t) => {
  const world = await publishFaultWorld(t);
  checkHealthy(world, await world.build(), null, 'the first build');
  const components = held(world);
  assert.ok(components.length >= 8, `the app holds its views, chart and forms (${components.join(', ')})`);
  for (const [label, which, how] of REBUILD) {
    await t.test(`${label}, ${how}`, async () => {
      world.revise();
      const run = await world.build({ publish: once(which, PUBLISH_FAULTS[how]) });
      checkBuild(world, run, components);
      if (how === 'an error under HTTP 200') {
        assert.equal(run.thrown?.code, 'publish-owed', run.unfinished);
        assert.ok(run.publishes.at(-1).fault, 'nothing is published after the contradictory answer');
      }
      checkHealthy(world, await world.build(), components, 'the next build');
    });
  }
});

for (const [label, which, how] of [
  ['the dashboard', DASHBOARD, 'refused'],
  ['a web resource', WEB_RESOURCE, 'lost before it ran'],
  ['the new app', APP, 'lost before it ran'],
  ['the new app', APP, 'an error under HTTP 200'],
]) {
  test(`REAL BUNDLE: a first build with one publish spoiled publishes everything it saved or names what is not live, and the next build finishes it - ${label}, ${how}`, async (t) => {
    const world = await publishFaultWorld(t);
    const run = await world.build({ publish: once(which, PUBLISH_FAULTS[how]) });
    checkBuild(world, run, null);
    if (how === 'an error under HTTP 200') {
      assert.equal(run.thrown?.code, 'publish-owed', run.unfinished);
      assert.ok(run.publishes.at(-1).fault, 'nothing is published after the contradictory answer');
    }
    checkHealthy(world, await world.build(), null, 'the next build');
  });
}
