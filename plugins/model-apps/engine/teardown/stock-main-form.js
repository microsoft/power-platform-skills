'use strict';
// The main forms a teardown switches on for a table it deletes, and off again when the table then stays. Shared by the form kind's own handler
// (engine/teardown/apply.js KIND_HANDLERS) and the handler of an SDK whose deletes are guarded (engine/teardown/guarded.js), which switch them on, each
// through the run guard; and by the run around the steps (engine/teardown/run.js), which switches them off again.
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { mainFormsIn } = require('./preflight.js');
const { errMsg } = require('../support/err-msg.js');

const ON = 1;
const OFF = 0;
const low = (value) => String(value).toLowerCase();
// The HTTP status an SDK error carries, or 0 for none.
const statusOf = (error) => Number(error && (error.statusCode || error.status || (error.cause && error.cause.statusCode))) || 0;
// Whether the service answered that it did not do it (a 408 and a 429 say nothing of it).
const wasRefused = (error) => { const status = statusOf(error); return status >= 400 && status < 500 && status !== 408 && status !== 429; };

// Switches a main form on again on a table that the same run deletes with every form on it, when the build of the spec switched the others off
// (`deactivateOtherMainForms`, which the build applies to a table of its own only; engine/teardown/preflight.js `switchesBackOn`). Never called for any
// other form, and never makes one the default.
//
// Why at all: our form is then the table's last one that is on, which Dataverse does not delete (0x8004F661). It would go with its table - but a
// sub-grid on it holds the other table's view, and that table's lookup holds this one, so neither table could go first (measured live: 400 for each).
// One other form that is on is enough, so one is switched on, and none when there is one. A default form needs nothing: Dataverse deletes it, and makes no
// other form the default (measured live).
//
// Which forms the build switched off is not recorded, so it may be somebody else's. It is noted in `switched` with how it was BEFORE it is sent, so that a
// lost answer is noted too: { id, name, table, published: whether it was on as published }. A table that can not be read changes nothing, and the delete
// then reports the platform's own answer.
async function switchOtherMainFormsOn(sdk, entityLogical, formIdToDelete, switched) {
  const client = sdk && requestClientOf(sdk);
  if (!client || typeof sdk.updateRecord !== 'function') return;
  const table = low(entityLogical);
  let saved;
  let published;
  try {
    [saved, published] = await mainFormsIn(client, table);
  } catch {
    return;
  }
  const others = [...saved].filter(([id]) => id !== low(formIdToDelete));
  const isOn = (forms, id) => forms.has(id) && forms.get(id).formactivationstate === ON;
  if (others.some(([id]) => isOn(saved, id) && isOn(published, id))) return;
  for (const [id, form] of others) {
    if (isOn(saved, id)) continue;
    const note = { id, name: form.name || id, table, published: isOn(published, id) };
    switched.push(note);
    try {
      await sdk.updateRecord('systemform', id, { formactivationstate: ON });
      return;
    } catch (error) {
      if (!wasRefused(error)) return;
      switched.splice(switched.indexOf(note), 1);
    }
  }
}

// Switches exactly those forms off again. Answers the ones that are off now, and a sentence for each that is not. A form that is not there any more went with
// its table.
async function switchMainFormsOffAgain(sdk, switched) {
  const off = [];
  const says = [];
  for (const form of switched) {
    try {
      await sdk.updateRecord('systemform', form.id, { formactivationstate: OFF });
      off.push(form);
    } catch (error) {
      if (statusOf(error) !== 404) says.push(`form "${form.name}" of ${form.table} (${form.id}) was switched off before this teardown, was switched on for the delete of the table, and could not be switched off again (${errMsg(error)}): switch it off in Power Apps`);
    }
  }
  return { off, says };
}

// A publish of the table in between may have put the form live while it was on, and switching it off is saved only: a sentence for each form that is on as
// published and was not. Publishing the table here would publish what else is saved on it, which is not this teardown's.
async function stillPublishedOn(sdk, off) {
  const says = [];
  for (const table of new Set(off.map((form) => form.table))) {
    const mine = off.filter((form) => form.table === table && !form.published);
    if (!mine.length) continue;
    let published;
    try {
      [, published] = await mainFormsIn(requestClientOf(sdk), table);
    } catch {
      published = null;
    }
    for (const form of mine) {
      if (published && !(published.has(form.id) && published.get(form.id).formactivationstate === ON)) continue;
      says.push(`form "${form.name}" of ${table} (${form.id}) is switched off again, ${published ? 'but it is published as switched on' : 'and whether it is published as switched on could not be read'}: publish ${table} in Power Apps`);
    }
  }
  return says;
}

module.exports = { switchOtherMainFormsOn, switchMainFormsOffAgain, stillPublishedOn };
