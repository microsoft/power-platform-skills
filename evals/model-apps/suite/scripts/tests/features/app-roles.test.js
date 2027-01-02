'use strict'; // @test area=features layer=root kind=behaviour
// engine/features/app/app-roles.js: what the environment says about who can OPEN an app — the security roles associated with it (the `appmoduleroles` relationship) —
// read through the SDK, read-only. verify-model-app.js reads the same relationship for the roles its personas author (appIdFor, appRoleIdsFor: moved there
// unchanged), and the design document reads it for the roles the app already has (appRolesOf).
//
// What the document reads must be an ANSWER, never a guess: an app is absent only when neither layer has it, and a list of roles is "no roles" only when the
// platform answered a list with nothing in it — a draft that was never published, a refused read and an answer that is no list are each "not checked".
const test = require('node:test');
const assert = require('node:assert');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { withThrowawaySdk } = require('../../../../../../plugins/model-apps/scripts/host/throwaway-sdk.js');
const { createFakeAppsOrg, json } = require('../helpers/fake-apps-org.js');
const roles = require('../../../../../../plugins/model-apps/engine/features/app/app-roles.js');

const { appIdFor, appRoleIdsFor, appRolesOf } = roles;
const ORIGIN = 'https://contoso.crm.dynamics.com';
const APP_ID = '22222222-2222-4222-8222-222222222222';
const ROLE_A = '00000000-0000-4000-8000-0000000000AA';
const ROLE_B = '00000000-0000-4000-8000-0000000000bb';
const ASSOCIATION = `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid,name,ismanaged`;

// An SDK stand-in. `appRows` answers the published-layer lookup verify makes; `resolve` the SDK's lookup in the saved layer (a draft is in it); `rows` answers
// the association read, `body` replaces the whole answer's body and `get` the whole answer. Every call is recorded. A method the code may not call is not there.
function fakeSdk({ appRows = [{ appmoduleid: APP_ID }], resolve, rows = [], body, status = 200, get } = {}) {
  const calls = [];
  return {
    calls,
    queryRecords: async (set, options) => { calls.push({ method: 'queryRecords', set, options }); return appRows; },
    resolveArtifact: async (type, query) => {
      calls.push({ method: 'resolveArtifact', type, query });
      return resolve ? resolve(type, query) : [{ id: APP_ID, name: 'Contoso PM', appModuleIdUnique: '33333333-3333-4333-8333-333333333333' }];
    },
    dataverse: {
      get: async (url) => {
        calls.push({ method: 'get', url });
        if (get) return get(url);
        return { status, headers: {}, body: status >= 300 ? { error: { message: 'denied' } } : (body !== undefined ? body : { value: rows }) };
      },
    },
  };
}

// --- verify's readers, moved ----------------------------------------------------------------------------------------------------------

test('appIdFor and appRoleIdsFor are verify-model-app.js\u2019s own exports, now defined here', () => {
  const verify = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
  assert.strictEqual(verify.appIdFor, appIdFor);
  assert.strictEqual(verify.appRoleIdsFor, appRoleIdsFor);
});

test('appIdFor finds the app by its unique name in the published layer — the lookup verify always made', async () => {
  const sdk = fakeSdk();
  assert.strictEqual(await appIdFor(sdk, "contoso's_app"), APP_ID);
  assert.deepStrictEqual(sdk.calls, [{ method: 'queryRecords', set: 'appmodule', options: { select: ['appmoduleid'], filter: "uniquename eq 'contoso''s_app'", top: 1 } }]);
  assert.strictEqual(await appIdFor(fakeSdk({ appRows: [] }), 'missing_app'), undefined);
});

test('appRoleIdsFor answers { ok, roleIds } in lower case, from one read of the association with only the role id selected', async () => {
  const sdk = fakeSdk({ rows: [{ roleid: ROLE_A }, { roleid: ROLE_B }, { roleid: null }, null, {}] });
  assert.deepStrictEqual(await appRoleIdsFor(sdk, 'contoso_app'), { ok: true, roleIds: [ROLE_A.toLowerCase(), ROLE_B.toLowerCase()] });
  assert.deepStrictEqual(sdk.calls.filter((c) => c.method === 'get'), [{ method: 'get', url: `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid` }]);
});

