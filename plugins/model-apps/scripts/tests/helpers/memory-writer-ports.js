'use strict';
// The WriterPorts (engine/ports/writer.js) over memory: the same shape as the Node composition (scripts/lib/sdk-build.js nodeWriterPorts),
// with the workspace records kept by the engine's own store factories (engine/state, engine/features/views) over an in-memory `files` and
// `locks` (memory-state-ports.js), the locks of an in-memory `leases` port (engine/tests/helpers/memory-leases.js), and the diagnostics
// collected rather than printed. One call is one host: its stores and its leases are made once, so a capability one part takes is
// recognised by every other part handed the same ports, as one Node process's are.
//
//   createMemoryWriterPorts({ root? }) -> { ports, state, lines() }
//     `state` is the memory-state-ports fixture (its files, locks and interruptNextWrite); lines() what the diagnostics port was given.

const { createMemoryStatePorts } = require('./memory-state-ports.js');
const { createMemoryLeases } = require('../../../engine/tests/helpers/memory-leases.js');
const { memoryReport } = require('../../../engine/support/keep-primary.js');
const { sha256Hex } = require('../../../engine/support/sha256.js');
const { createPageOwnershipRecords } = require('../../../engine/state/page-ownership-records.js');
const { createPagePublishRecords } = require('../../../engine/state/page-publish-records.js');
const { createWebResourceRecords } = require('../../../engine/state/web-resource-records.js');
const { createDashboardCreationRecords } = require('../../../engine/state/dashboard-creation-records.js');
const { createDefaultViewHolds } = require('../../../engine/features/views/default-view-holds.js');

function createMemoryWriterPorts({ root = '/memory' } = {}) {
  const state = createMemoryStatePorts(root);
  const hash = Object.freeze({ sha256Hex });
  const statePorts = { ...state.ports, hash };
  const report = memoryReport();
  const { files } = state.ports;
  const ports = Object.freeze({
    // Time stands still unless a test moves it: sleep resolves at once, so a retry's backoff costs a test nothing.
    clock: Object.freeze({ now: state.ports.clock.now, sleep: () => Promise.resolve(Object.freeze({ kind: 'elapsed' })) }),
    entropy: state.ports.entropy,
    url: state.ports.url,
    hash,
    files: Object.freeze({ join: files.join, resolve: files.resolve, readBytes: files.readBytes, appSource: files.appSource }),
    diagnostics: Object.freeze({ line: report.report }),
    leases: createMemoryLeases({ cwd: root }),
    stores: Object.freeze({
      pageOwnership: createPageOwnershipRecords(statePorts),
      pagePublish: createPagePublishRecords(statePorts),
      webResources: createWebResourceRecords(statePorts),
      dashboardCreations: createDashboardCreationRecords(statePorts),
      defaultViewHolds: createDefaultViewHolds(statePorts),
    }),
  });
  return { ports, state, lines: report.lines };
}

module.exports = { createMemoryWriterPorts };
