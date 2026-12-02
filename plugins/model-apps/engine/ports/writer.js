'use strict';
// The WriterPorts: what the build's writer (scripts/lib/build-writer, engine/build/writer) may reach outside itself, handed to it as ONE
// frozen object for an attempt (`run.ports`, the same object as `callInputs.ports`), never replaced while the attempt runs.
//
//   clock        { now(), sleep(ms, { cancel }) }                engine/ports/clock.js
//   entropy      { uuid(), bytes(n) }                            engine/ports/entropy.js
//   url          { parse(text, base?) }                          engine/ports/url.js (a relative `text` is resolved against `base`)
//   hash         { sha256Hex(data) }
//   files        { join, resolve, readBytes, appSource }         the subset of the state modules' `files` port the writer may call
//   diagnostics  { line(text) }                                  one line the maker should see (keep-primary's report)
//   lag          { now(), sleep(ms), random() }                  the table provisioning's waits for a table just made (engine/features/tables/
//                entity-provision.js provisionDataModel): a plain wait with no cancel, its own clock reading and its own jitter draws — not
//                clock and entropy, whose sleep is cancellable and whose draws are another stream (scripts/lib/sdk-build.js says why)
//   leases       { workspaceOf, withBuild, acquirePages, isBuildActive }   the build's locks
//   stores       { pageOwnership, pagePublish, webResources, dashboardCreations, defaultViewHolds }   the workspace records the writer
//                keeps, each the shape its engine/state (or engine/features/views) factory makes
//
// Every member is taken, with each method the writer calls, BEFORE the writer reads its spec or options (takeWriterPorts): a host
// that composes the writer wrongly is refused by name, with nothing read, sent or written, and the writer keeps only what was taken —
// each member, each store and each method read once, every method bound to its own port, all frozen. It never reads the host's object
// again: a set backed by getters, or one that changes after it was read, would otherwise pass the check and then fail after the build
// sent something, or in a cleanup (engine/support/required-ports.js takePorts). The Node composition is scripts/lib/sdk-build.js
// nodeWriterPorts; the in-memory one, scripts/tests/helpers/memory-writer-ports.js.
//
// The writer's latches that outlive one attempt and end with the invocation (`run.invocation`) are not ports: they are made by the
// entry that runs the attempts (scripts/lib/sdk-build-entry.js) and taken here too (takeWriterInvocation).

const { takePorts } = require('../support/required-ports.js');
const { LEASE_METHODS } = require('./leases.js');

const WRITER_PORTS = Object.freeze({
  clock: Object.freeze(['now', 'sleep']),
  entropy: Object.freeze(['uuid', 'bytes']),
  url: Object.freeze(['parse']),
  hash: Object.freeze(['sha256Hex']),
  files: Object.freeze(['join', 'resolve', 'readBytes', 'appSource']),
  diagnostics: Object.freeze(['line']),
  lag: Object.freeze(['now', 'sleep', 'random']),
  leases: LEASE_METHODS,
  // Each store with the methods the writer calls on it (not every method its factory makes): a host's store may make more.
  'stores.pageOwnership': Object.freeze(['readPageOwnership', 'recordPageCreation', 'recordPagePending', 'recordPageVerdict', 'readPendingCreations', 'completePendingCreations', 'creationIds']),
  'stores.pagePublish': Object.freeze(['readPublishedPages', 'writePublishedPages', 'sameFileVersions']),
  'stores.webResources': Object.freeze(['openUnconfirmedWebResources']),
  'stores.dashboardCreations': Object.freeze(['openDashboardCreations']),
  'stores.defaultViewHolds': Object.freeze(['defaultViewHolds', 'holdPersistedDefaultViews']),
});

// One invocation's latches: the protected configuration hookup of each managed create gate, kept across whole-build retries, and the
// configuration quarantine acknowledgments an attempt has already spent. Both held by identity, never serialized.
const WRITER_INVOCATION = Object.freeze({
  protectedHookups: Object.freeze(['get', 'set']),
  spentAcks: Object.freeze(['has', 'add']),
});

/**
 * Take the writer's ports once, or refuse a writer composed without one of them: a TypeError coded PORT_MISSING naming each missing
 * member and method (`stores.webResources.openUnconfirmedWebResources`). A store is a group (`stores`), read once for all its stores.
 * @param {string} where - the entry that takes them, for the message
 * @param {object} ports - the WriterPorts as the host composed them
 * @returns {Readonly<object>} what was read: the WriterPorts shape, each method bound to its port; the writer uses only this
 */
function takeWriterPorts(where, ports) {
  return takePorts(where, ports, WRITER_PORTS);
}

/**
 * Take one invocation's latches once (the same refusal, naming `protectedHookups.get` and so on). What is answered holds the latches'
 * own methods bound to them, so every attempt that takes them shares the one WeakMap and the one WeakSet.
 * @param {string} where
 * @param {{ protectedHookups: WeakMap, spentAcks: WeakSet }} invocation
 * @returns {Readonly<{ protectedHookups: { get, set }, spentAcks: { has, add } }>}
 */
function takeWriterInvocation(where, invocation) {
  return takePorts(where, invocation, WRITER_INVOCATION);
}

module.exports = { WRITER_PORTS, WRITER_INVOCATION, takeWriterPorts, takeWriterInvocation };
