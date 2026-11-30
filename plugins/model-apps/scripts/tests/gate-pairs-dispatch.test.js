'use strict'; // @test area=gates layer=root kind=transition
// Pairs of the dispatch facets (engine/gates/dispatch-facets.js): every scenario runs once on the ambient route the CLI
// uses today (the publication barrier's gate over the attempt send observer, scoped by AsyncLocalStorage) and once on the
// explicit gate run, bundled and run in a strict realm (helpers/gate-pairs-dispatch.js), and the two traces — every note
// of the store, every permit callback, every handoff and answer, in order — must be the same. Where the explicit route is
// stronger than the ambient one (a store that answers a promise, a callback that throws), the case says so, asserts the
// explicit behaviour and shows its negative control: the ambient trace, or the explicit side with the one line that
// carries the rule changed (MUTATIONS).

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./helpers/request-scope-scenarios.js');
const D = require('./helpers/gate-pairs-dispatch.js');
const G = require('./helpers/gate-pairs.js');

const R503 = Object.freeze({ statusCode: 503, headers: {}, body: '' });
const NOT_STARTED = Object.freeze({ statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'not found' } }) });
const ACCOUNT = { type: 'table', table: 'account' };
const CONTACT = { type: 'table', table: 'contact' };
const R401 = Object.freeze({ statusCode: 401, headers: {}, body: '' });
const R429 = Object.freeze({ statusCode: 429, headers: { 'retry-after': '0' }, body: '' });
// A service-protection 429 and a deadlock victim (final SQL number 1205) are the answers that prove a create did not
// run, so the client re-sends it after them; a 503 or a bare 429 may sit in front of a create that ran, and a form
// create is never re-sent after one (it is still the re-send vehicle of a publish, and of other writes).
const SP429 = Object.freeze({ statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) });
// A 429 carrying `code`, asking for a wait of `after` seconds.
const spRefusal = (code, after) => ({ statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': after }, body: JSON.stringify({ error: { code, message: 'Number of requests exceeded the limit.' } }) });
const DEADLOCK = Object.freeze({ statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }) });
const ROW = `${S.API}/accounts(${S.ROW_A})`;

// A call whose delivery to its caller is written to the trace (`delivered <label>`), so a note's place before it shows.
const tracked = (side, p, label) => D.outcome(Promise.resolve(p).then(
  (v) => { side.trace.push(`delivered ${label}`); return v; },
  (e) => { side.trace.push(`delivered ${label} (failed)`); throw e; },
));
// Wait, a turn at a time, until `seen(trace)` (bounded: a scenario that never gets there fails, it does not hang).
async function until(side, seen) {
  for (let i = 0; i < 200; i++) { if (seen(side.trace)) return; await S.tick(); }
  throw new Error(`gate dispatch pairs: never reached on the ${side.name} side`);
}
const handedOff = (path) => (t) => t.some((l) => l.startsWith('handoff ') && l.includes(path));
const at = (trace, line) => {
  const i = trace.findIndex((l) => l === line || l.startsWith(`${line} `));
  assert.ok(i >= 0, `the trace holds ${line}:\n${trace.join('\n')}`);
  return i;
};
const handoffs = (trace, path = '') => trace.filter((l) => l.startsWith('handoff ') && l.includes(path)).length;
// A change set of one request part (a `$batch` body), and a `$batch` of reads.
const batchOf = (method, path, body) => ['--batch_p', 'Content-Type: multipart/mixed; boundary=changeset_p', '', '--changeset_p', 'Content-Type: application/http',
  'Content-Transfer-Encoding: binary', 'Content-ID: 1', '', `${method} /api/data/v9.2/${path} HTTP/1.1`, 'Content-Type: application/json', '', JSON.stringify(body),
  '--changeset_p--', '--batch_p--', ''].join('\r\n');
