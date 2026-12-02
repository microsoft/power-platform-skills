'use strict';
// The one create of an ORDINARY view (lib/sdk-build.js buildArtifact: a spec view without `reconcile: "declared"`) that stopped with its
// outcome unknown, kept so that the maker's deliberate rerun sends that same create once more at the SAME id instead of minting another.
// The SDK keeps the draft at its id (views/<id>.json), but the build finds an ordinary view by its name, and a lookup by name does not
// see a row never published: after a lost answer (502/503/504, a timeout, a dropped connection, a marked loss whose read proved nothing)
// of a create that had applied, the next build drafted a new id and made a second view. This record keeps the address.
// One file per environment, app, solution, table, query type and view name, named by the hash of that tuple (one path, never a listing):
//   ordinary-view-create.<64 hex>.json
//   { "schemaVersion": 1, "environmentFingerprint": "<sha256 of the origin>", "appUniqueName": "contoso_app", "solutionUniqueName": "contososolution",
//     "table": "contoso_project", "queryType": 0, "nameKey": "open projects", "viewId": "<guid>", "definitionSha256": "<64 hex>",
//     "draftSha256": "<64 hex>", "phase": "sent", "revision": "<uuid>" }
// The fingerprints are of what THIS invocation resolved and drafted, never of a later read of an editable file. No body, URL or secret;
// no ownership or delete authority (teardown stays solution-membership based and never reads it).
// "sent": written and read back before the stop promises a rerun (else the stop says not to rerun). The next build reads the one path
// before it accepts a name hit or mints; with no file it does what it did before. With one, it stops (creating nothing) unless definition
// and name lookup agree, then sends the kept draft through the SDK's prepared push (an absent row is created at the id; a present one
// meets the platform's 412 and is taken only when the SDK's exact judge proves it), or, for a clean synced copy at the id (a create that
// landed whose confirmation was not saved), proves the row by reads alone (lib/ordinary-view-proof.js). Never retired by absence.
// "proved": done, possibly unpublished. A name hit at that id retires it; on a name miss only the organisation's "Does Not Exist" from
// BOTH the saved and the published layer retires it (the view is then created afresh); any other answer stops the build. Every change
// is made under the record's lease, against the record as it is then.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { sha256 } = require('../../engine/support/hash.js');
const { canonicalJson, normalizeGuid } = require('../../engine/contract/canonical.js');
const { writeFileAtomic } = require('./apply-snapshot-store.js');
const { environmentFingerprint, workspaceRoot } = require('./page-ownership-records.js');
const { withRecordLease } = require('./record-lease.js');
const outcome = require('./push-outcome.js');

const PREFIX = 'ordinary-view-create.';
const RECORD_FILE = /^ordinary-view-create\.[0-9a-f]{64}\.json$/;
const SCHEMA_VERSION = 1;
// savedquery.querytype 0 is the main application view, the only kind an ordinary spec view is created as.
// See https://learn.microsoft.com/power-apps/developer/model-driven-apps/customize-entity-views#types-of-views
const ORDINARY_QUERY_TYPE = 0;
// A record is a dozen short fields; a file much larger is not one of these.
const MAX_BYTES = 16 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;
const FIELDS = ['appUniqueName', 'definitionSha256', 'draftSha256', 'environmentFingerprint', 'nameKey', 'phase', 'queryType', 'revision', 'schemaVersion', 'solutionUniqueName', 'table', 'viewId'];
const SCOPE_TEXT = ['environmentFingerprint', 'appUniqueName', 'solutionUniqueName', 'table', 'nameKey'];

const lower = (value) => String(value == null ? '' : value).toLowerCase();
const fingerprintOf = (value) => sha256(canonicalJson(value));
// Dataverse compares view names case-insensitively; surrounding blanks never make two names differ for a maker.
const nameKeyOf = (name) => lower(name).trim();
// JSON of a fixed-order array is an unambiguous encoding of the tuple: no separator inside a value can make two tuples collide.
const fileOf = (s) => `${PREFIX}${sha256(JSON.stringify([s.environmentFingerprint, s.appUniqueName, s.solutionUniqueName, s.table, s.queryType, s.nameKey]))}.json`;

