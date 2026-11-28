'use strict';
// Fenced, receipted dispatch on the Web API fake: every write rides in one change set with its authority check (a
// conditional update of the run row) and its receipt. These are the failure scenarios the design must survive; each
// was written before the code it tests and failed first. The `control` tests show the hazard each one closes, through
// the same fake with no fence.

const test = require('node:test');
const assert = require('node:assert/strict');
const { FAKE_API } = require('./helpers/fake-dataverse-http.js');
const { settlePublish } = require('../journal/run-rows.js');
const { createFencedTransport, lastSqlNumber, digestOf } = require('../journal/fenced-transport.js');

const { ITEM_SET, FORM, PUBLISH_BODY, id, tick, effectSet, world, E, G, plan, send, admitted } = require('./helpers/fenced-world.js');

const KINDS = [
  ['a row create', () => E.row(1), (w) => w.items().length],
  ['a table create', () => E.table('cr0f_new'), (w) => w.tablesMade().length],
  ['a publish', () => E.publish(), (w) => (w.published().formxml === '<form v="0"/>' ? 0 : 1)],
];

test.describe('a sender that lost authority writes nothing', () => {
  for (const [name, entry, effect] of KINDS) {
    test(`${name}: held after it read the guard, released after another process took the run over`, async () => {
      const w = await world();
      const e = entry();
      const pre = name === 'a publish' ? [E.save(1), e] : [e];
      const a = await admitted(w, 'run-a', pre);
      if (name === 'a publish') await send(a.transport, pre[0]);
      const before = effect(w);
      const held = w.fake.hold({ at: 'network', match: effectSet(e) });
      const sending = send(a.transport, e);
      await held.arrived;
      const b = w.open('run-a');
      await b.journal.resume({ digest: 'd1' });
      await held.release();
      // A publish set that did not answer success leaves the layer suspect: the holder's next step is a re-publish.
      // A stale guard is a framed refusal before the publish: this sender knows its publish never ran in that set.
      await assert.rejects(sending, name === 'a publish' ? { code: 'FENCE_LOST_AUTHORITY', publishStarted: false } : { code: 'FENCE_LOST_AUTHORITY' });
      assert.equal(effect(w), before, 'the late set changed nothing');
    });
  }
});

test.describe('a lost answer is settled by the barrier and the receipt, with one effect', () => {
  const POINTS = [
    ['before the server read it', (w, match) => { w.fake.dropNext({ applied: false, match }); return null; }],
    ['during the set (released while the barrier waits)', (w, match) => w.fake.hold({ at: 'server', lose: true, match })],
    ['after it committed', (w, match) => { w.fake.dropNext({ applied: true, match }); return null; }],
  ];
  for (const [name, entry, effect] of KINDS) {
    for (const [point, arm] of POINTS) {
      test(`${name}, lost ${point}`, async () => {
        const w = await world();
        const e = entry();
        const pre = name === 'a publish' ? [E.save(1), e] : [e];
        const a = await admitted(w, 'run-a', pre);
        if (name === 'a publish') await send(a.transport, pre[0]);
        const before = effect(w);
        const held = arm(w, effectSet(e));
        const sending = send(a.transport, e);
        if (held) {
          await held.arrived;
          for (let i = 0; i < 5; i += 1) await tick(); // the barrier is now waiting on the row
          await held.release();
        }
        let answer;
        if (name === 'a publish' && point === 'before the server read it') {
          // No receipt after the barrier: the publish set did not answer success, so the layer is suspect and the
          // next step is a plain re-publish — never a silent re-send reported as the first one's success.
          await assert.rejects(sending, { code: 'FENCE_PUBLISH_SUSPECT', cause: 'lost-answer', next: 'republish' });
          answer = await send(a.transport, e);
          assert.ok(answer.status < 300, `the re-publish is answered a success (${answer.status})`);
        } else if (point === 'before the server read it') {
          answer = await sending;
          assert.ok(answer.status < 300, `the re-sent set is answered a success (${answer.status})`);
        } else {
          // The set committed but its answer was lost: the caller is told so, typed — never a synthesized status.
          const err = await sending.then(() => null, (x) => x);
          assert.equal(err && err.code, 'FENCE_COMMITTED_ANSWER_RECOVERED');
          assert.deepEqual(err.entryKeys, [e.key]);
          if (name !== 'a publish') assert.equal(err.recovered[0].id, e.request.id);
        }
        assert.equal(effect(w), before + 1, 'exactly one effect');
        const st = await w.open('run-a').journal.resume({ digest: 'd1' });
        const mine = st.find((s) => s.key === e.key);
        assert.equal(mine.state, 'done');
        assert.equal(mine.receipts.length, 1, 'one receipt: no duplicate set committed');
      });
    }
  }
});

test.describe('an answer the transport cannot read is a lost answer, never a success', () => {
  const CASES = [
    ['an empty 200 after the set committed', { applied: true }, 1],
    ['an empty 200 before the server read it', { applied: false }, 2],
    ['a 200 holding only the guard part', { applied: true, keepParts: ['1'] }, 1],
    ['a gateway 502 after the set committed', { applied: true, status: 502, body: 'Bad Gateway' }, 1],
  ];
  for (const [name, blank, sends] of CASES) {
    test(`${name}: settled by the barrier and the completion, one effect`, async () => {
      const w = await world();
      const a = await admitted(w, 'run-a', [E.row(1)]);
      w.fake.blankNext(blank);
      if (blank.applied) {
        await assert.rejects(send(a.transport, E.row(1)), { code: 'FENCE_COMMITTED_ANSWER_RECOVERED', entryKeys: ['row:1'] });
      } else {
        const answer = await send(a.transport, E.row(1));
        assert.ok(answer.status < 300, `answered ${answer.status}`);
      }
      assert.equal(w.items().length, 1, 'exactly one effect');
      assert.equal(w.fake.log.filter((r) => r.batch && r.parts.includes(`POST ${ITEM_SET}`)).length, sends);
      const st = await w.open('run-a').journal.resume({ digest: 'd1' });
      assert.deepEqual([st[0].state, st[0].receipts.length], ['done', 1]);
    });
  }
  test('an empty 200 for an SDK batch that committed: the caller is told it committed and its answer was lost, not an empty success', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const sdk = require('../journal/batch-wire.js').buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: [{ method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: E.row(1).body }] });
    w.fake.blankNext({ applied: true });
    await assert.rejects(a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } }), (e) => e.code === 'FENCE_COMMITTED_ANSWER_RECOVERED' && e.recovered[0].id === id(1));
    assert.equal(w.items().length, 1);
  });
  test('a refusal of the whole set (400, not multipart) that nothing committed comes back as it came, sent once', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.blankNext({ applied: false, status: 400, body: { error: { code: '0x80048d19', message: 'malformed batch' } } });
    const answer = await send(a.transport, E.row(1));
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.code, '0x80048d19');
    assert.equal(w.items().length, 0);
  });
});

