'use strict'; // @test area=features layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A standalone verify of a spec with ONE persona asks whether that persona's role is on the app's role list, instead of holding the
// whole list (engine/features/app/app-roles.js roleMembership): an app associated with hundreds of thousands of roles no longer costs the
// verify every id. Everything else is what reading the whole list did: the same requests in the same order, every page read after a
// match, the same findings, the same failures and the same "could not be read in full".
//
// The oracle is the reader as it reads today: the same standalone verify (engine/verify/verify-run.js verifyDeployment) handed a COPY of
// its reader, which carries every member but not the reader's identity, so it reads the whole list (read.appRoleIds()). Both run over
// the same scripted SDK, whose every call is on a tape; the reports, the tapes, the clock reads and the ids drawn must be equal.
// Only a copy's whole-list calls are watched: watching the reader's own would replace its appRoleIds, and a reader whose appRoleIds was
// replaced reads through what replaced it, as before (the last test). Which read the reader itself takes is seen in what it holds
// (verify-role-membership-retention.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyDeployment } = require('../../../../../../plugins/model-apps/engine/verify/verify-run.js');
const { createVerifyReader } = require('../../../../../../plugins/model-apps/engine/verify/verify-reader.js');
const { READER_HOST_MEMBERS } = require('../../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');
const { roleMembership } = require('../../../../../../plugins/model-apps/engine/features/app/app-roles.js');
const { MAX_PAGES } = require('../../../../../../plugins/model-apps/engine/managed/later-pages.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { SDK_ROLE_MARKER } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.0`;
const APP = 'contoso_kitchen';
const APP_ID = '22222222-2222-4222-8222-222222222222';
const BU = '00000000-0000-0000-0000-000000000001';
const ROLE = '0000000A-0000-4000-8000-0000000000AA';
const ROLE_B = '0000000b-0000-4000-8000-0000000000bb';
const other = (n, i = 0) => `00000000-0000-4000-${8000 + n}-${String(i).padStart(12, '0')}`;
const ASSOCIATION = `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid`;
const link = (n) => `${API}${ASSOCIATION}&$skiptoken=${n}`;
const persona = (name, extra = {}) => ({ persona: name, jobs: [], ...extra });
const specOf = (personas) => ({
  schemaVersion: 2, solution: { uniqueName: 'ContosoKitchen', publisherPrefix: 'contoso' }, app: { name: 'Kitchen' },
  entities: [], views: [], charts: [], forms: [], appShell: { areas: [] }, personas,
});
const owned = (roleid) => [{ roleid, description: SDK_ROLE_MARKER, ismanaged: false }];

// An SDK stand-in in the SDK's shape, every call on `tape` in order. Record queries answer the app, the root business unit (`bu`) and
// each persona's role rows (`roles`, by persona name); the association is `pages`, a list of row lists, each page's link the next page.
// `page(n, answer)` may replace the answer for page n (0 is the first); `linkOf(n)` names the link to page n.
function scripted({ pages = [[]], roles = { 'Kitchen Planner': owned(ROLE) }, bu = [{ businessunitid: BU }], page, linkOf = link } = {}) {
  const tape = [];
  const answerOf = (n) => {
    const body = n + 1 < pages.length ? { value: pages[n].slice(), '@odata.nextLink': linkOf(n + 1) } : { value: pages[n].slice() };
    const answer = { status: 200, headers: {}, body };
    return page ? page(n, answer) : answer;
  };
  return {
    tape,
    queryRecords: async (set, options) => {
      tape.push(['query', set, JSON.stringify(options)]);
      if (set === 'appmodule') return [{ appmoduleid: APP_ID, appmoduleidunique: '55555555-5555-4555-8555-555555555555' }];
      if (set === 'businessunit') return bu;
      if (set === 'role') return roles[/name eq '([^']*)'/.exec(options.filter)[1]] || [];
      return [];
    },
    dataverse: {
      apiUrl: (p) => `${API}${p}`,
      get: async (p) => {
        tape.push(['get', p]);
        if (p === ASSOCIATION) return answerOf(0);
        return p.startsWith('/EntityDefinitions') ? { status: 404, headers: {}, body: {} } : { status: 200, headers: {}, body: { value: [] } };
      },
      getAbsolute: async (url) => {
        tape.push(['getAbsolute', url]);
        const at = /skiptoken=(\d+)$/.exec(url);
        return answerOf(at ? Number(at[1]) : 0);
      },
    },
  };
}

