'use strict';
// The interleavings the run journal must survive, each as the step-by-step sequence that broke an earlier version of
// the protocol: two processes, a lost or held answer, a takeover in between. Each test drives the Web API fake with the
// controls (hold, drop, fail, blank) a live round uses. What a test here shows is that the protocol closes the sequence
// against the fake's model of the service — one change set commits whole or not at all, an ETag guard refuses a moved
// row, an alternate key refuses a duplicate — not that the service behaves that way; the live rounds of the proof
// measured those properties, and a sequence closed here is closed on the wire only as far as that model holds.

const test = require('node:test');
const assert = require('node:assert/strict');
const { FAKE_API } = require('./helpers/fake-dataverse-http.js');
const { createDataverseRows } = require('../journal/dataverse-rows.js');
const { createRunJournal } = require('../journal/run-rows.js');
const { createFencedTransport } = require('../journal/fenced-transport.js');
const { kindFor, classOf, fits } = require('../journal/request-kinds.js');
const { buildChangeSetBatch } = require('../journal/batch-wire.js');

const { ITEM_SET, FORM, id, effectSet, world, E, G, send, admitted } = require('./helpers/fenced-world.js');

// The requests of a set as `METHOD set`, e.g. ['PATCH cr0f_runs', 'POST cr0f_permits'].
const linesOf = (req) => [...String(req.body || '').matchAll(/^(POST|PATCH|DELETE|GET|PUT) (\S+) HTTP/gm)].map((m) => `${m[1]} ${m[2].split('?')[0].split('/').pop().split('(')[0]}`);
const setIs = (...want) => (req) => Boolean(req.batch) && linesOf(req).join('|') === want.join('|');
const setHas = (line) => (req) => Boolean(req.batch) && linesOf(req).includes(line);
const batches = (w) => w.fake.log.filter((r) => r.batch).length;
const MAKER = 'maker@contoso.com';

// An app setting row: a write whose rollback inside a change set is not proven, so it is sent behind a permit.
const PERMIT = (n = 1) => ({ key: `setting:${n}`, kind: 'appsetting.create', op: 'create', class: 'permit', request: { method: 'POST', path: '/appsettings' }, body: { uniquename: `cr0f_setting${n}`, value: 'on' } });
const isPermitWrite = (req) => !req.batch && req.method === 'POST' && /\/appsettings$/.test(req.url);
const PUBLISH_ALL = { key: 'publish:all', kind: 'publish.all', op: 'publish', class: 'publish', request: { method: 'POST', path: '/PublishAllXml' }, body: {} };
const SOLUTION_DELETE = { key: 'solution:delete', kind: 'solution.delete', op: 'delete', class: 'permit', request: { method: 'DELETE', path: `/solutions(${id(950)})`, ifMatch: null } };
const COLORED = { ...E.row(1), body: { ...E.row(1).body, cr0f_color: '{{slot:color}}' } };
const STAGED = {
  stages: [{ name: 'make', entries: [E.choice('cr0f_color')] }, { name: 'use', entries: [COLORED] }],
  slots: [{ name: 'color', from: 'choice:cr0f_color', select: { path: "/GlobalOptionSetDefinitions?$filter=Name eq 'cr0f_color'", field: 'MetadataId' }, type: 'guid' }],
};
const VICTIM = { error: { code: '0x80044150', message: 'Generic SQL error. Sql ErrorCode: -2146232060 Sql Number: 1205' } };

test.describe('an entry commits at most once', () => {
  test('a late original after a barrier and a re-send fails at its guard: one effect', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const held = w.fake.hold({ at: 'network', lose: true, match: effectSet(E.row(1)) });
    assert.equal((await send(a.transport, E.row(1))).status, 204);
    assert.equal((await held.release()).status, 412);
    assert.equal(w.items().length, 1);
  });
  test('a fresh transport, or a resumed process, refuses a done entry from the journal alone', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    await send(a.transport, E.row(1));
    const fresh = createFencedTransport({ inner: w.fake.http, journal: a.journal, apiUrl: FAKE_API });
    await assert.rejects(send(fresh, E.row(1)), { code: 'FENCE_ENTRY_DONE' });
    const b = w.open('run-a');
    await b.journal.resume({ digest: 'd1' });
    const sets = batches(w);
    await assert.rejects(send(b.transport, E.row(1)), { code: 'FENCE_ENTRY_DONE' });
    assert.equal(batches(w), sets);
    assert.equal(w.items().length, 1);
  });
  test('a member of a change-set group sent alone is refused and nothing is sent', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [G(E.row(1)), G(E.row(2))]);
    const sets = batches(w);
    await assert.rejects(send(a.transport, E.row(1)), { code: 'FENCE_GROUP_REQUIRED' });
    assert.equal(batches(w), sets);
  });
  test('a group that would not fit one change set with its guard, completions and receipts is refused at admission', async () => {
    const w = await world();
    const many = Array.from({ length: 334 }, (_, i) => G(E.row(i + 1)));
    await assert.rejects(w.open('run-a').journal.admit({ digest: 'd1', solution: 's1', entries: many }), { code: 'RUN_CAPACITY' });
    assert.equal(batches(w), 0);
  });
  test('an unframed 429 for a set that committed is a lost answer: the entry is found done and the answer recovered', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.blankNext({ applied: true, status: 429, body: { error: { code: '0x80072322' } }, match: effectSet(E.row(1)) });
    await assert.rejects(send(a.transport, E.row(1)), { code: 'FENCE_COMMITTED_ANSWER_RECOVERED' });
    assert.equal(w.items().length, 1);
  });
  test('a barrier that loses its own answer is unknown: nothing is sent until a second barrier succeeds', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.dropNext({ applied: true, match: (req) => !req.batch && req.method === 'PATCH' && /cr0f_runs/.test(req.url) });
    await assert.rejects(a.journal.barrier(), { code: 'RUN_BARRIER_UNKNOWN' });
    await assert.rejects(send(a.transport, E.row(1)), { code: 'RUN_BARRIER_UNKNOWN' });
    await a.journal.barrier();
    await send(a.transport, E.row(1));
    assert.equal(w.items().length, 1);
  });
});

