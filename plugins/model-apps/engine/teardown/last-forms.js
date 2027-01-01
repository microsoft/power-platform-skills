'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// A main form of the spec that is the last one on of a table this run deletes. Dataverse does not delete it (apply.js isLastMainFormRefusal); it goes with
// its table. No other form is switched on for it: whose that is, and how it was, is not known. But what the form shows - a view in a sub-grid, a quick view
// form, a relationship - is refused as long as the form is there, and so is a table it is on (measured live). Two ways out, and the first costs nothing:
//
//   ORDER   What the form shows comes after the form's table, and so does the table that is on.
//   EMPTY   Only when no order is left: a sub-grid of a child table needs the relationship, and the form's own table can not go before that. Then OUR form is
//           written with nothing but the table's name column and published. Nothing else is changed, and a build fills the form again should its table stay.
//
// Asked only once Dataverse has refused such a form, so a teardown without one sends nothing for it.
const { rowsOf, isFormRow, names, low, SAVED } = require('./preflight.js');
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { errMsg } = require('../support/err-msg.js');

// `plan` is the run's own list, whose steps still to come are put in order in place; `facts` the preflight's answer; `owe` notes the publish a table owes.
function lastForms({ plan, spec, facts, sdk, guard, owe, tablesGone }) {
  const held = []; // { step, id, table, text: what the form is made of (none once emptied), emptied }
  let waits = new Map(); // a step -> the steps it comes after: { after, by }
  const stay = new Map(); // a step that stays because one it comes after did -> why
  const own = ({ table }) => plan.find((step) => step.kind === 'table' && step.target.logical === table);
  const nameOf = ({ step, table }) => `form "${step.target.name}" of ${table}`;

  /** The form of `step` was refused; the steps after the first `done` are still to come. */
  async function refused(step, id, done) {
    const form = { step, id, table: low(step.target.entity), emptied: false };
    const table = own(form);
    if (!table || table.target.existing || facts.kept.has(table)) return;
    try {
      form.text = await textOf(form);
      held.push(form);
      while (!await ordered(done)) {
        const inTheWay = held.find((one) => one.text && comesAfterItself(own(one)));
        if (!inTheWay) return;
        await empty(inTheWay);
      }
    } catch (error) {
      if (!error || error.unread !== true) throw error;
      // What the form shows is not known: the order stays as it is, and Dataverse says what it refuses.
    }
  }

  // The steps to come in an order in which everything comes after what it waits for, and otherwise as they were. False when there is none.
  async function ordered(done) {
    const rest = plan.slice(done);
    waits = new Map();
    for (const form of held) if (form.text) await waitFor(form, rest);
    const out = [];
    const left = [...rest];
    while (left.length) {
      const next = left.findIndex((step) => (waits.get(step) || []).every(({ after }) => !left.includes(after)));
      if (next < 0) return false;
      out.push(...left.splice(next, 1));
    }
    plan.splice(done, rest.length, ...out);
    return true;
  }

  // What `form` shows waits for the form's table, with everything that shows in turn; and a table a relationship looks up waits for the relationship.
  async function waitFor(form, rest) {
    const texts = [form.text];
    const shown = (...wanted) => (texts.some((text) => wanted.some((name) => names(text, name))) ? nameOf(form) : null);
    const tables = new Set();
    const used = new Set();
    for (let more = true; more;) {
      more = false;
      for (const step of rest) {
        if (used.has(step)) continue;
        const use = await facts.useOf(step, shown);
        if (!use) continue;
        used.add(step);
        if (use.text) texts.push(use.text);
        for (const table of use.tables || []) tables.add(table);
        if (use.lookedUp) for (const table of rest) if (table.kind === 'table' && table.target.logical === use.lookedUp) wait(table, step, step.label);
        more = true;
      }
    }
    for (const step of used) wait(step, own(form), nameOf(form));
    for (const step of rest) if (step.kind === 'table' && step.target.logical !== form.table && (tables.has(step.target.logical) || shown(step.target.logical))) wait(step, own(form), nameOf(form));
  }
  const wait = (step, after, by) => waits.set(step, [...(waits.get(step) || []), { after, by }]);

  function comesAfterItself(step, from = step, seen = new Set()) {
    return (waits.get(from) || []).some(({ after }) => after === step || (!seen.has(after) && comesAfterItself(step, after, seen.add(after))));
  }

  async function textOf({ id, step }) {
    const rows = [];
    for (const { layer } of [{ layer: SAVED }, { layer: '' }]) rows.push(...await rowsOf(requestClientOf(sdk), `/systemforms${layer}?$select=formid,formxml&$filter=formid eq ${odataGuid(id)}`, step.label, isFormRow(id)));
    return low(rows.map((row) => row.formxml).join('\n'));
  }

  // Written once whatever comes of it: a refusal is Dataverse's own, and the form's own failure then says that it stays.
  async function empty(form) {
    const { text } = form;
    form.text = '';
    try {
      await guard.effect('write', () => sdk.updateRecord('systemform', form.id, { formxml: nameOnly(spec, form.table, languageOf(text)) }));
      form.emptied = true;
      owe(form.table, { table: form.table, type: 'form', id: form.id, what: `${nameOf(form)} (emptied for the delete of its table)` });
    } catch (error) {
      form.failed = errMsg(error);
    }
  }

  /** Why `step` stays, or null: what it waits for is still there. */
  function whyStays(step) {
    const holder = (waits.get(step) || []).find(({ after }) => (after.kind === 'table' ? !tablesGone.has(after.target.logical) : stay.has(after)));
    if (holder) stay.set(step, `kept \u2014 ${holder.by} stays and uses it`);
    return stay.get(step) || null;
  }

  /** A sentence for each form that was emptied, or could not be, and whose table is there at the end of the run. */
  const says = () => held.filter((form) => (form.emptied || form.failed) && !tablesGone.has(form.table)).map((form) => (form.emptied
    ? `${nameOf(form)} was emptied so that the tables that show each other could be deleted, and the table stays. Run the teardown again, or build the app again to fill the form`
    : `${nameOf(form)} shows what has to be deleted before its table, and could not be emptied (${form.failed}): take the sub-grids off it in Power Apps and publish it, or delete the table there`));

  return Object.freeze({ refused, whyStays, says });
}

