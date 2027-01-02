'use strict'; // @test area=build layer=entry kind=behaviour
// A rebuild and another maker's work of the same name (engine/build/writer/others-work.js), end to end: the build command against the stateful fake Dataverse.
// A first run builds the app; the measured run rebuilds it. In between, a view or chart is made another account's: changed by it and not published - by hand, or by
// its own build that stopped before its publish - or made by it before the app. Looked at is what reached the service (no push of that row, no publish of its
// table) and what the maker reads. Every view and chart of a table the run publishes counts, whether or not the spec names it. Each way on that a message prints is followed, with the command as printed, and has to work.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measure } = require('../helpers/memory-budget.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');


const ENV = 'https://contoso.crm.dynamics.com';
const OTHER = '99999999-9999-4999-8999-999999999999';
const TABLE = 'contoso_order';
const SECOND = 'contoso_parcel';
const entityOf = (name, label, more = {}) => ({ schemaName: name, displayName: label, pluralName: `${label}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_city', displayName: 'City', type: 'Choice', options: ['Oslo', 'Bergen'] }], ...more });
const specOf = ({ columns = ['contoso_name'], view = {}, chart = {}, more = {}, table = {}, second = false } = {}) => ({
  schemaVersion: 2, solution: { uniqueName: 'ContosoOrders', displayName: 'Contoso Orders', publisherPrefix: 'contoso' }, app: { name: 'Orders', uniqueName: 'contoso_orders' },
  entities: [entityOf(TABLE, 'Order', table), ...(second ? [entityOf(SECOND, 'Parcel')] : [])],
  views: [{ entity: TABLE, name: 'Open orders', columns, ...view }, ...(second ? [{ entity: SECOND, name: 'All parcels', columns: ['contoso_name'] }] : []), ...(more.views || [])],
  charts: [{ entity: TABLE, name: 'By city', chartType: 'Column', groupBy: 'contoso_city', measure: 'count', description: 'Orders by city.', ...chart }],
  ...(more.forms ? { forms: more.forms } : {}),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Orders', subAreas: [{ entity: TABLE, title: 'Orders' }, ...(second ? [{ entity: SECOND, title: 'Parcels' }] : [])] }] }] },
});
const jsonOf = (answer) => (typeof answer.body === 'string' ? JSON.parse(answer.body) : answer.body);
const SETS = { view: 'savedqueries', chart: 'savedqueryvisualizations' };

/**
 * The rebuild of `after` over the app built from `first`. `drafts(edit)` changes rows in their saved layer, as another account's hand would: `edit(kind, name, patch)`, and `publish()` puts them live. `colleague`: a spec
 * another maker builds from a workspace of their own, whose publishes the service refuses. Each row that is then saved and not published was changed by that account.
 * `change(row, set)` alters a view, chart or app row the service answers. `by`: who an unpublished row is answered as last changed by: another account, `'own'` for the signed-in one, or null where the answer names none.
 * `seed(edit)` changes the app before the colleague's build.
 * `drafts` also gets `edit.make(kind, name)`: a copy of the spec's row under another name, published. `answer(request, org, at)` answers for the service in the measured run.
 */
async function rebuild(after, { first = specOf(), drafts = null, colleague = null, theirFlags = [], change = () => {}, more = [], seed = null, tableMade = '2019-06-01T00:00:00Z', by = OTHER, publish = true, translate = null, answer = () => undefined } = {}) {
  const command = (spec, flags, workspace = 'workspace', publishes = true) => (run) => {
    fs.writeFileSync(path.join(run, 'app', 'app-spec.json'), JSON.stringify(spec));
    return ['--env', ENV, '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--workspace', path.join(run, workspace), '--apply', ...(publishes ? ['--publish'] : []), ...flags];
  };
  let stage = 'first';
  let seeded = false;
  // What changes rows in their saved layer, beside any build.
  const editors = (org) => {
    const ask = async (method, at, body) => { const a = await org.request({ method, url: `${ENV}/api/data/v9.0${at}`, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); assert.ok(a.statusCode < 300, `${method} ${at}: ${a.statusCode}`); return a.body ? jsonOf(a) : null; };
    const rowOf = async (kind, name) => { const row = (await ask('GET', `/${SETS[kind]}`)).value.find((r) => r.name === name); return { row, id: row[kind === 'view' ? 'savedqueryid' : 'savedqueryvisualizationid'] }; };
    const edit = async (kind, name, patch) => { const { row, id } = await rowOf(kind, name); await ask('PATCH', `/${SETS[kind]}(${id})`, typeof patch === 'function' ? patch(row) : patch); return id; };
    edit.make = async (kind, name) => {
      const { row } = await rowOf(kind, kind === 'view' ? 'Open orders' : 'By city');
      await ask('POST', `/${SETS[kind]}`, kind === 'view' ? { name, returnedtypecode: row.returnedtypecode, querytype: 0, fetchxml: row.fetchxml, layoutxml: row.layoutxml } : { name, primaryentitytypecode: row.primaryentitytypecode, datadescription: row.datadescription, presentationdescription: row.presentationdescription });
    };
    // What an approval names of a row as it is saved now.
    edit.key = async (kind, id) => `publish:${kind}:${id}@${(await ask('GET', `/${kind === 'form' ? 'systemforms' : SETS[kind]}(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`)).versionnumber}`;
    edit.form = async (name, patch) => { const { formid } = (await ask('GET', '/systemforms')).value.find((row) => row.name === name); await ask('PATCH', `/systemforms(${formid})`, patch); };
    edit.publish = () => ask('POST', '/PublishXml', { ParameterXml: `<importexportxml><entities><entity>${TABLE}</entity></entities></importexportxml>` });
    return { ask, rowOf, edit };
  };
  const sent = [];
  const ids = {};
  let own = null;
  const built = { script: 'build-model-app.js', args: command(first, []) };
  const theirs = colleague && { script: 'build-model-app.js', stops: true, args: (run) => { stage = 'colleague'; return command(colleague, ['--allow-destructive', ...theirFlags], 'colleague')(run); }, setup: built };
  const result = await measure({
    command: { name: 'others-work', script: 'build-model-app.js', setup: theirs || built, args: command(after, more, 'workspace', publish) },
    input: 'small', root: makeTempDir('others-work-'), traceGc: false, closeStdin: true, timeoutMs: 120000,
    prepare: async (run, { org }) => {
      const { ask, rowOf, edit } = editors(org);
      for (const kind of Object.keys(SETS)) for (const name of ['Open orders', 'By city']) { const at = (await ask('GET', `/${SETS[kind]}`)).value.find((row) => row.name === name); if (at) ids[kind] = at[kind === 'view' ? 'savedqueryid' : 'savedqueryvisualizationid']; }
      own = (await ask('GET', '/WhoAmI')).UserId;
      if (drafts) await drafts(edit, edit.publish);
      if (translate) translate(org);
      stage = 'measured';
    },
    // The code of the stop, as the run's journal closes with it.
    inspect: ({ run }) => fs.readFileSync(path.join(run, 'workspace', 'build-log.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).code).filter(Boolean).pop(),
    answer: async (request, org) => {
      const at = decodeURIComponent(new URL(request.url, ENV).pathname + new URL(request.url, ENV).search);
      if (stage === 'colleague' && seed && !seeded) { seeded = true; await seed(editors(org).edit); }
      if (stage === 'colleague' && /PublishXml/.test(at)) return { statusCode: 403, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040220', message: 'This account may not publish.' } } };
      if (stage !== 'measured') return undefined;
      sent.push({ method: request.method, at, body: String(request.body || '') });
      const set = (/\/(savedqueries|savedqueryvisualizations|appmodules)\b/.exec(at) || [])[1];
      // When a table was made, which the fake does not hold.
      if (/EntityDefinitions\([^)]*\)\?\$select=CreatedOn$/.test(at)) return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: { CreatedOn: tableMade } };
      const given = await answer(request, org, at);
      if (given) return given;
      const whole = await org.request(request);
      if (request.method !== 'GET' || !set || whole.statusCode !== 200) return whole;
      const body = jsonOf(whole);
      for (const row of Array.isArray(body.value) ? body.value : [body]) {
        if (Number(row.componentstate) === 1) { if (by) row._modifiedby_value = by === 'own' ? own : by; else delete row._modifiedby_value; }
        change(row, set, at);
      }
      return { ...whole, body };
    },
  });
  const published = (table = TABLE) => sent.filter((r) => /PublishXml/.test(r.at) && r.body.includes(`<entity>${table}</entity>`)).length;
  // Changes of the one view and the one chart the spec declares; the run also works on the table's own default views.
  const pushed = (kind) => sent.filter((r) => r.method === 'PATCH' && r.at.includes(`/${SETS[kind]}(${ids[kind]})`)).length;
  const asked = sent.filter((r) => /_(?:modifiedby|createdby)_value/.test(r.at) && /savedquer|appmodules/.test(r.at)).map((r) => r.at.replace(/^\/api\/data\/v9\.\d/, '').replace(/\?.*$/, '').replace(/\([^)]+\)/, '(id)'));
  return { code: result.inspected, status: result.status, said: `${result.stderr}\n${result.stdout}`, error: result.stderr, published, views: pushed('view'), charts: pushed('chart'), asked, sent };
}
const LAYER = '/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const WIDER = specOf({ columns: ['contoso_name', 'contoso_city'] });
const sorted = (row) => ({ fetchxml: row.fetchxml.replace('</entity>', '<order attribute="contoso_city" descending="true" /></entity>') });
// The approvals a message prints, as a shell hands them on: every `--authorize` with its quoted or bare key, on the one line that holds them.
const printedFlags = (said) => {
  const lines = said.split('\n').filter((line) => /^\s*--authorize /.test(line));
  assert.ok(new Set(lines).size <= 1, 'one line holds them all');
  return [...(lines[0] || '').matchAll(/--authorize (?:"([^"]*)"|'([^']*)'|(\S+))/g)].flatMap((m) => ['--authorize', m[1] ?? m[2] ?? m[3]]);
};
const madeBefore = (row, set) => {
  if ('_createdby_value' in row && set !== 'appmodules') Object.assign(row, { _createdby_value: OTHER, createdon: '2020-01-01T00:00:00Z' });
};
const passes = (run, what) => assert.equal(run.status, 0, `${what || ''} ${run.said.slice(-1800)}`);

test('a rebuild of an app nobody else touched changes and publishes its view, and asks once per kind whose unpublished work there is', async () => {
  const healthy = await rebuild(WIDER);
  passes(healthy);
  assert.ok(healthy.views > 0 && healthy.published() > 0);
  assert.deepEqual(healthy.asked, [`/savedqueries${LAYER}`, `/savedqueryvisualizations${LAYER}`, '/savedqueries(id)/Microsoft.Dynamics.CRM.RetrieveUnpublished()'], 'one list per kind, and one read of the view it changes');
});

test('an unchanged rebuild asks nothing about who made a row', async () => {
  const same = await rebuild(specOf());
  passes(same);
  assert.deepEqual(same.asked, [`/savedqueries${LAYER}`, `/savedqueryvisualizations${LAYER}`]);
});

for (const [kind, name, patch] of [['view', 'Open orders', sorted], ['chart', 'By city', { description: 'Half a sentence' }]]) {
  test(`a change another account saved on a ${kind} and did not publish stops the rebuild before it is changed or its table published; the approval as printed lets it go on, and so does undoing the change`, async () => {
    const given = ['--authorize', null];
    const drafts = async (edit) => { given[1] = await edit.key(kind, await edit(kind, name, patch)); };
    const stopped = await rebuild(WIDER, { drafts });
    assert.equal(stopped.status, 1);
    assert.match(stopped.said, new RegExp(`another account saved a change and did not publish it: on ${TABLE} ${kind} "${name}"\\. This build would put it live, so it stopped before it wrote anything\\.`));
    assert.doesNotMatch(stopped.error, /another name/, 'the change would be published with its table under any name of the spec');
    assert.equal(stopped.code, 'others-unpublished-work');
    assert.deepEqual([stopped.views, stopped.charts, stopped.published()], [0, 0, 0]);
    assert.deepEqual(printedFlags(stopped.error), given);
    assert.deepEqual(stopped.sent.filter((r) => r.method !== 'GET'), []);
    const approved = await rebuild(WIDER, { drafts, more: given });
    passes(approved);
    assert.ok(approved.published() > 0);
    const undone = await rebuild(WIDER, { drafts: async (edit) => {
      let before;
      await edit(kind, name, (row) => { before = kind === 'view' ? { fetchxml: row.fetchxml } : { description: row.description }; return typeof patch === 'function' ? patch(row) : patch; });
      await edit(kind, name, before);
    } });
    passes(undone, 'undone');
    assert.ok(undone.published() > 0);
  });
}

test('what a colleague\'s build saved and did not publish, as the App Spec says it, is finished by the next build of the same spec, which changes nothing in it and publishes it', async () => {
  const shared = specOf({ columns: ['contoso_name', 'contoso_city'], view: { description: 'Orders still open.' } });
  const turn = await rebuild(shared, { colleague: shared });
  passes(turn);
  assert.deepEqual([turn.views, turn.charts, turn.published() > 0], [0, 0, true]);
  // With a spec that says something else, the same saved change is not what it says.
  const other = await rebuild(specOf({ columns: ['contoso_name'] }), { colleague: shared });
  assert.equal(other.code, 'others-unpublished-work');
  assert.equal(other.published(), 0);
});

test('several in one table are one message, each name once, with one line that accepts them all as printed', async () => {
  const two = (more) => specOf({ columns: ['contoso_name', 'contoso_city'], more: { views: [{ entity: TABLE, name: 'Closed orders', columns: ['contoso_name'] }] }, ...more });
  const given = ['--authorize', null, '--authorize', null, '--authorize', null];
  const drafts = async (edit) => { for (const [at, kind, name, patch] of [[1, 'view', 'Open orders', sorted], [3, 'view', 'Closed orders', sorted], [5, 'chart', 'By city', { description: 'Half a sentence' }]]) given[at] = await edit.key(kind, await edit(kind, name, patch)); };
  const stopped = await rebuild(two(), { first: two(), drafts });
  assert.equal(stopped.code, 'others-unpublished-work');
  const message = stopped.error.slice(stopped.error.indexOf('another account saved'));
  assert.match(message, /on contoso_order view "Closed orders", view "Open orders" and chart "By city"\./);
  for (const name of ['"Closed orders"', '"Open orders"', '"By city"']) assert.equal(message.slice(0, message.indexOf('--authorize')).split(name).length, 2, `${name} once`);
  assert.deepEqual(printedFlags(stopped.error).sort(), [...given].sort());
  passes(await rebuild(two(), { first: two(), drafts, more: given }));
});

test('only what goes live with the run is looked at: the data stage alone publishes no table it did not change, and a run of the forms phase publishes its forms\' tables', async () => {
  const data = await rebuild(WIDER, { drafts: (edit) => edit('view', 'Open orders', sorted), more: ['--stage', 'data'] });
  passes(data);
  assert.deepEqual([data.published(), data.asked], [0, []]);
});

test('a table whose definition the run changes is looked at before the data model publishes it, and the other tables it changed are published', async () => {
  const on = { duplicateDetectionEnabled: true };
  const first = specOf({ second: true });
  const spec = specOf({ second: true, table: on });
  spec.entities[1] = { ...spec.entities[1], ...on };
  const drafts = (edit) => edit('view', 'Open orders', sorted);
  const whole = await rebuild(spec, { first, drafts });
  assert.deepEqual([whole.code, whole.sent.filter((r) => r.method !== 'GET')], ['others-unpublished-work', []], 'a run that publishes the app knows it from the start');
  const stopped = await rebuild(spec, { first, drafts, more: ['--stage', 'data'] });
  assert.equal(stopped.code, 'others-unpublished-work');
  assert.match(stopped.said, /so it stopped before that: nothing of contoso_order was published by this run/);
  assert.deepEqual([stopped.published(), stopped.published(SECOND)], [0, 1]);
  const healthy = await rebuild(spec, { first });
  passes(healthy);
  assert.ok(healthy.published() > 0);
});

test('a view another account made before the app is not changed; both ways on work as printed; it is changed without an edit to make, when the app\'s maker made it and when it came with its table', async () => {
  const foreign = await rebuild(WIDER, { change: madeBefore });
  assert.equal(foreign.status, 1, foreign.said.slice(-1500));
  assert.match(foreign.said, /view "Open orders" on contoso_order was made by another account before this app was, so it is not this app's/);
  assert.match(foreign.said, /To go on: give the view in the App Spec another name, or/);
  assert.equal(foreign.code, 'row-made-by-another-account');
  assert.equal(foreign.views, 0);
  const renamed = structuredClone(WIDER);
  renamed.views[0].name = 'Orders to ship';
  const own = await rebuild(renamed, { change: (row, set) => { if (row.name !== 'Orders to ship') madeBefore(row, set); } });
  passes(own, 'renamed');
  assert.deepEqual([own.sent.filter((r) => r.method === 'POST' && /\/savedqueries\b/.test(r.at)).length, own.views], [1, 0], 'a view of its own, and no change of the other');
  const approved = await rebuild(WIDER, { change: madeBefore, more: ['--authorize', /--authorize "([^"]+)"/.exec(foreign.said)[1]] });
  passes(approved, 'approved');
  assert.ok(approved.views > 0);
  const same = await rebuild(specOf(), { change: madeBefore });
  passes(same, 'with nothing to change, nothing is asked');
  const makers = await rebuild(WIDER, { change: (row, set) => { madeBefore(row, set); if (set === 'appmodules' && '_createdby_value' in row) row._createdby_value = OTHER; } });
  passes(makers);
  const later = await rebuild(WIDER, { change: (row, set) => { if ('_createdby_value' in row && set !== 'appmodules') Object.assign(row, { _createdby_value: OTHER, createdon: '2999-01-01T00:00:00Z' }); } });
  passes(later, 'made after the app: a co-maker\'s build may have made it');
  assert.match(later.said, /view "Open orders" on contoso_order was made by another account after this app was/, 'and it is said');
  const stock = await rebuild(WIDER, { change: madeBefore, tableMade: '2020-01-01T00:00:03Z' });
  passes(stock, 'made with its table, as the platform\'s own views are');
});

test('a chart another account made before the app keeps its description, and the build says so and goes on', async () => {
  const other = await rebuild(specOf({ chart: { description: 'Orders by town.' } }), { change: madeBefore });
  passes(other);
  assert.match(other.said, /chart "By city" on contoso_order was made by another account before this app was.*its description was left as it is/);
  assert.equal(other.charts, 0);
});


// The environment has Bergen first and Oslo second; the App Spec lists them the other way round, so its own numbers name the other option.
const city = (...options) => ({ columns: [{ schemaName: 'contoso_city', displayName: 'City', type: 'Choice', options }] });
const only = (value) => (row) => ({ fetchxml: row.fetchxml.replace('</filter>', `<condition attribute="contoso_city" operator="eq" value="${value}" /></filter>`) });
test('a filter on an option is the environment\'s option, as the views step writes it: the number the App Spec would count is another option, and stops', async () => {
  for (const kind of [{ reconcile: 'declared' }, {}]) {
    const first = specOf({ table: city('Bergen', 'Oslo'), view: kind });
    const spec = specOf({ table: city('Oslo', 'Bergen'), view: { ...kind, filters: [{ attr: 'contoso_city', value: 'Oslo' }] } });
    const bergen = await rebuild(spec, { first, drafts: (edit) => edit('view', 'Open orders', only(100000000)) });
    assert.deepEqual([bergen.code, bergen.views, bergen.published()], ['others-unpublished-work', 0, 0], `${kind.reconcile}: ${bergen.said.slice(-900)}`);
    if (!kind.reconcile) continue;
    const theirs = await rebuild(spec, { first, colleague: spec, theirFlags: ['--authorize', `adopt:view:${TABLE}/Open orders`] });
    passes(theirs, 'a colleague\'s build of the same spec');
    assert.deepEqual([theirs.views, theirs.published() > 0], [0, true]);
  }
});

test('a width another account gave a column that is published with another is that account\'s, also when it is the one a new column gets', async () => {
  const wide = (width) => (row) => ({ layoutxml: row.layoutxml.replace(/(<cell name="contoso_name" width=")\d+/, `$1${width}`) });
  for (const view of [{}, { reconcile: 'declared' }]) {
    const spec = specOf({ view });
    const resized = await rebuild(spec, { first: spec, drafts: async (edit, publish) => { await edit('view', 'Open orders', wide(220)); await publish(); await edit('view', 'Open orders', wide(100)); } });
    assert.deepEqual([resized.code, resized.published()], ['others-unpublished-work', 0], `${view.reconcile}: ${resized.said.slice(-900)}`);
  }
});

// What the spec does not name: the table's own views, and views and charts somebody made beside the app. The publish of the table ships them all, and so does the app's.
const wider = (row) => ({ layoutxml: row.layoutxml.replace(/ width="\d+"/, ' width="444"') });
const described = { description: 'Half a sentence' };
const UNNAMED = [
  ['the table\'s own default view', 'view', 'Active Orders', wider, null],
  ['a view the spec does not name', 'view', 'Their list', wider, (edit) => edit.make('view', 'Their list')],
  ['a chart the spec does not name', 'chart', 'Their chart', described, (edit) => edit.make('chart', 'Their chart')],
];
for (const [what, kind, name, patch, make] of UNNAMED) {
  test(`another account's unpublished change of ${what} stops the rebuild before the table is published, with nobody there to answer too; the approval as printed, by id, lets it go on`, async () => {
    const given = ['--non-interactive', '--allow-destructive', '--authorize', 'none'];
    let id;
    const drafts = async (edit, publish) => { if (make) { await make(edit); await publish(); } id = await edit(kind, name, patch); given[3] = await edit.key(kind, id); };
    const stopped = await rebuild(specOf(), { drafts, more: ['--non-interactive', '--allow-destructive'] });
    assert.deepEqual([stopped.status, stopped.code, stopped.views, stopped.charts, stopped.published()], [1, 'others-unpublished-work', 0, 0, 0], stopped.said.slice(-1500));
    assert.match(stopped.said, new RegExp(`another account saved a change and did not publish it: on ${TABLE} ${kind} "${name}"\\. This build would put it live`));
    assert.deepEqual(printedFlags(stopped.error), ['--authorize', given[3]]);
    const quiet = await rebuild({ ...specOf({ table: { enrichDefaultViews: false } }), views: [], charts: [] }, { drafts, publish: false });
    assert.match(quiet.said, /This build may put it live, so it stopped before it wrote anything\./);
    assert.deepEqual([quiet.code, quiet.sent.filter((r) => r.method !== 'GET')], ['others-unpublished-work', []], 'without --publish the app goes live all the same');
    const approved = await rebuild(specOf(), { drafts, more: given });
    passes(approved, 'approved');
    assert.ok(approved.published() > 0);
  });
}

