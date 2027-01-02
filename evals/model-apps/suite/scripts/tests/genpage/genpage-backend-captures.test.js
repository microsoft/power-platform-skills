'use strict'; // @test area=genpage layer=root kind=pin
// The moments at which the page backend (host/genpage-sdk.js) and the app component limit (host/app-component-scope.js) take what they reach
// outside themselves, and the receiver each is called with — recorded from the code before it moved into the engine
// (helpers/record-genpage-backend-captures.js, fixtures/genpage-backend-captures.json) — and probed here at the old paths: a replacement
// made AFTER the file loaded is seen where the base looked the member up when it ran, and not seen where the base took it at load.
// The receiver each load-time function is called with, and which members of a module loaded on demand each operation reads, are probed
// in a process of their own (helpers/probe-genpage-backend-hand-ins.js) and compared with the base's own answer kept in the fixture.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const nodeBuffer = require('node:buffer');
// FILES are the two files as the table names them (`from`): their paths at the recorded commit, kept as recorded.
const { FIXTURE, PROBE, FILES: [RECORDED_BINDING] } = require('../helpers/record-genpage-backend-captures.js');
const pageTurnIntent = require('../../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const genpageSdk = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { makeAppComponentScope } = require('../../../../../../plugins/model-apps/scripts/host/app-component-scope.js');
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE: accountTable } = require('../helpers/fake-genpage-server.js');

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

const TABLE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const PLUGIN = path.join(PLUGIN_ROOT);
// A module the table names beside the binding that a recorded move took elsewhere (helpers/module-history.js) is read where it is now.
const MOVES = require('../helpers/module-history.js').readMoves();
const libFile = (spec) => { const file = path.resolve(PLUGIN, 'scripts', 'lib', spec); const rel = path.relative(PLUGIN, file).split(path.sep).join('/'); return fs.existsSync(file) || !MOVES.has(rel) ? file : path.join(PLUGIN, ...MOVES.get(rel).split('/')); };
let probed;
// The engine's own SHA-256, as the capture table names it (the binding's module path at the recorded commit).
const ENGINE_SHA256 = '../../engine/support/hash.js sha256';
function probe() {
  if (!probed) {
    const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
    probed = JSON.parse(execFileSync(process.execPath, [PROBE, PLUGIN], { env, encoding: 'utf8' }));
  }
  return probed;
}

test('receivers: every function the base took at load and called bare is called with no receiver, as the base called it', () => {
  const { receivers, direct, hashed } = probe();
  assert.strictEqual(hashed, true, 'the engine took the binding\'s optional hash port in the probe, as on a real run');
  const binding = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const engineFile = fs.readFileSync(path.join(PLUGIN, 'engine', 'features', 'app', 'genpage-backend.js'), 'utf8');
  const engineTakes = (row) => {
    const at = path.relative(path.join(PLUGIN, 'engine', 'features', 'app'), libFile(row.module)).split(path.sep).join('/');
    const line = engineFile.split(/\r?\n/).find((l) => l.startsWith('const {') && l.includes(`require('${at.startsWith('.') ? at : `./${at}`}')`));
    return Boolean(line && new RegExp(`[{,]\\s*${row.name}\\s*[,}]`).test(line));
  };
  const rows = TABLE.rows.filter((row) => row.from === RECORDED_BINDING && row.moment === 'load' && row.receiver === 'bare');
  assert.ok(rows.length > 40, 'the table lists the binding\'s load-time functions');
  const unaccounted = [];
  for (const row of rows) {
    const label = `${row.module} ${row.name}`;
    const handed = direct.some((member) => member.endsWith(`.${row.name}`));
    const reached = label in TABLE.receivers;
    const owned = !row.module.startsWith('node:') && engineTakes(row);
    const holder = row.module.startsWith('node:') ? require(row.module) : require(libFile(row.module));
    const exported = binding[row.name] !== undefined && binding[row.name] === holder[row.name];
    if (handed) assert.deepStrictEqual(receivers[label], ['undefined'], `${label}: handed to the engine, called bare`);
    // The engine's own sha256 is the backend's fallback for a host that hands no `hash` port. The binding hands one, so with the port
    // taken no operation calls the fallback, and there is no receiver to compare. (The probe once dropped the optional ports it was
    // asked to take, so the backend fell back to it there, though never on a real run.)
    const fallback = label === ENGINE_SHA256 && hashed === true && !(label in receivers);
    if (reached && !fallback) assert.deepStrictEqual(receivers[label], TABLE.receivers[label], `${label}: called with the receiver the base called it with`);
    if (!handed && !reached && !owned && !exported) unaccounted.push(label);
  }
  assert.deepStrictEqual(unaccounted, [], 'each row is handed (probed bare), reached by an operation, taken by the engine file itself, or re-exported as loaded');
  assert.deepStrictEqual(Object.entries(receivers).filter(([, seen]) => seen.join() !== 'undefined'), [], 'no load-time function is called on a receiver');
});

