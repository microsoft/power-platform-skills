'use strict'; // @test area=genpage layer=root kind=behaviour
// The caller-held page turn id (`turnId`) of the page backend (host/genpage-sdk.js), through the REAL vendored SDK bundle over the stateful fake of the page tables
// (helpers/fake-genpage-server.js), with the turn record store on disk (host/page-turn-store.js). What these pin:
//   - a turn id is bound to the COMPLETE request — content, whether a stated binding list is merged into the page's entries or replaces them, the messages, publication,
//     the publish receipt, the compiler and the environment — and any later use of it, from this backend or another, that asks for anything else is refused with nothing
//     written and nothing published (GENPAGE_TURN_ID_REUSED);
//   - the same request retried under its id after an answer was lost leaves ONE turn in the page's history, and a create retried without the page id resumes the page its
//     record names;
//   - a record that cannot establish the original request (an earlier format, a broken file, a malformed adapter answer) and a store that cannot be reached or cannot keep
//     the first record are refused with nothing written, and the record is left as it was;
//   - without a turn id nothing changes: no store is needed, no `turn` is answered, and the update mints its own identity as before.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeGenpageSdk, makeTurnBindingStore, readTurnRecord } = require('../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { sha256 } = require('../../../../../plugins/model-apps/engine/support/hash.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE, appTransport, APP_EXISTING_PAGE_ID } = require('./helpers/fake-genpage-server.js');

const OTHER = '77777777-7777-4777-8777-777777777777';
const TURN = '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63';
const TURN_2 = '0d3c1b2a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Turn</div>; }\n";
const SOURCE_2 = "import * as React from 'react';\nexport default function Page() { return <div>Second</div>; }\n";
const CONNECTOR = '/providers/Microsoft.PowerApps/apis/shared_contoso';
const CONNECTION = '00000000-0000-4000-8000-000000000321';

async function inWorld(fn) {
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  server.seedPage(APP_EXISTING_PAGE_ID, { name: 'Existing', config: { dataSources: ['account'], model: '' } });
  server.seedPage(OTHER, { name: 'Other', config: { dataSources: ['account'], model: '' }, prompt: 'Make it' });
  const app = appTransport(server);
  const made = [];
  // Every backend of one world binds turn ids in the same folder, through a store object of its own: what one backend (or process) bound, another is held to.
  const turnsDir = path.join(makeTempDir('genpage-turns-'), 'turns');
  const backend = ({ make = makeGenpageSdk, ...extra } = {}) => make(INSTANCE, {
    httpClient: app.http,
    turnBindings: makeTurnBindingStore(turnsDir),
    ...extra,
    mkdtempSync: (prefix) => { const dir = fs.mkdtempSync(prefix); made.push(dir); return dir; },
  });
  const opened = [];
  const open = (extra) => { const genpage = backend(extra); opened.push(genpage); return genpage; };
  try {
    return await fn({ server, app, genpage: open(), open, turnsDir });
  } finally {
    for (const genpage of opened) await genpage.dispose();
    for (const dir of made) assert.ok(!fs.existsSync(dir), `the throwaway workspace ${dir} is removed by dispose()`);
  }
}

const lostResponse = () => { throw new Error('Request failed: read ECONNRESET'); };
// The commit lands and its answer is lost, and every read after it fails: the run cannot tell what happened.
const loseTheAnswer = (server) => {
  server.afterCommit = () => {
    server.failOn = (method) => (method === 'GET' ? 403 : undefined);
    lostResponse();
  };
};
const heal = (server) => { server.afterCommit = undefined; server.failOn = undefined; };
const recordFile = (turnsDir, turnId = TURN) => path.join(turnsDir, `${turnId}.json`);
const sourceOf = (server, id) => server.rowText(id, 'src/pages/page.tsx');
// What a refusal before any write leaves: no write request and no publish since `mark`.
const mark = (server) => ({ writes: server.writes().length, published: server.published.length });
const assertNothingWritten = (server, at, why) => assert.deepStrictEqual(mark(server), at, why || 'nothing written and nothing published');
const reused = (e) => e.code === 'GENPAGE_TURN_ID_REUSED' && e.outcome === 'nothing' && e.turnId === TURN;

// ── The binding mode is part of the request ──

test('REAL BUNDLE: a turn bound to a spec-merge of the binding lists is refused, from another backend, for a replacement of them — nothing written, the connection kept', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    const held = { logicalName: 'contoso_service', connectorId: CONNECTOR, dataset: 'before', connectionId: CONNECTION };
    await genpage.update(OTHER, { source: SOURCE, connectorBindings: [held] });
    const stated = { logicalName: 'contoso_service', connectorId: CONNECTOR, dataset: 'after' };
    const first = await genpage.update(OTHER, { source: SOURCE_2, connectorBindings: [stated], specBindings: true, prompt: 'change', turnId: TURN });
    assert.match(first.turn.intent, /^[0-9a-f]{64}$/);
    assert.deepStrictEqual((await genpage.read(OTHER)).connectorBindings, [{ ...held, dataset: 'after' }], 'the merge kept the connection the spec could not state');
    const at = mark(server);
    const messages = server.messagesOf(OTHER).length;

    await assert.rejects(open().update(OTHER, { source: SOURCE_2, connectorBindings: [stated], specBindings: false, prompt: 'change', turnId: TURN }), reused);
    // Leaving the flag out is a replacement too.
    await assert.rejects(open().update(OTHER, { source: SOURCE_2, connectorBindings: [stated], prompt: 'change', turnId: TURN }), reused);
    assertNothingWritten(server, at);
    assert.strictEqual(server.messagesOf(OTHER).length, messages);
    assert.deepStrictEqual((await genpage.read(OTHER)).connectorBindings, [{ ...held, dataset: 'after' }], 'the connection is still there');
  });
});

test('REAL BUNDLE: a turn bound to a replacement of the binding lists is refused for a spec-merge of them', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    const list = [{ logicalName: 'contoso_service', connectorId: CONNECTOR, dataset: 'only' }];
    await genpage.update(OTHER, { source: SOURCE, connectorBindings: list, prompt: 'change', turnId: TURN });
    const at = mark(server);
    await assert.rejects(open().update(OTHER, { source: SOURCE, connectorBindings: list, specBindings: true, prompt: 'change', turnId: TURN }), reused);
    assertNothingWritten(server, at);
  });
});

// ── The rest of the request ──

test('REAL BUNDLE: the same turn id for other content, messages, publication, receipt or page is refused before anything is written, with or without a kept intent', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    const args = { source: SOURCE, prompt: 'change', turnId: TURN };
    const first = await genpage.update(OTHER, args);
    const at = mark(server);
    const others = [
      { ...args, source: SOURCE_2 },
      { ...args, prompt: 'another' },
      { ...args, agentMessage: 'Other reply' },
      { ...args, dataSources: [] },
      { ...args, connectorBindings: [] },
      { ...args, model: 'gpt' },
      { ...args, name: 'Renamed' },
      { ...args, publish: false },
      { ...args, publishedFingerprint: 'f'.repeat(64) },
      { ...args, turnIntent: 'f'.repeat(64) },
    ];
    for (const other of others) await assert.rejects(open().update(OTHER, other), reused, JSON.stringify(Object.keys(other)));
    await assert.rejects(open().update(APP_EXISTING_PAGE_ID, args), (e) => reused(e) && e.boundPageId === OTHER && e.message.includes(`page ${OTHER}`));
    await assert.rejects(open().create({ name: 'X', ...args }), reused, 'an update\'s turn is not a create\'s');
    assertNothingWritten(server, at);
    assert.strictEqual(sourceOf(server, OTHER), SOURCE, 'the page still holds the first request\'s source');

    // The same request again — from any backend, with the intent a result gave or without it — is the same turn: found there, nothing sent twice.
    for (const extra of [{}, { turnIntent: first.turn.intent }, { turnId: `{${TURN.toUpperCase()}}` }]) {
      const again = await open().update(OTHER, { ...args, ...extra });
      assert.deepStrictEqual([again.unchanged, again.turn.id, again.turn.intent], [true, TURN, first.turn.intent]);
    }
  });
});

test('REAL BUNDLE: a default the turn resolved from the page is bound too — the default prompt made from a name that changed since is another request', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    await genpage.update(OTHER, { source: SOURCE, turnId: TURN });
    assert.deepStrictEqual(server.messagesOf(OTHER).map((m) => m.message).slice(-2), ['Generative page Other', 'Authored by app-builder']);
    await genpage.update(OTHER, { source: SOURCE, name: 'Renamed' });
    const at = mark(server);
    await assert.rejects(open().update(OTHER, { source: SOURCE, turnId: TURN }), (e) => reused(e) && /resolved messages/.test(e.message));
    assertNothingWritten(server, at);
  });
});

test('REAL BUNDLE: a turn bound in one environment is refused in another before anything is read', async () => {
  await inWorld(async ({ server, app, genpage, turnsDir }) => {
    await genpage.update(OTHER, { source: SOURCE, prompt: 'change', turnId: TURN });
    const requests = server.requests.length;
    const elsewhere = makeGenpageSdk('https://fabrikam.crm.dynamics.com', { httpClient: app.http, turnBindings: makeTurnBindingStore(turnsDir) });
    try {
      await assert.rejects(elsewhere.update(OTHER, { source: SOURCE, prompt: 'change', turnId: TURN }), (e) => reused(e) && /another environment/.test(e.message));
    } finally {
      await elsewhere.dispose();
    }
    assert.strictEqual(server.requests.length, requests, 'not one request');
  });
});

// ── A lost answer, retried ──

test('REAL BUNDLE: an update whose answer was lost, retried by a later run with the same turn id, leaves ONE turn in the page\'s history', async () => {
  await inWorld(async ({ server, genpage, open, turnsDir }) => {
    const turnsBefore = server.messagesOf(OTHER).length;
    loseTheAnswer(server);
    const args = { source: SOURCE, prompt: 'change', turnId: TURN };
    await assert.rejects(genpage.update(OTHER, args), (e) => e.outcome === 'unknown');
    heal(server);
    assert.strictEqual(server.messagesOf(OTHER).length, turnsBefore + 2, 'the first send landed');
    const record = JSON.parse(fs.readFileSync(recordFile(turnsDir), 'utf8'));

    const retried = await open().update(OTHER, args);
    assert.strictEqual(retried.unchanged, true, 'the retry reads the page and finds the update there');
    assert.deepStrictEqual(retried.turn, { id: TURN, intent: record.intentSha256, formatVersion: 2 });
    assert.strictEqual(server.messagesOf(OTHER).length, turnsBefore + 2, 'one turn in the history, not two');
  });
});

