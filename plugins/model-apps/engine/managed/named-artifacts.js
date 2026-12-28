'use strict';
// The ids this workspace's builds gave the ordinary views and charts they created, kept so that a build run again finds its own row. The
// SDK's lookup by name (`findArtifact`) reads the published layer only, so a view or chart that was saved and never published - the build
// stopped before its table's publish (one the customization lock refused, a run cut off) - is not in it, and the same command run again
// would create it a second time. The name cannot be asked of the saved layer instead: a row of that name there may be another maker's
// unpublished work, which this build must neither change nor publish. So only the exact id a build here recorded is taken, and only when
// the saved layer answers it as the row recorded: the same name on the same table, not managed and not deleted. With no record (another
// workspace, a cleared one) the build does what it does for any name it does not find: it creates its own.
//
// One file per kind, environment, app, solution, table and name, written before the create is sent:
//   saved-artifact.<sha256 of that tuple>.json
//   { "schemaVersion": 1, "type": "chart", "environmentFingerprint": "<sha256 of the origin>", "appUniqueName": "contoso_app",
//     "solutionUniqueName": "contoso", "table": "contoso_log", "nameKey": "logs by kind", "id": "<guid>", "wrote": "create" }
// `wrote` is "description" once a build wrote the description of a chart that is there: such a chart is found by its name, and nothing the
// service answers an ordinary rebuild says that the text was never published, so the record does, until its table is published.
// The files are the writer's `stores.viewContinuations` (engine/ports/writer.js), whose hosts read a record through isSavedArtifactRecord.
// A record that cannot be written or read is no record: it only helps a later run, so it never stops this one. It gives no ownership and
// no authority to delete.
const { sha256 } = require('../support/hash.js');
const { normalizeGuid } = require('../contract/canonical.js');
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { BuildHalt } = require('../transport/halt.js');
const { RETRY, retryPolicyFor } = require('../transport/retry-policy.js');

