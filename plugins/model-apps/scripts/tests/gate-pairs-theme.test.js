'use strict'; // @test area=gates layer=root kind=transition
// The explicit theme read facet (`themeRead`, engine/gates/gate-run.js over engine/gates/theme-read.js) against the ambient
// theme read guard the build and verify still use (host/app-theme-reads.js, AsyncLocalStorage), paired in the harness of
// gate-pairs.test.js (helpers/gate-pairs.js): one scenario run in both modes, each recorded as one ordered trace, the
// explicit side the engine bundle evaluated in a strict realm. Each pair is parity, strengthened (with the control that
// gives the ambient trace back) or a witness, as gate-pairs.test.js's head defines them. The trace shows a page the theme
// policy fetches as a handoff with no offer before it, on both sides: the policy pages beneath the client the caller
// was given. The download's capture runs on the explicit side (engine/gates/theme-read-session.js); this file switches nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./helpers/request-scope-scenarios.js');
const G = require('./helpers/gate-pairs.js');

const { API, settle } = S;
const without = (result) => { const { trace: _t, ...rest } = result; return rest; };
function assertParity(p, expected) {
  assert.deepEqual(p.lookups, [], 'the explicit side asked no ambient store');
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  assert.deepEqual(without(p.explicit), without(p.ambient));
  if (expected) assert.deepEqual(without(p.explicit), expected);
}
test.after(() => assert.equal(G.deniedCount(), 0, 'the explicit modules asked no ambient store'));
async function assertControl(scenario, plant, opts = {}) {
  const c = await G.pair(scenario, { themeReads: true, ...opts, plant });
  assertParity(c);
  return c;
}
const pair = (scenario, opts = {}) => G.pair(scenario, { themeReads: true, ...opts });

const APP = '11111111-1111-4111-8111-111111111111';
const OTHER_APP = '22222222-2222-4222-8222-222222222222';
const DEF = '33333333-3333-4333-8333-333333333333';
const PUB = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const READ = `${API}/publishers?$select=publisherid&$filter=${encodeURIComponent("customizationprefix eq 'x'")}`;
const pageLink = (n) => `${API}/publishers?$select=publisherid&$skiptoken=${n}`;
const rows = (from, n) => Array.from({ length: n }, (_, i) => ({ publisherid: PUB(from + i) }));
const json = (value) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
const THEME = ['theme', { appId: APP }];

// The world's answers for the publisher read: page n (1 for the first read, else its skiptoken) from `pages(n, sent)`,
// `sent` counting the sends of the read and its pages; `{ status }` answers that status. Every other request is the
// world's default (its first send 503, then 204 or an empty collection).
const publisherPages = (pages) => (key, sent, req) => {
  if (key !== 'GET publishers') return null;
  const token = new URL(req.url).searchParams.get('$skiptoken');
  const page = pages(token === null ? 1 : Number(token), sent);
  if (page && page.status) return { statusCode: page.status, headers: page.headers || {}, body: '' };
  return json(page);
};
const THREE_PAGES = (n) => (n < 3 ? { value: rows(n * 10, 2), '@odata.nextLink': pageLink(n + 1) } : { value: rows(30, 1) });

// A read's outcome: its rows (and whether a continuation link is left), or the error's code and words.
const rowsOf = async (p) => {
  try {
    const v = await p;
    return v && v.body && Array.isArray(v.body.value) ? `rows ${v.body.value.length}${v.body['@odata.nextLink'] ? ' +link' : ''}` : 'ok';
  } catch (e) {
    return `error ${e.code}: ${e.message}`;
  }
};
// What a scope's function reads of its scope (the ambient scope object, the explicit facet's frozen reader), copied into
// this realm so the two compare by value.
const seen = (r) => (r ? { appId: r.appId, writes: r.writes, reads: r.reads, incomplete: r.incomplete ? { ...r.incomplete } : null } : null);
const WRITES = [['post', `${API}/accounts`, { name: 'a' }], ['patch', `${API}/accounts(${S.ROW_A})`, { name: 'b' }],
  ['put', `${API}/accounts(${S.ROW_A})/name`, { value: 'c' }], ['delete', `${API}/accounts(${S.ROW_B})`],
  ['postRaw', `${API}/$batch`, '--batch_1\r\n--batch_1--\r\n'], ['patchRaw', `${API}/annotations(${S.ROW_A})/documentbody`, Uint8Array.from([1, 2, 3])]];
const write = (raw, [m, url, body]) => settle(body === undefined ? raw[m](url) : raw[m](url, body));

// ---- reading to the end, and the failures that cannot be placed ----

async function readToEnd(mode) {
  const client = G.world(mode, { answer: publisherPages(THREE_PAGES) });
  const inside = await mode.within(client, [THEME], async (v) => [await rowsOf(v.raw.get(READ)), seen(v.themeRead)]);
  const outside = await rowsOf(mode.sharedRaw(client).get(READ));
  return { inside, outside };
}
test('theme pairs: a judged collection is read to its end — every page handed off, one page answered; outside the scope the client\'s own first page — parity', async () => {
  const p = await pair(readToEnd);
  assertParity(p, {
    inside: ['rows 5', { appId: APP, writes: 0, reads: 1, incomplete: null }],
    outside: 'rows 2 +link',
  });
  assert.equal(p.explicit.trace.filter((l) => l.startsWith('handoff GET')).length, 4);
});

