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
const { odataFilterLiteral, odataLit } = require('../contract/odata.js');
const { relationshipSchemaName, manyToManySchemaName, FORM_GUID_RE } = require('../contract/app-spec.js');
const { collectionRows, currentLayerRows } = require('../managed/app-components.js');
const { declaredCount } = require('../managed/systemform-inventory.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');
const { bpfFilter } = require('../features/process-flows/bpf-def.js');
const { formFilterOf, formIdFrom, normalizeFormId } = require('../features/forms/form-lookup.js');
const { errMsg } = require('../support/err-msg.js');

const SAVED = '/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const MAIN = 2; // systemform.type: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform
const low = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();

// A fact that could not be established: `service` the code of the answer that refused it, `disagrees` whether answers to it contradict each other.
class Unread extends Error {
  constructor(what, why, { service = null, disagrees = false } = {}) {
    super(`${what[0].toUpperCase()}${what.slice(1)} could not be read (${why})`);
    this.unread = true;
    this.what = what;
    this.service = service;
    this.disagrees = disagrees;
  }
}

// A question whose answers disagree is asked again after each of these waits, and then refuses the run: longer together than the answers were seen to.
const WAITS_MS = Object.freeze([1000, 2000, 3000]);

// Every row of a list, or Unread. collectionRows follows the pages and refuses an answer that is no list; the marks an answer may carry about its own
// completeness are read here, on the way:
//   { "value": [], "@Microsoft.Dynamics.CRM.morerecords": true }      more rows, and no link to them
//   { "@odata.count": 2, "value": [ <one row> ] }                     more rows than came
async function rowsOf(client, path, what, says) {
  const marks = { declared: 0, cut: false, service: null };
  let rows;
  try {
    rows = await collectionRows(watched(client, marks), path, what);
  } catch (error) {
    throw new Unread(what, errMsg(error).replace(`${what}: `, ''), { service: marks.service }); // collectionRows puts the label it was given first
  }
  if (marks.cut || rows.length < marks.declared) throw new Unread(what, 'the answer says that more rows exist than it holds');
  if (!rows.every((row) => row !== null && typeof row === 'object' && says(row))) throw new Unread(what, 'a row does not say what was asked for');
  return rows;
}

// The client, with what its answers say of their own completeness noted in `marks`, and the code of one that refused, e.g. { "error": { "code": "0x80041102" } }.
// A read-only session follows a page only on the chain that its first page issued (collectionRows asks for one), so `chain` is handed on.
function watched(client, marks) {
  const seen = (response) => {
    const body = response && response.body;
    if (body !== null && typeof body === 'object') {
      marks.declared = Math.max(marks.declared, declaredCount(body) || 0);
      if (body['@Microsoft.Dynamics.CRM.morerecords'] === true && body['@odata.nextLink'] === undefined) marks.cut = true;
      if (response.status >= 400 && body.error && typeof body.error.code === 'string') marks.service = body.error.code.toLowerCase();
    }
    return response;
  };
  const out = { get: async (at) => seen(await client.get(at)) };
  if (typeof client.getAbsolute === 'function') out.getAbsolute = async (at) => seen(await client.getAbsolute(at));
  if (typeof client.apiUrl === 'function') out.apiUrl = (at) => client.apiUrl(at);
  if (typeof client.chain === 'function') out.chain = () => watched(client.chain(), marks);
  return out;
}

const isId = (value) => typeof value === 'string' && FORM_GUID_RE.test(value);
const isYesNo = (value) => typeof value === 'boolean';
// Whether `text` names `name`, as a whole name: `contoso_ticket` is not named by `contoso_ticketid`, nor by the script `contoso_ticket.js`.
const names = (text, name) => {
  const wanted = low(name);
  if (!wanted) return false;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    if (!/[a-z0-9_.]/.test(text[at - 1] || ' ') && !/[a-z0-9_.]/.test(text[at + wanted.length] || ' ')) return true;
  }
  return false;
};

/**
 * @param {ReadonlyArray<object>} plan the steps
 * @param {object} spec the App Spec they were planned from
 * @param {{ get: Function, getAbsolute?: Function, apiUrl?: Function, chain?: Function }} client the Dataverse request client (dataverse-requests.js requestClientOf)
 * @param {{ wait?: (ms: number) => Promise<unknown> }} [host] how to wait before a question is asked again; without it, it is not
 */
