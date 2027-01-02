'use strict'; // @test area=build layer=root kind=behaviour
// The build root's two reader ports, driven over a real root, the real page backend (host/genpage-sdk.js `makeGenpageSdk` over the
// real bundle) and the real SDK, on a loopback Dataverse that answers as the fake page service does; the physical port is the
// loopback server's record of what reached it, and the run's own evidence names each attempt it sent.
//   page backend     LEASE-lived: made over the lease's own session, it keeps working after its acquisition task settled, its
//                    publishes pass the run's barrier, a pre or post lease's backend sends GETs only, and nothing it holds sends
//                    once its lease's ingress has closed.
//   isolated reader  the root's: each call opens one fresh session over a GET-only client of the lease's own session, adopted by
//                    the lease, released once whichever of the caller and the lease comes first.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createPublicationBarrier, createWithholdAllBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { READER_CODES } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { LEASE_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE, batchType } = require('../helpers/fake-genpage-server.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { settle } = require('../helpers/write-root-probe.js');
const { witness, answer: emptyAnswer, noDryCreate, noRootReads } = require('../helpers/build-root-witness.js');

const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Hello</div>; }\n";
const CREATE = { name: 'Overview', source: Buffer.from(SOURCE), dataSources: 'Account', model: 'gpt-4.1', prompt: 'Make an overview', agentMessage: 'Made it' };
const ended = { r: { ok: true }, thrown: null };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const turn = () => new Promise((r) => setImmediate(r));

// The fake page service behind the witness's loopback origin (as write-root-genpage.test.js drives it): the fake speaks INSTANCE's
// URLs, so the origin is swapped both ways — in a `$batch` body (each part names its absolute URL) on the way in, and in a text
// answer (a part's `OData-EntityId`) on the way out. `hold(path)` delays the answer to the first request whose path contains it.
function pageService() {
  const fake = new FakeGenPageServer();
  fake.serveTable(ACCOUNT_TABLE);
  const client = fake.http();
  const svc = { fake, origin: null, held: null };
  svc.hold = (fragment) => { const gate = deferred(); const reached = deferred(); svc.held = { fragment, gate, reached }; return { reached: reached.promise, release: gate.resolve }; };
  svc.answer = async (s) => {
    if (/EntityDefinitions\(LogicalName='solution'\)|\/solutions/.test(s.path)) return emptyAnswer(s);
    if (svc.held && s.path.includes(svc.held.fragment)) { const { gate, reached } = svc.held; svc.held = null; reached.resolve(); await gate.promise; }
    const url = INSTANCE + s.url;
    const type = String(s.headers['content-type'] || '');
    const headers = Object.fromEntries(Object.entries(s.headers).filter(([k]) => /^(if-match|prefer|mscrm\.|consistency|content-type)/i.test(k)));
    let a;
    if (s.method === 'GET') a = await client.get(url, { headers });
    else if (s.method === 'DELETE') a = await client.delete(url, { headers });
    else if (s.url.endsWith('/$batch')) a = await client.postRaw(url, s.body.toString('utf8').split(svc.origin).join(INSTANCE), { headers });
    else if (/json/.test(type)) a = await client[s.method.toLowerCase()](url, s.body.length ? JSON.parse(s.body.toString('utf8')) : undefined, { headers });
    else a = await client.patchRaw(url, new Uint8Array(s.body), { headers });
    const text = typeof a.body === 'string';
    const bytes = a.body instanceof Uint8Array;
    return {
      status: a.status,
      headers: { ...(a.headers || {}), ...(bytes ? { 'Content-Type': 'application/octet-stream' } : {}), ...batchType(a.body) },
      body: a.body === undefined || a.body === null ? undefined : text ? a.body.split(INSTANCE).join(svc.origin) : a.body,
    };
  };
  return svc;
}

// Reader makers as a host composes them, recording what each was handed: the real page backend over the page client it is given
// (no transport, socket or token of its own), and an isolated reader that opens one real SDK over a fresh folder per call.
function realReaders({ pageDelay = null, openDelay = null } = {}) {
  const seen = { genpage: [], isolated: [], sessions: [], backends: [] };
  const readers = {
    isolatedReader: (dataverseGet, env, ...rest) => {
      seen.isolated.push({ dataverseGet, env, rest });
      return async (options) => {
        if (openDelay) await openDelay();
        const dir = makeTempDir('ma-reader-port-');
        const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: env, httpClient: dataverseGet });
        const session = { dir, options, disposed: 0 };
        seen.sessions.push(session);
        return { sdk, dispose: () => { session.disposed += 1; fs.rmSync(dir, { recursive: true, force: true }); } };
      };
    },
    genpage: async (pageClient, env, ...rest) => {
      seen.genpage.push({ pageClient, env, rest });
      if (pageDelay) await pageDelay();
      const backend = makeGenpageSdk(env, { httpClient: pageClient });
      const counted = { disposed: 0, backend };
      seen.backends.push(counted);
      const dispose = backend.dispose.bind(backend);
      backend.dispose = (o) => { counted.disposed += 1; return dispose(o); };
      return backend;
    },
    dryCreate: noDryCreate, ...noRootReads,
  };
  return { readers, seen };
}

