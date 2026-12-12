'use strict';
// The two realms of the strict SDK checks, the bridge between them, and the judge that grades a run — shared by
// strict-sdk.test.js (the hand-over and check (a) in the engine realm) and strict-sessions.test.js (an operation's sessions
// opened, used and closed). The design of the realms, the bridge and the judging order is described in strict-sdk.test.js's
// header; this file only holds the pieces both use.
const { bundleEngine } = require('../../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
const { createStrictRealm } = require('./strict-realm.js');
const { createBridge } = require('./realm-bridge.js');
const { loadBare } = require('../../../scripts/tests/helpers/bare-context.js');
const { CORE, hostBootstrap, createManualScheduler, readVerifiedCore } = require('../../../scripts/tests/helpers/sdk-host-bootstrap.js');

const ORG = 'https://contoso.crm.dynamics.com';
// The host's URL parser as the compat layer takes it (`parseUrl(text)` → protocol, host, origin), crossing into the engine
// realm as JSON text only; '' for an invalid URL, which the realm side throws on as `new URL` would.
function hostUrlFields(text) {
  let url;
  try { url = new URL(text); } catch { return ''; }
  const { href, protocol, host, origin, pathname, search, hash } = url;
  return JSON.stringify({ href, protocol, host, origin, pathname, search, hash });
}
const REALM_PARSE_URL = `(function (fields) {
  'use strict';
  return function parseUrl(text) { const f = fields(String(text)); if (f === '') throw new TypeError('Invalid URL'); return JSON.parse(f); };
})`;

// A WorkspaceStorage the host supplies (the session requires one; a host with no file system implements it directly): an
// in-memory map that records every call, so the test can see whether building the SDK touched it.
function memoryStorage(trail) {
  const files = new Map();
  const key = (parts) => [...parts].join('/');
  return {
    readText: async (k) => { trail.push(`read ${key(k)}`); return files.has(key(k)) ? files.get(key(k)) : null; },
    writeTextAtomic: async (k, text) => { trail.push(`write ${key(k)}`); files.set(key(k), String(text)); },
    deleteFile: async (k) => { trail.push(`delete ${key(k)}`); files.delete(key(k)); },
    deleteByPrefix: async (k) => { trail.push(`delete-prefix ${key(k)}`); for (const name of [...files.keys()]) if (name.startsWith(key(k))) files.delete(name); },
  };
}

// The SDK realm: bootstrap installed (with timers the test owns), the core verified then evaluated. Built once for the file
// (loading the core is most of its time); each test judges only the events after its own mark.
// A complementary test of a HOSTED core: it installs the host bootstrap first, so it is not evidence that the core loads bare
// (that contract - loads with nothing installed and writes no globals; optional probes find absent values - is
// engine/tests/bare-core-operation.test.js's).
// It keeps `globalThis`: an ECMAScript built-in every host's engine has, which the engine realm alone goes without. Nothing in the
// realm is writable to the core: its XML library is bound to the module it imports (the SDK's hosting steps), so a parse creates
// no DOMParser, XMLSerializer or Node global, and settleThenJudge's `expectedGlobals` is empty for every test.
let sdkSide = null;
function sdkRealm() {
  if (sdkSide) return sdkSide;
  const scheduler = createManualScheduler();
  const realm = createStrictRealm({ mode: 'record', install: hostBootstrap({ scheduler }), keep: ['Function', 'globalThis'], codeFromStrings: true });
  const checked = readVerifiedCore();
  realm.register(CORE, 'sdk');
  const { exports: sdk } = loadBare({ files: [CORE], context: realm.context, readFile: () => checked });
  sdkSide = { realm, sdk, scheduler, loadEvents: realm.events.slice() };
  return sdkSide;
}

// An engine realm bridged to the SDK realm. `bundles` false gives an empty one for a planted engine. `more` names further
// engine entries to evaluate there (`{ name: 'gates/session-root.js' }` → `.name`), all in ONE bundle, so a module two of them
// require is one copy, as it is under Node and in the host's bundle: context/request-scope.js marks a request with a private
// field of its own copy, so a ticket a view of one copy stamped would be unreadable to the client of another. `root` bundles
// another engine folder (a copy whose generated registry lists operations this checkout has not registered yet). `marshalsPlainData`
// false makes a bridge that does not answer the SDK realm's plain prototypes as the engine's (helpers/realm-bridge.js): the
// unmarshalled port a planted control hands a live foreign object through.
function engineRealm({ bundles = true, more = {}, root, marshalsPlainData = true } = {}) {
  const { realm: outer } = sdkRealm();
  const realm = createStrictRealm({ mode: 'throw' });
  const bridge = createBridge({ inner: realm, outer: [outer], marshalsPlainData });
  if (!bundles) return { realm, bridge };
  const evaluate = (entry, filename, entries = null) => {
    const bundle = bundleEngine({ ...(root ? { root } : {}), ...(entries ? { entries } : entry ? { entry } : {}) });
    return realm.evaluate(bundle.code, { filename, owner: 'engine', modules: bundle.modules });
  };
  const named = Object.keys(more).length ? evaluate(null, 'more.bundle.js', more) : {};
  return {
    realm,
    bridge,
    engineApi: evaluate(null, 'engine.bundle.js'),
    compat: evaluate('transport/sdk-facade.js', 'compat.bundle.js'),
    parseUrl: realm.evaluate(REALM_PARSE_URL, { filename: 'realm-parse-url.js', owner: 'driver' })(bridge.toInner(hostUrlFields)),
    ...Object.fromEntries(Object.keys(more).map((name) => [name, named[name]])),
  };
}

const line = (e) => `${e.kind} ${e.name} at ${e.file}:${e.line} (${e.owner})`;
// SDK-realm events from any frame but the core's own: each fails the check (fail closed — 'host', 'bridge', 'generated' and
// 'unknown' are all in here).
const notTheCore = (events) => [...new Set(events.filter((e) => e.owner !== 'sdk').map(line))];
const coreTouches = (events) => [...new Set(events.filter((e) => e.owner === 'sdk').map((e) => `${e.kind} ${e.name}`))].sort();

// THE ORDER A CHECK (b) TEST JUDGES IN. Drain FIRST, then grade: work detached from the call under test — a promise chain
// the engine or the SDK started and nobody awaits — may still send a request, touch the workspace or read a global after
// the call has returned, and a grade taken before it has run passes what arrives a turn later. So: drain both realms
// (helpers/strict-realm.js drain(): DRAIN_TURNS event-loop turns, each running every microtask queued so far); then check
// the two things of the test's that can be inspected: the manual scheduler holds no timer, and the fake Web API has no
// answer in flight (nothing about other promise chains is verified); then
// grade I/O (the fake's expectations all met, nothing unexpected), the workspace (exactly the expected touches), the engine
// realm's record (empty), and the SDK realm's record since `sdkMark` (only the core's own frames). The core's touches are
// answered for the caller to pin, not judged here. A chain longer than the drain's turns is not seen (see strict-realm.js).
async function settleThenJudge({ engine, sdk, sdkMark, scheduler, api, storageTrail, expectedStorage = [], expectedGlobals = [] }) {
  await engine.drain();
  await sdk.drain();
  const problems = [];
  for (const timer of scheduler.pending()) problems.push(`a timer still pending (due at ${timer.at} ms on the test's clock)`);
  try { api.assertDone(); } catch (error) { problems.push(...error.message.split('\n').slice(1).map((s) => s.trim())); }
  if (JSON.stringify(storageTrail) !== JSON.stringify(expectedStorage)) problems.push(`the workspace was touched as ${JSON.stringify(storageTrail)}, not ${JSON.stringify(expectedStorage)}`);
  problems.push(...engine.leaks().map((l) => `engine realm: ${l}`));
  problems.push(...notTheCore(sdk.events.slice(sdkMark)).map((l) => `SDK realm, not the core: ${l}`));
  const made = sdk.newGlobals();
  if (JSON.stringify(made) !== JSON.stringify([...expectedGlobals].sort())) problems.push(...made.map((g) => `SDK realm: new global ${g}`), ...(expectedGlobals.length ? [`SDK realm: expected the new globals ${JSON.stringify(expectedGlobals)}`] : []));
  return { problems, coreTouches: coreTouches(sdk.events.slice(sdkMark)) };
}

// For a test file's `test.after`: nothing the core scheduled may survive the file (the scheduler made no native timer).
function disposeSdkRealm() {
  if (sdkSide) sdkSide.scheduler.dispose();
}

module.exports = { ORG, hostUrlFields, REALM_PARSE_URL, memoryStorage, sdkRealm, engineRealm, disposeSdkRealm, notTheCore, coreTouches, settleThenJudge };