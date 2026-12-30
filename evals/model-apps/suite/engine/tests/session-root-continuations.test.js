'use strict'; // @test area=hosts layer=root kind=behaviour
// Page chains through the COMPOSED read-only session: the real session root and its gate run, the run transport, the checked
// transport and the sending HTTP client over a strict in-memory host. Who may follow a link is the logical call that read the page
// (transport/continuation-chain.js); here each call is a scope the root opened beneath the gate run, so a follow carries the call's
// own identity through every layer a real read goes through — and a chain that was refused or left unread fails the run, whatever
// the operation did with the rejection.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createSessionRoot } = require('../../../../../plugins/model-apps/engine/gates/session-root.js');
const { createRunTransport } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { CONTINUATION_UNISSUED, CONTINUATION_UNFINISHED } = require('../../../../../plugins/model-apps/engine/transport/continuation-chain.js');
const { collectionRows } = require('../../../../../plugins/model-apps/engine/managed/app-components.js');
const { readSystemFormLayer } = require('../../../../../plugins/model-apps/engine/managed/systemform-inventory.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = '/api/data/v9.2';
const SET = 'appmodules?$select=appmoduleid';
const TOKEN = 'continuation-token-0123456789';
const FRESH = 'continuation-token-refreshed-0123';
const refusal = (code, message) => Object.assign(new Error(message), { code });
const APP = Object.freeze({ name: 'app', role: 'scratch', purpose: 'scratch' });
const declare = () => ({ operation: 'app.read', facts: { input: 'none', profile: 'hosting', localRecordFeatures: false }, families: [APP] });
const sent = (host) => host.events.filter((e) => e.port === 'http' && e.op === 'send').map((e) => e.url);
const pagePath = (n) => (n === 1 ? `${API}/${SET}` : `${API}/${SET}&$skiptoken=${n}`);
const pageUrl = (n) => `${ORIGIN}${pagePath(n)}`;
// One page of the collection: its rows, and the link to the next (absolute, as the service answers, unless `relative`).
const page = (n, last, { relative = false, link } = {}) => ({
  value: [{ appmoduleid: `row-${n}` }],
  ...(n === last ? {} : { '@odata.nextLink': link || (relative ? `${SET}&$skiptoken=${n + 1}` : pageUrl(n + 1)) }),
});
const expectPage = (host, n, last, extra = {}) => host.http.expect({ method: 'GET', path: pagePath(n), reply: { status: 200, body: page(n, last, extra) } });

// The stand-in SDK, as the real one reads: `queryRecords` is the SDK's own pager — one member call that follows every
// `@odata.nextLink` with the absolute read (or stops after `maxPages` and says so with `hasMore`) — and the Dataverse client's `get`
// is API-relative, its `getAbsolute` sends the URL as it is.
// With `pagers`, `fetchArtifactList` runs it over the Dataverse client: an SDK member that runs pagers of its own in ONE logical call.
function sdkFactory({ swallowed = null, pagers = null, api = API } = {}) {
  const create = async ({ httpClient, instanceUrl }) => {
    const build = (client) => {
      // As the SDK's Dataverse client: a status the service answered that is not a success rejects, with that status.
      const answered = (answer) => {
        if (answer.status < 400) return answer;
        throw Object.assign(new Error(`the service answered ${answer.status}`), { statusCode: answer.status });
      };
      const getAbsolute = (url, options) => client.get(url, options).then(answered);
      const get = (path, options) => client.get(`${instanceUrl}${api}/${String(path).replace(/^\//, '')}`, options).then(answered);
      return {
        async queryRecords(set, { maxPages = Infinity, stopWithoutSaying = false } = {}) {
          const rows = [];
          let more = false;
          let answer = await get(set);
          let pages = 1;
          rows.push(...answer.body.value);
          while (answer.body['@odata.nextLink']) {
            if (pages >= maxPages) {
              more = true;
              break;
            }
            answer = await getAbsolute(answer.body['@odata.nextLink']);
            pages += 1;
            rows.push(...answer.body.value);
          }
          // As the SDK's: a NON-ENUMERABLE hasMore (support/query-completeness.js), unless the case answers without saying.
          if (!stopWithoutSaying) Object.defineProperty(rows, 'hasMore', { value: more });
          return rows;
        },
        // With `swallowed` (a list), the SDK sends one read of its own through the client it was MADE over — the checked client, unbound,
        // so the request carries no ticket — and swallows the refusal, noting its code: an SDK that catches what the engine refused.
        async fetchArtifact() {
          if (swallowed) await httpClient.get(`${instanceUrl}${API}/${SET}`).catch((error) => { swallowed.push(error.code); });
          return {};
        },
        fetchArtifactList: async () => (pagers ? pagers({ get, getAbsolute }) : []),
        fetchEntityMetadata: async () => ({}),
        getSolution: async () => ({}),
        resolveArtifact: async () => [],
        async initWorkspace() {},
        dataverse: { get, getAbsolute, apiUrl: (path) => `${instanceUrl}${api}/${String(path).replace(/^\//, '')}` },
      };
    };
    return { ...build(httpClient), dispose() {}, withTransport(wrap) { return build(wrap(httpClient)); } };
  };
  return { create };
}

// A deadline no clock reaches, as the command line's run has; a hosting run's is a time. Only the first can do without a read.
const NO_DEADLINE = Number.MAX_SAFE_INTEGER;
function rootOver(host, { http = host.ports.http, sdk = sdkFactory(), operation, deadlineMs = host.time.now() + 600_000 } = {}) {
  const tokens = [];
  const transport = createRunTransport({
    http,
    clock: host.ports.clock,
    entropy: host.ports.entropy,
    url: host.ports.url,
    cancel: host.ports.cancel,
    // A refresh (the client's answer to a 401) asks for a fresh token; the case sees each ask.
    getToken: (origin, options) => { tokens.push(Boolean(options && options.fresh)); return options && options.fresh ? FRESH : TOKEN; },
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN,
    makeError: refusal,
    deadlineMs,
    maxResponseBytes: 1024 * 1024,
  });
  const port = host.ports.storage;
  const root = createSessionRoot({
    storage: { purposes: port.purposes, open: (request) => port.open(request) },
    transport,
    createSession: sdk.create,
    cancel: host.ports.cancel,
    clock: host.ports.clock,
    makeError: refusal,
    drainMs: 1000,
    profile: 'hosting',
    offers: [...composeHost(host.ports).offers, { capability: 'sdk' }],
    ...(operation ? { operation } : {}),
  });
  return { root, tokens };
}

const ids = (rows) => rows.map((row) => row.appmoduleid);

test('the SDK\'s own pager follows every link through the gate: two concurrent calls of one collection each follow theirs once', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  for (const n of [1, 1, 2, 2, 3, 3]) expectPage(host, n, 3);
  const { root } = rootOver(host);
  const outcome = await root.run(declare(), async ({ app }) => Promise.all([app.queryRecords(SET), app.queryRecords(SET)]));
  assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
  assert.deepEqual(outcome.value.map(ids), [['row-1', 'row-2', 'row-3'], ['row-1', 'row-2', 'row-3']]);
  assert.deepEqual(sent(host), [1, 1, 2, 2, 3, 3].map(pageUrl), 'the same link, issued to two calls, sent once by each');
  host.assertDone();
});

