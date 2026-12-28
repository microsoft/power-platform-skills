'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);

// Bounded recovery after an app push whose component pin has an UNKNOWN outcome.
//
// On an update push the SDK saves the header and the navigation, then pins the app's components. When it can, it sends
// the pin as ONE change set (a guarded PATCH {}, AddAppComponents, an echo PATCH {}), so the pin either committed as a
// whole or not at all. When the change set's answer is lost (a dropped connection, an unreadable response) the SDK does
// not re-send it and reports, in PushResult.warnings:
//   APP_PIN_OUTCOME_UNKNOWN: App '<app id>': the change set adding its components was sent, but <reason>; it may have
//   committed, and nothing was re-sent. The app token held is kept - ...
// Before this helper the build reported that warning and moved on, so a lost pin left the app without some of its
// components until the NEXT build. Here the build settles it in the same run, with at most ONE more push:
//   1. re-fetch the app (overwrite), so a concurrent header/navigation change is kept and no stale copy is replayed;
//   2. read the app's CURRENT-layer membership completely and compare it with the components this push intended;
//   3. all present  -> nothing is written (the original committed);
//      some missing -> (unless the answer itself reports a failed operation: OPERATION_FAILED) re-apply the Main-form directives and declared pins to the fresh copy and push ONCE, through the
//                      caller's own app writer (the same SDK, so exact-membership and pre-app table publication hold);
//   4. re-read; a second unknown answer, a refusal or a component still missing is an incomplete result, never a loop.
// A read that cannot be completed writes nothing: the result is incomplete, and the caller makes the build nonzero.
//
// The intent is RECORDED before the first push (pinIntentOf), separately from the header/navigation, because a fetch
// carries neither Main-form directive nor any explicit pin: they would otherwise be lost by step 1.
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/addappcomponents

const { collectionRows, currentAppLayer, tableRefs, applyAppMainForms, pinDeclaredArtifacts } = require('../../managed/app-components.js');
const { entityTablesOfSiteMap } = require('./genpage-sdk.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { neverResend } = require('../../support/push-facts.js');
// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { FORM_GUID_RE } = require('../../contract/app-spec.js');
const { diagnosticText } = require('../../contract/token-shapes.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

const guidKey = (id) => String(id || '').replace(/^\{|\}$/g, '').toLowerCase();
const listOf = (value) => (Array.isArray(value) ? value : []);
const idsOf = (value) => [...new Set(listOf(value).map(guidKey).filter((id) => FORM_GUID_RE.test(id)))];
const reasonOf = (error) => String((error && error.code) || (error && error.message) || error || 'failed');
const readReasonOf = (error) => diagnosticText(error?.message || reasonOf(error));

// AddAppComponents membership types (appmodulecomponent.componenttype): 1 table (objectid = MetadataId), 26 view,
// 59 chart, 60 form or dashboard. The same `type:objectid` key the SDK's own pin gate compares.
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appmodulecomponent
const TYPE = { table: 1, view: 26, chart: 59, form: 60 };

function recoveryError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// The SDK's warning for THIS app, anchored at the start: only APP_PIN_OUTCOME_UNKNOWN triggers recovery. The other pin
// notices (APP_PIN_REBASE_REQUIRED, APP_PIN_TOKEN_UNCONFIRMED, APP_PIN_ECHO_MISSING) say the action was acknowledged or
// refused, so they stay reported as they are and never become a retry.
const OUTCOME_UNKNOWN = /^APP_PIN_OUTCOME_UNKNOWN: App '([^']+)':/;
// Why it is unknown, in the SDK's words after "was sent, but". Only for these reasons is what is missing added by one more push: each says that nothing
// in the answer refused an operation. By the first the answer never came; by the others it came and tells of no failure.
//   ... was sent, but its answer was lost (<the transport's words>); it may have committed, ...
//   ... was sent, but its answer (HTTP 502) could not be read as a change set; ...          (also "... within the configured collection limit; ...")
//   ... was sent, but its answer reported 1 result(s) for 2 operation(s); ...
//   ... was sent, but its answer contradicts itself (HTTP 503, but no operation in it failed); ...
//   ... was sent, but its answer contradicts itself: HTTP 503 with a reply that reports no failed operation; ...        (a later SDK's words for it)
// Any other reason - one that names an operation that failed under a status that does not explain it, or words this build does not know - may be a refusal,
//   ... was sent, but its answer contradicts itself (HTTP 503, and an operation in it that disagrees); ...
//   ... was sent, but its answer contradicts itself: HTTP 503 with a reply that answers an operation with HTTP 403, which its own status does not explain; ...
// so whether it ran is still read back, but nothing is sent again.
const REPAIRABLE = new RegExp(`, but its answer (?:${[
  'was lost \\([\\s\\S]*\\)',
  '\\(HTTP \\d{3}\\) could not be read as a change set(?: within the configured collection limit)?',
  'reported \\d+ result\\(s\\) for \\d+ operation\\(s\\)',
  'contradicts itself \\(HTTP \\d{3}, but no operation in it failed\\)',
  'contradicts itself: HTTP \\d{3} with a reply that reports no failed operation',
].join('|')}); it may have committed, `);

