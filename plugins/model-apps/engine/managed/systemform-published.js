'use strict';

// systemform-published.js - read the saved and the published layer of one systemform row (a form or a dashboard)
// and say whether they differ. A managed form or dashboard owes a publish only while they differ: a saved change
// that is already live needs no publish, and a publish of a row whose layers cannot be read is never guessed at.
//
// The two reads (Dataverse Web API, through a client whose `get(path)` answers { status, body } and does not throw
// on a non-2xx status, like host/sdk-http-client.js):
//   saved      GET /systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,description,formxml
//   published  GET /systemforms(<id>)?$select=formid,name,description,formxml
// RetrieveUnpublished answers the row as last saved. The plain content read is used as the publication-side projection.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
// A type-0 dashboard, live-verified on 9.2.26102.148 and 9.2.26115.1: its Web API create publishes its identity and token
// at once (both reads answer the same token, so no 404 follows a create). Its captions on 9.2.26102.148 too; on 9.2.26115.1
// the plain read answered every caption blank for a period after the create, at an unchanged token, and filled them later
// with nothing published - so a created dashboard can differ here for a while (host/dashboard-plain-publication.js settles
// it). After a saved-only edit the plain read answers the OLD content and its unmoved token; a publish naming the
// dashboard copies the saved layer, while an app's publish moves its token and copies non-label FormXML only.
// The `never-published` classification below stays for a row that reaches the service another way.

const { normalizeGuid, intentSha256 } = require('../contract/declared-reconcile.js');
const { normalizeLanguageCode } = require('../contract/app-spec.js');
const { comparableSavedFormXml, dashboardXmlIn, captionLanguages, carriesOtherLanguage, agreeWhereBothAnswer, answersWithout } = require('./formxml-layers.js');

const SELECT = '$select=formid,name,description,formxml';
// The root fields a dashboard's support and identity depend on: its systemform `type` (0 a Standard dashboard, 10 an
// interactive one) and its `objecttypecode` ("none" for a global dashboard, a table's logical name otherwise). Read in
// the SAME GET as the content when the caller asks for them, so content and root are one observation.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform
const ROOT_SELECT = `${SELECT},type,objecttypecode`;
// Dataverse "Object does not exist" (ObjectDoesNotExist), the code a 404 for a missing row carries.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
const NOT_FOUND = '0x80040217';
const UNVERIFIED = 'managed-publication-unverified';

function unverified(message, cause) {
  return Object.assign(new Error(message), { code: UNVERIFIED, ...(cause ? { cause } : {}) });
}

function parsed(body) {
  if (body && typeof body === 'object') return body;
  if (typeof body !== 'string' || !body.trim()) return null;
  try { return JSON.parse(body); } catch { return null; }
}

// The OData error envelope is { "error": { "code", "message" } }; some surfaces capitalize it as "Error".
function errorCode(body) {
  const b = parsed(body);
  const err = b && (b.error || b.Error);
  return err && typeof err.code === 'string' ? err.code.toLowerCase() : null;
}

const ok = (res) => !!res && Number.isInteger(res.status) && res.status >= 200 && res.status < 300;

// A row counts only when it is the row asked for and carries the compared fields as strings. `description` is
// optional on a systemform and may be missing or null; name and formxml may not.
//
// With `rootFields`, the row also carries its `type` and `objecttypecode`. `type` is an OData Int32 option set, e.g.
// "type": 0, but a client that echoes what the SDK sent may hold the string "0"; it must be a whole number either way.
// `objecttypecode` is a logical name, e.g. "objecttypecode": "none"; a row may hold it null, which reads as global.
//
// With `tablet`, the row also carries `istabletenabled`, a Boolean read as it is (anything else is null); it is read for
// the caller and is not compared between the layers.
function rowOf(res, id, layer, rootFields = false, tablet = false) {
  const row = parsed(res.body);
  if (!row || typeof row !== 'object') throw unverified(`the ${layer} systemform ${id} answered no row`);
  if (normalizeGuid(row.formid) !== id) throw unverified(`the ${layer} systemform read answered another row than ${id}`);
  if (typeof row.name !== 'string' || typeof row.formxml !== 'string') throw unverified(`the ${layer} systemform ${id} answered no name or form XML`);
  if (row.description !== undefined && row.description !== null && typeof row.description !== 'string') throw unverified(`the ${layer} systemform ${id} answered a description that is not text`);
  const out = { formid: id, name: row.name, description: row.description == null ? null : row.description, formxml: row.formxml, ...(tablet ? { istabletenabled: typeof row.istabletenabled === 'boolean' ? row.istabletenabled : null } : {}) };
  if (!rootFields) return out;
  const type = typeof row.type === 'string' && /^\d+$/.test(row.type) ? Number(row.type) : row.type;
  if (!Number.isInteger(type)) throw unverified(`the ${layer} systemform ${id} answered no form type`);
  if (row.objecttypecode !== undefined && row.objecttypecode !== null && typeof row.objecttypecode !== 'string') throw unverified(`the ${layer} systemform ${id} answered a table that is not a logical name`);
  return { ...out, type, objecttypecode: row.objecttypecode == null ? null : row.objecttypecode };
}

