'use strict';
// The small pieces every part of the app download (readModelApp, engine/read/model-app.js) shares: the orders it writes pages,
// artifacts and notes in (compareText, so a download is the same on every machine), the metadata path of a table, the read
// concurrency it accepts, how a Dataverse label is read, and the read of rows by id. Pure: each is handed what it reads.
const { descriptionFromDataverse } = require('../features/app/hydrate-spec.js');
const { normalizeLanguageCode, isLocalizedLabelMap } = require('../contract/app-spec.js');
const { compareText } = require('../contract/compare-text.js');
const { lazyFunctions, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them
const { odataGuid, [PREPARE]: loadGuid } = lazyFunctions(() => require('../contract/odata-guid.js'));

// How a download orders every list it writes. Dataverse promises no order for a query that has no `$orderby`, and a directory
// listing (`fs.readdirSync`) is in the file system's order - name order on NTFS, hash order on ext4 - so a list written in the
// order it arrived made two downloads of one app differ only in order. Every list is ordered with `compareText`
// (contract/compare-text.js): by code units, never by the host's locale, so the order is a function of the strings alone and is the
// same on every machine. The ORDER a list is written in decides nothing else: in particular no page key (see assignPageKeys).

// Pages, as they are written: by name, then by id. The name is the page's own - what the maker called it, which a second download
// of the app reads the same - so the order does not hang on ids, which differ between environments. Two pages that share a name are
// told apart by id, the only thing that does. This is the order of `pages[]` and of what is reported about pages; the keys are
// minted in another (comparePageIds).
function comparePages(a, b) {
  return compareText(a && a.name, b && b.name) || compareText(a && a.pageId, b && b.pageId);
}

// Pages by id alone: the order NEW pages are minted keys in (assignPageKeys). A page's id is its own and never changes, while its
// name can be changed in Maker, can make the same slug as another page's, and sorts into another place under another comparison -
// a key decided by that order moves with it. By id it is also the order a file system that lists names in order (NTFS, HFS+: the
// folders are named by GUID) gave the page folders, which is the order earlier releases minted in: a spec they wrote, and that was
// deployed to another environment, keeps the keys it was built with.
function comparePageIds(a, b) {
  return compareText(a && a.pageId, b && b.pageId);
}

// A deployed artifact the download inventories ({ id, name, entity }): by table, then name, then id.
function compareArtifacts(a, b) {
  return compareText(a && a.entity, b && b.entity) || compareText(a && a.name, b && b.name) || compareText(a && a.id, b && b.id);
}

// An app-membership note ({ kind, table?, id?, name?, reason }): by what it is about, then by what it says.
function compareNotes(a, b) {
  for (const key of ['kind', 'table', 'id', 'name', 'reason']) {
    const order = compareText(a && a[key], b && b[key]);
    if (order) return order;
  }
  return 0;
}

async function rowsByIds(sdk, set, idField, ids, select, mapRow) {
  const out = [];
  const clean = [...new Set((ids || []).filter((id) => id != null && id !== '').map(odataGuid))];
  for (let i = 0; i < clean.length; i += 20) {
    const filter = clean.slice(i, i + 20).map((id) => `${idField} eq ${odataGuid(id)}`).join(' or ');
    const rows = await familiesOf(sdk).records.queryRecords(set, { select, filter, paginate: true });
    for (const r of rows || []) out.push(mapRow(r));
  }
  return out;
}

function metadataEntityPath(logical) {
  return `EntityDefinitions(LogicalName='${String(logical).replace(/'/g, "''")}')`;
}

function validatedDownloadConcurrency(concurrency) {
  if (concurrency === undefined) return 4;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`concurrency must be a positive integer (got ${JSON.stringify(concurrency)})`);
  }
  return concurrency;
}