test('appRoleIdsFor fails closed with the reasons verify has always given', async () => {
  assert.deepStrictEqual(await appRoleIdsFor(fakeSdk({ appRows: [] }), 'gone_app'), { ok: false, reason: "app 'gone_app' could not be resolved" });
  assert.deepStrictEqual(await appRoleIdsFor(fakeSdk({ status: 403 }), 'a'), { ok: false, reason: 'HTTP 403' });
  assert.deepStrictEqual(await appRoleIdsFor({ queryRecords: async () => [{ appmoduleid: APP_ID }] }, 'a'), { ok: false, reason: 'SDK dataverse reader is unavailable' });
  const thrown = await appRoleIdsFor(fakeSdk({ get: async () => { throw new Error('x'.repeat(300)); } }), 'a');
  assert.strictEqual(thrown.ok, false);
  assert.strictEqual(thrown.reason.length, 200, 'the reason is cut at 200 characters');
  assert.strictEqual((await appRoleIdsFor({ queryRecords: async () => { throw new Error(); } }, 'a')).reason, 'read failed');
});

test('appRoleIdsFor reads an answer that is not a list exactly as verify always did: no body is no ids, a value that is no list is the TypeError verify has always reported', async () => {
  for (const body of [{}, null, { value: null }]) assert.deepStrictEqual(await appRoleIdsFor(fakeSdk({ get: async () => ({ status: 200, body }) }), 'a'), { ok: true, roleIds: [] }, JSON.stringify(body));
  assert.deepStrictEqual(
    await appRoleIdsFor(fakeSdk({ body: { value: 'malformed' } }), 'a'),
    { ok: false, reason: '((res.body && res.body.value) || []).map is not a function' },
    'the reason verify gave before the design document read the same relationship',
  );
});

// A role on a LATER page of the association is associated all the same: reading the first page alone reported it "not associated" (verify exit 1).
// The client is the SDK's shape: `get` below the API root, `getAbsolute` for the service's absolute link, `apiUrl` the URL `get` sends.
function pagedSdk(pages, { link = (n) => `${ORIGIN}/api/data/v9.0/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid&$skiptoken=${n}` } = {}) {
  const calls = [];
  const page = (n) => ({ status: 200, headers: {}, body: n + 1 < pages.length ? { value: pages[n], '@odata.nextLink': link(n + 1) } : { value: pages[n] } });
  return {
    calls,
    queryRecords: async () => [{ appmoduleid: APP_ID }],
    dataverse: {
      apiUrl: (p) => `${ORIGIN}/api/data/v9.0${p}`,
      get: async (url) => { calls.push({ method: 'get', url }); return page(0); },
      getAbsolute: async (url) => {
        calls.push({ method: 'getAbsolute', url });
        const n = Number(/skiptoken=(\d+)$/.exec(url)[1]);
        return page(n);
      },
    },
  };
}

test('appRoleIdsFor follows @odata.nextLink: a role on the second or third page is a role the app has', async () => {
  const sdk = pagedSdk([[{ roleid: ROLE_A }], [], [{ roleid: ROLE_B }]]);
  assert.deepStrictEqual(await appRoleIdsFor(sdk, 'contoso_app'), { ok: true, roleIds: [ROLE_A.toLowerCase(), ROLE_B.toLowerCase()] });
  assert.deepStrictEqual(sdk.calls.map((c) => c.method), ['get', 'getAbsolute', 'getAbsolute'], 'the first page as before, then each link once');
});

