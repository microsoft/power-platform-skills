'use strict';
// The workspace's other record files as journal families (engine/ports/journal.js), for the Node files adapter
// (lib/journal-node-files.js createNodeFilesJournal). Nothing in the build uses them: they exist so that tests can hold
// each family's bytes to the bytes its legacy writer writes and its legacy reader accepts, before any caller moves.
//
// A family is a file name and a codec. Each codec here writes exactly the text its legacy writer writes, and reads what
// its legacy reader reads, from the text alone. Where the legacy module keeps that rule in a function that also touches
// the disk (and so cannot be called on text), the rule is restated here and pinned to the legacy module by
// scripts/tests/journal-node-families.test.js; moving a family behind the port for real should first extract the pure
// parse and serialize from the legacy module, as lib/web-resource-records.js already does, so there is one copy.
//
// A scope is a string (the port's), so each family's scope is the JSON array of what names its file; the helpers
// below build it. What the legacy reader does that a codec cannot (read a cell as "nothing" because another app's
// record is in it, enumerate a folder, swallow an unreadable cache) is listed in the test file as a difference.

const { sha256 } = require('./hash.js');
const { environmentFingerprint } = require('./page-ownership-records.js');
const { dashboardNameKey, migrateAppSpec } = require('./app-spec.js');
const managedBindings = require('./managed-bindings.js');
const { TURN_RECORD_FORMAT, normalizeTurnId, validateTurnRecord, incompleteRecord } = require('./page-turn-intent.js');
const { JOURNAL_VERSION_UNKNOWN, journalError } = require('../../engine/ports/journal.js');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const lower = (value) => String(value == null ? '' : value).toLowerCase();
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const unknownVersion = (what, scope, version) => journalError(JOURNAL_VERSION_UNKNOWN, `the ${what} record of ${scope} has version ${JSON.stringify(version)}, which this build does not know`);
const scopeOf = (...parts) => JSON.stringify(parts);
const partsOf = (scope) => JSON.parse(scope);

// --- dashboard-creation.<sha256 of [fingerprint, app, solution]>.json (lib/dashboard-creation-records.js) ---------------
// Value: the entries [{ name, id, reportedId? }]; an empty list removes the file, as the legacy writer does.
const dashboardCreationScope = (environment, appUniqueName, solutionUniqueName) => scopeOf(environment, appUniqueName, solutionUniqueName);
function dashboardIdentity(scope) {
  const [environment, app, solution] = partsOf(scope);
  return { fingerprint: environmentFingerprint(environment), app: lower(app), solution: lower(solution) };
}
function dashboardIdOf(value) {
  const id = lower(value).trim().replace(/^\{|\}$/g, '');
  return GUID.test(id) ? id : null;
}
const dashboardCreationFamily = Object.freeze({
  fileName(scope) {
    const { fingerprint, app, solution } = dashboardIdentity(scope);
    return `dashboard-creation.${sha256(JSON.stringify([fingerprint, app, solution]))}.json`;
  },
  codec: Object.freeze({
    maxBytes: 1 << 20,
    encode(scope, entries) {
      const list = [...(entries || [])];
      if (!list.length) return null;
      const { fingerprint, app, solution } = dashboardIdentity(scope);
      // A null-prototype object, as the legacy writer builds it, so a dashboard named `__proto__` is an own key.
      const dashboards = Object.create(null);
      const keyed = list.map((e) => [dashboardNameKey(e.name), e]).sort(([a], [b]) => byText(a, b));
      for (const [, { name, id, reportedId }] of keyed) dashboards[name] = { id, ...(reportedId ? { reportedId } : {}) };
      return `${JSON.stringify({ schemaVersion: 1, environmentFingerprint: fingerprint, appUniqueName: app, solutionUniqueName: solution, dashboards })}\n`;
    },
    decode(scope, text) {
      const { fingerprint, app, solution } = dashboardIdentity(scope);
      const record = JSON.parse(text);
      if (isObject(record) && record.schemaVersion !== 1) throw unknownVersion('dashboard creation', scope, record.schemaVersion);
      if (!isObject(record) || record.environmentFingerprint !== fingerprint || record.appUniqueName !== app || record.solutionUniqueName !== solution || !isObject(record.dashboards)) {
        throw new Error(`the dashboard creation record of ${scope} is not one this build can read`);
      }
      const seen = new Set();
      const out = [];
      for (const [name, entry] of Object.entries(record.dashboards)) {
        const key = dashboardNameKey(name);
        const shaped = isObject(entry) && Object.keys(entry).every((k) => k === 'id' || k === 'reportedId');
        const id = shaped ? dashboardIdOf(entry.id) : null;
        const reportedId = shaped && entry.reportedId !== undefined ? dashboardIdOf(entry.reportedId) : undefined;
        if (!key || !id || reportedId === null || reportedId === id || seen.has(key)) throw new Error(`the dashboard creation record of ${scope} holds an entry this build does not write (dashboard '${name}')`);
        seen.add(key);
        out.push({ name, id, ...(reportedId ? { reportedId } : {}) });
      }
      return out;
    },
  }),
});

