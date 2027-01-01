'use strict'; // @test area=features layer=unit kind=behaviour
// verify reads the columns of a table itself (engine/verify/setting-reads.js readVerifyColumns), to have their settings in the same request. Every answer the
// vendored SDK's findColumns refuses is refused by it too, with the same code, status and words, and every list it takes is the same list: the two are asked
// over the same client and the same answers.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const at = (...parts) => require(path.join(PLUGIN_ROOT, ...parts));
const { withThrowawaySdk } = at('scripts', 'host', 'throwaway-sdk.js');
const { createAzHttpClient } = at('scripts', 'host', 'sdk-http-client.js');
const { requestClientOf } = at('engine', 'transport', 'dataverse-requests.js');
const { familiesOf } = at('engine', 'support', 'sdk-families.js');
const { readVerifyColumns, readCommandRows } = at('engine', 'verify', 'setting-reads.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const column = (name) => ({ LogicalName: name, SchemaName: name, AttributeType: 'String', IsCustomAttribute: true, DisplayName: { UserLocalizedLabel: { Label: 'Name' } } });
const MORE = '@Microsoft.Dynamics.CRM.morerecords';
const link = (n) => `${ORIGIN}/api/data/v9.0/EntityDefinitions(LogicalName='new_ticket')/Attributes?$skiptoken=p${n}`;
const page = (body, statusCode = 200) => ({ statusCode, body });
const list = (more) => page({ value: [column('new_a')], ...more });

// What one of the two makes of these pages, a page after the first addressed by its link: its rows, or how it refuses.
async function outcome(pages, read) {
  const request = async ({ url }) => {
    const n = /skiptoken=p(\d)/.exec(decodeURIComponent(url));
    const { statusCode, body } = pages[n ? Number(n[1]) : 0];
    return { statusCode, headers: {}, body: typeof body === 'string' ? body : body === undefined ? '' : JSON.stringify(body) };
  };
  const httpClient = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request, sleep: async () => {} });
  return withThrowawaySdk({ env: ORIGIN, httpClient, prefix: 'setting-reads-' }, async (make) => {
    try {
      return { rows: (await read(make())).map(({ logicalName, schemaName, displayName, attributeType, isCustom }) => ({ logicalName, schemaName, displayName, attributeType, isCustom })) };
    } catch (error) { return { code: error.code, statusCode: error.statusCode, message: error.message }; }
  });
}

const ANSWERS = {
  'a list': [list()],
  'no column': [page({ value: [] })],
  'two pages': [list({ '@odata.nextLink': link(1) }), page({ value: [column('new_b')] })],
  'a list that says nothing more exists': [list({ [MORE]: false })],
  'a refusal': [page({ error: { code: '0x80040220', message: 'No access.' } }, 403)],
  'a refusal with a capital letter': [page({ Error: { Code: '0x80040220', message: 'No access.' } }, 403)],
  'a refusal with its reason at the top': [page({ Message: 'Authorization has been denied for this request.' }, 403)],
  'a refusal as text': [page('Blocked by the proxy', 403)],
  'a refusal without a word': [page(undefined, 403)],
  'a table that is not there': [page({ error: { code: '0x80060888', message: 'Resource not found.' } }, 404)],
  'rows, and more that no link leads to': [list({ [MORE]: true })],
  'rows, and something that is no claim': [list({ [MORE]: 'yes' })],
  'rows beside an error': [list({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } })],
  'a link that is none': [list({ '@odata.nextLink': 7 })],
  'an empty link': [list({ '@odata.nextLink': '' })],
  'no list': [page({ value: 'none' })],
  'an object': [page({})],
  'a sign-in page': [page('<html>Sign in</html>')],
  'an answer cut off': [page('{"value":[{"LogicalName":"new_a"')],
  'an empty page that counts rows': [page({ value: [], '@odata.count': 3 })],
  'accepted and not done': [list(), 202].slice(0, 1).map((p) => ({ ...p, statusCode: 202 })),
  'rows of a change feed': [page({ value: [{ ...column('new_a'), '@removed': { reason: 'deleted' } }] })],
  'a second page that is refused': [list({ '@odata.nextLink': link(1) }), page({ error: { code: '0x80040220', message: 'No access.' } }, 403)],
  'a second page that is no list': [list({ '@odata.nextLink': link(1) }), page({})],
  'a link that comes back': [list({ '@odata.nextLink': link(1) }), list({ '@odata.nextLink': link(1) })],
};
for (const [what, pages] of Object.entries(ANSWERS)) {
  test(`the columns of a table, ${what}: as the SDK has it`, async () => {
    const sdk = await outcome(pages, (made) => familiesOf(made).discovery.findColumns('new_ticket'));
    assert.deepEqual(await outcome(pages, (made) => readVerifyColumns(requestClientOf(made), 'new_ticket')), sdk);
  });
}

const button = (name) => ({ appactionid: name, type: 0, buttonlabeltext: name, onclickeventjavascriptfunctionname: `App.${name}` });
test('a command bar is there when its first page has a row; what follows and cannot be read only leaves the rows open', async () => {
  const read = (pages) => outcome(pages, async (made) => { const bar = await readCommandRows(requestClientOf(made), 'new_Ticket'); assert.ok(bar); return [{ logicalName: bar.rows.length, schemaName: bar.whole }]; });
  const bar = (rows, whole) => ({ rows: [{ logicalName: rows, schemaName: whole, displayName: undefined, attributeType: undefined, isCustom: undefined }] });
  const first = page({ value: [button('a')], '@odata.nextLink': `${ORIGIN}/api/data/v9.0/appactions?$skiptoken=p1` });
  assert.deepEqual(await read([first, page({ value: [button('b')] })]), bar(2, true));
  assert.deepEqual(await read([first, page({ error: { code: '0x80040220', message: 'No access.' } }, 403)]), bar(1, false));
  assert.equal((await read([page({ error: { code: '0x80040220', message: 'No access.' } }, 403)])).statusCode, 403);
});