test.describe('a permit is settled only by evidence', () => {
  test('a permit-class write whose answer was lost blocks its own retry: one effect', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [PERMIT()]);
    w.fake.dropNext({ applied: true, match: isPermitWrite });
    await assert.rejects(send(a.transport, PERMIT()), (e) => Boolean(e.obligation));
    await assert.rejects(send(a.transport, PERMIT()), { code: 'FENCE_PERMIT_OUTSTANDING' });
    assert.equal(w.fake.rows('appsettings').length, 1);
  });
  for (const status of [500, 202]) {
    test(`a permit-class write answered ${status} stays outstanding: finish is incomplete and another run is refused`, async () => {
      const w = await world();
      const a = await admitted(w, 'run-a', [PERMIT()]);
      w.fake.blankNext({ applied: true, status, match: isPermitWrite });
      assert.equal((await send(a.transport, PERMIT())).status, status);
      assert.equal((await a.journal.finish()).outcome, 'incomplete');
      await assert.rejects(admitted(w, 'run-b', [E.row(2)]), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
    });
  }
  test('only the holder that recorded a permit and never sent its write withdraws it, under the same generation', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [PERMIT()]);
    const entry = a.journal.entries()[0];
    await a.journal.recordPermit(entry, 1);
    assert.equal(await a.journal.withdrawPermit({ entryKey: 'setting:1', attempt: 1 }), 'proven-no-effect');
    assert.equal((await send(a.transport, PERMIT())).status, 204);
    const b = await admitted(w, 'run-b', [PERMIT(2)], { solution: 's2' });
    const e2 = b.journal.entries()[0];
    await b.journal.recordPermit(e2, 1);
    b.journal.permitSent('setting:2', 1);
    await assert.rejects(b.journal.withdrawPermit({ entryKey: 'setting:2', attempt: 1 }), { code: 'RUN_NOT_PROVEN' });
    const c = w.open('run-b');
    await c.journal.resume({ digest: 'd1' });
    await assert.rejects(c.journal.withdrawPermit({ entryKey: 'setting:2', attempt: 1 }), { code: 'RUN_NOT_PROVEN' });
  });
  test('no elapsed time proves a permit had no effect: only evidence that the request ended and cannot run later does', async () => {
    const w = await world();
    w.fake.defineSet('solutions', { idField: 'solutionid' });
    let out = { state: 'proven-no-effect', readAfterMs: 1e9 };
    const p = w.open('run-a', { proofs: { 'solution.delete': async () => out } });
    await p.journal.admit({ digest: 'd1', solution: 's1', entries: [SOLUTION_DELETE] });
    w.fake.blankNext({ applied: false, status: 500, match: (req) => !req.batch && req.method === 'DELETE' });
    assert.equal((await p.transport.delete(`${FAKE_API}${SOLUTION_DELETE.request.path}`)).status, 500);
    await assert.rejects(p.journal.settlePermit({ entryKey: 'solution:delete', attempt: 1 }), { code: 'RUN_NOT_PROVEN' });
    out = { state: 'proven-no-effect', ended: true, evidence: 'the operation is cancelled' };
    assert.equal(await p.journal.settlePermit({ entryKey: 'solution:delete', attempt: 1 }), 'proven-no-effect');
  });
  test('evidence of success for a permit completes its entry in the same set: the entry is never sent again', async () => {
    const w = await world();
    const p = w.open('run-a', { proofs: { 'appsetting.create': async () => 'terminal-success' } });
    await p.journal.admit({ digest: 'd1', solution: 's1', entries: [PERMIT()] });
    w.fake.dropNext({ applied: true, match: isPermitWrite });
    await assert.rejects(send(p.transport, PERMIT()), (e) => Boolean(e.obligation));
    const from = w.fake.log.length;
    assert.equal(await p.journal.settlePermit({ entryKey: 'setting:1', attempt: 1 }), 'terminal-success');
    assert.deepEqual(w.fake.log.slice(from).filter((r) => r.batch).map((r) => r.parts), [['PATCH cr0f_runs', 'PATCH cr0f_permits', 'PATCH cr0f_entries']], 'the permit and its entry move in one guarded set');
    assert.equal((await p.journal.status())[0].state, 'done');
    await assert.rejects(send(p.transport, PERMIT()), { code: 'FENCE_ENTRY_DONE' });
    const q = w.open('run-a');
    await q.journal.resume({ digest: 'd1' });
    await assert.rejects(send(q.transport, PERMIT()), { code: 'FENCE_ENTRY_DONE' });
    assert.equal(w.fake.rows('appsettings').length, 1);
  });
});

