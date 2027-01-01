'use strict';
// What a build sent for a form that exists, kept in its workspace until the build published it: how the next build tells its own unfinished work on a form from anybody's.
//
// A form saved and not published looks the same whoever saved it: the platform names no account for it. So a build that stopped between its form writes and its publish would
// meet its own forms as unpublished changes (build/writer/unpublished-forms.js) and ask about them. Two things tell them apart, and either is enough:
//   * the version the service gave the saved row after the write, where the build read the row back (an SDK push always does);
//   * what the write said. It is noted BEFORE the request leaves, so a build that was killed at any point of the write is known by it. The service stores form XML in words of its
//     own, so what was sent is compared as a form and not as text; that is the reader's work.
// A note vouches for content, never for the row: a save of anybody's after the build's is another version and another content, and is asked about.
//
// One append-only file per environment and app, `form-writes.<64 hex>.jsonl`, a line at a time:
//   {"form":"11111111-1111-4111-8111-111111111111","sent":{"formxml":"<form>...</form>"}}
//   {"form":"11111111-1111-4111-8111-111111111111","saved":"W/\"1234567\""}
//   {"form":"11111111-1111-4111-8111-111111111111","refused":true}
// A line cut short by a kill is no line: its write never left. It is removed once the build published what it wrote. A file that cannot be read or written says nothing and
// stops nothing: the next build then asks, once.
const { sha256Of } = require('./hashing.js');
const { createPageOwnershipRecords } = require('./page-ownership-records.js');

const PREFIX = 'form-writes.';
const MEMBERS = Object.freeze(['formxml', 'name', 'formactivationstate']);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Far above the forms of one app, far below what a build would notice reading.
const MAX_BYTES = 1 << 26;

/**
 * @returns {{ of(id): { saved: string|null, sent: object[] }|null, sending(id, body): object|null, refused(note), saved(note, version), keep(ids), end() }}
 *   `of`: what was noted of a form: the version it was last read back at, when the last write was, and what its last two writes said (the last may not have reached the
 *   service), newest first. `sending` answers the note of a write that says one of MEMBERS, which `refused` and `saved` are then told of.
 */
function openFormWrites(ports, { workspaceDir, environment, app }) {
  const { files } = ports;
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  const quietly = (fn, otherwise) => { try { return fn(); } catch { return otherwise; } };
  const place = (create) => {
    const root = workspaceRoot(workspaceDir, create);
    return root && files.join(root, `${PREFIX}${sha256Of(ports)(JSON.stringify([environmentFingerprint(environment), String(app).toLowerCase()]))}.jsonl`);
  };
  const forms = new Map(); // id -> { saved, sent }, as of the last line
  const apply = ({ form, sent, saved, refused }) => {
    const had = forms.get(form) || { saved: null, sent: [] };
    if (sent) forms.set(form, { saved: null, sent: [{ ...had.sent[0], ...sent }, ...had.sent].slice(0, 2) });
    else if (refused) forms.set(form, { saved: null, sent: had.sent.slice(1) });
    else if (saved) forms.set(form, { ...had, saved });
  };
  const wellFormed = (line) => line && GUID.test(line.form) && (line.refused === true || (typeof line.saved === 'string' && line.saved)
    || (line.sent && typeof line.sent === 'object' && Object.keys(line.sent).every((key) => MEMBERS.includes(key))));
  const load = () => quietly(() => {
    const file = place(false);
    let stat;
    try { stat = file && files.lstat(file); } catch { return; } // none
    if (!stat || !stat.isFile() || stat.nlink > 1 || stat.size > MAX_BYTES) return;
    for (const text of files.readText(file).split('\n')) { const line = quietly(() => JSON.parse(text), null); if (wellFormed(line)) apply(line); }
  });
  load();
  let any = forms.size > 0;
  const add = (line) => { apply(line); any = true; quietly(() => files.appendSafe(place(true), `${JSON.stringify(line)}\n`)); };
  const remove = () => { if (any) quietly(() => files.unlink(place(false))); any = false; forms.clear(); };
  const last = new Map(); // id -> the note of this run's last write of it
  return {
    of: (id) => forms.get(id) || null,
    sending(id, body) {
      const sent = Object.fromEntries(MEMBERS.filter((key) => body && body[key] !== undefined).map((key) => [key, body[key]]));
      if (!GUID.test(id) || !Object.keys(sent).length) return null;
      const note = { id };
      last.set(id, note);
      add({ form: id, sent });
      return note;
    },
    isLast: (note) => last.get(note.id) === note,
    lastOf: (id) => last.get(id) || null,
    refused: (note) => { if (last.get(note.id) === note) { last.delete(note.id); add({ form: note.id, refused: true }); } },
    saved: (note, version) => { if (last.get(note.id) === note && !note.saved) { note.saved = true; add({ form: note.id, saved: version }); } },
    // Notes of forms that hold nothing unpublished any more are over: the file starts again with the others.
    keep(ids) {
      const over = [...forms.keys()].filter((id) => !ids.has(id));
      if (!over.length) return;
      for (const id of over) forms.delete(id);
      if (!forms.size) { remove(); return; }
      quietly(() => files.writeAtomic(place(true), [...forms].flatMap(([form, { saved, sent }]) => [...[...sent].reverse().map((one) => ({ form, sent: one })), ...(saved ? [{ form, saved }] : [])]).map((line) => `${JSON.stringify(line)}\n`).join('')));
    },
    end: remove,
  };
}

module.exports = { PREFIX, MEMBERS, openFormWrites };