test('crash after the first of ten sends: nine are plainly unsent and are each sent once', async () => {
  const w = await world();
  const entries = Array.from({ length: 10 }, (_, i) => E.row(i + 1));
  const a = await admitted(w, 'run-a', entries);
  await send(a.transport, entries[0]);
  const b = w.open('run-a');
  const st = await b.journal.resume({ digest: 'd1' });
  assert.deepEqual(st.map((s) => s.state), ['done', ...Array(9).fill('unsent')]);
    for (const e of entries.filter((x) => st.find((s) => s.key === x.key).state === 'unsent')) await send(b.transport, e);
  assert.equal(w.items().length, 10);
  await assert.rejects(send(b.transport, entries[0]), { code: 'FENCE_ENTRY_DONE' });
  await assert.rejects(send(a.transport, entries[1]), { code: /FENCE_(ENTRY_DONE|LOST_AUTHORITY)/ });
  assert.equal(w.items().length, 10);
});

test('a late publish: held back, the run abandoned, a newer draft saved — the newer draft stays unpublished', async () => {
  const w = await world();
  const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
  await send(a.transport, E.save(1));
  // The first process stalls with its publish in the network and never hears back (it crashed).
  const held = w.fake.hold({ at: 'network', match: effectSet(E.publish()) });
  const stalled = send(a.transport, E.publish());
  await held.arrived;
  // The abandoned run's publish is suspect: abandon keeps its scope until a person accepts that risk.
  const closer = w.open('run-a');
  await closer.journal.abandon({ actor: 'maker@contoso.com', reason: 'the session crashed' });
  await assert.rejects(admitted(w, 'run-b', [E.save(2)]), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
  await closer.journal.acceptObligation({ entryKey: 'publish:cr0f_item', actor: 'maker@contoso.com', reason: 'the earlier publish is superseded' });
  const b = await admitted(w, 'run-b', [E.save(2)]);
  await send(b.transport, E.save(2));
  const late = await held.release();
  assert.equal(late.status, 412, 'the late set failed at its guard');
  await assert.rejects(stalled, { code: 'FENCE_LOST_AUTHORITY' });
  assert.equal(w.published().formxml, '<form v="0"/>', 'nothing was published');
  assert.equal(w.draft().formxml, '<form v="2"/>');
});

test.describe('admission names the holder of a conflicting scope', () => {
  test('a create beside an in-flight publish of the same table', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.publish()]);
    await assert.rejects(admitted(w, 'run-b', [E.row(1)], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', holder: 'run-a', scope: 'table:cr0f_item' });
  });
  test('two runs from different solutions that touch one table', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.row(1)], { solution: 's1' });
    await assert.rejects(admitted(w, 'run-b', [E.row(2)], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
    const st = await w.open('run-b').journal.resume({ digest: 'd1' }).catch((e) => e.code);
    assert.equal(st, 'RUN_NOT_FOUND', 'nothing of the refused run was written');
  });
  test('after finish the scope is free again', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    await send(a.transport, E.row(1));
    await a.journal.finish();
    await admitted(w, 'run-b', [E.row(2)]);
  });
});