// The reader's own hand-ins: each answers nothing, and every timer it sets or clears is on the tape (a clock read the verify makes).
function hostFor(tape) {
  const host = Object.fromEntries(READER_HOST_MEMBERS.map((member) => [member, () => async () => []]));
  host.setTimer = (fn, ms) => { tape.push(['setTimer']); return setTimeout(fn, typeof ms === 'function' ? ms() : ms); };
  host.clearTimer = (timer) => { tape.push(['clearTimer']); clearTimeout(timer); };
  return host;
}

// Every Date.now read in this process is counted: a run's clock reads are the count's growth across it.
const realNow = Date.now;
let clockReads = 0;
Date.now = () => { clockReads += 1; return realNow(); };
// And every id or random number drawn (the engine looks crypto.randomUUID and Math.random up when it calls them), counted the same way.
const crypto = require('node:crypto');
let idCalls = 0;
for (const [owner, name] of [[crypto, 'randomUUID'], [crypto, 'randomBytes'], [Math, 'random']]) {
  const real = owner[name];
  owner[name] = function counted(...args) { idCalls += 1; return real.apply(this, args); };
}

// One standalone verify (verifyDeployment, the run the verify command makes) over `sdk`. `copy` hands the comparison pass a copy of the
// reader instead of the reader itself. `lists` is every call of the copy's whole-list read, with its arguments; `clock` the Date.now
// reads during the run, `ids` the ids and random numbers drawn.
async function standalone(sdk, spec, { copy = null } = {}) {
  const lists = [];
  let member;
  const environment = {
    checkWorkspace() {}, workspaceRefusal: (e) => e, clientAuth: () => ({}), openClient: () => ({}),
    openSession: async () => ({ sdk, dispose() {} }), openPageBackend: () => ({ dispose: async () => ({}) }),
    environmentOrigin: (env) => env, readBaseline: () => null, readVerifyManifest: () => undefined, specFolder: () => SORTED_TESTS_DIR,
    isolatedReader: () => async () => { throw new Error('no isolated reader here'); }, readerHost: () => hostFor(sdk.tape),
    verifySpec: (s, reader, options) => {
      const read = copy ? copy(reader) : reader;
      if (copy) {
        const whole = read.appRoleIds;
        read.appRoleIds = (...args) => { lists.push(args); return whole(...args); };
      }
      member = roleMembership.of(read);
      return verifySpec(s, read, options);
    },
  };
  const clockBefore = clockReads;
  const idsBefore = idCalls;
  const { report } = await verifyDeployment({ env: ORIGIN, spec, specPath: __filename, workspaceDir: SORTED_TESTS_DIR }, { warn: (m) => sdk.tape.push(['warn', m]) }, environment);
  return { report, tape: sdk.tape, lists, clock: clockReads - clockBefore, ids: idCalls - idsBefore, member: typeof member };
}
const spread = (reader) => ({ ...reader });
const appRoleFindings = (report) => report.checks.filter((c) => c.kind === 'app-role').map((c) => [c.name, c.present, c.detail]);

// The same verify, read the new way and the old way, over the same script: everything must be equal, and only the new way reads the
// list without the whole-list call. Answers both, for a case's own expectations.
async function differential(name, options, spec = specOf([persona('Kitchen Planner')])) {
  const now = await standalone(scripted(options), spec);
  const before = await standalone(scripted(options), spec, { copy: spread });
  assert.deepEqual(now.report, before.report, `${name}: the report`);
  assert.deepEqual(now.tape, before.tape, `${name}: every call, in order`);
  assert.equal(now.clock, before.clock, `${name}: the clock reads`);
  assert.equal(now.ids, before.ids, `${name}: the ids drawn`);
  assert.equal(before.member, 'object', `${name}: a copy of the reader reads the whole list`);
  return { now, before };
}

// --- the answer ----------------------------------------------------------------------------------------------------------------------

