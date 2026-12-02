'use strict'; // @test area=genpage layer=root kind=pin
// The moments at which the page backend (lib/genpage-sdk.js) and the app component limit (lib/app-component-scope.js) take what they reach
// outside themselves, and the receiver each is called with — recorded from the code before it moved into the engine
// (helpers/record-genpage-backend-captures.js, fixtures/genpage-backend-captures.json) — and probed here at the old paths: a replacement
// made AFTER the file loaded is seen where the base looked the member up when it ran, and not seen where the base took it at load.
require('./helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const nodeBuffer = require('node:buffer');
const { record, FIXTURE } = require('./helpers/record-genpage-backend-captures.js');
const pageTurnIntent = require('../lib/page-turn-intent.js');
const makerSdk = require('../lib/maker-sdk.js');
const genpageSdk = require('../lib/genpage-sdk.js');
const { makeAppComponentScope } = require('../lib/app-component-scope.js');
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE: accountTable } = require('./helpers/fake-genpage-server.js');

const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Hello</div>; }\n";
const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const APP = '11111111-2222-4333-8444-555555555555';

function swap(holder, key, replacement, fn) {
  const original = holder[key];
  holder[key] = replacement(original);
  return Promise.resolve().then(fn).finally(() => { holder[key] = original; });
}
function server() {
  const s = new FakeGenPageServer();
  s.serveTable(accountTable);
  return s;
}

test('the capture table is the one recorded from the code before the move', () => {
  assert.deepStrictEqual(record(), JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
});

test('load: a library function the backend took when it loaded is the one it still holds after the library export is replaced', async () => {
  const original = pageTurnIntent.normalizeTurnId;
  await swap(pageTurnIntent, 'normalizeTurnId', () => () => 'replaced', () => {
    assert.strictEqual(require('../lib/genpage-sdk.js').normalizeTurnId, original);
  });
});

test('call, module: a page id is minted by node:crypto randomUUID as it stands when the id is needed, called on the crypto module', async () => {
  const seen = [];
  const genpage = genpageSdk.makeGenpageSdk(INSTANCE, { httpClient: server().http() });
  try {
    await swap(crypto, 'randomUUID', (original) => function probe() { seen.push(this); return original.call(crypto); }, async () => {
      await genpage.create({ name: 'Probe', source: SOURCE, dataSources: 'account', model: 'm1', prompt: 'p', agentMessage: 'a' });
    });
  } finally {
    await genpage.dispose();
  }
  assert.ok(seen.length > 0, 'the replacement made after the backend was made is the one used');
  assert.ok(seen.every((self) => self === crypto), 'called as a method of node:crypto');
});

test('call, bare: the SDK is made by lib/maker-sdk.js createMakerSdk as it stands when the first operation runs, called with no receiver', async () => {
  const seen = [];
  const genpage = genpageSdk.makeGenpageSdk(INSTANCE, { httpClient: server().http() });
  try {
    await swap(makerSdk, 'createMakerSdk', (original) => function probe(...args) { seen.push(this); return original.apply(this, args); }, async () => {
      await genpage.enumerateEnv();
    });
  } finally {
    await genpage.dispose();
  }
  assert.deepStrictEqual(seen, [undefined]);
});

test('call, new: a published page is decoded by a TextDecoder looked up when the published copy is read', async () => {
  const made = [];
  const genpage = genpageSdk.makeGenpageSdk(INSTANCE, { httpClient: server().http() });
  try {
    const asked = { name: 'Probe', source: SOURCE, dataSources: 'account', model: 'm1', prompt: 'p', agentMessage: 'a' };
    const created = await genpage.create(asked);
    await swap(globalThis, 'TextDecoder', (Original) => class Probe extends Original {
      constructor(...args) { super(...args); made.push(JSON.stringify(args)); }
    }, async () => {
      assert.strictEqual((await genpage.publishedDiffers(created.pageId, asked)).ok, true);
    });
  } finally {
    await genpage.dispose();
  }
  assert.ok(made.includes('["utf-8",{"fatal":true,"ignoreBOM":true}]'), made.join(' '));
});

test('call, bare: a workspace folder is removed by node:fs rmSync as it stands when the backend is disposed, called with no receiver', async () => {
  const seen = [];
  const genpage = genpageSdk.makeGenpageSdk(INSTANCE, { httpClient: server().http() });
  await genpage.enumerateEnv();
  await swap(fs, 'rmSync', (original) => function probe(dir, options) { if (options && options.maxRetries === 5) seen.push(this); return original(dir, options); }, () => genpage.dispose());
  assert.deepStrictEqual(seen, [undefined]);
});

test('app limit — call, bare: a refusal is made with lib/maker-sdk.js SdkError as it stands when the request is refused', async () => {
  const scope = makeAppComponentScope();
  const wrapped = scope.wrap({ post: async () => ({ status: 204 }), postRaw: async () => ({ status: 204 }) });
  class Probe extends makerSdk.SdkError {}
  await swap(makerSdk, 'SdkError', () => Probe, () => scope.limit(APP, { views: [] }, async () => {
    await assert.rejects(wrapped.postRaw(`${API}/AddAppComponents`, 'not json'), (error) => error instanceof Probe && error.code === 'APP_COMPONENTS_NOT_LIMITED');
  }));
});

test('app limit — call, bare: a guarded pin it holds back is answered with node:crypto randomUUID as it stands then, called with no receiver', async () => {
  const seen = [];
  const scope = makeAppComponentScope();
  const wrapped = scope.wrap({ post: async () => ({ status: 204 }), postRaw: async () => ({ status: 204 }) });
  const pin = [
    '--batch_1', 'Content-Type: multipart/mixed;boundary=changeset_2', '',
    '--changeset_2', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
    `PATCH ${API}/appmodules(${APP}) HTTP/1.1`, 'If-Match: W/"7"', '', '{}',
    '--changeset_2', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 2', '',
    `POST ${API}/AddAppComponents HTTP/1.1`, '', JSON.stringify({ AppId: APP, Components: [] }),
    '--changeset_2', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 3', '',
    `PATCH ${API}/appmodules(${APP})?$select=appmoduleid HTTP/1.1`, 'Prefer: return=representation', '', '{}',
    '--changeset_2--', '--batch_1--', '',
  ].join('\r\n');
  let answer;
  await swap(crypto, 'randomUUID', () => function probe() { seen.push(this); return `0000000${seen.length}-0000-4000-8000-000000000000`; }, () => scope.limit(APP, { views: [] }, async () => {
    answer = await wrapped.postRaw(`${API}/$batch`, pin);
  }));
  assert.deepStrictEqual(seen, [undefined, undefined]);
  assert.match(answer.headers['content-type'], /boundary=batchresponse_00000001-/);
  assert.match(answer.body, /changesetresponse_00000002-/);
});

test('app limit — load: node:buffer isUtf8 replaced after the limit loaded does not change how it reads bytes', async () => {
  const scope = makeAppComponentScope();
  const sent = [];
  const wrapped = scope.wrap({ post: async () => ({ status: 204 }), postRaw: async (url, body) => { sent.push(body); return { status: 204 }; } });
  await swap(nodeBuffer, 'isUtf8', () => () => false, () => scope.limit(APP, { views: [] }, async () => {
    await wrapped.postRaw(`${API}/AddAppComponents`, Buffer.from(JSON.stringify({ AppId: APP, Components: [] })));
  }));
  assert.deepStrictEqual(sent, [], 'read as UTF-8 JSON, nothing left to send: answered with no content');
});