const READS_BATCH = ['--batch_r', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', 'GET /api/data/v9.2/accounts HTTP/1.1', 'Accept: application/json', '',
  '--batch_r', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', 'GET /api/data/v9.2/contacts HTTP/1.1', 'Accept: application/json', '', '--batch_r--', ''].join('\r\n');
const postBatch = (raw, text, boundary) => raw.postRaw(`${S.API}/$batch`, text, { headers: { 'Content-Type': `multipart/mixed; boundary=${boundary}` } });
// A change set of several request parts: `[method, path, body]` each, Content-IDs 1, 2, …
const batchOfParts = (...parts) => ['--batch_p', 'Content-Type: multipart/mixed; boundary=changeset_p', '', ...parts.flatMap(([method, path, body], i) => ['--changeset_p',
  'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${i + 1}`, '', `${method} /api/data/v9.2/${path} HTTP/1.1`, 'Content-Type: application/json', '',
  JSON.stringify(body)]), '--changeset_p--', '--batch_p--', ''].join('\r\n');
// A second dashboard root and its create, for a receipt inside a receipt.
const ROOT_2 = '1b7c5e3a-1d2f-4a6b-9c8d-7e6f5a4b3c2d';
const FORM_2 = Object.freeze({ ...D.FORM, formid: ROOT_2 });

function same(p) {
  assert.equal(p.lookups, 0, 'the explicit side made no AsyncLocalStorage call and its realm recorded nothing');
  assert.deepEqual(p.explicit, p.ambient);
}

// ---- the scenarios (each answers what its side did; the trace is added by pairDispatch) ----

const SCENARIOS = {
  // dashboardReceipt: the exact create records its dispatch before it leaves and its complete answer before it is
  // delivered; the client's re-send after a deadlock victim is noted again with the same dispatch token and counted again.
  async 'receipt: dispatch before the send, answer before delivery, one token across a re-send'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' && n === 1 ? DEADLOCK : null) });
    const w = side.openWindow(store, 'attempt-1', 1);
    const out = await side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'));
    w.end();
    return { out };
  },
  // A failed acknowledgement keeps the store's error and delivers the real answer: the client sends nothing again, a later
  // create of the same scope is refused unsent, and the scope throws the store's error.
  async 'receipt: a failed answer save sends nothing again'(side) {
    const store = D.fakeStore(side.trace, { fail: { noteDashboardCreateAnswer: 'the receipt file is read-only' } });
    side.clients({ dataverse: null });
    const scope = await D.outcome(side.inReceipt(D.receiptOf(store), async (s) => {
      side.trace.push(`first ${await tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create')}`);
      side.trace.push(`again ${await tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create again')}`);
    }));
    return { scope };
  },
  // A refused dispatch note sends nothing (a local final 409); so does a refused window count of the receipt's create.
  async 'receipt: a failed dispatch note or window count sends nothing'(side) {
    side.clients({ dataverse: null });
    const one = D.fakeStore(side.trace, { fail: { noteDashboardCreateDispatch: 'the receipt is locked' } });
    const a = await D.outcome(side.inReceipt(D.receiptOf(one), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create')));
    const two = D.fakeStore(side.trace, { fail: { noteAttemptDispatch: 'the attempt moved on' } });
    const w = side.openWindow(two, 'attempt-2', 2);
    const b = await D.outcome(side.inReceipt(D.receiptOf(two, { token: 'attempt-2', sendEpoch: 2 }), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create')));
    w.end();
    return { a, b };
  },
  // Only the exact create is the receipt's: another body, a PATCH of the root and a $batch holding the create are counted
  // on the window as any mutation and receipt nothing; an answer naming another row acknowledges nothing.
  async 'receipt: only the exact create, only a complete answer naming the root'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' && n === 2 ? { statusCode: 204, headers: { 'odata-entityid': `${S.API}/systemforms(${S.ROW_B})` }, body: '' } : null) });
    const w = side.openWindow(store, 'attempt-1', 1);
    const out = await side.inReceipt(D.receiptOf(store), async (s) => [
      await tracked(side, s.raw.dataverse.post(D.FORMS, { ...D.FORM, name: 'Another' }), 'other body'),
      await tracked(side, s.raw.dataverse.patch(`${D.FORMS}(${D.ROOT})`, D.FORM), 'patch'),
      await tracked(side, postBatch(s.raw.dataverse, batchOf('POST', 'systemforms', D.FORM), 'batch_p'), 'batch'),
      await tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create answered for another row'),
    ]);
    w.end();
    return { out };
  },
  // A receipt issued for the digest of a body naming another formid: that body's create, its digest the receipt's, is not
  // the receipt's create (its formid is not the root) — counted on the window as any mutation, and nothing receipted.
  async 'receipt: the receipt\'s digest of another formid receipts nothing'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null });
    const w = side.openWindow(store, 'attempt-1', 1);
    const out = await side.inReceipt(D.receiptOf(store, { bodySha256: G.sha256Of(FORM_2) }), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, FORM_2), 'create of another formid'));
    w.end();
    return { out };
  },
  // The create's reply is held while another write of the run leaves and is answered and the window closes: its
  // acknowledgement is still recorded before its delivery, and the closed window records no not-started answer.
  async 'receipt: answer before delivery under a held reply'(side) {
    const store = D.fakeStore(side.trace);
    const reply = D.deferred();
    side.clients({ dataverse: (key) => (key === 'POST systemforms' ? reply.promise : null) });
    const w = side.openWindow(store, 'attempt-1', 1);
    const create = side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'));
    await until(side, handedOff('systemforms'));
    const other = await tracked(side, side.root().raw.dataverse.patch(ROW, { name: 'x' }), 'other');
    w.close();
    reply.resolve({ statusCode: 204, headers: {}, body: '' });
    const out = await create;
    w.end();
    return { out, other };
  },

  // The universal windows: every outer non-GET/HEAD request counts once on every open and trailing window (a $batch of
  // reads once, never its parts); reads pass uncounted; a closed (trailing) window still counts and records no not-started
  // answer; an ended one counts nothing.
  async 'windows: outer writes once on every open and trailing window, a reads-only $batch once'(side) {
    const store = D.fakeStore(side.trace);
    const raw = side.clients({ dataverse: (key) => (key === `PATCH accounts(${S.ROW_A})` ? NOT_STARTED : null) });
    const one = side.openWindow(store, 'w1', 1);
    const two = side.openWindow(store, 'w2', 1);
    const out = [];
    out.push(await tracked(side, raw.dataverse.get(`${S.API}/accounts`), 'read'));
    out.push(await tracked(side, postBatch(raw.dataverse, READS_BATCH, 'batch_r'), 'reads batch'));
    out.push(await tracked(side, raw.dataverse.patch(ROW, { name: 'a' }), 'not started'));
    two.close();
    out.push(await tracked(side, raw.dataverse.patch(ROW, { name: 'b' }), 'not started, w2 trailing'));
    out.push(await tracked(side, raw.dataverse.delete(`${S.API}/contacts(${S.ROW_B})`), 'delete'));
    one.end();
    out.push(await tracked(side, raw.dataverse.post(`${S.API}/contacts`, { name: 'c' }), 'only w2 trailing'));
    two.end();
    out.push(await tracked(side, raw.dataverse.post(`${S.API}/contacts`, { name: 'd' }), 'no window'));
    return { out };
  },
  // Two windows overlapping on one connection, ended in either order: each counts exactly the writes sent while it was
  // open or trailing.
  async 'windows: two overlapping windows on one connection, first ended first'(side) { return overlapping(side, ['w1', 'w2']); },
  async 'windows: two overlapping windows on one connection, last ended first'(side) { return overlapping(side, ['w2', 'w1']); },
  // A reply that comes after its window closed records no not-started answer; one sent before a window opened is not
  // counted there (counted only by the windows open at its send).
  async 'windows: a late not-started reply after close, and a window opened after the send'(side) {
    const store = D.fakeStore(side.trace);
    const reply = D.deferred();
    const raw = side.clients({ dataverse: (key) => (key === `PATCH accounts(${S.ROW_A})` ? reply.promise : null) });
    const one = side.openWindow(store, 'w1', 1);
    const sent = tracked(side, raw.dataverse.patch(ROW, { name: 'a' }), 'late');
    await until(side, handedOff('accounts'));
    one.close();
    const two = side.openWindow(store, 'w2', 1);
    reply.resolve(NOT_STARTED);
    const out = await sent;
    one.end();
    two.end();
    return { out };
  },
  // Every role of the run counts on the run's windows; the barrier screens every role's publish.
  async 'windows and holds: every client of the run'(side) {
    const store = D.fakeStore(side.trace);
    const raw = side.clients({ dataverse: null, commandState: null });
    side.barrier.hold('h-contact', [{ type: 'table', table: 'contact' }], [], 'a held contact');
    const w = side.openWindow(store, 'w1', 1);
    const out = [
      await tracked(side, raw.commandState.post(`${S.API}/contacts`, { name: 'x' }), 'command state write'),
      await tracked(side, raw.commandState.post(D.PUBLISH, D.publishOf(['account', 'contact'])), 'command state publish'),
    ];
    w.end();
    return { out };
  },

  // publishPermit: exactly one publish, its target set the permit's, one dispatch; the client's re-send after a 503 is a
  // second publish of the permit, answered "sent once" unsent; any later publish of the permit the same.
  async 'permit: one publish, one dispatch, a re-send answered sent once'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: (key, n) => (key === 'POST PublishXml' && n === 1 ? R503 : null) });
    side.barrier.hold('p1', [ACCOUNT], [], 'its own hold');
    const w = side.openWindow(store, 'w1', 1);
    const out = await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), async (s) => [
      await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish'),
      await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish again'),
    ]);
    w.end();
    return { out };
  },
  // A publish whose target set is not the permit's is refused whole, unsent — a superset, a $batch, a publish of all —
  // and the refusal is sticky: the exact publish after it is refused too; onRefused is told once.
  async 'permit: a target mismatch is refused whole and sticky'(side) {
    side.clients({ dataverse: null });
    const out = await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), async (s) => [
      await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account', 'contact'])), 'superset'),
      await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'exact after'),
      await tracked(side, postBatch(s.raw.dataverse, batchOf('POST', 'PublishXml', D.publishOf(['account'])), 'batch_p'), 'batch'),
      await tracked(side, s.raw.dataverse.post(`${S.API}/PublishAllXml`, {}), 'all'),
    ]);
    return { out };
  },
  // Something else withholds the permit's scope: the publish is not sent at all (not half of it), onWithheld is told and
  // onDispatch never runs. The permit's own hold does not withhold it.
  async 'permit: withheld by another hold, passed by its own'(side) {
    side.clients({ dataverse: null });
    side.barrier.hold('p1', [ACCOUNT], [], 'its own hold');
    const own = await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'own hold only'));
    side.barrier.hold('other', [ACCOUNT], [], 'another attempt');
    const other = await side.inPermit(D.permitOf(side.trace, 'p2', ACCOUNT), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'withheld'));
    return { own, other, withheld: side.barrier.withheld() };
  },
  // The ordinary holds screen every publish outside a permit, as today: a PublishXml is trimmed of what is withheld
  // (today's partial screen of an unpermitted publish) or answered 204 when nothing is left; a $batch publishing a
  // withheld table and a publish of everything are not sent.
  async 'holds: every unpermitted publish screened, the partial trim included'(side) {
    side.clients({ dataverse: null });
    const raw = side.root().raw;
    side.barrier.hold('h1', [{ type: 'table', table: 'contact' }, { type: 'dashboard', id: D.DASHBOARD }], [], 'a held attempt');
    const out = [
      await tracked(side, raw.dataverse.post(D.PUBLISH, D.publishOf(['account', 'contact'], [D.DASHBOARD])), 'trimmed'),
      await tracked(side, raw.dataverse.post(D.PUBLISH, D.publishOf(['contact'])), 'nothing left'),
      await tracked(side, postBatch(raw.dataverse, batchOf('POST', 'PublishXml', D.publishOf(['contact'])), 'batch_p'), 'held batch'),
      await tracked(side, raw.dataverse.post(`${S.API}/PublishAllXml`, {}), 'all'),
      await tracked(side, raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'not held'),
    ];
    return { out, withheld: side.barrier.withheld() };
  },
  // A create pin screens every write, a permitted publish naming the pinned row included: the pin's 409 comes first and
  // the permit's dispatch never runs.
  async 'pins: a permitted publish naming a pinned row is stopped before the permit'(side) {
    side.clients({ dataverse: null });
    const pin = side.barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id: D.DASHBOARD, matches: () => true });
    const scope = { type: 'dashboard', id: D.DASHBOARD };
    side.barrier.hold('p1', [scope], [], 'its own hold');
    const out = await side.inPermit(D.permitOf(side.trace, 'p1', scope), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf([], [D.DASHBOARD])), 'publish'));
    pin.release();
    return { out, refused: pin.refused };
  },
  // A receipt inside a permit: each facet judges its own requests only (the reverse nesting is the next scenario).
  async 'nested: a receipt inside a permit'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null });
    const w = side.openWindow(store, 'w1', 1);
    const out = await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), (p) => side.inReceipt(D.receiptOf(store), async (r) => [
      await tracked(side, r.raw.dataverse.post(D.FORMS, D.FORM), 'create'),
      await tracked(side, r.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish'),
    ], p));
    w.end();
    return { out };
  },

  // A $batch of two publishes of the permit's own scope, sent FIRST on a fresh permit: refused whole (a change set
  // cannot be shown to publish only that scope), onRefused told once, and the exact publish after it refused too.
  async 'permit: a two-publish $batch first on a fresh permit is refused whole and sticky'(side) {
    side.clients({ dataverse: null });
    side.barrier.hold('p1', [ACCOUNT], [], 'its own hold');
    const two = batchOfParts(['POST', 'PublishXml', D.publishOf(['account'])], ['POST', 'PublishXml', D.publishOf(['account'])]);
    const out = await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT, { onRefused: () => side.trace.push('permit refused') }), async (s) => [
      await tracked(side, postBatch(s.raw.dataverse, two, 'batch_p'), 'two-publish batch'),
      await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'exact after'),
    ]);
    return { out };
  },
  // A permit inside a receipt (the reverse of the nesting above): the receipt's create through the permit's view is
  // receipted, and the permit's publish through it is the permit's.
  async 'nested: a permit inside a receipt'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null });
    const w = side.openWindow(store, 'w1', 1);
    const out = await side.inReceipt(D.receiptOf(store), (r) => side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), async (p) => [
      await tracked(side, p.raw.dataverse.post(D.FORMS, D.FORM), 'create'),
      await tracked(side, p.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish'),
    ], r));
    w.end();
    return { out };
  },
  // Shadowing: a permit inside a permit. Through the inner view the inner permit is the only one — its own publish
  // leaves, and a publish of the outer permit's scope is a second publish of the inner one, answered "sent once"; the
  // outer permit, through its own view after the inner one ended, still publishes its scope once.
  async 'shadowing: a permit inside a permit'(side) {
    side.clients({ dataverse: null });
    side.barrier.hold('p1', [ACCOUNT], [], 'its own hold');
    side.barrier.hold('p2', [CONTACT], [], 'its own hold');
    const out = await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), async (outer) => [
      ...(await side.inPermit(D.permitOf(side.trace, 'p2', CONTACT), async (inner) => [
        await tracked(side, inner.raw.dataverse.post(D.PUBLISH, D.publishOf(['contact'])), 'inner own'),
        await tracked(side, inner.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'outer scope through inner'),
      ], outer)),
      await tracked(side, outer.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'outer own'),
    ]);
    return { out };
  },
  // Shadowing: a receipt inside a receipt (another root, another store). Through the inner view only the inner
  // receipt's create is receipted; the outer receipt's exact create sent through it is an ordinary create.
  async 'shadowing: a receipt inside a receipt'(side) {
    const store = D.fakeStore(side.trace);
    const innerStore = D.fakeStore(side.trace);
    side.clients({ dataverse: null });
    const w = side.openWindow(store, 'w1', 1);
    const out = await side.inReceipt(D.receiptOf(store), (outer) => side.inReceipt(D.receiptOf(innerStore, { token: 'attempt-2', rootId: ROOT_2, bodySha256: G.sha256Of(FORM_2) }), async (r) => [
      await tracked(side, r.raw.dataverse.post(D.FORMS, FORM_2), 'inner create'),
      await tracked(side, r.raw.dataverse.post(D.FORMS, D.FORM), 'outer create through inner'),
    ], outer));
    w.end();
    return { out };
  },

  // Retries the client makes on its own: a 401 (a fresh token) and a service-protection 429 re-send of the exact create
  // are each noted on the receipt with the one dispatch token and counted on the window; the 429, a refusal to start the
  // receipt's own create, is also its not-started answer, and the 401 is not.
  async 'retries: a receipt create re-sent after a 401 and a service-protection 429'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' ? ({ 1: R401, 2: SP429 }[n] || null) : null) });
    const w = side.openWindow(store, 'attempt-1', 1);
    const out = await side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'));
    w.end();
    return { out };
  },
  // A service protection 429 (each of its three codes, in any case) to the receipt's own create did not start it: noted on
  // the receipt's own window (attempt-1 at epoch 1) once per refusal, before the client's wait and re-send, and never on a
  // sibling's open window (w2); the client's fourth send is answered as made.
  async 'refusals: a receipt create refused by each service protection code'(side) {
    const store = D.fakeStore(side.trace);
    const answers = { 1: spRefusal('0x80072322', '0'), 2: spRefusal('0x80072321', '0'), 3: spRefusal('0X80072326', '0') };
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' ? answers[n] || null : null) });
    const own = side.openWindow(store, 'attempt-1', 1);
    const sibling = side.openWindow(store, 'w2', 1);
    const out = await side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'));
    own.end();
    sibling.end();
    return { out };
  },
  // No other 429 is a not-started answer: an HTML 429 or the customization lock's code to the receipt's create, a
  // service protection 429 to a conditional create of the same body, or to a plain write.
  async 'refusals: a 429 that is not a service protection refusal of the receipt\'s own create'(side) {
    const store = D.fakeStore(side.trace);
    const html = { statusCode: 429, headers: { 'content-type': 'text/html' }, body: '<html><body>Too Many Requests</body></html>' };
    const answers = { 1: html, 2: spRefusal('0x80071151', '0'), 3: spRefusal('0x80072322', '0') };
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' ? answers[n] || null : key === 'POST accounts' && n === 1 ? spRefusal('0x80072322', '0') : null) });
    const w = side.openWindow(store, 'attempt-1', 1);
    const out = await side.inReceipt(D.receiptOf(store), async (s) => [
      await tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'html'),
      await tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'lock'),
      await tracked(side, s.raw.dataverse.postRaw(D.FORMS, JSON.stringify(D.FORM), { headers: { 'Content-Type': 'application/json', 'If-None-Match': '*' } }), 'conditional'),
      await tracked(side, s.raw.dataverse.post(`${S.API}/accounts`, { name: 'a' }), 'plain'),
    ]);
    w.end();
    return { out };
  },
  // A refusal of the receipt's create read while only a later epoch of its attempt is open (a reply to an earlier epoch's send):
  // no window of the receipt's own epoch saw it leave, so nothing is noted.
  async 'refusals: a receipt create refused while only a later epoch of its attempt is open'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' && n === 1 ? spRefusal('0x80072322', '0') : null) });
    const w = side.openWindow(store, 'attempt-1', 2);
    const out = await side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'));
    w.end();
    return { out };
  },
  // A bare 429 (no service-protection code) may sit in front of a create that ran: delivered as it is, sent once.
  async 'retries: a receipt create answered a bare 429 is not re-sent'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' && n === 1 ? R429 : null) });
    const w = side.openWindow(store, 'attempt-1', 1);
    const out = await side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'));
    w.end();
    return { out };
  },
  // A permitted publish is never sent twice: after a 401 (a fresh token) the client's re-send is a second publish of the
  // permit, answered "sent once" unsent, as today, so the publication is not made in this attempt; a 429 that is not a
  // service-protection refusal is delivered as it is (the client re-sends a publish only after a service-protection 429
  // or a deadlock victim, and that re-send is answered "sent once" too: the backoff pairs below).
  async 'retries: a permitted publish answered 401 or 429 is not re-sent'(side) {
    side.clients({ dataverse: (key, n) => (key === 'POST PublishXml' ? ({ 1: R401, 2: R429 }[n] || null) : null) });
    side.barrier.hold('p1', [ACCOUNT], [], 'its own hold');
    side.barrier.hold('p2', [CONTACT], [], 'its own hold');
    const out = [
      await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), '401')),
      await side.inPermit(D.permitOf(side.trace, 'p2', CONTACT), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['contact'])), '429')),
    ];
    return { out };
  },
  // Two permits side by side on one connection, each publish's reply held while the other leaves, answered in either
  // order: each passes its own hold only, dispatches once and leaves once (the permit's exception is set and reset
  // around its own screen, never live across a held send).
  async 'permits side by side on one connection, first answered first'(side) { return siblingPermits(side, ['a', 'b']); },
  async 'permits side by side on one connection, last answered first'(side) { return siblingPermits(side, ['b', 'a']); },
};

