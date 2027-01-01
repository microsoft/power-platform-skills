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
const { requestClientOf } = require('../transport/dataverse-requests.js');

const KINDS = {
  view: { set: 'savedqueries', table: 'savedquery', id: 'savedqueryid', on: 'returnedtypecode', type: 'querytype' },
  form: { set: 'systemforms', table: 'systemform', id: 'formid', on: 'objecttypecode', type: 'type' },
  app: { set: 'appmodules', table: 'appmodule', id: 'appmoduleid' },
};
const lower = (value) => String(value === undefined || value === null ? '' : value).replace(/[{}]/g, '').toLowerCase();

// What was asked, as an error the build reads as it reads the SDK's own: its words open with `HTTP <status>`, and it carries the status for the retry policy.
function unanswered(what, res) {
  const detail = res && res.body && res.body.error && res.body.error.message;
  return Object.assign(new Error(`HTTP ${res && res.status}: ${what}${detail ? ` (${detail})` : ''}`), { statusCode: res && res.status });
}
const ok = (res) => !!res && res.status >= 200 && res.status < 300;

/** The texts of `attribute` (`name` or `description`) of one row by language, `{ 1031: 'Offene Posten' }`, as they are saved. Throws when they are not answered. */
async function readTexts(client, kind, id, attribute) {
  const what = `the ${attribute} of ${kind} ${id} in every language`;
  // `Consistency: Strong`: a label missing from a read would be missing from the set that is written back, and lost. Neither the SDK nor the client adds it here.
  const res = await client.get(`/RetrieveLocLabels(EntityMoniker=@e,AttributeName=@a,IncludeUnpublished=true)?@e=${encodeURIComponent(`{'@odata.id':'${KINDS[kind].set}(${odataGuid(id)})'}`)}&@a='${attribute}'`, { headers: { Consistency: 'Strong' } });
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
 * Send a form's saved FormXML once more, unchanged. The publish of a table does not carry a form's texts written by SetLocLabels (live: 8 of 9 not), and does
 * once its FormXML was sent after them (3 of 3). `If-Match` is the token of the plain read, which is what the service compares; the saved content is read after
 * it. Somebody else's save in between is answered 412: read again, three times at most. Answers whether it was sent.
 */
async function resendFormXml(client, id) {
  const row = `/systemforms(${odataGuid(id)})`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const plain = await client.get(`${row}?$select=formid`);
    if (!ok(plain)) throw unanswered(`the version of form ${id} could not be read`, plain);
    const saved = await client.get(`${row}/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`);
    if (!ok(saved) || typeof (saved.body || {}).formxml !== 'string') throw unanswered(`the saved layout of form ${id} could not be read`, saved);
    const res = await client.patch(row, { formxml: saved.body.formxml }, { headers: { 'If-Match': plain.body['@odata.etag'] } });
    if (ok(res)) return true;
    if (res.status !== 412) throw unanswered(`the layout of form ${id} could not be sent again`, res);
  }
  return false;
}

/**
 * The writer of the texts of a run's existing views, forms and app, or null where a plain write is right: with one language installed, and for a run that
 * was handed no way to ask. Asked once, and only by a build whose spec states such a text. Not answered, it counts as several: read and written by language a
 * text comes out right with one, too. `holder` is the SDK that writes, `languageCode` the language it writes in.
 *   settle(kind, id, attribute, label, decide)   reads the `name` or `description` in every language, hands `decide` the one in the build's (undefined: there is
 *                                                none), and writes what it answers as `write`. Answers what `decide` did. Call it after the push of the row: a push
 *                                                writes the copy's text.
 *   resend(id)                                   resendFormXml
 */
async function createTextWriter({ holder, languageCode, provisionedLanguages, warn }) {
  const client = requestClientOf(holder);
  if (!client || typeof client.post !== 'function' || !Number.isInteger(languageCode) || typeof provisionedLanguages !== 'function') return null;
  try { if (new Set(await provisionedLanguages()).size < 2) return null; } catch { /* not answered: as several */ }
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
    resend: (id) => resendFormXml(client, id),
  });
}

/**
 * The row a lookup by name should have found: `found` (an id, or null), or the one this folder's last build recorded for the same item (`recorded`). The name a
 * lookup compares is the user's, so the row a build made is not found once it has another name in that language, and another row of this name can be. The
 * recorded one is the item as long as it is on the same table, of the same type, and has the name in ANY language; then a namesake is left alone. A read that
 * fails is thrown: not read is not gone, and a second view or form would be made for it. No request when the lookup answered the recorded id, or none is recorded.
 */
async function recordedRow(holder, { kind, table, name, type }, found, recorded) {
  if (!recorded || lower(found) === lower(recorded)) return found;
  // Verify's reader answers it over the SDK it reads through (verify/verify-reader.js); it hands out no client of its own.
  if (typeof holder.recordedRow === 'function') return holder.recordedRow({ kind, table, name, type }, found, recorded);
  const client = requestClientOf(holder);
  if (!client || typeof client.get !== 'function') return found;
  const { set, id, on, type: typeField } = KINDS[kind];
  const res = await client.get(`/${set}(${odataGuid(recorded)})?$select=${id},${on},${typeField}`);
  if (res && res.status === 404) return found;
  if (!ok(res)) throw unanswered(`the ${kind} the last build made for "${name}" could not be read`, res);
  if (lower(res.body && res.body[on]) !== lower(table) || Number(res.body[typeField]) !== type) return found;
  const names = Object.values(await readTexts(client, kind, recorded, 'name')).map(lower);
  return names.includes(lower(name)) ? recorded : found;
}

/** recordedRow of a public view (savedquery querytype 0). */
const recordedView = (holder, { table, name }, found, recorded) => recordedRow(holder, { kind: 'view', table, name, type: 0 }, found || null, recorded);

module.exports = { readTexts, writeText, resendFormXml, createTextWriter, recordedRow, recordedView };
