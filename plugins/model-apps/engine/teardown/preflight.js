'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// What a teardown must know before its first delete, read once and by the same code for the dry run (preview.js, apply.js) and the run (apply.js):
//
//   1. MANAGED. The solution and the app of the spec's names are what a build makes only when they are unmanaged. A managed one is an installed
//      product: deleting the solution uninstalls it, with the rows of its tables. Each is asked on its own, so that a run whose app is gone (or has
//      another name here) still never reaches a managed solution. Either refuses the whole run.
//   2. MAIN FORMS THAT STAY. On a table that stays, a teardown changes no other form: it neither switches one on nor makes one the default, because
//      whose they are, and how they were before the build, is not known. So a form of the spec that is the table's default, or its only main form that
//      is on, is kept. What that form uses (scripts, roles, lookups, quick views, views, charts) can not go while it is there - Dataverse refuses it -
//      so it is kept as well, and with it the tables that holds. All of it is decided here, so that the run neither fails on it nor stops half way.
//   3. PROCESS FLOWS. A flow keeps where every record stands in it in a table of its own, which Dataverse deletes with the flow. The table is named.
//
// NOTHING IS GUESSED. A read that is refused or fails, an answer that is no whole list, and a row without the flag it is asked for refuse the run:
// `undefined` is not `false`. Nothing was sent by then, so nothing is left half done.
//
// The answer: { refusal: { step, message } | null, kept: Map(step -> why), notes: Map(step -> { tables }), switchesBackOn: Set(form steps
// that switched the other main forms of a table off, which the run deletes) }. The steps are the plan's own objects (plan.js planTeardown).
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

// A fact that could not be established. `step` names whose it is.
class Unread extends Error {
  constructor(what, why) {
    super(`${what[0].toUpperCase()}${what.slice(1)} could not be read (${why})`);
    this.unread = true;
  }
}

// Every row of a list, or Unread. collectionRows follows the pages and refuses an answer that is no list; the marks an answer may carry about its own
// completeness are read here, on the way:
//   { "value": [], "@Microsoft.Dynamics.CRM.morerecords": true }      more rows, and no link to them
//   { "@odata.count": 2, "value": [ <one row> ] }                     more rows than came
async function rowsOf(client, path, what, says) {
  const marks = { declared: 0, cut: false };
  let rows;
  try {
    rows = await collectionRows(watched(client, marks), path, what);
  } catch (error) {
    throw new Unread(what, errMsg(error).replace(`${what}: `, '')); // collectionRows puts the label it was given first
  }
  if (marks.cut || rows.length < marks.declared) throw new Unread(what, 'the answer says that more rows exist than it holds');
  if (!rows.every((row) => row !== null && typeof row === 'object' && says(row))) throw new Unread(what, 'a row does not say what was asked for');
  return rows;
}

