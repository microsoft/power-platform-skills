'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// A main form of the spec that is the last one on of a table this run deletes. Dataverse does not delete it (apply.js isLastMainFormRefusal); it goes with
// its table. No other form is switched on for it: whose that is, and how it was, is not known. But what the form shows - a view in a sub-grid, a quick view
// form, a relationship - is refused as long as the form is there, and so is a table it is on (measured live). Two ways out, and the first costs nothing:
//
//   ORDER   What the form shows comes after the form's table, and so does the table that is on.
//   EMPTY   Only when no order is left: a sub-grid of a child table needs the relationship, and the form's own table can not go before that. Then OUR form is
//           written with nothing but the table's name column and published. Nothing else is changed. Should its table stay, for whatever reason, the form gets
//           its content back at the end of the run - unless somebody has changed it since.
//
// Asked only once Dataverse has refused such a form, so a teardown without one sends nothing for it.
const { rowsOf, isFormRow, names, low, SAVED } = require('./preflight.js');
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { unpublishedOf } = require('./stock-view-lookup.js');
const { settleDeferredResetPublishes } = require('./reset-publishes.js');
const { errMsg } = require('../support/err-msg.js');

// `plan` is the run's own list, whose steps still to come are put in order in place; `facts` the preflight's answer; `publishes` the run's owed publishes
// (reset-publishes.js).
function lastForms({ plan, spec, facts, sdk, guard, publishes, tablesGone }) {
  // { step, id, table, text: what the form shows, in lower case (none once it was to be emptied), original: its content and version as read, or why it can not be
  //   emptied, uses: the steps whose parts it shows, sent: the content written in its place, failed: why it was not written }
  const held = [];
  let waits = new Map(); // a step -> the steps it comes after: { after, by }
  const stay = new Map(); // a step that stays because one it comes after did -> why
  const own = ({ table }) => plan.find((step) => step.kind === 'table' && step.target.logical === table);
  const nameOf = ({ step, table }) => `form "${step.target.name}" of ${table}`;

  /** The form of `step` was refused; the steps after the first `done` are still to come. */
  async function refused(step, id, done) {
    const form = { step, id, table: low(step.target.entity) };
    const table = own(form);
    if (!table || table.target.existing || facts.kept.has(table)) return;
    try {
      await read(form);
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
    for (const step of rest) if (step.kind === 'table' && step.target.logical !== form.table && (tables.has(step.target.logical) || shown(step.target.logical))) used.add(step);
    for (const step of used) wait(step, own(form), nameOf(form));
    form.uses = used;
  }
  const wait = (step, after, by) => waits.set(step, [...(waits.get(step) || []), { after, by }]);

  function comesAfterItself(step, from = step, seen = new Set()) {
    return (waits.get(from) || []).some(({ after }) => after === step || (!seen.has(after) && comesAfterItself(step, after, seen.add(after))));
  }

  async function read(form) {
    const [published] = await layerOf(form, '');
    const [saved] = await layerOf(form, SAVED);
    form.text = low([saved, published].map((row) => (row ? row.formxml : '')).join('\n'));
    // A change that is saved and not published is somebody's: the publish after the emptying, or after the putting back, would put it live.
    if (!saved || !published || saved.formxml !== published.formxml) form.original = { why: 'it has a change that is saved and not published' };
    else form.original = published['@odata.etag'] ? { formxml: saved.formxml, version: published['@odata.etag'] } : { why: 'its version is not known' };
  }
  const layerOf = ({ id, step }, layer) => rowsOf(requestClientOf(sdk), `/systemforms${layer}?$select=formid,formxml&$filter=formid eq ${odataGuid(id)}`, step.label, isFormRow(id));
  // Null when it was written, else why not: HTTP 412 is a form that somebody changed since `version`. The service holds If-Match to the version of the PUBLISHED
  // row, which a save alone does not move (measured on web resources, build/writer/creation-record.js), so that one is read, and before the content.
  async function write(form, formxml, version) {
    try {
      const { status, body } = await requestClientOf(sdk).patch(`/systemforms(${odataGuid(form.id)})`, { formxml }, { headers: { 'If-Match': version } });
      if (status >= 200 && status < 300) return null;
      return status === 412 ? 'somebody changed it meanwhile' : (body && body.error && body.error.message) || `HTTP ${status}`;
    } catch (error) {
      return `${NO_ANSWER}: ${errMsg(error)}`;
    }
  }
  // Publishes the table for the form alone: null, or why it was not. Not when the form is no longer `as` this run wrote it, or anything else of the table is
  // saved and not published: that is somebody's, and would go live with it. On a list of its own: what else the run owes stays as the run left it.
  async function publish(form, as, what) {
    try {
      const others = await unpublishedOf(requestClientOf(sdk), form.table, { ...publishes.deleted, own: [form.id] });
      if (others.length) return `${form.table} has changes that are saved and not published: ${others.join(', ')}`;
      const [now] = await layerOf(form, SAVED);
      if (!now || (as && !as(now.formxml))) return 'somebody changed it meanwhile';
    } catch (error) { return errMsg(error); }
    if (!what) return null;
    const mine = { ...publishes, owedByTable: new Map([[form.table, { table: form.table, type: 'form', id: form.id, what: `${nameOf(form)} (${what})` }]]), warnings: [], warn: undefined, stop: () => {}, flushing: false };
    await settleDeferredResetPublishes(sdk, mine);
    return mine.warnings.map((message) => message.split(' \u2014 ')[0]).join('; ') || null;
  }

  // Written once whatever comes of it: a refusal is Dataverse's own, and the form's own failure then says that it stays.
  async function empty(form) {
    const { text, original } = form;
    form.text = '';
    form.failed = original.why || await publish(form); // nothing is written for a publish that could not follow
    if (form.failed) return;
    form.sent = nameOnly(spec, form.table, languageOf(text));
    form.failed = await guard.effect('write', () => write(form, form.sent, original.version));
    if (!form.failed) form.failed = await publish(form, stillEmpty, 'emptied for the delete of its table');
  }

  // At the end of the run: a sentence for each form whose table is still there and that was emptied, or could not be.
  const open = () => held.filter((form) => (form.sent || form.failed) && !tablesGone.has(form.table));
  async function end() {
    const says = [];
    for (const form of open()) {
      const was = `${nameOf(form)} was emptied so that the tables that show each other could be deleted, and the table stays`;
      const back = form.sent ? await putBack(form) : 'as it was';
      if (back === 'done' || back === 'in part') says.push(`${was}. Its content was put back and published${back === 'done' ? '' : ', but for what this run has deleted of what it showed; a build puts that back'}`);
      else if (back === 'as it was') says.push(`${nameOf(form)} shows what has to be deleted before its table, and could not be emptied (${form.failed}): take the sub-grids off it in Power Apps and publish it, or delete the table there`);
      else if (back === 'not known') says.push(`${nameOf(form)} was to be emptied for the delete of its table, which stays, and whether it was is not known (${form.failed}): look at it in Power Apps, or build the app again to fill it`);
      else if (back !== 'gone') says.push(`${was}. Its content could NOT be put back (${back}): look at it in Power Apps, or build the app again to fill it`);
    }
    return says;
  }

  // What the run has deleted of the things the form showed, by the names its content has for them.
  function lostOf(form) {
    const { view = [], chart = [], form: forms = [], relationship = [], table = [] } = publishes.deleted || {};
    const shown = [...form.uses].filter((step) => step.kind === 'relationship' && relationship.includes(step.target.schemaName));
    return [...view, ...chart, ...forms, ...table, ...shown.flatMap((step) => [step.target.schemaName, facts.relationshipOf(step.target.schemaName).lookup])].filter((name) => name && names(low(form.original.formxml), name));
  }
  // `formxml` without the controls that name one of `lost`, e.g. the sub-grid `<control id="Notes" ...><parameters><ViewId>{...}</ViewId>...</parameters></control>`:
  // its cell stays, empty, and a build puts the control back. Null when something else of it names one, which a form can not be given back with.
  function withoutLost(formxml, lost) {
    const left = formxml.replace(/<control\s(?:[^>]*?\/>|[\s\S]*?<\/control>)/gi, (control) => (lost.some((name) => names(low(control), name)) ? '' : control));
    return lost.some((name) => names(low(left), name)) ? null : left;
  }

  // Gives the form its content back, without what the run has deleted of it, and only when it is still what this run wrote: 'done', 'in part' (something of it was
  // deleted), 'as it was' (nothing was written), 'not known', 'gone' (with its table), or why not.
  async function putBack(form) {
    const { formxml } = form.original;
    let version;
    let now;
    try {
      [version] = (await layerOf(form, '')).map((row) => row['@odata.etag']);
      [now] = await layerOf(form, SAVED);
    } catch (error) {
      return errMsg(error);
    }
    if (!now) return version ? 'it could not be read' : 'gone';
    if (form.failed && now.formxml !== form.sent && !(form.failed.startsWith(NO_ANSWER) && now.formxml !== formxml)) return 'as it was';
    if (form.failed && now.formxml !== form.sent) return 'not known';
    // After an answered write the old content can only be a read that lags behind it, or somebody's: the version tells them apart.
    // Nothing but the very text that was written is this run's: content that reads otherwise, even if Dataverse only keeps it in another spelling, is left.
    if (![formxml, form.sent].includes(now.formxml)) return 'it is no longer as this teardown left it, so it is left as it is';
    const lost = lostOf(form);
    const content = withoutLost(formxml, lost);
    if (content === null) return 'it shows what this run has deleted';
    const failed = version ? await write(form, content, version) : 'its version is not known';
    if (failed) return failed;
    const unpublished = await publish(form, (xml) => xml === content, 'its content put back');
    return unpublished ? `it is saved, but not published: ${unpublished}` : lost.length ? 'in part' : 'done';
  }

  /** Why `step` stays, or null: what it waits for is still there. */
  function whyStays(step) {
    // A form that was emptied gets its content back when its table stays: from then on what it shows stays with it.
    const back = held.find((form) => form.sent && form.uses.has(step) && !tablesGone.has(form.table) && plan.indexOf(own(form)) < plan.indexOf(step));
    if (back) stay.set(step, `kept \u2014 ${nameOf(back)} stays and uses it`);
    const holder = (waits.get(step) || []).find(({ after }) => (after.kind === 'table' ? !tablesGone.has(after.target.logical) : stay.has(after)));
    if (holder) stay.set(step, `kept \u2014 ${holder.by} stays and uses it`);
    return stay.get(step) || null;
  }

  return Object.freeze({ refused, whyStays, open, end });
}

// The language of the form's own labels, e.g. `<label description="Allgemein" languagecode="1031" />`; English for one without any.
const languageOf = (text) => (/<label\s[^<>]*?\blanguagecode=["'](\d+)["']/i.exec(text) || [])[1] || '1033';

// Whether a form is the one nameOnly writes, in whatever spelling Dataverse keeps it: with its first id, and with no control but the name.
const NO_ANSWER = 'no answer came';
const stillEmpty = (xml) => low(xml).includes('6d1f0000-0000-4000-8000-000000000001') && (String(xml).match(/<control\s/gi) || []).length <= 1;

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
