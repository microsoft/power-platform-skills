'use strict'; // @test area=build layer=root kind=behaviour

// The row proof of a build lease (engine/build/row-proof.js): what an edit's existence check (engine/gates/edit-writer.js)
// rests on. Only a trusted exact read that decoded the row at this id proves it; a lineage's proof serves that lineage only; a newer
// negative exact read removes it; an operation's proof ends with the operation and every proof with the lease. Each edit push and
// each fallback read here is a real send to a loopback server, read through the readers part's own exact read.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createRowProof } = require('../../../../../../plugins/model-apps/engine/build/row-proof.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { serve } = require('../helpers/write-root-probe.js');
const { witness, answer: emptyAnswer, failure } = require('../helpers/build-root-witness.js');

const ENV = 'https://contoso.crm.dynamics.com';
const READERS = engineBuildParts(ENV).readers;
const ROW = '11111111-1111-4111-8111-111111111111';
const PARENT = '22222222-2222-4222-8222-222222222222';
const SIBLING = '33333333-3333-4333-8333-333333333333';
const KIND = 'environmentVariableValue';
const ROW_BODY = { environmentvariablevalueid: ROW, _environmentvariabledefinitionid_value: PARENT, value: 'v' };
const exactPath = (id) => new RegExp(`/environmentvariablevalues\\(${id}\\)`, 'i');
const codeOf = (p) => failure(p).then((e) => (e && e.code) || e);

// A loopback Dataverse whose exact read of ROW answers `reply()` (the decodable row by default); every other GET an empty page.
async function org(reply = () => ({ status: 200, body: ROW_BODY })) {
  const server = await serve((s) => {
    if (s.method !== 'GET') return { status: 204, headers: { 'odata-entityid': `${server.origin}${s.path}(1)` } };
    return exactPath(ROW).test(s.path) ? reply(s) : { status: 200, body: { value: [] } };
  });
  const get = async (path) => {
    const res = await fetch(`${server.origin}/api/data/v9.2${path}`);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };
  const exactReads = () => server.seen.filter((s) => s.method === 'GET' && exactPath(ROW).test(s.path)).length;
  const pushes = () => server.seen.filter((s) => s.method === 'POST').length;
  return Object.assign(server, { get, exactReads, pushes });
}

// One plain lease of a real terminal authority whose row proof is the lease's recorder over the readers part's exact read.
function plainLease(server, proof) {
  let live = true;
  const ready = () => live;
  const rows = proof || createRowProof({ ready, read: async (kind, id) => {
    const { status } = await READERS.exactRow(server.get, kind, id);
    return status === 200 ? 'present' : status === 404 ? 'absent' : 'unknown';
  } });
  const lease = {
    ready, store: () => null, managed: false, context: { claimValue: () => { throw new Error('unused'); } },
    open: (fn) => fn({}), openManagedSet: () => Promise.reject(new Error('unused')), protectedDriver: () => Promise.reject(new Error('unused')),
    plainDriver: (_op, fn) => fn({ id: 'c1', childIds: {} }, undefined),
    push: (kind, id) => fetch(`${server.origin}/api/data/v9.2/${kind}(${id})`, { method: 'POST' }),
    rowSeen: rows.rowSeen, readRow: rows.readRow,
  };
  const authority = createTerminalAuthority({ postValue: () => Promise.reject(new Error('unused')), deleteCode: 'unused' });
  return { port: authority.port(lease), proof: rows, end: () => { live = false; } };
}
const target = { kind: KIND, id: ROW };
const edit = (port) => port.edits.run(target, (w) => w.push(undefined));

test('sequential edits of one row in one lease make ONE fallback exact read; reads that are not that exact read prove nothing', async () => {
  const server = await org();
  try {
    const { port } = plainLease(server);
    // The build's own reads that are not an accepted exact read of the row: a sibling row, a list, a filter, a next page.
    for (const path of [`/environmentvariablevalues(${SIBLING})`, '/environmentvariablevalues', `/environmentvariablevalues?$filter=environmentvariablevalueid eq ${ROW}`, '/environmentvariablevalues?$skiptoken=2']) await server.get(path);
    await edit(port);
    await edit(port);
    assert.equal(server.exactReads(), 1, 'one fallback exact read proved the row for both edits');
    assert.equal(server.pushes(), 2);
  } finally {
    await server.close();
  }
});

test('a fallback read that does not decode the row at its id refuses target-absent with zero pushes: a malformed 2xx, a 204, another row, a list', async () => {
  for (const reply of [
    { status: 200, body: { environmentvariablevalueid: ROW } },
    { status: 204 },
    { status: 200, body: { ...ROW_BODY, environmentvariablevalueid: SIBLING } },
    { status: 200, body: { value: [ROW_BODY] } },
  ]) {
    const server = await org(() => reply);
    try {
      const { port } = plainLease(server);
      let ran = 0;
      assert.equal(await codeOf(port.edits.run(target, async () => { ran += 1; })), TERMINAL_CODES.ABSENT, JSON.stringify(reply));
      assert.equal(ran, 0);
      assert.equal(server.pushes(), 0);
      assert.equal(server.exactReads(), 1);
    } finally {
      await server.close();
    }
  }
});