async function siblingPermits(side, order) {
  const replies = { a: D.deferred(), b: D.deferred() };
  side.clients({ dataverse: (key, n) => (key === 'POST PublishXml' ? (n === 1 ? replies.a.promise : replies.b.promise) : null) });
  side.barrier.hold('pa', [ACCOUNT], [], 'a hold');
  side.barrier.hold('pb', [CONTACT], [], 'b hold');
  const a = side.inPermit(D.permitOf(side.trace, 'pa', ACCOUNT), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'a'));
  await until(side, (t) => handoffs(t, 'PublishXml') === 1);
  const b = side.inPermit(D.permitOf(side.trace, 'pb', CONTACT), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['contact'])), 'b'));
  await until(side, (t) => handoffs(t, 'PublishXml') === 2);
  replies[order[0]].resolve({ statusCode: 204, headers: {}, body: '' });
  await until(side, (t) => t.includes(`delivered ${order[0]}`));
  replies[order[1]].resolve({ statusCode: 204, headers: {}, body: '' });
  return { a: await a, b: await b, withheld: side.barrier.withheld() };
}

async function overlapping(side, order) {
  const store = D.fakeStore(side.trace);
  const raw = side.clients({ dataverse: null });
  const ws = { w1: side.openWindow(store, 'w1', 1) };
  const out = [await tracked(side, raw.dataverse.post(`${S.API}/contacts`, { n: 1 }), 'w1 only')];
  ws.w2 = side.openWindow(store, 'w2', 1);
  out.push(await tracked(side, raw.dataverse.post(`${S.API}/contacts`, { n: 2 }), 'both'));
  ws[order[0]].end();
  out.push(await tracked(side, raw.dataverse.post(`${S.API}/contacts`, { n: 3 }), `${order[1]} only`));
  ws[order[1]].end();
  out.push(await tracked(side, raw.dataverse.post(`${S.API}/contacts`, { n: 4 }), 'none'));
  return { out };
}

// ---- scenarios where the explicit route deliberately differs from today's (each test pins both sides) ----

