'use strict'; // @test area=cli layer=entry kind=behaviour
// The unnamed `apps.js create` from the command line, over the fake environment of helpers/app-rerun-preload.js: what the first run
// takes as evidence of the pages it builds from, business text that looks like an id, and the wording of the tests and messages of this
// work. The interruption histories themselves are app-rerun-histories.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../helpers/app-rerun-harness.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { createLedger } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-create-ledger.js'));
const { appDefinition, uniqueNameOf } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'app', 'app-create.js'));

const PAGE_READ = '^/uxagentprojects/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\)';
// The page read answered with `rows` as they are written, every time it is asked.
const pageRows = (rows) => ({ method: 'GET', path: PAGE_READ, answer: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: rows }) } });
const row = (fields) => ({ uxagentprojectid: H.PAGE_A, name: 'Overview', componentstate: 0, ...fields });
const oneApp = (state) => state.apps.filter((a) => a.name === H.NAME);
const sitemapXml = (state) => String((state.sitemaps[0] || {}).sitemapxml || '');

test('first app create refuses missing or malformed pin lists before recording or dispatching it', async () => {
  const service = `${H.ENV}/api/data/v9.2`;
  const input = { env: H.ENV, name: H.NAME, solution: 'ContosoCore', pageIds: [H.PAGE_A], publish: true };
  const hex = 'a1b2c3d4';
  const sitemapId = 'aaaaaaaa-0000-4000-8000-000000000012';
  const uniqueName = uniqueNameOf(input.name, hex);
  const def = appDefinition({ name: input.name, uniqueName, sitemapId, pages: [{ id: H.PAGE_A, title: 'Overview' }], viewIds: [] });
  const body = { name: input.name, uniquename: uniqueName, appmoduleid: H.PAGE_B, clienttype: 4, formfactor: 1, navigationtype: 0, webresourceid: def.iconWebResourceId };
  const reads = [
    ['/solutions?$select=solutionid,uniquename', { value: [{ solutionid: 'aaaaaaaa-0000-4000-8000-000000000013', uniquename: input.solution, ismanaged: false }] }],
    ["/EntityDefinitions(LogicalName='uxagentproject')?$select=ObjectTypeCode", { ObjectTypeCode: H.PAGE_TYPE }],
    ['/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=uxagentprojectid,name,componentstate&', { value: [row({})] }],
    ['/organizations?$select=languagecode&$top=1', { value: [{ languagecode: 1033 }] }],
  ];
  async function send(pins) {
    const effects = [];
    const ledger = createLedger({ input, origin: H.ENV, createJournal: async () => {
      effects.push('record');
      return { unrecorded: true };
    } });
    ledger.note('hex', hex);
    ledger.note('newId', sitemapId);
    ledger.note('pins', pins);
    const port = ledger.wrap({
      get: async (url) => ({ status: 200, body: new Map(reads).get(url.slice(service.length)) }),
      post: async () => { effects.push('send'); return { status: 204 }; },
    });
    for (const [target] of reads) await port.get(service + target);
    return { effects, post: () => port.post(service + '/appmodules', body) };
  }
  const valid = { warnings: [], viewIds: [], dataSources: [] };
  for (const field of Object.keys(valid)) {
    for (const value of [undefined, {}]) {
      const pins = { ...valid, [field]: value };
      if (value === undefined) delete pins[field];
      const run = await send(pins);
      await assert.rejects(run.post, /were not read as a list/, field);
      assert.deepEqual(run.effects, [], field);
    }
  }
  const empty = await send(valid);
  assert.equal((await empty.post()).status, 204);
  assert.deepEqual(empty.effects, ['record', 'send']);
});

/**
 * A first run that must refuse its page evidence before any write: no app POST, no write at all, and no record claimed. `code`: who refuses it -
 * the record, as it is about to be made, or a check of the create's own before that.
 */
async function refusesBeforeWriting(rows, what, code = 'APP_CREATE_REFUSED') {
  const m = H.machine();
  const r = await H.run(m, H.createArgs({ pages: 1 }), { faults: [pageRows(rows)] });
  assert.equal(r.code, 1, `${what}: ${r.stdout}${r.stderr}`);
  assert.equal(r.result && r.result.ok, false, `${what}: ${r.stdout}`);
  assert.deepEqual(H.appPosts(m), [], `${what}: no app was sent`);
  assert.deepEqual(r.writes, [], `${what}: nothing was sent`);
  assert.deepEqual(H.records(m), [], `${what}: no record is left`);
  assert.equal(r.result.record, undefined, `${what}: no record is claimed`);
  assert.ok(!/record of the earlier run/i.test(r.result.error || ''), `${what}: the message claims no record: ${r.result.error}`);
  assert.deepEqual([r.result.code, r.result.written], [code, false], `${what}: refused here, nothing written: ${r.stdout}`);
  assert.doesNotMatch(r.result.error, /a write was sent/, `${what}: the message claims no send`);
  if (code === 'APP_CREATE_REFUSED') assert.match(r.result.error, /^The create stopped before its app was sent: .+\. Nothing was written\.$/, what);
}

