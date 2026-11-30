'use strict';
// The app folder's workspace meeting a newer workspace format: what a read-only command, a writer and a refusal each do.
//
// The SDK keeps an app folder's saved copies, and the record of what each one was last synced from, in `.maker-workspace`. Its
// manifest says which layout the folder is in:
//   format 1   { "instanceUrl": "https://contoso.crm.dynamics.com", "createdAt": "…", "artifacts": [ … ], "schemaVersion": 1 }
//              each copy's sync record is kept inside its `.metadata/<type>/<id>.meta.json`
//   format 2   { …, "schemaVersion": 2, "baselineMigration": "complete" }
//              each record has a file of its own, `.metadata/<type>/<id>.baseline.json`, beside the meta file
// An SDK that writes format 2 upgrades a format-1 folder the first time it checks the folder is bound to its environment, one way: it
// reads and checks every record first and writes nothing if one is refused, then stamps the manifest
//   { …, "schemaVersion": 2, "baselineMigration": "pending" }
// writes each record's new file and the meta file that now points at it, and stamps "complete". A run stopped after "pending" resumes
// at the next check: the SDK sees "pending" and finishes the records. An SDK that writes format 1 refuses a format-2 folder
// (INCOMPATIBLE_WORKSPACE) before it reads or writes anything else, so after the upgrade an earlier version of the plugin cannot open
// the folder again. Neither SDK says which format it writes, so this module recognises an upgrade by the SDK's own write of the
// "pending" stamp, never by a version number: over an SDK that writes format 1 nothing here ever triggers.
//
// Three things follow, one per export:
//   overlayStorage      a read-only command that opens the folder through the SDK (the configuration recovery's comparison of a
//                       copy) must not upgrade it — upgrading is a one-way change to a folder the command only reads. Its writes
//                       stay in this process's memory while the SDK upgrades, so the command reads the folder as upgraded and the
//                       disk keeps every byte. Any other write is refused as the caller's read-only store always refused it.
//   announcingStorage   a build with --apply is the writer. It holds the app's build lease (lib/app-operation-lease.js) when it
//                       opens the folder, so the upgrade runs under that lease, in place, and is said once. Before the first
//                       write it checks that the folder holds nothing it cannot show to be this build's or finished: another
//                       app's pending records, a lock this build does not hold, a record it cannot read. Such work may belong to an
//                       earlier version of the plugin that still has to finish it here, and that version could not open the
//                       folder once it is upgraded, so the build refuses and the folder is left as it was.
//   workspaceUpgradeError
//                       the SDK's refusals of the folder as a whole, as halts that say what happened and that nothing changed: a
//                       record it would not upgrade (WORKSPACE_BASELINE_CORRUPT), and a folder in a newer format than the SDK
//                       writes (INCOMPATIBLE_WORKSPACE).
// No copy of the folder is made before the upgrade: the SDK checks every record before its first write, a stopped upgrade resumes,
// and the folder holds nothing the upgrade changes other than the SDK's own files.
const fs = require('node:fs');
const path = require('node:path');
const { buildLockName } = require('../../lib/app-operation-lease.js');
const { PREFIX: DASHBOARD_JOURNAL } = require('../../lib/dashboard-create-journal.js');
const { PREFIX: DASHBOARD_RECORD } = require('../../lib/dashboard-creation-records.js');
const { appUniqueName } = require('../../../engine/contract/app-unique-name.js');

// The first release of the model-apps plugin that reads format 2, named in the notice as the version an earlier one must be updated to.
// It is NOT the running version: every later release reads format 2 too, so "before <running version>" would be wrong from the next
// release on. Set by the change that vendors an SDK bundle writing format 2, to the release that ships it; until then the notice names
// no version (workspace-upgrade-format.test.js fails once the vendored bundle writes format 2 while this is unset).
const FIRST_FORMAT_2_PLUGIN_VERSION = null;

const MANIFEST = 'manifest.json';
const WORKSPACE_UPGRADE_BLOCKED = 'WORKSPACE_UPGRADE_BLOCKED';
const WORKSPACE_BASELINE_CORRUPT = 'WORKSPACE_BASELINE_CORRUPT';
const INCOMPATIBLE_WORKSPACE = 'INCOMPATIBLE_WORKSPACE';
// A page create this build's pages step had not yet proved (lib/page-ownership-records.js RECORD_FILE, the `pending` kind).
const PENDING_PAGE = /^page-ownership\.pending\.[0-9a-f]{64}\.json$/;