test('REAL BUNDLE: an update whose first send is stranded and lands late, after a retry under the same turn, leaves ONE turn — the turn\'s message rows are the ones the id names', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    const known = new Set(server.messagesOf(OTHER).map((m) => m.id));
    // The first change set never reaches the server while anyone waits for it, and every read after it fails: the run cannot settle it.
    const first = server.batches.length + 1;
    server.strandBatch = (n) => {
      if (n !== first) return false;
      server.failOn = (method) => (method === 'GET' ? 403 : undefined);
      return true;
    };
    await assert.rejects(genpage.update(OTHER, { source: SOURCE, prompt: 'change', turnId: TURN }), (e) => e.outcome === 'unknown');
    server.strandBatch = undefined;
    server.failOn = undefined;
    const retried = await open().update(OTHER, { source: SOURCE, prompt: 'change', turnId: TURN });
    assert.ok(!retried.unchanged, 'the retry sent the turn');
    assert.strictEqual(retried.turn.id, TURN);
    // The stranded first send lands now: it addresses the same message rows, so its change set collides and is rolled back whole.
    await server.landStranded();
    const added = server.messagesOf(OTHER).filter((m) => !known.has(m.id));
    assert.deepStrictEqual(added.map((m) => m.message), ['change', 'Authored by app-builder'], 'one turn');
    assert.strictEqual(sourceOf(server, OTHER), SOURCE);
  });
});
test('REAL BUNDLE: an update that changes nothing records no turn — but binds the id, so the same id for other content is still refused', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    await genpage.update(OTHER, { source: SOURCE, prompt: 'first' });
    const messages = server.messagesOf(OTHER).length;
    const out = await genpage.update(OTHER, { source: SOURCE, prompt: 'nothing to do', turnId: TURN });
    assert.deepStrictEqual([out.unchanged, out.turn.id], [true, TURN]);
    assert.strictEqual(server.messagesOf(OTHER).length, messages, 'no message was added');
    await assert.rejects(open().update(OTHER, { source: SOURCE_2, prompt: 'nothing to do', turnId: TURN }), reused);
  });
});

// ── Creates ──

test('REAL BUNDLE: a create whose answer was lost is resumed by a retry WITHOUT the page id — the record names it — giving one page and one turn', async () => {
  await inWorld(async ({ server, open, turnsDir }) => {
    const pages = server.state.projects.size;
    loseTheAnswer(server);
    const args = { name: 'Lost', source: SOURCE, dataSources: ['account'], prompt: 'make it', turnId: TURN };
    let sentUnder;
    await assert.rejects(open().create(args), (e) => { sentUnder = e.pageId; return e.outcome === 'unknown'; });
    heal(server);
    assert.strictEqual(server.state.projects.size, pages + 1, 'the first send landed');
    assert.strictEqual(JSON.parse(fs.readFileSync(recordFile(turnsDir), 'utf8')).pageId, sentUnder, 'the record names the page the create was sent under');

    const retried = await open({ newId: () => { throw new Error('a resumed create makes no new page id'); } }).create(args);
    assert.strictEqual(retried.pageId, sentUnder);
    assert.strictEqual(retried.turn.id, TURN);
    assert.strictEqual(server.state.projects.size, pages + 1, 'one page, not two');
    assert.strictEqual(server.messagesOf(sentUnder).filter((m) => m.message === 'make it').length, 1, 'one turn in the history');
    // And the page id is held to: the same request naming another page is another request.
    await assert.rejects(open().create({ ...args, pageId: OTHER }), (e) => reused(e) && e.boundPageId === sentUnder);
  });
});

test('REAL BUNDLE: a create binds before it makes the SDK — and with the page id it was given, a retry with the returned id and intent is the same request', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    const args = { name: 'Turned', source: SOURCE, dataSources: ['account'], prompt: 'make it', turnId: TURN };
    const created = await genpage.create(args);
    const pages = server.state.projects.size;
    const messages = server.messagesOf(created.pageId).length;
    const retried = await open().create({ ...args, pageId: created.pageId, turnIntent: created.turn.intent });
    assert.deepStrictEqual([retried.pageId, retried.turn.intent], [created.pageId, created.turn.intent]);
    assert.deepStrictEqual([server.state.projects.size, server.messagesOf(created.pageId).length], [pages, messages], 'no second page, no second turn');
  });
});

test('REAL BUNDLE: a create that finds its page holding an earlier create\'s bindings merges a spec\'s lists into them, as its turn bound — the connection is kept', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    const id = '12121212-3434-4565-8787-909090909090';
    const held = { logicalName: 'contoso_service', connectorId: CONNECTOR, dataset: 'before', connectionId: CONNECTION };
    // An earlier create under this id (a run that lost its answer, without a turn id) wrote the page with a connection bound.
    const earlier = await genpage.create({ pageId: id, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [held] });
    assert.strictEqual(earlier.pageId, id);
    const stated = { logicalName: 'contoso_service', connectorId: CONNECTOR, dataset: 'after' };
    // A later run: a backend of its own, whose workspace has never held the page.
    const created = await open().create({ pageId: id, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [stated], specBindings: true, prompt: 'again', turnId: TURN, sentBefore: [{ name: 'Bound', sourceSha256: sha256(SOURCE) }] });
    assert.strictEqual(created.turn.id, TURN);
    assert.ok(created.warnings.some((w) => /differing from this create in connectorBindings/.test(w)), 'brought to what this create asks for by the update');
    assert.deepStrictEqual((await open().read(id)).connectorBindings, [{ ...held, dataset: 'after' }], 'the spec\'s list was merged, not put in place of the page\'s');
    assert.strictEqual(server.messagesOf(id).filter((m) => m.message === 'again').length, 1);
  });
});

// ── Every backend that can write under a turn bound to a spec-merge ──
// The binding mode is a part of the request on every path that can write under the turn: the backend that wrote the page before (its workspace still knows the page, so a
// create there would be sent as a change to it), a backend of a later run, a create resumed under the id its record names, an update after the create, and the update a create
// hands a page it found to. Each keeps the mode it bound, and each refuses another mode with nothing written.

const PINNED = '12121212-3434-4565-8787-909090909090';
const HELD = { logicalName: 'contoso_service', connectorId: CONNECTOR, dataset: 'before', connectionId: CONNECTION };
const STATED = { logicalName: 'contoso_service', connectorId: CONNECTOR, dataset: 'after' };
const MERGED = [{ ...HELD, dataset: 'after' }];
// The create that wrote the page before, as whoever resumes it names it. A create that names none is not told of any, and stops at a page that differs (page-republish-rule.test.js).
const EARLIER = [{ name: 'Bound', sourceSha256: sha256(SOURCE) }];
const pinnedCreate = (extra) => ({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [STATED], prompt: 'again', sentBefore: EARLIER, ...extra });

test('REAL BUNDLE: a create under a spec-merge turn, from the backend that wrote the page before, merges the spec\'s lists — and every backend refuses that turn in another mode, nothing written', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    // An earlier create under this id, from THIS backend: its workspace still holds the page.
    await genpage.create({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [HELD] });
    const created = await genpage.create(pinnedCreate({ specBindings: true, turnId: TURN }));
    assert.strictEqual(created.turn.id, TURN);
    assert.strictEqual(created.publish.kind, 'verified');
    assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, MERGED, 'the spec\'s list was merged into the page\'s, not put in its place: the connection is kept');
    assert.deepStrictEqual((await open().publishedDiffers(PINNED, { name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: MERGED })).differing, [], 'and that is what was published');
    assert.strictEqual(server.messagesOf(PINNED).filter((m) => m.message === 'again').length, 1);

    const at = mark(server);
    const messages = server.messagesOf(PINNED).length;
    for (const backend of [genpage, open()]) {
      for (const flip of [{ specBindings: false }, {}]) {
        await assert.rejects(backend.create(pinnedCreate({ ...flip, turnId: TURN })), reused, `create ${JSON.stringify(flip)}`);
        await assert.rejects(backend.create(pinnedCreate({ ...flip, pageId: undefined, turnId: TURN })), reused, `create without the page id ${JSON.stringify(flip)}`);
        await assert.rejects(backend.update(PINNED, pinnedCreate({ ...flip, pageId: undefined, turnId: TURN })), reused, `update ${JSON.stringify(flip)}`);
      }
    }
    assertNothingWritten(server, at);
    assert.strictEqual(server.messagesOf(PINNED).length, messages);
    assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, MERGED, 'the connection is still there');

    // The same request again, from either backend, with or without the page id, is the same turn: nothing sent twice, the connection kept.
    for (const backend of [genpage, open()]) {
      for (const extra of [{}, { pageId: undefined }]) {
        const again = await backend.create(pinnedCreate({ specBindings: true, turnId: TURN, ...extra }));
        assert.deepStrictEqual([again.pageId, again.turn.intent], [PINNED, created.turn.intent]);
      }
    }
    assert.strictEqual(server.messagesOf(PINNED).length, messages, 'one turn in the history');
    assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, MERGED);
  });
});

test('REAL BUNDLE: a create under a replacement turn, from the backend that wrote the page before, replaces the lists as it bound — the mode is the turn\'s, not a default', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    await genpage.create({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [HELD] });
    await genpage.create(pinnedCreate({ turnId: TURN }));
    assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, [STATED], 'the list given is the page\'s list');
    const at = mark(server);
    await assert.rejects(genpage.create(pinnedCreate({ specBindings: true, turnId: TURN })), reused);
    assertNothingWritten(server, at);
  });
});

