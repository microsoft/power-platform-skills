'use strict';
// The `name` and `description` of a view, a form or an app in an organization of several languages. Each is one text PER LANGUAGE, and a plain read, a plain
// PATCH and `name eq '...'` use the one of the signed-in USER's language (live-verified), which need not be the language the build writes. So a build compared
// its text with another language's, wrote it over that one, and did not find a row by the name it gave it. Here the texts are read and written by language:
//
//   GET  /RetrieveLocLabels(EntityMoniker=@e,AttributeName=@a,IncludeUnpublished=true)?@e={'@odata.id':'savedqueries(<id>)'}&@a='description'
//        { "Label": { "LocalizedLabels": [{ "Label": "Offene Posten", "LanguageCode": 1031 }, { "Label": "Open items", "LanguageCode": 1033 }] } }
//   POST /SetLocLabels { "EntityMoniker": { "@odata.type": "Microsoft.Dynamics.CRM.savedquery", "savedqueryid": "<id>" }, "AttributeName": "description",
//                        "Labels": [{ "Label": "Offene Posten", "LanguageCode": 1031 }, ...] }                                                       (204)
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveloclabels and .../setloclabels
//
// SetLocLabels takes the whole set and no version. So the set is read right before it, sent back with the one text changed, and read once more: a language that
// then reads otherwise is said. A translation somebody saves between the first read and the write is lost without that read noticing it; the plain write it
// stands in for overwrote another language's text on every build.
const { odataGuid } = require('../contract/odata-guid.js');
const { odataLit } = require('../contract/odata.js');
const { requestClientOf } = require('../transport/dataverse-requests.js');

const KINDS = {
  view: { set: 'savedqueries', table: 'savedquery', id: 'savedqueryid', on: 'returnedtypecode', type: 'querytype' },
  form: { set: 'systemforms', table: 'systemform', id: 'formid', on: 'objecttypecode', type: 'type' },
  app: { set: 'appmodules', table: 'appmodule', id: 'appmoduleid' },
  dashboard: { set: 'systemforms', table: 'systemform', id: 'formid', type: 'type' },
};
const { dashboardNameKey } = require('../contract/app-spec.js'); // names as the service compares them
const lower = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();
const bareId = (value) => lower(value).replace(/[{}]/g, '');

// What was asked, as an error the build reads as it reads the SDK's own: its words open with `HTTP <status>`, and it carries the status for the retry policy.
function unanswered(what, res) {
  const detail = res && res.body && res.body.error && res.body.error.message;
  return Object.assign(new Error(`HTTP ${res && res.status}: ${what}${detail ? ` (${detail})` : ''}`), { statusCode: res && res.status });
}
const ok = (res) => !!res && res.status >= 200 && res.status < 300;

/** The texts of `attribute` (`name` or `description`) of one row by language, `{ 1031: 'Offene Posten' }`, as they are saved, or as they are live (`published`). Throws when they are not answered. */
async function readTexts(client, kind, id, attribute, { published = false } = {}) {
  const what = `the ${attribute} of ${kind} ${id} in every language`;
  // `Consistency: Strong`: a label missing from a read would be missing from the set that is written back, and lost. Neither the SDK nor the client adds it here.
  const res = await client.get(`/RetrieveLocLabels(EntityMoniker=@e,AttributeName=@a,IncludeUnpublished=${!published})?@e=${encodeURIComponent(`{'@odata.id':'${KINDS[kind].set}(${odataGuid(id)})'}`)}&@a='${attribute}'`, { headers: { Consistency: 'Strong' } });
  if (!ok(res)) throw unanswered(`${what} could not be read`, res);
  const labels = res.body && res.body.Label && res.body.Label.LocalizedLabels;
  if (!Array.isArray(labels) || !labels.every((l) => l && Number.isInteger(l.LanguageCode) && typeof l.Label === 'string')) throw unanswered(`${what} was answered in a form the build does not know`, res);
  return Object.fromEntries(labels.map((l) => [l.LanguageCode, l.Label]));
}