const PREFIX = 'saved-artifact.';
const SCHEMA_VERSION = 1;
const KINDS = {
  view: { set: 'savedqueries', id: 'savedqueryid', table: 'returnedtypecode', phase: 'views' },
  chart: { set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid', table: 'primaryentitytypecode', phase: 'charts' },
};
const SCOPE = ['type', 'environmentFingerprint', 'appUniqueName', 'solutionUniqueName', 'table', 'nameKey'];
const FIELDS = [...SCOPE, 'schemaVersion', 'id', 'wrote'].sort().join();
const lower = (value) => String(value == null ? '' : value).toLowerCase();
const nameKeyOf = (name) => lower(name).trim(); // Dataverse compares names without case
const fileOf = (record) => `${PREFIX}${sha256(JSON.stringify(SCOPE.map((k) => record[k])))}.json`;

/** Whether `record`, read from the file `name`, is one this module wrote for the scope its name hashes. */
const isSavedArtifactRecord = (record, name) => Boolean(record && typeof record === 'object' && !Array.isArray(record) && Object.keys(record).sort().join() === FIELDS
  && record.schemaVersion === SCHEMA_VERSION && Object.hasOwn(KINDS, record.type) && SCOPE.every((k) => typeof record[k] === 'string' && record[k] !== '')
  && typeof record.id === 'string' && normalizeGuid(record.id) === record.id && (record.wrote === 'create' || record.wrote === 'description') && fileOf(record) === name);

// componentstate of a solution component: 0 Published, 1 Unpublished, 2 Deleted, 3 Deleted Unpublished. Any other value is one this
// build does not know, so it says neither that the row can be used nor that it is gone.
// See https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/savedquery
const USABLE = [0, 1];
const DELETED = [2, 3];

// The id of the recorded row while the saved layer still holds it as recorded, or null when it is not there or is not that row any more:
//   GET /savedqueries(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid,name,returnedtypecode,ismanaged,componentstate
//   200 { "savedqueryid": "<id>", "name": "All Logs", "returnedtypecode": "contoso_log", "ismanaged": false, "componentstate": 1 }
//   404 { "error": { "code": "0x80040217", "message": "savedquery With Id = <id> Does Not Exist" } }     the one answer that is "not there"
// Any other answer says nothing about the row, and creating the artifact then could make a second one, so it stops the build.
async function recordedRow(provision, record, name) {
  const kind = KINDS[record.type];
  const unread = (why, { thrown, status }) => new BuildHalt(`could not read the ${record.type} '${name}' an earlier run of this build created (${record.id}): ${why}. It was not created again, since that could make a second one. `
    + 'Run the command again once the environment answers.', { phase: kind.phase, code: 'SAVED_ARTIFACT_UNREAD', recoverable: true,
      ...(thrown ? { cause: thrown, retry: retryPolicyFor(thrown) } : { retry: RETRY.SERVICE, retryText: why, ...(status ? { statusCode: status } : {}) }) });
  let res;
  try {
    res = await requestClientOf(provision).get(`/${kind.set}(${record.id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=${kind.id},name,${kind.table},ismanaged,componentstate`);
  } catch (thrown) {
    throw unread((thrown && thrown.message) || String(thrown), { thrown });
  }
  const status = res && res.status;
  const answered = status >= 200 && status < 300;
  const row = res && res.body && typeof res.body === 'object' ? res.body : {};
  const error = row.error || row.Error;
  if (status === 404 && error && lower(error.code) === '0x80040217') return null;
  if (!answered || normalizeGuid(String(row[kind.id] || '')) !== record.id || typeof row.name !== 'string' || typeof row[kind.table] !== 'string'
    || typeof row.ismanaged !== 'boolean' || ![...USABLE, ...DELETED].includes(row.componentstate)) {
    const why = answered ? 'the answer does not say it is that row, or its state' : `HTTP ${status}`;
    throw unread(why, { status });
  }
  return nameKeyOf(row.name) === record.nameKey && lower(row[kind.table]) === record.table && !row.ismanaged && USABLE.includes(row.componentstate) ? record.id : null;
}

/**
 * This build's records. `type` is 'view' or 'chart' and `def` the artifact's definition ({ name, entityLogicalName }).
 *   note(type, def, id, wrote?)     records the id, before the write is sent; answers how to put back what was recorded before it
 *   find(type, def)                 the id of the recorded row that is still there, as a promise; null, with nothing asked, when none is recorded
 *   owesDescription(type, def, id)  whether a description a build wrote on that row was not seen published
 *   described(type, def)            its table was published: nothing of it is owed any more
 * A build with no workspace, or a caller with no such store, keeps none.
 */
function savedArtifacts({ ports, opts, provision }, { app, solution }) {
  const store = ports && ports.stores && ports.stores.viewContinuations;
  const dir = store && ports.leases && ports.leases.workspaceOf(opts);
  let environment;
  const scopeOf = (type, def) => {
    if (environment === undefined) environment = require('../state/page-ownership-records.js').createPageOwnershipRecords({ url: ports.url, ...(ports.hash ? { hash: ports.hash } : {}) }).environmentFingerprint(opts.env);
    return { type, environmentFingerprint: environment, appUniqueName: lower(app), solutionUniqueName: lower(solution), table: lower(def.entityLogicalName), nameKey: nameKeyOf(def.name) };
  };
  const read = (type, def) => {
    if (!dir) return null;
    try { return store.readRecord(dir, fileOf(scopeOf(type, def))); } catch { return null; }
  };
  const amend = (type, def, change) => {
    if (!dir) return;
    try { const scope = scopeOf(type, def); store.amendRecord(dir, fileOf(scope), (now) => change(now, scope)); } catch { /* no record: see the head of this file */ }
  };
  return {
    note: (type, def, id, wrote = 'create') => {
      const own = normalizeGuid(id);
      // An id that is no GUID names no row, and a record of it would stop the next attempt on a read of nothing.
      if (!own) return () => {};
      const before = read(type, def);
      amend(type, def, (now, scope) => ({ schemaVersion: SCHEMA_VERSION, ...scope, id: own, wrote }));
      return () => amend(type, def, (now) => before || (now ? false : null));
    },
    find: (type, def) => { const record = read(type, def); return record && recordedRow(provision, record, def.name); },
    owesDescription: (type, def, id) => { const record = read(type, def); return Boolean(record) && record.wrote === 'description' && record.id === normalizeGuid(id); },
    described: (type, def) => amend(type, def, (now) => (now && now.wrote === 'description' ? false : null)),
  };
}

/**
 * The SDK as it reads one view or chart that was never published. Its load of an artifact, and its push of one, first read the row by its
 * id plainly, for its version, and the service answers that read 404 while only the saved layer holds the row (live-verified):
 *   GET /savedqueries(<id>)?$select=savedqueryid
 *   -> GET /savedqueries(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid     the same row, and its version, as saved
 * So that one read is asked of the saved layer; every other request is the SDK's own. The view shares the SDK's workspace. The SDK itself for
 * a row that was published (`neverPublished` false).
 */
function readingSaved(provision, type, id, neverPublished = true) {
  if (!neverPublished || !provision || typeof provision.withTransport !== 'function') return provision;
  const row = new RegExp(`(/${KINDS[type].set}\\(${normalizeGuid(id)}\\))(?=\\?|$)`, 'i');
  return provision.withTransport((transport) => Object.create(transport, {
    get: { enumerable: true, configurable: true, value: (url, ...rest) => transport.get(String(url).replace(row, '$1/Microsoft.Dynamics.CRM.RetrieveUnpublished()'), ...rest) },
  }));
}

/** Whether this attempt's data model created the table: only the answer of its own create carries a MetadataId. */
const madeByDataModel = (dataModel, logical) => Object.values((dataModel && dataModel.entities) || {}).some((t) => t && t.metadataId && t.logicalName === logical);

module.exports = { savedArtifacts, readingSaved, isSavedArtifactRecord, madeByDataModel, PREFIX };
