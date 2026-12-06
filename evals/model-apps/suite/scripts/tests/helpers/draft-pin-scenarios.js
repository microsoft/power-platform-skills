'use strict';
// The create pins of a stable create (host/creates-stable-build.js `materialised`, the publication barrier's pinCreate) driven
// through the plugin's real HTTP client over the barrier's transport gate, as the CLI composes them: one create's draft
// materialised once, twice with the same body, twice with another body, pushed with another body, and two drafts in one create;
// each create is followed, after it ended, by a push of its row with another body (what a later, unrelated push sends). Each
// scenario answers its callers' outcomes and ONE ordered trace of the requests that reached the socket:
//   send POST <collection> <body>
// Scenarios take the module's factories, so one set of scenarios can be run over two versions of it.
//
// The body a draft's push must carry is the SDK's serialisation of the draft (host/create-request-body.js expectedCreateBody),
// which creates-stable-build.js takes when it loads: it is replaced HERE, before any version of that module is loaded, by the
// fake workspace's own answer (a draft { id, name } becomes { name, savedqueryid: id }).

const crb = require('../../../../../../plugins/model-apps/scripts/host/create-request-body.js');

crb.expectedCreateBody = (sdk, family, id, artifact) => sdk.expected(family, id, artifact);

const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const V1 = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const V2 = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
// A store the stable creates accept (one pending view attempt, so createStableCreates answers a port for a spec with no
// declaration) and that `materialised` reads only as "there is a store".
const PIN_STORE = Object.freeze({ snapshot: () => ({ envelope: { attempts: [{ family: 'view' }] } }), readGroup: () => ({ committed: null, pending: null }) });

const bodyText = (b) => (b === undefined || b === null ? '' : Buffer.isBuffer(b) ? b.toString('utf8') : typeof b === 'string' ? b : JSON.stringify(b));

// The workspace (the maker SDK's listArtifacts / diffArtifact of a local draft), one barrier, one client over its gate, and
// the stable creates' port: `create(fn)` runs fn in one create's pin scope (port.runScoped), `materialise(id, name)` writes the
// local draft { id, name } and tells the port it was made.
function world({ createStableCreates, createPublicationBarrier }) {
  const trace = [];
  const drafts = new Map();
  const sdk = {
    listArtifacts: async (type) => [...drafts.values()].filter((d) => d.kind === type).map((d) => ({ id: d.artifact.id })),
    diffArtifact: async (type, id) => ({ changes: drafts.has(id) ? [{ pointer: '', type: 'added', newValue: drafts.get(id).artifact }] : [] }),
    expected: async (family, id, artifact) => ({ name: artifact.name, [family.idField]: id }),
  };
  const barrier = createPublicationBarrier();
  const socket = async (req) => {
    trace.push(`send ${req.method} ${new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d\//, '')} ${bodyText(req.body)}`);
    return { statusCode: 204, headers: {}, body: '' };
  };
  const client = createAzHttpClient(ORG, { getToken: () => 'test-token', sleep: async () => {}, random: () => 0, now: () => 0, request: barrier.gateRequest(socket) });
  const stable = createStableCreates({ spec: {}, sdk, store: PIN_STORE, barrier, basePort: { run: (request, execute) => execute() } });
  // A create runs scoped (port.runScoped): its own `materialised` is handed to its work, so `materialise` pins through the
  // create running now (`current`); outside one it asks the port itself, which ties the draft to no create.
  let current = null;
  const materialise = (id, name) => {
    const artifact = { id, name };
    drafts.set(id, { kind: 'view', artifact });
    return outcome((current || stable.port).materialised({ kind: 'view', id, artifact }));
  };
  const push = (id, name) => outcome(client.post(`${API}/savedqueries`, { name, savedqueryid: id }));
  const create = (fn) => stable.port.runScoped({ kind: 'view', key: 'any' }, async (ids, own) => {
    current = own;
    try { return await fn(); } finally { current = null; }
  });
  return { trace, materialise, push, create };
}

// A call's outcome: the status the client resolved with and the message of its error body, or the failure it carried.
const outcome = (p) => Promise.resolve(p).then(
  (v) => (v && Number.isInteger(v.status) ? `${v.status}${v.body && v.body.error ? ` ${v.body.error.code}: ${v.body.error.message}` : ''}` : 'ok'),
  (e) => `failed ${(e && (e.statusCode || e.status || e.code)) || ''}: ${e && e.message}`,
);

const SCENARIOS = {
  async 'a draft materialised once, pushed with its body'(m) {
    const w = world(m);
    const out = await w.create(async () => [await w.materialise(V1, 'Declared'), await w.push(V1, 'Declared')]);
    return { out, after: await w.push(V1, 'Other'), trace: w.trace };
  },
  async 'a draft materialised once, pushed with another body'(m) {
    const w = world(m);
    const out = await w.create(async () => [await w.materialise(V1, 'Declared'), await w.push(V1, 'Edited')]);
    return { out, after: await w.push(V1, 'Other'), trace: w.trace };
  },
  async 'two drafts in one create, each pushed with its body'(m) {
    const w = world(m);
    const out = await w.create(async () => [await w.materialise(V1, 'One'), await w.materialise(V2, 'Two'), await w.push(V1, 'One'), await w.push(V2, 'Two')]);
    return { out, after: [await w.push(V1, 'Other'), await w.push(V2, 'Other')], trace: w.trace };
  },
  // The two cases a draft materialised again in its create decides: the same body (its push serialised twice), and another.
  async 'a draft materialised twice with the same body, pushed with it'(m) {
    const w = world(m);
    const out = await w.create(async () => [await w.materialise(V1, 'Declared'), await w.materialise(V1, 'Declared'), await w.push(V1, 'Declared')]);
    return { out, after: await w.push(V1, 'Other'), trace: w.trace };
  },
  async 'a draft materialised again with another body, pushed with each'(m) {
    const w = world(m);
    const out = await w.create(async () => [await w.materialise(V1, 'Declared'), await w.materialise(V1, 'Edited'), await w.push(V1, 'Declared'), await w.push(V1, 'Edited')]);
    return { out, after: await w.push(V1, 'Other'), trace: w.trace };
  },
};

module.exports = { SCENARIOS, V1, V2 };
