'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// Whether an app's PUBLISHED layer lacks a view its saved layer holds: an earlier run saved the pin and the app's publish never came (the
// customization lock refused it, or the run was a draft). The two layers are two rows of one app, each with a key of its own that its
// components hang on; a plain read answers the published one, and none for an app that was never published, which so lacks every view:
//   GET /appmodules?$select=appmoduleid,appmoduleidunique&$filter=appmoduleid eq <app>&$top=2
//   GET /appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq <key> and componenttype eq 26
// A read that fails, or an answer that is not the whole of it, proves neither. Publishing the app puts everything saved in it live, so it
// is not done on a guess: the caller stops there with nothing changed.
const { familiesOf } = require('../../support/sdk-families.js');
const { hasMoreOf } = require('../../support/query-completeness.js');
const { GUID_RE } = require('../../contract/operation-inputs.js');

const VIEW = 26; // appmodulecomponent.componenttype of a savedquery
const guidKey = (id) => String(id).replace(/[{}]/g, '').toLowerCase();
const isRowOf = (row, appId) => Boolean(row) && guidKey(row.appmoduleid) === guidKey(appId) && GUID_RE.test(String(row.appmoduleidunique));

/**
 * @param {object} sdk
 * @param {string} appId
 * @param {string[]} ids the views, lower case, that the saved layer was read to hold
 * @param {Function} appComponentRows engine/managed/app-components.js, as the caller holds it
 */
async function viewsUnpublished(sdk, appId, ids, appComponentRows) {
  if (!ids.length) return false;
  try {
    const rows = await familiesOf(sdk).records.queryRecords('appmodule', { select: ['appmoduleid', 'appmoduleidunique'], filter: `appmoduleid eq ${odataGuid(appId)}`, top: 2 });
    if (!Array.isArray(rows) || rows.length > 1 || hasMoreOf(rows) === true || (rows.length === 1 && !isRowOf(rows[0], appId))) throw new Error('its row did not read back as one published app');
    if (!rows.length) return true;
    const live = new Set((await appComponentRows(sdk, rows[0].appmoduleidunique, VIEW, { strict: true })).map((row) => guidKey(row.objectid)));
    return ids.some((id) => !live.has(id));
  } catch (error) {
    throw Object.assign(new Error(`could not read which views the published app ${appId} holds (${(error && error.message) || error}), so it is not known whether the ones it has saved are published. Nothing was changed. Run the same command again.`),
      { code: 'GENPAGE_APP_UNREADABLE', outcome: 'nothing', appId, cause: error });
  }
}

module.exports = { viewsUnpublished };