// The second connection's service records the origin each request reached it at: its own (D.originOf('other')), not the
// first connection's, so a refusal of it on the explicit side is the connection's binding, not a request to another host.
const originSeen = (side) => (key, n, req) => { side.trace.push(`origin ${new URL(req.url).origin}`); return null; };
// The receipt's exact create, its first answer `reply()` (a fresh reply on each side).
const createAnswered = (reply) => async (side) => {
  const store = D.fakeStore(side.trace);
  side.clients({ dataverse: (key, n) => (key === 'POST systemforms' && n === 1 ? reply() : null) });
  return { out: await D.outcome(side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'))) };
};
const DIFFERS = {
  // The receipt's exact create through another connection of the run (two connections, one receipt for `dataverse`).
  async 'audience: the receipt\'s create through another connection'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null, other: originSeen(side) });
    let out = null;
    const scope = await D.outcome(side.inReceipt(D.receiptOf(store), async (s) => { out = await tracked(side, s.raw.other.post(D.at('other', D.FORMS), D.FORM), 'create elsewhere'); }));
    return { out, scope };
  },
  // The receipt's exact create through a percent-spelled target (`system%66orms`, `systemforms` once decoded), and the same
  // create through the canonical target.
  async 'receipt: the create through a percent-spelled target'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null });
    return { out: await side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(`${S.API}/system%66orms`, D.FORM), 'create')) };
  },
  async 'receipt: the create through the canonical target'(side) {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null });
    return { out: await D.outcome(side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'))) };
  },
  // The receipt's exact create answered with an empty object and no row id (200 or 201) — a reply the service is not
  // documented to give — and two controls: a reply naming the row, and the empty 204 the service documents.
  'receipt: the create answered 200 with an empty object and no row id': createAnswered(() => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{}' })),
  'receipt: the create answered 201 with an empty object and no row id': createAnswered(() => ({ statusCode: 201, headers: { 'content-type': 'application/json' }, body: '{}' })),
  'receipt: the create answered with a reply naming its row': createAnswered(() => ({ statusCode: 204, headers: { 'odata-entityid': `${D.FORMS}(${D.ROOT})` }, body: '' })),
  'receipt: the create answered an empty 204': createAnswered(() => ({ statusCode: 204, headers: {}, body: '' })),
  // The permit's exact publish through another connection of the run.
  async 'audience: the permit\'s publish through another connection'(side) {
    side.clients({ dataverse: null, other: originSeen(side) });
    let out = null;
    const scope = await D.outcome(side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), async (s) => { out = await tracked(side, s.raw.other.post(D.at('other', D.PUBLISH), D.publishOf(['account'])), 'publish elsewhere'); }));
    return { out, scope };
  },
  // onDispatch refusing stops the publish unsent; the client's failure is caught by the permit's function.
  async 'permit: onDispatch refusing sends nothing'(side) {
    side.clients({ dataverse: null });
    let out = null;
    const scope = await D.outcome(side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT, { throwOnDispatch: 'the outcome store is locked' }), async (s) => { out = await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish'); }));
    return { out, scope };
  },
  // A throwing onDispatch: an ambiguous mark (its journal may hold the dispatch). Both routes keep the permit spent and
  // answer the second publish "sent once", unsent.
  async 'permit: a throwing onDispatch spends the permit'(side) {
    side.clients({ dataverse: null });
    const out = [];
    // Its journal write fails once (a timeout: whether it landed is not known), then works.
    let marks = 0;
    const permit = { ...D.permitOf(side.trace, 'p1', ACCOUNT), onDispatch: () => { side.trace.push('permit dispatch'); marks += 1; if (marks === 1) throw new Error('the journal write timed out'); } };
    const scope = await D.outcome(side.inPermit(permit, async (s) => {
      out.push(await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish'));
      out.push(await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish again'));
    }));
    return { out, scope };
  },
};

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  test(`gate dispatch pairs: ${name} — parity`, async () => {
    same(await D.pairDispatch(scenario));
  });
}

// ---- what the pairs above pin, read off the ambient trace (the same on both sides, by parity) ----

test('gate dispatch pairs: the receipt is recorded before the send and acknowledged before delivery, with one dispatch token across the re-send', async () => {
  const { ambient: { trace } } = await D.pairDispatch(SCENARIOS['receipt: dispatch before the send, answer before delivery, one token across a re-send']);
  assert.ok(at(trace, 'note receipt-dispatch attempt-1') < trace.findIndex((l) => l.startsWith('handoff POST')));
  assert.equal(trace.filter((l) => l === 'note receipt-dispatch attempt-1').length, 2, 'the re-send is noted again');
  assert.equal(trace.filter((l) => l === 'note dispatch attempt-1').length, 2, 'and counted again: the observer sees raw re-sends');
  assert.equal(handoffs(trace, 'systemforms'), 2);
  assert.ok(at(trace, 'note receipt-answer attempt-1 dt-1') < at(trace, 'delivered create'));
  const held = await D.pairDispatch(SCENARIOS['receipt: answer before delivery under a held reply']);
  assert.ok(at(held.ambient.trace, 'delivered other') < at(held.ambient.trace, 'note receipt-answer attempt-1 dt-1'));
  assert.ok(at(held.ambient.trace, 'note receipt-answer attempt-1 dt-1') < at(held.ambient.trace, 'delivered create'));
  assert.ok(!held.ambient.trace.includes('note not-started attempt-1'));
});

test('gate dispatch pairs: a service protection 429 to a receipt\'s own create is noted not started on its own window, once per refusal and before the re-send; no other 429 is', async () => {
  const refused = await D.pairDispatch(SCENARIOS['refusals: a receipt create refused by each service protection code']);
  same(refused);
  const t = refused.ambient.trace;
  assert.equal(handoffs(t, 'systemforms'), 4);
  const notes = t.map((l, i) => [l, i]).filter(([l]) => l.startsWith('note not-started'));
  assert.deepEqual(notes.map(([l]) => l), ['note not-started attempt-1', 'note not-started attempt-1', 'note not-started attempt-1'], t.join('\n'));
  const sends = t.map((l, i) => [l, i]).filter(([l]) => l.startsWith('handoff POST')).map(([, i]) => i);
  assert.ok(notes.every(([, i], k) => i > sends[k] && i < sends[k + 1]), t.join('\n'));
  assert.deepEqual(t.filter((l) => l.startsWith('note receipt-answer')), ['note receipt-answer attempt-1 dt-1']);
  assert.equal(refused.ambient.out, '204');
  const other = await D.pairDispatch(SCENARIOS['refusals: a 429 that is not a service protection refusal of the receipt\'s own create']);
  same(other);
  assert.equal(handoffs(other.ambient.trace, 'systemforms'), 4, 'the conditional create is re-sent after its service protection 429');
  assert.equal(handoffs(other.ambient.trace, 'accounts'), 2);
  assert.deepEqual(other.ambient.trace.filter((l) => l.startsWith('note not-started')), [], other.ambient.trace.join('\n'));
  const late = await D.pairDispatch(SCENARIOS['refusals: a receipt create refused while only a later epoch of its attempt is open']);
  same(late);
  assert.equal(handoffs(late.ambient.trace, 'systemforms'), 2);
  assert.deepEqual(late.ambient.trace.filter((l) => l.startsWith('note not-started')), [], late.ambient.trace.join('\n'));
});

test('a receipt create\'s 429 is read as not started, by the gate and by the ambient reader alike, only when complete, service-protection coded, unconditional and the receipt\'s own', () => {
  const RE = require('../../engine/gates/receipt-evidence.js');
  const { notStartedAnswer } = require('../lib/managed-feature-contract.js');
  const spec = { rootId: D.ROOT, bodySha256: G.sha256Of(D.FORM) };
  const create = (over = {}) => ({ method: 'POST', url: D.FORMS, headers: { 'content-type': 'application/json' }, body: JSON.stringify(D.FORM), ...over });
  const readers = (req, res, s = spec) => [RE.notStartedEvidence(req, res, s), notStartedAnswer(req, res, s)];
  for (const code of ['0x80072322', '0x80072321', '0x80072326', '0X80072326']) assert.deepEqual(readers(create(), spRefusal(code, '3600')), [true, true], code);
  assert.deepEqual(readers(create(), { ...spRefusal('0x80072322', '1'), body: Buffer.from(spRefusal('0x80072322', '1').body) }), [true, true], 'a body of bytes');
  for (const [label, req, res, s] of [
    ['no receipt', create(), spRefusal('0x80072322', '0'), null],
    ['a bare 429', create(), { statusCode: 429, headers: {}, body: '' }],
    ['an HTML 429', create(), { statusCode: 429, headers: { 'content-type': 'text/html' }, body: '<html/>' }],
    ['the customization lock', create(), spRefusal('0x80071151', '0')],
    ['a cut-off 429', create(), { ...spRefusal('0x80072322', '0'), incompleteResponse: true }],
    ['a 429 failed in transport', create(), { ...spRefusal('0x80072322', '0'), error: 'socket hang up' }],
    ['a 503 with the code', create(), { ...spRefusal('0x80072322', '0'), statusCode: 503 }],
    ['If-Match', create({ headers: { 'If-Match': '*' } }), spRefusal('0x80072322', '0')],
    ['If-None-Match', create({ headers: { 'if-none-match': '*' } }), spRefusal('0x80072322', '0')],
    ['a GET', create({ method: 'GET', body: '' }), spRefusal('0x80072322', '0')],
    ['a PATCH of the row', create({ method: 'PATCH', url: `${D.FORMS}(${D.ROOT})` }), spRefusal('0x80072322', '0')],
    ['another body', create({ body: JSON.stringify({ ...D.FORM, name: 'Another' }) }), spRefusal('0x80072322', '0')],
    ['another root', create(), spRefusal('0x80072322', '0'), { ...spec, rootId: ROOT_2 }],
    ['a $batch', create({ url: `${S.API}/$batch` }), spRefusal('0x80072322', '0')],
  ]) assert.deepEqual(readers(req, res, s), [false, false], label);
});

test('gate dispatch pairs: a failed receipt save never causes another send; a failed dispatch note sends nothing', async () => {
  const save = await D.pairDispatch(SCENARIOS['receipt: a failed answer save sends nothing again']);
  assert.equal(handoffs(save.ambient.trace, 'systemforms'), 1);
  assert.ok(save.ambient.trace.includes('first 204'));
  assert.match(save.ambient.trace.find((l) => l.startsWith('again ')), /409.*an earlier write of its create receipt failed/);
  assert.match(save.ambient.scope, /the receipt file is read-only/);
  const note = await D.pairDispatch(SCENARIOS['receipt: a failed dispatch note or window count sends nothing']);
  assert.equal(handoffs(note.ambient.trace), 0);
  assert.match(note.ambient.a, /the receipt is locked/);
  assert.match(note.ambient.b, /the attempt moved on/);
});

test('gate dispatch pairs: windows — a reads-only $batch counts once, trailing windows count and record no not-started answer', async () => {
  const { ambient: { trace } } = await D.pairDispatch(SCENARIOS['windows: outer writes once on every open and trailing window, a reads-only $batch once']);
  const between = (from, to) => trace.slice(at(trace, from) + 1, at(trace, to)).filter((l) => l.startsWith('note '));
  assert.deepEqual(between('delivered read', 'delivered reads batch'), ['note dispatch w1', 'note dispatch w2']);
  assert.deepEqual(between('delivered reads batch', 'delivered not started'), ['note dispatch w1', 'note dispatch w2', 'note not-started w1', 'note not-started w2']);
  assert.deepEqual(between('delivered not started', 'delivered not started, w2 trailing'), ['note dispatch w1', 'note dispatch w2', 'note not-started w1']);
  assert.deepEqual(between('delivered delete', 'delivered only w2 trailing'), ['note dispatch w2']);
  assert.deepEqual(between('delivered only w2 trailing', 'delivered no window'), []);
});

test('gate dispatch pairs: retries — every re-send of a receipt create noted with one token and counted; a permitted publish is not re-sent; sibling permits pass their own holds only', async () => {
  const create = (await D.pairDispatch(SCENARIOS['retries: a receipt create re-sent after a 401 and a service-protection 429'])).ambient;
  assert.equal(handoffs(create.trace, 'systemforms'), 3);
  assert.equal(create.trace.filter((l) => l === 'note receipt-dispatch attempt-1').length, 3);
  assert.equal(create.trace.filter((l) => l === 'note dispatch attempt-1').length, 3);
  assert.deepEqual(create.trace.filter((l) => l.startsWith('note receipt-answer')), ['note receipt-answer attempt-1 dt-1']);
  assert.deepEqual(create.trace.filter((l) => l.startsWith('note not-started')), ['note not-started attempt-1'], 'the service protection 429 is a not-started answer of the receipt; the 401 is not');
  const bare = await D.pairDispatch(SCENARIOS['retries: a receipt create answered a bare 429 is not re-sent']);
  same(bare);
  assert.equal(handoffs(bare.ambient.trace, 'systemforms'), 1, 'a create answered a bare 429 is sent once');
  assert.equal(bare.ambient.out, '429', 'the bare 429 is delivered as it is');
  const publish = (await D.pairDispatch(SCENARIOS['retries: a permitted publish answered 401 or 429 is not re-sent'])).ambient;
  assert.equal(handoffs(publish.trace, 'PublishXml'), 2);
  assert.equal(publish.trace.filter((l) => l === 'permit dispatch').length, 2);
  assert.match(publish.out[0], /^409: a second publish request of the managed publication of account was not sent: it is sent once/);
  assert.equal(publish.out[1], '429', 'the client does not re-send a publish answered a 429 that is not a service-protection refusal: the answer is delivered');
  for (const order of ['first answered first', 'last answered first']) {
    const s = (await D.pairDispatch(SCENARIOS[`permits side by side on one connection, ${order}`])).ambient;
    assert.equal(handoffs(s.trace, 'PublishXml'), 2, order);
    assert.equal(s.trace.filter((l) => l === 'permit dispatch').length, 2, order);
    assert.ok(!s.trace.includes('permit withheld'), order);
    assert.deepEqual([s.a, s.b], ['204', '204'], order);
  }
});

test('gate dispatch pairs: permits — one dispatch, sticky whole refusals, and today\'s partial trim of an unpermitted publish', async () => {
  const once = (await D.pairDispatch(SCENARIOS['permit: one publish, one dispatch, a re-send answered sent once'])).ambient;
  assert.equal(once.trace.filter((l) => l === 'permit dispatch').length, 1);
  assert.equal(handoffs(once.trace, 'PublishXml'), 1);
  assert.match(once.out[1], /409.*sent once/);
  const sticky = (await D.pairDispatch(SCENARIOS['permit: a target mismatch is refused whole and sticky'])).ambient;
  assert.equal(handoffs(sticky.trace), 0);
  assert.equal(sticky.trace.filter((l) => l === 'permit refused').length, 1);
  assert.ok(sticky.out.every((o) => /^409/.test(o)), sticky.out.join('\n'));
  assert.match(sticky.out[0], /managed publication of account was not sent: it names account, contact/);
  assert.match(sticky.out[1], /managed publication of account was not sent: it cannot be shown to publish only that scope/, 'sticky: the exact publish after a refusal is refused too');
  const trim = (await D.pairDispatch(SCENARIOS['holds: every unpermitted publish screened, the partial trim included'])).ambient;
  const sent = trim.trace.filter((l) => l.startsWith('handoff POST'));
  assert.equal(sent.length, 2, 'the trimmed publish and the one naming nothing held');
  assert.ok(sent[0].includes('<entity>account</entity>') && !sent[0].includes('contact') && !sent[0].includes(D.DASHBOARD), sent[0]);
  assert.match(trim.out[1], /^204/, 'a publish of nothing left is answered 204 locally');
});

test('gate dispatch pairs: matrix rows — a two-publish $batch first, a permit inside a receipt, and the same facet shadowing itself', async () => {
  const batch = (await D.pairDispatch(SCENARIOS['permit: a two-publish $batch first on a fresh permit is refused whole and sticky'])).ambient;
  assert.equal(handoffs(batch.trace), 0, batch.trace.join('\n'));
  assert.equal(batch.trace.filter((l) => l === 'permit refused').length, 1);
  assert.ok(!batch.trace.includes('permit dispatch'));
  assert.match(batch.out[1], /^409: .*cannot be shown to publish only that scope/);
  const nested = (await D.pairDispatch(SCENARIOS['nested: a permit inside a receipt'])).ambient;
  assert.deepEqual(nested.out, ['204', '204']);
  assert.ok(nested.trace.includes('note receipt-answer attempt-1 dt-1') && nested.trace.includes('permit dispatch'), nested.trace.join('\n'));
  const permits = (await D.pairDispatch(SCENARIOS['shadowing: a permit inside a permit'])).ambient;
  assert.equal(permits.out[0], '204');
  assert.match(permits.out[1], /^409: a second publish request of the managed publication of contact was not sent: it is sent once/);
  assert.equal(permits.out[2], '204');
  assert.equal(permits.trace.filter((l) => l === 'permit dispatch').length, 2);
  const receipts = (await D.pairDispatch(SCENARIOS['shadowing: a receipt inside a receipt'])).ambient;
  assert.deepEqual(receipts.out, ['204', '204']);
  assert.deepEqual(receipts.trace.filter((l) => l.startsWith('note receipt-')), ['note receipt-dispatch attempt-2', 'note receipt-answer attempt-2 dt-1'], receipts.trace.join('\n'));
});

// ---- barrier differential: the explicit route's port against the ambient gate, request by request ----

// publishScreen answers the publication screen gateRequest makes, and the permit answers moved to
// engine/gates/publication-answers.js are the ones permitted answered: two barriers holding alike, one asked through
// gateRequest (the ambient route) and one through publishScreen().screen, must hand the transport the same request
// (trimmed alike) or answer the same local answer, and record the same withheld scopes.
test('barrier differential: publishScreen screens exactly what gateRequest screens, with the same answers and withheld records', async () => {
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
  const json = (o) => JSON.stringify(o);
  const post = (path, body) => ({ method: 'POST', url: `${S.API}/${path}`, headers: { 'content-type': 'application/json' }, body });
  const corpus = [
    post('PublishXml', json(D.publishOf(['account', 'contact']))),
    post('PublishXml', json(D.publishOf(['contact']))),
    post('PublishXml', json(D.publishOf(['account']))),
    post('PublishXml', json(D.publishOf(['account'], [D.DASHBOARD]))),
    post('PublishXml', json(D.publishOf([], [D.DASHBOARD]))),
    post('PublishXml', '{not json'),
    post('PublishXml', json({ other: 1 })),
    post('Microsoft.Dynamics.CRM.PublishAllXml', '{}'),
    { ...post('$batch', batchOf('POST', 'PublishXml', D.publishOf(['contact']))), headers: { 'content-type': 'multipart/mixed; boundary=batch_p' } },
    { ...post('$batch', batchOf('POST', 'PublishAllXml', {})), headers: { 'content-type': 'multipart/mixed; boundary=batch_p' } },
    { ...post('$batch', batchOf('POST', 'accounts', { name: 'x' })), headers: { 'content-type': 'multipart/mixed; boundary=batch_p' } },
    post('accounts', json({ name: 'x' })),
    { method: 'GET', url: `${S.API}/accounts`, headers: {} },
  ];
  const states = [
    [],
    [[{ type: 'table', table: 'contact' }]],
    [[{ type: 'dashboard', id: D.DASHBOARD }]],
    [[ACCOUNT, { type: 'table', table: 'contact' }], [{ type: 'dashboard', id: D.DASHBOARD }]],
  ];
  for (const holds of states) {
    const side = (ask) => {
      const barrier = createPublicationBarrier();
      holds.forEach((scopes, i) => barrier.hold(`h${i}`, scopes, [], `held ${i}`));
      const sent = [];
      const transport = (req) => { sent.push(req); return Promise.resolve({ statusCode: 299, headers: {}, body: 'sent' }); };
      return { barrier, sent, transport, ask: ask(barrier, transport) };
    };
    const ambient = side((b, transport) => b.gateRequest(transport));
    const explicit = side((b, transport) => {
      const port = b.publishScreen();
      return (req) => { const s = port.screen(req); return s.answer ? Promise.resolve(s.answer) : transport(s.req); };
    });
    for (const req of corpus) {
      const label = `${holds.length} hold(s): ${req.method} ${req.url.slice(S.API.length)} ${String(req.body).slice(0, 60)}`;
      assert.deepEqual(await explicit.ask({ ...req }), await ambient.ask({ ...req }), label);
    }
    assert.deepEqual(explicit.sent, ambient.sent, `${holds.length} hold(s): what reached the transport`);
    assert.deepEqual(explicit.barrier.withheld(), ambient.barrier.withheld(), `${holds.length} hold(s): the withheld records`);
    if (holds.length) assert.ok(ambient.sent.length < corpus.length, 'the corpus meets the holds (a screen that lets everything through fails here)');
  }
  // The permit answers: the texts permitted answers on the ambient route are the port's.
  const port = createPublicationBarrier().publishScreen();
  const ambientPermit = async (holds, permitScope, bodies) => {
    const barrier = createPublicationBarrier();
    holds.forEach(([token, scopes]) => barrier.hold(token, scopes, [], token));
    const gate = barrier.gateRequest(() => Promise.resolve({ statusCode: 204, headers: {}, body: '' }));
    const out = [];
    await barrier.withSendPermit({ token: 'p1', scope: permitScope, onDispatch: () => {} }, async () => {
      for (const b of bodies) out.push(await gate(post('PublishXml', json(b))));
    });
    return out;
  };
  const [, again] = await ambientPermit([], ACCOUNT, [D.publishOf(['account']), D.publishOf(['account'])]);
  assert.deepEqual(again, port.sentOnce(port.own(ACCOUNT)));
  const [superset, after] = await ambientPermit([], ACCOUNT, [D.publishOf(['account', 'contact']), D.publishOf(['account'])]);
  assert.deepEqual(superset, port.refused('account', ['account', 'contact']));
  assert.deepEqual(after, port.refused('account', null));
  // Withheld by another hold, the publish of the permit's scope alone has nothing left, so the screen's own local 204
  // answers it (permitted's withheld text answers only a screen that cuts the permit's scope and leaves something,
  // which no hold does today).
  const held = createPublicationBarrier();
  held.hold('other', [ACCOUNT], [], 'other');
  const ambientWithheldAll = await held.gateRequest(() => assert.fail('a wholly withheld publish is not sent'))(post('PublishXml', json(D.publishOf(['account']))));
  assert.equal(ambientWithheldAll.statusCode, 204);
  const [withheld] = await ambientPermit([['other', [ACCOUNT]]], ACCOUNT, [D.publishOf(['account'])]);
  assert.deepEqual(withheld, ambientWithheldAll);
  assert.equal(port.own({ type: 'dashboard', id: `{${D.DASHBOARD.toUpperCase()}}` }), `dashboard ${D.DASHBOARD}`);
});

// The explicit facets take one decision from the barrier — its trim of a PublishXml — and make the trim themselves
// (engine/gates/publish-trim.js, the same expressions). Over a corpus of publishes and holds, every request the real
// barrier hands its transport in place of the one it was given is read as a cut whose own trim is byte for byte what the
// barrier sent (and the same request with one byte changed is no cut at all: the control); and the barrier's source still
// spells the expressions the rebuild copies.
test('barrier differential: every trim the real barrier makes is read as a cut the gate rebuilds byte for byte, one changed byte is not; the barrier still spells the copied expressions', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const T = require('../../engine/gates/publish-trim.js');
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
  const json = (o) => JSON.stringify(o);
  const xml = (tables, dashboards = [], { pad = '', upper = false, tail = '<nodes/>' } = {}) => {
    const e = tables.map((t) => `<entity>${pad}${upper ? t.toUpperCase() : t}${pad}</entity>`).join(pad);
    const d = dashboards.map((id) => `<dashboard>${pad}${id}${pad}</dashboard>`).join('');
    return `<importexportxml>${tables.length ? `<entities>${pad}${e}${pad}</entities>` : ''}${dashboards.length ? `<dashboards>${d}</dashboards>` : ''}${tail}</importexportxml>`;
  };
  const post = (ParameterXml, extra = {}, headers = {}) => {
    const body = json({ ...extra, ParameterXml });
    return { method: 'POST', url: D.PUBLISH, headers: { 'content-type': 'application/json', ...headers }, body };
  };
  const corpus = [
    post(xml(['account', 'contact'])),
    post(xml(['account', 'contact'], [], { pad: '\n  ' })),
    post(xml(['account', 'contact'], [], { upper: true })),
    post(xml(['contact', 'account'], [D.DASHBOARD])),
    post(xml(['account'], [D.DASHBOARD], { tail: '' })),
    post(xml(['account', 'contact']), { before: 1 }, { 'Content-Length': '1' }),
    post(xml(['account', 'contact', 'contoso_task'], [D.DASHBOARD], { pad: ' ' }), {}, { 'content-length': '1' }),
  ];
  const states = [
    [[{ type: 'table', table: 'contact' }]],
    [[{ type: 'dashboard', id: D.DASHBOARD }]],
    [[{ type: 'table', table: 'contact' }, { type: 'dashboard', id: D.DASHBOARD }]],
    [[{ type: 'table', table: 'contact' }], [{ type: 'table', table: 'contoso_task' }]],
  ];
  let trims = 0;
  for (const holds of states) {
    const barrier = createPublicationBarrier();
    holds.forEach((scopes, i) => barrier.hold(`h${i}`, scopes, [], `held ${i}`));
    for (const req of corpus) {
      const sent = [];
      await barrier.gateRequest((r) => { sent.push(r); return Promise.resolve({ statusCode: 204, headers: {}, body: '' }); })({ ...req, headers: { ...req.headers } });
      if (!sent.length || sent[0].body === req.body) continue;
      trims += 1;
      const admitted = Object.freeze({ ...req, headers: Object.freeze({ ...req.headers }) });
      const label = `${JSON.stringify(holds)} ${req.body.slice(0, 90)}`;
      const cut = T.trimCut(admitted, T.readRequest(sent[0]));
      assert.ok(cut, label);
      const built = T.applyTrim(admitted, cut);
      assert.equal(built.body, sent[0].body, `the gate's own trim is the barrier's: ${label}`);
      assert.deepEqual({ ...built.headers }, { ...sent[0].headers }, `and so are its headers: ${label}`);
      const changed = { ...sent[0], body: sent[0].body.replace('</importexportxml>', ' </importexportxml>') };
      assert.equal(T.trimCut(admitted, T.readRequest(changed)), null, `control: ${label}`);
    }
  }
  assert.ok(trims >= 12, `the corpus exercised the trim (${trims})`);
  const barrierSource = fs.readFileSync(path.join(__dirname, '..', 'lib', 'publication-barrier.js'), 'utf8');
  const trimSource = fs.readFileSync(path.join(__dirname, '..', '..', 'engine', 'gates', 'publish-trim.js'), 'utf8');
  for (const literal of [
    String.raw`/<entity>([^<]*)<\/entity>/gi`,
    String.raw`/<dashboard>([^<]*)<\/dashboard>/gi`,
    String.raw`/<entities>\s*<\/entities>/gi`,
    String.raw`/<dashboards>\s*<\/dashboards>/gi`,
    'JSON.stringify({ ...payload, ParameterXml: xml })',
    // Both read what is left with the one shared scan (scripts/tests/empty-elements-linear.test.js pins its answers).
    'withoutEmptyElements(xml).trim()',
  ]) {
    assert.ok(barrierSource.includes(literal), `the barrier still spells ${literal}`);
    assert.ok(trimSource.includes(literal), `the rebuild spells ${literal}`);
  }
});