test('receivers, guarded: a load-time function the base only called is only called — a host that reads its bind, call, apply, name or length fails', () => {
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
  const guarded = JSON.parse(execFileSync(process.execPath, [PROBE, PLUGIN, '--guarded'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const unguarded = probe();
  assert.strictEqual(guarded.direct.length, 16, guarded.direct.join(', '));
  assert.deepStrictEqual(guarded.direct, unguarded.direct);
  for (const member of guarded.direct) {
    const label = Object.keys(guarded.receivers).find((l) => l.endsWith(` ${member.split('.')[1]}`));
    assert.deepStrictEqual(guarded.receivers[label], ['undefined'], `${member}: called bare`);
  }
  assert.deepStrictEqual(guarded.accesses, TABLE.accesses, 'each operation runs as on the base');
});

// A module exports object replaced in require.cache while an operation is reading its members: the base destructured the module ONCE
// (`const { a, b } = require(x)`), so every member that operation reads comes from the exports object it resolved first, and the next
// operation resolves the then-current one afresh.
async function republished(file, members, fn) {
  const id = require.resolve(libFile(file));
  const original = require(id);
  const reads = [];
  const alternate = {};
  for (const name of Object.keys(original)) {
    Object.defineProperty(alternate, name, { enumerable: true, get() { reads.push(`alternate.${name}`); throw new Error(`wrong exports: ${name}`); } });
  }
  const saved = {};
  for (const [name, answer] of Object.entries(members)) {
    saved[name] = Object.getOwnPropertyDescriptor(original, name);
    Object.defineProperty(original, name, {
      configurable: true,
      enumerable: true,
      get() {
        reads.push(`original.${name}`);
        if (reads.length === 1) require.cache[id].exports = alternate;
        return answer === undefined ? saved[name].value : answer;
      },
    });
  }
  try {
    return { result: await fn(), reads };
  } finally {
    require.cache[id].exports = original;
    for (const [name, descriptor] of Object.entries(saved)) Object.defineProperty(original, name, descriptor);
  }
}

test('exports, once per operation: watchThrottles reads every retry helper from the HTTP client exports it resolved first', async () => {
  const names = ['retryAfterMs', 'batchRetryAfterMs', 'isBatchThrottled', 'completeBatchStatus'];
  const fake = { postRaw: async () => ({ status: 204 }) };
  const { result, reads } = await republished('sdk-http-client.js', Object.fromEntries(names.map((n) => [n, undefined])), () => genpageSdk.watchThrottles(fake, () => {}));
  assert.deepStrictEqual(reads, names.map((n) => `original.${n}`));
  assert.strictEqual(typeof result.postRaw, 'function');
  assert.notStrictEqual(result, fake);
});

test('exports, once per operation: placing in an app reads the app layer and its rows from the app components exports it resolved first', async () => {
  const VIEW = '99999999-8888-4777-8666-555555555555';
  const sdk = {
    dataverse: {},
    fetchArtifact: async () => ({ siteMap: { areas: [] }, components: { views: [] } }),
    queryRecords: async () => [{ savedqueryid: VIEW }],
  };
  const lent = genpageSdk.makeGenpageSdk(INSTANCE, { sdk });
  try {
    const { result, reads } = await republished('app-components.js', {
      currentAppLayer: async () => ({ ok: true, appModuleIdUnique: 'aaaaaaaa-0000-4000-8000-000000000000' }),
      appComponentRows: async () => [{ objectid: VIEW }],
    }, () => lent.placeInApp(APP, { dataSources: ['account'] }));
    assert.deepStrictEqual(reads, ['original.currentAppLayer', 'original.appComponentRows']);
    assert.strictEqual(result.appEdited, false);
    assert.deepStrictEqual(result.pinnedViews, []);
  } finally {
    await lent.dispose();
  }
});

test('accesses: each operation reads the members of a module it loads when needed that the base read, in the base\'s order', () => {
  assert.deepStrictEqual(probe().accesses, TABLE.accesses);
});

test('load: a library function the backend took when it loaded is the one it still holds after the library export is replaced', async () => {
  const original = pageTurnIntent.normalizeTurnId;
  await swap(pageTurnIntent, 'normalizeTurnId', () => () => 'replaced', () => {
    assert.strictEqual(require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js').normalizeTurnId, original);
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

test('call, bare: the SDK is made by host/maker-sdk.js createMakerSdk as it stands when the first operation runs, called with no receiver', async () => {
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

test('app limit — call, bare: a refusal is made with host/maker-sdk.js SdkError as it stands when the request is refused', async () => {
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
