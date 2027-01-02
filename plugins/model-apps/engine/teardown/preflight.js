'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// What a teardown must know before its first delete, read once and by the same code for the dry run (preview.js, apply.js) and the run (apply.js):
//
//   1. MANAGED. The solution and the app of the spec's names are what a build makes only when they are unmanaged. A managed one is an installed
//      product: deleting the solution uninstalls it, with the rows of its tables. Each is asked on its own, so that a run whose app is gone (or has
//      another name here) still never reaches a managed solution. Either refuses the whole run.
//   2. MAIN FORMS THAT STAY. A teardown changes no other form on any table: it neither switches one on nor makes one the default, because
//      whose they are, and how they were before the build, is not known. So on a table that stays, a form of the spec that is the table's default is kept, and one of them when
//      no main form that is on would be left. What that form uses (scripts, roles, lookups, quick views, views, charts) can not go while it is there -
//      Dataverse refuses it - so it is kept as well, and with it the tables that holds. All of it is decided here, so that the run neither fails on it nor stops half way.
//   3. PROCESS FLOWS. A flow keeps where every record stands in it in a table of its own, which Dataverse deletes with the flow. The table is named.
//
// NOTHING IS GUESSED. A read that is refused or fails, an answer that is no whole list, and a row without the flag it is asked for refuse the run:
// `undefined` is not `false`. Nothing was sent by then, so nothing is left half done.
// A table that is not there - a build that stopped early, or an earlier teardown that went on past it - is no failure: it has no part to ask about. But only
// the list of tables proves it (goneTable), never a 404 or the code of a failed find. For some seconds after a create or a delete Dataverse's answers
// disagree with each other (live: up to 3.4 s and 4.6 s), so a question whose answers do is asked again, a few times, before it refuses the run (settled).
//
// The answer: { refusal: { step, message } | null, kept: Map(step -> why), notes: Map(step -> { tables }), apps: Set(the ids
// of the apps that were asked about), useOf and relationshipOf (whether something uses a step's part, and what
// a relationship is made of, for last-forms.js), gone: Set(logical names of the tables that a find
// answered for as not there and that the list of tables does not have, which the run takes for gone as if its own find had met it: guarded.js goneTables) }.
// The steps are the plan's own objects (plan.js planTeardown).
const { odataFilterLiteral } = require('../contract/odata.js');
const { relationshipSchemaName, manyToManySchemaName } = require('../contract/app-spec.js');
const { currentLayerRows } = require('../managed/app-components.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');
const { bpfFilter } = require('../features/process-flows/bpf-def.js');
const { formFilterOf, formIdFrom, normalizeFormId } = require('../features/forms/form-lookup.js');
const { errMsg } = require('../support/err-msg.js');
const { ownershipOf, timeOf } = require('./ownership.js');
const { Unread, rowsOf, goneTable, definitionOf, names, low, isId, isYesNo, answerTo, stillEmpty, LEFT_EMPTY } = require('./reads.js');

const SAVED = '/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';

const MAIN = 2; // systemform.type: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform

// A question whose answers disagree is asked again after each of these waits, and then refuses the run: longer together than the answers were seen to.
const WAITS_MS = Object.freeze([1000, 2000, 3000]);

/**
 * @param {ReadonlyArray<object>} plan the steps
 * @param {object} spec the App Spec they were planned from
 * @param {{ get: Function, getAbsolute?: Function, apiUrl?: Function, chain?: Function }} client the Dataverse request client (dataverse-requests.js requestClientOf)
 * @param {{ wait?: (ms: number) => Promise<unknown> }} [host] how to wait before a question is asked again; without it, it is not
 */
