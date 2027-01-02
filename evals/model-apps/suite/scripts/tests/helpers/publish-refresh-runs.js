'use strict';
// The runs of publish-refresh-refused.test.js: a governed publish refused 401 whose FRESH credential, asked for after that 401, cannot be
// had - in a build (each route of helpers/publish-once-env.js ORDER), in `app create --publish` and in a teardown's reset publish. What
// each run did is summed up the same way for every tree it runs on, so a run of the change and a run of the build before it compare whole:
// every request that reached the fake's socket after the fault was armed, in order, the publishes among them, the credential asked for,
// every wait, and how the run ended - its ids elided, since each run makes its own. The paired runs of publish-first-credential.test.js
// (`traced`) also keep every warning the run printed, in order, and run over the doubles below that reshape what the SDK hands back.
//
// Over the REAL vendored SDK, the plugin's own HTTP client and the stateful fake of helpers/fake-lifecycle-org.js, faulted at its socket.
//
// What each watched publish saw is recorded as the session accounts for it (`accounts`): the session takes the two accounting steps of
// transport/send-hooks.js when it loads, so they are wrapped here, before anything loads the session, and only where the tree has them - a
// tree without them is run as it is. The wrap hands every argument and answer through unchanged.
const hooks = require('../../../../../../plugins/model-apps/engine/transport/send-hooks.js');
const accounts = [];
const owners = [];
const slots = new WeakMap();
const ownerOf = (owner) => { const at = owners.indexOf(owner); return at >= 0 ? at : owners.push(owner) - 1; };
const slotOf = (slot) => { if (!slots.has(slot)) slots.set(slot, `#${++slotOf.next}`); return slots.get(slot); };
slotOf.next = 0;
if (typeof hooks.unsentAccount === 'function') {
  const account = hooks.unsentAccount;
  hooks.unsentAccount = (watch, outcome, failed) => {
    const proof = account(watch, outcome, failed);
    accounts.push({
      owner: ownerOf(watch.owner),
      observed: watch.observed,
      positions: watch.slots.map((slot) => (slot !== null && typeof slot === 'object' && 'told' in slot
        ? `${slotOf(slot)} ${slot.told ? 'told' : 'untold'}${slot.entered ? ', entered' : ''}${slot.broken ? ', broken' : ''}` : 'unproved')),
      unsent: proof ? proof.unsent.length : null,
    });
    return proof;
  };
}
// Each preflight the session arms, while `arms.on`: the callback it armed, and whether it was installed - so a case can tell that
// overlapping publishes were each given a callback of their own. Handed through unchanged.
const arms = { on: false, seen: [] };
if (typeof hooks.armPreflight === 'function') {
  const arm = hooks.armPreflight;
  hooks.armPreflight = (carrier, rule, installed) => {
    if (arms.on) arms.seen.push({ rule, installed });
    return arm(carrier, rule, installed);
  };
}
const { environment, publishesSince, scopes, build, ORDER } = require('./publish-once-env.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('./lifecycle-harness.js');
const { withoutCreationRecord } = require('./creation-record-requests.js');
const { createApp } = require('../../../../../../plugins/model-apps/scripts/apps.js');

// A 401 in each form its body may take: an OData error, nothing, plain text, a JSON string, JSON null.
const BODIES = Object.freeze({
  'a JSON error body': { headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"0x80072560","message":"The access token is invalid."}}' },
  'an empty body': { headers: {}, body: '' },
  'a plain-text body': { headers: { 'content-type': 'text/plain' }, body: 'Unauthorized' },
  'a JSON string body': { headers: { 'content-type': 'application/json' }, body: '"Unauthorized"' },
  'a JSON null body': { headers: { 'content-type': 'application/json' }, body: 'null' },
});
const refusal = (body) => async () => ({ statusCode: 401, ...BODIES[body] });

// How the credential is had once the 401 came. `fresh`: the client's request for a NEW token after a 401 (http-client.js, `{ fresh: true }`);
// any other request is an ordinary one, which a client answers from its own memo of the token until it has none.
//   - 'its refresh unavailable for a moment': the first fresh request throws; every later request is answered.
//   - 'its sign-in lapsed': the first fresh request answers no token, and so does every request after it.
//   - 'its second refresh unavailable': the first fresh request is answered, the second throws, every later one is answered.
const SIGN_IN = Object.freeze({
  'its refresh unavailable for a moment': () => { let fresh = 0; return (isFresh) => { if (isFresh && ++fresh === 1) throw new Error('az: refresh unavailable'); return 'fake-token'; }; },
  'its sign-in lapsed': () => { let lapsed = false; return (isFresh) => { if (isFresh) lapsed = true; return lapsed ? null : 'fake-token'; }; },
  'its second refresh unavailable': () => { let fresh = 0; return (isFresh) => { if (isFresh && ++fresh === 2) throw new Error('az: refresh unavailable'); return 'fake-token'; }; },
});
// The sign-ins of the paired runs (`traced`), which compare the order of what was sent and the warnings too: the three above, and
//   - 'its refresh and first fallback credential refused': the first fresh request answers no token, and so does the ordinary request
//     after it - the first publish handed to the client after the refusal has no credential, so it is never sent - and every later
//     request is answered.
const TRACED_SIGN_IN = Object.freeze({
  ...SIGN_IN,
  'its refresh and first fallback credential refused': () => {
    let refused = false;
    let plain = 0;
    return (isFresh) => {
      if (isFresh) { refused = true; return null; }
      return refused && ++plain === 1 ? null : 'fake-token';
    };
  },
});
// The client's own dependencies for one run: its credential, as `signIn` says once `state.armed`, and its waits, recorded and not slept.
function clientOf(signIn, armed = true) {
  const answer = TRACED_SIGN_IN[signIn]();
  const state = { armed, calls: [], waits: [] };
  const getToken = (url, opts) => {
    const isFresh = Boolean(opts && opts.fresh);
    if (!state.armed) return 'fake-token';
    state.calls.push(isFresh ? 'fresh' : 'plain');
    return answer(isFresh);
  };
  return { state, clientDeps: { getToken, sleep: async (ms) => { state.waits.push(ms); } } };
}

const GUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const elide = (text) => String(text).replace(GUID, 'G');
// What reached the socket after `mark`: each request, and the publishes among them (`!` before the one the fault met), in order. The
// requests are compared as a SORTED list: a build reads and writes several components at once, so their order varies from run to run
// on any tree, while which requests were sent, and how many times each, does not.
// The lookup of a chart by its name also asks for the chart's published description, which the builds the recordings were made on did not
// (engine/build/writer/charts.js findDescribedChart): the same one request, so it is compared as they sent it.
const CHART_LOOKUP = '/savedqueryvisualizations?$select=savedqueryvisualizationid';
// So does the SDK's own read of a table whose sample rows it adds, for whether the table takes them under ids of their names (engine/features/tables/keyed-sample-rows.js).
const asRecorded = (where) => String(where).replace(`${CHART_LOOKUP},description&`, () => `${CHART_LOOKUP}&`).replace(',TableType,IsActivity', '');
// A build that gives roles access to tables reads those tables' ids once when the grants end (engine/build/writer/grant-recreated.js), which the
// builds the recordings were made on did not: that one read is left out, and a second would be compared.
const TABLE_IDS = /^\/EntityDefinitions\?\$select=LogicalName,MetadataId&\$filter=/;
const isTableIdsLine = (line) => { const m = /^\w+ GET (.*)$/.exec(line); return !!m && TABLE_IDS.test(m[1]); }; // the same read in a trace: `wire GET <where>`
// The ids of sample rows are made of the organization too. The build command has it from its sign-in check; the harness's build has no such check, so it asks right before its first rows. That one read is left out as well, and no other: a
// teardown and a rebuild that adds no rows ask who they are for reasons of their own.
const IDENTITY = /^\/WhoAmI\(\)$/;
const ROWS = /\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/;
// A build that made something ends with the requests of the solution's creation record, which has tests of its own: they are left out by their address.
function sinceRecorded(wire, bodies) {
  const sent = withoutCreationRecord(wire, (r) => ({ url: r.where, body: bodies.get(r) }));
  const added = [sent.findIndex((r) => r.method === 'GET' && TABLE_IDS.test(r.where))];
  const rows = sent.findIndex((r) => r.method === 'POST' && ROWS.test(r.where));
  if (rows >= 0) added.push(sent.slice(0, rows).findLastIndex((r) => r.method === 'GET' && IDENTITY.test(r.where)));
  return sent.filter((_, i) => !added.includes(i));
}
// A build that ends well with its sign-in lapsed has no credential for the creation record's first request either: that one is asked for last, nothing is sent, and
// one line says so. The line and its credential are left out, and nothing else.
const RECORD_LINE = /^The app builder's list of what it created in solution /;
function isUnsentRecord(state, text) {
  if (!RECORD_LINE.test(text)) return false;
  if (state.unsentRecord || state.calls.at(-1) !== 'plain') throw new Error(`the creation record's line is not a build's last word on its credential: ${text}`);
  state.unsentRecord = state.calls.length;
  return true;
}
function observed(env, mark, state) {
  return {
    requests: sinceRecorded(env.wire.slice(mark), env.bodies).map((r) => elide(`${r.method} ${asRecorded(r.where)}`)).sort(),
    published: publishesSince(env, mark).map((r) => `${r.faulted ? '!' : ''}${scopes(r.xml)}`),
    credential: state.calls.filter((_, i) => i + 1 !== state.unsentRecord).join(' '),
    clientWaits: state.waits,
  };
}

// THE ORDER OF THE FORMS. A build makes its forms side by side (engine/build/writer/forms.js), each a create and then its AddSolutionComponent, and
// one of the kitchen sink's four has an event handler, wired as soon as that form is made: its saved copy is fetched
//   GET /systemforms(<id>)?$select=formid, GET /systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml,..., GET /systemforms(<id>)?$select=formid
// and then read again to be edited. The SDK takes no saved copy for current once any other write of the connection is answered, so a sibling form's
// write answered BETWEEN that fetch and that read has the copy fetched once more: those three reads, and nothing else. Whether one lands there depends
// on the machine, so a build whose requests are counted sends the wiring's fetch only when every form's AddSolutionComponent is answered (formsApart).
// `siblingInside` puts one there instead: the Task form's create is answered once the wiring has its copy, and the wiring goes on once that create is
// done; the Task form's AddSolutionComponent waits for the wiring's own save.
const FORMS = kitchenSinkSpec().forms.length;
const FORM_COMPONENT = 60; // https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent#componenttype-choicesoptions
const signal = () => { let open; const opened = new Promise((resolve) => { open = resolve; }); return { open, opened }; };
function formsApart({ siblingInside = false } = {}) {
  const [added, fetched, wired, siblingPushed] = [signal(), signal(), signal(), signal()];
  let [answered, taskId, wiring] = [0, null, false];
  const transport = (forward) => async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname);
    let body = null;
    try { body = JSON.parse(req.body); } catch { /* no JSON body */ }
    if (req.method === 'GET' && /\/systemforms\([^)]*\)$/.test(where)) await added.opened;
    if (req.method === 'PATCH' && /\/systemforms\([^)]*\)$/.test(where)) wired.open();
    const adds = req.method === 'POST' && where.endsWith('/AddSolutionComponent') && body.ComponentType === FORM_COMPONENT;
    if (siblingInside && adds && body.ComponentId === taskId) await wired.opened;
    const res = await forward(req);
    if (siblingInside && req.method === 'POST' && where.endsWith('/systemforms') && body.name === 'Task') { taskId = body.formid; await fetched.opened; }
    if (adds && (answered += 1) === FORMS - (siblingInside ? 1 : 0)) added.open();
    return res;
  };
  // The session's part of `siblingInside`: its first form fetch, the wiring's, hands its copy on once the Task form's push is done.
  const session = {
    pushArtifact: async (push, args) => { try { return await push(...args); } finally { if (args[0] === 'form' && args[1] === taskId) siblingPushed.open(); } },
    fetchArtifact: async (fetch, args) => {
      const copy = await fetch(...args);
      if (args[0] === 'form' && !wiring) { wiring = true; fetched.open(); await siblingPushed.opened; }
      return copy;
    },
  };
  return { transport, session };
}

