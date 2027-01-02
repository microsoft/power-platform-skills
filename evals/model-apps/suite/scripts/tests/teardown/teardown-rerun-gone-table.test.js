'use strict'; // @test area=teardown layer=root kind=behaviour
// REAL-BUNDLE tests of a teardown run again after one that stopped part way: a business rule's delete was refused, so the rule's own table was kept,
// and another table of the app was deleted. Dataverse filters views and charts by their table's type code, so for a table it no longer has it answers
// those reads 400 `0x80041102`, not an empty list, and the run stopped there every time. Such an answer now counts as "nothing there" when a read of
// the table itself says that it is gone, and only then: the same answer is given for a while for a table that was made a moment ago.
const test = require('node:test');
const assert = require('node:assert');
const { createFakeDataverse } = require('../helpers/fake-dataverse.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { clientAnsweringLook } = require('../helpers/teardown-preflight-answers.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runTeardown } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');

const ENV = 'https://contoso.crm.dynamics.com';
const ORG = `${ENV}/api/data/v9.0`;
const RULE_ID = '6f3c1b2a-0000-4000-8000-00000000a001';
const SPEC = {
  entities: [{ schemaName: 'new_Order', primaryAttribute: { schemaName: 'new_name' }, columns: [] }, { schemaName: 'new_Item', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
  businessRules: [{ name: 'Lock closed orders', entity: 'new_Order' }],
  views: [{ name: 'Open items', entity: 'new_Item' }, { name: 'All items', entity: 'new_Item' }],
  charts: [{ name: 'Items by name', entity: 'new_Item' }],
};
const ORDER_ITEMS = { type: 'OneToMany', referenced: 'new_Order', referencing: 'new_Item', lookup: { schemaName: 'new_OrderId', displayName: 'Order' } };
const odata = (status, code, message) => ({ status, headers: {}, body: { error: { code, message } } });
const notInCache = (table) => odata(400, '0x80041102', `The entity with a name = '${table}' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 9495075 and timestamp 9495075`);
const REFUSED = odata(500, '0x80040216', 'An unexpected error occurred.'); // an answer the delete is not sent again for

// The table's own list, filtered by its name: what Dataverse answers when it has no such table is an empty one (live), in every language.
const LIST = "/EntityDefinitions?$select=LogicalName&$filter=LogicalName eq 'new_item'";
const listOf = (tables, more = {}) => ({ status: 200, headers: {}, body: { ...more, value: tables.map((t) => ({ LogicalName: t, MetadataId: RULE_ID })) } });
// The words of a base language that is not English. The codes and the statuses are the same.
const inSpanish = (answer) => (answer && answer.body && answer.body.error ? { ...answer, body: { error: { ...answer.body.error, message: 'La entidad no se ha encontrado.' } } } : answer);

// `tableList`: what the filtered list of a table that is gone answers, instead of an empty one. `stale(at)`: whether a server that has not caught up
// answers the read `at` of a table that IS there as if it were not. `words`: how an answer is worded. `forms(at)`: an answer of its own for the GET `at`.
async function world({ tableList, stale = () => false, spec = SPEC, words = (answer) => answer, forms = () => null } = {}) {
  const fake = createFakeDataverse({ entities: { new_order: { attributes: { new_name: 'String' } }, new_item: { attributes: { new_name: 'String' } } } });
  const state = { tables: new Set(['new_order', 'new_item']), rule: true, ruleDeletes: [REFUSED], sent: [] };
  const answer = (method, url) => {
    const at = decodeURIComponent(url.replace(/\+/g, ' ')).replace(/^.*\/api\/data\/v[\d.]+/, '');
    state.sent.push(`${method} ${at}`);
    const own = method === 'GET' ? forms(at) : null;
    if (own) return own;
    const named = /^\/EntityDefinitions\(LogicalName='(new_\w+)'\)/.exec(at);
    if (named && method === 'DELETE') return state.tables.delete(named[1]) ? { status: 204, headers: {}, body: {} } : odata(404, '0x80040217', `Could not find an entity with specified entity logicalname: ${named[1]}`);
    if (named && !state.tables.has(named[1])) return odata(404, '0x80060888', `EntityMetadata With Id = LogicalName='${named[1]}' does not exist.`);
    if (method === 'GET' && stale(at)) return at === LIST ? listOf([]) : at.startsWith('/EntityDefinitions?') ? { status: 200, headers: {}, body: { value: ['account', 'new_order'].map((t) => ({ LogicalName: t, SchemaName: t, EntitySetName: `${t}s`, IsCustomEntity: t !== 'account' })) } } : notInCache('new_item');
    if (at === LIST) return state.tables.has('new_item') ? listOf(['new_item']) : tableList ? tableList() : listOf([]);
    const other = /^\/EntityDefinitions\?.*LogicalName eq '(new_\w+)'/.exec(at);
    if (other) return listOf([...state.tables].filter((t) => t === other[1]));
    if (method === 'GET' && at.startsWith('/EntityDefinitions?')) {
      return { status: 200, headers: {}, body: { value: [...state.tables, 'account'].map((t) => ({ LogicalName: t, SchemaName: t, EntitySetName: `${t}s`, IsCustomEntity: t !== 'account' })) } };
    }
    // No relationship of a table that is gone is left.
    if (method === 'GET' && at.startsWith('/RelationshipDefinitions')) return { status: 200, headers: {}, body: { value: [] } };
    const typed = /(?:returnedtypecode|primaryentitytypecode|objecttypecode|primaryentity) eq '(new_\w+)'/.exec(at);
    if (typed && !state.tables.has(typed[1])) return notInCache(typed[1]);
    if (at.startsWith('/workflows')) {
      if (method === 'GET') return { status: 200, headers: {}, body: { value: state.rule && /name eq 'Lock closed orders'/.test(at) ? [{ workflowid: RULE_ID, statecode: 0, type: 1 }] : [] } };
      const refused = state.ruleDeletes.shift();
      if (refused) return refused;
      state.rule = false;
      return { status: 204, headers: {}, body: {} };
    }
    return null;
  };
  const httpClient = { ...fake.httpClient };
  for (const verb of ['get', 'delete']) httpClient[verb] = async (url, options) => words(answer(verb.toUpperCase(), url)) || fake.httpClient[verb](url, options);
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('teardown-rerun-')), instanceUrl: ENV, httpClient: clientAnsweringLook(httpClient, { gone: (table) => !state.tables.has(table) }) });
  await sdk.initWorkspace();
  const fetchxml = '<fetch><entity name="new_item"><attribute name="new_name"/></entity></fetch>';
  for (const { name } of SPEC.views) {
    await fake.httpClient.post(`${ORG}/savedqueries`, { name, returnedtypecode: 'new_item', querytype: 0, fetchxml,
      layoutxml: '<grid name="resultset" object="1" jump="new_name" select="1" icon="1" preview="1"><row name="result" id="new_itemid"><cell name="new_name" width="100"/></row></grid>' });
  }
  await fake.httpClient.post(`${ORG}/savedqueryvisualizations`, { name: 'Items by name', primaryentitytypecode: 'new_item',
    datadescription: '<datadefinition><fetchcollection><fetch><entity name="new_item"><attribute name="new_name" groupby="true" alias="g"/><attribute name="new_itemid" aggregate="count" alias="c"/></entity></fetch></fetchcollection><categorycollection><category><measurecollection><measure alias="c"/></measurecollection></category></categorycollection></datadefinition>',
    presentationdescription: '<Chart><Series><Series ChartType="Column"/></Series></Chart>' });
  const run = async () => {
    const events = [];
    const from = state.sent.length;
    // A spec that names no solution here is in the restricted Default one, which no teardown deletes: that step is left out of the lines.
    const result = await runTeardown({ solution: { uniqueName: 'Default' }, ...spec }, { apply: true }, { sdk, emit: (e) => { if (spec.solution || e.phase !== 'solution') events.push(e); } });
    return { result, sent: state.sent.slice(from), lines: events.filter((e) => e.status !== 'start').map((e) => `${e.status} ${e.label}`) };
  };
  return { state, run, fake };
}