async function preflightTeardown(plan, spec, client, { wait = null, apply = false, workspace = null, choice = null } = {}) {
  let kept = new Map();
  const notes = new Map();
  const apps = new Map();
  const nothing = (refusal, offer = null) => ({ refusal, offer, kept: new Map(), notes: new Map(), goes: new Map(), ids: new Map(), withTable: new Set(), apps: new Map(), gone: new Set() });
  const read = new Map(); // what useOf read of a step's part
  const inventories = new Map(); // the main forms of a table
  const gone = new Set();
  const documents = []; // what stays because a form stays, as text: { text, by }
  if (plan.length === 0) return { ...nothing(null), useOf, relationshipOf };
  let own = null; // what may go of the parts that carry data (ownership.js)
  let decision = null;
  let told = null;
  const ids = { solution: null }; // of the solution that is there
  let asking = plan[0]; // the step whose fact is being read, for the refusal
  try {
    if (!client || typeof client.get !== 'function') throw new Unread('whether the app is an installed product', 'this connection can not read it');
    for (const step of plan) {
      asking = step;
      const managed = step.kind === 'solution' ? await managedSolution(client, step, ids) : step.kind === 'app' ? await managedApp(client, step, apps) : null;
      if (managed) return nothing({ step, message: managed });
    }
    const flows = new Map();
    for (const step of plan.filter((one) => one.kind === 'businessProcessFlows')) {
      asking = step;
      flows.set(step, (await settled(() => unlessGone(low(step.target.entity), () => flowsOf(client, step)))) || []);
    }
    const appStep = plan.find((step) => step.kind === 'app');
    asking = appStep || plan[0];
    own = await ownershipOf({ plan, spec, client, settled, flows, apps, appName: appStep ? appStep.target.uniqueName : '', solution: { id: ids.solution, uniqueName: (spec.solution && spec.solution.uniqueName) || '' }, relationshipOf, choice, apply, workspace: workspace && ids.solution ? await workspace(ids.solution) : [] });
    if (own.refusal) return nothing(own.refusal);
    for (const table of own.gone) gone.add(table);
    // A form that a table that stays needs can keep a part that could go; then what that part would have freed stays too. A part only ever comes to `held`, so it ends.
    // First as if all that can be offered were approved: what would stay even then, e.g. a form that is the default, is not offered.
    const settle = async (held, how) => {
      for (let again = true; again;) {
        decision = own.decide(held, how);
        kept = new Map(decision.kept);
        await keepForms((step) => { asking = step; });
        const late = [...decision.ids.keys()].filter((step) => kept.has(step));
        for (const step of late) held.set(step, kept.get(step));
        again = late.length > 0;
      }
      return held;
    };
    const before = await settle(new Map(), { all: true });
    await settle(new Map(before), { before });
    told = await own.report(decision);
    if (told.refusal) return nothing(told.refusal, told.offer);
    for (const [step, rows] of flows) {
      const going = rows.filter((row) => row.hasTable && (decision.ids.get(step) || []).includes(row.id));
      if (going.length) notes.set(step, { tables: going.map((row) => row.table) });
    }
    await nameEmptied();
    if (appStep && decision.ids.has(appStep)) await nameSavers(appStep);
  } catch (error) {
    if (!error || error.unread !== true) throw error;
    return nothing({ step: asking, message: `${error.message}. Nothing was deleted. Run the teardown again.` });
  }
  return { refusal: null, offer: told.offer, kept, notes, goes: told.goes, ids: decision.ids, withTable: decision.withTable, apps, gone, useOf, relationshipOf };

  // The main forms of a table of this app that stays which an earlier run emptied for its delete and could not fill again. Nothing is decided by it, so a read that fails says nothing.
  async function nameEmptied() {
    const stays = (step) => plan.some((one) => one.kind === 'table' && !one.target.existing && kept.has(one) && one.target.logical === low(step.target.entity));
    const ours = plan.filter((step) => step.kind === 'form' && step.target.isMain && kept.has(step) && stays(step));
    for (const table of new Set(ours.map((step) => low(step.target.entity)))) {
      const rows = await rowsOf(client, `/systemforms?$select=formid,name,formxml&$filter=objecttypecode eq ${odataFilterLiteral(table)} and type eq ${MAIN}`, `the main forms of ${table}`, (row) => isId(row.formid)).catch(() => []);
      for (const step of ours) if (low(step.target.entity) === table && rows.some((row) => row.name === step.target.name && stillEmpty(row.formxml))) kept.set(step, `${kept.get(step)}; the form is ${LEFT_EMPTY}`);
    }
  }

  // The app and its navigation go whoever changed them. Who saved each last, when that is another account, and whether a change of the navigation is saved and not published is said of the
  // app, in the dry run and in the run. Both rows are read already, but for the navigation of an app whose tables are not in it; a name is asked for once for each such account.
  async function nameSavers(step) {
    asking = step;
    const { me, navigation } = own.seen();
    const [map = null] = navigation ? [navigation] : await rowsOf(client, `/sitemaps${SAVED}?$select=sitemapid,sitemapname,componentstate,modifiedon,_modifiedby_value&$filter=sitemapnameunique eq ${odataFilterLiteral(step.target.uniqueName)}`,
      'the app\u2019s navigation', (row) => isId(row.sitemapid));
    const names = new Map();
    const savedBy = async (row) => {
      const by = low(row && row._modifiedby_value);
      if (!isId(by) || !me || by === me) return '';
      if (!names.has(by)) names.set(by, await nameOfUser(by));
      return `last saved by ${names.get(by)}${Number.isNaN(Date.parse(row.modifiedon)) ? '' : ` on ${timeOf(row.modifiedon)}`}`;
    };
    const app = await savedBy(apps.get(decision.ids.get(step)[0]));
    const nav = [await savedBy(map), map && map.componentstate === 1 ? 'with a change that is not published' : ''].filter(Boolean).join(', ');
    const said = [told.goes.get(step), app && `as it was ${app}`, nav && `with its navigation, ${nav}`].filter(Boolean);
    if (said.length) told.goes.set(step, said.join('; '));
  }

  async function nameOfUser(id) {
    // A name that can not be read keeps nobody from tearing down: the account's id is said instead.
    const { status, body } = await answerTo(client, `/systemusers(${odataGuid(id)})?$select=fullname`, 'who saved the app last').catch((error) => { if (error.unread !== true) throw error; return {}; });
    return (status === 200 && body && typeof body.fullname === 'string' && body.fullname.trim()) || `another account (${id})`;
  }

  // What `ask` answers, asked again while its answers disagree.
  async function settled(ask) {
    for (let at = 0; ; at += 1) {
      try {
        return await ask();
      } catch (error) {
        if (!error || error.disagrees !== true || !wait || at >= WAITS_MS.length) throw error;
      }
      inventories.clear();
      await wait(WAITS_MS[at]);
    }
  }

  // What `ask` reads of parts that are found by their table, or null when it fails because there is no such table: HTTP 400 0x80041102 to a filter on it.
  async function unlessGone(table, ask) {
    if (gone.has(table)) return null;
    try {
      return await ask();
    } catch (error) {
      if (!error || error.unread !== true || error.service !== '0x80041102') throw error;
      if (!await goneTable(client, table)) throw new Unread(error.what, 'one answer says that its table is not there, and another that it is', { disagrees: true });
      gone.add(table);
      return null;
    }
  }

  // Which main forms stay, and everything that stays with them. A part that stays can make a table stay, whose own main forms are then on a table that
  // stays; so it is gone through until nothing changes. A step is only ever added to `kept`.
  async function keepForms(ask) {
    const mains = plan.filter((step) => step.kind === 'form' && step.target.isMain && !kept.has(step));
    const tableStep = new Map(plan.filter((step) => step.kind === 'table').map((step) => [step.target.logical, step]));
    // The tables the run deletes, and those that are not there, which have no form either.
    let going = [...tableStep].filter(([table, step]) => !kept.has(step) && (decision.ids.has(step) || gone.has(table))).map(([table]) => table);
    const judged = new Set();
    const keepTable = (table, by) => {
      const step = tableStep.get(table);
      if (!step || step.target.existing || kept.has(step)) return false;
      kept.set(step, `kept with its rows \u2014 ${by} stays and uses it`);
      going = going.filter((one) => one !== table);
      return true;
    };
    const usedBy = (...wanted) => { const found = documents.find(({ text }) => wanted.some((name) => names(text, name))); return found ? found.by : null; };
    const usesTables = () => [...tableStep.keys()].map((table) => { const by = usedBy(table); return by ? keepTable(table, by) : false; }).some(Boolean);
    for (let changed = true; changed;) {
      changed = false;
      for (const table of new Set(mains.map((step) => low(step.target.entity)))) {
        if (judged.has(table) || going.includes(table)) continue;
        judged.add(table);
        const ours = mains.filter((step) => low(step.target.entity) === table);
        for (const [step, form] of await settled(() => mainFormsThatStay(client, table, ours, { ask, mainFormsOf, unlessGone }))) {
          kept.set(step, form.why);
          documents.push({ text: form.text, by: `form "${step.target.name}" on ${table}` });
          changed = true;
        }
      }
      if (documents.length === 0) break;
      changed = usesTables() || changed;
      for (const step of plan) {
        if (kept.has(step)) continue;
        ask(step);
        const use = await useOf(step, usedBy);
        if (!use) continue;
        kept.set(step, `kept \u2014 ${use.by} stays and uses it`);
        if (use.text) documents.push({ text: use.text, by: use.as });
        for (const table of use.tables || []) keepTable(table, use.by);
        changed = true;
      }
    }
    if (kept.size === 0) return;
    // What Dataverse does not delete while a table is there (plan.js `heldBy`), and the resets of default views whose lookups all stay.
    for (const step of plan) {
      if (kept.has(step)) continue;
      const holder = (step.heldBy || []).map(({ table }) => tableStep.get(table)).find((one) => one && kept.has(one));
      if (holder) kept.set(step, `kept \u2014 table ${holder.target.schemaName} stays and uses it`);
      if (step.kind === 'resetDefaultViews' && !dropsLookupOf(step.target.entityLogical)) kept.set(step, 'left as they are \u2014 the lookups in them stay');
      if (step.kind === 'solution' && ids.solution && !isRestrictedSolution(step.target.uniqueName)) kept.set(step, 'kept \u2014 it still holds what stays; a later teardown deletes it');
    }
  }

  // Whether what stays uses this step's part: { by, tables, text, as, lookedUp } - the tables that must stay with it, what it uses itself, and the table
  // that can not go before it (Dataverse refuses a table that another one looks up) - or null.
  async function useOf(step, usedBy) {
    const { target } = step;
    if (step.kind === 'webResource') { const by = usedBy(target.name); return by ? { by } : null; }
    if (step.kind === 'relationship' && !target.existing) {
      const { rel, lookup, ends, lookedUp } = relationshipOf(target.schemaName);
      const by = rel ? usedBy(target.schemaName, lookup) : null;
      return by ? { by, tables: ends, lookedUp } : null;
    }
    if (step.kind === 'role') {
      // By name alone, in any business unit: a role too many here only keeps one that could have gone.
      const rows = await once(step, () => rowsOf(client, `/roles?$select=roleid&$filter=name eq ${odataFilterLiteral(target.name)}`, `security role "${target.name}"`, (row) => isId(row.roleid)));
      const by = rows.map((row) => usedBy(row.roleid)).find(Boolean);
      return by ? { by } : null;
    }
    const table = low(target.entity);
    const part = PARTS[step.kind];
    if (!part || (step.kind === 'form' && target.isMain)) return null;
    const rows = await once(step, () => part.read(client, table, target.name, step.label));
    for (const row of rows) {
      const by = usedBy(row[part.id]);
      if (by) return { by, tables: [table], as: step.label, text: low(rows.filter((one) => low(one[part.id]) === low(row[part.id])).flatMap((one) => part.text.map((column) => one[column] || '')).join('\n')) };
    }
    return null;
  }

  // The rows of a step's part, read once.
  async function once(step, ask) {
    if (!read.has(step)) read.set(step, (await settled(() => (step.target.entity ? unlessGone(low(step.target.entity), ask) : ask()))) || []);
    return read.get(step);
  }

  // The main forms of a table, read once for all the forms of the spec on it (mainFormsIn).
  async function mainFormsOf(table) {
    if (!inventories.has(table)) inventories.set(table, await mainFormsIn(client, table));
    return inventories.get(table);
  }

  function relationshipOf(schemaName) {
    const prefix = spec.solution && spec.solution.publisherPrefix;
    const rel = (spec.relationships || []).find((one) => (one.type === 'ManyToMany' ? manyToManySchemaName(one, prefix) : relationshipSchemaName(one, prefix)) === schemaName);
    if (!rel) return { rel: null };
    return rel.type === 'ManyToMany' ? { rel, ends: [low(rel.entity1), low(rel.entity2)] } : { rel, lookup: rel.lookup && rel.lookup.schemaName, ends: [low(rel.referenced), low(rel.referencing)], lookedUp: low(rel.referenced) === low(rel.referencing) ? null : low(rel.referenced) };
  }

  // Whether the run deletes a relationship that has its lookup on `table`.
  function dropsLookupOf(table) {
    return plan.some((step) => {
      if (step.kind !== 'relationship' || step.target.existing || kept.has(step)) return false;
      const { rel } = relationshipOf(step.target.schemaName);
      return Boolean(rel) && rel.type === 'OneToMany' && low(rel.referencing) === low(table);
    });
  }
}

