'use strict'; // @test area=build layer=root kind=behaviour
// A publish Dataverse refuses because it does not know a column yet that this build made a moment ago (engine/features/tables/new-metadata-lag.js publishLater). Seen live once, in a build without --publish that
// added a column: the line said FAILED, the build said complete. Measured: the same publish is taken 0.3 to 5.4 seconds later. Whole builds over the real SDK and the plugin's own client.
const test = require('node:test');
const assert = require('node:assert/strict');
const { answer, cut } = require('../helpers/publish-once-env.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { world, finished } = require('../helpers/new-lag-world.js');

const LIMIT = { timeout: 300000 };
// The answer names the table by its schema name and the column by its logical one.
const noColumn = (column, code = '0x80040303') => answer(400, code, `The column, fetchxml, has invalid fetch.  Error : 'contoso_Project' entity doesn't contain attribute with Name = '${column}' and NameMapping = 'Logical' (look up attribute by name is case-sensitive).`);
const refused = () => answer(400, '0x80040220', 'The publish was refused (test)');
const PUBLISH = { when: /^\/PublishXml$/, body: /<entity>contoso_project</ };
const WRITES_APP = /^\/(?:appmodules|sitemaps|AddAppComponents)\b/;
// An icon is published by a request of its own, and the roles of a form are saved after the last publish.
const without = (s) => { delete s.entities[0].vectorIcon; delete s.forms[0].securityRoles; };
const withColumn = (change) => {
  const s = kitchenSinkSpec();
  change(s);
  s.entities[0].columns.push({ schemaName: 'contoso_extra', displayName: 'Extra', type: 'Integer' });
  s.views[0].columns.push('contoso_extra');
  return s;
};
// An app that is there, and the build that adds a column to a table of it and to a view.
async function added(publish, change = without) {
  const w = world(change);
  finished(await w.run(null, { publish }));
  return { ...w, notLive: () => w.org.unpublished().filter((row) => /Project/.test(row)), add: (fault = null) => w.run(fault && { ...PUBLISH, ...fault }, { authorize: KITCHEN_SINK_GRANT_KEYS, allowDestructive: true, spec: withColumn(change), publish }) };
}
const publishes = (run) => run.posts(PUBLISH.when).length;

for (const publish of [false, true]) {
  const flag = publish ? 'with --publish' : 'without --publish';
  test(`${flag}: a publish refused for the column this build just made is sent again after a wait, and the build finishes with the change live`, LIMIT, async () => {
    const healthy = await (await added(publish)).add();
    finished(healthy);
    assert.deepEqual(healthy.waits, []);
    const w = await added(publish);
    const run = await w.add({ times: 2, how: (n) => noColumn('contoso_extra', n === 1 ? '0x80040303' : '0x80041103') });
    finished(run);
    assert.match(run.said, /Dataverse does not know column contoso_extra of table contoso_project yet, which this build made a moment ago \u2014 waiting, then publishing again/);
    assert.doesNotMatch(run.said, /FAILED|could not publish|HTTP 400/);
    assert.ok(run.waits.length >= 1 && run.waits.length <= 2, String(run.waits));
    assert.equal(publishes(run), publishes(healthy) + 2, 'only what was refused is sent again');
    assert.deepEqual(w.notLive(), []);
  });

  test(`${flag}: a column Dataverse still does not know when the waits are over stops the build before the app, in plain words, and the same command finishes it`, LIMIT, async () => {
    const w = await added(publish);
    const run = await w.add({ times: Infinity, how: () => noColumn('contoso_extra') });
    assert.deepEqual([run.halt && run.halt.code, run.halt && run.halt.retry], ['metadata-not-ready', 'never'], run.halt && run.halt.message);
    assert.match(run.halt.message, /^app-shell failed: Dataverse has not caught up with column contoso_extra of table contoso_project, which this build made a moment ago: it refused \d+ request\(s\) in \d+ seconds \(HTTP 400 0x80040303\), so the changes are saved and not published\. Run the same command again in a few minutes/);
    assert.equal(run.waits.length, 4, 'the publishes of one table have one budget, and the build does not run again');
    assert.deepEqual(run.posts(WRITES_APP), []);
    finished(await w.add());
    assert.deepEqual(w.notLive(), []);
  });

  test(`${flag}: a column this build did not make is not waited for: the build stops before the app and names it`, LIMIT, async () => {
    const w = await added(publish);
    const run = await w.add({ times: Infinity, how: () => noColumn('contoso_gone') });
    assert.equal(run.halt && run.halt.code, 'reconciled-publish-failed', run.halt && run.halt.message);
    assert.match(run.halt.message, /Dataverse does not know column contoso_gone of table contoso_Project: put it back, or take it out of the view, chart or form that uses it\./);
    assert.deepEqual([run.waits, run.posts(WRITES_APP)], [[], []]);
  });
}

test('a slow publish uses up its own waits and not those of a later save of the same table', LIMIT, async () => {
  const w = await added(false);
  const spec = withColumn(without);
  spec.charts.push({ ...spec.charts[0], name: 'Projects by Extra' });
  let publishesRefused = 0, savesRefused = 0;
  const run = await w.run({ when: /^\/(?:PublishXml|savedqueryvisualizations)$/, body: /contoso_project/, times: Infinity, how: (n, forward, req) => {
    if (/PublishXml/.test(req.url) ? (publishesRefused += 1) <= 4 : (savesRefused += 1) <= 1) return noColumn('contoso_extra', '0x80041103');
    return forward();
  } }, { authorize: KITCHEN_SINK_GRANT_KEYS, allowDestructive: true, publish: false, spec });
  finished(run);
  assert.equal(run.waits.length, 5, 'four for the publish and one for the save');
  assert.ok(savesRefused >= 2);
});

test('two tables refused, one for the new column and one for a column that is gone: the stop says both, with what to do about the one that is gone', LIMIT, async () => {
  for (const late of ['contoso_project', 'contoso_task']) {
    const w = await added(true);
    const gone = late === 'contoso_project' ? 'contoso_task' : 'contoso_project';
    const spec = withColumn(without);
    const other = spec.entities.find((e) => e.schemaName.toLowerCase() === 'contoso_task');
    other.columns.push({ schemaName: 'contoso_more', displayName: 'More', type: 'Integer' });
    const says = (table, column) => answer(400, '0x80040303', `The column, fetchxml, has invalid fetch.  Error : '${table}' entity doesn't contain attribute with Name = '${column}' and NameMapping = 'Logical' (look up attribute by name is case-sensitive).`);
    const run = await w.run({ when: PUBLISH.when, body: /<entity>/, times: Infinity, how: (n, forward, req) => (req.body.includes(`<entity>${late}<`) ? says(late, late === 'contoso_project' ? 'contoso_extra' : 'contoso_more') : says(gone, 'contoso_gone')) }, { authorize: KITCHEN_SINK_GRANT_KEYS, allowDestructive: true, publish: true, spec });
    assert.equal(run.halt && run.halt.code, 'reconciled-publish-failed', run.halt && run.halt.message);
    assert.match(run.halt.message, new RegExp(`Dataverse has not caught up with column contoso_(?:extra|more) of table ${late}, which this build made a moment ago`));
    assert.match(run.halt.message, new RegExp(`Dataverse does not know column contoso_gone of table ${gone}: put it back, or take it out of the view, chart or form that uses it\\.`));
  }
});

test('without --publish: a publish refused for another reason and accepted later in the run is not said to have failed', LIMIT, async () => {
  const w = await added(false);
  const run = await w.add({ times: 1, how: refused });
  finished(run);
  assert.deepEqual([run.waits, w.notLive()], [[], []]);
  assert.match(run.said, /publish view Open Projects was refused: .*The publish was refused \(test\) \u2014 the change is SAVED but the runtime still serves the previously published copy for now; this build publishes it again before it ends, and says so if that is refused too/);
  assert.doesNotMatch(run.said, /FAILED/);
});

test('a publish sent again whose answer is lost is not sent a third time', LIMIT, async () => {
  const w = await added(false);
  const run = await w.add({ times: 2, how: async (n, forward) => { if (n === 1) return noColumn('contoso_extra'); await forward(); throw cut(); } });
  assert.equal(run.halt && run.halt.code, 'publish-owed', run.halt && run.halt.message);
  assert.equal(run.met, 2);
  assert.equal(run.posts(PUBLISH.when, PUBLISH.body).length, 2);
});

// A table with a declared form is published by a journaled publish of its own (engine/managed/managed-scope-publisher.js). Without the wait one such answer stopped this build and every later one, until the maker accepted a risk.
const declaredForm = (s) => { without(s); Object.assign(s.forms.find((f) => f.entity === 'contoso_project'), { reconcile: 'declared', key: 'project-main' }); };
for (const publish of [false, true]) {
  test(`a table with a declared form, ${publish ? 'with' : 'without'} --publish: its publish waits for the new column too, and one that is still refused leaves nothing to accept: the same command finishes`, LIMIT, async () => {
    const healthy = await (await added(publish, declaredForm)).add();
    finished(healthy);
    const w = await added(publish, declaredForm);
    const run = await w.add({ times: 1, how: () => noColumn('contoso_extra') });
    finished(run);
    assert.deepEqual([run.waits.length, publishes(run), w.notLive()], [1, publishes(healthy) + 1, []]);

    const late = await added(publish, declaredForm);
    const stopped = await late.add({ times: Infinity, how: () => noColumn('contoso_extra') });
    assert.deepEqual([stopped.halt && stopped.halt.code, stopped.waits.length, stopped.posts(WRITES_APP)], ['metadata-not-ready', 4, []], stopped.halt && stopped.halt.message);
    assert.match(stopped.halt.message, /Dataverse has not caught up with column contoso_extra of table contoso_project, .*so the changes are saved and not published\. Run the same command again in a few minutes/);
    finished(await late.add());
    assert.deepEqual(late.notLive(), []);
  });
}