// A kitchen-sink build whose publish at `which` is answered `answer` at every send of its body (by default refused 401 with `body`).
async function refusedBuild(which, body, signIn, { createMakerSdk, answer = refusal(body) } = {}) {
  const { state, clientDeps } = clientOf(signIn);
  const env = environment({ ...(createMakerSdk ? { createMakerSdk } : {}), observer: { clientDeps, transport: formsApart().transport, line: (kind, text) => { isUnsentRecord(state, text); } } });
  const mark = env.arm({ at: ORDER[which], every: true, answer });
  const run = await build(env);
  return {
    ...observed(env, mark, state),
    buildWaits: run.waits,
    ended: run.halt ? { code: run.halt.code, retry: run.halt.retry === undefined ? null : run.halt.retry, message: elide(run.halt.message) } : { ok: run.out.result.ok },
  };
}

// `app create --publish` (scripts/apps.js createApp) whose one publish is refused 401 with `body` at every send.
const PAGE = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
async function refusedCreate(body, signIn, answer = refusal(body)) {
  const { state, clientDeps } = clientOf(signIn);
  const env = environment({ observer: { clientDeps } });
  env.org.pageServer.seedPage(PAGE, { name: 'Overview' });
  env.org.pageServer.publishProject(env.org.pageServer.state, PAGE);
  const mark = env.arm({ at: 0, every: true, answer });
  const made = await createApp({ env: env.org.origin, name: 'Account Metrics', solution: 'Default', pageIds: [PAGE], uniqueName: 'contoso_accountmetrics', publish: true }, env.harness.client);
  return { ...observed(env, mark, state), ended: JSON.parse(elide(JSON.stringify(made))) };
}

// A build, then its teardown, whose reset publish is refused 401 with `body` at every send; the credential is armed after the build.
async function refusedTeardown(body, signIn, answer = refusal(body)) {
  const { state, clientDeps } = clientOf(signIn, false);
  const env = environment({ observer: { clientDeps } });
  const built = await build(env);
  if (built.halt) throw built.halt;
  state.armed = true;
  const mark = env.arm({ at: 0, every: true, answer });
  const torn = await env.harness.teardown(kitchenSinkSpec());
  return { ...observed(env, mark, state), ended: JSON.parse(elide(JSON.stringify(torn.result))) };
}

// The vendored SDK with one change: a session's publishArtifacts / publishArtifact whose result carries a failed target REJECTS with that
// target's failure instead of handing it back on the result. The session object is frozen, so each one the SDK opens is answered by an
// object that inherits from it and replaces the two publishes; the SDK is handed back its own object wherever it takes a session.
const core = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
const { withVendoredCompiler } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const rejected = [];
// What an SDK calls a publish it did not see done: `failed`, or `unknown` where the answer proves no refusal (which answers those are differs between SDKs).
const NOT_PUBLISHED = new Set(['failed', 'unknown']);
const own = new WeakMap();
const rejecting = (session) => {
  const answered = Object.create(session);
  for (const key of Reflect.ownKeys(session)) Object.defineProperty(answered, key, { ...Reflect.getOwnPropertyDescriptor(session, key), configurable: true });
  for (const member of ['publishArtifacts', 'publishArtifact']) {
    const publish = session[member];
    Object.defineProperty(answered, member, { configurable: true, value: async (...args) => {
      const outcome = await publish.apply(session, args);
      for (const result of [].concat(outcome)) {
        if (result && result.publish && NOT_PUBLISHED.has(result.publish.kind)) { rejected.push(result.publish.error); throw result.publish.error; }
      }
      return outcome;
    } });
  }
  own.set(answered, session);
  return answered;
};
const rejectingCore = {
  ...core,
  createAuthoringSession: (...args) => rejecting(core.createAuthoringSession(...args)),
  withSessionTransport: (session, ...rest) => rejecting(core.withSessionTransport(own.get(session) || session, ...rest)),
};
const createRejectingSdk = withVendoredCompiler(createMakerSdkFactory(rejectingCore, { parseUrl: (text) => new URL(text), isProxy: (value) => require('node:util').types.isProxy(value) }));

// The same SDK with only its ENVELOPE rejecting: a publishArtifacts whose result carries a failed target rejects with that failure, and a
// publishArtifact hands its failure back on the result, as the vendored SDK does.
const envelopeRejecting = (session) => {
  const answered = Object.create(session);
  for (const key of Reflect.ownKeys(session)) Object.defineProperty(answered, key, { ...Reflect.getOwnPropertyDescriptor(session, key), configurable: true });
  const publish = session.publishArtifacts;
  Object.defineProperty(answered, 'publishArtifacts', { configurable: true, value: async (...args) => {
    const outcome = await publish.apply(session, args);
    for (const result of [].concat(outcome)) if (result && result.publish && NOT_PUBLISHED.has(result.publish.kind)) { rejected.push(result.publish.error); throw result.publish.error; }
    return outcome;
  } });
  own.set(answered, session);
  return answered;
};
const envelopeCore = {
  ...core,
  createAuthoringSession: (...args) => envelopeRejecting(core.createAuthoringSession(...args)),
  withSessionTransport: (session, ...rest) => envelopeRejecting(core.withSessionTransport(own.get(session) || session, ...rest)),
};
const createEnvelopeRejectingSdk = withVendoredCompiler(createMakerSdkFactory(envelopeCore, { parseUrl: (text) => new URL(text), isProxy: (value) => require('node:util').types.isProxy(value) }));

