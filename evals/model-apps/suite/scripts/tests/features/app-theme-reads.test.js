'use strict'; // @test area=features layer=unit kind=behaviour
// host/app-theme-reads.js: the strict read policy the theme helper runs its SDK reads under. A fake transport answers the
// exact read shapes the SDK's theme code sends (full URLs, the query percent-encoded once); each test pins what the
// policy concludes from one answer: placed and passed on, or APP_THEME_READ_INCOMPLETE with nothing concluded.

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs');
const {
  guardAppThemeReads, markThemeReadGuarded, isThemeReadGuarded, assertThemeReadGuard, withThemeReadScope, ambientThemeReads, isReadIncomplete,
  assertThemeIdentityConstraint, readThemeSettingIdentity, READ_INCOMPLETE, IDENTITY_UNPROVEN, MAX_PAGES, KEY_ATTRIBUTES,
  themeReadFacets,
} = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
const { scopedClient } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');
const { runScoped } = require('../../../../../../plugins/model-apps/engine/context/run-scope-gates.js');

const ROOT = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const APP = '11111111-1111-4111-8111-111111111111';
const THEME_DEF = '22222222-2222-4222-8222-222222222222';
const HEADER_DEF = '33333333-3333-4333-8333-333333333333';
const ROW = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const SOLUTION = '66666666-6666-4666-8666-666666666666';

const url = (path, params) => `${ROOT}${path}?${params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}`;
const ok = (value, extra = {}) => ({ status: 200, headers: {}, body: { value, ...extra } });
const ROWS_FILTER = `_parentappmoduleid_value eq ${APP} and (_settingdefinitionid_value eq ${THEME_DEF})`;
const DEFINITIONS = url('/settingdefinitions', [['$select', 'settingdefinitionid,uniquename,displayname'], ['$filter', "uniquename eq 'CustomThemeDefinition' or uniquename eq 'OverrideAppHeaderColor'"]]);
const PLAIN = url('/appsettings', [['$select', 'appsettingid,value,_settingdefinitionid_value'], ['$filter', ROWS_FILTER]]);
const UNPUBLISHED = url('/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()', [['$select', 'appsettingid,value,componentstate,_settingdefinitionid_value'], ['$filter', ROWS_FILTER]]);
const RESOURCE = url('/webresourceset', [['$select', 'webresourceid,name,webresourcetype'], ['$filter', "name eq 'contoso_/apptheme/a.xml'"]]);
const MEMBERS = url('/solutioncomponents', [['$select', 'objectid,componenttype'], ['$filter', `_solutionid_value eq ${SOLUTION} and (objectid eq ${ROW})`]]);
const SETTING = `${ROOT}/RetrieveSetting(SettingName='CustomThemeDefinition')`;
const OTHER_READ = url('/accounts', [['$select', 'name']]);

// `answers(url)` answers each GET; the log records every request the guard let through to the transport.
function transport(answers) {
  const log = [];
  return {
    log,
    async get(at) { log.push(`GET ${at}`); return answers(at); },
    async post(at) { log.push(`POST ${at}`); return { status: 204, headers: {}, body: null }; },
    async delete(at) { log.push(`DELETE ${at}`); return { status: 204, headers: {}, body: null }; },
  };
}

function guarded(answers) {
  const client = transport(answers);
  const guard = guardAppThemeReads(client);
  const sdk = markThemeReadGuarded({ withTransport: (wrap) => ({ dataverse: wrap(guard) }) }, guard);
  // A read is judged only when it carries a theme operation's scope: the operation sends through its theme read view
  // (ambientThemeReads.open), and `work(scope, dataverse, view)` reads through that view's client.
  const inScope = (work) => ambientThemeReads.open(sdk, { appId: APP }, (scope, view) => work(scope, view.dataverse, view));
  return { client, guard, sdk, inScope };
}

const routes = (table) => (at) => {
  for (const [prefix, answer] of table) if (at === prefix || at.startsWith(prefix)) return typeof answer === 'function' ? answer(at) : answer;
  return { status: 404, headers: {}, body: { error: { code: '0x80040217', message: 'not found' } } };
};

async function refused(promise, words) {
  const error = await promise.then(() => null, (e) => e);
  assert.ok(error, 'the read was refused');
  assert.equal(error.code, READ_INCOMPLETE);
  assert.ok(isReadIncomplete(error));
  if (words) assert.match(error.message, words);
  assert.doesNotMatch(error.message, /https?:|contoso_|\$filter/, 'the message names no URL and no value');
  return error;
}

test('outside every theme scope the client is used as it is; inside, an unplaceable answer is refused and marks the scope', async () => {
  const bad = ok([{ appsettingid: null, value: 'x', _settingdefinitionid_value: THEME_DEF }]);
  const { guard, inScope } = guarded(routes([[PLAIN, bad]]));
  assert.equal(await guard.get(PLAIN), bad, 'another feature\'s read through the same client is untouched');
  let seen;
  await refused(inScope(async (scope, dv) => { seen = scope; return dv.get(PLAIN); }), /published theme setting read answered a setting row with no id/);
  assert.deepEqual(seen.incomplete, { operation: 'published theme setting' });
  const other = ok([{ name: 'x' }]);
  const { guard: g2, inScope: s2 } = guarded(routes([[OTHER_READ, other]]));
  assert.equal(await s2((_, dv) => dv.get(OTHER_READ)), other, 'a read the theme code does not send is never judged');
});

