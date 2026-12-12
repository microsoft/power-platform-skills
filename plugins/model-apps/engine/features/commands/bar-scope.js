'use strict';
// A command bar's delete scope, as teardown enumerates it and as the SDK does, and the line a dry run shows for it.
//
// Teardown deletes a command bar only on a table the spec creates (`ownsTable`): no other app can have buttons on a brand-new table,
// while the bar of an existing one may carry buttons this spec never made, and nothing deletes one button alone (host/sdk-teardown.js,
// KIND_HANDLERS.commands). Two reads name the bar's rows:
//   - teardown's own, by the table's NAME:  GET appactions?$select=appactionid,_parentappactionid_value&$filter=contextvalue eq '<table>'
//   - the SDK's (SDK commit ac96a6ebc8eb, barFilter), by the table's ID: $filter=_contextentity_value eq <EntityMetadataId>, or the
//     name filter above when it has no id; read to the last page.
// Each row looks like { appactionid, _parentappactionid_value, contextvalue?, _contextentity_value? }; a top-level button has a null
// parent, and a flyout is three levels deep (anchor, group, buttons).
//
// The two reads can disagree: a row bound by name only (no table id), a row of a same-named table that was re-created (another id),
// a button nested under a row outside the bar, or one added after the dry run. A delete of either set alone then removes rows the
// other did not name - rows the preview never showed - so commandBarScope refuses unless both reads, read to their last page, agree
// with each other AND with the snapshot the maker reviewed: the same table (name and metadata id), the same rows at the same versions.
// Not one row more (added since), not one fewer (gone or moved since), no row twice, no row the two reads describe differently, no row
// whose version is a wildcard (`*`) or no ETag, and no row whose parent or table reference is not an id (a malformed row is never
// read as a top-level one). An apply-time read is never a substitute for what the maker saw. It is the check a conditional bar delete
// runs before its one change set; nothing calls it yet.
const { odataLit } = require('../../contract/odata.js');
const { concreteVersion } = require('../../contract/row-version.js');

const FOREIGN_BAR_REASON = "command bar on an existing/external table is not deleted \u2014 the SDK deletes the whole bar and cannot scope to this spec's buttons (per-button delete unsupported); remove it manually if intended";

const MISMATCH_WORDS = {
  onlyByName: 'bound to the table by name only',
  onlyByTableId: 'bound to the table id but not named by the name read',
  wrongTable: 'bound to another table',
  parentOutside: 'nested under a row outside the bar',
  cyclic: 'in a parent cycle',
  duplicate: 'read twice by one read',
  contradictory: 'described differently by the two reads',
  added: 'not in the reviewed preview',
  missing: 'in the reviewed preview but not in the bar now',
  changed: 'at another version than the reviewed one, or with none',
};
const EMPTY_MISMATCH = () => Object.fromEntries(Object.keys(MISMATCH_WORDS).map((k) => [k, []]));
const idOf = (value) => (typeof value === 'string' && value ? value.toLowerCase() : null);
// A row's version: the concrete OData ETag its read answered (engine/contract/row-version.js). Null for none, a wildcard (`*`) or a
// non-string (a bare versionnumber is no ETag) - and then no delete of it can be conditional, so it is never in an approved scope.
const versionOf = (row) => concreteVersion(row && row['@odata.etag']);
const scopeInput = (message) => Object.assign(new Error(message), { scopeInput: true });
// The field each read selects by, which every row it answers must carry as a non-empty string - an explicit null there is a row the
// filter did not select by what it says: the name read's `contextvalue`, the table-id read's `_contextentity_value`.
const BOUND_BY = { name: 'contextvalue', 'table id': '_contextentity_value' };
const nullOrId = (v) => v === null || v === undefined || (typeof v === 'string' && v !== '');
const sameRow = (a, b) => idOf(a._parentappactionid_value) === idOf(b._parentappactionid_value)
  && versionOf(a) === versionOf(b)
  && (a.contextvalue === undefined || b.contextvalue === undefined || idOf(a.contextvalue) === idOf(b.contextvalue))
  && (a._contextentity_value === undefined || b._contextentity_value === undefined || idOf(a._contextentity_value) === idOf(b._contextentity_value));

