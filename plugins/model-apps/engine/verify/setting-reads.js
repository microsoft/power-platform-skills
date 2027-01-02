'use strict';
// The verify command's wider reads (verify-run.js): what the pass reads anyway, with the columns its warnings need in the same request (setting-checks.js).
// They only ever add warnings. What fails is decided by the reads verify always made: a wider answer is taken only when it is one plain, complete page and
// shows everything that is looked for in it. Anything else, whatever it is, has the old read sent, whose answer, failure and words decide; where that one
// says otherwise, the settings are "not compared". A build's own verify is never given these: it sends what it always sent, and says nothing of settings, which it may have just written.
const { odataLit, odataFilterLiteral } = require('../contract/odata.js');
const { hasMoreOf } = require('../support/query-completeness.js');
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { createSeen, guid } = require('./setting-checks.js');
const { columnTypeChecks } = require('../features/tables/schema-feature-contract.js');

const COLUMNS = encodeURIComponent('LogicalName,SchemaName,DisplayName,AttributeType,IsCustomAttribute,RequiredLevel,IsValidForCreate,IsValidForRead,IsValidForUpdate,IsCustomizable');
const ACTIONS = 'appactionid,type,buttonlabeltext,onclickeventjavascriptfunctionname&$expand=OnClickEventJavaScriptWebResourceId($select=name)';
const PARTLY = 'its answer was not one complete list', LESS = 'its answer left out what is there';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// The rows of one page, or { why }. { "value": [ ... ] } and nothing that says otherwise: no error beside it, no next link, no claim of more, no count.
//   column  { "LogicalName": "contoso_rate", "RequiredLevel": { "Value": "None", "CanBeChanged": true }, "IsValidForUpdate": false, "IsCustomizable": { "Value": true } }
//   button  { "appactionid": "<guid>", "type": 0, "onclickeventjavascriptfunctionname": "Ticket.go", "OnClickEventJavaScriptWebResourceId": { "name": "contoso_ticket.js" } }
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/attributemetadata
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appaction
async function onePage(client, path) {
  const { status, body } = await client.get(path);
  if (status !== 200) return { why: `it was answered HTTP ${status}` };
  const plain = isObject(body) && Array.isArray(body.value) && body.value.every((row) => isObject(row) && !('@removed' in row))
    && !['error', 'Error', '@removed', '@odata.nextLink', '@odata.count'].some((key) => key in body) && !body['@Microsoft.Dynamics.CRM.morerecords'];
  return plain ? { rows: body.value } : { why: PARTLY };
}
const columnOf = (a) => ({
  logicalName: a.LogicalName, schemaName: a.SchemaName || a.LogicalName, displayName: (a.DisplayName && a.DisplayName.UserLocalizedLabel && a.DisplayName.UserLocalizedLabel.Label) || '', attributeType: a.AttributeType || 'Unknown', isCustom: !!a.IsCustomAttribute,
  requiredLevel: a.RequiredLevel, isValidForCreate: a.IsValidForCreate, isValidForRead: a.IsValidForRead, isValidForUpdate: a.IsValidForUpdate, customizable: isObject(a.IsCustomizable) ? a.IsCustomizable.Value : undefined,
});

/** Give `reader` (createVerifyReader) the wider reads, for one pass over `spec`. Answers { reader, seen }: `seen` is what it keeps of them (createSeen). */
function withSettings(reader, sdk, spec) {
  const seen = createSeen();
  // `wide` answers { answer, kept } or { why }; `short` says that an answer would fail a check; `keep` is told what the settings are, or why they are not known.
  const widened = async (wide, old, keep, short = (answer) => !answer) => {
    let got;
    try { got = await wide(); } catch (error) { got = { why: error && error.statusCode > 0 ? `it was answered HTTP ${error.statusCode}` : 'it got no answer' }; }
    if (!got.why && !short(got.answer)) { keep(got.kept, got.answer); return got.answer; }
    const answer = await old();
    keep(got.why || !short(answer) ? { why: `the read of its settings: ${got.why || LESS}` } : got.kept, answer);
    return answer;
  };
  const { findColumns, commandBar, queryRecords, formRow, appEntityComponents } = reader;
  Object.assign(reader, {
    findColumns: (logical) => widened(async () => {
      const { rows, why } = await onePage(requestClientOf(sdk), `/EntityDefinitions(LogicalName='${odataLit(logical)}')/Attributes?$select=${COLUMNS}`);
      if (why || !rows.every((a) => typeof a.LogicalName === 'string')) return { why: why || PARTLY };
      const answer = rows.map(columnOf);
      return { answer, kept: { rows: answer } };
    }, () => findColumns(logical), (kept) => seen.columns.set(logical, kept), (rows) => {
      const table = (spec.entities || []).find((e) => e.schemaName.toLowerCase() === logical) || {};
      return (table.columns || []).some((c) => !rows.some((row) => row.logicalName.toLowerCase() === c.schemaName.toLowerCase())) || columnTypeChecks(table, rows).failed.length > 0;
    }),
    commandBar: (entity) => widened(async () => {
      const page = await onePage(requestClientOf(sdk), `/appactions?$select=${ACTIONS}&$filter=contextvalue eq ${odataFilterLiteral(String(entity).toLowerCase())}`);
      return page.why ? page : { answer: page.rows.length > 0, kept: page };
    }, () => commandBar(entity), (kept) => seen.bars.set(entity, kept)),
    // The one read of a view's row (view-checks.js): told by its layout, which no other view read asks for.
    queryRecords: (set, options) => (set !== 'savedquery' || !options || !(options.select || []).includes('layoutxml') ? queryRecords(set, options) : widened(async () => {
      const answer = await queryRecords(set, { ...options, select: [...options.select, 'statecode'] });
      return Array.isArray(answer) && hasMoreOf(answer) !== true ? { answer, kept: { active: (answer[0] || {}).statecode } } : { why: PARTLY };
    }, () => queryRecords(set, options), (kept, answer) => { const row = answer && answer[0]; if (row) seen.viewStates.set(guid(row.savedqueryid), kept); }, (rows) => !rows || !rows.length)),
    formRow: (entity, id) => widened(async () => {
      const answer = await formRow(entity, id, ['formactivationstate']);
      return answer !== undefined ? { answer, kept: { active: (answer || {}).active } } : { why: PARTLY };
    }, () => formRow(entity, id), (kept) => seen.formStates.set(guid(id), kept)),
    appEntityComponents: (wanted) => appEntityComponents(wanted, (read, logical) => (!wanted.includes(logical) ? read('MetadataId') : widened(async () => {
      const answer = await read('MetadataId,IsQuickCreateEnabled');
      return answer && answer.MetadataId && !answer.error && !answer.Error ? { answer, kept: { on: answer.IsQuickCreateEnabled } } : { why: 'its answer was not the table' };
    }, () => read('MetadataId'), (kept) => seen.quickCreate.set(String(logical).toLowerCase(), kept)))),
  });
  return { reader, seen };
}

module.exports = { withSettings };
