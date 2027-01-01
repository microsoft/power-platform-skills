'use strict';
// Conformance cases for the unguarded page kinds of a `records` port (engine/ports/records.js, "Unguarded writes" and "Outer
// scope"): a page-ownership record (create-if-absent, retire) under a pages or app lease, the published-pages record (replace)
// under a pages lease, and the deployed baseline (replace) under none. Registered by records.js's registerRecordsConformance,
// so they are part of the one records suite; each runs where the port grants what it exercises. With them, the canonical bytes
// (records.js) of an exclusive create in either spelling. The fixture may give `another()`: a port of another store instance
// (over the same folder, for a host on disk), whose leases this one never lent.

const assert = require('node:assert/strict');
const { checkRecordRead, takeRecordPublish } = require('../../../../../../plugins/model-apps/engine/ports/records.js');

const APP = 'contoso_app';
const OWNED = `page-ownership.created.${'a'.repeat(64)}.json`;
const PENDING = `page-ownership.pending.${'b'.repeat(64)}.json`;
const PUBLISHED = `page-published.${'c'.repeat(64)}.json`;
const BASELINE = 'last-applied.json';
const ARCHIVE = 'configuration-create-state.unreadable.00000000-0000-4000-8000-000000000001.bin';
// Bytes that are not UTF-8 (a leading 0xff) and spell a secret: a host masks the secret in them all the same.
const binaryHolding = (secret) => Uint8Array.from([0xff, ...new TextEncoder().encode(`{"note":"${secret}"}`), 0x80]);
const spells = (data, secret) => Buffer.from(data).includes(Buffer.from(secret, 'utf8'));

