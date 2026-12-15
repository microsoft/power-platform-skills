'use strict'; // @test area=hosts layer=unit kind=behaviour
// engine/transport/continuation-chain.js, through the checked transport a read-only session sends by: a continuation link is
// followed only as the next page of the chain whose page issued it, once, in the LOGICAL CALL that read it. A request's logical call
// is its scope's `readCall` token (here `callScope()`, a frozen token of its own, as the session root's calls stamp it). Each case
// runs over a scripted client that records what it is given, so "refused before it was sent" is a URL that never reached it. The
// composed cases (the real session root, gate views, checked transport and sending client) are in session-root-continuations.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCheckedTransport } = require('../../../../../plugins/model-apps/engine/transport/read-only-session.js');
const { createReadPolicy } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { CONTINUATION_UNISSUED, CONTINUATION_UNFINISHED, createContinuationChains } = require('../../../../../plugins/model-apps/engine/transport/continuation-chain.js');
const { withRequestScope } = require('../../../../../plugins/model-apps/engine/context/request-scope.js');
const { collectionRows } = require('../../../../../plugins/model-apps/engine/managed/app-components.js');
const { pageAfter, apiParts, formParam } = require('../../../../../plugins/model-apps/engine/gates/theme-read.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.2`;
const makeError = (code, message) => Object.assign(new Error(message), { code });
const policy = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError });
const FIRST = `${API}/appmodules?$select=appmoduleid`;
const page = (n) => `${FIRST}&$skiptoken=${n}`;
const callScope = () => ({ readCall: Object.freeze({}) });
const inCall = (scope) => withRequestScope({}, scope);

// `answer(url, sent)` is the client's answer to each GET; every URL it is given is recorded, in order. `as(scope)` is the checked
// client's get in that logical call.
function scripted(answer) {
  const sent = [];
  const client = { get: async (url) => { sent.push(url); return answer(url, sent); } };
  for (const name of ['post', 'patch', 'delete']) client[name] = async () => assert.fail(`${name} reached the client`);
  const checked = createCheckedTransport(client, { makeError, policy });
  return { checked, sent, as: (scope) => (url) => checked.client.get(url, inCall(scope)) };
}
const rows = (value, link) => ({ status: 200, headers: {}, body: { value, ...(link === undefined ? {} : { '@odata.nextLink': link }) } });
const refusedUnissued = (error) => error.code === CONTINUATION_UNISSUED && /refused before it was sent/.test(error.message);

test('the next link of a complete page is followed once, as the next page of its chain; the same link again is refused unsent', async () => {
  const { checked, sent, as } = scripted((url) => (url === FIRST ? rows([1], page(2)) : url === page(2) ? rows([2], page(3)) : rows([3])));
  const get = as(callScope());
  assert.deepEqual((await get(FIRST)).body.value, [1]);
  assert.deepEqual((await get(page(2))).body.value, [2]);
  await assert.rejects(get(page(2)), refusedUnissued, 'a link followed already is stale');
  assert.deepEqual((await get(page(3))).body.value, [3]);
  assert.deepEqual(sent, [FIRST, page(2), page(3)]);
  assert.equal(checked.fault().code, CONTINUATION_UNISSUED, 'the refusal is kept as the session\'s fault, whatever its caller does with it');
});

test('a $skiptoken no page issued is refused, and so is a link a page gave to another collection, with or without a token', async () => {
  const other = `${API}/appmodules(00000000-0000-0000-0000-0000000000a1)`;
  for (const link of [other, `${other}?$skiptoken=2`]) {
    const { checked, sent, as } = scripted((url) => (url === FIRST ? rows([], link) : rows([])));
    const get = as(callScope());
    await assert.rejects(get(page(9)), refusedUnissued, 'a forged continuation');
    await get(FIRST);
    await assert.rejects(get(link), refusedUnissued, `a cross-collection link given by a page: ${link}`);
    assert.deepEqual(sent, [FIRST], 'neither forged nor cross-collection link was sent');
    assert.equal(checked.refusals().length, 2);
  }
});

