'use strict';
// Paired runs of the write gates: one scenario driven once through the ambient gates every caller uses today
// (AsyncLocalStorage: host/configuration-transport.js, host/workflow-effect-context.js, and the theme read guard of
// host/app-theme-reads.js when a mode is made with `themeReads`) and once through the explicit
// per-run object (engine/gates/gate-run.js), each recorded as ONE ordered trace, so a pair is compared by what happened
// and in what order — not by a count or a digest.
//
// A trace holds, in the order they happened:
//   offer <METHOD> <path>                         the SDK handed a request to its client (or view)
//   token / token fresh                           the client asked for its bearer token (fresh: after a 401)
//   handoff <METHOD> <url> <JSON>                 the request left for the network: the full target, then as JSON every
//                                                 header but the token and the body, each tagged with what it is (text,
//                                                 bytes as hex, none) — lossless, nothing masked or hashed (handoffLine)
//   answered <status> <METHOD> <path>             the network's answer to that handoff
//   refused handoff <METHOD> <path>: <reason>     the explicit run's fence did not hand a request to the network
//   refused <METHOD> <path> <code>: <reason>      an offer that ended in a gate's refusal, with the gate's own words
//   mark <state> <token> / marked …               a workflow effect mark was asked for / was recorded. A mark that answers
//                                                 a promise shows `mark` until it settles: a pending mark is not a refusal.
// The scenario's own result (its trail and outcomes) is compared too.
//
// THE EXPLICIT SIDE IS THE ENGINE'S OWN CODE, RUN AS A HOST WITHOUT NODE WOULD RUN IT (explicitSide, buildExplicit):
//   1. its closure — the engine modules of ENTRIES and every module they require, all in engine/ (explicitClosure) — is
//      copied to a private folder and bundled there by the engine's bundler (scripts/host/bundle-engine.js), which admits
//      only `require('<relative path>')` of a file inside that folder and refuses `require` read any other way
//      (`require.cache`, `require.resolve`, an alias), `module.<anything but exports>`, `__dirname`, `eval`, `import()`;
//   2. the bundle is scanned by the strict scan (engine/tests/helpers/strict-realm.js scanBundle) with NO finding allowed:
//      no free name outside ECMAScript's allow-list — `process`, `globalThis`, `require`, `module`, `console`, timers —
//      no clock, no `.constructor`;
//   3. it is evaluated in a fresh strict realm (createStrictRealm, mode 'throw'): a vm context whose global object holds
//      only those built-ins, with code from text off, where reading any other name throws and is recorded; and the
//      host's values — the socket, the token, the stores, the SDK, the clock this harness gives — cross into it only
//      through the bridge (engine/tests/helpers/realm-bridge.js), a membrane that never hands over a `constructor` or a
//      function that makes code, so no value of Node's realm (and no Function that could make code there) is reachable.
// WHAT THIS GUARANTEES: no code of the explicit side can name Node, `process`, a module system or a module the process
// loaded — the static rules refuse it before it runs, and the realm, which has none of them, refuses it while it runs —
// so it can reach an ambient store (host/configuration-transport.js, host/workflow-effect-context.js: the process's
// AsyncLocalStorage instances) only through a host value this harness hands it, and it hands none that is or leads to
// one. As a net under that, every real AsyncLocalStorage call while an explicit side runs is counted (`lookups`,
// countingProcessStores): a pair requires none. The class of escape — lazy require, `require.cache`, `module.require`,
// `process.mainModule`, `process.getBuiltinModule(…)` — is closed by construction, not route by route.
// WHAT IT RELIES ON: the bundler's and the scan's parse (the vendored TypeScript parser, engine/build/js-scopes.js), a
// vm context's separate global object, and the bridge's membrane; the scan reads names, so a member reached by a name
// computed at run time is the realm's and the bridge's to refuse, on the paths a pair drives. A vm context is not a
// security boundary against hostile code (a V8 bug is out of scope): this is a check of this repository's own code.
// Mutations a test applies (`changes`) go through the same three steps, so a mutation that reaches for Node fails the
// harness; what the side was built from is `modules` of explicitSide.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const S = require('./request-scope-scenarios.js');
const { makeTempDir } = require('./temp-dirs.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { dataverseOrigin, tokenFailureMessage } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { noteToken } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { parseUrlFacts } = require('../../../../../../plugins/model-apps/scripts/host/contract-host.js');
const { bundleEngine, ENGINE_ROOT } = require('../../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
const { scanBundle, createStrictRealm } = require('../../../engine/tests/helpers/strict-realm.js');
const { createBridge } = require('../../../engine/tests/helpers/realm-bridge.js');
const { withConfigurationWrite, configurationSendOnce } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { runWithWorkflowEffect, createWorkflowEffectGate } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const { guardAppThemeReads, markThemeReadGuarded, withThemeReadScope } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
const { METHODS, OPTIONS_AT } = require('../../../../../../plugins/model-apps/engine/context/scope-lineage.js');
const MCT = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const MCB = require('../../../../../../plugins/model-apps/scripts/host/managed-create-batch.js');
const { notStartedAnswer, dataverseErrorCode } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { apiPath } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');

// The vendored SDK: the Node adapters load first, in the order host/sdk-bundle.js loads them.
const SDK_NODE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const SDK_CORE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');

// Every real AsyncLocalStorage call made while an explicit side ran, and every event its realm recorded (countingProcessStores, pair).
const denied = [];

const TOKEN = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz';
const sha256Of = (body) => crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
// The host host/workflow-effect-context.js builds its kit with, so both sides screen with the same functions. Bytes reach it
// from the realm as a plain Uint8Array copy (the bridge does not keep Node's Buffer), so any view is read as the Buffer it
// stands for — what that host does with a Buffer.
const KIT_HOST = {
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (ArrayBuffer.isView(raw) ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8') : String(raw)),
  pathnameOf: (url) => { try { return new URL(url, S.ORG).pathname; } catch { return null; } },
};

// The content readers of the managed create set facet (engine/gates/managed-create-set.js checkCreateKit): the functions
// host/managed-create-transport.js reads answers, change sets and hashes with, so both sides judge content alike. They
// stay host code and cross into the realm through the bridge.
const MC_KIT = Object.freeze({
  apiPath, sentProjection: MCT.sentProjection, answerOf: MCT.answerOf, batchConfig: MCB.batchConfig, parseCustomApiChangeset: MCB.parseCustomApiChangeset,
  constituentFault: MCB.constituentFault, readChangesetAnswer: MCB.readChangesetAnswer, MAX_BATCH_PARTS: MCB.MAX_BATCH_PARTS, ROLES: MCB.ROLES,
  notStartedAnswer, dataverseErrorCode,
});

// ---- the explicit side: the engine's own code, bundled, scanned and run in a strict realm ----

// The engine modules the explicit side is made of, each with every module it requires: the gates, the workflow effect kit,
// the HTTP client policy and the compat SDK factory. Together they are its whole closure (explicitClosure), all of it in
// engine/: the Node wrapper host/sdk-http-client.js is NOT used here — the explicit side makes its client with the engine's
// createHttpClient and the same host values that wrapper gives it (NODE_HOST), so no plugin code outside engine/ runs on it.
const ENTRIES = Object.freeze({
  gates: 'gates/gate-run.js',
  effect: 'context/workflow-effect-gate.js',
  transport: 'transport/http-client.js',
  compat: 'transport/sdk-facade.js',
});
const ENTRY = 'gate-pairs-entry.js';
const BUNDLE_FILE = 'gate-pairs-explicit.bundle.js';
// What host/sdk-http-client.js createAzHttpClient gives the engine's client besides a caller's deps — the host's side of it,
// which stays outside the realm and crosses in through the bridge. Bytes cross the bridge as a plain Uint8Array, so the
// body is turned into the Buffer it would be for a Node caller here, as that wrapper does.
const NODE_HOST = Object.freeze({
  url: Object.freeze({ parse: parseUrlFacts }),
  parseDate: Date.parse,
  dataverseOrigin,
  tokenFailureMessage,
  noteToken,
  toHostBytes: (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)),
});

let closure = null;
/** The engine files (paths in engine/) the explicit side runs: what the bundler reaches from ENTRIES, in path order. */
function explicitClosure() {
  closure = closure || [...new Set(Object.values(ENTRIES).flatMap((entry) => bundleEngine({ root: ENGINE_ROOT, entry }).modules.map((m) => m.path)))].sort();
  return closure;
}

/**
 * Build one explicit side (see the head of this module): the closure copied to a private folder, `changes` applied to the
 * copies — each `{ file, after, insert }` puts `insert` right after the one occurrence of `after` in that engine file (a
 * planted fault, or a mutation a test shows is refused) — then bundled by the engine's own bundler from an entry that
 * exports the four modules, the bundle scanned (no finding is allowed: stricter than the engine's committed baseline), and
 * evaluated in a fresh strict realm whose only reach to the host is the bridge. Throws, naming the file and line, when the
 * bundler or the scan refuses the code. `scan: false` skips only the scan, for the test that shows the realm refuses
 * such code on its own when it runs.
 */
function buildExplicit({ changes = [], scan = true } = {}) {
  const root = makeTempDir('gate-pairs-engine-');
  for (const rel of explicitClosure()) {
    const to = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(ENGINE_ROOT, ...rel.split('/')), to);
  }
  for (const { file, after, insert } of changes) {
    const at = path.join(root, ...file.split('/'));
    const text = fs.readFileSync(at, 'utf8').replace(/\r\n?/g, '\n');
    const i = text.indexOf(after);
    if (i < 0 || text.indexOf(after, i + 1) >= 0) throw new Error(`gate pairs: engine/${file} must hold ${JSON.stringify(after)} exactly once`);
    fs.writeFileSync(at, text.slice(0, i + after.length) + insert + text.slice(i + after.length));
  }
  fs.writeFileSync(path.join(root, ENTRY), ["'use strict';", 'module.exports = {',
    ...Object.entries(ENTRIES).map(([name, file]) => `  ${name}: require('./${file}'),`), '};', ''].join('\n'));
  const bundle = bundleEngine({ root, entry: ENTRY });
  const findings = scan ? scanBundle(bundle) : [];
  if (findings.length) {
    throw new Error(`gate pairs: the explicit side holds code the engine may not run: ${findings.map((f) => `${f.file}:${f.line} ${f.kind} ${f.name}`).join('; ')}`);
  }
  const realm = createStrictRealm({ mode: 'throw' });
  const bridge = createBridge({ inner: realm });
  const X = bridge.toOuter(realm.evaluate(bundle.code, { filename: BUNDLE_FILE, owner: 'engine', modules: bundle.modules }));
  return {
    realm,
    modules: bundle.modules.map((m) => m.path),
    createGateRun: X.gates.createGateRun,
    createHttpClient: X.transport.createHttpClient,
    kit: X.effect.createWorkflowEffectKit(KIT_HOST),
    createMakerSdkFactory: X.compat.createMakerSdkFactory,
  };
}

// `plant` 'no revoke': the explicit side with scope-lineage's exported closeLineage a no-op — a scope's close, and the
// run's cancel, revoke nothing — for the control that shows a strengthened pair is carried by revocation.
const NO_REVOKE = Object.freeze({ file: 'context/scope-lineage.js', after: 'ticketLineage,\n};', insert: '\nmodule.exports.closeLineage = function closeLineage() {};' });
const SIDES = new Map();
function explicitSide({ plant = null, changes = [], scan = true } = {}) {
  const all = [...(plant === 'no revoke' ? [NO_REVOKE] : []), ...changes];
  const key = JSON.stringify({ all, scan });
  if (!SIDES.has(key)) SIDES.set(key, buildExplicit({ changes: all, scan }));
  return SIDES.get(key);
}

// ---- the trace ----

const GATE_CODES = new Set(['managed-workflow-effect-mismatch', 'gate-scope-refused', 'managed-create-request-mismatch', 'configuration-protected-removal-unsupported']);
const VERBS = { get: 'GET', post: 'POST', patch: 'PATCH', delete: 'DELETE', put: 'PUT', postRaw: 'POST', patchRaw: 'PATCH' };
const short = (url) => String(url).replace(/^https:\/\/[^/]+\/api\/data\/v9\.\d\//, '').replace(/^\//, '');
// A value as it leaves, tagged with what it is, losslessly: text as `{ text }`, bytes (a Buffer, any view of an
// ArrayBuffer) as `{ bytes: <hex> }` of exactly the view's bytes — read as UTF-8, two different invalid sequences would
// print the same replacement character — no value as `{ none: 'undefined' | 'null' }`, and anything else under its type.
// Tagged, and printed as JSON, no text can pass for bytes ("bytes:ff" is not FF) or for no value, nor a number for its text.
const tagged = (value) => {
  if (value === undefined || value === null) return { none: String(value) };
  if (typeof value === 'string') return { text: value };
  if (ArrayBuffer.isView(value)) return { bytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex') };
  return { [typeof value]: String(value) };
};
const gateError = (err) => { for (let e = err; e; e = e.cause) if (GATE_CODES.has(e.code)) return e; return null; };
const gateCode = (err) => { const e = gateError(err); return e ? e.code : null; };

// A request as it left: `handoff <method> <url> <JSON>`, the JSON its every header but the token — [lowercase name,
// tagged value], sorted — and its body, tagged and unmasked. A header value or a body is inside JSON, so whatever it
// holds (a space, "=", "] ") it cannot read as another header or as the end of the list.
function handoffLine(req) {
  const headers = Object.entries(req.headers || {}).filter(([k]) => k.toLowerCase() !== 'authorization')
    .map(([k, v]) => [k.toLowerCase(), tagged(v)])
    .sort((a, b) => { const x = JSON.stringify(a); const y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; });
  return `handoff ${req.method} ${req.url} ${JSON.stringify({ headers, body: tagged(req.body) })}`;
}

// A client that writes each offer, and each offer's gate refusal with its reason, to the trace.
function offered(client, trace) {
  const out = {};
  const refusal = (method, url, err) => {
    const e = gateError(err);
    if (e) trace.push(`refused ${method} ${short(url)} ${e.code}: ${e.message}`);
    throw err;
  };
  for (const [verb, method] of Object.entries(VERBS)) {
    if (typeof client[verb] !== 'function') continue;
    out[verb] = (url, ...rest) => {
      trace.push(`offer ${method} ${short(url)}`);
      let sent;
      try { sent = client[verb](url, ...rest); } catch (e) { refusal(method, url, e); }
      return Promise.resolve(sent).catch((e) => refusal(method, url, e));
    };
  }
  return out;
}

// The client as the views see it: the options of each call (on the explicit side, with the ticket its view stamped)
// kept in `lifted`, for the scenarios that lift one and send it again.
function tap(client, lifted) {
  const out = {};
  for (const m of METHODS) {
    if (typeof client[m] !== 'function') continue;
    out[m] = (...args) => { lifted.push(args[OPTIONS_AT[m]]); return client[m](...args); };
  }
  return out;
}

// The store's two marks, written to the trace; `kind` 'promise' answers each mark a promise that records it a turn later
// (a store over a remote records port), 'plain' records it at once and answers nothing (every store today); a function
// answers the promise it gives for the mark's label (a schedule replay's mark: recorded when the replay releases it).
function watch(store, trace, kind) {
  for (const name of ['markEffectDispatching', 'noteEffectOutcome']) {
    const base = store[name].bind(store);
    store[name] = (token, ...rest) => {
      const label = name === 'markEffectDispatching' ? `dispatching ${token}` : `${rest[0]} ${token}`;
      trace.push(`mark ${label}`);
      const record = () => { base(token, ...rest); trace.push(`marked ${label}`); };
      if (typeof kind === 'function') return kind(label).then(record);
      if (kind === 'promise') return new Promise((r) => setImmediate(r)).then(record);
      record();
      return undefined;
    };
  }
  return store;
}

// The socket: the handoff line as the request leaves, the answer line as it comes back.
const sockets = (request, trace) => (req) => {
  trace.push(handoffLine(req));
  return Promise.resolve(request(req)).then((res) => {
    trace.push(`answered ${res && res.statusCode} ${req.method} ${short(req.url)}`);
    return res;
  });
};

// One compat SDK over `client` (the only SDK object of the "process"), with its workspace in a temporary folder.
function compatSdk(factory, client, solution) {
  return factory(SDK_CORE, { sleep: async () => {}, parseUrl: (text) => new URL(text) })({
    workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(makeTempDir('gate-pairs-'), 'ws')), instanceUrl: S.ORG, httpClient: client,
    ...(solution ? { solutionUniqueName: solution } : {}),
  });
}

/**
 * The ambient mode, in the interface request-scope-scenarios.js drives, plus `within(client, steps, fn, from)`: run fn(view)
 * inside each step's scope, outermost first, opened beneath `from` (a view fn was given; the root's when omitted — on this
 * side the process's current scope is beneath whatever is live, so `from` changes nothing) — a step is 'configuration',
 * ['workflow', effectRecord] or ['theme', descriptor] — where `view.sdk` is the SDK the operation must use, `view.raw`
 * the HTTP client it sends through directly and `view.themeRead` the innermost theme scope's state (undefined outside
 * every one). `sdk` is 'fake' (the scenarios' stand-in) or 'real' (the vendored SDK). With `themeReads`, each client
 * is wrapped by its own theme read guard (guardAppThemeReads), and the SDK and the raw client sit over the guarded one, as
 * the download's SDK does. `cancel(client)` has nothing to revoke on this side.
 */
function ambientMode({ marks = 'plain', sdk = 'fake', themeReads = false, managedCreate = false } = {}) {
  const trace = [];
  const lifted = [];
  // Each client's deferred managed create gate (managedCreate), composed after its workflow effect gate as
  // scripts/build-model-app.js composes them.
  const createGates = new Map();
  const sdks = new Map();
  const guards = new Map();
  const guardOf = (client) => {
    if (!themeReads) return client;
    if (!guards.has(client)) {
      const guarded = guardAppThemeReads(client);
      // What withThemeReadScope is given: an object marked with the guard's token, as the download marks its SDK.
      const marked = {};
      markThemeReadGuarded(marked, guarded);
      guards.set(client, { guarded, marked });
    }
    return guards.get(client).guarded;
  };
  const rawOf = (client) => offered(tap(guardOf(client), lifted), trace);
  const sdkOf = (client) => {
    if (sdk === 'fake') return S.fakeSdk(rawOf(client));
    if (!sdks.has(client)) sdks.set(client, compatSdk(createMakerSdkFactory, rawOf(client)));
    return sdks.get(client);
  };
  const within = (client, steps, fn) => {
    const open = (i, themeRead) => {
      if (i === steps.length) return fn({ sdk: sdkOf(client), raw: rawOf(client), themeRead });
      const step = steps[i];
      if (step === 'configuration') return withConfigurationWrite(() => open(i + 1, themeRead));
      if (step[0] === 'theme') { guardOf(client); return withThemeReadScope(guards.get(client).marked, step[1], (scope) => open(i + 1, scope)); }
      return runWithWorkflowEffect(step[1], () => open(i + 1, themeRead));
    };
    return open(0, undefined);
  };
  return {
    name: 'ambient',
    trace,
    lifted,
    // `deps.pinBarrier`: a publication barrier whose create pins (pinCreate) the client's transport meets, as the CLI's
    // client is wrapped (publication-barrier.js gateRequest over the socket).
    createClient(org, deps) {
      const socket = sockets(deps.request, trace);
      const request = deps.pinBarrier ? deps.pinBarrier.gateRequest(socket) : socket;
      if (!managedCreate) return createAzHttpClient(org, { ...deps, request });
      const created = MCT.createDeferredManagedCreateGate();
      const client = createAzHttpClient(org, { ...deps, request, workflowEffectGate: MCT.composeWriteGates(deps.workflowEffectGate, created) });
      createGates.set(client, created);
      return client;
    },
    bindCreateStore: (client, store) => createGates.get(client).bind(store),
    // The set's scope (runWithManagedCreateSet) around fn(view); `from` changes nothing on this side (see within).
    inCreateSet: (client, set, fn) => MCT.runWithManagedCreateSet(set, () => fn({ sdk: sdkOf(client), raw: rawOf(client) })),
    sendOnce: configurationSendOnce,
    gate: (store) => createWorkflowEffectGate({ store: watch(store, trace, marks) }),
    within,
    inScope: (client, fn) => within(client, ['configuration'], (v) => fn(v.sdk)),
    inEffect: (client, effect, fn) => within(client, [['workflow', effect]], (v) => fn(v.sdk)),
    sharedSdk: sdkOf,
    sharedRaw: rawOf,
    cancel: () => {},
  };
}

/**
 * The explicit mode: each client is made by its own gate run (its connection's decisions, under its fence; a client
 * given no workflow gate gets one over a store with no effect, as a run's every client does), and a scope is a child view
 * opened from the root view. `plant` breaks one thing on purpose, for the controls: 'root wired' hands the scope's
 * function the ROOT view (a producer that captured the root), 'no fence' sends without the handoff check, 'no cancel'
 * makes `cancel` do nothing, 'no revoke' builds the side with closeLineage a no-op. `changes` and `scan`: see
 * buildExplicit (the side is built once for each, and reused). With `themeReads`, each client judges theme reads (its
 * connection's `decisions({ themeReads: true })`), and a ['theme', descriptor] step opens the run's `themeRead` scope;
 * `view.themeRead` is its reader. With `solution` (sdk 'real'), the SDK writes as a solution's maker SDK does, under its header.
 */
function explicitMode({ marks = 'plain', sdk = 'fake', plant = null, changes = [], scan = true, themeReads = false, managedCreate = false, solution = null } = {}) {
  const X = explicitSide({ plant, changes, scan });
  const trace = [];
  const lifted = [];
  const runs = new Map();
  return {
    name: 'explicit',
    trace,
    lifted,
    createClient(org, deps) {
      const run = managedCreate ? X.createGateRun({ managedCreate: MC_KIT }) : X.createGateRun();
      const connection = run.connection('dataverse');
      const socket = sockets(deps.request, trace);
      const fenced = connection.fence(socket);
      const sent = plant === 'no fence' ? socket : (req) => {
        try { return fenced(req); } catch (e) { trace.push(`refused handoff ${req.method} ${short(req.url)}: ${e.message}`); throw e; }
      };
      // `deps.pinBarrier`: the run is bound to the barrier, whose create pins screen every handoff of the run (its fence
      // asks the barrier's pinScreen; gateRequest holds that place on the ambient side): a request a pin stops is answered
      // there and never handed off. The create hook pins with it.
      if (deps.pinBarrier) run.bindPinBarrier(deps.pinBarrier);
      const request = sent;
      const workflowEffectGate = deps.workflowEffectGate || X.kit.createWorkflowEffectGate({ store: S.emptyEffectStore() });
      // The engine's client, made as host/sdk-http-client.js makes it for a Node caller (NODE_HOST), with the run's decisions.
      const client = X.createHttpClient(org, {
        request, getToken: deps.getToken, now: deps.now, random: deps.random, sleep: deps.sleep, ...NODE_HOST,
        ...connection.decisions({ workflowEffectGate, themeReads }),
      });
      const tapped = tap(client, lifted);
      let derive;
      if (sdk === 'fake') {
        derive = (c) => ({ sdk: S.fakeSdk(offered(c.dataverse, trace)), raw: offered(c.dataverse, trace) });
      } else {
        // One SDK, made before any scope over the run's client itself; each view, the root's too, is that SDK's own
        // transport view, bound to the view's lineage. A send of the SDK's that bypassed its transport would carry no
        // ticket and be refused at admission. (Made over a view instead, the view would stamp its own ticket over the
        // one the transport view stamped.)
        const one = compatSdk(X.createMakerSdkFactory, offered(tapped, trace), solution);
        derive = (c, bind) => ({ sdk: one.withTransport((t) => bind(t, 'dataverse')), raw: offered(c.dataverse, trace) });
      }
      runs.set(client, { run, root: run.views({ clients: { dataverse: tapped }, derive }) });
      return client;
    },
    sendOnce: null,
    gate: (store) => X.kit.createWorkflowEffectGate({ store: watch(store, trace, marks) }),
    within(client, steps, fn, from = null) {
      const { run, root } = runs.get(client);
      const open = (view, i) => {
        if (i === steps.length) return fn(plant === 'root wired' ? root : view);
        const step = steps[i];
        const handle = step === 'configuration' ? run.configurationWrite() : step[0] === 'theme' ? run.themeRead(step[1]) : run.workflowEffect(step[1]);
        return view.withScope(handle, (child) => open(child, i + 1));
      };
      return open(from || root, 0);
    },
    inScope(client, fn) { return this.within(client, ['configuration'], (v) => fn(v.sdk)); },
    inEffect(client, effect, fn) { return this.within(client, [['workflow', effect]], (v) => fn(v.sdk)); },
    bindCreateStore: (client, store) => runs.get(client).run.bindManagedCreateStore(store),
    // The set's scope (the run's runManagedCreateSet) opened beneath `from` (a view fn was given; the root when omitted).
    inCreateSet(client, set, fn, from = null) {
      const { run, root } = runs.get(client);
      return run.runManagedCreateSet(from || root, set, (child) => fn(plant === 'root wired' ? root : child));
    },
    sharedSdk: (client) => runs.get(client).root.sdk,
    sharedRaw: (client) => runs.get(client).root.raw,
    cancel: (client) => (plant === 'no cancel' ? undefined : runs.get(client).run.cancel()),
    runOf: (client) => runs.get(client).run,
    rootOf: (client) => runs.get(client).root,
    realm: X.realm,
  };
}

/**
 * Send again, on the client itself, the last options object a view handed it: on the explicit side that object carries
 * the ticket its view stamped, already spent; on the ambient side it carries nothing, and the ambient scope judges it.
 */
function replay(mode, client, verb, url, body) {
  const args = verb === 'get' || verb === 'delete' ? [url] : [url, body];
  args[OPTIONS_AT[verb]] = mode.lifted.at(-1);
  return offered(client, mode.trace)[verb](...args);
}

// The ambient side of every pair, as the ambient gates answered it before they were removed: each gate now takes a run's
// scope only from the requests it is handed, so the ambient route no longer exists to be driven, and the explicit side is
// held to what it answered (fixtures/gate-pairs-ambient.json). A side is found by the test file that asked, the scenario's
// source and the pair's options, and how many such pairs that file asked for before it (a file runs its tests in order).
// The scenario's source is read with LF line ends, as git stores it: a Windows checkout's CRLF must not move the key.
// Values JSON cannot hold are tagged: `undefined` as { "$": "u" }; a recorded object never has a "$" key of its own.
const AMBIENT_FIXTURE = path.join(__dirname, '..', 'fixtures', 'gate-pairs-ambient.json');
const ambientSides = new Map();
const ambientAsked = new Map();
function ambientKey(scenario, options) {
  const caller = (new Error().stack.split('\n').find((line) => /\.test\.js/.test(line)) || '').match(/([\w.-]+\.test\.js)/);
  const base = `${caller ? caller[1] : '?'} ${crypto.createHash('sha256').update(`${String(scenario).replace(/\r\n/g, '\n')}\0${JSON.stringify(options)}`).digest('hex').slice(0, 16)}`;
  const n = ambientAsked.get(base) || 0;
  ambientAsked.set(base, n + 1);
  return `${base} #${n}`;
}
const decodeAmbient = (v) => (Array.isArray(v) ? v.map(decodeAmbient)
  : v && typeof v === 'object' ? (v.$ === 'u' && Object.keys(v).length === 1 ? undefined : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodeAmbient(x)])))
    : v);
