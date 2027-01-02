'use strict'; // @test area=gates layer=root kind=behaviour
// The workflow driver (host/workflow-drive.js driveState) on both routes, as a maker sees a run: what it exits with and
// says, what it sends, what it leaves on disk, and what the next run then does. Today's route opens the effect with
// host/workflow-effect-context.js `withWorkflowEffectView` (a view in the effect's context) over a client with the ambient gate;
// the explicit route opens the run's `workflowEffect` scope (engine/gates/gate-run.js) over a client made with the
// run's decisions. The contract-level difference between them (a store failure inside the gate: passed on, or held by
// the scope's owner) is declared in gate-pairs.test.js; here, through the driver, a maker sees the same on both for
// each way the binding store can fail around one conditional state change. The write root's route (engine/gates/write-root.js)
// composes the same driver under an explicit parent scope over the evidenced Node port: its parent-scope outcome is today's.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The driver and the shared contract take `withWorkflowEffectView` from the module when they load, so the route is
// chosen here, before either is loaded: an explicit opener when one is set, today's otherwise.
const context = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const ambientOpen = context.withWorkflowEffectView;
let explicitOpen = null;
let ambientOpened = 0;
context.withWorkflowEffectView = (record, fn) => (explicitOpen ? explicitOpen(record, fn) : (ambientOpened += 1, ambientOpen(record, fn)));