test('a newer negative exact read removes the proof: the next edit reads again, finds the row gone, refuses target-absent and pushes nothing', async () => {
  let gone = false;
  const server = await org(() => (gone ? { status: 404, body: { error: { code: '0x80040217' } } } : { status: 200, body: ROW_BODY }));
  try {
    const { port, proof } = plainLease(server);
    await edit(port);
    assert.equal(server.pushes(), 1);
    gone = true;
    // A protected operation's own exact read finds the row gone (the sink it is handed reports it).
    const op = proof.operation();
    op.sink(KIND, ROW, 'absent');
    op.end();
    assert.equal(await codeOf(edit(port)), TERMINAL_CODES.ABSENT);
    assert.equal(server.exactReads(), 2, 'the proof was removed, so the row was read again');
    assert.equal(server.pushes(), 1, 'nothing pushed after the row was found gone');
  } finally {
    await server.close();
  }
});

test('an operation\'s proof serves that operation only, through its own handle: never the lease\'s edits nor a sibling\'s; it ends with the operation, and a sink called late records nothing', async () => {
  let live = true;
  const proof = createRowProof({ ready: () => live, read: async () => 'unknown' });
  const a = proof.operation();
  a.sink(KIND, ROW, 'present');
  assert.equal(a.seen(KIND, ROW.toUpperCase()), true, 'the operation\'s own exact read, by its normalized id');
  assert.equal(proof.rowSeen(KIND, ROW), false, 'the lease\'s edits are not proved by an operation\'s read');
  const b = proof.operation();
  assert.equal(b.seen(KIND, ROW), false, 'a sibling operation\'s proof is not this one\'s');
  assert.equal(proof.rowSeen(KIND, ROW), false);
  b.end();
  assert.equal(a.seen(KIND, ROW), true);
  a.end();
  assert.equal(a.seen(KIND, ROW), false, 'dropped when its operation ended');
  a.sink(KIND, ROW, 'present');
  assert.equal(a.seen(KIND, ROW), false, 'a late read records nothing');
  const c = proof.operation();
  c.sink(KIND, SIBLING, 'present');
  assert.equal(c.seen(KIND, ROW), false, 'another row\'s read proves nothing of this one');
  c.sink(KIND, ROW, 'unknown');
  assert.equal(c.seen(KIND, ROW), false, 'a read that decoded nothing proves nothing');
  c.sink(KIND, ROW, 'present');
  live = false;
  assert.equal(c.seen(KIND, ROW), false, 'every proof ends with the lease');
  live = true;
  assert.equal(c.seen(KIND, ROW), false, 'and is not recorded again');
  assert.throws(() => c.sink(KIND, ROW, 'maybe'), TypeError);
});

test('an unrelated plain edit of a row a live protected operation proved makes its own ONE fallback exact read, then one push', async () => {
  const server = await org();
  try {
    const { port, proof } = plainLease(server);
    const op = proof.operation();
    op.sink(KIND, ROW, 'present');
    await edit(port);
    assert.equal(server.exactReads(), 1, 'the operation\'s proof is not the edit\'s: the edit read the row itself');
    assert.equal(server.pushes(), 1);
    op.end();
  } finally {
    await server.close();
  }
});

test('reads are ordered by when they were issued: an older present answered after a newer absent proves nothing, and a newer present stands over an older absent', async () => {
  const pending = [];
  const proof = createRowProof({ ready: () => true, read: () => new Promise((resolve) => pending.push(resolve)) });
  const older = proof.readRow(KIND, ROW);
  const newer = proof.readRow(KIND, ROW);
  pending[1]('absent');
  assert.deepEqual(await newer, { status: 404 });
  pending[0]('present');
  assert.deepEqual(await older, { status: 200 }, 'the older read still answers what it read');
  assert.equal(proof.rowSeen(KIND, ROW), false, 'but cannot re-prove a row a newer read found gone');
  const first = proof.readRow(KIND, ROW);
  const second = proof.readRow(KIND, ROW);
  pending[3]('present');
  await second;
  pending[2]('absent');
  await first;
  assert.equal(proof.rowSeen(KIND, ROW), true, 'an older absent does not remove a newer read\'s proof');
  const op = proof.operation();
  op.sink(KIND, ROW, 'absent');
  assert.equal(proof.rowSeen(KIND, ROW), false, 'an operation\'s negative read is newer than every read already answered');
  op.end();
});

test('the build root: each lease proves an edited row with its own one exact read through the readers part, over its own solution read', async () => {
  let reads = 0;
  // ROW's exact read answers its row; SIBLING's a 2xx the trusted decoder does not accept (its parent column left out).
  const serverAnswer = (s) => {
    if (s.method === 'GET' && exactPath(ROW).test(s.path)) { reads += 1; return { status: 200, body: ROW_BODY }; }
    if (s.method === 'GET' && exactPath(SIBLING).test(s.path)) return { status: 200, body: { environmentvariablevalueid: SIBLING } };
    return emptyAnswer(s);
  };
  const w = await witness({ readers: READERS, serverAnswer, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    let kept;
    for (const n of [1, 2]) {
      await w.built.withAttempt('attempt', async () => {
        const input = w.counts.inputs.configuration.at(-1);
        kept = input;
        // The work does not push: the row proof is decided before it runs.
        for (let i = 0; i < 2; i += 1) assert.deepEqual(await input.edits.run(target, async () => 'proved'), { result: 'proved' });
        assert.equal(reads, n, 'one exact read for the lease\'s two edits; a new lease proves the row again');
        let ran = 0;
        assert.equal(await codeOf(input.edits.run({ kind: KIND, id: SIBLING }, async () => { ran += 1; })), TERMINAL_CODES.ABSENT, 'a bare 2xx proves nothing');
        assert.equal(ran, 0);
      });
    }
    assert.equal(await codeOf(kept.edits.run(target, async () => 'late')), TERMINAL_CODES.LEASE, 'a finished lease proves nothing');
    assert.equal(reads, 2);
    assert.equal(w.server.seen.filter((s) => s.method !== 'GET').length, 0);
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
});