/** A first run killed after its sitemap was applied, then a rerun with the same command line: one app, finished. */
async function interruptedThenFinished(m, args, faults = [], rerunArgs = args) {
  const first = await H.run(m, args, { faults: [...faults, { method: 'POST', path: '^/sitemaps(\\?|$)', answer: 'kill-after' }] });
  assert.ok(first.killed, `the first run is killed: ${first.stdout}${first.stderr}`);
  const rerun = await H.run(m, rerunArgs, { faults });
  assert.equal(rerun.code, 0, `the rerun finishes: ${rerun.stdout}${rerun.stderr}`);
  assert.deepEqual(H.records(m), [], 'the record is retired');
  return rerun;
}

test('a page row the first run cannot read as one page refuses before anything is sent', { concurrency: 4 }, async (t) => {
  const cases = [
    ['a page name that is a list', [row({ name: ['Overview'] })]],
    ['a page name that is an object', [row({ name: { value: 'Overview' } })]],
    ['a page name that is a number', [row({ name: 42 })]],
    ['a page state that is no number', [row({ componentstate: 'published' })]],
    ['two current rows for one page', [row({ componentstate: 1 }), row({ name: 'Overview 2', componentstate: 1 })]],
    ['two published rows for one page', [row({}), row({ name: 'Overview 2' })]],
    ['a row with no state beside a published row', [row({}), row({ name: 'Overview 2', componentstate: undefined })]],
    ['a row for a page that was not asked for, beside the page asked for', [row({}), row({ uxagentprojectid: H.PAGE_B })]],
    ['a row for a page that was not asked for, alone', [row({ uxagentprojectid: H.PAGE_B })], 'PAGE_NOT_FOUND'],
  ];
  await Promise.all(cases.map(([what, rows, code]) => t.test(what, () => refusesBeforeWriting(rows, what, code))));
});

test('a page with no name is listed under its id, and the rerun of an interrupted create keeps that title', { concurrency: 4 }, async (t) => {
  const cases = [['a null name', null], ['an empty name', ''], ['no name column', undefined]];
  await Promise.all(cases.map(([what, name]) => t.test(what, async () => {
    const m = H.machine();
    const faults = [pageRows([row({ name })])];
    const rerun = await interruptedThenFinished(m, H.createArgs({ pages: 1 }), faults);
    const { app } = H.assertOneFinishedApp(rerun.state, { pages: 1 });
    assert.match(sitemapXml(rerun.state), new RegExp(`Title="${H.PAGE_A}"`, 'i'), `${what}: the page is titled by its id`);
    assert.equal(H.appPosts(m).length, 1, `${what}: one app sent: ${app.appmoduleid}`);
  })));
});

test('a page with a saved edit is titled by its authored row, not its published one', async () => {
  const m = H.machine();
  const faults = [pageRows([row({ name: 'Published title', componentstate: 0 }), row({ name: 'Authored title', componentstate: 1 })])];
  const rerun = await interruptedThenFinished(m, H.createArgs({ pages: 1 }), faults);
  H.assertOneFinishedApp(rerun.state, { pages: 1 });
  assert.match(sitemapXml(rerun.state), /Authored title/);
  assert.doesNotMatch(sitemapXml(rerun.state), /Published title/);
});

test('business text that looks like an id is kept as written, and an interrupted create still finishes the same app', async () => {
  const name = 'Report 0F8FAD5B-D9CB-469F-A165-70867728950E';
  const title = 'Overview 1F8FAD5B-D9CB-469F-A165-70867728950E';
  const description = 'Built from 0F8FAD5B-D9CB-469F-A165-70867728950E';
  const m = H.machine({ pages: [{ id: H.PAGE_A, name: title }, { id: H.PAGE_B, name: 'Details' }] });
  const args = H.createArgs({ name, extra: ['--description', description] });
  const rerun = await interruptedThenFinished(m, args);
  H.assertOneFinishedApp(rerun.state, { name });
  const [post] = H.appPosts(m);
  assert.equal(H.appPosts(m).length, 1, 'one app sent');
  assert.equal(post.name, name, 'the name as written');
  assert.equal(post.description, description, 'the description as written');
  assert.equal(oneApp(rerun.state).length, 0, 'no app under the default name');
  assert.ok(sitemapXml(rerun.state).includes(`Title="${title}"`), `the page title as written: ${sitemapXml(rerun.state)}`);
  assert.equal(rerun.result.ok, true);
});

test('pages the service answers in parts make the app like any others', async () => {
  const m = H.machine();
  const answer = (value, more = {}) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value, ...more }) });
  const next = `${H.ENV}/api/data/v9.0/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$skiptoken=2`;
  const r = await H.run(m, H.createArgs(), { faults: [
    { method: 'GET', path: `${PAGE_READ}\\?\\$skiptoken=2$`, answer: answer([row({ uxagentprojectid: H.PAGE_B, name: 'Details' })]) },
    { method: 'GET', path: `${PAGE_READ}\\?\\$select=uxagentprojectid,name,componentstate&`, answer: answer([row({})], { '@odata.nextLink': next }) },
  ] });
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  H.assertOneFinishedApp(r.state);
  assert.deepEqual(r.result.navigation.pages.map((p) => p.title), ['Overview', 'Details']);
  assert.deepEqual(H.records(m), [], 'the record is retired');
});