// A later page that cannot be read never makes the answer worse than reading page one alone: every id already read is kept, and the
// answer says the list is incomplete (verify then accepts a role it saw, and says the list could not be read in full for one it did not).
test('appRoleIdsFor follows a link only inside the Web API root; a later page it cannot read keeps the ids already read and marks the list incomplete', async () => {
  const keptA = (got, pattern, name) => {
    assert.deepStrictEqual(got.roleIds, [ROLE_A.toLowerCase()], `${name}: the first page's ids are kept`);
    assert.strictEqual(got.ok, true, name);
    assert.match(got.incomplete, pattern, name);
  };
  for (const [name, link] of [
    ['another origin', () => `https://fabrikam.crm.dynamics.com/api/data/v9.0/appmodules(${APP_ID})/appmoduleroles_association?$skiptoken=1`],
    ['outside the API root', () => `${ORIGIN}/api/other/appmoduleroles?$skiptoken=1`],
    ['a dot segment', () => `${ORIGIN}/api/data/v9.0/../../x?$skiptoken=1`],
    ['another API version', () => `${ORIGIN}/api/data/v9.2/appmodules(${APP_ID})/appmoduleroles_association?$skiptoken=1`],
  ]) {
    const sdk = pagedSdk([[{ roleid: ROLE_A }], [{ roleid: ROLE_B }]], { link });
    keptA(await appRoleIdsFor(sdk, 'contoso_app'), /^the association rows: @odata\.nextLink is outside the Web API root$/, name);
    assert.deepStrictEqual(sdk.calls.map((c) => c.method), ['get'], `${name}: nothing is sent for the link`);
  }
  const elsewhere = pagedSdk([[{ roleid: ROLE_A }], [{ roleid: ROLE_B }]], { link: () => `${ORIGIN}/api/data/v9.0/roles?$skiptoken=1` });
  keptA(await appRoleIdsFor(elsewhere, 'a'), /names another collection/, 'another collection');
  assert.deepStrictEqual(elsewhere.calls.map((c) => c.method), ['get']);
  keptA(await appRoleIdsFor(fakeSdk({ body: { value: [{ roleid: ROLE_A }], '@odata.nextLink': 42 } }), 'a'), /^the association rows: malformed @odata\.nextLink$/, 'malformed');
  const unplaced = fakeSdk({ body: { value: [{ roleid: ROLE_A }], '@odata.nextLink': `${ORIGIN}/api/data/v9.0/x?$skiptoken=1` } });
  keptA(await appRoleIdsFor(unplaced, 'a'), /no Web API root/, 'a client that names no API root follows nothing');
  assert.deepStrictEqual(unplaced.calls.filter((c) => c.method === 'get').length, 1);
});

// The ways a later page can fail, each with every role verify needs already on page one: none may end worse than page one alone did.
test('appRoleIdsFor: a later page that repeats, is refused, keeps failing or is cut keeps every role of the pages read', async () => {
  const assoc = (n) => `${ORIGIN}/api/data/v9.0/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid${n ? `&$skiptoken=${n}` : ''}`;
  const cases = [
    // page one links to itself: a repeat, caught before anything is sent
    ['page one links to itself', { link: () => assoc(0) }, null, /repeated @odata\.nextLink/, ['get']],
    // page two links to itself
    ['page two links to itself', { link: () => assoc(1) }, null, /repeated @odata\.nextLink/, ['get', 'getAbsolute']],
    ['403', {}, async () => ({ status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'denied' } } }), /^the association rows: HTTP 403: denied$/, ['get', 'getAbsolute']],
    // the answer the transport gives after its own retries of a 503 ran out
    ['persistent 503', {}, async () => ({ status: 503, headers: {}, body: {} }), /^the association rows: HTTP 503$/, ['get', 'getAbsolute']],
    ['cut connection', {}, async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }, /^the association rows: socket hang up$/, ['get', 'getAbsolute']],
  ];
  for (const [name, options, later, pattern, sent] of cases) {
    const sdk = pagedSdk([[{ roleid: ROLE_A }, { roleid: ROLE_B }], [], []], options);
    if (later) {
      const own = sdk.dataverse.getAbsolute;
      sdk.dataverse.getAbsolute = async (url) => { await own(url); return later(); };
    }
    const got = await appRoleIdsFor(sdk, 'contoso_app');
    assert.deepStrictEqual(got.roleIds, [ROLE_A.toLowerCase(), ROLE_B.toLowerCase()], name);
    assert.match(got.incomplete, pattern, name);
    assert.deepStrictEqual(sdk.calls.map((c) => c.method), sent, name);
  }
});