test('the maker\'s own unpublished changes are never asked about, named or not, and neither is a change that was undone', async () => {
  const own = await rebuild(specOf(), { by: 'own', drafts: async (edit) => { await edit('view', 'Active Orders', wider); await edit('view', 'Open orders', sorted); await edit('chart', 'By city', described); } });
  passes(own, 'own');
  assert.ok(own.published() > 0);
  const undone = await rebuild(specOf(), { drafts: async (edit) => { let before; await edit('view', 'Active Orders', (row) => { before = { layoutxml: row.layoutxml }; return wider(row); }); await edit('view', 'Active Orders', before); } });
  passes(undone, 'undone');
  assert.ok(undone.published() > 0);
});

const REFERENCE = { schemaName: 'contoso_ref', displayName: 'Reference', type: 'Text' };
const CITY = { schemaName: 'contoso_city', displayName: 'City', type: 'Choice', options: ['Oslo', 'Bergen'] };
test('what a colleague\'s build of the same spec saved on the table\'s default views is finished by the next build of that spec; with another spec it is that account\'s', async () => {
  const shared = specOf({ table: { columns: [CITY, REFERENCE] } });
  const turn = await rebuild(shared, { colleague: shared });
  passes(turn);
  const whole = turn.sent.filter((r) => /^\/api\/data\/v9\.\d\/savedqueries\([^)]*\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)$/.test(r.at));
  assert.equal(new Set(whole.map((r) => r.at)).size, 2, 'both default views, which that build left unpublished, were compared');
  assert.ok(turn.published() > 0);
  const other = await rebuild(specOf(), { colleague: shared });
  assert.equal(other.code, 'others-unpublished-work', other.said.slice(-1500));
});