test('a page id typed in upper case on the first run and lower case on the rerun names the same page', async () => {
  const m = H.machine();
  const upper = H.createArgs({ pages: 1 }).map((a) => (a === H.PAGE_A ? H.PAGE_A.toUpperCase() : a));
  const rerun = await interruptedThenFinished(m, upper, [], H.createArgs({ pages: 1 }));
  H.assertOneFinishedApp(rerun.state, { pages: 1 });
  assert.equal(H.appPosts(m).length, 1, 'one app sent');
});

const OTHER = '9e1d2c3b-4a5f-4e6d-8c7b-6a5f4e3d2c1b';
const SETTING_POST = { method: 'POST', path: '^/appsettings(\\?|$)' };
const PUBLISH = { method: 'POST', path: '^/PublishXml$' };
const SETTING_PATCH = { method: 'PATCH', path: '^/appsettings\\(' };
const ROLE_ASSOC = { method: 'GET', path: '^/appmodules\\([^)]+\\)/appmoduleroles_association' };
const { ROLE_ABSENT } = require('../helpers/app-rerun-history-model.js');

/** First run under `org` with `faults`, then a rerun under `rerunOrg` that must stop: exit 1, the record kept, nothing written. */
async function stopsOnRerun(what, { org = {}, faults, rerunOrg = {}, rerunFaults = [], between }) {
  const m = H.machine(org);
  await H.run(m, H.createArgs(), { faults });
  if (between) await between(m);
  const posts = H.appPosts(m).length;
  const r = await H.run(m, H.createArgs(), { org: { ...m.org, ...rerunOrg }, faults: rerunFaults });
  H.assertUnresolved(m, r, what);
  assert.equal(H.appPosts(m).length, posts, `${what}: no app is sent again`);
}

// A setting the first run sent and never heard back about - or, for the row made again, one whose row it recorded: a row of the same value under
// an id the record never saw is what an unanswered POST may itself have made - then what the rerun meets has changed since: each one is an
// environment the record does not describe, so nothing is repaired or bound anew.
test('a rerun that meets a changed role, page type, definition or setting row writes nothing', { concurrency: 4 }, async (t) => {
  const killed = [{ ...SETTING_POST, answer: 'kill-after' }];
  const cases = [
    ['the role now has another root role', { roles: [{ roleid: H.ROLE, _parentrootroleid_value: OTHER }] }],
    ['the page table has another type code', { pageType: 10373 }],
    ['the setting has another definition', { settingDefinitions: [{ settingdefinitionid: OTHER, uniquename: 'HeaderAndNavigationRefresh' }] }],
    ['the setting row was made again', { settingRows: 'replace' }, [{ ...SETTING_POST, answer: 'a-point' }]],
    ['the setting row holds another value', { settingRows: { value: '0' } }],
    ['the setting has a second row', { settingRows: 'duplicate' }],
  ];
  await Promise.all(cases.map(([what, rerunOrg, faults = killed]) => t.test(what, () => stopsOnRerun(what, { faults, rerunOrg }))));
  await t.test('the setting row an interrupted rerun adopted was made again', () => stopsOnRerun('adopted row made again', {
    faults: killed,
    between: (m) => H.run(m, H.createArgs(), { faults: [{ method: 'GET', path: '^/appsettings', answer: 'a-point' }] }),
    rerunOrg: { settingRows: 'replace' },
  }));
});

// No role to associate is a warning the first run gave. Killed after publishing, the rerun holds the app to it: a published association, one it
// cannot read, or a role that has appeared since are not what the record says, and an unchanged environment finishes with the same warning.
test('a create that found no role is held to that on its rerun', { concurrency: 4 }, async (t) => {
  const first = { org: { roles: [] }, faults: [{ ...PUBLISH, answer: 'kill-after' }] };
  await Promise.all([
    t.test('the published app shows a role', () => stopsOnRerun('published association', { ...first, rerunOrg: { rolesLinked: [H.ROLE] } })),
    t.test('the published app\'s roles cannot be read', () => stopsOnRerun('association unreadable', { ...first, rerunFaults: [{ ...ROLE_ASSOC, answer: { status: 500 } }] })),
    t.test('the role exists now', () => stopsOnRerun('role now found', { ...first, rerunOrg: { roles: [{ roleid: H.ROLE, _parentrootroleid_value: H.ROLE }] } })),
    t.test('nothing has changed', async () => {
      const m = H.machine(first.org);
      await H.run(m, H.createArgs(), { faults: first.faults });
      const r = await H.run(m, H.createArgs());
      assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
      H.assertOneFinishedApp(r.state, { absent: ['role'] });
      assert.ok((r.result.warnings || []).some((w) => ROLE_ABSENT.test(w)), `the warning is repeated: ${JSON.stringify(r.result.warnings)}`);
      assert.deepEqual(H.records(m), []);
    }),
  ]);
});

