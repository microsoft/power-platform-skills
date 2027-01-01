'use strict'; // @test area=hosts layer=root kind=behaviour
// PROBES of the write root as it is today (engine/gates/write-root.js) with the page backend (scripts/host/genpage-sdk.js
// `makeGenpageSdk`, on its default path: the real bundle, a throwaway workspace) given a root's client as its `httpClient`, over
// the evidenced Node port and a loopback server that answers as the fake page service does (helpers/fake-genpage-server.js). They
// state which of the root's clients the backend can create and read a page through, what the backend says when the root refuses,
// and what the backend's dispose() leaves of the root.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE, batchType } = require('../helpers/fake-genpage-server.js');
const { evidencedRoot, serve, settle } = require('../helpers/write-root-probe.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.write-root-genpage-probe';
const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Hello</div>; }\n";
const CREATE = { name: 'Overview', source: Buffer.from(SOURCE), dataSources: 'Account', model: 'gpt-4.1', prompt: 'Make an overview', agentMessage: 'Made it' };

// The fake page service behind a loopback origin. The fake speaks INSTANCE's URLs, so the origin is swapped both ways: in a
// `$batch` body (each part names its absolute URL, e.g. `POST http://127.0.0.1:<port>/api/data/v9.0/uxagentprojects HTTP/1.1`)
// on the way in, and in a text answer (a part's `OData-EntityId`) on the way out. A JSON write's body is handed over parsed and a
// file's content (`PATCH …/filecontent`, application/octet-stream) as bytes, as the fake's own transport takes them.
async function pageService() {
  const fake = new FakeGenPageServer();
  fake.serveTable(ACCOUNT_TABLE);
  const client = fake.http();
  let origin = null;
  const server = await serve(async (s) => {
    const url = INSTANCE + s.url;
    const type = String(s.headers['content-type'] || '');
    const headers = Object.fromEntries(Object.entries(s.headers).filter(([k]) => /^(if-match|prefer|mscrm\.|consistency|content-type)/i.test(k)));
    let a;
    if (s.method === 'GET') a = await client.get(url, { headers });
    else if (s.method === 'DELETE') a = await client.delete(url, { headers });
    else if (s.url.endsWith('/$batch')) a = await client.postRaw(url, s.body.toString('utf8').split(origin).join(INSTANCE), { headers });
    else if (/json/.test(type)) a = await client[s.method.toLowerCase()](url, s.body.length ? JSON.parse(s.body.toString('utf8')) : undefined, { headers });
    else a = await client.patchRaw(url, new Uint8Array(s.body), { headers });
    const text = typeof a.body === 'string';
    const bytes = a.body instanceof Uint8Array;
    return {
      status: a.status,
      headers: { ...(a.headers || {}), ...(bytes ? { 'Content-Type': 'application/octet-stream' } : {}), ...batchType(a.body) },
      body: a.body === undefined || a.body === null ? undefined : text ? a.body.split(INSTANCE).join(origin) : a.body,
    };
  });
  origin = server.origin;
  return { fake, server };
}
const rootOn = (origin) => evidencedRoot(origin, { dataverse: { audience: 'dataverse', getToken: () => TOKEN } });