// The rejecting SDK with its targets PAIRED: once the run's FIRST envelope has rejected, the next two publishArtifact calls meet twice - before
// either publish is made, and again once both have settled, before either is handed back. Each call is watched while the SDK runs it
// (sdk-session.js `watching` wraps the call that reaches this object), so each watch sees BOTH writes: the overlap the fallback's
// concurrent workers may or may not reach on their own, pinned.
const paired = { pending: 0, met: false, before: [], after: [] };
const meet = (queue) => new Promise((resolve) => { queue.push(resolve); if (queue.length === 2) for (const go of queue.splice(0)) go(); });
const pairing = (session) => {
  const answered = rejecting(session);
  const envelope = answered.publishArtifacts;
  const single = answered.publishArtifact;
  Object.defineProperty(answered, 'publishArtifacts', { configurable: true, value: async (...args) => {
    try { return await envelope(...args); } catch (e) { if (!paired.met) Object.assign(paired, { met: true, pending: 2 }); throw e; }
  } });
  Object.defineProperty(answered, 'publishArtifact', { configurable: true, value: async (...args) => {
    if (paired.pending === 0) return single(...args);
    paired.pending -= 1;
    await meet(paired.before);
    let settled;
    try { settled = { value: await single(...args) }; } catch (error) { settled = { error }; }
    await meet(paired.after);
    if ('error' in settled) throw settled.error;
    return settled.value;
  } });
  own.set(answered, session);
  return answered;
};
const pairedCore = {
  ...core,
  createAuthoringSession: (...args) => pairing(core.createAuthoringSession(...args)),
  withSessionTransport: (session, ...rest) => pairing(core.withSessionTransport(own.get(session) || session, ...rest)),
};
const createPairedRejectingSdk = withVendoredCompiler(createMakerSdkFactory(pairedCore, { parseUrl: (text) => new URL(text), isProxy: (value) => require('node:util').types.isProxy(value) }));

// The SDK with its publishes made straight by the session's own client once `preflight.on`: a halted build's cleanup reads each saved view
// before it publishes it, so the credential such a read obtained is the one its publish would use, and a publish whose FIRST credential is
// refused cannot be reached through it. This one sends the cleanup's envelope and each single target as one PublishXml through the client
// the connection was handed (the session's own, watched as any of its writes), and hands each failure back on the result, as the SDK does.
const preflight = { on: false };
const clientOfConnection = new WeakMap();
const xmlOf = (items) => `<importexportxml>${items.map(({ type, id }) => `<${type}s><${type}>${id}</${type}></${type}s>`).join('')}</importexportxml>`;
const preflighting = (session, sending) => {
  if (!sending) return session;
  const answered = Object.create(session);
  for (const key of Reflect.ownKeys(session)) Object.defineProperty(answered, key, { ...Reflect.getOwnPropertyDescriptor(session, key), configurable: true });
  const send = async (items) => {
    try {
      await sending.client.post(`${sending.instanceUrl}/api/data/v9.2/PublishXml`, { ParameterXml: xmlOf(items) });
      return items.map(({ type, id }) => ({ type, id, shipped: false, publish: { kind: 'submitted' } }));
    } catch (error) {
      return items.map(({ type, id }) => ({ type, id, shipped: false, publish: { kind: 'failed', error } }));
    }
  };
  for (const [member, items] of [['publishArtifacts', (list) => list], ['publishArtifact', (type, id) => [{ type, id }]]]) {
    const publish = session[member];
    Object.defineProperty(answered, member, { configurable: true, value: async (...args) => {
      if (!preflight.on) return publish.apply(session, args);
      const outcome = await send(items(...args));
      return member === 'publishArtifacts' ? outcome : outcome[0];
    } });
  }
  own.set(answered, session);
  clientOfConnection.set(answered, sending);
  return answered;
};
const preflightCore = {
  ...core,
  createDataverseConnection: (opts) => {
    const connection = core.createDataverseConnection(opts);
    clientOfConnection.set(connection, { client: opts.httpClient, instanceUrl: opts.instanceUrl });
    return connection;
  },
  withSolution: (connection, ...rest) => {
    const scoped = core.withSolution(connection, ...rest);
    if (clientOfConnection.has(connection)) clientOfConnection.set(scoped, clientOfConnection.get(connection));
    return scoped;
  },
  createAuthoringSession: (connection, ...rest) => preflighting(core.createAuthoringSession(connection, ...rest), clientOfConnection.get(connection)),
  // A view of the session sends by the transport its `wrap` makes of the session's own, as the SDK's does.
  withSessionTransport: (session, wrap, ...rest) => {
    const sending = clientOfConnection.get(session);
    let client;
    const view = core.withSessionTransport(own.get(session) || session, (transport) => (client = wrap(transport)), ...rest);
    return preflighting(view, sending && { client: client || sending.client, instanceUrl: sending.instanceUrl });
  },
};
const createPreflightSdk = withVendoredCompiler(createMakerSdkFactory(preflightCore, { parseUrl: (text) => new URL(text), isProxy: (value) => require('node:util').types.isProxy(value) }));