test('one persona: the role is found wherever its row is, in any case, and a later row of another role or a repeat changes nothing', async () => {
  const cases = [
    ['on the first page', [[{ roleid: ROLE }, { roleid: other(1) }], [{ roleid: other(2) }], [{ roleid: other(3) }]], true],
    ['on a middle page, other rows after it', [[{ roleid: other(1) }], [{ roleid: ROLE.toLowerCase() }, { roleid: other(2) }], [{ roleid: other(3) }]], true],
    ['last of the last page', [[{ roleid: other(1) }], [{ roleid: other(2) }], [{ roleid: other(3) }, { roleid: ROLE }]], true],
    ['absent', [[{ roleid: other(1) }], [{ roleid: other(2) }], [{ roleid: other(3) }]], false],
    ['on two pages, in two cases', [[{ roleid: ROLE }], [{ roleid: other(2) }], [{ roleid: ROLE.toLowerCase() }, { roleid: other(3) }]], true],
    ['beside rows that name no role', [[null, {}, { roleid: null }, { roleid: '' }, { roleid: 0 }], [{ roleid: false }], [{ roleid: ROLE }]], true],
    ['as a value that is not text but reads as the id', [[{ roleid: other(1) }], [{ roleid: [ROLE.toLowerCase()] }]], true],
    ['beside a number', [[{ roleid: 12345 }], [{ roleid: ROLE }]], true],
    ['an empty list', [[]], false],
  ];
  for (const [name, pages, present] of cases) {
    const { now } = await differential(name, { pages });
    assert.equal(now.member, 'function', name);
    assert.deepEqual(appRoleFindings(now.report).map((f) => f[1]), [present], name);
    assert.equal(now.tape.filter(([kind]) => kind === 'getAbsolute').length, pages.length - 1, `${name}: every page is read`);
  }
});

test('one persona: the persona role row is matched in any case, its id named in another case on the list', async () => {
  for (const [rowId, listed] of [[ROLE, ROLE.toLowerCase()], [ROLE.toLowerCase(), ROLE], [ROLE_B.toUpperCase(), ROLE_B]]) {
    const { now } = await differential(rowId, { roles: { 'Kitchen Planner': owned(rowId) }, pages: [[{ roleid: other(1) }], [{ roleid: listed }, { roleid: other(2) }]] });
    assert.deepEqual(appRoleFindings(now.report), [['Kitchen Planner', true, '']], rowId);
  }
});

test('one persona: a row whose id cannot be read fails the read after the last page, before or after the role\'s row', async () => {
  const bad = JSON.parse('{"roleid":{"toString":null}}');
  for (const [name, pages] of [
    ['before the role', [[bad], [{ roleid: ROLE }], [{ roleid: other(3) }]]],
    ['after the role, on its page', [[{ roleid: other(1) }], [{ roleid: ROLE }, bad], [{ roleid: other(3) }]]],
    ['after the role, on a later page', [[{ roleid: ROLE }], [{ roleid: other(2) }], [bad]]],
    ['with no role', [[{ roleid: other(1) }], [bad], [{ roleid: other(3) }]]],
  ]) {
    const { now } = await differential(name, { pages });
    assert.deepEqual(appRoleFindings(now.report), [['Kitchen Planner', false, 'could not read appmoduleroles_association rows: Cannot convert object to primitive value']], name);
    assert.equal(now.tape.filter(([kind]) => kind === 'getAbsolute').length, 2, `${name}: every page is read`);
  }
});

// --- failures ------------------------------------------------------------------------------------------------------------------------

// A reader over `sdk` the standalone verify admitted, and its read of one role.
const readerOver = (sdk) => createVerifyReader(sdk, APP, { isolatedReader: async () => { throw new Error('no isolated reader here'); } }, hostFor(sdk.tape));
const memberOver = (sdk) => roleMembership.of(roleMembership.admit(readerOver(sdk)));
// What the whole list says about one role: the role or nothing, and the rest of the answer as it is.
const projected = (whole, role) => (whole.ok ? { ...whole, roleIds: whole.roleIds.includes(role) ? [role] : [] } : whole);
const methods = (tape) => tape.filter(([kind, url]) => (kind === 'get' || kind === 'getAbsolute') && /appmoduleroles_association/.test(url)).map(([kind]) => kind);