// Reconstruct an App Spec label from a Dataverse Label, preserving EVERY language. AB#6686428.
//
// Shape (see the Label reference linked in hydrate-spec.js):
//   { "LocalizedLabels": [{ "Label": "Baseline", "LanguageCode": 1033 },
//                         { "Label": "L\u00ednea base", "LanguageCode": 3082 }],
//     "UserLocalizedLabel": { "Label": "Baseline", "LanguageCode": 1033 } }
//
// Returns an LCID map when there are genuinely two or more languages. A label in ONE language is a
// plain STRING when that language is `languageCode` - the download's authoring language (the
// `--language-code` flag, else the spec's own pin, else the environment's base language: the language
// a rebuild of this spec resolves, the one the navigation titles are read in) - and a ONE-ENTRY map,
// `{ "3082": "Pedido" }`, when it is another. A plain string is written by a rebuild in the language
// that rebuild resolves, so dropping the LCID of a label held in another language stored Spanish text
// as the English label, in this environment as in any other. Keeping the plain string for the
// authoring language keeps every ordinary download byte-identical (a single-language table's labels
// are all in it) and keeps the spec consistent: every plain label in it is in that one language. A
// caller with no `languageCode` gets the plain string, as before. Returns undefined when there is
// nothing usable, so a caller can fall back to the SDK's flattened `displayName` rather than write an
// empty label.
//
// A rebuild into an environment whose base language is not the authoring language still writes the
// plain labels in ITS language - as it writes the navigation titles - unless the spec pins
// `languageCode` (or the build is given `--language-code`); a one-entry map needs its language
// provisioned there, and the build stops at the start of its data-model phase when it is not.
//
// MEASURED: Dataverse fills the base language in, with the same text, when a label is created or
// updated in another language only, so the one language a label holds alone is the environment's
// base language - the map is written when the authoring language is another (`--language-code`, or
// the spec's pin): `{ "1033": "Note" }` for an English-only column read with `--language-code 3082`.
function labelFromDataverse(value, languageCode) {
  if (!value || typeof value !== 'object') return undefined;
  const rows = Array.isArray(value.LocalizedLabels) ? value.LocalizedLabels : [];
  const usable = rows.filter((l) => l && typeof l.Label === 'string' && l.Label.trim() && Number.isInteger(Number(l.LanguageCode)) && Number(l.LanguageCode) > 0);
  if (!usable.length) return undefined;
  if (usable.length === 1) {
    const only = Number(usable[0].LanguageCode);
    const authoring = normalizeLanguageCode(languageCode);
    return authoring && only !== authoring ? { [String(only)]: usable[0].Label } : usable[0].Label;
  }
  const out = {};
  // NOT sorted, deliberately: V8 orders integer-like object keys ASCENDING regardless of insertion
  // order, so `JSON.stringify` of this map is already deterministic and two downloads of the same
  // table produce byte-identical output. A sort here would look like it earned that guarantee and
  // could never be shown to matter - verified: inserting 3082 then 1033 yields keys ["1033","3082"].
  for (const l of usable) out[String(Number(l.LanguageCode))] = l.Label;
  return out;
}

// The text of a label held in one language, whichever shape it is written in - a plain string, or the one-entry map a label in a language
// other than the authoring one is written as (labelFromDataverse). Any other label - a map of several languages - is returned as it is.
function singleLanguageText(label) {
  if (!isLocalizedLabelMap(label)) return label;
  const values = Object.values(label);
  return values.length === 1 ? values[0] : label;
}

// The App Spec `displayName` for one downloaded column, or undefined when Dataverse has no usable
// label. GUARANTEES a string or an LCID map - never a raw Dataverse Label object, which would emit a
// spec that fails its own validation. See the call site for the live-measured shape that motivated it.
// `languageCode` is the download's authoring language (labelFromDataverse).
function columnDisplayName(a, languageCode) {
  const localized = labelFromDataverse(a && a.DisplayName, languageCode);
  if (localized !== undefined) return localized;
  // The SDK's `fetchEntityMetadata` projection already flattens this one to a string.
  if (typeof (a && a.displayName) === 'string' && a.displayName.trim()) return a.displayName;
  return descriptionFromDataverse(a && a.DisplayName);
}

// Loads the family selector this file takes lazily (and the files its reads reach), ahead of a read's first call, so the read loads nothing
// while it runs: an entry that hands a read out calls it when the read is acquired (engine/support/lazy-functions.js PREPARE).
function prepareReads() { loadFamilies(); loadGuid(); }

module.exports = { comparePages, comparePageIds, compareArtifacts, compareNotes, metadataEntityPath, validatedDownloadConcurrency, labelFromDataverse, singleLanguageText, columnDisplayName, rowsByIds, prepareReads };
