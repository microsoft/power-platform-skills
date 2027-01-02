'use strict'; // @test area=engine-core layer=root kind=behaviour
// The readers by natural key (plugins/model-apps/engine/read/natural-key.js): every reader over in-memory ports
// (engine/tests/helpers/natural-key-vectors.js readerAnswers) on Node and EXECUTED in a bare-V8 realm, the records readers over the
// REAL SDK bundle through a fake transport, and the boundary of the readers' codes. No command reaches the readers yet; the persona
// proof a strict reader would change is pinned on its own (natural-key-overlap-golden.test.js).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const nk = require(path.join(PLUGIN_ROOT, 'engine', 'read', 'natural-key.js'));
const { listedCode, FAILURE_CODES } = require(path.join(PLUGIN_ROOT, 'engine', 'support', 'refusal.js'));
const { recordedCodes } = require('../helpers/failure-codes.js');
const vectors = require('../../../engine/tests/helpers/natural-key-vectors.js');

const { APP_ID, ROLE_ID, ORIGIN } = vectors;
let nodeRun;
const nodeAnswers = () => nodeRun || (nodeRun = vectors.readerAnswers(nk));

const codeOf = (answer) => (answer.error ? answer.error.nk : undefined);

test('a top-one read answers its one row or null, and refuses every answer that is not exactly that', async () => {
  const a = await nodeAnswers();
  assert.equal(a.appOne.value.appmoduleid, APP_ID);
  assert.equal(a.appNone.value, null);
  assert.equal(a.appOneComplete.value.appmoduleid, APP_ID);
  assert.equal(a.appIdUpper.value.appmoduleid, APP_ID.toUpperCase(), 'any case of a bare GUID is a GUID, handed back as answered');
  const refused = {
    appOversized: 'READ_ANSWER_OVERSIZED', appOversizedSame: 'READ_ANSWER_OVERSIZED',
    appEmptyMore: 'READ_ANSWER_INCOMPLETE', appOneMore: 'READ_ANSWER_INCOMPLETE',
    appNoId: 'READ_ID_MISSING', appNullRow: 'READ_ID_MISSING', appHole: 'READ_ID_MISSING', appIdNumber: 'READ_ID_MISSING',
    appIdBraced: 'READ_ID_MALFORMED', appIdPadded: 'READ_ID_MALFORMED', appNotList: 'READ_ANSWER_MALFORMED',
  };
  for (const [label, code] of Object.entries(refused)) {
    assert.equal(codeOf(a[label]), code, label);
    assert.equal(a[label].calls.length, 1, `${label}: one request`);
    assert.equal(a[label].error.code, null, `${label}: no public code`);
    assert.equal(a[label].error.transient, false, `${label}: never retried`);
  }
  const query = (label) => a[label].calls[0];
  assert.deepEqual(query('appOne'), ['queryRecords', 'appmodule', { select: ['appmoduleid'], filter: "uniquename eq 'contoso_app'", top: 1 }]);
  assert.deepEqual(query('appKeyQuoted')[2].filter, "uniquename eq 'o''brien_app'", 'the canonical key, its quote doubled');
  assert.deepEqual(query('appKeyAmpersand')[2].filter, "uniquename eq 'A & B'", 'not percent-encoded: queryRecords encodes the filter');
  assert.deepEqual(query('appSelect')[2].select, ['appmoduleid', 'name', 'componentstate']);
  assert.deepEqual(query('sitemap'), ['queryRecords', 'sitemap', { select: ['sitemapid'], filter: "sitemapnameunique eq 'contoso_map'", top: 1 }]);
  assert.deepEqual(query('solution'), ['queryRecords', 'solution', { select: ['solutionid'], filter: "uniquename eq 'contoso_sol'", top: 1 }]);
  assert.deepEqual(query('recordByKey'), ['queryRecords', 'webresource', { select: ['webresourceid'], filter: "name eq 'contoso_/a.js'", top: 1 }]);
});

