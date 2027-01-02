'use strict';
// Decision vectors of the teardown apply (deleteStep, KIND_HANDLERS, teardownHandlers: engine/teardown/apply.js, formerly
// host/sdk-teardown.js), as plain data. Teardown deletes in a user's environment, so what is pinned here is what a delete decides:
// for each kind's handler and each answer the platform gives to the delete of the SECOND of three rows (403, 404, 409, 412, 429,
// 5xx, a cut connection, a timeout, a dependency refusal, a system-managed refusal, the last-main-form refusal, a lost transaction,
// a fail-closed error), the SDK calls made in order, the waits asked for, which rows are counted deleted, absent or skipped, and
// what is thrown — so a row after a failed delete is never sent. Then a generic handler under every tolerance flag, the run guard's
// once-per-run rule, the guarded table, and the business process flow's re-send and poll schedules.
// Pure, so a hosted realm (helpers/hosted-realm.js) runs it on the module's own bundled copy.
//
//   await applyVectors({ deleteStep, KIND_HANDLERS, teardownHandlers }, runGuard, waits)
// `waits` is the list the caller's timer pushes each wait's milliseconds onto (a wait then settles at once).

const ROWS = ['a', 'b', 'c'];
const FLOW_IDS = Object.fromEntries(ROWS.map((label, i) => [label, '00000000-0000-4000-8000-00000000000' + (i + 1)]));
// Keep the golden's symbolic labels, but let the flow handler validate the real wire shape before the recorder sees it.
const flowLabel = (id) => ROWS.find((label) => FLOW_IDS[label] === id) || id;
const callLabel = (arg) => typeof arg === 'object' && arg?.filter ? { ...arg, filter: callLabel(arg.filter) }
  : typeof arg !== 'string' ? arg : arg.replace(/(?:workflowid eq )?00000000-0000-4000-8000-00000000000[123]$/, (match) =>
    match.startsWith('workflowid eq ') ? 'workflowid eq ' + flowLabel(match.slice('workflowid eq '.length)) : flowLabel(match));
const CODE_BODY = (code, message) => ({ error: { code, message } });

// An answer of the platform's as the SDK throws it (its ConnectionError): code CONNECTION_ERROR, the status as `statusCode`, the parsed
// OData body as `cause` (engine/transport/retry-policy.js, answeredErrorOf).
function answered(status, message, body) {
  const err = new Error(message);
  err.code = 'CONNECTION_ERROR';
  err.statusCode = status;
  if (body) err.cause = body;
  return err;
}

const FAILURES = {
  'none': () => null,
  '403 refused': () => answered(403, 'HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.2/x(b): principal lacks privilege'),
  '404 already gone': () => answered(404, 'HTTP 404: Resource not found'),
  '404 words only': () => new Error('Entity with id b does not exist'),
  '0 were found': () => new Error('Expected 1 record but 0 were found'),
  '409 conflict': () => answered(409, 'HTTP 409: A record with matching key values already exists'),
  '412 version': () => answered(412, 'HTTP 412: version conflict'),
  '429 throttled': () => answered(429, 'HTTP 429: Number of requests exceeded the limit'),
  '500 server': () => answered(500, 'HTTP 500: Internal error', CODE_BODY('0x80040216', 'An unexpected error occurred.')),
  '500 lost transaction': () => answered(500, 'HTTP 500: There is no active transaction', CODE_BODY('0x80040251', 'There is no active transaction. This error is usually caused by custom plug-ins that ignore errors from service calls and continue processing.')),
  '502 gateway': () => answered(502, 'HTTP 502: Bad Gateway'),
  '503 unavailable': () => answered(503, 'HTTP 503: Service Unavailable'),
  '504 gateway timeout': () => answered(504, 'HTTP 504: Gateway Timeout'),
  'cut connection': () => Object.assign(new Error('Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.2/x(b): socket hang up'), { code: 'ECONNRESET' }),
  'timed out': () => new Error('Request timed out'),
  'referenced': () => answered(400, 'HTTP 400: The Role(b) component cannot be deleted because it is referenced by 2 other components'),
  'system managed': () => answered(400, 'HTTP 400: Cannot delete a system-managed view'),
  'last main form': () => answered(400, 'HTTP 400: You must have at least one active Main form.', CODE_BODY('0x8004F661', 'This operation can’t be completed. You must have at least one active Main form.')),
  'fail closed': () => Object.assign(new Error('could not prove the app is gone: not found'), { failClosed: true }),
  'non-error': () => 'socket hang up',
};