async function rooted(options = {}) {
  const svc = pageService();
  const { readers, seen } = realReaders(options);
  const barrier = options.barrier || createPublicationBarrier();
  const w = await witness({ readers, writeRootExtra: { barrier }, serverAnswer: svc.answer });
  svc.origin = w.server.origin;
  const attempts = () => w.counts.writeRoots[0].evidence.attempts();
  const writes = () => w.server.seen.filter((s) => s.method !== 'GET');
  return { w, svc, seen, barrier, attempts, writes, close: async () => { try { await w.built.settle(ended); } finally { await w.server.close(); } } };
}
const pageUrl = (r, id) => `${r.w.server.origin}/api/data/v9.0/uxagentprojects(${id})`;

test('an attempt lease\'s page backend works past its acquisition: one page created, published and read back, each send an attempt of the run, sent once', async () => {
  const r = await rooted();
  try {
    let out; let page; let disposed; let taskClient; let settledTask;
    await r.w.built.withAttempt('attempt', async (lease) => {
      await lease.task('probe', (t) => { taskClient = t.client; });
      const genpage = await lease.genpage();
      out = await genpage.create(CREATE);
      page = await genpage.read(out.pageId);
      settledTask = await settle(taskClient.get(pageUrl(r, out.pageId)));
      disposed = await genpage.dispose();
    });
    assert.equal(out.publish.kind, 'verified');
    assert.deepEqual(r.svc.fake.published, [out.pageId]);
    assert.equal(page.source, SOURCE);
    assert.deepEqual(disposed, { left: [] }, 'the backend\'s own disposal result');
    assert.equal(settledTask, LEASE_CODES.TASK_SETTLED, 'an ordinary task still refuses once it settled while the backend works');
    const attempts = r.attempts();
    assert.equal(attempts.length, r.w.server.seen.length, 'every physical send is an attempt of the run');
    assert.ok(attempts.every((a) => a.offer !== null));
    assert.equal(new Set(attempts.map((a) => a.offer)).size, attempts.length, 'each sent once');
    assert.deepEqual(r.writes().map((s) => `${s.method} ${s.path.replace(/\?.*$/, '').replace(/^\/api\/data\/v9\.\d/, '')}`), ['POST /$batch', 'POST /PublishXml']);
    assert.equal(r.seen.genpage.length, 1);
    assert.deepEqual([r.seen.genpage[0].env, r.seen.genpage[0].rest], [r.w.server.origin, []], 'the maker is handed the client and the environment, nothing else');
  } finally { await r.close(); }
});

test('the run\'s own barrier withholds the page publish: the change set leaves, the publish reaches no socket', async () => {
  const r = await rooted({ barrier: createWithholdAllBarrier('this build may publish nothing') });
  try {
    let out;
    await r.w.built.withAttempt('attempt', async (lease) => {
      const genpage = await lease.genpage();
      out = await genpage.create(CREATE);
      await genpage.dispose();
    });
    assert.equal(out.publish.kind, 'failed');
    assert.deepEqual(r.svc.fake.published, []);
    assert.deepEqual(r.writes().map((s) => `${s.method} ${s.path.replace(/^\/api\/data\/v9\.\d/, '')}`), ['POST /$batch'], 'no physical attempt of the publish');
    assert.equal(r.attempts().length, r.w.server.seen.length);
  } finally { await r.close(); }
});

test('a pre or post lease\'s page backend reads, and its writes are refused without a physical attempt', async () => {
  const r = await rooted();
  try {
    let pageId;
    await r.w.built.withAttempt('attempt', async (lease) => {
      const genpage = await lease.genpage();
      pageId = (await genpage.create(CREATE)).pageId;
      await genpage.dispose();
    });
    const before = r.writes().length;
    for (const kind of ['pre', 'post']) {
      await r.w.built.withAttempt(kind, async (lease) => {
        const genpage = await lease.genpage();
        assert.equal((await genpage.read(pageId)).source, SOURCE, `${kind}: read`);
        assert.equal(typeof await settle(genpage.create(CREATE)), 'string', `${kind}: a create is refused`);
        const client = r.seen.genpage[r.seen.genpage.length - 1].pageClient;
        for (const m of ['post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']) {
          assert.equal(await settle(client[m](`${r.w.server.origin}/api/data/v9.0/$batch`, 'x')), READER_CODES.GET_ONLY, `${kind}: ${m}`);
        }
        await genpage.dispose();
      });
    }
    assert.equal(r.writes().length, before, 'not one write reached the socket');
    assert.equal(r.attempts().length, r.w.server.seen.length);
  } finally { await r.close(); }
});

