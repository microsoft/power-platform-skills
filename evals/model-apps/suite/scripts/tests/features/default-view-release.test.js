'use strict'; // @test area=features layer=unit kind=behaviour
// When a held default view is let go (engine/features/views/default-view-release.js): which answers of the service count as "exactly what was sent".
const test = require('node:test');
const assert = require('node:assert/strict');
const { releaseHeldViews } = require('../../../../../../plugins/model-apps/engine/features/views/default-view-release.js');
const { setupSaveConflicts } = require('../../../../../../plugins/model-apps/engine/build/writer/run-save-conflicts.js');

const ID = '00000000-0000-4000-8000-0000000000a1';
const SENT = { name: 'Active Loans', description: '', fetchxml: '<fetch/>', layoutxml: '<grid><row><cell name="a_name" width="300" /></row></grid>', returnedtypecode: 'a_loan' };
const ok = (row) => ({ status: 200, body: { savedqueryid: ID, '@odata.etag': 'W/"7"', versionnumber: 7, ...row } });
/** One held view and the answer the service gives to the read of it: what was asked, what was let go, whose copy was taken, and the stop. */
async function held(answer, { sent = SENT, approved, copy = '7' } = {}) {
  const [asked, released, taken] = [[], [], []];
  const sdk = { dataverse: { get: async (path) => { asked.push(path); if (answer instanceof Error) throw answer; return answer; } }, getArtifact: async () => ({ columns: [] }), fetchArtifact: async (type, id) => { taken.push(id); } };
  const conflicts = { takeView: async () => false, takeViewCopy: async () => false, defaultView: () => ({ check: async () => {}, settled: () => {} }), viewVersion: () => copy, holdView: async () => {} };
  let stop = null;
  try {
    await releaseHeldViews(sdk, [{ logical: 'a_loan', id: ID, sent }], { environment: 'https://contoso.crm.dynamics.com', approved, sha256Hex: (text) => require('node:crypto').createHash('sha256').update(text).digest('hex'), conflicts, release: (...args) => released.push(args) });
  } catch (error) { stop = error; }
  return { asked, released, taken, stop };
}

test('a held view goes when every column that was sent is there as it was sent; an empty text and none are one', async () => {
  for (const description of ['', null]) {
    const { asked, released, taken, stop } = await held(ok({ ...SENT, description }));
    assert.deepEqual([stop, released, taken], [null, [['a_loan', ID]], [ID]]);
    assert.equal(asked.length, 3, 'judged once, and after the copy was taken its version once more, in the saved and in the published row');
    assert.match(asked[0], /\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=savedqueryid,name,description,fetchxml,layoutxml,returnedtypecode,versionnumber$/, 'the saved layer, and all that was sent');
  }
});

test('a column that holds nothing is not in the answer at all, and that is as good as an empty text; a view without its columns is no whole answer', async () => {
  const { description: _, ...rest } = SENT;
  for (const sent of [SENT, { ...SENT, description: null }]) assert.deepEqual((await held(ok(rest), { sent })).released, [['a_loan', ID]]);
  const { released, stop } = await held(ok(rest), { sent: { ...SENT, description: 'Ours.' } });
  assert.deepEqual([released, stop.code], [[], 'default-view-held']);
  assert.match(stop.message, /sent: .*description "Ours\."/);
});

