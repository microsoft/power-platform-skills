'use strict'; // @test area=features layer=unit kind=behaviour
// The verify command's wider reads (engine/verify/setting-reads.js) only ever add warnings: what passes or fails, its code and its words are the old
// reads', over the vendored SDK. Each answer below is given to the wider read alone, and then to both: the outcome is the old reader's, and the settings are
// known only from one plain, complete page. build/setting-checks-command.test.js has the same through the verify command.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const at = (...parts) => require(path.join(PLUGIN_ROOT, ...parts));
const { withThrowawaySdk } = at('scripts', 'host', 'throwaway-sdk.js');
const { createAzHttpClient } = at('scripts', 'host', 'sdk-http-client.js');
const { readerFor } = at('scripts', 'verify-model-app.js');
const { withSettings } = at('engine', 'verify', 'setting-reads.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ID = '22222222-2222-4222-8222-2222222222a1';
const MORE = '@Microsoft.Dynamics.CRM.morerecords';
const COLUMN = { LogicalName: 'new_a', SchemaName: 'new_A', AttributeType: 'String', IsCustomAttribute: true, DisplayName: { UserLocalizedLabel: { Label: 'Name' } }, RequiredLevel: { Value: 'None', CanBeChanged: true }, IsValidForCreate: true, IsValidForRead: true, IsValidForUpdate: false, IsCustomizable: { Value: true } };
const BUTTON = { appactionid: ID, type: 0, buttonlabeltext: 'Go', onclickeventjavascriptfunctionname: 'App.go', OnClickEventJavaScriptWebResourceId: { name: 'new_lib.js' } };
const VIEW = { savedqueryid: ID, layoutxml: '<grid />', fetchxml: '<fetch />', statecode: 0 };
const FORM = { formid: ID, isdefault: true, formxml: '<form />', formactivationstate: 1 };
const TABLE = { MetadataId: ID, IsQuickCreateEnabled: false };
const SPEC = { entities: [{ schemaName: 'new_Ticket', columns: [{ schemaName: 'new_A', type: 'Text' }] }] };
const link = (set) => ORIGIN + '/api/data/v9.0/' + set + '?$skiptoken=p1';
// The five reads: how each is asked, whether a request is its wider one, the collection and a row of it, and where its settings are kept.
const READS = {
  columns: { ask: (r) => r.findColumns('new_ticket'), set: "EntityDefinitions(LogicalName='new_ticket')/Attributes", wide: /IsCustomizable/, row: COLUMN, kept: (s) => s.columns.get('new_ticket') },
  buttons: { ask: (r) => r.commandBar('new_Ticket'), set: 'appactions', wide: /onclickevent/, row: BUTTON, kept: (s) => s.bars.get('new_Ticket') },
  view: { ask: (r) => r.queryRecords('savedquery', { select: ['savedqueryid', 'layoutxml', 'fetchxml'], filter: 'savedqueryid eq ' + ID, top: 1 }), set: 'savedqueries', wide: /statecode/, row: VIEW, kept: (s) => s.viewStates.get(ID) },
  form: { ask: (r) => r.formRow('new_ticket', ID), set: 'systemforms', wide: /formactivationstate/, row: FORM, kept: (s) => s.formStates.get(ID) },
};

// What a reader makes of the answers: { value } or how it refuses; what was sent; what it kept. "meet(wide, page)" answers { statusCode, body } or null.
async function outcome(read, meet, decorate) {
  const sent = [];
  const request = async ({ url }) => {
    const asked = decodeURIComponent(url);
    sent.push(asked.slice(asked.indexOf('/api/data/') + 15));
    const own = meet(read.wide.test(asked) && asked.includes('$select'), /skiptoken/.test(asked));
    if (own && own.error) throw own.error;
    const { statusCode, body } = own || { statusCode: 200, body: { value: [read.row] } };
    return { statusCode, headers: {}, body: typeof body === 'string' ? body : body === undefined ? '' : JSON.stringify(body) };
  };
  const httpClient = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request, sleep: async () => {} });
  return withThrowawaySdk({ env: ORIGIN, httpClient, prefix: 'setting-reads-' }, async (make) => {
    const sdk = make();
    const old = readerFor(sdk, 'contoso_app', {});
    const { reader, seen } = decorate ? withSettings(old, sdk, SPEC) : { reader: old };
    let got;
    try {
      const value = await read.ask(reader);
      got = { value: Array.isArray(value) ? value.map(({ requiredLevel, isValidForCreate, isValidForRead, isValidForUpdate, customizable, statecode, ...row }) => row) : value && typeof value === 'object' ? (({ active, ...row }) => row)(value) : value };
    } catch (error) { got = { code: error.code, statusCode: error.statusCode, message: error.message }; }
    return { got, sent, kept: decorate && read.kept(seen) };
  });
}

