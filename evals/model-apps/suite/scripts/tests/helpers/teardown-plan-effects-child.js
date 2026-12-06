'use strict';
// The CHILD of teardown-plan-effects.test.js: ONE run of the registered app.teardown.plan, in a process of its own, started with
// fs-effects-preload.js (`node --require`), so every file-system mutation the process attempts from its first line is in the log —
// module loading, the host's construction, the session, the records reads and the clean-up after the answer, TEMP included.
//
//   node --require fs-effects-preload.js teardown-plan-effects-child.js <input.json>
//   input: { recorded: { sent, spec, workspace, appUnique }, scenario: { kind, at?, what?, control? } }  (bodies as base64)
//   stdout: one line `teardown-plan-effects: <JSON>` — { answer, sends, hostSends, events, recordsCalls, recordsMethods, offOrder, planted, waits },
//   written as the process exits (a helper it loads brings node:test, whose empty summary may follow)
//
// The traps besides the file system are armed before the engine is made: every request the http port is handed (`sends`, the
// method and URL, refused ones too), every call the records port is handed (`recordsCalls`), and the memory host's own ordered log
// of every port call (`events`: its storage, staging and records ports among them). The scenario says how this run differs:
//   none        the recorded run;
//   no-records  the host offers no records port (an admission failure);
//   fail-late   the `at`-th answer is a refusal, 403 (a read that fails after others succeeded; not a 5xx, which the SDK retries
//               after a sleep on the memory host's manual clock, which this run never advances);
//   cancel      the host's cancel signal fires once the `at`-th answer arrived (a cancellation mid-read);
//   init        a port fails as the run starts: `what` 'tokens' (the token read throws) or 'records' (every records call rejects);
//   cleanup     the cancel signal's unsubscribe throws: a step of the clean-up after the answer fails;
//   throttle    the `at`-th request is answered 429 (Retry-After: 2) before it reaches the replay, and is sent again; the clock's
//               sleep advances the memory host's manual time by what it was asked to wait, so the wait ends (`waits`);
//   plant       THE CONTROLS, one per run (`control`), each planted at the first records call so it happens inside the run:
//                 transient-file  a file made and removed in TEMP (nothing is left to see)
//                 handle-write    a write on a handle opened read-only (it fails; the attempt is what counts)
//                 handle-chmod    a chmod with the mode the file already has, on a handle opened read-only (no trace in any tree)
//                 lease           a lease taken and given back on the workspace's own record store (scripts/host/node/records.js)
//                 left-in-temp    a file made in TEMP and left there
//                 left-in-workspace  a file made in the workspace and left there
//                 forbidden-get   a GET of a target the command line never read, handed to the http port the engine holds
//                 repeated-get    a GET of a target the command line did read, sent once more out of its order
//                 post            a POST handed to the http port the engine holds
//                 host-post       a POST handed straight to the host's own http port, past the one the engine holds
//                 records-method  the records port the engine is handed offers one more call (planted as the port is made)
//                 staging         the host's staging opened and aborted
//
// Everything is reported when the process exits, not when the answer arrives, so a send or a port call made while the run is
// cleaned up after its answer is in the report too. The host's own log (`events`, with every send that reached its http port,
// `hostSends`) is armed when the host is made, before the trap on the port the engine is handed.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hostAnswering, ORG } = require('./app-read-replay.js');
const { runPlanInNode } = require('./teardown-plan-replay.js');
const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
const { makeWritesBlocking } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');

const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const { scenario } = input;
const fromWire = (x) => ({ ...x, body: x.body === null ? null : Buffer.from(x.body, 'base64'), replyBody: Buffer.from(x.replyBody, 'base64') });
const sent = input.recorded.sent.map(fromWire);
if (scenario.kind === 'fail-late') {
  sent[scenario.at - 1] = { ...sent[scenario.at - 1], status: 403, replyHeaders: { 'content-type': 'application/json' }, replyBody: Buffer.from(JSON.stringify({ error: { code: '0x80040220', message: 'The user does not hold the privilege.' } })) };
}
const recorded = { ...input.recorded, sent };
const THROTTLED = JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } });

// The report, written as the process exits: whatever was sent or called until then is in it. A run whose answer never settled
// leaves the event loop empty and exits 0: say so, rather than print nothing. A pipe's writes are queued on macOS, and nothing runs
// a queued write after 'exit', so a report longer than the pipe takes at once was cut (at 8192 bytes); the write is made blocking
// first, as the command line's own last writes are (host/output-redaction.js makeWritesBlocking).
let report = null;
process.on('exit', () => {
  const out = report ? report() : { crashed: 'the answer never settled' };
  makeWritesBlocking(process.stdout);
  process.stdout.write(`teardown-plan-effects: ${JSON.stringify(out)}\n`);
});
(async () => {
  const answering = hostAnswering(sent);
  const sends = [];
  let answered = 0;
  let throttled = false;
  const ordered = answering.http.send;
  answering.http.send = (request) => {
    sends.push(`${request.method} ${request.url}`);
    if (scenario.kind === 'throttle' && !throttled && sends.length === scenario.at) {
      throttled = true;
      return Promise.resolve({ kind: 'reply', status: 429, headers: { 'retry-after': ['2'], 'content-type': ['application/json'] }, body: new Uint8Array(Buffer.from(THROTTLED, 'utf8')) });
    }
    return ordered(request).then((answer) => {
      answered += 1;
      if (scenario.kind === 'cancel' && answered === scenario.at) answering.host.cancel();
      return answer;
    });
  };
  const recordsCalls = [];
  let recordsMethods = null;
  let planted = null;
  const readHandle = () => fs.promises.open(process.argv[2], 'r');
  const PLANTS = {
    'transient-file': () => {
      const file = path.join(os.tmpdir(), 'planted.txt');
      fs.writeFileSync(file, 'planted');
      fs.unlinkSync(file);
    },
    'handle-write': async () => {
      const handle = await readHandle();
      try { await handle.write('planted'); } catch { /* refused on a read-only handle: the attempt is the control */ } finally { await handle.close(); }
    },
    'handle-chmod': async () => {
      const handle = await readHandle();
      try { await handle.chmod((await handle.stat()).mode & 0o777); } finally { await handle.close(); }
    },
    lease: async () => {
      const store = createNodeRecords({ root: recorded.workspace, clock: { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } });
      await store.port.withLease('apply-snapshot.json', { family: 'snapshot' }, async () => {});
    },
    'left-in-temp': () => fs.writeFileSync(path.join(os.tmpdir(), 'planted.txt'), 'planted'),
    'left-in-workspace': () => fs.writeFileSync(path.join(recorded.workspace, 'planted.txt'), 'planted'),
    'forbidden-get': () => answering.http.send({ method: 'GET', url: `${ORG}/api/data/v9.0/solutions?$select=uniquename`, headers: {}, body: null }),
    'repeated-get': () => answering.http.send({ method: sent[0].method, url: sent[0].url, headers: {}, body: null }),
    post: () => answering.http.send({ method: 'POST', url: `${ORG}/api/data/v9.0/planted`, headers: {}, body: null }),
    'host-post': () => answering.host.ports.http.send({ method: 'POST', url: `${ORG}/api/data/v9.0/planted`, headers: {}, body: null }),
    staging: async () => {
      const staged = await answering.host.ports.staging.open({ purpose: 'download' });
      await staged.abort();
    },
  };
  const plant = async () => {
    if (planted !== null || scenario.kind !== 'plant') return;
    planted = 'planting';
    // A plant whose own call fails still made its attempt; the failure is reported, and the guards judge what was attempted.
    try { await PLANTS[scenario.control](); planted = scenario.control; } catch (error) { planted = `${scenario.control} (failed: ${error && error.message})`; }
  };
  // The port the engine is handed: the host adapter's own calls, each logged, and nothing it does not offer — so its calls
  // (`recordsMethods`) are the adapter's, which the structural guard holds to list and read. The records-method control adds one.
  const records = (port) => {
    const handed = { readOnly: true, persistent: port.persistent, coordination: port.coordination };
    for (const name of Object.keys(port).filter((key) => typeof port[key] === 'function')) {
      handed[name] = async (...args) => {
        recordsCalls.push(`${name} ${args[0]}`);
        if (scenario.kind === 'init' && scenario.what === 'records') throw new Error('planted: the records store is unavailable');
        await plant();
        return port[name](...args);
      };
    }
    if (scenario.kind === 'plant' && scenario.control === 'records-method') {
      handed.write = async () => { throw new Error('planted: never called'); };
      planted = 'records-method';
    }
    recordsMethods = Object.keys(handed).filter((key) => typeof handed[key] === 'function').sort();
    return Object.freeze(handed);
  };
  // The ports the scenario changes, over the ones the host offers.
  const waits = [];
  const SCENARIO_PORTS = {
    'no-records': (offered) => { const { records: omitted, ...rest } = offered; return rest; },
    init: (offered) => (scenario.what !== 'tokens' ? offered : {
      ...offered,
      http: { ...offered.http, tokens: { identity: () => offered.http.tokens.identity(), read: () => { throw new Error('planted: the token store is unavailable'); } } },
    }),
    cleanup: (offered) => ({
      ...offered,
      cancel: {
        isCancelled: () => offered.cancel.isCancelled(),
        subscribe: (listener) => {
          const off = offered.cancel.subscribe(listener);
          return () => { off(); throw new Error('planted: the subscription would not end'); };
        },
      },
    }),
    throttle: (offered) => ({
      ...offered,
      clock: {
        now: () => offered.clock.now(),
        sleep: (ms, options) => {
          waits.push(ms);
          const waited = offered.clock.sleep(ms, options);
          answering.host.time.advance(ms);
          return waited;
        },
      },
    }),
  };
  const ports = SCENARIO_PORTS[scenario.kind] || null;
  const { answer } = await runPlanInNode(answering, recorded, { diagnostics: 'full', records, ...(ports ? { ports } : {}) });
  report = () => ({
    answer, sends, recordsCalls, recordsMethods, offOrder: answering.offOrder, planted, waits,
    events: answering.host.events.map((e) => `${e.port}.${e.op}`),
    hostSends: answering.host.events.filter((e) => e.port === 'http' && e.op === 'send').map((e) => `${e.method} ${e.url}`),
  });
})().catch((error) => {
  report = () => ({ crashed: String(error && error.stack || error) });
  process.exitCode = 1;
});