/** Write `text` as the one in `languageCode`, leaving every other language as `texts` (readTexts, just before) has it. Answers the languages that read otherwise afterwards. */
async function writeText(client, kind, id, attribute, languageCode, text, texts) {
  const wanted = { ...texts, [languageCode]: text };
  const { table, id: idField } = KINDS[kind];
  const res = await client.post('/SetLocLabels', {
    EntityMoniker: { '@odata.type': `Microsoft.Dynamics.CRM.${table}`, [idField]: odataGuid(id) }, AttributeName: attribute,
    Labels: Object.entries(wanted).map(([lcid, label]) => ({ Label: label, LanguageCode: Number(lcid) })),
  });
  if (!ok(res)) throw unanswered(`the ${attribute} of ${kind} ${id} could not be written in language ${languageCode}`, res);
  const now = await readTexts(client, kind, id, attribute);
  return Object.keys({ ...wanted, ...now }).filter((lcid) => now[lcid] !== wanted[lcid]).map(Number);
}

/**
 * Have the next publish of its table carry a form's texts written by SetLocLabels: alone it does not (live: 0 of 3). Any write of the form's row after them is
 * enough, so the one that changes nothing is sent, its `formpresentation` as it reads (live: 3 of 3). Its layout, which others edit, is not touched: the version
 * of a row does not move with a save that is not published, so no `If-Match` would keep a layout saved meanwhile (live). `description` and `name` would do as
 * well, and would add a text in the account's language where the form has none (live). False when the row does not say what to send.
 */
async function carryTexts(client, id) {
  const row = `/systemforms(${odataGuid(id)})`;
  const now = await client.get(`${row}?$select=formpresentation`);
  if (!ok(now)) throw unanswered(`form ${id} could not be read, to have its description published`, now);
  const value = (now.body || {}).formpresentation;
  if (!Number.isInteger(value)) return false;
  const res = await client.patch(row, { formpresentation: value });
  if (!ok(res)) throw unanswered(`form ${id} could not be written, to have its description published`, res);
  return true;
}

/** Whether exactly one language is installed. The host's read answers null for a request that failed (host/dataverse-auth.js readProvisionedLanguages): then, as after a throw, that is not known, and it counts as several. */
async function oneLanguageIn(provisionedLanguages) {
  let installed = null;
  try { installed = await provisionedLanguages(); } catch { /* not answered: as several */ }
  return Array.isArray(installed) && new Set(installed).size === 1;
}

/**
 * The writer of the texts of a run's existing views, forms and app, or null where a plain write is right: with one language installed, and for a run that
 * was handed no way to ask. Asked once, and only by a build whose spec states such a text. Not answered, it counts as several: read and written by language a
 * text comes out right with one, too. So does an answer that names none. `holder` is the SDK that writes, `languageCode` the language it writes in.
 *   settle(kind, id, attribute, label, decide)   reads the `name` or `description` in every language, hands `decide` the one in the build's (undefined: there is
 *                                                none), and writes what it answers as `write`. Answers what `decide` did. Call it after the push of the row: a push
 *                                                writes the copy's text.
 *   carry(id)                                    carryTexts
 */
async function createTextWriter({ holder, languageCode, provisionedLanguages, warn }) {
  const client = requestClientOf(holder);
  if (!client || typeof client.post !== 'function' || !Number.isInteger(languageCode) || typeof provisionedLanguages !== 'function') return null;
  if (await oneLanguageIn(provisionedLanguages)) return null;
  return Object.freeze({
    async settle(kind, id, attribute, label, decide) {
      const texts = await readTexts(client, kind, id, attribute);
      const change = decide(texts[languageCode]);
      if (change.write) {
        const lost = await writeText(client, kind, id, attribute, languageCode, change.write, texts);
        if (lost.length && typeof warn === 'function') warn(`${label}: after its ${attribute} was written in language ${languageCode}, it does not read as it was before in language ${lost.join(', ')}. Somebody may have changed it at the same moment: check it in Power Apps.`);
      }
      return change;
    },
    carry: (id) => carryTexts(client, id),
  });
}

