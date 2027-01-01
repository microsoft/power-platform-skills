'use strict';
// The creation record: a web resource in the solution that lists what builds created in it - tables, the links between them, process flows
// and apps - each by the id the service answered its create with. This module is its shape and its rules, with no request and no clock.
// The writer is build/writer/creation-record.js; nothing reads the record to decide anything. Who comes to read it takes an entry for what it says, and
// a missing one for "not known": a list can lack entries for reasons no one sees (see the writer), so it never says whose a thing is NOT.
//
//   { "format": "model-apps-creation-record", "version": 1, "about": "<what it is, for whoever opens it>",
//     "organization": "<organization id>", "solution": "<solution id>",
//     "entries": [ { "kind": "table", "id": "<MetadataId>", "name": "contoso_task", "at": "2026-10-01T10:00:00.000Z", "run": "<build id>",
//                    "appName": "contoso_tasks", "app": "<app id>" } ] }
//
// An entry whose `app` is null was written before its app was known. Only the build that made the thing, or the build whose own create made
// the app, may name the app in it - never a build that merely finds an app of that name, which may be one made again since. `claim` is the
// build that was about to create the app: it is written BEFORE that create, so that an entry a stopped build left behind says that its app may
// have existed already, and no later build gives it another one. A create that is shown to have made nothing takes the claim back.
const FORMAT = 'model-apps-creation-record';
const VERSION = 1;
const KINDS = Object.freeze(['app', 'flow', 'lookup', 'many-to-many', 'table']);
const ABOUT = 'What the app builder created in this solution, by id. It is only a list: no app uses it, and nothing changes when it is deleted.';
const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const guid = (value) => { const id = String(value === undefined ? '' : value).toLowerCase(); return GUID.test(id) ? id : null; };
const text = (value) => typeof value === 'string' && value !== '';
const orNull = (value, ok) => value === null || ok(value);

const wholeEntry = (e) => isRecord(e) && KINDS.includes(e.kind) && GUID.test(e.id) && text(e.name) && text(e.at) && GUID.test(e.run)
  && orNull(e.appName, text) && orNull(e.app, (id) => GUID.test(id)) && (e.claim === undefined || GUID.test(e.claim));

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
  if (record.version !== VERSION || !Array.isArray(record.entries) || !record.entries.every(wholeEntry)) return { problem: 'damaged' };
  if (record.organization !== organization || record.solution !== solution) return { problem: 'foreign' };
  return { record };
}

/**
 * `record` with what this build has to say, or the same object when it says all of it already - so it can be applied again to whatever
 * another build wrote in between, and no entry of that build is lost.
 * @param {object} say `{ run, at, appName, created: [{ kind, id, name, ... }], app, appMade, claiming }` - `app` the app's id once it is
 *   known, `appMade` whether this build's own create made it, `claim` true when this build is about to send that create, false when it made nothing
 */
function withCreations(record, { run, at, appName, created, app = null, appMade = false, claim }) {
  let changed = false;
  const known = new Set(record.entries.map((e) => `${e.kind}:${e.id}`));
  const entries = [...record.entries];
  for (const { kind, id, name, ...more } of created) {
    if (known.has(`${kind}:${id}`)) continue;
    known.add(`${kind}:${id}`);
    entries.push({ kind, id, name, ...more, at, run, appName, app: null });
    changed = true;
  }
  const next = entries.map((e) => {
    if (e.app !== null || e.appName === null || e.appName !== appName) return e;
    const own = e.run === run;
    const open = e.claim === undefined || e.claim === run;
    const { claim: _, ...rest } = e;
    if (app && (own || (appMade && open))) { changed = true; return { ...rest, app }; }
    if (claim === true && !app && e.claim === undefined) { changed = true; return { ...e, claim: run }; }
    if (claim === false && e.claim === run) { changed = true; return rest; }
    return e;
  });
  return changed ? { ...record, entries: next } : record;
}

module.exports = { FORMAT, VERSION, KINDS, guid, newRecord, parseRecord, withCreations };