test('a raw pager declares its chain: collectionRows follows an absolute and a relative link through the gate, in one call', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  expectPage(host, 1, 3);
  expectPage(host, 2, 3, { relative: true });
  expectPage(host, 3, 3);
  const { root } = rootOver(host);
  const outcome = await root.run(declare(), async ({ app }) => collectionRows(app.dataverse, `/${SET}`, 'apps'));
  assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
  assert.deepEqual(ids(outcome.value), ['row-1', 'row-2', 'row-3']);
  assert.deepEqual(sent(host), [1, 2, 3].map(pageUrl));
  host.assertDone();
});

// A form layer as the teardown preview's form scan reads it (features/forms/page-reference-guard.js): pages of 100 asked for on every
// read, each continuation the service answers followed. The budgeted reader is laid over ONE chain of the facade, so the layer's pages
// are one logical call; laid over the facade's own reads, each page is a call of its own and the first follow is refused unsent.
// The preview reads under the API root the command line's teardown reads under (teardown-read-shapes.js TEARDOWN_PLAN_API_ROOT).
const FORMS = 'systemforms?$select=formid,objecttypecode,name,type,formxml';
const FORMS_API = '/api/data/v9.0';
const formPath = (n) => (n === 1 ? `${FORMS_API}/${FORMS}` : `${FORMS_API}/${FORMS}&$skiptoken=${n}`);
const formsSdk = () => sdkFactory({ api: FORMS_API });
const formRow = (n) => ({ formid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, objecttypecode: 'account', name: `F${n}`, type: 2, formxml: '<form/>' });
const expectForms = (host, n, last) => host.http.expect({
  method: 'GET', path: formPath(n), headers: { prefer: 'odata.maxpagesize=100' },
  reply: { status: 200, body: { value: [formRow(n)], ...(n === last ? {} : { '@odata.nextLink': `${ORIGIN}${formPath(n + 1)}` }) } },
});
const layerErrors = { code: 'FORMS_UNREAD', budget: (why) => new Error(`budget ${why}`), incomplete: (why) => new Error(`incomplete ${why}`), short: () => new Error('short'), failed: (e) => Object.assign(new Error(`failed: ${e.message}`), { code: e.code }) };
const readLayer = (client) => readSystemFormLayer(client, { path: `/${FORMS}`, label: 'the forms', maxForms: 1000, maxReads: 10, errors: layerErrors });