test('a paged read answers every row, and refuses a repeated, missing or malformed id and an answer that left rows unread', async () => {
  const a = await nodeAnswers();
  const filterOf = (label) => a[label].calls[0][2];
  assert.deepEqual(filterOf('views'), { select: ['savedqueryid', 'name'], filter: "returnedtypecode eq 'account' and name eq 'Bob''s view' and querytype eq 0", paginate: true });
  assert.equal(filterOf('viewsAnyType').filter, "returnedtypecode eq 'account' and name eq 'All'");
  assert.equal(filterOf('roles').filter, `name eq 'Agent' and _businessunitid_value eq ${vectors.ROOT_BU}`);
  assert.equal(filterOf('rolesAnyUnit').filter, "name eq 'Agent'");
  assert.equal(filterOf('dashboards').filter, "type eq 0 and name eq 'Sales'");
  assert.deepEqual(filterOf('appsUsingRole'), { select: ['appmoduleid'], filter: `appmoduleroles_association/any(x:x/roleid eq ${ROLE_ID.toUpperCase()})`, paginate: true }, 'every page, the role id as given');
  assert.equal(a.views.value.length, 2);
  assert.equal(a.appsUsingRole.value.length, 2);
  assert.deepEqual(a.appsUsingRoleNone.value, []);
  assert.deepEqual(a.rolesComplete.value, [{ roleid: ROLE_ID }]);
  const refused = {
    rolesRepeated: 'READ_ID_REPEATED', rolesRepeatedCase: 'READ_ID_REPEATED', rolesMore: 'READ_ANSWER_INCOMPLETE', rolesEmptyMore: 'READ_ANSWER_INCOMPLETE',
    rolesNotList: 'READ_ANSWER_MALFORMED', rolesIdBraced: 'READ_ID_MALFORMED',
  };
  for (const [label, code] of Object.entries(refused)) assert.equal(codeOf(a[label]), code, label);
  assert.match(a.rolesRepeated.error.message, /rows 1 and 3/);
});

test('a raw collection is read page by page through collectionRows, and judged whole once every page is in', async () => {
  const a = await nodeAnswers();
  const page2 = vectors.ASSOCIATION_PAGE_2;
  assert.deepEqual(a.appRolesTwoPages.calls, [['get', vectors.ASSOCIATION], ['getAbsolute', page2]], 'the continuation is absolute, through getAbsolute');
  assert.equal(a.appRolesTwoPages.value.length, 2);
  assert.deepEqual(a.appRolesNone.value, []);
  assert.deepEqual(a.appRoles_single.value, [{ roleid: ROLE_ID }]);
  // The answer the managed download reads as ok (natural-key-overlap-golden.test.js): the strict reader refuses it, after both pages.
  assert.equal(codeOf(a.appRoles_overlap), 'READ_ID_REPEATED');
  assert.equal(a.appRoles_overlap.calls.length, 2);
  assert.equal(codeOf(a.appRoles_overlapCase), 'READ_ID_MALFORMED', 'a braced spelling is no bare GUID');
  assert.equal(a.appRoles_overlapCase.calls.length, 2);
  // A bad id on page one does not hide an unreadable page two: the page's own refusal, after both requests.
  assert.deepEqual(a.appRolesBadThenUnreadable.error, { nk: 'READ_ANSWER_MALFORMED', code: null, status: null, transient: false, message: 'the roles of the app: the page holds no list of rows', thrown: false });
  assert.deepEqual(a.appRolesBadThenUnreadable.calls, [['get', vectors.ASSOCIATION], ['getAbsolute', page2]]);
  assert.equal(a.appRolesRefused.error.status, 403);
  assert.equal(a.appRolesRefused.error.code, 'APP_COMPONENTS_UNVERIFIED');
  assert.deepEqual(a.dependents.calls, [['get', `/RetrieveDependenciesForDelete(ObjectId=${APP_ID},ComponentType=80)`]]);
  assert.equal(a.dependents.value.length, 2);
  assert.equal(codeOf(a.dependentsRepeated), 'READ_ID_REPEATED');
});