// The SDK's storage keys are arrays of path segments: ['manifest.json'], ['.metadata', 'views', '<id>.baseline.json'].
const isManifest = (key) => Array.isArray(key) && key.length === 1 && key[0] === MANIFEST;
const keyOf = (key) => [].concat(key).join('/');
// Whether a manifest's text is the SDK's "pending" stamp. Any other text — format 1, "complete", a fresh folder's first manifest,
// text that is not JSON — is not.
function stampsPending(text) {
  try {
    const manifest = JSON.parse(text);
    return !!manifest && typeof manifest === 'object' && manifest.baselineMigration === 'pending';
  } catch {
    return false;
  }
}

// A store over `storage` whose writes, once the SDK has started an upgrade, stay in memory. Until then every write and delete is
// `refuse(member, key)` — the caller's own refusal, so a read-only command behaves exactly as it did — and every read goes straight
// to `storage`, returning its own promise: nothing about a read changes, not even when it settles. The upgrade has started when the
// SDK writes the "pending" stamp, or when the manifest on disk already holds it (an upgrade another run stopped part way, which the
// SDK finishes without stamping again). From then on a write is kept in memory, a read of a key written or deleted here answers from
// memory, and a folder the SDK makes (ensureContainer) is taken as made. Only the SDK's documented storage seam is used:
//   readText, writeTextAtomic, deleteFile, deleteByPrefix  (required)   ensureContainer, exists  (optional, answered only when present)
// The store is made with `storage` as its prototype, so what else the SDK may ask of a Node store (its root, a file's path, to show
// to the maker) answers as before.
function overlayStorage(storage, { refuse }) {
  const memory = new Map();
  const cleared = [];
  let upgrading = false;
  const underCleared = (key) => cleared.some((prefix) => key === prefix || key.startsWith(`${prefix}/`));
  const held = (key) => {
    const id = keyOf(key);
    if (memory.has(id)) return { text: memory.get(id) };
    return underCleared(id) ? { text: null } : null;
  };
  const store = Object.create(storage);
  store.readText = (key) => {
    const kept = upgrading ? held(key) : null;
    if (kept) return Promise.resolve(kept.text);
    const read = storage.readText(key);
    // Watched beside the caller, never in its way: the caller gets `read` itself.
    if (!upgrading && isManifest(key) && read && typeof read.then === 'function') read.then((text) => { if (stampsPending(text)) upgrading = true; }, () => {});
    return read;
  };
  store.writeTextAtomic = (key, text) => {
    if (!upgrading && isManifest(key) && stampsPending(text)) upgrading = true;
    if (!upgrading) return refuse('writeTextAtomic', key);
    memory.set(keyOf(key), String(text));
    return Promise.resolve();
  };
  store.deleteFile = (key) => {
    if (!upgrading) return refuse('deleteFile', key);
    memory.set(keyOf(key), null);
    return Promise.resolve();
  };
  store.deleteByPrefix = (prefix) => {
    if (!upgrading) return refuse('deleteByPrefix', prefix);
    const id = keyOf(prefix);
    cleared.push(id);
    for (const key of [...memory.keys()]) if (key === id || key.startsWith(`${id}/`)) memory.delete(key);
    return Promise.resolve();
  };
  if (typeof storage.ensureContainer === 'function') {
    store.ensureContainer = (key) => (upgrading ? Promise.resolve() : refuse('ensureContainer', key));
  }
  if (typeof storage.exists === 'function') {
    store.exists = (key) => {
      if (upgrading) {
        // A file kept here under the key first: a folder cleared and then written to holds what was written.
        const id = keyOf(key);
        if ([...memory].some(([k, text]) => text !== null && k.startsWith(`${id}/`))) return Promise.resolve(true);
        const kept = held(key);
        if (kept) return Promise.resolve(kept.text !== null);
      }
      return storage.exists(key);
    };
  }
  return store;
}

// The text of a JSON file, parsed; undefined when it cannot be read or parsed.
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
// A JSON object, as every record here is written: not null, not a list.
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// Whether `record` names the app `app` (lower case) — a record naming no app names none.
const namesApp = (record, app) => typeof record.appUniqueName === 'string' && record.appUniqueName.toLowerCase() === app;
// Whether the record of creates `record` holds is this app's, or holds none: `creates` is the member that lists them, which must be
// an object like the plugin writes it. Anything else could be a create that has not settled.
const settledOrOwn = (record, app, creates) => isRecord(record) && isRecord(record[creates]) && (namesApp(record, app) || Object.keys(record[creates]).length === 0);

