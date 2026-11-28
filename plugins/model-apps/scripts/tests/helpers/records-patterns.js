'use strict';
// One write of today's record keeping, made two ways on a workspace folder: through today's module (`legacy`) and through the Node
// records adapter (`adapter`, scripts/host/node/records.js), with the decision today's module makes inside it taken by the caller
// from the same pure helpers (lib/apply-snapshot.js). For the parity tests (scripts/tests/host-node-records-parity.test.js) and the
// process that is killed in the middle of one (helpers/records-child.js). Each answers one outcome word, the same for both sides
// when they did the same thing: 'done', 'busy', 'conflict', 'gone', 'left', or 'uncertain'. A word is given only for the result
// it names — today's refusals by their exact reasons — and anything else is `failed: <what was answered>`, so a write that
// failed some other way never reads as an expected refusal.
//
//   snapshot-write    { text, expected }  casWriteSnapshot(root, parse(text), expected) — the generation compare-and-set
//   record-write      { name, text }      withRecordLease + writeFileAtomic (lib/web-resource-records.js and its siblings)
//   record-remove     { name }            withRecordLease + unlinkSync (the same, for an emptied record)
//   marker-create     { reason }          markDistrusted
//   marker-clear      {}                  readDistrust, then clearDistrust of what it found
//   tombstone-release { teardownId, keep } releaseTombstone: the last teardown's takes the snapshot and every marker away ('done');
//                                          one with another live, or with keep (a failed teardown), drops its id, tombstones the
//                                          snapshot again and rotates its generation ('left', 'kept', 'kept left')
const fs = require('node:fs');
const path = require('node:path');
const { because } = require('./records-reasons.js');
const {
  casWriteSnapshot, writeFileAtomic, markDistrusted, readDistrust, clearDistrust, releaseTombstone, teardownsInFlight,
  RELEASE_ATTEMPTS, DISTRUST_PREFIX,
} = require('../../lib/apply-snapshot-store.js');
const { parseEnvelope, serializeEnvelope, makeEnvelope, generationMatches, tombstone, bumpGeneration, newGeneration } = require('../../lib/apply-snapshot.js');
const { withRecordLease } = require('../../lib/record-lease.js');

const SNAPSHOT = 'apply-snapshot.json';
const RELEASE_WAIT_MS = 200;
const bytes = (value) => new Uint8Array(Buffer.from(value, 'utf8'));
const text = (value) => Buffer.from(value).toString('utf8');

// casWriteSnapshot's refusals of a generation that is not the expected one (lib/apply-snapshot-store.js), word for word.
const CONFLICTS = [
  'expected no prior snapshot but one exists (concurrent create)',
  'expected snapshot vanished (concurrent delete/teardown)',
  'generation CAS failed (concurrent snapshot write)',
];
// acquireLease's refusals that are contention (lib/apply-snapshot-store.js), each by its exact form, e.g.
//   lease held by pid 4242 (age 120ms)    lease held by pid null (age 1.5676ms)   (a fresh lock with no token yet; an mtime age)
//   lease held by pid 4242 (age 900000ms) — held for 15 min; if no build or teardown of this workspace is running, delete …
// Its other refusals — 'lease create failed: <error>', 'stale lease reclaim failed: <error>' — are I/O, never busy.
const CONTENTION = [
  /^lease taken by another writer just now$/,
  /^lease held by pid (\d+|null|undefined) \(age -?\d+(\.\d+)?ms\)( — held for \d+ min; .*)?$/s,
  /^lease being reclaimed by another writer( — .*)?$/s,
  /^lease changed while it was being reclaimed$/,
  /^lease reclaimed by another writer just now$/,
];
// The acquireLease reason inside a refusal, when the refusal is of the form `<prefix> (<reason>)`; only a contention one is busy.
const contended = (prefix, reason) => {
  const inner = typeof reason === 'string' && reason.startsWith(`${prefix} (`) && reason.endsWith(')') ? reason.slice(prefix.length + 2, -1) : null;
  return inner !== null && CONTENTION.some((form) => form.test(inner));
};
// withRecordLease: { ok: true } or, the lease not taken, { ok: false, reason } — `its lock <path> is held by another build of this
// workspace (<acquireLease reason>)`, or `… could not be created (<error>)` for a lock it could not make.
const leased = (r) => {
  if (r.ok) return 'done';
  const at = typeof r.reason === 'string' ? r.reason.indexOf(' is held by another build of this workspace (') : -1;
  return at >= 0 && contended('is held by another build of this workspace', r.reason.slice(at + 1)) ? because('busy', null, r.reason) : `failed: ${r.reason}`;
};

