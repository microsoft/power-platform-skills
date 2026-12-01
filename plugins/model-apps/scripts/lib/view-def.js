'use strict';
// A spec view as the SDK view definition the build creates and verify compares with (pure).
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const { entityByLogical } = require('../../engine/contract/_graph.js');
const { choiceValueMap } = require('../../engine/contract/app-spec.js');

// Resolve a view-filter value: a Choice/MultiChoice label becomes its option int; everything
// else (raw ints, strings, ISO dates) passes through. No-value operators omit the value entirely.
//
// `resolution` (ADO 6691114, engine/features/views/filter-labels.js) is what the build resolved against the
// ENVIRONMENT's option metadata before it wrote any view. It answers first, because the spec can only prove
// a value for an option set this build created: 100000000 + index is wrong for a global choice that already
// existed with other values, and the spec says nothing of a column it does not declare. Without one — a
// caller with no environment to read, `viewDef(spec, v)` in a test — this is the spec-only rule it always was.
//
// The spec-only rule goes through `choiceValueMap`, the SHARED rule, rather than `options.indexOf(val)`.
// Two reasons, and the first is a real defect the naive version had: a LOCALIZED option is an
// object (`{ "1033": "Open", "3082": "Abierto" }`), so `indexOf("Abierto")` returns -1 and the
// LABEL was sent as the value of a numeric picklist condition — an invalid or silently ineffective
// view filter. The second is that `choiceValueMap` also resolves a column bound to a `globalChoice`,
// which the inline-only lookup never did.
function resolveFilterValue(spec, entityLogical, attr, val, resolution) {
  if (typeof val !== 'string') return val;
  const resolved = resolution ? resolution.value(entityLogical, attr, val) : undefined;
  if (resolved !== undefined) return resolved;
  const e = entityByLogical(spec, entityLogical);
  const c = e && (e.columns || []).find((x) => x.schemaName.toLowerCase() === String(attr).toLowerCase());
  if (!c || (c.type !== 'Choice' && c.type !== 'MultiChoice')) return val;
  const byLabel = choiceValueMap(e, spec)[String(c.schemaName).toLowerCase()];
  const hit = byLabel && byLabel[val];
  return typeof hit === 'number' ? hit : val;
}

function primaryNameOf(spec, logical) {
  const e = entityByLogical(spec, logical);
  return e ? e.primaryAttribute.schemaName.toLowerCase() : `${String(logical).toLowerCase()}name`;
}

function viewDef(spec, v, resolution) {
  const entityLogical = v.entity.toLowerCase();
  const cols = (v.columns && v.columns.length ? v.columns : [primaryNameOf(spec, entityLogical)]).map((name, i) => ({ name: String(name).toLowerCase(), width: 100, order: i }));
  const conditions = [];
  const groups = [];
  if (v.activeOnly !== false) conditions.push({ attribute: 'statecode', operator: 'eq', value: '0' });
  for (const f of v.filters || []) {
    const attr = String(f.attr).toLowerCase();
    const op = f.op || 'eq';
    if (op === 'in' || op === 'not-in') {
      const subOp = op === 'in' ? 'eq' : 'ne';
      const vals = (f.values || []).map((x) => resolveFilterValue(spec, entityLogical, attr, x, resolution));
      groups.push({ type: op === 'in' ? 'or' : 'and', conditions: vals.map((x) => ({ attribute: attr, operator: subOp, value: String(x) })), groups: [] });
    } else {
      const cond = { attribute: attr, operator: op };
      if (f.value !== undefined) cond.value = String(resolveFilterValue(spec, entityLogical, attr, f.value, resolution));
      conditions.push(cond);
    }
  }
  return { name: v.name, description: String(v.description || '').trim(), entityLogicalName: entityLogical, queryType: 0, isDefault: false, columns: cols,
    filters: { type: 'and', conditions, groups },
    sort: (v.sort || []).map((s) => ({ attribute: String(s.attr).toLowerCase(), descending: s.dir === 'desc' })) };
}

module.exports = { viewDef, resolveFilterValue, primaryNameOf };