test('a non-2xx answer stays the SDK\'s to report', async () => {
  const { guard, inScope } = guarded(routes([]));
  assert.equal((await inScope((_, dv) => dv.get(PLAIN))).status, 404);
});

test('definitions: a duplicate, an id-less or an unasked definition is refused; placed ones are recorded on the scope', async () => {
  const cases = [
    [[{ settingdefinitionid: THEME_DEF, uniquename: 'CustomThemeDefinition' }, { settingdefinitionid: OTHER, uniquename: 'CustomThemeDefinition' }], /twice/],
    [[{ settingdefinitionid: null, uniquename: 'CustomThemeDefinition' }], /no id/],
    [[{ settingdefinitionid: THEME_DEF, uniquename: 'SomethingElse' }], /did not ask for/],
    [[{ settingdefinitionid: THEME_DEF, uniquename: null }], /did not ask for/],
  ];
  for (const [rows, words] of cases) {
    const { guard, inScope } = guarded(routes([[DEFINITIONS, ok(rows)]]));
    await refused(inScope((_, dv) => dv.get(DEFINITIONS)), words);
  }
  const { guard, inScope } = guarded(routes([[DEFINITIONS, ok([{ settingdefinitionid: THEME_DEF.toUpperCase(), uniquename: 'CustomThemeDefinition' }, { settingdefinitionid: HEADER_DEF, uniquename: 'OverrideAppHeaderColor' }])]]));
  const definitions = await inScope(async (scope, dv) => { await dv.get(DEFINITIONS); return Object.fromEntries(scope.definitions); });
  assert.deepEqual(definitions, { CustomThemeDefinition: THEME_DEF, OverrideAppHeaderColor: HEADER_DEF });
});

test('setting rows: each row must be one placed row of the app and a definition the read asked for', async () => {
  const row = (extra) => ({ appsettingid: ROW, value: 'v', _settingdefinitionid_value: THEME_DEF, ...extra });
  const cases = [
    [PLAIN, [row({ _settingdefinitionid_value: OTHER })], /definition it did not ask for/],
    [PLAIN, [row({ value: 7 })], /not text/],
    [PLAIN, [row({ value: null })], /not text/],
    [PLAIN, [row(), row({ appsettingid: OTHER })], /two rows for one setting/],
    [PLAIN, [row({ _parentappmoduleid_value: OTHER })], /another app/],
    [UNPUBLISHED, [row({ componentstate: 2 })], /state it cannot place/],
  ];
  for (const [at, rows, words] of cases) {
    const { guard, inScope } = guarded(routes([[at, ok(rows)]]));
    await refused(inScope((_, dv) => dv.get(at)), words);
  }
});

test('the two projections of one setting are judged as a pair: only the layer shapes Dataverse keeps are placed', async () => {
  const pair = async (plainRows, unpublishedRows) => {
    const { guard, inScope } = guarded(routes([[PLAIN, ok(plainRows)], [UNPUBLISHED, ok(unpublishedRows)]]));
    return inScope(async (_, dv) => { await dv.get(PLAIN); return dv.get(UNPUBLISHED); });
  };
  const p = (value, id = ROW) => ({ appsettingid: id, value, _settingdefinitionid_value: THEME_DEF });
  const u = (value, componentstate, id = ROW) => ({ ...p(value, id), componentstate });
  // Placed: a draft never published, a published row, a published row with a draft over it, a pending removal, none.
  for (const [plainRows, unpublishedRows] of [[[], [u('a', 1)]], [[p('a')], [u('a', 0)]], [[p('a')], [u('b', 1)]], [[p('a')], []], [[], []]]) {
    assert.equal((await pair(plainRows, unpublishedRows)).status, 200, JSON.stringify([plainRows, unpublishedRows]));
  }
  await refused(pair([], [u('a', 0)]), /no published layer/);
  await refused(pair([p('a')], [u('a', 1, OTHER)]), /different row ids/);
  await refused(pair([p('a')], [u('b', 0)]), /projections differ/);
});

test('a web resource lookup by name is placed only as one row of that name with an id and a type', async () => {
  const row = (extra) => ({ webresourceid: ROW, name: 'contoso_/apptheme/a.xml', webresourcetype: 4, ...extra });
  const cases = [
    [[row(), row({ webresourceid: OTHER })], /more than one resource/],
    [[row({ name: 'contoso_/apptheme/b.xml' })], /another name/],
    [[row({ webresourceid: null })], /no id/],
    [[row({ webresourcetype: '4' })], /no type/],
  ];
  for (const [rows, words] of cases) {
    const { guard, inScope } = guarded(routes([[RESOURCE, ok(rows)]]));
    await refused(inScope((_, dv) => dv.get(RESOURCE)), words);
  }
  const { guard, inScope } = guarded(routes([[RESOURCE, ok([row({ name: 'CONTOSO_/apptheme/a.xml' })])]]));
  assert.equal((await inScope((_, dv) => dv.get(RESOURCE))).body.value.length, 1, 'a name matches ignoring case');
});

test('solution members: only the asked-for objects, each with a component type', async () => {
  for (const [rows, words] of [[[{ objectid: OTHER, componenttype: 61 }], /did not ask for/], [[{ objectid: ROW }], /no component type/]]) {
    const { guard, inScope } = guarded(routes([[MEMBERS, ok(rows)]]));
    await refused(inScope((_, dv) => dv.get(MEMBERS)), words);
  }
});

