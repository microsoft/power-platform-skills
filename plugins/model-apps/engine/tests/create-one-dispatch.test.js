'use strict';
// create-one's dispatch rules (engine/operations/create-one.js): what it does with a phase it does not know, where its
// retry eligibility comes from, when it may put a request on the wire, and what it remembers about a request that may
// still arrive after its answer was lost.
//
// "Held" requests are modelled by a network that keeps a request away from the environment and answers the sender
// "timed out" at once (the sender's process gives up); the test then lets the request arrive whenever the trace needs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOneOperation } = require('../operations/create-one.js');
const {
  openRunRecord, RUN_FENCED, RUN_HELD, RUN_RELEASE_REFUSED, RUN_ABANDON_REFUSED, RUN_DISPATCH_CONFLICT, MAX_FENCE_CHARS, MAX_OUTCOME_CHARS,
} = require('../journal/run-record.js');
const { MAX_BY_CHARS } = require('../journal/entry-state.js');
const { createJsonCodec } = require('../journal/json-codec.js');
const { JOURNAL_RELEASE_REFUSED } = require('../ports/journal.js');
const { createNodeFilesJournal, jsonFamily } = require('../../scripts/lib/journal-node-files.js');
const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');
const { createFakeRunTable } = require('./helpers/fake-run-table.js');
const { createViewsEnvironment, viewBody, idOf: idOfWith } = require('./helpers/views-environment.js');
const { sha256Hex } = require('./helpers/create-one-fixture.js');

const idOf = idOfWith(sha256Hex);
const ENTITY = 'contoso_project';
const KEY = 'view:contoso_project:one';
const SCOPE = `create-one:${KEY}`;
const BODY = viewBody(ENTITY, 1);
const ID = idOf(KEY);
const SOLUTION = 'contoso_solution';
const TTL = 600;
const now = () => 1000;
const fileJournal = (dir) => createNodeFilesJournal({ workspaceDir: dir, family: jsonFamily({ prefix: 'create-one.' }) });
const op = (journal, environment, extra = {}) => createOneOperation({ journal, environment, idOf, sha256Hex, kind: 'view', now, ...extra });
const ensure = (journal, environment, extra) => op(journal, environment, extra)({ key: KEY, entity: ENTITY, body: BODY });

// The network between the engine and the environment: `hold(op, n)` keeps the n-th create/publish from arriving; the
// sender is answered "timed out" at once, and `held[i].arrive()` delivers it later.
function heldNetwork(port, hold = () => false) {
  const counts = { create: 0, publish: 0 };
  const held = [];
  const sent = [];
  const wrap = (kind) => async (...args) => {
    const n = ++counts[kind];
    sent.push(kind);
    if (!hold(kind, n)) return port[kind](...args);
    held.push({ op: kind, n, arrive: () => port[kind](...args).then(() => 'committed', (e) => `refused ${e.status}`) });
    throw Object.assign(new Error(`the ${kind} timed out`), { code: 'ETIMEDOUT' });
  };
  return { port: { ...port, create: wrap('create'), publish: wrap('publish') }, held, sent };
}

// One solution's run record over the fake table, and a run of the one key.
function recordWorld() {
  const table = createFakeRunTable();
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
  const plan = { creates: [{ key: KEY, kind: 'view', entity: ENTITY, id: ID }] };
  const admit = (runId = 'run-1') => rr.admit({ runId, secret: `secret-of-${runId}`, host: 'cli', instance: 'workstation', ttlSeconds: TTL, plan });
  const resume = (runId = 'run-1') => rr.resume({ runId, secret: `secret-of-${runId}`, plan });
  const entry = () => JSON.parse(table.rows.get(SOLUTION).text).journal[SCOPE].v;
  return { table, rr, plan, admit, resume, entry };
}

test('an entry in a phase this engine does not know holds, and nothing is sent', async () => {
  const env = createViewsEnvironment();
  const journal = fileJournal(makeTempDir('create-one-dispatch-'));
  assert.equal((await ensure(journal, env.port)).status, 'published');
  const cur = await journal.read(SCOPE);
  assert.equal((await journal.replace(SCOPE, cur.revision, { ...cur.value, phase: 'publish-verified' })).ok, true);
  const sentBefore = env.sent.length;

  const out = await ensure(journal, env.port);
  assert.equal(out.status, 'held', 'a phase this engine does not know is not "published"');
  assert.match(out.reason, /does not understand/);
  assert.equal(env.sent.length, sentBefore);
});

