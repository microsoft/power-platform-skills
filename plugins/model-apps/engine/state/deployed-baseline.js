'use strict';
// `<workspace>/last-applied.json`: the App Spec as last applied to - or downloaded from - ONE app in
// ONE environment.
//
// Two readers use it:
//   * the dry run's advisory "phases changed since the last apply" diff (build-model-app.js), and
//   * the sitemap rewrite's baseline (AB#6726727): a nav entry the spec has not changed since this
//     snapshot, but the environment has, is kept rather than reverted (sitemap-merge.js).
// The second is only sound against the app and environment the snapshot describes. The same spec
// folder can be pointed at another environment, where "live differs from the snapshot" says nothing
// about who changed what, so the snapshot records both and a baseline is returned only on an exact
// match. A snapshot written before these stamps existed is not a baseline for the same reason.
//
// Written after a successful full apply and by download, whose output IS the deployed state. Nothing
// here may fail a build or a download: without a baseline the spec wins, and the build says so.
//
// The snapshot is stored as schemaVersion 2 (migrateAppSpec), the shape every loaded spec has, so a
// page is always referenced by its key. Beside it, `__deployedIds` records the id each dashboard (by
// name) and page (by key) has in THIS environment, which the sitemap baseline lines entries up by
// (chromeByTargetKey, sitemap-merge.js), and the id of each view and form. By these a view, a form or a dashboard is found again whose
// name was changed in another language than the one it is looked up in (recordedFor, features/stored-texts.js). The spec's own `dashboardId` / `pageId` cannot serve: a spec
// downloaded from one environment keeps that environment's ids when it is built into another, where
// the build falls back to the name and resolves different ones.

const { migrateAppSpec, formIdentityKey, dashboardNameKey } = require('../contract/app-spec.js');
const { ownValue } = require('../support/own-keys.js');

// The baseline's reads and its one atomic write go through a `files` port (path math, the app folder's confined source read, the
// atomic write), the text it writes is scrubbed through the host's `redact.text` first, and a page source's hash is the host's
// `contentHashes` (annotateContentHashes, recordedContentSha: host/content-hash.js on Node, which reads and hashes the sources through
// Node today and is not yet split); scripts/host/deployed-baseline.js binds them to Node's, so every caller keeps the API it had. What
// does no I/O - deployedIdsFor and the stamps - is plain.

const FILE = 'last-applied.json';
// Stored beside the spec's own top-level keys. phase-diff.js compares only its per-phase slices, so
// no stamp can make the advisory diff report a change.
const ENVIRONMENT_KEY = '__environment';
const APP_KEY = '__appUniqueName';
const IDS_KEY = '__deployedIds';
const FORM_DESCRIPTIONS = '__appliedFormDescriptions';
// A view and a form as the build's `created.views` and `created.formIds` key them.
const VIEW_KEY = (v) => `${String(v.entity).toLowerCase()}|${v.name}`;

// This evidence rides on the successful build result without becoming part of its JSON output.
function noteFormDescription(created, id, text) {
  if (!Object.hasOwn(created, FORM_DESCRIPTIONS)) Object.defineProperty(created, FORM_DESCRIPTIONS, { value: Object.create(null) });
  created[FORM_DESCRIPTIONS][id] = typeof text === 'string' && text.trim() ? text : null;
}

function baselinePath(workspaceDir, { files }) {
  return files.join(workspaceDir, FILE);
}

/**
 * A `readFile(relPath)` for annotateContentHashes, confined to `appDir`: a page codeFile or
 * web-resource contentPath is resolved the way the build engine resolves it (relative to the app
 * folder), and one that escapes the folder - already rejected at validation - reads as null rather
 * than reaching an arbitrary file. A null hash reads as CHANGED (see content-hash.js), so an
 * unreadable source can never make the diff report a silent no-op. Bytes are raw, so the hash does
 * not depend on an encoding.
 */
function confinedReader(appDir, { files }) {
  const root = files.resolve(appDir || '.');
  return (relPath) => {
    try {
      return files.readBytes(files.appSource(root, relPath));
    } catch {
      return null;
    }
  };
}

/**
 * The id each dashboard (by name) and page (by key) of the migrated `spec` has in this environment,
 * as `{ dashboards: { <name>: id }, pages: { <key>: id } }`, and - where there are any - `views`
 * (by `<table>|<name>`) and `forms` (by `<table>|<type>|<name>`), from the first source that has it:
 *   - `fromSpec`: the spec's own `dashboardId` / `pageId` - a download's, read from this environment;
 *   - `created`: what this build resolved (its `result.created`);
 *   - `previous`: the ids the prior baseline recorded - a changed-only apply resolves only the pages
 *     it uploads, and an id it did not re-resolve is still the one it had.
 * An entry no source has is left out, so the next build resolves it itself.
 */