// What in the folder `workspaceDir` the build of `appUniqueName` cannot show to be its own or finished, as the words of a refusal; null when
// there is nothing. It fails closed: whatever it cannot attribute to this app and this build — a file it cannot read, a record that
// names no app or is not shaped as the plugin writes it — is counted as another's work. Read synchronously, at the top level of the
// folder, where the plugin keeps its own files beside the SDK's:
//   app-build.<sha256>.lock                    a build's lease (app-operation-lease.js). This build holds its own one; any other is
//                                              another app's build, which may be running now.
//   apply-snapshot.lock, app-pages.*.lock,     the workspace's lease and the pages leases, held for a few file operations or for a
//   pages-*.lock, any other *.lock             page publish. This build holds none of them when it opens the folder, so one there is
//                                              a writer it cannot account for.
//   <any>.lock.reclaim                         another process taking over a lease it found stale (app-operation-lease.js,
//                                              configuration-create-state.js), even this app's: it is not this build.
//   page-ownership.pending.<sha256>.json       a page create not yet proved, { "appUniqueName": "contoso_app", … }: another app's is
//                                              that app's unfinished work (this app's own is this build's to finish).
//   dashboard-publication.<sha256>.json        a dashboard create journal (dashboard-create-journal.js),
//                                              { "appUniqueName": "contoso_app", "entries": { "<name>": { … } }, … }: another app's with
//                                              entries may still hold a create that has not settled.
//   dashboard-creation.<sha256>.json           the same for the releases before that journal (dashboard-creation-records.js),
//                                              { "appUniqueName": "contoso_app", "dashboards": { "<name>": { "id": "…" } }, … }.
//   last-applied.json                          the baseline of the last apply, a JSON object; anything else cannot be shown to be finished.
// A build that names no app (a spec without one) can show nothing to be its own, so it is refused whatever the folder holds.
function workInProgress(workspaceDir, appUniqueName) {
  const app = typeof appUniqueName === 'string' ? appUniqueName.toLowerCase() : '';
  if (!app) return 'nothing in the folder can be shown to be this build\u2019s, because the build names no app';
  let names;
  try {
    names = fs.readdirSync(workspaceDir).sort();
  } catch (err) {
    return `the folder could not be listed (${err.code || err.message})`;
  }
  const own = buildLockName(appUniqueName);
  for (const name of names) {
    if (name.endsWith('.lock.reclaim')) return `${name}, another process taking over a lock`;
    if (name.endsWith('.lock') && name !== own) return `${name}, a lock this build does not hold`;
    if (PENDING_PAGE.test(name)) {
      const record = readJson(path.join(workspaceDir, name));
      if (!isRecord(record) || !namesApp(record, app)) return `${name}, a page create that has not been proved and is not this app\u2019s (or cannot be read)`;
    }
    const json = name.endsWith('.json');
    if (json && name.startsWith(DASHBOARD_JOURNAL) && !settledOrOwn(readJson(path.join(workspaceDir, name)), app, 'entries')) {
      return `${name}, dashboard creates that are not this app\u2019s (or a record that cannot be read) and may not have settled`;
    }
    if (json && name.startsWith(DASHBOARD_RECORD) && !settledOrOwn(readJson(path.join(workspaceDir, name)), app, 'dashboards')) {
      return `${name}, dashboard creates of an earlier release that are not this app\u2019s (or a record that cannot be read) and may not have settled`;
    }
  }
  if (names.includes('last-applied.json') && !isRecord(readJson(path.join(workspaceDir, 'last-applied.json')))) {
    return 'last-applied.json, the baseline of the last apply, which cannot be read';
  }
  return null;
}

// The writer's store: `storage` itself, except that the SDK's FIRST "pending" stamp is preceded by the check above and the one notice.
// A refusal is thrown before that write is made, and the SDK writes nothing before it (it checks every record first), so the folder is
// left exactly as it was; a stamp written again after a refusal is checked again, never let through. A stamp the SDK does not write — a
// folder already upgraded, a fresh one, an SDK that writes format 1, or an upgrade another run stopped after its stamp — passes through
// untouched, and nothing is said. The app's name is read from `spec` only when an upgrade starts: a writer opened without a named spec (a
// test, a host probe) must not fail for a check it never needs, and one that names no app is refused when it would upgrade.
function announcingStorage(storage, { workspaceDir, spec, warn = (message) => process.stderr.write(`\u26a0 ${message}\n`) }) {
  let announced = false;
  const store = Object.create(storage);
  store.writeTextAtomic = (key, text) => {
    if (!announced && isManifest(key) && stampsPending(text)) {
      let own = null;
      try { own = appUniqueName(spec); } catch { /* unnamed: refused below */ }
      const busy = workInProgress(workspaceDir, own);
      if (busy) return Promise.reject(upgradeBlocked(workspaceDir, busy));
      announced = true;
      warn(upgradeNotice(workspaceDir));
    }
    return storage.writeTextAtomic(key, text);
  };
  return store;
}