function pinWarningOf(pushed, appId) {
  if (!pushed || !Array.isArray(pushed.warnings)) return null;
  const want = guidKey(appId);
  for (const warning of pushed.warnings) {
    const match = typeof warning === 'string' ? OUTCOME_UNKNOWN.exec(warning) : null;
    if (match && guidKey(match[1]) === want) return warning;
  }
  return null;
}

// The DashBoard entries of a navigation: the SDK pins each one as a component (AppAdapter.toApiPayload), e.g.
//   { id: 'sub_0_0_1', type: 'DashBoard', dashboardId: '44444444-0000-4000-8000-000000000020', title: 'Overview' }
function siteMapDashboards(siteMap) {
  const ids = [];
  for (const area of listOf(siteMap && siteMap.areas)) {
    for (const group of listOf(area && area.groups)) {
      for (const sub of listOf(group && group.subAreas)) {
        if (sub && sub.type === 'DashBoard' && sub.dashboardId) ids.push(sub.dashboardId);
      }
    }
  }
  return ids;
}

// What one push of the app `artifact` (the SDK's App artifact, AFTER the Main-form directives and declared pins were
// applied to it) asks the server to hold. Only plain data: no header, no navigation, no token, so it can never be
// replayed as a stale artifact.
function pinIntentOf(artifact) {
  const components = (artifact && artifact.components) || {};
  const mainFormsByTable = components.mainFormsByTable && typeof components.mainFormsByTable === 'object'
    ? Object.fromEntries(Object.entries(components.mainFormsByTable).map(([table, ids]) => [table.toLowerCase(), idsOf(ids)]))
    : undefined;
  return {
    tables: entityTablesOfSiteMap(artifact && artifact.siteMap),
    forms: idsOf(components.forms),
    views: idsOf(components.views),
    charts: idsOf(components.charts),
    dashboards: idsOf([...listOf(components.dashboards), ...siteMapDashboards(artifact && artifact.siteMap)]),
    ...(mainFormsByTable ? { mainFormsByTable } : {}),
    ...(components.mainFormsOnUpdate === 'exact' ? { mainFormsOnUpdate: 'exact' } : {}),
  };
}

// Every row of an enumeration must name its record by GUID. These reads say what the app is EXPECTED to hold, so a row
// that cannot be placed is never dropped: dropping it would shrink the expectation, and a lost pin of that component would
// read as complete. A well-formed empty `value: []` is a valid answer (the table has none).
//   { "value": [ { "savedqueryid": "66666666-..." }, {}, { "savedqueryid": "not-a-guid" }, null ] }   <- rows 2, 3 and 4 refuse
async function idsRead(client, path, key, label, nameById) {
  const rows = await collectionRows(client, path, label, { code: 'APP_PIN_UNCONFIRMED' });
  return rows.map((row, index) => {
    const id = row && typeof row === 'object' && !Array.isArray(row) && typeof row[key] === 'string' ? guidKey(row[key]) : '';
    if (!FORM_GUID_RE.test(id)) throw recoveryError('APP_PIN_UNCONFIRMED', `the ${label} hold a row it cannot place (row ${index + 1})`);
    if (nameById && typeof row.name === 'string' && row.name.trim()) nameById.set(id, diagnosticText(row.name).replace(/[\r\n]/g, ' '));
    return id;
  });
}

