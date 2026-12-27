'use strict';
// The tables that still owe a publish for a chart a build wrote. A chart is not pushed again on a rebuild, so once its create or its
// description is saved nothing about it differs any more, and a run stopped before its table's publish (one the customization lock
// refused) would leave nothing that asks for it: a view or a form of the table does, but a table may have a chart alone. So the build
// notes the table when it writes the chart, and the note goes when the table's publish is done.
//
// One file per environment and table, in the workspace:
//   chart-publish-owed.<sha256 of the two>.json
//   { "schemaVersion": 1, "environmentFingerprint": "<sha256 of the origin>", "table": "contoso_log" }
// The files are the writer's `stores.viewContinuations` (engine/ports/writer.js), whose hosts read one through isChartPublishDebt. A note
// that cannot be written or read is no note: it asks for a publish, nothing else, and never stops a build. Nothing is sent for it.
const { sha256 } = require('../support/hash.js');

const PREFIX = 'chart-publish-owed.';
const lower = (value) => String(value == null ? '' : value).toLowerCase();
const fileOf = ({ environmentFingerprint, table }) => `${PREFIX}${sha256(JSON.stringify([environmentFingerprint, table]))}.json`;

/** Whether `record`, read from the file `name`, is one this module wrote. */
const isChartPublishDebt = (record, name) => Boolean(record && typeof record === 'object' && Object.keys(record).sort().join() === 'environmentFingerprint,schemaVersion,table'
  && record.schemaVersion === 1 && typeof record.environmentFingerprint === 'string' && typeof record.table === 'string' && fileOf(record) === name);

/** The notes of this build's workspace, by table: `owe`, `owed` and `paid`. A build with no workspace, or a caller with no such store, keeps none. */
function chartPublishDebt({ ports, opts }) {
  const store = ports && ports.stores && ports.stores.viewContinuations;
  const quiet = (work) => { try { return work(); } catch { return null; /* no note: see the head of this file */ } };
  const dir = store && quiet(() => ports.leases.workspaceOf(opts));
  const recordOf = (table) => ({
    schemaVersion: 1,
    environmentFingerprint: require('../state/page-ownership-records.js').createPageOwnershipRecords({ url: ports.url, ...(ports.hash ? { hash: ports.hash } : {}) }).environmentFingerprint(opts.env),
    table: lower(table),
  });
  const owed = (table) => Boolean(dir && quiet(() => store.readRecord(dir, fileOf(recordOf(table)))));
  return {
    owed,
    owe: (table) => { if (dir) quiet(() => { const record = recordOf(table); store.amendRecord(dir, fileOf(record), (now) => (now ? null : record)); }); },
    paid: (table) => { if (owed(table)) quiet(() => store.amendRecord(dir, fileOf(recordOf(table)), (now) => (now ? false : null))); },
  };
}

module.exports = { chartPublishDebt, isChartPublishDebt, PREFIX };