// The rejecting SDK whose session's fetch and push of a form go through the run's own order (`formsApart` with `siblingInside`).
let formOrder = null;
const ordering = (session) => {
  const answered = Object.create(session);
  for (const key of Reflect.ownKeys(session)) Object.defineProperty(answered, key, { ...Reflect.getOwnPropertyDescriptor(session, key), configurable: true });
  for (const member of ['fetchArtifact', 'pushArtifact']) {
    const live = session[member];
    Object.defineProperty(answered, member, { configurable: true, value: (...args) => formOrder[member]((...given) => live.apply(session, given), args) });
  }
  own.set(answered, session);
  return answered;
};
const orderingCore = {
  ...rejectingCore,
  createAuthoringSession: (...args) => ordering(rejectingCore.createAuthoringSession(...args)),
  withSessionTransport: (session, ...rest) => ordering(rejectingCore.withSessionTransport(own.get(session) || session, ...rest)),
};
const createOrderedRejectingSdk = withVendoredCompiler(createMakerSdkFactory(orderingCore, { parseUrl: (text) => new URL(text), isProxy: (value) => require('node:util').types.isProxy(value) }));

// THE PAIRED RUNS. Each keeps, beside the summary above, the warnings the run printed (`observer.line`), in order, its ids elided; and
// `transport` may wrap the fake's socket (a case that loses one answer). The PublishXml sent are in their order, and so are the credential
// requests and the waits; only the other requests are sorted (a build reads several components at once, so their order varies).
const SDKS = { stock: undefined, rejecting: createRejectingSdk, 'envelope rejecting': createEnvelopeRejectingSdk, 'paired rejecting': createPairedRejectingSdk, 'cleanup preflight': createPreflightSdk, 'rejecting, a sibling form inside the wiring': createOrderedRejectingSdk };
function tracedEnv(signIn, { sdk = 'stock', transport, armed = true } = {}) {
  Object.assign(paired, { pending: 0, met: false, before: [], after: [] });
  preflight.on = false;
  const { state, clientDeps } = clientOf(signIn, armed);
  const warnings = [];
  const forms = formsApart({ siblingInside: SDKS[sdk] === createOrderedRejectingSdk });
  formOrder = forms.session;
  const observer = {
    clientDeps, line: (kind, text) => { if ((kind === 'warn' || kind === 'stderr') && !isUnsentRecord(state, text)) warnings.push(elide(text)); },
    transport: (forward) => forms.transport(transport ? transport(forward) : forward),
  };
  const env = environment({ ...(SDKS[sdk] ? { createMakerSdk: SDKS[sdk] } : {}), observer });
  return { env, state, warnings };
}
async function tracedBuild(which, body, signIn, { sdk, transport, answer = refusal(body) } = {}) {
  const { env, state, warnings } = tracedEnv(signIn, { sdk, transport });
  // The fault met is the build's last publish before its stop: from it on, the preflight SDK sends its publishes itself.
  const mark = env.arm({ at: ORDER[which], every: true, answer: (...args) => { preflight.on = true; return answer(...args); } });
  const from = accounts.length;
  const run = await build(env);
  return {
    ...observed(env, mark, state),
    buildWaits: run.waits,
    warnings,
    ended: run.halt ? { code: run.halt.code, retry: run.halt.retry === undefined ? null : run.halt.retry, message: elide(run.halt.message) } : { ok: run.out.result.ok },
    accounts: accounts.slice(from),
  };
}
async function tracedCreate(body, signIn) {
  const { env, state, warnings } = tracedEnv(signIn);
  env.org.pageServer.seedPage(PAGE, { name: 'Overview' });
  env.org.pageServer.publishProject(env.org.pageServer.state, PAGE);
  const mark = env.arm({ at: 0, every: true, answer: refusal(body) });
  const made = await createApp({ env: env.org.origin, name: 'Account Metrics', solution: 'Default', pageIds: [PAGE], uniqueName: 'contoso_accountmetrics', publish: true }, env.harness.client);
  return { ...observed(env, mark, state), warnings, ended: JSON.parse(elide(JSON.stringify(made))) };
}
async function tracedTeardown(body, signIn) {
  const { env, state, warnings } = tracedEnv(signIn, { armed: false });
  const built = await build(env);
  if (built.halt) throw built.halt;
  state.armed = true;
  const mark = env.arm({ at: 0, every: true, answer: refusal(body) });
  const torn = await env.harness.teardown(kitchenSinkSpec());
  return { ...observed(env, mark, state), warnings, log: torn.log.map(elide), ended: JSON.parse(elide(JSON.stringify(torn.result))) };
}

// A `transport` for tracedBuild that loses the answer of the run's first publish of contoso_task alone: the publish reaches the fake (and is
// applied there), and its caller is handed a dropped connection instead of the answer.
const TASK_ALONE = '<importexportxml><entities><entity>contoso_task</entity></entities></importexportxml>';
function losing() {
  let lost = false;
  return (forward) => async (req) => {
    let xml;
    try { xml = JSON.parse(req.body).ParameterXml; } catch { xml = undefined; }
    const res = await forward(req);
    if (!lost && xml === TASK_ALONE) { lost = true; throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }
    return res;
  };
}