// The platform made the header setting's row with the app, holding another value, so the create PATCHes that row; the PATCH is proved unsent.
test('a setting PATCH proved unsent is sent once to the same row on the rerun, and never to another', { concurrency: 4 }, async (t) => {
  const first = { org: { autoSetting: '1' }, faults: [{ ...SETTING_PATCH, answer: 'unsent' }] };
  await t.test('the row is as it was', async () => {
    const m = H.machine(first.org);
    await H.run(m, H.createArgs(), { faults: first.faults });
    const before = H.lines(m.journal).length;
    const r = await H.run(m, H.createArgs());
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    H.assertOneFinishedApp(r.state);
    const sent = H.lines(m.journal).slice(before).filter((w) => /\/appsettings/.test(w.url));
    assert.deepEqual(sent.map((w) => w.method), ['PATCH'], 'one PATCH, no POST');
    assert.equal(H.appPosts(m).length, 1, 'one app');
  });
  await Promise.all([['the row is gone', 'drop'], ['the row was made again', 'replace'], ['the row holds another value', { value: '0' }], ['a second row', 'duplicate']]
    .map(([what, settingRows]) => t.test(what, () => stopsOnRerun(what, { ...first, rerunOrg: { settingRows } }))));
});

// An answer that does not prove what it answers leaves the write unknown: nothing further is sent, and the rerun finds the app the write made.
test('an app write answered with what does not prove it stops the run, and the rerun finishes that app', { concurrency: 4 }, async (t) => {
  const APP_POST = { method: 'POST', path: '^/appmodules(\\?|$)' };
  const cases = [
    ['an entity id naming another app', { apply: true, status: 204, headers: { 'odata-entityid': `${H.ENV}/api/data/v9.0/appmodules(${OTHER})` } }],
    ['a 201 whose body is not JSON', { apply: true, status: 201, headers: { 'content-type': 'application/json' }, body: '{"appmoduleid":' }],
    ['a 200 HTML page', { apply: true, status: 200, headers: { 'content-type': 'text/html' }, body: '<html><body>Sign in</body></html>' }],
  ];
  await Promise.all(cases.map(([what, answer]) => t.test(what, async () => {
    const m = H.machine();
    const r = await H.run(m, H.createArgs(), { faults: [{ ...APP_POST, answer }] });
    assert.deepEqual(r.writes, ['POST /appmodules'], `${what}: nothing is sent after the app: ${JSON.stringify(r.writes)}`);
    assert.equal(r.code, 1, `${what}: ${r.stdout}${r.stderr}`);
    const rerun = await H.run(m, H.createArgs());
    assert.equal(rerun.code, 0, `${what}: ${rerun.stdout}${rerun.stderr}`);
    H.assertOneFinishedApp(rerun.state);
    assert.equal(H.appPosts(m).length, 1, `${what}: one app sent`);
  })));
});

test('an app write whose answer was lost keeps the SDK\'s warning that it was sent, and the record a rerun finishes from', async () => {
  const m = H.machine();
  const r = await H.run(m, H.createArgs(), { faults: [{ method: 'POST', path: '^/appmodules(\\?|$)', answer: 'lost' }] });
  assert.equal(r.code, 1, `${r.stdout}${r.stderr}`);
  assert.deepEqual(r.writes, ['POST /appmodules']);
  assert.equal(r.result.code, 'PUSH_OUTCOME_UNKNOWN', r.stdout);
  assert.match(r.result.error, /a write was sent and its answer was lost or ambiguous/);
  assert.equal(H.records(m).length, 1, 'the record is kept');
  const rerun = await H.run(m, H.createArgs());
  assert.equal(rerun.code, 0, `${rerun.stdout}${rerun.stderr}`);
  H.assertOneFinishedApp(rerun.state);
  assert.equal(H.appPosts(m).length, 1, 'one app sent');
});

// The record holds each pinned view once, so a view named twice would refuse the create before its app was sent.
test('one view answered for two tables in two letter cases is linked once, and the create finishes', async () => {
  const m = H.machine({ views: [{ savedqueryid: H.VIEW_ACCOUNT, table: 'account' }, { savedqueryid: H.VIEW_ACCOUNT.toUpperCase(), table: 'contact' }] }, { views: true });
  const r = await H.run(m, H.createArgs());
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(r.result.pinnedViews, [H.VIEW_ACCOUNT]);
  H.assertOneFinishedApp(r.state, { views: [H.VIEW_ACCOUNT] });
  assert.deepEqual(H.records(m), [], 'the record is retired');
});

// The SDK's create looks for the app's header setting row when it comes to it and, when one is there with another value, updates it to "2" -
// whoever made it: engine/features/app/create-resume.js lookupLine binds that update for a rerun as the SDK decides it for a first run. A rerun
// that goes on from that very step does the same, so the app ends as it would have.
// Off (a row found there not taken for the value before the write in create-observe.js observeSetting): the rerun stops instead.
test('a header setting row found at the setting\'s own step is updated by the rerun as by a create nobody interrupted', { concurrency: 2 }, async (t) => {
  const settingWrites = (m) => H.lines(m.journal).filter((w) => /\/appsettings/.test(w.url)).map((w) => w.method);
  await Promise.all([
    t.test('a create nobody interrupted', async () => {
      const m = H.machine({ autoSetting: '1' });
      const r = await H.run(m, H.createArgs());
      assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
      H.assertOneFinishedApp(r.state);
      assert.deepEqual(settingWrites(m), ['PATCH']);
    }),
    t.test('a create stopped right before it looked, and a row made since', async () => {
      const m = H.machine();
      await H.run(m, H.createArgs(), { faults: [{ method: 'POST', path: '^/appmodules\\([^)]+\\)/appmoduleroles_association', answer: 'a-point' }] });
      const record = H.lines(H.recordFile(m));
      assert.deepEqual([record.at(-1).kind, record.at(-1).key], ['settle', 'role'], 'stopped after its role, before its setting');
      const made = { appsettingid: OTHER, parentappmoduleid: record[0].manifest.app.id, settingdefinitionid: H.SETTING, value: '1', published: false };
      const r = await H.run(m, H.createArgs(), { org: { ...m.org, appSettings: [made] } });
      assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
      H.assertOneFinishedApp(r.state);
      assert.deepEqual(settingWrites(m), ['PATCH']);
      assert.deepEqual(r.state.appSettings.map((s) => s.appsettingid), [OTHER], 'the row that was there');
    }),
  ]);
});