test('pages: every page is read and handed to the SDK as one answer with no continuation', async () => {
  const link = (n) => `${ROOT}/appsettings?$skiptoken=${n}`;
  const row = (id) => ({ appsettingid: id, value: 'v', _settingdefinitionid_value: THEME_DEF });
  const { guard, client, inScope } = guarded(routes([[PLAIN, ok([], { '@odata.nextLink': link(2) })], [link(2), ok([row(ROW)], { '@odata.nextLink': link(3) })], [link(3), ok([])]]));
  const answer = await inScope((_, dv) => dv.get(PLAIN));
  assert.deepEqual(answer.body, { value: [row(ROW)] });
  assert.equal(client.log.length, 3);
  // A no-id row on page 2 is refused like one on page 1.
  const second = guarded(routes([[PLAIN, ok([], { '@odata.nextLink': link(2) })], [link(2), ok([row(null)])]]));
  await refused(second.inScope((_, dv) => dv.get(PLAIN)), /no id/);
});

test('pages: a cycle, a foreign or other-API link, too many pages, a hidden remainder or a page with no rows is refused', async () => {
  const cases = [
    [{ [PLAIN]: ok([], { '@odata.nextLink': `${ROOT}/x?p=2` }), [`${ROOT}/x?p=2`]: ok([], { '@odata.nextLink': `${ROOT}/x?p=2` }) }, /cycle/],
    [{ [PLAIN]: ok([], { '@odata.nextLink': 'https://elsewhere.example.com/api/data/v9.2/appsettings?p=2' }) }, /off this environment/],
    [{ [PLAIN]: ok([], { '@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.1/appsettings?p=2' }) }, /off this environment/],
    [{ [PLAIN]: ok([], { '@odata.nextLink': 7 }) }, /malformed/],
    [{ [PLAIN]: ok([], { '@Microsoft.Dynamics.CRM.morerecords': true }) }, /more rows exist/],
    [{ [PLAIN]: { status: 200, headers: {}, body: { rows: [] } } }, /no list of rows/],
    [{ [PLAIN]: ok([], { '@odata.nextLink': `${ROOT}/x?p=2` }), [`${ROOT}/x?p=2`]: { status: 500, headers: {}, body: {} } }, /later page/],
  ];
  for (const [table, words] of cases) {
    const { guard, inScope } = guarded((at) => table[at] || { status: 404, headers: {}, body: {} });
    await refused(inScope((_, dv) => dv.get(PLAIN)), words);
  }
  // An endless chain stops at the page budget, having read exactly that many pages.
  const { guard, client, inScope } = guarded((at) => {
    const n = at === PLAIN ? 1 : Number(new URL(at).searchParams.get('p'));
    return ok([], { '@odata.nextLink': `${ROOT}/x?p=${n + 1}` });
  });
  await refused(inScope((_, dv) => dv.get(PLAIN)), new RegExp(`more than ${MAX_PAGES} pages`));
  assert.equal(client.log.length, MAX_PAGES);
});

test('pages: every continuation GET is sent with the options object the caller gave the first one', async () => {
  const link = (n) => `${ROOT}/appsettings?$skiptoken=${n}`;
  const options = Object.freeze({ headers: Object.freeze({ Prefer: 'odata.maxpagesize=1' }) });
  const answers = routes([[PLAIN, ok([], { '@odata.nextLink': link(2) })], [link(2), ok([], { '@odata.nextLink': link(3) })], [link(3), ok([])]]);
  const sent = [];
  const guard = guardAppThemeReads({ async get(at, given) { sent.push([at, given]); return answers(at); } });
  const { scope, facets, end } = themeReadFacets(markThemeReadGuarded({}, guard), { appId: APP });
  await runScoped({ end }, () => scopedClient(guard, facets).get(PLAIN, options));
  assert.deepEqual(sent.map(([at]) => at), [PLAIN, link(2), link(3)]);
  // The view stamps the scope on the options it sends (engine/context/request-scope.js); every page carries the same object.
  assert.ok(sent.every(([, given]) => given === sent[0][1]), 'each page is asked with the first request\'s own options');
  assert.equal(sent[0][1].headers, options.headers, 'the caller\'s options are what the view sent');
  assert.equal(scope.reads, 1);
});

test('a caller\'s error factory is called on the guard: its receiver is the guard of the client it was given', async () => {
  const client = transport(() => ({ status: 200, headers: {}, body: { rows: [] } }));
  let receiver;
  const makeError = function makeError(code, message) {
    receiver = this;
    return Object.assign(new Error(message), { code });
  };
  const guard = guardAppThemeReads(client, makeError);
  const { facets, end } = themeReadFacets(markThemeReadGuarded({}, guard), { appId: APP });
  const error = await runScoped({ end }, () => scopedClient(guard, facets).get(PLAIN)).then(() => null, (e) => e);
  assert.equal(error && error.code, READ_INCOMPLETE);
  assert.ok(receiver && receiver.client === client && receiver.makeError === makeError, 'the factory reads its receiver as the guard');
});