test('a metadata read answers the definition, null for 404, and keeps the status and the platform words of any other failure', async () => {
  const a = await nodeAnswers();
  assert.deepEqual(a.table.calls, [['get', "/EntityDefinitions(LogicalName='account')?$select=MetadataId,PrimaryNameAttribute"]]);
  assert.equal(a.table.value.PrimaryNameAttribute, 'name');
  assert.equal(a.tableAbsent.value, null);
  assert.deepEqual(a.tableFailed.error, { nk: null, code: null, status: 503, transient: null, message: 'could not read the table account (HTTP 503: SQL timeout expired.)', thrown: false });
  assert.equal(codeOf(a.tableNoId), 'READ_ID_MISSING');
  assert.equal(codeOf(a.tableIdBraced), 'READ_ID_MALFORMED');
  assert.equal(codeOf(a.tableBodyList), 'READ_ANSWER_MALFORMED');
  assert.equal(codeOf(a.tableNoAnswer), 'READ_ANSWER_MALFORMED');
  assert.deepEqual(a.column.calls, [['get', "/EntityDefinitions(LogicalName='account')/Attributes(LogicalName='name')?$select=MetadataId"]]);
  assert.deepEqual(a.relationship.calls, [['get', "/RelationshipDefinitions(SchemaName='contoso_Account_Contact')?$select=MetadataId"]]);
});

test('the OData error of a failed metadata read decides a retry as the table read does', async () => {
  const { judgeFailure, serviceFailure } = require(path.join(PLUGIN_ROOT, 'engine', 'transport', 'retry-policy.js'));
  const answered = { code: '0x80044151', message: 'SQL timeout expired.' };
  const error = await nk.readTable({ get: async () => ({ status: 503, body: { error: answered } }) }, { table: 'account' }).catch((e) => e);
  assert.equal(error.statusCode, 503);
  assert.equal(error.retryText, 'SQL timeout expired.');
  // features/tables/entity-provision.js statusError makes the table identity read's failure so: the same judgement.
  const table = serviceFailure('could not read the table (SQL timeout expired.)', { status: 503, words: 'SQL timeout expired.', answered });
  assert.deepEqual(judgeFailure(error), judgeFailure(table));
  assert.equal(judgeFailure(error).transient, true);
});

test('a request the readers cannot send as asked is refused before anything is sent; a missing port before anything is called', async () => {
  const a = await nodeAnswers();
  const invalid = Object.keys(a).filter((k) => k.startsWith('invalid_'));
  assert.equal(invalid.length, 23);
  assert.match(a.invalid_componentTypeInt32.error.message, /Edm\.Int32/, 'one past the largest Edm.Int32 is refused');
  assert.match(a.invalid_viewQueryTypeInt32.error.message, /Edm\.Int32/);
  assert.deepEqual(a.once.dependentsInt32Max.calls, [['get', `/RetrieveDependenciesForDelete(ObjectId=${APP_ID},ComponentType=2147483647)`]], 'the largest is sent');
  for (const label of invalid) {
    assert.equal(codeOf(a[label]), 'READ_REQUEST_INVALID', label);
    assert.deepEqual(a[label].calls, [], `${label}: nothing sent`);
  }
  const missing = Object.keys(a).filter((k) => k.startsWith('missing_'));
  assert.equal(missing.length, 6);
  for (const label of missing) {
    assert.equal(a[label].error.code, 'PORT_MISSING', label);
    assert.equal(a[label].error.nk, null, label);
  }
});

test('the reader hands back what the port answered, reads each port member once and nothing of the answer through a getter or an iterator', async () => {
  const a = await nodeAnswers();
  assert.deepEqual(a.identity, {
    row: { same: true, frozen: false, keys: ['appmoduleid'] },
    rows: { same: true, frozen: false, keys: ['0', '1', 'length', 'hasMore'], hasMore: { value: false, enumerable: false, writable: false } },
    body: { same: true, frozen: false, keys: ['MetadataId'] },
  });
  assert.deepEqual(a.reads.count, { chain: 1, chainCall: 1, get: 1, getAbsolute: 1 }, 'no queryRecords getter, hasMore, row, id or iterator read; apiUrl only for a refusal');
  assert.equal(a.reads.portRead.error.code, 'PORT_MISSING', 'a queryRecords the SDK answers through a getter is not its records family member');
  assert.deepEqual(a.reads.hasMoreGetter.value, [{ roleid: ROLE_ID }], 'a hasMore that is a getter is no report');
  assert.equal(codeOf(a.reads.rowGetter), 'READ_ID_MISSING');
  assert.equal(codeOf(a.reads.idGetter), 'READ_ID_MISSING');
  assert.equal(a.reads.topIterator.value.appmoduleid, APP_ID);
  assert.equal(a.reads.chainRead.value.length, 2);
});