// The parts on a table that a form can hold: how each is found by its table and name, its id, and the columns that say what it uses itself.
const PARTS = Object.freeze({
  view: { id: 'savedqueryid', text: ['fetchxml', 'layoutxml'], read: (client, table, name, what) => rowsOf(client, `/savedqueries${SAVED}?$select=savedqueryid,fetchxml,layoutxml&$filter=returnedtypecode eq ${odataFilterLiteral(table)} and name eq ${odataFilterLiteral(name)}`, what, (row) => isId(row.savedqueryid)) },
  chart: { id: 'savedqueryvisualizationid', text: ['datadescription'], read: (client, table, name, what) => rowsOf(client, `/savedqueryvisualizations${SAVED}?$select=savedqueryvisualizationid,datadescription&$filter=primaryentitytypecode eq ${odataFilterLiteral(table)} and name eq ${odataFilterLiteral(name)}`, what, (row) => isId(row.savedqueryvisualizationid)) },
  form: { id: 'formid', text: ['formxml'], read: (client, table, name, what) => rowsOf(client, `/systemforms${SAVED}?$select=formid,formxml&$filter=objecttypecode eq ${odataFilterLiteral(table)} and name eq ${odataFilterLiteral(name)} and type ne ${MAIN}`, what, (row) => isId(row.formid)) },
});