test.describe('an acceptance of a risk', () => {
  async function outstanding() {
    const w = await world();
    const a = await admitted(w, 'run-a', [PERMIT()]);
    w.fake.blankNext({ applied: true, status: 500, match: isPermitWrite });
    await send(a.transport, PERMIT());
    return { w, a };
  }
  const accept = (j) => j.acceptObligation({ entryKey: 'setting:1', attempt: 1, actor: MAKER, reason: 'the setting may exist; accepted' });
  test('of a running run is its holder\'s, behind its guard: a process that holds no lease is refused', async () => {
    const { w, a } = await outstanding();
    await assert.rejects(accept(w.open('run-a').journal), { code: 'FENCE_LOST_AUTHORITY' });
    await accept(a.journal);
    assert.equal((await a.journal.finish()).outcome, 'completed');
  });
  test('of a permit already accepted is refused', async () => {
    const { a } = await outstanding();
    await accept(a.journal);
    await assert.rejects(accept(a.journal), { code: 'RUN_OBLIGATION_SETTLED' });
  });
  test('of a closed run is bound to the run row it read: a run row that moved in between fails it', async () => {
    const { w, a } = await outstanding();
    await a.journal.finish();
    const held = w.fake.hold({ at: 'network', match: setHas('PATCH cr0f_permits') });
    const accepting = accept(w.open('run-a').journal);
    await held.arrived;
    w.fake.store.custom((api) => api.update('cr0f_runs', api.rows('cr0f_runs')[0].id, { cr0f_state: 'g9.s9' }));
    held.release();
    await assert.rejects(accepting, (e) => e.code === 'RUN_WRITE_REFUSED');
    await assert.rejects(admitted(w, 'run-b', [E.row(2)]), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
  });
});

test.describe('a takeover', () => {
  test('is one set: the run row and every coordinator at the version just read', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.row(1)]);
    const mark = w.fake.log.length;
    await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.deepEqual(w.fake.log.slice(mark).filter((r) => r.batch).map((r) => r.parts), [['PATCH cr0f_runs', 'PATCH cr0f_coords', 'PATCH cr0f_coords']]);
  });
  test('whose coordinator moved to another run after it was read fails its set and is refused', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.row(1)]);
    const held = w.fake.hold({ at: 'network', match: setHas('PATCH cr0f_coords') });
    const taking = w.open('run-a').journal.resume({ digest: 'd1' });
    await held.arrived;
    w.fake.store.custom((api) => { const c = api.rows('cr0f_coords').find((r) => /table:cr0f_item/.test(r.cr0f_body)); api.update('cr0f_coords', c.id, { cr0f_state: 'run-x', cr0f_body: JSON.stringify({ ...JSON.parse(c.cr0f_body), holder: 'run-x' }) }); });
    held.release();
    await assert.rejects(taking, { code: 'RUN_SCOPE_LOST', holder: 'run-x' });
  });
  test('that read a running run is refused once the run finished and another run holds its scope', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const held = w.fake.hold({ at: 'network', match: (req) => req.method === 'GET' && /cr0f_coords/.test(req.url) });
    const r = w.open('run-a');
    const taking = r.journal.resume({ digest: 'd1' });
    await held.arrived;
    await a.journal.finish();
    const b = await admitted(w, 'run-b', [E.row(2)]);
    held.release();
    await assert.rejects(taking, (e) => ['RUN_SCOPE_LOST', 'RUN_NOT_RUNNING'].includes(e.code));
    assert.equal(r.journal.lease(), null);
    assert.equal((await send(b.transport, E.row(2))).status, 204);
  });
  test('of two in turn, the older taker writes nothing', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.row(1)]);
    const t1 = w.open('run-a');
    await t1.journal.resume({ digest: 'd1' });
    const t2 = w.open('run-a');
    await t2.journal.resume({ digest: 'd1' });
    await assert.rejects(send(t1.transport, E.row(1)), { code: 'FENCE_LOST_AUTHORITY' });
    assert.equal(w.items().length, 0);
    assert.equal((await send(t2.transport, E.row(1))).status, 204);
  });
});

