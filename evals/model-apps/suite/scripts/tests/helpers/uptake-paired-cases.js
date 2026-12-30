'use strict';
// The data-repair fixtures of sdk-uptake-observable-changes.test.js, each run on both SDKs by helpers/uptake-paired.js. A fixture is
// one plan and one apply with the same rows, replies and scheduling on both sides; what it changes is said beside it. The values each
// admitted difference takes are pinned in fixtures/sdk-uptake-paired.json, written from these same fixtures (`--write` below), so
// the test and its pins cannot drift apart; the test itself names which places may differ.
//
// Where a fault enters:
//   host      a member of the SDK's host record (bare cores only). SDK-only: the one host record a command line session is handed
//             holds `sha256` alone (the opt-in of an apply's two build bases and its page backend, engine/transport/sdk-facade.js `hostHash`); a data fix's session
//             is handed none (scripts/host/sdk-bundle.js), so no other member can be faulted from the plugin.
//   client    the HttpClient the SDK is given (bare cores only): the answer object the SDK's classifier reads. SDK-only: the plugin's
//             client (engine/transport/http-client.js) builds every answer as a plain record of data (its `call`), so a getter that
//             throws or counts cannot reach the SDK from it.
//   request   the reply the plugin's own client receives (the whole bundle behind the plugin's facade): the runner's injection point.
//             A fixture's `request` wraps the org's own (`send`); the harness records each request outside that wrapper, so a
//             request the fault answers is still observed, with the answer the fault gave.
//   options   the apply's options.
const P = require('./uptake-paired.js');

const THROTTLED = Object.freeze({
  statusCode: 429,
  headers: { 'Retry-After': '1', 'Content-Type': 'application/json; odata.metadata=minimal' },
  body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit' } }),
});
// The org throttles the first part it is asked to write, then writes every later one.
const throttleFirst = () => {
  let once = false;
  return () => (once ? undefined : ((once = true), THROTTLED));
};
const hidePostRaw = (client) => {
  const { postRaw, ...rest } = client;
  return rest;
};
// `client` with the answer of its `nth` call of `method` replaced by `wrap(answer)`.
const onNth = (client, method, nth, wrap) => {
  let n = 0;
  return {
    ...client,
    [method]: async (...args) => {
      const answer = await client[method](...args);
      n += 1;
      return n === nth ? wrap(answer) : answer;
    },
  };
};
const bodyThrows = (answer) => Object.defineProperty({ status: answer.status, headers: answer.headers }, 'body', {
  enumerable: true,
  get() {
    throw new Error('the answer body cannot be read');
  },
});
// The reviewed status fixture: the direct PATCH is written, and its answer is a 500 whose `status` getter is counted in the log and
// throws on read `throwAt` (0: never).
const status500 = (state, throwAt) => () => {
  const o = { headers: {}, body: { error: { code: '0x80040265', message: 'x' } } };
  let n = 0;
  return Object.defineProperty(o, 'status', {
    enumerable: true,
    get() {
      n += 1;
      state.log.push(`status read ${n}`);
      if (n === throwAt) throw new Error('the answer status cannot be read');
      return 500;
    },
  });
};
// The first write the plugin's client sends goes to the org (so it is written), and its reply is replaced by `fn(reply)`.
const firstWrite = (fn) => (send, state) => async (req) => {
  if (req.method === 'GET' || state.hit) return send(req);
  state.hit = true;
  return fn(await send(req), state);
};
const replyBodyThrows = (reply, state) => Object.defineProperty({ ...reply }, 'body', {
  enumerable: true,
  get() {
    state.log.push('body read');
    throw new Error('the answer body cannot be read');
  },
});

// What a callback was handed, as data the log can keep.
const copy = (value) => (value === undefined ? P.toPin(value) : JSON.parse(JSON.stringify(value)));

