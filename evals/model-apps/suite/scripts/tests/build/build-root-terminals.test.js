'use strict'; // @test area=build layer=root kind=behaviour
// The two terminal continuations of a build (engine/gates/build-ports.js `createTerminalAuthority`) over a real write root: a
// configuration variable's claimed value row sent as one planned POST (C → M), and a protected configuration create's one push
// from inside the managed set opened for it (M → C). What each test pins is that authority comes from the identities the
// authority minted — never from the fields of what it is handed: crossing two live pairs, copying a claimed record or spreading
// a writer performs nothing and spends nothing, and the genuine pairs then perform exactly their own operation.
//
// The managed side is a test double here, on purpose: the managed create context (its claim and its value set) and the
// classifier are composed by the family units, and the authority refuses `not-composed` until they are. The set a protected
// create opens is stood in for by a configuration write scope of the same root; each push and value POST is a real send.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { evidencedRoot, serve } = require('../helpers/write-root-probe.js');
const { tick, signal, arrives } = require('../helpers/arrival.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-terminals';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const DELETE_CODE = 'configuration-protected-removal-unsupported';
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const codeOf = (p) => failure(p).then((e) => (e && e.code) || (e && e.message) || e);

async function org() {
  const server = await serve((s) => (s.method === 'POST' ? { status: 204, headers: { 'odata-entityid': `${server.origin}${s.path}(1)` } } : { status: 200, body: { value: [] } }));
  const posts = (name) => server.seen.filter((s) => s.method === 'POST' && s.path.endsWith(`/${name}`)).map((s) => JSON.parse(s.body.toString()));
  return Object.assign(server, { url: (name) => `${server.origin}/api/data/v9.2/${name}`, posts });
}

// A root, its view, a counting managed context double, and a lease the authority's port is composed over.
function compose(server, { managed = true, store = Object.freeze({ name: 'store' }), bind = true } = {}) {
  const root = evidencedRoot(server.origin, sources());
  root.connect('dataverse');
  const top = root.views();
  const calls = { claim: 0, valueSet: [], epoch: 0 };
  const lease = {
    live: true,
    ready: () => lease.live,
    store: () => store,
    managed,
    context: { claimValue: (token) => { calls.claim += 1; calls.epoch += 1; return { family: 'environmentVariable', key: `key-${token}`, token, epoch: calls.epoch, expected: null }; } },
    valueSet: (cv, args, send) => { calls.valueSet.push(args); return send(cv).then((value) => ({ value, error: null, localError: null, facts: [], checked: args.acceptResult(value) })); },
    open: (fn) => top.withScope(root.run.configurationWrite(), fn),
    openManagedSet: (_op, _args, inner) => top.withScope(root.run.configurationWrite(), inner),
    push: (kind, id) => top.withScope(root.run.configurationWrite(), (cv) => cv.dataverse.post(server.url(`contoso_${kind}`), { id })),
    protectedDriver: (_op, openSet, fn) => openSet({ artifact: { kind: 'customApi', id: 'unused' } }, (g) => fn({ id: 'unused', childIds: {} }, g)),
    plainDriver: (_op, fn) => fn({ id: 'plain-1', childIds: {} }, undefined),
  };
  const authority = createTerminalAuthority({ postValue: (dv, planned) => dv.post(server.url('environmentvariablevalues'), planned.body), deleteCode: DELETE_CODE });
  const classify = Object.freeze({});
  if (bind) authority.bindValueEntrance({ classifierFor: (recorded) => Object.assign(() => classify, { recorded }), acceptValueResult: () => () => true });
  return { root, top, lease, calls, authority, port: () => authority.port(lease) };
}

// A label whose every read is counted: a refused continuation must not read it.
const countedLabel = (text) => {
  const reads = { n: 0 };
  return { reads, opts: { get label() { reads.n += 1; return text; } } };
};
const claimFor = (port, token, body) => port.claimValue(token, { id: `${token}-row`, parentId: `${token}-def`, capture: null, declarationSha256: 'sha' }, { planned: { body }, key: `${token}-value` });

test('C → M: two live claims crossed both ways, and a copied claimed record, are refused unsent with both unspent and their label unread; then each genuine pair sends its own value once', async () => {
  const server = await org();
  try {
    const { calls, port: mk } = compose(server);
    const port = mk();
    const a = await claimFor(port, 'tA', { value: 'A' });
    const b = await claimFor(port, 'tB', { value: 'B' });
    const label = countedLabel('configuration value');
    assert.equal(await codeOf(port.valueWrite(a.claimed, b.terminal, label.opts)), TERMINAL_CODES.REFUSED);
    assert.equal(await codeOf(port.valueWrite(b.claimed, a.terminal, label.opts)), TERMINAL_CODES.REFUSED);
    assert.equal(await codeOf(port.valueWrite({ ...a.claimed }, a.terminal, label.opts)), TERMINAL_CODES.REFUSED, 'a copy with equal fields is not the claimed record');
    assert.equal(await codeOf(port.valueWrite(a.claimed, Object.freeze(Object.create(null)), label.opts)), TERMINAL_CODES.REFUSED, 'nor is an unminted terminal');
    assert.equal(label.reads.n, 0, 'no refused write read its label');
    assert.equal(calls.valueSet.length, 0);
    assert.equal(server.posts('environmentvariablevalues').length, 0);
    const outA = await port.valueWrite(a.claimed, a.terminal, label.opts);
    const outB = await port.valueWrite(b.claimed, b.terminal, label.opts);
    assert.equal(outA.checked && outB.checked, true);
    assert.deepEqual(server.posts('environmentvariablevalues'), [{ value: 'A' }, { value: 'B' }], 'each pair sent its own planned value, once');
    assert.equal(label.reads.n, 2);
    assert.deepEqual(calls.valueSet.map((s) => [s.attempts[0], s.deleteCode, s.label, s.classify.recorded.token]), [[a.claimed, DELETE_CODE, 'configuration value', 'tA'], [b.claimed, DELETE_CODE, 'configuration value', 'tB']]);
    assert.equal(await codeOf(port.valueWrite(a.claimed, a.terminal, label.opts)), TERMINAL_CODES.REFUSED, 'a spent pair performs nothing again');
    assert.equal(server.posts('environmentvariablevalues').length, 2);
  } finally {
    await server.close();
  }
});

test('C → M: a token claimed again leaves its older pair no longer current; a pair of another lease\'s port or a finished lease is refused unspent', async () => {
  const server = await org();
  try {
    const { lease, authority, port: mk } = compose(server);
    const port = mk();
    const first = await claimFor(port, 'tA', { value: 'first' });
    const again = await claimFor(port, 'tA', { value: 'again' });
    assert.equal(await codeOf(port.valueWrite(first.claimed, first.terminal, { label: 'x' })), TERMINAL_CODES.REFUSED);
    const other = authority.port({ ...lease });
    assert.equal(await codeOf(other.valueWrite(again.claimed, again.terminal, { label: 'x' })), TERMINAL_CODES.REFUSED, 'another lease\'s port');
    lease.live = false;
    assert.equal(await codeOf(port.valueWrite(again.claimed, again.terminal, { label: 'x' })), TERMINAL_CODES.LEASE);
    lease.live = true;
    await port.valueWrite(again.claimed, again.terminal, { label: 'x' });
    assert.deepEqual(server.posts('environmentvariablevalues'), [{ value: 'again' }], 'the refused pair was not spent: it sends once its lease is ready');
  } finally {
    await server.close();
  }
});

test('M → C: two live sets for the same kind and id — each writer refuses the other\'s grant, a spread writer refuses its own, and the genuine pairs then push once each', async () => {
  const server = await org();
  try {
    const { lease, port: mk } = compose(server);
    const port = mk();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const got = {};
    const entered = { A: signal(), B: signal() };
    const run = (name) => port.creates.run({ kind: 'customApi', key: 'contoso_api' }, async (_ids, g, w) => { got[name] = { g, w }; entered[name].arrive(); await gate; return name; });
    const both = Promise.all([run('A'), run('B')]);
    await arrives(Promise.all([entered.A.arrived, entered.B.arrived]), both, 'both protected creates');
    const { A, B } = got;
    assert.equal(await codeOf(B.w.push(A.g)), TERMINAL_CODES.REFUSED);
    assert.equal(await codeOf(A.w.push(B.g)), TERMINAL_CODES.REFUSED);
    assert.equal(await codeOf({ ...A.w }.push(A.g)), TERMINAL_CODES.REFUSED, 'a spread copy keeps the function, not the writer');
    assert.equal(await codeOf(A.w.push(undefined)), TERMINAL_CODES.REFUSED, 'a protected writer without its grant');
    const foreign = compose(server).port();
    let foreignGrant;
    await foreign.creates.run({ kind: 'customApi', key: 'contoso_api' }, async (_ids, g) => { foreignGrant = g; });
    assert.equal(await codeOf(A.w.push(foreignGrant)), TERMINAL_CODES.REFUSED, 'a grant of another root');
    assert.equal(server.posts('contoso_customApi').length, 0, 'nothing was pushed, nothing spent');
    await A.w.push(A.g);
    await B.w.push(B.g);
    assert.equal(server.posts('contoso_customApi').length, 2);
    assert.equal(await codeOf(A.w.push(A.g)), TERMINAL_CODES.REFUSED, 'a spent pair');
    const late = {};
    await port.creates.run({ kind: 'customApi', key: 'contoso_late' }, async (_ids, g, w) => { late.g = g; late.w = w; });
    assert.equal(await codeOf(late.w.push(late.g)), TERMINAL_CODES.REFUSED, 'an unspent pair whose set has ended');
    assert.equal(server.posts('contoso_customApi').length, 2);
    const ids = new Set(server.seen.filter((s) => s.method === 'POST').map((s) => s.url));
    assert.equal(ids.size, 1, 'both pushes went to the fixed target');
    release();
    assert.deepEqual((await both).map((o) => o.result), ['A', 'B']);
    lease.live = false;
    assert.equal(await codeOf(port.creates.run({ kind: 'customApi', key: 'k' }, async () => 'ran')), TERMINAL_CODES.LEASE);
  } finally {
    await server.close();
  }
});

test('not composed: before the value entrance is bound a claim is refused with zero store calls and zero sends; it binds once per root', async () => {
  const server = await org();
  try {
    const { calls, authority, port: mk } = compose(server, { bind: false });
    assert.equal(await codeOf(claimFor(mk(), 'tA', { value: 'A' })), TERMINAL_CODES.NOT_COMPOSED);
    assert.equal(calls.claim, 0);
    assert.equal(server.seen.length, 0);
    const bound = { classifierFor: () => () => null, acceptValueResult: () => () => true };
    authority.bindValueEntrance(bound);
    assert.throws(() => authority.bindValueEntrance(bound), (e) => e.code === TERMINAL_CODES.REFUSED);
  } finally {
    await server.close();
  }
});

test('managed ⇒ bound protected writer or refusal: a protected-eligible build without its latched store stops, never falling to a plain push; a plain build pushes without a grant and refuses one', async () => {
  const server = await org();
  try {
    const missing = compose(server, { store: null });
    let ran = 0;
    assert.equal(await codeOf(missing.port().creates.run({ kind: 'customApi', key: 'k' }, async () => { ran += 1; })), TERMINAL_CODES.STORE_MISSING);
    assert.equal(await codeOf(claimFor(missing.port(), 'tA', { value: 'A' })), TERMINAL_CODES.STORE_MISSING);
    assert.equal(ran, 0);
    assert.equal(missing.calls.claim, 0);
    const plain = compose(server, { managed: false }).port();
    let protectedGrant;
    await compose(server).port().creates.run({ kind: 'customApi', key: 'k' }, async (_ids, g) => { protectedGrant = g; });
    const out = await plain.creates.run({ kind: 'customApi', key: 'k' }, async (ids, g, w) => {
      assert.equal(g, undefined);
      const withGrant = await codeOf(w.push(protectedGrant));
      await w.push(undefined);
      return [ids.id, withGrant, await codeOf(w.push(undefined))];
    });
    assert.deepEqual(out.result, ['plain-1', TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED]);
    assert.deepEqual(server.posts('contoso_customApi'), [{ id: 'plain-1' }]);
  } finally {
    await server.close();
  }
});

test('M → C: a second openSet while the first set is still opening is refused before the opener is asked; the set keeps its first target', async () => {
  const server = await org();
  try {
    const { lease, port: mk } = compose(server);
    let opened = 0;
    let enter;
    const entry = new Promise((resolve) => { enter = resolve; });
    lease.openManagedSet = (_op, _args, inner) => { opened += 1; return entry.then(() => lease.open(inner)); };
    let second = null;
    lease.protectedDriver = (_op, openSet, fn) => {
      const first = openSet({ artifact: { kind: 'customApi', id: 'first' } }, (g) => fn({ id: 'first', childIds: {} }, g));
      second = codeOf(openSet({ artifact: { kind: 'customApi', id: 'second' } }, (g) => fn({ id: 'second', childIds: {} }, g)));
      enter();
      return first;
    };
    const out = await mk().creates.run({ kind: 'customApi', key: 'contoso_api' }, async (ids, g, w) => { await w.push(g); return ids.id; });
    assert.equal(opened, 1, 'the opener was asked once');
    assert.equal(await second, TERMINAL_CODES.REFUSED);
    assert.equal(out.result, 'first');
    assert.deepEqual(server.posts('contoso_customApi'), [{ id: 'first' }], 'the push went to the first set\'s target');
  } finally {
    await server.close();
  }
});

test('M → C: an openSet re-entered from the first one\'s own artifact getter is refused — the set is reserved before the caller\'s arguments are read; the opener is asked once', async () => {
  const server = await org();
  try {
    const { lease, port: mk } = compose(server);
    let opened = 0;
    const open = lease.openManagedSet;
    lease.openManagedSet = (op, args, inner) => { opened += 1; return open.call(lease, op, args, inner); };
    let inner = null;
    lease.protectedDriver = (_op, openSet, fn) => {
      let entered = false;
      const args = {
        get artifact() {
          if (!entered) { entered = true; inner = codeOf(openSet({ artifact: { kind: 'customApi', id: 'inner' } }, (g) => fn({ id: 'inner', childIds: {} }, g))); }
          return { kind: 'customApi', id: 'first' };
        },
      };
      return openSet(args, (g) => fn({ id: 'first', childIds: {} }, g));
    };
    const out = await mk().creates.run({ kind: 'customApi', key: 'contoso_api' }, async (ids, g, w) => { await w.push(g); return ids.id; });
    assert.equal(await inner, TERMINAL_CODES.REFUSED);
    assert.equal(opened, 1, 'the opener was asked once');
    assert.equal(out.result, 'first');
    assert.deepEqual(server.posts('contoso_customApi'), [{ id: 'first' }]);
  } finally {
    await server.close();
  }
});
test('M → C: a push is handed to its scope while the lease is still ready — a cancel right after the call cannot reach a push entered later', async () => {
  const server = await org();
  try {
    const { lease, port: mk } = compose(server);
    const entries = [];
    const push = lease.push;
    lease.push = (kind, id) => { entries.push({ ready: lease.ready() }); return push(kind, id); };
    await mk().creates.run({ kind: 'customApi', key: 'contoso_api' }, async (_ids, g, w) => {
      const pushed = w.push(g);
      lease.live = false;
      const seen = entries.slice();
      lease.live = true;
      await pushed;
      assert.deepEqual(seen, [{ ready: true }], 'the push was entered by the call itself');
    });
    assert.equal(server.posts('contoso_customApi').length, 1);
  } finally {
    await server.close();
  }
});

test('C → M: the authority keeps no claim of a retired lease — claims spent on N leases that are then dropped are all collected', async () => {
  require('node:v8').setFlagsFromString('--expose_gc');
  const gc = require('node:vm').runInNewContext('gc');
  const server = await org();
  try {
    const { lease: base, authority } = compose(server);
    // Each lease lives in a call of its own, so nothing of it stays in this test's frame.
    const spend = async (i) => {
      // A lease of its own, whose value set keeps nothing of what it is handed.
      const lease = { ...base, valueSet: (cv, args, send) => send(cv).then((value) => ({ value, checked: args.acceptResult(value) })) };
      const port = authority.port(lease);
      const pair = await claimFor(port, `t${i}`, { value: String(i) });
      await port.valueWrite(pair.claimed, pair.terminal, { label: 'x' });
      return new WeakRef(pair.claimed);
    };
    const refs = [];
    for (let i = 0; i < 8; i += 1) refs.push(await spend(i));
    assert.equal(server.posts('environmentvariablevalues').length, 8);
    for (let n = 0; n < 3; n += 1) { await tick(); gc(); }
    assert.deepEqual(refs.map((r) => r.deref() === undefined), refs.map(() => true), 'every claimed record was collected');
  } finally {
    await server.close();
  }
});

test('C → M: the authority keeps no claim of a retired lease — claims never spent, on N leases that are then dropped, are all collected', async () => {
  require('node:v8').setFlagsFromString('--expose_gc');
  const gc = require('node:vm').runInNewContext('gc');
  const server = await org();
  try {
    const { lease: base, authority } = compose(server);
    const claimOnly = async (i) => {
      const lease = { ...base };
      const pair = await claimFor(authority.port(lease), `u${i}`, { value: String(i) });
      return [new WeakRef(lease), new WeakRef(pair.claimed)];
    };
    const refs = [];
    for (let i = 0; i < 8; i += 1) refs.push(...(await claimOnly(i)));
    assert.equal(server.posts('environmentvariablevalues').length, 0, 'nothing was spent');
    for (let n = 0; n < 3; n += 1) { await tick(); gc(); }
    assert.deepEqual(refs.map((r) => r.deref() === undefined), refs.map(() => true), 'every dropped lease and its claimed records were collected');
  } finally {
    await server.close();
  }
});
test('the value entrance binds once even when its binding re-enters: a getter that binds again is refused, the first binding is the one used; a binding that throws binds nothing', async () => {
  const server = await org();
  try {
    const { authority, calls, port: mk } = compose(server, { bind: false });
    assert.throws(() => authority.bindValueEntrance({ get classifierFor() { throw Object.assign(new Error('unreadable'), { code: 'binding-failed' }); }, acceptValueResult: () => () => true }), (e) => e.code === 'binding-failed');
    const inner = [];
    const outer = { classifierFor: () => () => 'outer', acceptValueResult: () => () => true };
    authority.bindValueEntrance({
      get classifierFor() {
        try {
          authority.bindValueEntrance({ classifierFor: () => () => 'inner', acceptValueResult: () => () => false });
          inner.push('bound');
        } catch (e) {
          inner.push(e.code);
        }
        return outer.classifierFor;
      },
      acceptValueResult: outer.acceptValueResult,
    });
    assert.deepEqual(inner, [TERMINAL_CODES.REFUSED], 'the re-entrant binding was refused, and the binding read once');
    const port = mk();
    const pair = await claimFor(port, 'tA', { value: 'A' });
    const out = await port.valueWrite(pair.claimed, pair.terminal, { label: 'x' });
    assert.equal(calls.valueSet[0].classify(), 'outer');
    assert.equal(out.checked, true);
  } finally {
    await server.close();
  }
});

test('a caller getter that ends the lease while claimValue reads it is caught by a re-check, and one creates.run is handed is refused unrun: the owner\'s context and driver are not asked; a throwing label answers a rejected promise, nothing sent', async () => {
  const server = await org();
  try {
    const { lease, calls, port: mk } = compose(server);
    const port = mk();
    const claim = { get id() { lease.live = false; return 'row'; }, parentId: 'def', capture: null, declarationSha256: 'sha' };
    assert.equal(await codeOf(port.claimValue('tA', claim, { planned: { body: {} }, key: 'k' })), TERMINAL_CODES.LEASE);
    assert.equal(calls.claim, 0, 'the managed context was not asked');
    lease.live = true;
    const a = await claimFor(port, 'tB', { value: 'B' });
    let answer;
    assert.doesNotThrow(() => { answer = port.valueWrite(a.claimed, a.terminal, { get label() { throw new Error('label getter threw'); } }); });
    assert.equal((await failure(answer)).message, 'label getter threw');
    assert.equal(calls.valueSet.length, 0);

    const plain = compose(server, { managed: false });
    let drove = 0;
    const driver = plain.lease.plainDriver;
    plain.lease.plainDriver = (op, fn) => { drove += 1; return driver(op, fn); };
    const desc = { get kind() { plain.lease.live = false; return 'customApi'; }, key: 'k' };
    assert.equal(await codeOf(plain.port().creates.run(desc, () => 'never')), TERMINAL_CODES.REFUSED);
    assert.equal(plain.lease.live, true, 'the getter was not run');
    assert.equal(drove, 0, 'the plain driver was not asked');
    assert.equal(server.seen.filter((s) => s.method === 'POST').length, 0);
  } finally {
    await server.close();
  }
});