function upgradeNotice(workspaceDir) {
  const earlier = FIRST_FORMAT_2_PLUGIN_VERSION
    ? `a version of the model-apps plugin before ${FIRST_FORMAT_2_PLUGIN_VERSION} cannot open the folder`
    : 'an earlier version of the model-apps plugin, which reads only the older format, cannot open the folder';
  return [
    'the app folder\u2019s workspace is in an older format, and this build is upgrading it before it starts:',
    `  ${workspaceDir}`,
    `The upgrade is one way: once it is done, ${earlier}. `
      + 'Only the SDK\u2019s own files in it change; the saved copies keep their content, and a build stopped part way finishes the upgrade the next time it runs.',
  ].join('\n');
}

function halt(code, lines, cause) {
  return Object.assign(new Error(lines.join('\n')), { code, transient: false, ...(cause ? { cause } : {}) });
}

function upgradeBlocked(workspaceDir, busy) {
  return halt(WORKSPACE_UPGRADE_BLOCKED, [
    'the build stopped before writing anything: its app folder\u2019s workspace is in an older format, which this build would upgrade, one way, before it starts,',
    `  ${workspaceDir}`,
    `but the folder holds work in progress that is not this build\u2019s: ${busy}.`,
    'That work may belong to an earlier version of the plugin, which could not open the folder once it is upgraded. Nothing was changed.',
    'Let that work finish (run the build of the app it belongs to, or wait for the process that holds the lock), then run this build again;',
    'or build this app in a fresh app folder (copy app-spec.json and the files it names into it), or pass --workspace <a new folder>.',
  ]);
}

// The halt for the SDK's refusal of the folder as a whole, as an --apply meets it when it opens the folder; null for any other error.
//   WORKSPACE_BASELINE_CORRUPT   { type, id, reason }  a sync record the SDK would not read (missing, not JSON, a digest that does not
//                                match): it refuses before its first write, so an upgrade it refuses has not begun.
//   INCOMPATIBLE_WORKSPACE       { workspaceVersion, supportedVersion }  a folder a newer version of the plugin has upgraded.
function workspaceUpgradeError(err, { workspaceDir } = {}) {
  if (!err || typeof err !== 'object') return null;
  if (err.code === WORKSPACE_BASELINE_CORRUPT) {
    const what = err.type && err.id ? `the SDK\u2019s saved record of ${err.type} '${err.id}'` : 'one of the SDK\u2019s saved records';
    return halt(WORKSPACE_BASELINE_CORRUPT, [
      'the build stopped before writing anything: it could not open its app folder\u2019s workspace,',
      `  ${workspaceDir}`,
      `because ${what} is missing or corrupt${err.reason ? ` (${err.reason})` : ''}. Nothing in the folder was changed.`,
      'Keep the folder: a saved copy that was never pushed lives only there, and so do the page-ownership receipts and the baseline (last-applied.json) a rebuild needs.',
      'Restore the record from a backup of the folder and run again; or build this app in a fresh app folder (copy app-spec.json and the files it names into it), or pass --workspace <a new folder>.',
    ], err);
  }
  if (err.code === INCOMPATIBLE_WORKSPACE) {
    const versions = Number.isInteger(err.workspaceVersion) && Number.isInteger(err.supportedVersion)
      ? ` (format ${err.workspaceVersion}; this version reads format ${err.supportedVersion} and earlier)` : '';
    return halt(INCOMPATIBLE_WORKSPACE, [
      'the build stopped before reading or writing anything in its app folder\u2019s workspace,',
      `  ${workspaceDir}`,
      `which a newer version of the model-apps plugin has upgraded to a newer format${versions}. Nothing in the folder was changed.`,
      'Update the model-apps plugin and run again; or build this app in a fresh app folder (copy app-spec.json and the files it names into it), or pass --workspace <a new folder>.',
    ], err);
  }
  return null;
}

module.exports = { overlayStorage, announcingStorage, workspaceUpgradeError, FIRST_FORMAT_2_PLUGIN_VERSION, WORKSPACE_UPGRADE_BLOCKED, WORKSPACE_BASELINE_CORRUPT, INCOMPATIBLE_WORKSPACE };