// A spelled literal can sit in dead code. So both callers are loaded afresh against a stand-in for the shared scan, and
// each must hand it the cut it is reading and act on what it answers: the stand-in passes the scan's answer through, then
// answers "nothing left" for a cut that holds text, which the barrier must withhold and the gate must not rebuild.
test('the barrier and the gate\'s trim each read a cut publish\'s emptiness by calling the shared scan, and act on its answer', () => {
  const files = ['../../engine/gates/publication-answers.js', '../../engine/gates/publish-trim.js', '../lib/publication-barrier.js'].map((f) => require.resolve(f));
  const saved = files.map((f) => require.cache[f]);
  const read = (scan) => {
    for (const f of files) delete require.cache[f];
    const answers = require(files[0]);
    const real = answers.withoutEmptyElements;
    const seen = [];
    answers.withoutEmptyElements = (xml) => { seen.push(xml); return scan(real, xml); };
    const { applyTrim } = require(files[1]);
    const { createPublicationBarrier } = require(files[2]);
    const ParameterXml = '<importexportxml><entities><entity>account</entity></entities><y>z</y></importexportxml>';
    const publish = { method: 'POST', url: D.PUBLISH, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ParameterXml }) };
    const barrier = createPublicationBarrier();
    barrier.hold('h', [ACCOUNT], [], 'held');
    const withheld = Boolean(barrier.publishScreen().screen({ ...publish, headers: { ...publish.headers } }).answer);
    const byBarrier = seen.splice(0);
    const rebuilt = applyTrim(Object.freeze({ ...publish, headers: Object.freeze({ ...publish.headers }) }), { tables: new Set(['account']), dashboards: new Set() });
    return { withheld, rebuilt: rebuilt !== null, byBarrier, byGate: seen.splice(0) };
  };
  try {
    const cut = '<importexportxml><y>z</y></importexportxml>';
    assert.deepEqual(read((real, xml) => real(xml)), { withheld: false, rebuilt: true, byBarrier: [cut], byGate: [cut] }, 'each called the scan on the cut and sent what is left');
    assert.deepEqual(read(() => ''), { withheld: true, rebuilt: false, byBarrier: [cut], byGate: [cut] }, 'each acted on the scan\'s answer');
  } finally {
    files.forEach((f, i) => { if (saved[i]) require.cache[f] = saved[i]; else delete require.cache[f]; });
  }
});

// The explicit facets read a publish with their own code (engine/gates/publish-request.js), never with the barrier's port:
// a reader the host hands in is host code. Over a corpus of requests, every request the barrier reads as a publish the
// gate reads as one, with the same complete target set on a text body and on the same bytes in a Buffer; the gate reads
// more as a publish only where it is the stricter (a URL it cannot read as one path: a publish of unknown targets, so a
// permit refuses it), and fewer targets only for bytes that are not UTF-8 (the barrier would read them with U+FFFD). Its
// copy of parameterTargets is spelled as the barrier's (control: one changed byte of the copy is caught).
test('barrier differential: the gate reads a publish and its targets as the barrier does, stricter only where it says; its parameterTargets is spelled as the barrier\'s', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const P = require('../../engine/gates/publish-request.js');
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
  const port = createPublicationBarrier().publishScreen();
  const API = 'https://contoso.crm.dynamics.com/api/data/v9.2';
  const px = (x) => JSON.stringify({ ParameterXml: x });
  const XML = {
    two: '<importexportxml><entities><entity>account</entity><entity>Contact</entity></entities></importexportxml>',
    dash: `<importexportxml><dashboards><dashboard>${D.DASHBOARD}</dashboard></dashboards></importexportxml>`,
    both: `<importexportxml><entities>\n <entity> account </entity></entities><dashboards><dashboard>${D.DASHBOARD.toUpperCase()}</dashboard></dashboards><nodes/></importexportxml>`,
    empty: '<importexportxml/>',
    junk: '<importexportxml><entities><entity>a<!-- -->b</entity></entities></importexportxml>',
  };
  const corpus = [];
  for (const x of Object.values(XML)) {
    for (const url of [`${API}/PublishXml`, `${API}/Microsoft.Dynamics.CRM.PublishXml?x=1`, `${API}/publishxml#f`]) corpus.push({ method: 'POST', url, body: px(x) });
  }
  corpus.push(
    { method: 'post', url: `${API}/PublishXml`, body: px(XML.two) },
    { method: 'POST', url: `${API}/PublishXml`, body: '{"ParameterXml":' },
    { method: 'POST', url: `${API}/PublishXml`, body: '{}' },
    { method: 'POST', url: `${API}/PublishXml`, body: undefined },
    { method: 'POST', url: `${API}/PublishAllXml`, body: '{}' },
    { method: 'POST', url: `${API}/Microsoft.Dynamics.CRM.PublishAllXml`, body: '' },
    { method: 'POST', url: `${API}/$batch`, body: '--b\r\nPOST PublishXml HTTP/1.1\r\n\r\n{}\r\n--b--' },
    { method: 'POST', url: `${API}/$batch`, body: '--b\r\nGET accounts HTTP/1.1\r\n\r\n--b--' },
    { method: 'POST', url: `${API}/accounts`, body: px(XML.two) },
    { method: 'PATCH', url: `${API}/PublishXml`, body: px(XML.two) },
    { method: 'GET', url: `${API}/PublishXml`, body: undefined },
  );
  for (const req of [...corpus]) if (typeof req.body === 'string') corpus.push({ ...req, body: Buffer.from(req.body, 'utf8') });
  let publishes = 0;
  for (const req of corpus) {
    const label = `${req.method} ${req.url} ${Buffer.isBuffer(req.body) ? 'bytes' : 'text'} ${String(req.body).slice(0, 60)}`;
    const g = P.classify(req.method.toUpperCase(), req.url, req.body);
    assert.equal(g.publish, port.isPublish(req), label);
    // The barrier reads targets only of a request it has read as a publish (its permitted); so does the gate.
    if (!g.publish) continue;
    assert.deepEqual(g.targets === null ? null : [...g.targets], port.targets(req), `targets: ${label}`);
    publishes += 1;
  }
  assert.ok(publishes >= 20, `the corpus exercised publishes (${publishes})`);
  // Stricter, on purpose: a relative or dot-segment URL is a publish of unknown targets; bytes that are not UTF-8 too.
  const stricter = [
    { method: 'POST', url: '/api/data/v9.2/PublishXml', body: px(XML.two) },
    { method: 'POST', url: `${API}/x/../PublishXml`, body: px(XML.two) },
    { method: 'POST', url: `${API}/PublishXml`, body: Buffer.concat([Buffer.from(px(XML.two).slice(0, -2)), Buffer.from([0xff]), Buffer.from('"}')]) },
  ];
  for (const req of stricter) {
    const g = P.classify(req.method, req.url, req.body);
    assert.equal(g.publish, true, `stricter, a publish: ${req.url}`);
    assert.equal(g.targets, null, `stricter, unknown targets: ${req.url}`);
  }
  const fn = (text) => {
    const t = text.replace(/\r\n/g, '\n');
    const at = t.indexOf('function parameterTargets(xml) {');
    return t.slice(at, t.indexOf('\n}\n', at) + 3);
  };
  const barrierFn = fn(fs.readFileSync(path.join(__dirname, '..', 'lib', 'publication-barrier.js'), 'utf8'));
  const gateFn = fn(fs.readFileSync(path.join(__dirname, '..', '..', 'engine', 'gates', 'publish-request.js'), 'utf8'));
  assert.ok(barrierFn.length > 2000, 'the barrier still has parameterTargets');
  assert.equal(gateFn, barrierFn, 'the gate\'s parameterTargets is the barrier\'s, byte for byte');
  assert.notEqual(gateFn.replace("'entity'", "'entitY'"), barrierFn, 'control: one changed byte is caught');
});