test('a first create that failed with the row absent answers `unknown`, never a word that reads as "send it again"', async () => {
  const env = createViewsEnvironment();
  const journal = fileJournal(makeTempDir('create-one-dispatch-'));
  const port = { ...env.port, async create() { throw Object.assign(new Error('service unavailable'), { status: 503 }); } };
  const out = await ensure(journal, port);
  assert.equal(out.status, 'unknown');
  assert.equal((await journal.read(SCOPE)).value.phase, 'sending', 'the record stays at sending');
});

test('retry eligibility comes from the register by kind: a kind it does not hold, or one never recovered by id, is refused before anything is sent', () => {
  const env = createViewsEnvironment();
  const journal = fileJournal(makeTempDir('create-one-dispatch-'));
  assert.throws(() => op(journal, env.port, { kind: 'no-such-kind' }), { code: 'CREATE_KIND_REFUSED' });
  assert.throws(() => op(journal, env.port, { kind: 'relationship' }), (e) => e.code === 'CREATE_KIND_REFUSED' && /client id/.test(e.message));
  assert.throws(() => op(journal, env.port, { kind: undefined }), { code: 'CREATE_KIND_REFUSED' });
  assert.throws(() => op(journal, env.port, { resendWhenAbsent: true }), (e) => e instanceof TypeError && /register/.test(e.message));
  assert.deepEqual(env.sent, []);
});

test('a re-send on absence is decided by the register entry of the kind (a register a test injects)', async () => {
  const register = {
    clientIds: {
      'probe-proven': { liveVerified: '2026-01-01', resendWhenAbsent: true, live: { idHonoured: true, class: 'deterministic-id' } },
      'probe-unproven': { liveVerified: false, resendWhenAbsent: false },
    },
  };
  for (const [kind, second] of [['probe-proven', 'published'], ['probe-unproven', 'held']]) {
    const env = createViewsEnvironment();
    const journal = fileJournal(makeTempDir('create-one-dispatch-'));
    const net = heldNetwork(env.port, (o, n) => o === 'create' && n === 1);
    assert.equal((await ensure(journal, net.port, { kind, register })).status, 'unknown');
    assert.equal((await ensure(journal, net.port, { kind, register })).status, second, kind);
    assert.deepEqual(net.sent.filter((s) => s === 'create').length, kind === 'probe-proven' ? 2 : 1, kind);
  }
});

test('a run that loses the record between recording its intent and its send sends nothing', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const a = await w.admit();
  const j = a.handle.journal(createJsonCodec());
  let tookOver = false;
  // B (a second process of the same run) takes the record over right after A's intent became durable.
  const interleaved = {
    ...j,
    async replace(...args) {
      const r = await j.replace(...args);
      if (!tookOver) { tookOver = true; await w.resume(); }
      return r;
    },
  };
  await assert.rejects(ensure(interleaved, env.port), { code: RUN_FENCED });
  assert.deepEqual(env.sent, [], 'nothing on the wire from A');
});

test('a recovery re-send is also checked: a run that loses the record while it reads the row sends nothing', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o, n) => o === 'create' && n === 1);
  const a1 = await w.admit();
  assert.equal((await ensure(a1.handle.journal(createJsonCodec()), net.port)).status, 'unknown');

  // A's next process resumes and reads the row; B resumes the same run while A's read is answered.
  const a2 = await w.resume();
  let tookOver = false;
  const port = { ...net.port, async readSaved(id) { const r = await net.port.readSaved(id); if (!tookOver) { tookOver = true; await w.resume(); } return r; } };
  await assert.rejects(ensure(a2.handle.journal(createJsonCodec()), port), (e) => e.code === RUN_FENCED || (e.cause && e.cause.code === RUN_FENCED));
  assert.deepEqual(net.sent, ['create'], 'only the first life\'s create ever left');
});