async function preflightTeardown(plan, spec, client, { wait = null } = {}) {
  const kept = new Map();
  const notes = new Map();
  const apps = new Set();
  const read = new Map(); // what useOf read of a step's part
  const inventories = new Map(); // the main forms of a table
  const gone = new Set();
  if (plan.length === 0) return { refusal: null, kept, notes, apps, gone, useOf, relationshipOf };
  let asking = plan[0]; // the step whose fact is being read, for the refusal
  try {
    if (!client || typeof client.get !== 'function') throw new Unread('whether the app is an installed product', 'this connection can not read it');
    for (const step of plan) {
      asking = step;
      const managed = step.kind === 'solution' ? await managedSolution(client, step) : step.kind === 'app' ? await managedApp(client, step, apps) : null;
      if (managed) return { refusal: { step, message: managed }, kept, notes, apps, gone };
    }
    for (const step of plan.filter((one) => one.kind === 'businessProcessFlows')) {
      asking = step;
      const tables = (await settled(() => unlessGone(low(step.target.entity), () => flowTables(client, step)))) || [];
      if (tables.length) notes.set(step, { tables });
    }
    await keepForms((step) => { asking = step; });
  } catch (error) {
    if (!error || error.unread !== true) throw error;
    return { refusal: { step: asking, message: `${error.message}. Nothing was deleted. Run the teardown again.` }, kept: new Map(), notes: new Map(), apps: new Set(), gone: new Set() };
  }
  return { refusal: null, kept, notes, apps, gone, useOf, relationshipOf };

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
    const mains = plan.filter((step) => step.kind === 'form' && step.target.isMain);
    if (mains.length === 0) return;
    const tableStep = new Map(plan.filter((step) => step.kind === 'table').map((step) => [step.target.logical, step]));
    let going = []; // the tables with a main form of the spec that the run deletes
    for (const table of new Set(mains.map((step) => low(step.target.entity)))) {
      const own = tableStep.get(table);
      if (!own || own.target.existing) continue;
      ask(own);
      if (await settled(() => isOwnTable(client, table)) !== false) going.push(table); // null: it is not there, and has no form
    }
    const documents = []; // what stays, as text: { text, by }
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
      if (step.kind === 'solution' && !isRestrictedSolution(step.target.uniqueName)) kept.set(step, 'kept \u2014 it still holds what stays; a later teardown deletes it');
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

async function managedSolution(client, { target }) {
  if (isRestrictedSolution(target.uniqueName)) return null; // never deleted (the solution handler)
  const rows = await rowsOf(client, `/solutions?$select=solutionid,uniquename,ismanaged&$filter=uniquename eq ${odataFilterLiteral(target.uniqueName)}`, `whether solution '${target.uniqueName}' is an installed product`, (row) => isId(row.solutionid) && isYesNo(row.ismanaged));
  return rows.some((row) => row.ismanaged) ? `Solution '${target.uniqueName}' is installed here as a managed solution. ${MANAGED_RISK} ${UNINSTALL}` : null;
}

// In the saved layer, which has every app, published or not; one with a change that is not published can have a row there for each layer, and any of them may say
// that it is managed. `apps` is given the id of each.
async function managedApp(client, { target }, apps) {
  const rows = await rowsOf(client, `/appmodules${SAVED}?$select=appmoduleid,uniquename,ismanaged&$filter=uniquename eq ${odataFilterLiteral(target.uniqueName)}`, `whether app '${target.uniqueName}' is an installed product`, (row) => isId(row.appmoduleid) && isYesNo(row.ismanaged));
  for (const row of rows) apps.add(low(row.appmoduleid));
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

// Whether a table is proven not to be there: by the list of tables filtered to its name, whole and empty (as guarded.js tableProvenGone asks it). A list that
// can not be read refuses the run.
async function goneTable(client, table) {
  const rows = await rowsOf(client, `/EntityDefinitions?$select=LogicalName&$filter=LogicalName eq ${odataFilterLiteral(table)}`, `whether table ${table} is there`, (row) => low(row.LogicalName) === table);
  return rows.length === 0;
}

// One table's definition, or null when the list of tables says that there is none: a 404 alone does not.
async function definitionOf(client, table, columns) {
  const what = `table ${table}`;
  let response;
  try {
    response = await client.get(`/EntityDefinitions(LogicalName='${odataLit(table)}')?$select=${['LogicalName', ...columns].join(',')}`);
  } catch (error) {
    throw new Unread(what, errMsg(error));
  }
  if (response && response.status === 404) {
    if (await goneTable(client, table)) return null;
    throw new Unread(what, 'its definition is not found, and the list of tables has it', { disagrees: true });
  }
  const body = response && response.status >= 200 && response.status < 300 ? response.body : null;
  if (!body || low(body.LogicalName) !== table) throw new Unread(what, body ? 'the answer is not its definition' : `HTTP ${response && response.status}`);
  return body;
}

// Whether the run deletes a table: a custom one that is nobody's product. null for one that is not there, which has no form either.
async function isOwnTable(client, table) {
  const row = await definitionOf(client, table, ['IsCustomEntity', 'IsManaged']);
  if (row === null) return null;
  if (!isYesNo(row.IsCustomEntity) || !isYesNo(row.IsManaged)) throw new Unread(`table ${table}`, 'the answer does not say whether it is custom and managed');
  return row.IsCustomEntity && !row.IsManaged;
}

// The table of a flow has the flow's unique name, e.g. { "workflowid": "...", "uniquename": "new_handleticket", "statecode": 1 }. Activating the flow makes
// it, so a flow that is on has one; whether a draft has one (it was on before) is asked.
async function flowTables(client, { label, target }) {
  const rows = await rowsOf(client, `/workflows?$select=workflowid,uniquename,statecode&$filter=${encodeURIComponent(bpfFilter(target.name, target.entity))}`, label, (row) => isId(row.workflowid) && Number.isInteger(row.statecode));
  const tables = [];
  for (const row of rows) {
    const table = low(row.uniquename);
    if (!/^[a-z][a-z0-9_]*$/.test(table)) throw new Unread(`the table of ${label}`, 'the flow does not say its unique name');
    if (row.statecode === 1 || await definitionOf(client, table, []) !== null) tables.push(table);
  }
  return tables;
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
const NOTHING_READ = Object.freeze({ refusal: null, kept: new Map(), notes: new Map(), apps: new Set(), gone: new Set() });

module.exports = { preflightTeardown, refusedLines, flowNote, rowsOf, isFormRow, names, low, SAVED, MANAGED_RISK, MANAGED_SOLUTION, checkedAppId, checkedApps, pagesRead, NOTHING_READ };