// Measured live: deleting a managed solution that held one column of a table removed the whole table.
const MANAGED_RISK = 'Deleting a managed solution would also remove its tables and their rows.';
const MANAGED_SOLUTION = `kept \u2014 it is installed as managed here. ${MANAGED_RISK} Whoever wants that uninstalls it in Power Apps (Solutions)`;
const MANAGED_APP = (name) => `App '${name}' is installed here as part of a managed solution. ${UNINSTALL}`;
const UNINSTALL = 'A teardown removes what a build made, not an installed product. Nothing was deleted. To remove it, uninstall its solution in Power Apps (Solutions).';

async function managedSolution(client, { target }, ids) {
  const rows = await rowsOf(client, `/solutions?$select=solutionid,uniquename,ismanaged&$filter=uniquename eq ${odataFilterLiteral(target.uniqueName)}`, `whether solution '${target.uniqueName}' is an installed product`, (row) => isId(row.solutionid) && isYesNo(row.ismanaged));
  for (const row of rows) ids.solution = low(row.solutionid);
  if (isRestrictedSolution(target.uniqueName)) return null; // never deleted (the solution handler); what builds created in it is listed there all the same
  return rows.some((row) => row.ismanaged) ? `Solution '${target.uniqueName}' is installed here as a managed solution. ${MANAGED_RISK} ${UNINSTALL}` : null;
}