test('a create that may still arrive forbids deleting the row: the late request would make it again (asked before it arrives)', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o, n) => o === 'create' && n === 1);
  const a = await w.admit();
  assert.equal((await ensure(a.handle.journal(createJsonCodec()), net.port)).status, 'unknown');

  const b = await w.resume();
  assert.equal((await b.handle.mayDelete(SCOPE)).ok, false, 'outstanding: no delete');
  assert.equal((await ensure(b.handle.journal(createJsonCodec()), net.port)).status, 'published', 'the re-send of a proven kind makes the row');
  const verdict = await b.handle.mayDelete(SCOPE);
  assert.equal(verdict.ok, false, 'A\'s request is bounded by the row only while the row exists');
  assert.match(verdict.reason, /#1/);
  assert.deepEqual((await b.handle.finish({ outcome: 'succeeded' })).state, 'ended');

  // A teardown in a later run asks the same question and gets the same answer.
  const teardown = await w.admit('run-2');
  assert.equal((await teardown.handle.mayDelete(SCOPE)).ok, false);

  // Why: had the row been deleted, A's late request would make it again.
  env.saved.delete(ID);
  assert.equal(await net.held[0].arrive(), 'committed');
  assert.ok(env.saved.has(ID), 'the deleted row is back');
});

test('the journal\'s own release cannot drop the evidence a delete is refused by, nor rewrite it', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o, n) => o === 'create' && n === 1);
  const a = await w.admit();
  await ensure(a.handle.journal(createJsonCodec()), net.port);
  const b = await w.resume();
  const journal = b.handle.journal(createJsonCodec());
  assert.equal((await ensure(journal, net.port)).status, 'published');
  const cur = await journal.read(SCOPE);
  assert.equal(cur.value.dispatches[0].status, 'row-bounded');

  await assert.rejects(journal.release(SCOPE, cur.revision), { code: JOURNAL_RELEASE_REFUSED });
  const rewritten = { ...cur.value, dispatches: cur.value.dispatches.map((d) => ({ ...d, status: 'answered' })) };
  await assert.rejects(journal.replace(SCOPE, cur.revision, rewritten), { code: JOURNAL_RELEASE_REFUSED });
  assert.deepEqual((await journal.read(SCOPE)).value, cur.value, 'the entry is as it was');
  const verdict = await b.handle.mayDelete(SCOPE);
  assert.equal(verdict.ok, false, 'the delete is still refused');
  assert.match(verdict.reason, /#1/);
});

test('a create that may still arrive forbids deleting the row even after it was refused somewhere unseen (arrives first)', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o, n) => o === 'create' && n === 1);
  const a = await w.admit();
  await ensure(a.handle.journal(createJsonCodec()), net.port);
  const b = await w.resume();
  assert.equal((await ensure(b.handle.journal(createJsonCodec()), net.port)).status, 'published');
  // A's request arrives now and is refused; the engine never hears that answer, so nothing it holds changes.
  assert.equal(await net.held[0].arrive(), 'refused 412');
  assert.equal((await b.handle.mayDelete(SCOPE)).ok, false);
  assert.deepEqual(w.entry().dispatches.map((d) => [d.n, d.op, d.status]), [[1, 'create', 'row-bounded'], [2, 'create', 'answered'], [3, 'publish', 'answered']]);
});

test('a publish answer is recorded before the published layer is read: a failed read-back is settled later by content, never attested, never re-sent', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port);
  let reads = 0;
  const port = { ...net.port, async readPublished(id) { reads += 1; if (reads === 1) throw Object.assign(new Error('read timed out'), { code: 'ETIMEDOUT' }); return env.port.readPublished(id); } };
  const a = await w.admit();
  await assert.rejects(ensure(a.handle.journal(createJsonCodec()), port), /read timed out/);
  assert.deepEqual(w.entry().dispatches.map((d) => [d.op, d.status]), [['create', 'answered'], ['publish', 'answered']], 'the publish answer is durable');

  const b = await w.resume();
  assert.equal((await ensure(b.handle.journal(createJsonCodec()), port)).status, 'published');
  assert.deepEqual(net.sent, ['create', 'publish'], 'no second publish');
  assert.equal(w.entry().phase, 'published');
  assert.ok(w.entry().dispatches.every((d) => d.status === 'answered'), 'nothing attested');
  assert.equal((await b.handle.finish({ outcome: 'succeeded' })).state, 'ended');
});