// The create was stopped before it looked for the app's header setting, so its record binds no row, and a row is there on the rerun. Here
// someone else made it: the fake makes no such row with an app unless a test asks it to. Whatever it holds - "2" is what the create would have
// written - it is not this create's, and the rerun stops without a write to it or anywhere.
// Off (the stop past the resume point in engine/features/app/create-reconcile.js decide): the rerun goes on and writes.
test('a header setting row the record does not bind stops the rerun, which writes nothing to it', { concurrency: 2 }, async (t) => {
  await Promise.all(['1', '2'].map((value) => t.test(`a row holding "${value}"`, async () => {
    const m = H.machine();
    await H.run(m, H.createArgs(), { faults: [{ method: 'POST', path: '^/sitemaps(\\?|$)', answer: 'kill-after' }] });
    const record = H.lines(H.recordFile(m));
    assert.ok(!record.some((l) => l.key === 'setting'), 'the record says nothing of the setting');
    const made = { appsettingid: OTHER, parentappmoduleid: record[0].manifest.app.id, settingdefinitionid: H.SETTING, value, published: false };
    const r = await H.run(m, H.createArgs(), { org: { ...m.org, appSettings: [made] } });
    H.assertUnresolved(m, r, `a row holding "${value}"`);
    assert.match(r.result.error, /setting is already there though it was never sent/);
    assert.deepEqual(r.state.appSettings, [made], 'the row is as it was');
  })));
});