// A create under a turn that finds its page before sending (the read above) still sends nothing the caller's `beforeSend` refuses: the gate runs once, after the page is
// known to be this create's and before the update or the publish that takes it over.
const refusingGate = () => {
  const gate = { calls: 0 };
  gate.beforeSend = async () => { gate.calls += 1; throw Object.assign(new Error('host refused send'), { code: 'HOST_REFUSED' }); };
  return gate;
};
test('REAL BUNDLE: a beforeSend that refuses stops a create under a turn that found its page — one that differs (an update) and one that matches (a publish) — with nothing written or published', async () => {
  const cases = [
    ['differs: brought to the request by an update', [HELD], { specBindings: true }],
    ['matches: published as it is', [STATED], {}],
  ];
  for (const [what, held, mode] of cases) {
    await inWorld(async ({ server, genpage, open }) => {
      await genpage.create({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: held });
      const at = mark(server);
      const messages = server.messagesOf(PINNED).length;
      const gate = refusingGate();
      await assert.rejects(genpage.create(pinnedCreate({ ...mode, turnId: TURN, beforeSend: gate.beforeSend })), (e) => e.code === 'HOST_REFUSED' && e.pageId === PINNED, what);
      assert.strictEqual(gate.calls, 1, `${what}: the gate is called once`);
      assertNothingWritten(server, at, `${what}: nothing written and nothing published`);
      assert.strictEqual(server.messagesOf(PINNED).length, messages, what);
      assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, held, `${what}: the page is as it was`);
    });
  }
});

test('REAL BUNDLE: a beforeSend that accepts is called once on every create path — a turn create that finds its page (differs or matches), one that does not, and a create without a turn', async () => {
  const counting = () => { const gate = { calls: [], beforeSend: async (id, sent) => { gate.calls.push([id, sent.name]); } }; return gate; };
  await inWorld(async ({ server, genpage, open }) => {
    await genpage.create({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [HELD] });
    const differs = counting();
    const merged = await genpage.create(pinnedCreate({ specBindings: true, turnId: TURN, beforeSend: differs.beforeSend }));
    assert.deepStrictEqual(differs.calls, [[PINNED, 'Bound']]);
    assert.strictEqual(merged.publish.kind, 'verified');
    assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, MERGED);
    const matches = counting();
    await genpage.create(pinnedCreate({ specBindings: true, turnId: TURN, beforeSend: matches.beforeSend }));
    assert.deepStrictEqual(matches.calls, [[PINNED, 'Bound']], 'the same request again: the gate before its publish');
    const absent = counting();
    const fresh = await genpage.create({ pageId: '34343434-5656-4787-8989-010101010101', name: 'Fresh', source: SOURCE, turnId: TURN_2, beforeSend: absent.beforeSend });
    assert.deepStrictEqual(absent.calls, [[fresh.pageId, 'Fresh']]);
    const plain = counting();
    const made = await genpage.create({ name: 'Plain', source: SOURCE, beforeSend: plain.beforeSend });
    assert.deepStrictEqual(plain.calls, [[made.pageId, 'Plain']]);
    assert.ok(server.published.includes(made.pageId));
  });
});
test('REAL BUNDLE: a spec-merge create whose answer was lost, retried from the same backend and from another, leaves one turn and keeps the connection', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    await genpage.create({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [HELD] });
    loseTheAnswer(server);
    const args = pinnedCreate({ specBindings: true, turnId: TURN });
    await assert.rejects(genpage.create(args), (e) => e.outcome === 'unknown' && e.pageId === PINNED);
    heal(server);
    assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, MERGED, 'the send that landed merged');
    const again = await genpage.create(args);
    assert.strictEqual(again.turn.id, TURN);
    await open().create({ ...args, pageId: undefined });
    assert.strictEqual(server.messagesOf(PINNED).filter((m) => m.message === 'again').length, 1, 'one turn');
    assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, MERGED);
  });
});

test('REAL BUNDLE: a spec-merge create whose page an earlier create lands on just before its own send merges into what landed, from the backend that staged the page', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    const earlier = open();
    // The page is not there when the create looks, so it stages it — and an earlier create under the id lands before the staged page is sent.
    const created = await genpage.create(pinnedCreate({
      specBindings: true, turnId: TURN,
      beforeSend: async () => { await earlier.create({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [HELD] }); },
    }));
    assert.strictEqual(created.turn.id, TURN);
    assert.deepStrictEqual((await open().read(PINNED)).connectorBindings, MERGED, 'merged into what landed: the connection is kept');
    assert.deepStrictEqual((await open().publishedDiffers(PINNED, { name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: MERGED })).differing, []);
    assert.strictEqual(server.messagesOf(PINNED).filter((m) => m.message === 'again').length, 1);
  });
});
test('REAL BUNDLE: a create under a turn, from a backend that holds a copy of a page since deleted under the id, makes the page new — it is not sent as a change to the copy', async () => {
  await inWorld(async ({ server, genpage, open }) => {
    await genpage.create({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [HELD] });
    await open().delete(PINNED, { allowDestructive: true });
    assert.ok(!server.state.projects.has(PINNED));
    const created = await genpage.create(pinnedCreate({ specBindings: true, turnId: TURN }));
    assert.deepStrictEqual([created.pageId, created.turn.id, created.publish.kind], [PINNED, TURN, 'verified']);
    const page = await open().read(PINNED);
    assert.deepStrictEqual([page.name, page.connectorBindings], ['Bound', [STATED]], 'a new page holds the list as given: there is nothing to merge into');
    assert.strictEqual(server.messagesOf(PINNED).filter((m) => m.message === 'again').length, 1);
  });
});
test('REAL BUNDLE: a create under a turn whose page cannot be read first sends nothing — from the backend that knows the page, too — and says the page may exist', async () => {
  await inWorld(async ({ server, genpage }) => {
    await genpage.create({ pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], connectorBindings: [HELD] });
    const at = mark(server);
    server.failOn = (method) => (method === 'GET' ? 403 : undefined);
    await assert.rejects(genpage.create(pinnedCreate({ specBindings: true, turnId: TURN })), (e) => e.code === 'GENPAGE_UNREADABLE' && e.outcome === 'unknown' && e.pageId === PINNED);
    heal(server);
    assertNothingWritten(server, at);
    assert.deepStrictEqual((await genpage.read(PINNED)).connectorBindings, [HELD]);
  });
});
test('REAL BUNDLE: a create under a turn whose page is known to be gone is made again though its published copy cannot be read - what is live matters only for a page that is there', async () => {
  for (const there of [false, true]) {
    await inWorld(async ({ server, genpage, open }) => {
      const args = { pageId: PINNED, name: 'Bound', source: SOURCE, dataSources: ['account'], prompt: 'again', turnId: TURN };
      await genpage.create(args);
      if (!there) {
        await open().delete(PINNED, { allowDestructive: true });
        for (const message of server.messagesOf(PINNED)) server.state.messages.delete(message.id);
      }
      const at = mark(server);
      // The published row alone: its $select is not encoded as the SDK's read of the saved one is.
      server.failOn = (method, requestPath) => (method === 'GET' && requestPath.endsWith(`uxagentprojects(${PINNED})?$select=uxagentprojectid,name`) ? 503 : undefined);
      if (there) {
        await assert.rejects(open().create(args), (e) => e.code === 'publish-owed' && e.outcome === 'nothing');
        assertNothingWritten(server, at);
      } else {
        const again = await open().create(args).then((out) => out, (e) => e);
        assert.ok(server.state.projects.has(PINNED), `the page is made again: ${again && again.message}`);
      }
    });
  }
});

test('REAL BUNDLE: an upload create retried with the page id its unfinished first attempt returned is the same create — one page, one turn — and the same turn as an upload update is refused', async () => {
  await inWorld(async ({ server, open }) => {
    const context = { operation: 'upload-create', appId: null, solution: null, overwriteDeployed: false, navigation: null };
    const args = { name: 'Upload', source: SOURCE, prompt: 'make', turnId: TURN, turnContext: context };
    const pages = server.state.projects.size;
    loseTheAnswer(server);
    let returned;
    await assert.rejects(open().create(args), (e) => { returned = e.pageId; return e.outcome === 'unknown'; });
    heal(server);
    const at = mark(server);
    // The caller dispatches by the turn's record: a create stays a create, under the id it returned.
    await assert.rejects(open().update(returned, { ...args, turnContext: { ...context, operation: 'upload-update' } }), (e) => reused(e) && /bound to a page upload-create, and this is a page upload-update/.test(e.message));
    await assert.rejects(open().update(returned, args), (e) => e.code === 'GENPAGE_ARGUMENT_INVALID' && e.outcome === 'nothing', 'an update cannot carry a create\'s context');
    assertNothingWritten(server, at);
    const resumed = await open({ newId: () => { throw new Error('a resumed create makes no new page id'); } }).create({ ...args, pageId: returned });
    assert.deepStrictEqual([resumed.pageId, resumed.turn.id], [returned, TURN]);
    assert.strictEqual(server.state.projects.size, pages + 1, 'one page');
    assert.strictEqual(server.messagesOf(returned).filter((m) => m.message === 'make').length, 1, 'one turn');
  });
});
// ── Refusals before anything is written ──

