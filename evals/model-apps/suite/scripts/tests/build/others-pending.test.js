'use strict'; // @test area=build layer=root kind=behaviour
// Whether a change another account saved and did not publish is what this build would write into the published row (engine/build/writer/others-pending.js), case by case: the published
// row as a build makes it, and the saved row as another build, or a hand, leaves it. The build's own functions run here, on the real SDK in memory; only the environment is a stand-in. Every member is compared, so each case below differs from the published row in the one thing it names.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pendingIsTheBuilds } = require('../../../../../../plugins/model-apps/engine/build/writer/others-pending.js');
const makerSdk = { load: () => require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js') };

const ID = '11111111-1111-4111-8111-111111111111';
const fetchOf = (columns, filter = '<filter type="and"><condition attribute="statecode" operator="eq" value="0" /></filter>', order = '') => `<fetch version="1.0" mapping="logical"><entity name="contoso_order">${columns.map((c) => `<attribute name="${c}" />`).join('')}${order}${filter}</entity></fetch>`;
const gridOf = (cells, grid = 'preview="1"') => `<grid name="resultset" object="10001" jump="contoso_name" ${grid}><row name="result" id="contoso_orderid">${cells.map(([name, width = 100, more = '']) => `<cell name="${name}" width="${width}"${more} />`).join('')}</row></grid>`;
const rowOf = (columns, more = {}) => ({ '@odata.etag': 'W/"1"', savedqueryid: ID, name: 'Open orders', returnedtypecode: 'contoso_order', description: '', isdefault: false, fetchxml: fetchOf(columns), layoutxml: gridOf(columns.map((c) => [c])), iscustomizable: { Value: true }, modifiedon: '2026-01-01', _modifiedby_value: 'a', componentstate: 0, ...more });
const ENTITY = { schemaName: 'contoso_order', displayName: 'Order', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_stage', displayName: 'Stage', type: 'Choice', options: ['New', 'Done'] }] };
const spec = { entities: [ENTITY] };
const VIEW = { entity: 'contoso_order', name: 'Open orders', columns: ['contoso_name', 'contoso_city'], description: 'Still open.' };
const PUBLISHED = rowOf(['contoso_name']);
const saved = (columns, more) => rowOf(columns, { '@odata.etag': 'W/"2"', description: 'Still open.', modifiedon: '2026-02-02', _modifiedby_value: 'b', componentstate: 1, ...more });
// Every read but the row's own goes to the environment: a comparison makes none (a grid without its table's type code would cost one).
const client = { get: async (url) => { throw new Error(`not expected: ${url}`); } };
const isBuilds = (item, now, before = PUBLISHED, kind = 'view', more = {}) => pendingIsTheBuilds({ spec, kind, item, saved: now, published: before, client, makerSdk, env: 'https://contoso.crm.dynamics.com', labels: async () => null, ...more });
const BOTH = ['contoso_name', 'contoso_city'];

test('a view: what a build of this spec saves is the spec\'s, and a change that was undone is none', async () => {
  assert.equal(await isBuilds(VIEW, saved(BOTH)), true);
  assert.equal(await isBuilds(VIEW, { ...PUBLISHED, modifiedon: '2026-02-02', componentstate: 1, _modifiedby_value: 'b', '@odata.etag': 'W/"2"' }), true, 'undone, although this build adds to it');
  const wide = rowOf(['contoso_owner', 'contoso_name'], { layoutxml: gridOf([['contoso_owner', 220, ' imageproviderfunctionname=""'], ['contoso_name', 150]]) });
  const added = gridOf([['contoso_owner', 220, ' imageproviderfunctionname=""'], ['contoso_name', 150], ['contoso_city']]);
  assert.equal(await isBuilds(VIEW, saved(['contoso_owner', 'contoso_name', 'contoso_city'], { layoutxml: added }), wide), true, 'a maker\'s published columns stay, the spec\'s follow them');
});

test('a view: anything beside what the spec says is the other account\'s', async () => {
  const without = (key) => { const view = { ...VIEW }; delete view[key]; return view; };
  const cases = {
    'a column of the spec still missing, which this build would add': [VIEW, saved(['contoso_name'])],
    'a column the spec does not have': [VIEW, saved([...BOTH, 'contoso_secret'])],
    'another width': [VIEW, saved(BOTH, { layoutxml: gridOf([['contoso_name', 300], ['contoso_city']]) })],
    'a published column removed': [VIEW, saved(BOTH), rowOf(['contoso_owner', 'contoso_name'], { layoutxml: gridOf([['contoso_owner'], ['contoso_name']]) })],
    'another grid setting': [VIEW, saved(BOTH, { layoutxml: gridOf(BOTH.map((c) => [c]), 'preview="0"') })],
    'another filter': [VIEW, saved(BOTH, { fetchxml: fetchOf(BOTH, '<filter type="and"><condition attribute="statecode" operator="eq" value="1" /></filter>') })],
    'no filter': [VIEW, saved(BOTH, { fetchxml: fetchOf(BOTH, '') })],
    'a sort': [VIEW, saved(BOTH, { fetchxml: fetchOf(BOTH, undefined, '<order attribute="contoso_city" descending="false" />') })],
    'a joined table': [VIEW, saved(BOTH, { fetchxml: fetchOf(BOTH, '<link-entity name="contact" from="contactid" to="contoso_contact" />') })],
    'another description': [VIEW, saved(BOTH, { description: 'Still op' })],
    'a description, and the spec has none': [without('description'), saved(BOTH)],
    'another name': [VIEW, saved(BOTH, { name: 'Open orders ' })],
    'a member nobody listed': [VIEW, saved(BOTH, { conditionalformatting: '{}' })],
    'a document that cannot be read': [VIEW, saved(BOTH, { fetchxml: '<fetch>' })],
    'a text where FetchXML has none': [VIEW, saved(BOTH, { layoutxml: gridOf(BOTH.map((c) => [c])).replace('</row>', 'x</row>') })],
  };
  for (const [what, [view, now, before]] of Object.entries(cases)) assert.equal(await isBuilds(view, now, before), false, what);
});

const STAGE = (...values) => `<filter type="and"><condition attribute="statecode" operator="eq" value="0" /><filter type="or">${values.map((v) => `<condition attribute="contoso_stage" operator="eq" value="${v}" />`).join('')}</filter></filter>`;
const ORDER = '<order attribute="contoso_city" descending="true" />';
const ASKING = { ...VIEW, filters: [{ attr: 'contoso_stage', op: 'in', values: ['New', 'Done'] }], sort: [{ attr: 'contoso_city', dir: 'desc' }] };
test('a view: a filter and a sort are never this build\'s on a plain view, also when they are what the spec says', async () => {
  assert.equal(await isBuilds(ASKING, saved(BOTH)), true, 'its columns and its description');
  assert.equal(await isBuilds(ASKING, saved(BOTH, { fetchxml: fetchOf(BOTH, STAGE(100000000, 100000001), ORDER) })), false);
});

test('a declared view: the whole of what it declares, its options by the numbers the environment has, and only where those are known', async () => {
  const view = { ...VIEW, reconcile: 'declared' };
  const before = rowOf(['contoso_owner', 'contoso_name']);
  const may = { destructive: new Set(['contoso_order/Open orders']) };
  const builds = (item, now, more) => isBuilds(item, now, before, 'view', { ...may, ...more });
  assert.equal(await builds(view, saved(BOTH)), true, 'its columns replace the published ones');
  assert.equal(await isBuilds(view, saved(BOTH), before), false, 'a removal nobody approved for this build is not its to write');
  assert.equal(await builds(view, saved(['contoso_owner', ...BOTH])), false);
  assert.equal(await builds({ ...view, linkEntities: [{ name: 'contact', from: 'contactid', to: 'contoso_contact' }] }, saved(BOTH)), false, 'the join is missing');
  const asking = { ...ASKING, reconcile: 'declared' };
  const labels = async () => ({ value: (_table, _attr, label) => ({ New: 7, Done: 3 }[label]) });
  const by = (filter, order = ORDER) => saved(BOTH, { fetchxml: fetchOf(BOTH, filter, order) });
  assert.equal(await builds(asking, by(STAGE(7, 3)), { labels }), true);
  assert.equal(await builds(asking, by(STAGE(100000000, 100000001)), { labels }), false, 'the numbers the spec would count');
  assert.equal(await builds(asking, by(STAGE(7, 3), ''), { labels }), false, 'without the sort');
  assert.equal(await builds(asking, by(STAGE(7, 3).replace('type="or"', 'type="and"')), { labels }), false);
  await assert.rejects(builds(asking, by(STAGE(7, 3)), { labels: async () => { throw new Error('the labels are not known'); } }), /labels are not known/, 'the caller takes that for no proof');
});

test('a view: a column that is there keeps its published width, unless a declared view says another', async () => {
  const at = (width) => rowOf(BOTH, { description: 'Still open.', layoutxml: gridOf([['contoso_name', width], ['contoso_city']]) });
  const cases = [[VIEW, 100, false], [{ ...VIEW, reconcile: 'declared' }, 100, false], [{ ...VIEW, reconcile: 'declared', columns: [{ name: 'contoso_name', width: 100 }, 'contoso_city'] }, 100, true], [{ ...VIEW, reconcile: 'declared', columns: [{ name: 'contoso_name', width: 100 }, 'contoso_city'] }, 90, false]];
  for (const [view, width, pass] of cases) assert.equal(await isBuilds(view, { ...at(width), componentstate: 1 }, at(220)), pass, JSON.stringify([view.reconcile, view.columns, width]));
});

const CHART = { entity: 'contoso_order', name: 'By city', chartType: 'Column', groupBy: 'contoso_city', measure: 'count', description: 'Orders by city.' };
const dataOf = (group) => `<datadefinition><fetchcollection><fetch mapping="logical" aggregate="true"><entity name="contoso_order"><attribute alias="agg_0" name="contoso_orderid" aggregate="count" /><attribute alias="grp_0" name="${group}" groupby="true" /></entity></fetch></fetchcollection><categorycollection><category alias="grp_0"><measurecollection><measure alias="agg_0" /></measurecollection></category></categorycollection></datadefinition>`;
const lookOf = (type, palette = 'BrightPastel') => `<Chart Palette="${palette}"><Series><Series ChartType="${type}" ChartArea="Default" /></Series><ChartAreas><ChartArea Name="Default" /></ChartAreas></Chart>`;
const chartRow = (more = {}) => ({ savedqueryvisualizationid: ID, name: 'By city', description: null, datadescription: dataOf('contoso_city'), presentationdescription: lookOf('Column'), componentstate: 0, ...more });
test('a chart: its description, and for a declared one its query and its type, as the build writes them; styling and anything else is the other account\'s', async () => {
  const chart = (now, before = chartRow(), item = CHART) => isBuilds(item, { ...now, componentstate: 1 }, before, 'chart');
  assert.equal(await chart(chartRow({ description: 'Orders by city.' })), true);
  const pie = chartRow({ datadescription: dataOf('contoso_stage'), presentationdescription: lookOf('Pie') });
  assert.equal(await chart(chartRow({ description: 'Orders by city.' }), pie), false, 'a plain build writes neither the query nor the type');
  const cases = {
    'another description': chartRow({ description: 'Orders' }),
    'another query': chartRow({ description: 'Orders by city.', datadescription: dataOf('contoso_stage') }),
    'another type': chartRow({ description: 'Orders by city.', presentationdescription: lookOf('Pie') }),
    'another palette': chartRow({ description: 'Orders by city.', presentationdescription: lookOf('Column', 'Grayscale') }),
    'another member': chartRow({ description: 'Orders by city.', isdefault: true }),
  };
  for (const [what, now] of Object.entries(cases)) assert.equal(await chart(now), false, what);
  const { description: _none, ...plain } = CHART;
  assert.equal(await chart(chartRow({ description: 'Orders by city.' }), chartRow(), plain), false, 'a description, and the spec has none');
});
