'use strict';
// The creation record: a web resource in the solution that lists what builds created in it - tables, the links between them, process flows
// and apps - each by the id the service answered its create with. This module is its shape and its rules, with no request and no clock.
// The writer is build/writer/creation-record.js; a teardown reads it (teardown/creation-proof.js), and it is never enough to delete.
//
//   { "format": "model-apps-creation-record", "version": 1, "about": "<what it is, for whoever opens it>",
//     "organization": "<organization id>", "solution": "<solution id>",
//     "entries": [ { "kind": "table", "id": "<MetadataId>", "name": "contoso_task", "at": "2026-10-01T10:00:00.000Z",
//                    "answeredAt": "2026-10-01T09:59:41.000Z", "run": "<build id>",
//                    "appName": "contoso_tasks", "app": "<app id>" } ] }
//
// A kind is app, flow, lookup, many-to-many or table. A later version may record more of them, and say with `table` (a logical name or null) which table a part is on:
// an entry of a kind this version does not know is kept as it is, and never makes the list a damaged one.
//
// WHO COMES TO READ IT
// - ignores an entry whose kind it does not know;
// - takes a missing entry for "not known": a list can lack entries for reasons no one sees (see the writer), so it never says whose a thing is NOT;
// - takes `app: null` for "not known which app". `appName` is then only what the build was called for, and another app can have that name since. An app is named by
//   the build that made the thing, or by a later one from the same workspace (state/creation-record-file.js), and by no other;
// - must compare the thing's own creation time (CreatedOn) with the entry as well. An id can come back: an import or a restore makes a thing again under the id it
//   had, and that one is not what the entry speaks of. `answeredAt` is the time on the service's own clock, in whole seconds, of the answer that acknowledged the
//   create (its `Date` header): the thing was created no later than 2 seconds after it and no earlier than 10 minutes before. An entry without it (null) is "not known".
//   `at` is the building machine's clock, for whoever reads the list, and is compared with nothing.
const FORMAT = 'model-apps-creation-record';
const VERSION = 1;
const ABOUT = 'What the app builder created in this solution, by id. It is only a list: no app uses it, and nothing changes when it is deleted.';
const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const guid = (value) => { const id = String(value === undefined ? '' : value).toLowerCase(); return GUID.test(id) ? id : null; };
const text = (value) => typeof value === 'string' && value !== '';
const orNull = (value, ok) => value === null || ok(value);

const isEntry = (e) => isRecord(e) && text(e.kind) && (e.table === undefined || orNull(e.table, text)) && GUID.test(e.id) && text(e.name) && text(e.at) && (e.answeredAt === undefined || orNull(e.answeredAt, text)) && GUID.test(e.run)
  && orNull(e.appName, text) && orNull(e.app, (id) => GUID.test(id));

// A UUID (version 8, RFC 9562 section 5.8: the maker's own layout) from a digest: the record's from what it belongs to, and a run's from the first thing it made and when.
// A run draws none from the host: every id a build sends and keeps is then the one it was without the record.
function derivedId(sha256Hex, parts) {
  const hex = sha256Hex(JSON.stringify(parts));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
// The id of the web resource that holds the record of a solution: never looked up by name (see the writer).
const recordIdOf = (sha256Hex, { organization, solution }) => derivedId(sha256Hex, ['model-apps-creation-record', 1, organization, solution]);

// The file in which a build's workspace keeps what it still owes the record (state/creation-record-file.js), one for each environment, solution and app.
const OWED_FILE = /^creation-record\.[0-9a-f]{64}\.json$/;
const owedFileName = (sha256Hex, { origin, solution, app }) => `creation-record.${sha256Hex(JSON.stringify([origin, solution, app].map((part) => String(part).toLowerCase())))}.json`;

const newRecord = ({ organization, solution }) => ({ format: FORMAT, version: VERSION, about: ABOUT, organization, solution, entries: [] });

/**
 * The record `json` holds for this organization and solution: `{ record }`, or `{ problem }` for one that must be left as it is - `damaged`
 * (not whole), `newer` (a later version's) or `foreign` (another organization's or solution's: a copy that travelled with an export).
 */
function parseRecord(json, { organization, solution }) {
  let record;
  try { record = JSON.parse(json); } catch { return { problem: 'damaged' }; }
  if (!isRecord(record) || record.format !== FORMAT) return { problem: 'damaged' };
  if (Number.isInteger(record.version) && record.version > VERSION) return { problem: 'newer' };
  if (record.version !== VERSION || !Array.isArray(record.entries) || !record.entries.every(isEntry)) return { problem: 'damaged' };
  if (record.organization !== organization || record.solution !== solution) return { problem: 'foreign' };
  return { record };
}

const answered = (e) => Date.parse(e.answeredAt) || 0;

/**
 * `record` with `entries` in it, or the same object when it holds them all already - so it can be applied again to whatever another build wrote in
 * between, and no entry of that build is lost. Of two creates of one kind and id the one the service answered later stays, whichever run writes last: it was answered, so the
 * thing the earlier one spoke of was gone. One with no time loses against one with a time; where the times do not tell, what this `run` made stays. Within one run an
 * entry only comes to name its app.
 */
function withCreations(record, entries, run) {
  const next = [...record.entries];
  let changed = false;
  for (const e of entries) {
    const at = next.findIndex((other) => other.kind === e.kind && other.id === e.id);
    if (at < 0) next.push(e);
    else if (next[at].run === e.run ? next[at].app === null && e.app !== null : answered(e) === answered(next[at]) ? e.run === run : answered(e) > answered(next[at])) next[at] = e;
    else continue;
    changed = true;
  }
  return changed ? { ...record, entries: next } : record;
}

module.exports = { FORMAT, VERSION, guid, derivedId, recordIdOf, OWED_FILE, owedFileName, isEntry, newRecord, parseRecord, withCreations };