// THE ORDERED RUNS. What a run did, in the order it did it: every request the SDK handed its client (`try`, before the client asks for a
// credential, so a request that never reached the socket is seen too), every request that reached the socket (`wire`, `!` before one the
// fault met), every publish the SDK was asked to make and its targets (`sdk`), every credential answer (`credential`), every wait, and
// every warning and progress line. Nothing is sorted. Each event is stamped with how many requests had reached the socket when it
// happened, so the two records are merged exactly by that count. Ids are renamed by what they are - a view, a form - and any other id by
// its first appearance (`#1`, `#2`), so two different targets never read alike.
const watch = { events: null, env: null, rejections: false };
const stamp = (event) => { if (watch.events) watch.events.push({ w: watch.env.wire.length, ...event }); };
const resourceOf = (url) => decodeURIComponent(String(url).replace(/^https?:\/\/[^/]+/, '')).replace(/^\/api\/data\/v9\.\d/, '');
// A ParameterXml without its envelope, its ids kept (ordered() renames them): `<savedqueries><savedquery>{view contoso_project:Open Projects}</savedquery></savedqueries>`.
const unwrapped = (xml) => String(xml).replace(/<\/?importexportxml>/g, '');
const xmlIn = (body) => { try { return (typeof body === 'string' ? JSON.parse(body) : body).ParameterXml; } catch { return undefined; } };
// The client the SDK is handed is observed IN PLACE: its own methods are replaced on the same object, each recording the request and then
// calling the one it replaced with the same receiver and arguments, and handing back the very promise that one returned - so every
// identity the client is known by, and when each request is made, are unchanged. Recording is on only while a run is watched.
const OBSERVED = Symbol('observed client');
function observeClient(client) {
  if (!client || client[OBSERVED]) return;
  for (const method of ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']) {
    const send = client[method];
    if (typeof send !== 'function') continue;
    Object.defineProperty(client, method, { configurable: true, enumerable: true, writable: true, value: function observed(url, ...rest) {
      const xml = /\/PublishXml$/.test(String(url)) ? xmlIn(rest[0]) : undefined;
      stamp({ kind: 'try', text: `${method === 'postRaw' ? 'POST' : method === 'patchRaw' ? 'PATCH' : method.toUpperCase()} ${resourceOf(url)}${xml !== undefined ? ` ${unwrapped(xml)}` : ''}` });
      return Reflect.apply(send, this, [url, ...rest]);
    } });
  }
  Object.defineProperty(client, OBSERVED, { value: true });
}
// The SDK's sessions, each answered by an object that inherits from it and records the publishes it is asked for before making them (the
// pattern of `rejecting` above, which hands the SDK back its own session wherever it takes one).
const recordingSession = (session) => {
  const answered = Object.create(session);
  for (const key of Reflect.ownKeys(session)) Object.defineProperty(answered, key, { ...Reflect.getOwnPropertyDescriptor(session, key), configurable: true });
  for (const member of ['publishArtifacts', 'publishArtifact']) {
    const publish = session[member];
    if (typeof publish !== 'function') continue;
    Object.defineProperty(answered, member, { configurable: true, value: (...args) => {
      const targets = member === 'publishArtifacts' ? [].concat(args[0] || []).map((t) => `${t.type} ${t.id}`) : [`${args[0]} ${args[1]}`];
      stamp({ kind: 'sdk', text: `${member} [${targets.join(', ')}]`, targets });
      const out = publish.apply(session, args);
      if (watch.rejections && member === 'publishArtifact') {
        // Observe the rejection before the caller's await, without replacing its promise.
        const events = watch.events;
        out.then(undefined, (error) => {
          if (watch.events === events) stamp({ kind: 'reject', text: `[${targets[0]}] ${error?.message ?? String(error)}` });
        });
      }
      return out;
    } });
  }
  own.set(answered, session);
  return answered;
};
const recordingCore = {
  ...core,
  createAuthoringSession: (...args) => recordingSession(core.createAuthoringSession(...args)),
  withSessionTransport: (session, ...rest) => recordingSession(core.withSessionTransport(own.get(session) || session, ...rest)),
};
const createRecordingSdk = withVendoredCompiler(createMakerSdkFactory(recordingCore, { parseUrl: (text) => new URL(text), isProxy: (value) => require('node:util').types.isProxy(value) }));
const createObservedSdk = (opts) => { observeClient(opts && opts.httpClient); return createRecordingSdk(opts); };

// A run's environment whose credential answers, waits and lines are stamped as they happen, beside clientOf's own record of them.
function orderedEnv(signIn, armed) {
  const { state, clientDeps } = clientOf(signIn, armed);
  const getToken = (url, opts) => {
    const fresh = Boolean(opts && opts.fresh);
    try {
      const token = clientDeps.getToken(url, opts);
      if (state.armed) stamp({ kind: 'credential', text: `${fresh ? 'fresh' : 'plain'} ${token ? 'answered' : 'none'}` });
      return token;
    } catch (error) {
      stamp({ kind: 'credential', text: `${fresh ? 'fresh' : 'plain'} threw ${error.message}` });
      throw error;
    }
  };
  const sleep = (ms) => { stamp({ kind: 'wait', text: `client ${ms}` }); return clientDeps.sleep(ms); };
  const warnings = [];
  const line = (kind, text) => { stamp({ kind, text: String(text) }); if (kind === 'warn' || kind === 'stderr') warnings.push(elide(text)); };
  const env = environment({ createMakerSdk: createObservedSdk, observer: { clientDeps: { getToken, sleep }, line } });
  return { env, state, warnings };
}
// The names of the environment's views and forms by id, read when a run is armed and again when it ends - a teardown deletes some.
function namesOf(env, names = new Map()) {
  for (const row of env.org.find('savedqueries', () => true)) if (row.savedqueryid) names.set(String(row.savedqueryid).toLowerCase(), `view ${row.returnedtypecode || ''}:${row.name}`);
  for (const row of env.org.find('systemforms', () => true)) if (row.formid) names.set(String(row.formid).toLowerCase(), `form ${row.objecttypecode || ''}:${row.name}`);
  return names;
}
// The watched events after `mark`, merged with the socket's record in the exact order both happened, their ids renamed.
function ordered(env, mark, events, before) {
  const names = namesOf(env, new Map(before));
  let seen = 0;
  const rename = (text) => String(text).replace(GUID, (id) => {
    const key = id.toLowerCase();
    if (!names.has(key)) names.set(key, `#${++seen}`);
    return `{${names.get(key)}}`;
  });
  const out = [];
  let at = 0;
  const wireTo = (end) => {
    for (; at < end; at += 1) {
      if (at < mark) continue;
      const r = env.wire[at];
      out.push(rename(`wire ${r.faulted ? '!' : ''}${r.method} ${r.where}${r.xml !== undefined ? ` ${unwrapped(r.xml)}` : ''}`));
    }
  };
  for (const event of events) { wireTo(event.w); out.push(rename(`${event.kind} ${event.text}`)); }
  wireTo(env.wire.length);
  return out;
}
const endOf = (halt, out) => (halt ? { code: halt.code, retry: halt.retry === undefined ? null : halt.retry, message: elide(halt.message) } : { ok: out.result.ok, code: out.result.code || null });