const tableReads = (sent) => sent.filter((s) => s === `GET ${LIST}`);

test('REAL BUNDLE: a teardown that kept the table of a failed rule and deleted another one is finished by the next run', async () => {
  const { state, run } = await world();
  const first = await run();
  assert.strictEqual(first.result.ok, false);
  assert.deepStrictEqual([...state.tables], ['new_order'], 'the table of the rule is kept; the other one is gone');
  assert.deepStrictEqual(tableReads(first.sent), [], 'nothing more is read while every table is there');

  const again = await run();
  assert.deepStrictEqual(again.result.errors, []);
  assert.strictEqual(again.result.ok, true);
  assert.deepStrictEqual([[...state.tables], state.rule], [[], false], 'the rule and its table are gone too');
  assert.deepStrictEqual(again.lines, [
    'ok business rule "Lock closed orders" (new_order) (1 deleted)',
    'skip chart "Items by name" (new_Item) (not found)',
    'skip view "Open items" (new_Item) (not found)',
    'skip view "All items" (new_Item) (not found)',
    'ok table new_Order (1 deleted)',
    'skip table new_Item (not found)',
  ]);
  assert.strictEqual(tableReads(again.sent).length, 2, 'two reads of the table that is gone, whatever hung on it: one to believe it, one at the end');
  assert.deepStrictEqual(again.sent.filter((r) => /^DELETE/.test(r) && r.includes('new_item')), [], 'and no delete of it');
});