// In the saved layer, which has every app, published or not; one with a change that is not published can have a row there for each layer, and any of them may say
// that it is managed. `apps` is given the id of each.
async function managedApp(client, { target }, apps) {
  const rows = await rowsOf(client, `/appmodules${SAVED}?$select=appmoduleid,uniquename,ismanaged,createdon,modifiedon,_modifiedby_value&$filter=uniquename eq ${odataFilterLiteral(target.uniqueName)}`, `whether app '${target.uniqueName}' is an installed product`, (row) => isId(row.appmoduleid) && isYesNo(row.ismanaged));
  // Of two layers of one app, the one that was saved last says who saved it.
  for (const row of rows) {
    const id = low(row.appmoduleid);
    const before = apps.get(id);
    const last = before && !(Date.parse(row.modifiedon) > Date.parse(before.modifiedon)) ? before : row;
    apps.set(id, { createdOn: row.createdon, modifiedon: last.modifiedon, _modifiedby_value: last._modifiedby_value });
  }
  return rows.some((row) => row.ismanaged) ? MANAGED_APP(target.uniqueName) : null;
}

// The id of the app the app step found, or the error that keeps it: only an app that was asked about before the first step (`target.checked`) and still reads as
// unmanaged is deleted.
function checkedAppId(row, { uniqueName, checked }) {
  const id = String(row.appmoduleid);
  const kept = (why) => new Error(`${why}, so it is kept. Nothing was deleted. Run the teardown again`);
  if (row.ismanaged === true) throw new Error(MANAGED_APP(uniqueName));
  if (row.ismanaged !== false) throw kept('the answer does not say whether it is managed');
  if (!checked || !checked.has(low(id))) throw kept(`app '${uniqueName}' (${id}) is not the one that was looked at before the first delete`);
  return id;
}