test('the read of one role fails, stops and says "incomplete" exactly where the whole list does, keeping what the pages read say', async () => {
  const role = ROLE.toLowerCase();
  const refused = (n, status, body = {}) => (m, answer) => (m === n ? { status, headers: {}, body } : answer);
  const cut = (n) => (m, answer) => { if (m === n) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); return answer; };
  const three = (at) => { const p = [[{ roleid: other(1) }], [{ roleid: other(2) }], [{ roleid: other(3) }]]; if (at !== null) p[at].push({ roleid: ROLE }); return p; };
  const incomplete = (roleIds, why) => ({ ok: true, roleIds, incomplete: `the association rows: ${why}` });
  const many = Array.from({ length: MAX_PAGES + 5 }, (_, n) => [{ roleid: other(n) }]);
  const bad = JSON.parse('{"roleid":{"toString":null}}');
  const cases = [
    ['the first page refused', { pages: three(0), page: refused(0, 403, { error: { message: 'denied' } }) }, { ok: false, reason: 'HTTP 403' }, ['get']],
    ['the first page cut', { pages: three(0), page: cut(0) }, { ok: false, reason: 'socket hang up' }, ['get']],
    ['a first page that is no list', { pages: three(0), page: (n, a) => (n === 0 ? { ...a, body: { value: 'malformed' } } : a) }, { ok: false, reason: '((res.body && res.body.value) || []).map is not a function' }, ['get']],
    ['a later page refused, the role read before it', { pages: three(0), page: refused(2, 503) }, incomplete([role], 'HTTP 503'), ['get', 'getAbsolute', 'getAbsolute']],
    ['a later page refused, the role after it', { pages: three(2), page: refused(1, 403, { error: { message: 'denied' } }) }, incomplete([], 'HTTP 403: denied'), ['get', 'getAbsolute']],
    ['a later page cut, the role read before it', { pages: three(1), page: cut(2) }, incomplete([role], 'socket hang up'), ['get', 'getAbsolute', 'getAbsolute']],
    ['a later page cut, no role read', { pages: three(null), page: cut(1) }, incomplete([], 'socket hang up'), ['get', 'getAbsolute']],
    ['a later page that is no list, the role read before it', { pages: three(0), page: (n, a) => (n === 2 ? { ...a, body: { value: 'malformed' } } : a) }, null, ['get', 'getAbsolute', 'getAbsolute']],
    ['a link that repeats', { pages: three(0), linkOf: () => link(1).replace('&$skiptoken=1', '') }, incomplete([role], 'repeated @odata.nextLink'), ['get']],
    ['a link to another origin', { pages: three(0), linkOf: (n) => link(n).replace(ORIGIN, 'https://fabrikam.crm.dynamics.com') }, incomplete([role], '@odata.nextLink is outside the Web API root'), ['get']],
    ['a link to another collection', { pages: three(2), linkOf: () => `${API}/roles?$skiptoken=1` }, null, ['get']],
    ['a link that is no link', { pages: three(0), linkOf: () => 42 }, incomplete([role], 'malformed @odata.nextLink'), ['get']],
    ['the page limit, the role read before it', { pages: [[{ roleid: ROLE }], ...many] }, null, Array(MAX_PAGES).fill('getAbsolute').fill('get', 0, 1)],
    ['the page limit, the role on a page never read', { pages: [...many, [{ roleid: ROLE }]] }, null, Array(MAX_PAGES).fill('getAbsolute').fill('get', 0, 1)],
    ['a bad row before the role, then a refused page', { pages: [[bad], [{ roleid: ROLE }], [{ roleid: other(3) }], []], page: refused(3, 503) }, { ok: false, reason: 'Cannot convert object to primitive value' }, ['get', 'getAbsolute', 'getAbsolute', 'getAbsolute']],
    ['a bad row after the role, then a refused page', { pages: [[{ roleid: ROLE }], [bad], [{ roleid: other(3) }], []], page: refused(3, 503) }, { ok: false, reason: 'Cannot convert object to primitive value' }, ['get', 'getAbsolute', 'getAbsolute', 'getAbsolute']],
  ];
  for (const [name, options, expected, sent] of cases) {
    const one = scripted(options);
    const all = scripted(options);
    const got = await memberOver(one)(ROLE);
    const whole = await readerOver(all).appRoleIds();
    assert.deepEqual(got, projected(whole, role), `${name}: what the whole list says of the role`);
    assert.deepEqual(one.tape, all.tape, `${name}: the same requests, in order`);
    if (expected) assert.deepEqual(got, expected, name);
    assert.deepEqual(methods(one.tape), sent, `${name}: the requests sent`);
    if (/page limit/.test(name)) assert.match(got.incomplete, new RegExp(`needed more than ${MAX_PAGES} pages`), name);
    if (/page limit, the role read/.test(name)) assert.deepEqual(got.roleIds, [role], name);
    if (/never read/.test(name)) assert.deepEqual(got.roleIds, [], `${name}: unconfirmed, not found`);
  }
});

