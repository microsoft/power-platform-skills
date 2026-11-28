'use strict';
// The CLI joins the shared run record. A CLI apply holds the record (engine/journal/run-record.js) and journals in
// it, keeping in its own workspace (the node-files journal, lib/journal-node-files.js) the run's identity — its run id
// and a secret whose hash is all the record stores — and a copy of each entry, written AFTER the record. It is killed
// at three points; then:
//   (a) the same workspace proves it is the same run (the secret), reconciles each entry from the record, its copy and
//       what the environment holds, finishes and releases — no administrator;
//   (b) a hosted worker arriving meanwhile is refused with a typed error naming the holder and how it is released;
//   (c) a different workspace cannot take over silently; its explicit path is the evidenced release;
//   (d) when the workspace copy and the record disagree, a fixed rule decides, and a case the write order cannot
//       explain is held.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createNodeFilesJournal, jsonFamily } = require('../lib/journal-node-files.js');
const { openRunRecord, reconcileEntry, RUN_BUSY, RUN_HELD, RUN_RELEASE_REFUSED, RUN_DISPATCH_CONFLICT } = require('../../engine/journal/run-record.js');
const { createJsonCodec } = require('../../engine/journal/json-codec.js');
const { createOneOperation } = require('../../engine/operations/create-one.js');
const { sha256Hex } = require('../../engine/pages/sha256.js');
const { createFakeRunTable } = require('../../engine/tests/helpers/fake-run-table.js');
const { createViewsEnvironment, viewBody, idOf } = require('../../engine/tests/helpers/views-environment.js');
const { entryValue } = require('../../engine/tests/helpers/entry-values.js');

const SOLUTION = 'ContosoSupportDesk';
const TTL = 600;
const MINUTE = 60 * 1000;
const ENTITY = 'contoso_a';
const KEYS = ['view:contoso_a:v0', 'view:contoso_a:v1', 'view:contoso_a:v2'];
const ids = idOf(sha256Hex);
const IDENTITY = `run-identity:${SOLUTION}`;
const mirrorOf = (scope) => `mirror:${scope}`;
// What an apply will create, told to admission so the record's budget covers it.
const planOf = (keys) => ({ creates: keys.map((key) => ({ key, kind: 'view', entity: ENTITY, id: ids(key) })) });
const PLAN = planOf(KEYS);

class Crash extends Error {}