test('a cycle back to a page of the chain, and a link from a page that is no complete page, are given but never issued', async () => {
  for (const [name, second] of [
    // The first URL carries no token, but once a page gives it as a link it is a given link this chain was never issued.
    ['a cycle to the first page', rows([2], FIRST)],
    ['a page with no rows', { status: 200, headers: {}, body: { '@odata.nextLink': page(3) } }],
    ['a failed page', { status: 503, headers: {}, body: { '@odata.nextLink': page(3) } }],
  ]) {
    const { sent, as } = scripted((url) => (url === FIRST ? rows([1], page(2)) : second));
    const get = as(callScope());
    await get(FIRST);
    await get(page(2));
    await assert.rejects(get(second.body['@odata.nextLink']), refusedUnissued, name);
    assert.deepEqual(sent, [FIRST, page(2)], name);
  }
});

test('two logical calls issued the same link each follow it once, and neither can take the other\'s follow', async () => {
  let held;
  const gate = new Promise((resolve) => { held = resolve; });
  const { sent, as } = scripted(async (url) => { if (url === FIRST) { await gate; return rows([1], page(2)); } return rows([2]); });
  const a = as(callScope());
  const b = as(callScope());
  const firsts = [a(FIRST), b(FIRST)];
  held();
  await Promise.all(firsts);
  await a(page(2));
  // A's second follow would be B's if issues were shared by URL: it is refused, and B's follow is still B's.
  await assert.rejects(a(page(2)), refusedUnissued, 'a call cannot take another call\'s issue of the same link');
  await b(page(2));
  await assert.rejects(b(page(2)), refusedUnissued);
  assert.deepEqual(sent, [FIRST, FIRST, page(2), page(2)]);
});

test('one call that reads one collection twice holds an issue per chain: each follow once, in the order issued', async () => {
  const { sent, as } = scripted((url) => (url === FIRST ? rows([1], page(2)) : rows([2])));
  const get = as(callScope());
  await Promise.all([get(FIRST), get(FIRST)]);
  await Promise.all([get(page(2)), get(page(2))]);
  await assert.rejects(get(page(2)), refusedUnissued);
  assert.deepEqual(sent, [FIRST, FIRST, page(2), page(2)]);
});

test('an issue belongs to the call that read the page: another call, or a request in no call, cannot follow it', async () => {
  const { checked, sent, as } = scripted((url) => (url === FIRST ? rows([1], page(2)) : rows([2])));
  const mine = callScope();
  await as(mine)(FIRST);
  await assert.rejects(as(callScope())(page(2)), refusedUnissued, 'another call');
  await assert.rejects(checked.client.get(page(2)), refusedUnissued, 'a request in no call');
  // Not a frozen token: no call at all.
  await assert.rejects(as({ readCall: {} })(page(2)), refusedUnissued, 'a scope whose token is not frozen');
  await as(mine)(page(2));
  assert.deepEqual(sent, [FIRST, page(2)]);
});

test('a later independent first read of a URL another call was given is a first read, not a follow; a request in no call issues nothing', async () => {
  const OTHER = `${API}/appmodules?$select=name`;
  const { checked, sent, as } = scripted((url) => (url === FIRST ? rows([1], OTHER) : rows([2], page(3))));
  const a = as(callScope());
  await a(FIRST);
  // The same URL in another call is that call's own first read, and takes nothing of A's: A still follows the link it was issued,
  // once.
  await as(callScope())(OTHER);
  await a(OTHER);
  await assert.rejects(a(OTHER), refusedUnissued);
  // No call: read, but its answer issues nothing, so its link is never followed in no call.
  await checked.client.get(OTHER);
  await assert.rejects(checked.client.get(page(3)), refusedUnissued);
  assert.deepEqual(sent, [FIRST, OTHER, OTHER, OTHER]);
  assert.equal(checked.outstanding(), 2, 'each call holds the issue of its own last page until it ends');
});