function recordedAmbient(scenario, options, fixture = AMBIENT_FIXTURE) {
  const key = ambientKey(scenario, options);
  if (!ambientSides.has(fixture)) ambientSides.set(fixture, JSON.parse(fs.readFileSync(fixture, 'utf8')));
  const sides = ambientSides.get(fixture);
  if (!Object.prototype.hasOwnProperty.call(sides, key)) throw new Error(`gate pairs: no recorded ambient side for ${key}; a new pair compares its explicit side with its own expectation instead`);
  return decodeAmbient(sides[key]);
}

// The ambient sides were recorded while the SDK asked for every table's collection name, and they cannot be recorded again. So the
// explicit side of a pair over the real SDK asks for them too: the platform tables' known names (transport/dataverse-shim.js
// KNOWN_SET_NAMES) are set aside for it, and the lookups stay among the requests the gates are compared on.
const NAMES_ASKED = { file: 'transport/sdk-session.js', after: 'Object.hasOwn(KNOWN_SET_NAMES, asked[1])', insert: ' && false' };

/**
 * Run `scenario(mode)` in the explicit mode, and answer it beside the ambient side recorded for it (recordedAmbient).
 * Answers { ambient, explicit, lookups }: each side's result with its trace, and what
 * the explicit side must never do — every real AsyncLocalStorage call made while it ran (countingProcessStores) and every
 * event its realm recorded (a read of a global it does not have, code from text: each also threw where it was made).
 * `changes` and `scan`: see buildExplicit.
 */