async function get(client, path, id, layer) {
  try {
    return await client.get(path);
  } catch (e) {
    throw unverified(`the ${layer} systemform ${id} could not be read (${e.code || e.message})`, e);
  }
}

async function readSaved(client, rawId, rootFields, tablet) {
  const id = normalizeGuid(rawId);
  if (!id) throw unverified(`"${rawId}" is not a systemform id`);
  if (!client || typeof client.get !== 'function') throw unverified('no client to read the systemform with');
  const select = `${rootFields ? ROOT_SELECT : SELECT}${tablet ? ',istabletenabled' : ''}`;
  const savedRes = await get(client, `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?${select}`, id, 'saved');
  if (!ok(savedRes)) throw unverified(`the saved systemform ${id} could not be read (status ${savedRes && savedRes.status})`);
  return { id, select, saved: rowOf(savedRes, id, 'saved', rootFields, tablet) };
}

/**
 * The saved layer of systemform `id` alone, read as readSystemFormPublication reads it (the same GET, the same row), for a caller
 * that must judge the saved content whatever the published layer answers. Throws `managed-publication-unverified` as that does.
 */
async function readSystemFormSaved(client, rawId, { rootFields = false, tablet = false } = {}) {
  return (await readSaved(client, rawId, rootFields, tablet)).saved;
}

/**
 * Read both layers of systemform `id` and compare name, description and formxml - and, with `{ rootFields: true }`,
 * also `type` and `objecttypecode`, read in the same GET of each layer (ROOT_SELECT).
 * Answers { state: 'equal' | 'differs' | 'never-published', saved, published, savedCompared } (`never-published` is
 * the classification for a plain read with 404 and Dataverse's not-found code). Throws `managed-publication-unverified`
 * for other failures, which are not evidence that the layers are equal or that they differ.
 *
 * `saved` and `published` are the rows as read. What is compared is `savedCompared` - the saved row with the captions
 * of its formxml that the published read cannot carry set aside (engine/managed/formxml-layers.js, comparableSavedFormXml) - with
 * `published` as read. In an organization with a second language provisioned, the saved read carries that language's
 * captions on some labels and the published read carries none, so compared as text no publish could ever be confirmed.
 * NOT COMPARED: a caption in a language the published read does not return and that is not on every label of the saved
 * form (a translation); everything else, a caption in any language the published read returns included, is compared
 * byte for byte. A managed group's publication hash is taken of `savedCompared` (systemFormLayerSha256), so the layer
 * readers below and every caller that records a desired hash compare like with like; in an organization of one
 * language `savedCompared` is the saved row's content unchanged, and so is every hash. `savedCompared` is the
 * publication view only - it decides whether a publish is live, and no certification or binding of content uses it: a
 * declared dashboard's proof that its saved row holds what the build sent reads `saved`, every caption in every
 * language, or a caption with text someone typed in such a language would be certified as the build's
 * (dashboard-reconcile.js proveDashboard).
 */
