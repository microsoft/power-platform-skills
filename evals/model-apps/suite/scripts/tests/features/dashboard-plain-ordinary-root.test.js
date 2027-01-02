'use strict'; // @test area=features layer=root kind=behaviour
// A plain dashboard's owed publish on the engine route is the root's ordinary publish (host/dashboard-plain-publication.js publish):
// registered with the lease for its dashboard and a hold token of its own, under a claim only the journal mints and the root
// spends once (host/build-root-leases.js), and sent under that selection's permit through the permit's scope. Its record reads
// `may-have-been-applied` before the PublishXml leaves, and only an equal published layer read back settles it: a 204 does not.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { plainDashboardBuild, dashboardsOf, recordsIn: records, RECORD, BOARD, SOLUTION } = require('../helpers/plain-dashboard-root.js');
const { openPlainDashboardPublication } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-plain-publication.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { TERMINAL_CODES, LEASE_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { witness, TERMINAL } = require('../helpers/build-root-witness.js');

const isPublish = (s) => s.method === 'POST' && /\/PublishXml$/.test(s.path);
const isCreate = (s) => s.method === 'POST' && /\/systemforms(\?|$)/.test(s.path.replace(/\?.*$/, ''));
const isAdd = (s) => s.method === 'POST' && /\/AddSolutionComponent$/.test(s.path);
const failure = (r) => r.errors.map((e) => e.message).join('\n');
const idOf = (s) => JSON.parse(s.body).formid.toLowerCase();
const tiles = [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }];

// A build whose Dataverse `hold`s each request first, keeping what the record read at each PublishXml's wire entry.
async function build({ hold = async () => null, ...rest } = {}) {
  const at = [];
  const where = {};
  const r = await plainDashboardBuild({
    ...rest,
    before: (ctx) => { where.dir = ctx.workspaceDir; if (rest.before) rest.before(ctx); },
    hold: async (request, made) => {
      if (request.method === 'POST' && /\/PublishXml$/.test(request.path)) at.push(records(where.dir));
      return hold(request, made);
    },
  });
  return { ...r, at };
}

test('the owed publish leaves as the root\'s ordinary publish: one singleton PublishXml, its record marked before it leaves, then added and settled', async () => {
  const r = await build();
  assert.deepEqual(r.errors, [], failure(r));
  const creates = r.seen.filter(isCreate);
  assert.equal(creates.length, 1, 'one physical create');
  const publishes = r.seen.filter(isPublish);
  assert.equal(publishes.length, 1, 'one publish');
  assert.equal(JSON.parse(publishes[0].body).ParameterXml, `<importexportxml><dashboards><dashboard>${idOf(creates[0])}</dashboard></dashboards></importexportxml>`, 'the one dashboard, alone');
  assert.match(r.at[0], /"pub":"may-have-been-applied"/, 'marked before the wire');
  assert.equal(r.seen.filter(isAdd).length, 1, 'one solution add');
  assert.doesNotMatch(records(r.workspaceDir), new RegExp(idOf(creates[0])), 'the record entry is retired once the publish is read back equal');
});

test('two plain dashboards: each published under its own registration and selection', async () => {
  const r = await build({ dashboards: [{ name: 'Status board', tiles }, { name: 'Queue board', tiles }] });
  assert.deepEqual(r.errors, [], failure(r));
  const ids = r.seen.filter(isCreate).map(idOf).sort();
  assert.equal(ids.length, 2);
  const published = r.seen.filter(isPublish).map((s) => /<dashboard>([^<]+)</.exec(JSON.parse(s.body).ParameterXml)[1].toLowerCase()).sort();
  assert.deepEqual(published, ids, 'one publish of each, each its own');
});