async function pair(scenario, { marks = 'plain', sdk = 'fake', plant = null, changes = [], scan = true, themeReads = false, managedCreate = false } = {}) {
  const ambient = recordedAmbient(scenario, { marks, sdk, themeReads, managedCreate });
  const e = explicitMode({ marks, sdk, plant, changes: sdk === 'real' ? [NAMES_ASKED, ...changes] : changes, scan, themeReads, managedCreate });
  const from = denied.length;
  const events = e.realm.events.length;
  const result = await countingProcessStores(() => scenario(e));
  for (const ev of e.realm.events.slice(events)) denied.push(`realm ${ev.kind} ${ev.name} at ${ev.file}:${ev.line} (${ev.owner})`);
  return { ambient, explicit: { ...result, trace: e.trace }, lookups: denied.slice(from) };
}

// The net under the realm: while the explicit side runs, EVERY call of a real AsyncLocalStorage — whoever makes it — is
// counted and recorded (`lookups`), and every pair requires none. Nothing of the explicit side, the harness's own
// callbacks or the scenarios uses one, so the count is zero unless something reached an ambient store (the regression
// test that makes a real read on purpose shows the net sees it). The calls are let through: the net observes, the realm
// and the scan refuse.
const REAL_ALS = require('node:async_hooks').AsyncLocalStorage.prototype;
async function countingProcessStores(run) {
  const saved = ['getStore', 'run', 'enterWith', 'exit', 'disable'].map((name) => [name, REAL_ALS[name]]);
  for (const [name, real] of saved) {
    REAL_ALS[name] = function countedAmbientStore(...args) {
      denied.push(`${name} ${(new Error().stack.split('\n')[2] || '').trim()}`);
      return real.apply(this, args);
    };
  }
  try {
    return await run();
  } finally {
    for (const [name, real] of saved) REAL_ALS[name] = real;
  }
}