test('a form layer is read through one chain of the facade: every continuation is followed in the call that answered it', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  for (const n of [1, 2, 3]) expectForms(host, n, 3);
  const { root } = rootOver(host, { operation: 'app.teardown.plan', sdk: formsSdk() });
  const plan = { ...declare(), operation: 'app.teardown.plan' };
  const outcome = await root.run(plan, async ({ app }) => (await readLayer(app.dataverse)).rows.map((r) => r.name));
  assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
  assert.deepEqual(outcome.value, ['F1', 'F2', 'F3']);
  assert.deepEqual(sent(host), [1, 2, 3].map((n) => `${ORIGIN}${formPath(n)}`));
  host.assertDone();
  // The control: the same layer read over the facade's reads with no chain to lay the budget over. The first page is read; its link
  // was answered to a call that is over, so the follow is refused unsent and the session is faulted.
  const control = createMemoryHost({ credentials: 'engine' });
  expectForms(control, 1, 3);
  const bare = rootOver(control, { operation: 'app.teardown.plan', sdk: formsSdk() });
  const faulted = await bare.root.run(plan, async ({ app }) => readLayer({ get: app.dataverse.get, getAbsolute: app.dataverse.getAbsolute }));
  assert.equal(faulted.status, 'failed');
  assert.equal(faulted.error.code, CONTINUATION_UNISSUED, faulted.error.message);
  assert.deepEqual(sent(control), [`${ORIGIN}${formPath(1)}`]);
  control.assertDone();
});

test('a follow the server answers 401 is refreshed beneath the one claim: re-sent with a fresh token, and the chain goes on', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  expectPage(host, 1, 3);
  host.http.expect({ method: 'GET', path: pagePath(2), reply: { status: 401, body: { error: { code: '0x80072030', message: 'expired' } } } });
  expectPage(host, 2, 3);
  expectPage(host, 3, 3);
  const { root, tokens } = rootOver(host);
  const outcome = await root.run(declare(), async ({ app }) => app.queryRecords(SET));
  assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
  assert.deepEqual(ids(outcome.value), ['row-1', 'row-2', 'row-3']);
  assert.deepEqual(sent(host), [1, 2, 2, 3].map(pageUrl));
  assert.ok(tokens.includes(true), 'the 401 asked for a fresh token');
  host.assertDone();
});

test('a call that answers as complete while a page it was handed is unread fails the run; one that says it stopped early does not', async () => {
  for (const [options, status, code] of [[{ maxPages: 1 }, 'ok', null], [{ maxPages: 1, stopWithoutSaying: true }, 'failed', CONTINUATION_UNFINISHED]]) {
    const host = createMemoryHost({ credentials: 'engine' });
    expectPage(host, 1, 3);
    const { root } = rootOver(host);
    const outcome = await root.run(declare(), async ({ app }) => app.queryRecords(SET, options));
    assert.equal(outcome.status, status, JSON.stringify(options) + (outcome.error ? outcome.error.code + outcome.error.message : ''));
    if (code) assert.equal(outcome.error.code, code);
    else assert.equal(outcome.value.hasMore, true);
    assert.deepEqual(sent(host), [pageUrl(1)]);
    host.assertDone();
  }
});