const PLACEMENT = {
  cap: (n) => ({ value: rows(n, 1), '@odata.nextLink': pageLink(n + 1) }),
  cycle: () => ({ value: rows(1, 1), '@odata.nextLink': pageLink(2) }),
  offOrigin: () => ({ value: [], '@odata.nextLink': 'https://other.crm.dynamics.com/api/data/v9.2/publishers?$skiptoken=2' }),
  offRoot: () => ({ value: [], '@odata.nextLink': `${S.ORG}/api/data/v9.1/publishers?$skiptoken=2` }),
  moreNoLink: () => ({ value: [], '@Microsoft.Dynamics.CRM.morerecords': true }),
  malformed: () => ({ value: [], '@odata.nextLink': 7 }),
  noRows: (n) => (n === 1 ? { value: [], '@odata.nextLink': pageLink(2) } : { rows: [] }),
  laterFails: (n) => (n === 1 ? { value: [], '@odata.nextLink': pageLink(2) } : { status: 404 }),
  badRow: () => ({ value: [{ publisherid: 'nope' }] }),
};
// The scope's function swallows the failure (as the SDK turns one into a warning) and reads once more — a setting, a read
// of another shape that fails too (the world answers it with no setting detail) — and the scope keeps the FIRST failure.
const placement = (pages) => async (mode) => {
  const client = G.world(mode, { answer: publisherPages(pages) });
  const out = await mode.within(client, [THEME], async (v) => {
    const first = await rowsOf(v.raw.get(READ));
    const again = await rowsOf(v.raw.get(`${API}/RetrieveSetting(SettingName='CustomThemeDefinition')`));
    return [first, again, seen(v.themeRead)];
  });
  return { out };
};
for (const [name, pages] of Object.entries(PLACEMENT)) {
  test(`theme pairs: a read that cannot be placed (${name}) fails, the first failure latched on the scope, a swallowed one kept — parity`, async () => {
    const p = await pair(placement(pages));
    assertParity(p);
    const [first, again, state] = p.explicit.out;
    assert.match(first, /^error APP_THEME_READ_INCOMPLETE: /);
    assert.match(again, /^error APP_THEME_READ_INCOMPLETE: app\.theme: the resolved setting read answered no setting detail/);
    assert.equal(state.reads, 2);
    assert.deepEqual(state.incomplete, { operation: 'publisher lookup' });
    if (name === 'cap') assert.equal(handoffs(p.explicit.trace).filter((l) => l.startsWith('GET publishers')).length, 40, 'the read fetches its 40 pages, and the 40th page\'s link is refused unfetched');
  });
}

// ---- the write counter, and the retries ----

async function writes(mode) {
  const client = G.world(mode);
  const out = await mode.within(client, [THEME], async (v) => {
    const outcomes = await Promise.all(WRITES.map((w) => write(v.raw, w)));
    return [outcomes, seen(v.themeRead)];
  });
  return { out };
}
test('theme pairs: every write method is counted once per call, re-sent or not after its 503 (a raw batch is one write) — parity', async () => {
  const p = await pair(writes);
  assertParity(p, { out: [['ok', 'ok', 'ok', 'status 503', 'status 503', 'ok'], { appId: APP, writes: 6, reads: 0, incomplete: null }] });
  assert.equal(p.explicit.trace.filter((l) => l.startsWith('handoff ')).length, 10, 'a DELETE and a raw batch are not re-sent');
});

async function refusedWrite(mode) {
  const client = G.world(mode);
  const out = await mode.within(client, [THEME], async (v) => [await write(v.raw, ['patchRaw', WRITES[5][1], 'not bytes']), seen(v.themeRead)]);
  return { out };
}
test('theme pairs: a write the client refuses before sending (a raw body that is not bytes) — witness: ambient counts the call; explicit counts only what is admitted at a send', async () => {
  const p = await pair(refusedWrite);
  assert.deepEqual(p.lookups, []);
  const [ambientOutcome, ambientSeen] = p.ambient.out;
  const [explicitOutcome, explicitSeen] = p.explicit.out;
  assert.equal(ambientOutcome, explicitOutcome);
  assert.match(explicitOutcome, /^error .*not a Uint8Array/);
  assert.equal(ambientSeen.writes, 1, 'the ambient guard counts at the method call, before the client checks the body');
  assert.equal(explicitSeen.writes, 0, 'nothing was sent, so nothing was admitted or counted');
  assert.equal(p.explicit.trace.filter((l) => l.startsWith('handoff ')).length, 0);
});

async function retries(mode) {
  const answer = (key, n, req) => {
    if (key === 'POST accounts' && n === 1) return { statusCode: 401, headers: {}, body: '' };
    if (key === 'PATCH accounts(11111111-1111-1111-1111-111111111111)' && n === 1) return { statusCode: 429, headers: { 'retry-after': '1' }, body: '' };
    return publisherPages((page, sent) => (sent === 1 ? { status: 503 } : sent === 2 ? { status: 429, headers: { 'retry-after': '1' } } : THREE_PAGES(page)))(key, n, req);
  };
  const client = G.world(mode, { answer });
  const out = await mode.within(client, [THEME], async (v) => [
    await write(v.raw, WRITES[0]), await write(v.raw, WRITES[1]), await rowsOf(v.raw.get(READ)), seen(v.themeRead),
  ]);
  return { out };
}
test('theme pairs: a request re-sent after 401, 429 or 503 is counted once, and a re-sent read judged once — parity', async () => {
  const p = await pair(retries);
  assertParity(p, { out: ['ok', 'ok', 'rows 5', { appId: APP, writes: 2, reads: 1, incomplete: null }] });
});

// ---- nesting ----

// The same facet nested: the inner scope IS the outer one (its counters, its app; the inner app id is not used).
async function nestedSame(mode) {
  const client = G.world(mode);
  const out = await mode.within(client, [THEME], async (outer) => {
    const inner = await mode.within(client, [['theme', { appId: OTHER_APP }]], async (v) => {
      await write(v.raw, WRITES[0]);
      return seen(v.themeRead);
    }, outer);
    await write(outer.raw, WRITES[1]);
    return [inner, seen(outer.themeRead)];
  });
  return { out };
}
test('theme pairs: the same facet nested reuses the outer scope\'s counters and app — parity', async () => {
  assertParity(await pair(nestedSame), { out: [{ appId: APP, writes: 1, reads: 0, incomplete: null }, { appId: APP, writes: 2, reads: 0, incomplete: null }] });
});

