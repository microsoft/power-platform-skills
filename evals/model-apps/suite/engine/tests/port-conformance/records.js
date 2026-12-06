'use strict';
// Conformance cases for a `records` port (engine/ports/records.js), for any host. Register them with a fixture factory:
//
//   registerRecordsConformance('memory host', async () => fixture)
//
// A fixture is made fresh for every case, over an empty store:
//   port                 the records port under test;
//   elapse(ms)           let `ms` pass on the clock the 'record' family's bounded wait runs on;
//   recordWaitMs?        that bound, when the host has one to state (the wait cases run only then);
//   inject?(target, s)   an injected failure for the next call ('records.write' { kind[, committed] }, 'records.lock'
//                        { kind: 'transient' } — the next lock create fails for a moment, as a file being deleted can refuse a
//                        create on Windows — and the others the in-memory host takes); the injection cases run only when the
//                        host can inject;
//   damage?(name, kind)  make a record unreadable in place (a damaged file, for one on disk);
//   plantLease?(name, family, holder, lock?)  a lease another holder has: 'live', 'dead' (proven dead), 'unknown' (alive or not,
//                        it cannot be proven: another machine's token whose pid names no process here, so the snapshot family's
//                        pid rule reclaims it and every other family holds it), 'no-pid' (a readable token with a time and no
//                        process in it) or 'unreadable' (a
//                        lock whose token cannot be read, planted at the clock's now); `lock: 'legacy'` plants only the pages
//                        family's legacy lock, as an old writer holds it;
//   releasePlanted?(name, family, lock?)  let a planted lease go, as its holder would;
//   foldsCase?           whether the volume the locks live on takes two names that differ only in case for one file — MEASURED
//                        by the fixture on that very volume, never assumed from the platform (the pages case runs only when given);
//   listMax?             the most entries a listing gives before it is overflow (the overflow case runs only then);
//   finish({ misuse })   the host's own end-of-case checks; `misuse` is how many calls the case made that the contract refuses
//                        on purpose, so a host that records refused calls can expect exactly that many;
//   writeInjections?     the write outcomes `inject('records.write', …)` can force on a write under a lease (by default busy,
//                        unreadable and conflict; a file system's write answers no busy, so its fixture leaves busy out);
//   damageKind?          the unreadable kind `damage` makes (by default 'damaged'; a host that never judges a format, a file
//                        system, makes something that is not a plain file: 'not-a-file');
//   deadStamp?() / foreignStamp?()  an owner stamp of an incarnation proven ended, and one whose fate the host cannot know (the
//                        owner cases run only with both);
//   another?()           a records port of another store instance (over the same folder, for a host on disk): a lease it
//                        lends is one this port never lent (./records-pages.js).
// Unguarded writes (`unguarded`, publish and retire) and the owner service are tested where the port offers them, on the
// distrust marker 'apply-snapshot.distrust.<id>.json' — the kind today's runs write without a lock, under a name they mint —
// and on the page kinds, each under the outer scope its row names (./records-pages.js, part of this suite).
// The cases use the write capability the port advertises: 'cas' through write/remove with ifVersion, 'under-lease' through
// createExclusive and the two writes made under a 'record' lease. `families` is the port's own declaration of each lease family
// and what a holder of it may write; LEASE_TABLE is the disk protocol each family follows. The record names a case writes are
// spelled out here, as the workspace names them, rather than taken from the contract's namespace: the snapshot record
// 'apply-snapshot.json', the configuration state 'configuration-create-state.v1.json' with its quarantine marker and archive,
// and names of no known kind ('fence/a', 'receipt/…') that a lease only ever replaces or removes.

const test = require('node:test');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { registerPageCases } = require('./records-pages.js');
const {
  checkRecords, checkRecordRead, checkRecordProbe, checkRecordWrite, checkRecordList, checkLeaseOutcome, LEASE_TABLE,
  takeRecordPublish, takeOwnerName, takeOwnerStamp, takeOwnerVerdict, OWNER_EXPIRY_MS,
} = require('../../../../../../plugins/model-apps/engine/ports/records.js');

const SNAPSHOT = 'apply-snapshot.json';
const STATE = 'configuration-create-state.v1.json';
const QUARANTINE_ID = '00000000-0000-4000-8000-000000000001';
const MARKER = `configuration-create-state.quarantine.${QUARANTINE_ID}.json`;
const ARCHIVE = `configuration-create-state.unreadable.${QUARANTINE_ID}.bin`;
const bytes = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
const text = (value) => Buffer.from(value).toString('utf8');
const tick = () => new Promise((resolve) => { setImmediate(resolve); });
// A promise the case settles by hand, to hold a lease open for as long as it needs.
function gate() {
  const handle = {};
  handle.promise = new Promise((resolve, reject) => { handle.open = resolve; handle.fail = reject; });
  return handle;
}

