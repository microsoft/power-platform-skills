'use strict';
// What one `createColumns` call of a new table's ordinary columns asks of the SDK and of the host's HTTP client, from the moment the SDK is made:
// the ordered reads of the SDK's exports and of the HTTP client's members, every request as it went to the socket (method, URL, headers and body),
// every wait, the call's outcome, and how many times the clock, the randomness and the id source were asked. The clock, the randomness and the
// ids are fixed inputs, so two checkouts given the same inputs record the same trace exactly when they make the same reads and sends.
//
// The base trace a test compares with is made by running this file against a checkout of the build before this change - the stored fixture says how:
//   node evals/model-apps/suite/scripts/tests/helpers/sdk-route-trace.js <checkout> <fixture>
// It writes the file itself: the host's output redaction rewrites a token printed to the console, so a fixture piped from stdout would
// not be the trace. Every id is a fixed input at its source - the SDK's from the host's id port, the fake service's from its own node:crypto
// randomUUID, seeded while its modules load (seededFake) - so the requests are compared as their bytes, ids and all: an id drawn in another order,
// or one more draw, is a different trace. The workspace each call makes is removed when it ends.
// It requires every product module, and the fake service, from the checkout it is handed, and nothing of the one it lives in. With `heard`, the
// call goes through a recorder when the checkout has one (transport/dataverse-requests.js openRecorder), as the build makes it.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const KINDS = Object.freeze(['healthy', 'refused', 'no postRaw', 'leased', 'lease finished']);
const SOLUTION = 'ContosoTrace';
const TOKEN = 'sdk-route-trace-token-0123456789';

function textOf(body) {
  if (body === undefined || body === null) return body;
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) return { base64: Buffer.from(body).toString('base64') };
  return JSON.stringify(body);
}