test('the resolved setting answer must carry a text value and a data type', async () => {
  for (const body of [{}, { SettingDetail: { Value: 1, DataType: 1 } }, { SettingDetail: { Value: '""' } }]) {
    const { guard, inScope } = guarded(routes([[SETTING, { status: 200, headers: {}, body }]]));
    await refused(inScope((_, dv) => dv.get(SETTING)));
  }
  const { guard, inScope } = guarded(routes([[SETTING, { status: 200, headers: {}, body: { SettingDetail: { Name: 'CustomThemeDefinition', Value: '""', DataType: 1 } } }]]));
  assert.equal((await inScope((_, dv) => dv.get(SETTING))).status, 200);
});

test('the resolved setting answer must be the setting asked for, and a theme setting must hold text (DataType 1)', async () => {
  const answer = (at, detail) => guarded(routes([[at, { status: 200, headers: {}, body: { SettingDetail: detail } }]]));
  const cases = [
    [{ Name: 'OtherSetting', Value: '""', DataType: 1 }, /another setting/],
    [{ Name: 7, Value: '""', DataType: 1 }, /another setting/],
    [{ Name: 'CustomThemeDefinition', Value: '""', DataType: -999 }, /no valid data type/],
    [{ Name: 'CustomThemeDefinition', Value: 'true', DataType: 2 }, /does not hold text/],
    [{ Name: 'CustomThemeDefinition', Value: '0', DataType: 0 }, /does not hold text/],
  ];
  for (const [detail, words] of cases) {
    const { guard, inScope } = answer(SETTING, detail);
    await refused(inScope((_, dv) => dv.get(SETTING)), words);
  }
  // Neighbours: a Name left out, or one in another case, is still the answer to this path.
  for (const Name of [undefined, 'customthemedefinition']) {
    const { guard, inScope } = answer(SETTING, { Name, Value: '""', DataType: 1 });
    assert.equal((await inScope((_, dv) => dv.get(SETTING))).status, 200, String(Name));
  }
  const header = `${ROOT}/RetrieveSetting(SettingName='OverrideAppHeaderColor',AppUniqueName='contoso_app')`;
  await refused((() => { const { guard, inScope } = answer(header, { Name: 'OverrideAppHeaderColor', Value: 'true', DataType: 2 }); return inScope((_, dv) => dv.get(header)); })(), /does not hold text/);
});

test('a solution lookup is placed only as one row, with an id, of the solution asked for', async () => {
  const at = (filter) => url('/solutions', [['$select', 'solutionid,uniquename,friendlyname,version,ismanaged'], ['$expand', 'publisherid($select=publisherid,uniquename,customizationprefix,customizationoptionvalueprefix)'], ['$filter', filter]]);
  const BY_NAME = at("uniquename eq 'ContosoCore'");
  const row = (extra) => ({ solutionid: SOLUTION, uniquename: 'ContosoCore', friendlyname: 'Contoso', version: '1.0.0.0', ismanaged: false, ...extra });
  const cases = [
    [BY_NAME, [row({ solutionid: null })], /solution with no id/],
    [BY_NAME, [row({ uniquename: 'OtherSolution' })], /did not ask for/],
    [BY_NAME, [row({ uniquename: undefined })], /did not ask for/],
    [BY_NAME, [row(), row({ solutionid: OTHER })], /more than one solution/],
    [at(`solutionid eq ${SOLUTION}`), [row({ solutionid: OTHER })], /did not ask for/],
  ];
  for (const [path, rows, words] of cases) {
    const { guard, inScope } = guarded(routes([[path, ok(rows)]]));
    await refused(inScope((_, dv) => dv.get(path)), words);
  }
  // Neighbours: the name matches ignoring case; no row is an answer (the SDK reports a missing solution itself).
  for (const rows of [[row({ uniquename: 'contosocore' })], []]) {
    const { guard, inScope } = guarded(routes([[BY_NAME, ok(rows)]]));
    assert.equal((await inScope((_, dv) => dv.get(BY_NAME))).body.value.length, rows.length);
  }
});

test('writes are counted only inside a scope, once, and a nested scope is the same scope', async () => {
  const { guard, sdk, inScope } = guarded(routes([]));
  await guard.post(`${ROOT}/x`);
  const counts = await inScope(async (outer, dv, view) => {
    await dv.post(`${ROOT}/a`);
    await guard.post(`${ROOT}/y`);
    await withThemeReadScope(view, { appId: APP }, async (inner) => { assert.equal(inner, outer); await dv.delete(`${ROOT}/b`); });
    return outer.writes;
  });
  assert.equal(counts, 2);
  // Outside a view there is no scope to open: the enter refuses before its work runs (no ambient scope is ever kept).
  let ran = false;
  assert.throws(() => withThemeReadScope(sdk, { appId: APP }, () => { ran = true; }), (error) => error.code === 'RUN_SCOPE_MISSING');
  assert.equal(ran, false);
});

test('an SDK not made over a guarded client is refused before anything is read', () => {
  assert.equal(isThemeReadGuarded({}), false);
  assert.throws(() => assertThemeReadGuard({}), (error) => error.code === READ_INCOMPLETE);
  assert.throws(() => markThemeReadGuarded({}, transport(routes([]))), TypeError);
  assert.throws(() => withThemeReadScope({}, { appId: APP }, () => null), TypeError);
  const { sdk } = guarded(routes([]));
  assert.doesNotThrow(() => assertThemeReadGuard(sdk));
});