for (const steps of [[THEME, 'configuration'], ['configuration', THEME]]) {
  const scenario = async (mode) => {
    const client = G.world(mode, { answer: publisherPages(THREE_PAGES) });
    const out = await mode.within(client, steps, async (v) => [await write(v.raw, WRITES[0]), await rowsOf(v.raw.get(READ)), seen(v.themeRead)]);
    return { out };
  };
  test(`theme pairs: nested with the configuration facet (${steps.map((s) => (Array.isArray(s) ? s[0] : s)).join(' > ')}) — the write sent once and counted, the read judged — parity`, async () => {
    assertParity(await pair(scenario), { out: ['status 503', 'rows 5', { appId: APP, writes: 1, reads: 1, incomplete: null }] });
  });
}

// Another client's theme scope opened inside this one's: on the ambient side the process holds one theme scope at a
// time, so the inner one (another guard's) hides the outer guard's scope and A's write inside it is counted nowhere; on
// the explicit side A's view is bound to A's scope wherever it is used.
async function nestedOtherClient(mode) {
  const a = G.world(mode);
  const b = G.world(mode);
  const out = await mode.within(a, [THEME], async (outer) => {
    await mode.within(b, [['theme', { appId: OTHER_APP }]], async () => write(outer.raw, WRITES[0]));
    return seen(outer.themeRead);
  });
  return { out };
}
test('theme pairs: another client\'s theme scope nested inside — witness: ambient, the inner guard hides the outer (A\'s write counted nowhere); explicit, counted in A', async () => {
  const p = await pair(nestedOtherClient);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.explicit.trace, p.ambient.trace, 'the same requests leave');
  assert.equal(p.ambient.out.writes, 0);
  assert.equal(p.explicit.out.writes, 1);
});

// ---- siblings ----

// Two theme scopes of one client open at once, interleaved; `order` says which closes first. Each counts its own.
const siblings = (order) => async (mode) => {
  const client = G.world(mode, { answer: publisherPages(THREE_PAGES) });
  const aOpen = S.deferred();
  const bWrote = S.deferred();
  const aDone = S.deferred();
  const a = mode.within(client, [THEME], async (v) => {
    aOpen.resolve();
    await bWrote.promise;
    const r = [await write(v.raw, WRITES[0]), await rowsOf(v.raw.get(READ))];
    aDone.resolve();
    return [...r, seen(v.themeRead)];
  });
  const b = mode.within(client, [['theme', { appId: OTHER_APP }]], async (v) => {
    await aOpen.promise;
    const r = [await write(v.raw, WRITES[1]), await write(v.raw, WRITES[3])];
    bWrote.resolve();
    if (order === 'b last') await aDone.promise;
    return [...r, seen(v.themeRead)];
  });
  return { outcomes: await Promise.all([a, b]) };
};
for (const order of ['a last', 'b last']) {
  test(`theme pairs: overlapping sibling scopes of one client (${order}) count only their own — parity`, async () => {
    const p = await pair(siblings(order));
    assertParity(p);
    assert.deepEqual(p.explicit.outcomes.map((o) => o.at(-1)), [
      { appId: APP, writes: 1, reads: 1, incomplete: null }, { appId: OTHER_APP, writes: 2, reads: 0, incomplete: null }]);
  });
}

// Two live sibling scopes: A writes, then B's view is handed the options A's view stamped (as a producer that kept the
// options of A's request might pass them on). Ambient options carry nothing, so the ambient guard counts B's call in B.
// Explicitly the options carry A's ticket, which B's view refuses by name before anything is sent: neither re-stamped as
// B's (the control) nor reissued under A's lineage (the sibling mutant, which counts A twice).
async function liftedSibling(mode) {
  const client = G.world(mode);
  const aWrote = S.deferred();
  const bDone = S.deferred();
  let fromA;
  const a = mode.within(client, [THEME], async (v) => {
    const r = await write(v.raw, WRITES[0]);
    fromA = mode.lifted.at(-1);
    aWrote.resolve();
    await bDone.promise;
    return [r, seen(v.themeRead)];
  });
  const b = mode.within(client, [['theme', { appId: OTHER_APP }]], async (v) => {
    await aWrote.promise;
    const r = await settle(v.raw.post(WRITES[0][1], WRITES[0][2], fromA));
    bDone.resolve();
    return [r, seen(v.themeRead)];
  });
  return { outcomes: await Promise.all([a, b]) };
}
// The physical sends of a trace, as method and short URL (a trace's handoff line also carries the headers and body).
const handoffs = (trace) => trace.filter((l) => l.startsWith('handoff ')).map((l) => { const [, m, url] = l.split(' '); return `${m} ${G.short(url)}`; });
const CARRIED = 'const carried = Ticket.of(scopeOf(options));';
// The pre-fix view: a carried ticket dropped (a spread loses the stamp) and the call stamped as this view's own.
const RESTAMP_CARRIED = Object.freeze({ file: 'context/scope-lineage.js', after: CARRIED,
  insert: '\n      if (carried) return view[m](...args.map((a, i) => (i === at ? { ...options } : a)));' });
// The sibling mutant: a foreign carried ticket honoured, the call reissued under the lineage it came from.
const REISSUE_SIBLING = Object.freeze({ file: 'context/scope-lineage.js', after: CARRIED,
  insert: '\n      if (carried && !Lineage.descends(Ticket.lineage(carried), lineage)) return bindView(base, Ticket.lineage(carried), role, { track, attempt })[m](...args.map((a, i) => (i === at ? { ...options } : a)));' });