function registerRecordsConformance(label, makeFixture) {
  const run = (name, body, { when, misuse = 0 } = {}) => test(`${label}: records: ${name}`, async (t) => {
    const fixture = await makeFixture();
    const why = when ? when(fixture) : null;
    if (why) { t.skip(why); await fixture.finish({ misuse: 0 }); return; }
    await body(fixture);
    await fixture.finish({ misuse: typeof misuse === 'function' ? misuse(fixture) : misuse });
  });
  const written = (outcome, options) => { assert.deepEqual(checkRecordWrite(outcome, options), [], JSON.stringify(outcome)); return outcome; };
  const read = async (port, name) => { const value = await port.read(name); assert.deepEqual(checkRecordRead(value), []); return value; };
  const create = async (port, name, content) => written(port.writes === 'cas' ? await port.write(name, bytes(content), { ifVersion: null }) : await port.createExclusive(name, bytes(content)));
  async function replace(port, name, content, version) {
    if (port.writes === 'cas') return written(await port.write(name, bytes(content), { ifVersion: version }));
    const held = await port.withLease(name, { family: 'record' }, (lease) => port.replaceUnderLease(lease, name, bytes(content)));
    assert.equal(held.kind, 'held');
    return written(held.value);
  }
  async function remove(port, name, version) {
    if (port.writes === 'cas') return written(await port.remove(name, { ifVersion: version }), { removal: true });
    const held = await port.withLease(name, { family: 'record' }, (lease) => port.removeUnderLease(lease, name));
    assert.equal(held.kind, 'held');
    return written(held.value, { removal: true });
  }
  const needs = (key, why) => (f) => (f[key] ? null : why);
  const families = (port) => Object.keys(port.families);
  const has = (port, name) => Object.prototype.hasOwnProperty.call(port.families, name);
  const family = (name) => (f) => (has(f.port, name) ? null : `the port does not give the ${name} family`);
  // The name a lease of `fam` is taken on: the snapshot family is ONE lock for the workspace, taken on the snapshot record.
  const on = (fam, base) => (fam === 'snapshot' ? SNAPSHOT : base);

  run('the port has the contract\'s shape and declares what it gives', async ({ port }) => {
    assert.deepEqual(checkRecords(port), []);
    assert.equal(typeof port.persistent, 'boolean');
    assert.ok(families(port).length > 0);
  });

  run('an absent record reads null and probes absent; a created one reads back its bytes and version', async ({ port }) => {
    assert.equal(await read(port, 'fence/a'), null);
    assert.deepEqual(await port.probe('fence/a'), { present: false });
    const made = await create(port, 'fence/a', 'one');
    assert.equal(made.kind, 'done');
    const back = await read(port, 'fence/a');
    assert.deepEqual([text(back.bytes), back.version], ['one', made.version]);
    const probed = await port.probe('fence/a');
    assert.deepEqual(checkRecordProbe(probed), []);
    assert.deepEqual(probed, { present: true });
  });

  run('an exclusive create of a name that exists is conflict, and changes nothing', async ({ port }) => {
    const made = await create(port, 'fence/a', 'one');
    assert.deepEqual(await create(port, 'fence/a', 'two'), { kind: 'conflict' });
    const back = await read(port, 'fence/a');
    assert.deepEqual([text(back.bytes), back.version], ['one', made.version]);
  });

  run('an exclusive create of the snapshot record, or of a kind published under a minted name, is refused and makes nothing', async ({ port }) => {
    const marker = 'apply-snapshot.distrust.wrong.json';
    await assert.rejects(port.createExclusive(SNAPSHOT, bytes('{}')), TypeError, 'the snapshot record: its lease creates it');
    await assert.rejects(port.createExclusive(marker, bytes('{"id":"mismatch"}')), TypeError, 'a distrust marker: publish makes it');
    assert.equal(await read(port, SNAPSHOT), null);
    assert.equal(await read(port, marker), null);
  }, { when: (f) => (f.port.writes === 'cas' ? 'the port writes by compare-and-swap, not createExclusive' : null), misuse: 2 });

  run('a replace gives a new version; a removal is done without one, and the record is gone', async ({ port }) => {
    const made = await create(port, 'fence/a', 'one');
    const next = await replace(port, 'fence/a', 'two', made.version);
    assert.equal(next.kind, 'done');
    assert.notEqual(next.version, made.version);
    assert.equal(text((await read(port, 'fence/a')).bytes), 'two');
    assert.deepEqual(await remove(port, 'fence/a', next.version), { kind: 'done' });
    assert.equal(await read(port, 'fence/a'), null);
  });

  run('cas: a stale version is conflict for a write and a removal, and nothing changes', async ({ port }) => {
    const made = await create(port, 'fence/a', 'one');
    const next = await replace(port, 'fence/a', 'two', made.version);
    assert.deepEqual(await port.write('fence/a', bytes('three'), { ifVersion: made.version }), { kind: 'conflict' });
    assert.deepEqual(await port.remove('fence/a', { ifVersion: made.version }), { kind: 'conflict' });
    const back = await read(port, 'fence/a');
    assert.deepEqual([text(back.bytes), back.version], ['two', next.version]);
  }, { when: (f) => (f.port.writes === 'cas' ? null : 'the port advertises under-lease writes') });

  run('cas: a version never repeats, across a removal and a re-create', async ({ port }) => {
    const first = await create(port, 'fence/a', 'one');
    await remove(port, 'fence/a', first.version);
    const again = await create(port, 'fence/a', 'one');
    assert.notEqual(again.version, first.version);
    assert.deepEqual(await port.write('fence/a', bytes('x'), { ifVersion: first.version }), { kind: 'conflict' });
  }, { when: (f) => (f.port.writes === 'cas' ? null : 'the port advertises under-lease writes') });

  run('under-lease: a write under a lease that was released is refused', async ({ port }) => {
    await create(port, 'fence/a', 'one');
    const kept = {};
    await port.withLease('fence/a', { family: 'record' }, (lease) => { kept.lease = lease; });
    await assert.rejects(port.replaceUnderLease(kept.lease, 'fence/a', bytes('two')));
    assert.equal(text((await read(port, 'fence/a')).bytes), 'one');
  }, { when: (f) => (f.port.writes === 'under-lease' ? null : 'the port advertises cas writes'), misuse: 1 });

  run('the write outcomes are distinct: busy, unreadable and conflict change nothing', async ({ port, inject, writeInjections }) => {
    const made = await create(port, 'fence/a', 'one');
    for (const kind of writeInjections || ['busy', 'unreadable', 'conflict']) {
      inject('records.write', { kind });
      assert.equal((await replace(port, 'fence/a', kind, made.version)).kind, kind);
      const back = await read(port, 'fence/a');
      assert.deepEqual([text(back.bytes), back.version], ['one', made.version]);
    }
  }, { when: needs('inject', 'the host cannot inject a write outcome') });

  run('uncertain is answered as uncertain, and the host does not write again behind it', async ({ port, inject }) => {
    const made = await create(port, 'fence/a', 'one');
    inject('records.write', { kind: 'uncertain', committed: true });
    assert.deepEqual(await replace(port, 'fence/a', 'two', made.version), { kind: 'uncertain' });
    const after = await read(port, 'fence/a');
    assert.equal(text(after.bytes), 'two');
    assert.notEqual(after.version, made.version);
    inject('records.write', { kind: 'uncertain', committed: false });
    assert.deepEqual(await replace(port, 'fence/a', 'three', after.version), { kind: 'uncertain' });
    const still = await read(port, 'fence/a');
    assert.deepEqual([text(still.bytes), still.version], ['two', after.version], 'an uncommitted uncertain write changed the record');
  }, { when: needs('inject', 'the host cannot inject a write outcome') });

  // A lost acknowledgement on every write, not only a replace. Committed, the record is as the write made it, and the answer is
  // uncertain or a done that the read-back agrees with; not committed, the record is as it was, and the answer is uncertain or a
  // rejection — never a done for a change that did not happen.
  run('a lost acknowledgement on create, remove, publish and retire is uncertain or agrees with the record; one not committed changes nothing', async (f) => {
    const { port, inject } = f;
    const answered = async (call) => { try { return await call(); } catch { return { rejected: true }; } };
    const now = async (name) => { const got = await read(port, name); return got === null ? null : text(got.bytes); };
    const unwrap = (held) => (held.kind === 'held' ? held.value : held);
    let n = 0;
    const actions = [{
      label: 'create', removal: false, ready: async () => ({ name: `fence/c${n += 1}` }), before: null, after: 'made',
      act: ({ name }) => (port.writes === 'cas' ? port.write(name, bytes('made'), { ifVersion: null }) : port.createExclusive(name, bytes('made'))),
    }, {
      label: 'remove', removal: true, ready: async () => { const name = `fence/r${n += 1}`; return { name, made: await create(port, name, 'there') }; },
      before: 'there', after: null,
      act: ({ name, made }) => (port.writes === 'cas' ? port.remove(name, { ifVersion: made.version })
        : port.withLease(name, { family: 'record' }, (lease) => port.removeUnderLease(lease, name)).then(unwrap)),
    }];
    const body = (id) => JSON.stringify({ id, reason: 'changed under the run' });
    if (granted('distrust-marker', 'create')(f) === null) {
      actions.push({ label: 'publish', removal: false, ready: async () => minted(port), before: null, after: ({ id }) => body(id),
        act: ({ name, id }) => port.publish(name, marker(id), { action: 'create' }) });
      if (granted('distrust-marker', 'retire')(f) === null) {
        actions.push({ label: 'retire', removal: true, before: ({ id }) => body(id), after: null, act: ({ name }) => port.retire(name),
          ready: async () => { const m = minted(port); assert.equal((await port.publish(m.name, marker(m.id), { action: 'create' })).kind, 'done'); return m; } });
      }
    }
    const value = (side, at) => (typeof side === 'function' ? side(at) : side);
    for (const action of actions) {
      for (const committed of [true, false]) {
        const at = await action.ready();
        inject('records.write', { kind: 'uncertain', committed });
        const outcome = await answered(() => action.act(at));
        const expected = value(committed ? action.after : action.before, at);
        const where = `${action.label}, ${committed ? 'committed' : 'not committed'}: ${JSON.stringify(outcome)}`;
        assert.equal(await now(at.name), expected, `${where}: the record is not as the commit left it`);
        if (outcome.rejected) { assert.ok(!committed, `${where}: a committed write rejected`); continue; }
        assert.deepEqual(checkRecordWrite(outcome, { removal: action.removal }), [], where);
        assert.ok(outcome.kind === 'uncertain' || (committed && outcome.kind === 'done'), where);
        if (outcome.kind === 'done' && !action.removal) assert.equal((await read(port, at.name)).version, outcome.version, where);
      }
    }
  }, { when: needs('inject', 'the host cannot inject a write outcome') });

  run('a complete listing enumerates every name under the prefix, with its version', async ({ port }) => {
    const a1 = await create(port, 'receipt/a/1', 'x');
    const a2 = await create(port, 'receipt/a/2', 'y');
    await create(port, 'receipt/b/1', 'z');
    const listed = await port.list('receipt/a/');
    assert.deepEqual(checkRecordList(listed), []);
    assert.equal(listed.complete, true);
    const byName = Object.fromEntries(listed.entries.map((e) => [e.name, e.version]));
    assert.deepEqual(byName, { 'receipt/a/1': a1.version, 'receipt/a/2': a2.version });
    assert.deepEqual(await port.list('receipt/none/'), { entries: [], complete: true });
  });

  run('a record that cannot be read is reported, never hidden: read, probe and list say so', async ({ port, damage, damageKind = 'damaged' }) => {
    await create(port, 'receipt/a/1', 'x');
    damage('receipt/a/2', damageKind);
    assert.deepEqual(await read(port, 'receipt/a/2'), { unreadable: damageKind });
    assert.deepEqual(await port.probe('receipt/a/2'), { unreadable: damageKind });
    const listed = await port.list('receipt/a/');
    assert.deepEqual(checkRecordList(listed), []);
    assert.deepEqual(listed.entries.find((e) => e.name === 'receipt/a/2'), { name: 'receipt/a/2', problem: damageKind });
  }, { when: needs('damage', 'the host cannot damage a record in place') });

  run('a lease is released only after its callback settles', async ({ port }) => {
    const fam = has(port, 'app') ? 'app' : families(port)[0];
    const hold = gate();
    const outer = port.withLease('app/1', { family: fam }, () => hold.promise);
    await tick();
    if (fam !== 'record') assert.deepEqual(await port.withLease('app/1', { family: fam }, () => 'second'), { kind: 'busy' });
    hold.open('first');
    const done = await outer;
    assert.deepEqual(checkLeaseOutcome(done), []);
    assert.deepEqual(done, { kind: 'held', value: 'first' });
    assert.deepEqual(await port.withLease('app/1', { family: fam }, () => 'third'), { kind: 'held', value: 'third' });
  });

  run('a callback that rejects rejects withLease, after the lease is released', async ({ port }) => {
    const fam = families(port)[0];
    await assert.rejects(port.withLease('app/1', { family: fam }, async () => { throw new Error('the callback failed'); }), /the callback failed/);
    assert.deepEqual(await port.withLease('app/1', { family: fam }, () => 'next'), { kind: 'held', value: 'next' });
  });

  run('only an active handle on the same resource may borrow; the holder alone releases, after its callback', async ({ port }) => {
    const fam = has(port, 'app') ? 'app' : families(port)[0];
    const kept = {};
    const outcome = await port.withLease('app/1', { family: fam }, async (lease) => {
      kept.lease = lease;
      const nested = await port.withLease('app/1', { family: fam, borrow: lease }, () => 'nested');
      assert.deepEqual(nested, { kind: 'held', value: 'nested' });
      if (fam !== 'record') assert.deepEqual(await port.withLease('app/1', { family: fam }, () => 'other'), { kind: 'busy' }, 'the borrow released the lease');
      await assert.rejects(port.withLease('app/2', { family: fam, borrow: lease }, () => 'elsewhere'));
      return 'outer';
    });
    assert.deepEqual(outcome, { kind: 'held', value: 'outer' });
    await assert.rejects(port.withLease('app/1', { family: fam, borrow: kept.lease }, () => 'late'));
    assert.deepEqual(await port.withLease('app/1', { family: fam }, () => 'free'), { kind: 'held', value: 'free' });
  }, { misuse: 2 });

  // A borrow is of the very locks its holder took — the whole ordered lock vector, in this store, of this family, through the
  // active handle — never of a lease that merely shares a first lock. A pages lease on 'App' holds 'pages-App.lock'; 'APP' names
  // 'pages-APP.lock', which is the same file only on a volume that folds case.
  run('a borrow is of the whole lock vector its holder took: pages on App is not lent for APP unless the volume takes both for one file', async ({ port, foldsCase }) => {
    const outcome = await port.withLease('App', { family: 'pages' }, async (lease) => {
      assert.deepEqual(await port.withLease('App', { family: 'pages', borrow: lease }, () => 'same'), { kind: 'held', value: 'same' });
      if (foldsCase) assert.deepEqual(await port.withLease('APP', { family: 'pages', borrow: lease }, () => 'folded'), { kind: 'held', value: 'folded' });
      else await assert.rejects(port.withLease('APP', { family: 'pages', borrow: lease }, () => 'another file'), undefined, 'the legacy lock of APP was never taken');
      if (has(port, 'app')) await assert.rejects(port.withLease('App', { family: 'app', borrow: lease }, () => 'another family'));
      return 'outer';
    });
    assert.deepEqual(outcome, { kind: 'held', value: 'outer' });
  }, {
    when: (f) => (f.foldsCase === undefined ? 'the fixture did not measure its volume\'s case rule' : family('pages')(f)),
    misuse: (f) => (f.foldsCase ? 0 : 1) + (has(f.port, 'app') ? 1 : 0),
  });

  run('the app and pages families are busy at once while held', async ({ port }) => {
    for (const fam of ['app', 'pages'].filter((f) => has(port, f))) {
      const hold = gate();
      const outer = port.withLease('app/1', { family: fam }, () => hold.promise);
      await tick();
      assert.deepEqual(await port.withLease('app/1', { family: fam }, () => 'second'), { kind: 'busy' });
      hold.open('first');
      assert.equal((await outer).kind, 'held');
    }
  }, { when: (f) => (has(f.port, 'app') || has(f.port, 'pages') ? null : 'the port gives neither the app nor the pages family') });

  run('the record family waits, boundedly: a holder that releases in time hands over, one that does not is busy', async ({ port, elapse, recordWaitMs }) => {
    const hold = gate();
    const outer = port.withLease('fence/a', { family: 'record' }, () => hold.promise);
    await tick();
    const waiting = port.withLease('fence/a', { family: 'record' }, () => 'waited');
    await elapse(Math.floor(recordWaitMs / 2));
    hold.open('first');
    assert.deepEqual(await outer, { kind: 'held', value: 'first' });
    assert.deepEqual(await waiting, { kind: 'held', value: 'waited' });

    const stuck = gate();
    const holder = port.withLease('fence/a', { family: 'record' }, () => stuck.promise);
    await tick();
    const late = port.withLease('fence/a', { family: 'record' }, () => 'never');
    await elapse(recordWaitMs + 50);
    assert.deepEqual(await late, { kind: 'busy' });
    stuck.open('held');
    assert.equal((await holder).kind, 'held');
  }, { when: (f) => (!has(f.port, 'record') ? 'the port does not give the record family' : f.recordWaitMs === undefined ? 'the host states no bound for the record family' : null) });

  // Take a lease on a name another holder has: a family that does not wait answers at once, the 'record' family after its bound.
  async function contended(f, name, fam, expected, why) {
    const pending = f.port.withLease(name, { family: fam }, () => 'taken');
    if (LEASE_TABLE[fam].wait === 'bounded') await f.elapse(f.recordWaitMs + 50);
    assert.deepEqual(await pending, expected, `${fam} ${name}: ${why}`);
  }
  // The families a case about planted holders can judge: the 'record' family's answers come after its wait, so only a host that
  // states that bound can have them checked.
  const judged = (f) => families(f.port).filter((fam) => LEASE_TABLE[fam].wait !== 'bounded' || f.recordWaitMs !== undefined);

  run('a holder proven dead is reclaimed in every family, as the disk protocol reclaims it', async ({ port, plantLease }) => {
    for (const fam of families(port)) {
      plantLease(on(fam, `dead/${fam}`), fam, 'dead');
      assert.deepEqual(await port.withLease(on(fam, `dead/${fam}`), { family: fam }, () => fam), { kind: 'held', value: fam }, fam);
    }
  }, { when: needs('plantLease', 'the host cannot plant a lease') });

  // A complete stamp of this machine whose process is running: the one live holder a host can plant. It is not a claim that
  // every live holder is held — a family's rule for a holder it cannot judge is the case below.
  run('a lock whose complete local token names a running process is not reclaimed, in any family', async (f) => {
    for (const fam of judged(f)) {
      f.plantLease(on(fam, `live/${fam}`), fam, 'live');
      await contended(f, on(fam, `live/${fam}`), fam, { kind: 'busy' }, 'a live holder was reclaimed');
    }
  }, { when: needs('plantLease', 'the host cannot plant a lease') });

  // A holder whose fate cannot be proven (another machine's token, its pid running nowhere here): held by the record, app and
  // pages families; the snapshot family judges it by its pid here, as today's rule does, and so reclaims it. A LOCAL lease is
  // advisory, for cooperating writers on one machine — no family here is a lock across machines.
  run('a holder of a fate that cannot be proven: the record, app and pages families hold it; the snapshot family judges its pid here, as the disk protocol does', async (f) => {
    for (const fam of judged(f)) {
      f.plantLease(on(fam, `unknown/${fam}`), fam, 'unknown');
      const expected = LEASE_TABLE[fam].holders.unknown === 'busy' ? { kind: 'busy' } : { kind: 'held', value: 'taken' };
      await contended(f, on(fam, `unknown/${fam}`), fam, expected, 'the holder rule of a token whose fate cannot be proven');
    }
  }, { when: needs('plantLease', 'the host cannot plant a lease') });

  // Today's snapshot lock judges its holder by the token's numeric time and then whether ITS pid is a live process — a token
  // with a time and no pid is no live process, so it is reclaimed at once, fresh or not. Every other family judges an owner
  // stamp, and a stamp that names no process proves nothing: busy.
  run('a readable token with a time and no process: the snapshot family reclaims it at once, as the disk protocol does; every other family holds it', async (f) => {
    for (const fam of judged(f)) {
      f.plantLease(on(fam, `no-pid/${fam}`), fam, 'no-pid');
      await contended(f, on(fam, `no-pid/${fam}`), fam, fam === 'snapshot' ? { kind: 'held', value: 'taken' } : { kind: 'busy' }, 'the holder rule of a token with no process');
    }
  }, { when: needs('plantLease', 'the host cannot plant a lease') });

  run('a lock token that cannot be read: the snapshot family holds a fresh one and reclaims it once aged; no other family ever does', async (f) => {
    const { agedAfterMs } = LEASE_TABLE.snapshot.unreadable;
    const fams = judged(f);
    for (const fam of fams) f.plantLease(on(fam, `token/${fam}`), fam, 'unreadable');
    // A fresh unreadable snapshot token is a holder caught between creating its lock and writing its token: held, not abandoned.
    if (fams.includes('snapshot')) await contended(f, SNAPSHOT, 'snapshot', { kind: 'busy' }, 'a fresh unreadable token was reclaimed');
    await f.elapse(agedAfterMs + 1);
    for (const fam of fams) {
      if (fam === 'snapshot') assert.deepEqual(await f.port.withLease(SNAPSHOT, { family: 'snapshot' }, () => 'aged'), { kind: 'held', value: 'aged' });
      else await contended(f, `token/${fam}`, fam, { kind: 'unreadable' }, 'a token that proves nothing was reclaimed, however old');
    }
  }, { when: needs('plantLease', 'the host cannot plant a lease') });

  run('each family\'s lock domain: an app is named in any case, a record exactly', async ({ port }) => {
    const hold = gate();
    const outer = port.withLease('Contoso', { family: 'app' }, () => hold.promise);
    await tick();
    assert.deepEqual(await port.withLease('CONTOSO', { family: 'app' }, () => 'second'), { kind: 'busy' }, 'one app, spelled in another case');
    if (has(port, 'record')) assert.deepEqual(await port.withLease('CONTOSO', { family: 'record' }, () => 'record'), { kind: 'held', value: 'record' }, 'the record family is a domain of its own');
    hold.open('first');
    assert.equal((await outer).kind, 'held');
  }, { when: family('app') });

  run('the pages family takes two locks in order — the app\'s pages in any case, then the legacy lock as an old writer spells it, on the volume\'s own case rule', async ({ port, plantLease, releasePlanted, foldsCase }) => {
    const hold = gate();
    const outer = port.withLease('Contoso App', { family: 'pages' }, () => hold.promise);
    await tick();
    assert.deepEqual(await port.withLease('CONTOSO APP', { family: 'pages' }, () => 'second'), { kind: 'busy' }, 'the first lock names the app in any case');
    hold.open('first');
    assert.equal((await outer).kind, 'held');
    // An old writer's lock: the legacy name keeps the case and spells every character outside [A-Za-z0-9_-] as '_'.
    plantLease('Contoso!App', 'pages', 'live', 'legacy');
    assert.deepEqual(await port.withLease('Contoso_App', { family: 'pages' }, () => 'never'), { kind: 'busy' }, 'the legacy lock was not taken into account');
    // Whether 'pages-contoso_app.lock' is the old writer's 'pages-Contoso_App.lock' is the volume's answer, not the strings':
    // one file where the volume folds case (NTFS by default), two where it does not.
    assert.deepEqual(await port.withLease('contoso_app', { family: 'pages' }, () => 'other'), foldsCase ? { kind: 'busy' } : { kind: 'held', value: 'other' },
      `the legacy lock on a volume that ${foldsCase ? 'folds' : 'keeps'} case`);
    releasePlanted('Contoso!App', 'pages', 'legacy');
    // Each refused take gave its first lock back, in reverse: with the old writer gone the app's pages are free.
    assert.deepEqual(await port.withLease('Contoso_App', { family: 'pages' }, () => 'free'), { kind: 'held', value: 'free' }, 'a refused take left its first lock behind');
  }, { when: (f) => (!f.plantLease || !f.releasePlanted ? 'the host cannot plant and release a lease' : f.foldsCase === undefined ? 'the fixture did not measure its volume\'s case rule' : family('pages')(f)) });

  run('the record family tries a lock create that fails for a moment again, within its bound; a family that does not wait answers busy and leaves no lock', async ({ port, inject, elapse, recordWaitMs }) => {
    inject('records.lock', { kind: 'transient' });
    const pending = port.withLease('fence/a', { family: 'record' }, () => 'retried');
    await elapse(Math.floor(recordWaitMs / 2));
    assert.deepEqual(await pending, { kind: 'held', value: 'retried' }, 'a transient create error ended the wait');
    // The pages family answers at once. (The app family waits a bounded while for the workspace lease first, as a build's start does,
    // so a create that fails for a moment there is waited out, not answered.)
    if (has(port, 'pages')) {
      inject('records.lock', { kind: 'transient' });
      assert.deepEqual(await port.withLease('Contoso', { family: 'pages' }, () => 'never'), { kind: 'busy' });
      assert.deepEqual(await port.withLease('Contoso', { family: 'pages' }, () => 'next'), { kind: 'held', value: 'next' }, 'the failed create left a lock behind');
    }
  }, { when: (f) => (!f.inject ? 'the host cannot inject a lock create failure' : f.recordWaitMs === undefined ? 'the host states no bound for the record family' : family('record')(f)) });

  run('the snapshot family is ONE lock for the workspace, taken on the snapshot record: a second snapshot lease is busy, one on any other name refused', async ({ port }) => {
    const hold = gate();
    const outer = port.withLease(SNAPSHOT, { family: 'snapshot' }, () => hold.promise);
    await tick();
    assert.deepEqual(await port.withLease(SNAPSHOT, { family: 'snapshot' }, () => 'second'), { kind: 'busy' });
    await assert.rejects(port.withLease('other', { family: 'snapshot' }, () => 'elsewhere'), 'a second snapshot lock, under another name');
    hold.open('first');
    assert.equal((await outer).kind, 'held');
  }, { when: family('snapshot'), misuse: 1 });

  run('a lease is taken only where the namespace puts it: no record lease on the snapshot record, none of its own on a record another record\'s lease covers', async ({ port }) => {
    await assert.rejects(port.withLease(SNAPSHOT, { family: 'record' }, () => null), 'the snapshot record is the snapshot family\'s');
    await assert.rejects(port.withLease(MARKER, { family: 'record' }, () => null), 'a quarantine marker is covered by the state record\'s lease');
    await assert.rejects(port.withLease(ARCHIVE, { family: 'record' }, () => null), 'a quarantine archive is covered by the state record\'s lease');
  }, { when: family('record'), misuse: 3 });

  run('under-lease: a write is authorized by the lease\'s family, its name and its handle — never by the name alone', async ({ port }) => {
    await create(port, 'fence/a', 'one');
    const appHold = gate();
    // An app lease spelled as the record is, held at the same time as the record's own lease: it covers no record.
    const app = port.withLease('fence/a', { family: 'app' }, async (lease) => {
      await appHold.promise;
      await assert.rejects(port.replaceUnderLease(lease, 'fence/a', bytes('by the app lease')));
      await assert.rejects(port.removeUnderLease(lease, 'fence/a'));
      return 'app';
    });
    const held = await port.withLease('fence/a', { family: 'record' }, async (lease) => {
      await assert.rejects(port.replaceUnderLease(lease, 'fence/b', bytes('elsewhere')));
      appHold.open();
      assert.equal((await app).kind, 'held');
      return written(await port.replaceUnderLease(lease, 'fence/a', bytes('two')));
    });
    assert.equal(held.value.kind, 'done');
    await assert.rejects(port.replaceUnderLease(Object.freeze({}), 'fence/a', bytes('forged')));
    assert.equal(text((await read(port, 'fence/a')).bytes), 'two');
  }, { when: (f) => (f.port.writes !== 'under-lease' ? 'the port advertises cas writes' : !has(f.port, 'app') || f.port.families.app !== 'none' ? 'the port gives no app family that covers no record' : family('record')(f)), misuse: 4 });

  run('under-lease: a replace creates an absent record only where the family gives upsert AND its writer creates that record; never elsewhere', async ({ port }) => {
    // The configuration state's writer creates it when it is absent, and a teardown writes the first snapshot tombstone on an
    // empty workspace; a record of no known kind is only ever replaced.
    const cases = [['record', STATE, true], ['record', 'absent/record', false], ['snapshot', SNAPSHOT, true]];
    for (const [fam, name, creates] of cases.filter(([fam]) => ['replace', 'upsert'].includes(port.families[fam]))) {
      const held = await port.withLease(name, { family: fam }, (lease) => port.replaceUnderLease(lease, name, bytes('new')));
      assert.equal(held.kind, 'held');
      if (port.families[fam] === 'upsert' && creates) {
        assert.equal(written(held.value).kind, 'done', `${fam} ${name}`);
        assert.equal(text((await read(port, name)).bytes), 'new');
      } else {
        assert.deepEqual(held.value, { kind: 'conflict' }, `${fam} created the absent record ${name}`);
        assert.equal(await read(port, name), null);
      }
    }
  }, { when: (f) => (f.port.writes === 'under-lease' ? null : 'the port advertises cas writes') });

  // The quarantine is the caller's protocol under the state lease, and this transcript is that protocol: the archive is read back
  // and compared with the state it archives BEFORE the original is removed. The store cannot judge the equality; the caller does.
  run('under-lease: the configuration quarantine, under the state record\'s one lease — an exclusive marker and archive, read back equal, the original removed, the SAME marker replaced, and nothing else', async ({ port }) => {
    await create(port, STATE, 'state that cannot be read');
    const held = await port.withLease(STATE, { family: 'record' }, async (lease) => {
      const original = await read(port, STATE);
      assert.equal(written(await port.createExclusive(MARKER, bytes('archiving'))).kind, 'done');
      assert.equal(written(await port.createExclusive(ARCHIVE, original.bytes)).kind, 'done');
      assert.deepEqual(await port.createExclusive(ARCHIVE, bytes('again')), { kind: 'conflict' }, 'the archive is created once');
      const archived = await read(port, ARCHIVE);
      assert.deepEqual(Buffer.from(archived.bytes), Buffer.from(original.bytes), 'the archive reads back equal to the state it archives');
      assert.deepEqual(written(await port.removeUnderLease(lease, STATE), { removal: true }), { kind: 'done' });
      assert.equal(written(await port.replaceUnderLease(lease, MARKER, bytes('deferred'))).kind, 'done', 'the marker is replaced under the state lease');
      const missing = 'configuration-create-state.quarantine.00000000-0000-4000-8000-000000000002.json';
      assert.deepEqual(await port.replaceUnderLease(lease, missing, bytes('deferred')), { kind: 'conflict' }, 'a replace never creates a marker: a continuation creates a missing one exclusively');
      await assert.rejects(port.replaceUnderLease(lease, ARCHIVE, bytes('changed')), undefined, 'an archive is never replaced');
      await assert.rejects(port.removeUnderLease(lease, MARKER), undefined, 'removing a marker is no quarantine right');
      await assert.rejects(port.replaceUnderLease(lease, 'fence/a', bytes('elsewhere')), undefined, 'the state lease grants no record outside its quarantine');
      return 'quarantined';
    });
    assert.deepEqual(held, { kind: 'held', value: 'quarantined' });
    assert.equal(text((await read(port, MARKER)).bytes), 'deferred');
    assert.equal(text((await read(port, ARCHIVE)).bytes), 'state that cannot be read');
    assert.equal(await read(port, STATE), null);
    // Another record's lease has no right to the marker.
    await create(port, 'fence/a', 'x');
    const elsewhere = await port.withLease('fence/a', { family: 'record' }, (lease) => assert.rejects(port.replaceUnderLease(lease, MARKER, bytes('x'))));
    assert.equal(elsewhere.kind, 'held');
  }, { when: (f) => (f.port.writes !== 'under-lease' ? 'the port advertises cas writes' : f.port.families.record !== 'upsert' ? 'the record family does not upsert' : null), misuse: 4 });

  // An archive that does not read back equal (a torn or stale write, or another quarantine's archive) proves nothing was kept: the
  // original stays, and so does the marker, for a continuation to finish.
  run('under-lease: an archive that does not read back equal keeps the original — the quarantine stops before removing it', async ({ port }) => {
    await create(port, STATE, 'state that cannot be read');
    const held = await port.withLease(STATE, { family: 'record' }, async (lease) => {
      const original = await read(port, STATE);
      assert.equal(written(await port.createExclusive(MARKER, bytes('archiving'))).kind, 'done');
      assert.equal(written(await port.createExclusive(ARCHIVE, bytes('state that cannot be r'))).kind, 'done');
      const archived = await read(port, ARCHIVE);
      if (Buffer.from(archived.bytes).equals(Buffer.from(original.bytes))) return 'removed';
      return 'kept';
    });
    assert.deepEqual(held, { kind: 'held', value: 'kept' });
    assert.equal(text((await read(port, STATE)).bytes), 'state that cannot be read', 'the original is still there');
    assert.equal(text((await read(port, MARKER)).bytes), 'archiving');
  }, { when: (f) => (f.port.writes !== 'under-lease' ? 'the port advertises cas writes' : f.port.families.record !== 'upsert' ? 'the record family does not upsert' : null) });

  run('a borrower still running when the holder\'s callback settles is joined before the release; no borrow starts after it', async ({ port }) => {
    const fam = has(port, 'app') ? 'app' : families(port)[0];
    const late = gate();
    const seen = {};
    const outer = port.withLease('app/1', { family: fam }, async (lease) => {
      seen.lease = lease;
      // Detached: the holder does not await its borrower.
      seen.borrowed = port.withLease('app/1', { family: fam, borrow: lease }, () => late.promise);
      return 'outer';
    });
    const state = { settled: false };
    outer.then(() => { state.settled = true; });
    await tick();
    await tick();
    assert.equal(state.settled, false, 'the holder released while its borrower was still running');
    if (fam !== 'record') assert.deepEqual(await port.withLease('app/1', { family: fam }, () => 'other'), { kind: 'busy' }, 'the lease was released under a running borrower');
    await assert.rejects(port.withLease('app/1', { family: fam, borrow: seen.lease }, () => 'too late'));
    late.open('inner');
    assert.deepEqual(await seen.borrowed, { kind: 'held', value: 'inner' });
    assert.deepEqual(await outer, { kind: 'held', value: 'outer' });
    assert.deepEqual(await port.withLease('app/1', { family: fam }, () => 'free'), { kind: 'held', value: 'free' });
  }, { misuse: 1 });

  run('held carries the callback\'s value as its own property, undefined included', async ({ port }) => {
    const outcome = await port.withLease('app/1', { family: families(port)[0] }, () => undefined);
    assert.deepEqual(checkLeaseOutcome(outcome), []);
    assert.ok(Object.prototype.hasOwnProperty.call(outcome, 'value'));
  });

  run('overlapping exclusive creates of one name: exactly one is done, every other one conflict', async ({ port }) => {
    const outcomes = await Promise.all(['w1', 'w2', 'w3', 'w4'].map((content) => create(port, 'fence/race', content)));
    const done = outcomes.filter((o) => o.kind === 'done');
    assert.equal(done.length, 1, JSON.stringify(outcomes));
    assert.ok(outcomes.every((o) => o.kind === 'done' || o.kind === 'conflict'));
    assert.equal((await read(port, 'fence/race')).version, done[0].version);
  });

  run('cas: overlapping writes from one version: exactly one is done, and the record is its write', async ({ port }) => {
    const made = await create(port, 'fence/a', 'one');
    const outcomes = await Promise.all(['a', 'b', 'c'].map((content) => port.write('fence/a', bytes(content), { ifVersion: made.version })));
    outcomes.forEach((o) => written(o));
    const winners = outcomes.map((o, i) => [o, ['a', 'b', 'c'][i]]).filter(([o]) => o.kind === 'done');
    assert.equal(winners.length, 1, JSON.stringify(outcomes));
    const back = await read(port, 'fence/a');
    assert.deepEqual([text(back.bytes), back.version], [winners[0][1], winners[0][0].version]);
  }, { when: (f) => (f.port.writes === 'cas' ? null : 'the port advertises under-lease writes') });

  run('under-lease: overlapping replaces under the record lease are serialized: each is done, and the record is the last of them', async ({ port }) => {
    await create(port, 'fence/a', 'one');
    const outcomes = await Promise.all(['a', 'b', 'c'].map((content) => replace(port, 'fence/a', content)));
    assert.ok(outcomes.every((o) => o.kind === 'done'), JSON.stringify(outcomes));
    assert.equal(new Set(outcomes.map((o) => o.version)).size, 3, 'a version repeated');
    const back = await read(port, 'fence/a');
    const at = outcomes.findIndex((o) => o.version === back.version);
    assert.ok(at >= 0, 'the record is no write that was done');
    assert.equal(text(back.bytes), ['a', 'b', 'c'][at]);
  }, { when: (f) => (f.port.writes !== 'under-lease' ? 'the port advertises cas writes' : family('record')(f)) });

  run('listings beside changes: one overlapping a change lists each record before it or after it, one begun after a change answered sees it', async ({ port }) => {
    const a = await create(port, 'receipt/a', 'x');
    const b = await create(port, 'receipt/b', 'y');
    const view = (listed) => { assert.deepEqual(checkRecordList(listed), []); return JSON.stringify(listed.entries.map((e) => [e.name, e.version]).sort()); };
    const state = (...pairs) => JSON.stringify(pairs.sort());
    // Overlapping one replace by the same caller: exactly the state before it or after it, with that state's versions (no
    // snapshot is claimed against another process; this is one caller's own changes).
    const overlapping = port.list('receipt/');
    const replaced = await replace(port, 'receipt/a', 'x2', a.version);
    const first = view(await overlapping);
    assert.ok([state(['receipt/a', a.version], ['receipt/b', b.version]), state(['receipt/a', replaced.version], ['receipt/b', b.version])].includes(first), first);
    // Begun after the replace answered: it is in every state from here on. Overlapping a removal and a create: one of the four.
    const second = port.list('receipt/');
    const removed = remove(port, 'receipt/b', b.version);
    const made = create(port, 'receipt/c', 'z');
    const seen = view(await second);
    const [, c] = await Promise.all([removed, made]);
    const ra = ['receipt/a', replaced.version];
    const states = [state(ra, ['receipt/b', b.version]), state(ra), state(ra, ['receipt/b', b.version], ['receipt/c', c.version]), state(ra, ['receipt/c', c.version])];
    assert.ok(states.includes(seen), `an enumeration that listed a record neither as it was before its change nor as it was after: ${seen}`);
    // Begun after every change answered: exactly the end state.
    assert.equal(view(await port.list('receipt/')), state(ra, ['receipt/c', c.version]));
  }, { when: (f) => (f.port.writes === 'cas' || has(f.port, 'record') ? null : 'the port has no record family to remove under') });

  run('a listing past the host\'s bound is overflow, never a part of the names', async ({ port, listMax }) => {
    for (let i = 0; i < listMax; i += 1) await create(port, `many/${i}`, 'x');
    const full = await port.list('many/');
    assert.deepEqual(checkRecordList(full), []);
    assert.equal(full.entries.length, listMax);
    await create(port, `many/${listMax}`, 'x');
    assert.deepEqual(await port.list('many/'), { overflow: true });
    assert.equal((await port.list('many/0')).entries.length, 1, 'a narrower prefix within the bound lists');
  }, { when: (f) => (f.listMax === undefined ? 'the host states no listing bound' : f.listMax > 9 ? 'the case names at most ten records' : null) });

  run('bytes of another realm are bytes: written, and read back', async ({ port }) => {
    const foreign = vm.runInNewContext('new Uint8Array([104, 105])');
    const made = written(port.writes === 'cas' ? await port.write('fence/f', foreign, { ifVersion: null }) : await port.createExclusive('fence/f', foreign));
    assert.equal(made.kind, 'done');
    assert.equal(text((await read(port, 'fence/f')).bytes), 'hi');
  });

  run('an injected uncertain write waits for a write that could commit: a conflict before it does not use it', async ({ port, inject }) => {
    const made = await create(port, 'fence/a', 'one');
    inject('records.write', { kind: 'uncertain', committed: false });
    assert.deepEqual(await create(port, 'fence/a', 'again'), { kind: 'conflict' });
    assert.deepEqual(await replace(port, 'fence/a', 'two', made.version), { kind: 'uncertain' }, 'the fault was used by a write that could not commit');
  }, { when: needs('inject', 'the host cannot inject a write outcome') });

  run('the record family reclaims a lease from a holder proven dead, and waits out a live one', async ({ port, plantLease, elapse, recordWaitMs }) => {
    plantLease('fence/dead', 'record', 'dead');
    assert.deepEqual(await port.withLease('fence/dead', { family: 'record' }, () => 'reclaimed'), { kind: 'held', value: 'reclaimed' });
    if (recordWaitMs === undefined) return;
    plantLease('fence/live', 'record', 'live');
    const waiting = port.withLease('fence/live', { family: 'record' }, () => 'never');
    await elapse(recordWaitMs + 50);
    assert.deepEqual(await waiting, { kind: 'busy' }, 'a live holder was reclaimed');
  }, { when: (f) => (!f.plantLease ? 'the host cannot plant a lease' : family('record')(f)) });

  // ---- unguarded writes and the owner service --------------------------------------------------------------------------
  const granted = (kind, action) => (f) => {
    const grant = f.port.unguarded;
    return grant && Object.prototype.hasOwnProperty.call(grant, kind) && grant[kind].includes(action) ? null : `the port grants no unguarded ${action} on ${kind}`;
  };
  const both = (...conditions) => (f) => conditions.map((when) => when(f)).find((why) => why) || null;
  const minted = (port) => {
    const taken = takeOwnerName(port.owner.uniqueName('distrust-marker'), 'distrust-marker');
    assert.deepEqual(taken.problems, []);
    return taken.value;
  };
  const marker = (id, reason = 'changed under the run') => bytes(JSON.stringify({ id, reason }));
  const publishedAs = (outcome, retire = false) => { assert.deepEqual(takeRecordPublish(outcome, { retire }).problems, [], JSON.stringify(outcome)); return outcome; };

  run('unguarded create: a minted name is created once; the same bytes again are done (a lost reply), other bytes conflict', async ({ port }) => {
    const { name, id } = minted(port);
    assert.notEqual(minted(port).name, name, 'a second mint gave the same name');
    const first = publishedAs(await port.publish(name, marker(id), { action: 'create' }));
    assert.equal(first.kind, 'done');
    const back = await read(port, name);
    assert.deepEqual(JSON.parse(text(back.bytes)), { id, reason: 'changed under the run' });
    assert.equal(back.version, first.version);
    assert.deepEqual(publishedAs(await port.publish(name, marker(id), { action: 'create' })), first, 'the same publication again');
    assert.deepEqual(publishedAs(await port.publish(name, marker(id, 'another'), { action: 'create' })), { kind: 'conflict' });
    const listed = await port.list('apply-snapshot.distrust.');
    assert.deepEqual(checkRecordList(listed), []);
    assert.deepEqual(listed.entries, [{ name, version: first.version }]);
  }, { when: granted('distrust-marker', 'create') });

  run('unguarded: a body that is not its name\'s, a kind not granted and a lease on an unguarded kind are refused as misuse', async ({ port }) => {
    const { name, id } = minted(port);
    await assert.rejects(port.publish(name, marker(`${id}x`), { action: 'create' }), TypeError, 'a body naming another id');
    await assert.rejects(port.publish(name, bytes('not json'), { action: 'create' }), TypeError, 'a body that is no JSON object');
    await assert.rejects(port.publish(STATE, bytes('{}'), { action: 'create' }), TypeError, 'a kind written under its lease');
    await assert.rejects(port.publish(name, marker(id), { action: 'replace' }), TypeError, 'an action not granted');
    await assert.rejects(port.withLease(name, { family: 'record' }, () => null), TypeError, 'a lease on a kind written without one');
    assert.throws(() => port.owner.uniqueName('snapshot'), TypeError, 'a name minted for a kind not granted create');
    assert.equal(await read(port, name), null);
  }, { when: granted('distrust-marker', 'create'), misuse: 6 });

  run('unguarded writes are never busy: an injected busy is left for the next write under a lease', async ({ port, inject }) => {
    const made = await create(port, 'fence/a', 'one');
    const { name, id } = minted(port);
    inject('records.write', { kind: 'busy' });
    assert.equal(publishedAs(await port.publish(name, marker(id), { action: 'create' })).kind, 'done', 'a publication answered busy');
    if (port.retire) assert.deepEqual(publishedAs(await port.retire(name), true), { kind: 'done' }, 'a retirement answered busy');
    assert.equal((await replace(port, 'fence/a', 'two', made.version)).kind, 'busy', 'the busy was used by an unguarded write');
  }, { when: both(granted('distrust-marker', 'create'), (f) => (!f.inject ? 'the host cannot inject a write outcome'
    : !(f.writeInjections || ['busy']).includes('busy') ? 'the host cannot inject a busy write' : null)) });

  run('unguarded create: the same publication retried is done while a lost acknowledgement waits for a write that commits', async ({ port, inject }) => {
    const made = await create(port, 'fence/a', 'one');
    const { name, id } = minted(port);
    const first = publishedAs(await port.publish(name, marker(id), { action: 'create' }));
    inject('records.write', { kind: 'uncertain', committed: false });
    assert.deepEqual(publishedAs(await port.publish(name, marker(id), { action: 'create' })), first, 'the retry was not reconciled');
    assert.deepEqual(await replace(port, 'fence/a', 'two', made.version), { kind: 'uncertain' }, 'the retry used the lost acknowledgement');
  }, { when: both(granted('distrust-marker', 'create'), needs('inject', 'the host cannot inject a write outcome')) });

  run('unguarded retire: the record is gone, and retiring it again (or one never there) is done', async ({ port }) => {
    const { name, id } = minted(port);
    assert.equal(publishedAs(await port.publish(name, marker(id), { action: 'create' })).kind, 'done');
    assert.deepEqual(publishedAs(await port.retire(name), true), { kind: 'done' });
    assert.equal(await read(port, name), null);
    assert.deepEqual(publishedAs(await port.retire(name), true), { kind: 'done' });
    await assert.rejects(port.retire('fence/a'), TypeError, 'a record not granted retire');
  }, { when: both(granted('distrust-marker', 'create'), granted('distrust-marker', 'retire')), misuse: 1 });

  run('unguarded writes take no lease: a marker is published and retired while another holder has the snapshot lease', async ({ port }) => {
    const hold = gate();
    const holder = port.withLease(SNAPSHOT, { family: 'snapshot' }, () => hold.promise);
    await tick();
    const { name, id } = minted(port);
    assert.equal(publishedAs(await port.publish(name, marker(id), { action: 'create' })).kind, 'done');
    assert.deepEqual(publishedAs(await port.retire(name), true), { kind: 'done' });
    hold.open('held');
    assert.equal((await holder).kind, 'held');
  }, { when: both(granted('distrust-marker', 'create'), granted('distrust-marker', 'retire'), family('snapshot')) });

  run('owner: its own stamp is alive, one of an ended incarnation dead, one it cannot judge unknown — never dead', async ({ port, deadStamp, foreignStamp }) => {
    const own = takeOwnerStamp(port.owner.stamp());
    assert.deepEqual(own.problems, []);
    const verdict = (stamp) => { const taken = takeOwnerVerdict(port.owner.judge(stamp)); assert.deepEqual(taken.problems, []); return taken.value; };
    assert.equal(verdict(own.value), 'alive');
    assert.equal(verdict(await deadStamp()), 'dead');
    assert.equal(verdict(await foreignStamp()), 'unknown');
    assert.equal(verdict({ v: 999 }), 'unknown', 'a stamp of a format the host does not know');
    assert.equal(verdict({ v: 1 }), 'unknown', 'a versioned stamp that names no incarnation');
    assert.equal(verdict({ ...own.value, extra: 'x' }), 'unknown', 'its own stamp with a field it never writes');
    const throwing = { ...own.value };
    Object.defineProperty(throwing, 'v', { enumerable: true, get() { throw new Error('a stamp that throws'); } });
    assert.equal(verdict(throwing), 'unknown', 'a stamp whose field throws is unknown, never a throw');
  }, { when: (f) => (!f.port.owner ? 'the port has no owner service' : !f.deadStamp || !f.foreignStamp ? 'the fixture cannot make a dead and a foreign stamp' : null) });

  run('owner: expiry is its own answer, apart from death — an alive maker\'s entry may expire, a dead maker\'s may be fresh', async ({ port, deadStamp }) => {
    const now = 1_000_000_000_000;
    const { expired } = port.owner;
    assert.equal(expired(now - OWNER_EXPIRY_MS + 1, now), false);
    assert.equal(expired(now - OWNER_EXPIRY_MS, now), true);
    assert.equal(expired(Number.NaN, now), true, 'a time that is not a number has expired');
    assert.equal(expired(undefined, now), true);
    assert.equal(port.owner.judge(port.owner.stamp()), 'alive', 'alive, whatever its entry\'s age');
    assert.equal(port.owner.judge(await deadStamp()), 'dead', 'dead, however fresh its entry');
  }, { when: (f) => (!f.port.owner ? 'the port has no owner service' : !f.deadStamp ? 'the fixture cannot make a dead stamp' : null) });

  registerPageCases({ run, bytes, text, tick, gate });
}

module.exports = { registerRecordsConformance };