const DELETE_NAME = /^(delete|remove)/i;
const LIST_NAME = /^(query|resolve|list|retrieve|find|read|fetch)/i;

// An SDK that answers every method: a delete-like method throws the scripted failure while row `b` is being deleted (`at.id`, set by
// `rowAware`), a list-like method answers an empty list, a PATCH its row's version, anything else nothing. `sdk.dataverse.<m>` likewise. Every call is logged.
function recordingSdk(failure) {
  const calls = [];
  const at = { id: null };
  const brief = (v) => (v === undefined ? '<undefined>' : typeof v === 'function' ? '<fn>' : JSON.parse(JSON.stringify(v)));
  const method = (prefix, name) => async (...args) => {
    calls.push([prefix + name, ...args.map(brief)]);
    if (DELETE_NAME.test(name) && at.id === 'b' && failure !== null) throw failure;
    // An app looked for by its id: not there.
    if (prefix + name === 'dataverse.get' && /^\/appmodules\(/.test(args[0])) return { status: 404, headers: {}, body: { error: { code: '0x80040217' } } };
    if (prefix + name === 'dataverse.patch') return { status: 200, headers: {}, body: { '@odata.etag': 'W/"1"' } }; // a flow switched off or on
    return LIST_NAME.test(name) ? [] : undefined;
  };
  const surface = (prefix) => new Proxy({}, {
    get(target, name) {
      if (typeof name !== 'string' || name === 'then') return undefined;
      if (name === 'dataverse' && prefix === '') return surface('dataverse.');
      return method(prefix, name);
    },
  });
  return { sdk: surface(''), calls, at };
}

// The handler as deleteStep sees it (its flags and methods inherited), with the row its delete is for noted first.
function rowAware(handler, at, flow) {
  const seen = Object.create(handler);
  const exact = (it) => ({ ...it, id: FLOW_IDS[it.id] });
  if (handler.confirmAbsent) seen.confirmAbsent = (sdk, it) => handler.confirmAbsent(sdk, FLOW_IDS[it.id] ? exact(it) : it);
  seen.del = (sdk, it, ctx) => { at.id = it && it.id; return handler.del(sdk, flow ? exact(it) : it, ctx); };
  return seen;
}

function settled(outcome, failure) {
  if (!outcome.threw) return { value: outcome.value === undefined ? '<undefined>' : JSON.parse(JSON.stringify(outcome.value)) };
  const e = outcome.error;
  const out = { threw: e !== null && typeof e === 'object' ? String(e.message) : String(e), passedOn: e === failure };
  if (e && typeof e === 'object') {
    if (e.failClosed) out.failClosed = true;
    if (e.lastMainFormRefusal) out.lastMainFormRefusal = true;
    if (e.code && e !== failure) out.code = e.code;
  }
  return out;
}

async function run(body) {
  try {
    return { threw: false, value: await body() };
  } catch (error) {
    return { threw: true, error };
  }
}

const item = (id) => ({
  id, name: `Row ${id}`, entity: 'contoso_project', entityLogical: 'contoso_project', entityLogicalName: 'contoso_project', logical: `contoso_t${id}`,
  columnLogical: `contoso_c${id}`, cols: [], schemaName: `contoso_T${id}`, uniqueName: 'contoso_app', statecode: 1, type: 0, kind: 'bar', isMain: false,
  appModuleIdUnique: `u-${id}`,
});

// Every handler of a table, through deleteStep with no run guard of its own (today's run, no kind guarded), for each failure.
async function stepVectors(api, handlers, waits) {
  const out = [];
  for (const kind of Object.keys(handlers).sort()) {
    const handler = handlers[kind];
    if (typeof handler.del !== 'function') continue;
    for (const [name, make] of Object.entries(FAILURES)) {
      const failure = make();
      const { sdk, calls, at } = recordingSdk(failure);
      const ctx = { warnings: [], warned: [], deferPublish: false };
      ctx.warn = (m) => ctx.warned.push(String(m));
      waits.length = 0;
      const flow = kind === 'businessProcessFlows';
      const outcome = await run(() => api.deleteStep(sdk, rowAware(handler, at, flow), ROWS.map(item), ctx));
      out.push({ kind, failure: name, calls: flow ? calls.map((call) => call.map(callLabel)) : calls, waits: waits.slice(), ...settled(outcome, failure), warnings: ctx.warnings.map(String), warned: ctx.warned });
    }
  }
  return out;
}

// A generic handler under each tolerance flag: what deleteStep itself decides, whatever the kind.
async function flagVectors(api, waits) {
  const flagSets = {
    'no flags': {},
    tolerateNotFound: { tolerateNotFound: true },
    'tolerateNotFound + absentOnNotFound': { tolerateNotFound: true, absentOnNotFound: (err, it) => it.id === 'b' },
    'confirmAbsent yes': { confirmAbsent: async () => true },
    'confirmAbsent no': { confirmAbsent: async () => false },
    'confirmAbsent throws': { confirmAbsent: async () => { throw new Error('read failed'); } },
    tolerateDependencyBlock: { tolerateDependencyBlock: true },
    tolerateFailure: { tolerateFailure: (err) => `not removed (${err && err.message ? err.message : String(err)})` },
    foundNothing: { foundNothing: (outcome) => outcome === undefined },
  };
  const out = [];
  for (const [flags, extra] of Object.entries(flagSets)) {
    for (const [name, make] of Object.entries(FAILURES)) {
      const failure = make();
      const sent = [];
      const handler = { ...extra, del: async (sdk, it) => { sent.push(it.id); if (it.id === 'b' && failure !== null) throw failure; return undefined; } };
      waits.length = 0;
      const outcome = await run(() => api.deleteStep({}, handler, ROWS.map(item), {}));
      out.push({ flags, failure: name, sent, ...settled(outcome, failure) });
    }
  }
  return out;
}

// One run guard over two steps of the same kind naming the same row: with no kind guarded the second step sends it again; once a kind
// is guarded (the guarded table), an id is sent once per run and the second step reports it handled.
async function guardVectors(api, runGuard) {
  const out = [];
  for (const guarded of [false, true]) {
    const { sdk, calls } = recordingSdk(null);
    const handlers = api.teardownHandlers(sdk, { guarded });
    const guard = runGuard.createRunGuard({ handlers });
    const steps = [];
    for (const kind of ['table', 'table']) {
      const outcome = await run(() => api.deleteStep(sdk, handlers[kind], ROWS.map(item), {}, { guard, kind, label: `step ${kind}`, acknowledged: [] }));
      steps.push(settled(outcome, null));
    }
    out.push({ guarded, guardedKinds: guard.guardedKinds.slice(), calls, steps });
  }
  return out;
}

function tableVectors(api) {
  const plain = api.teardownHandlers({}, { guarded: false });
  const guarded = api.teardownHandlers({}, { guarded: true });
  return {
    kinds: Object.keys(plain),
    plainIsTable: plain === api.KIND_HANDLERS,
    guardedKinds: Object.keys(guarded).filter((k) => guarded[k].guarded === true),
    guardedKeys: Object.keys(guarded),
    flags: Object.keys(plain).map((k) => [k, Object.keys(plain[k]).filter((f) => typeof plain[k][f] !== 'function' || f.startsWith('tolerate') || f === 'confirmAbsent' || f === 'foundNothing' || f === 'absentOnNotFound' || f === 'receipt').sort()]),
  };
}

// The flow delete's own schedule: a lost transaction is sent again 1 s / 2 s / 4 s apart, at most three times; a transport failure is
// polled for, 15 s apart, at most 16 probes.
async function flowVectors(api, waits) {
  const handler = api.KIND_HANDLERS.businessProcessFlows;
  const lost = FAILURES['500 lost transaction']();
  const scripts = {
    'lost transaction every time': { deletes: [lost, lost, lost, lost, lost], probes: [] },
    'lost transaction once, then deleted': { deletes: [lost, null], probes: [] },
    'lost transaction words only': { deletes: [answered(500, 'x', { error: { message: 'There is no active transaction.' } }), null], probes: [] },
    'lost transaction words, another code': { deletes: [answered(500, 'x', CODE_BODY('0x80040216', 'There is no active transaction.'))], probes: [] },
    'lost transaction on a 400': { deletes: [answered(400, 'x', CODE_BODY('0x80040251', 'There is no active transaction.'))], probes: [] },
    'timeout, gone at third probe': { deletes: [new Error('Request timed out')], probes: [[{ workflowid: FLOW_IDS.b }], [{ workflowid: FLOW_IDS.b }], []] },
    'timeout, probe fails then gone': { deletes: [new Error('socket hang up')], probes: [new Error('probe failed'), []] },
    'timeout, never gone': { deletes: [new Error('ETIMEDOUT')], probes: Array.from({ length: 20 }, () => [{ workflowid: FLOW_IDS.b }]) },
    'deactivate fails, delete ok': { deletes: [null], probes: [], update: new Error('cannot deactivate') },
  };
  const out = [];
  for (const [name, script] of Object.entries(scripts)) {
    const calls = [];
    const deletes = script.deletes.slice();
    const probes = script.probes.slice();
    const sdk = {
      deleteRecord: async (...a) => { calls.push(['deleteRecord', ...a]); const next = deletes.length ? deletes.shift() : null; if (next) throw next; return undefined; },
      queryRecords: async (table, q) => { calls.push(['queryRecords', table, q.filter]); const next = probes.length ? probes.shift() : []; if (next instanceof Error) throw next; return next; },
      dataverse: { patch: async (...a) => { calls.push(['dataverse.patch', ...a]); if (script.update) throw script.update; return { status: 200, headers: {}, body: { '@odata.etag': 'W/"1"' } }; } },
    };
    waits.length = 0;
    const outcome = await run(() => handler.del(sdk, { id: FLOW_IDS.b, statecode: 1 }));
    out.push({ script: name, calls: calls.map((call) => call.map(callLabel)), waits: waits.slice(), ...settled(outcome, script.deletes[script.deletes.length - 1]) });
  }
  return out;
}

// The guarded table differs from KIND_HANDLERS only in its guarded kinds; the others are pinned once, above.
const guardedOnly = (table) => Object.fromEntries(Object.entries(table).filter(([, h]) => h.guarded === true));

// One line per vector, so a change reads as the vectors it changed (and the file stays small).
function vectorText(vectors) {
  const parts = Object.entries(vectors).map(([key, value]) => (Array.isArray(value)
    ? `"${key}": [\n${value.map((v) => JSON.stringify(v)).join(',\n')}\n]`
    : `"${key}": ${JSON.stringify(value)}`));
  return `{\n${parts.join(',\n')}\n}\n`;
}

async function applyVectors(api, runGuard, waits) {
  return {
    table: tableVectors(api),
    steps: await stepVectors(api, api.KIND_HANDLERS, waits),
    guardedSteps: await stepVectors(api, guardedOnly(api.teardownHandlers({}, { guarded: true })), waits),
    flags: await flagVectors(api, waits),
    guard: await guardVectors(api, runGuard),
    flows: await flowVectors(api, waits),
  };
}

// The same vectors of the engine module itself (engine/teardown/apply.js createTeardownApply), over ports made here: a wait port that
// records each wait and settles at once, and state ports that refuse every use — the handlers read and write no page-ownership record,
// so a vector that reached one would change its verdict and fail the golden.
const STATE_PORTS = { files: ['resolve', 'safeDir', 'join', 'readText', 'appSource', 'lstat', 'readdir', 'unlink', 'writeAtomic'], url: ['parse'], redact: ['text'] };
function refusingState() {
  const state = {};
  for (const [port, methods] of Object.entries(STATE_PORTS)) {
    state[port] = {};
    for (const method of methods) state[port][method] = () => { throw new Error(`state.${port}.${method}: no teardown vector reads or writes a record`); };
  }
  return state;
}

// `wrap` (optional) hands the ports through a caller's wrapper first: a test that counts each port read passes one.
async function portedVectors(apply, runGuard, wrap) {
  const waits = [];
  const ports = { wait: { wait: (ms) => { waits.push(ms); return Promise.resolve(); } }, state: refusingState() };
  const { KIND_HANDLERS, handlersFor } = apply.createTeardownApply(wrap ? wrap(ports) : ports);
  const api = { deleteStep: apply.deleteStep, KIND_HANDLERS, teardownHandlers: (sdk, { guarded }) => handlersFor(guarded) };
  return applyVectors(api, runGuard, waits);
}

module.exports = { applyVectors, portedVectors, vectorText, FAILURES };
