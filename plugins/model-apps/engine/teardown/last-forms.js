'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// A main form of the spec that is the last one on of a table this run deletes. Dataverse does not delete it (apply.js isLastMainFormRefusal); it goes with
// its table. No other form is switched on for it: whose that is, and how it was, is not known. But what the form shows - a view in a sub-grid, a quick view
// form, a relationship - is refused as long as the form is there, and so is a table it is on (measured live). Two ways out, and the first costs nothing:
//
//   ORDER   What the form shows comes after the form's table, and so does the table that is on.
//   EMPTY   Only when no order is left: a sub-grid of a child table needs the relationship, and the form's own table can not go before that. Then OUR form is
//           written with nothing but the table's name column and published. Nothing else is changed. Should its table stay, for whatever reason, the form gets
//           its content back at the end of the run - unless somebody has changed it since. Not when another app uses one of the tables: that would stay anyway.
//
// Asked only once Dataverse has refused such a form, so a teardown without one sends nothing for it.
const { rowsOf, isFormRow, names, low, SAVED } = require('./preflight.js');
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { unpublishedOf } = require('./stock-view-lookup.js');
const { settleDeferredResetPublishes } = require('./reset-publishes.js');
const { errMsg } = require('../support/err-msg.js');

// `plan` is the run's own list, whose steps still to come are put in order in place; `facts` the preflight's answer; `publishes` the run's owed publishes
// (reset-publishes.js).
function lastForms({ plan, spec, facts, sdk, guard, publishes, tablesGone, wait: clock }) {
  // { step, id, table, text: what the form shows, in lower case (none once it was to be emptied), original: its content and version as read, or why it can not be
  //   emptied, left: an earlier teardown emptied it and it still is, uses: the steps whose parts it shows, sent: the content written in its place, failed: why it was not written }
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
    else form.left = stillEmpty(published.formxml);
    if (!form.original) form.original = published['@odata.etag'] ? { formxml: saved.formxml, version: published['@odata.etag'] } : { why: 'its version is not known' };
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
  // Publishes the table for the form alone: null, or why it was not. Not when the form does not read as `content`, or anything else of the table is
  // saved and not published: that is somebody's, and would go live with it. On a list of its own: what else the run owes stays as the run left it.
  // A publish that the customization lock refused (HTTP 429, 0x80071151: another one is running) may have run all the same: after a wait the published form says
  // so, and it is sent again otherwise, which is harmless, as nothing but this form is unpublished there (looked at again each time).
  async function publish(form, content, what, turn = 0) {
    try {
      const others = await unpublishedOf(requestClientOf(sdk), form.table, { ...publishes.deleted, own: [form.id] });
      if (others.length) return `${form.table} has changes that are saved and not published: ${others.join(', ')}`;
      const [now] = await layerOf(form, SAVED);
      if (!now || !reads(now.formxml, content)) return CHANGED;
      form.blank = now.formxml !== content;
      if (turn && reads(((await layerOf(form, ''))[0] || {}).formxml, now.formxml)) return null;
    } catch (error) { return errMsg(error); }
    if (!what) return null;
    const mine = { ...publishes, owedByTable: new Map([[form.table, { table: form.table, type: 'form', id: form.id, what: `${nameOf(form)} (${what})` }]]), warnings: [], warn: undefined, stop: () => {}, flushing: false };
    await settleDeferredResetPublishes(sdk, mine);
    if (mine.locked && turn < LOCK_WAITS_MS.length) { await clock.wait(LOCK_WAITS_MS[turn]); return publish(form, content, what, turn + 1); }
    return mine.warnings.map((message) => message.split(' \u2014 ')[0]).join('; ') || null;
  }

  // Written once whatever comes of it: a refusal is Dataverse's own, and the form's own failure then says that it stays.
  async function empty(form) {
    const { text, original } = form;
    form.text = '';
    form.failed = original.why || await otherApp(form) || await publish(form, original.formxml); // nothing is written for a publish that could not follow; the form is read last
    if (form.failed) return;
    form.sent = nameOnly(spec, form.table, languageOf(text));
    form.failed = await guard.effect('write', () => write(form, form.sent, original.version));
    if (!form.failed) form.failed = await publish(form, form.sent, 'emptied for the delete of its table');
  }

  // Whether another app uses the form's table or one that waits for it: this app is deleted by now. Such a table stays, and the form would be emptied and filled again for nothing.
  async function otherApp({ table, uses }) {
    try {
      for (const one of new Set([table, ...[...uses].filter((step) => step.kind === 'table').map((step) => step.target.logical)])) {
        const { status, body } = await requestClientOf(sdk).get(`/EntityDefinitions(LogicalName='${one}')?$select=MetadataId`);
        if (status !== 200 || !body || !body.MetadataId) return `table ${one} could not be read (HTTP ${status})`;
        const users = await rowsOf(requestClientOf(sdk), `/RetrieveDependenciesForDelete(ObjectId=${odataGuid(body.MetadataId)},ComponentType=1)`, `what uses table ${one}`, (row) => Number.isInteger(row.dependentcomponenttype));
        if (users.some((row) => row.dependentcomponenttype === APP)) return `another app uses table ${one}, which therefore stays`;
      }
      return null;
    } catch (error) { return errMsg(error); }
  }

  // At the end of the run: a sentence for each form whose table is still there and that was emptied, or could not be.
  const open = () => held.filter((form) => (form.sent || form.failed || form.left) && !tablesGone.has(form.table));
  async function end() {
    const says = [];
    for (const form of open()) {
      const was = `${nameOf(form)} was emptied so that the tables that show each other could be deleted, and the table stays`;
      if (form.left) { says.push(`${nameOf(form)} is still as an earlier teardown left it, with nothing but the name, and its table stays: build the app again to fill it, or put its fields back in Power Apps and publish it`); continue; }
      const back = form.sent ? await putBack(form) : 'as it was';
      if (back === 'done' || back === 'in part') says.push(`${was}. Its content was put back and published${back === 'done' ? '' : ', but for what this run has deleted of what it showed; a build puts that back'}${form.blank ? '. Dataverse left a label of it blank: look at its labels in Power Apps' : ''}`);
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
    const mine = reads(now.formxml, form.sent);
    if (form.failed && !mine && !(form.failed.startsWith(NO_ANSWER) && now.formxml !== formxml)) return 'as it was';
    if (form.failed && !mine) return 'not known';
    // After an answered write the old content can only be a read that lags behind it, or somebody's: the version tells them apart.
    // Nothing but what was written is this run's (reads): content that reads otherwise is left.
    if (!mine && now.formxml !== formxml) return 'it is no longer as this teardown left it, so it is left as it is';
    const lost = lostOf(form);
    const content = withoutLost(formxml, lost);
    if (content === null) return 'it shows what this run has deleted';
    const failed = version ? await write(form, content, version) : 'its version is not known';
    if (failed) return failed;
    const unpublished = await publish(form, content, 'its content put back');
    if (unpublished === CHANGED) return 'somebody saved it at the same moment, and what is saved now is theirs: it was not published';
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

const NO_ANSWER = 'no answer came';
const CHANGED = 'somebody changed it meanwhile';
const APP = 80; // https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/dependency#componenttype-choicesoptions
const LOCK_WAITS_MS = [5000, 15000, 30000];

// Whether a form's stored text is `written`: the same text, but for labels that Dataverse left blank, which it does now and then (measured live: `General` was stored as "").
//   <label description="General" languagecode="1033" />  ->  <label description="" languagecode="1033" />
// A label with any other words, and anything else that differs, is somebody's.
const LABEL = /(<label\s[^<>]*?\bdescription=")([^"]*)(")/g;
function reads(stored, written) {
  const words = (text) => [...String(text).matchAll(LABEL)].map(([, , said]) => said);
  const then = words(written);
  return stored === written || (String(stored).replace(LABEL, '$1$3') === String(written).replace(LABEL, '$1$3') && words(stored).every((said, at) => said === '' || said === then[at]));
}

// Whether a form is one that nameOnly wrote, in this run or an earlier one: with its first id, and with no control but the name.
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