test.describe('the wire refuses what the plan did not admit', () => {
  test('a write addressed to another Web API version of the same service is its entry; another service is not', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const other = FAKE_API.replace(/v9\.2$/, 'v9.0');
    await assert.rejects(a.transport.post(`https://fabrikam.crm.dynamics.com/api/data/v9.0/${ITEM_SET}`, E.row(1).body), { code: 'FENCE_NO_ENTRY' });
    const res = await a.transport.post(`${other}/${ITEM_SET}`, E.row(1).body);
    assert.equal(res.status, 204);
    assert.equal(w.items().length, 1);
  });
  test('a write with no admitted entry is refused and nothing is sent', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const sent = w.fake.log.length;
    await assert.rejects(a.transport.post(`${FAKE_API}/${ITEM_SET}`, { cr0f_name: 'stray' }), { code: 'FENCE_NO_ENTRY' });
    await assert.rejects(a.transport.delete(`${FAKE_API}/${ITEM_SET}(${id(1)})`), { code: 'FENCE_NO_ENTRY' });
    assert.equal(w.fake.log.length, sent);
  });
  test('an entry admitted for id A cannot send id B', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const sent = w.fake.log.length;
    await assert.rejects(a.transport.post(`${FAKE_API}/${ITEM_SET}`, { cr0f_itemid: id(2), cr0f_name: 'other' }), { code: 'FENCE_NO_ENTRY' });
    assert.equal(w.fake.log.length, sent);
    assert.equal(w.items().length, 0);
  });
  test('a publish with other content than approved is refused', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.publish()]);
    await assert.rejects(a.transport.post(`${FAKE_API}/PublishXml`, { ParameterXml: '<importexportxml><entities><entity>account</entity></entities></importexportxml>' }), { code: 'FENCE_CONTENT_MISMATCH' });
  });
  test('a resume with changed content is refused', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.row(1)], { digest: 'approved' });
    await assert.rejects(w.open('run-a').journal.resume({ digest: 'changed' }), { code: 'RUN_PLAN_CHANGED' });
  });
  test('an entry that carries content must carry its digest: admission refuses it without one', async () => {
    const w = await world();
    const { body, ...bare } = E.row(1);
    await assert.rejects(w.open('run-a').journal.admit({ digest: 'd1', solution: 's1', entries: [bare] }), { code: 'RUN_ENTRY_INCOMPLETE' });
  });
  test('a create with its approved id but other content is refused and nothing is sent', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const sent = w.fake.log.length;
    await assert.rejects(a.transport.post(`${FAKE_API}/${ITEM_SET}`, { cr0f_itemid: id(1), cr0f_name: 'tampered' }), { code: 'FENCE_CONTENT_MISMATCH' });
    assert.equal(w.fake.log.length, sent);
  });
  test('raw upload bytes are compared with the approved digest', async () => {
    const w = await world();
    const approved = new Uint8Array([1, 2, 3]);
    const upload = { key: 'upload:file', kind: 'file.upload', op: 'update', class: 'permit', request: { method: 'PATCH', path: `/${ITEM_SET}(${id(1)})/cr0f_file`, set: ITEM_SET, table: 'cr0f_item', ifMatch: null }, body: approved };
    const a = await admitted(w, 'run-a', [upload]);
    const sent = w.fake.log.length;
    await assert.rejects(a.transport.patchRaw(`${FAKE_API}/${ITEM_SET}(${id(1)})/cr0f_file`, new Uint8Array([9, 9, 9])), { code: 'FENCE_CONTENT_MISMATCH' });
    assert.equal(w.fake.log.length, sent);
    const res = await a.transport.patchRaw(`${FAKE_API}/${ITEM_SET}(${id(1)})/cr0f_file`, approved);
    assert.equal(res.status, 204);
    assert.equal(w.fake.log.filter((x) => x.raw).length, 1, 'the approved bytes went out once');
  });
  test('raw upload bytes changed by the caller while the permit is being written are not what goes out', async () => {
    const w = await world();
    const caller = Buffer.from([1, 2, 3]);
    const upload = { key: 'upload:file', kind: 'file.upload', op: 'update', class: 'permit', request: { method: 'PATCH', path: `/${ITEM_SET}(${id(1)})/cr0f_file`, set: ITEM_SET, table: 'cr0f_item', ifMatch: null }, body: new Uint8Array([1, 2, 3]) };
    const a = await admitted(w, 'run-a', [upload]);
    const held = w.fake.hold({ at: 'network', match: (req) => Boolean(req.batch) && /POST \S*cr0f_permits HTTP/.test(String(req.body)) });
    const sending = a.transport.patchRaw(`${FAKE_API}/${ITEM_SET}(${id(1)})/cr0f_file`, caller);
    await held.arrived;
    caller[0] = 9;
    await held.release();
    assert.equal((await sending).status, 204);
    assert.deepEqual(w.fake.log.filter((x) => x.raw).map((x) => x.bytes), [[1, 2, 3]]);
  });
  test('a target named in the query is part of the identity: a link removal admitted for A cannot remove B', async () => {
    const w = await world();
    const ref = (n) => `/${ITEM_SET}(${id(1)})/cr0f_links/$ref?$id=${FAKE_API}/${ITEM_SET}(${id(n)})`;
    const unlink = { key: 'unlink:2', kind: 'association.delete', op: 'delete', class: 'permit', request: { method: 'DELETE', path: ref(2), set: ITEM_SET, table: 'cr0f_item', relatedTable: 'cr0f_item', ifMatch: null } };
    const a = await admitted(w, 'run-a', [unlink]);
    const sent = w.fake.log.length;
    await assert.rejects(a.transport.delete(`${FAKE_API}${ref(3)}`), { code: 'FENCE_NO_ENTRY' });
    assert.equal(w.fake.log.length, sent);
  });
  test('two same-path creates are matched by their content, in any order, each with its own receipt', async () => {
    const w = await world();
    const note = (n) => ({ key: `note:${n}`, kind: 'row.create', op: 'create', class: 'transactional', request: { method: 'POST', path: `/${ITEM_SET}`, set: ITEM_SET, table: 'cr0f_item', idField: 'cr0f_itemid', id: id(100 + n) }, body: { cr0f_itemid: id(100 + n), cr0f_name: `note ${n}` } });
    const a = await admitted(w, 'run-a', [note(1), note(2)]);
    assert.ok((await send(a.transport, note(2))).status < 300);
    assert.ok((await send(a.transport, note(1))).status < 300);
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.deepEqual(st.map((s) => s.state), ['done', 'done']);
    assert.deepEqual(w.items().map((r) => r.cr0f_name).sort(), ['note 1', 'note 2']);
  });
  test('two entries no request could tell apart are refused at admission', async () => {
    const w = await world();
    const twin = (n) => ({ key: `twin:${n}`, kind: 'row.update', op: 'update', class: 'transactional', request: { method: 'PATCH', path: `/${ITEM_SET}(${id(1)})`, set: ITEM_SET, table: 'cr0f_item', ifMatch: null }, body: { cr0f_name: 'same' } });
    await assert.rejects(admitted(w, 'run-a', [twin(1), twin(2)]), { code: 'RUN_ENTRY_AMBIGUOUS' });
  });
});

test.describe('a write that cannot be fenced leaves an obligation only a named acceptance discharges', () => {
  // An app setting: a write whose rollback inside a change set is not proven, so it is sent with a permit.
  const permitEntry = (n = 1) => ({ key: `setting:${n}`, kind: 'appsetting.create', op: 'create', class: 'permit', request: { method: 'POST', path: '/appsettings' }, body: { uniquename: `cr0f_setting${n}`, value: 'on' } });
  async function lost() {
    const w = await world();
    const a = await admitted(w, 'run-a', [permitEntry()]);
    w.fake.dropNext({ applied: true, match: (req) => !req.batch && req.method === 'POST' });
    // A lost answer is an observation of nothing: the caller gets a coded answer naming the outstanding permit, never the raw network error.
    await assert.rejects(send(a.transport, permitEntry()), (e) => e.code === 'FENCE_PERMIT_OUTSTANDING' && e.obligation && e.obligation.entryKey === 'setting:1' && e.cause && e.cause.code === 'ECONNRESET');
    return { w, a };
  }
  test('it survives finish, takeover and abandon', async () => {
    const { w, a } = await lost();
    await a.journal.finish();
    await assert.rejects(admitted(w, 'run-b', [E.row(2)]), (e) => e.code === 'RUN_SCOPE_HELD' && e.obligations.length === 1);
    const { w: w2 } = await lost();
    const taker = w2.open('run-a');
    const st = await taker.journal.resume({ digest: 'd1' });
    assert.equal(st[0].state, 'obligation');
    await taker.journal.abandon({ actor: 'maker@contoso.com', reason: 'giving up' });
    await assert.rejects(admitted(w2, 'run-b', [E.row(2)]), { code: 'RUN_SCOPE_HELD' });
  });
  test('an obligation on a later page of the journal is still found: finish keeps its scope', async () => {
    const w = await world({ pageSize: 1 });
    // The answered permit is the first row of the run's permits; the unanswered one is on the second page.
    const answered = permitEntry(2);
    const a = await admitted(w, 'run-a', [answered, permitEntry()]);
    await send(a.transport, answered);
    w.fake.dropNext({ applied: true, match: (req) => !req.batch && req.method === 'POST' });
    await assert.rejects(send(a.transport, permitEntry()), (e) => Boolean(e.obligation));
    await a.journal.finish();
    await assert.rejects(admitted(w, 'run-b', [E.row(4)]), (e) => e.code === 'RUN_SCOPE_HELD' && e.obligations.length === 1);
  });
  test('a collection answer without a value list fails closed: nothing is concluded from it', async () => {
    const { w } = await lost();
    w.fake.blankNext({ applied: false, status: 200, body: { error: 'not a collection' }, match: (req) => req.method === 'GET' && /filter/.test(req.url) });
    await assert.rejects(w.open('run-a').journal.resume({ digest: 'd1' }), { code: 'ROWS_READ_FAILED' });
  });
  test('it is discharged only by an acceptance that names the person and the risk', async () => {
    const { w, a } = await lost();
    await a.journal.finish();
    await assert.rejects(a.journal.acceptObligation({ entryKey: 'setting:1', attempt: 1 }), { code: 'RUN_ACCEPTANCE_INCOMPLETE' });
    await a.journal.acceptObligation({ entryKey: 'setting:1', attempt: 1, actor: 'maker@contoso.com', reason: 'the upload may have landed twice; accepted' });
    await admitted(w, 'run-b', [E.row(2)]);
  });
});