test('the table\'s Quick Find view is compared the same way: the find columns of the spec are no stop, others are', async () => {
  const spec = specOf({ table: { columns: [CITY, REFERENCE], quickFind: { findColumns: ['contoso_name', 'contoso_ref'] } } });
  const first = specOf({ table: { columns: [CITY, REFERENCE] } });
  const finding = (...columns) => (row) => ({ fetchxml: row.fetchxml.replace(/<filter type="or"[\s\S]*?<\/filter>/, '').replace('</entity>', `<filter type="or" isquickfindfields="1">${columns.map((c) => `<condition attribute="${c}" operator="like" value="{0}" />`).join('')}</filter></entity>`) });
  const seed = async (edit) => { await edit('view', 'Quick Find Active Orders', finding('contoso_name')); await edit.publish(); };
  const turn = await rebuild(spec, { first, seed, colleague: spec });
  passes(turn, 'as the spec says');
  assert.match(turn.said, /Quick Find for contoso_order/);
  const other = await rebuild(spec, { first, drafts: async (edit) => { await seed(edit); await edit('view', 'Quick Find Active Orders', finding('contoso_name', 'contoso_city')); } });
  assert.equal(other.code, 'others-unpublished-work', other.said.slice(-1500));
});

test('a form, a named view, an unnamed view and an unnamed chart are one message with one line that accepts them', async () => {
  const drafts = async (edit, publish) => { await edit.make('view', 'Their list'); await edit.make('chart', 'Their chart'); await publish(); await edit('view', 'Their list', { name: 'Their new list' }); await edit('chart', 'Their chart', described); await edit('view', 'Open orders', sorted); await edit.form('Information', { name: 'Info' }); };
  const stopped = await rebuild(specOf(), { drafts });
  assert.equal(stopped.code, 'unpublished-form-changes', stopped.said.slice(-1500));
  assert.match(stopped.error, /form "Info" \(published as "Information"\) on contoso_order has unpublished changes[\s\S]*Also, another account saved changes and did not publish them: on contoso_order view "Open orders", view "Their new list" \(published as "Their list"\) and chart "Their chart"\./);
  assert.deepEqual(printedFlags(stopped.error).filter((flag) => flag !== '--authorize').map((flag) => flag.replace(/[0-9a-f-]{36}@\d+$/, '<id>')), ['publish:form:<id>', 'publish:view:<id>', 'publish:view:<id>', 'publish:chart:<id>']);
  assert.deepEqual(stopped.sent.filter((r) => r.method !== 'GET'), [], 'before anything is written');
});