test('a publish answer that could not be recorded stays outstanding and holds', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port);
  const port = { ...net.port, async publish(entity) { await net.port.publish(entity); w.table.failNext('update'); } };
  const a = await w.admit();
  await assert.rejects(ensure(a.handle.journal(createJsonCodec()), port));
  assert.equal(w.entry().dispatches.find((d) => d.op === 'publish').status, 'outstanding');

  const b = await w.resume();
  const out = await ensure(b.handle.journal(createJsonCodec()), port);
  assert.equal(out.status, 'held');
  assert.match(out.reason, /may still arrive/);
  assert.deepEqual(net.sent, ['create', 'publish']);
});

test('a publish whose answer was lost stays held when the published layer shows the content: only a person releases it', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o, n) => o === 'publish' && n === 1);
  const a = await w.admit();
  assert.equal((await ensure(a.handle.journal(createJsonCodec()), net.port)).status, 'held');

  // Another writer publishes the same table: the published layer now shows the intended content.
  await env.port.publish(ENTITY);
  const b = await w.resume();
  const out = await ensure(b.handle.journal(createJsonCodec()), net.port);
  assert.equal(out.status, 'held', 'matching published content does not discharge a publish that may still arrive');
  assert.match(out.reason, /may still arrive/);
  assert.deepEqual(net.sent, ['create', 'publish'], 'and it is not sent again');
  assert.equal((await b.handle.finish({ outcome: 'succeeded' })).state, 'held');
  await assert.rejects(w.admit('run-2'), { code: RUN_HELD });

  // An evidenced release cannot call the publish answered, nor discharge it by the published content.
  w.table.advance(TTL * 1000 + 1);
  const first = await w.rr.inspect();
  w.table.advance(120000);
  const second = await w.rr.inspect();
  const answered = async (scope, v) => ({ value: { ...v, phase: 'published', dispatches: v.dispatches.map((d) => (d.op === 'publish' ? { ...d, status: 'answered' } : d)) } });
  await assert.rejects(w.rr.releaseByEvidence({ first, second, settle: answered, by: 'admin' }), (e) => e.code === RUN_RELEASE_REFUSED && /own answer/.test(e.message));

  // A person attests it, accepting that the request may still arrive.
  const attested = async (scope, v) => ({ value: { ...v, phase: 'published', dispatches: v.dispatches.map((d) => (d.status === 'outstanding' ? { ...d, status: 'attested', by: 'admin' } : d)) } });
  assert.equal((await w.rr.releaseByEvidence({ first, second, settle: attested, by: 'admin' })).released, true);
  assert.ok((await w.admit('run-2')).handle);

  // What the attestation accepted: B saves a new draft, A's old publish arrives, and publishes B's draft.
  env.saved.set(ID, { ...env.saved.get(ID), name: 'Draft by B' });
  assert.equal(await net.held[0].arrive(), 'committed');
  assert.equal(env.published.get(ID).name, 'Draft by B');
});

// A port that refuses the first `times` requests of `op` with `status` (an answer from the server), then lets them through.
function refusing(port, op, times, status = 403) {
  let left = times;
  return { ...port, async [op](...args) { if (left > 0) { left -= 1; throw Object.assign(new Error('forbidden'), { status }); } return port[op](...args); } };
}

test('requests the server refused do not use up the entry: once the refusal is fixed, the next attempt is sent and succeeds', async () => {
  for (const op of ['create', 'publish']) {
    const w = recordWorld();
    const env = createViewsEnvironment();
    const net = heldNetwork(refusing(env.port, op, 4));
    const { port } = net;
    const a = await w.admit();
    for (let i = 1; i <= 4; i += 1) {
      const out = await ensure(a.handle.journal(createJsonCodec()), port);
      assert.equal(out.status, 'held', `${op} attempt ${i}`);
      assert.match(out.reason, /was refused \(403\)/, `${op} attempt ${i} was sent and refused, not stopped by a cap`);
    }
    assert.equal((await ensure(a.handle.journal(createJsonCodec()), port)).status, 'published', op);
    assert.equal(net.sent.filter((s) => s === op).length, 5, `${op}: every attempt was sent`);
    assert.ok(w.entry().dispatches.length <= 5, 'refused requests are folded into a count, so the entry stays bounded');
    assert.equal(w.entry().refusedEarlier, 4, 'and the count says how many were refused');
    assert.deepEqual(w.table.budgetViolations, []);
  }
});