const { ORIGIN, createManagedWire, sdkOver } = require('../helpers/managed-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createWorkflowDriver } = require('../../../../../../plugins/model-apps/scripts/host/workflow-drive.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createGateRun } = require('../../../../../../plugins/model-apps/engine/gates/gate-run.js');
const nodeHttp = require('node:http');
const { evidencedEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');

const FAMILY = 'rule';
const KEY = 'account/hide';
const ROW = '33333333-3333-4333-8333-33333333333a';
const h = (c) => c.repeat(64);

// Each way the store can fail. `fails(state, revision)` says which write of the store throws (by the effect state it
// would write); `once`: only the first such write. `answer`: the PATCH's status (204 unless given); `applied`: whether
// a refused PATCH changed the row anyway.
const ROWS = {
  healthy: { fails: () => false },
  'the dispatch mark fails': { fails: (s) => s === 'dispatching' },
  'the dispatch mark fails once': { fails: (s) => s === 'dispatching', once: true },
  'a 2xx, and the next write fails': { fails: (s, r) => s !== 'dispatching' && r === 5 },
  'the confirmation fails': { fails: (s) => s === 'confirmed' },
  'a 412, and its note fails': { fails: (s, r) => s !== 'dispatching' && r === 5, answer: 412 },
  'a 503 not applied, and its note fails': { fails: (s, r) => s !== 'dispatching' && r === 5, answer: 503 },
  'a 503 applied, and its note fails once': { fails: (s, r) => s !== 'dispatching' && r === 5, answer: 503, applied: true, once: true },
  // Only the answer note fails, never a write: a 2xx is settled by its confirmation, so the note is never asked.
  'a 204, and only its answer note fails': { fails: () => false, noteFails: true },
  'the store cannot be written at all': { fails: () => true, code: 'EACCES' },
};

// What a maker sees, pinned for today's route (the explicit one must equal it): the first run's exit, code and root cause,
// its sends and records; the next run's the same. P: the PATCH; R: the read that proves the row.
const P = 'PATCH workflows';
const R = ['GET workflows'];
const DRIFT = ['rule-drift', 'ENOSPC'];
const UNWRITTEN = ['managed-binding-write-failed', 'ENOSPC'];
const PENDING = ['managed-settlement-pending', 'ENOSPC'];
const EXPECTED = {
  healthy: [[0, null, [P, ...R], 'confirmed'], [0, null, [], 'confirmed']],
  'the dispatch mark fails': [[1, DRIFT, R, 'definitely-unsent'], [0, null, [P, ...R], 'confirmed']],
  'the dispatch mark fails once': [[1, DRIFT, R, 'definitely-unsent'], [0, null, [P, ...R], 'confirmed']],
  'a 2xx, and the next write fails': [[1, UNWRITTEN, [P, ...R], 'dispatching'], [0, null, R, 'confirmed']],
  'the confirmation fails': [[1, UNWRITTEN, [P, ...R], 'dispatching'], [0, null, R, 'confirmed']],
  'a 412, and its note fails': [[1, PENDING, [P, ...R], 'dispatching'], [1, ['managed-settlement-pending', 'managed-settlement-pending'], R, 'dispatching']],
  'a 503 not applied, and its note fails': [[1, PENDING, [P, ...R], 'dispatching'], [1, ['managed-settlement-pending', 'managed-settlement-pending'], R, 'dispatching']],
  'a 503 applied, and its note fails once': [[0, null, [P, ...R], 'confirmed'], [0, null, [], 'confirmed']],
  'a 204, and only its answer note fails': [[0, null, [P, ...R], 'confirmed'], [0, null, [], 'confirmed']],
  'the store cannot be written at all': [[1, ['managed-binding-write-failed', 'EACCES'], [], null], null],
};
const seen = (run) => (run ? [run.exit, run.exit ? [run.code, run.root] : null, run.sent, run.effects.length ? run.effects[0] : null] : null);

const rootCode = (e) => (e && e.cause ? rootCode(e.cause) : (e && e.code) || null);

// `as`: the driver a settlement module builds (rule-settlement's rule or bpf-settlement's process flow) and the state it
// sets; the matrix drives the rule's activation.
const AS_RULE = { family: FAMILY, rootKind: 'business-rule', noun: 'rule', driftCode: 'rule-drift', target: 'Active' };
async function drive(route, row, as = AS_RULE) {
  const dir = makeTempDir('workflow-drive-routes-');
  const wire = createManagedWire();
  wire.workflows.set(ROW, { workflowid: ROW, ...(as.target === 'Active' ? { statecode: 0, statuscode: 1 } : { statecode: 1, statuscode: 2 }) });
  const answer = wire.request;
  wire.request = async (req) => {
    const out = await answer(req);
    if (req.method === 'GET' && new URL(req.url).pathname.endsWith('/workflows')) {
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [...wire.workflows.values()] }) };
    }
    return out;
  };
  if (row.answer) wire.script((e) => e.method === 'PATCH', { statusCode: row.answer, body: { error: { message: `wire ${row.answer}` } }, unapplied: !row.applied });
  let inject = true;
  let notes = 0;
  const ws = path.join(dir, 'ws');
  const openStore = () => openManagedBindings({
    workspaceDir: ws, environment: ORIGIN, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution',
    deps: {
      writeFileAtomic(file, text) {
        const parsed = JSON.parse(text);
        const next = parsed.workflowEffects[0] ? parsed.workflowEffects[0].state : '(prepare)';
        if (inject && row.fails(next, parsed.revision)) {
          if (row.once) inject = false;
          throw Object.assign(new Error(row.code || 'ENOSPC'), { code: row.code || 'ENOSPC' });
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      },
    },
  });
  const open = () => {
    const store = openStore();
    if (!row.noteFails) return store;
    const note = store.noteEffectOutcome;
    store.noteEffectOutcome = (...args) => {
      notes += 1;
      if (inject) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      return Reflect.apply(note, store, args);
    };
    return store;
  };

  // The write root's route: the root composed over the evidenced Node port, whose socket reaches the wire through a loopback
  // server; the driver runs inside an explicit parent scope (a configuration write), and its effect scope opens beneath it.
  // The outcome is the parent scope's (the harness assigns it; no command process runs): a failure a mark or a note kept is the parent's even when the driver caught it.
  async function serve() {
    if (served) return served;
    const server = nodeHttp.createServer((req, res) => {
      const parts = [];
      req.on('data', (b) => parts.push(b));
      req.on('end', async () => {
        const out = await wire.request({ method: req.method, url: `${ORIGIN}${req.url}`, headers: req.headers, body: parts.length ? Buffer.concat(parts) : null });
        const body = out.body === undefined || out.body === null ? '' : typeof out.body === 'string' ? out.body : JSON.stringify(out.body);
        res.writeHead(out.statusCode, { ...(out.headers || {}), 'content-length': String(Buffer.byteLength(body)) });
        res.end(body);
      });
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    closers.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
    served = `http://127.0.0.1:${server.address().port}`;
    return served;
  }

  // One loopback server per drive, so both runs reach the same origin the workspace is bound to.
  async function rootFor(store) {
    const origin = await serve();
    const { port, evidence } = evidencedEngineHttp(origin, Object.freeze({ identity: () => null, read: () => ({ token: null }) }));
    const root = createWriteRoot({
      transport: {
        http: port, clock: { now: () => Date.now(), sleep: async () => {} }, entropy: { bytes: (n) => new Uint8Array(n) }, url: createNodeUrl(),
        cancel: createCancelController().signal, dataverseOrigin: (s) => (String(s).replace(/\/+$/, '') === origin ? origin : null),
        target: origin, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: Date.now() + 600_000, maxResponseBytes: 10_000_000,
      },
      evidence, effects: store, sources: { dataverse: { audience: 'dataverse', getToken: () => 'x'.repeat(40) } },
    });
    root.connect('dataverse');
    const top = root.views((c) => ({ raw: c.dataverse }));
    let parent = null;
    let current = null;
    const httpClient = new Proxy({}, {
      get(_, name) {
        const view = (current || parent || top).raw;
        const v = view[name];
        return typeof v === 'function' ? v.bind(view) : v;
      },
    });
    explicitOpen = (record, fn) => (parent || top).withScope(root.run.workflowEffect(record), (child) => {
      const prev = current;
      current = child;
      opened += 1;
      return Promise.resolve().then(() => fn((target) => target)).finally(() => { current = prev; });
    });
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(path.join(dir, 'sdk')), instanceUrl: origin, httpClient, languageCode: 1033 });
    await sdk.initWorkspace();
    const within = (fn) => root.command(top, (v) => { parent = v; return Promise.resolve().then(fn).finally(() => { parent = null; }); });
    const end = async (failure) => {
      const out = await root.end(failure);
      attempts.push(...root.attempts());
      return out;
    };
    return { sdk, httpClient, instanceUrl: origin, within, end };
  }

  async function clientsFor(store) {
    if (route === 'root') return rootFor(store);
    if (route === 'ambient') {
      explicitOpen = null;
      return sdkOver(wire, { workspaceDir: path.join(dir, 'sdk'), workflowEffectGate: context.createWorkflowEffectGate({ store }) });
    }
    const run = createGateRun();
    const conn = run.connection('dataverse');
    const client = createAzHttpClient(ORIGIN, {
      getToken: () => 'x'.repeat(40), request: conn.fence(wire.request), sleep: async () => {},
      ...conn.decisions({ workflowEffectGate: context.createRunWorkflowEffectGate({ store }) }),
    });
    const root = run.views({ clients: { dataverse: client }, derive: (c) => ({ raw: c.dataverse }) });
    let current = null;
    // Every call goes to the view the driver is in: the effect's scope while its write runs, the root otherwise.
    const httpClient = new Proxy({}, {
      get(_, name) {
        const view = (current || root).raw;
        const v = view[name];
        return typeof v === 'function' ? v.bind(view) : v;
      },
    });
    // The write's view is the client itself: every call already goes to the effect's scope through `httpClient` above.
    explicitOpen = (record, fn) => root.withScope(run.workflowEffect(record), (child) => {
      const prev = current;
      current = child;
      opened += 1;
      return Promise.resolve().then(() => fn((target) => target)).finally(() => { current = prev; });
    });
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(path.join(dir, 'sdk')), instanceUrl: ORIGIN, httpClient, languageCode: 1033 });
    await sdk.initWorkspace();
    return { sdk, httpClient };
  }

  let token = null;
  let opened = 0;
  const closers = [];
  const attempts = [];
  let served = null;
  ambientOpened = 0;
  async function once(first) {
    const store = open();
    const { sdk, httpClient, instanceUrl = ORIGIN, within = (fn) => fn(), end = null } = await clientsFor(store);
    const driver = createWorkflowDriver({ store, sdk, httpClient, instanceUrl, family: as.family, key: KEY, label: 'Hide', noun: as.noun, driftCode: as.driftCode, conditionalEdits: true });
    const from = wire.log.length;
    let outcome;
    try {
      if (first) {
        token = store.prepareAttempt({ family: as.family, key: KEY, baseGeneration: null, root: { kind: as.rootKind, key: KEY, id: ROW }, knownScopes: [], declarationSha256: h('e') });
        store.markSending(token, { proofVersion: 1, proofSchema: 'rule-v1', rootId: ROW, baseProofSha256: null, sentProjectionSha256: h('b'), preservationSha256: h('c'), baseObservation: null, children: [] });
      }
      await within(() => driver.driveState(token, ROW, as.target, 'W/"1"', { conditional: true, observed: as.target === 'Active' ? 'Draft' : 'Active' }));
      outcome = { exit: 0 };
    } catch (e) {
      outcome = { exit: 1, code: e.code || null, message: e.message, root: rootCode(e) };
    }
    if (end) {
      const closed = await end(outcome.exit ? new Error(outcome.message) : undefined);
      if (!outcome.exit && closed.status !== 'ok') outcome = { exit: 1, code: closed.error.code || null, message: closed.error.message, root: rootCode(closed.error) };
    }
    explicitOpen = null;
    const effects = fs.existsSync(ws) ? open().refresh().envelope.workflowEffects.map((e) => e.state) : [];
    return { ...outcome, sent: wire.log.slice(from).map((e) => `${e.method} ${e.path.replace(/\(.*$/, '')}`), effects };
  }
  let first;
  let next;
  try {
    first = await once(true);
    inject = false;
    next = token ? await once(false) : null;
  } finally {
    for (const close of closers) await close();
  }
  return { first, next, row: wire.workflows.get(ROW).statecode, notes, opened: { scopes: opened, ambient: ambientOpened }, ...(route === 'root' ? { attempts } : {}) };
}