test('XML counts as what was sent in the spelling the service stores it in, and in no other', async () => {
  const sent = { formxml: '<form><labels><label description="Kim&apos;s &amp; &lt;x&gt;" languagecode="1033"></label></labels>\n  <data  />text</form>' };
  const { isAsSent } = require('../../../../../../plugins/model-apps/engine/transport/saved-row.js');
  assert.ok(isAsSent({ formxml: '<form><labels><label description="Kim\'s &amp; &lt;x&gt;" languagecode="1033" /></labels><data />text</form>' }, sent));
  for (const other of ['<form><labels><label description="Kims &amp; &lt;x&gt;" languagecode="1033" /></labels><data />text</form>', '<form><labels><label description="Kim\'s &amp; &lt;x&gt;" languagecode="1033" /></labels><data /> text</form>', '<form><labels><label languagecode="1033" description="Kim\'s &amp; &lt;x&gt;" /></labels><data />text</form>', null]) assert.ok(!isAsSent({ formxml: other }, sent), String(other));
  assert.ok(isAsSent({ formxml: '<a b="1 > 2"/><!-- "odd -->' }, { formxml: '<a b="1 > 2"/><!-- "odd -->' }));
  // Where the text itself may be meant, nothing is taken for the same but the same.
  for (const [sent, there] of [['<form><data><![CDATA[a&apos;b]]></data></form>', "<form><data><![CDATA[a'b]]></data></form>"], ['<form><data><![CDATA[a]]> <b/></data></form>', '<form><data><![CDATA[a]]><b/></data></form>'],
    ['<form><data xml:space="preserve"> </data></form>', '<form><data xml:space="preserve" /></form>'], ["<form xml:space='preserve'><a/> <b/></form>", "<form xml:space='preserve'><a/><b/></form>"]]) {
    assert.ok(!isAsSent({ formxml: there }, { formxml: sent }), sent);
    assert.ok(isAsSent({ formxml: sent }, { formxml: sent }));
  }
  assert.ok(!isAsSent({ name: "Kim's" }, { name: 'Kim&apos;s' }), 'a text is not XML');
});