function deployedIdsFor(spec, { created, previous, fromSpec = false } = {}) {
  const prior = (previous && previous[IDS_KEY]) || {};
  const list = (v) => (Array.isArray(v) ? v : []);
  // Object.fromEntries defines each name as an own data property - a dashboard named `__proto__` is
  // recorded, not turned into the object's prototype. Every source is read as its OWN entry (ownValue,
  // engine/support/own-keys.js), so a dashboard named `constructor` never resolves to Object.prototype's.
  const dashboards = Object.fromEntries(list(spec && spec.dashboards)
    .filter((d) => d && typeof d.name === 'string' && d.name)
    .map((d) => [d.name, (fromSpec && d.dashboardId) || ownValue(created && created.dashboards, d.name) || ownValue(prior.dashboards, d.name)])
    .filter(([, id]) => typeof id === 'string' && id));
  const pages = Object.fromEntries(list(spec && spec.pages)
    .filter((p) => p && typeof p.key === 'string' && p.key)
    .map((p) => [p.key, (fromSpec && p.pageId) || ownValue(created && created.pages, p.key) || ownValue(prior.pages, p.key)])
    .filter(([, id]) => typeof id === 'string' && id));
  // A view or form is never taken from the spec's own `viewId` / `formId`: a pin is read from the spec by every build, and is no record of one.
  const recorded = (items, keyOf, made, before) => Object.fromEntries(list(items).filter((x) => x && typeof x.entity === 'string' && x.entity)
    .map((x) => [keyOf(x), ownValue(made, keyOf(x)) || ownValue(before, keyOf(x))]).filter(([, id]) => typeof id === 'string' && id));
  const views = recorded(spec && spec.views, VIEW_KEY, created && created.views, prior.views);
  const forms = recorded(spec && spec.forms, formIdentityKey, created && created.formIds, prior.forms);
  return { dashboards, pages, ...(Object.keys(views).length ? { views } : {}), ...(Object.keys(forms).length ? { forms } : {}) };
}

// How the ids of each kind are keyed in the record: what comes before the name is the table, and of a form its type.
const KEYS = { view: VIEW_KEY, form: formIdentityKey, dashboard: (d) => d.name };
const KEY_PARTS = { view: 1, form: 2, dashboard: 0 };
function recordedRowsOf(ids, kind) {
  return Object.entries(ids).filter(([, id]) => typeof id === 'string' && id).map(([key, id]) => {
    const parts = key.split('|');
    return { key, id, of: parts.slice(0, KEY_PARTS[kind]).join('|'), name: parts.slice(KEY_PARTS[kind]).join('|') };
  });
}
/**
 * What `baseline` recorded of a view, form or dashboard of `spec` (`kind`, and the spec's own entry `item`), or undefined where that is nothing. One rule:
 * the row recorded for an entry IS that entry, and a row recorded under another name is never taken by its name.
 *   id       the row recorded for it. Also under a name the spec has since spelled otherwise, where the service takes the two for one name (dashboardNameKey): by the
 *            same comparison a row is another entry's.
 *   others   `[{ id, name, always }]`, the rows recorded under other names, on the same table and of the same type, also where the spec has dropped or renamed that
 *            entry since. `always`: a dashboard another entry of the spec is, whatever it is called now. Any other counts while it still has that name in some
 *            language: a view renamed in every language is the entry that has the new name.
 *   shared   the names, where one row is recorded for this entry and others: then the record says nothing for any of them. An id the spec states for one of them decides before the
 *            record is asked, once its row is there; where it is not, this holds as for any other.
 */