// The publish is a create's last write. Refused by the service's own limit it was proved not made: the SDK says what failed, and the rerun
// publishes once. An answer that proves nothing leaves it unknown, and an app still a draft on the rerun does not prove it will stay one: the
// rerun sends nothing. Either way the create asks for its publish once, and its record holds one announcement of it; the host's client waits out
// the service's own limit (engine/transport/http-client.js, six tries in all), and that answer proves that none of those tries ran.
test('an app publish that is throttled is made once by the rerun, and one a server error or a customization lock leaves in doubt is not sent again', { concurrency: 2 }, async (t) => {
  const published = (r) => r.writes.filter((w) => w === 'POST /PublishXml').length;
  const failing = async (answer, tries) => {
    const m = H.machine();
    const first = await H.run(m, H.createArgs(), { faults: [{ ...PUBLISH, answer }] });
    assert.equal(first.code, 1, `${first.stdout}${first.stderr}`);
    assert.equal(published(first), tries, JSON.stringify(first.writes));
    assert.deepEqual(H.lines(H.recordFile(m)).filter((l) => l.key === 'publish').map((l) => [l.kind, l.disposition]),
      [['announce', undefined], ...(tries > 1 ? [['settle', 'N']] : [])], 'the record is kept, with one publish in it');
    return { m, first, rerun: await H.run(m, H.createArgs()) };
  };
  await Promise.all([
    t.test('HTTP 429 with the service\'s limit code', async () => {
      const { m, rerun } = await failing({ status: 429, code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.', retryAfter: 1 }, 6);
      assert.equal(rerun.code, 0, `${rerun.stdout}${rerun.stderr}`);
      assert.deepEqual(rerun.writes, ['POST /PublishXml']);
      H.assertOneFinishedApp(rerun.state);
      assert.deepEqual(H.records(m), [], 'the record is retired');
    }),
    // Another customization's lock (0x80071151) is no service limit, whatever wait it names: the publish may still take effect. The first run says
    // the publish is owed, no run sends it again, and once the maker has published the app the same command finishes and removes the record.
    ...[
      ['HTTP 503', { status: 503, code: '0x80040265', message: 'The service is unavailable.' }],
      ['HTTP 429 with the customization lock\'s code', { status: 429, code: '0x80071151', message: 'Cannot start the requested operation [Publish] because there is another [Import] running at this moment.', retryAfter: 1 }],
    ].map(([what, answer]) => t.test(what, async () => {
      const { m, first, rerun } = await failing(answer, 1);
      assert.deepEqual([first.result.code, first.result.stage, first.result.published], ['publish-owed', 'publish', false], first.stdout);
      assert.match(first.result.error, /it was not sent again\. .*[Rr]unning the create again would not publish this app\.$/);
      H.assertUnresolved(m, rerun, 'a publish whose outcome is not known');
      const last = H.lines(m.journal).at(-1);
      const url = last.url.replace(/(\/api\/data\/v[\d.]+)\/.*$/, '$1/PublishXml');
      const xml = `<importexportxml><appmodules><appmodule>${first.result.appId}</appmodule></appmodules></importexportxml>`;
      fs.appendFileSync(m.journal, `${JSON.stringify({ ...last, method: 'POST', url, body: JSON.stringify({ ParameterXml: xml }) })}\n`);
      const finished = await H.run(m, H.createArgs());
      assert.deepEqual([finished.code, finished.writes, finished.result.appId], [0, [], first.result.appId], `${finished.stdout}${finished.stderr}`);
      H.assertOneFinishedApp(finished.state);
      assert.deepEqual(H.records(m), [], 'the record is retired');
    })),
  ]);
});

// The service refusing the app is the SDK's own failure, and its own line is printed as it always was - unless the record could not take
// that refusal's line: then the record does not hold what the platform does, and the run says so, with the record's path, and lets go of it.
test('a refused app whose refusal the record could not take says so; the same refusal recorded prints the SDK\'s own line', { concurrency: 2 }, async (t) => {
  const APP_POST = { method: 'POST', path: '^/appmodules(\\?|$)' };
  const refused = { status: 400, code: '0x80040216', message: 'The app could not be created.' };
  await t.test('the refusal recorded', async () => {
    const m = H.machine();
    const r = await H.run(m, H.createArgs(), { faults: [{ ...APP_POST, answer: refused }] });
    assert.deepEqual(r.writes, ['POST /appmodules']);
    assert.equal(r.code, 1, `${r.stdout}${r.stderr}`);
    assert.equal(r.result && r.result.ok, false, r.stdout);
    assert.notEqual(r.result.code, H.UNRESOLVED, `the SDK's own line: ${r.stdout}`);
    assert.equal(r.result.record, undefined, `the SDK's own line names no record: ${r.stdout}`);
    assert.deepEqual(H.records(m), [], 'a create proved to have made nothing keeps no record');
  });
  await t.test('the refusal\'s line not made durable (EIO)', async () => {
    const m = H.machine();
    const r = await H.run(m, H.createArgs(), { faults: [{ ...APP_POST, answer: refused, eio: true }] });
    H.assertUnresolved(m, r, 'a refusal the record could not take', { writes: ['POST /appmodules'] });
    assert.match(r.result.error, /EIO/, `the message says why: ${r.result.error}`);
    // On Windows the lock file goes only when the run lets go of the record; elsewhere the lock ends with the process either way.
    if (process.platform === 'win32') assert.deepEqual(fs.readdirSync(H.recordsDir(m)).filter((n) => n.endsWith('.lock')), [], 'the record was let go');
  });
});

const SITEMAP_POST = { method: 'POST', path: '^/sitemaps(\\?|$)' };
const ATTACH = { method: 'POST', path: '^/AddAppComponents$' };
const BATCH = { method: 'POST', path: '^/\\$batch$' };
const CODED = { status: 400, code: '0x80040216', message: 'The request was refused.' };
// A 400 whose error names no code: the platform may have applied the write, so it proves nothing. As the platform answers it:
//   HTTP/1.1 400   {"error":{}}
const UNCODED = { status: 400, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: '{"error":{}}' };
const REPLACED = '6d9f4f5b-8e7a-4b1c-8dae-4f5a6b7c8d9e';

// Each way the earlier runs can leave a record the next run resumes or begins its next attempt from: a list of runs, each its faults.
const LEFT = {
  'a DELETE rollback': [[{ ...SITEMAP_POST, answer: CODED }]],
  'a change-set rollback': [[{ ...ATTACH, answer: CODED }]],
  'a next attempt refused at its navigation': [[{ ...SITEMAP_POST, answer: CODED }], [{ ...SITEMAP_POST, answer: CODED }]],
  'a next attempt killed after its navigation': [[{ ...SITEMAP_POST, answer: CODED }], [{ ...SITEMAP_POST, answer: 'kill-after' }]],
  'a run killed after its navigation': [[{ ...SITEMAP_POST, answer: 'kill-after' }]],
  'a run killed after its setting': [[{ ...SETTING_POST, answer: 'kill-after' }]],
};
// The last of the four members a custom solution takes (the app, its navigation, two pages); a system solution takes none.
const LAST_MEMBER = { 'a run killed after its last member': [[{ method: 'POST', path: '^/AddSolutionComponent$', nth: 4, answer: 'kill-after' }]] };

// Every next attempt and every resume adds to - or publishes into - the solution the create found, a system solution included: one replaced
// under the same name, made managed or gone is not that solution, and nothing is sent. The same solution, untouched, is finished.
test('a rerun sends nothing to a solution that is not the one the create found, after a rollback or an interruption', { concurrency: 4 }, async (t) => {
  const setups = [];
  for (const solution of ['ContosoCore', 'Default']) {
    for (const [left, runs] of Object.entries({ ...LEFT, ...(solution === 'Default' ? {} : LAST_MEMBER) })) {
      setups.push(t.test(`${solution}, ${left}`, { concurrency: 4 }, async (st) => {
        const args = H.createArgs({ solution });
        const m = H.machine();
        for (const faults of runs) await H.run(m, args, { faults });
        assert.equal(H.records(m).length, 1, `the record is kept: ${JSON.stringify(H.records(m))}`);
        const posts = H.appPosts(m).length;
        const changed = (change) => ({ solutions: m.org.solutions.map((s) => (s.uniquename === solution ? { ...s, ...change } : s)) });
        const variants = [
          ['replacement solution', changed({ solutionid: REPLACED })],
          ['the solution gone', { solutions: m.org.solutions.filter((s) => s.uniquename !== solution) }],
          ...(solution === 'Default' ? [] : [['the solution managed now', changed({ ismanaged: true })]]),
        ];
        await Promise.all([
          st.test('the same solution: the create is finished', async () => {
            const c = H.cloneMachine(m);
            const r = await H.run(c, args);
            assert.equal(r.code, 0, `${left}: ${r.stdout}${r.stderr}`);
            H.assertOneFinishedApp(r.state, { solution: solution !== 'Default' });
            assert.deepEqual(H.records(c), [], 'the record is retired');
          }),
          ...variants.map(([what, org]) => st.test(what, async () => {
            const c = H.cloneMachine(m);
            const r = await H.run(c, args, { org: { ...c.org, ...org } });
            H.assertUnresolved(c, r, `${solution}, ${left}, ${what}`);
            assert.equal(H.appPosts(c).length, posts, `${what}: no app is sent again`);
          })),
        ]);
      }));
    }
  }
  await Promise.all(setups);
});

// A write whose answer does not prove it (a 400 with no error code, a connection lost after sending) halts the create; the SDK's own rollback
// around that write is still sent - announced in the record first - and the SDK's own failure is printed as it always was. The rollback is
// the only write after the halt, and only once; the record is kept, and what the rollback did not prove removed is never taken as gone.
test('the SDK\'s rollback around a write that was not proved is sent, recorded, and held on the rerun', { concurrency: 4 }, async (t) => {
  const sdkFailure = (m, r, what, last) => {
    assert.equal(r.code, 1, `${what}: ${r.stdout}${r.stderr}`);
    assert.equal(r.result && r.result.ok, false, `${what}: ${r.stdout}`);
    assert.notEqual(r.result.code, H.UNRESOLVED, `${what}: the SDK's own failure: ${r.stdout}`);
    assert.equal(r.writes[r.writes.length - 1], last, `${what}: the rollback is the last write: ${JSON.stringify(r.writes)}`);
    assert.equal(r.writes.filter((w) => w === last).length, 1, `${what}: the rollback is sent once`);
    assert.equal(H.records(m).length, 1, `${what}: the record is kept`);
  };
  await t.test('a navigation answered without a code: the app is deleted, and the rerun stops on the navigation', async () => {
    const m = H.machine();
    const first = await H.run(m, H.createArgs(), { faults: [{ ...SITEMAP_POST, answer: UNCODED }] });
    assert.deepEqual(first.writes, ['POST /appmodules', 'POST /sitemaps', 'DELETE /appmodules(#)'], 'the app, the navigation, and the SDK\'s rollback of the app');
    sdkFailure(m, first, 'uncoded navigation', 'DELETE /appmodules(#)');
    H.assertUnresolved(m, await H.run(m, H.createArgs()), 'a navigation the rollback did not remove');
  });
  await t.test('an attachment whose answer was lost: the change set is sent, and the rerun begins the next attempt', async () => {
    const m = H.machine();
    const first = await H.run(m, H.createArgs(), { faults: [{ ...ATTACH, answer: 'lost' }] });
    assert.deepEqual(first.writes, ['POST /appmodules', 'POST /sitemaps', 'POST /AddAppComponents', 'POST /$batch'], 'the change set after the attachment');
    sdkFailure(m, first, 'lost attachment', 'POST /$batch');
    const rerun = await H.run(m, H.createArgs());
    assert.equal(rerun.code, 0, `${rerun.stdout}${rerun.stderr}`);
    assert.equal(rerun.writes.filter((w) => w === 'POST /AddAppComponents').length, 1, `the next attempt attaches once: ${JSON.stringify(rerun.writes)}`);
    // The fake does not take an app's links away with the app (the platform does), and the next attempt makes the app again under the
    // same id - the same layer in the fake - so the link the change set took away is still listed there beside the new one.
    const seen = new Set();
    const links = rerun.state.appComponents.filter((c) => !seen.has(JSON.stringify(c)) && seen.add(JSON.stringify(c)));
    H.assertOneFinishedApp({ ...rerun.state, appComponents: links });
    assert.deepEqual(H.records(m), []);
  });
  await t.test('a change set whose own answer was lost: the rerun stops', async () => {
    const m = H.machine();
    const first = await H.run(m, H.createArgs(), { faults: [{ ...ATTACH, answer: 'lost' }, { ...BATCH, answer: 'lost' }] });
    sdkFailure(m, first, 'lost change set', 'POST /$batch');
    H.assertUnresolved(m, await H.run(m, H.createArgs()), 'a rollback not proved');
  });
  await t.test('a rollback the record could not announce is not sent', async () => {
    const m = H.machine();
    const r = await H.run(m, H.createArgs(), { faults: [{ ...SITEMAP_POST, answer: UNCODED, eio: true }] });
    H.assertUnresolved(m, r, 'an unannounced rollback', { writes: ['POST /appmodules', 'POST /sitemaps'] });
  });
});

// The app's authored defaults are read back on the rerun: a value changed since is not the app the create wrote, and it is not repaired.
test('a rerun that meets the app with another authored default writes nothing', { concurrency: 4 }, async (t) => {
  const killed = [{ ...SITEMAP_POST, answer: 'kill-after' }];
  await Promise.all([
    ['another client type', { clienttype: 2 }], ['another form factor', { formfactor: 2 }], ['another navigation type', { navigationtype: 1 }],
    ['another icon', { webresourceid: OTHER }], ['the form factor as text', { formfactor: '1' }],
  ].map(([what, appRow]) => t.test(what, () => stopsOnRerun(what, { faults: killed, rerunOrg: { appRow } }))));
  await t.test('the icon id in upper case is the same icon', async () => {
    const m = H.machine();
    await H.run(m, H.createArgs(), { faults: killed });
    const icon = H.appPosts(m)[0].webresourceid;
    const r = await H.run(m, H.createArgs(), { org: { ...m.org, appRow: { webresourceid: icon.toUpperCase() } } });
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    assert.deepEqual(H.records(m), []);
  });
});

// The record's open line names the service root its reads and writes go to. A record that names another than this environment's API root -
// whatever its checksum says - is never acted on: not one request is made, not even a read.
test('a record that names another service root is not read from or sent to', { concurrency: 4 }, async (t) => {
  const crypto = require('node:crypto');
  const reSum = (m, service) => {
    const file = H.recordFile(m);
    const text = fs.readFileSync(file, 'utf8').split('\n');
    const { sha256: _old, ...line } = JSON.parse(text[0]);
    line.manifest.service = service(line.manifest.service);
    text[0] = JSON.stringify({ ...line, sha256: crypto.createHash('sha256').update(JSON.stringify(line)).digest('hex') });
    fs.writeFileSync(file, text.join('\n'));
  };
  const killed = async () => {
    const m = H.machine();
    await H.run(m, H.createArgs(), { faults: [{ ...SITEMAP_POST, answer: 'kill-after' }] });
    return m;
  };
  await Promise.all([
    ['another environment', () => 'https://fabrikam.crm.dynamics.com/api/data/v9.0'],
    ['a host whose name begins with this one\'s', () => 'https://contoso.crm.dynamics.com.fabrikam.com/api/data/v9.0'],
    ['this host in upper case', (s) => s.replace('contoso', 'CONTOSO')],
    ['this host with its port', (s) => s.replace('.com/', '.com:443/')],
    ['this host over http', (s) => s.replace('https:', 'http:')],
  ].map(([what, service]) => t.test(what, async () => {
    const m = await killed();
    reSum(m, service);
    const r = await H.run(m, H.createArgs());
    H.assertUnresolved(m, r, what);
    assert.deepEqual(r.attempts, [], `${what}: no request at all`);
  })));
  await t.test('the same root, summed again: the create is finished', async () => {
    const m = await killed();
    reSum(m, (s) => s);
    const r = await H.run(m, H.createArgs());
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    H.assertOneFinishedApp(r.state);
  });
});
// The tests, helpers and product files of this work describe behaviour. A label of the process that reviewed it means nothing to a reader
// outside it. The patterns are assembled from parts so this file does not hold them itself.
test('the tests and product files of the create rerun carry no review-process labels', () => {
  const join = (...parts) => new RegExp(parts.join(''), 'i');
  const labels = [
    join('closing', ' counter', 'examples'),
    join('\\bclosing', '[ -]?\\d\\b'),
    join('\\bspec ', 'rank\\b'),
    join('\\bgroup \\d+ ', 'p\\d\\b'),
    join('\\((resolves|see) ', '[CIR]\\d+'),
    join('\\bR\\d ', 'review\\b'),
    join('\\bpr', '-?a\\b(?!-)'),
    join('\\.ghe', '\\.com'),
  ];
  // The tree under test: this checkout's, or the one APP_RERUN_PLUGIN_ROOT names.
  const tests = path.join(H.PLUGIN_ROOT, '..', '..', 'evals', 'model-apps', 'suite', 'scripts', 'tests');
  const app = path.join(H.PLUGIN_ROOT, 'engine', 'features', 'app');
  const files = [
    ...fs.readdirSync(tests, { recursive: true }).filter((n) => !/^(helpers|fixtures|golden)\b/.test(n) && /^app-(rerun|create)[\w.-]*\.js$/.test(path.basename(n))).map((n) => path.join(tests, n)),
    ...fs.readdirSync(path.join(tests, 'helpers')).filter((n) => /^app-(rerun|create)[\w.-]*\.js$/.test(n)).map((n) => path.join(tests, 'helpers', n)),
    ...fs.readdirSync(app).filter((n) => /^(app-)?create[\w.-]*\.js$/.test(n)).map((n) => path.join(app, n)),
    ...fs.readdirSync(path.join(H.PLUGIN_ROOT, 'scripts', 'host')).filter((n) => /^app-create[\w.-]*\.js$/.test(n)).map((n) => path.join(H.PLUGIN_ROOT, 'scripts', 'host', n)),
    path.join(H.PLUGIN_ROOT, 'scripts', 'apps.js'),
  ];
  const found = [];
  for (const file of files) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      for (const label of labels) if (label.test(line)) found.push(`${path.basename(file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(found, []);
});
