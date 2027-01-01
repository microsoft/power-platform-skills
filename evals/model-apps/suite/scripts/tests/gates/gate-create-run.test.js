'use strict'; // @test area=gates layer=unit kind=behaviour
// The create run handle (`createRun`, engine/gates/create-run.js) on the per-run object (engine/gates/gate-run.js), loaded
// normally and inside a bare V8 context (no AsyncLocalStorage, no URL), over fenced fake clients (helpers/gate-run-world.js).
// The pairs against the ambient route (host/creates-stable-build.js) are scripts/tests/gates/gate-pairs-create.test.js; this file
// holds what the explicit side alone must do: the sequences the ambient route cannot reach (a pin set after its create ended)
// and the wiring faults it refuses. The managed create set facet's own cases, which seal rows in the managed binding store and
// read with the library's content kit, and the hand-off table, are scripts/tests/gates/gate-managed-create.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const S = require('../../../engine/tests/helpers/scope-fixtures.js');
const { REALMS, refusal, refusalNow, deferred, WATCHED, API_ID, worldWith, err, ticks, pinKit } = require('../../../engine/tests/helpers/gate-run-world.js');

// No content kit: no create run case opens a managed create set.
const world = worldWith(null);
const { pinWorld, V1, V2, V3, recordedBarrier, pinsReleased, unhandledDuring } = pinKit(world, createPublicationBarrier);
const R = Object.freeze({ API: API_ID });

