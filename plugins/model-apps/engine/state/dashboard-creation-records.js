'use strict';
// The dashboards a build CREATED and has not yet seen join the app's solution, kept in the build's workspace so that the run that FOLLOWS an interrupted
// one adds that same dashboard to the solution instead of losing it.
//
// The build creates a dashboard (host/sdk-build.js, the dashboards phase) with one request - the push POSTs the systemform row - and adds it to the app's
// solution with a second one (AddSolutionComponent). The solution is the only later proof that the dashboard is this app's: a dashboard's name is neither
// unique nor compared exactly, and teardown deletes only the dashboards the solution holds (sdk-build.js dashboardsInSolution). A run that stops between
// the two requests - the process is killed, the answer to the create is lost, or the membership add and the build's own undo of the create both fail -
// can leave the row outside the solution. A plain name lookup can find a never-published type-0 dashboard, but cannot show that this build created it.
// Without a record, a lone match can be reused as a namesake without joining the solution; teardown then keeps it and a solution export omits it.
//
// The bundled SDK sends the workspace's own id as the row's key on the create (`systemform.formid`, minted by the client), so the build holds the id BEFORE
// the request. It notes it here before the push, keeps the id the push reports beside it when that is another one (the SDK prefers the id the service's
// answer names and moves its copy there), and clears it once the row is PROVEN in the solution (the membership add answered) or proven REMOVED by the
// build's own undo (the delete answered). A stranded dashboard - the add and the undo both failed - keeps it. The next build reads each recorded id in the
// saved layer before it looks any dashboard up by name (dashboard-plain-publication.js recoverRecordedDashboard).
//
// What this record is NOT: proof about any row but the one its id names, deletion authority (teardown stays solution-membership based and never reads
// it), or a way to adopt a namesake. It is written only from the id the build minted for a create it is about to send and from the id that push
// reported - never from a downloaded `dashboardId`, a namesake, a solution member or any id a spec supplies.
//
// One file per environment, app and solution, named by the hash of the three, so another app built from the same folder, or the same app into another
// solution or environment, never sees it (an app that does not exist yet is still named: its unique name comes from the spec, not from the service):
//   dashboard-creation.<64 hex>.json
//   { "schemaVersion": 1, "environmentFingerprint": "<sha256 of the origin>", "appUniqueName": "contoso_app", "solutionUniqueName": "contososolution",
//     "dashboards": { "Ops Overview": { "id": "11111111-1111-4111-8111-111111111111" },
//                     "Sales": { "id": "33333333-3333-4333-8333-333333333333", "reportedId": "44444444-4444-4444-8444-444444444444" } } }
// `reportedId` appears only when the push reported another id than the one the build sent; both observations are kept, and they are not equal: the
// reported id is the row the create made, the sent one was never seen to make anything, so the next build recovers only the reported row and never
// adopts the sent one on its own (dashboard-plain-publication.js recoverRecordedDashboard). Names are compared as Dataverse compares dashboard names (app-spec.js
// dashboardNameKey); the file keeps a name as the build wrote it, sorted by that comparison, so the same dashboards are the same bytes. Written atomically.
//
// A file that cannot be read - damaged, a link where the file should be, a folder, too large, one written for another environment, app or solution, or
// one holding an entry the build never writes (an id or a reported id that is no id, a reported id equal to the id, a key it does not write, two names
// Dataverse compares as one) - is "nothing is recorded", which is what the build did before there was a record: it finds dashboards by name. An entry
// is never skipped on its own: what it held may be the only trace of a dashboard outside its solution, and a record that went on being written would
// lose it (a note() would replace the file, a clear() of the last good entry would delete it). The run then writes no record of its own either, so a
// file it cannot read is never replaced or removed; the warning names it, for a person to look at and remove.
//
// Builds that share a workspace share this file (the same app and solution in the same environment), and each change replaces it whole. So a change
// is never made to what a run read earlier - another build may have written its own entry since, and writing the earlier copy back dropped it (A notes
// `a`, B notes `b`: only `b` was left; A then clears `a`: the file went, `b` with it). A change takes the record's writer lease (host/record-lease.js),
// reads the file as it is then, applies its one change to that, and writes it: a note adds an entry or replaces the one this run knows, an observe adds
// a reported id to this run's entry, a clear removes this run's entry, and none of them touches another build's. A file that has become unreadable since
// is not written over. Reads take no lease.
//
// An entry is compared WHOLE - the id its create was sent with AND the id the service reported for it - because the reported id is added after the entry
// was noted: a build that read the entry before its creator recorded the reported id knows only the sent one, and removing or replacing what it knows
// would drop the reported id, which names the row the create made. So a change that finds the entry other than this run knows it leaves it; a note of
// the id the entry already holds keeps the reported id beside it; and a clear that finds the entry changed says so to its caller (it answers null), so
// that the recovery of an interrupted create stops rather than create a second dashboard on the word of the older entry (dashboard-plain-publication.js
// recoverRecordedDashboard).
const { sha256Of } = require('./hashing.js');
const { createPageOwnershipRecords } = require('./page-ownership-records.js');
const { dashboardNameKey } = require('../contract/app-spec.js');
const { createRecordLease } = require('./record-lease.js');