for (const [what, tableList] of [
  ['the table is there', () => listOf(['new_item'])],
  ['the list is not whole: it names a next page', () => listOf([], { '@odata.nextLink': `${ORG}/EntityDefinitions?$skiptoken=1` })],
  ['the list is not whole: more rows exist', () => listOf([], { '@Microsoft.Dynamics.CRM.morerecords': true })],
  ['an answer that is no list', () => ({ status: 200, headers: {}, body: {} })],
  ['no content', () => ({ status: 204, headers: {}, body: undefined })],
  ['the read is denied', () => odata(403, '0x80040220', 'Principal user is missing prvReadEntity privilege')],
  ['the service is not available', () => odata(503, '0x80072321', 'Service Unavailable')],
  ['a 404, whatever it says', () => odata(404, '0x80060888', "EntityMetadata With Id = LogicalName='new_item' does not exist.")],
  ['the read fails', () => { throw new Error('socket hang up'); }],
]) {
  test(`REAL BUNDLE: a table that is not found stops the run before its first delete when nothing proves it gone: ${what}`, async () => {
    const { state, run } = await world({ tableList });
    await run();
    const again = await run();
    assert.strictEqual(again.result.ok, false);
    assert.match(again.result.errors.at(-1).message, /^(?:Table new_item|Whether table new_item is there) could not be read \(.+\)\. Nothing was deleted\. Run the teardown again\.$/);
    assert.deepStrictEqual(again.sent.filter((r) => /^(DELETE|PATCH)/.test(r)), []);
    assert.deepStrictEqual([...state.tables], ['new_order'], 'no table is deleted after the stop');
  });
}