async function readSystemFormPublication(client, rawId, { rootFields = false, tablet = false } = {}) {
  const { id, select, saved } = await readSaved(client, rawId, rootFields, tablet);
  const pubRes = await get(client, `/systemforms(${id})?${select}`, id, 'published');
  if (pubRes && pubRes.status === 404 && errorCode(pubRes.body) === NOT_FOUND) {
    return { state: 'never-published', saved, published: null, savedCompared: { ...saved, formxml: comparableSavedFormXml(saved.formxml, null) } };
  }
  if (!ok(pubRes)) throw unverified(`the published systemform ${id} could not be read (status ${pubRes && pubRes.status})`);
  const published = rowOf(pubRes, id, 'published', rootFields, tablet);
  const savedCompared = { ...saved, formxml: comparableSavedFormXml(saved.formxml, published.formxml) };
  const same = savedCompared.name === published.name && savedCompared.description === published.description &&
    (!rootFields || (savedCompared.type === published.type && savedCompared.objecttypecode === published.objecttypecode));
  if (same && savedCompared.formxml === published.formxml) return { state: 'equal', saved, published, savedCompared };
  return { state: 'differs', saved, published, savedCompared, ...(same && agreeWhereBothAnswer(saved.formxml, published.formxml) ? { captionsUnseen: true } : {}) };
}

/**
 * The hash a managed form's publication is recorded by (its `publication.desiredSha256`) and its layers are compared by:
 * the SHA-256 of the canonical JSON of the compared fields of one layer, `{ name, description, formxml }`.
 * An omitted or null description hashes as null, as rowOf reads it: canonical JSON drops an undefined key, so a feature
 * that hashes its own row without a description would otherwise record a hash no read of that row ever answers, and
 * its debt could never be paid. Empty text stays distinct from null.
 */
function systemFormLayerSha256(layer) {
  return intentSha256({ name: layer.name, description: layer.description == null ? null : layer.description, formxml: layer.formxml });
}

/**
 * The layer hash of a systemform whose root fields are part of what it is - a dashboard: systemFormLayerSha256's fields
 * plus `type` and `objecttypecode`, as read with `{ rootFields: true }`. A change of the row's type or table between
 * the proof and the publish then changes the saved hash, so it is never published under a desired hash taken before.
 */
function systemFormRootLayerSha256(layer) {
  return intentSha256({
    name: layer.name, description: layer.description == null ? null : layer.description, formxml: layer.formxml,
    type: layer.type, objecttypecode: layer.objecttypecode == null ? null : layer.objecttypecode,
  });
}

// What a never-published row's published layer reads as: a hash no layer has, so it equals no desired or saved hash.
const NEVER_PUBLISHED_SHA256 = intentSha256({ neverPublished: true });

// The most cells a caption diagnostic names (form-caption-diagnostics.js MAX_CAPTION_DIFFERENCES), repeated here so
// that the check of its answer does not depend on the module it checks.
const CAPTION_DIFFERENCES_MAX = 8;

// A caption diagnostic answer as plain data, copied field by field, or null for anything else: one to
// CAPTION_DIFFERENCES_MAX entries, each a normalized GUID cell id and a whole-number language code, no pair twice, and a
// non-negative whole omitted count. Nothing of the answer is spread or kept by reference.
function usableCaptionDifferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { entries, omittedCount } = value;
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > CAPTION_DIFFERENCES_MAX) return null;
  if (!Number.isSafeInteger(omittedCount) || omittedCount < 0) return null;
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    if (!e || typeof e !== 'object') return null;
    const cellId = e.cellId;
    const languageCode = e.languageCode;
    if (typeof cellId !== 'string' || normalizeGuid(cellId) !== cellId) return null;
    if (!Number.isSafeInteger(languageCode) || languageCode < 1000 || languageCode > 99999) return null;
    const k = `${cellId}\u0000${languageCode}`;
    if (seen.has(k)) return null;
    seen.add(k);
    out.push({ cellId, languageCode });
  }
  return { entries: out, omittedCount };
}

// The caption diagnostic of an ADOPTED managed form whose layers differ (form-caption-diagnostics.js), or null. A form
// the build created is not diagnosed: its captions are the build's own. Only XML text is passed to the helper.
function adoptedFormCaptionDifferences(group, read) {
  if (read.state !== 'differs' || !read.published) return null;
  const root = group && group.root;
  const records = group && Array.isArray(group.records) ? group.records : [];
  const rootRecord = root ? records.find((r) => r && r.kind === root.kind && r.key === root.key) : null;
  if (!rootRecord || rootRecord.origin !== 'adopted') return null;
  const { cellCaptionDifferences } = require('./caption-diagnostics.js');
  return usableCaptionDifferences(cellCaptionDifferences(String(read.savedCompared.formxml), String(read.published.formxml)));
}