test.describe('a publish', () => {
  test('is not sent before the drafts it publishes are done', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_WAITING' });
    await send(a.transport, E.save(1));
    await send(a.transport, E.publish());
    assert.equal(w.published().formxml, '<form v="1"/>');
  });
  test('waits for the drafts before it in its plan, not for a later write of its stage', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish(), E.save(2)]);
    await send(a.transport, E.save(1));
    await send(a.transport, E.publish());
    assert.equal(w.published().formxml, '<form v="1"/>');
  });
  test('is what a later draft of its scope waits for: sent in another order, the draft is refused until the publish is done', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish(), E.save(2)]);
    await send(a.transport, E.save(1));
    await assert.rejects(send(a.transport, E.save(2)), (e) => e.code === 'FENCE_PUBLISH_WAITING' && e.waiting.includes(E.publish().key));
    await send(a.transport, E.publish());
    assert.equal(w.published().formxml, '<form v="1"/>', 'the publish carries the draft the plan put before it');
    await send(a.transport, E.save(2));
  });
  test('in flight or suspect holds back every later draft of its scope', async () => {
    const w = await world();
    const a = w.open('run-a');
    await a.journal.admit({ digest: 'd1', solution: 's1', stages: [{ name: 'one', entries: [E.save(1), E.publish()] }, { name: 'two', entries: [E.save(2)] }] });
    await send(a.transport, E.save(1));
    w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT' });
    await assert.rejects(send(a.transport, E.save(2)), { code: 'FENCE_PUBLISH_IN_FLIGHT' });
  });
  test('a process that stops after its publishing mark leaves the publish suspect to whoever finds it; abandon keeps its scope', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
    await send(a.transport, E.save(1));
    const held = w.fake.hold({ at: 'network', match: effectSet(E.publish()) });
    const sending = send(a.transport, E.publish());
    await held.arrived;
    const b = w.open('run-a');
    const st = await b.journal.resume({ digest: 'd1' });
    assert.equal(st.find((s) => s.key === 'publish:cr0f_item').state, 'suspect');
    const closed = await b.journal.abandon({ actor: MAKER, reason: 'stopped' });
    assert.deepEqual(closed.kept, ['solution:s1', 'table:cr0f_item']);
    await assert.rejects(admitted(w, 'run-b', [E.row(2)], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
    held.release();
    await assert.rejects(sending, { code: 'FENCE_LOST_AUTHORITY' });
    assert.equal(w.published().formxml, '<form v="0"/>');
  });
  test('a publishing mark sent after another process took the run over is refused at its guard: nothing is suspect', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
    await send(a.transport, E.save(1));
    const b = w.open('run-a');
    await b.journal.resume({ digest: 'd1' });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_LOST_AUTHORITY' });
    const closed = await b.journal.abandon({ actor: MAKER, reason: 'not publishing' });
    assert.deepEqual(closed.kept, []);
    await admitted(w, 'run-b', [E.row(2)], { solution: 's2' });
  });
  test('a repair refused before its own publish keeps the earlier attempt\'s suspicion: finish keeps the scope', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
    await send(a.transport, E.save(1));
    w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT' });
    w.fake.failPartNext({ contentId: 3, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_NOT_STARTED' });
    const closed = await a.journal.finish();
    assert.equal(closed.outcome, 'incomplete');
    assert.deepEqual(closed.kept, ['solution:s1', 'table:cr0f_item']);
    await assert.rejects(admitted(w, 'run-b', [E.row(2)], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
  });
  test('a repair from a resuming process, refused before its own publish, numbers its attempt past every suspicion: finish keeps the scope', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
    await send(a.transport, E.save(1));
    w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT' });
    w.fake.failPartNext({ contentId: 3, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_NOT_STARTED' });
    assert.equal((await a.journal.finish()).outcome, 'incomplete');
    // The entry is back at `begun` and no receipt exists: only the run row's ledger still names attempt 1.
    const b = w.open('run-a');
    await b.journal.resume({ digest: 'd1' });
    w.fake.failPartNext({ contentId: 3, match: effectSet(E.publish()) });
    await assert.rejects(send(b.transport, E.publish()), { code: 'FENCE_PUBLISH_NOT_STARTED' });
    const closed = await b.journal.finish();
    assert.equal(closed.outcome, 'incomplete');
    assert.deepEqual(closed.kept, ['solution:s1', 'table:cr0f_item']);
    await assert.rejects(admitted(w, 'run-b', [E.row(2)], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
  });
  test('a re-publish that succeeds clears every earlier suspicion of its scope', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
    await send(a.transport, E.save(1));
    w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT' });
    w.fake.failPartNext({ contentId: 3, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_NOT_STARTED' });
    await send(a.transport, E.publish());
    assert.equal(w.published().formxml, '<form v="1"/>');
    assert.equal((await a.journal.finish()).outcome, 'completed');
  });
  test('of everything left suspect: accepting its risk reopens the environment in the same set', async () => {
    const w = await world();
    const p = await admitted(w, 'run-p', [PUBLISH_ALL], { solution: 's2' });
    w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(PUBLISH_ALL) });
    await assert.rejects(send(p.transport, PUBLISH_ALL), { code: 'FENCE_PUBLISH_SUSPECT' });
    assert.equal((await p.journal.finish()).outcome, 'incomplete');
    await assert.rejects(admitted(w, 'run-b', [E.row(2)], { solution: 's3' }), { code: 'RUN_SCOPE_HELD', holder: 'run-p' });
    await w.open('run-p').journal.acceptObligation({ entryKey: 'publish:all', actor: MAKER, reason: 'the published layer may be torn; accepted' });
    await admitted(w, 'run-b2', [E.row(2)], { solution: 's3' });
  });
  test('a run closed with a suspect publish is resumed for its repair only, without the scopes it released', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish(), E.choice('cr0f_color'), E.row(1)]);
    await send(a.transport, E.save(1));
    w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT' });
    assert.equal((await a.journal.finish()).outcome, 'incomplete');
    await admitted(w, 'run-c', [E.choice('cr0f_color')], { solution: 's3' });
    const b = w.open('run-a');
    const st = await b.journal.resume({ digest: 'd1' });
    assert.equal(st.find((s) => s.key === 'publish:cr0f_item').state, 'suspect');
    await assert.rejects(send(b.transport, E.row(1)), { code: 'RUN_REPAIR_ONLY' });
    await send(b.transport, E.publish());
    assert.equal(w.published().formxml, '<form v="1"/>');
    const closed = await b.journal.finish();
    assert.deepEqual([closed.outcome, closed.kept], ['cancelled', []]);
    await admitted(w, 'run-b', [E.row(2)], { solution: 's2' });
  });
  test('of everything whose admission answer was lost reads every other holder again before its seal', async () => {
    const w = await world();
    const held = w.fake.hold({ at: 'network', lose: true, match: setHas('DELETE cr0f_coords') });
    await assert.rejects(admitted(w, 'run-p', [PUBLISH_ALL], { solution: 's2' }), { code: 'RUN_ADMIT_UNKNOWN' });
    const b = await admitted(w, 'run-b', [E.row(2)], { solution: 's3' });
    await held.release();
    await assert.rejects(w.open('run-p').journal.resume({ digest: 'd1', entries: [PUBLISH_ALL] }), { code: 'RUN_SCOPE_HELD', holder: 'run-b' });
    assert.equal((await send(b.transport, E.row(2))).status, 204);
    assert.equal((await b.journal.finish()).outcome, 'completed');
    await admitted(w, 'run-c', [E.row(3)], { solution: 's4' });
  });
  test('of everything and a run that holds a table exclude each other, whichever came first', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    await assert.rejects(admitted(w, 'run-p', [PUBLISH_ALL], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
    await a.journal.finish();
    const p = await admitted(w, 'run-p2', [PUBLISH_ALL], { solution: 's2' });
    await assert.rejects(admitted(w, 'run-b', [E.row(2)], { solution: 's3' }), { code: 'RUN_SCOPE_HELD', holder: 'run-p2' });
    await p.journal.finish();
    await admitted(w, 'run-b2', [E.row(2)], { solution: 's3' });
  });
});

test.describe('admission', () => {
  test('two admissions that share no scope each go out once', async () => {
    const w = await world();
    await admitted(w, 'run-0', [E.table('cr0f_zero')], { solution: 's0' });
    const runSets = () => w.fake.log.filter((r) => r.batch && r.parts.includes('POST cr0f_runs')).length;
    const before = runSets();
    const held = w.fake.hold({ at: 'network', match: setHas('POST cr0f_runs') });
    const one = admitted(w, 'run-a', [E.row(1)], { solution: 's1' }).catch((e) => e);
    await held.arrived;
    await admitted(w, 'run-b', [E.table('cr0f_other')], { solution: 's2' });
    held.release();
    const a = await one;
    assert.ok(!(a instanceof Error), a && a.message);
    assert.equal(runSets() - before, 2);
  });
  test('a global choice or a web resource changed from two solutions: the second run is refused, naming the holder', async () => {
    const w = await world();
    w.fake.defineSet('webresourceset', { idField: 'webresourceid' });
    const wr = { key: 'wr:app', kind: 'webresource.create', op: 'create', class: 'transactional', request: { method: 'POST', path: '/webresourceset', idField: 'webresourceid', id: id(700) }, body: { webresourceid: id(700), name: 'cr0f_/app.js' } };
    await admitted(w, 'run-a', [E.choice('cr0f_color'), wr]);
    await assert.rejects(admitted(w, 'run-b', [E.choice('cr0f_color')], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', scope: 'choice:cr0f_color', holder: 'run-a' });
    await assert.rejects(admitted(w, 'run-c', [wr], { solution: 's3' }), { code: 'RUN_SCOPE_HELD', scope: `webresource:${id(700)}`, holder: 'run-a' });
  });
  test('a coordinator whose holder column is empty while its body names a run holds: it is never taken as free', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1)]);
    w.fake.store.custom((api) => api.update('cr0f_coords', api.rows('cr0f_coords').find((c) => /table:cr0f_item/.test(c.cr0f_body)).id, { cr0f_state: null }));
    await assert.rejects(admitted(w, 'run-b', [E.row(2)], { solution: 's2' }), { code: 'RUN_RECORD_UNKNOWN' });
    await assert.rejects(admitted(w, 'run-p', [PUBLISH_ALL], { solution: 's3' }), { code: 'RUN_RECORD_UNKNOWN' });
    assert.equal(w.items().length, 0);
    assert.ok(a);
  });
  test('an exclusive admission that reads the sentinel but no environment coordinator holds: it does not take the environment', async () => {
    // Both rows are made in one set, so one without the other is a damaged record, or a read that is behind.
    const w = await world();
    await (await admitted(w, 'run-a', [E.row(1)])).journal.finish();
    w.fake.store.custom((api) => api.remove('cr0f_coords', api.rows('cr0f_coords').find((c) => /"scope":"environment:publish-all"/.test(c.cr0f_body)).id, {}));
    await assert.rejects(admitted(w, 'run-p', [PUBLISH_ALL], { solution: 's3' }), { code: 'RUN_RECORD_UNKNOWN' });
  });
  test('a plan that names its own conflict scopes is refused', async () => {
    const w = await world();
    await assert.rejects(admitted(w, 'run-a', [{ ...E.row(1), scopes: ['solution:s1'] }]), { code: 'RUN_SCOPES_DERIVED' });
  });
  test('an admission cut after its first chunk sends nothing until a resume completes and seals it', async () => {
    const w = await world();
    const many = Array.from({ length: 1000 }, (_, i) => E.row(i + 1));
    let chunks = 0;
    w.fake.failPartNext({ contentId: 2, status: 500, body: { error: { code: '0x80040216', message: 'cut' } }, match: (req) => setHas('POST cr0f_entries')(req) && (chunks += 1) === 2 });
    const a = w.open('run-a');
    await assert.rejects(a.journal.admit({ digest: 'd1', solution: 's1', entries: many }), { code: 'RUN_WRITE_REFUSED' });
    await assert.rejects(send(a.transport, E.row(1)), (e) => ['RUN_NOT_SEALED', 'FENCE_NO_ENTRY'].includes(e.code));
    const b = w.open('run-a');
    await assert.rejects(b.journal.resume({ digest: 'd1' }), { code: 'RUN_NOT_SEALED' });
    assert.equal(w.items().length, 0);
    await b.journal.resume({ digest: 'd1', entries: many });
    assert.equal((await send(b.transport, E.row(1))).status, 204);
  });
  test('an admission that was never sealed can be cancelled: its scopes are free again', async () => {
    const w = await world();
    w.fake.failPartNext({ contentId: 2, status: 500, body: { error: { code: '0x80040216', message: 'cut' } }, match: setHas('POST cr0f_entries') });
    await assert.rejects(w.open('run-a').journal.admit({ digest: 'd1', solution: 's1', entries: [E.row(1)] }), { code: 'RUN_WRITE_REFUSED' });
    await assert.rejects(admitted(w, 'run-b', [E.row(2)]), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
    await w.open('run-a').journal.cancelAdmission({ digest: 'd1' });
    await admitted(w, 'run-b2', [E.row(2)]);
  });
  test('an entry larger than a journal row is refused before anything is written; entries that each fit are admitted', async () => {
    const w = await world();
    const named = (n, size) => ({ ...E.row(n), request: { ...E.row(n).request, name: 'x'.repeat(size) } });
    const p = w.open('run-a', { maxBodyChars: 4000 });
    await assert.rejects(p.journal.admit({ digest: 'd1', solution: 's1', entries: [named(1, 5000)] }), { code: 'RUN_CAPACITY' });
    assert.equal(batches(w), 0);
    await w.open('run-b', { maxBodyChars: 4000 }).journal.admit({ digest: 'd1', solution: 's1', entries: [named(1, 2500), named(2, 2500), named(3, 2500)] });
  });
});

