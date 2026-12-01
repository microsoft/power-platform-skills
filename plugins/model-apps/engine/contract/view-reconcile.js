'use strict';
// The pure App Spec contract half of engine/features/views/reconcile.js, which re-exports these names.
const { normalizeGuid } = require('./reconcile-common.js');

const NAME_RE = /^[a-z_][a-z0-9_]{0,127}$/i;
const LINK_TYPES = new Set(['inner', 'outer']);
const BLANK_NAME_PATH = 'views[].name';

/** True when a view spec opted into declared reconciliation; anything else keeps the legacy union path. */
function isDeclaredView(v) {
  return !!v && v.reconcile === 'declared';
}

/**
 * The plan key of a declared view that compiles: its authored `key`, else `<table>/<name>`. The one rule, shared by the
 * planner and by the stable create catalog (creates-stable-build.js), so a create is always looked up under the key it
 * was reserved for.
 */
function declaredViewKey(v) {
  return typeof v.key === 'string' && v.key ? v.key : `${String(v.entity).toLowerCase()}/${v.name}`;
}

const lc = (s) => String(s).toLowerCase();
const refNameOf = (link) => lc(link.alias || link.name);
// The spec is parsed JSON, so a field meant to be text may be a number, a list or an object, and `{"toString": 1}` is valid JSON that
// makes String() throw. An earlier release coerced every one of them with String(), and a spec that built then must build the same
// now, so each value is still read as String() reads it (["p"] -> "p", 7 -> "7"); only a value String() cannot convert is a finding
// here instead of a TypeError. A value is refused beyond that only where the old coercion built a view the maker did not write:
// an object or a list as a filter value or source column became "[object Object]", "" or "a,b".
const isText = (x) => typeof x === 'string';
const textOf = (x) => { try { return String(x); } catch { return undefined; } };
const oneValue = (x) => x === null || typeof x !== 'object' || (Array.isArray(x) && x.length === 1 && x[0] !== null && typeof x[0] !== 'object');
const JOIN_REF = 'relatedEntity must be the alias or name of a declared join';

function compileConditions(list, { at, entity, refs, resolveValue, errors }) {
  const conditions = [];
  const groups = [];
  (list || []).forEach((f, i) => {
    if (!f || typeof f !== 'object' || typeof f.attr !== 'string' || !NAME_RE.test(f.attr)) {
      errors.push({ path: `${at}[${i}]`, message: 'a filter needs attr (a column logical name)' });
      return;
    }
    if (f.relatedEntity !== undefined && textOf(f.relatedEntity) === undefined) { errors.push({ path: `${at}[${i}].relatedEntity`, message: JOIN_REF }); return; }
    const scope = f.relatedEntity === undefined ? undefined : lc(f.relatedEntity);
    if (scope !== undefined && (!refs || !refs.has(scope))) {
      errors.push({ path: `${at}[${i}].relatedEntity`, message: `'${f.relatedEntity}' is not the alias or name of a declared join` });
      return;
    }
    // A condition on a joined table resolves its choice labels on THAT table: `statecode: 'Open'` on
    // a joined contact is contact's option set, not the view's own table's.
    const table = scope !== undefined ? refs.get(scope) : entity;
    const attr = lc(f.attr);
    // A falsy op was always "eq"; any other op that is not text was sent as operator="7" or "[object Object]", which the read-back never
    // matches, so every build of it stopped unfinished.
    if (f.op && !isText(f.op)) { errors.push({ path: `${at}[${i}].op`, message: 'op must be text' }); return; }
    const op = f.op || 'eq';
    const scoped = (c) => (scope ? { ...c, entityname: scope } : c);
    if (op === 'in' || op === 'not-in') {
      if (!Array.isArray(f.values) || f.values.length === 0) {
        errors.push({ path: `${at}[${i}].values`, message: `'${op}' needs a non-empty values list` });
        return;
      }
      // As viewDef builds it: the SDK's typed condition is single-valued, so in/not-in become a
      // nested or/and group of eq/ne conditions.
      const subOp = op === 'in' ? 'eq' : 'ne';
      if (!f.values.every(oneValue)) { errors.push({ path: `${at}[${i}].values`, message: 'values must be text, numbers or true/false' }); return; }
      groups.push({ type: op === 'in' ? 'or' : 'and', conditions: f.values.map((x) => scoped({ attribute: attr, operator: subOp, value: String(resolveValue(table, attr, x)) })), groups: [] });
      return;
    }
    if (!oneValue(f.value)) { errors.push({ path: `${at}[${i}].value`, message: 'value must be text, a number or true/false' }); return; }
    const cond = { attribute: attr, operator: op };
    if (f.value !== undefined) cond.value = String(resolveValue(table, attr, f.value));
    conditions.push(scoped(cond));
  });
  return { conditions, groups };
}