// One CLI process over one workspace. `kill(event)` is asked before each environment request and record finish
// ('create' | 'publish' | 'finish' | 'mirror'); `after` makes the request take effect first (its answer is lost).
function cliProcess({ workspaceDir, table, env, kill = () => null, keys = KEYS }) {
  const plan = planOf(keys);
  const local = createNodeFilesJournal({ workspaceDir, family: jsonFamily({ prefix: 'run-record.' }) });
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
  let dead = false;
  const at = async (event, fn) => {
    if (dead) throw new Crash('the process is gone');
    const k = kill(event);
    if (k === 'before') { dead = true; throw new Crash(`killed before ${event}`); }
    const out = await fn();
    if (k === 'after') { dead = true; throw new Crash(`killed after ${event}`); }
    return out;
  };
  const environment = {
    create: (id, body) => at('create', () => env.port.create(id, body)),
    readSaved: (id) => at('read', () => env.port.readSaved(id)),
    readPublished: (id) => at('read', () => env.port.readPublished(id)),
    publish: (entity) => at('publish', () => env.port.publish(entity)),
  };

  async function mirror(scope, value) {
    await at('mirror', async () => {
      const cur = await local.read(mirrorOf(scope));
      if (!cur) await local.begin(mirrorOf(scope), value);
      else await local.replace(mirrorOf(scope), cur.revision, value);
    });
  }

  // The record first, then the workspace copy: the record is what every other host sees.
  function dualJournal(primary) {
    return {
      durable: true,
      read: primary.read,
      renew: primary.renew,
      release: primary.release,
      mayDispatch: primary.mayDispatch,
      async begin(scope, initial) { const r = await primary.begin(scope, initial); if (r.acquired) await mirror(scope, initial); return r; },
      async replace(scope, rev, next) { const r = await primary.replace(scope, rev, next); if (r.ok) await mirror(scope, next); return r; },
    };
  }

  return {
    local,
    rr,
    async apply() {
      let handle;
      const known = await local.read(IDENTITY);
      if (known) {
        const resumed = await rr.resume({ ...known.value, plan });
        if (resumed.status === 'resumed') {
          handle = resumed.handle;
          // (d) Before anything is sent, every entry of the record and of the workspace copy is compared.
          const journal = handle.journal(createJsonCodec());
          for (const key of keys) {
            const scope = `create-one:${key}`;
            const remote = await journal.read(scope);
            const copy = await local.read(mirrorOf(scope));
            const verdict = reconcileEntry(copy && copy.value, remote && remote.value);
            if (verdict.verdict === 'hold') return { status: 'held', scope, reason: verdict.reason };
          }
        } else {
          await local.release(IDENTITY, known.revision); // that run ended; this is a new one
        }
      }
      if (!handle) {
        // The identity is in the workspace BEFORE the record names the run, so a crash right after admission still
        // leaves this workspace able to prove the run is its own.
        const identity = { runId: crypto.randomUUID(), secret: crypto.randomBytes(32).toString('hex') };
        const { record } = await local.begin(IDENTITY, identity);
        try {
          ({ handle } = await rr.admit({ ...identity, host: 'cli', instance: 'maker-workstation', ttlSeconds: TTL, plan }));
        } catch (e) {
          if (e.code === RUN_BUSY || e.code === RUN_HELD) await local.release(IDENTITY, record.revision);
          throw e;
        }
      }
      // The probe objects are views: a second create at a view's id is refused by the platform (the plugin's recorded
      // answers pin it, and the register says so for the kind), so a create that is absent on resume may be sent again.
      // For a kind without that proof the engine holds instead, and this workspace could not finish alone.
      const op = createOneOperation({ journal: dualJournal(handle.journal(createJsonCodec())), environment, idOf: ids, sha256Hex, now: table.now, kind: 'view' });
      const results = [];
      for (const key of keys) results.push(await op({ key, entity: ENTITY, body: viewBody(ENTITY, KEYS.indexOf(key)) }));
      const finished = await at('finish', () => handle.finish({ outcome: results.every((r) => r.status === 'published') ? 'succeeded' : 'failed' }));
      if (finished.state === 'ended') { const id = await local.read(IDENTITY); await local.release(IDENTITY, id.revision); }
      return { status: finished.state, results };
    },
  };
}

const creates = (env) => env.sent.filter(([op]) => op === 'create').map(([, id]) => id);
const publishes = (env) => env.sent.filter(([op]) => op === 'publish').length;
const hostedAdmit = (table) => openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 })
  .admit({ runId: 'svc-run', secret: 'svc', host: 'service', instance: 'worker-7', ttlSeconds: TTL, plan: PLAN });
const recordOf = (table) => JSON.parse(table.rows.get(SOLUTION).text);

const KILL_POINTS = [
  ['before the first send', (n) => (e) => (e === 'create' && n.c++ === 0 ? 'before' : null)],
  ['mid-apply, the second create committed and its answer lost', (n) => (e) => (e === 'create' && n.c++ === 1 ? 'after' : null)],
  ['after every write, before the release', () => (e) => (e === 'finish' ? 'before' : null)],
];

