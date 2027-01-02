'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The one comparison of a saved row with what its create sent (engine/contract/sent-create.js): two measured differences are none, everything else is one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { columnsOf, sentCreateOf, isColumns, selectOf, differencesOf } = require('../../../../../plugins/model-apps/engine/contract/sent-create.js');

const ID = '4de629f9-5b22-58a6-9cd4-0c0285f31fc4';
const URL = 'https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid';
const FETCH = '<fetch version="1.0" mapping="logical"><entity name="contoso_item"><attribute name="contoso_name"/><order attribute="contoso_name" descending="false"/><filter type="and"><condition attribute="contoso_name" operator="eq" value="a /&gt; &quot;b"/><condition attribute="contoso_kind" operator="in"><value>O\'Brien /  x</value></condition></filter></entity></fetch>';
// As Dataverse stored it: the row's id on <fetch>, a space before each "/>".
const STORED = FETCH.replace('<fetch ', `<fetch savedqueryid="${ID}" `).replace(/\/>/g, ' />');
const SENT = { savedqueryid: ID, name: 'Open <items> é 日本', description: '', fetchxml: FETCH, layoutxml: '<grid name="resultset"><row name="result" id="contoso_itemid"><cell name="contoso_name" width="200"/></row></grid>', returnedtypecode: 'contoso_item', querytype: 0, isdefault: false };
const ROW = { ...SENT, '@odata.etag': 'W/"1"', description: null, fetchxml: STORED, statecode: 0 };
const columns = columnsOf('view', SENT, ID);

test('a view reads back as it was sent: the two measured spellings are no difference', () => {
  assert.deepEqual(differencesOf('view', columns, ROW), []);
  assert.deepEqual(differencesOf('view', columns, { ...ROW, fetchxml: FETCH }), [], 'stored as it was sent, as after an update');
  assert.deepEqual(selectOf('view', columns), ['savedqueryid', 'description', 'fetchxml', 'isdefault', 'layoutxml', 'name', 'querytype', 'returnedtypecode', 'statecode']);
});

test('anything else is a difference, in the column it is in', () => {
  for (const [what, change, where] of [
    ['a name', { name: 'Open <items> e 日本' }, 'name'],
    ['white space in a name', { name: `${SENT.name} ` }, 'name'],
    ['a description', { description: 'by Ana' }, 'description'],
    ['a space before "/>" in the layout, which is stored as sent', { layoutxml: SENT.layoutxml.replace(/\/>/g, ' />') }, 'layoutxml'],
    ['the id column a designer adds', { fetchxml: STORED.replace('<order', '<attribute name="contoso_itemid"/><order') }, 'fetchxml'],
    ['the id of another row', { fetchxml: STORED.replace(ID, ID.replace('4de', '5de')) }, 'fetchxml'],
    ['an order of attributes', { fetchxml: STORED.replace('version="1.0" mapping="logical"', 'mapping="logical" version="1.0"') }, 'fetchxml'],
    ['a value between two tags', { fetchxml: STORED.replace('O\'Brien /  x', 'O\'Brien / x') }, 'fetchxml'],
    ['a value that holds "/>"', { fetchxml: STORED.replace('a /&gt;', 'a/&gt;') }, 'fetchxml'],
    ['XML that is cut off', { fetchxml: STORED.slice(0, -3) }, 'fetchxml'],
    ['a column that is gone', { layoutxml: undefined }, 'layoutxml'],
    ['a number as text', { querytype: '0' }, 'querytype'],
    ['a row that is switched off', { statecode: 1 }, 'statecode'],
    ['a row that does not say that it is on', { statecode: undefined }, 'statecode'],
  ]) assert.deepEqual(differencesOf('view', columns, { ...ROW, ...change }), [where], what);
});

test('a form is compared byte for byte, and a description that was not sent counts as none', () => {
  const sent = { formid: ID, name: 'Item', type: 2, objecttypecode: 'contoso_item', formxml: '<form><tabs/></form>' };
  const form = columnsOf('form', sent, ID);
  const row = { ...sent, description: null, formactivationstate: 1 };
  assert.deepEqual(differencesOf('form', form, row), []);
  assert.deepEqual(differencesOf('form', form, { ...row, formxml: '<form headerdensity="HighWithControls"><tabs/></form>' }), ['formxml'], 'what the designer adds');
  assert.deepEqual(differencesOf('form', form, { ...row, formxml: '<form><tabs /></form>' }), ['formxml']);
  assert.deepEqual(differencesOf('form', form, { ...row, description: 'by Ana' }), ['description']);
  assert.deepEqual(differencesOf('form', form, { ...row, formactivationstate: 0 }), ['formactivationstate']);
  const { statecode, ...chart } = { savedqueryvisualizationid: ID, name: 'By kind', datadescription: '<d/>' };
  assert.deepEqual(differencesOf('chart', columnsOf('chart', chart, ID), { ...chart, statecode }), [], 'a chart has no state');
});

test('only the plain create of a view, chart or form is written down', () => {
  const body = JSON.stringify(SENT);
  assert.deepEqual(sentCreateOf({ method: 'POST', url: URL, body }), { family: 'view', id: ID, columns });
  assert.equal(isColumns(columns), true);
  for (const [what, request] of Object.entries({
    'an update': { method: 'PATCH', url: URL.replace('?', `(${ID})?`), body },
    'another collection': { method: 'POST', url: URL.replace('savedqueries', 'accounts'), body },
    'an action on the collection': { method: 'POST', url: URL.replace('savedqueries', 'savedqueries/Microsoft.Dynamics.CRM.CreateMultiple'), body },
    'a batch': { method: 'POST', url: URL.replace('savedqueries', '$batch'), body: '--batch' },
    'no id': { method: 'POST', url: URL, body: JSON.stringify({ name: 'x' }) },
    'a column that does not read back under its name': { method: 'POST', url: URL, body: JSON.stringify({ ...SENT, 'solutionid@odata.bind': '/solutions(1)' }) },
    'text that is no JSON': { method: 'POST', url: URL, body: '{' },
    'no text': { method: 'POST', url: URL, body: undefined },
  })) assert.equal(sentCreateOf(request), null, what);
  for (const bad of [null, [], {}, { name: 'x' }, { 'a b': '0'.repeat(64) }]) assert.equal(isColumns(bad), false);
});
