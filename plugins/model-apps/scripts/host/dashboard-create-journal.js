'use strict';
// dashboard-create-journal.js — the workspace record of the plain dashboards a build creates, and the maker's decisions on it.
//
// One file per environment, app and solution (the same key as dashboard-creation-records.js), written before a create is sent:
//   dashboard-publication.<sha256 of [environment fingerprint, app, solution]>.json
//   { "schemaVersion": 2, "environmentFingerprint": "<64 hex>", "appUniqueName": "contoso_app", "solutionUniqueName": "contososolution",
//     "entries": { "ops": { "name": "Ops", "id": "<guid>", "state": "created", "pub": "done", "mem": "uncertain",
//                           "decision": "<32 hex>", "decl": "<64 hex>", "sha256": "<64 hex>", "tablet": true } },
//     "vetoes": { "<guid>": "<32 hex>" } }
// An entry: `state` prepared | unknown | created (what is known of the one create sent under `id`); `pub` owed | may-have-been-applied | done;
// `mem` owed | uncertain | done; `held` (optional) { reason, detail? } with reason conflict | occupied | rekey | missing | suspended | kept | older;
// `reported` (only with rekey) the other id the service named; `decision` the generation a maker's key must name, minted afresh on every write
// of the entry, so a key printed for one state never acts on a later one; `decl` the SHA-256 of the spec's dashboard entry the create was made
// for; `sha256`/`tablet` the saved projection of the sent body (engine/features/forms/dashboard-create-projection.js).
// `vetoes` are ids a maker gave up (`relinquish`): kept for the workspace's lifetime, by id, never touched by a later create of the name.
//
// Why so strict. The record is the only proof that a dashboard is this build's to publish and add, and the only guard against a second create of
// the same name while the first may still land (no create is ever re-sent: its layout ids are minted inside the bundled SDK). So:
//   - a file that is unreadable, over BOUND, of another schema or holding anything this module does not write is QUARANTINED: left byte for
//     byte, and no plain dashboard of that solution is created, adopted, published or added until the maker sets it aside
//     (`relinquish:dashboard-record:<sha256 of its bytes>`);
//   - every change is one compare-and-swap under the record's lease (record-lease.js): read, compare the WHOLE entry this run holds (decision
//     included), write atomically, read back. Anything else — a different entry, a failed or unverifiable write, a file over BOUND — answers
//     not-ok and the caller revokes its authority for the rest of the invocation; `uncertain` says the file may hold the old OR the new entry;
//   - nothing is ever evicted: a write that would cross BOUND is refused, so the create it would have guarded is not sent.
// Every writer runs inside the build lease of the app (app-operation-lease.js withAppBuildLease), which a decision invocation takes too.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/publishxml

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { sha256 } = require('../../engine/support/hash.js');
const { writeFileAtomic } = require('../lib/apply-snapshot-store.js');
const { environmentFingerprint, workspaceRoot } = require('../lib/page-ownership-records.js');
const { dashboardNameKey } = require('../../engine/contract/app-spec.js');
const { withRecordLease } = require('../lib/record-lease.js');

const PREFIX = 'dashboard-publication.';
const SCHEMA = 2;
// 256 KiB: an entry is ~450 bytes and a veto ~90, so ~500 open entries or ~2,800 vetoes — far beyond any spec — and a quarter of what the shared
// record reader accepts (dashboard-creation-records.js MAX_BYTES).
const BOUND = 256 * 1024;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const STATES = new Set(['prepared', 'unknown', 'created']);
const PUBS = new Set(['owed', 'may-have-been-applied', 'done']);
const MEMS = new Set(['owed', 'uncertain', 'done']);
const HOLDS = new Set(['conflict', 'occupied', 'rekey', 'missing', 'suspended', 'kept', 'older']);
// An entry taken over from the older creation record (dashboard-plain-publication.js `older`) has no digest: that record kept no copy of the body.
const DIGESTLESS = new Set(['older', 'rekey', 'kept']);
const KEYS = new Set(['name', 'id', 'state', 'pub', 'mem', 'held', 'reported', 'decision', 'decl', 'sha256', 'tablet']);
const HEADER = new Set(['schemaVersion', 'environmentFingerprint', 'appUniqueName', 'solutionUniqueName', 'entries', 'vetoes']);