test('a declared chain the operation leaves holding a page fails the run, even when the operation answered', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  expectPage(host, 1, 3);
  const { root } = rootOver(host);
  const outcome = await root.run(declare(), async ({ app }) => (await app.dataverse.chain().get(`/${SET}`)).body.value.length);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.error.code, CONTINUATION_UNFINISHED);
  host.assertDone();
});

// A whole list read as its callers read one (managed/later-pages.js): the first page read and folded here, the rest by foldPages.
async function readAll(reader, path, label, fold, shorter) {
  const { foldPages, foldPage } = require('../../../../../plugins/model-apps/engine/managed/later-pages.js');
  let res = await reader.get(path);
  const link = foldPage(res.body, fold);
  res = undefined;
  return foldPages(reader, path, link, label, fold, shorter);
}

// foldPages (managed/later-pages.js) stops at its page limit with a link it was handed unread, and says so: through a chain it calls
// `release()`, so the run keeps the rows it read. The same stop without the release is the unfinished chain above.
test('a pager that stops at its page limit and releases its chain keeps its rows; the same stop unreleased fails the run', async () => {
  const { MAX_PAGES } = require('../../../../../plugins/model-apps/engine/managed/later-pages.js');
  for (const released of [true, false]) {
    const host = createMemoryHost({ credentials: 'engine' });
    for (let n = 1; n <= MAX_PAGES; n += 1) expectPage(host, n, MAX_PAGES + 5);
    const { root } = rootOver(host);
    const outcome = await root.run(declare(), async ({ app }) => {
      const chain = app.dataverse.chain();
      const reader = released ? chain : { apiUrl: chain.apiUrl, get: chain.get, getAbsolute: chain.getAbsolute };
      let count = 0;
      const incomplete = await readAll(reader, `/${SET}`, 'apps', () => { count += 1; });
      return { count, incomplete };
    });
    assert.deepEqual(sent(host), Array.from({ length: MAX_PAGES }, (_, i) => pageUrl(i + 1)), 'the first page and every later one up to the limit');
    if (released) {
      assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
      assert.deepEqual(outcome.value, { count: MAX_PAGES, incomplete: `apps: needed more than ${MAX_PAGES} pages` });
      assert.equal(root.fault(), null);
    } else {
      assert.equal(outcome.status, 'failed');
      assert.equal(outcome.error.code, CONTINUATION_UNFINISHED);
    }
    host.assertDone();
  }
});

// A caller that can name the rows it keeps (the download's typed columns) gives foldPages a shorter read of its own, over a chain of its
// own. Taken, the unread link is let go - an issue left unread would fault the session; not taken, the pages are followed as ever, on the
// chain the link was given to. With a list of one page, or a link that ends the read, it is not asked.
const NARROW = `${SET}&$filter=appmoduleid%20eq%2012`;
const narrowUrl = `${ORIGIN}${API}/${NARROW}`;
const TOO_DEEP = JSON.parse(`${'['.repeat(1100)}${']'.repeat(1100)}`);
async function shortened(host, take = null, deadlineMs = NO_DEADLINE) {
  const { root, tokens } = rootOver(host, { deadlineMs });
  const rows = [];
  const fold = (row) => { rows.push(row.appmoduleid); };
  const outcome = await root.run(declare(), async ({ app }) => readAll(app.dataverse.chain(), `/${SET}`, 'apps', fold, take && (async () => {
    const own = app.dataverse.chain({ optional: true });
    if (own === null) return false;
    try { return take(await own.get(`/${NARROW}`), fold); } catch { return false; } finally { own.release(); }
  })));
  assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
  assert.equal(root.fault(), null);
  assert.deepEqual(tokens.filter(Boolean), [], 'no fresh token was asked for');
  host.assertDone();
  return { rows, incomplete: outcome.value, sent: sent(host) };
}
const expectNarrow = (host, reply) => host.http.expect({ method: 'GET', path: `${API}/${NARROW}`, reply });
const takeAll = (res, fold) => { res.body.value.forEach(fold); return true; };

