'use strict'; // @test area=build layer=root kind=behaviour
// REAL BUNDLE: a build adds a view to its app with one change set, and the answer to it proves nothing: an envelope that is not what it says, or a
// refusal that is cut (helpers/publish-fault-world.js PIN_ANSWERS). The SDK reads each as unknown. Where the change
// set did not run, the build tries one repair and, that one answered the same way, stops before the app is published: an app publish with the view
// missing would be a partial publish. The next healthy build adds the view and publishes the app. Where the change set did run, the build reads the
// app's components, says so once, sends nothing again and publishes the app with the view in it. A refusal that is whole, its body in chunks or not,
// is a plain no: the build adds the view without the pin, warns that the app's version is not confirmed, and publishes the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { publishFaultWorld, PIN_ANSWERS, PIN_REFUSALS, PIN_CONTRADICTED } = require('../helpers/publish-fault-world.js');

const VIEW = 'My Open Tasks';
const COMPONENT = `26:${VIEW}`;
const appPublishes = (run) => run.publishes.filter((p) => p.scopes.some((s) => s.startsWith('app:')));

test('REAL BUNDLE: no answer that proves nothing about the app\'s components lets the app be published without one of them', async (t) => {
  const world = await publishFaultWorld(t);
  assert.equal((await world.build()).exit, 0, 'the first build');
  await world.deleteView(VIEW);
  for (const [label, answer] of Object.entries(PIN_ANSWERS)) {
    await t.test(`not run, answered with ${label}: the build stops before the app is published`, async () => {
      const run = await world.build({ pin: { applied: false, answer } });
      assert.equal(run.exit, 1);
      assert.equal(run.thrown && run.thrown.code, 'APP_PIN_UNCONFIRMED');
      assert.match(run.unfinished, /App Kitchen Sink: the build could not confirm all intended app components\. App publication and the remaining steps were withheld\./);
      assert.equal(run.pins, 2, 'the change set and one repair');
      assert.ok(!world.components().includes(COMPONENT), 'the view is not in the app');
      assert.deepEqual(appPublishes(run), [], 'and the app is not published');
    });
  }
  await t.test('not run, answered with its refusal under HTTP 503: the change set is not sent again, and the app is not published', async () => {
    const run = await world.build({ pin: { applied: false, answer: PIN_CONTRADICTED } });
    assert.equal(run.exit, 1);
    assert.equal(run.thrown && run.thrown.code, 'APP_PIN_UNCONFIRMED');
    assert.equal(run.pins, 1, 'one change set');
    assert.ok(!world.components().includes(COMPONENT), 'the view is not added another way either');
    assert.deepEqual(appPublishes(run), []);
  });
  await t.test('the next healthy build adds the view and publishes the app with it', async () => {
    const run = await world.build();
    assert.equal(run.exit, 0, run.thrown && run.thrown.message);
    assert.ok(appPublishes(run).length > 0);
    for (const p of appPublishes(run)) assert.ok(p.componentsBefore.includes(COMPONENT), 'every publish of the app finds the view in it');
    assert.deepEqual(run.pending, []);
  });
  for (const [label, answer] of Object.entries(PIN_REFUSALS)) {
    await t.test(`not run, answered with ${label}: the view is added without the pin, and the app is published with it`, async () => {
      await world.deleteView(VIEW);
      const run = await world.build({ pin: { applied: false, answer } });
      assert.equal(run.exit, 0, run.thrown && run.thrown.message);
      assert.equal(run.pins, 1, 'one change set');
      assert.equal(run.plainAdds.length, 1, 'one plain AddAppComponents');
      const [{ savedqueryid }] = world.org.find('savedqueries', (v) => v.name === VIEW);
      assert.ok(run.plainAdds[0].Components.some((component) => component.savedqueryid === savedqueryid), 'the plain add names the missing view');
      assert.match(run.unfinished, /APP_PIN_TOKEN_UNCONFIRMED \(guardRefused\).*was refused at its guard \(HTTP 403\) and rolled back/);
      assert.ok(appPublishes(run).length > 0);
      for (const p of appPublishes(run)) assert.ok(p.componentsBefore.includes(COMPONENT), 'every publish of the app finds the view in it');
      assert.deepEqual(run.pending, []);
    });
  }
  await t.test('both pin requests refused: the app is published but the warning names the missing view', async () => {
    await world.deleteView(VIEW);
    const run = await world.build({
      pin: { applied: false, answer: PIN_REFUSALS['a refusal'] },
      plainAdd: { applied: false, answer: { statusCode: 403, headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"0x80040220","message":"Principal user is missing privilege."}}' } },
    });
    assert.equal(run.exit, 0, run.thrown && run.thrown.message);
    assert.equal(run.pins, 1, 'one guarded add');
    assert.equal(run.plainAdds.length, 1, 'one plain add');
    assert.ok(!world.components().includes(COMPONENT), 'the refused view is absent');
    assert.ok(appPublishes(run).length > 0);
    for (const p of appPublishes(run)) assert.ok(!p.componentsBefore.includes(COMPONENT));
    const [{ savedqueryid }] = world.org.find('savedqueries', (v) => v.name === VIEW);
    assert.ok(run.plainAdds[0].Components.some((component) => component.savedqueryid === savedqueryid));
    assert.match(run.unfinished, /not pinned.*HTTP 403.*Missing app components:/i);
    assert.ok(run.unfinished.includes(`view '${VIEW}' (${savedqueryid})`), run.unfinished);
  });
  const appliedAnswers = ['every part done, under HTTP 503', 'a control character after a delimiter', 'a refusal in chunks, cut']
    .map((label) => [label, PIN_ANSWERS[label]]);
  for (const [label, answer] of [...appliedAnswers, ['its refusal under HTTP 503', PIN_CONTRADICTED]]) {
    await t.test(`run, answered with ${label}: read back, not sent again, and published whole`, async () => {
      await world.deleteView(VIEW);
      const run = await world.build({ pin: { applied: true, answer } });
      assert.equal(run.exit, 0, run.thrown && run.thrown.message);
      assert.equal(run.pins, 1, 'one change set');
      assert.equal(run.stderr.split("its component pin's answer was lost, but every intended component is present; nothing was re-sent.").length, 2, 'said once');
      for (const p of appPublishes(run)) assert.ok(p.componentsBefore.includes(COMPONENT));
      assert.deepEqual(run.pending, []);
    });
  }
});
