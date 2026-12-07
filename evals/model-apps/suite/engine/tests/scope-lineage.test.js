'use strict'; // @test area=gates layer=unit kind=behaviour
// The binding the explicit write gates are built on (engine/context/scope-lineage.js) and the one join of a send's marks
// (engine/context/mark-join.js), loaded normally and inside a bare V8 context.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('./helpers/bare-vm.js');

const ENTRIES = {
  lineage: 'context/scope-lineage.js',
  scope: 'context/request-scope.js',
  join: 'context/mark-join.js',
};
const loaded = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../../../../../plugins/model-apps/engine/${rel}`)]));
const bare = loadBare(ENTRIES);

// A client that answers every call with what it was called with.
function echoClient(methods = ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']) {
  const calls = [];
  const client = {};
  for (const m of methods) {
    client[m] = (...args) => {
      calls.push({ m, args });
      return Promise.resolve({ m });
    };
  }
  return { client, calls };
}
const optionsOf = (call) => call.args[['get', 'delete'].includes(call.m) ? 1 : 2];
const refusedCode = (E) => (e) => e && e.code === E.lineage.SCOPE_REFUSED;

for (const [where, E] of [['node', loaded], ['bare vm', bare.exports]]) {
  const L = E.lineage;
  const isRefused = refusedCode(E);

  test(`scope lineage (${where}): the view table is the one request-scope.js wraps`, () => {
    const { client } = echoClient();
    const wrapped = E.scope.scopedClient(client, { x: true });
    assert.deepEqual(Object.keys(wrapped).filter((k) => k !== 'withScope').sort(), [...L.METHODS].sort());
  });

  test(`scope lineage (${where}): a handle opens once, only in the run that minted it, and is not forged`, () => {
    const a = {};
    const b = {};
    const h = L.mintHandle(a, 'configurationWrite', true);
    assert.deepEqual(Object.keys(h), []);
    assert.deepEqual(Reflect.ownKeys(h), []);
    assert.throws(() => L.takeHandle(h, b), isRefused);
    assert.deepEqual({ ...L.takeHandle(h, a) }, { facet: 'configurationWrite', value: true });
    assert.throws(() => L.takeHandle(h, a), isRefused);
    assert.throws(() => L.takeHandle({ facet: 'configurationWrite', value: true }, a), isRefused);
    assert.throws(() => L.takeHandle(Object.create(h), a), isRefused);
  });

  test(`scope lineage (${where}): a kept failure a later proof supersedes is passed over by its lineage and each above it; any other is still answered, in order`, () => {
    const owner = {};
    const root = L.rootLineage(owner);
    const parent = L.childLineage(root, 'configurationWrite', true);
    const a = L.childLineage(parent, 'workflowEffect', { id: 1 });
    const b = L.childLineage(parent, 'workflowEffect', { id: 2 });
    const answered = (...lins) => lins.map((l) => { const f = L.lineageFailure(l); return f ? f.failure.message : null; });
    let proved = false;
    L.latchFailure(a, new Error('note'), () => proved);
    assert.deepEqual(answered(a, parent, root), ['note', 'note', 'note']);
    proved = true;
    assert.deepEqual(answered(a, parent, root), [null, null, null]);
    // An unrelated failure kept after it is answered; after one no proof can supersede, nothing later is kept.
    L.latchFailure(b, new Error('mark'));
    L.latchFailure(b, new Error('later note'), () => false);
    assert.deepEqual(answered(a, b, parent, root), [null, 'mark', 'mark', 'mark']);
    proved = false;
    assert.deepEqual(answered(a, parent), ['note', 'note']);
    // A proof that cannot be read supersedes nothing.
    const other = L.childLineage(L.rootLineage(owner), 'workflowEffect', { id: 3 });
    L.latchFailure(other, new Error('lost'), () => { throw new Error('the store is unreadable'); });
    assert.deepEqual(answered(other), ['lost']);
  });

  test(`scope lineage (${where}): a child adds one facet; siblings do not see each other; a closed parent revokes its descendants only`, async () => {
    const owner = {};
    const root = L.rootLineage(owner);
    const a = L.childLineage(root, 'configurationWrite', true);
    const aw = L.childLineage(a, 'workflowEffect', { id: 1 });
    const aw2 = L.childLineage(aw, 'workflowEffect', { id: 2 });
    const b = L.childLineage(root, 'workflowEffect', { id: 3 });
    const { client, calls } = echoClient();
    for (const lin of [a, aw, aw2, b]) await L.bindView(client, lin, 'dataverse').post('u', {});
    const facets = calls.map((c) => ({ ...E.scope.scopeOf(optionsOf(c)) }));
    assert.deepEqual(facets, [
      { configurationWrite: true },
      { configurationWrite: true, workflowEffect: { id: 1 } },
      { configurationWrite: true, workflowEffect: { id: 2 } },
      { workflowEffect: { id: 3 } },
    ]);
    L.closeLineage(aw);
    assert.equal(L.lineageLive(aw2), false);
    assert.equal(L.lineageLive(aw), false);
    assert.equal(L.lineageLive(a), true);
    assert.equal(L.lineageLive(b), true);
    await assert.rejects(L.bindView(client, aw2, 'dataverse').post('u', {}), isRefused);
    assert.equal(calls.length, 4);
  });

  test(`scope lineage (${where}): a view keeps absent methods absent, drops the caller's own scope, and stamps a fresh ticket per call`, async () => {
    const owner = {};
    const { client, calls } = echoClient(['get', 'post']);
    const view = L.bindView(client, L.childLineage(L.rootLineage(owner), 'configurationWrite', true), 'dataverse');
    assert.deepEqual(Object.keys(view).sort(), ['get', 'post']);
    assert.ok(Object.isFrozen(view));
    const foreign = E.scope.withRequestScope({ headers: { a: '1' } }, { workflowEffect: { id: 9 } });
    await view.get('u', foreign);
    await view.get('u', foreign);
    const [s1, s2] = calls.map((c) => E.scope.scopeOf(optionsOf(c)));
    assert.deepEqual({ ...s1 }, { configurationWrite: true });
    assert.notEqual(s1, s2);
    assert.deepEqual(optionsOf(calls[0]).headers, { a: '1' });
    assert.ok(Object.isFrozen(s1));
  });

  test(`scope lineage (${where}): the admission spends a ticket once, for its run and role, while it is open; a request with no ticket is refused`, async () => {
    const owner = {};
    const other = {};
    const lin = L.childLineage(L.rootLineage(owner), 'configurationWrite', true);
    // The admission is made while the call's view hands it on (its client's synchronous call), as a client admits it.
    let during = null;
    const scopes = [];
    const carriers = [];
    const client = { get: () => Promise.resolve(), post: (u, b, o) => { scopes.push(E.scope.scopeOf(o)); carriers.push(o); if (during) during(scopes.length - 1); return Promise.resolve(); } };
    const view = L.bindView(client, lin, 'dataverse');
    const inside = async (fn) => { let out; during = (i) => { out = fn(i); }; await view.post('u', {}); during = null; return out; };
    // A request whose ticket was lost (an options object copied without it) must not pass as a root request.
    assert.throws(() => L.admitTicket(null, owner, 'dataverse'), (e) => isRefused(e) && /no scope/.test(e.message));
    await inside((i) => {
      // A ticket rides on the options its call handed on: on a copy of them it is borrowed, and spends nothing.
      const copy = E.scope.withRequestScope({ ...carriers[i] }, scopes[i]);
      assert.throws(() => L.admitTicket(scopes[i], owner, 'dataverse', null, copy), (e) => isRefused(e) && /own call handed on/.test(e.message));
      assert.throws(() => L.admitTicket(scopes[i], owner, 'dataverse'), (e) => isRefused(e) && /own call handed on/.test(e.message));
      assert.equal(L.admitTicket(scopes[i], owner, 'dataverse', null, carriers[i]), lin);
      assert.throws(() => L.admitTicket(scopes[i], owner, 'dataverse', null, carriers[i]), isRefused, 'a ticket is admitted once');
    });
    await inside((i) => assert.throws(() => L.admitTicket(scopes[i], other, 'dataverse', null, carriers[i]), isRefused, 'another run'));
    await inside((i) => assert.throws(() => L.admitTicket(scopes[i], owner, 'commandState', null, carriers[i]), isRefused, 'another role'));
    assert.throws(() => L.admitTicket({ configurationWrite: true }, owner, 'dataverse'), isRefused, 'an unbound scope');
    // Once its view's call returned, an unspent ticket on its own carrier is no longer handed on by its call: refused.
    await view.post('u', {});
    const kept = scopes.length - 1;
    assert.throws(() => L.admitTicket(scopes[kept], owner, 'dataverse', null, carriers[kept]), (e) => isRefused(e) && /being handed on by its own call/.test(e.message));
    assert.equal(L.ticketLineage(scopes[kept], owner), lin);
    assert.throws(() => L.ticketLineage(null, owner), (e) => isRefused(e) && /no ticket/.test(e.message));
    assert.throws(() => L.ticketLineage({ configurationWrite: true }, owner), isRefused);
    assert.throws(() => L.ticketLineage(scopes[kept], other), isRefused);
    await inside((i) => {
      L.closeLineage(lin);
      assert.throws(() => L.admitTicket(scopes[i], owner, 'dataverse', null, carriers[i]), (e) => isRefused(e) && /closed/.test(e.message), 'closed');
    });
  });

  test(`scope lineage (${where}): the brand checks cannot be replaced through a handle, a ticket or the method table`, async () => {
    const owner = {};
    const h = L.mintHandle(owner, 'configurationWrite', true);
    const { client, calls } = echoClient();
    await L.bindView(client, L.rootLineage(owner), 'dataverse').post('u', {});
    const ticket = E.scope.scopeOf(optionsOf(calls[0]));
    for (const ctor of [h.constructor, Object.getPrototypeOf(Object.getPrototypeOf(ticket)) === null ? null : ticket.constructor].filter(Boolean)) {
      assert.ok(Object.isFrozen(ctor) && Object.isFrozen(ctor.prototype), ctor.name);
    }
    assert.throws(() => { 'use strict'; h.constructor.take = () => ({ facet: 'workflowEffect', value: {} }); }, { name: 'TypeError' });
    assert.ok(Object.isFrozen(L.METHODS));
    assert.ok(Object.isFrozen(L.OPTIONS_AT));
  });

  // The invariant of mark-join.js: a plain answer is the synchronous limit of a promise. The same marks, run once plain
  // and once as promises, give the same order, the same first failure and the same set of started marks.
  const J = E.join.joinMarks;
  const MARK_CASES = {
    'all succeed': [['ok', 'a'], ['ok', 'b'], ['ok', 'c']],
    'the second fails, the third never starts': [['ok', 'a'], ['fail', 'b'], ['ok', 'c']],
    'the first fails': [['fail', 'a'], ['ok', 'b']],
  };
  for (const [name, spec] of Object.entries(MARK_CASES)) {
    test(`mark join (${where}): ${name} — plain and promise answers agree`, async () => {
      const runWith = async (asPromise) => {
        const log = [];
        const marks = spec.map(([kind, id]) => () => {
          log.push(`start ${id}`);
          if (!asPromise) {
            if (kind === 'fail') throw new Error(id);
            return undefined;
          }
          return new Promise((resolve, reject) => setImmediate(() => (kind === 'fail' ? reject(new Error(id)) : resolve())));
        });
        let out;
        try {
          const r = J(marks);
          if (!asPromise) log.push(`returned ${r === undefined ? 'sync' : 'promise'}`);
          await r;
          out = 'ok';
        } catch (e) {
          out = `failed ${e.message}`;
        }
        return { log: log.filter((l) => !l.startsWith('returned')), out, sync: log.includes('returned sync') };
      };
      const plain = await runWith(false);
      const promised = await runWith(true);
      assert.deepEqual(promised.log, plain.log);
      assert.equal(promised.out, plain.out);
      if (spec.every(([k]) => k === 'ok')) assert.equal(plain.sync, true, 'plain marks finish before joinMarks returns');
    });
  }

  test(`mark join (${where}): a plain mark adds no turn; a mixed list waits for the promise before the next mark`, async () => {
    const log = [];
    let release;
    const held = new Promise((r) => { release = r; });
    const r = J([() => { log.push('a'); }, () => { log.push('b'); return held; }, () => { log.push('c'); }]);
    assert.deepEqual(log, ['a', 'b']);
    assert.equal(typeof r.then, 'function');
    await new Promise((x) => setImmediate(x));
    assert.deepEqual(log, ['a', 'b'], 'c waits for b');
    release();
    await r;
    assert.deepEqual(log, ['a', 'b', 'c']);
    assert.equal(J([]), undefined);
  });

  // A mark answers nothing (or a promise of nothing) once it has recorded its change. Any other answer — a flag, a result
  // object, a promise of one — is not an answer the client knows how to read, so it must not authorize a send.
  test(`mark join (${where}): an answer that is not "recorded" is refused, plain and as a promise, and starts no later mark`, async () => {
    for (const value of [true, 1, 'ok', {}, null, { committed: false }]) {
      const log = [];
      assert.throws(() => J([() => value, () => { log.push('next'); }]), (e) => e.name === 'TypeError' && /mark/.test(e.message), String(value));
      await assert.rejects(J([() => Promise.resolve(value), () => { log.push('next'); }]), (e) => e.name === 'TypeError', String(value));
      assert.deepEqual(log, []);
    }
  });
}