test('the workflow driver: for each way the binding store can fail around one state change, a maker sees the same run on both routes — its exit, its message, its sends, its records and the next run', async () => {
  for (const [name, row] of Object.entries(ROWS)) {
    const ambient = await drive('ambient', row);
    const explicit = await drive('explicit', row);
    assert.deepEqual([seen(ambient.first), seen(ambient.next)], EXPECTED[name], name);
    if (row.noteFails) assert.equal(ambient.notes, 0, `${name}: the note is never asked`);
    // Each route opened its own: the explicit run's effect went through its scope, never the ambient context.
    const writes = [ambient.first, ambient.next].filter((r) => r && r.sent.includes(P)).length;
    assert.ok(ambient.opened.ambient >= writes && ambient.opened.scopes === 0, `${name}: today's route`);
    assert.deepEqual(explicit.opened, { scopes: ambient.opened.ambient, ambient: 0 }, `${name}: the explicit route`);
    delete ambient.opened;
    delete explicit.opened;
    assert.deepEqual(explicit, ambient, name);
  }
});

// A resumed state change whose first send's answer was lost is never sent again, so while the row is not in that state a
// rerun alone stops on it each time: the stop names the maker's way out instead of implying that waiting proves it, and
// that way out names the state the change sets (rule-settlement and bpf-settlement drive Draft as well as Active), so a
// maker is never told to activate a row the spec declares Draft.
test('the workflow driver: a resumed state change it cannot prove stops naming the maker\'s way out for that state, with nothing sent', async () => {
  const FLOW = { family: 'bpf', rootKind: 'bpf', noun: 'process flow', driftCode: 'bpf-drift' };
  const TAIL = 'if it is as declared, then rerun: the run proves it by reading, and the state change is not sent again';
  const cases = [
    [AS_RULE, `Hide: setting the rule Active is not proved yet and is not sent again; a rerun proves it only if the row is Active by then. Activate the rule yourself ${TAIL}`],
    [{ ...AS_RULE, target: 'Draft' }, `Hide: setting the rule Draft is not proved yet and is not sent again; a rerun proves it only if the row is Draft by then. Set the rule to Draft in Maker yourself ${TAIL}`],
    [{ ...FLOW, target: 'Active' }, `Hide: setting the process flow Active is not proved yet and is not sent again; a rerun proves it only if the row is Active by then. Activate the process flow yourself ${TAIL}`],
    [{ ...FLOW, target: 'Draft' }, `Hide: setting the process flow Draft is not proved yet and is not sent again; a rerun proves it only if the row is Draft by then. Set the process flow to Draft in Maker yourself ${TAIL}`],
  ];
  for (const [as, message] of cases) {
    const { next, row } = await drive('ambient', ROWS['a 412, and its note fails'], as);
    const what = `${as.noun} ${as.target}`;
    assert.deepEqual([next.code, next.sent, next.message], ['managed-settlement-pending', R, message], what);
    assert.equal(row, as.target === 'Active' ? 0 : 1, `${what}: the row is left as the refused change found it`);
  }
});