/**
 * The two layers of a form (readSystemFormPublication's answer) as the hashes its publication is recorded and confirmed by. What a form owes (`recorded`) is the hash
 * of its saved row as read, which one account is answered alike from read to read; `savedCompared`, which an earlier release recorded, goes by the languages the
 * published read carries just then. The published one is the same hash when the two reads agree in every language both answer.
 */
function formLayerHashes(r, recorded) {
  const compared = systemFormLayerSha256(r.savedCompared);
  const whole = systemFormLayerSha256(r.saved);
  const savedSha256 = recorded === whole ? whole : compared;
  const publishedSha256 = !r.published ? NEVER_PUBLISHED_SHA256 : r.state === 'equal' || r.captionsUnseen ? savedSha256 : systemFormLayerSha256(r.published);
  return { savedSha256, publishedSha256, ...(r.captionsUnseen ? { captionsUnseen: true } : {}) };
}

/**
 * What the publication of a form that owes nothing records of its saved row: the hash of that row as read, once it is shown to be live, so that a later read which
 * says nothing of a caption (`captionsUnseen`) still tells this row from one somebody changed since. `known`: what it records so far, which such a read leaves as it is.
 * A row whose layers are seen to differ keeps what was live before it, or a hash no row has, however many languages this read answered: the next one may answer
 * another. Undefined where nothing is recorded and nothing can or has to be: no caption shows whether the row is live, or both layers answered one language, alike.
 */
function liveSavedSha256(r, known) {
  if (r.captionsUnseen) return known || undefined;
  if (r.state !== 'equal') return known || NEVER_PUBLISHED_SHA256;
  return known || new Set([...captionLanguages(r.saved.formxml), ...captionLanguages(r.published.formxml)]).size > 1 ? systemFormLayerSha256(r.saved) : undefined;
}

/**
 * Whether `recorded`, of a form that owes nothing, is what an earlier release left: nothing, or the hash of the saved row as its published read compared it just then
 * (comparableSavedFormXml), which leaves out every language that read did not carry. A later release records the whole row. While the published read has no language in
 * common with the saved one, such a record shows neither that the row is live nor that somebody changed it. Which languages that read carried is not recorded, so each
 * choice of the saved row's own is tried; a record none of them gives is of another row.
 */
function recordedByEarlierRelease(saved, recorded) {
  if (!recorded) return true;
  const languages = [...captionLanguages(saved.formxml)].slice(0, 6);
  for (let choice = 0; choice < 2 ** languages.length; choice += 1) {
    const read = languages.filter((lcid, at) => choice & (1 << at)).map((lcid) => `<label description="" languagecode="${lcid}" />`).join('');
    if (systemFormLayerSha256({ ...saved, formxml: comparableSavedFormXml(saved.formxml, `<form><labels>${read}</labels></form>`) }) === recorded) return true;
  }
  return false;
}

/**
 * The layer reader of a managed systemform group (engine/managed/layer-readers.js): both layers of the group's root row, as
 * { savedSha256, publishedSha256 } hashed by formLayerHashes; `captionsUnseen` when they agree only because captions answered in no common
 * language say nothing: then no publish is taken for done that was not seen to be answered. Of a form that owes nothing it also says, for publishManagedScope,
 * `rowSha256`, the saved row as read, with `unrecorded` where nothing says whether that row is live (recordedByEarlierRelease), or `liveSha256`, what its record is
 * brought up to where both layers are seen alike. Throws `managed-publication-unverified` as
 * readSystemFormPublication does.
 *
 * For an adopted form whose layers differ, the answer may also carry `captionDifferences` ({ entries: [{ cellId,
 * languageCode }], omittedCount }): the cells whose caption reads differently in the two layers, for the message of a
 * stop. It is a diagnostic, never a proof: no caller decides anything by it, and nothing writes it to the store. It is
 * computed only AFTER the two hashes, in its own guard: a helper that throws, is missing or answers anything unusable
 * leaves the answer exactly the two hashes, so a diagnostic can never change a hash, a read failure or a stop.
 */