test('the setting row key must be an active key over the four layer attributes; a proven key is read once per run', async () => {
  const KEYS = "/EntityDefinitions(LogicalName='appsetting')/Keys";
  const keys = (value, extra) => routes([[KEYS, ok(value, extra)]]);
  const cases = [
    keys([]),
    keys([{ LogicalName: 'k', KeyAttributes: KEY_ATTRIBUTES, EntityKeyIndexStatus: 'Pending' }]),
    keys([{ LogicalName: 'k', KeyAttributes: KEY_ATTRIBUTES.slice(1), EntityKeyIndexStatus: 'Active' }]),
    keys([{ LogicalName: 'k', KeyAttributes: KEY_ATTRIBUTES, EntityKeyIndexStatus: 'Active' }], { '@odata.nextLink': `${ROOT}/x` }),
    routes([]),
    () => { throw new Error('socket hang up'); },
  ];
  for (const answers of cases) {
    await assert.rejects(assertThemeIdentityConstraint(transport(answers)), (error) => error.code === IDENTITY_UNPROVEN);
  }
  const client = transport(keys([{ LogicalName: 'k', KeyAttributes: [...KEY_ATTRIBUTES].reverse().map((name) => name.toUpperCase()), EntityKeyIndexStatus: 'Active' }]));
  // The proof is the run's: one run reads the key once, a second run (a later build or download) reads it again, and a call
  // with no run to keep it on reads it every time. Nothing is remembered by the module, so nothing carries between runs.
  const run = { keyProven: false };
  await assertThemeIdentityConstraint(client, undefined, run);
  await assertThemeIdentityConstraint(client, undefined, run);
  assert.equal(client.log.length, 1);
  assert.equal(run.keyProven, true);
  await assertThemeIdentityConstraint(client, undefined, { keyProven: false });
  assert.equal(client.log.length, 2);
  await assertThemeIdentityConstraint(client);
  await assertThemeIdentityConstraint(client);
  assert.equal(client.log.length, 4);
  // A key that is not Active proves nothing on the run either.
  const inactive = { keyProven: false };
  await assert.rejects(assertThemeIdentityConstraint(transport(cases[1]), undefined, inactive), (error) => error.code === IDENTITY_UNPROVEN);
  assert.equal(inactive.keyProven, false);
});

test('readThemeSettingIdentity observes where the app\'s theme row is now, or refuses a row it cannot place', async () => {
  const definition = ok([{ settingdefinitionid: THEME_DEF, uniquename: 'CustomThemeDefinition', displayname: 'Theme' }]);
  const read = (plainRows, unpublishedRows, expected) => readThemeSettingIdentity(transport(routes([
    [`/settingdefinitions`, definition], [`/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`, ok(unpublishedRows)], [`/appsettings`, ok(plainRows)],
  ])), APP, expected);
  const p = (value) => ({ appsettingid: ROW, value });
  const u = (value, componentstate) => ({ ...p(value), componentstate });
  assert.deepEqual(await read([], []), { definitionId: THEME_DEF, state: 'absent', settingId: null, latestValue: undefined, matches: true });
  assert.deepEqual(await read([], [u('a', 1)], 'a'), { definitionId: THEME_DEF, state: 'draft', settingId: ROW, latestValue: 'a', matches: true });
  assert.equal((await read([p('a')], [u('a', 0)], 'b')).matches, false);
  assert.equal((await read([p('a')], [u('b', 1)])).state, 'publishedWithDraft');
  assert.equal((await read([p('a')], [])).state, 'removalPending');
  await assert.rejects(read([], [u('a', 1), { ...u('a', 1), appsettingid: OTHER }]), (error) => error.code === READ_INCOMPLETE);
  await assert.rejects(read([], [{ ...u('a', 1), appsettingid: null }]), (error) => error.code === READ_INCOMPLETE);
  await assert.rejects(readThemeSettingIdentity(transport(routes([[`/settingdefinitions`, ok([])]])), APP), (error) => error.code === READ_INCOMPLETE);
  await assert.rejects(readThemeSettingIdentity(transport(routes([[`/settingdefinitions`, definition], [`/appsettings`, ok([], { '@odata.nextLink': `${ROOT}/appsettings?p=2` })]])), APP), (error) => error.code === READ_INCOMPLETE, 'an unjudged first page is not the whole answer');
  await assert.rejects(readThemeSettingIdentity(transport(routes([])), 'not-a-guid'), (error) => error.code === READ_INCOMPLETE);
});

// The theme runs of one build root, one per base (themeRunsOver): what the engine route keeps where the ambient route keeps a
// run per SDK (ambientThemeRunFor). A theme left unknown, the setting type and the memberships proven are facts about what was
// done through ONE base, so they stay with it across leases, retries and the inline verify; the setting row key is a fact about
// the environment, so the bases answered with the SAME client object (the root's one Dataverse session) share it, and bases
// answered with different objects (each SDK's own `.dataverse`, which differ even over one HTTP client) share nothing.
const { themeRunsOver, THEME_BASES } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
const themePort = () => Object.freeze({ guarded: () => true, open: (sdk, _descriptor, work) => work({}, sdk) });