// The membership keys the intent stands for. The SDK expands every navigation table into its active Main forms (or the
// table's allow-list), its public views and its charts (AppApi enumerateEntityAssets), so those are read here with the
// SAME filters: a key the plan would add and this set left out would let a lost pin pass as complete.
//   systemforms               objecttypecode eq '<t>' and type eq 2 and formactivationstate eq 1
//   savedqueries              returnedtypecode eq '<t>' and querytype eq 0 and statecode eq 0
//   savedqueryvisualizations  primaryentitytypecode eq '<t>'
async function intendedKeys(client, intent, viewNames) {
  const keys = new Set();
  const add = (type, ids) => ids.forEach((id) => keys.add(`${type}:${guidKey(id)}`));
  const refs = await tableRefs(client, intent.tables);
  for (const table of intent.tables) {
    add(TYPE.table, [refs.get(table).metadataId]);
    const allowList = intent.mainFormsByTable && intent.mainFormsByTable[table];
    add(TYPE.form, allowList || await idsRead(client,
      `/systemforms?$select=formid&$filter=objecttypecode eq ${odataFilterLiteral(table, { preserveSpelling: true })} and type eq 2 and formactivationstate eq 1`, 'formid', `Main forms of '${table}'`));
    add(TYPE.view, await idsRead(client,
      `/savedqueries?$select=savedqueryid${viewNames ? ',name' : ''}&$filter=returnedtypecode eq ${odataFilterLiteral(table, { preserveSpelling: true })} and querytype eq 0 and statecode eq 0`,
      'savedqueryid', `views of '${table}'`, viewNames));
    add(TYPE.chart, await idsRead(client,
      `/savedqueryvisualizations?$select=savedqueryvisualizationid&$filter=primaryentitytypecode eq ${odataFilterLiteral(table, { preserveSpelling: true })}`, 'savedqueryvisualizationid', `charts of '${table}'`));
  }
  add(TYPE.form, intent.forms);
  add(TYPE.form, intent.dashboards);
  add(TYPE.view, intent.views);
  add(TYPE.chart, intent.charts);
  return keys;
}

// The app's CURRENT-layer membership, every component type, every page - the published layer alone would miss a pin
// that is saved but not yet published. A row with no GUID object id or a non-integer type makes the read incomplete
// rather than shorter (the same rule as the SDK's pin gate):
//   GET /appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq <layer>
//   { "value": [ { "objectid": "11111111-...", "componenttype": 1 }, { "objectid": "{22222222-...}", "componenttype": 60 } ] }
async function currentMembership(client, appId) {
  const layer = await currentAppLayer(client, appId);
  if (!layer.ok) throw recoveryError('APP_PIN_UNCONFIRMED', `the app's current layer could not be read (${layer.reason})`);
  const rows = await collectionRows(client,
    `/appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq ${odataGuid(layer.appModuleIdUnique)}`,
    'app components', { code: 'APP_PIN_UNCONFIRMED' }).catch((error) => {
    throw recoveryError('APP_PIN_UNCONFIRMED', `the app component list could not be read (${readReasonOf(error)})`);
  });
  const present = new Set();
  for (const row of rows) {
    const id = guidKey(row && row.objectid);
    if (!FORM_GUID_RE.test(id) || !Number.isInteger(row.componenttype)) {
      throw recoveryError('APP_PIN_UNCONFIRMED', 'the app component list holds a row it cannot place');
    }
    present.add(`${row.componenttype}:${id}`);
  }
  return present;
}

async function missingKeys(client, appId, intent, viewNames) {
  const wanted = await intendedKeys(client, intent, viewNames);
  const present = await currentMembership(client, appId);
  return [...wanted].filter((key) => !present.has(key)).sort();
}

// The SDK's warning that a pin failed does not list the unpinned items:
//   App '<id>': one or more components were not pinned (<service error>). Navigation may reference ...
// Only this warning gets an inventory for its diagnostic. An unreadable inventory must not change the result of the push.
async function explainUnpinnedComponents(client, appId, pushed, readIntent) {
  const prefix = `App '${appId}': one or more components were not pinned (`.toLowerCase();
  const isUnpinned = (warning) => typeof warning === 'string' && warning.toLowerCase().startsWith(prefix);
  if (!listOf(pushed?.warnings).some(isUnpinned)) return pushed;
  let detail;
  try {
    const viewNames = new Map();
    const missing = await missingKeys(client, appId, await readIntent(), viewNames);
    if (!missing.length) return pushed;
    const kinds = { [TYPE.table]: 'table', [TYPE.view]: 'view', [TYPE.chart]: 'chart', [TYPE.form]: 'form or dashboard' };
    const labels = missing.map((key) => {
      const [type, id] = key.split(':');
      const name = Number(type) === TYPE.view && viewNames.get(id);
      return `${kinds[type]} ${name ? `'${name}' (${id})` : id}`;
    });
    detail = `Missing app components: ${labels.join(', ')}.`;
  } catch {
    detail = 'The missing app components could not be identified from the current inventory.';
  }
  return { ...pushed, warnings: pushed.warnings.map((warning) => isUnpinned(warning) ? `${warning} ${detail}` : warning) };
}

