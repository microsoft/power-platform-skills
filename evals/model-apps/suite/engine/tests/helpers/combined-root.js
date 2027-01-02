'use strict';
// The write root of the combined-seven proof (scripts/tests/gates/combined-seven.test.js, and its managed create half
// scripts/tests/gates/combined-seven-managed.test.js): the root and the request scope module bundled by the engine's own bundler into
// ONE bundle, scanned with no finding allowed and evaluated in a strict realm of mode 'throw' (strict-realm.js) whose only
// reach to the host is the bridge (realm-bridge.js), and one write operation over the memory host made by the bundle's
// createWriteRoot. Each test file is a process of its own, so each builds its bundle once.

const assert = require('node:assert/strict');
const { bundleEngine } = require('../../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
const { scanBundle, createStrictRealm } = require('./strict-realm.js');
const { createBridge } = require('./realm-bridge.js');
const { createMemoryHost } = require('./memory-host.js');
const { offerBinding } = require('./offer-binding.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const S = require('./scope-fixtures.js');
const D = require('./dispatch-fixtures.js');

const ORIGIN = S.ORG;
const API = '/api/data/v9.2';
const TOKEN = 'combined-seven-token-0123456789abcdef';
const APP = '11111111-1111-4111-8111-111111111111';
const VIEW_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const ENV_VALUE = `${API}/environmentvariablevalues(c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3)`;
const PUBLISHERS = `${API}/publishers?$select=publisherid&$filter=${encodeURIComponent("customizationprefix eq 'x'")}`;
const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
const sha256Of = (body) => sha256Hex(canonicalJson(body));

const refusal = (code, message) => Object.assign(new Error(message), { code });
const codeOf = (e) => (e !== null && typeof e === 'object' && typeof e.code === 'string' ? e.code : `${e && e.name}: ${e && e.message}`);
const settle = (p) => Promise.resolve(p).then((res) => res.status, codeOf);
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// THE STRICT BUNDLE: built once for the file.
let built = null;
function strict() {
  if (built) return built;
  const bundle = bundleEngine({ entries: { writeRoot: 'gates/write-root.js', scope: 'context/request-scope.js' } });
  const findings = scanBundle(bundle);
  assert.deepEqual(findings.map((f) => `${f.file}:${f.line} ${f.kind} ${f.name}`), [], 'the bundle holds no code the engine may not run');
  const realm = createStrictRealm({ mode: 'throw' });
  const bridge = createBridge({ inner: realm });
  const X = bridge.toOuter(realm.evaluate(bundle.code, { filename: 'combined-seven.bundle.js', owner: 'engine', modules: bundle.modules }));
  // The negative control: the realm the bundle runs in really refuses an ambient reach — a read of a host global and a
  // read of the clock — and records it. A realm whose denial or record were switched off would run every test below just
  // as green, so the proof stops here instead. The two canary lines stay the realm's only record: realmClean holds every
  // test to exactly them.
  const canary = (code) => { try { realm.evaluate(code, { filename: 'combined-seven.canary.js', owner: 'canary' }); return 'not refused'; } catch (e) { return String(e && e.message); } };
  assert.deepEqual([canary('process.version'), canary('Date.now()')], [
    "strict realm: a read of the global 'process' at combined-seven.canary.js:1",
    "strict realm: a call of 'Date.now' at combined-seven.canary.js:1",
  ], 'the realm refuses an ambient read');
  const canaries = realm.leaks();
  assert.equal(canaries.length, 2, 'the realm recorded each refusal');
  built = { realm, X, canaries, modules: bundle.modules.map((m) => m.path) };
  return built;
}

// One write operation: the memory host (its http port the strict fake Web API), the port's evidence beside it — each port call
// recorded as accepted and flushed, as the Node adapter's evidenced port records them — and a root made by the
// bundle's createWriteRoot (with `managedCreate`, the content kit of a managed create set, when given). `hold(call)` answers a promise the call's reply waits for after it arrived (a reply held on the
// wire), or nothing.
function operation({ effects = S.emptyEffectStore(), barrier = null, compat = null, hold = () => null, admitSend, managedCreate = null } = {}) {
  const { X } = strict();
  const host = createMemoryHost({ credentials: 'engine' });
  const attempts = [];
  const binding = offerBinding();
  const http = host.ports.http;
  const port = {
    ...http,
    send: (call) => {
      const offer = binding.offerOf(call);
      const out = http.send(call);
      attempts.push(Object.freeze({ method: call.method, offer, accepted: true, delivery: 'flushed' }));
      const held = hold(call);
      return held ? out.then((o) => held.then(() => o)) : out;
    },
  };
  const evidence = { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers };
  const root = X.writeRoot.createWriteRoot({
    transport: {
      http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
      dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
      target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
    },
    evidence, effects, dispatch: D.D_KIT, barrier, ...(managedCreate ? { managedCreate } : {}), ...(admitSend ? { admitSend } : {}),
    sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN }, ...(compat ? { powerapps: { audience: 'powerapps', ...compat } } : {}) },
  });
  // Every request the port sent, as `METHOD path body-text`, in order: the bytes, not a summary of them.
  const sent = () => host.http.sent.map((r) => `${r.method} ${r.url.slice(ORIGIN.length)}${r.body ? ` ${r.body.toString('utf8')}` : ''}`);
  return { host, root, attempts, sent };
}

// The engine realm touched nothing outside its allow-list, after its microtasks have drained.
async function realmClean() {
  const { realm, canaries } = strict();
  await realm.drain();
  assert.deepEqual(realm.leaks(), canaries);
}

const msg = (p) => Promise.resolve().then(() => p()).then((r) => r.status, (e) => `${e.code || e.name}: ${e.message}`);
const PUBLISH = `${S.API}/PublishXml`;
const twice = async (p) => [await settle(p.dataverse.post(PUBLISH, D.publishOf(['account']))), await settle(p.dataverse.post(PUBLISH, D.publishOf(['account'])))];

module.exports = {
  ORIGIN, API, TOKEN, APP, VIEW_ID, ENV_VALUE, PUBLISHERS, ACCOUNT, sha256Of, refusal, codeOf, settle, deferred, strict, operation, realmClean, msg, PUBLISH, twice,
};