// A rebuild after a view edit: the first build healthy, its credential unarmed; then the first view's description changes, so the rebuild
// reconciles that view and owes its table's publish before the app; that build's publish of the tables before the app (place
// REBUILD_PLAIN since the arm, its body checked by the caller) is answered `answer` at every send of the same body, with the credential as
// `signIn` says from then on.
const REBUILD_PLAIN = 1;
async function reconciledRebuild(body, signIn, { answer = refusal(body) } = {}) {
  const { env, state, warnings } = orderedEnv(signIn, false);
  const built = await build(env);
  if (built.halt) throw built.halt;
  const spec = kitchenSinkSpec();
  spec.views[0].description = 'Edited after the first build';
  state.armed = true;
  const mark = env.arm(answer ? { at: REBUILD_PLAIN, every: true, answer } : null);
  const before = namesOf(env);
  const events = [];
  Object.assign(watch, { events, env, rejections: signIn === 'its sign-in lapsed' });
  const buildWaits = [];
  let halt = null;
  let out = null;
  try {
    out = await env.harness.build(spec, { authorize: KITCHEN_SINK_GRANT_KEYS, sleep: async (ms) => { stamp({ kind: 'wait', text: `build ${ms}` }); buildWaits.push(ms); } });
  } catch (error) {
    halt = error;
  } finally {
    Object.assign(watch, { events: null, env: null, rejections: false });
  }
  const trace = ordered(env, mark, events, before);
  return {
    ...observed(env, mark, state),
    buildWaits,
    warnings,
    trace,
    sdkTargets: events.filter((e) => e.kind === 'sdk').map((e) => e.targets.length),
    ended: endOf(halt, out),
  };
}

// A build, then its teardown, whose reset publish is refused 401 with `body` at every send, the credential armed after the build: the
// teardown's events in the order they happened (`trace`), beside its sorted summary (tracedTeardown).
async function orderedTeardown(body, signIn) {
  const { env, state, warnings } = orderedEnv(signIn, false);
  const built = await build(env);
  if (built.halt) throw built.halt;
  state.armed = true;
  const mark = env.arm({ at: 0, every: true, answer: refusal(body) });
  const before = namesOf(env);
  const events = [];
  Object.assign(watch, { events, env });
  let torn;
  try { torn = await env.harness.teardown(kitchenSinkSpec()); } finally { Object.assign(watch, { events: null, env: null }); }
  return { ...observed(env, mark, state), warnings, trace: ordered(env, mark, events, before), ended: JSON.parse(elide(JSON.stringify(torn.result))) };
}

// What a reconciled rebuild is compared by. Its publishes, credential requests and waits in order; the requests it sent as their count and
// the digest of their sorted list; and its warnings, and everything after the refusal, SORTED - a build reads, writes and falls back
// over several components at once, so their order varies from run to run on one tree, while what was done does not.
const digest = (list) => require('node:crypto').createHash('sha256').update(JSON.stringify(list)).digest('hex');
// Two more things vary with that order on one tree, and are compared by table: which saved view stands for its table in the publish handed
// to the SDK (the one whose save finished first - `{view contoso_task:Open Tasks}` on one run, `{view contoso_task:My Open Tasks}` on the
// next), and the order of the components a warning lists ("publish view Open Tasks, view My Open Tasks, form Task FAILED: ..."). The
// edited view's own presence is checked on each tree by name, not through this view.
const byTable = (line) => line.replace(/\{view ([^:}]+):[^}]*\}/g, '{view $1}');
const listed = (warning) => warning.replace(/; publish (.+?) FAILED:/, (_, items) => `; publish ${items.split(', ').sort().join(', ')} FAILED:`);
// The views finish on independent workers. Their table order reaches the SDK and its combined XML.
const PROJECT_FIRST = '<entities><entity>contoso_project</entity><entity>contoso_task</entity></entities>';
const TASK_FIRST = '<entities><entity>contoso_task</entity><entity>contoso_project</entity></entities>';
const RECONCILED_SDK = 'sdk publishArtifacts [view {view contoso_task}, view {view contoso_project}]';
const RECONCILED_SDK_REVERSED = 'sdk publishArtifacts [view {view contoso_project}, view {view contoso_task}]';
// The lapsed rebuild's ordered check ties this halt to the first failed single publish.
const FIRST_VIEW_LOG = /(^log .* app "Kitchen Sink" — Transport failure reaching \S+\/savedqueries\(\{view )(contoso_project|contoso_task)(\}\): Failed to get Azure CLI token )/;
const reconciledLine = (line) => {
  if (line === RECONCILED_SDK_REVERSED) return RECONCILED_SDK;
  if (line === `try POST /PublishXml ${PROJECT_FIRST}`) return `try POST /PublishXml ${TASK_FIRST}`;
  if (line === `wire POST /PublishXml ${PROJECT_FIRST}`) return `wire POST /PublishXml ${TASK_FIRST}`;
  return line;
};
function reconciledView(run) {
  const refused = run.trace.findIndex((line) => line.startsWith('wire !'));
  return {
    published: run.published.map((scope, i) => (i === REBUILD_PLAIN + 1 && scope === PROJECT_FIRST ? TASK_FIRST : scope)),
    credential: run.credential,
    clientWaits: run.clientWaits,
    buildWaits: run.buildWaits,
    requests: { count: run.requests.length, sha256: digest(run.requests) },
    warnings: run.warnings.map(listed).sort(),
    afterRefusal: refused < 0 ? null : run.trace.slice(refused).filter((line) => !isTableIdsLine(line)).map((line) => reconciledLine(listed(byTable(line)))).sort(),
    sdkTargets: [...run.sdkTargets].sort(),
    ended: run.ended,
  };
}

