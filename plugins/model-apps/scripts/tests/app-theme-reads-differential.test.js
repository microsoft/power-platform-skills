'use strict'; // @test area=engine-core layer=unit kind=transition
// The ambient theme read guard after its rules moved to engine/gates/theme-read.js, against the guard as it was before
// (fixtures/app-theme-reads.base.js, a frozen copy): each case runs both over the same fake client and requires the same
// ordered sends (URL, options, body), the same answers, the same failures (name, code, message, marker, own fields, the
// receiver the error factory was called with) and the same scope counters. The move must change nothing a caller of the
// ambient route can observe.

const test = require('node:test');
const assert = require('node:assert/strict');
const BASE = require('./fixtures/app-theme-reads.base.js');
const LIVE = require('../lib/app-theme-reads.js');

const ROOT = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const APP = '11111111-1111-4111-8111-111111111111';
const THEME_DEF = '22222222-2222-4222-8222-222222222222';
const ROW = '44444444-4444-4444-8444-444444444444';
const SOLUTION = '66666666-6666-4666-8666-666666666666';
const INCOMPLETE = Symbol.for('model-apps.app-theme-read-incomplete');

const url = (path, params) => `${ROOT}${path}?${params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}`;
const ROWS_FILTER = `_parentappmoduleid_value eq ${APP} and (_settingdefinitionid_value eq ${THEME_DEF})`;
const PLAIN = url('/appsettings', [['$select', 'appsettingid,value,_settingdefinitionid_value'], ['$filter', ROWS_FILTER]]);
const MEMBERS = url('/solutioncomponents', [['$select', 'objectid,componenttype'], ['$filter', `_solutionid_value eq ${SOLUTION} and (objectid eq ${ROW})`]]);
const page = (n) => `${ROOT}/solutioncomponents?$skiptoken=${n}`;
const OPTIONS = Object.freeze({ headers: Object.freeze({ Prefer: 'odata.maxpagesize=1' }) });
const member = { objectid: ROW, componenttype: 80 };
const ok = (value, extra = {}) => ({ status: 200, headers: { 'x-page': 'y' }, body: { value, ...extra } });

// `pages` answers of a members read: page i links to page i+1, the last one ends; `last` replaces the last page's rows.
function paged(pages, { last = [member], at = {} } = {}) {
  return (u) => {
    const i = u === MEMBERS ? 1 : Number(new URL(u).searchParams.get('$skiptoken'));
    if (at[i]) return at[i]();
    return ok(i === pages ? last : [], i < pages ? { '@odata.nextLink': page(i + 1) } : {});
  };
}

// One run of `scenario` over `mod`'s guard; everything it can observe, in order.
async function observe(mod, answers, scenario, makeErrorOf) {
  const sends = [];
  const client = {
    async get(at, options) { sends.push(['GET', at, options]); return answers(at); },
    async post(at, body, options) { sends.push(['POST', at, options, body]); return { status: 204, headers: {}, body: null }; },
  };
  const makeError = makeErrorOf ? makeErrorOf(client) : undefined;
  const guard = makeError ? mod.guardAppThemeReads(client, makeError) : mod.guardAppThemeReads(client);
  const sdk = mod.markThemeReadGuarded({}, guard);
  const scopes = [];
  const inScope = (work) => mod.withThemeReadScope(sdk, { appId: APP }, (scope) => { scopes.push(scope); return work(scope); });
  let outcome;
  try {
    outcome = { value: await scenario({ guard, inScope, mod }) };
  } catch (e) {
    outcome = { error: describe(e) };
  }
  const counters = [...new Set(scopes)].map((s) => ({
    writes: s.writes, reads: s.reads, incomplete: s.incomplete, definitions: [...s.definitions], plain: [...s.plain].map(([k, v]) => [k, [...v]]),
  }));
  return { sends, outcome, counters, sameScopes: scopes.map((s) => scopes.indexOf(s)) };
}

const describe = (e) => (e && typeof e === 'object'
  ? { name: e.name, code: e.code, message: e.message, marker: e[INCOMPLETE] === true, fields: Object.keys(e), details: e.details, mine: e.mine === true }
  : { thrown: e });

async function same(answers, scenario, makeErrorOf) {
  const base = await observe(BASE, answers, scenario, makeErrorOf);
  const live = await observe(LIVE, answers, scenario, makeErrorOf);
  assert.deepEqual(live, base);
  return live;
}