test('theme pairs: a sibling\'s stamped options handed to a live sibling\'s view — strengthened: refused by name unsent, counted in neither (ambient: counted in B; control: re-stamped as B\'s own; the sibling mutant counts A twice)', async () => {
  const p = await pair(liftedSibling);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.outcomes, [['ok', { appId: APP, writes: 1, reads: 0, incomplete: null }], ['ok', { appId: OTHER_APP, writes: 1, reads: 0, incomplete: null }]]);
  assert.deepEqual(p.explicit.outcomes, [['ok', { appId: APP, writes: 1, reads: 0, incomplete: null }],
    ["error a POST was not sent: it already carries another scope's ticket", { appId: OTHER_APP, writes: 0, reads: 0, incomplete: null }]]);
  assert.deepEqual(handoffs(p.ambient.trace), ['POST accounts', 'POST accounts', 'POST accounts']);
  assert.deepEqual(handoffs(p.explicit.trace), ['POST accounts', 'POST accounts']);
  await assertControl(liftedSibling, null, { changes: [RESTAMP_CARRIED] });
  const mutant = await pair(liftedSibling, { changes: [REISSUE_SIBLING] });
  assert.deepEqual(mutant.explicit.outcomes.map((o) => [o[0], o[1].writes]), [['ok', 2], ['ok', 0]], 'the sibling mutant is seen: A counts B\'s call');
});

// ---- the root captured ----

async function capturedRoot(mode) {
  const client = G.world(mode, { answer: publisherPages(THREE_PAGES) });
  const root = mode.sharedRaw(client);
  const out = await mode.within(client, [THEME], async (v) => [await write(root, WRITES[0]), await rowsOf(root.get(READ)), seen(v.themeRead)]);
  return { out };
}
test('theme pairs: the root client used inside a scope — witness: ambient, the process scope counts and judges it; explicit, the root is no scope\'s', async () => {
  const p = await pair(capturedRoot);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.out, ['ok', 'rows 5', { appId: APP, writes: 1, reads: 1, incomplete: null }]);
  assert.deepEqual(p.explicit.out, ['ok', 'rows 2 +link', { appId: APP, writes: 0, reads: 0, incomplete: null }]);
  // The wire differs too: the ambient guard pages the root's read to its end; the explicit root sends the caller's one GET.
  const first = "GET publishers?$select=publisherid&$filter=customizationprefix%20eq%20'x'";
  assert.deepEqual(handoffs(p.ambient.trace), ['POST accounts', 'POST accounts', first, 'GET publishers?$select=publisherid&$skiptoken=2', 'GET publishers?$select=publisherid&$skiptoken=3']);
  assert.deepEqual(handoffs(p.explicit.trace), ['POST accounts', 'POST accounts', first]);
});

// ---- use after close (strengthened) ----

// A write scheduled in the scope, sent after it closed.
async function writeAfterClose(mode) {
  const client = G.world(mode);
  const go = S.deferred();
  let later;
  let reader;
  await mode.within(client, [THEME], async (v) => {
    reader = v.themeRead;
    later = (async () => { await go.promise; return write(v.raw, WRITES[0]); })();
  });
  go.resolve();
  return { outcomes: [await later, seen(reader)] };
}
test('theme pairs: a write sent after its scope closed — strengthened: refused unsent and counted nowhere (ambient: sent, re-sent and counted; control: no revocation)', async () => {
  const p = await pair(writeAfterClose);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.outcomes, ['ok', { appId: APP, writes: 1, reads: 0, incomplete: null }]);
  assert.deepEqual(p.explicit.outcomes, ['error a POST was not sent: its scope is closed', { appId: APP, writes: 0, reads: 0, incomplete: null }]);
  assert.deepEqual(p.explicit.trace, ['offer POST accounts', 'refused POST accounts gate-scope-refused: a POST was not sent: its scope is closed']);
  await assertControl(writeAfterClose, 'no revoke');
});

// A read whose first page leaves inside the scope and is answered after the scope closed: its next page is new work.
async function pageAfterClose(mode) {
  const asked = S.deferred();
  const release = S.deferred();
  const transport = (request) => async (req) => {
    if (req.method === 'GET' && !req.url.includes('skiptoken')) { asked.resolve(); await release.promise; }
    return request(req);
  };
  const client = G.world(mode, { answer: publisherPages(THREE_PAGES), transport });
  let pending;
  let reader;
  await mode.within(client, [THEME], async (v) => {
    reader = v.themeRead;
    pending = rowsOf(v.raw.get(READ));
    await asked.promise;
  });
  release.resolve();
  return { outcomes: [await pending, seen(reader)] };
}
test('theme pairs: a read\'s next page due after its scope closed — strengthened: refused unsent, the read fails with the gate\'s refusal and is not latched (ambient: every page fetched; control: no revocation)', async () => {
  const p = await pair(pageAfterClose);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.outcomes, ['rows 5', { appId: APP, writes: 0, reads: 1, incomplete: null }]);
  assert.deepEqual(p.explicit.outcomes, ['error gate-scope-refused: a GET was not sent: its scope is closed', { appId: APP, writes: 0, reads: 1, incomplete: null }]);
  assert.equal(p.explicit.trace.filter((l) => l.startsWith('handoff GET')).length, 1);
  await assertControl(pageAfterClose, 'no revoke');
});

// ---- lifted tickets, cross-run ----

async function liftedTicket(mode) {
  const client = G.world(mode);
  const out = await mode.within(client, [THEME], async (v) => {
    const first = await write(v.raw, WRITES[0]);
    const again = await settle(G.replay(mode, client, 'post', WRITES[0][1], WRITES[0][2]));
    return [first, again, seen(v.themeRead)];
  });
  return { out };
}
test('theme pairs: a spent ticket sent again on the client itself — strengthened: refused at admission, counted once (ambient: the unguarded client sends it, uncounted)', async () => {
  const p = await pair(liftedTicket);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.out, ['ok', 'ok', { appId: APP, writes: 1, reads: 0, incomplete: null }]);
  assert.deepEqual(p.explicit.out, ['ok', 'error a request was not sent: its scope was already used by another request', { appId: APP, writes: 1, reads: 0, incomplete: null }]);
  // The write and its re-send after the 503 on both sides; the spent ticket's send leaves only on the ambient side.
  assert.deepEqual(handoffs(p.ambient.trace), ['POST accounts', 'POST accounts', 'POST accounts']);
  assert.deepEqual(handoffs(p.explicit.trace), ['POST accounts', 'POST accounts']);
});