// ---- strengthened: what the explicit route guarantees beyond today's (asserted on it; the control is the ambient side) ----

// A store over a remote records port answers a promise. The ambient observer never waits for a note (a stores answers
// plainly today); the explicit route sends nothing until every note is recorded, checks everything again after the wait
// (the scope, the attempt, the pins, the holds) and marks a window opened meanwhile: an applicable window unmarked means no
// handoff until it is marked.
async function heldMark(side, during) {
  const gate = D.deferred();
  const store = D.fakeStore(side.trace, { hold: { noteAttemptDispatch: () => gate.promise } });
  const later = D.fakeStore(side.trace);
  const raw = side.clients({ dataverse: null });
  const w = side.openWindow(store, 'w1', 1);
  const sent = tracked(side, raw.dataverse.post(D.PUBLISH, D.publishOf(['account', 'contact'])), 'publish');
  await until(side, (t) => t.includes('note dispatch w1'));
  const w2 = during(side, later, w);
  gate.resolve();
  const out = await sent;
  w.end();
  if (w2) w2.end();
  return { out };
}
const lateWindow = (side, later) => side.openWindow(later, 'w2', 1);
const lateHold = (side) => { side.barrier.hold('h2', [ACCOUNT], [], 'held while the mark waited'); return null; };
const lateCancel = (side) => { side.cancel(); return null; };
const lateClose = (side, later, w) => { w.close(); return null; };
const lateEnd = (side, later, w) => { w.end(); return null; };

test('gate dispatch strengthened: a held window mark — nothing leaves before it is recorded, and a window opened meanwhile is marked first (control: the ambient observer sends at once)', async () => {
  const p = await D.pairDispatch((side) => heldMark(side, lateWindow));
  const e = p.explicit.trace;
  assert.ok(at(e, 'noted dispatch w1') < at(e, 'handoff POST'));
  assert.ok(at(e, 'note dispatch w2') < at(e, 'handoff POST'));
  assert.equal(e.filter((l) => l === 'note dispatch w1').length, 1, 'the window already marked is not marked again');
  const a = p.ambient.trace;
  assert.ok(at(a, 'handoff POST') < at(a, 'noted dispatch w1'), 'control: the ambient route sends before the note is recorded');
  assert.ok(!a.includes('note dispatch w2'), 'control: and never counts the later window');
});

test('gate dispatch strengthened: a hold placed while the mark waited screens the publish that leaves after it (control: the ambient route sent it whole)', async () => {
  const p = await D.pairDispatch((side) => heldMark(side, lateHold));
  const sent = p.explicit.trace.find((l) => l.startsWith('handoff POST'));
  assert.ok(sent.includes('<entity>contact</entity>') && !sent.includes('<entity>account</entity>'), sent);
  const ambient = p.ambient.trace.find((l) => l.startsWith('handoff POST'));
  assert.ok(ambient.includes('<entity>account</entity>'), 'control');
});

test('gate dispatch strengthened: a run cancelled while the mark waited sends nothing (control: the ambient route sent it)', async () => {
  const p = await D.pairDispatch((side) => heldMark(side, lateCancel));
  assert.equal(handoffs(p.explicit.trace), 0);
  assert.ok(p.explicit.trace.some((l) => l.startsWith('refused POST PublishXml gate-scope-refused: ')), p.explicit.trace.join('\n'));
  assert.match(p.explicit.out, /^failed/);
  assert.equal(handoffs(p.ambient.trace), 1, 'control');
});

// A window closed or ended while its durable mark waited: the run still holds its authority, so the request leaves once,
// only after the mark is recorded, and the window is not marked again (an ended window keeps the count it was given while
// open: an overstated count, the safe direction).
test('gate dispatch strengthened: a window closed or ended during its durable mark — sent once after the mark, not marked again (control: the ambient observer sends before it is recorded)', async () => {
  for (const act of [lateClose, lateEnd]) {
    const p = await D.pairDispatch((side) => heldMark(side, act));
    const e = p.explicit.trace;
    assert.equal(handoffs(e), 1, act.name);
    assert.ok(at(e, 'noted dispatch w1') < at(e, 'handoff POST'), act.name);
    assert.equal(e.filter((l) => l === 'note dispatch w1').length, 1, act.name);
    assert.equal(p.explicit.out, '204', act.name);
    const a = p.ambient.trace;
    assert.ok(at(a, 'handoff POST') < at(a, 'noted dispatch w1'), `control (${act.name})`);
  }
});

// The client's own backoff: an answer that asks for a re-send (a deadlock victim or a service-protection 429 of a create; a
// service-protection 429 or a deadlock victim of a publish — the two a publish is re-sent after), the client asleep
// before the re-send (its sleep held, `holdBackoff`), then `interrupt` — the run cancelled, the window closed, or
// nothing — and the sleep released. With `attempts`, every request the client hands its transport is recorded, so the
// re-send the client ATTEMPTS ('attempt …') is told apart from what reaches the socket ('handoff …').
const BACKOFFS = [['create', DEADLOCK, 'a deadlock victim'], ['create', SP429, 'a service-protection 429'], ['publish', SP429, 'a service-protection 429'], ['publish', DEADLOCK, 'a deadlock victim']];
const duringBackoff = (what, answer, interrupt) => async (side) => {
  const store = D.fakeStore(side.trace);
  const key = what === 'create' ? 'POST systemforms' : 'POST PublishXml';
  side.clients({ dataverse: (k, n) => (k === key && n === 1 ? answer : null) }, { attempts: true });
  const w = side.openWindow(store, 'attempt-1', 1);
  const held = side.holdBackoff();
  const pending = (what === 'create'
    ? side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'))
    : side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish')))
    .then((v) => v, (e) => `scope failed: ${e.message}`);
  await Promise.race([held.started, pending]);
  side.trace.push(`during the backoff: ${interrupt}`);
  if (interrupt === 'cancel') side.cancel();
  if (interrupt === 'close') w.close();
  held.release();
  const out = await pending;
  if (interrupt !== 'close') w.end();
  return { out };
};
const attempts = (trace, path) => trace.filter((l) => l.startsWith('attempt ') && l.includes(path)).length;
const after = (trace, marker) => trace.slice(trace.indexOf(marker) + 1);

// A run cancelled DURING the client's backoff — the answer in, the client asleep, the re-send not yet attempted — makes
// the client attempt its re-send and the fence refuse it unsent, unnoted (control: the ambient route, which has no
// cancellation, re-sends a create and records its answer; with no cancel the explicit route re-sends it too).
test('gate dispatch strengthened: a cancel during the client\'s backoff refuses the re-send unsent — the client attempts it, nothing reaches the socket (controls: the ambient route re-sends a create; uncancelled, so does the explicit route)', async () => {
  for (const [what, answer, name] of BACKOFFS) {
    const label = `${what} after ${name}`;
    const path = what === 'create' ? 'systemforms' : 'PublishXml';
    const p = await D.pairDispatch(duringBackoff(what, answer, 'cancel'));
    assert.equal(p.lookups, 0);
    const e = p.explicit.trace;
    const late = after(e, 'during the backoff: cancel');
    assert.ok(e.indexOf('backoff') < e.indexOf('during the backoff: cancel'), `${label}: cancelled inside the client's sleep\n${e.join('\n')}`);
    assert.equal(attempts(late, path), 1, `${label}: the client attempted its re-send`);
    assert.equal(handoffs(late), 0, `${label}: nothing reached the socket after the cancel\n${e.join('\n')}`);
    assert.ok(!late.some((l) => l.startsWith('note ') || l === 'permit dispatch'), `${label}: the re-send is not noted`);
    assert.match(p.explicit.out, /^failed gate-scope-refused: /, label);
    const a = after(p.ambient.trace, 'during the backoff: cancel');
    assert.equal(attempts(a, path), 1, `${label}: control: the ambient client attempts it too`);
    // A create is re-sent on the ambient route; a permitted publish's re-send is answered "sent once" on both routes.
    assert.equal(handoffs(a), what === 'create' ? 1 : 0, `${label}: control\n${p.ambient.trace.join('\n')}`);
    const uncancelled = await D.pairDispatch(duringBackoff(what, answer, 'none'));
    same(uncancelled);
    assert.equal(handoffs(after(uncancelled.explicit.trace, 'during the backoff: none')), what === 'create' ? 1 : 0, `${label}: control: uncancelled`);
  }
});

// The same real retry path with a window closed during the backoff, and with nothing done: the routes agree. A
// permitted publish re-sent after a service-protection 429 or a deadlock victim is attempted and answered "sent once"
// unsent on both — the publication is not made in this attempt (today's behaviour, kept).
test('gate dispatch pairs: the client\'s own backoff — a window closed during it, or nothing — parity, the publish re-send attempted and answered sent once', async () => {
  for (const [what, answer, name] of BACKOFFS) {
    for (const interrupt of ['close', 'none']) {
      const p = await D.pairDispatch(duringBackoff(what, answer, interrupt));
      same(p);
      const t = p.ambient.trace;
      const path = what === 'create' ? 'systemforms' : 'PublishXml';
      assert.equal(attempts(t, path), 2, `${what} after ${name}, ${interrupt}`);
      assert.equal(handoffs(t, path), what === 'create' ? 2 : 1, `${what} after ${name}, ${interrupt}`);
      if (what === 'publish') assert.match(p.ambient.out, /^409: .*it is sent once/, `${name}, ${interrupt}`);
    }
  }
});

// New work on a permit's or a receipt's view after it ended is refused unsent (control: the ambient route sends it as an
// ordinary write — a publish of the managed scope with no dispatch journal, a create with no receipt — and the window
// counts it).
test('gate dispatch strengthened: use after close — a publish through an ended permit and a create through an ended receipt are refused unsent (control: the ambient route sends both)', async () => {
  const run = async (side) => {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null });
    const w = side.openWindow(store, 'attempt-1', 1);
    const kept = {};
    await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), (s) => { kept.permit = s; return tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish'); });
    await side.inReceipt(D.receiptOf(store), (s) => { kept.receipt = s; return null; });
    const out = [
      await tracked(side, kept.permit.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish after the permit'),
      await tracked(side, kept.receipt.raw.dataverse.post(D.FORMS, D.FORM), 'create after the receipt'),
    ];
    w.end();
    return { out };
  };
  const p = await D.pairDispatch(run);
  assert.equal(handoffs(p.explicit.trace), 1, 'only the publish inside the permit left');
  assert.ok(p.explicit.out.every((o) => /^failed gate-scope-refused: .*scope is closed/.test(o)), p.explicit.out.join('\n'));
  assert.equal(handoffs(p.ambient.trace), 3, 'control');
  assert.deepEqual(p.ambient.out, ['204', '204'], 'control');
  assert.equal(p.ambient.trace.filter((l) => l === 'permit dispatch').length, 1, 'control: the publish after the permit is not journalled');
  assert.ok(!p.ambient.trace.includes('note receipt-dispatch attempt-1'), 'control: the create after the receipt is not receipted');
});

// Witness, not a strengthening: a client captured from the root before a permit or a receipt opened is not
// that facet's client on the explicit route — its publish is an ordinary one (here withheld by the permit's own hold, so
// not sent) and its create is not receipted — while the ambient route treats both as the facet's, by async context. A
// producer that keeps the root is a wiring error fixed when its caller is switched.
test('gate dispatch witness: a root client captured before a permit or a receipt is not that facet\'s client on the explicit route (the ambient route treats it as one)', async () => {
  const run = async (side) => {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null });
    side.barrier.hold('p1', [ACCOUNT], [], 'its own hold');
    const root = side.root();
    const w = side.openWindow(store, 'attempt-1', 1);
    const out = [
      await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), () => tracked(side, root.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'root publish')),
      await side.inReceipt(D.receiptOf(store), () => tracked(side, root.raw.dataverse.post(D.FORMS, D.FORM), 'root create')),
    ];
    w.end();
    return { out };
  };
  const p = await D.pairDispatch(run);
  const e = p.explicit.trace;
  assert.equal(handoffs(e, 'PublishXml'), 0);
  assert.ok(!e.includes('permit dispatch'));
  assert.equal(handoffs(e, 'systemforms'), 1);
  assert.ok(!e.some((l) => l.startsWith('note receipt-')));
  const a = p.ambient.trace;
  assert.ok(a.includes('permit dispatch') && handoffs(a, 'PublishXml') === 1, 'control');
  assert.ok(a.includes('note receipt-dispatch attempt-1') && a.includes('note receipt-answer attempt-1 dt-1'), 'control');
});