// The scope of a command bar delete, or why there is none. Input:
//   { entity, metadataId, ownsTable,        the table now: its logical name and EntityMetadataId, and whether the spec creates it
//     contextRows, barRows,                 the two reads' rows (by name, by table id)
//     complete: { byName, byTableId },      true only when that read was followed to its last page - a capped or failed read is not "all"
//     preview: { entity, metadataId, rows: [{ id, version }], complete } }   the snapshot the dry run showed the maker
// Findings: 'bad-input', 'not-owned' (FOREIGN_BAR_REASON: an existing table's bar is never deleted), 'incomplete' (a read not to its last
// page), 'unreviewed' (no complete snapshot), 'table-changed' (another table, or one whose identity is unknown, than the one reviewed),
// 'scope-mismatch' (`mismatch`: each list row ids, in first-read order). `members` is the agreed set, children first by real ancestor
// depth (ties in read order) - the order a parent with children left is never deleted in - each { id, version }. Total: any input
// answers, and a shape it cannot read is `bad-input`.
function commandBarScope(input) {
  const refuse = (finding, detail) => ({ ok: false, finding, detail, members: [], mismatch: EMPTY_MISMATCH() });
  try {
    if (!input || typeof input !== 'object') return refuse('bad-input', 'the scope input is not an object');
    const { entity, metadataId = null, ownsTable, contextRows, barRows, complete, preview } = input;
    if (typeof entity !== 'string' || !entity) return refuse('bad-input', 'the table name is missing');
    if (ownsTable !== true) return refuse('not-owned', FOREIGN_BAR_REASON);
    if (!Array.isArray(contextRows) || !Array.isArray(barRows)) return refuse('bad-input', 'both reads of the bar must be lists of rows');
    const table = entity.toLowerCase();
    if (!complete || complete.byName !== true || complete.byTableId !== true) return refuse('incomplete', `a read of the command bar of ${table} did not reach its last page, so what it holds is not known; nothing is deleted`);
    if (!preview || typeof preview !== 'object' || preview.complete !== true || !Array.isArray(preview.rows)) return refuse('unreviewed', `no complete reviewed snapshot of the command bar of ${table} is held; run the dry run again and review it`);
    const tableId = idOf(metadataId);
    if (!tableId || idOf(preview.entity) !== table || idOf(preview.metadataId) !== tableId) return refuse('table-changed', `the table ${table} is not the one the reviewed snapshot names (or its identity is unknown); run the dry run again`);
    const mismatch = EMPTY_MISMATCH();
    const read = (rows, which) => {
      const byId = new Map();
      for (const row of rows) {
        const id = row && typeof row === 'object' ? idOf(row.appactionid) : null;
        if (!id) throw scopeInput(`a row of the ${which} read carries no appactionid`);
        const boundBy = row[BOUND_BY[which]];
        if (typeof boundBy !== 'string' || !boundBy) throw scopeInput(`row ${id} of the ${which} read does not name the table it was read by (${BOUND_BY[which]})`);
        // A parent reference is an id or none: a number, an object or an empty string is never read as "top-level".
        if (!nullOrId(row._parentappactionid_value) || !nullOrId(row.contextvalue) || !nullOrId(row._contextentity_value)) throw scopeInput(`row ${id} of the ${which} read has a parent or table reference that is not an id`);
        if (!byId.has(id)) byId.set(id, row);
        else if (!mismatch.duplicate.includes(id)) mismatch.duplicate.push(id);
      }
      return byId;
    };
    const byName = read(contextRows, 'name');
    const byTableId = read(barRows, 'table id');
    const rows = new Map([...byName]);
    for (const [id, row] of byTableId) {
      if (!rows.has(id)) rows.set(id, row);
      else if (!sameRow(rows.get(id), row)) mismatch.contradictory.push(id);
    }
    const shown = new Map();
    for (const r of preview.rows) {
      const id = r && typeof r === 'object' ? idOf(r.id) : null;
      if (!id) throw scopeInput('a row of the reviewed snapshot carries no id');
      if (shown.has(id)) { if (!mismatch.duplicate.includes(id)) mismatch.duplicate.push(id); continue; }
      shown.set(id, concreteVersion(r.version));
    }
    for (const [id, row] of rows) {
      if (!byTableId.has(id)) mismatch.onlyByName.push(id);
      if (!byName.has(id)) mismatch.onlyByTableId.push(id);
      for (const seen of [byName.get(id), byTableId.get(id)].filter(Boolean)) {
        const boundId = idOf(seen._contextentity_value);
        const boundName = idOf(seen.contextvalue);
        if ((boundId && boundId !== tableId) || (boundName && boundName !== table)) { mismatch.wrongTable.push(id); break; }
      }
      for (const seen of [byName.get(id), byTableId.get(id)].filter(Boolean)) {
        const parent = idOf(seen._parentappactionid_value);
        if (parent && !rows.has(parent)) { mismatch.parentOutside.push(id); break; }
      }
      if (!shown.has(id)) mismatch.added.push(id);
      else if (!versionOf(row) || shown.get(id) !== versionOf(row)) mismatch.changed.push(id);
    }
    for (const id of shown.keys()) if (!rows.has(id)) mismatch.missing.push(id);
    // Depth by walking parent pointers, bounded by the row count: a pointer cycle is reported, never followed for ever.
    const depth = new Map();
    for (const id of rows.keys()) {
      let d = 0;
      let cur = id;
      const seen = new Set([id]);
      for (;;) {
        const parent = idOf(rows.get(cur)._parentappactionid_value);
        if (!parent || !rows.has(parent)) break;
        if (seen.has(parent)) { mismatch.cyclic.push(id); break; }
        seen.add(parent);
        cur = parent;
        d += 1;
      }
      depth.set(id, d);
    }
    const order = [...rows.keys()];
    const members = order.slice().sort((a, b) => depth.get(b) - depth.get(a) || order.indexOf(a) - order.indexOf(b)).map((id) => ({ id, version: versionOf(rows.get(id)) }));
    return Object.values(mismatch).some((ids) => ids.length)
      ? { ok: false, finding: 'scope-mismatch', detail: describeMismatch(table, mismatch), members, mismatch }
      : { ok: true, finding: null, detail: null, members, mismatch };
  } catch (e) {
    return refuse('bad-input', e && e.scopeInput ? e.message : 'the scope input could not be read');
  }
}

