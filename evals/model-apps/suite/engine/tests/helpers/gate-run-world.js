'use strict';
// One gate run over fenced clients, for the explicit gate facets' own tests: the per-run object (engine/gates/gate-run.js)
// with the managed create set facet (engine/gates/managed-create-set.js) and the create run handle (engine/gates/create-run.js),
// each module loaded normally and inside a bare V8 context (no AsyncLocalStorage, no URL; helpers/bare-vm.js). Shared by
// scripts/tests/gates/gate-create-run.test.js (the create run, on these fakes alone) and scripts/tests/gates/gate-managed-create.test.js
// (the managed create set, over the managed binding store and the library's content kit).

const crypto = require('node:crypto');
const { loadBare } = require('./bare-vm.js');
const { nodeUrlFacts } = require('./node-url-facts.js');
const { dataverseOrigin } = require('../../../../../../plugins/model-apps/engine/contract/dataverse-origin.js');
const S = require('./scope-fixtures.js');

const ENTRIES = {
  run: 'gates/gate-run.js',
  mc: 'gates/managed-create-set.js',
  cr: 'gates/create-run.js',
  workflow: 'context/workflow-effect-gate.js',
  transport: 'transport/http-client.js',
};
const loaded = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../../../../../../plugins/model-apps/engine/${rel}`)]));
const bare = loadBare(ENTRIES);
// Both realms, the node one first: each test runs once in each.
const REALMS = Object.freeze([['node', loaded], ['bare vm', bare.exports]]);

const nodeHost = {
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (typeof raw === 'string' ? raw : raw ? Buffer.from(raw).toString('utf8') : ''),
  pathnameOf: (url) => { try { return new URL(url, S.ORG).pathname; } catch { return null; } },
};
const refusal = async (p) => { try { await p; return 'ok'; } catch (e) { return `${e.code}: ${e.message}`; } };
const refusalNow = (fn) => { try { fn(); return 'ok'; } catch (e) { return `${e.code || e.name}: ${e.message}`; } };
// The set's facts copied into this realm (an array made in the bare context is not deep-equal to one made here).
const factsOf = (E, state) => JSON.parse(JSON.stringify(E.mc.setOutcome(state).facts));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
// What a pin-only fake adds to be a barrier the run can watch (create-facets.js bindPinBarrier): a port whose watch the run
// registers its change count with, answering its cell that no change is under way. It never tells a change: these fakes
// place no pin while a pin is read.
const WATCHED = Object.freeze({ publishScreen: () => ({ watch() { return { open: false }; } }) });
const API_URL = `${S.API}/customapis`;
// The deep insert's 201: the custom API and its request parameter (scripts/tests/helpers/managed-rows.js API and REQ).
const API_ID = '11111111-1111-4111-8111-111111111111';
const REQ_ID = '22222222-2222-4222-8222-222222222222';
const created = () => ({ statusCode: 201, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ customapiid: API_ID, CustomAPIRequestParameters: [{ customapirequestparameterid: REQ_ID, uniquename: 'p' }] }) });
// One fenced client of `run` for `role`, its socket recording each handoff and answering the deep insert 201 (or what
// `respond(req)` answers: a response, a promise of one, or nothing for the default). `observer(req)`: a wrapper above the
// fence that awaits its promise before handing the request on (a send observer's own store work). `bypass`: a client whose
// request never reaches the fence, answered 201 by a local layer (no handoff, no service evidence).
function clientOf(E, run, role, handoffs, { respond = null, gateOver = null, observer = null, bypass = false } = {}) {
  const connection = run.connection(role);
  const request = async (req) => {
    handoffs.push(`${role === 'dataverse' ? '' : `${role} `}${req.method} ${new URL(req.url).pathname.split('/').pop()}`);
    await new Promise((r) => setImmediate(r));
    const scripted = respond ? await respond(req) : null;
    if (scripted) return scripted;
    return req.method === 'POST' ? created() : { statusCode: 204, headers: {}, body: '' };
  };
  const base = E.workflow.createWorkflowEffectKit(nodeHost).createWorkflowEffectGate({ store: S.emptyEffectStore() });
  const gate = gateOver ? Object.assign(Object.create(base), gateOver(base)) : base;
  const fence = connection.fence(request);
  const fenced = bypass ? async () => created() : fence;
  return E.transport.createHttpClient(S.ORG, {
    getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', request: observer ? (req) => observer(req).then(() => fenced(req)) : fenced,
    sleep: async () => {}, random: () => 0, now: () => 0, url: { parse: nodeUrlFacts }, parseDate: Date.parse, dataverseOrigin, ...connection.decisions({ workflowEffectGate: gate }),
  });
}
// One run (with `kit`, the managed create set's content kit, when one is given) and one client per role (clientOf), all
// recording into one list of handoffs. `worldWith(KIT)` makes it with KIT the kit when a test names none.
const worldWith = (KIT) => function world(E, { kit = KIT, roles = ['dataverse'], ...opts } = {}) {
  const run = E.run.createGateRun(kit ? { managedCreate: kit } : undefined);
  const handoffs = [];
  const clients = Object.fromEntries(roles.map((role) => [role, clientOf(E, run, role, handoffs, opts)]));
  return { run, root: run.views({ clients }), handoffs };
};
const err = (e) => (e ? `${e.code || e.name}: ${e.message}` : null);
const ticks = async (n = 5) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };

// The create run's pin fixtures over `world`; `createPublicationBarrier` is the barrier recordedBarrier wraps (the
// library's, handed in by the test file until the barrier has an engine home).
function pinKit(world, createPublicationBarrier) {
  // The create run's hook over a recording barrier: each pin records its release; `prepare` may hold its evidence.
  // The body a draft's push must carry is `{ id }`, or `{ id, artifact }` when the draft names one.
  function pinWorld(E, { store = {}, hold = null, ...opts } = {}) {
    const w = world(E, opts);
    const pins = [];
    const prepared = [];
    const prepare = async ({ kind, id, artifact }) => { prepared.push(`${kind} ${id}`); if (hold) await hold.promise; return artifact === undefined ? { id } : { id, artifact }; };
    const pinCreate = ({ collection, id, matches }) => { const pin = { collection, id, released: false, refused: false, matches, release() { pin.released = true; } }; pins.push(pin); return pin; };
    w.run.bindPinBarrier({ pinScreen: () => () => null, pinCreate, ...WATCHED });
    const families = { view: { collection: 'savedqueries', idField: 'savedqueryid' } };
    const hook = w.run.materialisedHook({ store, families, prepare });
    return { ...w, pins, prepared, hook };
  }
  const V1 = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
  const V2 = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
  // The real barrier, its pins wrapped: each release and each read of `refused` is recorded, and `fail` (a `release i` or a
  // `refused i`) throws instead — a release that throws before releasing, so its own pin stays. `answer` makes the failing
  // release answer instead of throwing: a rejected promise (and its pin stays), or, its pin released, a promise fulfilled
  // with nothing, a value, or a thenable (whose `then` counts its calls in `thens`).
  function recordedBarrier(fail = null, answer = 'throw') {
    const real = createPublicationBarrier();
    const calls = [];
    const thens = [];
    let n = 0;
    return {
      calls,
      thens,
      pinScreen: () => real.pinScreen(),
      publishScreen: () => real.publishScreen(),
      pinCreate(a) {
        const pin = real.pinCreate(a);
        const i = n;
        n += 1;
        return {
          release() {
            calls.push(`release ${i}`);
            if (fail !== `release ${i}`) return pin.release();
            if (answer === 'throw') throw new Error('the barrier failed to release');
            if (answer === 'rejected') return Promise.reject(new Error('the barrier failed to release, later'));
            pin.release();
            if (answer === 'fulfilled') return Promise.resolve();
            if (answer === 'value') return 'released';
            return { then() { thens.push(i); } };
          },
          get refused() { calls.push(`refused ${i}`); if (fail === `refused ${i}`) throw new Error('the pin could not be read'); return pin.refused; },
        };
      },
    };
  }
  const V3 = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
  // A create that pins `ids` over `barrier` and ends; answers how it ended, its reader's pin count after, and what a root
  // write to each id's row answered after it (`ok`, or the 409 a pin left behind stops it with).
  async function pinsReleased(E, ids, barrier) {
    const w = world(E);
    w.run.bindPinBarrier(barrier);
    const hook = w.run.materialisedHook({ store: {}, families: { view: { collection: 'savedqueries', idField: 'savedqueryid' } }, prepare: async ({ id }) => ({ savedqueryid: id, name: 'Declared' }) });
    let reader = null;
    const ended = await refusal(w.root.withScope(w.run.createRun(), async (c) => { reader = c.createRun; for (const id of ids) await hook(c, { kind: 'view', id }); }));
    const writes = [];
    for (const id of ids) writes.push(await S.settle(w.root.dataverse.post(`${S.API}/savedqueries`, { savedqueryid: id, name: 'Other' })));
    return { ended, pinned: reader.pinned, writes, handoffs: w.handoffs };
  }

  // Collects the rejections nobody handled while `fn` runs and a few turns after it (a release's rejected promise must be
  // observed by the clean-up, not left to the process).
  async function unhandledDuring(fn) {
    const seen = [];
    const on = (reason) => { seen.push(reason); };
    process.on('unhandledRejection', on);
    try {
      const out = await fn();
      for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
      return { out, seen };
    } finally {
      process.off('unhandledRejection', on);
    }
  }

  return { pinWorld, V1, V2, V3, recordedBarrier, pinsReleased, unhandledDuring };
}

module.exports = {
  ENTRIES, loaded, bare, REALMS, nodeHost, refusal, refusalNow, factsOf, deferred, WATCHED, API_URL, API_ID, REQ_ID, created, clientOf, worldWith, err, ticks, pinKit,
};