test.describe('a committed publish whose read-back lags', () => {
  test('is re-read, then reported as a conflict, and never sent again', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.publish()]);
    await send(a.transport, E.publish());
    let reads = 0;
    await assert.rejects(settlePublish({ readBack: async () => { reads += 1; return false; } }), { code: 'PUBLISH_READBACK_CONFLICT' });
    assert.equal(reads, 3);
    assert.equal(w.fake.log.filter((r) => r.batch && r.parts.includes('POST PublishXml')).length, 1);
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_ENTRY_DONE' });
  });
  test('settles when a re-read shows it', async () => {
    let reads = 0;
    assert.deepEqual(await settlePublish({ readBack: async () => { reads += 1; return reads === 2; } }), { settled: true, reads: 2 });
  });
});

test.describe('a deadlock is re-sent only when 1205 is the last SQL number', () => {
  const victim = { error: { code: '0x80044150', message: 'Generic SQL error. Sql ErrorCode: -2146232060 Sql Number: 1205' } };
  const wrapped = { error: { code: '0x80044150', message: 'Sql Number: 1205 ... then Sql ErrorCode: -2146232060 Sql Number: 547' } };
  test('the last number is 1205: re-sent, one effect', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.failNext({ contentId: 3, status: 500, body: victim });
    const res = await send(a.transport, E.row(1));
    assert.equal(res.status, 204);
    assert.equal(w.items().length, 1);
  });
  test('1205 earlier in the text: not re-sent, the refusal is returned as it came', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.failNext({ contentId: 3, status: 500, body: wrapped });
    const sets = w.fake.log.filter((r) => r.batch).length;
    const res = await send(a.transport, E.row(1));
    assert.equal(res.status, 500);
    assert.equal(lastSqlNumber(res.body), 547);
    assert.equal(w.fake.log.filter((r) => r.batch).length, sets + 1);
  });
});