test('a reader reads an answer\'s length and rows once, and asks a client for getAbsolute and apiUrl only when a page needs them', async () => {
  const { once } = await nodeAnswers();
  assert.equal(once.topShifting.value.appmoduleid, APP_ID, 'the row judged is the row handed back');
  assert.deepEqual(once.topShiftingReads, { length: 1, hasMore: 1, 0: 1 });
  assert.equal(codeOf(once.topLengthUnreadable), 'READ_ANSWER_MALFORMED', 'an unreadable length is no "none"');
  assert.equal(codeOf(once.pagedLengthUnreadable), 'READ_ANSWER_MALFORMED');
  assert.deepEqual(once.rawOwnIterator.value, [{ roleid: ROLE_ID }], 'a page is read by index, never through its iterator');
  assert.deepEqual(once.rawOnePage.count, {}, 'one relative page: neither getAbsolute nor apiUrl asked');
  assert.deepEqual(once.rawTwoPages.count, { getAbsolute: 1 });
  assert.equal(once.rawTwoPages.value.length, 2);
  assert.deepEqual(once.rawThreePages.count, { getAbsolute: 1 }, 'asked once for every absolute page');
  assert.equal(once.rawThreePages.value.length, 3);
  assert.deepEqual(once.rawRefused.count, { apiUrl: 1 });
  assert.equal(once.rawRefused.error.code, 'APP_COMPONENTS_UNVERIFIED');
  assert.equal(once.rawRefused.error.status, 403);
  assert.match(once.rawRefused.error.message, /HTTP 403 from https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.2\/appmodules\(/);
  for (const label of ['rawGetAbsoluteGetterThrows', 'rawApiUrlGetterThrows', 'rawChainGetterThrows']) {
    assert.equal(once[label].error.thrown, true, `${label}: the getter's own error, no fall back to get`);
  }
  assert.deepEqual(once.rawGetAbsoluteGetterThrows.count, { getAbsolute: 1 });
  assert.equal(once.meta404Body.value, null, 'a 404 is absent');
  assert.equal(once.meta404Body.bodyReads, 0, 'without reading its body');
});

test('each call makes its own request in the turn it is made: before a sentinel pushed after it, and none shared between two ports', async () => {
  const a = await nodeAnswers();
  assert.deepEqual(a.timing.log, [
    'a:appmodule', 'sentinel', 'b:appmodule', `raw:${vectors.ASSOCIATION}`, 'sentinel2', "meta:/EntityDefinitions(LogicalName='account')?$select=MetadataId", 'sentinel3',
  ]);
  assert.equal(a.timing.a, APP_ID);
  assert.equal(a.timing.b, 'e0000000-0000-4000-8000-000000000002');
});

test('an error a port throws passes through as the same object, and a look-alike code is not the readers\' own', async () => {
  const a = await nodeAnswers();
  for (const label of ['spelledCode', 'lookAlike', 'transport', 'pageTwo']) {
    assert.equal(a.foreignErrors[label].error.thrown, true, label);
    assert.equal(a.foreignErrors[label].error.nk, null, label);
  }
  assert.equal(a.foreignErrors.spelledCode.error.code, 'READ_ID_REPEATED');
  assert.equal(a.foreignErrors.notAnError.value, true);
});

test('the readers\' codes stay theirs: no public code, no listed code, and not on the generated failure-code list', async () => {
  const a = await nodeAnswers();
  const seen = new Set();
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (value.error && typeof value.error.nk === 'string') seen.add(value.error.nk);
    for (const v of Object.values(value)) walk(v);
  };
  walk(a);
  assert.deepEqual([...seen].sort(), [...nk.NATURAL_KEY_CODES].sort(), 'every code is made by some vector');
  const refusalOf = await nk.readApp({ queryRecords: async () => [{}, {}] }, 'x').catch((e) => e);
  assert.equal(nk.naturalKeyCodeOf(refusalOf), 'READ_ANSWER_OVERSIZED');
  assert.equal(refusalOf.code, undefined);
  assert.equal(listedCode(refusalOf), undefined);
  assert.equal(JSON.stringify(Object.getOwnPropertyNames(refusalOf).filter((k) => !['stack', 'message'].includes(k))), '["transient"]');
  assert.equal(JSON.stringify(refusalOf).includes('READ_'), false);
  const given = recordedCodes(path.join(PLUGIN_ROOT, 'engine')).given;
  for (const code of nk.NATURAL_KEY_CODES) {
    assert.equal(given.includes(code), false, `${code}: not a generated failure code`);
    assert.equal(FAILURE_CODES.includes(code), false, `${code}: not a listed failure code`);
  }
});