test('a list that goes on is finished by its caller\'s one shorter read, however many pages it has, and the session is not faulted', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  expectPage(host, 1, 40);
  expectNarrow(host, { status: 200, body: { value: [{ appmoduleid: 'row-12' }] } });
  assert.deepEqual(await shortened(host, takeAll), { rows: ['row-1', 'row-12'], incomplete: null, sent: [pageUrl(1), narrowUrl] });
  // The same list with no such read is read page by page.
  const whole = createMemoryHost({ credentials: 'engine' });
  for (let n = 1; n <= 40; n += 1) expectPage(whole, n, 40);
  assert.equal((await shortened(whole)).sent.length, 40);
});

test('a list of one page, and a link that ends the read, send nothing for the shorter read', async () => {
  const one = createMemoryHost({ credentials: 'engine' });
  expectPage(one, 1, 1);
  assert.deepEqual(await shortened(one, takeAll), { rows: ['row-1'], incomplete: null, sent: [pageUrl(1)] });
  for (const [link, why] of [[pageUrl(1), /repeated @odata\.nextLink/], ['https://contoso.crm.dynamics.com/api/other/x?$skiptoken=2', /outside the Web API root/], [`${pageUrl(1)}&$count=true&$skiptoken=2`, /not a read this session sends/]]) {
    const host = createMemoryHost({ credentials: 'engine' });
    expectPage(host, 1, 3, { link });
    const read = await shortened(host, takeAll);
    assert.match(read.incomplete, why);
    assert.deepEqual([read.rows, read.sent], [['row-1'], [pageUrl(1)]], link);
  }
});

test('a shorter read that is refused, or that its caller does not take, leaves the read where it was: the first page\'s link is followed to the end', async () => {
  const replies = [
    { status: 403, body: { error: { code: '0x80040220', message: 'denied' } } },
    { status: 200, body: { value: [] } },
    // Not data the session hands out, which ends it for any other read (below): no body at all, and one nested past the copier's depth.
    { status: 200 },
    { status: 200, body: { value: TOO_DEEP } },
    // A refused token: sent once, and no fresh one asked for (`shortened` checks that no read of its session asked).
    { status: 401, body: { error: { code: '0x80072560', message: 'Unauthorized' } } },
    { status: 503 },
    { status: 200, body: { value: [{ appmoduleid: 'row-12' }], '@odata.nextLink': `${narrowUrl}&$skiptoken=2` } },
  ];
  for (const reply of replies) {
    const host = createMemoryHost({ credentials: 'engine' });
    expectPage(host, 1, 3);
    expectNarrow(host, reply);
    expectPage(host, 2, 3);
    expectPage(host, 3, 3);
    assert.deepEqual(await shortened(host, () => false), { rows: ['row-1', 'row-2', 'row-3'], incomplete: null, sent: [pageUrl(1), narrowUrl, pageUrl(2), pageUrl(3)] });
  }
});
// A slow shorter read would spend the time of a run that has a deadline, and the pages after it would be cut off: their rows are the answer.
test('a run with a deadline is offered no shorter read: its pages are asked for as ever, with all the time it has', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  for (const n of [1, 2, 3]) expectPage(host, n, 3);
  assert.deepEqual(await shortened(host, takeAll, host.time.now() + 600_000), { rows: ['row-1', 'row-2', 'row-3'], incomplete: null, sent: [1, 2, 3].map(pageUrl) });
});