test('a page backend still being made when its lease is cancelled is released once and refused; nothing it would send leaves', async () => {
  const gate = deferred();
  const reached = deferred();
  const r = await rooted({ pageDelay: () => { reached.resolve(); return gate.promise; } });
  try {
    let page;
    const leased = settle(r.w.built.withAttempt('attempt', async (lease) => { page = lease.genpage(); await page; }));
    await reached.promise;
    r.w.built.cancel('stop');
    await turn();
    gate.resolve();
    await leased;
    assert.equal(await settle(page), LEASE_CODES.FINISHING, 'made while its lease drained: not delivered');
    assert.equal(r.seen.backends.length, 1);
    assert.equal(r.seen.backends[0].disposed, 1, 'and released once');
    assert.deepEqual(r.writes(), []);
  } finally { gate.resolve(); await r.close(); }
});

test('a cancel while a page send is in flight: the admitted send finishes once, the publish after it never leaves', async () => {
  const r = await rooted();
  try {
    let creating;
    const held = r.svc.hold('$batch');
    const leased = settle(r.w.built.withAttempt('attempt', async (lease) => {
      const genpage = await lease.genpage();
      creating = settle(genpage.create(CREATE));
      await creating;
    }));
    await held.reached;
    r.w.built.cancel('stop');
    await turn();
    held.release();
    await leased;
    await creating;
    assert.deepEqual(r.writes().map((s) => `${s.method} ${s.path.replace(/^\/api\/data\/v9\.\d/, '')}`), ['POST /$batch'], 'one physical attempt, no publish');
    assert.deepEqual(r.svc.fake.published, []);
    assert.equal(r.attempts().length, r.w.server.seen.length);
    assert.equal(r.seen.backends[0].disposed, 1, 'released once, at the lease\'s end');
  } finally { await r.close(); }
});

test('what a lease handed out sends nothing once its ingress closed: while it drains, after it finished, in the next lease, after the root ended', async () => {
  const r = await rooted();
  try {
    const kept = {};
    const drain = deferred();
    const draining = deferred();
    const codes = { finishing: [], finished: [], closed: [] };
    const tryAll = async () => Promise.all([
      settle(kept.genpage()), settle(kept.isolatedReader()),
      settle(kept.pageClient.get(pageUrl(r, '00000000-0000-0000-0000-000000000001'))), settle(kept.readClient.get(`${r.w.server.origin}/api/data/v9.0/solutions`)),
      settle(kept.backend.read('00000000-0000-0000-0000-000000000001')), settle(kept.session.sdk.queryRecords('solution', { select: ['solutionid'], top: 1 })),
    ]);
    const first = r.w.built.withAttempt('attempt', async (lease) => {
      kept.genpage = lease.genpage;
      kept.isolatedReader = lease.isolatedReader;
      kept.backend = await lease.genpage();
      kept.session = await lease.isolatedReader();
      kept.pageClient = r.seen.genpage[0].pageClient;
      kept.readClient = r.seen.isolated[0].dataverseGet;
      lease.task('drain', async () => { draining.resolve(); await drain.promise; });
    });
    await draining.promise;
    await turn();
    const sentBefore = r.w.server.seen.length;
    codes.finishing = await tryAll();
    drain.resolve();
    await first;
    codes.finished = await tryAll();
    await r.w.built.withAttempt('attempt', async () => { codes.next = await tryAll(); });
    assert.equal(r.w.server.seen.length, sentBefore, 'not one send');
    await r.w.built.settle(ended);
    codes.closed = await tryAll();
    assert.equal(r.w.server.seen.length, sentBefore);
    const { FINISHING, FINISHED, CLOSED } = LEASE_CODES;
    assert.deepEqual(codes.finishing.slice(0, 4), [FINISHING, FINISHING, FINISHING, FINISHING]);
    assert.deepEqual(codes.finished.slice(0, 4), [FINISHED, FINISHED, FINISHED, FINISHED]);
    assert.deepEqual(codes.next.slice(0, 4), [FINISHED, FINISHED, FINISHED, FINISHED], 'a later lease does not revive them');
    assert.deepEqual(codes.closed.slice(0, 4), [CLOSED, CLOSED, CLOSED, CLOSED]);
    for (const phase of ['finishing', 'finished', 'next', 'closed']) {
      assert.ok(codes[phase].slice(4).every((c) => typeof c === 'string'), `${phase}: the backend's and the session's own reads fail`);
    }
    assert.equal(r.seen.backends[0].disposed, 1);
    assert.equal(r.seen.sessions[0].disposed, 1, 'a session never disposed is released at its lease\'s end');
  } finally { await r.w.server.close(); }
});