test('an account that cannot read who saved a change is told once, and the build goes on', async () => {
  const drafts = async (edit) => { await edit('view', 'Active Orders', wider); await edit('view', 'Open orders', sorted); await edit('chart', 'By city', described); };
  const unnamed = await rebuild(specOf(), { by: null, drafts });
  passes(unnamed, 'no account in the answer');
  assert.equal(unnamed.error.split('could not tell who saved').length, 2, 'once');
  assert.match(unnamed.error, /could not tell who saved view "Active Orders" on contoso_order, view "Open orders" on contoso_order and chart "By city" on contoso_order and did not publish them; the build goes on, and what it publishes includes those changes\./);
});

test('a change in another language than the signed-in account\'s, and a description where none is published, are another account\'s changes too', async () => {
  const undone = async (edit) => { let before; await edit('view', 'Active Orders', (row) => { before = { layoutxml: row.layoutxml }; return wider(row); }); await edit('view', 'Active Orders', before); };
  const view = (org) => [...org.rowsOf('savedqueries').values()].find((row) => row.data.name === 'Active Orders');
  const translated = await rebuild(specOf(), { drafts: undone, translate: (org) => { view(org).translations = { data: { description: { 1041: 'Hankei' } }, published: {} }; } });
  assert.equal(translated.code, 'others-unpublished-work', translated.said.slice(-1500));
  // The service answers the saved description to a plain read where none is published.
  const answersSaved = (row, set) => { if (set === 'savedqueries' && row.name === 'Active Orders' && 'description' in row) row.description = 'Half a sentence'; };
  const described_ = await rebuild(specOf(), { drafts: (edit) => edit('view', 'Active Orders', described), change: answersSaved });
  assert.equal(described_.code, 'others-unpublished-work', described_.said.slice(-1500));
});