// Settle an outcome-unknown pin. `push` is the caller's own app writer for an existing app (the build's appWriters.push
// re-sending the fresh copy), so pre-app table publication, Main-form directives and the exact-membership guard all hold.
// Answers { outcome, pushed, missing, error?, diagnosis? }:
//   none       no APP_PIN_OUTCOME_UNKNOWN for this app: nothing was read or written
//   confirmed  every intended component is present: no second push
//   repaired   one more push added what was missing, and a re-read proves it
//   incomplete a read failed, the second push was refused or answered unknown again, or a component is still missing:
//              `error` (code APP_PIN_UNCONFIRMED) for the caller to report as a partial, nonzero result
// and rejects with the repair push's own error when the SDK answered it final (never to be sent again).
async function reconcileUnconfirmedPin({ provision, appId, intent, pushed, push }) {
  const trigger = pinWarningOf(pushed, appId);
  if (!trigger) return { outcome: 'none', pushed, missing: [] };
  const keep = (warnings, line) => ({ ...pushed, warnings: listOf(warnings).filter((w) => w !== trigger).concat(line ? [line] : []) });
  const incomplete = (why, missing = [], last = pushed) => {
    const error = recoveryError('APP_PIN_UNCONFIRMED',
      `app '${appId}': whether its components were pinned could not be established (${why}); nothing more was sent. Re-run the build to finish the app's membership.`);
    return { outcome: 'incomplete', pushed: { ...last, warnings: listOf(last && last.warnings).concat([error.message]) }, missing, error, diagnosis: why };
  };
  if (!intent || !Array.isArray(intent.tables)) return incomplete('the intended components were not recorded before the push');
  let missing;
  try {
    // overwrite: the workspace copy may hold the push's own token, which the lost change set may have moved; a fresh
    // copy is the server's, with any concurrent header or navigation change, and nothing local is replayed.
    await familiesOf(provision).session.fetchArtifact('app', appId, { overwrite: true });
    missing = await missingKeys(requestClientOf(provision), appId, intent);
  } catch (error) {
    return incomplete(readReasonOf(error));
  }
  if (!missing.length) {
    return { outcome: 'confirmed', pushed: keep(pushed.warnings, `app '${appId}': its component pin's answer was lost, but every intended component is present; nothing was re-sent.`), missing };
  }
  if (!REPAIRABLE.test(trigger)) return incomplete('its answer may be a refusal, so what is missing was not sent again', missing);
  let second;
  try {
    await applyAppMainForms(provision, appId, intent.mainFormsByTable, { mainFormsOnUpdate: intent.mainFormsOnUpdate });
    await pinDeclaredArtifacts(provision, appId, { forms: intent.forms, views: intent.views, charts: intent.charts, dashboards: intent.dashboards });
    second = await push();
  } catch (error) {
    // A repair push the SDK answers final - its answer lost, or saved and not recorded - is what the repair answers: it is never
    // sent again, so it is thrown as it came (its facts and its never-retry rule with it) rather than folded into the earlier
    // push's success, which the build would then accept as saved and publish. The vendored bundle marks no answer final.
    if (neverResend(error)) throw error;
    return incomplete(`the repair push failed: ${reasonOf(error)}`, missing);
  }
  // A final answer by value (a partial the workspace did not record) is the repair's answer as a thrown one is, for the same reason.
  if (second && second.saved === false && neverResend(second.error)) throw second.error;
  if (!second || second.saved === false) return incomplete(`the repair push was refused: ${reasonOf(second && second.error)}`, missing, second || pushed);
  if (pinWarningOf(second, appId)) return incomplete('the repair push\'s pin answer was lost too', missing, second);
  let still;
  try {
    still = await missingKeys(requestClientOf(provision), appId, intent);
  } catch (error) {
    return incomplete(`the membership re-read failed: ${readReasonOf(error)}`, missing, second);
  }
  if (still.length) return incomplete(`${still.length} component(s) are still missing after one repair push: ${still.join(', ')}`, still, second);
  return {
    outcome: 'repaired',
    pushed: { ...second, warnings: listOf(pushed.warnings).filter((w) => w !== trigger).concat(listOf(second.warnings),
      [`app '${appId}': its component pin's answer was lost and ${missing.length} component(s) were missing; one more push added them.`]) },
    missing,
  };
}

module.exports = { pinWarningOf, pinIntentOf, reconcileUnconfirmedPin, explainUnpinnedComponents, OUTCOME_UNKNOWN };