test('a turn id is checked before anything is read — only a GUID (braces and capitals taken) — and a turn intent or context without one is refused', async () => {
  await inWorld(async ({ server, genpage }) => {
    for (const bad of [null, '', '   ', 'not-a-guid', `{${TURN}`, 42]) {
      await assert.rejects(genpage.update(OTHER, { source: SOURCE, turnId: bad }), (e) => e.code === 'GENPAGE_TURN_ID_INVALID' && e.outcome === 'nothing', JSON.stringify(bad));
      await assert.rejects(genpage.create({ name: 'X', source: SOURCE, turnId: bad }), (e) => e.code === 'GENPAGE_TURN_ID_INVALID' && e.outcome === 'nothing', JSON.stringify(bad));
    }
    await assert.rejects(genpage.update(OTHER, { source: SOURCE, turnIntent: 'a'.repeat(64) }), (e) => e.code === 'GENPAGE_TURN_ID_INVALID');
    await assert.rejects(genpage.create({ source: SOURCE, turnContext: { operation: 'upload-create' } }), (e) => e.code === 'GENPAGE_TURN_ID_INVALID');
    await assert.rejects(genpage.update(OTHER, { source: SOURCE, turnId: TURN, turnIntent: 'not hex' }), (e) => e.code === 'GENPAGE_ARGUMENT_INVALID');
    await assert.rejects(genpage.update(OTHER, { source: SOURCE, turnId: TURN, specBindings: 'yes' }), (e) => e.code === 'GENPAGE_ARGUMENT_INVALID');
    await assert.rejects(genpage.update(OTHER, { source: SOURCE, turnId: TURN, publishedFingerprint: 7 }), (e) => e.code === 'GENPAGE_ARGUMENT_INVALID');
    const sparse = [];
    sparse[1] = { logicalName: 'x' };
    await assert.rejects(genpage.update(OTHER, { source: SOURCE, turnId: TURN, connectorBindings: sparse }), (e) => e.code === 'GENPAGE_BINDING_INVALID' && e.outcome === 'nothing');
    assert.deepStrictEqual([server.requests.length, server.writes()], [0, []], 'not one request');
  });
});

// ── The compiler a turn binds is the SDK that compiles the page ──

// The identity a turn was bound to when the retired single-file SDK compiled pages: the retired bundle's sha256 as its provenance recorded it while the plugin
// still vendored it (SDK commit 0eef55f8c2d0), and the compiler read from its committed provenance.
function retiredCompilerIdentity() {
  const vendor = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
  const read = (file) => JSON.parse(fs.readFileSync(path.join(vendor, file), 'utf8'));
  const ts = read(path.join('typescript', 'PROVENANCE.json'));
  return { kind: 'bundled', sdkBundleSha256: '3c1a945c4fab39f794a14ca4a6331c045ceda8dcf2eb733ff1de9fe9e5b6da22', typescriptVersion: ts.version, typescriptSha256: ts.minified.sha256 };
}

test('REAL BUNDLE: a turn binds the SDK that compiles its page — and a record bound under the retired single-file SDK is refused with nothing written and advice to look first, never retried as the same request', async () => {
  const { normalizeTurnRequest, makeTurnRecord } = require('../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  await inWorld(async ({ server, genpage, open, turnsDir }) => {
    const args = { source: SOURCE, prompt: 'change', turnId: TURN };
    loseTheAnswer(server);
    await assert.rejects(genpage.update(OTHER, args), (e) => e.outcome === 'unknown');
    heal(server);
    const bound = JSON.parse(fs.readFileSync(recordFile(turnsDir), 'utf8'));
    const requestUnderRetiredCompiler = normalizeTurnRequest({ operation: 'update', environment: INSTANCE, args, compilerIdentity: retiredCompilerIdentity() }).requestSha256;
    assert.notStrictEqual(bound.requestSha256, requestUnderRetiredCompiler, 'the turn is not bound to the retired single-file bundle, which compiles nothing now');

    // The same request as the plugin bound it while the retired single-file SDK compiled pages: an interrupted turn from before the upgrade.
    const old = makeTurnRecord({ turnId: TURN, operation: bound.operation, environmentFingerprint: bound.environmentFingerprint, pageId: bound.pageId, requestSha256: requestUnderRetiredCompiler, effectiveInputsSha256: bound.effectiveInputsSha256 });
    const text = `${JSON.stringify(old)}\n`;
    fs.writeFileSync(recordFile(turnsDir), text);
    const at = mark(server);
    await assert.rejects(open().update(OTHER, args), (e) => e.code === 'GENPAGE_TURN_STATE_INCOMPLETE' && e.outcome === 'nothing' && e.turnId === TURN
      && /retired v1 SDK/.test(e.message) && /inspect the page/.test(e.message) && /Do not use a new ID merely to retry an unresolved create/.test(e.message));
    assertNothingWritten(server, at);
    assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), text, 'the record is left exactly as it was');
  });
});

// A turn paused under the build this one replaced binds that build's identity (helpers/shipped-compiler-identity.js) into its request. When the provenance lists that
// identity as an equivalent compile (`identityAliases`, scripts/_vendor-build/compiler-evidence.js), the turn goes on on its own record: held to the intent the
// record stores - a run that brings another intent is another request, refused before anything is written - and answering that stored intent, on that page,
// with no page made. The alias is planted in the provenance the backend reads. The binding reads it once, when first asked, for every backend it makes
// (host/genpage-sdk.js, compiler-identity.js priorIdentities), so the test loads a binding of its own while the plant is in place and hands its `make` to inWorld.
async function withPlantedAlias(alias, fn) {
  const real = fs.readFileSync;
  const provenance = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.provenance.json');
  fs.readFileSync = function readFileSync(file, ...rest) {
    if (typeof file === 'string' && path.resolve(file) === provenance) {
      const text = real.call(fs, file, 'utf8');
      const planted = `${JSON.stringify({ ...JSON.parse(text), identityAliases: [alias] })}\n`;
      return rest.length ? planted : Buffer.from(planted, 'utf8');
    }
    return real.call(fs, file, ...rest);
  };
  const binding = require.resolve('../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const shared = require.cache[binding];
  delete require.cache[binding];
  try {
    return await fn(require(binding).makeGenpageSdk);
  } finally {
    fs.readFileSync = real;
    require.cache[binding] = shared;
  }
}

test('REAL BUNDLE: a turn paused under an equivalent earlier build is held to its stored intent - another intent is refused with nothing written, the stored one resumes on its page with no page made - held, and found by the bind', async () => {
  const { normalizeTurnRequest, makeTurnRecord } = require('../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  const { SHIPPED_IDENTITY } = require('./helpers/shipped-compiler-identity.js');
  const alias = { identity: SHIPPED_IDENTITY, compileEquivalent: true, evidence: {} };
  await inWorld(async ({ server, genpage, open, turnsDir }) => {
    const args = { source: SOURCE, prompt: 'change', turnId: TURN };
    loseTheAnswer(server);
    await assert.rejects(genpage.update(OTHER, args), (e) => e.outcome === 'unknown');
    heal(server);
    const bound = JSON.parse(fs.readFileSync(recordFile(turnsDir), 'utf8'));
    const requestUnderEarlierBuild = normalizeTurnRequest({ operation: 'update', environment: INSTANCE, args, compilerIdentity: SHIPPED_IDENTITY }).requestSha256;
    assert.notStrictEqual(bound.requestSha256, requestUnderEarlierBuild, 'the earlier build\'s identity is another request by hash');
    const old = makeTurnRecord({ turnId: TURN, operation: bound.operation, environmentFingerprint: bound.environmentFingerprint, pageId: bound.pageId, requestSha256: requestUnderEarlierBuild, effectiveInputsSha256: bound.effectiveInputsSha256 });
    assert.notStrictEqual(old.intentSha256, bound.intentSha256);
    const text = `${JSON.stringify(old)}\n`;
    fs.writeFileSync(recordFile(turnsDir), text);
    const pages = server.state.projects.size;
    // The bind finds the record another run of the earlier build bound: the store has none when read, and the bind answers that run's record.
    const loser = () => ({ get: async () => null, bind: async () => JSON.parse(text) });

    await withPlantedAlias(alias, async (make) => {
      for (const [where, extra] of [['held', { make }], ['found by the bind', { make, turnBindings: loser() }]]) {
        const at = mark(server);
        await assert.rejects(open(extra).update(OTHER, { ...args, turnIntent: 'f'.repeat(64) }), (e) => reused(e) && /turn intent given with it is that of another request/.test(e.message), where);
        assertNothingWritten(server, at, `${where}: nothing written`);
        await assert.rejects(open(extra).update(OTHER, { ...args, turnIntent: bound.intentSha256 }), reused, `${where}: the intent this build would give it is not the one stored`);
        assertNothingWritten(server, at, `${where}: nothing written`);
        for (const turnIntent of [old.intentSha256, undefined]) {
          const resumed = await open(extra).update(OTHER, { ...args, turnIntent });
          assert.deepStrictEqual(resumed.turn, { id: TURN, intent: old.intentSha256, formatVersion: old.formatVersion }, `${where}: the stored intent`);
          assert.strictEqual(resumed.pageId, old.pageId);
        }
        assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), text, `${where}: the record is left exactly as it was`);
        assert.strictEqual(server.state.projects.size, pages, `${where}: no page made`);
      }
    });
  });
});

// -- A paused create, retried under its saved page ID --
// If an equivalent paused create reads the page as absent, it may retry under the saved page ID; absence does not prove the earlier request was never sent.
// What makes that retry safe is the keys, not the read: the SDK sends the create with the saved page ID - and the ids of its file and message rows - as primary keys,
// inside ONE change set, so whichever of the two creates commits second collides on a key and is rolled back whole. These pin that, in both commit orders, what the
// read-back does with a page that is there, what a deletion leaves to collide with, and what a client without a raw batch post can and cannot do.
// Each first create is made by this build and its record then rewritten as the earlier, equivalent build bound it (`pauseUnderEarlierBuild`), so the retry resumes on
// the record an earlier build left, through the alias, as a paused page turn across the update does.
const CREATE = { name: 'Lost', source: SOURCE, dataSources: ['account'], prompt: 'make it', turnId: TURN };
const PAGE_ROWS = ['config.json', 'firstPrompt.json', 'src/pages/page.compiled', 'src/pages/page.tsx'];
const projectCreates = (writes) => writes.filter((w) => /POST \/uxagentprojects$/.test(w));
// The primary keys a `$batch` body names, in order: the page's, each file row's and each message row's, as the SDK renders them, e.g.
//   {"name":"Lost","uxagentprojectid":"<page id>"}
//   PATCH https://contoso.crm.dynamics.com/api/data/v9.0/uxagentprojectfiles(<file id>)/filecontent HTTP/1.1
//   {"agentconversationmessageid":"<message id>","RegardingObjectId_uxagentproject@odata.bind":"/uxagentprojects(<page id>)",...}
const keysOf = (body) => [...String(body).matchAll(/"(uxagentprojectid|uxagentprojectfileid|agentconversationmessageid)":"([0-9a-f-]{36})"|uxagentprojectfiles\(([0-9a-f-]{36})\)/g)]
  .map((m) => (m[1] ? `${m[1]}=${m[2]}` : `file=${m[3]}`));