// casWriteSnapshot's answer as a word.
function snapshotWritten(r) {
  if (r.ok) return 'done';
  if (contended('snapshot lease unavailable', r.reason)) return because('busy', null, r.reason);
  return CONFLICTS.includes(r.reason) ? because('conflict', null, r.reason) : `failed: ${r.reason}`;
}

const legacy = {
  'snapshot-write': (root, { text: body, expected }) => snapshotWritten(casWriteSnapshot(root, parseEnvelope(body), expected)),
  'record-write': (root, { name, text: body }) => leased(withRecordLease(root, name, () => writeFileAtomic(path.join(root, name), body))),
  'record-remove': (root, { name }) => leased(withRecordLease(root, name, () => fs.unlinkSync(path.join(root, name)))),
  'marker-create': (root, { reason }) => { const r = markDistrusted(root, { reason }); return r.ok ? 'done' : `failed: ${r.reason}`; },
  'marker-clear': (root) => {
    const found = readDistrust(root);
    if (!found) return 'gone';
    const r = clearDistrust(root, found.names);
    return r.ok ? `done ${found.names.length}` : `failed: ${r.reason}`;
  },
  'tombstone-release': (root, { teardownId, keep }) => {
    const r = releaseTombstone(root, teardownId, keep ? { keep: true } : {});
    if (r.gone) return 'gone';
    if (r.deleted) return 'done';
    if (r.ok && r.kept) return r.left ? 'kept left' : 'kept';
    if (r.ok) return r.left ? 'left' : `failed: ${JSON.stringify(r)}`;
    return contended('snapshot lease unavailable', r.reason) ? because('busy', null, r.reason) : `failed: ${r.reason}`;
  },
};

