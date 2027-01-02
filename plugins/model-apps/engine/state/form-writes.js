'use strict';
// What a build sent for a form or dashboard, kept in its workspace until the build published it: how the next build tells its own unfinished work on a form from anybody's.
//
// A form saved and not published looks the same whoever saved it: the platform names no account for it. So a build that stopped between its form writes and its publish would
// meet its own forms as unpublished changes (build/writer/unpublished-forms.js) and ask about them. WHAT THE WRITE SAID tells them apart, and nothing else does: the version the
// service gives a saved row proves no writer, since somebody can save between a build's write and its read-back. A write is noted BEFORE the request leaves, so a build that was
// killed at any point of it is known by it; a create whose request names no id is noted once it is answered. The service stores form XML in words of its own, so what was sent is
// compared as a form and not as text; that is the reader's work.
// A note vouches for content, never for the row: a save of anybody's after the build's is another content, and is asked about.
// Creates are noted as well as changes: a new form is live at once, but a later write that says nothing of its content - making it the default form - leaves it as a saved change
// whose published layer does not show the same yet. The notes of an earlier run stay for the same reason, until a build published what it wrote.
//
// One append-only file per environment and app, `form-writes.<64 hex>.jsonl`, a line at a time:
//   {"form":"11111111-1111-4111-8111-111111111111","sent":{"formxml":"<form>...</form>","name":"Order"}}
//   {"form":"11111111-1111-4111-8111-111111111111","refused":true}
// A line cut short by a kill is no line: its write never left. A file that cannot be read or written says nothing and stops nothing: the next build then asks, once.
const { sha256Of } = require('./hashing.js');
const { createPageOwnershipRecords } = require('./page-ownership-records.js');

const PREFIX = 'form-writes.';
const MEMBERS = Object.freeze(['formxml', 'name', 'description', 'formactivationstate']);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Far above the forms of one app, far below what a build would notice reading.
const MAX_BYTES = 1 << 26;

/**
 * @returns {{ of(id): object[], sending(id, body): object|null, lastOf(id): object|null, refused(note), end() }}
 *   `of`: what the last two writes of a form said, each with all that was said before it, newest first (the last may not have reached the service). `sending` answers the note of a
 *   write that says one of MEMBERS, which `refused` is then told of.
 */
function openFormWrites(ports, { workspaceDir, environment, app }) {
  const { files } = ports;
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  const quietly = (fn, otherwise) => { try { return fn(); } catch { return otherwise; } };
  const place = (create) => {
    const root = workspaceRoot(workspaceDir, create);
    return root && files.join(root, `${PREFIX}${sha256Of(ports)(JSON.stringify([environmentFingerprint(environment), String(app).toLowerCase()]))}.jsonl`);
  };
  const forms = new Map(); // id -> what its last two writes said, as of the last line
  const apply = ({ form, sent }) => {
    const had = forms.get(form) || [];
    forms.set(form, sent ? [{ ...had[0], ...sent }, ...had].slice(0, 2) : had.slice(1));
  };
  const wellFormed = (line) => line && GUID.test(line.form) && (line.refused === true || (line.sent && typeof line.sent === 'object' && Object.keys(line.sent).every((key) => MEMBERS.includes(key))));
  const textOf = (lines) => lines.map((line) => `${JSON.stringify(line)}\n`).join('');
  let any = false;
  quietly(() => {
    const file = place(false);
    let stat;
    try { stat = file && files.lstat(file); } catch { return; } // none
    if (!stat || !stat.isFile() || stat.nlink > 1 || stat.size > MAX_BYTES) return;
    any = true;
    const lines = files.readText(file).split('\n').map((text) => quietly(() => JSON.parse(text), null)).filter(wellFormed);
    lines.forEach(apply);
    // Builds that stop again and again must not let the file grow: it starts again with what it says now.
    const kept = [...forms].flatMap(([form, sent]) => [...sent].reverse().map((one) => ({ form, sent: one })));
    if (lines.length > 2 * kept.length) files.writeAtomic(file, textOf(kept));
  });
  const add = (line) => { apply(line); any = true; quietly(() => files.appendSafe(place(true), textOf([line]))); };
  const last = new Map(); // id -> the note of this run's last write of it
  return {
    of: (id) => forms.get(id) || [],
    lastOf: (id) => last.get(id) || null,
    sending(id, body) {
      const sent = Object.fromEntries(MEMBERS.filter((key) => body && body[key] !== undefined).map((key) => [key, body[key]]));
      if (!GUID.test(id) || !Object.keys(sent).length) return null;
      const note = { id };
      last.set(id, note);
      add({ form: id, sent });
      return note;
    },
    refused(note) { if (last.get(note.id) === note) { last.delete(note.id); add({ form: note.id, refused: true }); } },
    end() { if (any) quietly(() => files.unlink(place(false))); any = false; forms.clear(); },
  };
}

module.exports = { PREFIX, MEMBERS, openFormWrites };