test('an answer that is no plain data still ends the session for every read that is not optional, and a caller that catches it cannot undo that', async () => {
  for (const reply of [{ status: 200 }, { status: 200, body: { value: TOO_DEEP } }]) {
    for (const options of [undefined, {}, { optional: 'yes' }, { optional: true }]) {
      const host = createMemoryHost({ credentials: 'engine' });
      host.http.expect({ method: 'GET', path: `${API}/${SET}`, reply });
      const { root } = rootOver(host, { deadlineMs: NO_DEADLINE });
      const outcome = await root.run(declare(), async ({ app }) => app.dataverse.chain(options).get(`/${SET}`).then(() => 'handed out', (error) => error.code));
      if (options && options.optional === true) assert.deepEqual([outcome.status, outcome.value], ['ok', 'SESSION_RESULT_UNAPPROVED'], 'refused to its caller, and the session goes on');
      else assert.deepEqual([outcome.status, outcome.error.code], ['failed', 'SESSION_RESULT_UNAPPROVED']);
      host.assertDone();
    }
  }
});

// The original pages keep the ordinary rule: refused with a 401, their token is renewed and the page asked for again.
test('a token refused on the shorter read is renewed by the read of the next page alone', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const refused = { status: 401, body: { error: { code: '0x80072560', message: 'Unauthorized' } } };
  expectPage(host, 1, 2);
  expectNarrow(host, refused);
  host.http.expect({ method: 'GET', path: pagePath(2), reply: refused });
  expectPage(host, 2, 2);
  const { root, tokens } = rootOver(host, { deadlineMs: NO_DEADLINE });
  const outcome = await root.run(declare(), async ({ app }) => readAll(app.dataverse.chain(), `/${SET}`, 'apps', () => {}, () => app.dataverse.chain({ optional: true }).get(`/${NARROW}`).then(() => true, () => false)));
  assert.deepEqual([outcome.status, outcome.value], ['ok', null]);
  assert.deepEqual(sent(host), [pageUrl(1), narrowUrl, pageUrl(2), pageUrl(2)]);
  assert.equal(tokens.filter(Boolean).length, 1);
  host.assertDone();
});

// The first page's own URL counts as read: a page that links back to it is a repeat, caught before it is sent — a chain would
// refuse the link as one no page issued and fault the session.
test('a page that links back to the first page is not followed: nothing more is sent, and the session is not faulted', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  expectPage(host, 1, 3, { link: pageUrl(1) });
  const { root } = rootOver(host);
  const outcome = await root.run(declare(), async ({ app }) => {
    const chain = app.dataverse.chain();
    return readAll(chain, `/${SET}`, 'apps', () => {});
  });
  assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
  assert.equal(outcome.value, 'apps: repeated @odata.nextLink');
  assert.deepEqual(sent(host), [pageUrl(1)]);
  assert.equal(root.fault(), null);
  host.assertDone();
});

// A link of the same collection that the session's read policy would refuse: foldPages asks the chain's pure check (refusalOf) first,
// so the read keeps page one's rows and says it is incomplete; nothing more is sent and the session is not faulted. Each shape the
// pager's own checks let through and the policy refuses: an option no read sends, an encoded option name, a repeated option, a
// character no read's URL carries.
test('a link the session\'s read policy would refuse is not followed: page one\'s rows are kept, the session is not faulted', async () => {
  const links = {
    '$count': `${pageUrl(1)}&$count=true&$skiptoken=2`,
    '$skip': `${pageUrl(1)}&$skip=1`,
    'an encoded option name': `${pageUrl(1)}&%24skiptoken=2`,
    'a repeated option': `${pageUrl(1)}&$skiptoken=2&$skiptoken=3`,
    'a tab': `${pageUrl(1)}&$skiptoken=2\t`,
  };
  for (const [shape, link] of Object.entries(links)) {
    const host = createMemoryHost({ credentials: 'engine' });
    expectPage(host, 1, 3, { link });
    const { root } = rootOver(host);
    const outcome = await root.run(declare(), async ({ app }) => {
      const chain = app.dataverse.chain();
      let rows = 0;
      const incomplete = await readAll(chain, `/${SET}`, 'apps', () => { rows += 1; });
      return { rows, incomplete };
    });
    assert.equal(outcome.status, 'ok', `${shape}: ${outcome.error && `${outcome.error.code}: ${outcome.error.message}`}`);
    assert.equal(outcome.value.rows, 1, shape);
    assert.match(outcome.value.incomplete, /^apps: @odata\.nextLink is not a read this session sends \(/, shape);
    assert.deepEqual(sent(host), [pageUrl(1)], shape);
    assert.equal(root.fault(), null, shape);
    host.assertDone();
  }
});

// THE SESSION FAULT (gates/session-fault.js): a read the ENGINE refuses faults the invocation's session where it is refused, whatever
// its caller does with the rejection — the SDK or the operation may catch it and go on with fewer rows, which is never a complete read.
// The run then fails with the first fault's code, and the root keeps the fault (`fault()`) for the publication, which a faulted session
// cannot commit (native-views.js). A status the SERVICE answered is not one: that is the feature code's to judge, as on the command line.
test('a refusal the caller swallows faults the session: a read policy refusal (a duplicate $skiptoken on the link a page answered)', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  expectPage(host, 1, 3, { link: `${pageUrl(2)}&$skiptoken=2` });
  const { root } = rootOver(host);
  const caught = [];
  const outcome = await root.run(declare(), async ({ app }) => app.queryRecords(SET).catch((error) => { caught.push(error.code); return []; }));
  assert.deepEqual(caught, ['READ_ONLY_SESSION_WRITE_REFUSED'], 'the policy refused the follow, and the operation caught it');
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.error.code, 'READ_ONLY_SESSION_WRITE_REFUSED', outcome.error.message);
  assert.equal(root.fault().code, 'READ_ONLY_SESSION_WRITE_REFUSED');
  assert.deepEqual(sent(host), [pageUrl(1)], 'nothing refused was sent');
  host.assertDone();
});