const json = (value) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

/**
 * A client of `mode` over a fake Dataverse: the first send of each method and path is answered 503 (so a request the
 * client may re-send shows twice), unless `answer(key, n, req)` scripts it; then a write is answered 204 and a read with
 * an entity's metadata or an empty collection. Every client of a mode writes to that mode's one trace, its token
 * requests too. `sleep` is the client's backoff (default: none). `transport(request)` wraps the fake (a schedule
 * replay's held transport). `pinBarrier`: a publication barrier whose create pins the client meets (see each mode's
 * createClient).
 */
function world(mode, { store = null, answer = null, sleep = async () => {}, transport = (r) => r, pinBarrier = null } = {}) {
  const seen = new Map();
  const request = async (req) => {
    const key = `${req.method} ${short(new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d\//, ''))}`;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    await S.tick();
    const scripted = answer && answer(key, n, req);
    if (scripted) return scripted;
    if (n === 1) return { statusCode: 503, headers: {}, body: '' };
    if (req.method !== 'GET') return { statusCode: 204, headers: { 'odata-entityid': `${S.API}/rows(44444444-4444-4444-4444-444444444444)` }, body: '' };
    const entity = /^EntityDefinitions\(LogicalName='(\w+)'\)/.exec(key.slice(4));
    if (entity) return json({ LogicalName: entity[1], EntitySetName: `${entity[1]}s`, PrimaryIdAttribute: `${entity[1]}id`, MetadataId: '33333333-3333-3333-3333-333333333333' });
    return json({ value: [] });
  };
  const getToken = (origin, options) => { mode.trace.push(options && options.fresh ? 'token fresh' : 'token'); return TOKEN; };
  return mode.createClient(S.ORG, {
    getToken, request: transport(request), sleep, random: () => 0, now: () => 0, sendOnce: mode.sendOnce, workflowEffectGate: store ? mode.gate(store) : null,
    ...(pinBarrier ? { pinBarrier } : {}),
  });
}

// An operation's outcome as request-scope-scenarios.js settles it, but with the gate's refusal looked for along the `cause`
// chain: the SDK hands a client error back as its own ConnectionError.
const settleSdk = (promise) => Promise.resolve(promise).then(() => S.settle(promise), (err) => (gateCode(err) === 'managed-workflow-effect-mismatch' ? 'refused' : S.settle(Promise.reject(err))));

module.exports = {
  TOKEN, sha256Of, settleSdk, ambientMode, explicitMode, explicitSide, explicitClosure, deniedCount: () => denied.length,
  pair, replay, world, handoffLine, short, gateCode, gateError, NODE_HOST, MC_KIT, sockets, offered, countingProcessStores, recordedAmbient,
};