const CASES = {
  // A throttled part, and the host's wait rejects.
  waitRejects: { rows: 1, onPatch: () => throttleFirst(), host: () => ({ sleep: () => Promise.reject(new Error('the host cannot wait')) }) },
  // The whole $batch answered a service-protection 429 (not one part), with the same rejecting wait.
  envelope429: {
    rows: 1,
    request: (send) => async (req) => (req.method === 'POST' ? THROTTLED : send(req)),
    host: () => ({ sleep: () => Promise.reject(new Error('the host cannot wait')) }),
  },
  // The first part throttled; the wait rejects with the SDK's own stop error whose `code` reads undefined; the next write would succeed.
  stopNoCode: {
    rows: 1,
    onPatch: () => throttleFirst(),
    host: (core) => ({
      sleep: () => {
        const stop = new core.SdkOperationStoppedError();
        Object.defineProperty(stop, 'code', { value: undefined });
        return Promise.reject(stop);
      },
    }),
  },
  // The clock, then independently the id source, fails once a row is written. The clock moves a second at each reading, so the
  // stamp the result carries tells which reading it is.
  nowFails: {
    rows: 2,
    options: { batchSize: 2 },
    host: (core, s) => {
      let t = 0;
      return { now: () => { if (s.written) throw new Error('the host clock failed'); return 1700000000000 + 1000 * t++; } };
    },
  },
  uuidFails: {
    rows: 2,
    options: { batchSize: 2 },
    host: (core, s) => {
      let n = 0;
      return { randomUUID: () => { if (s.written) throw new Error('the host id source failed'); return `44444444-4444-4444-8444-${String(++n).padStart(12, '0')}`; } };
    },
  },
  // Two rows, batch size one, the first committed write's answer has a `body` getter that throws: through $batch, then direct.
  bodyBatch: { rows: 2, options: { batchSize: 1 }, client: (c) => onNth(c, 'postRaw', 1, bodyThrows) },
  bodyDirect: { rows: 2, options: { batchSize: 1 }, client: (c) => onNth(hidePostRaw(c), 'patch', 1, bodyThrows) },
  // The direct PATCH with the reviewed 500 status fixture: counted only, throw on read three, throw on read four.
  statusCount: { rows: 2, options: { batchSize: 1 }, client: (c, core, s) => onNth(hidePostRaw(c), 'patch', 1, status500(s, 0)) },
  statusRead3: { rows: 2, options: { batchSize: 1 }, client: (c, core, s) => onNth(hidePostRaw(c), 'patch', 1, status500(s, 3)) },
  statusRead4: { rows: 2, options: { batchSize: 1 }, client: (c, core, s) => onNth(hidePostRaw(c), 'patch', 1, status500(s, 4)) },
  // The runner-level negative controls, at the plugin client's reply: the whole bundle behind the plugin's facade.
  nullBatch: { via: 'bundle', rows: 2, options: { batchSize: 1 }, request: firstWrite(() => null) },
  nullDirect: { via: 'bundle', rows: 2, options: { batchSize: 1 }, client: hidePostRaw, request: firstWrite(() => null) },
  statusObjectBatch: { via: 'bundle', rows: 2, options: { batchSize: 1 }, request: firstWrite((r) => ({ ...r, statusCode: Object(r.statusCode) })) },
  statusObjectDirect: { via: 'bundle', rows: 2, options: { batchSize: 1 }, client: hidePostRaw, request: firstWrite((r) => ({ ...r, statusCode: Object(r.statusCode) })) },
  replyGetterBatch: { via: 'bundle', rows: 2, options: { batchSize: 1 }, request: firstWrite(replyBodyThrows) },
  replyGetterDirect: { via: 'bundle', rows: 2, options: { batchSize: 1 }, client: hidePostRaw, request: firstWrite(replyBodyThrows) },
  // One ordinary repair: no callback, no fault.
  ordinary: { via: 'bundle', rows: 2 },
  // The new apply options (bare cores, the SDK's own options): a nonfunction callback; callbacks that bracket each batch; a first
  // beforeBatch that throws; an afterBatch that throws.
  beforeNotFunction: { rows: 2, options: { batchSize: 1, beforeBatch: 'x' } },
  afterNotFunction: { rows: 2, options: { batchSize: 1, afterBatch: 'x' } },
  bracket: {
    rows: 2,
    // Each write the SDK sends is logged too, so the log shows where the callbacks fall around it.
    request: (send, s) => async (req) => {
      if (req.method !== 'GET') s.log.push(['write', req.method]);
      return send(req);
    },
    options: (s) => ({
      batchSize: 1,
      beforeBatch: (...args) => { s.log.push(['before', ...args.map(copy)]); },
      afterBatch: (...args) => { s.log.push(['after', ...args.map(copy)]); },
    }),
  },
  beforeThrows: { rows: 2, options: (s) => ({ batchSize: 1, beforeBatch: () => { s.log.push('before'); throw new Error('the host callback failed'); } }) },
  afterThrows: {
    rows: 2,
    options: (s) => ({ batchSize: 1, beforeBatch: () => { s.log.push('before'); }, afterBatch: () => { s.log.push('after'); throw new Error('the host callback failed'); } }),
  },
};

const PINS = require('path').join(__dirname, '..', 'fixtures', 'sdk-uptake-paired.json');

// `node helpers/uptake-paired-cases.js --write`: run every fixture on both sides and pin what differs, old and new value.
if (require.main === module && process.argv.includes('--write')) {
  (async () => {
    const out = {};
    for (const [name, spec] of Object.entries(CASES)) {
      const pair = await P.pairedRepair(spec);
      out[name] = Object.fromEntries(P.diffPaths(pair.old, pair.new).map((p) => [p, [P.valueAt(pair.old, p), P.valueAt(pair.new, p)].map(P.toPin)]));
    }
    require('fs').writeFileSync(PINS, `${JSON.stringify(out, null, 2)}\n`);
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { CASES, PINS };
