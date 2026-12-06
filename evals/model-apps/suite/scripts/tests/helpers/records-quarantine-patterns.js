'use strict';
// The configuration quarantine (host/configuration-create-state.js quarantineUnreadableReceipt), made two ways on a workspace
// folder: by today's function (`legacy`) and through the Node records adapter (`adapter`, scripts/host/node/records.js), with the
// decisions today's function makes inside its lease taken here, around the port's lease and writes, from today's file names and
// marker form. helpers/records-patterns.js merges these in, so the process killed in the middle of one (helpers/records-child.js)
// runs them like the others. Each answers one word: 'done', 'busy' (the state's lease was not taken), 'uncertain' (a write's
// outcome is not known), 'stale' (nothing to quarantine or continue), 'differ' (the state and its archive differ: both are kept),
// 'unsafe' (a quarantine file has a second name), or `failed: <what was answered>`.
//
//   quarantine           { id }  a fresh quarantine of an unreadable state, its id `id` (today's side mints it with
//                                crypto.randomUUID, which answers `id` for the call)
//   quarantine-continue  { id }  quarantineUnreadableReceipt({ quarantineId: id }): finish an interrupted one, or give an orphan
//                                archive its marker
// Both sides invalidate the apply snapshot under its lease first, as today's (invalidateSnapshot: no snapshot is nothing to do).
const crypto = require('node:crypto');
const {
  quarantineUnreadableReceipt, parseCreateState, STATE_FILE, QUARANTINE_FILE_PREFIX, ARCHIVE_FILE_PREFIX,
} = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');
const { parseEnvelope, serializeEnvelope, markIneligible, bumpGeneration, newGeneration } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot.js');

const SNAPSHOT = 'apply-snapshot.json';
const quarantineName = (id) => `${QUARANTINE_FILE_PREFIX}${id}.json`;
const archiveName = (id) => `${ARCHIVE_FILE_PREFIX}${id}.bin`;
// Today's marker, exactly (quarantineRecord, serializeQuarantine), e.g.
//   {\n  "schema": 1,\n  "quarantineId": "<guid>",\n  "state": "archiving",\n  "dispatch": "unknown",\n  "scope": "workspace-configuration",\n  "archive": "configuration-create-state.unreadable.<guid>.bin"\n}\n
const markerText = (id, state) => `${JSON.stringify({ schema: 1, quarantineId: id, state, dispatch: 'unknown', scope: 'workspace-configuration', archive: archiveName(id) }, null, 2)}\n`;
const utf8 = (value) => new Uint8Array(Buffer.from(value, 'utf8'));
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));

// Today's answer as a word: the halt's code (configurationCreateHalt), or done.
const HALTS = {
  'configuration-create-state-busy': 'busy',
  'configuration-create-persistence-uncertain': 'uncertain',
  'configuration-create-approval-stale': 'stale',
};
function legacyWord(run) {
  try {
    const r = run();
    return r && r.halt && r.halt.code === 'configuration-create-reconciled' ? 'done' : `failed: ${JSON.stringify(r)}`;
  } catch (error) {
    const code = error && error.code;
    if (HALTS[code]) return HALTS[code];
    if (code === 'configuration-create-state-invalid' && /differ/.test(String(error.reason || error.message))) return 'differ';
    return `failed: ${code}: ${(error && (error.reason || error.message)) || error}`;
  }
}
// crypto.randomUUID answers `id` for the length of the call: today's function mints the quarantine id with it.
// Both sides run so: the apply snapshot's new generation (newGeneration) is minted with it too, so their snapshots compare.
function withId(id, run) {
  const saved = crypto.randomUUID;
  crypto.randomUUID = () => id;
  let result;
  try { result = run(); } catch (error) { crypto.randomUUID = saved; throw error; }
  if (!result || typeof result.then !== 'function') { crypto.randomUUID = saved; return result; }
  return result.finally(() => { crypto.randomUUID = saved; });
}

const legacy = {
  quarantine: (root, { id }) => withId(id, () => legacyWord(() => quarantineUnreadableReceipt(root, { acknowledgeUnknownDispatch: true }))),
  'quarantine-continue': (root, { id }) => withId(id, () => legacyWord(() => quarantineUnreadableReceipt(root, { acknowledgeUnknownDispatch: true, quarantineId: id }))),
};

// invalidateSnapshot through the port: no snapshot is nothing to do; one there is marked ineligible, its generation rotated.
async function invalidate(port) {
  const r = await port.withLease(SNAPSHOT, { family: 'snapshot' }, async (lease) => {
    const disk = await port.read(SNAPSHOT);
    if (disk === null) return true;
    if (disk.unreadable) return false;
    const envelope = parseEnvelope(Buffer.from(disk.bytes).toString('utf8'));
    if (!envelope) return false;
    markIneligible(envelope);
    bumpGeneration(envelope, newGeneration());
    return (await port.replaceUnderLease(lease, SNAPSHOT, utf8(serializeEnvelope(envelope)))).kind === 'done';
  });
  return r.kind === 'held' && r.value === true;
}
// A write's word, or null when it is done.
const notDone = (written) => (written.kind === 'done' ? null : written.kind);
// A read's bytes, null when absent, or the word of a file that is not a readable plain one.
const unreadableWord = (got) => (got && got.unreadable ? (got.unreadable === 'unsafe' ? 'unsafe' : `failed: ${got.unreadable}`) : null);