// The apps that were asked about before the first step, when the app step's own find has none: one empty answer to a find by name does not make an app that was
// just seen gone, and what follows would take its parts away. Each is read by its id, in the saved layer, which every app has:
//   GET /appmodules(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()  ->  200, or 404 { "error": { "code": "0x80040217", "message": "appmodule With Id = ... Does Not Exist" } }
// Only that 404 is its absence; any other answer ends the run here, before its first delete.
async function checkedApps(client, { uniqueName, checked }) {
  const rows = [];
  for (const id of checked) {
    const unread = (why) => new Error(`whether app '${uniqueName}' (${id}), which was there before the first delete, still is could not be read (${why}), so it is kept. Nothing was deleted. Run the teardown again`);
    const { status, body } = await client.get(`/appmodules(${odataGuid(id)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=appmoduleid,name,appmoduleidunique,ismanaged`).catch((error) => { throw unread(errMsg(error)); });
    if (status === 404 && low(body && body.error && body.error.code) === '0x80040217') continue;
    if (status !== 200 || low(body && body.appmoduleid) !== id) throw unread(`HTTP ${status}`);
    rows.push(body);
  }
  return rows;
}

// The table of a flow has the flow's unique name, e.g. { "workflowid": "...", "uniquename": "new_handleticket", "statecode": 1 }. Activating the flow makes
// it, so a flow that is on has one; whether a draft has one (it was on before) is asked: { id, table, hasTable, createdOn }.
async function flowsOf(client, { label, target }) {
  const rows = await rowsOf(client, `/workflows?$select=workflowid,uniquename,statecode,createdon&$filter=${encodeURIComponent(bpfFilter(target.name, target.entity))}`, label, (row) => isId(row.workflowid) && Number.isInteger(row.statecode));
  const flows = [];
  for (const row of rows) {
    const table = low(row.uniquename);
    if (!/^[a-z][a-z0-9_]*$/.test(table)) throw new Unread(`the table of ${label}`, 'the flow does not say its unique name');
    flows.push({ id: low(row.workflowid), table, createdOn: row.createdon, hasTable: row.statecode === 1 || await definitionOf(client, table, []) !== null });
  }
  return flows;
}

// The main forms of a table as saved, and as published: each id -> its one current row.
async function mainFormsIn(client, table) {
  const what = `the main forms of ${table}`;
  const says = (row) => isId(row.formid) && isYesNo(row.isdefault) && (row.formactivationstate === 0 || row.formactivationstate === 1);
  const layers = [];
  for (const { layer } of [{ layer: SAVED }, { layer: '' }]) {
    const rows = await rowsOf(client, `/systemforms${layer}?$select=formid,name,isdefault,formactivationstate,componentstate&$filter=objecttypecode eq ${odataFilterLiteral(table)} and type eq ${MAIN}`, what, says);
    const byId = new Map();
    for (const row of rows) byId.set(low(row.formid), [...(byId.get(low(row.formid)) || []), row]);
    layers.push(new Map([...byId].map(([key, copies]) => {
      const current = currentLayerRows(copies);
      if (current.length !== 1) throw new Unread(what, 'the answer does not say which are the current ones');
      return [key, current[0]];
    })));
  }
  return layers;
}

// The main form a step names, by its id, or null when there is none. It is found as the step finds it (form-lookup.js). A wrong or ambiguous name is the
// step's own failure, before it deletes anything; a failed read is not.
async function mainFormId(client, { target }, unlessGone) {
  const table = low(target.entity);
  const def = { entityLogicalName: table, name: target.name, formType: target.formType, formId: target.formId };
  const rows = await unlessGone(table, () => rowsOf(client, `/systemforms?$select=formid,objecttypecode,type,name&$filter=${encodeURIComponent(formFilterOf(def))}`, formWords(target), (row) => isId(row.formid)));
  if (rows === null) return null;
  try {
    const id = formIdFrom(def, rows);
    return id ? normalizeFormId(id) : null;
  } catch {
    return null;
  }
}
const isFormRow = (id) => (row) => low(row.formid) === low(id) && typeof row.formxml === 'string';
const formWords = (target) => `form "${target.name}" (${low(target.entity)})`;

