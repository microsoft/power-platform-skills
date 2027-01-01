'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// The pass's choice reader, and how a declared view or form is identified: by the binding the build recorded, by its pinned id, or by name.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { FORM_TYPE_CODE } = require('../contract/app-spec.js');
const { formLayoutKey } = require('../features/forms/form-layout-reconcile.js');
const { isDeclaredFormOn } = require('../contract/form-order.js');
const { memoizeChoiceReader } = require('../features/tables/filter-labels.js');
const { isDeclaredView, declaredViewKey } = require('../managed/view-reconcile.js');

// The entry of a managed manifest's `pending` or `invalid` list that leaves the declared `family` artifact `key` unsettled: its own
// group's, or the one entry readManagedManifest lists for a binding store it cannot read at all, e.g.
//   { family: 'store', key: 'managed-bindings', reason: '...', code: 'managed-binding-store-unreadable' }
// Such a store holds no group, so without this every declared artifact would look unbound and be found by its pin or name - a
// namesake could pass for it. Views, charts, dashboards, business rules and process flows all ask this one helper, so a family cannot
// miss the store case again. Null when nothing is open for the artifact.
function openBindingIn(list, family, key) {
  return (Array.isArray(list) ? list : []).find((x) => x && ((x.family === family && x.key === key) || x.family === 'store')) || null;
}
// What an artifact openBindingIn found unsettled reports: why, by the entry's code or reason, and that nothing about it is proven.
function notSettledDetail(key, open) {
  return `its managed binding (${key}) is not settled (${open.code || open.reason || 'managed-binding-group-invalid'}) \u2014 unverified, not proven correct`;
}
// What a declared form's bound row (formIdentity) that no longer answers on its table reports: it is missing, and a namesake is not it.
function boundFormAbsent(who) {
  return `${who.by} was not found on its table; a form of the same name is not taken in its place`;
}
// The row a declared workflow (a business rule, family 'rule', or a process flow, 'bpf') is bound to in this workspace's store,
// taken BEFORE any lookup by name: a name read cannot tell the bound row from a same-named one, so a pending rule renamed in Maker
// beside an Active namesake would pass on the namesake's state. Answers
//   null                   the store holds nothing for `key` (or the entry is not declared and nothing of it is pending):
//                          the name check stands, as it always did;
//   { id, pending }        the committed group's root, or the pending attempt's root (host/declared-form-io.js readVerifyManifest
//                          carries it on the pending entry);
//   { id, pending, appliedStatus }
//                          a committed group whose declaration names the status its last build proved ('Active'|'Draft';
//                          a process flow's `declaration.applied.status`). For a flow, an omitted `status` keeps that state
//                          (host/bpf-settlement.js editsOf), so it is the state verify expects; see the flow check;
//   { id: null, pending }  a pending attempt whose row the view does not name: nothing can be checked safely, so it is unverified;
//   { id: null, open }     a declared entry whose group record is not usable, or a store that cannot be read at all (openBindingIn):
//                          which row is its own is not known, so it is unverified and never looked up by name.
// A committed group whose entry is no longer declared is left to the name check here: the build's legacy path reuses the oldest
// namesake for it, and the managed section still holds the group to its bound id.
function boundWorkflowOf(manifest, family, key, declared) {
  if (!manifest) return null;
  const p = (manifest.pending || []).find((x) => x && x.family === family && x.key === key);
  if (p) return { id: p.root && typeof p.root.id === 'string' && p.root.id ? p.root.id : null, pending: true };
  if (!declared) return null;
  const open = openBindingIn(manifest.invalid, family, key);
  if (open) return { id: null, pending: false, open: notSettledDetail(key, open) };
  const g = (manifest.groups || []).find((x) => x && x.family === family && x.key === key);
  if (g && g.root && typeof g.root.id === 'string' && g.root.id) {
    const applied = g.declaration && g.declaration.applied && g.declaration.applied.status;
    return { id: g.root.id, pending: false, ...(applied === 'Active' || applied === 'Draft' ? { appliedStatus: applied } : {}) };
  }
  return null;
}