// Every string and symbol reachable from a value: own or inherited (short of the built-in prototypes), enumerable or not, data values
// walked (engine/tests/safe-errors.test.js `reachable`).
function reachable(value, seen = new Set()) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') { out.push(v); return; }
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    for (let o = v; o && o !== Object.prototype && o !== Error.prototype && o !== Array.prototype; o = Object.getPrototypeOf(o)) {
      for (const key of Reflect.ownKeys(o)) {
        out.push(String(key));
        const d = Object.getOwnPropertyDescriptor(o, key);
        if (d && 'value' in d) walk(d.value);
      }
    }
  };
  walk(value);
  return out;
}

test('a reader\'s refusal thrown through a run reaches the hosted envelope with none of the readers\' codes, the cause included', async () => {
  const deploymentEngine = require('../../../engine/tests/helpers/registered-engine.js').deploymentEngine();
  const { planFiles, planSpec } = require('../../../engine/tests/helpers/plan-files.js');
  const { SERVICES } = require('../../../engine/tests/helpers/node-url-facts.js');
  const { createCommandLineEngine } = require('../../../engine/tests/helpers/command-line-engine.js');
  const { CODES } = require(path.join(PLUGIN_ROOT, 'engine', 'index.js'));
  const SDK = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
  const plan = { op: 'app.plan', input: { spec: planSpec(), env: 'https://fabrikam.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false } } };
  const thrown = await nk.readApp({ queryRecords: async () => [{}, {}] }, 'x').catch((e) => e);
  assert.equal(nk.naturalKeyCodeOf(thrown), 'READ_ANSWER_OVERSIZED');
  const run = (options, make = deploymentEngine) => make({ files: planFiles({ fail: thrown }) }, { services: SERVICES, profile: 'local', capabilities: ['files'], ...options }).run(plan);
  const noCode = (label, value) => {
    const strings = [JSON.stringify(value), ...reachable(value)];
    for (const code of nk.NATURAL_KEY_CODES) assert.ok(!strings.some((s) => s.includes(code)), `${label}: ${code} is reachable`);
  };
  for (const options of [{}, { diagnostics: 'safe' }, { sdk: SDK }]) {
    const envelope = await run(options);
    assert.equal(envelope.error.code, CODES.OPERATION_FAILED, JSON.stringify(options));
    noCode(`safe ${JSON.stringify(options)}`, envelope);
  }
  // The command line keeps the thrown refusal as the error's non-enumerable cause: the same object, no `code`, and no code on it at all.
  const full = await run({ diagnostics: 'full' }, createCommandLineEngine);
  assert.equal(full.error.code, CODES.OPERATION_FAILED);
  assert.equal(full.error.cause, thrown);
  assert.equal(full.error.cause.code, undefined);
  assert.deepEqual(Reflect.ownKeys(full.error.cause).map(String).sort(), ['message', 'stack', 'transient']);
  noCode('full', full.error);
  assert.equal(nk.naturalKeyCodeOf(full.error.cause), 'READ_ANSWER_OVERSIZED', 'the reader still knows its own refusal');
});

// --- The records readers over the real SDK bundle ---

const { withThrowawaySdk } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'throwaway-sdk.js'));
const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));

// The fake transport answers the EntitySetName lookup every queryRecords call makes first, then pages addressed by `$skiptoken=pN`.
async function overBundle(entitySet, pages, read) {
  const sent = [];
  const raw = [];
  const request = async ({ url, method }) => {
    const u = decodeURIComponent(url);
    if (!u.includes('EntityDefinitions')) raw.push(url);
    sent.push(`${method} ${u}`);
    if (u.includes('EntityDefinitions')) return { statusCode: 200, headers: {}, body: JSON.stringify({ EntitySetName: entitySet }) };
    const m = /\$skiptoken=p(\d)/.exec(u);
    return { statusCode: 200, headers: {}, body: JSON.stringify(pages[m ? Number(m[1]) : 0]) };
  };
  const client = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request, sleep: async () => {} });
  const result = await withThrowawaySdk({ env: ORIGIN, httpClient: client, prefix: 'natural-key-test-' }, async (make) => read(make()).catch((e) => ({ thrown: e })));
  return { result, sent: sent.filter((s) => !s.includes('EntityDefinitions')), raw };
}
const link = (set, n) => `${ORIGIN}/api/data/v9.2/${set}?$skiptoken=p${n}`;