// The fake service takes node:crypto's randomUUID once, as each of its modules loads (`const { randomUUID } = require('node:crypto')`), so its
// ids are seeded there: its own modules (those under this folder) are loaded afresh while randomUUID answers a counter, and the module cache is
// put back as it was, so nothing else in the process sees the seeded copies or the counter.
function seededFake(root) {
  const crypto = require('node:crypto');
  const dir = path.join(root, 'evals/model-apps/suite/scripts/tests/helpers') + path.sep;
  const own = (key) => key.startsWith(dir);
  const before = Object.fromEntries(Object.keys(require.cache).filter(own).map((key) => [key, require.cache[key]]));
  const drawn = { count: 0 };
  const real = crypto.randomUUID;
  for (const key of Object.keys(before)) delete require.cache[key];
  crypto.randomUUID = () => { drawn.count += 1; return `5eed0000-0000-4000-8000-${String(drawn.count).padStart(12, '0')}`; };
  try {
    return { ...require(path.join(dir, 'fake-lifecycle-org.js')), drawn };
  } finally {
    crypto.randomUUID = real;
    for (const key of Object.keys(require.cache).filter(own)) delete require.cache[key];
    Object.assign(require.cache, before);
  }
}
async function traceRoute(root, kind, heard, { uuidAt } = {}) {
  const req = (rel) => require(path.join(root, rel));
  const { createLifecycleOrg, drawn } = seededFake(root);
  const { createAzHttpClient } = req('plugins/model-apps/scripts/host/sdk-http-client.js');
  const { createNodeWorkspaceStorage } = req('plugins/model-apps/scripts/host/maker-sdk.js');
  const { makeRunner, provisionSolution } = req('plugins/model-apps/scripts/host/entity-provision.js');
  const { createAttemptLeases } = req('plugins/model-apps/engine/gates/build-ports.js');
  const { createMakerSdkFactory } = req('plugins/model-apps/engine/transport/sdk-facade.js');
  const { sdkHostFunctions } = req('plugins/model-apps/engine/transport/sdk-host.js');
  const dvr = req('plugins/model-apps/engine/transport/dataverse-requests.js');
  const core = req('plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
  const { parseUrlFacts } = req('plugins/model-apps/scripts/host/contract-host.js');

  const org = createLifecycleOrg();
  const trace = { exports: [], client: [], requests: [], waits: [], outcome: null, counts: { now: 0, random: 0, uuid: 0 } };
  let t = Date.UTC(2026, 0, 1);
  const now = () => { trace.counts.now += 1; return t; };
  const sleep = async (ms) => { trace.waits.push(ms); t += Number.isFinite(ms) && ms > 0 ? ms : 0; };
  const random = () => { trace.counts.random += 1; return 0.5; };
  // `uuidAt` changes the one SDK id of that draw: how a test shows that a changed id is a different trace.
  const uuid = () => { trace.counts.uuid += 1; return `0000000${trace.counts.uuid === uuidAt ? 1 : 0}-0000-4000-8000-${String(trace.counts.uuid).padStart(12, '0')}`; };
  const host = sdkHostFunctions({ url: { parse: parseUrlFacts }, clock: { now, sleep: (ms) => sleep(ms) }, entropy: { uuid } });

  const request = async (r) => {
    trace.requests.push({ method: r.method, url: r.url, headers: r.headers, body: textOf(r.body) });
    if (kind === 'refused' && /\/\$batch$/.test(new URL(r.url).pathname)) {
      return { statusCode: 400, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify({ error: { code: '0x80040203', message: 'Invalid argument.' } }) };
    }
    return org.request(r);
  };
  const client = createAzHttpClient(org.origin, { getToken: () => TOKEN, request, sleep, now, random });
  const lacking = kind === 'no postRaw' ? new Proxy(client, { get: (c, k, r) => (k === 'postRaw' ? undefined : Reflect.get(c, k, r)), has: (c, k) => k !== 'postRaw' && k in c }) : client;
  const watchedClient = new Proxy(lacking, {
    get(c, k, r) { trace.client.push(`get ${String(k)}`); return Reflect.get(c, k, r); },
    has(c, k) { trace.client.push(`has ${String(k)}`); return Reflect.has(c, k); },
  });
  const watchedCore = new Proxy(core, { get(c, k, r) { trace.exports.push(String(k)); return Reflect.get(c, k, r); } });

  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-route-trace-'));
  try {
    await callColumns();
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
  trace.counts.fake = drawn.count;
  return JSON.parse(JSON.stringify(trace));

  async function callColumns() {
    const sdk = createMakerSdkFactory(watchedCore, { parseUrl: (text) => new URL(text), host })({
      workspaceStorage: createNodeWorkspaceStorage(workspace), instanceUrl: org.origin,
      httpClient: watchedClient, solutionUniqueName: SOLUTION, createRecovery: 'adoptExact', languageCode: 1033,
    });
    await sdk.initWorkspace();
    await provisionSolution({ sdk, provision: sdk, runner: makeRunner({ emit: () => {}, total: 1 }), solution: { uniqueName: SOLUTION, publisherPrefix: 'contoso' } });
    await sdk.createTable({ schemaName: 'contoso_t', displayName: 'T', pluralName: 'Ts', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } });
    const options = () => [{ schemaName: 'contoso_a', displayName: 'A', type: 'string', languageCode: 1033 }, { schemaName: 'contoso_b', displayName: 'B', type: 'integer', languageCode: 1033 }];
    let target = sdk;
    let release = () => {};
    let done = Promise.resolve();
    if (kind === 'leased' || kind === 'lease finished') {
      const leases = createAttemptLeases({ run: { newAttempt() {}, seal: async () => {} }, top: { withScope: (h, fn) => fn({ dataverse: null }) }, scope: () => ({}), project: async () => ({ sdk }), end: async () => {} });
      let held;
      let go;
      const gate = new Promise((r) => { go = r; });
      done = leases.withAttempt('attempt', async (lease) => { held = lease.sdk; await gate; });
      while (!held) await new Promise((r) => setImmediate(r));
      if (kind === 'lease finished') { go(); await done; } else release = go;
      target = held;
    }
    trace.client.push('-- columns');
    trace.exports.push('-- columns');
    trace.requests.push('-- columns');
    try {
      const out = heard && dvr.openRecorder
        ? await (() => { const rec = dvr.openRecorder({ rejection: () => ({}) }); return target.createColumns('contoso_t', rec.hand(options()), rec.tap); })()
        : await target.createColumns('contoso_t', options());
      trace.outcome = `ok ${Array.isArray(out) ? out.length : typeof out}`;
    } catch (e) {
      trace.outcome = `thrown ${e && e.name} ${e && e.code} ${e && e.statusCode} ${e && e.message}`;
    }
    release();
    await done;
  }
}

async function traceAll(root, heard) {
  const out = {};
  for (const kind of KINDS) out[kind] = await traceRoute(root, kind, heard);
  return out;
}

module.exports = { KINDS, traceRoute, traceAll };

if (require.main === module) {
  const [checkout, file] = process.argv.slice(2);
  const made = 'node evals/model-apps/suite/scripts/tests/helpers/sdk-route-trace.js <checkout> <fixture>: each kind called plainly, on the build before this change (the parent of the commit that adds this file), the fake service ids seeded at their source';
  traceAll(path.resolve(checkout), false).then((traces) => fs.writeFileSync(file, `${JSON.stringify({ made, traces }, null, 1)}\n`), (e) => { console.error(e); process.exit(1); });
}