test.describe('stages under one approval', () => {
  test('hold every scope between stages; a slot that reads differently later is refused', async () => {
    const w = await world();
    const a = w.open('run-a');
    await a.journal.admit({ digest: 'd1', solution: 's1', ...STAGED });
    await send(a.transport, E.choice('cr0f_color'));
    await assert.rejects(admitted(w, 'run-b', [E.row(9)], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
    const values = await a.journal.resolveStage('use', { read: (u) => w.fake.http.get(u) });
    await a.transport.post(`${FAKE_API}/${ITEM_SET}`, { ...E.row(1).body, cr0f_color: values.color });
    assert.equal(w.items()[0].cr0f_color, values.color);
    const other = '22222222-2222-4222-8222-222222222222';
    await assert.rejects(a.journal.resolveStage('use', { read: async () => ({ status: 200, body: { value: [{ MetadataId: other }] } }) }), { code: 'RUN_SLOT_CHANGED' });
  });
  test('an entry of a later stage is not sent before every entry of the stages before it is done, with or without slots', async () => {
    const w = await world();
    const a = w.open('run-a');
    await a.journal.admit({ digest: 'd1', solution: 's1', stages: [{ name: 'one', entries: [E.row(1)] }, { name: 'two', entries: [E.row(2)] }] });
    await assert.rejects(send(a.transport, E.row(2)), (e) => e.code === 'RUN_STAGE_WAITING' && e.waiting.includes(E.row(1).key));
    assert.equal(w.items().length, 0);
    await send(a.transport, E.row(1));
    await send(a.transport, E.row(2));
  });
  test('a process that resumes the run reads every slot of a stage again before it sends with it', async () => {
    const w = await world();
    const a = w.open('run-a');
    await a.journal.admit({ digest: 'd1', solution: 's1', ...STAGED });
    await send(a.transport, E.choice('cr0f_color'));
    const values = await a.journal.resolveStage('use', { read: (u) => w.fake.http.get(u) });
    const b = w.open('run-a');
    await b.journal.resume({ digest: 'd1' });
    const colored = () => b.transport.post(`${FAKE_API}/${ITEM_SET}`, { ...E.row(1).body, cr0f_color: values.color });
    await assert.rejects(colored(), { code: 'FENCE_STAGE_UNRESOLVED' });
    let reads = 0;
    await b.journal.resolveStage('use', { read: (u) => { reads += 1; return w.fake.http.get(u); } });
    assert.equal(reads, 1, 'the stored value is read again under the new holder');
    await colored();
    assert.equal(w.items()[0].cr0f_color, values.color);
  });
  test('a slot is read only from its named predecessor, by the selector that predecessor\'s kind supports', async () => {
    const w = await world();
    const elsewhere = { ...STAGED, slots: [{ ...STAGED.slots[0], select: { path: "/GlobalOptionSetDefinitions?$filter=Name eq 'cr0f_other'", field: 'MetadataId' } }] };
    await assert.rejects(w.open('run-a').journal.admit({ digest: 'd1', solution: 's1', ...elsewhere }), (e) => e.code === 'RUN_STAGE_INVALID' && e.slot === 'color');
    const fromUpdate = {
      stages: [{ name: 'make', entries: [E.save(1)] }, { name: 'use', entries: [COLORED] }],
      slots: [{ name: 'color', from: E.save(1).key, select: { path: E.save(1).request.path, field: 'formid' }, type: 'guid' }],
    };
    await assert.rejects(w.open('run-b').journal.admit({ digest: 'd2', solution: 's1', ...fromUpdate }), (e) => e.code === 'RUN_STAGE_INVALID' && e.slot === 'color');
  });
});

test.describe('the approved request', () => {
  test('a write without the If-Match its entry was approved with, or naming another solution, is refused and nothing is sent', async () => {
    const w = await world();
    const etag = w.draft()['@odata.etag'];
    const save = { ...E.save(1), request: { ...E.save(1).request, ifMatch: etag, headers: { 'MSCRM.SolutionUniqueName': 's1' } } };
    const a = await admitted(w, 'run-a', [save]);
    const url = `${FAKE_API}/systemforms(${FORM})`;
    const sets = batches(w);
    await assert.rejects(a.transport.patch(url, save.body, { headers: { 'MSCRM.SolutionUniqueName': 's1' } }), { code: 'FENCE_HEADERS_MISMATCH' });
    await assert.rejects(a.transport.patch(url, save.body, { headers: { 'If-Match': etag, 'MSCRM.SolutionUniqueName': 's2' } }), { code: 'FENCE_HEADERS_MISMATCH' });
    assert.equal(batches(w), sets);
    assert.equal((await a.transport.patch(url, save.body, { headers: { 'If-Match': etag, 'MSCRM.SolutionUniqueName': 's1' } })).status, 204);
  });
  test('cannot be changed through what the journal hands out, nor through a body changed after the call', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    assert.throws(() => { a.journal.entries()[0].request.path = '/cr0f_others'; }, TypeError);
    const body = { ...E.row(1).body };
    const sending = a.transport.post(`${FAKE_API}/${ITEM_SET}`, body);
    body.cr0f_name = 'changed';
    await sending;
    assert.equal(w.items()[0].cr0f_name, 'item 1');
  });
  test('a PUT goes through the fence: with no admitted entry it is refused and nothing is sent', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const sets = w.fake.log.length;
    await assert.rejects(a.transport.put(`${FAKE_API}/${ITEM_SET}(${id(1)})/cr0f_name`, { value: 'x' }), { code: 'FENCE_NO_ENTRY' });
    assert.equal(w.fake.log.length, sets);
  });
  test('a lost answer of a form update is answered with the draft version, read unpublished', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1)]);
    w.fake.dropNext({ applied: true, match: effectSet(E.save(1)) });
    const mark = w.fake.log.length;
    let err;
    await assert.rejects(send(a.transport, E.save(1)), (e) => { err = e; return e.code === 'FENCE_COMMITTED_ANSWER_RECOVERED'; });
    assert.equal(err.recovered[0].etag, w.draft()['@odata.etag']);
    assert.notEqual(err.recovered[0].etag, w.published()['@odata.etag']);
    assert.ok(w.fake.log.slice(mark).some((r) => r.method === 'GET' && /RetrieveUnpublished/.test(r.url)));
  });
});