// Both answers can come from a server that has not caught up, about a table that is there. A later read of the run that finds the table says so, and the
// table is not deleted with charts and views the run passed over.
const CHART = 'chart "Items by name" (new_Item)';
const isTableRead = (at) => at === LIST;
const LATER = /answered earlier in this run that table 'new_item' does not exist, and now that it is there/;
for (const [what, stale, at] of [
  ['the next find of one of its views is answered', (r) => /^\/savedqueryvisualizations/.test(r) || isTableRead(r), 'view "Open items" (new_Item)'],
]) {
  test(`REAL BUNDLE: a table read as gone and found after all stops the run there, and is kept: ${what}`, async () => {
    const { state, run, fake } = await world({ stale });
    state.ruleDeletes = [];
    const { result, lines } = await run();
    assert.strictEqual(result.ok, false);
    assert.deepStrictEqual(result.survivors, [{ step: at, id: null, outcome: 'unresolved', cause: 'resolve-unproven' }], lines.join('\n'));
    assert.match(result.errors.at(-1).message, LATER);
    assert.deepStrictEqual([...state.tables], ['new_order', 'new_item'], 'no table is deleted');
    assert.deepStrictEqual([fake.rows('savedqueries').length, fake.rows('savedqueryvisualizations').length], [2, 1], 'and nothing of it');
  });
}