// The controls for the spent-ticket refusal. Three checks of the admission carry it: the ticket's `spend`, its own call
// still handing it on (its forwarding), and the call's claim, which is admitted once. Each planted alone to take the request
// again (its check made the body of an `if (false)`), another still refuses it unsent; all planted, nothing behind the
// admission refuses it: it leaves — the ambient wire — and is counted a second time. The refusal above is the admission's alone.
const ADMIT_SPENT = Object.freeze({
  file: 'context/scope-lineage.js',
  after: "if (Ticket.carrier(ticket) === null || Ticket.carrier(ticket) !== carrier) throw refused('a request was not sent: its ticket is not on the options its own call handed on');",
  insert: '\n  Ticket.spend(ticket); if (false)',
});
const ADMIT_FORWARDED = Object.freeze({
  file: 'context/scope-lineage.js',
  after: "if (Ticket.spent(ticket)) throw refused('a request was not sent: its scope was already used by another request');",
  insert: '\n  if (false)',
});
const ADMIT_CLAIMED = Object.freeze({
  file: 'gates/gate-run.js',
  after: "if (!claim) throw refused('a request was not sent: its call holds no claim of this run');",
  insert: '\n    calls.admit(claim); if (false)',
});
async function spentSend(opts) {
  const mode = G.explicitMode({ themeReads: true, ...opts });
  const { out } = await liftedTicket(mode);
  return { out, handoffs: handoffs(mode.trace) };
}
test('theme pairs: control for the spent ticket — with its admission planted to take it again, it is sent (the ambient wire) and counted twice', async () => {
  const once = { out: ['ok', null, { appId: APP, writes: 1, reads: 0, incomplete: null }], handoffs: ['POST accounts', 'POST accounts'] };
  const alone = (why) => ({ ...once, out: ['ok', `error a request was not sent: ${why}`, once.out[2]] });
  assert.deepEqual(await spentSend({ changes: [ADMIT_SPENT] }), alone('its ticket is not being handed on by its own call'));
  assert.deepEqual(await spentSend({ changes: [ADMIT_FORWARDED] }), alone('its scope was already used by another request'));
  assert.deepEqual(await spentSend({ changes: [ADMIT_CLAIMED] }), alone('its scope was already used by another request'));
  assert.deepEqual(await spentSend({ changes: [ADMIT_SPENT, ADMIT_FORWARDED] }), alone('its call no longer holds its claim'));
  assert.deepEqual(await spentSend({ changes: [ADMIT_SPENT, ADMIT_FORWARDED, ADMIT_CLAIMED] }), {
    out: ['ok', 'ok', { appId: APP, writes: 2, reads: 0, incomplete: null }], handoffs: ['POST accounts', 'POST accounts', 'POST accounts'] });
});

// A later page whose request fails (the connection reset) while the scope is live: both routes hand the caller the
// failure as it is, after the same two sends, and neither latches the read — the SDK is handed no rows of it, and what it
// makes of the failure (a warning for the header logo, which the capture then reads again strictly) is the same on both.
async function pageRejected(mode) {
  const transport = (request) => async (req) => {
    if (req.url.includes('skiptoken=2')) { const e = new Error('connection reset'); e.code = 'ECONNRESET'; throw e; }
    return request(req);
  };
  const client = G.world(mode, { answer: publisherPages(THREE_PAGES), transport });
  const out = await mode.within(client, [THEME], async (v) => [await rowsOf(v.raw.get(READ)), seen(v.themeRead)]);
  return { out };
}
test('theme pairs: a later page whose request fails while the scope is live — parity: the same failure and sends, latched on neither route', async () => {
  const p = await pair(pageRejected);
  assertParity(p, { out: ['error ECONNRESET: connection reset', { appId: APP, writes: 0, reads: 1, incomplete: null }] });
  const sends = ["GET publishers?$select=publisherid&$filter=customizationprefix%20eq%20'x'", 'GET publishers?$select=publisherid&$skiptoken=2'];
  assert.deepEqual([handoffs(p.ambient.trace), handoffs(p.explicit.trace)], [sends, sends]);
});