const FALLBACK_TABLES = ['contoso_project', 'contoso_task'];
const VIEW_READ_ATTEMPT = /^try GET \/savedqueries\(\{view contoso_(?:project|task)\}\)\?\$select=savedqueryid$/;
const FALLBACK_WARNING = /^warn the build stopped before its publish phase; publish .* FAILED: .*\/savedqueries\(\{view (contoso_(?:project|task))\}\):/;
// A single publish's preflight, not the batch's: the named view must be the
// one the SDK was asked to publish and whose request failed to get a token.
const VIEW_REJECTION = /^reject \[view (\{view (contoso_(?:project|task))(?::[^}]+)?\})\] (Transport failure reaching \S+\/savedqueries\(\1\): Failed to get Azure CLI token .+)$/;

const lapsedSummary = (view) => ({ ...view, afterRefusal: view.afterRefusal
  .filter((line) => !VIEW_READ_ATTEMPT.test(line) && !VIEW_REJECTION.test(line)).map((line) => line.replace(FIRST_VIEW_LOG, '$1<either>$3')) });

// The SDK batch preflights views in the supplied order and fails before its
// second read when the credential is missing. Each table then has one single
// fallback of its own. Keep the real batch head in each wave (the two heads need
// not be the same), but count the batch read separately from the two siblings.
function lapsedFallbackOrder(trace) {
  const start = trace.findIndex((line) => line.startsWith('wire !'));
  const raw = trace.slice(Math.max(start, 0));
  const lines = raw.map(byTable);
  const first = lines.findIndex((line) => line === RECONCILED_SDK || line === RECONCILED_SDK_REVERSED);
  const halted = lines.findIndex((line) => FIRST_VIEW_LOG.test(line));
  const verify = lines.findIndex((line) => line.startsWith('try GET /savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'));
  const prefix = lines.slice(0, first);
  const wave = (events, serial = false) => {
    const [batch, read, credential, ...rest] = events.map(byTable);
    const head = batch === RECONCILED_SDK ? 'contoso_task' : batch === RECONCILED_SDK_REVERSED ? 'contoso_project' : null;
    const readOf = (table) => `try GET /savedqueries({view ${table}})?$select=savedqueryid`;
    const chains = Object.fromEntries(FALLBACK_TABLES.map((table) => [table, []]));
    const launches = [];
    const failures = [];
    const unexpected = [];
    for (let i = 0; i < rest.length; i += 1) {
      const line = rest[i];
      const offered = FALLBACK_TABLES.find((table) => line === `sdk publishArtifact [view {view ${table}}]`);
      const asked = FALLBACK_TABLES.find((table) => line === readOf(table));
      const failed = VIEW_REJECTION.exec(events[i + 3]);
      const warning = FALLBACK_WARNING.exec(line);
      if (offered) {
        if (serial && launches.length && !chains[launches.at(-1)].includes('warning')) unexpected.push(line);
        launches.push(offered);
        chains[offered].push('single publish');
      } else if (asked) {
        // mapLimit starts both workers synchronously; the SDK gets to the read
        // only after acquiring that view's lock asynchronously. Cleanup has one worker.
        if (!serial && launches.length !== FALLBACK_TABLES.length) unexpected.push(line);
        chains[asked].push('view read', rest[++i]);
      } else if (failed) {
        failures.push(failed[3]);
        chains[failed[2]].push('credential rejection');
      } else if (warning) chains[warning[1]].push('warning');
      else unexpected.push(line);
    }
    return { failures, readsHead: head !== null && read === readOf(head),
      launchesHeadFirst: head !== null && launches[0] === head, credential, chains, unexpected };
  };
  const { failures, ...publish } = wave(raw.slice(first, halted));
  const { failures: cleanupFailures, ...cleanup } = wave(raw.slice(halted + 1, verify), true);
  return {
    prefix,
    publish,
    // The unsent batch is superseded by the concurrent singles. Both take the
    // same rejection path, so mapLimit reports the first after both drain.
    haltNamesFirstSingleFailure: failures.length === 2 && raw[halted]?.endsWith(` — ${failures[0]}`),
    cleanup: { ...cleanup, bothRejected: cleanupFailures.length === 2 },
    verification: lines.slice(verify),
  };
}

// A teardown's reset and everything after it, in the order it happened: from its read of the first table's default views (`querytype eq
// 0`) to the end. What came before - the reads that find the app, its pages, forms and views to delete - is not the reset's.
const resetOrder = (trace) => { const from = trace.findIndex((line) => / querytype eq 0\b/.test(line)); return from < 0 ? null : trace.slice(from); };

module.exports = {
  BODIES, SIGN_IN, TRACED_SIGN_IN, refusal, clientOf, elide, refusedBuild, refusedCreate, refusedTeardown, PAGE, createRejectingSdk, rejected,
  createEnvelopeRejectingSdk, createPairedRejectingSdk, tracedBuild, tracedCreate, tracedTeardown, accounts, arms, losing,
  createObservedSdk, reconciledRebuild, REBUILD_PLAIN, orderedTeardown, reconciledView, lapsedSummary, lapsedFallbackOrder, resetOrder,
};
