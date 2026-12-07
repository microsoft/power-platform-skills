'use strict';
// Two record kinds driven through today's own writers — host/dashboard-creation-records.js openDashboardCreations() and
// host/web-resource-records.js openUnconfirmedWebResources() — and, on the adapter's side, the same change under the record's
// lease (read, change, replace or remove) through the Node records adapter, for the parity tests (helpers/records-harness.js).
// The adapter's side states the record's text itself (the dashboard record) or through today's pure codec (the web-resource
// record's parseUnconfirmedWebResources / serializeUnconfirmedWebResources), so the folder-after comparison holds that text
// to the bytes today's writer wrote.
//   dashboard-note    { name, id }   note: the entry of a create about to be sent (when the record holds that id already, it is
//                                    on disk: 'done', and nothing is written)
//   dashboard-clear   { name }       clear: the entry removed, and the record with its last entry
//   unconfirmed-note  { name, id }   note, under a revision minted for it — REVISION on both sides (see mintedAs)
//   unconfirmed-clear { name }       clear
const crypto = require('node:crypto');
const path = require('node:path');
const { because } = require('./records-reasons.js');
const dashboards = require('../../../../../../plugins/model-apps/scripts/host/dashboard-creation-records.js');
const webResources = require('../../../../../../plugins/model-apps/scripts/host/web-resource-records.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { dashboardNameKey } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOLUTION = 'contoso_solution';
const FINGERPRINT = environmentFingerprint(ENV);
// The revision a note mints is 8 random bytes (web-resource-records.js mintRevision); the parity tests fix it on today's side
// so both sides write the same bytes, and the folder-after comparison sets nothing aside for it.
const REVISION = '0123456789abcdef';
const DASHBOARD_RECORD = path.basename(dashboards.dashboardCreationRecordPath('.', ENV, APP, SOLUTION));
const UNCONFIRMED_RECORD = path.basename(webResources.unconfirmedRecordPath('.', ENV));
const bytes = (value) => new Uint8Array(Buffer.from(value, 'utf8'));
const text = (value) => Buffer.from(value).toString('utf8');

// Today's writers answer a boolean and say why once on `warn`. Their warnings, as words:
//   "... already holds '<name>' as <id>, which another build recorded since ..."             conflict
//   "... could not be written (its lock <file>.lock is held by another build of this workspace (lease held by pid N (age Nms))): ..."  busy
function legacyWord(answer, warned) {
  if (!warned.length) return answer === true ? 'done' : answer === null ? 'left' : 'kept';
  const [message] = warned;
  if (/ already holds '/.test(message)) return because('conflict', null, message);
  if (/could not be written \(its lock .+ is held by another build of this workspace \(/s.test(message)) return because('busy', null, message);
  return `failed: ${message}`;
}
function withRevision(fn) {
  const original = crypto.randomBytes;
  crypto.randomBytes = (size, ...rest) => (size === 8 && !rest.length ? Buffer.from(REVISION, 'hex') : original(size, ...rest));
  try { return fn(); } finally { crypto.randomBytes = original; }
}
const openDashboards = (root, warn) => dashboards.openDashboardCreations({ workspaceDir: root, environment: ENV, appUniqueName: APP, solutionUniqueName: SOLUTION, warn });
const openUnconfirmed = (root, warn) => webResources.openUnconfirmedWebResources({ workspaceDir: root, environment: ENV, warn });
function legacyRun(open, call) {
  return (root, arg) => {
    const warned = [];
    const record = open(root, (message) => warned.push(message));
    return legacyWord(call(record, arg), warned);
  };
}

// The dashboard record's text as writeDashboardCreations writes it: entries sorted by their name key, each { id, reportedId? }.
function dashboardText(entries) {
  const listed = Object.create(null);
  for (const [, { name, id, reportedId }] of [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) listed[name] = { id, ...(reportedId ? { reportedId } : {}) };
  return `${JSON.stringify({ schemaVersion: 1, environmentFingerprint: FINGERPRINT, appUniqueName: APP, solutionUniqueName: SOLUTION, dashboards: listed })}\n`;
}
function dashboardEntries(got) {
  const entries = new Map();
  if (got === null) return entries;
  for (const [name, entry] of Object.entries(JSON.parse(text(got.bytes)).dashboards)) entries.set(dashboardNameKey(name), { name, ...entry });
  return entries;
}
const unconfirmedEntries = (got) => (got === null ? new Map() : webResources.parseUnconfirmedWebResources(FINGERPRINT, text(got.bytes)));

// One change under the record's lease: `change(entries)` answers the word, after changing `entries` when it says 'done' —
// 'unchanged' is 'done' with nothing written.
function adapterRun(record, read, write, change) {
  return async ({ port }, arg) => {
    const r = await port.withLease(record, { family: 'record' }, async (lease) => {
      const entries = read(await port.read(record));
      const word = change(entries, arg);
      if (word === 'unchanged') return 'done';
      if (word !== 'done') return word;
      const next = entries.size ? await port.replaceUnderLease(lease, record, bytes(write(entries))) : await port.removeUnderLease(lease, record);
      return next.kind;
    });
    if (r.kind === 'held') return r.value;
    return r.kind === 'busy' ? because('busy', null, 'its lease is busy') : r.kind;
  };
}
const unconfirmedText = (entries) => webResources.serializeUnconfirmedWebResources(FINGERPRINT, entries);

const legacy = {
  'dashboard-note': legacyRun(openDashboards, (record, { name, id }) => record.note(name, id)),
  'dashboard-clear': legacyRun(openDashboards, (record, { name }) => record.clear(name)),
  'unconfirmed-note': legacyRun(openUnconfirmed, (record, { name, id }) => withRevision(() => record.note(name, id))),
  // clear answers nothing: the entry is gone from the record, or it was never there.
  'unconfirmed-clear': legacyRun(openUnconfirmed, (record, { name }) => { record.clear(name); return true; }),
};
const adapter = {
  'dashboard-note': adapterRun(DASHBOARD_RECORD, dashboardEntries, dashboardText, (entries, { name, id }) => {
    const key = dashboardNameKey(name);
    if (entries.get(key) && entries.get(key).id === id) return 'unchanged';
    entries.set(key, { name, id });
    return 'done';
  }),
  'dashboard-clear': adapterRun(DASHBOARD_RECORD, dashboardEntries, dashboardText, (entries, { name }) => (entries.delete(dashboardNameKey(name)) ? 'done' : 'kept')),
  'unconfirmed-note': adapterRun(UNCONFIRMED_RECORD, unconfirmedEntries, unconfirmedText, (entries, { name, id }) => {
    entries.set(webResources.keyOf(name), { name, id, rev: REVISION });
    return 'done';
  }),
  'unconfirmed-clear': adapterRun(UNCONFIRMED_RECORD, unconfirmedEntries, unconfirmedText, (entries, { name }) => {
    entries.delete(webResources.keyOf(name));
    return 'done';
  }),
};

module.exports = { legacy, adapter, ENV, APP, SOLUTION, FINGERPRINT, REVISION, DASHBOARD_RECORD, UNCONFIRMED_RECORD, dashboardText, unconfirmedText };