function recordedFor(baseline, kind, item, spec) {
  const ids = ownValue(baseline && ownValue(baseline, IDS_KEY), `${kind}s`);
  if (!ids || !item) return undefined;
  const keyOf = KEYS[kind];
  const entries = (Array.isArray(spec && spec[`${kind}s`]) ? spec[`${kind}s`] : []).filter((x) => x && typeof x === 'object');
  const declared = new Set(entries.map(keyOf));
  const ownKey = keyOf(item);
  const partsOf = (key) => recordedRowsOf({ [key]: '-' }, kind)[0];
  const { of } = partsOf(ownKey);
  const rows = recordedRowsOf(ids, kind).filter((row) => row.of === of);
  // The row recorded for the entry with this key: what an entry owns, and what is another's, by one comparison.
  const rowOf = (key) => {
    const entry = partsOf(key);
    return rows.find((row) => row.key === key) || (entry.of === of ? rows.find((row) => !declared.has(row.key) && dashboardNameKey(row.name) === dashboardNameKey(entry.name)) : undefined);
  };
  const own = rowOf(ownKey);
  const same = (row) => !!own && bareId(row.id) === bareId(own.id);
  const pinned = (x) => bareId(x[`${kind}Id`]);
  const pinnedElsewhere = !!own && entries.some((x) => keyOf(x) !== ownKey && pinned(x) === bareId(own.id));
  const twice = own && !pinnedElsewhere ? rows.filter((row) => row !== own && same(row)) : [];
  const id = own && !pinnedElsewhere && !twice.length ? own.id : undefined;
  const others = rows.filter((row) => row !== own && !(same(row) && (id || twice.length))).map((row) => ({ id: row.id, name: row.name, always: kind === 'dashboard' && [...declared].some((key) => key !== ownKey && rowOf(key) === row) }));
  if (!id && !others.length && !twice.length) return undefined;
  return { id, others, ...(twice.length ? { shared: [own, ...twice].map((row) => row.name) } : {}) };
}
const bareId = (value) => String(value || '').replace(/[{}]/g, '').toLowerCase();
/** The id of every dashboard the record holds, by whatever name it was declared then: one the spec has since renamed or dropped included. */
const recordedDashboards = (baseline) => Object.values((baseline && baseline[IDS_KEY] && baseline[IDS_KEY].dashboards) || {}).map(bareId);

/** Whether `found`, the ids a lookup by name answered, leave open which row the entry is (features/stored-texts.js recordedRows). In the usual case it is the one recorded, alone, and nothing is loaded or asked. */
const namesAnother = (recorded, found) => !!recorded && ((!!recorded.id && !(found.length === 1 && bareId(found[0]) === bareId(recorded.id))) || found.some((id) => recorded.others.some((o) => bareId(o.id) === bareId(id))));

/**
 * `spec` annotated with the hash of each page's source, as the baseline records it. What a page's `__contentSha` says is "the source an apply SENT", and the build's Griffel check judges a
 * later source against it (sdk-build.js griffelStanding), so it must not describe bytes the apply never looked at. When the apply measured its pages (`created.pageSourceShas`, the hash of
 * the source the pages phase READ and checked before it sent the page) that hash is the record. Hashing the files here instead - as the build ENDS - records a page a maker saved while
 * the build ran as applied, and the next build finds the edit "unchanged".
 * A page the apply did not send (a changed-only run sends only the pages it selects) keeps the record it had (`previous`): what was last sent is still what is deployed, whatever the file
 * says by now. With no record to keep it records the file as it is, as before - no record at all would be no stricter: the next build reads a missing record as `unrecorded` and goes on
 * with a warning (sdk-build.js), where a source that differs from a recorded hash is held. Without `created.pageSourceShas` - a download, whose files ARE the deployed
 * state, or any caller that measured nothing - every source is hashed as it is on disk.
 */
function annotateForBaseline(v2, appDir, { created, previous } = {}, ports) {
  const { annotateContentHashes, recordedContentSha } = ports.contentHashes;
  const annotated = annotateContentHashes(v2, confinedReader(appDir, ports));
  const sent = created && created.pageSourceShas && typeof created.pageSourceShas === 'object' ? created.pageSourceShas : null;
  if (!sent || !annotated || !Array.isArray(annotated.pages)) return annotated;
  return {
    ...annotated,
    pages: annotated.pages.map((page) => {
      // An intent page has no source on disk, so it carries no hash to replace.
      if (!page || typeof page !== 'object' || !Object.prototype.hasOwnProperty.call(page, '__contentSha')) return page;
      const key = page.key || page.name;
      if (Object.prototype.hasOwnProperty.call(sent, key)) return { ...page, __contentSha: typeof sent[key] === 'string' && sent[key] ? sent[key] : null };
      const earlier = recordedContentSha(previous, key);
      return earlier === null ? page : { ...page, __contentSha: earlier };
    }),
  };
}

/**
 * Record `spec` as the state of `appUniqueName` in `environment` (a canonical origin, e.g.
 * `https://contoso.crm.dynamics.com`), with the deployed ids `deployedIdsFor` finds from `created`,
 * `previous` and - for a download - `fromSpec`, and each page's source hash as `annotateForBaseline` finds
 * it. Throws on a write error; callers treat it as non-fatal.
 */