test('a 204 is not proof: a published layer still unequal, or not read back, keeps the record\'s debt and holds the dashboard', async () => {
  for (const [name, lost] of [['unequal', false], ['lost read-back', true]]) {
    let sent = false;
    const r = await build({
      hold: async (request) => {
        if (request.method === 'POST' && /\/PublishXml$/.test(request.path)) { sent = true; return { status: 204 }; }
        if (lost && sent && request.method === 'GET' && /\/systemforms\(/.test(request.path) && !/RetrieveUnpublished/.test(request.path)) return { status: 500, body: { error: { code: '0x80040216', message: 'unexpected' } } };
        return null;
      },
    });
    assert.equal(r.seen.filter(isPublish).length, 1, `${name}: sent once`);
    assert.match(records(r.workspaceDir), /"pub":"may-have-been-applied"/, `${name}: the debt is kept`);
    assert.ok(r.barrier.withheld().some((w) => w.dashboard), `${name}: the dashboard is held from the app publish`);
  }
});

test('a later build finding the published layer equal sends no publish again', async () => {
  const state = { made: new Map(), shown: new Set() };
  const first = await build({ state, hold: async (request) => (request.method === 'POST' && /\/PublishXml$/.test(request.path) ? { status: 204 } : null) });
  assert.match(records(first.workspaceDir), /"pub":"may-have-been-applied"/);
  for (const id of state.made.keys()) state.shown.add(id);
  const again = await build({ state, workspaceDir: first.workspaceDir });
  assert.deepEqual(again.errors, [], failure(again));
  assert.equal(again.seen.filter(isPublish).length, 0, 'no replay');
  assert.equal(again.seen.filter(isCreate).length, 0, 'no second create');
  assert.doesNotMatch(records(first.workspaceDir), /may-have-been-applied/);
});

// The record cannot be written with its publish marked (the disk full as the mark is written); answers the restore.
function unmarkable() {
  const { renameSync } = fs;
  fs.renameSync = function rename(from, to, ...rest) {
    if (RECORD.test(String(to)) && /may-have-been-applied/.test(fs.readFileSync(from, 'utf8'))) throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
    return renameSync.call(this, from, to, ...rest);
  };
  return () => { fs.renameSync = renameSync; };
}

test('a record that cannot be marked before the publish: nothing leaves, and another hold on the barrier stays', async () => {
  const restore = unmarkable();
  let r;
  try {
    r = await build({ before: ({ root }) => root.built.publicationBarrier.hold('sibling', [{ type: 'dashboard', id: '77777777-7777-4777-8777-777777777777' }], ['77777777-7777-4777-8777-777777777777'], 'a sibling') });
  } finally { restore(); }
  assert.equal(r.seen.filter(isPublish).length, 0, 'no publish on the wire');
  assert.match(failure(r), /its publish was not sent in this run/);
  assert.ok(r.barrier.withheld().some((w) => w.dashboard === '77777777-7777-4777-8777-777777777777' && w.blockedBy.includes('a sibling')), 'the sibling hold stays');
});

// The engine route never falls back to the barrier's ambient send permit: a carrier the root sealed without the ordinary opener, or
// whose opener answers an incomplete port, gets a typed refusal before anything is held, marked or sent.
test('a lease carrier without a complete ordinary port: the owed publish is refused unsent, its record unmarked', async () => {
  const without = (ref) => { const { ordinary, ...rest } = ref.bound; return { ...ref, bound: rest }; };
  const partial = (ref) => ({ ...ref, bound: { ...ref.bound, ordinary: () => Object.freeze({ register: () => {} }) } });
  for (const [name, carried] of [['no opener', without], ['incomplete port', partial]]) {
    const r = await build({ carried });
    assert.equal(r.seen.filter(isPublish).length, 0, `${name}: no publish on the wire`);
    assert.match(failure(r), /its publish was not sent in this run \(the lease carries no complete ordinary publish port\)/, `${name}: refused`);
    assert.ok(r.errors.some((e) => e.code === 'dashboard-publication-not-sent'), `${name}: the unsent refusal's code`);
    assert.match(records(r.workspaceDir), /"pub":"owed"/, `${name}: the record is kept, unmarked`);
  }
});

// Watches the run's barrier screen: `seen(n, token, id, hold)` hears each ordinary hold query in turn, as it is answered. In a
// genuine publish the journal's mint asks first, then the root's registration check, then the permit's ingress, then its mark.
const watchHolds = (barrier, seen) => {
  const screen = barrier.publishScreen;
  let n = 0;
  barrier.publishScreen = function publishScreen() {
    const s = screen.call(this);
    return { ...s, ordinaryHold: (token, id) => { const h = s.ordinaryHold(token, id); seen(++n, token, id, h); return h; } };
  };
};
const refusedFirst = (fn) => { try { fn(); return 'registered'; } catch (e) { return e && e.code; } };

// The real root: its port admits only the claim the journal minted for that one registration. While the genuine hold is live, a
// frozen copy of its very pair and an invented pair both register nothing, and their selections stay unknown; the genuine one
// still publishes once, and the port refuses once its lease has ended.
test('the root admits an ordinary registration only as the journal issued it: neither a copied nor an invented pair registers', async () => {
  let port;
  const tried = {};
  const r = await build({
    carried: (ref) => {
      tried.opener = refusedFirst(() => ref.bound.ordinary(Object.freeze({}), Object.freeze({ dashboardId: '55555555-5555-4555-8555-555555555555', token: 'hold-1' })));
      port = ref.bound.ordinary();
      return ref;
    },
    before: ({ root }) => watchHolds(root.built.publicationBarrier, (n, token, id, hold) => {
      if (n !== 1) return;
      tried.live = hold !== null;
      for (const [name, claim] of [['copied', Object.freeze({ dashboardId: id, token })], ['invented', Object.freeze({ dashboardId: '66666666-6666-4666-8666-666666666666', token: 'hold-1' })]]) {
        const sel = Object.freeze({});
        tried[name] = refusedFirst(() => port.register(sel, claim));
        tried[`${name} selection`] = refusedFirst(() => port.publication(sel));
      }
    }),
  });
  assert.equal(tried.opener, TERMINAL_CODES.REFUSED, 'a claim handed to the opener is no registration');
  assert.equal(tried.live, true, 'the genuine hold was live as they were tried');
  assert.equal(tried.copied, TERMINAL_CODES.REFUSED, 'a frozen copy of the genuine pair registers nothing');
  assert.equal(tried.invented, TERMINAL_CODES.REFUSED, 'an invented pair registers nothing');
  assert.notEqual(tried['copied selection'], 'registered', 'the copied pair\'s selection is unknown');
  assert.notEqual(tried['invented selection'], 'registered', 'the invented pair\'s selection is unknown');
  assert.deepEqual(r.errors, [], failure(r));
  assert.equal(r.seen.filter(isPublish).length, 1, 'the genuine registration still publishes, once');
  assert.match(r.at[0], /"pub":"may-have-been-applied"/, 'marked before the wire');
  const ended = refusedFirst(() => port.register(Object.freeze({}), Object.freeze({ dashboardId: '66666666-6666-4666-8666-666666666666', token: 'hold-2' })));
  assert.ok(ended !== 'registered' && ended !== undefined, 'nothing is registered once its lease has ended');
});

// The registration's own lease is checked before anything of its arguments: a lease that has finished, or a root that has ended,
// answers its typed code, and a lease that is not an attempt is refused, each with the claim unread and nothing asked to consume.
test('an ordinary registration on a finished lease or an ended root answers its typed code, and on a lease other than an attempt is refused, its claim unread', async () => {
  let asked = 0;
  const w = await witness({ terminal: Object.freeze({ ...TERMINAL, consumeOrdinaryClaim: () => { asked += 1; return false; } }) });
  let traps = 0;
  const claim = new Proxy(Object.freeze({ dashboardId: '55555555-5555-4555-8555-555555555555', token: 'hold-1' }), {
    get: (o, k, r) => { traps += 1; return Reflect.get(o, k, r); },
    getOwnPropertyDescriptor: (o, k) => { traps += 1; return Reflect.getOwnPropertyDescriptor(o, k); },
    has: (o, k) => { traps += 1; return Reflect.has(o, k); },
    ownKeys: (o) => { traps += 1; return Reflect.ownKeys(o); },
  });
  const answers = {};
  let port;
  try {
    w.built.latchBindingGroups({ store: Object.freeze({ snapshot: () => ({}) }) });
    await w.built.withAttempt('attempt', async () => { port = w.counts.sealed.at(-1).ref.bound.ordinary(); });
    answers.finished = refusedFirst(() => port.register(Object.freeze({}), claim));
    await w.built.withAttempt('post', async () => {
      const post = w.counts.sealed.at(-1).ref.bound.ordinary();
      try { post.register(Object.freeze({}), claim); answers.post = 'registered'; } catch (e) { answers.post = [e.code, e.message]; }
    });
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
  answers.ended = refusedFirst(() => port.register(Object.freeze({}), claim));
  assert.equal(answers.finished, LEASE_CODES.FINISHED, 'a finished lease');
  assert.equal(answers.ended, LEASE_CODES.CLOSED, 'an ended root');
  assert.deepEqual(answers.post, [TERMINAL_CODES.REFUSED, 'an ordinary publish is registered in an attempt lease only'], 'a lease other than an attempt');
  assert.deepEqual([traps, asked], [0, 0], 'the claim unread, nothing asked to consume');
});

// The minted claim is erased however its registration ends: asked again while its hold is still live (as the journal releases it),
// a claim whose registration threw, or was refused without being consumed, is no claim.
for (const [name, answer] of [['threw', () => { throw new Error('the check failed'); }], ['not consumed', () => false]]) {
  test(`a claim whose registration ${name === 'threw' ? 'threw' : 'ended without consuming it'} is refused when asked again while its hold is live`, async () => {
    let real;
    let asked;
    let again = 'unasked';
    const r = await build({
      verify: (production) => { real = production; return (claim, bound) => { asked = [claim, bound]; return answer(); }; },
      before: ({ root }) => {
        const barrier = root.built.publicationBarrier;
        const release = barrier.release;
        barrier.release = function released(token) {
          if (asked && again === 'unasked' && barrier.publishScreen().ordinaryHold(token, asked[1].dashboardId) !== null) again = real(...asked);
          return release.call(this, token);
        };
      },
    });
    assert.equal(again, false, `${name}: the claim is refused when asked again`);
    refusedUnsent(r, name, name === 'threw' ? /the check failed/ : undefined);
  });
}

// A registration the root refuses: nothing marked, nothing sent, and the journal's unsent refusal.
const refusedUnsent = (r, name, why = /the root admitted no ordinary publish/) => {
  assert.equal(r.seen.filter(isPublish).length, 0, `${name}: no publish on the wire`);
  assert.match(failure(r), why, `${name}: refused`);
  assert.ok(r.errors.some((e) => e.code === 'dashboard-publication-not-sent'), `${name}: the unsent refusal's code`);
  assert.match(records(r.workspaceDir), /"pub":"owed"/, `${name}: the record is kept, unmarked`);
};

test('a journal-issued claim is spent as it is admitted: asked again, the production check refuses it, and the publish leaves once', async () => {
  let again = 'unasked';
  const r = await build({ verify: (real) => (claim, bound) => { const held = real(claim, bound); again = real(claim, bound); return held; } });
  assert.deepEqual(r.errors, [], failure(r));
  assert.equal(again, false, 'a second consume of the same claim is refused');
  assert.equal(r.seen.filter(isPublish).length, 1, 'one publish');
});

// The production check, asked through the actual mint and guard with one binding changed: each refuses on its own.
test('a journal-issued claim asked for another port, barrier or selection, or once its hold is released or placed again, registers nothing', async () => {
  const dashboard = (id) => [{ type: 'dashboard', id }];
  const cases = [
    ['a foreign lease port', (bound) => ({ ...bound, port: Object.freeze({ ...bound.port }) })],
    ['another barrier holding the same strings', (bound) => {
      const other = createPublicationBarrier();
      other.hold(bound.token, dashboard(bound.dashboardId), [bound.dashboardId], 'the same strings');
      return { ...bound, barrier: other };
    }],
    ['a different selection', (bound) => ({ ...bound, sel: Object.freeze({}) })],
    ['a released hold', (bound) => { bound.barrier.release(bound.token); return bound; }],
    ['a hold released and placed again', (bound) => {
      bound.barrier.release(bound.token);
      bound.barrier.hold(bound.token, dashboard(bound.dashboardId), [bound.dashboardId], 'placed again');
      return bound;
    }],
  ];
  for (const [name, change] of cases) {
    const r = await build({ verify: (real) => (claim, bound) => real(claim, change(bound)) });
    refusedUnsent(r, name);
  }
});

// Admitted, then expired: the selection keeps the identity of the hold it was admitted under, so neither its permit nor its mark
// before dispatch sends once that hold is released or placed again.
test('an admitted registration whose hold is released or placed again before its permit, or before its mark, sends nothing', async () => {
  const dashboard = (id) => [{ type: 'dashboard', id }];
  const release = (barrier, token) => barrier.release(token);
  const replace = (barrier, token, id) => { barrier.release(token); barrier.hold(token, dashboard(id), [id], 'placed again'); };
  for (const [name, end] of [['released', release], ['placed again', replace]]) {
    const r = await build({ verify: (real) => (claim, bound) => { const held = real(claim, bound); end(bound.barrier, bound.token, bound.dashboardId); return held; } });
    refusedUnsent(r, `${name} before its permit`, /its permit was not taken: the hold its registration was admitted under was released or placed again/);
    let barrier;
    const late = await build({
      before: ({ root }) => {
        barrier = root.built.publicationBarrier;
        // The third query is the permit's ingress: answered with the live hold, which ends before the mark asks again.
        watchHolds(barrier, (n, token, id) => { if (n === 3) end(barrier, token, id); });
      },
    });
    refusedUnsent(late, `${name} before its mark`, /nothing was marked: the hold its registration was admitted under was released or placed again/);
  }
});

// Recovery runs before the body checks the managed rows (sdk-build.js retainedDashboards), so the record's own path refuses a
// dashboard such a row holds before it registers anything: the record an earlier build left owing its publish is reopened here with
// the root's port in a recording stand-in, once with the row holding its name and once without.
test('a record a managed declaration holds by id or name: its recovery registers nothing and sends no publish', async () => {
  const state = { made: new Map(), shown: new Set() };
  const restore = unmarkable();
  let first;
  try { first = await build({ state }); } finally { restore(); }
  assert.match(records(first.workspaceDir), /"pub":"owed"/);
  const answer = dashboardsOf({ state });
  const get = async (url) => (await answer({ method: 'GET', path: String(url).replace(/^https?:\/\/[^/]+/, '') })) || { status: 404, body: {} };
  const asked = {};
  for (const [name, holds] of [['held', true], ['not held', false]]) {
    const registered = [];
    const barrier = createPublicationBarrier();
    barrier.gateRequest(async () => { throw new Error('nothing reaches a wire here'); });
    const plain = openPlainDashboardPublication({
      workspaceDir: first.workspaceDir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_boards', solutionUniqueName: SOLUTION,
      barrier, dataverse: { get }, leaseOk: () => true, buildLease: {}, settle: { sleep: async () => {} }, warn: () => {}, markIncomplete: () => {},
      members: async () => new Set(), add: async () => {}, retained: (id, board) => holds && board === BOARD,
      ordinary: Object.freeze({ register: (sel, claim) => { registered.push(claim.dashboardId); }, publication: () => { throw new Error('not selected here'); }, dataverseOf: () => { throw new Error('not sent here'); } }),
    });
    await plain.recover([{ name: BOARD, tiles }], () => false);
    asked[name] = registered.length;
  }
  assert.deepEqual(asked, { held: 0, 'not held': 1 });
});

// The journal mints a claim only for a live record: a lease that ends as the record's hold is placed, just before the claim would
// be minted, has it register nothing (the reopened record, with the root's port in a recording stand-in, once ended and once not).
test('a record whose lease ends as its publish is held: no claim is minted and nothing registers', async () => {
  const state = { made: new Map(), shown: new Set() };
  const restore = unmarkable();
  let first;
  try { first = await build({ state }); } finally { restore(); }
  const answer = dashboardsOf({ state });
  const get = async (url) => (await answer({ method: 'GET', path: String(url).replace(/^https?:\/\/[^/]+/, '') })) || { status: 404, body: {} };
  const asked = {};
  for (const [name, ends] of [['ended', true], ['live', false]]) {
    const registered = [];
    let live = true;
    const barrier = createPublicationBarrier();
    barrier.gateRequest(async () => { throw new Error('nothing reaches a wire here'); });
    const hold = barrier.hold;
    barrier.hold = function held(token, ...rest) { if (ends && String(token).startsWith('dashboard-plain-publication:')) live = false; return hold.call(this, token, ...rest); };
    const plain = openPlainDashboardPublication({
      workspaceDir: first.workspaceDir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_boards', solutionUniqueName: SOLUTION,
      barrier, dataverse: { get }, leaseOk: () => live, buildLease: {}, settle: { sleep: async () => {} }, warn: () => {}, markIncomplete: () => {},
      members: async () => new Set(), add: async () => {}, retained: () => false,
      ordinary: Object.freeze({ register: (sel, claim) => { registered.push(claim.dashboardId); }, publication: () => { throw new Error('not selected here'); }, dataverseOf: () => { throw new Error('not sent here'); } }),
    });
    await plain.recover([{ name: BOARD, tiles }], () => false);
    asked[name] = registered.length;
  }
  assert.deepEqual(asked, { ended: 0, live: 1 });
});

// The binding groups the body is handed, their store's units with `unit(id)` beside its own: a dashboard binding whose root is `id`.
// The removed-declaration sweep observes it as the store would, then reads its root, which is present: the binding is kept.
const besides = (unit) => (groups) => {
  const store = Object.assign(Object.create(Object.getPrototypeOf(groups.store)), groups.store);
  store.snapshot = () => { const s = groups.store.snapshot(); return { ...s, units: () => [...s.units(), unit] }; };
  store.observeRetirement = (asked) => (asked.key === unit.key ? { observation: {} } : groups.store.observeRetirement(asked));
  return { ...groups, store };
};

// A dashboard binding that holds the record's id under another name is checked by id, whatever its state: one the spec still
// declares, and one settled and no longer declared (neither owes anything, so neither is a retained managed row).
test('a record whose id a declared or settled dashboard binding holds under another name: its recovery sends no publish', async () => {
  const kinds = [
    ['declared now', (id) => ({ family: 'dashboard', key: 'other', group: { root: { id }, originalDeclaration: { name: 'Other board' }, publication: { state: 'confirmed' } } }), [{ name: 'Other board', key: 'other', reconcile: 'declared', tiles }]],
    ['settled, no longer declared', (id) => ({ family: 'dashboard', key: 'retired', group: { root: { id }, originalDeclaration: { name: 'Retired board' }, publication: { state: 'confirmed' } } }), []],
  ];
  const { DECLARED_FEATURES } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
  for (const [name, unit, declared] of kinds) {
    const state = { made: new Map(), shown: new Set() };
    const restore = unmarkable();
    let first;
    try { first = await build({ state }); } finally { restore(); }
    const [id] = state.made.keys();
    const was = DECLARED_FEATURES.dashboards;
    DECLARED_FEATURES.dashboards = declared.length > 0;
    let again;
    try {
      again = await build({ state, workspaceDir: first.workspaceDir, dashboards: [{ name: BOARD, tiles }, ...declared], grouped: besides(unit(id)) });
    } finally { DECLARED_FEATURES.dashboards = was; }
    assert.equal(again.seen.filter((s) => isPublish(s) && s.body.includes(id)).length, 0, `${name}: no publish of the record's dashboard`);
    assert.match(failure(again), /a managed declaration holds its id/, `${name}: refused by id`);
    assert.match(records(first.workspaceDir), /"pub":"owed"/, `${name}: the record is kept, unmarked`);
  }
});