// A `$batch` body opens one change set per `Content-Type: multipart/mixed;boundary=changeset_<id>` line.
const changeSetsOf = (body) => String(body).split(/\r?\n/).filter((line) => /^Content-Type: multipart\/mixed;\s*boundary=changeset_/i.test(line)).length;
const rowsOf = (server, id) => Object.fromEntries(server.filesOf(id).map((f) => [f.filename, server.fileText(f.id)]).sort(([a], [b]) => a.localeCompare(b)));

// The record of this build's paused create, rewritten as the earlier, equivalent build bound it: the request hash under the shipped identity, and so another intent.
function pauseUnderEarlierBuild(turnsDir, args) {
  const { normalizeTurnRequest, makeTurnRecord } = require('../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  const { SHIPPED_IDENTITY } = require('./helpers/shipped-compiler-identity.js');
  const bound = JSON.parse(fs.readFileSync(recordFile(turnsDir), 'utf8'));
  const requestSha256 = normalizeTurnRequest({ operation: 'create', environment: INSTANCE, args, compilerIdentity: SHIPPED_IDENTITY }).requestSha256;
  assert.notStrictEqual(requestSha256, bound.requestSha256, 'the earlier build\'s identity is another request by hash');
  const old = makeTurnRecord({ turnId: TURN, operation: bound.operation, environmentFingerprint: bound.environmentFingerprint, pageId: bound.pageId, requestSha256, effectiveInputsSha256: bound.effectiveInputsSha256 });
  const text = `${JSON.stringify(old)}\n`;
  fs.writeFileSync(recordFile(turnsDir), text);
  return { old, text, alias: { identity: SHIPPED_IDENTITY, compileEquivalent: true, evidence: {} } };
}
// The rows a clean create of the same request writes, to hold the retried page to: the same build, the same page id, no fault.
async function cleanRowsOf(id, args) {
  return inWorld(async ({ server, genpage }) => {
    const { turnId, ...plain } = args;
    await genpage.create({ ...plain, pageId: id });
    return rowsOf(server, id);
  });
}

test('REAL BUNDLE: an equivalent paused create that reads its page as absent retries under the saved page ID - the earlier create landing before the retry commits is collided with, read back and adopted; landing after, it is rolled back - one page, one turn either way', async () => {
  for (const order of ['the earlier create lands first', 'the earlier create lands last']) {
    await inWorld(async ({ server, genpage, open, turnsDir }) => {
      const pages = server.state.projects.size;
      // The first create's change set never reaches the server while anyone waits for it, and every read after it fails: the run cannot settle it.
      const first = server.batches.length + 1;
      server.strandBatch = (n) => {
        if (n !== first) return false;
        server.failOn = (method) => (method === 'GET' ? 403 : undefined);
        return true;
      };
      let sentUnder;
      await assert.rejects(genpage.create(CREATE), (e) => { sentUnder = e.pageId; return e.outcome === 'unknown'; }, order);
      heal(server);
      server.strandBatch = undefined;
      assert.ok(!server.state.projects.has(sentUnder), `${order}: the retry reads the page as absent`);
      const { old, text, alias } = pauseUnderEarlierBuild(turnsDir, CREATE);
      const expectedRows = await cleanRowsOf(sentUnder, CREATE);
      assert.deepStrictEqual(Object.keys(expectedRows), PAGE_ROWS);

      // (a) The earlier create lands after the retry read the page as absent and before the retry's own change set commits (the server runs it on arrival).
      if (order === 'the earlier create lands first') server.beforeBatch = () => { server.beforeBatch = undefined; server.landStranded(); };
      const retried = await withPlantedAlias(alias, (make) => open({ make, newId: () => { throw new Error('a resumed create makes no new page id'); } }).create(CREATE));
      server.beforeBatch = undefined;
      // (b) The earlier create lands after the retry committed: it collides on the page key and is rolled back whole - not a row of it is left, not a version moved.
      if (order === 'the earlier create lands last') {
        const before = JSON.stringify([[...server.state.projects.values()], [...server.state.files.values()].map(({ content, ...row }) => row), [...server.state.messages.values()]]);
        const [landed] = await server.landStranded();
        assert.match(String(landed.body), /HTTP\/1\.1 412/, `${order}: the late create collides on a key`);
        assert.strictEqual(JSON.stringify([[...server.state.projects.values()], [...server.state.files.values()].map(({ content, ...row }) => row), [...server.state.messages.values()]]), before, `${order}: and is rolled back whole`);
      }

      assert.deepStrictEqual([retried.pageId, retried.turn], [old.pageId, { id: TURN, intent: old.intentSha256, formatVersion: old.formatVersion }], `${order}: the stored page and intent`);
      if (order === 'the earlier create lands first') assert.ok(retried.warnings.some((w) => /showed that it had been written \u2014 so it was not sent again/.test(w)), `${order}: adopted after the collision: ${retried.warnings}`);
      // Both attempts sent the same explicit keys, each in one change set of its own.
      assert.strictEqual(server.batches.length, 2, `${order}: one change set per attempt`);
      for (const body of server.batches) assert.strictEqual(changeSetsOf(body), 1, `${order}: one change set in the body`);
      const [earlier, retry] = server.batches.map(keysOf);
      assert.deepStrictEqual(retry, earlier, `${order}: the same keys`);
      assert.strictEqual(earlier[0], `uxagentprojectid=${old.pageId}`);
      assert.deepStrictEqual(earlier.filter((k) => /^(uxagentprojectfileid|agentconversationmessageid)=/.test(k)).length, PAGE_ROWS.length + 2, `${order}: every row is keyed`);
      // What is there: one page, its four rows as a clean create writes them, one copy of each message, the record as the earlier build wrote it.
      assert.strictEqual(server.state.projects.size, pages + 1, `${order}: one page`);
      assert.deepStrictEqual(rowsOf(server, old.pageId), expectedRows, `${order}: four rows with the contents asked for`);
      assert.deepStrictEqual(server.messagesOf(old.pageId).map((m) => m.message), ['make it', 'Authored by app-builder'], `${order}: one copy of each message`);
      assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), text, `${order}: the record is left exactly as it was`);
    });
  }
});

test('REAL BUNDLE: an equivalent paused create that finds its page creates nothing - holding what was sent, it is published as it is; another name or source is GENPAGE_CREATE_DIVERGED; unreadable is an unknown outcome; another intent is refused - none updated or published', async () => {
  const cases = [
    ['present and matching', () => {}],
    ['another name', (server, id) => { server.state.projects.get(id).name = 'Other name'; }],
    ['another source', (server, id) => { server.filesOf(id).find((f) => f.filename === 'src/pages/page.tsx').content = Buffer.from(SOURCE_2, 'utf8'); }],
    ['unreadable', (server) => { server.failOn = (method) => (method === 'GET' ? 403 : undefined); }],
    ['another intent', () => {}, { turnIntent: 'f'.repeat(64) }],
  ];
  for (const [what, change, extra] of cases) {
    await inWorld(async ({ server, genpage, open, turnsDir }) => {
      loseTheAnswer(server);
      await assert.rejects(genpage.create(CREATE), (e) => e.outcome === 'unknown', what);
      heal(server);
      const { old, text, alias } = pauseUnderEarlierBuild(turnsDir, CREATE);
      const rows = rowsOf(server, old.pageId);
      change(server, old.pageId);
      const writes = server.writes().length;
      const at = mark(server);
      const retry = withPlantedAlias(alias, (make) => open({ make }).create({ ...CREATE, ...extra }));
      if (what === 'present and matching') {
        const adopted = await retry;
        assert.deepStrictEqual([adopted.pageId, adopted.turn.intent, adopted.publish.kind], [old.pageId, old.intentSha256, 'verified']);
        assert.deepStrictEqual(server.writes().slice(writes), ['POST /PublishXml'], 'zero create operations: only the publish');
        assert.deepStrictEqual(rowsOf(server, old.pageId), rows);
      } else {
        const refused = {
          'another name': (e) => e.code === 'GENPAGE_CREATE_DIVERGED' && e.outcome === 'unknown' && /named "Other name"/.test(e.message),
          'another source': (e) => e.code === 'GENPAGE_CREATE_DIVERGED' && e.outcome === 'unknown' && /its source is not the one that was sent/.test(e.message),
          unreadable: (e) => e.code === 'GENPAGE_UNREADABLE' && e.outcome === 'unknown' && e.pageId === old.pageId,
          'another intent': reused,
        }[what];
        await assert.rejects(retry, refused, what);
        heal(server);
        assertNothingWritten(server, at, `${what}: no create, no update, no publish`);
      }
      assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), text, `${what}: the record is left exactly as it was`);
    });
  }
});

test('REAL BUNDLE: an equivalent paused create whose page and files were deleted but whose turn message is left collides on that message key and rolls the whole retry back; with the messages deleted too, it makes the page again under the saved page ID', async () => {
  for (const messagesToo of [false, true]) {
    await inWorld(async ({ server, genpage, open, turnsDir }) => {
      loseTheAnswer(server);
      await assert.rejects(genpage.create(CREATE), (e) => e.outcome === 'unknown');
      heal(server);
      const { old, text, alias } = pauseUnderEarlierBuild(turnsDir, CREATE);
      const id = old.pageId;
      const messages = server.messagesOf(id).map((m) => m.id);
      // Deleted by hand under the platform's own rule: the project and its files go, its conversation messages are another table and stay (helpers/fake-genpage-server.js).
      server.state.projects.delete(id);
      for (const file of server.filesOf(id)) server.state.files.delete(file.id);
      if (messagesToo) for (const message of messages) server.state.messages.delete(message);
      const pages = server.state.projects.size;
      const at = mark(server);
      const retry = withPlantedAlias(alias, (make) => open({ make }).create(CREATE));
      if (!messagesToo) {
        await assert.rejects(retry, (e) => e.outcome === 'unknown' && e.pageId === id, 'not success');
        assert.ok(server.batches.length > 1 && projectCreates(server.writes().slice(at.writes)).length >= 1, 'the retry sent its create');
        assert.ok(!server.state.projects.has(id), 'the whole retry was rolled back: no page');
        assert.deepStrictEqual(server.filesOf(id), [], 'and no file');
        assert.deepStrictEqual(server.messagesOf(id).map((m) => m.id).sort(), [...messages].sort(), 'and only the message that was left');
        assert.strictEqual(server.published.length, at.published, 'nothing published');
      } else {
        // The limitation: with nothing left under any of its keys, the retry cannot tell the page was ever made, and makes it again under the same ID.
        const made = await retry;
        assert.deepStrictEqual([made.pageId, made.turn.intent], [id, old.intentSha256]);
        assert.strictEqual(server.state.projects.size, pages + 1, 'the page is made again, under the saved page ID');
        assert.deepStrictEqual(server.messagesOf(id).map((m) => m.message), ['make it', 'Authored by app-builder']);
      }
      assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), text);
    });
  }
});