test('per-base theme runs: two bases answered with the same client object share the key proof and nothing else; different objects share nothing', () => {
  const client = {};
  const ports = { provision: themePort(), sdk: themePort() };
  const runs = themeRunsOver((base) => ({ reads: ports[base], client }));
  const provision = runs.open('provision');
  const solution = runs.open('sdk');
  assert.notEqual(provision, solution);
  assert.equal(provision.reads, ports.provision, 'each base reads through its own port');
  assert.equal(solution.reads, ports.sdk);
  provision.unknown.add(APP);
  provision.members.add(ROW);
  provision.settingType = 12345;
  assert.deepEqual([solution.unknown.size, solution.members.size, solution.settingType], [0, 0, undefined], 'what one base did is not the other\'s');
  assert.equal(solution.keyProven, false);
  provision.keyProven = true;
  assert.equal(solution.keyProven, true, 'the key proven through one base is proven for the other base over the same client');
  // Two SDKs made over one HTTP client still have two `.dataverse` objects: a binder that answers those shares nothing.
  const sdks = { provision: { dataverse: {} }, sdk: { dataverse: {} } };
  const apart = themeRunsOver((base) => ({ reads: ports[base], client: sdks[base].dataverse }));
  apart.open('provision').keyProven = true;
  assert.equal(apart.open('sdk').keyProven, false, 'bases answered with different client objects share no key proof');
  assert.equal(themeRunsOver((base) => ({ reads: ports[base], client })).open('sdk').keyProven, false, 'another root keeps its own proof');
});

test('per-base theme runs: a second open of a base, as a retry or the inline verify makes it, gets the same run; its port is asked once', () => {
  const asked = [];
  const runs = themeRunsOver((base) => { asked.push(base); return { reads: themePort(), client: {} }; });
  const first = runs.open('provision');
  first.unknown.add(APP);
  const again = runs.open('provision');
  assert.equal(again, first, 'the same run, so a theme left unknown is not set again and a proven key is not read again');
  assert.deepEqual(asked, ['provision']);
  assert.ok(Object.isFrozen(runs));
  assert.deepEqual([...THEME_BASES], ['provision', 'sdk']);
});

test('per-base theme runs: an open of a base made while that base\'s first open is still being made gets the same run', () => {
  const inner = [];
  let depth = 0;
  let runs;
  runs = themeRunsOver((base) => { if (depth < 2) { depth += 1; inner.push(runs.open(base)); } return { reads: themePort(), client: {} }; });
  const outer = runs.open('provision');
  assert.equal(inner.length, 2);
  for (const run of inner) assert.equal(run, outer, 'one run per base, whichever open finished first');
  assert.equal(runs.open('provision'), outer);
});

test('per-base theme runs: a base name that is not the root\'s, or a port that is not one, is refused and nothing is made', () => {
  let asked = 0;
  const runs = themeRunsOver(() => { asked += 1; return { reads: themePort(), client: {} }; });
  for (const base of ['solution', 'Provision', 'provisionSdk', '', undefined, null, 1, {}, { toString: () => 'provision' }, ['provision'], Symbol('provision'), 'constructor', '__proto__', 'hasOwnProperty']) {
    assert.throws(() => runs.open(base), (error) => error instanceof TypeError && /theme run/.test(error.message), String(typeof base === 'symbol' ? 'symbol' : JSON.stringify(base)));
  }
  assert.equal(asked, 0, 'no port was asked for a name that is not a base');
  const answers = [undefined, null, {}, { reads: {} }, { reads: { guarded: () => true } }, { reads: { guarded: () => true, open: () => {} } }];
  const broken = themeRunsOver(() => answers.shift());
  for (let i = 0; i < 6; i += 1) assert.throws(() => broken.open('provision'), TypeError, 'a port that is not a frozen { guarded, open } is refused');
  assert.throws(() => themeRunsOver(undefined), TypeError);
  assert.ok(runs.open('provision'), 'a refusal leaves the registry usable');
});

