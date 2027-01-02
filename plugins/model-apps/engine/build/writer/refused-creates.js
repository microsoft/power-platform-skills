'use strict';
// The way out of a declared create that Dataverse answered with a clear refusal, for every kind the binding store manages: a business rule, a process flow, a
// form, a dashboard, a view and a chart. The attempt of such a create stays in the store, prepared from the declaration that was refused, and stopped every
// later build: the maker could not correct the entry, and could not take it out.
//
// The store knows a refusal from a lost answer (engine/managed/binding-facts.js createRefused): the send window counts a request the service answered
// with its own error, e.g. 400 { "error": { "code": "0x80040203", "message": "..." } }, as not started, and one without an answer as possibly carried out.
// A refusal alone is not taken for it: the same answer can come from a create that was saved and then not finished. So both of these are read fresh,
// before anything of the build is written, and only then is the attempt let go:
//   - no row under the id the create was sent with, in the saved and in the published layer (a workflow has one layer);
//   - no row of the name it was sent with, where the name is known.
// A row that is there, and any other answer, keep the attempt and today's stop. So does a lost answer, which is not read at all.
//
// A build never removes a local draft. Where one is left at the id (dashboards, views, charts), the maker is told its one file: once it is deleted, the same
// command goes on. Loaded only for a build whose store holds such an attempt, or a rule whose recorded create has other values than this version sends
// (business-rule-values.js planAnew), which is let go in the same way (letGoOfCreate).
const { odataLit } = require('../../contract/odata.js');
const { canonicalJson } = require('../../contract/declared-reconcile.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { refusal } = require('../../transport/retry-policy.js');
const { runEnded } = require('../../features/tables/unkeyed-sample-rows.js');

const ROW_MISSING = '0x80040217'; // "<table> With Id = <id> Does Not Exist"
// An empty list says nothing else of itself: no error and no link to a next page, whatever they hold, no more rows and no count of any.
const isEmptyPage = (body) => !!body && Array.isArray(body.value) && !body.value.length && !['error', 'Error', '@odata.nextLink'].some((key) => key in body)
  && [undefined, false].includes(body['@Microsoft.Dynamics.CRM.morerecords']) && [undefined, 0].includes(body['@odata.count']);
const lc = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();
const named = (name, more) => (name ? `name eq '${odataLit(name)}' and ${more}` : null);
// Per family: its collection and id column, its layers, the folder of its local drafts, and the filter for a row of one name on one table.
const KINDS = {
  rule: { noun: 'business rule', set: 'workflows', id: 'workflowid', byName: (name, table) => name && require('../../features/process-flows/business-rule-filter.js').businessRuleFilter(name, table) },
  bpf: { noun: 'process flow', set: 'workflows', id: 'workflowid', byName: (name, table) => name && require('../../features/process-flows/bpf-def.js').bpfFilter(name, table) },
  form: { noun: 'form', set: 'systemforms', id: 'formid', layered: true, drafts: 'forms', byName: (name, table) => named(name, `objecttypecode eq '${odataLit(table)}'`) },
  dashboard: { noun: 'dashboard', set: 'systemforms', id: 'formid', layered: true, drafts: 'dashboards', byName: (name) => named(name, 'type eq 0') },
  view: { noun: 'view', set: 'savedqueries', id: 'savedqueryid', layered: true, drafts: 'views', byName: (name, table) => named(name, `returnedtypecode eq '${odataLit(table)}'`) },
  chart: { noun: 'chart', set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid', layered: true, drafts: 'charts', byName: (name, table) => named(name, `primaryentitytypecode eq '${odataLit(table)}'`) },
};

// The name and the table of an attempt: what it was declared as, or, for a view or a chart, its key `<table>/<name>` (one with a key of its own has no name here).
function namedBy(attempt) {
  const d = attempt.declaration || {};
  const scope = (attempt.knownScopes || []).find((s) => s && s.type === 'table');
  const table = lc(d.entity || (scope && scope.table) || attempt.key.split('/')[0]);
  const inKey = lc(attempt.key).startsWith(`${table}/`) ? attempt.key.slice(table.length + 1) : null;
  return { table, name: d.name || (attempt.family === 'view' || attempt.family === 'chart' ? inKey : null) };
}

/**
 * Ask whether nothing of the create `attempt` is in the environment, by fresh reads, so that it may be let go. Every answer must say so itself: a 404 of a
 * proxy carries no Dataverse code, and a list that says more rows exist, or has an error beside it, is not an empty one. The record is observed before the
 * reads, so that the store refuses to let go of one that another run changed meanwhile (managed-bindings.js releaseAbsentCreate).
 *   GET /workflows(<id>)?$select=workflowid              404 { "error": { "code": "0x80040217" } }
 *   GET /workflows?$select=workflowid&$filter=<name>     200 { "value": [] }, and no sign of another page
 * Answers { observation }, or { kept: <why> }.
 */
async function absentCreate({ store, client, attempt }) {
  const kind = KINDS[attempt.family];
  const { name, table } = namedBy(attempt);
  const get = (path) => client.get(path, { headers: { Consistency: 'Strong' } });
  const unpublished = (one) => `/Microsoft.Dynamics.CRM.RetrieveUnpublished${one ? '' : 'Multiple'}()`;
  try {
    const { observation } = store.observeRetirement({ family: attempt.family, key: attempt.key });
    for (const layer of kind.layered ? [unpublished(true), ''] : ['']) {
      const res = await get(`/${kind.set}(${attempt.root.id})${layer}?$select=${kind.id}`);
      const error = res.status === 404 && res.body && (res.body.error || res.body.Error);
      if (!error || typeof error.code !== 'string' || lc(error.code) !== ROW_MISSING) return { kept: res.status === 200 ? 'its row is there' : `its row could not be read (HTTP ${res.status})` };
    }
    const filter = kind.byName(name, table);
    for (const layer of filter ? (kind.layered ? [unpublished(false), ''] : ['']) : []) {
      const { status, body } = await get(`/${kind.set}${layer}?$select=${kind.id}&$filter=${encodeURIComponent(filter)}`);
      if (status === 200 && body && Array.isArray(body.value) && body.value.length) return { kept: `a ${kind.noun} of its name is there` };
      if (status !== 200 || !isEmptyPage(body)) return { kept: `its name could not be looked up (HTTP ${status})` };
    }
    return { observation };
  } catch (err) {
    if (runEnded(err)) throw err;
    return { kept: `${(err && err.code) || 'error'}: ${(err && err.message) || String(err)}` };
  }
}

/** Let go of one such create, so that its entry is planned anew under the same id. Answers '', or why it is kept. */
async function letGoOfCreate({ store, client, attempt }) {
  const { observation, kept } = await absentCreate({ store, client, attempt });
  if (kept) return kept;
  try { store.releaseAbsentCreate({ token: attempt.token, observation }); } catch (err) { return `${(err && err.code) || 'error'}: ${(err && err.message) || String(err)}`; }
  return '';
}

// The entry of today's spec that declares the attempt, or undefined; and `other`, the other entry that makes a rule or flow of its name on its table, or a dashboard of its name, if any:
// a plain one, or a declared one with a key of its own. It would be made under another id.
function entryOf(spec, attempt) {
  const { family, key } = attempt;
  const { isDeclaredRuleOn, isDeclaredBpfOn, isDeclaredDashboardOn } = require('./common.js');
  const [list, isDeclared, keyOf] = {
    rule: () => [spec.businessRules, isDeclaredRuleOn, require('../../contract/rule-settlement.js').ruleKey],
    bpf: () => [spec.businessProcessFlows, isDeclaredBpfOn, require('../../features/process-flows/bpf-settlement.js').bpfKey],
    form: () => [spec.forms, require('../../contract/form-order.js').isDeclaredFormOn, require('../../contract/form-layout-reconcile.js').formLayoutKey],
    dashboard: () => [spec.dashboards, isDeclaredDashboardOn, require('../../contract/dashboard-reconcile.js').dashboardKey],
    view: () => [spec.views, require('../../contract/view-reconcile.js').isDeclaredView, require('../../contract/view-reconcile.js').declaredViewKey],
    chart: () => [spec.charts, require('../../contract/chart-reconcile.js').isDeclaredChart, require('../../contract/chart-reconcile.js').declaredChartKey],
  }[family]();
  const entry = (list || []).find((x) => isDeclared(x) && keyOf(x) === key);
  const { name, table } = namedBy(attempt);
  return { entry, other: (list || []).find((x) => x !== entry && (family === 'dashboard' || lc(x.entity) === table) && lc(x.name) === lc(name)) };
}
// Whether this view create was refused by the service protection limits (429) and the workspace has the record of it, readable or not: while its entry is
// declared, the next build sends the same create again by that record, with steps of its own (engine/managed/stable-view-refusal.js).
function rateLimitedView({ placeOf, readAt }, store, { family, token }) {
  const at = family === 'view' ? placeOf(store, token) : null;
  try { return !!at && readAt(at) !== null; } catch { return true; }
}
// Whether a dashboard is declared as it was when its create was refused.
function unchangedDashboard(entry, attempt) {
  const { canonicalDeclaration } = require('../../features/dashboards/dashboard-reconcile.js');
  return !!entry && canonicalJson(canonicalDeclaration(entry)) === canonicalJson(attempt.declaration);
}

/**
 * Let go of every refused create of the store that a fresh read shows nothing of, before the build writes anything.
 * @param {object} run the attempt's shared state (run.js)
 * @param {{ attempt: object, exact: boolean }[]} refused the store's refused creates (managed-bindings.js refusedCreates). A create whose local draft is still there is kept for a declared entry, and
 *   `run.refusedDraft(family, key)` then answers what the maker does about it, or null.
 */
async function releaseRefusedCreates(run, refused) {
  const { spec, provision, opts, bindingGroups: { store } } = run;
  const client = requestClientOf(provision);
  const advice = new Map();
  run.refusedDraft = (family, key) => advice.get(`${family}\0${key}`) || null;
  for (const { attempt, exact } of refused.filter((x) => KINDS[x.attempt.family])) {
    const { family, key, root } = attempt;
    const { noun, drafts } = KINDS[family];
    // The maker's copy of a refused dashboard create is taken up again as it is while its entry is unchanged (dashboard-create-reopen.js).
    const { entry, other } = entryOf(spec, attempt);
    // A rule, flow or dashboard an older version left need not say which of its requests was refused (`exact`, binding-facts.js createRefused). Its first create may still arrive,
    // and is made only once as long as its id is kept: so not while another entry of its name would be made under an id of its own. A plain rule or flow meets the
    // stop of the phase, which holds its name and says what to do (run-artifacts.js holdRemovedWorkflowAttempts); any other is stopped here. A dashboard's attempt
    // goes on in a later epoch only where nothing of the earlier ones was carried out, so its epoch says nothing.
    const dashboard = family === 'dashboard';
    if (!entry && !exact && (other || (!dashboard && attempt.sendWindow.epoch > 1))) {
      const plain = other && other.reconcile !== 'declared';
      if (!other || (plain && !dashboard)) continue;
      const message = `declared ${noun} "${key}": an earlier build's create of it is still waiting to be proved, and the spec now has the same ${noun} ${plain ? 'without "reconcile": "declared"' : 'under another key'}, which could make it twice. Put its entry back as "reconcile": "declared" under the key it had, run the build again, and keep that key: a build does not move a ${noun} it has made to another key`;
      throw run.managedStop('preflight', `declared ${noun} "${key}"`, 'managed-not-settled', { cause: refusal(message, { code: 'managed-not-settled' }) });
    }
    if (dashboard && exact && unchangedDashboard(entry, attempt)) continue;
    if (entry && rateLimitedView(run.ports.stores.refusedViewCreates, store, attempt)) continue;
    const absent = client ? await absentCreate({ store, client, attempt }) : { kept: 'no client' };
    if (absent.kept) continue;
    const local = drafts ? await require('../../managed/creates-local.js').readLocalCreateState(provision, family, root.id).catch(() => ({ state: 'unreadable' })) : { state: 'fresh' };
    // The workspace's index still lists a draft whose file the maker deleted, as a copy without edits: nothing is left in it to keep.
    const clean = local.state === 'fresh' || (local.state === 'synced' && !local.dirty);
    const slash = /\\/.test(opts.workspaceDir || '') ? '\\' : '/';
    const file = [opts.workspaceDir || '.maker-workspace', drafts, `${root.id}.json`].join(slash);
    const was = `Dataverse refused the create of the declared ${noun} "${key}" in an earlier build, and a fresh read shows that nothing of it exists in the environment`;
    if (entry && !clean) {
      const message = `${was}. What is left is its local draft, which a build never removes: put anything you want to keep of it into the spec, delete the file ${file}, then run the same command again. It goes on from there, with the entry corrected or as it is`;
      if (dashboard) throw run.managedStop('preflight', `declared dashboard "${key}"`, 'create-completion-required', { cause: Object.assign(refusal(message, { code: 'create-completion-required' }), { orderedSteps: true }) });
      advice.set(`${family}\0${key}`, message);
      continue;
    }
    store.releaseAbsentCreate({ token: attempt.token, observation: absent.observation });
    if (!entry && typeof opts.warn === 'function') {
      opts.warn(`${was}. The spec no longer has it, so nothing more is done for it${clean ? '' : `; its local draft stays in ${file}: delete that file before you declare it again`}.`);
    }
  }
}

module.exports = { releaseRefusedCreates, letGoOfCreate };
