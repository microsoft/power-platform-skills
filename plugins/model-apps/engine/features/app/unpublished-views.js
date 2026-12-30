'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// The views of an app apart from its navigation, for `add-to-app --views-only`: whether a saved one is published (viewsUnpublished), and the
// write that adds them and nothing else (addViewsAlone).
//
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
const { diagnosticText } = require('../../contract/token-shapes.js');
const { envelopeOf, provedUnapplied } = require('../../transport/governed-answer.js');
const { genpageError } = require('../pages/content.js');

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

// Why a write was not taken: the message of what was thrown, or the service's own words in its answer, e.g.
//   { status: 403, body: { "error": { "code": "0x80040220", "message": "Principal user is missing prvWriteAppModule privilege." } } }
function reasonOf(failure) {
  if (failure instanceof Error) return diagnosticText(failure.message);
  const said = envelopeOf(failure.body);
  return `HTTP ${failure.status}${said && said.message ? `: ${diagnosticText(said.message)}` : ''}`;
}

/**
 * Adds views to an app that exists, and writes nothing else of it. The SDK has no push of an app that leaves its navigation alone (the
 * bundle's `appApi.update` PATCHes the sitemap before it adds a component), so this is the request that push ends with, on its own.
 * What counts is what the app is then READ to hold, whatever the answer was: a lost answer is not a refusal, and a success is not a view.
 * https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/addappcomponents
 * @param {object} client the engine's request client
 * @param {string} appId
 * @param {string[]} ids the views, lower case, that the saved layer was read not to hold
 * @param {{ heldNow: () => Promise<Set<string>|null>, othersWait: boolean }} on `heldNow` reads the views of the saved layer (null: it could
 *   not be read); `othersWait`: views saved earlier are still to be published, so the run goes on when none of these was added
 * @returns {Promise<{ added: string[], warnings: string[] }>}
 * @throws GENPAGE_VIEWS_NOT_ADDED (outcome `nothing`) when they were refused, GENPAGE_VIEWS_UNCONFIRMED (`unknown`) when that is not proved
 */
async function addViewsAlone(client, appId, ids, { heldNow, othersWait }) {
  let failure = null;
  try {
    const answer = await client.post('/AddAppComponents', { AppId: appId, Components: ids.map((id) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: id })) });
    if (!answer || !(answer.status >= 200 && answer.status < 300)) failure = answer || new Error('no answer');
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }
  let held = null;
  let unread = 'its saved copy did not read back';
  try {
    held = await heldNow();
  } catch (error) {
    unread = diagnosticText((error && error.message) || String(error));
  }
  const added = held ? ids.filter((id) => held.has(id)) : [];
  const absent = ids.filter((id) => !added.includes(id));
  if (!absent.length) return { added, warnings: [] };

  const refused = failure !== null && provedUnapplied(failure);
  const [s, them] = absent.length === 1 ? ['', 'it'] : ['s', 'them'];
  const views = `the default view${s} ${absent.join(', ')} of the tables the page reads`;
  const what = failure === null ? `the service accepted ${views} for app ${appId}`
    : `adding ${views} to app ${appId} ${refused ? 'was refused' : 'failed'} (${reasonOf(failure)})`;
  const seen = refused ? '' : held
    ? `, and the app, read back, does not hold ${them}${failure ? ' \u2014 that request may still take effect' : ''}`
    : `, and the app could not be read back to see whether it holds ${them} (${unread})`;
  if (added.length || othersWait) return { added, warnings: [`${what}${seen}. Run the same command again to add ${them}.`] };
  throw genpageError(refused
    ? `${what}. Nothing was changed or published. Once what the service refused is put right, run the same command again, or add ${them} to the app in the app designer.`
    : `${what}${seen}. Nothing was published, and the request was not sent again. Run the same command again: it reads the app first, adds only what is missing, and publishes the app only for a view that is in it and not live.`,
  { code: refused ? 'GENPAGE_VIEWS_NOT_ADDED' : 'GENPAGE_VIEWS_UNCONFIRMED', outcome: refused ? 'nothing' : 'unknown', appId, ...(failure instanceof Error ? { cause: failure } : {}) });
}

module.exports = { viewsUnpublished, addViewsAlone };