test('REAL BUNDLE: a client with no raw batch post - a two-message turn is GENPAGE_TURN_NOT_ATOMIC with nothing written; a one-message turn sends the keyed page create first, and a partial page left by a failure after it is neither created again nor published by a retry', async () => {
  // Without `postRaw` the SDK writes one request at a time (no change set), so there is no atomic rollback on this path: a failure part way leaves what was written.
  await inWorld(async ({ server, app, open }) => {
    const { postRaw, ...plain } = app.http;
    assert.strictEqual(typeof postRaw, 'function');
    const at = mark(server);
    await assert.rejects(open({ httpClient: plain }).create(CREATE), (e) => e.code === 'GENPAGE_TURN_NOT_ATOMIC' && e.outcome === 'nothing');
    assertNothingWritten(server, at, 'two messages: nothing written');
    assert.strictEqual(server.batches.length, 0);
  });
  await inWorld(async ({ server, app, open, turnsDir }) => {
    const { postRaw, ...plain } = app.http;
    const single = { ...CREATE, agentMessage: '' };
    const pages = server.state.projects.size;
    const writes = server.writes().length;
    // The first source-content upload fails, and every read after it fails: the run cannot settle it.
    server.failOn = (method, p) => {
      if (method !== 'PATCH' || !/\/filecontent$/.test(p)) return undefined;
      server.failOn = (m) => (m === 'GET' ? 403 : undefined);
      return 500;
    };
    let id;
    await assert.rejects(open({ httpClient: plain }).create(single), (e) => { id = e.pageId; return e.outcome === 'unknown'; });
    heal(server);
    assert.deepStrictEqual(server.writes().slice(writes), ['POST /uxagentprojects', 'POST /uxagentprojectfiles', `PATCH /uxagentprojectfiles(${server.filesOf(id)[0].id})/filecontent`], 'the keyed page create first, one request at a time');
    const created = server.requests.find((r) => r.method === 'POST' && r.path === '/uxagentprojects').body;
    assert.strictEqual((typeof created === 'string' ? JSON.parse(created) : created).uxagentprojectid, id, 'the page create carries the page ID as its key');
    assert.strictEqual(server.state.projects.size, pages + 1, 'the partial page remains');
    assert.deepStrictEqual(server.messagesOf(id), [], 'no message');
    const { text, alias } = pauseUnderEarlierBuild(turnsDir, single);
    const at = mark(server);
    await assert.rejects(withPlantedAlias(alias, (make) => open({ make, httpClient: plain }).create(single)), (e) => e.code === 'GENPAGE_CREATE_DIVERGED' && e.outcome === 'unknown' && e.pageId === id);
    assertNothingWritten(server, at, 'the retry neither creates the page again nor publishes it');
    assert.strictEqual(server.state.projects.size, pages + 1);
    assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), text);
  });
});

test('a turn record that cannot establish the original request — an earlier format, a broken file, a malformed adapter answer — is refused, nothing written, the record kept', async () => {
  await inWorld(async ({ server, open, turnsDir }) => {
    fs.mkdirSync(turnsDir, { recursive: true });
    const v1 = `${JSON.stringify({ formatVersion: 1, turnId: TURN, pageId: OTHER, intent: 'a'.repeat(64) })}\n`;
    for (const text of [v1, '', '{"formatVersion":2', `${JSON.stringify({ formatVersion: 2, turnId: TURN })}\n`]) {
      fs.writeFileSync(recordFile(turnsDir), text);
      await assert.rejects(open().update(OTHER, { source: SOURCE, prompt: 'change', turnId: TURN }), (e) => e.code === 'GENPAGE_TURN_STATE_INCOMPLETE' && e.outcome === 'nothing' && /Do not use a new ID merely to retry an unresolved create/.test(e.message), JSON.stringify(text));
      await assert.rejects(open().create({ name: 'X', source: SOURCE, turnId: TURN }), (e) => e.code === 'GENPAGE_TURN_STATE_INCOMPLETE');
      assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), text, 'the record is left exactly as it was');
    }
    const adapters = [
      { get: () => ({ formatVersion: 2, extra: true }), bind: () => null },
      { get: () => null, bind: (id, record) => ({ ...record, pageId: 'not-a-page' }) },
      { get: () => null, bind: (id, record) => ({ ...record, intentSha256: 'b'.repeat(64) }) },
      { get: () => null, bind: () => undefined },
    ];
    for (const turnBindings of adapters) {
      await assert.rejects(open({ turnBindings }).update(OTHER, { source: SOURCE, prompt: 'change', turnId: TURN }), (e) => e.code === 'GENPAGE_TURN_STATE_INCOMPLETE' && e.outcome === 'nothing');
    }
    assert.deepStrictEqual(server.writes(), [], 'nothing written');
  });
});

test('a turn id with no store, a store that cannot be reached, or one that cannot keep the first record is refused with nothing written', async () => {
  await inWorld(async ({ server, open, turnsDir }) => {
    const refusals = [
      [{ turnBindings: undefined }, /no turn record store/],
      [{ turnBindings: { get: () => { throw new Error('disk gone'); }, bind: () => null } }, /disk gone/],
      [{ turnBindings: { get: () => null, bind: () => { throw new Error('disk full'); } } }, /disk full/],
      [{ turnBindings: makeTurnBindingStore(turnsDir, { fs: { ...fs, linkSync: () => { throw Object.assign(new Error('no hard links here'), { code: 'EPERM' }); } } }) }, /second name for a file/],
    ];
    for (const [extra, says] of refusals) {
      const backend = open(extra);
      await assert.rejects(backend.update(OTHER, { source: SOURCE, prompt: 'change', turnId: TURN }), (e) => e.code === 'GENPAGE_TURN_STATE_UNAVAILABLE' && e.outcome === 'nothing' && says.test(e.message), String(says));
      await assert.rejects(backend.create({ name: 'X', source: SOURCE, turnId: TURN }), (e) => e.code === 'GENPAGE_TURN_STATE_UNAVAILABLE' && e.outcome === 'nothing', String(says));
    }
    assert.deepStrictEqual(server.writes(), [], 'nothing written');
    assert.ok(!fs.existsSync(recordFile(turnsDir)), 'no record was left');
    // A backend lent its SDK or compiler cannot name the compiler itself: its owner must.
    await assert.rejects(open({ createSdk: async () => { throw new Error('never made'); } }).update(OTHER, { source: SOURCE, turnId: TURN }), (e) => e.code === 'GENPAGE_TURN_STATE_UNAVAILABLE' && /turnCompilerIdentity/.test(e.message));
  });
});

test('a store that answers a read with nothing at all (undefined) is a malformed answer, not "no record": refused before a bind, nothing written — only null is "no record"', async () => {
  await inWorld(async ({ server, open }) => {
    let binds = 0;
    const counting = (get) => ({ get, bind: (id, record) => { binds += 1; return record; } });
    await assert.rejects(open({ turnBindings: counting(() => undefined) }).update(OTHER, { source: SOURCE, turnId: TURN }), (e) => e.code === 'GENPAGE_TURN_STATE_INCOMPLETE' && e.outcome === 'nothing');
    await assert.rejects(open({ turnBindings: counting(async () => undefined) }).create({ name: 'X', source: SOURCE, turnId: TURN }), (e) => e.code === 'GENPAGE_TURN_STATE_INCOMPLETE' && e.outcome === 'nothing');
    assert.deepStrictEqual([binds, server.writes()], [0, []], 'nothing bound, nothing written');
    // null is "no record": the first use binds the id and writes.
    const first = await open({ turnBindings: counting(() => null) }).update(OTHER, { source: SOURCE, turnId: TURN });
    assert.deepStrictEqual([binds, first.turn.id], [1, TURN]);
  });
});