test('a call ends as its caller says: complete with a page unread is the session\'s fault, release drops it, open goes on', () => {
  const ended = (verdict) => {
    const chains = createContinuationChains({ origin: ORIGIN, entitySets: policy.entitySets, makeError });
    const scope = callScope();
    chains.settle(chains.claim(scope, FIRST), FIRST, rows([1], page(2)));
    assert.equal(chains.outstanding(scope.readCall), 1);
    chains.end(scope.readCall, verdict);
    return { chains, scope };
  };
  const complete = ended('complete');
  assert.equal(complete.chains.fault().code, CONTINUATION_UNFINISHED);
  assert.equal(complete.chains.outstanding(), 0);
  // An ended call is forgotten: a follow in it now is no follow of anything this session issued.
  assert.ok(complete.chains.claim(complete.scope, page(2)).error);
  const released = ended('release');
  assert.equal(released.chains.fault(), null);
  assert.equal(released.chains.outstanding(), 0);
  const open = ended('open');
  assert.equal(open.chains.fault(), null);
  assert.ok(open.chains.claim(open.scope, page(2)).chain, 'an open call still follows its link');
  assert.throws(() => open.chains.end(open.scope.readCall, 'later'), /not how a call ends/);
  // A page answered after its call ended issues nothing.
  const late = createContinuationChains({ origin: ORIGIN, entitySets: policy.entitySets, makeError });
  const scope = callScope();
  const claimed = late.claim(scope, FIRST);
  late.end(scope.readCall, 'release');
  late.settle(claimed, FIRST, rows([1], page(2)));
  assert.equal(late.outstanding(), 0);
});

test('an encoded or dot-segment alias of the collection is never its continuation; an entity set\'s name in another case is', async () => {
  const mixed = `${API}/AppModules?$select=appmoduleid&$skiptoken=2`;
  const encoded = `${API}/app%6Dodules?$select=appmoduleid&$skiptoken=2`;
  const dotted = `${API}/solutions/../appmodules?$select=appmoduleid&$skiptoken=2`;
  for (const [link, followed] of [[mixed, true], [encoded, false], [dotted, false]]) {
    const { sent, as } = scripted((url) => (url === FIRST ? rows([], link) : rows([])));
    const get = as(callScope());
    await get(FIRST);
    if (followed) await get(link);
    else await assert.rejects(get(link), (error) => error.code !== undefined, link);
    assert.equal(sent.length, followed ? 2 : 1, link);
  }
});

// The field-security report's reads (read-policy.js PINNED_QUERIES) at both checks: the policy admits the continuation of a
// permission read framed in another case, and the chain follows it as the same collection; a page of permissions that links to the
// profiles collection — the other set the report reads, in its own admitted form — is another collection, and refused unsent.
test('a field-permission read is continued in another case, never into the profiles it names', async () => {
  const first = `${API}/fieldpermissions?$select=_fieldsecurityprofileid_value&$filter=entityname%20eq%20'contoso_item'%20and%20(attributelogicalname%20eq%20'contoso_salary')`;
  const mixed = `${API}/FieldPermissions?$select=_fieldsecurityprofileid_value&$filter=entityname%20eq%20'contoso_item'%20and%20(attributelogicalname%20eq%20'contoso_salary')&$skiptoken=2`;
  const other = `${API}/fieldsecurityprofiles?$select=fieldsecurityprofileid%2Cname&$filter=fieldsecurityprofileid%20eq%207a1c0e55-0000-4000-8000-00000000c0a5&$skiptoken=2`;
  for (const [link, followed] of [[mixed, true], [other, false]]) {
    const { sent, as } = scripted((url) => (url === first ? rows([], link) : rows([])));
    const get = as(callScope());
    await get(first);
    if (followed) await get(link);
    else await assert.rejects(get(link), refusedUnissued, link);
    assert.deepEqual(sent, followed ? [first, link] : [first], link);
  }
});