// A continuation link to another collection under the same API root (the service only ever links to the collection it pages):
// the ambient guard checks the origin and the API root only, so it fetches that collection and hands its rows on as this
// read's; the explicit facet refuses the link unfetched (theme-read.js pageAfter `samePath`). The path is compared ignoring
// case, as the policy compares it, so a link that only spells the collection differently is followed on both routes.
const OTHER_COLLECTION = `${API}/webresourceset?$select=publisherid&$skiptoken=2`;
const linkTo = (link) => (n) => (n === 1 ? { value: rows(1, 1), '@odata.nextLink': link } : { value: rows(2, 1) });
const pagedTo = (link) => async (mode) => {
  // The world keys a request by its collection as spelled; the one spelled `Publishers` is the publishers read's page.
  const answer = (key, sent, req) => (key === 'GET webresourceset' ? json({ value: rows(9, 2) }) : publisherPages(linkTo(link))(key === 'GET Publishers' ? 'GET publishers' : key, sent, req));
  const client = G.world(mode, { answer });
  const out = await mode.within(client, [THEME], async (v) => [await rowsOf(v.raw.get(READ)), seen(v.themeRead)]);
  return { out };
};
// The control: the explicit route with its same-path check planted away gives the ambient trace back.
const NO_SAME_PATH = Object.freeze({ file: 'gates/theme-read.js', after: 'function pageAfter(body, page, seen, start, partsOf, { samePath = false } = {}) {', insert: '\n  samePath = false;' });
test('theme pairs: a continuation link to another collection — strengthened: refused unfetched and latched (ambient: that collection fetched and its rows taken; control: no same-path check)', async () => {
  const p = await pair(pagedTo(OTHER_COLLECTION));
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.out, ['rows 3', { appId: APP, writes: 0, reads: 1, incomplete: null }]);
  assert.deepEqual(p.explicit.out, ['error APP_THEME_READ_INCOMPLETE: app.theme: the publisher lookup read answered a continuation link to another collection than the one it pages; nothing is concluded from it, so the app theme\'s state is unknown.', { appId: APP, writes: 0, reads: 1, incomplete: { operation: 'publisher lookup' } }]);
  assert.deepEqual(handoffs(p.ambient.trace).map((l) => l.split('?')[0]), ['GET publishers', 'GET webresourceset']);
  assert.deepEqual(handoffs(p.explicit.trace).map((l) => l.split('?')[0]), ['GET publishers']);
  await assertControl(pagedTo(OTHER_COLLECTION), null, { changes: [NO_SAME_PATH] });
});
test('theme pairs: a continuation link that spells the same collection in another case is followed — parity', async () => {
  const p = await pair(pagedTo(`${API}/Publishers?$select=publisherid&$skiptoken=2`));
  assertParity(p, { out: ['rows 2', { appId: APP, writes: 0, reads: 1, incomplete: null }] });
});
// Two runs (two clients): B's root used inside A's theme scope, and A's lifted options sent on B.
async function crossRun(mode) {
  const a = G.world(mode);
  const b = G.world(mode);
  const out = await mode.within(a, [THEME], async (v) => {
    const onB = await write(mode.sharedRaw(b), WRITES[0]);
    await write(v.raw, WRITES[1]);
    const lifted = await settle(G.replay(mode, b, 'patch', WRITES[1][1], WRITES[1][2]));
    return [onB, lifted, seen(v.themeRead)];
  });
  return { out };
}
test('theme pairs: another run\'s client inside a scope — B\'s root write counted in neither; A\'s lifted ticket on B is refused (witness: ambient sends it)', async () => {
  const p = await pair(crossRun);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.out, ['ok', 'ok', { appId: APP, writes: 1, reads: 0, incomplete: null }]);
  assert.deepEqual(p.explicit.out, ['ok', 'error a request was not sent: its scope belongs to another run', { appId: APP, writes: 1, reads: 0, incomplete: null }]);
  const patch = `PATCH accounts(${S.ROW_A})`;
  assert.deepEqual(handoffs(p.ambient.trace), ['POST accounts', 'POST accounts', patch, patch, patch, patch]);
  assert.deepEqual(handoffs(p.explicit.trace), ['POST accounts', 'POST accounts', patch, patch]);
});

// ---- the real vendored v2 SDK: made before any scope; a theme scope's view is that SDK's own transport view ----

// The SDK's getAppTheme, its reads answered as a service answers them; the definitions read paged.
const themeAnswers = (key, n, req) => {
  const url = decodeURIComponent(req.url);
  if (key.startsWith('GET appmodules/')) return json({ value: [{ appmoduleid: APP, uniquename: 'contoso_app', name: 'Contoso' }] });
  if (key === 'GET settingdefinitions') {
    return url.includes('$skiptoken') ? json({ value: [{ settingdefinitionid: DEF, uniquename: 'CustomThemeDefinition', displayname: 'Theme' }] })
      // The link under the API root the SDK asked on (its own version, v9.0): one under another root is not placed.
      : json({ value: [], '@odata.nextLink': `${req.url.split('?')[0]}?$select=settingdefinitionid,uniquename,displayname&$skiptoken=2` });
  }
  if (key.startsWith('GET appsettings')) return json({ value: [] });
  if (key.startsWith('GET RetrieveSetting')) return json({ SettingDetail: { Name: 'CustomThemeDefinition', Value: '""', DataType: 1 } });
  return null;
};
async function sdkTheme(mode) {
  const client = G.world(mode, { answer: themeAnswers });
  const out = await mode.within(client, [THEME], async (v) => {
    let theme;
    try { theme = JSON.parse(JSON.stringify(await v.sdk.getAppTheme(APP))); } catch (e) { theme = `error ${e.code}: ${e.message}`; }
    const cold = await G.settleSdk(v.sdk.createRecord('account', { name: 'a' }));
    const warm = await G.settleSdk(v.sdk.createRecord('account', { name: 'b' }));
    return [theme, cold, warm, seen(v.themeRead), v.themeRead.definitions.get('CustomThemeDefinition')];
  });
  return { out };
}
test('theme pairs, real SDK: getAppTheme in a scope — every judged read placed, the paged definitions read to its end; a create cold and warm counted, its metadata read not judged — parity', async () => {
  const p = await pair(sdkTheme, { sdk: 'real' });
  assertParity(p);
  const [, cold, warm, state, def] = p.explicit.out;
  // The cold create meets the world's first-send 503 and is sent once: the newer SDK re-sends no write a 5xx answered (only a
  // service-protection 429 that asks to wait), so it settles as that status; the warm one, a second send of POST accounts, is ok.
  assert.deepEqual([cold, warm], ['status 503', 'ok']);
  // Six judged reads: the app, both definition pages, two app-setting reads, and RetrieveSetting (re-sent after its 503,
  // judged once). The create's EntityDefinitions metadata reads are not theme reads.
  assert.deepEqual(state, { appId: APP, writes: 2, reads: 6, incomplete: null });
  assert.equal(def, DEF);
});