test('on the real bundle a key reaches the wire as one OData literal: `A & B` and a doubled quote, decoded once', async () => {
  const amp = await overBundle('appmodules', [{ value: [] }], (sdk) => nk.readApp(sdk, 'A & B'));
  assert.equal(amp.result, null);
  assert.equal(amp.sent.length, 1);
  assert.ok(amp.sent[0].includes("$filter=uniquename eq 'A & B'"), amp.sent[0]);
  // The filter as a server reads it off the URL: a raw `&` in the literal would end the parameter there.
  assert.equal(new URL(amp.raw[0]).searchParams.get('$filter'), "uniquename eq 'A & B'", amp.raw[0]);
  const quote = await overBundle('appmodules', [{ value: [] }], (sdk) => nk.readApp(sdk, "o'brien"));
  assert.ok(quote.sent[0].includes("$filter=uniquename eq 'o''brien'"), quote.sent[0]);
  assert.equal(new URL(quote.raw[0]).searchParams.get('$filter'), "uniquename eq 'o''brien'", quote.raw[0]);
});

test('on the real bundle a top-one read refuses two rows and a cut answer, and a paged read its repeats, after every page', async () => {
  const app = (n) => ({ appmoduleid: `e0000000-0000-4000-8000-00000000000${n}` });
  const two = await overBundle('appmodules', [{ value: [app(1), app(2)] }], (sdk) => nk.readApp(sdk, 'contoso_app'));
  assert.equal(nk.naturalKeyCodeOf(two.result.thrown), 'READ_ANSWER_OVERSIZED', 'the bundle passes both rows through');
  const cut = await overBundle('appmodules', [{ value: [app(1)], '@odata.nextLink': link('appmodules', 1) }], (sdk) => nk.readApp(sdk, 'contoso_app'));
  assert.equal(nk.naturalKeyCodeOf(cut.result.thrown), 'READ_ANSWER_INCOMPLETE');
  const role = (n) => ({ roleid: `a0000000-0000-4000-8000-00000000000${n}` });
  const paged = await overBundle('roles', [{ value: [role(1)], '@odata.nextLink': link('roles', 1) }, { value: [role(2)] }], (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }));
  assert.deepEqual(paged.result.map((r) => r.roleid), [role(1).roleid, role(2).roleid]);
  assert.equal(Object.getOwnPropertyDescriptor(paged.result, 'hasMore').value, false, 'the bundle\'s own array, its report kept');
  assert.equal(paged.sent.length, 2);
  const repeated = await overBundle('roles', [{ value: [role(1)], '@odata.nextLink': link('roles', 1) }, { value: [role(1)] }], (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }));
  assert.equal(nk.naturalKeyCodeOf(repeated.result.thrown), 'READ_ID_REPEATED');
  assert.equal(repeated.sent.length, 2, 'after both pages');
  // A bad id on page one and an unreadable page two: the bundle's own page error, after both pages.
  const unreadable = await overBundle('roles', [{ value: [{ roleid: 'not-a-guid' }], '@odata.nextLink': link('roles', 1) }, { other: [] }], (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }));
  assert.equal(unreadable.result.thrown.code, 'CONNECTION_ERROR');
  assert.equal(nk.naturalKeyCodeOf(unreadable.result.thrown), undefined);
  assert.equal(unreadable.sent.length, 2);
});

// --- The same readers, executed in a bare-V8 realm ---

test('every reader answers the same in a bare-V8 realm as on Node, and reaches nothing outside it', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const node = JSON.parse(JSON.stringify(await nodeAnswers()));
  const hosted = createHostedRealm({
    entries: { naturalKey: 'read/natural-key.js', persona: 'features/app/persona-restore.js', appSpec: 'contract/app-spec.js' },
    helpers: { vectors: 'natural-key-vectors.js', hosted: 'natural-key-hosted.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const bare = JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.hosted.hostedReaders)()));
  assert.deepEqual(bare, node);
  assert.deepEqual(hosted.trespass(), []);
});