// --- page-ownership.<kind>.<sha256 of the identity>.json (lib/page-ownership-records.js) ------------------------------
// One immutable file per identity: the scope is the whole identity, the value `{ name }` (the name a pending create
// sent is part of its identity, so its value is the same name). Begin is the legacy save (an existing record is
// answered); release is the legacy consume.
const KINDS = ['created', 'teardown', 'pending'];
function pageOwnershipScope({ kind, environment, appUniqueName, key, pageId, name, sourceSha256 }) {
  return scopeOf(kind, environment, appUniqueName, key || null, pageId, ...(kind === 'pending' ? [name, sourceSha256] : []));
}
function pageOwnershipIdentity(scope) {
  const [kind, environment, app, key, pageId, name, sourceSha256] = partsOf(scope);
  if (!KINDS.includes(kind)) throw new TypeError(`a page-ownership scope has no kind ${JSON.stringify(kind)}`);
  return { kind, fingerprint: environmentFingerprint(environment), app: lower(app), key: key || null, pageId: lower(pageId), name, sourceSha256 };
}
function pageOwnershipFile(r) {
  const identity = [r.environmentFingerprint, r.appUniqueName, r.key, r.pageId, ...(r.kind === 'pending' ? [r.name, r.sourceSha256] : [])];
  return `page-ownership.${r.kind}.${sha256(JSON.stringify(identity))}.json`;
}
const nonempty = (v) => typeof v === 'string' && v.trim() !== '';
// The legacy validRecord, which is not exported: the shape of version 2, the only version the legacy reader reads.
function validPageOwnership(r) {
  return isObject(r) && r.schemaVersion === 2 && HASH.test(r.environmentFingerprint)
    && KINDS.includes(r.kind)
    && Object.keys(r).length === (r.kind === 'pending' ? 8 : 7)
    && (r.kind !== 'pending' || (typeof r.sourceSha256 === 'string' && HASH.test(r.sourceSha256)))
    && nonempty(r.appUniqueName) && r.appUniqueName === r.appUniqueName.toLowerCase()
    && nonempty(r.pageId) && GUID.test(r.pageId) && nonempty(r.name)
    && (nonempty(r.key) || (r.kind === 'teardown' && r.key === null));
}
const pageOwnershipFamily = Object.freeze({
  fileName(scope) {
    const id = pageOwnershipIdentity(scope);
    return pageOwnershipFile({ kind: id.kind, environmentFingerprint: id.fingerprint, appUniqueName: id.app, key: id.key, pageId: id.pageId, name: id.name, sourceSha256: id.sourceSha256 });
  },
  codec: Object.freeze({
    // The legacy reader has no size limit; a record is a handful of short fields.
    maxBytes: 64 * 1024,
    encode(scope, value) {
      if (value == null) return null;
      const id = pageOwnershipIdentity(scope);
      const name = id.kind === 'pending' ? id.name : value.name;
      // The legacy writer's field order (saveRecord), so the bytes are the same.
      const r = { schemaVersion: 2, kind: id.kind, appUniqueName: id.app, key: id.key, pageId: id.pageId, name, environmentFingerprint: id.fingerprint, ...(id.kind === 'pending' ? { sourceSha256: id.sourceSha256 } : {}) };
      if (!validPageOwnership(r) || (id.kind === 'pending' && value.name !== undefined && value.name !== name)) throw new TypeError(`a page-ownership record of ${scope} needs an app, a page key, a page GUID and a name`);
      return `${JSON.stringify(r)}\n`;
    },
    decode(scope, text) {
      const r = JSON.parse(text);
      if (isObject(r) && r.schemaVersion !== 2) throw unknownVersion('page-ownership', scope, r.schemaVersion);
      if (!validPageOwnership(r) || pageOwnershipFile(r) !== pageOwnershipFamily.fileName(scope)) throw new Error(`the page-ownership record of ${scope} is malformed or names another identity`);
      return r;
    },
  }),
});