test('appRoleIdsFor stops at the page limit: a service that answers a new link on every page ends as an incomplete list, not a loop', async () => {
  const { MAX_PAGES } = require('../../../../../../plugins/model-apps/engine/managed/later-pages.js');
  const sdk = pagedSdk(Array.from({ length: MAX_PAGES + 5 }, () => [{ roleid: ROLE_A }]));
  const got = await appRoleIdsFor(sdk, 'contoso_app');
  assert.match(got.incomplete, new RegExp(`needed more than ${MAX_PAGES} pages`));
  assert.strictEqual(sdk.calls.length, MAX_PAGES, 'the first page and every later one up to the limit, no more');
  assert.deepStrictEqual(got.roleIds, Array(MAX_PAGES).fill(ROLE_A.toLowerCase()));
});

// verify's read is of the WHOLE list, every page, whatever page one already holds: an unread page could hold a row the read would
// have refused, so a read that stopped early could pass where reading on fails. A later page's row of an id already read is read
// again (the list is kept as the service answered it), and a role on the LAST page is found. Naming roles changes nothing: the
// function takes no such argument.
const ROLE_C = '00000000-0000-4000-8000-0000000000cc';
test('appRoleIdsFor reads every page: a later duplicate and a role on the last page are read, a role on page one stops nothing', async () => {
  const pages = [[{ roleid: ROLE_C }], [{ roleid: ROLE_A }], [], [{ roleid: ROLE_C }, { roleid: ROLE_B }]];
  const whole = [ROLE_C, ROLE_A.toLowerCase(), ROLE_C, ROLE_B.toLowerCase()];
  for (const asked of [[], [[ROLE_C]], [[ROLE_A, ROLE_C]]]) {
    const sdk = pagedSdk(pages);
    assert.deepStrictEqual(await appRoleIdsFor(sdk, 'contoso_app', ...asked), { ok: true, roleIds: whole }, JSON.stringify(asked));
    assert.deepStrictEqual(sdk.calls.map((c) => c.method), ['get', 'getAbsolute', 'getAbsolute', 'getAbsolute'], JSON.stringify(asked));
  }
  assert.strictEqual(appRoleIdsFor.length, 2);
});

// A continuation cut after page two: the ids of BOTH pages read are kept, and the answer says why the list is incomplete.
test('appRoleIdsFor: an interrupted continuation keeps the ids of every page read and says why', async () => {
  const sdk = pagedSdk([[{ roleid: ROLE_A }], [{ roleid: ROLE_B }], [{ roleid: ROLE_C }]]);
  const own = sdk.dataverse.getAbsolute;
  sdk.dataverse.getAbsolute = async (url) => { const page = await own(url); return /skiptoken=2$/.test(url) ? { status: 403, headers: {}, body: { error: { message: 'denied' } } } : page; };
  assert.deepStrictEqual(await appRoleIdsFor(sdk, 'contoso_app'), {
    ok: true,
    roleIds: [ROLE_A.toLowerCase(), ROLE_B.toLowerCase()],
    incomplete: 'the association rows: HTTP 403: denied',
  });
  assert.deepStrictEqual(sdk.calls.map((c) => c.method), ['get', 'getAbsolute', 'getAbsolute']);
});

// A row whose role id cannot be made a string (as JSON can answer it: { "roleid": { "toString": null } }) fails the read, as it always
// has — but only once every page was read: the requests sent and the answer are those of the read that gathered every page before it
// looked at an id, wherever the row is. A failure found on page one sends the later pages all the same.
test('appRoleIdsFor: a row that names no readable role fails the read after every page was read, as before', async () => {
  const bad = JSON.parse('{"roleid":{"toString":null}}');
  for (const at of [0, 1, 2]) {
    const pages = [[{ roleid: ROLE_A }], [{ roleid: ROLE_B }], [{ roleid: ROLE_C }]];
    pages[at].push(bad);
    const sdk = pagedSdk(pages);
    assert.deepStrictEqual(await appRoleIdsFor(sdk, 'contoso_app'), { ok: false, reason: 'Cannot convert object to primitive value' }, `page ${at + 1}`);
    assert.deepStrictEqual(sdk.calls.map((c) => c.method), ['get', 'getAbsolute', 'getAbsolute'], `page ${at + 1}`);
  }
});