test.describe('the caller gets the inner answer unchanged', () => {
  const wire = require('../journal/batch-wire.js');
  const PRETTY = (n) => `{\r\n  "cr0f_itemid": "${id(n)}",\r\n  "cr0f_name": "item ${n}"\r\n}`;
  test('an answer whose change-set boundary is quoted: the guard and receipts are still taken out', async () => {
    const w = await world({ quoteBoundary: true });
    const a = await admitted(w, 'run-a', [E.row(1), G(E.row(2)), G(E.row(3))]);
    assert.equal((await send(a.transport, E.row(1))).status, 204);
    const sdk = wire.buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: [2, 3].map((n) => ({ method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: E.row(n).body })) });
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } });
    assert.match(res.body, /boundary="changesetresponse_/);
    assert.deepEqual(wire.parseBatch(res.body, wire.boundaryOf(res.headers['content-type'])).map((p) => p.contentId), ['1', '2']);
  });
  test('an SDK batch of deletes (parts without a body) is fenced: an empty part carries no content', async () => {
    const w = await world();
    const del = (n) => ({ key: `del:${n}`, kind: 'row.delete', op: 'delete', class: 'transactional', group: 'dels', request: { method: 'DELETE', path: `/${ITEM_SET}(${id(n)})`, set: ITEM_SET, table: 'cr0f_item', ifMatch: '*' } });
    const a = await admitted(w, 'run-a', [E.row(1), E.row(2), del(1), del(2)]);
    await send(a.transport, E.row(1));
    await send(a.transport, E.row(2));
    const sdk = wire.buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: [1, 2].map((n) => ({ method: 'DELETE', url: `${FAKE_API}/${ITEM_SET}(${id(n)})`, headers: { 'If-Match': '*' } })) });
    assert.deepEqual(wire.parseBatch(sdk.body, wire.boundaryOf(sdk.contentType)).map((p) => p.body), ['', ''], 'the parser gives an empty part an empty body');
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } });
    assert.equal(res.status, 200);
    assert.equal(w.items().length, 0);
  });
  test('an SDK batch goes out with its own bytes: its parts are spliced around, never rebuilt', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const part = `--changeset_s1\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nPOST ${FAKE_API}/${ITEM_SET} HTTP/1.1\r\nContent-Type: application/json;type=entry\r\n\r\n${PRETTY(1)}\r\n`;
    const text = `--batch_s1\r\nContent-Type: multipart/mixed;boundary=changeset_s1\r\n\r\n${part}--changeset_s1--\r\n--batch_s1--\r\n`;
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, text, { headers: { 'Content-Type': 'multipart/mixed;boundary=batch_s1' } });
    assert.equal(res.status, 200);
    const sent = w.fake.log.filter((r) => r.batch).pop().text;
    assert.ok(sent.includes(part), 'the SDK part went out byte for byte');
    assert.equal(w.items().length, 1);
  });
  test('a refusal whose body is text keeps its line ends and trailing content', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.failNext({ contentId: 3, status: 400, body: 'line one\r\nline two\r\n\r\n' });
    const res = await send(a.transport, E.row(1));
    assert.equal(res.status, 400);
    assert.equal(res.body, 'line one\r\nline two\r\n\r\n');
  });
  test('a raw post that is not a batch keeps the raw contract: its bytes go out as given, its answer comes back as text', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const res = await a.transport.postRaw(`${FAKE_API}/${ITEM_SET}`, PRETTY(1), { headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' } });
    assert.equal(res.status, 201);
    assert.equal(typeof res.body, 'string');
    assert.equal(JSON.parse(res.body).cr0f_name, 'item 1');
    assert.ok(w.fake.log.filter((r) => r.batch).pop().text.includes(PRETTY(1)));
  });
  test('a create: 204 and the entity id; with representation: 201 and the row', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1), E.row(2)]);
    const plain = await send(a.transport, E.row(1));
    assert.equal(plain.status, 204);
    assert.equal(plain.headers['odata-entityid'], `${FAKE_API}/${ITEM_SET}(${id(1)})`);
    const rep = await a.transport.post(`${FAKE_API}/${ITEM_SET}`, E.row(2).body, { headers: { Prefer: 'return=representation' } });
    assert.equal(rep.status, 201);
    assert.equal(rep.body.cr0f_name, 'item 2');
  });
  test('a refused write: the same status and error body as unfenced, and the set rolled back', async () => {
    const w = await world();
    await w.fake.http.post(`${FAKE_API}/${ITEM_SET}`, { cr0f_name: 'item 1' });
    const unfenced = await w.fake.http.post(`${FAKE_API}/${ITEM_SET}`, { cr0f_name: 'item 1' });
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const fenced = await send(a.transport, E.row(1));
    assert.equal(fenced.status, unfenced.status);
    assert.equal(fenced.body.error.code, unfenced.body.error.code);
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.equal(st[0].state, 'unsent', 'no receipt: the set rolled back whole');
  });
  test('an SDK batch keeps its group, gains the guard and the receipts, and is answered without them', async () => {
    const { buildChangeSetBatch, parseBatch, boundaryOf } = require('../journal/batch-wire.js');
    const w = await world();
    const a = await admitted(w, 'run-a', [G(E.row(1)), G(E.row(2))]);
    const sdk = buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: [1, 2].map((n) => ({ method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: E.row(n).body })) });
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } });
    assert.equal(res.status, 200);
    const parts = parseBatch(res.body, boundaryOf(res.headers['content-type']));
    assert.deepEqual(parts.map((p) => [p.contentId, p.status]), [['1', 204], ['2', 204]]);
    assert.equal(w.items().length, 2);
  });
  test('two parts of one SDK batch that name the same path are two entries, each with its own receipt', async () => {
    const { buildChangeSetBatch } = require('../journal/batch-wire.js');
    const w = await world();
    const anon = (k, n = k === 'a' ? 201 : 202) => ({ key: `col:${k}`, kind: 'row.create', op: 'create', class: 'transactional', group: 'cols', request: { method: 'POST', path: `/${ITEM_SET}`, set: ITEM_SET, table: 'cr0f_item', idField: 'cr0f_itemid', id: id(n) }, body: { cr0f_itemid: id(n), cr0f_name: `col ${k}` } });
    const a = await admitted(w, 'run-a', [anon('a'), anon('b')]);
    const sdk = buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: ['a', 'b'].map((k) => ({ method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: anon(k).body })) });
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } });
    assert.equal(res.status, 200);
    assert.equal(w.items().length, 2);
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.deepEqual(st.map((s) => [s.key, s.state, s.receipts.length]), [['col:a', 'done', 1], ['col:b', 'done', 1]]);
  });
  const sdkBatch = () => {
    const { buildChangeSetBatch } = require('../journal/batch-wire.js');
    return buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: [1, 2].map((n) => ({ method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: E.row(n).body })) });
  };
  test('an SDK batch whose answer was lost before the server read it is re-sent once: one effect, the answer as it came', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [G(E.row(1)), G(E.row(2))]);
    const sdk = sdkBatch();
    w.fake.dropNext({ applied: false });
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } });
    assert.equal(res.status, 200);
    assert.equal(w.items().length, 2);
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.deepEqual(st.map((s) => [s.state, s.receipts.length]), [['done', 1], ['done', 1]]);
  });
  test('answer parts are chosen by Content-ID: a reordered answer gives the caller its write, and the lease the run row', async () => {
    const w = await world({ reorderParts: true });
    const a = await admitted(w, 'run-a', [E.row(1), E.row(2), E.row(3)]);
    const rep = await a.transport.post(`${FAKE_API}/${ITEM_SET}`, E.row(1).body, { headers: { Prefer: 'return=representation' } });
    assert.equal(rep.status, 201);
    assert.equal(rep.body.cr0f_name, 'item 1', 'the caller got its own row, not the run row');
    assert.equal((await send(a.transport, E.row(2))).status, 204, 'the cached lease is the run row version: the next guard passes');
    const sdk = require('../journal/batch-wire.js').buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: [{ method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: E.row(3).body, contentId: '7' }] });
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } });
    const { parseBatch, boundaryOf } = require('../journal/batch-wire.js');
    assert.deepEqual(parseBatch(res.body, boundaryOf(res.headers['content-type'])).map((p) => p.contentId), ['7']);
    assert.equal(w.items().length, 3);
  });
  test('an SDK batch of reads only is a read: it passes through with no entry', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const body = `--b1\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\nGET ${FAKE_API}/${ITEM_SET} HTTP/1.1\r\nAccept: application/json\r\n\r\n\r\n--b1--\r\n`;
    const res = await a.transport.postRaw(`${FAKE_API}/$batch`, body, { headers: { 'Content-Type': 'multipart/mixed; boundary=b1' } });
    assert.equal(res.status, 200);
  });
});

test.describe('what this engine does not know holds', () => {
  const tamper = (w, set, match, change) => w.fake.store.custom((api) => {
    const row = api.rows(set).find(match);
    const body = JSON.parse(row.cr0f_body);
    return api.update(set, row.id, { cr0f_body: JSON.stringify(change(body)) });
  });
  for (const [what, set, change, field] of [
    ['an unknown run version', 'cr0f_runs', (b) => ({ ...b, v: 3 }), 'version'],
    ['an unknown run schema', 'cr0f_runs', (b) => ({ ...b, schema: 'lease' }), 'schema'],
    ['an unknown entry op', 'cr0f_entries', (b) => ({ ...b, intent: { ...b.intent, op: 'merge' } }), 'op'],
    ['an unknown entry kind', 'cr0f_entries', (b) => ({ ...b, intent: { ...b.intent, kind: 'row.merge' } }), 'kind'],
    ['an unknown entry class', 'cr0f_entries', (b) => ({ ...b, intent: { ...b.intent, class: 'eventual' } }), 'class'],
    ['an unknown entry phase', 'cr0f_entries', (b) => ({ ...b, phase: 'sending' }), 'phase'],
  ]) {
    test(`${what} holds`, async () => {
      const w = await world();
      await admitted(w, 'run-a', [E.row(1)]);
      tamper(w, set, () => true, change);
      await assert.rejects(w.open('run-a').journal.resume({ digest: 'd1' }), { code: 'RUN_RECORD_UNKNOWN', field });
    });
  }
  test('a duplicate row where a key forbids one holds', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.row(1)]);
    w.fake.store.deleteKey('cr0f_runs', 'cr0f_k_run');
    w.fake.store.custom((api) => { const [r] = api.rows('cr0f_runs'); const { id: _, versionnumber, createdon, modifiedon, '@odata.etag': e, ...v } = r; return api.create('cr0f_runs', v); });
    await assert.rejects(w.open('run-a').journal.resume({ digest: 'd1' }), { code: 'ROWS_DUPLICATE' });
  });
});

