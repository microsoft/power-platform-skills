'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// The handlers a teardown uses on an SDK whose remote deletes are GUARDED (engine/transport/push-result.js guardedDeletesOf), in place of
// their kinds' own (host/sdk-teardown.js KIND_HANDLERS, teardownHandlers). The runner calls each only through its run guard, as it calls
// every handler. Made with host/sdk-teardown.js's own "not found" test, handed in, so this module requires nothing of it.
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { serviceCodeOf } = require('../transport/retry-policy.js');
const { FOREIGN_BAR_REASON } = require('../features/commands/bar-scope.js');
const { FORM_GUID_RE, relationshipSchemaName, manyToManySchemaName } = require('../contract/app-spec.js');
const { errMsg } = require('../support/err-msg.js');
const { restoreStockMainForm } = require('./stock-main-form.js');
const { collectionRows } = require('../managed/app-components.js');
const { hasMoreOf } = require('../support/query-completeness.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

/** @param {{ isNotFound: (err: unknown) => boolean, isLastMainFormRefusal: (err: unknown) => boolean, isInUseRefusal: (err: unknown) => boolean }} helpers */
function guardedHandlers({ isNotFound, isLastMainFormRefusal, isInUseRefusal }) {
  // The deletes of an SDK whose remote deletes are GUARDED (engine/transport/push-result.js guardedDeletesOf): such an SDK deletes a
  // view, chart, form, dashboard, generative page or command bar only on the version its workspace HOLDS - an If-Match on that row's
  // token, a command bar's rows children-first in one change set conditioned on each row's - and refuses with ARTIFACT_DELETE_NO_ETAG,
  // sending nothing, when it holds none. A teardown holds none of its own (it never fetched what it tears down), so each guarded delete
  // FETCHES its row first - one read, its version taken as the row is now - and then sends one delete conditioned on it. The fetch is
  // never repeated: a delete refused because the row changed after it (VERSION_CONFLICT, a 412) is a row someone edited, kept as
  // protected (engine/teardown/delete-outcomes.js), and a re-run reads it again. A fetch that fails is no version to condition the
  // delete on: nothing is sent, and the row is unresolved (`failClosed`) - except a "not found", passed on as it is, which the step
  // reads as absence only when the handler's confirmAbsent proves it (an exact read of the row, savedLayerAbsent below). The SDK's error is passed on or wrapped, never written to.
  // `refused` may wrap the error of the DELETE alone (never the fetch's): the form's last-Main-form refusal below.
  async function holdThenDelete(sdk, kind, id, what, refused = (err) => err) {
    try {
      await familiesOf(sdk).session.fetchArtifact(kind, id, { overwrite: true });
    } catch (err) {
      if (isNotFound(err)) throw err;
      const e = new Error(`could not read ${what} to hold its current version, so no conditional delete was sent: ${errMsg(err)}`);
      e.failClosed = true;
      e.cause = err;
      throw e;
    }
    try {
      return await sdk.deleteRemoteArtifact(kind, id);
    } catch (err) {
      throw refused(err);
    }
  }

  // The platform's refusal of the delete of a table's last active Main form (host/sdk-teardown.js isLastMainFormRefusal: HTTP 400,
  // code 0x8004F661) is no unknown answer: the row is certainly still there, and a re-run is refused the same way for ever. It is
  // passed on as today's handler passes it on - the same words, marked `lastMainFormRefusal` - so the run settles it exactly as
  // today's (runTeardownSteps: it waits for the table's own delete, which removes the form, and stands as the failure otherwise)
  // instead of stopping at it. Wrapped, not written to; `cause` keeps the SDK's error, so its status and code still read through.
  function lastMainFormRefused(err, item) {
    if (!isLastMainFormRefusal(err)) return err;
    const e = new Error(errMsg(err));
    e.cause = err;
    e.lastMainFormRefusal = { id: item.id, entity: item.entity };
    return e;
  }

  // A guarded row delete that RESOLVES is the SDK's correlated 2xx for that exact row (any other answer throws), so it is a receipt.
  const resolvedDelete = () => 'deleted';

  // A fetch that answers "not found" is absence only when this proves it, as a page's and a role's are: an exact read of the row's id
  // in its SAVED layer (RetrieveUnpublishedMultiple, the layer every row has - a published read misses a row no publish has named),
  //   GET /savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid&$filter=savedqueryid eq <id>
  // that answers a complete, empty list. A row in the answer, any refusal, a malformed page, or an id that is no GUID (never put in a
  // filter) proves nothing: false, and the row stays unresolved. A read that throws is false too (delete-outcomes.js proves()).
  const savedLayerAbsent = (set, idField) => async (sdk, item) => {
    if (!FORM_GUID_RE.test(String(item.id)) || !sdk || !requestClientOf(sdk)) return false;
    const rows = await collectionRows(requestClientOf(sdk), `/${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${idField}&$filter=${idField} eq ${odataGuid(item.id)}`, `the saved layer of ${set}(${odataGuid(item.id)})`);
    return Array.isArray(rows) && rows.length === 0;
  };
  const forms = savedLayerAbsent('systemforms', 'formid');

  // A dashboard's delete refused because other components still depend on it (engine/teardown/apply.js isInUseRefusal: HTTP 400, code
  // 0x8004F01F) - the dashboard another app's navigation still lists, live-measured: such a dashboard is kept, as a role another app
  // uses is kept, and the run goes on. The code alone says only "referenced by N other components", not WHICH, so the platform's own
  // dependency read is asked once, after that refusal and never before (a healthy teardown sends nothing more):
  //   GET /RetrieveDependenciesForDelete(ObjectId=<dashboard id>,ComponentType=60)
  //   -> { "value": [{ "requiredcomponenttype": 60, "dependentcomponenttype": 80, "dependentcomponentobjectid": "<app id>", "dependencytype": 4, ... }] }
  // one row per dependent component (component types: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/dependency
  // - 60 a system form, 80 a model-driven app). Only an answer of one row or more, every row an app, says "another app still uses it":
  // this app's own app module was deleted by an earlier step (the plan deletes the app first, and a guarded run stops at an app it could not
  // delete), so an app the read names is another app. Anything else - an empty or malformed answer, a dependent of another type (a chart,
  // a view, a process), a read that fails or a dashboard id that is no GUID - proves nothing, and the refusal stays the unresolved answer
  // it was. Answers false at once (no read) for every other error, so every other refusal reads exactly as before.
  const APP_MODULE = 80;
  async function appsStillUse(sdk, id) {
    if (!FORM_GUID_RE.test(String(id)) || !sdk || !requestClientOf(sdk)) return false;
    const rows = await collectionRows(requestClientOf(sdk), `/RetrieveDependenciesForDelete(ObjectId=${id},ComponentType=60)`, `what still depends on dashboard ${id}`);
    // The type is compared as the number the service answers, never coerced: `Number(['80'])` is 80 too, and a malformed row taken for
    // an app would let the run go on (and clear the workspace) where it must stop.
    return Array.isArray(rows) && rows.length > 0 && rows.every((r) => !!r && typeof r === 'object' && r.dependentcomponenttype === APP_MODULE);
  }
  const keptShared = (sdk, item, err) => (isInUseRefusal(err) ? appsStillUse(sdk, item && item.id) : false);

  return {
    view: { del: (sdk, item) => holdThenDelete(sdk, 'view', item.id, `view ${item.id}`), receipt: resolvedDelete, confirmAbsent: savedLayerAbsent('savedqueries', 'savedqueryid') },
    chart: { del: (sdk, item) => holdThenDelete(sdk, 'chart', item.id, `chart ${item.id}`), receipt: resolvedDelete, confirmAbsent: savedLayerAbsent('savedqueryvisualizations', 'savedqueryvisualizationid') },
    dashboard: { del: (sdk, item) => holdThenDelete(sdk, 'dashboard', item.id, `dashboard ${item.id}`), receipt: resolvedDelete, confirmAbsent: forms, keptShared },
    form: {
      // The stock main form is restored FIRST, so the version the fetch holds is the form as it is after that restore (which demotes it).
      // The last-Main-form refusal of its delete is passed on for the run to settle (lastMainFormRefused above).
      async del(sdk, item) {
        if (item.isMain) await restoreStockMainForm(sdk, item.entity, item.id);
        return holdThenDelete(sdk, 'form', item.id, `form ${item.id}`, (err) => lastMainFormRefused(err, item));
      },
      receipt: resolvedDelete,
      confirmAbsent: forms,
    },
    genpage: {
      // As the page's own delete above, held first: the page row with If-Match on the held token, then its conversation history, whose
      // failure (GENPAGE_HISTORY_NOT_DELETED) is the page deleted and a warning.
      async del(sdk, item, ctx) {
        try {
          await holdThenDelete(sdk, 'genPage', item.id, `page ${item.id}`);
        } catch (err) {
          if (!(err && err.code === 'GENPAGE_HISTORY_NOT_DELETED')) throw err;
          const message = `page ${item.id} was deleted, but its conversation history was not fully removed: ${errMsg(err)}`;
          if (ctx && Array.isArray(ctx.warnings)) ctx.warnings.push(message);
          if (ctx && typeof ctx.warn === 'function') ctx.warn(message);
        }
      },
      receipt: resolvedDelete,
    },
    commands: {
      // The bar alone: a guarded SDK deletes every row of the bar it fetched, children first, in one guarded change set, so the per-row
      // deletes the handler above adds for an SDK that left them behind are not made (they would be deletes outside that change set).
      async resolve(sdk, target) {
        if (!target.ownsTable) return { items: [], skipReason: FOREIGN_BAR_REASON };
        const items = await familiesOf(sdk).discovery.resolveArtifact('command', { entity: target.entity });
        return (items || []).map((x) => ({ id: x.id, entity: x.entity || target.entity, kind: 'bar' }));
      },
      del: (sdk, item) => holdThenDelete(sdk, 'command', item.entity, `the command bar of ${item.entity}`),
      // The SDK's receipt: { kind: 'commandRowsDeleted', table, deletedRowIds, ... } for the bar of THIS table.
      receipt: (answer, item) => (answer && answer.kind === 'commandRowsDeleted' && typeof answer.table === 'string'
        && answer.table.toLowerCase() === String(item.entity).toLowerCase() ? 'deleted' : null),
    },
    role: {
      // No fetch: the SDK's role delete reads the role's marker, creator, modifier and version itself and deletes on that version, and
      // refuses in words (`trustWords`, delete-outcomes.js). It answers nothing on success - and nothing, too, when a re-send found the
      // role already gone - so an answer is no receipt, and the role is proven gone by an exact read of its id (`absent`).
      del: (sdk, item) => sdk.deleteSecurityRole(item.id),
      trustWords: true,
      // The read goes on to the end (paginate): the platform can answer an empty first page that names a next one, and that page alone
      // proves nothing. An answer the SDK still says is cut short (its non-enumerable `hasMore: true`, query-completeness.js) is no proof
      // either - the role stays unresolved, never absent.
      async confirmAbsent(sdk, item) {
        if (!FORM_GUID_RE.test(String(item.id))) return false;
        const rows = await familiesOf(sdk).records.queryRecords('role', { select: ['roleid'], filter: `roleid eq ${odataGuid(item.id)}`, paginate: true });
        return Array.isArray(rows) && rows.length === 0 && hasMoreOf(rows) !== true;
      },
    },
  };
}

// Whether `err`, a step's failed find, only says that the step's table is gone. Forms, views, charts and rules are found by their table's type code, which
// Dataverse cannot resolve for a table it does not have, so it answers the find of one with
//   HTTP 400 { "error": { "code": "0x80041102", "message": "The entity with a name = 'contoso_item' with namemapping = 'Logical' was not found in the MetadataCache..." } }
// (its words in the environment's base language, so the code is what is read) and not with an empty list. Nothing of such a table is left to delete, and a
// teardown that stopped after it deleted the table could never be finished if that stopped it. But the same answer is given for a while for a table made a
// moment ago, so it is believed only when the list of tables, filtered to its name, is whole and empty (sample-row-reads.js listedTable). `known` (goneTables)
// keeps each table's answer for the run, so what hangs on one table costs one read, and a run that finds every table there none.
async function tableProvenGone(sdk, table, err, known) {
  if (!table || serviceCodeOf(err) !== '0x80041102') return false;
  if (!known.has(table)) {
    const { tableListPath, listedTable } = require('../features/tables/sample-row-reads.js'); // only a teardown that met such an answer loads it
    const client = sdk && requestClientOf(sdk);
    known.set(table, Boolean(client) && listedTable(await client.get(tableListPath(table)).catch(() => null), table).absent === true);
  }
  return known.get(table);
}

// What a run was told of the tables of failed finds: logical name -> whether it is proven gone. A table proven gone is settled by its own step, which reads
// the list of every table before its delete. Until then no relationship of it is deleted either: its steps are moved behind the last table step, where they
// find nothing if the table is gone, and are never reached if it is found after all. A finding comes before every relationship step, so only steps still to
// come move. (A relationship from a table to itself is there already.)
function goneTables(plan, spec) {
  const known = new Map();
  const prefix = spec && spec.solution && spec.solution.publisherPrefix;
  const relationshipsOf = (table) => new Set(((spec && spec.relationships) || []).filter((r) => r && [r.referenced, r.referencing, r.entity1, r.entity2].some((name) => String(name).toLowerCase() === table))
    .map((r) => (r.type === 'ManyToMany' ? manyToManySchemaName(r, prefix) : relationshipSchemaName(r, prefix))));
  return Object.freeze({
    has: (table) => known.has(table),
    get: (table) => known.get(table),
    set(table, gone) {
      known.set(table, gone);
      const last = plan.findLastIndex((step) => step.kind === 'table');
      if (!gone || last < 0) return;
      const names = relationshipsOf(table);
      const waits = (step, i) => i < last && step.kind === 'relationship' && names.has(step.target.schemaName);
      plan.splice(0, last + 1, ...plan.slice(0, last + 1).filter((step, i) => !waits(step, i)), ...plan.filter(waits));
    },
  });
}
// Both of those answers can still come from a server that has not caught up. So a table counts as gone only until a later read of the run finds it: then its
// forms, charts and views may have been passed over while they are there, and the run stops, before the table is deleted with them; a run again reads them all.
// The other way round, a table one of its own finds was answered for is there: after that it is never taken for gone, and not asked about. Right after a table
// is made or deleted these answers go back and forth for some seconds (live: up to 3.4 s after a create, 4.6 s after a delete).
//   foundAfterAll(table)       the error to stop with (`stopsTeardown`: whatever the step's kind);
//   stillGone(step, found, known)    what the step's own find answered, handed on, or that error thrown: a form, view or chart find of the table that is answered at
//                                    all, and a table step whose list of tables holds it, or does not say (its item's `seen`; one the spec reuses is not read).
const foundAfterAll = (table) => Object.assign(new Error(`Dataverse answered earlier in this run that table '${table}' does not exist, and now that it is there, so its forms, views and charts may have been passed over`), { stopsTeardown: true });
const FOUND_BY_TABLE = new Set(['form', 'view', 'chart', 'businessRules', 'businessProcessFlows']); // a form with a pinned id is found by that
function stillGone(step, found, known) {
  const { entity, logical, existing } = step.target || {};
  const table = step.kind === 'table' ? logical : entity;
  if (table && FOUND_BY_TABLE.has(step.kind) && !step.target.formId && !known.has(table)) known.set(table, false);
  if (known.get(table) !== true) return found;
  if (['form', 'view', 'chart'].includes(step.kind)) throw foundAfterAll(table);
  if (step.kind === 'table' && existing !== true && !(Array.isArray(found) && found.every((item) => item.seen === false))) throw foundAfterAll(table);
  return found;
}

module.exports = { guardedHandlers, tableProvenGone, goneTables, stillGone, foundAfterAll };