function registerPageCases({ run, bytes, text, tick, gate }) {
  const read = async (port, name) => { const value = await port.read(name); assert.deepEqual(checkRecordRead(value), []); return value; };
  const taken = (outcome, options) => { assert.deepEqual(takeRecordPublish(outcome, options).problems, [], JSON.stringify(outcome)); return outcome; };
  const granted = (kind, action) => (f) => {
    const grant = f.port.unguarded;
    if (!grant || !Object.prototype.hasOwnProperty.call(grant, kind) || !grant[kind].includes(action)) return `the port grants no unguarded ${action} on ${kind}`;
    return null;
  };
  const gives = (...names) => (f) => names.map((name) => (Object.prototype.hasOwnProperty.call(f.port.families, name) ? null : `the port does not give the ${name} family`)).find((why) => why) || null;
  const all = (...conditions) => (f) => conditions.map((when) => when(f)).find((why) => why) || null;
  const underLease = async (port, family, fn) => {
    const held = await port.withLease(APP, { family }, fn);
    assert.equal(held.kind, 'held');
    return held.value;
  };
  const ownership = all(granted('page-ownership', 'create-if-absent'), granted('page-ownership', 'retire'), gives('pages', 'app'));

  run('page ownership: create-if-absent under the pages lease — done, then kept with the same version, other bytes conflict', async ({ port }) => {
    const first = await underLease(port, 'pages', async (lease) => {
      const made = taken(await port.publish(OWNED, bytes('one'), { action: 'create-if-absent', under: lease }), { action: 'create-if-absent' });
      assert.equal(made.kind, 'done');
      assert.deepEqual(taken(await port.publish(OWNED, bytes('one'), { action: 'create-if-absent', under: lease }), { action: 'create-if-absent' }),
        { kind: 'kept', version: made.version }, 'the same bytes again are kept, never conflict');
      assert.deepEqual(await port.publish(OWNED, bytes('two'), { action: 'create-if-absent', under: lease }), { kind: 'conflict' });
      return made;
    });
    const back = await read(port, OWNED);
    assert.deepEqual([text(back.bytes), back.version], ['one', first.version], 'a conflict changed nothing');
    // A teardown retires it under the app lease; an absent record is retired too.
    await underLease(port, 'app', async (lease) => {
      assert.deepEqual(taken(await port.retire(OWNED, { under: lease }), { retire: true }), { kind: 'done' });
      assert.deepEqual(taken(await port.retire(OWNED, { under: lease }), { retire: true }), { kind: 'done' });
    });
    assert.equal(await read(port, OWNED), null);
  }, { when: ownership });

  run('page ownership: a retry after a lost acknowledgement is kept when the create committed, and done when it did not', async ({ port, inject }) => {
    await underLease(port, 'pages', async (lease) => {
      inject('records.write', { kind: 'uncertain', committed: true });
      assert.deepEqual(await port.publish(OWNED, bytes('one'), { action: 'create-if-absent', under: lease }), { kind: 'uncertain' });
      const retried = taken(await port.publish(OWNED, bytes('one'), { action: 'create-if-absent', under: lease }), { action: 'create-if-absent' });
      assert.equal(retried.kind, 'kept', 'a committed create retried is kept, never conflict');
      inject('records.write', { kind: 'uncertain', committed: false });
      assert.deepEqual(await port.publish(PENDING, bytes('two'), { action: 'create-if-absent', under: lease }), { kind: 'uncertain' });
      assert.equal(taken(await port.publish(PENDING, bytes('two'), { action: 'create-if-absent', under: lease }), { action: 'create-if-absent' }).kind, 'done');
      assert.equal(retried.version, (await read(port, OWNED)).version);
    });
  }, { when: all(ownership, (f) => (f.inject ? null : 'the host cannot inject a write outcome')) });

  run('published pages and the baseline: replace creates on the first write, and done means a read returns those bytes', async ({ port }) => {
    await underLease(port, 'pages', async (lease) => {
      const first = taken(await port.publish(PUBLISHED, bytes('one'), { action: 'replace', under: lease }), { action: 'replace' });
      assert.equal(first.kind, 'done');
      assert.deepEqual([text((await read(port, PUBLISHED)).bytes), (await read(port, PUBLISHED)).version], ['one', first.version]);
      const next = taken(await port.publish(PUBLISHED, bytes('two'), { action: 'replace', under: lease }), { action: 'replace' });
      assert.equal(next.kind, 'done');
      assert.equal(text((await read(port, PUBLISHED)).bytes), 'two');
    });
    for (const content of ['{"a":1}', '{"a":2}']) {
      const done = taken(await port.publish(BASELINE, bytes(content), { action: 'replace' }), { action: 'replace' });
      assert.deepEqual([done.kind, text((await read(port, BASELINE)).bytes), (await read(port, BASELINE)).version], ['done', content, done.version]);
    }
  }, { when: all(granted('page-published', 'replace'), granted('deployed-baseline', 'replace'), gives('pages')) });

  run('outer scope: none, an ended lease, another family\'s, a look-alike and another store\'s are refused, and nothing is written', async ({ port, another }) => {
    const create = (under) => port.publish(OWNED, bytes('one'), { action: 'create-if-absent', ...(under === undefined ? {} : { under }) });
    const refused = (promise, why) => assert.rejects(promise, TypeError, why);
    await refused(create(), 'no lease');
    await refused(create({}), 'an object that is no handle this store lent');
    await refused(create(Object.freeze({})), 'a frozen look-alike');
    let ended;
    await underLease(port, 'pages', (lease) => { ended = lease; });
    await refused(create(ended), 'a lease that has ended');
    await refused(port.retire(OWNED), 'a retirement with no lease');
    await underLease(port, 'app', (lease) => refused(port.publish(PUBLISHED, bytes('x'), { action: 'replace', under: lease }), 'an app lease does not cover the published pages'));
    await underLease(port, 'pages', (lease) => refused(port.publish(BASELINE, bytes('x'), { action: 'replace', under: lease }), 'the baseline is written under no lease'));
    if (Object.prototype.hasOwnProperty.call(port.families, 'record')) {
      const held = await port.withLease('fence/a', { family: 'record' }, (lease) => refused(create(lease), 'a record lease'));
      assert.equal(held.kind, 'held');
    }
    if (another) {
      const other = await another();
      const held = await other.withLease(APP, { family: 'pages' }, (lease) => refused(create(lease), 'a lease another store lent'));
      assert.equal(held.kind, 'held');
    }
    for (const name of [OWNED, PUBLISHED, BASELINE]) assert.equal(await read(port, name), null, name);
  }, {
    when: all(ownership, granted('page-published', 'replace'), granted('deployed-baseline', 'replace')),
    misuse: (f) => 7 + (Object.prototype.hasOwnProperty.call(f.port.families, 'record') ? 1 : 0) + (f.another ? 1 : 0),
  });

  // Where the host can hold a write at its pre-commit boundary (the fixture's holdWrite), the lease ends while it waits: the
  // write checks its outer scope again there and is refused, nothing written. A host that commits in the call itself has no
  // such wait (the Node host: the check and the rename are one synchronous step), and the case is skipped there.
  run('outer scope: a publication and a retirement held before their commit while the lease ends are refused, nothing written', async ({ port, holdWrite }) => {
    await underLease(port, 'pages', async (lease) => {
      assert.equal(taken(await port.publish(PENDING, bytes('kept'), { action: 'create-if-absent', under: lease }), { action: 'create-if-absent' }).kind, 'done');
    });
    const waits = [gate(), gate()];
    let pending;
    await underLease(port, 'pages', (lease) => {
      holdWrite(waits[0].promise);
      const publication = port.publish(OWNED, bytes('one'), { action: 'create-if-absent', under: lease });
      holdWrite(waits[1].promise);
      pending = [publication, port.retire(PENDING, { under: lease })];
    });
    for (const wait of waits) wait.open();
    await assert.rejects(pending[0], TypeError, 'a publication whose lease ended while it waited');
    await assert.rejects(pending[1], TypeError, 'a retirement whose lease ended while it waited');
    assert.equal(await read(port, OWNED), null, 'the refused publication wrote nothing');
    assert.equal(text((await read(port, PENDING)).bytes), 'kept', 'the refused retirement removed nothing');
  }, { when: all(ownership, (f) => (f.holdWrite ? null : 'the host commits a publication in the call itself: no write waits')), misuse: 2 });

  // The handle is taken when the call is made: a caller that changes its options object while the write waits does not change
  // the lease the write is under. Lease A ends while the write waits, B is taken on the same scope and put in the options.
  run('outer scope: a held write keeps the lease it was given — refused once that lease ended, though its options now name a live one', async ({ port, holdWrite }) => {
    await underLease(port, 'pages', async (lease) => {
      assert.equal(taken(await port.publish(PENDING, bytes('kept'), { action: 'create-if-absent', under: lease }), { action: 'create-if-absent' }).kind, 'done');
    });
    const waits = [gate(), gate()];
    const options = { publish: { action: 'create-if-absent' }, retire: {} };
    let pending;
    await underLease(port, 'pages', (a) => {
      options.publish.under = a;
      options.retire.under = a;
      holdWrite(waits[0].promise);
      const publication = port.publish(OWNED, bytes('one'), options.publish);
      holdWrite(waits[1].promise);
      pending = [publication, port.retire(PENDING, options.retire)];
    });
    await underLease(port, 'pages', async (b) => {
      options.publish.under = b;
      options.retire.under = b;
      for (const wait of waits) wait.open();
      await assert.rejects(pending[0], TypeError, 'a publication whose own lease ended while it waited');
      await assert.rejects(pending[1], TypeError, 'a retirement whose own lease ended while it waited');
    });
    assert.equal(await read(port, OWNED), null, 'the refused publication wrote nothing');
    assert.equal(text((await read(port, PENDING)).bytes), 'kept', 'the refused retirement removed nothing');
  }, { when: all(ownership, (f) => (f.holdWrite ? null : 'the host commits a publication in the call itself: no write waits')), misuse: 2 });

  // The commit is observed while the lease is live (a host may wait before it commits: the fixture's holdWrite stands for that
  // wait, opened at once), and only then does the lease end and the answer get read.
  run('outer scope: an acknowledgement read after the lease ended is not revoked — the write was seen committed under it', async ({ port, holdWrite }) => {
    let pending;
    await underLease(port, 'pages', async (lease) => {
      const wait = holdWrite ? gate() : null;
      if (wait) holdWrite(wait.promise);
      pending = port.publish(OWNED, bytes('one'), { action: 'create-if-absent', under: lease });
      if (wait) wait.open();
      let seen = null;
      for (let i = 0; i < 100 && seen === null; i += 1) { seen = await read(port, OWNED); if (seen === null) await tick(); }
      assert.equal(seen && text(seen.bytes), 'one', 'the publication committed while its lease was live');
    });
    const outcome = taken(await pending, { action: 'create-if-absent' });
    const back = await read(port, OWNED);
    assert.deepEqual([outcome.kind, text(back.bytes), back.version], ['done', 'one', outcome.version]);
  }, { when: ownership });

  // A conflict is an answer from the record actually there: an injected one is not taken by a publication (it waits, queued,
  // for a write that can answer it). A replace never conflicts, and an identical retry of a committed create is kept.
  // It runs on a host that queues an injected ANSWER (the reference host). A host on disk is injected faults of its volume, not
  // answers: nothing there could make it say conflict where the record does not — the bytes on disk decide — so the case cannot
  // be put to it. Its counterpart for the Node host is the lost-acknowledgement case above (a rename that committed, its reply
  // lost, then the identical retry kept) and scripts/tests/hosts/host-node-records.test.js's lost rename reply.
  run('outcomes by action and state: a replace never conflicts, and an identical retry of a committed create-if-absent is kept', async ({ port, inject }) => {
    const consume = async () => {
      const outcome = port.createExclusive ? await port.createExclusive('receipt/a', bytes('x')) : await port.write('receipt/a', bytes('x'), { ifVersion: null });
      assert.deepEqual(outcome, { kind: 'conflict' }, 'the injected conflict waited for a write that can answer it');
    };
    inject('records.write', { kind: 'conflict' });
    const first = taken(await port.publish(BASELINE, bytes('{"a":1}'), { action: 'replace' }), { action: 'replace' });
    assert.equal(first.kind, 'done', 'a replace of an absent baseline');
    await consume();
    await underLease(port, 'pages', async (lease) => {
      inject('records.write', { kind: 'uncertain', committed: true });
      assert.deepEqual(await port.publish(OWNED, bytes('one'), { action: 'create-if-absent', under: lease }), { kind: 'uncertain' });
      inject('records.write', { kind: 'conflict' });
      const retried = taken(await port.publish(OWNED, bytes('one'), { action: 'create-if-absent', under: lease }), { action: 'create-if-absent' });
      assert.deepEqual(retried, { kind: 'kept', version: (await read(port, OWNED)).version }, 'the same bytes there are this publication');
      inject('records.write', { kind: 'conflict' });
      assert.equal(taken(await port.publish(PUBLISHED, bytes('two'), { action: 'replace', under: lease }), { action: 'replace' }).kind, 'done', 'a replace over nothing');
      assert.equal(taken(await port.publish(PUBLISHED, bytes('three'), { action: 'replace', under: lease }), { action: 'replace' }).kind, 'done', 'a replace over other bytes');
    });
    await consume();
    await consume();
  }, { when: all(ownership, granted('page-published', 'replace'), granted('deployed-baseline', 'replace'),
    (f) => (f.queuesWriteAnswers ? null : 'the host injects a write fault into the volume, not a queued answer')) });

  // The canonical bytes (records.js): a host masks the secrets it noted in what it writes. An answer by byte equality must not
  // depend on them, so an input masking would change is refused there; a replace writes the masked bytes, and says their version.
  run('canonical bytes: a create-if-absent of an input masking would change is refused; a replace writes it masked', async ({ port, noteSecret }) => {
    const secret = noteSecret();
    const holding = bytes(`{"note":"${secret}"}`);
    await underLease(port, 'pages', async (lease) => {
      await assert.rejects(port.publish(OWNED, holding, { action: 'create-if-absent', under: lease }), TypeError, 'a create-if-absent of masked bytes');
      const done = taken(await port.publish(PUBLISHED, holding, { action: 'replace', under: lease }), { action: 'replace' });
      const back = await read(port, PUBLISHED);
      assert.equal(done.kind, 'done');
      assert.equal(back.version, done.version, 'the version is of the bytes on disk');
      assert.ok(!text(back.bytes).includes(secret) && text(back.bytes).startsWith('{"note":"'), `a read returns the canonical bytes: ${text(back.bytes)}`);
      assert.equal(taken(await port.publish(OWNED, bytes('{"note":"plain"}'), { action: 'create-if-absent', under: lease }), { action: 'create-if-absent' }).kind, 'done', 'an input masking leaves alone');
    });
  }, { when: all(ownership, granted('page-published', 'replace'), (f) => (f.noteSecret ? null : 'the fixture cannot note a secret')), misuse: 1 });

  run('canonical bytes, not UTF-8: a create-if-absent of bytes spelling a noted secret is refused; a replace writes them masked', async ({ port, noteSecret }) => {
    const secret = noteSecret();
    const holding = binaryHolding(secret);
    await underLease(port, 'pages', async (lease) => {
      await assert.rejects(port.publish(OWNED, holding, { action: 'create-if-absent', under: lease }), TypeError, 'a create-if-absent of masked bytes');
      const done = taken(await port.publish(PUBLISHED, holding, { action: 'replace', under: lease }), { action: 'replace' });
      const back = await read(port, PUBLISHED);
      assert.deepEqual([done.kind, back.version], ['done', done.version], 'the version is of the bytes on disk');
      assert.ok(!spells(back.bytes, secret) && back.bytes[0] === 0xff, 'a read returns the canonical bytes, the secret masked');
    });
    assert.equal(await read(port, OWNED), null, 'nothing written');
  }, { when: all(ownership, granted('page-published', 'replace'), (f) => (f.noteSecret ? null : 'the fixture cannot note a secret')), misuse: 1 });

  // An exclusive create is spelled createExclusive (an under-lease store) or write(name, bytes, { ifVersion: null }) (a cas
  // store's record family): either is an answer by byte equality, so an input masking would change is refused, text or not.
  // The quarantine archive is the exception the port names: a verbatim copy, never masked.
  const exclusive = (port) => (port.createExclusive ? (name, data) => port.createExclusive(name, data) : (name, data) => port.write(name, data, { ifVersion: null }));
  run('canonical bytes: an exclusive create in either spelling of an input masking would change is refused, text or not; an archive is kept verbatim', async ({ port, noteSecret }) => {
    const secret = noteSecret();
    const create = exclusive(port);
    await assert.rejects(create('receipt/a', bytes(`{"note":"${secret}"}`)), TypeError, 'UTF-8 text spelling a noted secret');
    await assert.rejects(create('receipt/a', binaryHolding(secret)), TypeError, 'bytes that are not UTF-8 spelling a noted secret');
    assert.equal(await read(port, 'receipt/a'), null, 'nothing written');
    assert.equal((await create(ARCHIVE, binaryHolding(secret))).kind, 'done');
    assert.deepEqual(Buffer.from((await read(port, ARCHIVE)).bytes), Buffer.from(binaryHolding(secret)), 'the archive is a verbatim copy');
  }, {
    when: (f) => {
      if (!f.noteSecret) return 'the fixture cannot note a secret';
      const record = Object.prototype.hasOwnProperty.call(f.port.families, 'record');
      return f.port.createExclusive || (f.port.writes === 'cas' && record && f.port.families.record === 'cas') ? null : 'the port makes no exclusive create';
    },
    misuse: 2,
  });

  run('a page kind the port does not grant cannot be written under any lease', async ({ port }) => {
    const grant = port.unguarded || {};
    const missing = [['page-ownership', 'create-if-absent', OWNED], ['page-published', 'replace', PUBLISHED], ['deployed-baseline', 'replace', BASELINE]]
      .filter(([kind, action]) => !(Object.prototype.hasOwnProperty.call(grant, kind) && grant[kind].includes(action)));
    for (const [, action, name] of missing) {
      const attempt = (under) => port.publish(name, bytes('x'), { action, ...(under ? { under } : {}) });
      await assert.rejects(attempt(), TypeError, `${name} with no lease`);
      for (const family of ['pages', 'app']) {
        if (!Object.prototype.hasOwnProperty.call(port.families, family)) continue;
        const held = await port.withLease(APP, { family }, (lease) => assert.rejects(attempt(lease), TypeError, `${name} under ${family}`));
        assert.equal(held.kind, 'held');
      }
      assert.equal(await read(port, name), null);
    }
  }, {
    when: (f) => {
      const grant = f.port.unguarded || {};
      const all3 = ['page-ownership', 'page-published', 'deployed-baseline'].every((kind) => Object.prototype.hasOwnProperty.call(grant, kind));
      return all3 ? 'the port grants every page kind' : !f.port.publish ? 'the port publishes nothing' : null;
    },
    misuse: (f) => {
      const grant = f.port.unguarded || {};
      const lent = ['pages', 'app'].filter((family) => Object.prototype.hasOwnProperty.call(f.port.families, family)).length;
      const missing = [['page-ownership', 'create-if-absent'], ['page-published', 'replace'], ['deployed-baseline', 'replace']]
        .filter(([kind, action]) => !(Object.prototype.hasOwnProperty.call(grant, kind) && grant[kind].includes(action))).length;
      return missing * (1 + lent);
    },
  });
}

module.exports = { registerPageCases };