// --- page-published.<sha256 of [fingerprint, app]>.json (lib/page-publish-records.js) ---------------------------------
// Value: Map<page id, { fingerprint, files: Map<row id, version> | null }>, as the legacy reader answers it. Written
// in version 3; versions 1 and 2 are read as entries with no files.
const VERSION = /^[0-9]{1,19}$/;
const pagePublishedScope = (environment, appUniqueName) => scopeOf(environment, appUniqueName);
function publishedIdentity(scope) {
  const [environment, app] = partsOf(scope);
  return { fingerprint: environmentFingerprint(environment), app: lower(app) };
}
function filesOf(value) {
  if (!isObject(value)) return null;
  const entries = Object.entries(value);
  if (!entries.length) return null;
  const files = new Map();
  for (const [id, version] of entries) {
    if (!GUID.test(id) || typeof version !== 'string' || !VERSION.test(version)) return null;
    files.set(id, version);
  }
  return files;
}
const pagePublishedFamily = Object.freeze({
  fileName(scope) {
    const { fingerprint, app } = publishedIdentity(scope);
    return `page-published.${sha256(JSON.stringify([fingerprint, app]))}.json`;
  },
  codec: Object.freeze({
    maxBytes: 1 << 20,
    encode(scope, published) {
      const { fingerprint, app } = publishedIdentity(scope);
      const pages = {};
      for (const [id, entry] of [...(published || new Map())].sort(([a], [b]) => byText(a, b))) {
        if (!GUID.test(id) || !entry || !HASH.test(entry.fingerprint)) continue;
        const files = entry.files instanceof Map ? entry.files : (entry.files ? new Map(Object.entries(entry.files)) : null);
        const recorded = files ? filesOf(Object.fromEntries([...files].sort(([a], [b]) => byText(a, b)))) : null;
        pages[id] = { fingerprint: entry.fingerprint, ...(recorded ? { files: Object.fromEntries(recorded) } : {}) };
      }
      return `${JSON.stringify({ schemaVersion: 3, environmentFingerprint: fingerprint, appUniqueName: app, pages })}\n`;
    },
    decode(scope, text) {
      const { fingerprint, app } = publishedIdentity(scope);
      const record = JSON.parse(text);
      if (isObject(record) && ![1, 2, 3].includes(record.schemaVersion)) throw unknownVersion('page-published', scope, record.schemaVersion);
      if (!isObject(record) || record.environmentFingerprint !== fingerprint || record.appUniqueName !== app || !isObject(record.pages)) {
        throw new Error(`the page-published record of ${scope} is not one this build can read`);
      }
      const known = new Map();
      for (const [id, entry] of Object.entries(record.pages)) {
        if (!GUID.test(id)) continue;
        if (record.schemaVersion === 1) {
          if (typeof entry === 'string' && HASH.test(entry)) known.set(id, { fingerprint: entry, files: null });
        } else if (isObject(entry) && typeof entry.fingerprint === 'string' && HASH.test(entry.fingerprint)) {
          known.set(id, { fingerprint: entry.fingerprint, files: record.schemaVersion === 3 ? filesOf(entry.files) : null });
        }
      }
      return known;
    },
  }),
});