test('every table of the app is looked at from the same lists: one only the navigation names, and, in an app that says nothing of its forms, views and charts, all that is on its tables', async () => {
  const two = { ...specOf({ second: true }) };
  two.views = two.views.filter((view) => view.entity !== SECOND);
  const beside = await rebuild(two, { first: two, drafts: (edit) => edit('view', 'Active Parcels', wider) });
  assert.deepEqual([beside.code, beside.published(SECOND)], ['others-unpublished-work', 0], beside.said.slice(-1500));
  const bare = { ...specOf(), views: [], charts: [] };
  const silent = await rebuild(bare, { first: specOf(), publish: false, drafts: async (edit) => { await edit('view', 'Open orders', sorted); await edit('chart', 'By city', described); await edit.form('Information', { name: 'Info' }); } });
  assert.deepEqual([silent.code, silent.sent.filter((r) => r.method !== 'GET')], ['unpublished-form-changes', []], silent.said.slice(-1500));
  assert.equal(printedFlags(silent.error).length, 6, 'all three');
  const drafts = async (edit, publish) => { await edit.make('view', 'Their list'); await publish(); await edit('view', 'Their list', sorted); };
  const elsewhere = await rebuild(bare, { first: specOf(), drafts, translate: (org) => { [...org.rowsOf('savedqueries').values()].find((one) => one.data.name === 'Their list').data.returnedtypecode = 'account'; } });
  passes(elsewhere, 'a table of another app');
  const data = await rebuild(specOf(), { more: ['--stage', 'data'], drafts: (edit) => edit('view', 'Active Orders', wider) });
  passes(data, 'the data stage');
  assert.deepEqual([data.asked, data.published()], [[], 0]);
});