test('requests whose outcome is not known still stop at the cap, and the hold says which are not known', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o) => o === 'create');
  const a = await w.admit();
  for (let i = 0; i < 3; i += 1) assert.equal((await ensure(a.handle.journal(createJsonCodec()), net.port)).status, 'unknown');
  const out = await ensure(a.handle.journal(createJsonCodec()), net.port);
  assert.equal(out.status, 'held');
  assert.match(out.reason, /#1 \(outstanding\), #2 \(outstanding\), #3 \(outstanding\)/);
  assert.doesNotMatch(out.reason, /none is proven/);
  assert.equal(net.sent.length, 3);
});

test('an entry whose every request was refused may be abandoned: it is no obligation, kept compact, and a later run may try again', async () => {
  const w = recordWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port);
  const port = refusing(net.port, 'create', 2);
  const a = await w.admit();
  await ensure(a.handle.journal(createJsonCodec()), port);
  await ensure(a.handle.journal(createJsonCodec()), port);
  await a.handle.abandon(SCOPE);
  assert.deepEqual(w.entry(), { ...w.entry(), phase: 'abandoned', dispatches: [], refusedEarlier: 2 });
  assert.equal((await a.handle.mayDelete(SCOPE)).ok, true, 'nothing this entry sent made the row');
  const done = await a.handle.finish({ outcome: 'succeeded' });
  assert.equal(done.state, 'ended');
  assert.deepEqual(done.obligations, [], 'not an obligation');

  const b = await w.admit('run-2');
  assert.deepEqual(b.obligations, []);
  assert.equal((await ensure(b.handle.journal(createJsonCodec()), port)).status, 'published', 'the key planned again is sent again');
  assert.equal(w.entry().refusedEarlier, 2);
});

test('an entry may not be abandoned while a request it sent may still arrive, made the row, or is not understood', async () => {
  const cases = [
    ['a create that may still arrive', heldNetwork(createViewsEnvironment().port, (o) => o === 'create').port],
    ['a create refused after an earlier one timed out', (() => { let n = 0; const env = createViewsEnvironment(); return { ...env.port, async create() { n += 1; throw Object.assign(new Error('x'), n === 1 ? { code: 'ETIMEDOUT' } : { status: 403 }); } }; })()],
    ['a row made and published', createViewsEnvironment().port],
  ];
  for (const [what, port] of cases) {
    const w = recordWorld();
    const a = await w.admit();
    await ensure(a.handle.journal(createJsonCodec()), port);
    if (what.includes('refused after')) await ensure(a.handle.journal(createJsonCodec()), port);
    const before = w.entry();
    await assert.rejects(a.handle.abandon(SCOPE), { code: RUN_ABANDON_REFUSED }, what);
    assert.deepEqual(w.entry(), before, `${what}: nothing written`);
  }
  const w = recordWorld();
  const a = await w.admit();
  await assert.rejects(a.handle.abandon(SCOPE), { code: RUN_ABANDON_REFUSED }, 'no entry at all');
});
// Three keys of one run: two views of one table, one of another.
const KEYS = [['view:contoso_project:one', ENTITY], ['view:contoso_project:two', ENTITY], ['view:contoso_other:one', 'contoso_other']];
function threeKeyWorld() {
  const table = createFakeRunTable();
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
  const plan = { creates: KEYS.map(([key, entity]) => ({ key, kind: 'view', entity, id: idOf(key) })) };
  const admit = (runId = 'run-1') => rr.admit({ runId, secret: `secret-of-${runId}`, host: 'cli', instance: 'workstation', ttlSeconds: TTL, plan });
  const resume = (runId = 'run-1') => rr.resume({ runId, secret: `secret-of-${runId}`, plan });
  const ensureKey = (handle, port, i) => op(handle.journal(createJsonCodec()), port)({ key: KEYS[i][0], entity: KEYS[i][1], body: viewBody(KEYS[i][1], i + 1) });
  return { table, rr, plan, admit, resume, ensureKey };
}
const conflict = (e) => e.code === RUN_DISPATCH_CONFLICT || (e.cause && e.cause.code === RUN_DISPATCH_CONFLICT);