async function readSystemFormLayers(client, group) {
  const r = await readSystemFormPublication(client, group && group.root && group.root.id);
  const { state, desiredSha256: recorded } = group.publication || {};
  const out = formLayerHashes(r, recorded);
  if (state === 'not-needed' || state === 'confirmed') {
    const rowSha256 = systemFormLayerSha256(r.saved);
    if (r.captionsUnseen && recorded !== rowSha256) Object.assign(out, { rowSha256, savedSha256: rowSha256, publishedSha256: rowSha256, unrecorded: recordedByEarlierRelease(r.saved, recorded) });
    // In one language the hash a confirmed publish left stays as it is, as it always did: only a record made of what was read follows the row.
    else if (r.state === 'equal' && recorded !== rowSha256 && liveSavedSha256(r, state === 'confirmed' ? null : recorded)) out.liveSha256 = rowSha256;
  }
  try {
    const captionDifferences = adoptedFormCaptionDifferences(group, r);
    if (captionDifferences) out.captionDifferences = captionDifferences;
  } catch {
    // A diagnostic only: its failure is dropped whole, and the answer stays the two hashes.
  }
  return out;
}

/** The language the proof of a committed dashboard group says it was made in (`dashboard-v1;1031`), or null when it says none: an earlier release made it. */
const dashboardProofLanguage = (group) => normalizeLanguageCode((/^dashboard-v1;(\d+)$/.exec((group && group.proofSchema) || '') || [])[1]);

/**
 * The two layers of a dashboard (readSystemFormPublication's answer, root fields read) as the hashes its publication is recorded and confirmed by:
 * { savedSha256, publishedSha256 }. `lcid` is the language of its proof: both layers are then compared in it (formxml-layers.js dashboardXmlIn), and
 * the captions in other languages with text of a tab or section go by the rule of `savedCompared`. With null, a proof of an earlier release,
 * `savedCompared` and `published` are hashed as they are, as that release does. The two agree where no caption is in another language.
 */
function dashboardLayerHashes({ saved, savedCompared, published }, lcid) {
  const live = published && lcid ? { ...published, formxml: dashboardXmlIn(published.formxml, lcid) } : published;
  const own = lcid ? { ...saved, formxml: comparableSavedFormXml(dashboardXmlIn(saved.formxml, lcid), live && live.formxml) } : savedCompared;
  const savedSha256 = systemFormRootLayerSha256(own);
  const publishedSha256 = live ? systemFormRootLayerSha256(live) : NEVER_PUBLISHED_SHA256;
  // Captions answered in no language of both reads say nothing (agreeWhereBothAnswer), and then the rest of the row decides.
  const unseen = lcid && live && savedSha256 !== publishedSha256 && agreeWhereBothAnswer(own.formxml, live.formxml, true) && systemFormRootLayerSha256({ ...live, formxml: own.formxml }) === savedSha256;
  return unseen ? { savedSha256, publishedSha256: savedSha256, captionsUnseen: true } : { savedSha256, publishedSha256 };
}

/** Whether a layer of a dashboard holds captions `lcid` alone does not show. Then the hashes of dashboardLayerHashes do not say everything that is saved. */
const dashboardInSeveralLanguages = ({ saved, published }, lcid) => [saved, published].some((layer) => layer && carriesOtherLanguage(layer.formxml, lcid));

/**
 * The languages a saved dashboard has text in that the comparison of an earlier release's proof (`savedCompared`) says nothing of: the published read carries no
 * caption in them, as the account is not shown them or nothing was published in them; never published, the ones that comparison leaves out. While there is one,
 * that release's hash can match a saved row somebody changed since.
 */
function dashboardUncomparedLanguages({ saved, savedCompared, published }) {
  const compared = captionLanguages((published || savedCompared).formxml);
  return [...captionLanguages(saved.formxml, true)].filter((lcid) => !compared.has(lcid));
}