// The policy is engine code (engine/features/app/app-theme-reads.js): in a bare V8 realm, with no URL, Buffer or async context,
// and handed only a url port (Node's parser, scripts/host/node/url.js, as a host would hand its own), it answers every read,
// refusal and continuation exactly as the command line's guard does on Node.
test('bare V8: the engine policy over a handed url port answers as the command line\'s guard on Node', async () => {
  const path = require('node:path');
  const { loadLibBare, PLUGIN } = require('../helpers/bare-lib.js');
  const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
  const bare = loadLibBare(path.join(PLUGIN, 'engine', 'features', 'app', 'app-theme-reads.js'), [], {}).exports;
  const link = (n) => `${ROOT}/appsettings?$skiptoken=${n}`;
  const row = (id) => ({ appsettingid: id, value: 'v', _settingdefinitionid_value: THEME_DEF });
  const SCENES = [
    [PLAIN, { [PLAIN]: ok([], { '@odata.nextLink': link(2) }), [link(2)]: ok([row(ROW)], { '@odata.nextLink': link(3) }), [link(3)]: ok([]) }],
    [PLAIN, { [PLAIN]: ok([], { '@odata.nextLink': link(2) }), [link(2)]: ok([row(null)]) }],
    [PLAIN, { [PLAIN]: ok([], { '@odata.nextLink': link(2) }), [link(2)]: ok([], { '@odata.nextLink': link(2) }) }],
    [PLAIN, { [PLAIN]: ok([], { '@odata.nextLink': 'https://elsewhere.example.com/api/data/v9.2/appsettings?p=2' }) }],
    [PLAIN, { [PLAIN]: ok([], { '@odata.nextLink': 'not a url' }) }],
    [PLAIN, { [PLAIN]: ok([], { '@odata.nextLink': 7 }) }],
    [DEFINITIONS, { [DEFINITIONS]: ok([{ settingdefinitionid: THEME_DEF, uniquename: 'CustomThemeDefinition' }, { settingdefinitionid: OTHER, uniquename: 'CustomThemeDefinition' }]) }],
    [RESOURCE, { [RESOURCE]: ok([{ webresourceid: ROW, name: 'contoso_/apptheme/a.xml', webresourcetype: 4 }]) }],
    [OTHER_READ, { [OTHER_READ]: ok([{ name: 'x' }]) }],
    ['not a url', { 'not a url': ok([]) }],
  ];
  const run = async (policy, guardOf, [first, table]) => {
    const client = transport((at) => table[at] || { status: 404, headers: {}, body: {} });
    const guard = guardOf(client);
    const sdk = policy.markThemeReadGuarded({ withTransport: (wrap) => ({ dataverse: wrap(guard) }) }, guard);
    const answer = await policy.ambientThemeReads.open(sdk, { appId: APP }, (_, view) => view.dataverse.get(first)).then(
      (a) => ({ body: a.body, status: a.status }),
      (e) => ({ code: e.code, message: e.message }),
    );
    return JSON.parse(JSON.stringify({ answer, log: client.log }));
  };
  const url = createNodeUrl();
  for (const scene of SCENES) {
    const onNode = await run(require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js'), guardAppThemeReads, scene);
    assert.deepEqual(await run(bare, bare.guardThemeReadsOver({ url }), scene), onNode, scene[0]);
  }
  assert.equal(bare.guardThemeReadsOver({ url }).length, guardAppThemeReads.length);
  // The entry takes its port first (engine/support/required-ports.js takePorts): an absent, empty, non-function or unreadable
  // port is refused by name (PORT_MISSING) before anything is sent, a throwing getter counting as absent; the port and its
  // method are each read once, and a guard made from them never reads the port set again.
  for (const [entry, name, ports] of [
    ['guardThemeReadsOver', 'url.parse', [{}, { url: {} }, { url: { parse: null } }, { url: { parse: 'x' } }, { get url() { throw new Error('unreadable'); } }, { url: { get parse() { throw new Error('unreadable'); } } }]],
    ['guardThemeReadsOverSplit', 'themeUrl.split', [{}, { themeUrl: {} }, { themeUrl: { split: null } }, { get themeUrl() { throw new Error('unreadable'); } }]],
  ]) {
    for (const p of ports) {
      assert.throws(() => bare[entry](p), (e) => e.name === 'TypeError' && e.code === 'PORT_MISSING' && JSON.stringify(e.ports) === JSON.stringify([name]), `${entry} ${Object.keys(p)}`);
    }
  }
  const reads = [];
  const counted = { get url() { reads.push('url'); return { get parse() { reads.push('parse'); return url.parse; } }; } };
  const once = bare.guardThemeReadsOver(counted);
  assert.deepEqual(reads, ['url', 'parse']);
  for (const scene of SCENES) assert.deepEqual(await run(bare, once, scene), await run(require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js'), guardAppThemeReads, scene), scene[0]);
  assert.deepEqual(reads, ['url', 'parse'], 'the guard reads the port set only when it is made');
});

// The command line's guard reads the host's URL as it always did: one `new URL(url)` of the URL global at the read, then its
// `origin`, `pathname` and `searchParams` (`get('$select')`, `get('$filter')`) and nothing else (the judged read and its
// one-page answer each split it once). A host URL whose other fields
// answer differently (a `search` of '') or throw (an `href`) must not change what is judged or how many pages are read.
test('Node: the guard reads only origin, pathname and the two query parameters of the host\'s URL, as it always did', async () => {
  const Native = globalThis.URL;
  const link = (n) => `${ROOT}/appsettings?$skiptoken=${n}`;
  const row = (id) => ({ appsettingid: id, value: 'v', _settingdefinitionid_value: THEME_DEF });
  const reads = [];
  const sentinel = new Error('href read');
  const swap = (Url, work) => { globalThis.URL = Url; return work().finally(() => { globalThis.URL = Native; }); };
  try {
    // A `search` that answers '' while `searchParams` still holds the query: an id-less definition is still refused.
    const searchless = guarded(routes([[DEFINITIONS, ok([{ uniquename: 'CustomThemeDefinition' }])]]));
    await swap(class extends Native { get search() { return ''; } }, () => refused(searchless.inScope((_, dv) => dv.get(DEFINITIONS)), /definition with no id/));
    assert.equal(searchless.client.log.length, 1);
    // An `href` that throws: a valid two-page read still reads both pages and succeeds.
    const hrefless = guarded(routes([[PLAIN, ok([], { '@odata.nextLink': link(2) })], [link(2), ok([row(ROW)])]]));
    const answer = await swap(class extends Native { get href() { throw sentinel; } }, () => hrefless.inScope((_, dv) => dv.get(PLAIN)));
    assert.deepEqual(answer.body, { value: [row(ROW)] });
    assert.equal(hrefless.client.log.length, 2);
    // A `searchParams` that throws is read when the answer is judged: the GET is sent and the read fails with that error.
    const paramless = guarded(routes([[PLAIN, ok([row(ROW)])]]));
    const thrown = new Error('searchParams read');
    const failed = await swap(class extends Native { get searchParams() { throw thrown; } }, () => paramless.inScope((_, dv) => dv.get(PLAIN)).then(() => null, (e) => e));
    assert.equal(failed, thrown);
    assert.equal(paramless.client.log.length, 1);
    // The fields read, per URL split: exactly the four reads, in this order, on the parsed URL itself.
    const counted = guarded(routes([[PLAIN, ok([row(ROW)])]]));
    const Logged = class extends Native {
      constructor(...args) { super(...args); reads.push('new'); }
      get origin() { reads.push(this instanceof Logged ? 'origin' : 'foreign'); return super.origin; }
      get pathname() { reads.push('pathname'); return super.pathname; }
      get searchParams() { reads.push('searchParams'); return super.searchParams; }
      get href() { reads.push('href'); return super.href; }
      get search() { reads.push('search'); return super.search; }
      get host() { reads.push('host'); return super.host; }
      get hostname() { reads.push('hostname'); return super.hostname; }
      get protocol() { reads.push('protocol'); return super.protocol; }
    };
    await swap(Logged, () => counted.inScope((_, dv) => dv.get(PLAIN)));
    // Node's own `origin` getter reads `host` through the subclass; the read is the URL's, as it was on the base.
    const split = ['new', 'origin', 'host', 'pathname', 'searchParams', 'searchParams'];
    assert.deepEqual(reads, [...split, ...split]);
  } finally {
    globalThis.URL = Native;
  }
});

// ambientThemeRunFor keys the shared key proof on the SDK's `.dataverse` by NAME only: the object is a WeakSet entry, never read
// or called, and the theme's reads go through the run's own read view. A client that records every operation on it (every
// Proxy trap, a callable target so a call or `new` would show too) proves that on each path through the proof: an SDK that is
// not an object, a client that is not one, a fresh run, the same SDK again, the proof read, set false and set true, and
// another object over the same client (a view of one SDK that keeps its client) reading it.
function probedClient(touched, name) {
  const traps = {};
  for (const trap of ['get', 'set', 'has', 'deleteProperty', 'ownKeys', 'getOwnPropertyDescriptor', 'defineProperty', 'getPrototypeOf',
    'setPrototypeOf', 'isExtensible', 'preventExtensions', 'apply', 'construct']) {
    traps[trap] = () => { touched.push(`${name}.${trap}`); throw new Error(`the theme key proof touched the client (${trap})`); };
  }
  return new Proxy(function client() {}, traps);
}

test('ambientThemeRunFor: the SDK\'s client is a key only — no member of it is read or called on any path through the key proof', () => {
  const { ambientThemeRunFor } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  const touched = [];
  const one = probedClient(touched, 'one');
  const other = probedClient(touched, 'other');
  const sdk = { dataverse: one };
  // Not an SDK object, or an SDK with no client object: a run of its own, the client never asked.
  for (const notHolder of [undefined, null, 0, 'sdk']) assert.equal(ambientThemeRunFor(notHolder).keyProven, false);
  assert.equal(ambientThemeRunFor({ dataverse: undefined }).keyProven, false);
  const run = ambientThemeRunFor(sdk);
  assert.equal(ambientThemeRunFor(sdk), run, 'the same SDK again gets the same run');
  assert.equal(run.keyProven, false);
  run.keyProven = false;
  assert.equal(run.keyProven, false, 'only true proves the key');
  // Views of one SDK that keep its client: a copy of its fields, an object over it, and a getter answering the same client.
  const views = [{ ...sdk }, Object.create(sdk), Object.defineProperty({}, 'dataverse', { get: () => one })];
  const viewRuns = views.map((view) => ambientThemeRunFor(view));
  for (const viewRun of viewRuns) assert.notEqual(viewRun, run, 'each object keeps a run of its own');
  run.keyProven = true;
  for (const viewRun of viewRuns) assert.equal(viewRun.keyProven, true, 'the key proven through one is proven for every object over the same client');
  const apart = ambientThemeRunFor({ dataverse: other });
  assert.equal(apart.keyProven, false, 'another client shares nothing');
  apart.keyProven = true;
  assert.equal(ambientThemeRunFor({ dataverse: other }).keyProven, true);
  assert.deepEqual(touched, [], 'no member of either client was read or called');
});

test('ambientThemeRunFor over the real SDK: two SDKs made over one HTTP client have two clients and share no key proof', () => {
  const { ambientThemeRunFor } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const { disposeSdk } = require('../../../../../../plugins/model-apps/engine/transport/sdk-lifetime.js');
  const httpClient = { get: async () => { throw new Error('no request expected'); } };
  const make = () => createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('theme-key-')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient });
  const first = make();
  const second = make();
  try {
    assert.notEqual(first.dataverse, second.dataverse, 'each SDK has its own client');
    assert.equal(first.dataverse, first.dataverse, 'one SDK answers one client');
    ambientThemeRunFor(first).keyProven = true;
    assert.equal(ambientThemeRunFor({ dataverse: first.dataverse }).keyProven, true, 'an object over the first SDK\'s client shares its proof');
    assert.equal(ambientThemeRunFor(second).keyProven, false, 'the second SDK does not');
  } finally {
    disposeSdk(first);
    disposeSdk(second);
  }
});