test.describe('only an explicit takeover moves authority', () => {
  const batches = (w) => w.fake.log.filter((x) => x.batch).length;
  const isGet = (req) => req.method === 'GET' && !req.batch;

  test('a recovery after a lost answer refuses once the run was abandoned and another run holds its scopes', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.dropNext({ applied: false });
    const held = w.fake.hold({ at: 'network', match: isGet });
    const sending = send(a.transport, E.row(1));
    await held.arrived;
    await w.open('run-a').journal.abandon({ actor: 'maker@contoso.com', reason: 'stuck' });
    await admitted(w, 'run-b', [E.row(2)], { digest: 'd2' });
    await held.release();
    await assert.rejects(sending, { code: 'FENCE_LOST_AUTHORITY' });
    assert.equal(w.items().length, 0, 'the old holder wrote nothing while run-b held the scopes');
  });

  test('two recoverers of one entry: the older one refuses after another process resumed the run, one effect', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.dropNext({ applied: false });
    const second = w.fake.hold({ at: 'network', lose: true, match: (req) => req.batch && new RegExp(`^POST \\S*/${ITEM_SET} HTTP`, 'm').test(req.body) });
    const recovering = w.fake.hold({ at: 'network', match: (req) => isGet(req) && batches(w) >= 2 });
    const sending = send(a.transport, E.row(1));
    await recovering.arrived;
    const b = w.open('run-a');
    await b.journal.resume({ digest: 'd1' });
    const answer = await send(b.transport, E.row(1));
    assert.ok(answer.status < 300);
    await second.release();
    await recovering.release();
    await assert.rejects(sending, { code: 'FENCE_LOST_AUTHORITY' });
    assert.equal(w.items().length, 1, 'one effect');
  });

  test('a finished run sends nothing more, even an entry it never sent', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    await a.journal.finish();
    await admitted(w, 'run-b', [E.row(2)], { digest: 'd2' });
    await assert.rejects(send(a.transport, E.row(1)), { code: 'RUN_NOT_RUNNING' });
    assert.equal(w.items().length, 0);
  });

  test('an abandoned run sends nothing more', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    const other = w.open('run-a');
    await other.journal.abandon({ actor: 'maker@contoso.com', reason: 'stuck' });
    await assert.rejects(send(other.transport, E.row(1)), { code: 'RUN_NOT_RUNNING' });
    await assert.rejects(send(a.transport, E.row(1)), { code: 'FENCE_LOST_AUTHORITY' });
    assert.equal(w.items().length, 0);
  });

  test('a permit registered while finish scanned keeps its scope: finish closes at the version it scanned', async () => {
    const w = await world();
    const permit = { key: 'setting:1', kind: 'appsetting.create', op: 'create', class: 'permit', request: { method: 'POST', path: '/appsettings' }, body: { uniquename: 'cr0f_setting1', value: 'on' } };
    const a = await admitted(w, 'run-a', [permit]);
    const held = w.fake.hold({ at: 'network', match: (req) => isGet(req) && /cr0f_coords/.test(req.url) });
    const finishing = a.journal.finish();
    await held.arrived;
    w.fake.dropNext({ applied: true, match: (req) => !req.batch && req.method === 'POST' });
    await assert.rejects(send(a.transport, permit), (e) => Boolean(e.obligation));
    await held.release();
    const closed = await finishing;
    assert.deepEqual([closed.outcome, closed.kept], ['incomplete', ['solution:s1']], 'a permit on the solution alone keeps every scope of the run');
    await assert.rejects(admitted(w, 'run-b', [E.row(2)], { digest: 'd2' }), { code: 'RUN_SCOPE_HELD' });
  });
});

test.describe('control: the same scenarios with no fence', () => {
  test('a late create lands beside its re-send', async () => {
    const w = await world();
    const held = w.fake.hold({ at: 'network', lose: true });
    await assert.rejects(w.fake.http.post(`${FAKE_API}/${ITEM_SET}`, { cr0f_name: 'x' }));
    await w.fake.http.post(`${FAKE_API}/${ITEM_SET}`, { cr0f_name: 'X2' });
    await held.release();
    assert.equal(w.items().length, 2, 'unfenced, the lost create and its re-send both landed');
  });
  test('a late publish publishes a newer draft it never saw', async () => {
    const w = await world();
    const held = w.fake.hold({ at: 'network', lose: true });
    await assert.rejects(w.fake.http.post(`${FAKE_API}/PublishXml`, PUBLISH_BODY));
    await w.fake.http.patch(`${FAKE_API}/systemforms(${FORM})`, { formxml: '<form v="2"/>' });
    await held.release();
    assert.equal(w.published().formxml, '<form v="2"/>');
  });
});