// The managed download's read is not verify's: there a role missing from the answer is WRITTEN as `appAccess: false`, so it reads
// every page whatever it has already read.
test('appRoleIdsComplete reads every page of the association, with each role already on page one', async () => {
  const sdk = pagedSdk([[{ roleid: ROLE_A }, { roleid: ROLE_B }], [], [{ roleid: ROLE_A }]]);
  assert.deepStrictEqual(await roles.appRoleIdsComplete(sdk, 'contoso_app'), { ok: true, roleIds: [ROLE_A.toLowerCase(), ROLE_B.toLowerCase(), ROLE_A.toLowerCase()] });
  assert.deepStrictEqual(sdk.calls.map((c) => c.method), ['get', 'getAbsolute', 'getAbsolute']);
});

// --- the read the design document makes -----------------------------------------------------------------------------------------------

test('appRolesOf finds the app in the SAVED layer — the SDK\u2019s own lookup, which finds a draft — and lists its roles, by name', async () => {
  const sdk = fakeSdk({ rows: [
    { roleid: ROLE_B, name: 'Zeta', ismanaged: true },
    { roleid: ROLE_A, name: 'alpha', ismanaged: false },
    { roleid: '00000000-0000-4000-8000-0000000000cc', name: 'Alpha' },
  ] });
  const answer = await appRolesOf(sdk, 'contoso_pm');
  assert.deepStrictEqual(sdk.calls.map((c) => c.method), ['resolveArtifact', 'get'], 'not the published-layer lookup verify makes');
  assert.deepStrictEqual(sdk.calls[0], { method: 'resolveArtifact', type: 'app', query: { uniqueName: 'contoso_pm' } });
  assert.deepStrictEqual(sdk.calls[1], { method: 'get', url: ASSOCIATION });
  assert.strictEqual(answer.state, 'read');
  assert.strictEqual(answer.appUnique, 'contoso_pm');
  assert.strictEqual(answer.appId, APP_ID);
  // By name with the letter case ignored, then by the name as written (code units: a capital first), then by id: the same order on every machine.
  assert.deepStrictEqual(answer.roles, [
    { roleId: '00000000-0000-4000-8000-0000000000cc', name: 'Alpha', managed: false },
    { roleId: ROLE_A.toLowerCase(), name: 'alpha', managed: false },
    { roleId: ROLE_B.toLowerCase(), name: 'Zeta', managed: true },
  ]);
});

test('appRolesOf says an app is absent only when the saved layer has no app, and reads no association', async () => {
  const sdk = fakeSdk({ resolve: async () => [] });
  assert.deepStrictEqual(await appRolesOf(sdk, 'contoso_pm'), { state: 'absent', appUnique: 'contoso_pm' });
  assert.deepStrictEqual(sdk.calls.map((c) => c.method), ['resolveArtifact']);
});

test('a draft app — saved, never published — is found, so it is never "absent": its roles are read if the platform answers, and not checked if it does not', async () => {
  // The published-layer lookup finds nothing for a draft (a draft answers 404 by id); the saved layer holds it.
  const answered = fakeSdk({ appRows: [], rows: [{ roleid: ROLE_A, name: 'Viewer' }] });
  assert.strictEqual((await appRolesOf(answered, 'contoso_pm')).state, 'read');
  assert.deepStrictEqual(answered.calls.map((c) => c.method), ['resolveArtifact', 'get'], 'the published layer is not asked');
  const refused = await appRolesOf(fakeSdk({ appRows: [], status: 404 }), 'contoso_pm');
  assert.deepStrictEqual(refused, { state: 'unreadable', appUnique: 'contoso_pm', reason: 'HTTP 404' });
});

