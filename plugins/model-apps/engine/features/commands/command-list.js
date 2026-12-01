'use strict';
// The listing of an app's modern command buttons (the app.commandStates operation, printed by scripts/list-command-states.js, which
// says what each field means): the app and its tables resolved, every command row of each table read and judged
// (command-state-read.js), and each row shaped as the listing prints it. Moved here from the script. Read-only: the reader it is handed
// is the read-only command-state transport, built over a client with no write.
const { resolveCommandStateContext, listCommandStateRows } = require('./command-state-read.js');
const { LOCATION_BY_BAR } = require('../../contract/command-state-contract.js');

// The bars a listing may be held to, by the App Spec's names.
const BARS = Object.freeze(Object.keys(LOCATION_BY_BAR));

// One listed button, for the output.
function itemOf({ table, eligible, reasons, details, sameCaption, row }) {
  return {
    entity: table,
    location: row.location,
    bar: row.bar,
    caption: row.caption,
    rowId: row.rowId,
    scope: row.scope,
    appId: row.appId,
    hidden: row.hidden,
    disabled: row.disabled,
    type: row.type,
    origin: row.origin,
    parentId: row.parentId,
    visibilityType: row.visibilityType,
    onClickType: row.onClickType,
    active: row.statecode === 0 && row.statuscode === 1,
    managed: row.managed,
    customizable: row.customizable,
    candidate: eligible,
    reasons,
    ...(details.length ? { details } : {}),
    ...(sameCaption ? { sameCaption } : {}),
  };
}

/**
 * Lists the modern commands of an app's tables, through `reader` (the command-state transport):
 *   { app: { uniqueName, appId }, entity?, location?, optimisticConcurrency, tables, count, candidates, commands }
 * A failed or incomplete read is thrown as the reader threw it (a CommandStateError with its code) — never an empty listing.
 * @param {object} reader
 * @param {{ app: string, entity?: string, location?: string }} args - `location` one of BARS
 */
async function listCommands(reader, { app, entity, location }) {
  const context = await resolveCommandStateContext(reader, { appUniqueName: app, entities: entity ? [entity] : undefined });
  const listed = await listCommandStateRows(reader, context, location === undefined ? {} : { location: LOCATION_BY_BAR[location] });
  const commands = listed.map(itemOf);
  return {
    app: { uniqueName: context.appUniqueName, appId: context.appId },
    ...(entity ? { entity } : {}),
    ...(location !== undefined ? { location } : {}),
    optimisticConcurrency: context.optimisticConcurrency,
    tables: [...context.tables.values()].map((table) => ({ entity: table.entity, metadataId: table.metadataId, inApp: table.inApp })),
    count: commands.length,
    candidates: commands.filter((item) => item.candidate).length,
    commands,
  };
}

module.exports = { BARS, itemOf, listCommands };