const list = (more) => (row) => ({ statusCode: 200, body: { value: [row], ...more } });
const answers = (set) => ({
  'a refusal': () => ({ statusCode: 403, body: { error: { code: '0x80040220', message: 'No access.' } } }),
  'a refusal with its reason at the top': () => ({ statusCode: 403, body: { Message: 'Authorization has been denied for this request.' } }),
  'a refusal as text': () => ({ statusCode: 403, body: 'Blocked by the proxy' }),
  'a column it does not know': () => ({ statusCode: 400, body: { error: { code: '0x80060888', message: 'Could not find a property.' } } }),
  'not found': () => ({ statusCode: 404, body: { error: { code: '0x80060888', message: 'Resource not found.' } } }),
  'a version conflict': () => ({ statusCode: 412, body: { error: { code: '0x80060882', message: 'The version does not match.' } } }),
  'a fault of the service': () => ({ statusCode: 500, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } }),
  'no answer': () => ({ error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) }),
  'rows, and more that no link leads to': list({ [MORE]: true }),
  'rows, and something that is no claim': list({ [MORE]: 'yes' }),
  'rows beside an error': list({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }),
  'a link to a next page': list({ '@odata.nextLink': link(set) }),
  'a relative link': list({ '@odata.nextLink': set + '?$skiptoken=p1' }),
  'a link that is none': list({ '@odata.nextLink': 7 }),
  'an empty page that counts rows': () => ({ statusCode: 200, body: { value: [], '@odata.count': 3 } }),
  'rows with a count': list({ '@odata.count': 1 }),
  'no list': () => ({ statusCode: 200, body: { value: 'none' } }),
  'a sign-in page': () => ({ statusCode: 200, body: '<html>Sign in</html>' }),
  'an answer cut off': () => ({ statusCode: 200, body: '{"value":[{"a"' }),
  'accepted and not done': (row) => ({ ...list({})(row), statusCode: 202 }),
  'nothing': () => ({ statusCode: 204, body: undefined }),
});