/**
 * The layer reader of a managed dashboard group: readSystemFormLayers with the root fields read and hashed too
 * (dashboardLayerHashes), the hash a dashboard group records as its `publication.desiredSha256`.
 *
 * Those hashes say whether a publish is live, in the language of the proof. A publish ships every caption that is saved, so for a dashboard with captions in
 * other languages too the answer also says of its WHOLE content, every language and a tile's every caption included:
 *   savedAsProved   the saved row is the one the group's proof was made of (`proof.savedSha256`): nobody changed anything since, a translation included;
 *   whollyPublished both layers agree in every language the published read carries (`state`, as an earlier release compares them), or in every one both answer;
 *   captionsUnseen  a tile's caption in the language of the build is not shown to this account, or the layers agree only where both answer: nothing is then
 *                   taken for published that this account did not see answered.
 * publishManagedScope sends nothing over a saved row that is neither, and takes a debt for paid without a send only when the second holds.
 * Of an earlier release's proof, which names no language, the hashes say all that is saved only where no language is left out of them
 * (dashboardUncomparedLanguages). Where one is, the saved row is not shown to be what is owed.
 */
const tileCells = (group) => new Set(Object.values((group.consumerState && group.consumerState.tiles) || {}).map((t) => String(t.cell)));
async function readSystemFormRootLayers(client, group) {
  const lcid = dashboardProofLanguage(group);
  const r = await readSystemFormPublication(client, group && group.root && group.root.id, { rootFields: true });
  const hashes = dashboardLayerHashes(r, lcid);
  if (lcid === null) return dashboardInSeveralLanguages(r, 1033) && dashboardUncomparedLanguages(r).length ? { ...hashes, savedAsProved: false } : hashes;
  if (!dashboardInSeveralLanguages(r, lcid)) return hashes;
  return { ...hashes, savedAsProved: systemFormRootLayerSha256(r.saved) === (group.proof && group.proof.savedSha256), whollyPublished: r.state === 'equal' || r.captionsUnseen === true, ...(hashes.captionsUnseen || r.captionsUnseen || answersWithout(r.saved.formxml, tileCells(group), lcid) ? { captionsUnseen: true } : {}) };
}

/**
 * Is systemform `id` there at all, in either layer? For resuming a create under its stable id (runManagedFeature's
 * `resumeCreate`): answers 'absent' only when BOTH reads answer 404 with the Dataverse "object does not exist" code
 * (0x80040217), and 'present' when either layer answers the row itself. Every other answer - another status or
 * error code, another row, a read that throws - is `managed-publication-unverified`: a create is never resent on a
 * read that did not show the row missing from both layers.
 *   saved      GET /systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,description,formxml
 *   published  GET /systemforms(<id>)?$select=formid,name,description,formxml
 */
async function readSystemFormRootPresence(client, rawId) {
  const id = normalizeGuid(rawId);
  if (!id) throw unverified(`"${rawId}" is not a systemform id`);
  if (!client || typeof client.get !== 'function') throw unverified('no client to read the systemform with');
  const seen = [];
  for (const [layer, p] of [['saved', `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?${SELECT}`], ['published', `/systemforms(${id})?${SELECT}`]]) {
    const res = await get(client, p, id, layer);
    if (res && res.status === 404 && errorCode(res.body) === NOT_FOUND) { seen.push(false); continue; }
    if (!ok(res)) throw unverified(`the ${layer} systemform ${id} could not be read (status ${res && res.status})`);
    rowOf(res, id, layer);
    seen.push(true);
  }
  return seen.some(Boolean) ? 'present' : 'absent';
}

/** The hash of a dashboard's whole saved row, as the build's proof holds it (`proof.savedSha256`). */
const savedSystemFormSha256 = async (client, rawId) => systemFormRootLayerSha256(await readSystemFormSaved(client, rawId, { rootFields: true }));

module.exports = {
  readSystemFormPublication, readSystemFormSaved, savedSystemFormSha256, readSystemFormLayers, formLayerHashes, liveSavedSha256, readSystemFormRootLayers, readSystemFormRootPresence,
  dashboardProofLanguage, dashboardLayerHashes, dashboardInSeveralLanguages, dashboardUncomparedLanguages, systemFormLayerSha256, systemFormRootLayerSha256, NEVER_PUBLISHED_SHA256, UNVERIFIED,
};