// ---- the two projections of one app's settings: one pair per scope, plain answered before unpublished is asked ----
// The policy keeps ONE plain projection per app and definition set (theme-read.js pairKey) and judges it against the next
// unpublished projection of the same filter. That is sound only for the producer the scope serves: the SDK's getAppTheme
// asks the plain projection, awaits its answer, then asks the unpublished one, and an operation calls it once per scope
// (downloadAppTheme opens one scope per capture). The first test pins that order on the real SDK with the plain answer
// held; the second shows that interleaved pairs on one scope — a producer the operation does not have — are judged alike
// on both routes, as they share the policy: it is not an activation difference.
const isPlain = (req) => /\/appsettings\?/i.test(req.url);
const isUnpublished = (req) => /\/appsettings\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/i.test(req.url);
async function plainHeld(mode) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const asked = [];
  const answer = (key, n, req) => {
    if (isPlain(req)) { asked.push('plain'); return held.then(() => json({ value: [] })); }
    if (isUnpublished(req)) { asked.push('unpublished'); return json({ value: [] }); }
    return themeAnswers(key, n, req);
  };
  const client = G.world(mode, { answer });
  const out = await mode.within(client, [THEME], async (v) => {
    const theme = v.sdk.getAppTheme(APP);
    for (let i = 0; i < 500 && !asked.length; i++) await S.tick();
    for (let i = 0; i < 50; i++) await S.tick();
    const whileHeld = [...asked];
    release();
    await theme;
    return [whileHeld, [...asked], seen(v.themeRead)];
  });
  return { out };
}
test('theme pairs, real SDK: getAppTheme asks the unpublished projection only after the plain one has answered — parity', async () => {
  const p = await pair(plainHeld, { sdk: 'real' });
  assertParity(p);
  const [whileHeld, all, state] = p.explicit.out;
  assert.deepEqual(whileHeld, ['plain'], 'nothing else of the pair is asked while the plain answer is held');
  assert.deepEqual(all, ['plain', 'unpublished'], 'one pair per getAppTheme');
  assert.equal(state.incomplete, null);
});
const SETTING = (projection) => `${API}/appsettings${projection === 'unpublished' ? '/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()' : ''}?$select=appsettingid,value,${projection === 'unpublished' ? 'componentstate,' : ''}_settingdefinitionid_value&$filter=${encodeURIComponent(`_parentappmoduleid_value eq ${APP} and (_settingdefinitionid_value eq ${DEF})`)}`;
const settingRow = (value) => ({ appsettingid: '44444444-4444-4444-8444-444444444444', value, componentstate: 0, _settingdefinitionid_value: DEF });
const interleaved = (order) => async (mode) => {
  const queue = order.map(([, value]) => value);
  const answer = (key, n, req) => (isPlain(req) || isUnpublished(req) ? json({ value: [settingRow(queue.shift())] }) : null);
  const client = G.world(mode, { answer });
  const out = await mode.within(client, [THEME], async (v) => {
    const got = [];
    for (const [projection] of order) got.push(await rowsOf(v.raw.get(SETTING(projection))));
    return [got, seen(v.themeRead)];
  });
  return { out };
};
test('theme pairs: two interleaved projection pairs on one scope — a producer no operation has; judged by the one shared policy, so the same on both routes — parity', async () => {
  // The later plain answer replaces the earlier, and each unpublished answer is judged against the plain one it finds:
  // the first order is accepted, the second refused at its first unpublished read. Either way, both routes agree.
  const rowsAll = ['rows 1', 'rows 1', 'rows 1', 'rows 1'];
  const counts = (incomplete) => ({ appId: APP, writes: 0, reads: 4, incomplete });
  const DIFFER = 'error APP_THEME_READ_INCOMPLETE: app.theme: the unpublished theme setting read answered a published row whose two projections differ; nothing is concluded from it, so the app theme\'s state is unknown.';
  for (const [order, expected] of [
    [[['plain', 'blue'], ['plain', 'green'], ['unpublished', 'green'], ['unpublished', 'blue']], [rowsAll, counts(null)]],
    [[['plain', 'blue'], ['plain', 'green'], ['unpublished', 'blue'], ['unpublished', 'green']], [['rows 1', 'rows 1', DIFFER, 'rows 1'], counts({ operation: 'unpublished theme setting' })]],
  ]) {
    assertParity(await pair(interleaved(order)), { out: expected });
  }
});

// ---- the five sequences that broke an earlier design (marks and object identity), on the explicit side ----
// Run in the strict realm with the engine bundle: each ends in a refusal before anything is sent, a count in exactly the
// scope that sent it, or is impossible to write at all.

async function explicitWorld() {
  const mode = G.explicitMode({ themeReads: true });
  const client = G.world(mode, { answer: (key) => (key.startsWith('POST') ? { statusCode: 204, headers: {}, body: '' } : null) });
  return { mode, client, run: mode.runOf(client), sent: () => mode.trace.filter((l) => l.startsWith('handoff ')) };
}
const URL_A = WRITES[0][1];
// A run of its own on the explicit side, its root's Dataverse client `wrap(client)` (a forwarder between the view and the
// run's client), every request answered 204 and listed in `sent` as it leaves.
function ownRun(wrap = (client) => client) {
  const X = G.explicitSide();
  const sent = [];
  const run = X.createGateRun();
  const connection = run.connection('dataverse');
  const request = connection.fence(async (req) => { sent.push(`${req.method} ${G.short(req.url)}`); return { statusCode: 204, headers: {}, body: '' }; });
  const client = X.createHttpClient(S.ORG, {
    request, getToken: () => G.TOKEN, sleep: async () => {}, random: () => 0, now: () => 0, ...G.NODE_HOST,
    ...connection.decisions({ workflowEffectGate: X.kit.createWorkflowEffectGate({ store: S.emptyEffectStore() }), themeReads: true }),
  });
  return { run, client, root: run.views({ clients: { dataverse: wrap(client) } }), sent };
}