test('the copy that is taken has to be of the version the row had when it was judged, after an exact match and after an approval', async () => {
  const first = await held(ok({ ...SENT, name: 'other' }));
  const approved = new Set([/overwrite:([^"]+)"/.exec(first.stop.message)[1]]);
  for (const [row, more] of [[SENT, {}], [{ ...SENT, name: 'other' }, { approved }]]) {
    assert.equal((await held(ok(row), more)).stop, null);
    const { released, stop } = await held(ok(row), { ...more, copy: '8' });
    assert.deepEqual([stop && stop.code, released], ['default-view-held', []]);
    assert.match(stop.message, /^Run the same command again: someone saved the default view/);
  }
});

test('one column that differs keeps the hold, and the stop names it', async () => {
  for (const column of Object.keys(SENT)) {
    const { released, taken, stop } = await held(ok({ ...SENT, [column]: 'other' }));
    assert.deepEqual([stop && stop.code, released, taken], ['default-view-held', [], []], column);
    assert.match(stop.message, /--authorize "overwrite:held-view:a_loan\/[0-9a-f-]{36}@[0-9a-f]{12}"/);
    assert.match(stop.message, column === 'layoutxml' ? /there now: columns none/ : new RegExp(`there now: .*${column} "other"`), column);
  }
});

test('a read that fails or is not whole keeps the hold, and no approval is offered for it', async () => {
  const { layoutxml: _, ...part } = SENT;
  const answers = [Object.assign(new Error('reset'), { code: 'ECONNRESET' }), { status: 503, body: '' }, { status: 404, body: { error: { code: '0x80060888' } } }, { status: 200, body: '<html>' }, ok(part), ok({ ...SENT, fetchxml: {} }), { status: 200, body: { ...SENT, savedqueryid: 'another' } }];
  for (const answer of answers) {
    const { released, taken, stop } = await held(answer);
    assert.deepEqual([stop && stop.code, released, taken], ['default-view-held', [], []]);
    assert.match(stop.message, /^Run the same command again: /);
    assert.doesNotMatch(stop.message, /--authorize/);
  }
});

test('a held view that is gone is held no more, and no copy of it is asked for', async () => {
  const { released, taken, stop } = await held({ status: 404, body: { error: { code: '0x80040217', message: `savedquery With Id = ${ID} Does Not Exist` } } });
  assert.deepEqual([stop, released, taken], [null, [['a_loan', ID]], []]);
});

test('what a view or a form was sent is the last save of it in the run, and known only where every column of that is a plain value', () => {
  const heard = (...bodies) => {
    const run = { spec: { app: { uniqueName: 'desk' } }, opts: { apply: true, env: 'https://contoso.crm.dynamics.com' }, provision: {}, ports: { saveConflicts: { any: () => false }, leases: { workspaceOf: () => 'w' } } };
    setupSaveConflicts(run);
    for (const body of bodies) run.saveConflicts.heard('patch', [`https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries(${ID.toUpperCase()})?$select=savedqueryid`, body]);
    run.saveConflicts.heard('post', ['https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml', { ParameterXml: '' }]);
    return run.saveConflicts.sentOf(ID);
  };
  assert.deepEqual(heard(SENT), SENT);
  assert.deepEqual(heard({ ...SENT, name: 'Other' }, JSON.stringify(SENT)), SENT);
  for (const body of [{ ...SENT, 'ownerid@odata.bind': '/systemusers(1)' }, { ...SENT, name: { a: 1 } }, {}, 'text', undefined]) assert.equal(heard(SENT, body), null);
  assert.equal(heard(), null);
});

test('of a saved change that is not published only what a build adds is its own; everything else is somebody\'s, and said', () => {
  const { changesNotPublished } = require('../../../../../../plugins/model-apps/engine/features/views/default-view-additions.js');
  const COLS = [['a_name', 300], ['a_code', 150], ['a_size', 150]].map(([name, width]) => ({ name, width }));
  const view = ({ cells = 'a_name 300,a_code 150', filter = '<condition attribute="statecode" operator="eq" value="0" />', order = '', description = null } = {}) => {
    const shown = cells.split(',').map((cell) => cell.split(' '));
    return { name: 'Active Loans', description, layoutxml: `<grid name="resultset"><row name="result" id="a_loanid">${shown.map(([name, width, more = '']) => `<cell name="${name}" width="${width}" ${more}/>`).join('')}</row></grid>`,
      fetchxml: `<fetch version="1.0"><entity name="a_loan">${shown.map(([name]) => `<attribute name="${name}" />`).join('')}${order}<filter type="and">${filter}</filter></entity></fetch>` };
  };
  const list = (value) => `<condition attribute="a_kind" operator="in"><value>${value}</value></condition>`;
  for (const [saved, live, lines] of [
    [{}, {}, []],
    [{ cells: 'a_name 300,a_code 150,a_size 150' }, {}, []],
    [{ cells: 'a_name 300,a_code 150,a_size 150' }, { cells: 'a_name 300,createdon 125' }, []],
    [{ cells: 'a_name 300,a_code 420,a_size 150' }, {}, ['a_code: 150 wide, saved as 420']],
    [{ cells: 'a_name 300,a_code 150,a_size 99' }, {}, ['a_size: added, 99 wide']],
    [{ cells: 'a_name 300,a_code 150,a_theirs 150' }, {}, ['a_theirs: added, 150 wide']],
    [{ cells: 'a_name 300' }, {}, ['a_code: taken out']],
    [{ cells: 'a_code 150,a_name 300' }, {}, ['the order of the columns: a_name, a_code, saved as a_code, a_name']],
    [{ cells: 'a_name 300,a_code 150 imageproviderfunctionname="icon"' }, {}, ['a_code: how the column is shown']],
    [{ order: '<order attribute="a_code" />' }, {}, ['its filter, its sort order or the tables it is joined to']],
    [{ filter: list(1) }, { filter: list(2) }, ['its filter, its sort order or the tables it is joined to']],
    [{ description: 'Theirs.' }, {}, ['description: nothing, saved as "Theirs."']],
  ]) assert.deepEqual(changesNotPublished(view(saved), view(live), COLS), lines, JSON.stringify([saved, live]));
  assert.deepEqual(changesNotPublished({ ...view(), layoutxml: '<grid' }, view(), COLS), ['its columns or its filter, which could not be read here']);
});