test('in one run, with no finish between, a publish of a table is refused while another entry\'s publish of it may still arrive', async () => {
  const w = threeKeyWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o, n) => o === 'publish' && n === 1);
  const { handle } = await w.admit();
  assert.equal((await w.ensureKey(handle, net.port, 0)).status, 'held', 'the first publish of the table is in flight');

  await assert.rejects(w.ensureKey(handle, net.port, 1), (e) => conflict(e) && /#2 .*contoso_project/.test(e.message));
  assert.deepEqual(net.sent, ['create', 'publish', 'create'], 'the second view was created, and its publish never left');

  // Another table's publish publishes only that table: the late publish of the first cannot publish its row, and its
  // publish cannot publish the first table's draft, so it is not a conflict.
  assert.equal((await w.ensureKey(handle, net.port, 2)).status, 'published');
});

test('a resumed process of the run is gated the same way before it finishes', async () => {
  const w = threeKeyWorld();
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o, n) => o === 'publish' && n === 1);
  const a = await w.admit();
  await w.ensureKey(a.handle, net.port, 0);

  const b = await w.resume();
  await assert.rejects(w.ensureKey(b.handle, net.port, 1), conflict, 'resumed before finish');
  assert.equal((await b.handle.finish({ outcome: 'failed' })).state, 'held');
});