// Every answer about the table that is there comes from such a server, the list of every table too: its chart and views were passed over, so no DELETE of it
// is sent, and the list is read once more at the end of the run.
const STALE_ALL = (r) => /^\/savedquer(yvisualizations|ies)\?/.test(r) || (/^\/EntityDefinitions\?/.test(r));
const touched = (sent) => sent.filter((r) => /^DELETE/.test(r) && !r.includes(RULE_ID) && !r.includes("'new_order'"));
test('REAL BUNDLE: a table read as gone is never deleted, and one that is there at the end of the run fails it; the next run finishes', async () => {
  const spec = { ...SPEC, solution: { uniqueName: 'ContosoApp', friendlyName: 'Contoso', publisherPrefix: 'new' }, relationships: [ORDER_ITEMS] };
  let lists = 0;
  let healed = false;
  const { state, run, fake } = await world({ spec, stale: (r) => !healed && STALE_ALL(r) && !(r === LIST && (lists += 1) > 1) });
  state.ruleDeletes = [];
  const { result, sent, lines } = await run();
  assert.deepStrictEqual(touched(sent), [], lines.join('\n'));
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(result.survivors.map((r) => r.step), ['table new_Item'], lines.join('\n'));
  assert.match(result.errors.at(-1).message, LATER);
  assert.match(result.errors.at(-1).message, /Run the teardown again/);
  assert.deepStrictEqual([...state.tables], ['new_item'], 'the rest of the app is gone');
  assert.deepStrictEqual([fake.rows('savedqueries').length, fake.rows('savedqueryvisualizations').length], [2, 1]);
  assert.ok(lines.some((l) => /^skip solution ContosoApp \(not attempted/.test(l)), lines.join('\n'));
  assert.strictEqual(tableReads(sent).length, 2, 'one read to believe it, one at the end');

  healed = true;
  const again = await run();
  assert.deepStrictEqual(again.result.errors, [], again.lines.join('\n'));
  assert.deepStrictEqual([...state.tables], []);
  assert.deepStrictEqual([fake.rows('savedqueries').length, fake.rows('savedqueryvisualizations').length], [0, 0]);
});

test('REAL BUNDLE: nothing of a table read as gone to the end of the run is deleted', async () => {
  const { state, run, fake } = await world({ stale: STALE_ALL });
  state.ruleDeletes = [];
  const { sent, lines } = await run();
  assert.deepStrictEqual(touched(sent), [], lines.join('\n'));
  assert.ok(lines.includes('skip table new_Item (not found)'), lines.join('\n'));
  assert.deepStrictEqual([fake.rows('savedqueries').length, fake.rows('savedqueryvisualizations').length], [2, 1]);
});

test('REAL BUNDLE: a last look that does not say fails the run, and deletes nothing', async () => {
  let lists = 0;
  const { state, run } = await world({ tableList: () => ((lists += 1) > 2 ? odata(503, '0x80072321', 'Service Unavailable') : listOf([])) });
  state.tables.delete('new_item');
  state.ruleDeletes = [];
  lists = 1;
  const { result, sent } = await run();
  assert.match(result.errors.at(-1).message, /could not be read again/);
  assert.deepStrictEqual(touched(sent), []);
});

test('REAL BUNDLE: a business rule found on a table read as gone stops the run before its delete', async () => {
  const spec = { ...SPEC, businessRules: [{ name: 'Lock items', entity: 'new_Item' }, { name: 'Lock closed orders', entity: 'new_Item' }] };
  const { state, run } = await world({ spec, stale: (r) => (/^\/workflows/.test(r) && /Lock items/.test(r)) || r === LIST });
  state.ruleDeletes = [];
  const { result, sent, lines } = await run();
  assert.match(result.errors.at(-1).message, LATER, lines.join('\n'));
  assert.deepStrictEqual(sent.filter((r) => /^DELETE/.test(r)), []);
  assert.strictEqual(state.rule, true);
});

test('REAL BUNDLE: a business rule whose find says the table is not known, of a table that is listed, is no rule passed over: its table is kept', async () => {
  const { state, run } = await world({ stale: (r) => /^\/workflows/.test(r) });
  state.ruleDeletes = [];
  const { result, lines } = await run();
  assert.strictEqual(result.ok, false, lines.join('\n'));
  assert.ok(lines.some((l) => /^skip table new_Order \(kept/.test(l)), lines.join('\n'));
  assert.ok(state.tables.has('new_order') && state.rule);
});

test('REAL BUNDLE: a default view found on a table read as gone stops the run before its relationship and the table are deleted', async () => {
  const spec = { ...SPEC, relationships: [ORDER_ITEMS] };
  const { state, run, fake } = await world({ spec, stale: (r) => /^\/savedqueryvisualizations\?|^\/savedqueries\?.*name eq/.test(r) || isTableRead(r), forms: (r) => (/componentstate ne 0/.test(r) ? rowsOf([]) : null) }); // nothing of it is saved and not published
  fake.seedDefaultViews('new_item', 'Items');
  state.ruleDeletes = [];
  const { result, sent, lines } = await run();
  assert.deepStrictEqual(result.survivors.map((r) => r.step), ['reset default views for new_item (drop parent lookups)'], lines.join('\n'));
  assert.match(result.errors.at(-1).message, LATER);
  assert.deepStrictEqual(sent.filter((r) => /^DELETE/.test(r)), [`DELETE /workflows(${RULE_ID})`], 'only the rule, which came first');
});

// Nothing is decided by the words of an answer: the base language of the environment is not English in most of the world.
test('REAL BUNDLE: the next run finishes in an environment of another base language too: rules, forms, charts, views and default views of a table that is gone', async () => {
  const spec = { ...SPEC, forms: [{ name: 'Item', entity: 'new_Item' }], businessRules: [...SPEC.businessRules, { name: 'Lock items', entity: 'new_Item' }], relationships: [ORDER_ITEMS] };
  const { state, run } = await world({ spec, words: inSpanish });
  state.tables.delete('new_item');
  state.ruleDeletes = [];
  const { result, sent, lines } = await run();
  assert.deepStrictEqual(result.errors, [], lines.join('\n'));
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual([...state.tables], []);
  assert.strictEqual(tableReads(sent).length, 2, 'as without a form: one read before the first delete, one at the end');
});

// Right after a table is made, or deleted, the answers go back and forth for some seconds (live). No rows say nothing of the table; rows do, at whatever step.
test('REAL BUNDLE: a find with no rows does not prove the table, so its list is asked for later; rows stop the run before the table goes', async () => {
  const spec = { ...SPEC, forms: [{ name: 'Item', entity: 'new_Item' }] };
  const { state, run } = await world({ spec, stale: (r) => /^\/savedqueryvisualizations\?/.test(r) || isTableRead(r) });
  state.ruleDeletes = [];
  const { result, sent, lines } = await run();
  assert.deepStrictEqual((result.survivors || []).map((r) => r.step), ['view "Open items" (new_Item)'], lines.join('\n'));
  assert.strictEqual(tableReads(sent).length, 1);
  assert.match(result.errors.at(-1).message, LATER);
  assert.deepStrictEqual([...state.tables], ['new_order', 'new_item']);
});

test('REAL BUNDLE: a form find that says the table is not known is no proof by itself: without the list the run stops there', async () => {
  const spec = { ...SPEC, forms: [{ name: 'Item', entity: 'new_Item' }] };
  const { state, run } = await world({ spec, stale: (r) => /^\/systemforms\?/.test(r) });
  state.ruleDeletes = [];
  const { result, lines } = await run();
  assert.deepStrictEqual((result.survivors || []).map((r) => r.step), ['form "Item" (new_Item)'], lines.join('\n'));
  assert.deepStrictEqual([...state.tables], ['new_order', 'new_item']);
});

test('REAL BUNDLE: no relationship of a table read as gone is deleted', async () => {
  // The table that was read as gone is the one looked up, whose default views the plan does not reset.
  const spec = { ...SPEC, relationships: [{ ...ORDER_ITEMS, referenced: 'new_Item', referencing: 'new_Order', lookup: { schemaName: 'new_ItemId', displayName: 'Item' } }] };
  const stale = (r) => /^\/savedquer(yvisualizations|ies)\?.*name eq/.test(r) || isTableRead(r);
  const { state, run } = await world({ spec, stale });
  state.ruleDeletes = [];
  const { result, sent, lines } = await run();
  assert.deepStrictEqual(result.errors, [], lines.join('\n'));
  assert.deepStrictEqual(sent.filter((r) => /RelationshipDefinitions/.test(r)), [], 'the relationship is not even looked up');
  assert.ok(lines.some((l) => /^skip relationship .*\(not found\)/.test(l)), lines.join('\n'));
  assert.ok(state.tables.has('new_item'));
});

// A form the spec pins by its id. Deleted by an earlier run that stopped after it (or by hand), its pin names nothing: that is all the first read says, and
// it must not stop every run after it. The row's saved layer, which every row has, answers the same before it counts as gone.
const PINNED = '6f3c1b2a-0000-4000-8000-00000000f001';
const SIBLING = '6f3c1b2a-0000-4000-8000-00000000f002';
const pinnedSpec = (more = []) => ({ ...SPEC, forms: [{ name: 'Item', entity: 'new_Item', formId: PINNED }, ...more] });
const savedForm = (at) => /^\/systemforms\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/.test(at);
const publishedForm = (at) => /^\/systemforms\?/.test(at);
// Puts `answer(at)` before the environment's own for the forms; `null` passes the read on.
async function pinnedWorld(answer, spec = pinnedSpec()) {
  const w = await world({ spec, forms: answer });
  w.state.ruleDeletes = [];
  await w.fake.httpClient.post(`${ORG}/systemforms`, { formid: SIBLING, name: 'Item', objecttypecode: 'new_item', type: 2, formxml: '<form/>' });
  return w;
}
const rowsOf = (ids, more = {}) => ({ status: 200, headers: {}, body: { ...more, value: ids.map((formid) => ({ formid, objecttypecode: 'new_item', type: 2, name: 'Item' })) } });
const PINNED_STEP = 'form "Item" (new_Item)';

test('REAL BUNDLE: a pinned form that an earlier run deleted does not stop the next one, and its namesake is not touched', async () => {
  const { state, run, fake } = await pinnedWorld((at) => (publishedForm(at) || savedForm(at) ? rowsOf([]) : null));
  const { result, sent, lines } = await run();
  assert.deepStrictEqual(result.errors, [], lines.join('\n'));
  assert.ok(lines.includes(`skip ${PINNED_STEP} (not found)`), lines.join('\n'));
  assert.deepStrictEqual([...state.tables], [], 'the run goes on to the end');
  const reads = sent.filter((r) => r.startsWith('GET /systemforms') && r.includes(PINNED));
  assert.deepStrictEqual(reads.map((r) => savedForm(r.slice(4))), [false, true], 'one read more, and only for such a form');
  assert.deepStrictEqual(sent.filter((r) => /^DELETE \/systemforms/.test(r)), [], 'no other form is deleted in its place');
  assert.strictEqual(fake.rows('systemforms').length, 1);
});

for (const [what, answer] of [
  ['its saved layer still has it', (at) => (savedForm(at) ? rowsOf([PINNED]) : null)],
  ['the read of its saved layer is denied', (at) => (savedForm(at) ? odata(403, '0x80040220', 'Principal user is missing prvReadSystemForm privilege') : null)],
  ['its saved layer is not answered whole', (at) => (savedForm(at) ? rowsOf([], { '@Microsoft.Dynamics.CRM.morerecords': true }) : null)],
  ['a 404', (at) => (savedForm(at) ? odata(404, '0x80060888', 'Resource not found for the segment') : null)],
  ['the first list is not whole', (at) => (savedForm(at) ? rowsOf([]) : publishedForm(at) ? rowsOf([], { '@Microsoft.Dynamics.CRM.morerecords': true }) : null)],
]) {
  test(`REAL BUNDLE: a pinned form still stops the run when nothing proves it gone: ${what}`, async () => {
    const { state, run } = await pinnedWorld((at) => answer(at) || (publishedForm(at) ? rowsOf([]) : null));
    const { result, lines } = await run();
    assert.deepStrictEqual((result.survivors || []).map((r) => r.step), [PINNED_STEP], lines.join('\n'));
    assert.match(result.errors.at(-1).message, /pinned formId 6f3c1b2a-0000-4000-8000-00000000f001 does not exist/);
    assert.deepStrictEqual([...state.tables], ['new_order', 'new_item']);
  });
}

test('REAL BUNDLE: a pin that names a form of another table still stops the run', async () => {
  const other = { status: 200, headers: {}, body: { value: [{ formid: PINNED, objecttypecode: 'account', type: 2, name: 'Item' }] } };
  const { run } = await pinnedWorld((at) => (publishedForm(at) ? other : null));
  const { result } = await run();
  assert.deepStrictEqual(result.survivors.map((r) => r.step), [PINNED_STEP]);
  assert.match(result.errors.at(-1).message, /belongs to table 'account'/);
});

test('REAL BUNDLE: a pinned form of a table that is gone is passed over too, before and after another form of it', async () => {
  const spec = { ...SPEC, forms: [{ name: 'Item', entity: 'new_Item', formId: PINNED }, { name: 'Item two', entity: 'new_Item' }, { name: 'Item three', entity: 'new_Item', formId: SIBLING }] };
  const { state, run } = await pinnedWorld((at) => (savedForm(at) || (publishedForm(at) && /formid eq/.test(at)) ? rowsOf([]) : null), spec);
  state.tables.delete('new_item');
  const { result, lines } = await run();
  assert.deepStrictEqual(result.errors, [], lines.join('\n'));
  assert.deepStrictEqual([...state.tables], []);
});

test('REAL BUNDLE: a pinned form that is there after its table was read as gone stops the run', async () => {
  const spec = { ...SPEC, forms: [{ name: 'Item two', entity: 'new_Item' }, { name: 'Item', entity: 'new_Item', formId: PINNED }] };
  const { state, run } = await pinnedWorld((at) => (publishedForm(at) ? (/formid eq/.test(at) ? rowsOf([PINNED]) : notInCache('new_item')) : at === LIST ? listOf([]) : null), spec);
  const { result, sent } = await run();
  assert.match(result.errors.at(-1).message, LATER);
  assert.deepStrictEqual(sent.filter((r) => /^DELETE \/(systemforms|EntityDef)/.test(r)), []);
  assert.ok(state.tables.has('new_item'));
});