test('a turn record that cannot be reached, after a create whose outcome is unknown, is advised to be made reachable again or resolved — never to be retried without its id or under a new one', async () => {
  await inWorld(async ({ server, open, turnsDir }) => {
    const args = { name: 'Lost result', source: SOURCE, turnId: TURN };
    loseTheAnswer(server);
    await assert.rejects(open().create(args), (e) => e.outcome === 'unknown');
    heal(server);
    const unreachable = [
      { turnBindings: { get: () => { throw Object.assign(new Error('disk unavailable'), { code: 'EIO' }); }, bind: () => null } },
      { turnBindings: { get: () => null, bind: () => { throw new Error('disk full'); } } },
      { turnBindings: undefined },
      // A store with no record of the turn (another folder) that cannot keep a first one either.
      { turnBindings: makeTurnBindingStore(path.join(path.dirname(turnsDir), 'elsewhere'), { fs: { ...fs, linkSync: () => { throw Object.assign(new Error('no hard links here'), { code: 'EPERM' }); } } }) },
      { createSdk: async () => { throw new Error('never made'); } },
    ];
    for (const extra of unreachable) {
      await assert.rejects(open(extra).create(args), (e) => {
        assert.strictEqual(e.code, 'GENPAGE_TURN_STATE_UNAVAILABLE');
        assert.doesNotMatch(e.message, /leave the turn id out/i);
        assert.match(e.message, /Nothing was changed by this attempt/);
        assert.match(e.message, /may still be unresolved/);
        assert.match(e.message, /Do not run it without its turn id or under a new one/);
        return true;
      }, Object.keys(extra).join());
    }
  });
});
test('readTurnRecord — for a caller that decides what its run is by the turn — answers the record or null, and refuses what a write under the turn would refuse, in the same words', async () => {
  await inWorld(async ({ genpage, turnsDir }) => {
    const store = makeTurnBindingStore(turnsDir);
    assert.strictEqual(await readTurnRecord(store, TURN), null);
    const context = { operation: 'upload-create', appId: null, solution: null, overwriteDeployed: false, navigation: null };
    const created = await genpage.create({ name: 'Read', source: SOURCE, turnId: TURN, turnContext: context });
    const record = await readTurnRecord(store, `{${TURN.toUpperCase()}}`);
    assert.deepStrictEqual([record.operation, record.pageId, record.intentSha256], ['upload-create', created.pageId, created.turn.intent]);
    const refusals = [
      [{ get: () => { throw Object.assign(new Error('disk unavailable'), { code: 'EIO' }); } }, 'GENPAGE_TURN_STATE_UNAVAILABLE'],
      [undefined, 'GENPAGE_TURN_STATE_UNAVAILABLE'],
      [{ get: () => undefined }, 'GENPAGE_TURN_STATE_INCOMPLETE'],
      [{ get: () => ({ formatVersion: 1, turnId: TURN }) }, 'GENPAGE_TURN_STATE_INCOMPLETE'],
    ];
    for (const [given, code] of refusals) {
      await assert.rejects(readTurnRecord(given, TURN), (e) => e.code === code && e.outcome === 'nothing' && !/leave the turn id out/i.test(e.message), code);
    }
    await assert.rejects(readTurnRecord(store, 'not-a-guid'), (e) => e.code === 'GENPAGE_TURN_ID_INVALID');
  });
});

// ── A turn intent refused after this run saved the turn's record ──
// The turn intent a caller keeps is compared by the bind, after the record is written when the turn had none. A refusal there, when THIS run's exclusive write made the
// record, keeps its code and ids but is `partial` and says the record was saved: the turn is now bound to this request, so a retry of it is held to that record. A refusal
// where the record was already there - held when read, or written by a racing run between the read and the bind - changed nothing and says so, as it always did.
const savedThenRefused = (e) => e.code === 'GENPAGE_TURN_ID_REUSED' && e.outcome === 'partial' && e.turnId === TURN
  && /turn intent given with it is that of another request/.test(e.message) && /The turn record was saved, but the page was not changed\./.test(e.message) && !/Nothing was changed/.test(e.message);
// A promise's outcome without asserting it first, so a test can check what was sent before it checks how the call ended.
const settled = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));
const getsSince = (server, from) => server.requests.slice(from).map((r) => `${r.method} ${r.path}`);
const ANOTHER_INTENT = 'f'.repeat(64);
const FRESH_CREATE = { name: 'Fresh', source: SOURCE, dataSources: ['account'], prompt: 'make it', turnId: TURN };
const FRESH_UPDATE = { source: SOURCE_2, prompt: 'change', turnId: TURN };
// The store's exact bytes for a record (engine/features/pages/page-turn-store.js).
const storeBytes = (record) => `${JSON.stringify(record, null, 2)}\n`;

test('REAL BUNDLE: a create under a new turn whose turn intent is another request\'s saves the turn record, then is refused as partial — no request sent, no page made, the record this run wrote kept', async () => {
  await inWorld(async ({ server, open, turnsDir }) => {
    const at = mark(server);
    const [requests, pages] = [server.requests.length, server.state.projects.size];
    const { error, value } = await settled(open().create({ ...FRESH_CREATE, turnIntent: ANOTHER_INTENT }));
    assert.deepStrictEqual([getsSince(server, requests), server.state.projects.size], [[], pages], 'not one request, no page made');
    assertNothingWritten(server, at);
    assert.ok(error, `refused, not ${JSON.stringify(value)}`);
    assert.ok(savedThenRefused(error), `${error.code} ${error.outcome}: ${error.message}`);
    const text = fs.readFileSync(recordFile(turnsDir), 'utf8');
    const record = JSON.parse(text);
    assert.deepStrictEqual([record.turnId, record.operation, record.pageId, error.boundPageId], [TURN, 'create', error.boundPageId, record.pageId], 'the refusal names the page the saved record does');
    assert.strictEqual(text, storeBytes(record), 'written by the store, whole');
    assert.notStrictEqual(record.intentSha256, ANOTHER_INTENT);
    assert.deepStrictEqual(fs.readdirSync(turnsDir), [`${TURN}.json`], 'one record, nothing else left in the folder');
  });
});

test('REAL BUNDLE: an update under a new turn whose turn intent is another request\'s reads what it must, saves the turn record, then is refused as partial — reads only, the page and its history as they were', async () => {
  await inWorld(async ({ server, open, turnsDir }) => {
    const at = mark(server);
    const [requests, messages, source] = [server.requests.length, server.messagesOf(OTHER).length, sourceOf(server, OTHER)];
    const { error, value } = await settled(open().update(OTHER, { ...FRESH_UPDATE, turnIntent: ANOTHER_INTENT }));
    const sent = getsSince(server, requests);
    assertNothingWritten(server, at);
    assert.ok(sent.length > 0 && sent.every((r) => r.startsWith('GET ')), `the page is read before the bind, and nothing else is sent: ${sent.join(', ')}`);
    assert.deepStrictEqual([sourceOf(server, OTHER), server.messagesOf(OTHER).length], [source, messages], 'the page and its history as they were');
    assert.ok(error, `refused, not ${JSON.stringify(value)}`);
    assert.ok(savedThenRefused(error), `${error.code} ${error.outcome}: ${error.message}`);
    assert.strictEqual(error.boundPageId, OTHER);
    const record = JSON.parse(fs.readFileSync(recordFile(turnsDir), 'utf8'));
    assert.deepStrictEqual([record.turnId, record.operation, record.pageId], [TURN, 'update', OTHER]);
  });
});

test('REAL BUNDLE: the record a partial refusal saved is read back whole by another process, a repeat of the refused request is refused with nothing changed and no rewrite, and the request the record holds goes on under it', async () => {
  for (const [what, call, args] of [['create', (b, a) => b.create(a), FRESH_CREATE], ['update', (b, a) => b.update(OTHER, a), FRESH_UPDATE]]) {
    await inWorld(async ({ server, open, turnsDir }) => {
      let requests = server.requests.length;
      const first = await settled(call(open(), { ...args, turnIntent: ANOTHER_INTENT }));
      const firstSent = getsSince(server, requests);
      assert.ok(first.error && savedThenRefused(first.error), `${what}: ${first.error ? `${first.error.outcome}: ${first.error.message}` : 'not refused'}`);
      const text = fs.readFileSync(recordFile(turnsDir), 'utf8');
      const stat = fs.statSync(recordFile(turnsDir));
      // A process of its own opens the store on the same folder: the record is on disk, complete, and exactly what the refusal named.
      const read = spawnSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', 'host', 'page-turn-store.js'))}).makeTurnBindingStore(${JSON.stringify(turnsDir)}).get(${JSON.stringify(TURN)})))`], { encoding: 'utf8', windowsHide: true });
      assert.strictEqual(read.status, 0, read.stderr);
      const reopened = JSON.parse(read.stdout);
      assert.strictEqual(storeBytes(reopened), text, `${what}: the record another process reads is the one written`);
      assert.strictEqual(reopened.pageId, first.error.boundPageId);

      const at = mark(server);
      requests = server.requests.length;
      const again = await settled(call(open(), { ...args, turnIntent: ANOTHER_INTENT }));
      assert.ok(again.error && reused(again.error) && /turn intent given with it is that of another request/.test(again.error.message) && /Nothing was changed\./.test(again.error.message), `${what}: ${again.error && again.error.message}`);
      assert.deepStrictEqual(Object.keys(again.error).sort(), Object.keys(first.error).sort(), `${what}: the same fields`);
      assert.deepStrictEqual([again.error.code, again.error.turnId, again.error.boundPageId], [first.error.code, first.error.turnId, first.error.boundPageId]);
      // The update's record is held now, so this is a retry: it looks at the published copy first (this page has none: one read).
      const publishedFirst = what === 'update' ? [`GET /uxagentprojects(${OTHER})?$select=uxagentprojectid,name`] : [];
      assert.deepStrictEqual(getsSince(server, requests), [...publishedFirst, ...firstSent], `${what}: the same reads, and nothing sent after them`);
      assertNothingWritten(server, at);
      const after = fs.statSync(recordFile(turnsDir));
      assert.deepStrictEqual([fs.readFileSync(recordFile(turnsDir), 'utf8'), after.ino, after.mtimeMs, fs.readdirSync(turnsDir)], [text, stat.ino, stat.mtimeMs, [`${TURN}.json`]], `${what}: not written again`);

      // The request the record holds - the same one without another's intent - is this turn, and goes on under the intent the record holds.
      const done = await call(open(), args);
      assert.deepStrictEqual([done.pageId, done.turn.id, done.turn.intent], [reopened.pageId, TURN, reopened.intentSha256], what);
      assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), text);
    });
  }
});