test('an entry this engine does not understand conflicts with every send, and a send nothing records is refused', async () => {
  const w = threeKeyWorld();
  const { handle } = await w.admit();
  await assert.rejects(handle.mayDispatch(`create-one:${KEYS[2][0]}`), (e) => e.code === RUN_DISPATCH_CONFLICT && /recorded/.test(e.message));
  const rec = JSON.parse(w.table.rows.get(SOLUTION).text);
  rec.journal['create-one:view:x'] = { r: rec.seq, s: 1, v: { schemaVersion: 2, kind: 'future-kind', id: 'x', expectedSha256: '0'.repeat(64), entity: 'contoso_x', phase: 'published', dispatches: [] } };
  w.table.plant(SOLUTION, JSON.stringify(rec));
  const env = createViewsEnvironment();
  await assert.rejects(w.ensureKey(handle, env.port, 2), (e) => conflict(e) && /create-one:view:x/.test(e.message));
  assert.deepEqual(env.sent, []);
});
test('the gate: a key whose own entry holds another request in flight is refused, except a proven-refusal kind\'s create re-send', () => {
  const { dispatchConflict } = require('../journal/dispatch-gate.js');
  const d = (n, op, status) => ({ n, op, at: n, status });
  const rec = (dispatches, kind = 'view') => ({ journal: { s: { s: 1, v: { kind, entity: 'e', dispatches } } } });
  const open = () => 'open';
  const proven = (v) => v.kind === 'view';
  assert.equal(dispatchConflict(rec([d(1, 'create', 'outstanding'), d(2, 'create', 'outstanding')]), 's', open, proven), null);
  assert.match(dispatchConflict(rec([d(1, 'create', 'outstanding'), d(2, 'create', 'outstanding')], 'chart'), 's', open, proven), /#1 \(create\)/);
  assert.match(dispatchConflict(rec([d(1, 'create', 'outstanding'), d(2, 'publish', 'outstanding')]), 's', open, proven), /#1 \(create\)/);
  assert.match(dispatchConflict(rec([d(1, 'publish', 'outstanding'), d(2, 'publish', 'outstanding')]), 's', open, proven), /#1 \(publish\)/);
  assert.equal(dispatchConflict(rec([d(1, 'create', 'row-bounded'), d(2, 'publish', 'outstanding')]), 's', open, proven), null);
});
test('a later plan that names a key again finds its own row through the binding kept while another plan left the key out', async () => {
  const table = createFakeRunTable();
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
  const env = createViewsEnvironment();
  const planOf = (...i) => ({ creates: i.map((k) => ({ key: KEYS[k][0], kind: 'view', entity: KEYS[k][1], id: idOf(KEYS[k][0]) })) });
  const runWith = async (runId, ...i) => {
    const { handle } = await rr.admit({ runId, secret: `secret-of-${runId}`, host: 'cli', instance: 'workstation', ttlSeconds: TTL, plan: planOf(...i) });
    const out = [];
    for (const k of i) out.push((await op(handle.journal(createJsonCodec()), env.port)({ key: KEYS[k][0], entity: KEYS[k][1], body: viewBody(KEYS[k][1], k + 1) })).status);
    assert.equal((await handle.finish({ outcome: 'succeeded' })).state, 'ended');
    return out;
  };
  assert.deepEqual(await runWith('run-a', 0, 2), ['published', 'published']);
  assert.deepEqual(await runWith('run-b', 2), ['published'], 'this plan leaves the first key out');
  const binding = JSON.parse(table.rows.get(SOLUTION).text).journal[`create-one:${KEYS[0][0]}`];
  const sent = env.sent.length;
  assert.deepEqual(await runWith('run-a2', 0, 2), ['published', 'published'], 'recognised, not held');
  assert.equal(env.sent.length, sent, 'nothing was sent again');
  // Kept as a binding: the intent and the number of its last request, and no request detail.
  assert.deepEqual(binding.v, { ...binding.v, phase: 'published', answeredEarlier: 2, dispatches: [] });
  assert.deepEqual(Object.keys(binding.v).sort(), ['answeredEarlier', 'dispatches', 'entity', 'expectedSha256', 'id', 'kind', 'phase', 'schemaVersion']);
});

// Text the record keeps is written as ASCII JSON: every code unit outside ASCII is escaped to six characters (\u00e9).
// The longest text a bound of n allows that is (almost) all non-ASCII: as many as fit at six each, the rest ASCII.
const wide = (n) => '\u00e9'.repeat(Math.floor(n / 6)) + 'x'.repeat(n % 6);
// One process of the run sends a publish that never arrives, a newer one takes the run with the longest fence and
// finishes it with the longest outcome, and a person attests the publish under the longest name — all non-ASCII. One
// code unit more than each bound is refused before anything is written, though it is far fewer code units than the bound.
async function widestRelease(w, ensureIt) {
  const env = createViewsEnvironment();
  const net = heldNetwork(env.port, (o) => o === 'publish');
  const a = await w.admit();
  assert.equal((await ensureIt(a.handle, net.port)).status, 'held');
  const resume = (fence) => w.rr.resume({ runId: 'run-1', secret: 'secret-of-run-1', plan: w.plan, fence });
  await assert.rejects(resume(`${wide(MAX_FENCE_CHARS)}\u00e9`), TypeError);
  const b = await resume(wide(MAX_FENCE_CHARS));
  await assert.rejects(b.handle.finish({ outcome: `${wide(MAX_OUTCOME_CHARS)}\u00e9` }), TypeError);
  assert.equal((await b.handle.finish({ outcome: wide(MAX_OUTCOME_CHARS) })).state, 'held');
  w.table.advance(TTL * 1000 + 1);
  const first = await w.rr.inspect();
  w.table.advance(120000);
  const second = await w.rr.inspect();
  const attestedBy = (by) => async (scope, v) => ({ value: { ...v, phase: 'published', dispatches: v.dispatches.map((d) => (d.status === 'outstanding' ? { ...d, status: 'attested', by } : d)) } });
  const longer = `${wide(MAX_BY_CHARS)}\u00e9`;
  await assert.rejects(w.rr.releaseByEvidence({ first, second, settle: attestedBy(longer), by: longer }), { code: RUN_RELEASE_REFUSED });
  const by = wide(MAX_BY_CHARS);
  const attested = attestedBy(by);
  assert.equal((await w.rr.releaseByEvidence({ first, second, settle: attested, by })).released, true);
  assert.deepEqual(w.table.budgetViolations, []);
}

test('the longest text a one-create run may write — fence, outcome and attester, all non-ASCII — fits what admission reserved', async () => {
  const w = recordWorld();
  await widestRelease(w, (handle, port) => ensure(handle.journal(createJsonCodec()), port));
});

test('the same, beside bindings an earlier run left in the record', async () => {
  const w = threeKeyWorld();
  const env = createViewsEnvironment();
  const earlier = await w.admit('run-0');
  for (const i of [0, 2]) assert.equal((await w.ensureKey(earlier.handle, env.port, i)).status, 'published');
  assert.equal((await earlier.handle.finish({ outcome: 'succeeded' })).state, 'ended');
  await widestRelease(w, (handle, port) => w.ensureKey(handle, port, 1));
});