// The main forms of the spec that stay on a table that stays: Map(step -> { why, text: what it is made of }). They are judged together, by what is left once
// the others of them are gone, as saved and as published: either is what the table's users have, now or after the next publish. The default one stays; and when
// no main form that is on would be left, one of them stays: the first of the spec that is on in both, else in the one it is needed in.
async function mainFormsThatStay(client, table, steps, { ask, mainFormsOf, unlessGone }) {
  const ours = new Map();
  for (const step of steps) {
    ask(step);
    const id = await mainFormId(client, step, unlessGone);
    if (id) ours.set(id, step);
  }
  const stay = new Map();
  if (ours.size === 0) return stay;
  const layers = await unlessGone(table, () => mainFormsOf(table));
  if (layers === null) return stay;
  for (const [id, step] of ours) {
    if (layers.every((forms) => forms.has(id))) continue;
    ask(step);
    throw new Unread(`the main forms of ${table}`, `one answer has ${formWords(step.target)}, and another does not`, { disagrees: true });
  }
  const isOn = (forms, id) => forms.get(id).formactivationstate === 1;
  const isDefault = (id) => layers.some((forms) => forms.get(id).isdefault);
  const ids = new Set([...ours.keys()].filter(isDefault));
  for (const forms of layers) {
    if ([...forms.keys()].some((id) => isOn(forms, id) && (ids.has(id) || !ours.has(id)))) continue;
    const on = [...ours.keys()].filter((id) => isOn(forms, id));
    if (on.length) ids.add(on.find((id) => layers.every((other) => isOn(other, id))) || on[0]);
  }
  for (const id of ids) {
    const step = ours.get(id);
    ask(step);
    // The layers in which no form but the spec's own is on beside it.
    const alone = layers.filter((forms) => isOn(forms, id) && ![...forms.keys()].some((other) => isOn(forms, other) && !ours.has(other)));
    const only = alone.every((forms) => [...forms.keys()].every((other) => other === id || !isOn(forms, other)));
    const texts = [];
    for (const { layer } of [{ layer: SAVED }, { layer: '' }]) texts.push(...await rowsOf(client, `/systemforms${layer}?$select=formid,formxml&$filter=formid eq ${odataGuid(id)}`, formWords(step.target), isFormRow(id)));
    if (texts.length === 0) throw new Unread(formWords(step.target), 'one answer has it, and another does not', { disagrees: true });
    // Switching a form on is live only once it is published; making it the default is at once (measured live).
    const [is, todo] = alone.length
      ? [only ? `it is the only main form of ${table} that is on` : `without it no main form of ${table} would be on`, `Switch another form on${isDefault(id) ? ', make it the default' : ''} and publish it in Power Apps`]
      : [`it is the default form of ${table}`, 'Make another form the default in Power Apps'];
    stay.set(step, {
      why: `kept \u2014 ${is}, and a teardown does not change other forms to take its place. ${todo}, then run the teardown again`,
      text: low(texts.map((row) => row.formxml).join('\n')),
    });
  }
  return stay;
}

/** What a flow's step says of the table that goes with it, or ''. `done`: it has gone. */
const flowNote = (note, done) => (note ? `${done ? 'with' : 'deletes also'} its table ${note.tables.join(' and ')}, which ${done ? 'held' : 'holds'} where every record stands in the flow` : '');

// The lines of a plan that was refused before anything was sent, each handed to `emit`: { labels, errors }.
function refusedLines(plan, { step, message }, emit) {
  const labels = plan.map((one) => `${one.label} (${one === step ? 'kept' : 'not attempted'} \u2014 the teardown was refused)`);
  labels.forEach((label, i) => emit({ phase: plan[i].phase, status: 'skip', skip: plan[i] === step ? 'kept' : 'not-attempted', label, n: i + 1, total: plan.length }));
  return { labels, errors: [{ step: step.label, message }] };
}
// A run whose page step could not be read stops there, before its first delete (apply.js), and a dry run has failed by then: neither asks anything more.
// Only what stops both says so: a page step that failed without an error (a falsy throw) lets the run go on, which then must have looked.
const pagesRead = (pageResolutions) => ![...pageResolutions.values()].some((one) => one.error || one.reason);
// A run that reads nothing (a dry run with no connection) knows none of it.
const NOTHING_READ = Object.freeze({ refusal: null, offer: null, kept: new Map(), notes: new Map(), goes: new Map(), ids: new Map(), withTable: new Set(), apps: new Map(), gone: new Set() });

module.exports = { preflightTeardown, refusedLines, flowNote, isFormRow, SAVED, MANAGED_RISK, MANAGED_SOLUTION, checkedAppId, checkedApps, pagesRead, NOTHING_READ };