// The language of the form's own labels, e.g. `<label description="Allgemein" languagecode="1031" />`; English for one without any.
const languageOf = (text) => (/<label\s[^<>]*?\blanguagecode=["'](\d+)["']/i.exec(text) || [])[1] || '1033';

// A main form with the table's name column alone, as Dataverse makes the first form of a new table. The class is that of a single line of text:
// https://learn.microsoft.com/power-apps/developer/model-driven-apps/form-xml-schema
function nameOnly(spec, table, language) {
  let n = 0;
  const id = () => `{6d1f0000-0000-4000-8000-00000000000${n += 1}}`; // they have to differ within the form, and only there
  const entity = (spec.entities || []).find((one) => low(one.schemaName) === table) || {};
  const column = low(entity.primaryAttribute && entity.primaryAttribute.schemaName);
  const label = (text) => `<labels><label description="${text}" languagecode="${language}" /></labels>`;
  const cell = column ? `<cell id="${id()}">${label('Name')}<control id="${column}" classid="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" datafieldname="${column}" /></cell>` : `<cell id="${id()}" showlabel="false">${label('')}</cell>`;
  return `<form><tabs><tab name="general" id="${id()}" IsUserDefined="1">${label('General')}<columns><column width="100%"><sections><section name="general" id="${id()}" IsUserDefined="1" showlabel="false" showbar="false">${label('General')}<rows><row>${cell}</row></rows></section></sections></column></columns></tab></tabs></form>`;
}

module.exports = { lastForms };