function describeMismatch(table, mismatch) {
  const parts = Object.keys(MISMATCH_WORDS).filter((k) => mismatch[k].length).map((k) => `${mismatch[k].length} ${MISMATCH_WORDS[k]} (${mismatch[k].join(', ')})`);
  return `the command bar of ${table} is not the scope that was reviewed: ${parts.join('; ')}; nothing is deleted`;
}

// The dry run's line for a command bar step: what today's apply deletes, said as it does it (host/sdk-teardown.js KIND_HANDLERS.commands:
// one listing of at most 200 rows by name, deleted children first, a listing that fails read as none, then the SDK's bar delete) - not
// a promise that every row is found. Text only: the dry run sends no read for it. `target` is the plan step's ({ entity, ownsTable }).
// Before it, the line was the bare label: "command bar for <table>".
function commandBarPreview(label, target) {
  if (!target || target.ownsTable !== true) return `${label} (kept \u2014 ${FOREIGN_BAR_REASON})`;
  const table = String(target.entity);
  return `${label} (would delete \u2014 the command bar of ${table}, a table this spec creates: first the command rows a listing finds bound to it (contextvalue eq '${odataLit(table)}', at most 200, children first; a listing that fails deletes none of them), then the bar; buttons on other tables are not touched)`;
}

module.exports = { FOREIGN_BAR_REASON, commandBarScope, commandBarPreview };