test('gate dispatch strengthened: a held acknowledgement is recorded before the answer is delivered (control: the ambient route delivers first)', async () => {
  const run = async (side) => {
    const gate = D.deferred();
    const store = D.fakeStore(side.trace, { hold: { noteDashboardCreateAnswer: () => gate.promise } });
    side.clients({ dataverse: null });
    const create = side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'));
    await until(side, (t) => t.some((l) => l.startsWith('note receipt-answer')));
    for (let i = 0; i < 5; i++) await S.tick();
    gate.resolve();
    return { out: await create };
  };
  const p = await D.pairDispatch(run);
  assert.ok(at(p.explicit.trace, 'noted receipt-answer attempt-1 dt-1') < at(p.explicit.trace, 'delivered create'));
  assert.ok(at(p.ambient.trace, 'delivered create') < at(p.ambient.trace, 'noted receipt-answer attempt-1 dt-1'), 'control');
});

test('gate dispatch strengthened: a store answering another dispatch token for a re-send refuses it unsent (control: one token per epoch sends it)', async () => {
  const run = (tokens) => async (side) => {
    const store = D.fakeStore(side.trace, { tokens });
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' && n === 1 ? DEADLOCK : null) });
    return { out: await D.outcome(side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'))) };
  };
  const fresh = await D.pairDispatch(run('fresh'));
  assert.equal(handoffs(fresh.explicit.trace), 1);
  assert.match(fresh.explicit.out, /another dispatch token/);
  assert.equal(handoffs(fresh.ambient.trace), 2, 'today the re-send leaves and is acknowledged under the second token');
  assert.ok(fresh.ambient.trace.includes('note receipt-answer attempt-1 dt-2'));
  same(await D.pairDispatch(run('same')));
});

test('gate dispatch strengthened: a note answering something other than nothing is not "recorded" — nothing is sent (control: undefined sends)', async () => {
  const run = (odd) => async (side) => {
    const store = D.fakeStore(side.trace, { odd });
    const raw = side.clients({ dataverse: null });
    const w = side.openWindow(store, 'w1', 1);
    const out = await tracked(side, raw.dataverse.post(`${S.API}/contacts`, { n: 1 }), 'write');
    w.end();
    return { out };
  };
  const p = await D.pairDispatch(run({ noteAttemptDispatch: false }));
  assert.equal(handoffs(p.explicit.trace), 0);
  assert.equal(handoffs(p.ambient.trace), 1, 'today the answer is not read');
  same(await D.pairDispatch(run({})));
});

// A refusal is sticky before onRefused is told, on both routes: a throwing onRefused is told once, and the exact publish
// after it is refused unsent. The traces differ by one line only: the explicit harness records where its connection's
// fence threw (`refused handoff …`, helpers/gate-pairs-dispatch.js), which the ambient side has no fence to record.
test('gate dispatch pairs: a refusal is sticky even when onRefused throws — told once, the exact publish after it refused unsent — parity but for the explicit fence\'s own trace line', async () => {
  const run = (throwing) => async (side) => {
    side.clients({ dataverse: null });
    const onRefused = throwing ? () => { side.trace.push('permit refused'); throw new Error('the report is closed'); } : null;
    const out = await D.outcome(side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT, { onRefused }), async (s) => [
      await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account', 'contact'])), 'superset'),
      await tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'exact after'),
    ]));
    return { out };
  };
  const p = await D.pairDispatch(run(true));
  assert.equal(p.lookups, 0);
  const fence = p.explicit.trace.filter((l) => l.startsWith('refused handoff '));
  assert.deepEqual(fence, ['refused handoff POST PublishXml: the report is closed']);
  assert.deepEqual({ ...p.explicit, trace: p.explicit.trace.filter((l) => !fence.includes(l)) }, p.ambient);
  for (const side of [p.explicit, p.ambient]) {
    assert.equal(handoffs(side.trace), 0, side.trace.join('\n'));
    assert.equal(side.trace.filter((l) => l === 'permit refused').length, 1, 'told once');
  }
  same(await D.pairDispatch(run(false)));
});

// An ambiguous mark is never refunded, on either route: `onDispatch` threw, so its journal may hold the dispatch; the
// permit stays spent and a second publish of it is answered "sent once", unsent, its mark not run again.
test('gate dispatch pairs: a throwing onDispatch spends the permit — a second publish is answered sent once, unsent', async () => {
  const p = await D.pairDispatch(DIFFERS['permit: a throwing onDispatch spends the permit']);
  for (const { trace, out } of [p.ambient, p.explicit]) {
    assert.equal(handoffs(trace, 'PublishXml'), 0, `\n${trace.join('\n')}`);
    assert.equal(trace.filter((l) => l === 'permit dispatch').length, 1, 'the mark ran once');
    assert.match(out[1], /^409/, out.join('\n'));
  }
});

// A publish journal that fails (declared). Today's route passes the failure on to the publish and the permit's scope is
// what its function made of it (here: caught, so ok). The explicit route also keeps it on the scope that owns the permit,
// which fails with it though its function caught it — the permit is spent, and its owner is told. Everything else is the
// same on both: nothing sent, the mark run once, the publish's own answer, the trace. Whether today's route is ever made
// the same is decided where it is retired. Control: without the explicit side's latch the routes agree.
const NO_MARK_LATCH = { file: 'gates/dispatch-facets.js', after: '      const failed = (e) => {', insert: '\n        if (!receipt) throw e;' };
test('gate dispatch strengthened: a publish journal that fails — the scope that owns the permit fails with it though its function caught it (today: the scope is what the function made of it; control: no latch)', async () => {
  for (const [name, error] of [['permit: onDispatch refusing sends nothing', 'the outcome store is locked'], ['permit: a throwing onDispatch spends the permit', 'the journal write timed out']]) {
    const p = await D.pairDispatch(DIFFERS[name]);
    assert.equal(p.lookups, 0);
    assert.equal(p.ambient.scope, 'ok', name);
    assert.match(p.explicit.scope, new RegExp(`^failed .*${error}$`), name);
    assert.deepEqual({ ...p.explicit, scope: 'ok' }, p.ambient, name);
    same(await D.pairDispatch(DIFFERS[name], { changes: [NO_MARK_LATCH] }));
  }
});

// A receipt and a permit are each bound to the connection they were issued for: the receipt's exact create, or the
// permit's exact publish, sent through another connection of the same run is refused, nothing sent and nothing noted
// (control: the ambient route, which knows no connection, receipts the create and journals the publish; and on the
// explicit side the same create and publish through their own connection leave).
test('gate dispatch strengthened: audience — the receipt\'s create and the permit\'s publish through another connection of the run are refused unsent, the store untouched (control: the ambient route sends and records both)', async () => {
  for (const name of ['audience: the receipt\'s create through another connection', 'audience: the permit\'s publish through another connection']) {
    const p = await D.pairDispatch(DIFFERS[name]);
    assert.equal(p.lookups, 0);
    const e = p.explicit.trace;
    assert.equal(handoffs(e), 0, `${name}\n${e.join('\n')}`);
    assert.ok(!e.some((l) => l.startsWith('note ') || l === 'permit dispatch'), `${name}: the store is untouched\n${e.join('\n')}`);
    assert.match(p.explicit.out, /another connection of the run/, name);
    assert.equal(handoffs(p.ambient.trace), 1, `${name}: control`);
    assert.deepEqual(p.ambient.trace.filter((l) => l.startsWith('origin ')), [`origin ${D.originOf('other')}`], `${name}: control: the second connection's own origin`);
    assert.notEqual(D.originOf('other'), D.originOf('dataverse'));
    assert.ok(!e.some((l) => l.startsWith('origin ')), `${name}: nothing reached the second origin`);
    assert.ok(p.ambient.trace.some((l) => l === 'note receipt-dispatch attempt-1' || l === 'permit dispatch'), `${name}: control: recorded`);
  }
  const own = await D.pairDispatch(async (side) => {
    const store = D.fakeStore(side.trace);
    side.clients({ dataverse: null, other: null });
    await side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'));
    await side.inPermit(D.permitOf(side.trace, 'p1', ACCOUNT), (s) => tracked(side, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'publish'));
    return {};
  });
  assert.equal(handoffs(own.explicit.trace), 2, `control: their own connection\n${own.explicit.trace.join('\n')}`);
});

// A receipt's create through a percent-spelled target: today's route decodes the path once (lib/managed-feature-contract.js
// canonicalOperationPath) and records the create as the receipt's; the explicit route cannot read the path as one
// (publish-request.js pathOf), so it refuses the create before the port, the store untouched — the approved difference,
// fail-closed on a target that is not canonical. Through the canonical target both routes record the same.
test('gate dispatch strengthened: a percent-spelled receipt target — today\'s route records the create as it always did; the explicit route refuses it before the port, the store untouched; the canonical target is recorded the same on both', async () => {
  const p = await D.pairDispatch(DIFFERS['receipt: the create through a percent-spelled target']);
  assert.equal(p.lookups, 0);
  const a = p.ambient.trace;
  assert.equal(handoffs(a, 'system%66orms'), 1, `today's route sends it as spelled\n${a.join('\n')}`);
  assert.ok(at(a, 'note receipt-dispatch attempt-1') < at(a, 'handoff POST') && at(a, 'handoff POST') < at(a, 'note receipt-answer attempt-1'), 'today\'s route records its dispatch and its answer');
  const e = p.explicit.trace;
  assert.equal(handoffs(e), 0, `the explicit route hands nothing to the port\n${e.join('\n')}`);
  assert.ok(!e.some((l) => l.startsWith('note ') || l.startsWith('answered ')), `the store untouched, nothing answered by the service\n${e.join('\n')}`);
  assert.match(p.explicit.out, /gate-scope-refused: .*cannot read its path as one/);
  assert.doesNotMatch(p.ambient.out, /refused/);
  same(await D.pairDispatch(DIFFERS['receipt: the create through the canonical target']));
});

// A receipt's create answered 200 or 201 with an empty object and no row id: today's route reads it as the create's
// complete answer and records it (lib/managed-feature-contract.js createAnswered), as it always did; the explicit route
// cannot tell from it which row was made (engine/gates/receipt-evidence.js), so it records the create's dispatch and does
// not acknowledge it — left unacknowledged, and so never replayed as made. The service is documented to answer a create
// with a 204 naming the row in OData-EntityId, or a 201 with the row: the two controls, a reply naming the row and the
// empty 204, are recorded the same on both routes.
test('gate dispatch strengthened: a form create answered 200 or 201 with an empty object and no row id — today\'s route records the receipt as it always did; the explicit route records its dispatch and does not acknowledge it; a reply naming the row and an empty 204 are recorded the same on both', async () => {
  for (const status of [200, 201]) {
    const name = `receipt: the create answered ${status} with an empty object and no row id`;
    const p = await D.pairDispatch(DIFFERS[name]);
    assert.equal(p.lookups, 0);
    const a = p.ambient.trace;
    const e = p.explicit.trace;
    assert.equal(handoffs(a, 'systemforms'), 1, `${name}: today's route sends it once\n${a.join('\n')}`);
    assert.ok(at(a, 'note receipt-dispatch attempt-1') < at(a, 'handoff POST') && at(a, 'handoff POST') < at(a, 'note receipt-answer attempt-1'), `${name}: today's route records its dispatch and its answer`);
    assert.equal(handoffs(e, 'systemforms'), 1, `${name}: the explicit route sends it once\n${e.join('\n')}`);
    assert.ok(at(e, 'note receipt-dispatch attempt-1') < at(e, 'handoff POST'), `${name}: the explicit route records its dispatch before it leaves`);
    assert.ok(!e.some((l) => l.startsWith('note receipt-answer')), `${name}: the explicit route does not acknowledge it\n${e.join('\n')}`);
    assert.deepEqual(e.filter((l) => !l.startsWith('note receipt-answer')), a.filter((l) => !l.startsWith('note receipt-answer')), `${name}: the acknowledgement is the one difference`);
    assert.equal(p.explicit.out, p.ambient.out, `${name}: the caller is handed the same answer`);
  }
  for (const name of ['receipt: the create answered with a reply naming its row', 'receipt: the create answered an empty 204']) {
    const p = await D.pairDispatch(DIFFERS[name]);
    same(p);
    assert.ok(at(p.explicit.trace, 'handoff POST') < at(p.explicit.trace, 'note receipt-answer attempt-1'), `${name}: recorded on both routes`);
  }
});