test('a malformed or partial answer is "not checked", never evidence of no roles — only a list with nothing in it is', async () => {
  const bad = [
    ['no body', null],
    ['an empty object', {}],
    ['a value that is no list', { value: 'malformed' }],
    ['a null value', { value: null }],
    ['a row that is no object', { value: [null] }],
    ['a row with no role id', { value: [{ name: 'Viewer' }] }],
    ['a role id that is no text', { value: [{ roleid: 5 }] }],
    ['an empty role id', { value: [{ roleid: '' }] }],
    ['one good row beside a bad one', { value: [{ roleid: ROLE_A, name: 'Viewer' }, {}] }],
    ['a continuation link that is no link', { value: [{ roleid: ROLE_A, name: 'Viewer' }], '@odata.nextLink': 5 }],
  ];
  for (const [what, body] of bad) {
    const answer = await appRolesOf(fakeSdk({ get: async () => ({ status: 200, headers: {}, body }) }), 'contoso_pm');
    assert.strictEqual(answer.state, 'unreadable', `${what}: ${JSON.stringify(answer)}`);
    assert.ok(answer.reason && answer.reason.length <= 200, `${what}: it says why`);
  }
  assert.deepStrictEqual(await appRolesOf(fakeSdk({ rows: [] }), 'contoso_pm'), { state: 'read', appUnique: 'contoso_pm', appId: APP_ID, roles: [] }, 'a list with nothing in it is the one answer that says there are none');
});

test('a role the answer lists without a name is still a role: it is listed with the empty name, and found by its id', async () => {
  const answer = await appRolesOf(fakeSdk({ rows: [{ roleid: ROLE_A }] }), 'contoso_pm');
  assert.deepStrictEqual(answer.roles, [{ roleId: ROLE_A.toLowerCase(), name: '', managed: false }]);
});

test('a list the platform answers a page at a time is read to its end, and a link that repeats is not checked', async () => {
  const next = `${ORIGIN}/api/data/v9.0/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid,name,ismanaged&$skiptoken=2`;
  const pages = fakeSdk({ get: async (url) => (/skiptoken=2/.test(url)
    ? { status: 200, body: { value: [{ roleid: ROLE_B, name: 'Beta' }] } }
    : { status: 200, body: { value: [{ roleid: ROLE_A, name: 'Alpha' }], '@odata.nextLink': next } }) });
  const answer = await appRolesOf(pages, 'contoso_pm');
  assert.deepStrictEqual(answer.roles.map((r) => r.name), ['Alpha', 'Beta']);
  assert.deepStrictEqual(pages.calls.filter((c) => c.method === 'get').map((c) => c.url), [ASSOCIATION, next]);
  const loop = await appRolesOf(fakeSdk({ get: async () => ({ status: 200, body: { value: [{ roleid: ROLE_A }], '@odata.nextLink': ASSOCIATION } }) }), 'contoso_pm');
  assert.strictEqual(loop.state, 'unreadable');
  assert.match(loop.reason, /repeated/);
});

test('appRolesOf never throws: a refused read, a failed lookup and an SDK without the methods are all "unreadable", with the reason', async () => {
  assert.deepStrictEqual(await appRolesOf(fakeSdk({ status: 403 }), 'a'), { state: 'unreadable', appUnique: 'a', reason: 'HTTP 403' });
  assert.deepStrictEqual(await appRolesOf(fakeSdk({ resolve: async () => { throw new Error('the lookup was refused'); } }), 'a'), { state: 'unreadable', appUnique: 'a', reason: 'the lookup was refused' });
  assert.deepStrictEqual(await appRolesOf({ dataverse: { get: async () => ({ status: 200, body: { value: [] } }) } }, 'a'), { state: 'unreadable', appUnique: 'a', reason: 'the SDK has no app lookup' });
  assert.deepStrictEqual(await appRolesOf({ resolveArtifact: async () => [{ id: APP_ID }] }, 'a'), { state: 'unreadable', appUnique: 'a', reason: 'SDK dataverse reader is unavailable' });
  for (const answer of [null, 'x', {}, [null], [{}], [{ id: '' }]]) {
    assert.strictEqual((await appRolesOf(fakeSdk({ resolve: async () => answer }), 'a')).state, 'unreadable', `a lookup that answers ${JSON.stringify(answer)} did not find an app`);
  }
  const long = await appRolesOf(fakeSdk({ get: async () => { throw new Error('y'.repeat(500)); } }), 'a');
  assert.strictEqual(long.state, 'unreadable');
  assert.strictEqual(long.reason.length, 200);
});