const rowsOf = (r) => r.body.value.length;

test('paging: one page, three, exactly the cap, one past it — the same continuation GETs and conclusions', async () => {
  for (const [pages, sends, error] of [[1, 1, null], [3, 3, null], [40, 40, null], [41, 40, /needed more than 40 pages/]]) {
    const r = await same(paged(pages), ({ guard, inScope }) => inScope(() => guard.get(MEMBERS, OPTIONS)).then(rowsOf));
    assert.equal(r.sends.length, sends, `${pages} pages`);
    assert.ok(r.sends.every(([, , o]) => o === OPTIONS), 'every continuation carries the caller\'s options');
    if (error) assert.match(r.outcome.error.message, error);
    else assert.equal(r.outcome.value, 1);
  }
});

test('a later page that fails, throws, or carries a row that cannot be placed', async () => {
  const boom = new Error('socket closed');
  const cases = [
    [paged(3, { at: { 2: () => ({ status: 404, headers: {}, body: null }) } }), /failed on a later page/],
    [paged(3, { at: { 3: () => { throw boom; } } }), /socket closed/],
    [paged(3, { last: [{ objectid: SOLUTION, componenttype: 80 }] }), /member it did not ask for/],
  ];
  for (const [answers, words] of cases) {
    const r = await same(answers, ({ guard, inScope }) => inScope(() => guard.get(MEMBERS, OPTIONS)));
    assert.match(r.outcome.error.message, words);
  }
});

test('writes, same-guard nesting and interleaved sibling scopes count the same', async () => {
  const r1 = await same(paged(1), ({ guard, inScope }) => inScope(() => guard.post(`${ROOT}/appsettings`, { value: 'v' }, OPTIONS)).then((x) => x.status));
  assert.deepEqual(r1.counters.map((c) => c.writes), [1]);
  const r2 = await same(paged(1), ({ guard, inScope }) => inScope(async () => {
    await guard.post(`${ROOT}/appsettings`, { value: 'v' });
    await inScope(() => guard.post(`${ROOT}/appsettings`, { value: 'w' }));
  }));
  assert.deepEqual(r2.sameScopes, [0, 0], 'the nested step is the outer scope');
  assert.deepEqual(r2.counters.map((c) => c.writes), [2]);
  const r3 = await same(paged(2), ({ guard, inScope }) => Promise.all([
    inScope(async () => { await guard.get(MEMBERS); await guard.post(`${ROOT}/appsettings`, {}); }),
    inScope(async () => { await guard.post(`${ROOT}/appsettings`, {}); await guard.get(MEMBERS); await guard.post(`${ROOT}/appsettings`, {}); }),
  ]));
  assert.deepEqual(r3.counters.map((c) => [c.writes, c.reads]), [[1, 1], [2, 1]]);
});

test('the caller\'s own exception passes through as it is; the first of two failures is the one latched', async () => {
  const mine = Object.assign(new Error('the caller\'s'), { mine: true });
  const r1 = await same(paged(1), ({ inScope }) => inScope(() => { throw mine; }));
  assert.equal(r1.outcome.error.mine, true);
  const badPlain = ok([{ appsettingid: null, value: 'x', _settingdefinitionid_value: THEME_DEF }]);
  const answers = (u) => (u === PLAIN ? badPlain : paged(1, { last: [{ objectid: ROW }] })(u));
  const r2 = await same(answers, ({ guard, inScope }) => inScope(async () => {
    await guard.get(PLAIN).catch(() => null);
    return guard.get(MEMBERS);
  }));
  assert.deepEqual(r2.counters[0].incomplete, { operation: 'published theme setting' });
  assert.match(r2.outcome.error.message, /member with no component type/);
});

test('a custom error factory is called on the guard, as before: its receiver is the guard of the client it was given', async () => {
  const factoryOf = (client) => function makeError(code, message) {
    const bound = this && this.client === client && this.makeError === makeError;
    return Object.assign(new Error(message), { code, details: bound ? 'bound to guard' : 'missing original receiver' });
  };
  const r = await same(paged(41), ({ guard, inScope }) => inScope(() => guard.get(MEMBERS, OPTIONS)), factoryOf);
  assert.equal(r.outcome.error.details, 'bound to guard');
});