// The record's scope for `def` in this build — or null when there is no workspace to keep one in (an SDK-only caller, which keeps the
// plain stop of lib/push-outcome.js and is promised nothing).
function scopeOf(dir, env, app, solution, def) {
  if (!dir) return null;
  const scope = { environmentFingerprint: environmentFingerprint(env), appUniqueName: lower(app), solutionUniqueName: lower(solution),
    table: lower(def.entityLogicalName), queryType: ORDINARY_QUERY_TYPE, nameKey: nameKeyOf(def.name) };
  return { dir, file: fileOf(scope), scope };
}

// The record named `name` in `root`, or null when there is none. A plain, unlinked file of a sane size holding exactly the fields this
// module writes, for the scope its name hashes, or it throws: a record that cannot be trusted is never read as "none", which would mint a
// second view, nor as finished, which would let --clear-workspace drop a create still owed. Links are never followed.
function readAt(root, name) {
  const file = path.join(root, name);
  let stat;
  try { stat = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (!stat.isFile() || stat.nlink > 1 || stat.size > MAX_BYTES) throw new Error(`${file} is not a plain file of a view create record`);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const valid = record && typeof record === 'object' && !Array.isArray(record) && canonicalJson(Object.keys(record).sort()) === canonicalJson(FIELDS)
    && record.schemaVersion === SCHEMA_VERSION && record.queryType === ORDINARY_QUERY_TYPE && SCOPE_TEXT.every((k) => typeof record[k] === 'string' && record[k] !== '')
    && typeof record.viewId === 'string' && normalizeGuid(record.viewId) === record.viewId && HEX64.test(record.definitionSha256) && HEX64.test(record.draftSha256)
    && (record.phase === 'sent' || record.phase === 'proved') && typeof record.revision === 'string' && record.revision.length > 0 && fileOf(record) === name;
  if (!valid) throw new Error(`${file} is not a view create record this build can read`);
  return record;
}

// Run `change(current)` under the record's lease against the record as it is now, and make what it answers so (null: nothing to change,
// false: remove), read back. Throws when the lease is not taken, `change` refuses, or the result is not on disk as asked: a caller never
// takes a failed change for a made one.
function underLease(at, change) {
  const root = workspaceRoot(at.dir, true);
  const leased = withRecordLease(root, at.file, () => {
    const next = change(readAt(root, at.file));
    const file = path.join(root, at.file);
    if (next === null) return;
    if (next === false) fs.unlinkSync(file);
    else writeFileAtomic(file, `${JSON.stringify(next)}\n`);
    if (canonicalJson(readAt(root, at.file)) !== canonicalJson(next || null)) throw new Error('it did not read back as it was written');
  });
  if (!leased.ok) throw new Error(leased.reason);
}

// The store half, by workspace and record file name (the `stores.viewContinuations` writer port, engine/ports/writer.js, is these three
// functions on the local route, looked up at each call: lib/sdk-build.js nodeWriterPorts):
//   readRecord(dir, file)            the record, or null when the workspace or the file is not there; throws for one it cannot trust
//   changeRecord(dir, file, change)  underLease above
//   holdsDraftFile(dir, id)          whether the workspace holds a plain file views/<id>.json; a folder it cannot read holds none
function readRecord(dir, file) {
  const root = workspaceRoot(dir);
  return root ? readAt(root, file) : null;
}

function changeRecord(dir, file, change) {
  underLease({ dir, file }, change);
}

function holdsDraftFile(dir, id) {
  try { return fs.lstatSync(path.join(workspaceRoot(dir), 'views', `${id}.json`)).isFile(); } catch { return false; /* not there */ }
}

// The kept draft, still the never-pushed draft fingerprinted here (one root "added" entry, prepared as a create); one re-drafted or
// edited is not. A create is told by the prepared `kind`, not by a null `version`: PushPreparation.version is opaque for every kind
// but a command bar, and an update may carry none, so it is not compared here.
function isKeptDraft(diff, prep, id, draftSha256) {
  const changes = diff && Array.isArray(diff.changes) ? diff.changes : null;
  return Boolean(changes) && changes.length === 1 && changes[0].pointer === '' && changes[0].type === 'added'
    && fingerprintOf(changes[0].newValue) === draftSha256 && prep && prep.kind === 'create' && normalizeGuid(prep.id) === id;
}

// One layer of the row at `id`, by its id through the build's client (a non-2xx is { status, headers, body }; it throws on no answer):
//   GET <env>/api/data/v9.2/savedqueries(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid   the saved layer
//   GET <env>/api/data/v9.2/savedqueries(<id>)?$select=savedqueryid                                               the published layer
//   200 { "savedqueryid": "<id>", … }   |   404 { "error": { "code": "0x80040217", "message": "savedquery With Id = <id> Does Not Exist" } }
// 'present' for a row naming that id, 'absent' only for that code ("error" or "Error"); any other answer is the reason it is neither.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
async function layerOf(client, url, id) {
  let res;
  try { res = await client.get(url); } catch (error) { return `the read of that ID got no answer (${(error && error.message) || error})`; }
  let body = res && res.body;
  if (typeof body === 'string') { try { body = body ? JSON.parse(body) : null; } catch { body = null; } }
  const status = res && res.status;
  const error = body && typeof body === 'object' ? body.error || body.Error : null;
  if (status >= 200 && status < 300 && body && typeof body === 'object' && normalizeGuid(String(body.savedqueryid || '')) === id) return 'present';
  if (status === 404 && error && String(error.code).toLowerCase() === '0x80040217') return 'absent';
  return `the read of that ID answered HTTP ${status}${error && typeof error.message === 'string' ? ` (${error.message})` : ' with no row the build can read'}`;
}

// One build's continuation (`prove`: lib/ordinary-view-proof.js, handed in so this module stays cold). lib/sdk-build.js calls, for an
// ordinary view, resolve() where it looked the view up by name, kept()/drafted() where it drafted it, push()/lost() where it pushed it.
function forBuild({ dir, env, app, solution, sdk, prove }) {
  const states = new WeakMap();

  // With no record, `lookup`'s own promise (a healthy miss adds no request, write or turn); otherwise the id to reconcile, or null (the
  // kept create is sent below, or the view is created afresh once its proved record is retired).
  function resolve(def, lookup) {
    const at = scopeOf(dir, env, app, solution, def);
    if (!at) return lookup();
    at.definitionSha256 = fingerprintOf(def);
    try { at.kept = readRecord(dir, at.file); } catch (error) {
      throw outcome.viewContinuationRefused(def.name, null, `its record of that create cannot be read (${error.message})`, error);
    }
    states.set(def, at);
    return at.kept ? resolveKept(def, at, lookup) : lookup();
  }

  async function resolveKept(def, at, lookup) {
    const id = at.kept.viewId;
    const found = normalizeGuid(await lookup());
    // Another row claiming the name: which of the two is the stopped create cannot be told here, and neither may be overwritten.
    if (found && found !== id) throw outcome.viewContinuationRefused(def.name, id, `another view named '${def.name}' exists at ${found}`);
    if (at.kept.phase === 'sent') {
      // A name hit at the same id is not proof of the stopped write: the kept create is still sent, and the SDK's 412 judge decides.
      if (at.kept.definitionSha256 !== at.definitionSha256) throw outcome.viewContinuationRefused(def.name, id, 'the view definition changed since that run');
      return null;
    }
    if (!found) {
      const unconfirmed = (reason) => outcome.viewUnconfirmed(def.name, id, reason);
      const client = sdk && sdk.dataverse && sdk.dataverse.httpClient;
      if (!client || typeof client.get !== 'function') throw unconfirmed('the build has no client to read that ID with');
      const base = `${String(env).replace(/\/+$/, '')}/api/data/v9.2/savedqueries(${id})`;
      const saved = await layerOf(client, `${base}/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid`, id);
      // Saved, not (yet) published: the view the name cannot see. It is reconciled at its id, and the record kept until the name finds it.
      if (saved === 'present') return id;
      if (saved !== 'absent') throw unconfirmed(saved);
      const published = await layerOf(client, `${base}?$select=savedqueryid`, id);
      if (published !== 'absent') throw unconfirmed(published === 'present' ? 'the saved layer answered "Does Not Exist" but the published layer still holds the row' : published);
    }
    // Found at its id, or gone from both layers: done. Removed only as this build read it; a removal not made stops, never mints.
    const { phase, revision } = at.kept;
    try {
      changeRecord(at.dir, at.file, (now) => {
        if (!now || now.viewId !== id || now.phase !== phase || now.revision !== revision) throw new Error('another build changed it meanwhile');
        return false;
      });
    } catch (error) {
      throw outcome.viewContinuationRefused(def.name, id, `its record of that create could not be retired (${error.message})`, error);
    }
    at.kept = null;
    return found ? id : null;
  }

  // Where the build drafted the view: the id of the kept create, which is sent instead of a new draft, or null.
  const keptId = (def) => { const at = states.get(def); return at && at.kept && at.kept.phase === 'sent' ? { id: at.kept.viewId } : null; };
  // What createArtifact returned, fingerprinted as this invocation drafted it.
  const drafted = (def, made) => { const at = states.get(def); if (at && !at.kept) at.draftSha256 = fingerprintOf(made); return made; };
  // What the workspace holds at the id. A listed view whose file is gone, with no synced baseline to differ from, diffs empty, which
  // readLocalCreateState reads as "synced, unchanged": the file itself decides.
  const localOf = async (id) => {
    const state = await require('../../engine/managed/creates-local.js').readLocalCreateState(sdk, 'view', id); // only a reopened create reads it
    const file = holdsDraftFile(dir, id);
    return state.state === 'synced' && !file ? { state: 'gone' } : state;
  };

  // The push of an ordinary create: the kept create when a record is held, otherwise the SDK's own promise, unwrapped — a healthy
  // push then costs no promise turn, so the build's writes keep the order its recordings hold. A failure is answered by lost() below.
  function push(def, send, what) {
    const at = what.type === 'view' ? states.get(def) : null;
    return at && at.kept ? sendKept(def, at, what) : send();
  }

  // The error for a failed push. A form or a view with no workspace keeps lib/push-outcome.js's rule; the kept create said its own.
  function lost(def, error, what) {
    const at = what.type === 'view' ? states.get(def) : null;
    if (!at) return outcome.unansweredCreateHalt(error, what) || error;
    const answer = at.kept ? null : outcome.lostViewAnswer(error);
    if (!answer) return error;
    const id = normalizeGuid(what.id);
    const record = { schemaVersion: SCHEMA_VERSION, ...at.scope, viewId: id, definitionSha256: at.definitionSha256, draftSha256: at.draftSha256, phase: 'sent', revision: randomUUID() };
    // Insert, or find this very create already recorded; a record of another id is never replaced (the stop then promises nothing).
    let kept = false;
    if (id && HEX64.test(String(at.draftSha256))) {
      try {
        changeRecord(at.dir, at.file, (now) => {
          if (!now) return record;
          if (now.viewId !== id || now.draftSha256 !== at.draftSha256 || now.definitionSha256 !== at.definitionSha256) throw new Error('another create is recorded');
          return null;
        });
        kept = true;
      } catch { /* the stop then says the id could not be recorded */ }
    }
    return kept ? outcome.viewRerunHalt(what.name, id, answer, error) : outcome.viewUnrecordedHalt(what.id, error);
  }

  // The kept create once a definition and name agree. What the workspace holds at the id decides how it is continued: the kept draft is
  // sent; a clean, synced copy (the create landed, its confirmation was not saved) is proved by reads alone; anything else stops.
  async function sendKept(def, at, what) {
    const { viewId: id, revision } = at.kept;
    const unconfirmed = (reason, cause) => outcome.viewUnconfirmed(def.name, id, reason, cause);
    const local = await localOf(id).catch((error) => { throw unconfirmed(`the local copy views/${id}.json cannot be read (${error.message})`, error); });
    if (local.state === 'synced' && !local.dirty) return confirm(def, at);
    if (local.state === 'synced') throw unconfirmed(`the local copy views/${id}.json holds edits the environment has not seen (${local.changes.map((c) => c.pointer).filter(Boolean).slice(0, 4).join(', ') || 'marked as edited'})`);
    if (local.state === 'orphaned') throw unconfirmed(`the local copy views/${id}.json is missing (${local.why})`);
    if (local.state !== 'pending') throw outcome.viewContinuationRefused(def.name, id, `the draft it kept at that ID is missing, changed or already sent (views/${id}.json is missing)`);
    let prep;
    try {
      // Prepared FIRST, then compared: the prepared push refuses to send when the local copy changed after it was prepared
      // (PUSH_PREPARATION_STALE), so what the comparison saw is exactly what is sent.
      prep = await sdk.preparePush('view', id);
      if (!isKeptDraft(await sdk.diffArtifact('view', id), prep, id, at.kept.draftSha256)) throw new Error('it is not the draft that run kept');
    } catch (error) {
      throw outcome.viewContinuationRefused(def.name, id, `the draft it kept at that ID is missing, changed or already sent (${error.message})`, error);
    }
    let result;
    try {
      result = await sdk.pushPrepared(prep);
    } catch (error) {
      const answer = outcome.lostViewAnswer(error);
      throw answer ? outcome.viewRerunHalt(what.name, id, answer, error) : error;
    }
    if (outcome.pushFailed(result)) {
      const why = (result.error && result.error.message) || 'the push was refused';
      throw outcome.viewContinuationRefused(def.name, id, `the row at that ID is not the view that run sent (${why}); it was not bound, added to the solution or published`, result.error);
    }
    markProved(def, at, revision);
    return result;
  }

  // The row at the id proved by the SDK's create judge over a private copy, the workspace's copy checked again after it. Nothing for the
  // view is written: a push answered `{ id }` with no `saved` leaves the build only its membership and publication.
  async function confirm(def, at) {
    const { viewId: id, revision, draftSha256 } = at.kept;
    const why = await prove({ client: sdk && sdk.dataverse && sdk.dataverse.httpClient, env, def, id, draftSha256 });
    if (why) throw outcome.viewUnconfirmed(def.name, id, why);
    const local = await localOf(id).catch(() => null);
    if (!local || local.state !== 'synced' || local.dirty) throw outcome.viewUnconfirmed(def.name, id, `the local copy views/${id}.json changed while the build checked it`);
    markProved(def, at, revision);
    return { type: 'view', id };
  }

  // The kept create, done: recorded as proved before the build continues, or the build stops without retrying (the next run checks again).
  function markProved(def, at, revision) {
    try {
      changeRecord(at.dir, at.file, (now) => {
        if (!now || now.revision !== revision || now.phase !== 'sent') throw new Error('the record changed');
        return { ...now, phase: 'proved', revision: randomUUID() };
      });
    } catch (error) {
      throw outcome.viewProofUnsaved(def.name, at.kept.viewId, error);
    }
  }

  return { resolve, kept: keptId, drafted, push, lost };
}

// --clear-workspace, on the workspace and on the folder it was moved to. A proved record of any scope is disposable (a later build reads
// the id itself). A create still owed keeps the workspace, as removing it makes the next build create a second view; so does a record
// this cannot read, and any other file of that name (a lock or a write in flight: a build may be deciding one now).
function assertClear(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  const owed = [];
  for (const name of names.filter((n) => n.startsWith(PREFIX)).sort()) {
    if (!RECORD_FILE.test(name)) throw new Error(`a build may be writing a view create record (${name}); once no build is using this workspace, clear it again`);
    let record;
    try { record = readAt(dir, name); } catch (error) { throw new Error(`the workspace holds a view create record this build cannot read (${name}: ${error.message}); it is kept, as removing it may make the next build create a second view`); }
    if (record && record.phase === 'sent') owed.push(record.viewId);
  }
  if (owed.length) throw new Error(`the workspace holds a view create still owed at ${owed.join(', ')}; run the build again to finish that view at that ID, then clear the workspace`);
}

module.exports = { forBuild, assertClear, PREFIX, readRecord, changeRecord, holdsDraftFile };
