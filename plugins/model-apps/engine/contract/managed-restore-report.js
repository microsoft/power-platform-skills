'use strict';
// What the explicit managed download (--include-managed) reports it left out, decided with no host: the fixed reasons, one
// omission, and the not-round-tripped inventory without what the restore put back (engine/managed/managed-restore-report.js holds
// the membership check; scripts/host/managed-restore-report.js holds the store's fingerprint and says why the seam exists).
//
// What a family adapter answers is one shape, so the CLI can name every item it left out the same way:
//   { restored: [key], omitted: [{ kind, id?, key?, name?, code, reason }] }
// `reason` is fixed text chosen by `code` (REASONS below), never a service answer, an XML fragment or an exception's text: an
// omission is printed and written to the result, and the service's own words can carry anything (a private value, a row's content).
const { normalizeGuid } = require('./declared-reconcile.js');

// Every reason an item is left out, as the text the operator reads. Fixed so an omission can never echo what a service said.
const REASONS = Object.freeze({
  'pending': 'its last build did not finish proving it (an attempt is still pending in the binding store)',
  'invalid': 'its record in the binding store is not usable',
  'not-created': 'its build adopted it rather than created it, and an adopted row is not one the app authored',
  'publication-unsettled': 'its last publish was not confirmed, so the published layer may not be what the build saved',
  'unpublished-changes': 'its saved layer differs from its published layer (a change was saved and not published)',
  'unread': 'it could not be read from the service',
  'missing': 'the row the build created is no longer in the service',
  'wrong-table': 'the row the build created is on a different table now',
  'changed': 'it was changed since its last build proved it',
  'unsupported': 'it uses a shape the App Spec cannot declare exactly',
  'not-equivalent': 'the declaration rebuilt from it does not compile back to the row as it is',
  'key-mismatch': 'its current table and name no longer give the key its build bound it under (it was renamed)',
  'would-change': 'a rebuild from the declaration would change it',
  'invalid-in-spec': 'the declaration rebuilt from it does not validate in the downloaded spec',
  'ownership-unproven': 'no binding store record proves this app authored it, so it is not declared',
  'not-in-solution': 'the solution of the app does not hold it now (no component row of its own, and its table is not held with all its subcomponents)',
  'membership-unknown': 'whether the solution of the app holds it now could not be read from the service',
  'secret-withheld': 'it is a secret variable: its Key Vault reference is never downloaded, and a secret is not round-tripped',
  'parent-unproven': 'the parent variable it names is not one this download restores at exactly that row',
  'multiple-values': 'it has more than one current value row, and a download never picks one',
  'required-value-missing': 'it is required but has neither a default nor a value, so a rebuild of it would stop as incomplete; a download never fills one in',
  'unsupported-dependency': 'it depends on a custom connector, which a download cannot prove is the same one wherever the spec is rebuilt',
  'page-unready': 'a page of the app names it and it is not ready for one (no connection this download could prove is among the connections of the environment and of its connector, or no registered implementation), so declaring it would stop a rebuild before that page',
  'implemented': 'it has an implementation (a plug-in type) registered in this environment, which an App Spec never declares and a rebuild elsewhere would not have',
  'state-unproven': 'the binding store records its fields and conditions but not the publication state its build left it in, so a state changed outside the plugin cannot be told apart, and a download never states one it cannot prove',
  'fields-withheld': 'the named parts are never written by a download (they can hold a private or environment-specific value); a rebuild leaves them as they are in the service',
});

const SAFE_TEXT = /^[^\u0000-\u001f\u007f]{1,400}$/;
const safeText = (v) => (typeof v === 'string' && SAFE_TEXT.test(v) ? v : undefined);

/**
 * One item left out, carrying only safe identity (a normalized GUID, the store key, the row's name) and the fixed reason of its
 * code. `fields` names withheld parts of an item that is otherwise reported (never their values). An unknown code is a bug in the
 * caller, so it throws rather than print a reason nobody wrote.
 */
function omission({ kind, id, key, name, fields, code }) {
  if (!Object.prototype.hasOwnProperty.call(REASONS, code)) throw new Error(`unknown omission code '${code}'`);
  const guid = id ? normalizeGuid(id) : '';
  const out = { kind: String(kind) };
  if (guid) out.id = guid;
  if (safeText(key)) out.key = key;
  if (safeText(name)) out.name = name;
  if (Array.isArray(fields)) {
    const named = fields.map(safeText).filter(Boolean);
    if (named.length) out.fields = named;
  }
  out.code = code;
  out.reason = REASONS[code];
  return out;
}

/**
 * The not-round-tripped inventory (download-model-app.js readDescriptionInventory) without the rows the managed restore put back
 * into the spec, matched by normalized id per class: `restoredIds` is `{ views: [id], charts: [id] }`. A class left with no row loses
 * its key, as roundTrippedAware drops an empty globalChoices: an empty list would read as "the read found none". The inventory is
 * not changed; with nothing restored it is returned as it is, so the report stays byte for byte what the plain download prints.
 */
function subtractRestored(inventory, restoredIds) {
  if (!inventory || !restoredIds) return inventory;
  let out = inventory;
  for (const [kind, ids] of Object.entries(restoredIds)) {
    if (!Array.isArray(ids) || !ids.length || !Array.isArray(inventory[kind])) continue;
    const gone = new Set(ids.map((id) => normalizeGuid(id)).filter(Boolean));
    const left = inventory[kind].filter((row) => !(row && row.id && gone.has(normalizeGuid(row.id))));
    if (left.length === inventory[kind].length) continue;
    if (out === inventory) out = { ...inventory };
    if (left.length) out[kind] = left;
    else delete out[kind];
  }
  return out;
}

module.exports = { REASONS, omission, subtractRestored };