// The client, with what its answers say of their own completeness noted in `marks`.
function watched(client, marks) {
  const seen = (response) => {
    const body = response && response.body;
    if (body !== null && typeof body === 'object') {
      marks.declared = Math.max(marks.declared, declaredCount(body) || 0);
      if (body['@Microsoft.Dynamics.CRM.morerecords'] === true && body['@odata.nextLink'] === undefined) marks.cut = true;
    }
    return response;
  };
  const out = { get: async (at) => seen(await client.get(at)) };
  if (typeof client.getAbsolute === 'function') out.getAbsolute = async (at) => seen(await client.getAbsolute(at));
  if (typeof client.apiUrl === 'function') out.apiUrl = (at) => client.apiUrl(at);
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
 * @param {{ get: Function, getAbsolute?: Function, apiUrl?: Function }} client the Dataverse request client (dataverse-requests.js requestClientOf)
 */
async function preflightTeardown(plan, spec, client) {
  const kept = new Map();
  const notes = new Map();
  const switchesBackOn = new Set();
  const read = new Map(); // what useOf read of a step's part
  if (plan.length === 0) return { refusal: null, kept, notes, switchesBackOn };
  let asking = plan[0]; // the step whose fact is being read, for the refusal
  try {
    if (!client || typeof client.get !== 'function') throw new Unread('whether the app is an installed product', 'this connection can not read it');
    for (const step of plan) {
      asking = step;
      const managed = step.kind === 'solution' ? await managedSolution(client, step) : step.kind === 'app' ? await managedApp(client, step) : null;
      if (managed) return { refusal: { step, message: managed }, kept, notes, switchesBackOn };
    }
    for (const step of plan.filter((one) => one.kind === 'businessProcessFlows')) {
      asking = step;
      const tables = await flowTables(client, step);
      if (tables.length) notes.set(step, { tables });
    }
    await keepForms((step) => { asking = step; });
  } catch (error) {
    if (!error || error.unread !== true) throw error;
    return { refusal: { step: asking, message: `${error.message}. Nothing was deleted. Run the teardown again.` }, kept: new Map(), notes: new Map(), switchesBackOn: new Set() };
  }
  return { refusal: null, kept, notes, switchesBackOn };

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
      if (await isOwnTable(client, table)) going.push(table);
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
      for (const step of mains) {
        if (judged.has(step) || going.includes(low(step.target.entity))) continue;
        ask(step);
        judged.add(step);
        const form = await mainFormThatStays(client, step);
        if (!form) continue;
        kept.set(step, form.why);
        documents.push({ text: form.text, by: `form "${step.target.name}" on ${low(step.target.entity)}` });
        changed = true;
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
    for (const step of mains) if (going.includes(low(step.target.entity)) && switchedOthersOff(step)) switchesBackOn.add(step);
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

  // Whether the build of this spec switched the other main forms of the form's table off.
  function switchedOthersOff({ target }) {
    return (spec.forms || []).some((form) => form.deactivateOtherMainForms === true && form.name === target.name && low(form.entity) === low(target.entity));
  }

  // Whether what stays uses this step's part: { by, tables, text, as } - the tables that must stay with it and what it uses itself - or null.
  async function useOf(step, usedBy) {
    const { target } = step;
    if (step.kind === 'webResource') { const by = usedBy(target.name); return by ? { by } : null; }
    if (step.kind === 'relationship' && !target.existing) {
      const { rel, lookup, ends } = relationshipOf(target.schemaName);
      const by = rel ? usedBy(target.schemaName, lookup) : null;
      return by ? { by, tables: ends } : null;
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

  // The rows of a step's part, read once. A table that is not there answers "not found in the MetadataCache" to a filter on it: it has no such part.
  async function once(step, ask) {
    if (!read.has(step)) {
      read.set(step, await ask().catch((error) => {
        if (error && error.unread === true && /not found in the MetadataCache/i.test(error.message)) return [];
        throw error;
      }));
    }
    return read.get(step);
  }

  function relationshipOf(schemaName) {
    const prefix = spec.solution && spec.solution.publisherPrefix;
    const rel = (spec.relationships || []).find((one) => (one.type === 'ManyToMany' ? manyToManySchemaName(one, prefix) : relationshipSchemaName(one, prefix)) === schemaName);
    if (!rel) return { rel: null };
    return rel.type === 'ManyToMany' ? { rel, ends: [low(rel.entity1), low(rel.entity2)] } : { rel, lookup: rel.lookup && rel.lookup.schemaName, ends: [low(rel.referenced), low(rel.referencing)] };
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

const UNINSTALL = 'A teardown removes what a build made, not an installed product. Nothing was deleted. To remove it, uninstall its solution in Power Apps (Solutions).';

async function managedSolution(client, { target }) {
  if (isRestrictedSolution(target.uniqueName)) return null; // never deleted (the solution handler)
  const rows = await rowsOf(client, `/solutions?$select=solutionid,uniquename,ismanaged&$filter=uniquename eq ${odataFilterLiteral(target.uniqueName)}`, `whether solution '${target.uniqueName}' is an installed product`, (row) => isId(row.solutionid) && isYesNo(row.ismanaged));
  return rows.some((row) => row.ismanaged) ? `Solution '${target.uniqueName}' is installed here as a managed solution. ${UNINSTALL}` : null;
}

// In both layers: an app is in the saved one before it is published, and either row may be the one that says it is managed.
async function managedApp(client, { target }) {
  for (const { layer } of [{ layer: '' }, { layer: SAVED }]) {
    const rows = await rowsOf(client, `/appmodules${layer}?$select=appmoduleid,uniquename,ismanaged&$filter=uniquename eq ${odataFilterLiteral(target.uniqueName)}`, `whether app '${target.uniqueName}' is an installed product`, (row) => isId(row.appmoduleid) && isYesNo(row.ismanaged));
    if (rows.some((row) => row.ismanaged)) return `App '${target.uniqueName}' is installed here as part of a managed solution. ${UNINSTALL}`;
  }
  return null;
}

// One table's definition, or null when there is none.
async function definitionOf(client, table, columns) {
  const what = `table ${table}`;
  let response;
  try {
    response = await client.get(`/EntityDefinitions(LogicalName='${odataLit(table)}')?$select=${['LogicalName', ...columns].join(',')}`);
  } catch (error) {
    throw new Unread(what, errMsg(error));
  }
  if (response && response.status === 404) return null;
  const body = response && response.status >= 200 && response.status < 300 ? response.body : null;
  if (!body || low(body.LogicalName) !== table) throw new Unread(what, body ? 'the answer is not its definition' : `HTTP ${response && response.status}`);
  return body;
}

// A table the run deletes: a custom one that is nobody's product. One that is not there has no form either.
async function isOwnTable(client, table) {
  const row = await definitionOf(client, table, ['IsCustomEntity', 'IsManaged']);
  if (row === null) return true;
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

// A main form of the spec on a table that stays, when it has to stay too: { why, text: what it is made of }, else null (also when there is no such form).
async function mainFormThatStays(client, { target }) {
  const table = low(target.entity);
  const what = `form "${target.name}" (${table})`;
  // The form is found as the step finds it (form-lookup.js). A wrong or ambiguous name is the step's own failure, before it deletes anything; a failed
  // read is not. A table that is not there answers "not found in the MetadataCache" to a filter on it: it has no form.
  const def = { entityLogicalName: table, name: target.name, formType: target.formType, formId: target.formId };
  let id;
  try {
    id = formIdFrom(def, await rowsOf(client, `/systemforms?$select=formid,objecttypecode,type,name&$filter=${encodeURIComponent(formFilterOf(def))}`, what, (row) => isId(row.formid)));
  } catch (error) {
    if (error && error.unread === true && !/not found in the MetadataCache/i.test(error.message)) throw error;
    return null;
  }
  if (!id) return null;
  id = normalizeFormId(id);
  const says = (row) => isId(row.formid) && isYesNo(row.isdefault) && (row.formactivationstate === 0 || row.formactivationstate === 1);
  // As saved and as published: either is what the table's users have, now or after the next publish.
  let isDefault = false;
  let isLast = false;
  for (const { layer } of [{ layer: SAVED }, { layer: '' }]) {
    const rows = await rowsOf(client, `/systemforms${layer}?$select=formid,isdefault,formactivationstate,componentstate&$filter=objecttypecode eq ${odataFilterLiteral(table)} and type eq ${MAIN}`, `the main forms of ${table}`, says);
    const byId = new Map();
    for (const row of rows) byId.set(low(row.formid), [...(byId.get(low(row.formid)) || []), row]);
    const forms = new Map([...byId].map(([key, copies]) => [key, currentLayerRows(copies)]));
    if (!forms.has(id) || [...forms.values()].some((copies) => copies.length !== 1)) throw new Unread(`the main forms of ${table}`, 'the answer does not say which are the current ones');
    const [own] = forms.get(id);
    isDefault = isDefault || own.isdefault;
    isLast = isLast || (own.formactivationstate === 1 && ![...forms].some(([key, [form]]) => key !== id && form.formactivationstate === 1));
  }
  if (!isDefault && !isLast) return null;
  const texts = [];
  for (const { layer } of [{ layer: SAVED }, { layer: '' }]) texts.push(...await rowsOf(client, `/systemforms${layer}?$select=formid,formxml&$filter=formid eq ${odataGuid(id)}`, what, (row) => low(row.formid) === id && typeof row.formxml === 'string'));
  if (texts.length === 0) throw new Unread(what, 'the answer holds no form');
  // Switching a form on is live only once it is published; making it the default is at once (measured live).
  const [is, todo] = isLast
    ? [`it is the only main form of ${table} that is on`, `Switch another form on${isDefault ? ', make it the default' : ''} and publish it in Power Apps`]
    : [`it is the default form of ${table}`, 'Make another form the default in Power Apps'];
  return {
    why: `kept \u2014 ${is}, and a teardown does not change other forms to take its place. ${todo}, then run the teardown again`,
    text: low(texts.map((row) => row.formxml).join('\n')),
  };
}

/** What a flow's step says of the table that goes with it, or ''. `done`: it has gone. */
const flowNote = (note, done) => (note ? `${done ? 'with' : 'deletes also'} its table ${note.tables.join(' and ')}, which ${done ? 'held' : 'holds'} where every record stands in the flow` : '');

// The lines of a plan that was refused before anything was sent, each handed to `emit`: { labels, errors }.
function refusedLines(plan, { step, message }, emit) {
  const labels = plan.map((one) => `${one.label} (${one === step ? 'kept' : 'not attempted'} \u2014 the teardown was refused)`);
  labels.forEach((label, i) => emit({ phase: plan[i].phase, status: 'skip', skip: plan[i] === step ? 'kept' : 'not-attempted', label, n: i + 1, total: plan.length }));
  return { labels, errors: [{ step: step.label, message }] };
}
// A run that reads nothing (a dry run with no connection) knows none of it.
const NOTHING_READ = Object.freeze({ refusal: null, kept: new Map(), notes: new Map(), switchesBackOn: new Set() });

module.exports = { preflightTeardown, refusedLines, flowNote, NOTHING_READ };