test('a role the list could not be read in full for is unconfirmed, never "not associated"; one read before the failure is associated', async () => {
  const refusedLast = (n, answer) => (n === 2 ? { status: 503, headers: {}, body: {} } : answer);
  const read = await differential('read', { pages: [[{ roleid: ROLE }], [], []], page: refusedLast });
  assert.deepEqual(appRoleFindings(read.now.report), [['Kitchen Planner', true, '']]);
  const unread = await differential('unread', { pages: [[{ roleid: other(1) }], [], [{ roleid: ROLE }]], page: refusedLast });
  assert.deepEqual(appRoleFindings(unread.now.report), [['Kitchen Planner', false, 'the app\'s role list could not be read in full (the association rows: HTTP 503), so this role could not be confirmed as associated to the app module']]);
});

// --- who reads one role --------------------------------------------------------------------------------------------------------------

test('only a spec with exactly one persona reads one role; several personas, none, or one without app access read as before', async () => {
  const pages = [[{ roleid: ROLE }], [{ roleid: ROLE_B }]];
  const roles = { 'Kitchen Planner': owned(ROLE), Auditor: owned(ROLE_B), Other: owned(other(9)) };
  const cases = [
    // plan.each hands each persona its own one-item list: two personas must still read the list once, for both.
    ['two personas', [persona('Kitchen Planner'), persona('Auditor')], [[]], [['Kitchen Planner', true, ''], ['Auditor', true, '']]],
    ['two personas, one without app access', [persona('Kitchen Planner'), persona('Auditor', { appAccess: false })], [[]], [['Kitchen Planner', true, '']]],
    ['three personas, the last not on the list', [persona('Kitchen Planner'), persona('Auditor'), persona('Other')], [[]], [['Kitchen Planner', true, ''], ['Auditor', true, ''], ['Other', false, 'persona role is not associated to the app module, so the app may not appear for users with this role']]],
    ['no personas', [], [], []],
    ['one persona without app access', [persona('Kitchen Planner', { appAccess: false })], [], []],
    ['one persona with no role', [persona('Missing')], [], []],
    ['one persona with no name', [persona('  ')], [], []],
  ];
  for (const [name, personas, lists, findings] of cases) {
    const { now, before } = await differential(name, { pages, roles }, specOf(personas));
    assert.deepEqual(before.lists, lists, `${name}: the whole-list calls`);
    assert.deepEqual(appRoleFindings(now.report).sort(), findings.slice().sort(), name);
  }
});

test('one persona whose role is managed, someone else\'s, or in a business unit that cannot be found reads no list, as before', async () => {
  const pages = [[{ roleid: ROLE }]];
  for (const [name, options] of [
    ['managed', { roles: { 'Kitchen Planner': [{ roleid: ROLE, description: SDK_ROLE_MARKER, ismanaged: true }] } }],
    ['not the plugin\'s', { roles: { 'Kitchen Planner': [{ roleid: ROLE, description: 'made by hand', ismanaged: false }] } }],
    ['no root business unit', { bu: [] }],
    ['a business unit id that is no id', { bu: [{ businessunitid: 'root' }] }],
  ]) {
    const { now, before } = await differential(name, { pages, ...options });
    assert.deepEqual(before.lists, [], name);
    assert.deepEqual(appRoleFindings(now.report), [], name);
    assert.deepEqual(methods(now.tape), [], `${name}: the list is never read`);
  }
});

test('one persona whose role row names its id as anything but text reads the whole list, as before', async () => {
  for (const roleid of [12345, [ROLE], { toString: () => ROLE }]) {
    const pages = [[{ roleid: String(roleid) }]];
    const { now, before } = await differential(JSON.stringify(roleid), { pages, roles: { 'Kitchen Planner': [{ roleid, description: SDK_ROLE_MARKER, ismanaged: false }] } });
    assert.deepEqual(before.lists, [[]], `${JSON.stringify(roleid)}: the whole list, asked for with no role`);
    assert.deepEqual(appRoleFindings(now.report).map((f) => f[1]), [true], JSON.stringify(roleid));
  }
});

