'use strict';
// What proves that a build of this app made a part: an entry of the solution's creation record (contract/creation-record.js, where what an entry says and does not say
// is written down), held against the part as it is now. It is never enough to delete - whether something outside uses the part is asked beside it (ownership.js) -
// and what it does not prove is "not known", never "not ours": an older version kept no record, a lost answer leaves no entry, and a build that failed has not sent it.
//
// Proved: the entry is in this organization's and this solution's record, names this app and this id, and the part was made when the service answered that create:
// no more than 10 minutes before the answer and 2 seconds after it, on the service's own clock. An id that an import brought back later has another time. A form, a
// view, a chart, a dashboard, a command button and a column visualization hold no rows: their exact id is enough.
//
// "This app" is the app of the spec's name, by id. When there is none - an earlier teardown deleted it and stopped later - an entry that names an app of this name whose
// id is proven gone stands for it. An entry without an app is of none that is known. What the build's own workspace still holds (state/creation-record-file.js, by
// environment, solution and app) is this app's: the next build from there would name the app in it.
const { guid, parseRecord, recordIdOf } = require('../contract/creation-record.js');
const { decodeBase64 } = require('../support/base64.js');
const { decodeUtf8, UTF8_MODES } = require('../support/utf8.js');
const { sha256Hex } = require('../support/sha256.js');
const { answerTo, Unread, low } = require('./reads.js');

const BEFORE_MS = 10 * 60 * 1000;
const AFTER_MS = 2000;
const BY_ID_ALONE = new Set(['button', 'chart', 'dashboard', 'form', 'view', 'visualization']);

/**
 * @param {{ get: Function }} client
 * @param {{ solution: string | null, app: string | null, appName: string, workspace?: ReadonlyArray<object> }} of the ids of the solution and of the app that are there, and
 *   what the build's workspace still holds
 * @returns {Promise<{ me: string | null, proves: (kind: string, id: string, createdOn?: unknown) => boolean, remade: (kind: string, id: string, name: string) => boolean }>}
 */
async function creationProof(client, { solution, app, appName, workspace = [] }) {
  const caller = app || solution ? await callerOf(client) : {};
  const recorded = solution ? await entriesOf(client, low(solution), caller.organization) : [];
  const gone = new Set();
  if (!app && appName) {
    for (const id of new Set(recorded.filter((entry) => entry.app && low(entry.appName) === low(appName)).map((entry) => entry.app))) {
      if (await appIsGone(client, id)) gone.add(id);
    }
  }
  // A spec without an app has only its solution to go by, and its builds name no app, not even by its name.
  const ofThisApp = (entry) => (!appName ? entry.appName === null : entry.app !== null && (app ? entry.app === low(app) : low(entry.appName) === low(appName) && gone.has(entry.app)));
  const entries = [...recorded.filter(ofThisApp), ...workspace];
  return {
    me: caller.user || null,
    proves: (kind, id, createdOn) => entries.some((entry) => {
      if (entry.kind !== kind || entry.id !== low(id)) return false;
      if (BY_ID_ALONE.has(kind)) return true;
      const late = Date.parse(createdOn) - Date.parse(entry.answeredAt); // NaN without either
      return late >= -BEFORE_MS && late <= AFTER_MS;
    }),
    // Whether the record names another one of this kind and name, and not this id: then a build of this app made that one, and somebody this one. Measured live with a process flow
    // that was deleted by hand and made again. A build that was killed lists no flow, and a business rule is never listed: what is not named at all stays "not known".
    remade: (kind, id, name) => entries.some((entry) => entry.kind === kind && low(entry.name) === low(name)) && !entries.some((entry) => entry.kind === kind && entry.id === low(id)),
  };
}

// Which organization this is and who the teardown runs as: GET /WhoAmI() -> { "OrganizationId": "...", "UserId": "...", "BusinessUnitId": "..." }
async function callerOf(client) {
  const what = 'which organization this is';
  const { status, body } = await answerTo(client, '/WhoAmI()', what);
  const organization = guid(status === 200 && body && body.OrganizationId);
  if (!organization) throw new Unread(what, 'the environment did not say it');
  return { organization, user: guid(body.UserId) };
}

// The entries of the record as published: what is only saved can be lost again. A record that is not there, not whole, of another version or another solution proves
// nothing; one that can not be read refuses the run.
async function entriesOf(client, solution, organization) {
  const what = 'the list of what builds created';
  const id = recordIdOf(sha256Hex, { organization, solution });
  const answer = await answerTo(client, `/webresourceset(${id})?$select=webresourceid,content,ismanaged`, what);
  if (answer.status === 404) return [];
  const row = answer.status === 200 && answer.body;
  if (!row || low(row.webresourceid) !== id) throw new Unread(what, `HTTP ${answer.status}`);
  if (row.ismanaged !== false || typeof row.content !== 'string') return [];
  const { record } = parseRecord(decodeUtf8(decodeBase64(row.content), UTF8_MODES.REPLACE), { organization, solution });
  return record ? record.entries : [];
}

// Only an app's own 404, read by its id in the saved layer, which has every app, says that it is not there.
async function appIsGone(client, id) {
  const { status, body } = await answerTo(client, `/appmodules(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=appmoduleid`, 'whether an earlier app of this name is there');
  return status === 404 && low(body && body.error && body.error.code) === '0x80040217';
}

module.exports = { creationProof };