test.describe('a control write whose answer is lost is settled by a barrier and a read', () => {
  for (const applied of [true, false]) {
    const how = applied ? 'committed' : 'never read';
    test(`the permit before a write (${how}): the write goes out once and the permit settles`, async () => {
      const w = await world();
      const a = await admitted(w, 'run-a', [PERMIT(), E.row(1)]);
      w.fake.dropNext({ applied, match: setHas('POST cr0f_permits') });
      assert.equal((await send(a.transport, PERMIT())).status, 204);
      assert.equal(w.fake.rows('appsettings').length, 1);
      assert.equal((await send(a.transport, E.row(1))).status, 204, 'the holder\'s lease is the run row version after the recovery');
      assert.equal((await a.journal.finish()).outcome, 'completed');
    });
    test(`the observation of a permit's answer (${how}): it settles and the run completes`, async () => {
      const w = await world();
      const a = await admitted(w, 'run-a', [PERMIT(), E.row(1)]);
      w.fake.dropNext({ applied, match: setHas('PATCH cr0f_permits') });
      assert.equal((await send(a.transport, PERMIT())).status, 204);
      assert.equal((await send(a.transport, E.row(1))).status, 204);
      assert.equal((await a.journal.finish()).outcome, 'completed');
    });
    test(`an admission chunk (${how}): the run is admitted and sealed`, async () => {
      const w = await world();
      w.fake.dropNext({ applied, match: setHas('POST cr0f_entries') });
      const a = await admitted(w, 'run-a', [E.row(1)]);
      assert.equal((await send(a.transport, E.row(1))).status, 204);
    });
    test(`the seal (${how}): the run is running`, async () => {
      const w = await world();
      w.fake.dropNext({ applied, match: setIs('PATCH cr0f_runs') });
      const a = await admitted(w, 'run-a', [E.row(1)]);
      assert.equal((await send(a.transport, E.row(1))).status, 204);
    });
    test(`the publishing mark (${how}): the publish goes out once and nothing is suspect`, async () => {
      const w = await world();
      const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
      await send(a.transport, E.save(1));
      w.fake.dropNext({ applied, match: setIs('PATCH cr0f_runs', 'PATCH cr0f_entries') });
      await send(a.transport, E.publish());
      assert.equal(w.published().formxml, '<form v="1"/>');
      assert.equal((await a.journal.finish()).outcome, 'completed');
    });
    test(`the slot values (${how}): the stage resolves and its entry is sent`, async () => {
      const w = await world();
      const a = w.open('run-a');
      await a.journal.admit({ digest: 'd1', solution: 's1', ...STAGED });
      await send(a.transport, E.choice('cr0f_color'));
      w.fake.dropNext({ applied, match: setIs('PATCH cr0f_runs') });
      const values = await a.journal.resolveStage('use', { read: (u) => w.fake.http.get(u) });
      assert.equal((await a.transport.post(`${FAKE_API}/${ITEM_SET}`, { ...E.row(1).body, cr0f_color: values.color })).status, 204);
    });
    test(`the first use of an environment (${how}): the coordinators are read again and the run is admitted`, async () => {
      const w = await world();
      w.fake.dropNext({ applied, match: setIs('POST cr0f_coords', 'POST cr0f_coords') });
      const a = await admitted(w, 'run-a', [E.row(1)]);
      assert.equal((await send(a.transport, E.row(1))).status, 204);
    });
    test(`the admission set (${how}): admit says the outcome is unknown, and resume or a second admit settles it`, async () => {
      const w = await world();
      w.fake.dropNext({ applied, match: setHas('POST cr0f_runs') });
      const a = w.open('run-a');
      await assert.rejects(a.journal.admit({ digest: 'd1', solution: 's1', entries: [E.row(1)] }), (e) => e.code === 'RUN_ADMIT_UNKNOWN' && e.resumable === true);
      if (applied) await a.journal.resume({ digest: 'd1', entries: [E.row(1)] });
      else {
        await assert.rejects(a.journal.resume({ digest: 'd1', entries: [E.row(1)] }), { code: 'RUN_NOT_FOUND' });
        await a.journal.admit({ digest: 'd1', solution: 's1', entries: [E.row(1)] });
      }
      assert.equal((await send(a.transport, E.row(1))).status, 204);
      assert.equal((await a.journal.finish()).outcome, 'completed');
    });
    test(`the closing set (${how}): finish answers the outcome and the scopes are free`, async () => {
      const w = await world();
      const a = await admitted(w, 'run-a', [E.row(1)]);
      await send(a.transport, E.row(1));
      w.fake.dropNext({ applied, match: (req) => setHas('PATCH cr0f_coords')(req) && linesOf(req)[0] === 'PATCH cr0f_runs' });
      assert.equal((await a.journal.finish()).outcome, 'completed');
      await admitted(w, 'run-b', [E.row(2)]);
    });
  }
});