for (const [label, killer] of KILL_POINTS) {
  test.describe(`a CLI apply killed ${label}`, () => {
    test('(a)(b) other hosts see the hold throughout; the same workspace resumes, settles and releases without an administrator', async () => {
      const table = createFakeRunTable();
      const env = createViewsEnvironment();
      const workspaceDir = makeTempDir('run-record-cli-');
      await assert.rejects(cliProcess({ workspaceDir, table, env, kill: killer({ c: 0 }) }).apply(), Crash);
      assert.equal(recordOf(table).holder.host, 'cli');

      // (b) A hosted worker arrives while the record is still live, and again once it has expired.
      await assert.rejects(hostedAdmit(table), (e) => e.code === RUN_BUSY && e.held.host === 'cli');
      table.advance(TTL * 1000 + MINUTE);
      const before = table.rows.get(SOLUTION);
      await assert.rejects(hostedAdmit(table), (e) => {
        assert.equal(e.code, RUN_HELD);
        assert.equal(e.held.host, 'cli');
        assert.equal(e.held.runId, recordOf(table).runId);
        assert.match(e.message, /resuming from the workspace .* or by an evidenced release/);
        return true;
      });
      assert.deepEqual(table.rows.get(SOLUTION), before, 'the refused host wrote nothing');

      // (a) The same workspace, a new process.
      const out = await cliProcess({ workspaceDir, table, env }).apply();
      assert.equal(out.status, 'ended');
      assert.deepEqual(out.results.map((r) => r.status), ['published', 'published', 'published']);
      assert.deepEqual([...new Set(creates(env))].sort(), KEYS.map(ids).sort());
      assert.equal(creates(env).length, KEYS.length, 'no create was sent twice');
      assert.ok(publishes(env) <= KEYS.length);
      assert.equal(recordOf(table).state, 'ended');
      assert.equal(Object.keys(recordOf(table).journal).length, KEYS.length, 'the bindings stay in the record after the release');
      // Released: the hosted worker can now take the solution, and inherits the bindings.
      const { carried } = await hostedAdmit(table);
      assert.equal(carried, KEYS.length);
    });

    test('(c) a different workspace cannot take over silently', async () => {
      const table = createFakeRunTable();
      const env = createViewsEnvironment();
      await assert.rejects(cliProcess({ workspaceDir: makeTempDir('run-record-cli-'), table, env, kill: killer({ c: 0 }) }).apply(), Crash);
      table.advance(TTL * 1000 + MINUTE);
      const before = table.rows.get(SOLUTION);
      const other = cliProcess({ workspaceDir: makeTempDir('run-record-cli-other-'), table, env });
      await assert.rejects(other.apply(), (e) => e.code === RUN_HELD && e.held.host === 'cli');
      const stolen = recordOf(table);
      await assert.rejects(other.rr.resume({ runId: stolen.runId, secret: 'a guess' }), { code: RUN_HELD });
      await assert.rejects(other.rr.resume({ runId: stolen.runId, secret: stolen.holder.proof }), { code: RUN_HELD }, 'the hash in the record is not the secret');
      assert.deepEqual(table.rows.get(SOLUTION), before);
      assert.equal(await other.local.read(IDENTITY), null, 'the refused workspace kept no identity');
    });
  });
}

test('(c) the explicit path for a lost workspace: an evidenced release, then the next apply makes no second row', async () => {
  const table = createFakeRunTable();
  const env = createViewsEnvironment();
  const n = { c: 0 };
  await assert.rejects(cliProcess({ workspaceDir: makeTempDir('run-record-cli-'), table, env, kill: (e) => (e === 'create' && n.c++ === 1 ? 'after' : null) }).apply(), Crash);
  const other = cliProcess({ workspaceDir: makeTempDir('run-record-cli-other-'), table, env });
  // Settle each open entry from the environment: a create under a deterministic id is made (the row is there with the
  // intended content), or not made and safe for the next run to send under the same id, or not proven.
  const settle = async (scope, v) => {
    if (v.phase !== 'sending') return { unknown: `a ${v.phase} write is not proven by a read` };
    const row = await env.port.readSaved(v.id);
    if (!row) return { obligation: true };
    // A view's second create under the id is refused, so the request that may still arrive is bounded by the row.
    return row.returnedtypecode === v.entity ? { value: { ...v, phase: 'created', dispatches: v.dispatches.map((d) => ({ ...d, status: 'row-bounded' })) } } : { unknown: 'other content at the id' };
  };
  const first = await other.rr.inspect();
  await assert.rejects(other.rr.releaseByEvidence({ first, second: await other.rr.inspect(), settle, by: 'maker@contoso' }), { code: RUN_RELEASE_REFUSED }, 'not before the record has gone unrenewed for its lifetime');
  table.advance(TTL * 1000 + MINUTE);
  const a = await other.rr.inspect();
  table.advance(3 * MINUTE);
  const b = await other.rr.inspect();
  const released = await other.rr.releaseByEvidence({ first: a, second: b, settle, by: 'maker@contoso' });
  assert.deepEqual(released.settled, [`create-one:${KEYS[1]}`]);
  assert.equal(recordOf(table).release.by, 'maker@contoso');
  const out = await other.apply();
  assert.equal(out.status, 'ended');
  assert.equal(creates(env).length, KEYS.length, 'one create per key across both workspaces');
});