test('theme sequences (strict realm): a forged scope — impossible by construction: a hand-made copy of a ticket is no scope of this run', async () => {
  const { mode, client, sent } = await explicitWorld();
  let reader;
  await mode.within(client, [THEME], async (v) => { reader = v.themeRead; await write(v.raw, WRITES[0]); });
  const real = mode.lifted.at(-1);
  // Every own key, symbols too, copied onto a fresh object: the shape of a ticket without being one (the scope is held in
  // a private field of the object the view stamped, so no copy of it carries one).
  const forged = Object.fromEntries(Reflect.ownKeys(real).map((k) => [k, real[k]]));
  const before = sent().length;
  assert.equal(await settle(client.post(URL_A, {}, forged)), 'error a request was not sent: it carries no scope of this run');
  assert.equal(sent().length, before);
  assert.equal(reader.writes, 1);
});

test('theme sequences (strict realm): a wrapper hiding ancestry — a forwarder over the scope\'s view counts in that scope; a Proxy over the root counts nowhere', async () => {
  const { mode, client } = await explicitWorld();
  const root = mode.sharedRaw(client);
  const state = await mode.within(client, [THEME], async (v) => {
    const forwarder = { post: (...args) => v.raw.post(...args) };
    await write(forwarder, WRITES[0]);
    await write(new Proxy(root, {}), WRITES[0]);
    return seen(v.themeRead);
  });
  assert.equal(state.writes, 1);
});

test('theme sequences (strict realm): another scope\'s transport handed on — A\'s view used inside B counts in A, never in B', async () => {
  const { mode, client } = await explicitWorld();
  const out = await mode.within(client, [THEME], async (a) => {
    const b = await mode.within(client, [['theme', { appId: OTHER_APP }]], async (vb) => { await write(a.raw, WRITES[0]); return seen(vb.themeRead); });
    return [seen(a.themeRead).writes, b.writes];
  });
  assert.deepEqual(out, [1, 0]);
});

test('theme sequences (strict realm): a forwarder that drops the request options — refused at admission, nothing sent, counted nowhere', async () => {
  // The forwarder sits where a derived client would, between the view and the client, and passes no options on.
  const { run, root, sent } = ownRun((client) => ({ get: (url, options) => client.get(url, options), post: (url, body) => client.post(url, body) }));
  const out = await root.withScope(run.themeRead({ appId: APP }), async (v) => [await settle(v.dataverse.post(URL_A, {})), seen(v.themeRead)]);
  assert.deepEqual(out, ['error a request was not sent: it carries no scope of this run', { appId: APP, writes: 0, reads: 0, incomplete: null }]);
  assert.deepEqual(sent, []);
});

test('theme sequences (strict realm): a scope made by a computed-key call — only a handle the run minted opens one; another run\'s, or an object of the right shape, is refused before anything is sent', async () => {
  const { run, root, sent } = ownRun();
  const other = ownRun();
  const facet = 'theme' + 'Read';
  const opened = [];
  const attempt = async (handle) => {
    try {
      await root['with' + 'Scope'](handle, async (v) => opened.push([await write(v.dataverse, WRITES[0]), v.themeRead.writes]));
      return 'opened';
    } catch (e) {
      return `${e.code}: ${e.message}`;
    }
  };
  assert.equal(await attempt(other.run[facet]({ appId: APP })), 'gate-scope-refused: a themeRead scope was not opened: its handle belongs to another run');
  assert.equal(await attempt({ facet, descriptor: { appId: APP } }), 'gate-scope-refused: a scope was not opened: it was given no scope handle');
  assert.equal(await attempt(Object.create(run[facet]({ appId: APP }))), 'gate-scope-refused: a scope was not opened: it was given no scope handle');
  assert.deepEqual(opened, []);
  assert.deepEqual(sent, []);
  // The run's own handle, by the same computed key, opens one.
  assert.equal(await attempt(run[facet]({ appId: APP })), 'opened');
  assert.deepEqual([opened, sent], [[['ok', 1]], ['POST accounts']]);
});

// ---- the controls: what carries the forged-scope refusal ----
// The planted fault: the run's admission takes a request that carries no scope as the caller's own (its headers read
// once, nothing counted) instead of refusing it. With that fault alone the fence still refuses the forged copy at its
// handoff — nothing is sent; with the fence removed as well the forged copy leaves. So the refusal above is the
// admission's, and the fence is the second line behind it.
const ACCEPT_UNSCOPED = Object.freeze({
  file: 'gates/gate-run.js',
  after: 'function admit(conn, scope, facts, carrier) {',
  insert: '\n    if (scope === null || scope === undefined) return canonicalHeaders(readOnce((facts || {}).headers), sendRefused);',
});
async function forgedSend(opts) {
  const mode = G.explicitMode({ themeReads: true, ...opts });
  const client = G.world(mode, { answer: (key) => (key.startsWith('POST') ? { statusCode: 204, headers: {}, body: '' } : null) });
  await mode.within(client, [THEME], async (v) => write(v.raw, WRITES[0]));
  const real = mode.lifted.at(-1);
  const forged = Object.fromEntries(Reflect.ownKeys(real).map((k) => [k, real[k]]));
  const before = mode.trace.filter((l) => l.startsWith('handoff ')).length;
  const outcome = await settle(client.post(URL_A, {}, forged));
  return { outcome, sent: mode.trace.filter((l) => l.startsWith('handoff ')).length - before };
}
test('theme sequences: controls — with the admission planted to take an unscoped request, the forged copy is refused at the fence; with the fence gone too, it is sent', async () => {
  assert.deepEqual(await forgedSend({}), { outcome: 'error a request was not sent: it carries no scope of this run', sent: 0 });
  const admitted = await forgedSend({ changes: [ACCEPT_UNSCOPED] });
  assert.deepEqual(admitted, { outcome: 'error a request was not handed off: it carries no ticket of this run', sent: 0 });
  assert.deepEqual(await forgedSend({ changes: [ACCEPT_UNSCOPED], plant: 'no fence' }), { outcome: 'ok', sent: 1 });
});