test.describe('the register', () => {
  test('names its sets: a row kind takes its set from the admitted entry, never from a prefix', () => {
    assert.equal(kindFor('POST', '/msdyn_richtextfiles'), null);
    assert.equal(kindFor('POST', '/accounts'), null);
    assert.equal(kindFor('PATCH', `/solutions(${id(1)})`), 'solution.update');
    assert.equal(classOf('solution.update'), 'permit');
    assert.equal(fits('row.create', 'POST', '/accounts', { set: 'accounts' }), true);
    assert.equal(fits('row.create', 'POST', '/accounts', { set: 'contacts' }), false);
    assert.equal(fits('row.create', 'POST', '/savedqueries', { set: 'savedqueries' }), false);
  });
  test('a row of a standard table is admitted with its set named; without it the entry is refused', async () => {
    const w = await world();
    w.fake.defineSet('accounts', { idField: 'accountid' });
    // The set is checked against the table that owns it before anything is written.
    await w.fake.http.post(`${FAKE_API}/EntityDefinitions`, { MetadataId: id(482), SchemaName: 'account', LogicalName: 'account', EntitySetName: 'accounts' });
    const acct = { key: 'acct', kind: 'row.create', op: 'create', class: 'transactional', request: { method: 'POST', path: '/accounts', set: 'accounts', table: 'account', idField: 'accountid', id: id(800) }, body: { accountid: id(800), name: 'Contoso' } };
    const a = await admitted(w, 'run-a', [acct]);
    assert.equal((await send(a.transport, acct)).status, 204);
    const { set, ...unnamed } = acct.request;
    await assert.rejects(admitted(w, 'run-b', [{ ...acct, key: 'acct2', request: unnamed }], { solution: 's2' }), { code: 'RUN_ENTRY_KIND_MISMATCH' });
  });
});