test('a refusal the SDK swallows faults the session: its own send, with no ticket, refused at the gate\'s admission', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const swallowed = [];
  const { root } = rootOver(host, { sdk: sdkFactory({ swallowed }) });
  const outcome = await root.run(declare(), async ({ app }) => app.fetchArtifact('appmodule', 'x'));
  assert.equal(swallowed.length, 1, 'the SDK caught one refusal');
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.error.code, swallowed[0], outcome.error.message);
  assert.deepEqual(sent(host), [], 'nothing was sent');
  host.assertDone();
});

test('a refusal at the facade faults the session: an argument it does not approve, and a call after the session closed', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { root } = rootOver(host);
  const outcome = await root.run(declare(), async ({ app }) => {
    await assert.rejects(app.queryRecords(() => SET), { code: 'SESSION_ARGUMENT_UNAPPROVED' });
    return 'caught';
  });
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.error.code, 'SESSION_ARGUMENT_UNAPPROVED');
  host.assertDone();

  const later = createMemoryHost({ credentials: 'engine' });
  expectPage(later, 1, 1);
  const { root: next } = rootOver(later);
  let held = null;
  const clean = await next.run(declare(), async ({ app }) => { held = app; return (await app.queryRecords(SET)).length; });
  assert.equal(clean.status, 'ok', clean.error && clean.error.message);
  assert.equal(next.fault(), null);
  await assert.rejects(held.queryRecords(SET), { code: 'SESSION_CLOSED' });
  assert.equal(next.fault().code, 'SESSION_CLOSED', 'a call after close faults the session the publication asks');
  later.assertDone();
});

test('a follow claimed and still unanswered when the operation answers is unfinished: claimed is not completed', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  expectPage(host, 1, 2);
  let release;
  const holding = new Promise((resolve) => { release = resolve; });
  const send = host.ports.http.send;
  // The held follow is answered, once released, by a reset: the transport's failure, after the operation answered.
  const http = { ...host.ports.http, send: (request) => (request.url === pageUrl(2) ? holding.then(() => { throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }); }) : send(request)) };
  const { root } = rootOver(host, { http });
  const outcome = await root.run(declare(), async ({ app }) => {
    const chain = app.dataverse.chain();
    const first = await chain.get(`/${SET}`);
    chain.getAbsolute(first.body['@odata.nextLink']).catch(() => {});
    setImmediate(release);
    return 'answered before its follow did';
  });
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.error.code, CONTINUATION_UNFINISHED, outcome.error.message);
  host.assertDone();
});