test.describe('the register of request kinds decides what may ride in a fenced set', () => {
  const { KINDS: REGISTER, classOf, kindFor, MIN_UNDONE_ROUNDS } = require('../journal/request-kinds.js');
  test('every transactional kind cites live rounds in which a failing part after it undid it; a kind that escaped once is permit', () => {
    for (const k of REGISTER.filter((x) => classOf(x.kind) === 'transactional')) {
      assert.ok(k.evidence.undone.rounds >= MIN_UNDONE_ROUNDS && k.evidence.undone.rounds === k.evidence.undone.of, k.kind);
      assert.ok(k.evidence.note, k.kind);
    }
    const escaped = REGISTER.map((k) => (k.kind === 'view.delete' ? { ...k, evidence: { ...k.evidence, undone: { rounds: 3, of: 4 } } } : k));
    assert.equal(classOf('view.delete', escaped), 'permit');
    const slow = REGISTER.map((k) => (k.kind === 'view.delete' ? { ...k, evidence: { ...k.evidence, longestMs: 120000 } } : k));
    assert.equal(classOf('view.delete', slow), 'permit', 'a set that can run for minutes is never transactional');
    assert.equal(classOf('solution.delete'), 'permit');
    assert.equal(classOf('other'), null, 'nothing is permit by default: an unregistered kind has no class');
    assert.equal(classOf('row.merge'), null);
  });
  test('a request is matched to its kind by method and path; what is not registered has no kind', () => {
    assert.equal(kindFor('DELETE', `${FAKE_API}/savedqueries(${id(1)})?x=1`), 'view.delete');
    assert.equal(kindFor('POST', '/PublishXml'), 'publish');
    assert.equal(kindFor('DELETE', `/solutions(${id(1)})`), 'solution.delete');
    assert.equal(kindFor('POST', '/ImportSolution'), null);
  });
  test('an entry without a kind holds at admission', async () => {
    const w = await world();
    const { kind, ...bare } = E.row(1);
    await assert.rejects(admitted(w, 'run-a', [bare]), { code: 'RUN_RECORD_UNKNOWN', field: 'kind' });
  });
  test('an entry whose class is not its kind\'s is refused: a solution delete is never transactional', async () => {
    const w = await world();
    const sd = { key: 'solution:delete', kind: 'solution.delete', op: 'delete', class: 'transactional', request: { method: 'DELETE', path: `/solutions(${id(9)})`, ifMatch: '*' } };
    await assert.rejects(admitted(w, 'run-a', [sd]), { code: 'RUN_ENTRY_CLASS_MISMATCH' });
    await assert.rejects(admitted(w, 'run-a', [{ ...E.row(1), class: 'permit' }]), { code: 'RUN_ENTRY_CLASS_MISMATCH' });
    await assert.rejects(admitted(w, 'run-a', [{ ...E.publish(), class: 'transactional' }]), { code: 'RUN_ENTRY_CLASS_MISMATCH' });
    await admitted(w, 'run-a', [{ ...sd, class: 'permit' }]);
  });
  test('an entry whose request does not fit its kind is refused', async () => {
    const w = await world();
    await assert.rejects(admitted(w, 'run-a', [{ ...E.save(1), kind: 'view.update' }]), { code: 'RUN_ENTRY_KIND_MISMATCH' });
    await assert.rejects(admitted(w, 'run-a', [{ ...E.row(1), op: 'update' }]), { code: 'RUN_ENTRY_KIND_MISMATCH' });
  });
});

test.describe('a create names how a lost answer is answered: an id it chose, else its unique name', () => {
  const isGet = (req) => req.method === 'GET' && !req.batch;
  const choices = (w) => w.fake.rows('GlobalOptionSetDefinitions');
  test('a create of a kind that takes a client-chosen id is refused without one', async () => {
    const w = await world();
    const { id: _id, ...noId } = E.row(1).request;
    await assert.rejects(admitted(w, 'run-a', [{ ...E.row(1), request: noId }]), { code: 'RUN_ENTRY_INCOMPLETE' });
    const t2 = E.table('cr0f_new');
    await assert.rejects(admitted(w, 'run-a', [{ ...t2, request: { ...t2.request, idField: 'LogicalName' } }]), { code: 'RUN_ENTRY_INCOMPLETE' });
  });
  test('a create of a kind found by its natural key is refused without that key', async () => {
    const w = await world();
    const c = E.choice('cr0f_color');
    await assert.rejects(admitted(w, 'run-a', [{ ...c, request: { ...c.request, nameField: 'DisplayName' } }]), { code: 'RUN_ENTRY_INCOMPLETE' });
    const { name: _n, ...noName } = c.request;
    await assert.rejects(admitted(w, 'run-a', [{ ...c, request: noName }]), { code: 'RUN_ENTRY_INCOMPLETE' });
  });
  test('a lost answer of a natural-key create is answered with the id the service chose, found by its name: one effect', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.choice('cr0f_color')]);
    w.fake.dropNext({ applied: true });
    const err = await send(a.transport, E.choice('cr0f_color')).then(() => null, (x) => x);
    assert.equal(err && err.code, 'FENCE_COMMITTED_ANSWER_RECOVERED');
    assert.equal(choices(w).length, 1);
    assert.equal(err.recovered[0].id, choices(w)[0].id.toLowerCase());
  });
  test('when the read by its name does not find exactly one, the committed create is reported without an id, not guessed', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.choice('cr0f_color')]);
    w.fake.dropNext({ applied: true });
    const read = w.fake.hold({ at: 'network', match: (req) => isGet(req) && /GlobalOptionSetDefinitions\?/i.test(req.url) });
    const sending = send(a.transport, E.choice('cr0f_color'));
    await read.arrived;
    w.fake.store.custom((api) => api.update('GlobalOptionSetDefinitions', choices(w)[0].id, { Name: 'cr0f_renamed' }));
    await read.release();
    await assert.rejects(sending, (e) => e.code === 'FENCE_COMMITTED_ANSWER_RECOVERED' && e.recovered[0].id === null);
  });
  test('an SDK batch whose answer was lost after it committed is reported committed, each member with its client id', async () => {
    const { buildChangeSetBatch } = require('../journal/batch-wire.js');
    const w = await world();
    const a = await admitted(w, 'run-a', [G(E.row(1)), G(E.row(2))]);
    const sdk = buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: [1, 2].map((n) => ({ method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: E.row(n).body })) });
    w.fake.dropNext({ applied: true });
    const err = await a.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } }).then(() => null, (x) => x);
    assert.equal(err && err.code, 'FENCE_COMMITTED_ANSWER_RECOVERED');
    assert.deepEqual(err.recovered.map((r) => [r.entryKey, r.id]), [1, 2].map((n) => [`row:${n}`, id(n)]));
    assert.equal(w.items().length, 2);
    assert.equal(w.fake.log.filter((r) => r.batch && r.parts.includes(`POST ${ITEM_SET}`)).length, 1, 'sent once');
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.deepEqual(st.map((s) => [s.state, s.receipts.length]), [['done', 1], ['done', 1]]);
  });
});

