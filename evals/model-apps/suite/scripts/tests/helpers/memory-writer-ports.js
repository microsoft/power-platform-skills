'use strict';
// The WriterPorts (engine/ports/writer.js) over memory: the same shape as the Node composition (scripts/host/sdk-build.js nodeWriterPorts),
// with the workspace records kept by the engine's own store factories (engine/state, engine/features/views) over an in-memory `files` and
// `locks` (memory-state-ports.js), the locks of an in-memory `leases` port (engine/tests/helpers/memory-leases.js), and the diagnostics
// collected rather than printed. One call is one host: its stores and its leases are made once, so a capability one part takes is
// recognised by every other part handed the same ports, as one Node process's are.
//
//   createMemoryWriterPorts({ root?, seed?, ts?, makerSdk? }) -> { ports, state, lines(), time, pageViews, scratch, continuations, bindings, refusals, settlements, makerSdkLoads }
//     `state` is the memory-state-ports fixture (its files, locks and interruptNextWrite); lines() what the diagnostics port was given;
//     `time` the clock's hand: advance(ms), pendingTimers() — it drives `clock` and `lag` alike; `seed` seeds `lag.random`.
//     `pageViews` is the memory page readers' fixture (memory-page-views.js: the engine's readers over `ts`, a TypeScript namespace, or
//     none: no parser to give); `scratch` the memory scratch fixture (memory-transport-ports.js); `continuations`, `bindings` and `refusals` the three
//     host stores' fixtures (memory-writer-host-stores.js). `makerSdk` is the module `makerSdk.load()` answers — a test's double of
//     host/maker-sdk.js — and `makerSdkLoads()` how many times it was asked for; with none handed in, load() throws, naming the option.
//     `settlements` is the composition's managed settlements (engine/build/run-settlements.js: managedContract, formSettlement,
//     workflowSettlement, made()), made from these ports as a run host without the Node library bindings makes them: one contract
//     and one workflow effect context per composition, made at the first call of a member. Handed to a build only as a test hands it.

const { createMemoryStatePorts } = require('./memory-state-ports.js');
const { createMemoryLeases } = require('../../../engine/tests/helpers/memory-leases.js');
const { memoryReport } = require('../../../../../../plugins/model-apps/engine/support/keep-primary.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { createPageOwnershipRecords } = require('../../../../../../plugins/model-apps/engine/state/page-ownership-records.js');
const { createPagePublishRecords } = require('../../../../../../plugins/model-apps/engine/state/page-publish-records.js');
const { createWebResourceRecords } = require('../../../../../../plugins/model-apps/engine/state/web-resource-records.js');
const { createDashboardCreationRecords } = require('../../../../../../plugins/model-apps/engine/state/dashboard-creation-records.js');
const { createDefaultViewHolds } = require('../../../../../../plugins/model-apps/engine/features/views/default-view-holds.js');
const { createHostedClock } = require('../../../engine/tests/helpers/hosted-ports.js');
const { createMemoryPageViews } = require('./memory-page-views.js');
const { createMemoryScratch } = require('./memory-transport-ports.js');
const { createMemoryWriterHostStores } = require('./memory-writer-host-stores.js');
const { createRunSettlements } = require('../../../../../../plugins/model-apps/engine/build/run-settlements.js');
const { redactOutput } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');

// The clock is driven by hand (engine/tests/helpers/hosted-ports.js createHostedClock), from the instant the state modules read, and its
// sleep takes what the Node clock takes (scripts/host/node/clock.js): a finite ms, 0 or more, and a cancel port, or it rejects with a
// TypeError; an already cancelled sleep answers cancelled at once, a cancellation ends a pending one and clears its timer.
function memoryClock(start, seed) {
  const time = createHostedClock({ start });
  function sleep(ms, options) {
    if (!(typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)) return Promise.reject(new TypeError('clock.sleep: ms is a finite number, 0 or more'));
    const cancel = options && options.cancel;
    if (!cancel || typeof cancel.isCancelled !== 'function' || typeof cancel.subscribe !== 'function') {
      return Promise.reject(new TypeError('clock.sleep: { cancel } is a cancel port'));
    }
    return time.port.sleep(ms, { cancel });
  }
  return { clock: Object.freeze({ now: time.port.now, sleep }), lag: memoryLag(time, seed), time: Object.freeze({ advance: time.advance, pendingTimers: time.pendingTimers }) };
}

// The `lag` port over the same hand-driven clock: its now() is the clock's, and its sleep is a timer on that clock with no cancel,
// answering undefined when `time.advance` reaches it (the Node binding's plain setTimeout). Its jitter is a seeded generator of its own
// (mulberry32), apart from `entropy`, so a draw of jitter never shifts an id or a byte the entropy port answers, and it never reads
// Math.random.
function memoryLag(time, seed = 0x5eed) {
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const sleep = (ms) => {
    if (!(typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)) return Promise.reject(new TypeError('lag.sleep: ms is a finite number, 0 or more'));
    return time.port.sleep(ms).then(() => undefined);
  };
  return Object.freeze({ now: time.port.now, sleep, random });
}

function createMemoryWriterPorts({ root = '/memory', seed, ts = null, makerSdk = null } = {}) {
  const state = createMemoryStatePorts(root);
  const hash = Object.freeze({ sha256Hex });
  const statePorts = { ...state.ports, hash };
  const report = memoryReport();
  const { files } = state.ports;
  const { clock, lag, time } = memoryClock(state.ports.clock.now(), seed);
  const pageViews = createMemoryPageViews({ ts });
  const scratch = createMemoryScratch();
  const pageOwnership = createPageOwnershipRecords(statePorts);
  const { viewContinuations: continuations, managedBindings: bindings, refusedViewCreates: refusals } = createMemoryWriterHostStores(state, pageOwnership, { clock });
  let makerSdkLoads = 0;
  const load = () => {
    makerSdkLoads += 1;
    if (makerSdk === null) throw new TypeError('the memory writer ports were handed no maker SDK (createMemoryWriterPorts({ makerSdk }))');
    return makerSdk;
  };
  const ports = Object.freeze({
    clock,
    entropy: state.ports.entropy,
    url: state.ports.url,
    hash,
    files: Object.freeze({ join: files.join, resolve: files.resolve, readBytes: files.readBytes, appSource: files.appSource, readText: files.readText }),
    diagnostics: Object.freeze({ line: report.report }),
    lag,
    leases: createMemoryLeases({ cwd: root }),
    pageViews: pageViews.port,
    makerSdk: Object.freeze({ load }),
    scratch: scratch.port,
    stores: Object.freeze({
      pageOwnership,
      pagePublish: createPagePublishRecords(statePorts),
      webResources: createWebResourceRecords(statePorts),
      dashboardCreations: createDashboardCreationRecords(statePorts),
      defaultViewHolds: createDefaultViewHolds(statePorts),
      viewContinuations: continuations.port,
      managedBindings: bindings.port,
      refusedViewCreates: refusals.port,
    }),
  });
  const settlements = createRunSettlements({ clock, entropy: ports.entropy, url: ports.url, hash, redact: redactOutput });
  return { ports, state, lines: report.lines, time, pageViews, scratch, continuations, bindings, refusals, settlements, makerSdkLoads: () => makerSdkLoads };
}

module.exports = { createMemoryWriterPorts };