test('only the reader the standalone verify made and admitted reads one role: a copy, an heir, a proxy or any other reader reads the whole list', async () => {
  const pages = [[{ roleid: ROLE }]];
  for (const [name, copy] of [
    ['a copy', spread],
    ['an object made from it', (reader) => Object.create(reader)],
    ['a proxy of it', (reader) => new Proxy(reader, {})],
    ['a copy carrying its read', (reader) => ({ ...reader, membership: roleMembership.of(reader), [Symbol.for('roleMembership')]: roleMembership.of(reader) })],
  ]) {
    const got = await standalone(scripted({ pages }), specOf([persona('Kitchen Planner')]), { copy });
    assert.equal(got.member, 'object', `${name}: not admitted`);
    assert.deepEqual(got.lists, [[]], `${name}: the whole list`);
    assert.deepEqual(appRoleFindings(got.report), [['Kitchen Planner', true, '']], name);
  }
  // A reader made by createVerifyReader but never admitted - the one verify-model-app.js readerFor hands out, which the build's inline
  // verify reads through (build-model-app.js inlineVerifyReader) - and a reader of the caller's own make read the whole list.
  const { readerFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
  const sdk = scripted({ pages });
  const handed = readerFor(sdk, APP, { isolatedReader: async () => { throw new Error('no isolated reader here'); } });
  assert.equal(roleMembership.of(handed), null, 'readerFor\'s reader');
  assert.equal(roleMembership.of(readerOver(sdk)), null, 'a reader never admitted');
  assert.equal(roleMembership.of(roleMembership.admit({ appRoleIds: async () => ({ ok: true, roleIds: [] }) })), null, 'a reader of the caller\'s own make');
  for (const value of [null, undefined, 0, 'reader', () => {}]) assert.equal(roleMembership.of(roleMembership.admit(value)), null, String(value));
  // The public reader is what it was: no member names the read of one role, and its whole-list read takes no role.
  assert.deepEqual(Object.keys(handed).filter((k) => /membership|target/i.test(k)), []);
  assert.equal(handed.appRoleIds.length, 0);
  const lists = [];
  const whole = handed.appRoleIds;
  handed.appRoleIds = (...args) => { lists.push(args); return whole(...args); };
  const report = await verifySpec(specOf([persona('Kitchen Planner')]), handed, {});
  assert.deepEqual(lists, [[]], 'readerFor\'s reader reads the whole list');
  assert.deepEqual(appRoleFindings(report), [['Kitchen Planner', true, '']]);
});

// --- the moved work ------------------------------------------------------------------------------------------------------------------

test('the read of one role starts and settles in the turns the whole list did, its app lookup through the same scheduled query', async () => {
  // How many microtask turns a read takes to settle over an SDK that answers at once, and what it sent before the first turn.
  const turnsOf = async (start) => {
    let settled = false;
    const tape = start().tape;
    const sentAtOnce = tape.length;
    start.promise.then(() => { settled = true; });
    let turns = 0;
    while (!settled && turns < 10000) { turns += 1; await null; } // eslint-disable-line no-await-in-loop
    return { turns, sentAtOnce, tape };
  };
  const run = (read) => {
    const sdk = scripted({ pages: [[{ roleid: ROLE }], [{ roleid: other(2) }]] });
    const go = () => { go.promise = read(sdk); return sdk; };
    return go;
  };
  const member = await turnsOf(run((sdk) => memberOver(sdk)(ROLE)));
  const whole = await turnsOf(run((sdk) => readerOver(sdk).appRoleIds()));
  assert.ok(member.turns < 10000, 'the read settles in microtask turns');
  assert.deepEqual(member, whole);

  // The single-flight scheduler: while the reader's first query of `appmodule` is held, the read of one role's app lookup waits for it.
  const held = [];
  let holding = true;
  const sdk = scripted({ pages: [[{ roleid: ROLE }]] });
  const own = sdk.queryRecords;
  sdk.queryRecords = (set, options) => {
    if (set !== 'appmodule' || !holding) return own(set, options);
    holding = false;
    return new Promise((resolve) => { sdk.tape.push(['held', set]); held.push(() => resolve(own(set, options))); });
  };
  const reader = roleMembership.admit(readerOver(sdk));
  const first = reader.queryRecords('appmodule', { top: 1 });
  const one = roleMembership.of(reader)(ROLE);
  for (let turn = 0; turn < 50; turn += 1) await new Promise(setImmediate); // eslint-disable-line no-await-in-loop
  assert.deepEqual(sdk.tape.map(([kind, set]) => `${kind} ${set}`), ['held appmodule'], 'the app lookup waits behind the held query');
  held.shift()();
  await first;
  assert.deepEqual(await one, { ok: true, roleIds: [ROLE.toLowerCase()] });
});

test('two standalone verifies at once each read their own role over their own SDK, as each would alone', async () => {
  const a = { pages: [[{ roleid: other(1) }], [{ roleid: ROLE }]] };
  const b = { pages: [[{ roleid: ROLE }], [{ roleid: other(2) }]], roles: { 'Kitchen Planner': owned(ROLE_B) } };
  const spec = specOf([persona('Kitchen Planner')]);
  const [one, two] = await Promise.all([standalone(scripted(a), spec), standalone(scripted(b), spec)]);
  const [aloneOne, aloneTwo] = [await standalone(scripted(a), spec, { copy: spread }), await standalone(scripted(b), spec, { copy: spread })];
  assert.deepEqual(one.report, aloneOne.report);
  assert.deepEqual(two.report, aloneTwo.report);
  assert.deepEqual(one.tape, aloneOne.tape);
  assert.deepEqual(two.tape, aloneTwo.tape);
  assert.deepEqual(appRoleFindings(one.report).map((f) => f[1]), [true]);
  assert.deepEqual(appRoleFindings(two.report).map((f) => f[1]), [false]);
  assert.deepEqual([one.member, two.member], ['function', 'function']);
});

test('the role row is read as before: nothing of it before the whole list is asked for, and a getter on it never early', async () => {
  // The row comes from the SDK, so the verify's own reader and a copy of it both meet it; the list is asked for when its GET is sent.
  for (const reader of ['its own', 'a copy']) {
    for (const mode of ['count', 'throw']) {
      const row = { description: SDK_ROLE_MARKER, ismanaged: false, get roleid() { sdk.tape.push(['roleid']); if (mode === 'throw') throw new Error('no id here'); return ROLE; } };
      const sdk = scripted({ pages: [[{ roleid: ROLE }]], roles: { 'Kitchen Planner': [row] } });
      await standalone(sdk, specOf([persona('Kitchen Planner')]), reader === 'a copy' ? { copy: spread } : {}).catch(() => {}); // eslint-disable-line no-await-in-loop
      const seen = sdk.tape.filter(([kind, url]) => kind === 'roleid' || url === ASSOCIATION).map(([kind]) => (kind === 'roleid' ? kind : 'list'));
      assert.deepEqual(seen, mode === 'count' ? ['list', 'roleid', 'roleid', 'roleid'] : ['list', 'roleid'], `${reader}, ${mode}`);
    }
  }
});
// --- the public engine ---------------------------------------------------------------------------------------------------------------

// The local app.verify of the public engine (engine/index.js createEngine), over the shipped SDK and its HTTP client answering recorded
// replies. Its environment's verifySpec may do anything to the reader it is handed before it verifies through it: replace its whole-list
// read in place, wrap it, make it a getter, or verify through a copy. Whatever reads the list then is what is asked, as it always was:
// the reader reads one role only while its appRoleIds is still the read it was made with.
test('the public local app.verify asks for the role list through whatever the environment left on the reader, as before', async () => {
  const { createEngine, createEngineUrl } = require('../../../../../../plugins/model-apps/engine/index.js');
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const { createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const reply = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const SET = { businessunit: 'businessunits' };
  const memory = () => {
    const files = new Map();
    const key = (parts) => [...parts].join('/');
    return {
      readText: async (k) => (files.has(key(k)) ? files.get(key(k)) : null), writeTextAtomic: async (k, text) => { files.set(key(k), String(text)); },
      deleteFile: async (k) => { files.delete(key(k)); }, deleteByPrefix: async (k) => { for (const name of [...files.keys()]) if (name.startsWith(key(k))) files.delete(name); },
    };
  };
  const spec = {
    schemaVersion: 2, solution: { uniqueName: 'ContosoKitchen', publisherPrefix: 'contoso' }, app: { name: 'Kitchen' },
    entities: [{ schemaName: 'contoso_order', displayName: 'Order', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    views: [], charts: [], forms: [], appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_order', title: 'Orders' }] }] }] },
    personas: [persona('Kitchen Planner', { jobs: [{ name: 'Read orders', privileges: [{ entity: 'contoso_order', access: ['read'], scope: 'organization' }] }] })],
  };
  const run = async (scenario) => {
    const tape = [];
    const request = async ({ url, method }) => {
      const where = decodeURIComponent(url.replace(API, ''));
      tape.push(`${method} ${where}`);
      const set = /^\/EntityDefinitions\(LogicalName='(\w+)'\)\?\$select=EntitySetName$/.exec(where);
      if (set) return reply(200, { LogicalName: set[1], EntitySetName: SET[set[1]] || `${set[1]}s` });
      if (/^\/EntityDefinitions\(/.test(where)) return reply(404, { error: { code: '0x80060888', message: 'not found' } });
      if (/^\/appmodules\?/.test(where)) return reply(200, { value: [{ appmoduleid: APP_ID }] });
      if (/^\/businessunits\?/.test(where)) return reply(200, { value: [{ businessunitid: BU }] });
      if (/^\/roles\?/.test(where)) return reply(200, { value: owned(ROLE.toLowerCase()) });
      if (/appmoduleroles_association/.test(where)) return reply(200, { value: [{ roleid: ROLE.toLowerCase() }] });
      return reply(200, { value: [] });
    };
    const httpClient = createAzHttpClient(ORIGIN, { getToken: () => 'test-token', request, sleep: async () => {} });
    const sdk = createMakerSdk({ workspaceStorage: memory(), instanceUrl: ORIGIN, httpClient });
    const environment = {
      checkWorkspace() {}, workspaceRefusal: (e) => e, clientAuth: () => ({}), openClient: () => httpClient,
      openSession: async () => ({ sdk, dispose() {} }), openPageBackend: () => ({ dispose: async () => ({}) }),
      environmentOrigin: (env) => env, readBaseline: () => null, readVerifyManifest: () => undefined, specFolder: () => SORTED_TESTS_DIR,
      isolatedReader: () => async () => { throw new Error('no isolated reader here'); }, readerHost: () => hostFor([]),
      verifySpec: (s, reader, options) => {
        const read = scenario === 'spread' ? { ...reader } : reader;
        const own = reader.appRoleIds;
        if (scenario === 'in place' || scenario === 'spread') read.appRoleIds = async (...args) => { tape.push(`replay(${args.length})`); return { ok: true, roleIds: [] }; };
        if (scenario === 'wrapped') read.appRoleIds = (...args) => { tape.push(`wrap(${args.length})`); return own(...args); };
        if (scenario === 'a getter') Object.defineProperty(read, 'appRoleIds', { get() { tape.push('get'); return own; } });
        return verifySpec(s, read, options);
      },
    };
    const engine = createEngine({ profile: 'local', environment, files: {}, pluginVersion: '2.28.0', url: createEngineUrl() });
    const answer = await engine.run({ op: 'app.verify', input: { spec, env: ORIGIN, specPath: __filename, workspaceDir: SORTED_TESTS_DIR } });
    assert.equal(answer.ok, true, `${scenario}: ${JSON.stringify(answer.error)}`);
    return { tape, report: answer.result.report };
  };
  const seen = {};
  for (const scenario of ['in place', 'spread', 'wrapped', 'a getter', 'original']) seen[scenario] = await run(scenario); // eslint-disable-line no-await-in-loop
  const GET = `GET /appmodules(${APP_ID})/appmoduleroles_association?$select=roleid`;
  const read = (tape) => tape.filter((t) => /association|^replay|^wrap|^get$/.test(t));
  assert.deepEqual(read(seen['in place'].tape), ['replay(0)'], 'replaced in place: the replacement is asked, once, for the whole list, and nothing is sent');
  assert.deepEqual(read(seen.spread.tape), ['replay(0)'], 'a copy: the same');
  assert.deepEqual(read(seen.wrapped.tape), ['wrap(0)', GET], 'wrapped: the wrapper is asked, and it reads the list');
  assert.deepEqual(read(seen['a getter'].tape), ['get', 'get', GET], 'a getter: read when it is looked for and when it is called');
  assert.deepEqual(read(seen.original.tape), [GET], 'the reader as it was made');
  assert.deepEqual(seen['in place'], seen.spread);
  for (const scenario of ['wrapped', 'a getter']) assert.deepEqual(seen[scenario].tape.filter((t) => !/^wrap|^get$/.test(t)), seen.original.tape, scenario);
  const found = (report) => appRoleFindings(report).map(([name, present]) => [name, present]);
  assert.deepEqual(found(seen['in place'].report), [['Kitchen Planner', false]]);
  for (const scenario of ['wrapped', 'a getter', 'original']) assert.deepEqual(seen[scenario].report, seen.original.report, scenario);
  assert.deepEqual(found(seen.original.report), [['Kitchen Planner', true]]);
  const failed = (report) => report.checks.filter((c) => c.present === false).length;
  assert.equal(failed(seen['in place'].report), failed(seen.original.report) + 1);
});