/**
 * The pass's choice reader, and how a declared view or form is identified: by the binding the build recorded, by its pinned id, or by name.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerBindingIdentity(ctx) {
  const { spec, read, opts } = ctx;

  // Views / charts / forms - by (entity, name) identity.
  //
  // ADO 6691114: a filter's option LABEL is written as the value the ENVIRONMENT holds for it, so the value
  // verify expects has to come from there too - against the spec's own 100000000+n numbering, a value the
  // build resolved live (a global choice that already existed, a column of an existing table) would fail
  // here although it is exactly right. Reader-gated, as the other content checks are: a reader without
  // `choiceAttributes` keeps the spec-only expectation. One read per table for the whole pass.
  const readChoices = typeof read.choiceAttributes === 'function'
    ? memoizeChoiceReader((entity) => read.choiceAttributes(entity, { languageCode: spec.languageCode }))
    : null;
  // #845: which row is the view. A DECLARED view (views[].reconcile "declared") is found as the build finds it (engine/managed/view-reconcile.js
  // planViewReconcile): by the row its managed binding in this workspace (`opts.managedManifest`) records, else by its `viewId` pin,
  // and only then by its name on its table. Two declared views may share one name on one table under two keys (views[].key; a managed
  // download writes one for each view), and the build makes and binds a row for each: the name finds only one of them, so the other
  // view's columns and filters used to be held to its namesake's row and failed. A row read by id must be that id, on the view's
  // table; when it is not there the view is missing, and a view of the same name is not taken in its place. A binding with an attempt
  // still pending, a group record that is not usable, or a binding store that cannot be read at all (openBindingIn) proves nothing
  // yet: the view is unverified (its managed listing says why), never read by its name in place of the row the store may bind.
  // Two or more declared views sharing one name on one table under distinct keys are proven as a group (below). A keyed view that
  // shares its table and name with a view outside such a group (a legacy view, or a key the spec repeats), and has neither binding
  // nor pin, is found by its name as before, but which of the rows of that name it is cannot be told, so its content is unverified
  // rather than held to a row that may be the other view's; a check that fails on such a view names its key. Every other view is
  // read by its name, as it always was.
  const viewGuid = (g) => {
    const s = String(g || '').trim().toLowerCase().replace(/^\{|\}$/g, '');
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) ? s : '';
  };
  const viewNameOn = (v) => `${String(v.entity).toLowerCase()}|${String(v.name).toLowerCase()}`;
  const viewsByName = new Map();
  for (const v of spec.views || []) if (v && v.entity != null) viewsByName.set(viewNameOn(v), (viewsByName.get(viewNameOn(v)) || 0) + 1);
  const keyedNamesake = (v) => isDeclaredView(v) && typeof v.key === 'string' && !!v.key && viewsByName.get(viewNameOn(v)) > 1;
  const viewIdentity = (v) => {
    if (!isDeclaredView(v)) return null;
    const key = declaredViewKey(v);
    const pin = v.viewId === undefined ? '' : viewGuid(v.viewId);
    const m = opts.managedManifest;
    if (m && Array.isArray(m.groups)) {
      const open = openBindingIn(m.pending, 'view', key) || openBindingIn(m.invalid, 'view', key);
      if (open) return { key, open: notSettledDetail(key, open) };
      const g = m.groups.find((x) => x && x.family === 'view' && x.key === key);
      if (g) {
        const id = viewGuid(g.root && g.root.id);
        if (!id) return { key, open: `its managed binding (${key}) records no view id \u2014 unverified, not proven correct` };
        if (pin && pin !== id) return { key, conflict: `its viewId ${String(v.viewId)} is not the view its managed binding (${key}) is bound to (${id}); correct or remove the viewId`, ids: [pin, id] };
        return { key, id, by: `the view its managed binding (${key}) is bound to (${id})`, source: 'managed binding' };
      }
    }
    return pin ? { key, id: pin, by: `the view its viewId pins (${pin})`, source: 'viewId' } : null;
  };
  // Which row is a DECLARED form (forms[].reconcile "declared", while the declared form build is on). The build takes the row its
  // managed binding records before any pin or name (engine/features/forms/form-layout-reconcile.js), so verify must too: a name read cannot tell the
  // bound row from a namesake made since, and a binding that is pending, not usable, or in a store that cannot be read at all
  // (openBindingIn) proves nothing about which row is the form. Answers, without any request:
  //   null                 not declared, or nothing in the store for it: the caller's own route (pin, then name) stands, as it always did;
  //   { key, open }        unsettled, or a committed group that names no usable id: unverified, and never looked up by id, pin or name;
  //   { key, conflict }    a formId pin that is not the bound row: a failure, and no other row is read in its place;
  //   { key, id, by }      the bound row: only this id may be read (readBoundFormId).
  // A pending form has no root here even when its attempt reserved one (host/declared-form-io.js readVerifyManifest attaches roots to
  // rules and flows only), and one given anyway is not used: an attempt not yet proved does not identify the form.
  const formIdentity = (f) => {
    if (!isDeclaredFormOn(f)) return null;
    const key = formLayoutKey(f);
    const m = opts.managedManifest;
    if (!m || !Array.isArray(m.groups)) return null;
    const open = openBindingIn(m.pending, 'form', key) || openBindingIn(m.invalid, 'form', key);
    if (open) return { key, open: notSettledDetail(key, open) };
    const g = m.groups.find((x) => x && x.family === 'form' && x.key === key);
    if (!g) return null;
    const id = viewGuid(g.root && g.root.id);
    if (!id) return { key, open: `its managed binding (${key}) records no form id \u2014 unverified, not proven correct` };
    if (f.formId && viewGuid(f.formId) !== id) return { key, conflict: `its formId ${String(f.formId)} is not the form its managed binding (${key}) is bound to (${id}); correct or remove the formId` };
    return { key, id, by: `the form its managed binding (${key}) is bound to (${id})` };
  };
  // The bound row of a declared form (formIdentity `who` with an id), read by that id alone. Answers the id when the row answered IS
  // that id, on the form's table, of the form's type; null when nothing answers (the form is not there); and throws, with the reason
  // as its message, when the read fails or its answer cannot identify the row. Its display name is not compared: a bound form a maker
  // renamed is still the form (the build's own oracle checks root, table and type, not the name), which is why this is not
  // resolveExistingFormId with the bound id as a pin - that holds a pin to its name too. Never followed by a read by name.
  // The answer, e.g. [{ formid: '<guid>', objecttypecode: 'contoso_item', type: 2 }]; `type` is the systemform type code
  // (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform#type-choicesoptions), which a
  // reader may give as a number or a numeric string.
  const readBoundFormId = async (f, who) => {
    let rows;
    try {
      rows = await read.queryRecords('systemform', { select: ['formid', 'objecttypecode', 'type'], filter: `formid eq ${odataGuid(who.id)}`, top: 1 });
    } catch (e) {
      throw new Error(`its bound form ${who.id} could not be read: ${String((e && e.message) || e)}`);
    }
    if (Array.isArray(rows) && rows.length === 0) return null;
    const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!row || typeof row !== 'object') throw new Error(`its bound form ${who.id} could not be identified: the read did not return one form row`);
    if (viewGuid(row.formid) !== who.id) throw new Error(`the read of its bound form ${who.id} answered another row; a form of the same name is not taken in its place`);
    if (row.objecttypecode == null || row.objecttypecode === '' || row.type == null || row.type === '') throw new Error(`its bound form ${who.id} was read without its table or type`);
    const table = String(f.entity).toLowerCase();
    if (String(row.objecttypecode).toLowerCase() !== table) throw new Error(`its bound form ${who.id} belongs to table '${row.objecttypecode}', not '${table}'`);
    const formType = f.formType || 'Main';
    const want = FORM_TYPE_CODE[formType];
    if (Number(row.type) !== want) throw new Error(`its bound form ${who.id} is a type-${row.type} form, not the declared ${formType} form (type ${want})`);
    return who.id;
  };
  // The id the last build recorded for a view or form of the spec, by which one is found whose name is another one in this account's language
  // (features/stored-texts.js recordedRow): for a read by name alone, never beside a binding or a pin.
  const recordedOf = (kind, item) => (opts.baselineSpec ? require('../state/deployed-baseline.js').recordedIdOf(opts.baselineSpec, kind, item, spec) : undefined);
  return { readChoices, viewGuid, keyedNamesake, viewIdentity, formIdentity, readBoundFormId, recordedOf };
}

module.exports = { registerBindingIdentity, openBindingIn, notSettledDetail, boundFormAbsent, boundWorkflowOf };
