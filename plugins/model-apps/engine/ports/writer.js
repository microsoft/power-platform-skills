'use strict';
// The WriterPorts: what the build's writer (scripts/lib/build-writer, engine/build/writer) may reach outside itself, handed to it as ONE
// frozen object for an attempt (`run.ports`, the same object as `callInputs.ports`), never replaced while the attempt runs.
//
//   clock        { now(), sleep(ms, { cancel }) }                engine/ports/clock.js
//   entropy      { uuid(), bytes(n) }                            engine/ports/entropy.js
//   url          { parse(text) }                                 engine/ports/url.js
//   hash         { sha256Hex(data) }
//   files        { join, resolve, readBytes, appSource }         the subset of the state modules' `files` port the writer may call
//   diagnostics  { line(text) }                                  one line the maker should see (keep-primary's report)
//   leases       { workspaceOf, withBuild, acquirePages, isBuildActive }   the build's locks
//   stores       { pageOwnership, pagePublish, webResources, dashboardCreations, defaultViewHolds }   the workspace records the writer
//                keeps, each the shape its engine/state (or engine/features/views) factory makes
//
// Every member is checked, with each method the writer calls, BEFORE the writer reads its spec or options (requireWriterPorts): a host
// that composes the writer wrongly is refused by name, with nothing read, sent or written. The Node composition is
// scripts/lib/sdk-build.js nodeWriterPorts; the in-memory one, scripts/tests/helpers/memory-writer-ports.js.
//
// The writer's latches that outlive one attempt and end with the invocation (`run.invocation`) are not ports: they are made by the
// entry that runs the attempts (scripts/lib/sdk-build-entry.js) and checked here too (requireWriterInvocation).

const { requirePorts } = require('../support/required-ports.js');
const { LEASE_METHODS } = require('./leases.js');

const WRITER_PORTS = Object.freeze({
  clock: Object.freeze(['now', 'sleep']),
  entropy: Object.freeze(['uuid', 'bytes']),
  url: Object.freeze(['parse']),
  hash: Object.freeze(['sha256Hex']),
  files: Object.freeze(['join', 'resolve', 'readBytes', 'appSource']),
  diagnostics: Object.freeze(['line']),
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

// requirePorts reads each port once from the object it is handed; a view of getters lets a nested member (`stores.webResources`) be
// named in the same single refusal as a top-level one. A getter that throws (no ports at all, a `stores` that is not there) reads as
// absent, as requirePorts says.
function viewOf(given, spec) {
  const view = {};
  for (const name of Object.keys(spec)) {
    const [head, tail] = name.split('.');
    Object.defineProperty(view, name, { enumerable: true, get: () => (tail === undefined ? given[head] : given[head][tail]) });
  }
  return view;
}

/**
 * Refuse a writer composed without one of its ports: a TypeError coded PORT_MISSING naming each missing member and method.
 * @param {string} where - the entry that checks, for the message
 * @param {object} ports - the WriterPorts
 */
function requireWriterPorts(where, ports) {
  requirePorts(where, viewOf(ports, WRITER_PORTS), WRITER_PORTS);
}

/**
 * Refuse a writer handed no invocation latches (the same refusal, naming `protectedHookups.get` and so on).
 * @param {string} where
 * @param {{ protectedHookups: WeakMap, spentAcks: WeakSet }} invocation
 */
function requireWriterInvocation(where, invocation) {
  requirePorts(where, viewOf(invocation, WRITER_INVOCATION), WRITER_INVOCATION);
}

module.exports = { WRITER_PORTS, WRITER_INVOCATION, requireWriterPorts, requireWriterInvocation };