test.describe('a publish: its receipt before it and the publish last; a set that did not answer success leaves the layer suspect', () => {
  const publishSets = (w) => w.fake.log.filter((r) => r.batch && r.parts.includes('POST PublishXml'));
  async function saved() {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.save(1), E.publish()]);
    await send(a.transport, E.save(1));
    return { w, a };
  }
  test('control: a set that fails after its publish ran tears the published layer; a re-publish repairs it', async () => {
    const { buildChangeSetBatch } = require('../journal/batch-wire.js');
    const w = await world();
    await w.fake.http.patch(`${FAKE_API}/systemforms(${FORM})`, { formxml: '<form v="1"/>' });
    const set = buildChangeSetBatch({ batchId: 'c1', changeSetId: 'c1', requests: [{ method: 'POST', url: `${FAKE_API}/PublishXml`, body: PUBLISH_BODY }, { method: 'POST', url: `${FAKE_API}/${ITEM_SET}`, body: { cr0f_name: 'x' } }] });
    w.fake.failPartNext({ contentId: 2 });
    await w.fake.http.postRaw(`${FAKE_API}/$batch`, set.body, { headers: { 'Content-Type': set.contentType } });
    assert.equal(w.published().formxml, '', 'torn');
    await w.fake.http.post(`${FAKE_API}/PublishXml`, PUBLISH_BODY);
    assert.equal(w.published().formxml, '<form v="1"/>');
  });
  test('the publishing mark is its own fenced set; the publish set is guard, completion, receipt, publish', async () => {
    const { w, a } = await saved();
    const mark = w.fake.log.length;
    await send(a.transport, E.publish());
    const sets = w.fake.log.slice(mark).filter((r) => r.batch).map((r) => r.parts);
    assert.deepEqual(sets, [['PATCH cr0f_runs', 'PATCH cr0f_entries'], ['PATCH cr0f_runs', 'PATCH cr0f_entries', 'POST cr0f_receipts', 'POST PublishXml']]);
  });
  test('a framed refusal before the publish proves it never started: the entry returns to begun, nothing is suspect', async () => {
    const { w, a } = await saved();
    w.fake.failPartNext({ contentId: 3, status: 412, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_NOT_STARTED', cause: 'receipt-conflict' });
    assert.equal(w.published().formxml, '<form v="0"/>', 'the layer is intact');
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.equal(st.find((s) => s.key === 'publish:cr0f_item').state, 'unsent');
  });
  test('the publish refused: the layer is suspect, and a re-publish is the next step', async () => {
    const { w, a } = await saved();
    w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT', cause: 'publish-refused', next: 'republish' });
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.equal(st.find((s) => s.key === 'publish:cr0f_item').state, 'suspect');
  });
  test('a run with a suspect published layer finishes incomplete and keeps the scope; a re-publish first lets it complete', async () => {
    const one = await saved();
    one.w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(one.a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT' });
    const closed = await one.a.journal.finish();
    assert.deepEqual([closed.outcome, closed.kept], ['incomplete', ['solution:s1', 'table:cr0f_item']]);
    await assert.rejects(admitted(one.w, 'run-b', [E.row(1)], { solution: 's2' }), { code: 'RUN_SCOPE_HELD', holder: 'run-a' });
    const two = await saved();
    two.w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(two.a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT' });
    await send(two.a.transport, E.publish());
    assert.equal((await two.a.journal.finish()).outcome, 'completed');
    assert.equal(two.w.published().formxml, '<form v="1"/>');
  });
  test('a suspect publish is followed by a re-publish of the same scope, as the next attempt', async () => {
    const { w, a } = await saved();
    w.fake.failPartNext({ contentId: 4, status: 500, match: effectSet(E.publish()) });
    await assert.rejects(send(a.transport, E.publish()), { code: 'FENCE_PUBLISH_SUSPECT' });
    const res = await send(a.transport, E.publish());
    assert.ok(res.status < 300);
    assert.equal(w.published().formxml, '<form v="1"/>');
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    const p = st.find((s) => s.key === 'publish:cr0f_item');
    assert.deepEqual([p.state, p.receipts.map((r) => r.attempt)], ['done', [2]]);
  });
});

test.describe('the journal is read once per run, not once per entry', () => {
  const gets = (w) => w.fake.log.filter((r) => r.method === 'GET' && !r.batch).length;
  async function measure(n) {
    const w = await world();
    const entries = Array.from({ length: n }, (_, i) => E.row(i + 1));
    const a = await admitted(w, 'run-a', entries);
    for (const e of entries) await send(a.transport, e);
    const b = w.open('run-a');
    await b.journal.resume({ digest: 'd1' });
    let at = gets(w);
    await b.journal.status();
    const status = gets(w) - at;
    at = gets(w);
    await b.journal.finish();
    return { status, finish: gets(w) - at };
  }
  test('status() and finish() read as much for twelve entries as for two', async () => {
    const two = await measure(2);
    const twelve = await measure(12);
    assert.deepEqual(twelve, two);
    assert.ok(two.status <= 3, `status read ${two.status} times`);
  });
});

test.describe('a takeover waits longer than the longest set it may have to wait for', () => {
  const del = (n) => ({ key: `table:delete:${n}`, kind: 'table.delete', op: 'delete', class: 'transactional', request: { method: 'DELETE', path: `/EntityDefinitions(${id(n)})`, table: 'cr0f_item', ifMatch: null } });
  test('a kind whose set can outlast the takeover timeout is refused admission; a short kind is admitted', async () => {
    const w = await world();
    const p = w.open('run-a', { takeoverTimeoutMs: 30000 });
    await assert.rejects(p.journal.admit({ digest: 'd1', solution: 's1', entries: plan([del(1)]) }), { code: 'RUN_KIND_TOO_SLOW', kind: 'table.delete' });
    await p.journal.admit({ digest: 'd1', solution: 's1', entries: plan([E.row(1)]) });
  });
  test('the barrier of a takeover is sent with the takeover timeout, which the run records', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.row(1)]);
    const seen = [];
    const http = { ...w.fake.http, postRaw: (u, b, o) => { if (o && o.timeoutMs) seen.push(o.timeoutMs); return w.fake.http.postRaw(u, b, o); } };
    const b = w.open('run-a', { http, takeoverTimeoutMs: 240000 });
    await b.journal.resume({ digest: 'd1' });
    assert.deepEqual(seen, [240000]);
    const run = w.fake.rows('cr0f_runs')[0];
    assert.equal(JSON.parse(run.cr0f_body).takeoverMs, 300000, 'the timeout the run was admitted with');
  });
});

test.describe('nothing is concluded from a plain read or a cut connection', () => {
  test('the state of a run is read only by a holder that passed a barrier: a process that only opened the run is refused', async () => {
    const w = await world();
    await admitted(w, 'run-a', [E.row(1)]);
    await assert.rejects(w.open('run-a').journal.status(), { code: 'FENCE_LOST_AUTHORITY' });
  });
  test('a barrier cut off by the network concludes nothing: the caller is told, and no answer is made up', async () => {
    const w = await world();
    const a = await admitted(w, 'run-a', [E.row(1)]);
    w.fake.dropNext({ applied: true });
    w.fake.dropNext({ applied: false, match: (req) => req.method === 'PATCH' && /cr0f_runs/.test(req.url) });
    await assert.rejects(send(a.transport, E.row(1)), { code: 'FENCE_OUTCOME_UNKNOWN', resumable: true });
    const st = await w.open('run-a').journal.resume({ digest: 'd1' });
    assert.equal(st[0].state, 'done', 'it had committed; only a later barrier and receipt say so');
  });
});
