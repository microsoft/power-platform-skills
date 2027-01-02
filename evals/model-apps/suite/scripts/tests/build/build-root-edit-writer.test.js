'use strict'; // @test area=build layer=root kind=behaviour
// The edit terminal of the configuration port (engine/gates/edit-writer.js, composed by build-ports.js
// `createTerminalAuthority`) over a real write root. An edit push is a push — a push of a row the server lacks creates it — so
// the writer is fixed to one row nobody may push twice, and a row nothing proves exists is refused before anything is sent.
// A child created inside an edit pushes nothing of its own: the parent's edit push carries it, and the child settles as that
// push ended. Each push and each existence GET here is a real send to a loopback server.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createEditTerminals } = require('../../../../../../plugins/model-apps/engine/gates/edit-writer.js');
const { leaseParent, isLeaseParent } = require('../../../../../../plugins/model-apps/engine/gates/build-operations.js');
const { evidencedRoot, serve } = require('../helpers/write-root-probe.js');
const { createTerminalOpener } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { createRowProof } = require('../../../../../../plugins/model-apps/engine/build/row-proof.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-edit-writer';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const codeOf = (p) => failure(p).then((e) => (e && e.code) || (e && e.message) || e);
const RULE = 'a1a1a1a1-0000-4000-8000-000000000001';
const GONE = 'a1a1a1a1-0000-4000-8000-0000000000ff';

async function org() {
  const server = await serve((s) => {
    if (s.method === 'GET') return s.path.includes(GONE) ? { status: 404, body: { error: { code: '0x80040217' } } } : { status: 200, body: { id: RULE } };
    return { status: 204, headers: { 'odata-entityid': `${server.origin}${s.path}(1)` } };
  });
  const pushes = () => server.seen.filter((s) => s.method === 'POST').map((s) => s.path.split('/').pop());
  const gets = () => server.seen.filter((s) => s.method === 'GET').length;
  return Object.assign(server, { url: (name) => `${server.origin}/api/data/v9.2/${name}`, pushes, gets });
}

// A lease double over one root: its push and its row read are real sends; `seen` preseeds rows read before, and every later read
// is recorded by the root's own row proof (engine/build/row-proof.js), over a real exact GET. `calls`
// keeps each push's arguments and `children` each set's child in the order the sets opened. A `strict` push refuses, unsent, a
// push whose parent is neither a parent token of this lease nor a live set's child, as the build root's lease does: with no
// parent, or another's, it cannot tell under which scope to send. `authority` lets two leases share one authority, as a root's do.
function compose(server, { managed = false, seen = [], lost = false, strict = false, authority = null } = {}) {
  const root = evidencedRoot(server.origin, sources());
  root.connect('dataverse');
  const top = root.views();
  const scope = (fn) => top.withScope(root.run.configurationWrite(), fn);
  const calls = [];
  const children = [];
  const open = new Set();
  const lease = {
    live: true,
    ready: () => lease.live,
    store: () => Object.freeze({ name: 'store' }),
    managed,
    context: { claimValue: () => { throw new Error('no claim in these tests'); } },
    open: scope,
    openManagedSet: (_op, _args, inner) => scope(async (cv) => { children.push(cv); open.add(cv); try { return await inner(cv); } finally { open.delete(cv); } }),
    push: (kind, id, ...parent) => {
      calls.push([kind, id, ...parent]);
      if (strict && !isLeaseParent(parent[0], lease.ready) && !open.has(parent[0])) return Promise.reject(Object.defineProperty(new Error('a push with no parent'), GATE_REFUSAL, { value: Object.freeze({ sentBefore: 0 }) }));
      return scope((cv) => cv.dataverse.post(server.url(`contoso_${kind}(${id})`), {})).then(() => { if (lost) throw new Error('the answer was lost'); });
    },
    protectedDriver: (_op, openSet, fn) => openSet({ artifact: { kind: 'duplicateRuleCondition', id: 'c1' } }, (g) => fn({ id: 'c1', childIds: {} }, g)),
    plainDriver: (_op, fn) => fn({ id: 'c1', childIds: {} }, undefined),
    rowSeen: (kind, id) => seen.includes(id) || proof.rowSeen(kind, id),
    readRow: (kind, id) => proof.readRow(kind, id),
  };
  const proof = createRowProof({
    ready: lease.ready,
    read: (kind, id) => scope((cv) => cv.dataverse.get(server.url(`contoso_${kind}(${id})`))).then((answer) => {
      const status = answer && answer.status;
      return status >= 200 && status <= 299 ? 'present' : status === 404 ? 'absent' : 'unknown';
    }),
  });
  const terminal = authority || createTerminalAuthority({ postValue: () => Promise.reject(new Error('unused')), deleteCode: 'unused' });
  return { lease, port: terminal.port(lease), calls, children };
}
const rule = { kind: 'duplicateRule', key: 'contoso_rule', id: RULE };
const child = { kind: 'duplicateRuleCondition', key: 'contoso_rule|c1', identity: { parentId: RULE.toUpperCase() } };

test('an edit writer pushes its row once: a second push is refused edit-writer-spent and a spread copy is refused, both unsent and marked as sending nothing', async () => {
  const server = await org();
  try {
    const { port } = compose(server, { seen: [RULE] });
    const out = await port.edits.run(rule, async (w, g) => {
      assert.equal(g, undefined, 'no set encloses a plain edit');
      const copy = await failure({ ...w }.push(undefined));
      await w.push(undefined);
      const second = await failure(w.push(undefined));
      return [copy, second];
    });
    const [copy, second] = out.result;
    assert.equal(copy.code, TERMINAL_CODES.REFUSED, 'a spread copy keeps the function, not the writer');
    assert.equal(second.code, TERMINAL_CODES.SPENT);
    for (const e of [copy, second]) assert.deepEqual(e[GATE_REFUSAL], { sentBefore: 0 });
    assert.deepEqual(server.pushes(), [`contoso_duplicateRule(${RULE})`], 'exactly one push, to the fixed row');
    assert.equal(server.gets(), 0, 'a row this root read in this attempt is proven without a GET');
  } finally {
    await server.close();
  }
});

test('a plain edit writer given a grant is refused unsent; a writer used after its edit ended is refused', async () => {
  const server = await org();
  try {
    const managed = compose(server, { managed: true });
    let grant;
    await managed.port.creates.run({ kind: 'duplicateRuleCondition', key: 'k' }, async (_ids, g) => { grant = g; });
    const { port } = compose(server, { seen: [RULE] });
    let kept;
    const out = await port.edits.run(rule, async (w) => { kept = w; return codeOf(w.push(grant)); });
    assert.equal(out.result, TERMINAL_CODES.REFUSED);
    assert.equal(await codeOf(kept.push(undefined)), TERMINAL_CODES.REFUSED, 'the writer ended with its edit');
    assert.deepEqual(server.pushes(), []);
  } finally {
    await server.close();
  }
});

test('a row with no read on record is proven by ONE keyed GET before the work runs; a 404 refuses target-absent with zero pushes and the work never run', async () => {
  const server = await org();
  try {
    const { port } = compose(server);
    let ran = 0;
    const absent = await failure(port.edits.run({ ...rule, id: GONE }, async () => { ran += 1; }));
    assert.equal(absent.code, TERMINAL_CODES.ABSENT);
    assert.deepEqual(absent[GATE_REFUSAL], { sentBefore: 0 });
    assert.equal(ran, 0);
    assert.equal(server.gets(), 1);
    await port.edits.run(rule, (w) => w.push(undefined));
    await port.edits.run(rule, (w) => w.push(undefined));
    assert.equal(server.gets(), 2, 'one GET proved the row for both of its edits');
    assert.deepEqual(server.pushes(), [`contoso_duplicateRule(${RULE})`, `contoso_duplicateRule(${RULE})`]);
    assert.equal(await codeOf(port.edits.run({ ...rule, id: undefined }, async () => { ran += 1; })), TERMINAL_CODES.ABSENT);
    assert.equal(ran, 0);
  } finally {
    await server.close();
  }
});

test('a child created inside its parent\'s edit settles as the edit push ended: done, refused unsent → nothing, lost → unknown; an uncovered unpushed child settles nothing', async () => {
  const server = await org();
  try {
    const plain = compose(server, { seen: [RULE] });
    const settle = (port, push) => port.creates.run(child, () => port.edits.run(rule, push));
    assert.equal((await settle(plain.port, (w) => w.push(undefined))).settled, 'done');
    assert.equal((await settle(plain.port, async () => 'never pushed')).settled, 'nothing');
    const refused = await failure(settle(plain.port, (w) => ({ ...w }).push(undefined)));
    assert.equal(refused.code, TERMINAL_CODES.REFUSED);
    let answer;
    await plain.port.creates.run(child, () => plain.port.edits.run(rule, (w) => failure({ ...w }.push(undefined)))).then((a) => { answer = a; });
    assert.equal(answer.settled, 'nothing', 'its covering push was refused before sending');
    const lost = compose(server, { seen: [RULE], lost: true });
    await lost.port.creates.run(child, () => lost.port.edits.run(rule, (w) => failure(w.push(undefined)))).then((a) => { answer = a; });
    assert.equal(answer.settled, 'unknown');
    assert.equal((await plain.port.creates.run(child, async () => 'no push')).settled, 'nothing');
    const other = await plain.port.creates.run({ ...child, identity: { parentId: 'another-row' } }, () => plain.port.edits.run(rule, (w) => w.push(undefined)));
    assert.equal(other.settled, 'nothing', 'an edit of another row covers nothing');
    let own;
    await plain.port.creates.run(child, (_ids, _g, w) => plain.port.edits.run(rule, async (e) => { own = await codeOf(w.push(undefined)); return e.push(undefined); }));
    assert.equal(own, TERMINAL_CODES.REFUSED, 'a covered child\'s own writer is spent: the row\'s one push is the edit\'s');
  } finally {
    await server.close();
  }
});

test('an edit inside a protected child\'s set is protected: it is handed that set\'s grant, refuses none or a foreign one, and pushes once with it', async () => {
  const server = await org();
  try {
    const { port } = compose(server, { managed: true, seen: [RULE] });
    const foreign = compose(server, { managed: true }).port;
    let foreignGrant;
    await foreign.creates.run(child, async (_ids, g) => { foreignGrant = g; });
    let inner;
    const answer = await port.creates.run(child, async (_ids, g) => port.edits.run(rule, async (w, handed) => {
      inner = { same: handed === g, none: await codeOf(w.push(undefined)), foreign: await codeOf(w.push(foreignGrant)) };
      return w.push(handed);
    }));
    assert.deepEqual(inner, { same: true, none: TERMINAL_CODES.REFUSED, foreign: TERMINAL_CODES.REFUSED });
    assert.equal(answer.settled, 'done');
    assert.deepEqual(server.pushes(), [`contoso_duplicateRule(${RULE})`]);
  } finally {
    await server.close();
  }
});

test('an edit is refused on a lease that is not ready, before any GET or push', async () => {
  const server = await org();
  try {
    const { lease, port } = compose(server);
    lease.live = false;
    assert.equal(await codeOf(port.edits.run(rule, async () => 'ran')), TERMINAL_CODES.LEASE);
    assert.equal(server.seen.length, 0);
  } finally {
    await server.close();
  }
});

test('a push the lease refused before sending settles its creation and the children its edit covers as nothing; one refused after a send, or unmarked, as unknown', async () => {
  const server = await org();
  try {
    const refusedWith = (mark) => {
      const { lease, port } = compose(server, { seen: [RULE] });
      lease.push = () => Promise.reject(mark === undefined ? new Error('refused') : Object.defineProperty(new Error('refused'), GATE_REFUSAL, { value: Object.freeze({ sentBefore: mark }) }));
      return port;
    };
    const settled = async (port, work) => { let answer; await port.creates.run(child, work).then((a) => { answer = a; }); return answer.settled; };
    const covered = (port) => settled(port, () => port.edits.run(rule, (w) => failure(w.push(undefined))));
    const own = (port) => settled(port, (_ids, g, w) => failure(w.push(g)));
    assert.deepEqual([await covered(refusedWith(0)), await own(refusedWith(0))], ['nothing', 'nothing'], 'refused before anything was sent');
    assert.deepEqual([await covered(refusedWith(1)), await own(refusedWith(1))], ['unknown', 'unknown'], 'refused after an earlier send');
    assert.deepEqual([await covered(refusedWith(undefined)), await own(refusedWith(undefined))], ['unknown', 'unknown'], 'nothing says what was sent');
    assert.deepEqual(server.pushes(), []);
  } finally {
    await server.close();
  }
});

test('a lease that lacks a member the route calls refuses that route before anything is entered, read or sent, marked as sending nothing', async () => {
  const server = await org();
  try {
    const cases = [[false, 'push'], [false, 'plainDriver'], [true, 'push'], [true, 'protectedDriver'], [true, 'openManagedSet']];
    for (const [managed, member] of cases) {
      const { lease, port } = compose(server, { managed });
      delete lease[member];
      let ran = 0;
      const error = await failure(port.creates.run(child, async () => { ran += 1; }));
      assert.deepEqual([error.code, error[GATE_REFUSAL], ran], [TERMINAL_CODES.NOT_COMPOSED, { sentBefore: 0 }, 0], `${managed ? 'protected' : 'plain'} create without ${member}`);
    }
    const { lease, port } = compose(server);
    delete lease.push;
    let ran = 0;
    const error = await failure(port.edits.run(rule, async () => { ran += 1; }));
    assert.deepEqual([error.code, error[GATE_REFUSAL], ran], [TERMINAL_CODES.NOT_COMPOSED, { sentBefore: 0 }, 0], 'an edit without push');
    assert.equal(server.seen.length, 0, 'not even the existence GET');
  } finally {
    await server.close();
  }
});

test('an edit names its row\'s kind; a failed existence read is refused like a missing row and keeps its status as the cause', async () => {
  const server = await org();
  try {
    const { port } = compose(server);
    let ran = 0;
    assert.equal(await codeOf(port.edits.run({ ...rule, kind: undefined }, async () => { ran += 1; })), TERMINAL_CODES.ABSENT);
    assert.equal(server.seen.length, 0, 'no GET for a target without a kind');
    const { lease, port: failing } = compose(server);
    lease.readRow = async () => ({ status: 500 });
    const error = await failure(failing.edits.run(rule, async () => { ran += 1; }));
    assert.deepEqual([error.code, error.cause, error[GATE_REFUSAL], ran], [TERMINAL_CODES.ABSENT, { status: 500 }, { sentBefore: 0 }, 0]);
  } finally {
    await server.close();
  }
});

// A lease's row proof is one of the members its opener requires: a lease that offers none is a wiring error at open, never an edit
// left to fail on a missing member. A proof that proves nothing (no row recorded, its exact read answering not-found) refuses the
// edit as unproven before its work runs or anything is sent.
test('an edit through a lease\'s terminal opener: a lease offering no row proof cannot be opened; one whose proof proves nothing is refused target-absent before its work runs or anything is sent', async () => {
  const server = await org();
  try {
    const { lease } = compose(server, { seen: [RULE] });
    const authority = createTerminalAuthority({ postValue: () => Promise.reject(new Error('unused')), deleteCode: 'unused' });
    const opener = () => createTerminalOpener({ port: authority.port, ready: lease.ready, store: lease.store, managed: false, context: lease.context });
    const { open, openManagedSet, push, protectedDriver, plainDriver } = lease;
    const members = { valueSet: () => Promise.reject(new Error('unused')), open, openManagedSet, push, protectedDriver, plainDriver };
    assert.throws(() => opener().open(members), (e) => e.code === TERMINAL_CODES.NOT_COMPOSED && /no 'rowSeen'/.test(e.message));
    const port = opener().open({ ...members, rowSeen: () => false, readRow: async () => ({ status: 404 }) });
    let ran = 0;
    const error = await failure(port.edits.run(rule, async () => { ran += 1; }));
    assert.deepEqual([error.code, error[GATE_REFUSAL], error.cause, ran], [TERMINAL_CODES.ABSENT, { sentBefore: 0 }, { status: 404 }, 0], 'refused as unproven, carrying the not-found answer');
    assert.equal(server.seen.length, 0);
  } finally {
    await server.close();
  }
});

const OTHER = 'a1a1a1a1-0000-4000-8000-000000000002';
const otherRule = { kind: 'duplicateRule', key: 'contoso_other', id: OTHER };

// A push that states no parent could be sent under the wrong scope, so the build root's lease refuses one; the parent is the edit
// writer's to state, never its caller's.
test('an edit push always states its parent: a plain edit a parent token of its own lease, an edit covering a managed child that child\'s live set child, each of two live sets its own', async () => {
  const server = await org();
  try {
    const plain = compose(server, { seen: [RULE] });
    const elsewhere = compose(server, { seen: [RULE] });
    await plain.port.edits.run(rule, (w) => w.push(undefined));
    await plain.port.creates.run(child, () => plain.port.edits.run(rule, (w) => w.push(undefined)));
    assert.deepEqual(plain.calls.map((c) => [c.length, c[0], c[1]]), [[3, 'duplicateRule', RULE], [3, 'duplicateRule', RULE]], 'a plain edit, and one covering a plain child');
    for (const [, , token] of plain.calls) {
      assert.equal(isLeaseParent(token, plain.lease.ready), true, 'a parent token of the edit\'s own lease');
      assert.equal(isLeaseParent(token, elsewhere.lease.ready), false, 'never one another lease accepts');
    }
    // A managed child of the rule created, then the rule edited in the same lease: the edit covers the child and pushes under the
    // child's set.
    const managed = compose(server, { managed: true, seen: [RULE, OTHER] });
    await managed.port.creates.run(child, () => managed.port.edits.run(rule, (w, g) => w.push(g)));
    assert.equal(managed.calls[0][2], managed.children[0], 'the set\'s own live child');
    // An outer set (a child of the rule) and an inner one (a child of another rule) live at once: each edit pushes under the set it
    // covers, not under the innermost one.
    await managed.port.creates.run(child, () => managed.port.creates.run({ ...child, key: 'contoso_other|c1', identity: { parentId: OTHER } }, async () => {
      await managed.port.edits.run(otherRule, (w, g) => w.push(g));
      await managed.port.edits.run(rule, (w, g) => w.push(g));
    }));
    const [, outer, inner] = managed.children;
    assert.notEqual(outer, inner);
    assert.deepEqual(managed.calls.slice(1).map((c) => [c.length, c[1], c[2]]), [[3, OTHER, inner], [3, RULE, outer]]);
    assert.equal(server.pushes().length, 5);
  } finally {
    await server.close();
  }
});

test('a lease that refuses a push stating no parent sends every edit push: plain, covering a plain child, and in a managed set; the parent dropped, nothing is sent', async () => {
  const server = await org();
  try {
    const plain = compose(server, { strict: true, seen: [RULE] });
    const managed = compose(server, { strict: true, managed: true, seen: [RULE] });
    await plain.port.edits.run(rule, (w) => w.push(undefined));
    const covered = await plain.port.creates.run(child, () => plain.port.edits.run(rule, (w) => w.push(undefined)));
    const inSet = await managed.port.creates.run(child, () => managed.port.edits.run(rule, (w, g) => w.push(g)));
    assert.deepEqual([covered.settled, inSet.settled], ['done', 'done']);
    assert.equal(server.pushes().length, 3);
    const dropped = await failure(plain.lease.push('duplicateRule', RULE));
    assert.deepEqual(dropped[GATE_REFUSAL], { sentBefore: 0 });
    assert.equal(server.pushes().length, 3, 'a push with its parent dropped sends nothing');
  } finally {
    await server.close();
  }
});

// The edit terminals alone, around the real parent minter with a count, so a refused push is seen to mint no parent and to read
// no set's child. A managed child's set counts the reads of its child.
function terminals(parts) {
  const refusal = (code, message) => Object.assign(new Error(message), { code });
  const grants = new WeakMap();
  const minted = [];
  const sent = [];
  const reads = [];
  const edits = createEditTerminals({
    refusal, refused: (what) => refusal(TERMINAL_CODES.REFUSED, `${what} was refused`), grants, leaseCode: TERMINAL_CODES.LEASE,
    composeCode: TERMINAL_CODES.NOT_COMPOSED, leaseParent: (lease) => { minted.push(lease); return leaseParent(lease); }, ...parts,
  });
  const lease = { live: true, ready: () => lease.live, push: (...args) => { sent.push(args); return Promise.resolve(); }, protectedDriver() {}, openManagedSet() {}, plainDriver() {}, rowSeen: () => true };
  const managedChild = () => {
    const grant = Object.freeze(Object.create(null));
    const set = Object.defineProperty({ live: true, used: false, grant }, 'child', { get: () => { reads.push(set); return grant; } });
    grants.set(grant, set);
    edits.enter({ lease, mode: 'protected', kind: 'duplicateRuleCondition', set, live: true, used: false }, RULE);
    return { set, grant };
  };
  return { edits, port: edits.port(lease), lease, minted, sent, reads, managedChild };
}

test('a refused edit push mints no parent and reads no set child, and is refused unsent as before: spent, a foreign grant, a set no longer live, a lease not ready', async () => {
  const t = terminals();
  const refusals = [];
  const refused = async (p) => { const e = await failure(p); refusals.push([e.code, e[GATE_REFUSAL]]); };
  await t.port.run(rule, async (w) => { await w.push(undefined); await refused(w.push(undefined)); });
  assert.deepEqual([t.minted, t.sent.length], [[t.lease], 1], 'one parent minted, for the push sent, for the edit\'s own lease');
  const { grant: foreign } = terminals().managedChild();
  await t.port.run(rule, (w) => refused(w.push(foreign)));
  const { set } = t.managedChild();
  await t.port.run(rule, (w, g) => { set.live = false; return refused(w.push(g)); });
  t.managedChild();
  await t.port.run(rule, (w, g) => { t.lease.live = false; return refused(w.push(g)); });
  const unsentMark = { sentBefore: 0 };
  assert.deepEqual(refusals, [[TERMINAL_CODES.SPENT, unsentMark], [TERMINAL_CODES.REFUSED, unsentMark], [TERMINAL_CODES.REFUSED, unsentMark], [TERMINAL_CODES.LEASE, unsentMark]]);
  assert.deepEqual([t.minted.length, t.reads.length, t.sent.length], [1, 0, 1]);
  const live = terminals();
  const { grant } = live.managedChild();
  await live.port.run(rule, (w, g) => w.push(g));
  assert.deepEqual([live.sent, live.reads.length, live.minted.length], [[['duplicateRule', RULE, grant]], 1, 0], 'a live set\'s child read once, no lease token minted');
});

test('edit terminals composed without a parent minter refuse every edit unsent, before its row is read or its work runs', async () => {
  for (const minter of [undefined, 'a minter']) {
    const t = terminals({ leaseParent: minter });
    let ran = 0;
    let readRows = 0;
    t.lease.rowSeen = undefined;
    t.lease.readRow = async () => { readRows += 1; return { status: 200 }; };
    const error = await failure(t.port.run(rule, async () => { ran += 1; }));
    assert.deepEqual([error.code, error[GATE_REFUSAL], ran, readRows, t.sent.length], [TERMINAL_CODES.NOT_COMPOSED, { sentBefore: 0 }, 0, 0, 0], String(minter));
  }
});

test('two leases of one authority each push under a parent token of their own, new for each push', async () => {
  const server = await org();
  try {
    const authority = createTerminalAuthority({ postValue: () => Promise.reject(new Error('unused')), deleteCode: 'unused' });
    const a = compose(server, { seen: [RULE], authority });
    const b = compose(server, { seen: [RULE], authority });
    await a.port.edits.run(rule, (w) => w.push(undefined));
    await b.port.edits.run(rule, (w) => w.push(undefined));
    await a.port.edits.run(rule, (w) => w.push(undefined));
    const [[, , first], [, , again]] = a.calls;
    const [[, , other]] = b.calls;
    assert.deepEqual([isLeaseParent(first, a.lease.ready), isLeaseParent(again, a.lease.ready), isLeaseParent(other, b.lease.ready)], [true, true, true]);
    assert.deepEqual([isLeaseParent(first, b.lease.ready), isLeaseParent(other, a.lease.ready)], [false, false], 'never accepted for the other lease');
    assert.notEqual(first, again, 'a token is minted for each push: match it by isLeaseParent, not by identity');
  } finally {
    await server.close();
  }
});

// Only coverage puts an edit in a set: an edit inside a live protected set that covers none of its creations is a plain edit.
test('an edit inside a live protected set that covers none of its creations is plain: handed no grant, it pushes under its lease\'s token', async () => {
  const server = await org();
  try {
    const { lease, port, calls, children } = compose(server, { managed: true, strict: true, seen: [OTHER] });
    let handed = 'unset';
    await port.creates.run(child, () => port.edits.run(otherRule, (w, g) => { handed = g; return w.push(g); }));
    assert.equal(handed, undefined);
    assert.equal(children.length, 1, 'the set was live around the edit');
    assert.deepEqual([calls.length, calls[0][1], isLeaseParent(calls[0][2], lease.ready)], [1, OTHER, true]);
  } finally {
    await server.close();
  }
});

// A managed child is pushed only under its own set's scope. Its set never opened, or ended, means there is no scope it may be
// sent under, so the edit that covers it is refused; it must not fall back to the lease token as a plain child's edit does.
test('an edit covering a managed child whose set never opened or has ended is refused unsent, the writer not spent and the child settling nothing; a covered plain child still pushes under the lease token', async () => {
  const server = await org();
  try {
    const ids = { id: 'c1', childIds: {} };
    const drivers = {
      'no set': (_op, _openSet, fn) => fn(ids, undefined),
      'an ended set': async (_op, openSet, fn) => { await openSet({ artifact: { kind: 'duplicateRuleCondition', id: 'c1' } }, async () => {}); return fn(ids, undefined); },
    };
    for (const [name, driver] of Object.entries(drivers)) {
      const { lease, port, calls } = compose(server, { managed: true, strict: true, seen: [RULE] });
      lease.protectedDriver = driver;
      const answer = await port.creates.run(child, () => port.edits.run(rule, async (w, g) => [await failure(w.push(g)), await failure(w.push(g))]));
      const [first, second] = answer.result.result;
      assert.deepEqual([first.code, first[GATE_REFUSAL], second.code, second[GATE_REFUSAL]], [TERMINAL_CODES.REFUSED, { sentBefore: 0 }, TERMINAL_CODES.REFUSED, { sentBefore: 0 }], `${name}: refused, and refused again rather than spent`);
      assert.deepEqual([calls.length, answer.settled], [0, 'nothing'], `${name}: nothing reached the lease, so the child settles nothing`);
    }
    assert.deepEqual(server.pushes(), []);
    const plain = compose(server, { strict: true, seen: [RULE] });
    const covered = await plain.port.creates.run(child, () => plain.port.edits.run(rule, (w) => w.push(undefined)));
    assert.deepEqual([covered.settled, isLeaseParent(plain.calls[0][2], plain.lease.ready), server.pushes().length], ['done', true, 1]);
  } finally {
    await server.close();
  }
});

test('a parent minter that throws or returns no token refuses the push unsent before the writer is spent: the covered child settles nothing', async () => {
  for (const [name, minter] of [['throws', () => { throw new Error('no minter module'); }], ['returns nothing', () => undefined]]) {
    const t = terminals({ leaseParent: minter });
    const creation = { lease: t.lease, mode: 'plain', kind: 'duplicateRuleCondition', set: null, live: true, used: false };
    t.edits.enter(creation, RULE);
    const out = await t.port.run(rule, async (w) => [await failure(w.push(undefined)), await failure(w.push(undefined))]);
    const [first, second] = out.result;
    assert.deepEqual([first.code, first[GATE_REFUSAL], second.code, t.sent.length, t.edits.settled(creation)], [TERMINAL_CODES.NOT_COMPOSED, { sentBefore: 0 }, TERMINAL_CODES.NOT_COMPOSED, 0, 'nothing'], name);
  }
});

// Two live managed creations of the same row, each in its own set: the edit's one push could go under either set, so the edit is
// refused unsent rather than pick one, and neither creation is covered or spent.
test('an edit covering two live managed children of its row in two sets is refused unsent, and neither creation is covered', async () => {
  const server = await org();
  try {
    const { port, calls, children } = compose(server, { managed: true, strict: true, seen: [RULE] });
    let refusal;
    const answer = await port.creates.run(child, () => port.creates.run({ ...child, key: 'contoso_rule|c2' }, async () => { refusal = await failure(port.edits.run(rule, (w, g) => w.push(g))); }));
    assert.deepEqual([refusal && refusal.code, refusal && refusal[GATE_REFUSAL], calls.length, children.length, answer.settled], [TERMINAL_CODES.REFUSED, { sentBefore: 0 }, 0, 2, 'nothing']);
  } finally {
    await server.close();
  }
});