const PREFIX = 'dashboard-creation.';
const SCHEMA_VERSION = 1;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// A handful of names and ids: a file much larger than any spec's dashboards could need is not a record of this kind.
const MAX_BYTES = 1 << 20;

const lower = (value) => String(value == null ? '' : value).toLowerCase();
// An id as the record keeps it: bare (no braces) and lower case, or null for anything that is not a GUID.
function idOf(value) {
  const id = lower(value).trim().replace(/^\{|\}$/g, '');
  return GUID.test(id) ? id : null;
}
// The record's logic over the workspace's files (`files`), its lock (`locks`, through record-lease.js) and the page-ownership records' `url`;
// scripts/host/dashboard-creation-records.js binds it to Node.
function createDashboardCreationRecords(ports) {
  const { files, redact } = ports;
  const sha256 = sha256Of(ports);
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  const { withRecordLease } = createRecordLease(ports);
  const recordFile = (root, fingerprint, app, solution) => files.join(root, `${PREFIX}${sha256(JSON.stringify([fingerprint, app, solution]))}.json`);
  const byKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);
  // The same entry: the same sent id and the same reported id - none on either side is the same as none.
  const sameEntry = (a, b) => Boolean(a) && Boolean(b) && a.id === b.id && (a.reportedId || '') === (b.reportedId || '');
  // An entry's ids, for a message: "<sent>" or "<sent> (the service reported <reported>)".
  const idsText = (entry) => `${entry.id}${entry.reportedId ? ` (the service reported ${entry.reportedId})` : ''}`;

  // Where the record of `appUniqueName`'s dashboards in `solutionUniqueName` and `environment` is kept - for a caller that has to point at it (a message, a
  // test), never to read it.
  function dashboardCreationRecordPath(workspaceDir, environment, appUniqueName, solutionUniqueName) {
    return recordFile(files.resolve(workspaceDir), environmentFingerprint(environment), lower(appUniqueName), lower(solutionUniqueName));
  }

  // The file layer this record shares with the publication receipts (dashboard-plain-publication.js): the parsed record `file` holds, or null when there is
  // none. A plain, unlinked file of a sane size, as the page and web-resource records are read: a record another location can alter, or a file that is not
  // one, says nothing. `label` names the record in what is thrown, `fail` makes the error (each caller's own kind).
  function readRecordFile(file, fingerprint, app, solution, label, fail = (message) => new Error(message)) {
    let stat;
    try { stat = files.lstat(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || stat.size > MAX_BYTES) throw fail(`${file} is not a plain file of a ${label}`);
    const record = JSON.parse(files.readText(file));
    if (!record || record.schemaVersion !== SCHEMA_VERSION || record.environmentFingerprint !== fingerprint || record.appUniqueName !== app || record.solutionUniqueName !== solution
      || !record.dashboards || typeof record.dashboards !== 'object' || Array.isArray(record.dashboards)) {
      throw fail(`${file} is not a ${label} this build can read`);
    }
    return record;
  }

  // Replace `file` with a record of `dashboards` (a null-prototype object: writeDashboardCreations says why), or remove it when `dashboards` is null.
  function writeRecordFile(file, fingerprint, app, solution, dashboards) {
    if (!dashboards) {
      try { files.unlink(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      return;
    }
    files.writeAtomic(file, redact.text(`${JSON.stringify({ schemaVersion: SCHEMA_VERSION, environmentFingerprint: fingerprint, appUniqueName: app, solutionUniqueName: solution, dashboards })}\n`));
  }

  // The recorded dashboards, as Map<dashboardNameKey(name), { name, id, reportedId? }>. Throws what stops the file from being read (the caller decides that is
  // only a warning); a workspace or a file that does not exist is an empty map. An entry the build does not write makes the whole file unreadable.
  function readDashboardCreations(workspaceDir, environment, appUniqueName, solutionUniqueName) {
    const known = new Map();
    const root = workspaceRoot(workspaceDir);
    if (!root) return known;
    const fingerprint = environmentFingerprint(environment);
    const app = lower(appUniqueName);
    const solution = lower(solutionUniqueName);
    const file = recordFile(root, fingerprint, app, solution);
    const record = readRecordFile(file, fingerprint, app, solution, 'dashboard creation record');
    if (!record) return known;
    for (const [name, entry] of Object.entries(record.dashboards)) {
      // JSON.parse makes every key of the file an OWN key - a `__proto__` key included (it defines the property; it never calls the prototype setter) - and
      // the names are only listed here, into a Map, so no name read from the file is ever taken as a prototype.
      // Exactly what the writer writes, or the whole record is unreadable (see the header): `{ "id": "<guid>" }` or `{ "id": "<guid>", "reportedId": "<another guid>" }`
      // under a name no other entry shares as Dataverse compares names. Reading only the id of an entry whose reported id is damaged could prove "absent" while the
      // row the service named exists; keeping one of two entries for the same name would drop the other's id.
      const key = dashboardNameKey(name);
      const shaped = Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry) && Object.keys(entry).every((k) => k === 'id' || k === 'reportedId');
      const id = shaped ? idOf(entry.id) : null;
      const reportedId = shaped && entry.reportedId !== undefined ? idOf(entry.reportedId) : undefined;
      if (!key || !id || reportedId === null || reportedId === id || known.has(key)) {
        throw new Error(`${file} holds an entry this build does not write (dashboard '${name}')`);
      }
      known.set(key, { name, id, ...(reportedId ? { reportedId } : {}) });
    }
    return known;
  }

  // Replace the record with `entries` (the Map readDashboardCreations answers); an empty map removes the file. It takes no lease: a caller that shares the
  // workspace with another build holds the record's lease across its read and this write (openDashboardCreations).
  function writeDashboardCreations(workspaceDir, environment, appUniqueName, solutionUniqueName, entries) {
    const fingerprint = environmentFingerprint(environment);
    const app = lower(appUniqueName);
    const solution = lower(solutionUniqueName);
    if (!entries.size) {
      const root = workspaceRoot(workspaceDir);
      if (root) writeRecordFile(recordFile(root, fingerprint, app, solution), fingerprint, app, solution, null);
      return;
    }
    const root = workspaceRoot(workspaceDir, true);
    // A null-prototype object, so that EVERY name becomes an own key. `__proto__` is a legal dashboard name, and assigned to a plain object it calls the
    // inherited prototype setter instead of adding an entry: JSON.stringify then left that dashboard out, with no error to warn about, and the next run
    // could not find it. Every other name serializes exactly as before - JSON.stringify lists own keys in the same order whatever the prototype.
    const dashboards = Object.create(null);
    for (const [, { name, id, reportedId }] of [...entries].sort(byKey)) dashboards[name] = { id, ...(reportedId ? { reportedId } : {}) };
    writeRecordFile(recordFile(root, fingerprint, app, solution), fingerprint, app, solution, dashboards);
  }

  /**
   * The record for one run of the build: read once, then each change made to the file as it is then, under the record's writer lease. `idsOf(name)` is
   * every id an earlier run recorded for the dashboard - the one it sent first, then the one the service reported when that was another - or undefined (what
   * this run read, with its own changes); `note(name, id)` records the id a create is about to be sent with, `observe(name, reportedId)` the id its push
   * reported, and `clear(name)` removes the dashboard; each answers whether that is now on disk. Each touches only the entry as this run knows it, both ids
   * compared: `note` does not replace an entry another build recorded or changed since this run read the record (said once; it answers false), and a note
   * of the id the entry holds already keeps its reported id; `observe` adds only to the entry as this run noted it (said once otherwise); `clear` leaves an
   * entry another build has changed since, and then answers null - true once this run's entry is gone, false when the change could not be made. `path()`
   * is the file, for a message. None of them throws: a record that cannot be read or written, or a lease another build holds past the bounded wait, is said
   * once on `warn`, and a run without a workspace, an environment or a solution (a caller that gives none; the CLI always gives all three) records nothing.
   * `lease` is for tests: the host/record-lease.js seams.
   */
  function openDashboardCreations({ workspaceDir, environment, appUniqueName, solutionUniqueName, warn, lease } = {}) {
    const usable = Boolean(workspaceDir) && Boolean(environment) && Boolean(solutionUniqueName);
    let entries;
    // False once the file was there and could not be read: nothing is written over it.
    let readable = true;
    let warned = false;
    const say = (message) => {
      if (warned || typeof warn !== 'function') return;
      warned = true;
      warn(message);
    };
    const where = () => {
      try { return dashboardCreationRecordPath(workspaceDir, environment, appUniqueName, solutionUniqueName); } catch { return 'the build workspace'; }
    };
    const unreadable = (e) => `the record of the dashboards earlier builds created and did not see join solution '${solutionUniqueName}' (${where()}) could not be read (${(e && e.message) || e}), so this build finds dashboards by name, as before, and records none of its own: a dashboard it creates is not found again if it stops before adding it to the solution. Remove the file once you have looked at it`;
    const notFound = `the dashboard is not found again if this build stops before adding it to solution '${solutionUniqueName}'`;
    const load = () => {
      if (entries) return entries;
      entries = new Map();
      if (!usable) return entries;
      try { entries = readDashboardCreations(workspaceDir, environment, appUniqueName, solutionUniqueName); } catch (e) {
        readable = false;
        say(unreadable(e));
      }
      return entries;
    };
    // One change, made under the record's lease to the record as it is on disk now - never to this run's copy, which another build may have changed
    // since. `apply(disk)` changes the Map it is given and answers true when there is something to write, false when there is not, null when the record
    // holds the entry as another build changed it and this change leaves it, or the reason this run's change is refused (a string, said once). Answers
    // true when the change is made, null when another build's entry was left, false otherwise. `create` is false for a removal: a workspace that is not
    // there holds nothing to remove, and is not made for it.
    const change = (apply, create = true) => {
      if (!usable || !readable) return false;
      let verdict;
      try {
        const root = workspaceRoot(workspaceDir, create);
        if (!root) return true;
        const file = recordFile(root, environmentFingerprint(environment), lower(appUniqueName), lower(solutionUniqueName));
        const leased = withRecordLease(root, files.basename(file), () => {
          let disk;
          try { disk = readDashboardCreations(workspaceDir, environment, appUniqueName, solutionUniqueName); } catch (e) {
            // Unreadable now, though this run read it before: from now on it is not written over, as one unreadable at the first read is not (above).
            readable = false;
            return unreadable(e);
          }
          const answer = apply(disk);
          if (answer === true) writeDashboardCreations(workspaceDir, environment, appUniqueName, solutionUniqueName, disk);
          return answer;
        }, lease);
        if (!leased.ok) throw new Error(leased.reason);
        verdict = leased.value;
      } catch (e) {
        say(`the record of the dashboards this build creates (${where()}) could not be written (${(e && e.message) || e}): a dashboard it creates is not found again if it stops before adding it to solution '${solutionUniqueName}'`);
        return false;
      }
      if (typeof verdict === 'string') { say(verdict); return false; }
      return verdict === null ? null : true;
    };
    return {
      idsOf: (name) => {
        const entry = load().get(dashboardNameKey(name));
        return entry ? [entry.id, ...(entry.reportedId ? [entry.reportedId] : [])] : undefined;
      },
      note: (name, id) => {
        const sent = idOf(id);
        if (!usable || !sent) return false;
        const key = dashboardNameKey(name);
        let entry = { name: String(name), id: sent };
        const known = load().get(key);
        const made = change((disk) => {
          const held = disk.get(key);
          // The record holds this create already, and with it the id the service reported for it, when it has one: that observation stays.
          if (held && held.id === sent) { entry = held; return false; }
          // Another build recorded or changed this dashboard's entry since this run read the record: that entry may be the only trace of a dashboard a
          // build created outside its solution - its reported id the row the create made - and replacing it would lose it.
          if (held && !sameEntry(held, known)) {
            return `the record of the dashboards builds create (${where()}) already holds '${held.name}' as ${idsText(held)}, which another build recorded since this one read it; it is left as it is, and this build's create of '${entry.name}' (${sent}) is not recorded: ${notFound}`;
          }
          disk.set(key, entry);
          return true;
        });
        if (made === true) entries.set(key, entry);
        return made === true;
      },
      observe: (name, reportedId) => {
        const reported = idOf(reportedId);
        const key = dashboardNameKey(name);
        const entry = load().get(key);
        if (!entry || !reported) return false;
        if (reported === entry.id || reported === entry.reportedId) return true;
        const next = { ...entry, reportedId: reported };
        const made = change((disk) => {
          const held = disk.get(key);
          if (sameEntry(held, next)) return false;
          // Only to the entry as this run noted it: one another build has replaced, removed or given another reported id since is not this run's to change.
          if (!sameEntry(held, entry)) {
            return `the record of the dashboards builds create (${where()}) no longer holds '${entry.name}' as ${idsText(entry)} \u2014 another build has changed it since this one recorded it \u2014 so it is left as it is, and the id the service reported for this build's create (${reported}) is not recorded: ${notFound}`;
          }
          disk.set(key, { ...held, reportedId: reported });
          return true;
        });
        if (made === true) entries.set(key, next);
        return made === true;
      },
      clear: (name) => {
        const key = dashboardNameKey(name);
        const known = load().get(key);
        if (!known) return false;
        const made = change((disk) => {
          const held = disk.get(key);
          if (!held) return false;
          // Only the entry as this run knows it, both ids: one another build has changed since - a reported id it recorded, another create - stays, and
          // the caller is told (null).
          if (!sameEntry(held, known)) return null;
          disk.delete(key);
          return true;
        }, false);
        // Removed, or left as another build changed it: either way this run's own entry is no longer in the record.
        if (made !== false) entries.delete(key);
        return made;
      },
      path: where,
    };
  }

  return { openDashboardCreations, readDashboardCreations, writeDashboardCreations, dashboardCreationRecordPath, readRecordFile, writeRecordFile };
}

module.exports = { createDashboardCreationRecords, PREFIX };
