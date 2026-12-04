'use strict';
// The pure App Spec contract half of engine/features/forms/form-layout-reconcile.js, which (with its Node binding,
// scripts/host/form-layout-reconcile.js) re-exports these names.

const lc = (v) => String(v == null ? '' : v).trim().toLowerCase();

function isDeclaredForm(form) {
  return !!form && form.reconcile === 'declared';
}

const tableOf = (form) => lc(form && (form.table || form.entity));
const formTypeOf = (form) => (form && form.formType) || 'Main';

// The form type is part of the key: a Main and a Quick Create form of one table may share a name, and
// they are different forms.
function formLayoutKey(form) {
  return `${tableOf(form)}/${lc(formTypeOf(form))}/${lc(form && form.name)}`;
}

module.exports = {
  lc,
  isDeclaredForm,
  tableOf,
  formTypeOf,
  formLayoutKey,
};