test('the page backend over a client the view\'s bind made: a page is created, published and read back through the gate — every send names its own logical send, signed with the Dataverse credential', async () => {
  const { fake, server } = await pageService();
  try {
    const root = rootOn(server.origin);
    const session = root.connect('dataverse');
    const top = root.views((_clients, bind) => ({ client: bind(session, 'dataverse') }));
    const genpage = makeGenpageSdk(server.origin, { httpClient: top.client });
    const out = await genpage.create(CREATE);
    assert.equal(out.publish.kind, 'verified');
    assert.deepEqual(fake.published, [out.pageId]);
    const page = await genpage.read(out.pageId);
    assert.equal(page.name, 'Overview');
    assert.equal(page.source, SOURCE);
    const attempts = root.attempts();
    assert.equal(attempts.length, server.seen.length);
    assert.ok(attempts.every((a) => a.offer !== null));
    assert.equal(new Set(attempts.map((a) => a.offer)).size, attempts.length, 'no retry here: each attempt is its own send, a $batch one send');
    assert.ok(server.seen.every((s) => s.auth === `Bearer ${TOKEN}`));

    // dispose() ends the backend and its workspace, not the root: the root's clients still send, and the root still ends cleanly.
    assert.deepEqual(await genpage.dispose(), { left: [] });
    assert.equal(await settle(genpage.read(out.pageId)), 'GENPAGE_BACKEND_CLOSED');
    const sent = server.seen.length;
    assert.equal((await top.dataverse.get(`${server.origin}/api/data/v9.0/uxagentprojects(${out.pageId})`)).status, 200);
    assert.equal(server.seen.length, sent + 1);
    assert.deepEqual(await root.end(), { status: 'ok', error: null, cleanup: [] });
  } finally {
    await server.close();
  }
});

// The backend never hands the SDK the client it was given: it wraps it first (genpage-sdk.js `watchThrottles`, a Proxy over a target
// of its own, and host/app-component-scope.js `wrap`), so the SDK's shim never proxies the frozen member itself. Nothing in the
// backend or the root names this composition.
test('the page backend over a FROZEN view member also creates a page through the gate — only because the backend wraps the client before the SDK sees it', async () => {
  const { server } = await pageService();
  try {
    const root = rootOn(server.origin);
    root.connect('dataverse');
    const member = root.views().dataverse;
    assert.equal(Object.isFrozen(member), true);
    const genpage = makeGenpageSdk(server.origin, { httpClient: member });
    assert.equal((await genpage.create(CREATE)).publish.kind, 'verified');
    assert.ok(root.attempts().length > 0 && root.attempts().every((a) => a.offer !== null));
    assert.deepEqual(await genpage.dispose(), { left: [] });
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

// What the root refuses is never sent, and the backend reads the refused metadata read as a page that cannot be compiled: its
// error says the data source's metadata "could not be read", and nothing of the root's reason (no ticket, or a role that does not
// send that read) reaches it.
for (const [what, clientOf] of [
  ['the root\'s session client (no ticket)', (root) => root.connect('dataverse')],
  ['a command-state view member (not its read)', (root) => { root.connect('command-state'); return root.views()['command-state']; }],
]) {
  test(`the page backend over ${what}: nothing is sent, and the backend reports the root's refusal as unreadable table metadata`, async () => {
    const { server } = await pageService();
    try {
      const root = rootOn(server.origin);
      const genpage = makeGenpageSdk(server.origin, { httpClient: clientOf(root) });
      await assert.rejects(genpage.create(CREATE), (e) => e.code === 'VALIDATION_ERROR'
        && /was not created \(nothing was written\)/.test(e.message)
        && /the metadata of data source 'account' could not be read/.test(e.message)
        && !/ticket|refused|command-state/.test(e.message));
      assert.equal(server.seen.length, 0);
      assert.equal(root.attempts().length, 0);
      assert.deepEqual(await genpage.dispose(), { left: [] });
      assert.equal((await root.end()).status, 'ok');
    } finally {
      await server.close();
    }
  });
}

test('the page backend over a bound client after the root ended: nothing is sent', async () => {
  const { server } = await pageService();
  try {
    const root = rootOn(server.origin);
    const session = root.connect('dataverse');
    const top = root.views((_clients, bind) => ({ client: bind(session, 'dataverse') }));
    assert.equal((await root.end()).status, 'ok');
    const genpage = makeGenpageSdk(server.origin, { httpClient: top.client });
    assert.equal(typeof await settle(genpage.create(CREATE)), 'string');
    assert.equal(server.seen.length, 0);
    assert.equal(root.attempts().length, 0);
    assert.deepEqual(await genpage.dispose(), { left: [] });
  } finally {
    await server.close();
  }
});
