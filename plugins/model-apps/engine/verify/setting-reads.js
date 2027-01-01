'use strict';
// Two reads of a verify pass (verify-reader.js) that answer more in one request than the SDK's own: the columns of a table with what the spec can state
// about them, and every command row of a table. The requests are as many as before.
const { odataLit } = require('../contract/odata.js');
const { collectionRows } = require('../managed/app-components.js');

const COLUMN_SELECT = 'LogicalName,SchemaName,DisplayName,AttributeType,IsCustomAttribute,RequiredLevel,IsValidForCreate,IsValidForRead,IsValidForUpdate';

// The columns of a table, as the SDK's findColumns answers them (the name, the type), and with each column's own:
//   "RequiredLevel": { "Value": "ApplicationRequired", "CanBeChanged": true, "ManagedPropertyLogicalName": "canmodifyrequirementlevelsettings" },
//   "IsValidForCreate": true, "IsValidForRead": true, "IsValidForUpdate": false
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/attributemetadata
// A refusal is thrown with the code, the status and the words findColumns gives it (`HTTP 403 from <url>: <the platform's reason>`).
async function readVerifyColumns(client, logical) {
  const rows = await collectionRows(client, `/EntityDefinitions(LogicalName='${odataLit(logical)}')/Attributes?$select=${COLUMN_SELECT}`, 'columns', { code: 'CONNECTION_ERROR' })
    .catch((error) => { if (error.message.startsWith('columns: HTTP ')) error.message = error.message.slice('columns: '.length); throw error; });
  const label = (value) => (value && value.UserLocalizedLabel && value.UserLocalizedLabel.Label) || (value && value.LocalizedLabels && value.LocalizedLabels[0] && value.LocalizedLabels[0].Label) || '';
  return rows.map((a) => ({
    logicalName: a.LogicalName, schemaName: a.SchemaName || a.LogicalName, displayName: (a.DisplayName && a.DisplayName.UserLocalizedLabel && a.DisplayName.UserLocalizedLabel.Label) || '', attributeType: a.AttributeType || 'Unknown', isCustom: !!a.IsCustomAttribute,
    requiredLevel: a.RequiredLevel === undefined ? null : a.RequiredLevel,
    isValidForCreate: a.IsValidForCreate === undefined ? null : a.IsValidForCreate,
    isValidForRead: a.IsValidForRead === undefined ? null : a.IsValidForRead,
    isValidForUpdate: a.IsValidForUpdate === undefined ? null : a.IsValidForUpdate,
  }));
}

// Every command row of a table, or false when it has none. A button that calls a script, and the flyout above it, e.g.
//   { "appactionid": "<guid>", "type": 0, "buttonlabeltext": "Escalate", "onclickeventjavascriptfunctionname": "Ticket.escalate" }
//   { "appactionid": "<guid>", "type": 1, "buttonlabeltext": "More", "onclickeventjavascriptfunctionname": null }
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appaction
async function readCommandRows(client, entity) {
  const rows = await collectionRows(client, `/appactions?$select=appactionid,type,buttonlabeltext,onclickeventjavascriptfunctionname&$filter=contextvalue eq '${odataLit(String(entity).toLowerCase())}'`, `the command bar of ${entity}`);
  return rows.some((row) => row && row.appactionid) ? rows : false;
}

module.exports = { readVerifyColumns, readCommandRows };