// The same matrix with the driver composed under the write root, inside an explicit parent scope, over the evidenced Node
// port: what a maker sees is today's run for every row, and every physical attempt was accepted and flushed.
test('the workflow driver under the write root: for each way the binding store can fail around one state change, the parent-scope outcome, sends, records and next run are today\'s', async () => {
  const r = {};
  for (const [name, row] of Object.entries(ROWS)) {
    const ambient = await drive('ambient', row);
    const rooted = await drive('root', row);
    r[name] = { today: [seen(ambient.first), seen(ambient.next)], root: [seen(rooted.first), seen(rooted.next)] };
    const sent = [rooted.first, rooted.next].reduce((n, x) => n + (x ? x.sent.length : 0), 0);
    assert.equal(rooted.attempts.length, sent, `${name}: one evidenced attempt per request the wire saw`);
    assert.ok(rooted.attempts.every((a) => a.accepted && a.delivery === 'flushed'), `${name}: every attempt accepted and flushed`);
  }
  for (const [name, x] of Object.entries(r)) assert.deepEqual(x.root, x.today, name);
  // The applied 503 whose note failed and whose read-back proved it: the command succeeds, and nothing is sent again.
  assert.deepEqual(r['a 503 applied, and its note fails once'].root, EXPECTED['a 503 applied, and its note fails once']);
});