// The adapter: what today's function decides, decided here from the same helpers, around the port's lease and writes.
const adapter = {
  async 'snapshot-write'({ port }, { text: body, expected }) {
    const r = await port.withLease(SNAPSHOT, { family: 'snapshot' }, async (lease) => {
      const disk = await port.read(SNAPSHOT);
      const envelope = disk && !disk.unreadable ? parseEnvelope(text(disk.bytes)) : null;
      if (expected == null ? envelope : !envelope || !generationMatches(envelope, expected)) return 'conflict';
      return (await port.replaceUnderLease(lease, SNAPSHOT, bytes(serializeEnvelope(parseEnvelope(body))))).kind;
    });
    return r.kind === 'held' ? r.value : r.kind;
  },
  async 'record-write'({ port }, { name, text: body }) {
    const r = await port.withLease(name, { family: 'record' }, async (lease) => (await port.replaceUnderLease(lease, name, bytes(body))).kind);
    return r.kind === 'held' ? r.value : r.kind;
  },
  async 'record-remove'({ port }, { name }) {
    const r = await port.withLease(name, { family: 'record' }, async (lease) => (await port.removeUnderLease(lease, name)).kind);
    return r.kind === 'held' ? r.value : r.kind;
  },
  async 'marker-create'({ port, clock }, { reason }) {
    const { name, id } = port.owner.uniqueName('distrust-marker');
    const body = JSON.stringify({ id, reason: reason || null, pid: process.pid, at: new Date(clock.now()).toISOString() });
    return (await port.publish(name, bytes(body), { action: 'create' })).kind;
  },
  async 'marker-clear'({ port }) {
    const listed = await port.list(DISTRUST_PREFIX);
    const names = (listed.entries || []).map((e) => e.name).filter((n) => n.endsWith('.json'));
    if (!names.length) return 'gone';
    for (const name of names) { const r = await port.retire(name); if (r.kind !== 'done') return `failed: ${r.kind}`; }
    return `done ${names.length}`;
  },
  async 'tombstone-release'({ port, clock }, { teardownId, keep }) {
    if (!(await port.probe(SNAPSHOT)).present) return 'gone';
    // Today's RELEASE_ATTEMPTS tries, RELEASE_WAIT_MS apart: the caller's wait, on the clock port.
    for (let attempt = 1; ; attempt += 1) {
      const r = await port.withLease(SNAPSHOT, { family: 'snapshot' }, async (lease) => {
        const disk = await port.read(SNAPSHOT);
        if (disk === null) return 'gone';
        const envelope = (!disk.unreadable && parseEnvelope(text(disk.bytes))) || makeEnvelope({});
        // Not the last (or a failed teardown's, which keeps the fence): the live others stay listed, the snapshot is tombstoned
        // again and its generation rotated — one whole replace — so a build that read the old generation is still refused.
        const others = teardownsInFlight(envelope).filter((t) => t.id !== teardownId);
        if (others.length || keep) {
          envelope.teardowns = others;
          tombstone(envelope);
          bumpGeneration(envelope, newGeneration());
          const written = await port.replaceUnderLease(lease, SNAPSHOT, bytes(serializeEnvelope(envelope)));
          if (written.kind !== 'done') return `failed: ${written.kind}`;
          if (keep) return others.length ? 'kept left' : 'kept';
          return 'left';
        }
        const removed = await port.removeUnderLease(lease, SNAPSHOT);
        if (removed.kind !== 'done') return `failed: ${removed.kind}`;
        const listed = await port.list(DISTRUST_PREFIX);
        for (const entry of listed.entries || []) {
          if (!entry.name.endsWith('.json')) continue;
          const retired = await port.retire(entry.name);
          if (retired.kind !== 'done') return `failed: ${retired.kind}`;
        }
        return 'done';
      });
      if (r.kind === 'held') return r.value;
      if (attempt >= RELEASE_ATTEMPTS) return because('busy', null, `the lease was ${r.kind}, ${RELEASE_ATTEMPTS} times`);
      await clock.sleep(RELEASE_WAIT_MS, { cancel: { isCancelled: () => false, subscribe: () => () => {} } });
    }
  },
};

// The adapter's exclusive create alone: today's exclusive record writers (writeFileSafe { exclusive }) come with the quarantine
// family, so there is no today's side to compare with here; the kill tests check what it leaves on its own.
adapter['exclusive-create'] = async ({ port }, { name, text: body }) => (await port.createExclusive(name, bytes(body))).kind;

// The journal families (helpers/records-journal-patterns.js): asynchronous on both sides, so their callers await either side.
const journal = require('./records-journal-patterns.js');
Object.assign(legacy, journal.legacy);
Object.assign(adapter, journal.adapter);
// The configuration quarantine (helpers/records-quarantine-patterns.js).
const quarantine = require('./records-quarantine-patterns.js');
Object.assign(legacy, quarantine.legacy);
Object.assign(adapter, quarantine.adapter);
const pages = require('./records-page-patterns.js');
Object.assign(legacy, pages.legacy);
Object.assign(adapter, pages.adapter);
// Dashboard creations and unconfirmed web resources through today's own writers (helpers/records-kind-patterns.js).
const kinds = require('./records-kind-patterns.js');
Object.assign(legacy, kinds.legacy);
Object.assign(adapter, kinds.adapter);

const PATTERNS = Object.freeze(Object.keys(legacy));

module.exports = { legacy, adapter, PATTERNS, SNAPSHOT, snapshotWritten };