test('a follow is one logical send: the client\'s retries beneath it claim nothing more, and a failed follow has claimed its issue', async () => {
  let attempts = 0;
  const { sent, as } = scripted((url) => {
    if (url === FIRST) return rows([1], page(2));
    attempts += 1;
    return rows([2]);
  });
  const get = as(callScope());
  await get(FIRST);
  await get(page(2));
  assert.equal(attempts, 1);
  // A follow whose request rejects (the refresh failed) has still claimed its issue: the pager reports the failure, and a second
  // follow of the same link is not a retry but a repeat.
  const failing = scripted((url) => { if (url === FIRST) return rows([1], page(2)); throw makeError('HTTP_401', 'unauthorized'); });
  const again = failing.as(callScope());
  await again(FIRST);
  await assert.rejects(again(page(2)), { code: 'HTTP_401' });
  await assert.rejects(again(page(2)), refusedUnissued);
  assert.deepEqual(failing.sent, [FIRST, page(2)]);
  assert.deepEqual(sent, [FIRST, page(2)]);
});

test('a relative link is issued as the URL the API-relative get sends it as, on the root of the page that gave it', () => {
  const chains = createContinuationChains({ origin: ORIGIN, entitySets: policy.entitySets, makeError });
  const scope = callScope();
  const claimed = chains.claim(scope, FIRST);
  chains.settle(claimed, FIRST, rows([], '/appmodules?$select=appmoduleid&$skiptoken=2'));
  assert.equal(chains.outstanding(), 1);
  assert.ok(chains.claim(scope, page(2)).chain);
  assert.ok(chains.claim(scope, page(2)).error);
  const getter = createContinuationChains({ origin: ORIGIN, entitySets: policy.entitySets, makeError });
  let ran = false;
  const body = { value: [] };
  Object.defineProperty(body, '@odata.nextLink', { get() { ran = true; return page(2); }, enumerable: true });
  getter.settle(getter.claim(scope, FIRST), FIRST, { status: 200, body });
  assert.equal(ran, false, 'a getter on the answer is never run');
  assert.equal(getter.outstanding(), 0);
});

test('a pager over the checked client keeps its own stop and errors: collectionRows reads every page, and its repeated-link error speaks first', async () => {
  const done = scripted((url) => (url === FIRST ? rows([1], page(2)) : url === page(2) ? rows([2], page(3)) : rows([3])));
  assert.deepEqual(await collectionRows({ get: done.as(callScope()) }, FIRST, 'apps'), [1, 2, 3]);
  const looping = scripted((url) => (url === FIRST ? rows([1], page(2)) : rows([2], page(2))));
  await assert.rejects(collectionRows({ get: looping.as(callScope()) }, FIRST, 'apps'), /apps: repeated @odata\.nextLink/);
  assert.deepEqual(looping.sent, [FIRST, page(2)]);
  // A client that declares chains is read through one: each collection's pages in a chain of their own.
  const declared = scripted((url) => (url === FIRST ? rows([1], page(2)) : rows([2])));
  let chains = 0;
  const reader = { get: () => assert.fail('the pager reads through its chain'), chain: () => { chains += 1; return { get: declared.as(callScope()) }; } };
  assert.deepEqual(await collectionRows(reader, FIRST, 'apps'), [1, 2]);
  assert.equal(chains, 1);
});

test('the theme gate compares a continuation lexically too: an encoded alias is another collection', () => {
  const partsOf = (link) => {
    const u = new URL(link);
    return apiParts(u.origin, u.pathname, formParam(u.search, '$select'), formParam(u.search, '$filter'));
  };
  const first = `${API}/publishers?$select=publisherid`;
  const start = { ...partsOf(first), url: first };
  assert.deepEqual(pageAfter({ value: [], '@odata.nextLink': `${API}/Publishers?$select=publisherid&$skiptoken=2` }, 1, new Set([first]), start, partsOf, { samePath: true }).reason, undefined);
  for (const link of [`${API}/publi%73hers?$skiptoken=2`, `${API}/appmodules/../publishers?$skiptoken=2`]) {
    assert.match(pageAfter({ value: [], '@odata.nextLink': link }, 1, new Set([first]), start, partsOf, { samePath: true }).reason || '', /another collection|off this environment/, link);
  }
});
