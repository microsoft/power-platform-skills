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

// The labels of a form's tabs and sections that are not one text, by field (`tabs[0].sections[1].label`, and `.columns[2]` between them where the tab names its
// columns). The SDK writes ONE text there: a label per language stopped the build in the SDK's own words, after the tables were made.
function labelsNotOneText(tabs) {
  const fields = [];
  const look = (field, one) => { if (one && one.label && typeof one.label === 'object') fields.push(`${field}.label`); };
  tabs.forEach((tab, ti) => {
    look(`tabs[${ti}]`, tab);
    const named = Array.isArray(tab && tab.columns);
    (named ? tab.columns : [tab]).forEach((column, ci) => (column && Array.isArray(column.sections) ? column.sections : []).forEach((section, si) => look(`tabs[${ti}]${named ? `.columns[${ci}]` : ''}.sections[${si}]`, section)));
  });
  return fields;
}

module.exports = {
  labelsNotOneText,
  lc,
  isDeclaredForm,
  tableOf,
  formTypeOf,
  formLayoutKey,
};