function writeBaseline(workspaceDir, spec, { appDir, environment, appUniqueName, created, previous, fromSpec } = {}, ports) {
  const v2 = migrateAppSpec(spec);
  // Keep the last text by resolved id, separately from the authored forms used by the phase diff.
  const descriptions = { ...ownValue(previous, FORM_DESCRIPTIONS), ...ownValue(created, FORM_DESCRIPTIONS) };
  const snapshot = {
    ...annotateForBaseline(v2, appDir, { created, previous }, ports),
    [ENVIRONMENT_KEY]: environment || null,
    [APP_KEY]: appUniqueName || null,
    [IDS_KEY]: deployedIdsFor(v2, { created, previous, fromSpec }),
    ...(Object.keys(descriptions).length ? { [FORM_DESCRIPTIONS]: descriptions } : {}),
  };
  ports.files.mkdirp(workspaceDir);
  // Atomically, like the apply snapshot: a crash or a full disk part-way through a plain write left a
  // truncated file, which reads as no baseline - and without one the spec wins over every nav change made
  // in the designer. A failed write now leaves the previous snapshot of this app and environment, which is
  // still right about everything the latest apply did not change.
  // One rename, no retry through a Windows file lock ({ retryLock: false }): download-model-app.js writes this file
  // WITHOUT the app's build lease, so an older write that was refused and retried could land after a newer build's
  // write under the lease and put the older baseline back (the build would then overwrite the maker's designer edits).
  // A refused write keeps failing with its original error, which callers already treat as non-fatal.
  ports.files.writeAtomic(baselinePath(workspaceDir, ports), ports.redact.text(JSON.stringify(snapshot)), { retryLock: false });
}

/**
 * The snapshot, when it describes `appUniqueName` in `environment`; otherwise null (missing,
 * unreadable, another app or environment, or written before the stamps existed). Returned as
 * schemaVersion 2 whatever shape it was stored in.
 */
function readBaseline(workspaceDir, { environment, appUniqueName }, ports) {
  let snapshot;
  try {
    snapshot = JSON.parse(ports.files.readText(baselinePath(workspaceDir, ports)));
  } catch {
    return null;
  }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  if (!environment || snapshot[ENVIRONMENT_KEY] !== environment) return null;
  // App unique names are case-insensitive in Dataverse.
  const app = typeof snapshot[APP_KEY] === 'string' ? snapshot[APP_KEY].toLowerCase() : '';
  if (!appUniqueName || app !== String(appUniqueName).toLowerCase()) return null;
  try {
    return migrateAppSpec(snapshot);
  } catch {
    return null;
  }
}

// What an apply reads of the baseline it holds from before its first phase to its last: each subarea's chrome (`appShell`, through
// sitemap-merge.js chromeByTargetKey, for the sitemap rewrite and the inline verify), each page's recorded source hash (`pages`,
// through content-hash.js recordedContentSha, for the pages phase and the baseline the apply writes) and the deployed ids
// (`__deployedIds`, read by both), the authored schema text (for the table phase), and the identity and description of each form
// (view-defs.js appliedFormDescription). Keep only those fields, not form layouts, sample rows or resource contents. A missing snapshot stays null.
const BUILD_READS = Object.freeze(['appShell', 'pages', IDS_KEY, FORM_DESCRIPTIONS]);
function baselineForBuild(baseline) {
  if (!baseline) return baseline;
  const held = Object.fromEntries(BUILD_READS.filter((key) => Object.prototype.hasOwnProperty.call(baseline, key)).map((key) => [key, baseline[key]]));
  const tables = (Array.isArray(baseline.entities) ? baseline.entities : []).filter((e) => typeof e?.schemaName === 'string');
  // Plain labels have no recorded LCID. Only compare them as authored text; an empty string marks a
  // recorded table or column with no text, distinct from one the baseline does not mention at all.
  const schemaText = tables.map((e) => [e.schemaName.toLowerCase(), {
    description: typeof e.description === 'string' ? e.description : '',
    columns: Object.fromEntries([e.primaryAttribute, ...(Array.isArray(e.columns) ? e.columns : [])]
      .filter((c) => typeof c?.schemaName === 'string' && (c.displayName == null || typeof c.displayName === 'string' || (typeof c.displayName === 'object' && !Array.isArray(c.displayName))))
      .map((c) => [c.schemaName.toLowerCase(), c.displayName ?? ''])),
  }]);
  if (schemaText.length) held.schemaText = Object.fromEntries(schemaText);
  if (Array.isArray(baseline.forms)) held.forms = baseline.forms.filter((f) => f && typeof f === 'object').map(({ entity, name, formType, formId, description }) => ({ entity, name, formType, formId, description }));
  return held;
}

module.exports = { baselinePath, confinedReader, deployedIdsFor, recordedFor, namesAnother, recordedDashboards, writeBaseline, readBaseline, baselineForBuild, FORM_DESCRIPTIONS, noteFormDescription };
