'use strict';
// The handlers a teardown uses on an SDK whose remote deletes are GUARDED (engine/transport/push-result.js guardedDeletesOf), in place of
// their kinds' own (host/sdk-teardown.js KIND_HANDLERS, teardownHandlers). The runner calls each only through its run guard, as it calls
// every handler. Made with host/sdk-teardown.js's own "not found" test, handed in, so this module requires nothing of it.
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { FOREIGN_BAR_REASON } = require('../features/commands/bar-scope.js');
const { FORM_GUID_RE } = require('../contract/app-spec.js');
const { errMsg } = require('../support/err-msg.js');
const { restoreStockMainForm } = require('./stock-main-form.js');
const { collectionRows } = require('../managed/app-components.js');
const { hasMoreOf } = require('../support/query-completeness.js');

/** @param {{ isNotFound: (err: unknown) => boolean, isLastMainFormRefusal: (err: unknown) => boolean }} helpers */
function guardedHandlers({ isNotFound, isLastMainFormRefusal }) {
  // The deletes of an SDK whose remote deletes are GUARDED (engine/transport/push-result.js guardedDeletesOf): such an SDK deletes a
  // view, chart, form, dashboard, generative page or command bar only on the version its workspace HOLDS — an If-Match on that row's
  // token, a command bar's rows children-first in one change set conditioned on each row's — and refuses with ARTIFACT_DELETE_NO_ETAG,
  // sending nothing, when it holds none. A teardown holds none of its own (it never fetched what it tears down), so each guarded delete
  // FETCHES its row first — one read, its version taken as the row is now — and then sends one delete conditioned on it. The fetch is
  // never repeated: a delete refused because the row changed after it (VERSION_CONFLICT, a 412) is a row someone edited, kept as
  // protected (engine/teardown/delete-outcomes.js), and a re-run reads it again. A fetch that fails is no version to condition the
  // delete on: nothing is sent, and the row is unresolved (`failClosed`) — except a "not found", passed on as it is, which the step
  // reads as absence only when the handler's confirmAbsent proves it (an exact read of the row, savedLayerAbsent below). The SDK's error is passed on or wrapped, never written to.
  // `refused` may wrap the error of the DELETE alone (never the fetch's): the form's last-Main-form refusal below.
  async function holdThenDelete(sdk, kind, id, what, refused = (err) => err) {
    try {
      await sdk.fetchArtifact(kind, id, { overwrite: true });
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
  // passed on as today's handler passes it on — the same words, marked `lastMainFormRefusal` — so the run settles it exactly as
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
  // in its SAVED layer (RetrieveUnpublishedMultiple, the layer every row has — a published read misses a row no publish has named),
  //   GET /savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid&$filter=savedqueryid eq <id>
  // that answers a complete, empty list. A row in the answer, any refusal, a malformed page, or an id that is no GUID (never put in a
  // filter) proves nothing: false, and the row stays unresolved. A read that throws is false too (delete-outcomes.js proves()).
  const savedLayerAbsent = (set, idField) => async (sdk, item) => {
    if (!FORM_GUID_RE.test(String(item.id)) || !sdk || !requestClientOf(sdk)) return false;
    const rows = await collectionRows(requestClientOf(sdk), `/${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${idField}&$filter=${idField} eq ${item.id}`, `the saved layer of ${set}(${item.id})`);
    return Array.isArray(rows) && rows.length === 0;
  };
  const forms = savedLayerAbsent('systemforms', 'formid');

  return {
    view: { del: (sdk, item) => holdThenDelete(sdk, 'view', item.id, `view ${item.id}`), receipt: resolvedDelete, confirmAbsent: savedLayerAbsent('savedqueries', 'savedqueryid') },
    chart: { del: (sdk, item) => holdThenDelete(sdk, 'chart', item.id, `chart ${item.id}`), receipt: resolvedDelete, confirmAbsent: savedLayerAbsent('savedqueryvisualizations', 'savedqueryvisualizationid') },
    dashboard: { del: (sdk, item) => holdThenDelete(sdk, 'dashboard', item.id, `dashboard ${item.id}`), receipt: resolvedDelete, confirmAbsent: forms },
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
        const items = await sdk.resolveArtifact('command', { entity: target.entity });
        return (items || []).map((x) => ({ id: x.id, entity: x.entity || target.entity, kind: 'bar' }));
      },
      del: (sdk, item) => holdThenDelete(sdk, 'command', item.entity, `the command bar of ${item.entity}`),
      // The SDK's receipt: { kind: 'commandRowsDeleted', table, deletedRowIds, … } for the bar of THIS table.
      receipt: (answer, item) => (answer && answer.kind === 'commandRowsDeleted' && typeof answer.table === 'string'
        && answer.table.toLowerCase() === String(item.entity).toLowerCase() ? 'deleted' : null),
    },
    role: {
      // No fetch: the SDK's role delete reads the role's marker, creator, modifier and version itself and deletes on that version, and
      // refuses in words (`trustWords`, delete-outcomes.js). It answers nothing on success — and nothing, too, when a re-send found the
      // role already gone — so an answer is no receipt, and the role is proven gone by an exact read of its id (`absent`).
      del: (sdk, item) => sdk.deleteSecurityRole(item.id),
      trustWords: true,
      // The read goes on to the end (paginate): the platform can answer an empty first page that names a next one, and that page alone
      // proves nothing. An answer the SDK still says is cut short (its non-enumerable `hasMore: true`, query-completeness.js) is no proof
      // either — the role stays unresolved, never absent.
      async confirmAbsent(sdk, item) {
        if (!FORM_GUID_RE.test(String(item.id))) return false;
        const rows = await sdk.queryRecords('role', { select: ['roleid'], filter: `roleid eq ${item.id}`, paginate: true });
        return Array.isArray(rows) && rows.length === 0 && hasMoreOf(rows) !== true;
      },
    },
  };
}

module.exports = { guardedHandlers };