// ---- one mutation per rule: the explicit side with the one line that carries the rule changed turns a pair red ----

const F = 'gates/dispatch-facets.js';
const RE = 'gates/receipt-evidence.js';
const MUTATIONS = [
  ['the receipt dispatch is noted before the send', 'receipt: dispatch before the send, answer before delivery, one token across a re-send',
    { file: F, after: 'if (receipt && !c.noted && receipt.spec.view !== true) marks.push(() => { const m = receiptMark(receipt, c); c.noted = true; return m; });', insert: '\n    if (receipt && !c.noted) { marks.pop(); c.noted = true; }' }],
  ['the complete answer is acknowledged before delivery', 'receipt: answer before delivery under a held reply',
    { file: F, after: 'return notes ? notes.then(() => res) : res; };', insert: '\n    if (receipt) return done();' }],
  ['a failed receipt save never causes another send', 'receipt: a failed answer save sends nothing again',
    { file: F, after: 'const keep = (e) => { receiptFailed(admission, receipt, e);', insert: ' throw e;' }],
  ['the receipt\'s digest is the gate\'s own, of the body that leaves', 'receipt: only the exact create, only a complete answer naming the root',
    { file: RE, after: '  if (sha256Hex(canonicalJson(body)) !== spec.bodySha256', insert: ' && !sha256Hex(canonicalJson(body))' }],
  ['the receipt\'s create names the root in formid', 'receipt: the receipt\'s digest of another formid receipts nothing',
    { file: RE, after: "  if (body === null || normalizeGuid(body[idKey]) !== spec.rootId", insert: ' && false' }],
  ['a receipt that failed sends nothing more', 'receipt: a failed answer save sends nothing again',
    { file: F, after: 'const receipt = owns ? state : null;', insert: '\n    if (receipt) receipt.failure = null;' }],
  ['a reads-only $batch is an outer write, counted', 'windows: outer writes once on every open and trailing window, a reads-only $batch once',
    { file: F, after: '        if (c.marked.has(w)) continue;', insert: '\n        if (/\\$batch/i.test(o.url)) continue;' }],
  ['a trailing window counts', 'windows: outer writes once on every open and trailing window, a reads-only $batch once',
    { file: F, after: '        if (c.marked.has(w)) continue;', insert: "\n        if (w.state === 'trailing') continue;" }],
  ['only windows open at the send and still open record a not-started answer', 'windows: a late not-started reply after close, and a window opened after the send',
    { file: F, after: "(!own || (w.token === own.token && w.epoch === own.sendEpoch)));", insert: '\n    for (const w of windows) if (!open.includes(w)) open.push(w);' }],
  ['one dispatch per permit', 'permit: one publish, one dispatch, a re-send answered sent once',
    { file: F, after: '      if (!c.decided) {', insert: '\n        permit.dispatched = false;\n        permit.claim = null;' }],
  ['a target set not the permit\'s is refused whole', 'permit: a target mismatch is refused whole and sticky',
    { file: F, after: '        mismatch = !only(pub.targets, permit.own);', insert: '\n        if (Array.isArray(pub.targets) && pub.targets.includes(permit.own)) mismatch = false;' }],
  ['a publishing $batch is refused whole, first on a fresh permit too', 'permit: a two-publish $batch first on a fresh permit is refused whole and sticky',
    { file: F, after: '        mismatch = !only(pub.targets, permit.own);', insert: "\n        if (/\\$batch/i.test(fixed.url)) mismatch = false;" }],
  ['a refusal is sticky', 'permit: a target mismatch is refused whole and sticky',
    { file: F, after: '      if (!c.decided) {', insert: '\n        permit.refused = false;' }],
  ['a permit is withheld by another hold', 'permit: withheld by another hold, passed by its own',
    { file: F, after: '      d = screened(expose(o), admission.method, permit, pub.xml && !receipt);', insert: '\n      if (permit) d = decisions.pass(Object.freeze([]));' }],
  ['ordinary holds screen every unpermitted publish', 'holds: every unpermitted publish screened, the partial trim included',
    { file: F, after: '      if (!port || mismatch) break;', insert: '\n      if (!permit) break;' }],
];

// For a scenario where the routes differ, a mutation of the line carrying the rule changes what the explicit side does.
const MUTATIONS_DIFFERING = [
  ['a receipt is bound to its connection', 'audience: the receipt\'s create through another connection',
    { file: F, after: 'const receipt = owns ? state : null;', insert: '\n    if (receipt) receipt.role = admission.conn.role;' }],
  ['a permit is bound to its connection', 'audience: the permit\'s publish through another connection',
    { file: F, after: '    const permit = pub.publish ? permitOf(admission) : null;', insert: '\n    if (permit) permit.role = admission.conn.role;' }],
  ['a create is acknowledged only on a reply naming its row', 'receipt: the create answered 201 with an empty object and no row id',
    { file: RE, after: "  if (entityId === undefined) return named || (text === '' && res.statusCode === 204)", insert: ' || text === \'{}\'' }],
  ['an ambiguous mark is never refunded', 'permit: a throwing onDispatch spends the permit',
    { file: F, after: 'const mark = () => { c.decided = true; permit.dispatched = true;', insert: ' try { return permit.onDispatch(); } catch (e) { permit.dispatched = false; permit.claim = null; throw e; }' }],
];

for (const [rule, scenario, change] of MUTATIONS_DIFFERING) {
  test(`gate dispatch mutations: ${rule} — changing it changes what the explicit side does in "${scenario}"`, async () => {
    const kept = await D.pairDispatch(DIFFERS[scenario]);
    const changed = await D.pairDispatch(DIFFERS[scenario], { changes: [change] });
    assert.equal(changed.lookups, 0);
    assert.notDeepEqual(changed.explicit, kept.explicit);
  });
}

for (const [rule, scenario, change] of MUTATIONS) {
  test(`gate dispatch mutations: ${rule} — changing it turns "${scenario}" red`, async () => {
    const p = await D.pairDispatch(SCENARIOS[scenario], { changes: [change] });
    assert.equal(p.lookups, 0);
    assert.notDeepEqual(p.explicit, p.ambient);
  });
}

// Two runs of one process, each with its own barrier and the same hold token: run A's permit is open (its publish not
// yet made) while run B publishes outside any permit. B's publish is screened by B's ordinary hold only — trimmed to
// nothing, answered 204 unsent — and A's permit is neither consulted nor spent: A's own publish after it is sent once,
// with A's one dispatch, and the journal (`permit dispatch`) is A's alone. Both explicit runs share one engine realm, so
// a permit leaking from one run's state to another's (a registry of live permits shared by the module) shows here; the
// control is a run B that publishes under its own permit, which is sent and journalled on B.
async function twoRuns(make, { bPermit = false } = {}) {
  const a = make();
  const b = make();
  const ra = a.clients({ dataverse: null });
  const rb = b.clients({ dataverse: null });
  a.barrier.hold('p1', [ACCOUNT], [], 'run A hold');
  b.barrier.hold('p1', [ACCOUNT], [], 'run B hold');
  const open = D.deferred();
  const go = D.deferred();
  const ownA = a.inPermit(D.permitOf(a.trace, 'p1', ACCOUNT), async (s) => {
    open.resolve();
    await go.promise;
    return tracked(a, (s.raw || ra).dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'A publish');
  });
  await open.promise;
  const outB = bPermit
    ? await b.inPermit(D.permitOf(b.trace, 'p1', ACCOUNT), (s) => tracked(b, s.raw.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'B publish'))
    : await tracked(b, rb.dataverse.post(D.PUBLISH, D.publishOf(['account'])), 'B publish');
  const bSeen = { aDispatches: a.trace.filter((l) => l === 'permit dispatch').length, bSends: handoffs(b.trace, 'PublishXml') };
  go.resolve();
  const outA = await ownA;
  const count = (side) => ({ dispatches: side.trace.filter((l) => l === 'permit dispatch').length, sends: handoffs(side.trace, 'PublishXml') });
  return { outB, bSeen, outA, a: count(a), b: count(b) };
}

test('gate dispatch strengthened: two runs — a permit open in one run is never used for another run\'s publish (control: run B under its own permit sends and journals on B)', async () => {
  const expected = { outB: '204', bSeen: { aDispatches: 0, bSends: 0 }, outA: '204', a: { dispatches: 1, sends: 1 }, b: { dispatches: 0, sends: 0 } };
  assert.deepEqual(await twoRuns(D.ambientDispatch), expected, 'ambient');
  assert.deepEqual(await twoRuns(D.explicitDispatch), expected, 'explicit');
  const control = { ...expected, bSeen: { aDispatches: 0, bSends: 1 }, b: { dispatches: 1, sends: 1 } };
  assert.deepEqual(await twoRuns(D.ambientDispatch, { bPermit: true }), control, 'control, ambient');
  assert.deepEqual(await twoRuns(D.explicitDispatch, { bPermit: true }), control, 'control, explicit');
  // The mutant: the module keeps every live permit and lends the latest one to a publish that has none.
  const shared = [
    { file: F, after: 'const HEX64 = /^[0-9a-f]{64}$/;', insert: '\nconst LIVE = [];' },
    { file: F, after: 'permits.set(key, { token, own, onDispatch, onWithheld, onRefused, role, dispatched: false, refused: false, claim: null });', insert: '\n        LIVE.push(permits.get(key));' },
    { file: F, after: '  const permitIn = (lineage) => {', insert: '\n    const mine = port ? L.lineageFacets(lineage).publishPermit : undefined;\n    if (!mine) return LIVE.find((p) => !p.dispatched && !p.refused) || null;' },
  ];
  const leaked = await twoRuns(() => D.explicitDispatch({ changes: shared }));
  assert.notDeepEqual(leaked, expected, 'the shared-registry mutant is caught');
  assert.equal(leaked.bSeen.aDispatches, 1, `the mutant spends run A's permit on run B's publish: ${JSON.stringify(leaked)}`);
  assert.match(leaked.outA, /sent once/, 'and run A\'s own publish is then refused as a second one');
});

// The held leave (final-leave.js heldLeave) re-runs the run's last checks under the stores' holds, so the mutant must also
// drop that second check (shadowed by a no-op) to show the first one is what stops a send after a cancel.
test('gate dispatch mutations: re-checking after a held mark — leaving without handing the request to the fence again sends after a cancel and skips the later window', async () => {
  const change = { file: F, after: '        joined = LL.joinPass(marks.map((m, i) => (i > 0 ? guard(m) : m)));', insert: '\n        if (joined) return joined.then(() => leave(o), failed);' };
  const unchecked = { file: 'gates/final-leave.js', after: '  function heldLeave(conn, d, req, o, marked, send, word = null, prepared = null) {', insert: '\n    const still = () => {};' };
  const cancel = await D.pairDispatch((side) => heldMark(side, lateCancel), { changes: [change, unchecked] });
  assert.equal(handoffs((await D.pairDispatch((side) => heldMark(side, lateCancel), { changes: [change] })).explicit.trace), 0, 'the held leave alone still stops it');
  assert.equal(handoffs(cancel.explicit.trace), 1);
  const late = await D.pairDispatch((side) => heldMark(side, lateWindow), { changes: [change] });
  assert.ok(!late.explicit.trace.includes('note dispatch w2'));
});

test('gate dispatch mutations: one dispatch token across re-sends — accepting the store\'s other token sends the re-send as today does', async () => {
  const change = { file: F, after: 'const take = (answer) => {', insert: '\n      receipt.dispatchToken = null;' };
  const p = await D.pairDispatch(async (side) => {
    const store = D.fakeStore(side.trace, { tokens: 'fresh' });
    side.clients({ dataverse: (key, n) => (key === 'POST systemforms' && n === 1 ? DEADLOCK : null) });
    return { out: await D.outcome(side.inReceipt(D.receiptOf(store), (s) => tracked(side, s.raw.dataverse.post(D.FORMS, D.FORM), 'create'))) };
  }, { changes: [change] });
  assert.equal(handoffs(p.explicit.trace), 2);
  assert.ok(p.explicit.trace.includes('note receipt-answer attempt-1 dt-2'));
});