// --- managed-bindings.<sha256 of [fingerprint, app, solution]>.json (lib/managed-bindings.js) -------------------------
// Value: the envelope. Decode answers what the store's own reader answers: `{ envelope, invalidGroups }`. The store's
// rules above the bytes (its revision counter, the schema upgrade, the capacity reservations, the read-back compare)
// stay in the store; this family is only its cell.
const managedBindingsScope = (environment, appUniqueName, solutionUniqueName) => scopeOf(environment, appUniqueName, solutionUniqueName);
function managedExpect(scope) {
  const [environment, appUniqueName, solutionUniqueName] = partsOf(scope);
  // As the store's resolveContext: the file name lower-cases the names, the envelope keeps them as given.
  return { environmentFingerprint: environmentFingerprint(environment), appUniqueName, solutionUniqueName };
}
const managedBindingsFamily = Object.freeze({
  fileName(scope) {
    const expect = managedExpect(scope);
    return managedBindings.storeFileName(expect.environmentFingerprint, expect.appUniqueName, expect.solutionUniqueName);
  },
  codec: Object.freeze({
    maxBytes: managedBindings.MAX_BYTES,
    encode: (scope, envelope) => (envelope == null ? null : `${JSON.stringify(envelope, null, 2)}\n`),
    decode(scope, text) {
      let version;
      try { version = JSON.parse(String(text).replace(/^\uFEFF/, '')).schemaVersion; } catch { version = undefined; }
      if (version !== undefined && version !== 1 && version !== managedBindings.SCHEMA_VERSION_ROWS) throw unknownVersion('managed binding', scope, version);
      return managedBindings.parseEnvelope(text, managedExpect(scope));
    },
  }),
});

// --- last-applied.json (lib/deployed-baseline.js) ---------------------------------------------------------------------
// ONE file per workspace, whatever the app and environment: the scope [environment, app] is stamped inside it, not in
// its name. Value: the snapshot as the legacy writer builds it; decode answers it migrated (as readBaseline does), or
// null when the file holds another app's or environment's snapshot — a cell the port sees as present.
const lastAppliedScope = (environment, appUniqueName) => scopeOf(environment, appUniqueName);
const lastAppliedFamily = Object.freeze({
  fileName: () => 'last-applied.json',
  codec: Object.freeze({
    // The legacy reader has no size limit. An App Spec is far smaller than this.
    maxBytes: 32 * (1 << 20),
    encode: (scope, snapshot) => (snapshot == null ? null : JSON.stringify(snapshot)),
    decode(scope, text) {
      const [environment, app] = partsOf(scope);
      const snapshot = JSON.parse(text);
      if (!isObject(snapshot)) throw new Error(`the last-applied record of ${scope} is not an object`);
      if (!environment || snapshot.__environment !== environment) return null;
      const stamped = typeof snapshot.__appUniqueName === 'string' ? snapshot.__appUniqueName.toLowerCase() : '';
      if (!app || stamped !== lower(app)) return null;
      try { return migrateAppSpec(snapshot); } catch (e) { throw journalError(JOURNAL_VERSION_UNKNOWN, `the last-applied record of ${scope} cannot be read as an App Spec (${e.message})`, { cause: e }); }
    },
  }),
});

// --- turns/<turn id>.json (lib/page-turn-store.js) --------------------------------------------------------------------
// The adapter's workspace is the turns folder itself. Value: the turn record; decode holds it to the closed shape of
// the current format, as the store's get does.
const pageTurnFamily = Object.freeze({
  fileName(turnId) {
    const id = normalizeTurnId(turnId);
    if (id === undefined) throw new TypeError('a turn record needs a turn id');
    return `${id}.json`;
  },
  codec: Object.freeze({
    // The legacy reader has no size limit; a turn record is nine short fields.
    maxBytes: 64 * 1024,
    encode: (turnId, record) => (record == null ? null : `${JSON.stringify(validateTurnRecord(record, normalizeTurnId(turnId)), null, 2)}\n`),
    decode(turnId, text) {
      const id = normalizeTurnId(turnId);
      let record;
      try { record = JSON.parse(text); } catch { throw incompleteRecord(id, 'it is not valid JSON'); }
      if (isObject(record) && record.formatVersion !== TURN_RECORD_FORMAT) throw unknownVersion('page turn', turnId, record.formatVersion);
      return validateTurnRecord(record, id);
    },
  }),
});

module.exports = {
  dashboardCreationScope, dashboardCreationFamily,
  pageOwnershipScope, pageOwnershipFamily,
  pagePublishedScope, pagePublishedFamily,
  managedBindingsScope, managedBindingsFamily,
  lastAppliedScope, lastAppliedFamily,
  pageTurnFamily,
};