/**
 * Compile a declared view spec into the typed parts it owns. Pure.
 * @param {object} v  the App Spec view
 * @param {object} [o] { primaryName, resolveValue(entity, attr, value) } — resolveValue maps an option
 *                     label to its value as viewDef's resolveFilterValue does; default is String.
 * @returns {{ errors: Array<{path,message}>, intent: object|null }}
 */
function compileViewIntent(v, o = {}) {
  const errors = [];
  const at = 'views[]';
  const resolveValue = typeof o.resolveValue === 'function' ? o.resolveValue : (_e, _a, x) => x;
  // A blank name is refused as a missing one, as compileChartIntent does: the view's key and its stable create id are made from it.
  // It is its own finding (path `views[].name`) and compilation goes on, so validation can soften only it for a spec an earlier
  // release built, while any other fault of the same view is still found and stays fatal.
  if (!v || typeof v.entity !== 'string' || typeof v.name !== 'string') {
    return { errors: [{ path: at, message: 'a view needs entity and name' }], intent: null };
  }
  if (!v.name.trim()) errors.push({ path: BLANK_NAME_PATH, message: 'a view needs entity and name' });
  const entity = lc(v.entity);
  if (v.viewId !== undefined && (textOf(v.viewId) === undefined || !normalizeGuid(v.viewId))) errors.push({ path: `${at}.viewId`, message: 'viewId must be a GUID' });

  const links = [];
  const refs = new Map(); // alias-or-name -> joined table logical name
  (v.linkEntities || []).forEach((l, i) => {
    const p = `${at}.linkEntities[${i}]`;
    if (!l || typeof l !== 'object') { errors.push({ path: p, message: 'a join must be an object' }); return; }
    for (const k of ['name', 'from', 'to']) {
      if (typeof l[k] !== 'string' || !NAME_RE.test(l[k])) errors.push({ path: `${p}.${k}`, message: `${k} must be a logical name` });
    }
    if (l.alias !== undefined && (typeof l.alias !== 'string' || !NAME_RE.test(l.alias))) errors.push({ path: `${p}.alias`, message: 'alias must be a simple name' });
    if (l.linkType !== undefined && !LINK_TYPES.has(l.linkType)) errors.push({ path: `${p}.linkType`, message: 'linkType must be inner or outer' });
    // A from/to/alias that is not text is already a finding above, so the link is never built; only the ref (which other findings
    // quote) is still read as String() read it, and an alias String() cannot convert is read as absent.
    if (typeof l.name !== 'string') return;
    const ref = lc(l.alias && textOf(l.alias) !== undefined ? l.alias : l.name);
    if (refs.has(ref)) errors.push({ path: `${p}.alias`, message: `two joins are both called '${ref}'; give each its own alias` });
    refs.set(ref, lc(l.name));
    const link = { name: lc(l.name), from: lc(isText(l.from) ? l.from : ''), to: lc(isText(l.to) ? l.to : '') };
    if (isText(l.alias) && l.alias) link.alias = lc(l.alias);
    if (l.linkType) link.linkType = l.linkType;
    if (l.filters !== undefined) {
      const c = compileConditions(l.filters, { at: `${p}.filters`, entity: link.name, refs: null, resolveValue, errors });
      link.filters = { type: 'and', conditions: c.conditions, groups: c.groups };
    }
    links.push(link);
  });

  const columns = [];
  const seenCols = new Set();
  const declaredCols = v.columns && v.columns.length ? v.columns : (o.primaryName ? [o.primaryName] : []);
  declaredCols.forEach((c, i) => {
    const p = `${at}.columns[${i}]`;
    const col = typeof c === 'string' ? { name: c } : c;
    if (!col || typeof col.name !== 'string' || !/^[a-z_][a-z0-9_.]{0,255}$/i.test(col.name)) {
      errors.push({ path: p, message: 'a column needs a logical name' });
      return;
    }
    const out = {};
    if (col.relatedEntity !== undefined && textOf(col.relatedEntity) === undefined) { errors.push({ path: `${p}.relatedEntity`, message: JOIN_REF }); return; }
    if (col.relatedEntity !== undefined) {
      const scope = lc(col.relatedEntity);
      if (!refs.has(scope)) { errors.push({ path: `${p}.relatedEntity`, message: `'${col.relatedEntity}' is not the alias or name of a declared join` }); return; }
      if (!oneValue(col.sourceAttribute)) { errors.push({ path: `${p}.sourceAttribute`, message: 'sourceAttribute must be a column logical name' }); return; }
      const source = lc(col.sourceAttribute || col.name.split('.').pop());
      out.name = col.name.includes('.') ? lc(col.name) : `${scope}.${source}`;
      out.relatedEntity = scope;
      out.sourceAttribute = source;
    } else {
      if (col.name.includes('.')) { errors.push({ path: `${p}.relatedEntity`, message: 'a joined-table column must name its join in relatedEntity' }); return; }
      out.name = lc(col.name);
    }
    if (col.width !== undefined) {
      if (!Number.isInteger(col.width) || col.width < 0) { errors.push({ path: `${p}.width`, message: 'width must be a whole number of pixels' }); return; }
      out.width = col.width;
    }
    if (seenCols.has(out.name)) { errors.push({ path: p, message: `column '${out.name}' is listed twice` }); return; }
    seenCols.add(out.name);
    columns.push(out);
  });

  const base = compileConditions(v.filters, { at: `${at}.filters`, entity, refs, resolveValue, errors });
  if (v.activeOnly !== false) base.conditions.unshift({ attribute: 'statecode', operator: 'eq', value: '0' });
  const sort = [];
  (v.sort || []).forEach((s, i) => {
    if (!s || typeof s.attr !== 'string' || !NAME_RE.test(s.attr)) { errors.push({ path: `${at}.sort[${i}]`, message: 'a sort needs attr' }); return; }
    if (s.relatedEntity !== undefined && textOf(s.relatedEntity) === undefined) { errors.push({ path: `${at}.sort[${i}].relatedEntity`, message: JOIN_REF }); return; }
    const scope = s.relatedEntity === undefined ? '' : lc(s.relatedEntity);
    if (scope && !refs.has(scope)) { errors.push({ path: `${at}.sort[${i}].relatedEntity`, message: `'${s.relatedEntity}' is not the alias or name of a declared join` }); return; }
    // '' is EXPLICITLY the view's own table (SortExpression.entityname, cds-maker-sdk.v2.d.ts): a declared
    // sort without a join must not inherit the scope an old <order> had.
    sort.push({ attribute: lc(s.attr), descending: s.dir === 'desc', entityname: scope });
  });

  if (errors.length) return { errors, intent: null };
  const intent = {
    key: declaredViewKey(v),
    entity,
    name: v.name,
    viewId: v.viewId !== undefined ? normalizeGuid(v.viewId) : '',
    columns,
    filters: { type: 'and', conditions: base.conditions, groups: base.groups },
    sort,
    linkEntities: links,
    description: typeof v.description === 'string' && v.description.trim() ? v.description.trim() : undefined,
  };
  return { errors, intent };
}

module.exports = {
  isDeclaredView,
  declaredViewKey,
  lc,
  refNameOf,
  compileViewIntent,
  BLANK_NAME_PATH,
};