test('a dispose racing its lease\'s finish is the one release: the same outcome, cleaned once', async () => {
  const r = await rooted();
  try {
    let racing;
    let sessionRacing;
    await r.w.built.withAttempt('attempt', async (lease) => {
      const genpage = await lease.genpage();
      const session = await lease.isolatedReader();
      racing = genpage.dispose();
      sessionRacing = session.dispose();
    });
    assert.deepEqual(await racing, { left: [] });
    await sessionRacing;
    assert.equal(r.seen.backends[0].disposed, 1);
    assert.equal(r.seen.sessions[0].disposed, 1);
  } finally { await r.close(); }
});

test('a page maker that fails is the caller\'s failure, unmasked, and a backend whose own clean-up fails leaves the work\'s failure first', async () => {
  const made = new Error('the page backend could not be made');
  const broken = { isolatedReader: () => async () => ({ sdk: {}, dispose: () => {} }), genpage: async () => { throw made; }, dryCreate: noDryCreate, ...noRootReads };
  const w = await witness({ readers: broken, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    assert.equal(await w.built.withAttempt('attempt', (lease) => lease.genpage().then(() => null, (e) => e)), made);
  } finally { await w.built.settle(ended); await w.server.close(); }

  const primary = new Error('the work failed');
  const cleanup = new Error('the backend\'s clean-up failed');
  let disposed = 0;
  const leaky = { isolatedReader: () => async () => ({ sdk: {}, dispose: () => {} }), genpage: async () => ({ dispose: () => { disposed += 1; throw cleanup; } }), dryCreate: noDryCreate, ...noRootReads };
  const v = await witness({ readers: leaky, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    const thrown = await v.built.withAttempt('attempt', async (lease) => { await lease.genpage(); throw primary; }).then(() => null, (e) => e);
    assert.equal(thrown, primary, 'the clean-up failure does not mask it');
    assert.equal(disposed, 1);
  } finally { await v.built.settle(ended); await v.server.close(); }
});

test('the isolated reader on every kind: two calls are two sessions over the lease, each closed on its own, and its client never writes', async () => {
  const r = await rooted();
  try {
    for (const kind of ['pre', 'attempt', 'post']) {
      const sent = r.w.server.seen.length;
      await r.w.built.withAttempt(kind, async (lease) => {
        const [a, b] = await Promise.all([lease.isolatedReader({ purpose: 'a' }), lease.isolatedReader({ purpose: 'b' })]);
        assert.notEqual(a.sdk, b.sdk, `${kind}: two sessions`);
        const [sa, sb] = r.seen.sessions.slice(-2);
        assert.notEqual(sa.dir, sb.dir, `${kind}: two workspaces`);
        await a.dispose();
        assert.deepEqual([sa.disposed, sb.disposed], [1, 0], `${kind}: closed on its own`);
        await b.sdk.queryRecords('solution', { select: ['solutionid'], top: 1 });
        const read = r.w.server.seen.slice(sent);
        assert.ok(read.length > 0 && read.every((s) => s.method === 'GET'), `${kind}: the other still reads, through the lease`);
        const client = r.seen.isolated[r.seen.isolated.length - 1].dataverseGet;
        const batch = `${r.w.server.origin}/api/data/v9.0/$batch`;
        for (const [m, args] of [['post', [batch, {}]], ['patch', [batch, {}]], ['put', [batch, {}]], ['delete', [batch]], ['postRaw', [batch, '--b--']], ['patchRaw', [batch, new Uint8Array(1)]]]) {
          assert.equal(await settle(client[m](...args)), READER_CODES.GET_ONLY, `${kind}: ${m}`);
        }
        assert.equal(r.w.server.seen.length, sent + read.length, `${kind}: no write made a physical attempt`);
      });
      assert.equal(r.seen.sessions[r.seen.sessions.length - 1].disposed, 1, `${kind}: the forgotten one is released at the lease's end`);
    }
    assert.equal(r.attempts().length, r.w.server.seen.length);
  } finally { await r.close(); }
});

test('an isolated session opened while its lease is cancelled is released once and refused', async () => {
  const gate = deferred();
  const reached = deferred();
  const r = await rooted({ openDelay: () => { reached.resolve(); return gate.promise; } });
  try {
    let opening;
    const leased = settle(r.w.built.withAttempt('pre', async (lease) => { opening = lease.isolatedReader(); await opening; }));
    await reached.promise;
    r.w.built.cancel('stop');
    await turn();
    gate.resolve();
    await leased;
    assert.equal(await settle(opening), LEASE_CODES.FINISHING);
    assert.equal(r.seen.sessions.length, 1);
    assert.equal(r.seen.sessions[0].disposed, 1);
    assert.equal(fs.existsSync(r.seen.sessions[0].dir), false, 'its workspace is gone');
  } finally { gate.resolve(); await r.close(); }
});