// finishMove, then the marker deferred: the archive holds the original's bytes, the original goes, and the marker says so.
async function finish(port, lease, id, expected) {
  const now = await port.read(STATE_FILE);
  const kept = await port.read(archiveName(id));
  if (!kept || kept.unreadable) return 'uncertain';
  if (now && now.unreadable) return unreadableWord(now);
  if (now && (!same(now.bytes, kept.bytes) || (expected && !same(expected, kept.bytes)))) return 'differ';
  if (now) { const removed = notDone(await port.removeUnderLease(lease, STATE_FILE)); if (removed) return removed; }
  const deferred = notDone(await port.replaceUnderLease(lease, quarantineName(id), utf8(markerText(id, 'deferred'))));
  if (deferred) return deferred;
  const back = await port.read(quarantineName(id));
  return back && !back.unreadable && same(back.bytes, utf8(markerText(id, 'deferred'))) ? 'done' : 'uncertain';
}
async function archiveAndFinish(port, lease, id, before) {
  const archived = notDone(await port.createExclusive(archiveName(id), before));
  return archived || finish(port, lease, id, before);
}
const leased = (r) => (r.kind === 'held' ? r.value : r.kind);

const adapter = {
  quarantine: ({ port }, { id }) => withId(id, async () => leased(await port.withLease(STATE_FILE, { family: 'record' }, async (lease) => {
      const listed = await port.list(QUARANTINE_FILE_PREFIX);
      for (const entry of listed.entries || []) {
        const got = await port.read(entry.name);
        if (got && !got.unreadable && /"state": "archiving"/.test(Buffer.from(got.bytes).toString('utf8'))) return 'failed: interrupted';
      }
      const state = await port.read(STATE_FILE);
      if (state === null) return 'stale';
      if (state.unreadable) return unreadableWord(state);
      let readable = true;
      try { parseCreateState(Buffer.from(state.bytes).toString('utf8')); } catch { readable = false; }
      if (readable) return 'stale';
      if (!(await invalidate(port))) return 'uncertain';
      const marker = notDone(await port.createExclusive(quarantineName(id), utf8(markerText(id, 'archiving'))));
      if (marker) return marker === 'conflict' ? 'uncertain' : marker;
      const back = await port.read(quarantineName(id));
      if (!back || back.unreadable || !same(back.bytes, utf8(markerText(id, 'archiving')))) return 'uncertain';
      const before = await port.read(STATE_FILE);
      if (!before || before.unreadable) return 'failed: the state vanished';
      return archiveAndFinish(port, lease, id, before.bytes);
    }))),
  'quarantine-continue': ({ port }, { id }) => withId(id, async () => leased(await port.withLease(STATE_FILE, { family: 'record' }, async (lease) => {
      // A file with two names is an install cut between its link and the removal of its staged name: an exclusive create of the
      // taken name is refused and removes that staged name first (scripts/host/node/records.js createExclusive), as today's
      // continuation releases it before anything else (releaseOwnStagedName). Read again, it is a plain file.
      const released = async (name, bytes) => {
        const got = await port.read(name);
        if (unreadableWord(got) !== 'unsafe') return got;
        const created = await port.createExclusive(name, bytes);
        return created.kind === 'conflict' ? port.read(name) : { unreadable: created.kind };
      };
      const marker = await released(quarantineName(id), utf8(markerText(id, 'archiving')));
      const state = await port.read(STATE_FILE);
      const archive = await released(archiveName(id), state && !state.unreadable ? state.bytes : new Uint8Array(0));
      const twin = unreadableWord(marker) || unreadableWord(archive);
      if (twin) return twin;
      if (!marker) {
        if (!archive) return 'stale';
        if (!(await invalidate(port))) return 'uncertain';
        return notDone(await port.createExclusive(quarantineName(id), utf8(markerText(id, 'deferred')))) || 'done';
      }
      const word = Buffer.from(marker.bytes).toString('utf8');
      if (word === markerText(id, 'deferred')) return archive ? 'done' : 'failed: the archive is missing';
      if (word !== markerText(id, 'archiving')) return 'failed: the marker is invalid';
      if (!(await invalidate(port))) return 'uncertain';
      const original = await port.read(STATE_FILE);
      if (original && original.unreadable) return unreadableWord(original);
      if (original && !archive) return archiveAndFinish(port, lease, id, original.bytes);
      if (archive) return finish(port, lease, id, null);
      return 'failed: neither the state nor its archive';
    }))),
};

module.exports = { legacy, adapter, quarantineName, archiveName, markerText, STATE_FILE };
