'use strict';
// app.theme (Preview): where the app's theme row is, read the way the SDK reads it, and the key that makes it one row. Pure and
// free of Node: every read goes through the client it is handed (the theme read policy judges it when the operation runs inside
// a theme read scope), and what a run has already proven is kept on the run it is handed, never in this module - so a second
// build, download or embedding host that loads this file starts from nothing proven.
//
// Collection answers: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api

const { READ_INCOMPLETE, THEME_SETTING, NEXT_LINK, MORE_RECORDS, INCOMPLETE, isGuid, lower, isObject } = require('../../gates/theme-read.js');

const IDENTITY_UNPROVEN = 'APP_THEME_IDENTITY_UNPROVEN';
const defaultError = (code, message) => Object.assign(new Error(message), { code });

// The query the SDK writes, percent-encoded once (its odataQuery), so a read made here has the shape the policy judges.
const query = (params) => `?${params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}`;
const succeeded = (response) => response && response.status >= 200 && response.status < 300;

/** Whether `error` (or one of its causes) is a read the theme read policy could not place. */
function isReadIncomplete(error) {
  let at = error;
  for (let depth = 0; at && typeof at === 'object' && depth < 8; depth += 1) {
    if (at[INCOMPLETE] || at.code === READ_INCOMPLETE) return true;
    at = at.cause;
  }
  return false;
}

// The key the theme's semantic identity rests on: Dataverse keeps the app's setting row unique on
//   componentstate + overwritetime + parentappmoduleid + settingdefinitionid
// (the layer-qualified key; observed answer shape:
//   { "value": [ { "LogicalName": "uniquerelationshipattribute",
//                  "KeyAttributes": ["componentstate","overwritetime","parentappmoduleid","settingdefinitionid"],
//                  "EntityKeyIndexStatus": "Active" } ] }).
// Without it Active, "the app's theme row" is not one row, so nothing is written. Read once per run (`proof`, the run's own
// state: `proof.keyProven` is set once the key is read Active); with no run to keep it on it is read every time. Never created
// or changed here. https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/entitykeymetadata
const KEY_ATTRIBUTES = Object.freeze(['componentstate', 'overwritetime', 'parentappmoduleid', 'settingdefinitionid']);
async function assertThemeIdentityConstraint(client, makeError = defaultError, proof = null) {
  if (!client || typeof client.get !== 'function') throw makeError(IDENTITY_UNPROVEN, 'app.theme: no client to read the setting row key with; nothing was written.');
  if (proof && proof.keyProven === true) return;
  const unproven = (why) => makeError(IDENTITY_UNPROVEN, `app.theme: the app setting row's unique key ${why}, so the app's theme row is not proven to be one row; nothing was written.`);
  let response;
  try {
    response = await client.get(`/EntityDefinitions(LogicalName='appsetting')/Keys${query([['$select', 'LogicalName,KeyAttributes,EntityKeyIndexStatus']])}`);
  } catch (error) {
    throw Object.assign(unproven('could not be read'), { cause: error });
  }
  const body = response && response.body;
  if (!succeeded(response) || !isObject(body) || !Array.isArray(body.value) || body[NEXT_LINK] !== undefined) throw unproven('could not be read');
  const wanted = [...KEY_ATTRIBUTES].sort().join(',');
  const active = body.value.some((key) => isObject(key) && key.EntityKeyIndexStatus === 'Active' && Array.isArray(key.KeyAttributes)
    && key.KeyAttributes.every((name) => typeof name === 'string') && [...key.KeyAttributes].map(lower).sort().join(',') === wanted);
  if (!active) throw unproven('is not an active key over componentstate, overwritetime, parentappmoduleid and settingdefinitionid');
  if (proof) proof.keyProven = true;
}

async function readCollection(client, path, makeError, what) {
  const response = await client.get(path);
  const body = response && response.body;
  // Inside a scope the policy has already read every page and dropped the continuation; one still present means the read
  // was not judged, so its first page is not the whole answer.
  if (!succeeded(response) || !isObject(body) || !Array.isArray(body.value) || body[NEXT_LINK] !== undefined || (body[MORE_RECORDS] !== undefined && body[MORE_RECORDS] !== false)) {
    throw makeError(READ_INCOMPLETE, `app.theme: the ${what} read could not be read; nothing is concluded from it.`);
  }
  return body.value;
}

/**
 * Where the app's theme setting row is NOW, read the way the SDK reads it (definition, then both projections; three
 * GETs, judged by the policy when run inside a scope). An OBSERVATION for a membership check or a re-read, never a record
 * of what anyone created: the id names whichever row holds the app's theme at this moment.
 *   { definitionId, state: 'absent'|'draft'|'published'|'publishedWithDraft'|'removalPending', settingId, latestValue,
 *     matches }   `matches` - the latest value is `expectedVersionName` (always true when none is expected)
 */
async function readThemeSettingIdentity(client, appId, expectedVersionName, makeError = defaultError) {
  if (!isGuid(appId)) throw makeError(READ_INCOMPLETE, 'app.theme: the app id is not a GUID; nothing is concluded.');
  const app = lower(appId);
  const definitions = await readCollection(client, `/settingdefinitions${query([['$select', 'settingdefinitionid,uniquename,displayname'], ['$filter', `uniquename eq '${THEME_SETTING}'`]])}`, makeError, 'theme setting definition');
  const theme = definitions.filter((row) => isObject(row) && row.uniquename === THEME_SETTING && isGuid(row.settingdefinitionid));
  if (theme.length !== 1 || definitions.length !== 1) throw makeError(READ_INCOMPLETE, 'app.theme: the theme setting definition did not read back as one definition; nothing is concluded.');
  const definitionId = lower(theme[0].settingdefinitionid);
  const { odataGuid } = require('../../contract/odata-guid.js');
  const filter = `_parentappmoduleid_value eq ${odataGuid(app)} and (_settingdefinitionid_value eq ${odataGuid(definitionId)})`;
  const plain = await readCollection(client, `/appsettings${query([['$select', 'appsettingid,value,_settingdefinitionid_value'], ['$filter', filter]])}`, makeError, 'published theme setting');
  const unpublished = await readCollection(client, `/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()${query([['$select', 'appsettingid,value,componentstate,_settingdefinitionid_value'], ['$filter', filter]])}`, makeError, 'unpublished theme setting');
  const placed = (rows) => rows.length <= 1 && rows.every((row) => isObject(row) && isGuid(row.appsettingid) && typeof row.value === 'string');
  if (!placed(plain) || !placed(unpublished)) throw makeError(READ_INCOMPLETE, 'app.theme: the app\'s theme setting row did not read back as one row; nothing is concluded.');
  const [p] = plain;
  const [u] = unpublished;
  const state = !p ? (u ? 'draft' : 'absent') : !u ? 'removalPending' : u.componentstate === 1 ? 'publishedWithDraft' : 'published';
  const latestValue = state === 'absent' || state === 'removalPending' ? undefined : (u || p).value;
  const settingId = state === 'absent' || state === 'removalPending' ? null : lower((u || p).appsettingid);
  const matches = expectedVersionName === undefined || expectedVersionName === null ? true : latestValue === expectedVersionName;
  return { definitionId, state, settingId, latestValue, matches };
}

module.exports = {
  isReadIncomplete,
  assertThemeIdentityConstraint,
  readCollection,
  readThemeSettingIdentity,
  KEY_ATTRIBUTES,
  IDENTITY_UNPROVEN,
};