test('a status the service answered on a follow is not a fault: the pager\'s error is the operation\'s to judge', async () => {
  for (const status of [400, 418]) {
    const host = createMemoryHost({ credentials: 'engine' });
    expectPage(host, 1, 3);
    host.http.expect({ method: 'GET', path: pagePath(2), reply: { status, body: { error: { code: '0x80040216', message: 'scripted' } } } });
    const { root } = rootOver(host);
    const outcome = await root.run(declare(), async ({ app }) => collectionRows(app.dataverse, `/${SET}`, 'apps').catch((error) => error.statusCode));
    assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
    assert.equal(outcome.value, status);
    assert.equal(root.fault(), null);
    host.assertDone();
  }
});

// PAGER IDENTITY. The engine sees the logical call a request is in, never which of the SDK's pagers inside that call sends it: a
// member's pagers share its call's token. So the guarantee is COUNT-BASED, per call: a link may be followed exactly as many times as
// pages of that call issued it, by any pager of the call that holds the same link, which is safe because identical links denote
// identical pages. Pager A following twice while B never follows reads as:
//   one issue   the second claim is a link already followed: refused unsent, and the session faults, caught or not
//   two issues  both follows are claims (the engine cannot tell A's from B's), and the issues balance; what B leaves undone shows only
//               where the count does not balance — a page A read twice issues its next link twice, and one never followed is
//               unfinished at settlement. Telling A's follow from B's needs the SDK to name its pager.
test('pager identity is count-based per call: one issue followed twice is refused; two issues allow two follows, by any pager', async () => {
  const followTwice = (first) => async ({ get, getAbsolute }) => {
    const firsts = [];
    for (let n = 0; n < first; n += 1) firsts.push(await get(SET));
    const link = firsts[0].body['@odata.nextLink'];
    const follows = [];
    for (const _ of [1, 2]) follows.push(await getAbsolute(link).then((answer) => answer.body, (error) => error.code));
    return follows;
  };
  // One issue: pager A follows it twice; B never read. The second follow is refused before it is sent, though A caught it.
  const one = createMemoryHost({ credentials: 'engine' });
  expectPage(one, 1, 2);
  expectPage(one, 2, 2);
  const { root: single } = rootOver(one, { sdk: sdkFactory({ pagers: followTwice(1) }) });
  const refused = await single.run(declare(), async ({ app }) => app.fetchArtifactList('appmodule'));
  assert.equal(refused.status, 'failed');
  assert.equal(refused.error.code, CONTINUATION_UNISSUED, refused.error.message);
  assert.deepEqual(sent(one), [1, 2].map(pageUrl), 'the second claim of one issue was never sent');
  one.assertDone();

  // Two issues (A and B each read page 1), A follows twice and B never: both are claims, and with page 2 the last, they balance.
  const two = createMemoryHost({ credentials: 'engine' });
  for (const n of [1, 1, 2, 2]) expectPage(two, n, 2);
  const { root: pair } = rootOver(two, { sdk: sdkFactory({ pagers: followTwice(2) }) });
  const balanced = await pair.run(declare(), async ({ app }) => (await app.fetchArtifactList('appmodule')).map((body) => ids(body.value)));
  assert.equal(balanced.status, 'ok', balanced.error && `${balanced.error.code}: ${balanced.error.message}`);
  assert.deepEqual(balanced.value, [['row-2'], ['row-2']], 'the same page, sent once per issue');
  assert.deepEqual(sent(two), [1, 1, 2, 2].map(pageUrl));
  two.assertDone();

  // Two issues where page 2 links on: A's two follows each issue page 3, and a call that answers having read it once is unfinished.
  const more = createMemoryHost({ credentials: 'engine' });
  for (const n of [1, 1, 2, 2, 3]) expectPage(more, n, 3);
  const onward = async (client) => {
    const [second] = await followTwice(2)(client);
    return client.getAbsolute(second['@odata.nextLink']);
  };
  const { root: left } = rootOver(more, { sdk: sdkFactory({ pagers: onward }) });
  const unfinished = await left.run(declare(), async ({ app }) => app.fetchArtifactList('appmodule').then(() => 'answered'));
  assert.equal(unfinished.status, 'failed');
  assert.equal(unfinished.error.code, CONTINUATION_UNFINISHED, unfinished.error.message);
  assert.deepEqual(sent(more), [1, 1, 2, 2, 3].map(pageUrl));
  more.assertDone();
});