test('REAL BUNDLE: a racing run that writes the turn record between this run\'s read and its bind owns it — this run\'s refusal changed nothing, says so, sends nothing, and the winner\'s bytes stay', async () => {
  const { makeTurnRecord } = require('../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  // The racing run's record: the very record this run would write (the same request, so the same bytes), or another request's under the same id.
  const sameRequest = (record) => record;
  const otherRequest = (record) => makeTurnRecord({ ...record, requestSha256: 'a'.repeat(64) });
  const cases = [
    ['create, the same request', (b, a) => b.create(a), FRESH_CREATE, sameRequest, ANOTHER_INTENT, /turn intent given with it is that of another request/],
    ['update, the same request', (b, a) => b.update(OTHER, a), FRESH_UPDATE, sameRequest, ANOTHER_INTENT, /turn intent given with it is that of another request/],
    ['update, another request', (b, a) => b.update(OTHER, a), FRESH_UPDATE, otherRequest, undefined, /bound to other content/],
  ];
  for (const [what, call, args, winnerOf, turnIntent, why] of cases) {
    await inWorld(async ({ server, open, turnsDir }) => {
      const store = makeTurnBindingStore(turnsDir);
      const racer = makeTurnBindingStore(turnsDir);
      let winner;
      // The store this run is handed reads the folder before the race and binds after it: every argument reaches the store as it was given.
      const racing = { get: (id) => store.get(id), bind: (id, record, ...rest) => { racer.bind(id, winnerOf(record)); winner = fs.readFileSync(recordFile(turnsDir), 'utf8'); return store.bind(id, record, ...rest); } };
      const at = mark(server);
      const requests = server.requests.length;
      const { error, value } = await settled(call(open({ turnBindings: racing }), { ...args, ...(turnIntent ? { turnIntent } : {}) }));
      const sent = getsSince(server, requests);
      assertNothingWritten(server, at, `${what}: nothing written`);
      assert.ok(sent.every((r) => r.startsWith('GET ')), `${what}: reads only: ${sent.join(', ')}`);
      assert.ok(error, `${what}: refused, not ${JSON.stringify(value)}`);
      assert.ok(reused(error) && why.test(error.message) && /Nothing was changed\./.test(error.message), `${what}: ${error.outcome}: ${error.message}`);
      assert.ok(winner, `${what}: the racing run wrote first`);
      assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), winner, `${what}: the winner's bytes`);
      assert.strictEqual(error.boundPageId, JSON.parse(winner).pageId);
    });
  }
});

test('REAL BUNDLE: a caller\'s own two-method store that hands its arguments across a MessagePort is called with the contract\'s two arguments, keeps the record, and answers as it always did — another request\'s turn intent changed nothing, a turn without one goes on', async () => {
  const { MessageChannel } = require('node:worker_threads');
  // The ids a run mints (pages, files) differ from world to world; their order of appearance in the requests does not.
  const shape = (trace) => {
    const ids = new Map();
    return trace.map((r) => r.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (g) => {
      if (!ids.has(g.toLowerCase())) ids.set(g.toLowerCase(), `<id ${ids.size}>`);
      return ids.get(g.toLowerCase());
    }));
  };
  const cases = [
    ['create, another request\'s intent', (b, a) => b.create(a), FRESH_CREATE, ANOTHER_INTENT],
    ['update, another request\'s intent', (b, a) => b.update(OTHER, a), FRESH_UPDATE, ANOTHER_INTENT],
    ['create, no intent', (b, a) => b.create(a), FRESH_CREATE, undefined],
    ['update, no intent', (b, a) => b.update(OTHER, a), FRESH_UPDATE, undefined],
  ];
  for (const [what, call, args, turnIntent] of cases) {
    const given = { ...args, ...(turnIntent ? { turnIntent } : {}) };
    // The same call with the store this plugin ships: what is sent around the bind, which a caller's adapter must not change.
    const builtIn = await inWorld(async ({ server, open }) => {
      const requests = server.requests.length;
      const out = await settled(call(open(), given));
      return { trace: shape(getsSince(server, requests)), out };
    });
    await inWorld(async ({ server, open, turnsDir }) => {
      const disk = makeTurnBindingStore(turnsDir);
      const { port1, port2 } = new MessageChannel();
      const arities = [];
      // The adapter's far side keeps the records; what reaches it is a structured clone, as a host that keeps its turns in a worker or another realm hands them on.
      port2.on('message', ({ method, sent }) => {
        try {
          port2.postMessage({ value: disk[method](...sent) });
        } catch (error) {
          port2.postMessage({ error: String(error && error.message) });
        }
      });
      const across = (method, sent) => new Promise((resolve, reject) => {
        port1.once('message', (m) => (m.error ? reject(new Error(m.error)) : resolve(m.value)));
        port1.postMessage({ method, sent });
      });
      const adapter = { get: (...a) => across('get', a), bind: (...a) => { arities.push(a.length); return across('bind', a); } };
      try {
        const at = mark(server);
        const requests = server.requests.length;
        const out = await settled(call(open({ turnBindings: adapter }), given));
        assert.deepStrictEqual(arities, [2], `${what}: bound once, with the two arguments of the store contract (${out.error ? out.error.message : 'answered'})`);
        const text = fs.readFileSync(recordFile(turnsDir), 'utf8');
        const record = JSON.parse(text);
        assert.strictEqual(text, storeBytes(record), `${what}: the record kept, whole`);
        assert.deepStrictEqual(shape(getsSince(server, requests)), builtIn.trace, `${what}: the same requests as with the store this plugin ships`);
        if (turnIntent) {
          assertNothingWritten(server, at, `${what}: nothing written`);
          assert.ok(out.error, `${what}: refused, not ${JSON.stringify(out.value)}`);
          assert.deepStrictEqual([out.error.code, out.error.outcome, out.error.turnId, out.error.boundPageId], ['GENPAGE_TURN_ID_REUSED', 'nothing', TURN, record.pageId], `${what}: ${out.error.message}`);
          assert.strictEqual(out.error.message, `turn ${TURN} is bound to another request \u2014 the turn intent given with it is that of another request \u2014 and a turn id names one intended edit only. Nothing was changed. Give the same request again to retry it; a new approved edit gets a new turn id.`);
          assert.deepStrictEqual(Object.keys(out.error).sort(), Object.keys(builtIn.out.error).sort(), `${what}: the same fields`);
        } else {
          assert.ok(out.value, `${what}: ${out.error && out.error.message}`);
          assert.deepStrictEqual([out.value.pageId, out.value.turn.id, out.value.turn.intent], [record.pageId, TURN, record.intentSha256], what);
          assert.deepStrictEqual(Object.keys(out.value).sort(), Object.keys(builtIn.out.value).sort(), `${what}: the same answer`);
        }
      } finally {
        port1.close();
      }
    });
  }
});

test('REAL BUNDLE: a racing run that takes the record\'s name inside the plugin\'s own store\'s write owns it — the store knows its write lost, and this run\'s refusal changed nothing, says so, sends nothing, and the winner\'s bytes stay', async () => {
  const { makeTurnRecord } = require('../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  const sameRequest = (record) => record;
  const otherRequest = (record) => makeTurnRecord({ ...record, requestSha256: 'a'.repeat(64) });
  const cases = [
    ['create, the same request', (b, a) => b.create(a), FRESH_CREATE, sameRequest, ANOTHER_INTENT, /turn intent given with it is that of another request/],
    ['update, the same request', (b, a) => b.update(OTHER, a), FRESH_UPDATE, sameRequest, ANOTHER_INTENT, /turn intent given with it is that of another request/],
    ['update, another request', (b, a) => b.update(OTHER, a), FRESH_UPDATE, otherRequest, undefined, /bound to other content/],
  ];
  for (const [what, call, args, winnerOf, turnIntent, why] of cases) {
    await inWorld(async ({ server, open, turnsDir }) => {
      const racer = makeTurnBindingStore(turnsDir);
      let winner;
      // The store is the one this plugin makes, handed to the run as it is; the race is inside its exclusive write: the finished sibling is about to be linked to the
      // record's name when a racing run binds that name first, so the link finds it taken.
      const linkSync = (from, to) => {
        if (!winner && path.basename(to) === `${TURN}.json`) {
          racer.bind(TURN, winnerOf(JSON.parse(fs.readFileSync(from, 'utf8'))));
          winner = fs.readFileSync(to, 'utf8');
        }
        return fs.linkSync(from, to);
      };
      const at = mark(server);
      const requests = server.requests.length;
      const { error, value } = await settled(call(open({ turnBindings: makeTurnBindingStore(turnsDir, { fs: { ...fs, linkSync } }) }), { ...args, ...(turnIntent ? { turnIntent } : {}) }));
      const sent = getsSince(server, requests);
      assertNothingWritten(server, at, `${what}: nothing written`);
      assert.ok(sent.every((r) => r.startsWith('GET ')), `${what}: reads only: ${sent.join(', ')}`);
      assert.ok(error, `${what}: refused, not ${JSON.stringify(value)}`);
      assert.ok(winner, `${what}: the racing run wrote first`);
      assert.deepStrictEqual([error.code, error.outcome], ['GENPAGE_TURN_ID_REUSED', 'nothing'], `${what}: ${error.message}`);
      assert.ok(why.test(error.message) && /Nothing was changed\./.test(error.message), `${what}: ${error.message}`);
      assert.strictEqual(fs.readFileSync(recordFile(turnsDir), 'utf8'), winner, `${what}: the winner's bytes`);
      assert.strictEqual(error.boundPageId, JSON.parse(winner).pageId);
    });
  }
});
// ── Without a turn id, nothing changes ──

test('REAL BUNDLE: without a turn id no store is needed, no turn is answered, and an update mints its own turn identity as before', async () => {
  await inWorld(async ({ server, open, turnsDir }) => {
    let minted = 0;
    const bare = open({ turnBindings: undefined, newTurnId: () => { minted += 1; return TURN_2; } });
    const updated = await bare.update(OTHER, { source: SOURCE, prompt: 'change', turnIntent: null, turnContext: null, turnId: undefined });
    assert.strictEqual('turn' in updated, false);
    assert.strictEqual(minted, 1, 'one identity minted for the update');
    const created = await bare.create({ name: 'Plain', source: SOURCE, dataSources: ['account'] });
    assert.strictEqual('turn' in created, false);
    assert.ok(server.state.projects.has(created.pageId));
    assert.ok(!fs.existsSync(turnsDir), 'nothing was recorded');
  });
});

test('REAL BUNDLE: a turn id changes nothing that is sent but the turn\'s identity — the same update with and without one sends the same requests', async () => {
  const run = (extra) => inWorld(async ({ server, open }) => {
    const out = await open({ newTurnId: () => TURN }).update(OTHER, { source: SOURCE, prompt: 'change', ...extra });
    return { requests: server.requests.map((r) => `${r.method} ${r.path}`), messages: server.messagesOf(OTHER).map((m) => [m.id, m.message]), publish: out.publish.kind };
  });
  assert.deepStrictEqual(await run({ turnId: TURN }), await run({}));
});