// --- the real bundle ---------------------------------------------------------------------------------------------------------------------

const client = (org) => createAzHttpClient(ORIGIN, { getToken: () => 'test-token', request: org.request, sleep: async () => {} });
const association = (rows) => (req) => (req.method === 'GET' && /\/appmoduleroles_association\?/.test(req.path) ? json(200, { value: rows }) : undefined);
const read = (org) => withThrowawaySdk({ env: ORIGIN, prefix: 'app-roles-test-', httpClient: client(org) }, (make) => appRolesOf(make(), 'contoso_pm'));
const published = { appmoduleid: APP_ID, name: 'Contoso PM', uniquename: 'contoso_pm', componentstate: 0 };
const draft = { ...published, componentstate: 1 };

test('REAL BUNDLE: a published app is found, its roles are read with one GET, and nothing is written', async () => {
  const org = createFakeAppsOrg({
    apps: [published],
    answer: association([{ roleid: ROLE_A, name: 'Contoso PM - Viewer', ismanaged: false }, { roleid: ROLE_B, name: 'Contoso PM - Project Manager', ismanaged: true }]),
  });
  const answer = await read(org);
  assert.strictEqual(answer.state, 'read', JSON.stringify(answer));
  assert.deepStrictEqual(answer.roles.map((r) => [r.name, r.managed]), [['Contoso PM - Project Manager', true], ['Contoso PM - Viewer', false]]);
  assert.deepStrictEqual(org.writes(), []);
  assert.deepStrictEqual(org.unexpected, []);
  const gets = org.requests.filter((r) => /appmoduleroles_association/.test(r.path));
  assert.deepStrictEqual(gets.map((r) => `${r.method} ${r.path}`), [`GET ${ASSOCIATION}`]);
});

test('REAL BUNDLE: a draft app — saved, never published — is not absent: it is in the list apps.js shows, its roles are read when the platform answers them', async () => {
  const org = createFakeAppsOrg({ apps: [draft], answer: association([{ roleid: ROLE_A, name: 'Viewer' }]) });
  const answer = await read(org);
  assert.strictEqual(answer.state, 'read', JSON.stringify(answer));
  assert.deepStrictEqual(answer.roles.map((r) => r.name), ['Viewer']);
  assert.deepStrictEqual(org.writes(), []);
  const { listApps } = require('../../../../../../plugins/model-apps/scripts/apps.js');
  const listed = await listApps(ORIGIN, {}, client(org));
  assert.deepStrictEqual(listed.apps.map((a) => [a.uniqueName, a.published, a.unpublishedChanges]), [['contoso_pm', false, true]], 'the same app, as the plugin\u2019s own listing sees it');
});

test('REAL BUNDLE: a draft whose roles the platform will not read is "not checked" with its status — never "absent"', async () => {
  const org = createFakeAppsOrg({ apps: [draft], answer: (req) => (/appmoduleroles_association/.test(req.path) ? json(404, { error: { message: 'appmodule With Id does not exist' } }) : undefined) });
  const answer = await read(org);
  assert.deepStrictEqual(answer, { state: 'unreadable', appUnique: 'contoso_pm', reason: 'HTTP 404' });
  assert.deepStrictEqual(org.writes(), []);
});

test('REAL BUNDLE: an app neither layer has is absent, and no association is read', async () => {
  const org = createFakeAppsOrg({ apps: [], answer: association([{ roleid: ROLE_A, name: 'R' }]) });
  assert.deepStrictEqual(await read(org), { state: 'absent', appUnique: 'contoso_pm' });
  assert.deepStrictEqual(org.writes(), []);
  assert.ok(!org.requests.some((r) => /appmoduleroles_association/.test(r.path)), 'no app, no association read');
});