for (const [where, E] of REALMS) {
  test(`create run (${where}): a scope's own failure is what its caller gets — a clean-up error of its close (a pin's release failing) is attached to it, not thrown in its place (control: after a success the close's error is the outcome)`, async () => {
    for (const fails of [true, false]) {
      const w = pinWorld(E);
      const out = await w.root.withScope(w.run.createRun(), async (c) => {
        await w.hook(c, { kind: 'view', id: V1 });
        w.pins[0].release = () => { throw new Error('the barrier refused the release'); };
        if (fails) throw new Error('the function failed');
        return 'done';
      }).then((v) => v, (e) => e);
      if (fails) {
        assert.equal(out.message, 'the function failed');
        assert.match(String(out.closeError && out.closeError.message), /pins were not all released/);
      } else {
        assert.match(out.message, /pins were not all released/);
      }
    }
  });

  test(`create run (${where}): a nested create owns fresh pins; each end releases its own, recording the pins that refused a push`, async () => {
    const w = pinWorld(E);
    const seen = [];
    await w.root.withScope(w.run.createRun(), async (outer) => {
      await w.hook(outer, { kind: 'view', id: V1 });
      await outer.withScope(w.run.createRun(), async (inner) => {
        await w.hook(inner, { kind: 'view', id: V2 });
        seen.push(`inner holds ${inner.createRun.pinned}, outer ${outer.createRun.pinned}`);
        w.pins[1].refused = true;
      });
      seen.push(`inner released ${w.pins[1].released}, outer ${w.pins[0].released}`);
      assert.equal(w.pins[0].matches({ id: V1 }), true);
      assert.equal(w.pins[0].matches({ id: V1, name: 'more' }), false);
    });
    assert.deepEqual(seen, ['inner holds 1, outer 1', 'inner released true, outer false']);
    assert.equal(w.pins[0].released, true);
    assert.deepEqual([...w.run.draftRefusals().keys()], [`view\u0000${V2}`]);
  });

  test(`create run (${where}): a pin set after its create ended is refused — no pin, the draft's refusal recorded`, async () => {
    const hold = deferred();
    const w = pinWorld(E, { hold });
    let pending;
    let reader;
    await w.root.withScope(w.run.createRun(), async (c) => { reader = c.createRun; pending = refusal(w.hook(c, { kind: 'view', id: V1 })); await Promise.resolve(); });
    assert.equal(reader.active, false);
    hold.resolve();
    assert.match(await pending, /^create-local-draft-changed: view .*: the create request cannot be tied to the draft this build made \(its create ended before its draft was pinned\), so it was not sent/);
    assert.deepEqual(w.pins, []);
    assert.deepEqual([...w.run.draftRefusals().keys()], [`view\u0000${V1}`]);
  });

  test(`create run (${where}): outside a create a protected draft is refused; with no store, or for a family not protected, nothing is asked or pinned`, async () => {
    const w = pinWorld(E);
    assert.match(await refusal(w.hook(w.root, { kind: 'view', id: V1 })), /it is not pushed under the build's create port\), so it was not sent/);
    assert.deepEqual([w.pins, w.prepared], [[], []], 'refused before its evidence is read');
    const unprotected = pinWorld(E);
    assert.equal(await unprotected.root.withScope(unprotected.run.createRun(), (c) => unprotected.hook(c, { kind: 'form', id: V1 })), undefined);
    const storeless = pinWorld(E, { store: null });
    assert.equal(await storeless.root.withScope(storeless.run.createRun(), (c) => storeless.hook(c, { kind: 'view', id: V1 })), undefined);
    assert.deepEqual([unprotected.prepared, storeless.prepared, unprotected.pins, storeless.pins], [[], [], [], []]);
  });

  // ---- the create run: authority after the evidence, one pin per draft, the run-wide screen, the hook as work ----

  test(`create run (${where}): a create that is cancelled, rolled over, or whose push scope closed while its evidence was read pins nothing`, async () => {
    for (const how of ['cancel', 'newAttempt', 'a closed scope beneath it']) {
      const hold = deferred();
      const w = pinWorld(E, { hold });
      let pending;
      let reader;
      let active = null;
      let result = null;
      // A cancelled run's scope may settle its withScope with the cancellation: what is asserted is read after it.
      await w.root.withScope(w.run.createRun(), async (c) => {
        reader = c.createRun;
        if (how === 'a closed scope beneath it') {
          await c.withScope(w.run.configurationWrite(), async (d) => { pending = refusal(w.hook(d, { kind: 'view', id: V1 })); await Promise.resolve(); });
        } else {
          pending = refusal(w.hook(c, { kind: 'view', id: V1 }));
          await Promise.resolve();
          w.run[how]();
          active = reader.active;
        }
        hold.resolve();
        result = await pending;
      }).catch(() => {});
      assert.match(result, /its create ended before its draft was pinned\), so it was not sent/, how);
      if (how !== 'a closed scope beneath it') assert.equal(active, false, `${how}: its reader no longer active`);
      assert.deepEqual([w.prepared, w.pins], [[`view ${V1}`], []], how);
    }
  });

  test(`create run (${where}): a draft materialised twice in its create keeps one pin, released at the end; another body the second time is refused`, async () => {
    const w = pinWorld(E);
    let second;
    await w.root.withScope(w.run.createRun(), async (c) => {
      await w.hook(c, { kind: 'view', id: V1 });
      await w.hook(c, { kind: 'view', id: V1 });
      assert.equal(c.createRun.pinned, 1);
      second = await refusal(w.hook(c, { kind: 'view', id: V1, artifact: 'edited' }));
    });
    assert.equal(w.pins.length, 1, 'one pin');
    assert.equal(w.pins[0].released, true, 'and it is released');
    assert.match(second, /it was materialised again in its create with another body than the one already pinned\), so it was not sent/);
  });

  test(`create run (${where}): the run's pins stop a write on every connection of the run, a write already waiting above the fence included; once released, both leave`, async () => {
    const gate = { wait: null };
    const w = world(E, { roles: ['dataverse', 'other'], observer: () => gate.wait || Promise.resolve() });
    w.run.bindPinBarrier(createPublicationBarrier());
    const hook = w.run.materialisedHook({ store: {}, families: { view: { collection: 'savedqueries', idField: 'savedqueryid' } }, prepare: async ({ id }) => ({ savedqueryid: id, name: 'Declared' }) });
    const push = (role) => S.settle(w.root[role].post(`${S.API}/savedqueries`, { savedqueryid: V1, name: 'Other' }));
    const results = [];
    await w.root.withScope(w.run.createRun(), async (c) => {
      // A write already waiting above the fence (a send observer's own store work) when the pin is set.
      const release = deferred();
      gate.wait = release.promise;
      const waiting = push('dataverse');
      await ticks();
      gate.wait = null;
      await hook(c, { kind: 'view', id: V1 });
      release.resolve();
      results.push(await waiting, await push('dataverse'), await push('other'));
    });
    assert.deepEqual(results, ['status 409', 'status 409', 'status 409']);
    assert.deepEqual(w.handoffs, [], 'a stopped write is never handed off');
    results.length = 0;
    results.push(await push('dataverse'), await push('other'));
    assert.deepEqual(results, ['ok', 'ok'], 'the create ended: its pin released');
    assert.deepEqual(w.handoffs, ['POST savedqueries', 'other POST savedqueries']);
  });

  test(`create run (${where}): a hook still reading its evidence is its view's pending work; a sibling's drain does not wait for it`, async () => {
    const hold = deferred();
    const w = pinWorld(E, { hold });
    await w.root.withScope(w.run.createRun(), async (c) => {
      const hooked = w.hook(c, { kind: 'view', id: V1 });
      assert.deepEqual([w.run.pending(c), w.run.pending('createRun'), w.run.pending(w.root)], [1, 1, 1]);
      await w.root.withScope(w.run.configurationWrite(), async (s) => {
        assert.equal(w.run.pending(s), 0);
        await w.run.drain(s);
      });
      let drained = false;
      const d = w.run.drain(c).then(() => { drained = true; });
      await ticks();
      assert.equal(drained, false, 'its own view waits for it');
      hold.resolve();
      await hooked;
      await d;
      assert.equal(w.run.pending(c), 0);
    });
  });

  // The pin screen is the last code outside the gate before a direct hand-off, so the run's own liveness is read again
  // after it, on its own: with no dispatch facet engaged (a run made without the dispatch kit, a pin-only barrier), a run
  // cancelled from inside a screen that then answers "no pin" still sends nothing. Control: the same screen without the
  // cancel lets the write leave once.
  test(`create run (${where}): a run cancelled from inside its pin screen, which then answers no pin, sends nothing — with no dispatch facet engaged; control: the same screen without the cancel lets the write leave`, async () => {
    const r = {};
    for (const cancel of [true, false]) {
      const w = world(E);
      w.run.bindPinBarrier({ pinScreen: () => () => { if (cancel) w.run.cancel(); return null; }, pinCreate: () => ({ release() {} }), ...WATCHED });
      const out = await refusal(w.root.withScope(w.run.configurationWrite(), (v) => v.dataverse.patch(`${S.API}/accounts(${R.API})`, { name: 'a' })));
      r[cancel ? 'cancelled in the screen' : 'control'] = [out.split(':')[0], w.handoffs];
    }
    assert.deepEqual(r, {
      'cancelled in the screen': ['gate-scope-refused', []],
      'control': ['ok', ['PATCH accounts(' + R.API + ')']],
    });
  });

  test(`create run (${where}): a barrier whose pinScreen() answers no screen, or throws, is not bound — the protected hooks stay unavailable, and a good barrier binds after it`, () => {
    const families = { view: { collection: 'savedqueries', idField: 'savedqueryid' } };
    for (const [how, pinScreen] of [['no screen', () => null], ['a throw', () => { throw new Error('no screen today'); }]]) {
      const w = world(E);
      assert.notEqual(refusalNow(() => w.run.bindPinBarrier({ pinScreen, pinCreate: () => ({ release() {} }), ...WATCHED })), 'ok', how);
      assert.match(refusalNow(() => w.run.materialisedHook({ store: {}, families, prepare: async () => ({}) })), /no publication barrier to pin with/, `${how}: still unbound`);
      assert.equal(refusalNow(() => w.run.bindPinBarrier({ pinScreen: () => () => null, pinCreate: () => ({ release() {} }), ...WATCHED })), 'ok', `${how}: a good barrier binds after it`);
    }
  });

  // A pin read is revalidated on the count of the barrier's changes the run keeps (final-leave.js rechecked), and only a
  // barrier that tells its changes (publishScreen().watch) keeps that count moving: a barrier that cannot be watched would
  // have its pins read once, a pass decided on a barrier that changed meanwhile, so it is not bound at all.
  test(`create run (${where}): a barrier the run cannot watch — no publishScreen, one that answers no port, a port with no watch, or a watch that answers no cell — is not bound, the protected hooks stay unavailable; control: a watched barrier binds`, () => {
    const families = { view: { collection: 'savedqueries', idField: 'savedqueryid' } };
    const pinOnly = { pinScreen: () => () => null, pinCreate: () => ({ release() {} }) };
    for (const [how, extra] of [['no publishScreen', {}], ['no port', { publishScreen: () => null }], ['no watch', { publishScreen: () => ({ screen() {} }) }], ['a watch that answers no cell', { publishScreen: () => ({ watch() {} }) }]]) {
      const w = world(E);
      assert.match(refusalNow(() => w.run.bindPinBarrier({ ...pinOnly, ...extra })), /^TypeError: bindPinBarrier: .*watch/, how);
      assert.match(refusalNow(() => w.run.materialisedHook({ store: {}, families, prepare: async () => ({}) })), /no publication barrier to pin with/, `${how}: still unbound`);
    }
    assert.equal(refusalNow(() => world(E).run.bindPinBarrier({ ...pinOnly, ...WATCHED })), 'ok', 'control: a watched barrier binds');
  });

  // ---- every clean-up runs to its end: a step that throws is reported, and the steps after it still run ----


  test(`create run (${where}): a pin release that answers a rejected promise is a reported failure, not a success — the others are released, and its rejection is observed`, async () => {
    // Before: the teardown's promise went unread, so the close reported success and zero pins while the first pin, never
    // released, stopped a later root write to its row with 409.
    const barrier = recordedBarrier('release 0', 'rejected');
    const { out: r, seen } = await unhandledDuring(() => pinsReleased(E, [V1, V2], barrier));
    assert.match(r.ended, /^gate-cleanup-failed: .*pin 1 release \(gate-cleanup-answered\)/, 'reported by name');
    assert.doesNotMatch(r.ended, /pin 2 release/);
    assert.deepEqual(barrier.calls.filter((c) => c.startsWith('release')), ['release 0', 'release 1'], 'both releases attempted once');
    assert.notEqual(r.writes[0], 'ok', 'its pin may still be held, and is: the failure is the truth');
    assert.equal(r.writes[1], 'ok', 'the other row is free');
    assert.deepEqual(seen, [], 'the rejection is observed, not unhandled');
    const control = await pinsReleased(E, [V1, V2], recordedBarrier());
    assert.deepEqual([control.ended, control.writes], ['ok', ['ok', 'ok']]);
  });
}