const lower = (v) => String(v == null ? '' : v).toLowerCase();
const bareId = (v) => lower(v).trim().replace(/^\{|\}$/g, '');
const newDecision = () => crypto.randomBytes(16).toString('hex');
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const journalFile = (root, fingerprint, app, solution) => path.join(root, `${PREFIX}${sha256(JSON.stringify([fingerprint, app, solution]))}.json`);
const sameEntry = (a, b) => (!a && !b) || (Boolean(a) && Boolean(b) && JSON.stringify(a) === JSON.stringify(b));

// Canonical JSON (keys sorted), so the fingerprint of a spec entry does not move with the order its keys were written in.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value === undefined ? null : value);
}
const declarationOf = (dash) => sha256(canonical(dash || null));

function validEntry(key, e) {
  if (!isObject(e) || !Object.keys(e).every((k) => KEYS.has(k))) return false;
  if (typeof e.name !== 'string' || dashboardNameKey(e.name) !== key || !GUID.test(e.id) || !STATES.has(e.state) || !PUBS.has(e.pub) || !MEMS.has(e.mem)) return false;
  const digestless = e.sha256 === undefined && e.tablet === undefined && isObject(e.held) && DIGESTLESS.has(e.held.reason);
  if (!HEX32.test(e.decision) || !HEX64.test(e.decl) || (!digestless && (!HEX64.test(e.sha256) || typeof e.tablet !== 'boolean'))) return false;
  if (e.held !== undefined && (!isObject(e.held) || !HOLDS.has(e.held.reason) || !Object.keys(e.held).every((k) => k === 'reason' || k === 'detail') || (e.held.detail !== undefined && typeof e.held.detail !== 'string'))) return false;
  if ((e.reported !== undefined) !== Boolean(e.held && e.held.reason === 'rekey')) return false;
  return e.reported === undefined || (GUID.test(e.reported) && e.reported !== e.id);
}

// Reads the journal file as it is now: { entries: Map<nameKey, entry>, vetoes: Map<id, decision> }, empty when there is no file, or
// { quarantined: { file, why, hash } } when it is not a journal this build writes. `hash` is the SHA-256 of its exact bytes, or null when they
// could not be read. Never throws for the file's content.
function readJournalFile(file, fingerprint, app, solution) {
  const quarantine = (why, bytes) => ({ quarantined: { file, why, hash: bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : null } });
  let stat;
  try { stat = fs.lstatSync(file); } catch (e) { return e.code === 'ENOENT' ? { entries: new Map(), vetoes: new Map() } : quarantine(e.message, null); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) return quarantine('it is not a plain file', null);
  let bytes;
  try { bytes = fs.readFileSync(file); } catch (e) { return quarantine(e.message, null); }
  if (bytes.length > BOUND) return quarantine(`it is larger than ${BOUND} bytes`, bytes);
  let record;
  try { record = JSON.parse(bytes.toString('utf8')); } catch (e) { return quarantine(`it is not JSON (${e.message})`, bytes); }
  if (!isObject(record) || record.schemaVersion !== SCHEMA) return quarantine(`its schemaVersion is not ${SCHEMA}`, bytes);
  if (!Object.keys(record).every((k) => HEADER.has(k)) || record.environmentFingerprint !== fingerprint || record.appUniqueName !== app
    || record.solutionUniqueName !== solution || !isObject(record.entries) || !isObject(record.vetoes)) return quarantine('its header is not the one this build writes for this app', bytes);
  const entries = new Map();
  const ids = new Set();
  for (const [key, e] of Object.entries(record.entries)) {
    if (!validEntry(key, e)) return quarantine(`it holds an entry this build does not write ('${key}')`, bytes);
    for (const id of [e.id, e.reported].filter(Boolean)) {
      if (ids.has(id)) return quarantine(`the id ${id} appears twice`, bytes);
      ids.add(id);
    }
    entries.set(key, e);
  }
  const vetoes = new Map();
  for (const [id, d] of Object.entries(record.vetoes)) {
    if (!GUID.test(id) || !HEX32.test(d) || ids.has(id)) return quarantine(`it holds a veto this build does not write ('${id}')`, bytes);
    vetoes.set(id, d);
  }
  return { entries, vetoes };
}