test('REAL BUNDLE: a refused association read is unreadable with its status, and writes nothing', async () => {
  const refused = createFakeAppsOrg({
    apps: [published],
    answer: (req) => (/appmoduleroles_association/.test(req.path) ? json(403, { error: { code: '0x80040220', message: 'denied' } }) : undefined),
  });
  const answer = await read(refused);
  assert.deepStrictEqual(answer, { state: 'unreadable', appUnique: 'contoso_pm', reason: 'HTTP 403' });
  assert.deepStrictEqual(refused.writes(), []);
});

test('REAL BUNDLE: a lookup the platform refuses is "not checked", not "absent"', async () => {
  for (const status of [403, 404, 500]) {
    const org = createFakeAppsOrg({ answer: (req) => (req.path.startsWith('/appmodules/') ? json(status, { error: { message: 'lookup denied' } }) : undefined) });
    const answer = await read(org);
    assert.strictEqual(answer.state, 'unreadable', `${status}: ${JSON.stringify(answer)}`);
    assert.deepStrictEqual(org.writes(), []);
  }
});

test('REAL BUNDLE: a 200 that carries no list of roles is "not checked", not "no roles"', async () => {
  for (const body of [{}, { value: 'malformed' }, { value: [{}] }]) {
    const org = createFakeAppsOrg({ apps: [published], answer: (req) => (/appmoduleroles_association/.test(req.path) ? json(200, body) : undefined) });
    const answer = await read(org);
    assert.strictEqual(answer.state, 'unreadable', `${JSON.stringify(body)}: ${JSON.stringify(answer)}`);
    assert.deepStrictEqual(org.writes(), []);
  }
});

test('REAL BUNDLE: a list the platform answers a page at a time is read to its end through the client\u2019s own continuation', async () => {
  const link = `${ORIGIN}/api/data/v9.0/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid,name,ismanaged&$skiptoken=2`;
  const org = createFakeAppsOrg({
    apps: [published],
    answer: (req) => {
      if (!/appmoduleroles_association/.test(req.path)) return undefined;
      return /skiptoken=2/.test(req.path)
        ? json(200, { value: [{ roleid: ROLE_B, name: 'Beta' }] })
        : json(200, { value: [{ roleid: ROLE_A, name: 'Alpha' }], '@odata.nextLink': link });
    },
  });
  const answer = await read(org);
  assert.deepStrictEqual(answer.roles && answer.roles.map((r) => r.name), ['Alpha', 'Beta'], JSON.stringify(answer));
  assert.deepStrictEqual(org.writes(), []);
});

test('REAL BUNDLE: verify\u2019s published-layer reader still answers what it did, over the same fake', async () => {
  const org = createFakeAppsOrg({ apps: [published], answer: association([{ roleid: ROLE_A }, { roleid: ROLE_B }]) });
  const answer = await withThrowawaySdk({ env: ORIGIN, prefix: 'app-roles-test-', httpClient: client(org) }, (make) => appRoleIdsFor(make(), 'contoso_pm'));
  assert.deepStrictEqual(answer, { ok: true, roleIds: [ROLE_A.toLowerCase(), ROLE_B.toLowerCase()] });
  assert.ok(org.requests.some((r) => r.path === `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid`));
  assert.deepStrictEqual(org.writes(), []);
});

test('REAL BUNDLE: verify reads an answer that carries no list as it always did', async () => {
  for (const [body, expected] of [[{}, { ok: true, roleIds: [] }], [{ value: 'malformed' }, { ok: false, reason: '((res.body && res.body.value) || []).map is not a function' }]]) {
    const org = createFakeAppsOrg({ apps: [published], answer: (req) => (/appmoduleroles_association/.test(req.path) ? json(200, body) : undefined) });
    const answer = await withThrowawaySdk({ env: ORIGIN, prefix: 'app-roles-test-', httpClient: client(org) }, (make) => appRoleIdsFor(make(), 'contoso_pm'));
    assert.deepStrictEqual(answer, expected, JSON.stringify(body));
  }
});