for (const [name, read] of Object.entries(READS)) {
  test(name + ': one plain page is one request, the same rows as before, and its settings', async () => {
    const old = await outcome(read, () => null, false);
    const now = await outcome(read, () => null, true);
    assert.deepEqual(now.got, old.got);
    assert.deepEqual([now.sent.length, read.wide.test(now.sent.at(-1)), old.sent.some((line) => read.wide.test(line))], [old.sent.length, true, false]);
    assert.ok(now.kept && !now.kept.why, JSON.stringify(now.kept));
  });
  test(name + ': one plain page with no row is what it was: nothing is there', async () => {
    const none = () => ({ statusCode: 200, body: { value: [] } });
    const [old, now] = [await outcome(read, none, false), await outcome(read, none, true)];
    assert.deepEqual([now.got, now.sent.length], [old.got, old.sent.length + 1], 'the old read is asked before anything fails');
    if (name === 'buttons') assert.deepEqual(now.got, { value: false });
  });
  test(name + ': a plain page that lacks what is looked for fails nothing: the old read decides', async () => {
    const healthy = await outcome(read, () => null, false);
    const short = { 'no row': [], ...(name === 'columns' ? { 'another column': [{ ...COLUMN, LogicalName: 'new_b' }], 'a column of another type': [{ ...COLUMN, AttributeType: 'Money' }] } : {}) };
    for (const [what, value] of Object.entries(short)) {
      const { got, sent, kept } = await outcome(read, (wide) => (wide ? { statusCode: 200, body: { value } } : null), true);
      assert.deepEqual([got, sent.length], [healthy.got, healthy.sent.length + 1], what);
      assert.equal(kept.why, 'the read of its settings: its answer left out what is there', what);
    }
  });
  test(name + ': whatever else the wider read answers, the old read decides, and the settings are not known', async (t) => {
    for (const [what, answer] of Object.entries(answers(read.set))) {
      await t.test(what, async () => {
        // To the wider read alone: the old one has its rows as ever.
        const healthy = await outcome(read, () => null, false);
        const alone = await outcome(read, (wide) => (wide ? answer(read.row) : null), true);
        assert.deepEqual(alone.got, healthy.got, 'the wider read alone is refused');
        // To both: the old reader's own refusal, its code and its words, or what it makes of the answer.
        const old = await outcome(read, (wide, next) => (next ? null : answer(read.row)), false);
        const both = await outcome(read, (wide, next) => (next ? null : answer(read.row)), true);
        assert.deepEqual(both.got, old.got, 'both are refused');
        if (name === 'columns' || name === 'buttons') assert.match(alone.kept.why, /^the read of its settings: (it was answered HTTP \d+|it got no answer|its answer was not one complete list)$/);
        // The SDK judges these two, the wider one as the old one: taken only where it takes the same answer.
        else if (alone.kept && !alone.kept.why) assert.ok('value' in old.got, what + ': taken');
      });
    }
  });
}

test('a table: whatever the wider read of its id answers, the old one decides', async () => {
  const wanted = async (meet, decorate) => {
    const sent = [];
    const { appEntityComponentsFor } = at('engine', 'managed', 'app-components.js');
    const body = (url) => (/appmodules\(/.test(url) || /appmodules\?/.test(url) ? { value: [{ appmoduleid: ID, appmoduleidunique: ID, componentstate: 0 }] } : /appmodulecomponents/.test(url) ? { value: [{ objectid: ID, componenttype: 1 }] } : TABLE);
    const client = { get: async (url) => { sent.push(url); return meet(url) || { status: 200, body: body(url) }; }, apiUrl: (p) => ORIGIN + p };
    const sdk = { dataverse: client, queryRecords: async () => [{ appmoduleid: ID, appmoduleidunique: ID }] };
    const plain = { appEntityComponents: (tables, readTable) => appEntityComponentsFor(sdk, 'contoso_app', tables, sdk.queryRecords, readTable) };
    const { reader, seen } = decorate ? withSettings(plain, sdk, SPEC) : { reader: plain };
    return { answer: await reader.appEntityComponents(['new_ticket']), sent: sent.filter((url) => /EntityDefinitions/.test(url)), kept: decorate && seen.quickCreate.get('new_ticket') };
  };
  const wide = (answer) => (url) => (/IsQuickCreateEnabled/.test(url) ? answer : null);
  const any = (answer) => (url) => (/EntityDefinitions/.test(url) ? answer : null);
  const old = await wanted(() => null, false);
  const now = await wanted(() => null, true);
  assert.deepEqual([now.answer, now.sent.length, now.kept], [old.answer, old.sent.length, { on: false }]);
  for (const answer of [{ status: 403, body: { error: { message: 'No access.' } } }, { status: 404, body: {} }, { status: 200, body: null }, { status: 200, body: {} }, { status: 200, body: { ...TABLE, error: { code: '1' } } }]) {
    const alone = await wanted(wide(answer), true);
    assert.deepEqual(alone.answer, old.answer);
    assert.match(alone.kept.why, /^the read of its settings: /);
    assert.deepEqual((await wanted(any(answer), true)).answer, (await wanted(any(answer), false)).answer);
  }
});