function serialize(fingerprint, app, solution, entries, vetoes) {
  const sorted = (map) => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${JSON.stringify({ schemaVersion: SCHEMA, environmentFingerprint: fingerprint, appUniqueName: app, solutionUniqueName: solution, entries: sorted(entries), vetoes: sorted(vetoes) })}\n`;
}

/**
 * The journal of one invocation. `revoked` is the invocation's set (made once per build command, shared by every attempt of its whole-run retry
 * loop): a key in it takes away all authority for that name, id or (`*`) the whole scope for the rest of the invocation. `leaseOk()` answers
 * whether the build lease this run holds is still active (app-operation-lease.js isBuildLeaseActive); without it nothing is written or relied on.
 */
function openDashboardJournal({ workspaceDir, environment, appUniqueName, solutionUniqueName, revoked = new Set(), leaseOk = () => false, recordLease } = {}) {
  const usable = Boolean(workspaceDir) && Boolean(environment) && Boolean(solutionUniqueName);
  const fingerprint = usable ? environmentFingerprint(environment) : '';
  const app = lower(appUniqueName);
  const solution = lower(solutionUniqueName);
  const scope = `${fingerprint}|${app}|${solution}`;
  const nameKey = (name) => `${scope}|name:${dashboardNameKey(name)}`;
  const idKey = (id) => `${scope}|id:${id}`;
  let view;
  const root = () => workspaceRoot(workspaceDir, true);
  const file = () => journalFile(root(), fingerprint, app, solution);
  const load = () => {
    if (view) return view;
    if (!usable) { view = { entries: new Map(), vetoes: new Map() }; return view; }
    try {
      const r = workspaceRoot(workspaceDir);
      view = r ? readJournalFile(journalFile(r, fingerprint, app, solution), fingerprint, app, solution) : { entries: new Map(), vetoes: new Map() };
    } catch (e) {
      view = { quarantined: { file: '', why: (e && e.message) || String(e), hash: null } };
    }
    if (view.quarantined) revoked.add(`${scope}|*`);
    return view;
  };
  const revoke = (name, ids = []) => {
    if (name) revoked.add(nameKey(name));
    for (const id of ids) if (id) revoked.add(idKey(id));
  };
  const isRevoked = (name, id) => revoked.has(`${scope}|*`) || (name && revoked.has(nameKey(name))) || (id && revoked.has(idKey(bareId(id))));

  // One compare-and-swap of the entry of `name`: `known` is the entry this run holds (undefined: none), `next` what replaces it (undefined:
  // removed). `vetoes` are ids to veto in the same write. Answers { ok: true } or { ok: false, why, uncertain, full }. The run's authority for the
  // name and its ids is revoked on every not-ok.
  function cas(name, known, next, { vetoes = [] } = {}) {
    const key = dashboardNameKey(name);
    const ids = [known && known.id, known && known.reported, next && next.id, next && next.reported].filter(Boolean);
    const fail = (why, extra = {}) => { revoke(name, ids); return { ok: false, why, uncertain: false, full: false, ...extra }; };
    if (!usable) return fail('no workspace, environment or solution to keep it in');
    if (!leaseOk()) return fail("this run does not hold the app's build lease");
    if (load().quarantined) return fail(`the record is set aside as unreadable (${view.quarantined.why})`);
    if (isRevoked(name, known && known.id)) return fail('this build can no longer rely on it');
    let target;
    try { target = file(); } catch (e) { return fail((e && e.message) || String(e)); }
    let renamed = false;
    try {
      const leased = withRecordLease(path.dirname(target), path.basename(target), () => {
        const disk = readJournalFile(target, fingerprint, app, solution);
        if (disk.quarantined) { view = disk; revoked.add(`${scope}|*`); return { why: `it could not be read (${disk.quarantined.why})` }; }
        if (!sameEntry(disk.entries.get(key), known)) return { why: 'it was changed or removed since this build read it' };
        if (next) disk.entries.set(key, next); else disk.entries.delete(key);
        for (const id of vetoes) disk.vetoes.set(id, newDecision());
        const empty = !disk.entries.size && !disk.vetoes.size;
        const text = serialize(fingerprint, app, solution, disk.entries, disk.vetoes);
        if (!empty && Buffer.byteLength(text, 'utf8') > BOUND) return { why: 'the record is full', full: true };
        renamed = true;
        if (empty) { try { fs.unlinkSync(target); } catch (e) { if (e.code !== 'ENOENT') throw e; } } else writeFileAtomic(target, text);
        const back = readJournalFile(target, fingerprint, app, solution);
        if (back.quarantined || !sameEntry(back.entries.get(key), next) || !vetoes.every((id) => back.vetoes.has(id))) return { why: 'it did not read back as written', uncertain: true };
        view = back;
        return { ok: true };
      }, recordLease);
      if (!leased.ok) return fail(leased.reason);
      if (!leased.value.ok) return fail(leased.value.why, { uncertain: Boolean(leased.value.uncertain), full: Boolean(leased.value.full) });
      return { ok: true };
    } catch (e) {
      // A failure once the write began (writeFileAtomic renames last) may have left the new file in place: old OR new.
      return fail((e && e.message) || String(e), { uncertain: renamed });
    }
  }

  const entryOf = (name) => { const v = load(); return v.quarantined ? undefined : v.entries.get(dashboardNameKey(name)); };
  return {
    scope,
    load,
    quarantined: () => load().quarantined || null,
    entries: () => { const v = load(); return v.quarantined ? [] : [...v.entries.values()]; },
    entry: entryOf,
    // Every id the journal holds, keeps or has given up: never adopted by pin, older record or name, never published or added on another
    // entry's account.
    claims(id) {
      const v = load();
      const bare = bareId(id);
      if (v.quarantined) return true;
      if (v.vetoes.has(bare)) return 'vetoed';
      for (const e of v.entries.values()) if (e.id === bare || e.reported === bare) return e;
      return null;
    },
    vetoed: (id) => { const v = load(); return Boolean(v.quarantined) || v.vetoes.has(bareId(id)); },
    // Whether a maker set this scope's record aside (applyDashboardDecision): its protections are gone, so an older record's word is never
    // enough alone. Fail-closed: a folder that cannot be listed answers true.
    setAside() {
      try {
        const r = usable && workspaceRoot(workspaceDir);
        const own = r && `${path.basename(journalFile(r, fingerprint, app, solution))}.set-aside-`;
        return Boolean(own) && fs.readdirSync(r).some((n) => n.startsWith(own));
      } catch { return true; }
    },
    revoke,
    isRevoked,
    cas,
    // A fresh entry for a create about to be sent: what `prepare` writes.
    draft(name, id, digest, dash) {
      return { name: String(name), id: bareId(id), state: 'prepared', pub: 'owed', mem: 'owed', decision: newDecision(), decl: declarationOf(dash), sha256: digest.sha256, tablet: digest.tablet };
    },
    // `entry` changed by `patch` (a key set to undefined is dropped), with a new decision generation.
    next(entry, patch) {
      const out = { ...entry, ...patch, decision: newDecision() };
      for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
      return out;
    },
  };
}

// The maker's keys, one family, its own strict parser (never handed on to another --authorize family):
//   resume:dashboard-create:<id>/<32 hex>  keep:dashboard-create:<id>/<32 hex>  relinquish:dashboard-create:<id>/<32 hex>
//   relinquish:dashboard-record:<64 hex>
// Answers null when no token is of this family; { error } when one is but the set is not exactly one well-formed key of it; else the key.
const KEY = /^(resume|keep|relinquish):dashboard-create:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{32})$/;
const RECORD_KEY = /^relinquish:dashboard-record:([0-9a-f]{64})$/;
const ours = (t) => /^(resume|keep|relinquish):/i.test(t) || /:dashboard-(create|record):/i.test(t);
function parseDashboardDecision(tokens) {
  const all = (tokens || []).map((t) => String(t).trim()).filter(Boolean);
  const mine = all.filter(ours);
  if (!mine.length) return null;
  const token = mine[0];
  if (mine.length > 1) return { token, error: 'more than one dashboard key was given' };
  if (all.length > 1) return { token, error: 'a dashboard key must be given alone, without other --authorize keys' };
  if (/[*?]/.test(token)) return { token, error: 'a dashboard key names exactly one id; wildcards are not accepted' };
  const m = KEY.exec(token);
  if (m) return { token, action: m[1], id: m[2], decision: m[3] };
  const r = RECORD_KEY.exec(token);
  if (r) return { token, action: 'set-aside', hash: r[1] };
  return { token, error: 'it is not a dashboard key as the build prints it (lower case, exactly as shown)' };
}

const EARLIER = ' An earlier create or publish of this dashboard may still take effect.';
// Which action a held entry admits. `resume` only for a suspended entry; `keep` for a row the build found and cannot prove (or a missing field);
// `relinquish` for anything the build cannot settle on its own.
function admits(entry, action) {
  const reason = entry.held && entry.held.reason;
  // A resume finishes the original create for the spec's changed plain declaration; a dashboard removed from the spec or now declared has none.
  if (action === 'resume') return reason === 'suspended' && HEX64.test(entry.held.detail || '');
  if (action === 'keep') return reason === 'conflict' || reason === 'occupied' || reason === 'missing' || (reason === 'older' && entry.held.detail === 'present');
  return Boolean(reason) || entry.state === 'unknown';
}

// Records one decision and sends nothing. Runs inside the app's build lease (the caller's), on the one record of the environment, app and solution
// of THIS invocation — its file name recomputed here, never taken from the key — so a key can touch no other app's or environment's record.
// Answers { ok, message } — ok false on any refusal.
function applyDashboardDecision({ workspaceDir, environment, appUniqueName, solutionUniqueName, leaseOk = () => false, recordLease } = {}, key) {
  const refuse = (why) => ({ ok: false, message: `--authorize ${key.token} was not used: ${why}. Nothing was recorded or sent.` });
  const unsure = (why) => ({ ok: false, message: `--authorize ${key.token} may or may not have been recorded (${why}). No service writes were made; run the build again without the key to see where it stands.` });
  if (key.error) return refuse(key.error);
  if (!leaseOk()) return refuse("this command does not hold the app's build lease");
  let file;
  try {
    const r = workspaceRoot(workspaceDir);
    file = r && solutionUniqueName ? journalFile(r, environmentFingerprint(environment), lower(appUniqueName), lower(solutionUniqueName)) : null;
  } catch (e) { return refuse((e && e.message) || String(e)); }
  const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
  if (key.action === 'set-aside') {
    let bytes = null;
    try { bytes = file && fs.readFileSync(file); } catch { bytes = null; }
    if (!bytes || digest(bytes) !== key.hash) return refuse('no record of this app in the workspace has those bytes (it may have changed since the key was printed)');
    const aside = `${file}.set-aside-${newDecision()}`;
    try {
      // Under the record's lease, the bytes hashed again: the file set aside is exactly the one the key names.
      const leased = withRecordLease(path.dirname(file), path.basename(file), () => {
        if (digest(fs.readFileSync(file)) !== key.hash) return false;
        fs.renameSync(file, aside);
        return true;
      }, recordLease);
      if (!leased.ok || leased.value !== true) return refuse('the record changed since the key was printed');
    } catch (e) {
      return unsure((e && e.message) || e);
    }
    return { ok: true, message: `Set the unreadable record aside as ${aside}, unchanged. Every protection it held — its dashboards, the ids given up in it and any create or publish an earlier build sent — no longer applies: a later build may create those dashboards again.${EARLIER} Nothing was sent; run the build again.` };
  }
  const journal = file && openDashboardJournal({ workspaceDir, environment, appUniqueName, solutionUniqueName, leaseOk, recordLease });
  const entry = journal && journal.entries().find((e) => e.id === key.id || e.reported === key.id);
  if (!entry || entry.decision !== key.decision) return refuse('no record holds that id and decision (it may have settled, or changed since the key was printed)');
  if (!admits(entry, key.action)) return refuse(`the dashboard "${entry.name}" is ${entry.held ? `held (${entry.held.reason})` : entry.state}, which ${key.action} does not apply to`);
  let next;
  let vetoes = [];
  // A resume is bound to the declaration the hold observed: if the spec changed again since, the next build suspends it anew.
  if (key.action === 'resume') next = journal.next(entry, { held: undefined, decl: entry.held.detail });
  else if (key.action === 'keep') next = journal.next(entry, { held: { reason: 'kept' } });
  else vetoes = [entry.id, entry.reported].filter(Boolean);
  const done = journal.cas(entry.name, entry, next, { vetoes });
  if (!done.ok) return done.uncertain ? unsure(done.why) : { ok: false, message: `--authorize ${key.token} was not recorded: ${done.why}; nothing changed.` };
  const X = `"${entry.name}"`;
  if (key.action === 'resume') return { ok: true, message: `Recorded resume:dashboard-create:${entry.id}: the next build tries again to prove dashboard ${X} (${entry.id}) as it was created, under the spec as it is now.${EARLIER} Nothing was sent; run the build again.` };
  if (key.action === 'keep') return { ok: true, message: `Recorded keep:dashboard-create:${entry.id}: the build now uses ${entry.id} as dashboard ${X} and never creates, publishes or adds another for that name on its own account.${EARLIER} Nothing was sent; run the build again.` };
  return { ok: true, message: `Recorded relinquish:dashboard-create:${vetoes.join(' and ')}: the build will not use, publish or add ${vetoes.length > 1 ? 'those ids' : 'that id'} again, and a later build may create dashboard ${X} if the spec still declares it.${entry.state === 'created' ? '' : ' If the earlier create completes later, a second dashboard with that name may appear.'}${EARLIER} Nothing was sent; run the build again.` };
}

// --clear-workspace (engine/teardown/apply-end.js), checked on the workspace and again on the folder it was moved to: a dashboard record of ANY app
// (a create that may not have settled, a kept or given-up id, or a file this build cannot read) keeps the workspace, since removing it would
// forget a create or publish that may still take effect; so does another app's build lock (`app-build.<sha256>.lock`, app-operation-lease.js),
// as that build may be writing a record into the folder now. The teardown holds exactly one such lock, its own app's.
function assertDashboardRecordsClear(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  const records = names.filter((n) => n.startsWith(PREFIX) && n.endsWith('.json'));
  if (records.length) throw new Error(`the workspace holds the build's dashboard records (${records.join(', ')}); a dashboard create or publish recorded there may still take effect. Run the build of each app in this workspace until it reports nothing held, then clear the workspace`);
  if (names.filter((n) => /^app-build\.[0-9a-f]{64}\.lock$/.test(n)).length > 1) throw new Error('a build of another app holds its lock in the workspace; clear the workspace once it has finished');
}

module.exports = { openDashboardJournal, readJournalFile, journalFile, parseDashboardDecision, applyDashboardDecision, assertDashboardRecordsClear, declarationOf, BOUND, PREFIX, EARLIER };