/**
 * The rows an entry of the spec is, where its lookup by name answered `found` (ids) and the last build of this folder recorded `recorded` (deployed-baseline.js
 * recordedFor; asked only where its namesAnother says so). That name is compared in the user's language. So the row a build made is not found once it has another
 * name there, and a row made for ANOTHER entry can have this name there.
 *   - The recorded row is the entry, however many rows have the name, as long as it is on the same table, of the same type, and has the name in ANY language; then a
 *     namesake is left alone.
 *   - A row recorded under another name, and still that one in that way (or `always`), is never this one: what else has the name is looked for, and if nothing has, the entry is not there.
 * `found` null: that lookup stopped at several rows of the name, which are read here. A read that fails is thrown: not read is not gone, and a second view or form would be made for it. `published`: judged by the names that are live.
 * @returns {Promise<string[]>}
 */
async function recordedRows(holder, { kind, table, name, type }, found, recorded, { published = false } = {}) {
  // Verify's reader answers it over the SDK it reads through (verify/verify-reader.js); it hands out no client of its own.
  if (typeof holder.recordedRows === 'function') return holder.recordedRows({ kind, table, name, type }, found, recorded);
  const client = requestClientOf(holder);
  if (!client || typeof client.get !== 'function') return found || [];
  const { set, id: idField, on, type: typeField } = KINDS[kind];
  const isStill = async (id, itsName) => {
    const res = await client.get(`/${set}(${odataGuid(id)})?$select=${[idField, on, typeField].filter(Boolean).join(',')}`);
    if (res && res.status === 404) return false;
    if (!ok(res)) throw unanswered(`the ${kind} the last build made for "${itsName}" could not be read`, res);
    if ((on && lower(res.body && res.body[on]) !== lower(table)) || Number(res.body && res.body[typeField]) !== type) return false;
    return Object.values(await readTexts(client, kind, id, 'name', { published })).map(dashboardNameKey).includes(dashboardNameKey(itsName));
  };
  const named = async (except) => {
    const res = await client.get(`/${set}?$select=${idField}&$filter=${encodeURIComponent(`${on ? `${on} eq '${odataLit(lower(table))}' and ` : ''}name eq '${odataLit(name)}' and ${typeField} eq ${type}${except.map((id) => ` and ${idField} ne ${odataGuid(id)}`).join('')}`)}`);
    if (!ok(res) || !Array.isArray(res.body && res.body.value)) throw unanswered(`the ${kind}s named "${name}" could not be read`, res);
    return res.body.value.map((row) => row[idField]);
  };
  let rows = found || await named([]);
  if (recorded.id && (rows.some((id) => bareId(id) === bareId(recorded.id)) || await isStill(recorded.id, name))) return [recorded.id];
  const taken = [];
  for (;;) {
    const before = taken.length;
    for (const id of rows) {
      const other = recorded.others.find((o) => bareId(o.id) === bareId(id));
      if (other && (other.always || await isStill(id, other.name))) taken.push(id);
    }
    if (taken.length === before) return rows;
    rows = await named(taken);
  }
}

/** recordedRows of public views (savedquery querytype 0). */
const recordedViews = (holder, { table, name }, found, recorded) => recordedRows(holder, { kind: 'view', table, name, type: 0 }, found, recorded);

/** The view an entry is where the SDK's lookup by name stopped with `error`: several views have the name in the account's language, and the record may say which it is, or which it is not. Throws `error` where that does not leave one. */
async function viewAmongNamesakes(holder, what, error, recorded) {
  const rows = error && error.code === 'AMBIGUOUS_ARTIFACT' ? await recordedViews(holder, what, null, recorded) : [];
  if (rows.length !== 1) throw error;
  return rows[0];
}

module.exports = { readTexts, writeText, carryTexts, oneLanguageIn, createTextWriter, recordedRows, recordedViews, viewAmongNamesakes };