test('a key a later plan leaves out keeps its binding: the plan after that recognises its row, and the workspace copy agrees with it', async () => {
  const table = createFakeRunTable();
  const env = createViewsEnvironment();
  const workspaceDir = makeTempDir('run-record-cli-');
  assert.equal((await cliProcess({ workspaceDir, table, env }).apply()).status, 'ended');
  assert.equal((await cliProcess({ workspaceDir, table, env, keys: KEYS.slice(1) }).apply()).status, 'ended', 'the first key is left out');
  const sent = env.sent.length;
  // The plan names it again; the process is killed before the finish, and the same workspace resumes: its copy of the
  // first key still lists every request, the record keeps the binding only, and the two agree.
  await assert.rejects(cliProcess({ workspaceDir, table, env, kill: (e) => (e === 'finish' ? 'before' : null) }).apply(), Crash);
  const out = await cliProcess({ workspaceDir, table, env }).apply();
  assert.equal(out.status, 'ended', JSON.stringify(out));
  assert.deepEqual(out.results.map((r) => r.status), ['published', 'published', 'published']);
  assert.equal(env.sent.length, sent, 'nothing was sent again');
});

test.describe('(d) the workspace copy and the record disagree', () => {
  test('killed between the record write and the workspace copy: the record is ahead and is believed', async () => {
    const table = createFakeRunTable();
    const env = createViewsEnvironment();
    const workspaceDir = makeTempDir('run-record-cli-');
    const n = { m: 0 };
    // The second copy is the first key's `sending`: the record says sending, the workspace says begun, nothing was sent.
    await assert.rejects(cliProcess({ workspaceDir, table, env, kill: (e) => (e === 'mirror' && n.m++ === 1 ? 'before' : null) }).apply(), Crash);
    assert.equal(recordOf(table).journal[`create-one:${KEYS[0]}`].v.phase, 'sending');
    assert.equal(env.sent.length, 0);
    const out = await cliProcess({ workspaceDir, table, env }).apply();
    assert.equal(out.status, 'ended', JSON.stringify(out));
    assert.equal(creates(env).length, KEYS.length);
  });

  test('the record ahead with a publish dispatched: believed, so the unproven publish gates every publish of its table', async () => {
    const table = createFakeRunTable();
    const env = createViewsEnvironment();
    const workspaceDir = makeTempDir('run-record-cli-');
    const n = { m: 0 };
    // The fourth copy is the first key's `publish-dispatched`; the record already says so, and the publish was not sent.
    await assert.rejects(cliProcess({ workspaceDir, table, env, kill: (e) => (e === 'mirror' && n.m++ === 3 ? 'before' : null) }).apply(), Crash);
    // The first key holds on its recorded publish; the next key of the same table is created, and its publish is refused
    // before it leaves, because it would also publish the first row and blur what a person attesting that publish sees.
    await assert.rejects(cliProcess({ workspaceDir, table, env }).apply(), { code: RUN_DISPATCH_CONFLICT });
    assert.equal(publishes(env), 0, 'no publish was sent');
    assert.equal(recordOf(table).holder.host, 'cli', 'other hosts still see the hold');
  });

  test('the cases the write order cannot explain are held, never guessed', () => {
    const v = (phase, extra = {}) => entryValue(phase, { id: 'id-1', entity: ENTITY, ...extra });
    assert.deepEqual(reconcileEntry(null, null), { verdict: 'absent' });
    assert.equal(reconcileEntry(null, v('sending')).verdict, 'record');
    assert.equal(reconcileEntry(v('sending'), v('created')).verdict, 'record');
    assert.equal(reconcileEntry(v('created'), v('created')).verdict, 'record');
    assert.equal(reconcileEntry(v('created'), null).verdict, 'hold');
    assert.equal(reconcileEntry(v('published'), v('created')).verdict, 'hold');
    assert.equal(reconcileEntry(v('sending'), v('sending', { id: 'id-2' })).verdict, 'hold');
    assert.equal(reconcileEntry(v('sending'), v('sending', { sha: 'b' })).verdict, 'hold');
    assert.equal(reconcileEntry(v('sending'), v('sending', { kind: 'chart' })).verdict, 'hold', 'another kind is another intent');
    const twoSends = [{ n: 1, op: 'create', at: 1, status: 'outstanding' }, { n: 2, op: 'create', at: 2, status: 'outstanding' }];
    assert.equal(reconcileEntry(v('sending', { dispatches: twoSends }), v('sending')).verdict, 'hold', 'the workspace recorded a request the record does not have');
  });

  test('the reconciliation compares each request, not how many there are: another request in the same place is held', () => {
    const v = (phase, extra = {}) => entryValue(phase, { id: 'id-1', entity: ENTITY, ...extra });
    const create = (at, status, more = {}) => [{ n: 1, op: 'create', at, status, ...more }];
    assert.equal(reconcileEntry(v('sending', { at: 1 }), v('sending', { at: 2 })).verdict, 'hold', 'one outstanding create recorded at time 1 here and at time 2 there are two requests');
    assert.equal(reconcileEntry(v('created'), v('sending')).verdict, 'hold', 'an answered request does not become outstanding again');
    assert.equal(reconcileEntry(v('sending', { dispatches: create(1, 'answered') }), v('sending', { dispatches: create(1, 'attested', { by: 'admin' }) })).verdict, 'hold', 'an answer is not replaced by an attestation');
    assert.equal(reconcileEntry(v('sending'), v('sending', { dispatches: create(1, 'attested', { by: 'admin' }) })).verdict, 'record', 'outstanding to attested is understood');
    assert.equal(reconcileEntry(v('sending'), v('sending', { dispatches: [...create(1, 'answered'), { n: 2, op: 'create', at: 3, status: 'outstanding' }] })).verdict, 'record', 'the record may have sent more');
    const pub = (status) => v('published', { dispatches: [{ n: 1, op: 'create', at: 1, status }, { n: 2, op: 'publish', at: 2, status: 'answered' }] });
    const binding = { ...pub('answered'), dispatches: [], answeredEarlier: 2 };
    assert.equal(reconcileEntry(pub('answered'), binding).verdict, 'record', 'a fully answered published list may be reduced to its binding');
    assert.equal(reconcileEntry(pub('row-bounded'), binding).verdict, 'hold', 'a binding never drops a request that may still arrive');
    assert.equal(reconcileEntry(binding, pub('answered')).verdict, 'hold', 'nothing follows a binding but itself');
    assert.equal(reconcileEntry(pub('answered'), { ...binding, answeredEarlier: 3 }).verdict, 'hold', 'the binding keeps the number of the last request');
  });

  test('a workspace copy ahead of the record holds the resumed apply before anything is sent', async () => {
    const table = createFakeRunTable();
    const env = createViewsEnvironment();
    const workspaceDir = makeTempDir('run-record-cli-');
    await assert.rejects(cliProcess({ workspaceDir, table, env, kill: (e) => (e === 'finish' ? 'before' : null) }).apply(), Crash);
    // Something rewinds the record's first entry (a writer that is not this run).
    const row = table.rows.get(SOLUTION);
    const record = JSON.parse(row.text);
    const rewound = record.journal[`create-one:${KEYS[0]}`].v;
    record.journal[`create-one:${KEYS[0]}`].v = { ...rewound, phase: 'created', dispatches: rewound.dispatches.filter((d) => d.op === 'create') };
    await table.update(SOLUTION, JSON.stringify(record), row.etag);
    const sent = env.sent.length;
    const out = await cliProcess({ workspaceDir, table, env }).apply();
    assert.equal(out.status, 'held');
    assert.match(out.reason, /ahead of the run record/);
    assert.equal(env.sent.length, sent, 'nothing was sent');
  });
});