test.describe('the fenced transport owns every re-send, reads included', () => {
  const fenced = (w, a, waits) => createFencedTransport({ inner: w.fake.http, journal: a.journal, apiUrl: FAKE_API, wait: async (ms) => { waits.push(ms); } });
  test('a read answered 429 is read again after its Retry-After', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const waits = [];
    w.fake.blankNext({ applied: false, status: 429, headers: { 'Retry-After': '2' }, body: { error: { code: '0x80072322' } }, match: (req) => req.method === 'GET' });
    assert.equal((await fenced(w, a, waits).get(`${FAKE_API}/${ITEM_SET}`)).status, 200);
    assert.deepEqual(waits, [2000]);
  });
  test('a read that was a deadlock victim is read again', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const waits = [];
    w.fake.blankNext({ applied: false, status: 500, body: VICTIM, match: (req) => req.method === 'GET' });
    assert.equal((await fenced(w, a, waits).get(`${FAKE_API}/${ITEM_SET}`)).status, 200);
    assert.equal(waits.length, 1);
  });
  test('a $batch of reads answered 429 is sent again after its Retry-After', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const waits = [];
    const body = `--b1\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\nGET ${FAKE_API}/${ITEM_SET} HTTP/1.1\r\nAccept: application/json\r\n\r\n\r\n--b1--\r\n`;
    w.fake.blankNext({ applied: false, status: 429, headers: { 'Retry-After': '1' }, body: '' });
    const res = await fenced(w, a, waits).postRaw(`${FAKE_API}/$batch`, body, { headers: { 'Content-Type': 'multipart/mixed; boundary=b1' } });
    assert.equal(res.status, 200);
    assert.deepEqual(waits, [1000]);
  });
  test('a fenced set refused 400 with 1205 as its last SQL number is re-sent: one effect', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.failNext({ contentId: 3, status: 400, body: VICTIM });
    assert.equal((await send(a.transport, E.row(1))).status, 204);
    assert.equal(w.items().length, 1);
  });
  test('an SDK batch refused at one of its own parts as a deadlock victim is re-sent: one effect', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [G(E.row(1)), G(E.row(2))]);
    const sdk = buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: [1, 2].map((n) => ({ method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: E.row(n).body })) });
    w.fake.failNext({ contentId: 1, status: 500, body: VICTIM });
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } });
    assert.equal(res.status, 200);
    assert.equal(w.items().length, 2);
  });
  test('rows and the transport work without a host-chosen batch id', async () => {
    const w = await world();
    const rows = createDataverseRows({ http: w.fake.http, apiUrl: FAKE_API, tables: w.tables });
    const journal = createRunJournal({ rows, runId: 'run-a' });
    await journal.admit({ digest: 'd1', solution: 's1', entries: [E.row(1)] });
    const t = createFencedTransport({ inner: w.fake.http, journal, apiUrl: FAKE_API });
    assert.equal((await send(t, E.row(1))).status, 204);
  });
});

test.describe('closing a run', () => {
  test('a run that leaves entries unsent finishes cancelled, naming them', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1), E.row(2)]);
    await send(a.transport, E.row(1));
    const closed = await a.journal.finish();
    assert.deepEqual([closed.outcome, closed.unsent], ['cancelled', ['row:2']]);
  });
  test('a listing of permits that misses an outstanding one cannot release the run: the run row counts its obligations', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [PERMIT(), E.row(1)]);
    w.fake.dropNext({ applied: true, match: isPermitWrite });
    await assert.rejects(send(a.transport, PERMIT()), (e) => Boolean(e.obligation));
    // Every listing of permits that finish makes (it reads twice when an entry is not done) misses the outstanding one.
    for (let i = 0; i < 2; i += 1) w.fake.staleNext({ snapshot: (set) => (/permits/.test(set) ? [] : w.fake.rows(set)), match: (req) => req.method === 'GET' && /cr0f_permits/.test(req.url) });
    const closed = await a.journal.finish();
    assert.equal(closed.outcome, 'incomplete');
    await assert.rejects(admitted(w, 'run-b', [E.row(2)]), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
  });
});
