'use strict';
// How the app download turns a table's column metadata into spec columns: the column types it can state, the media and image columns
// with their companions, option sets and global choices, the columns it cannot type (named in a warning), and the capabilities
// (--include-capabilities) a download reads. Tables of fixed members and pure functions over what the SDK answers.
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { descriptionFromDataverse } = require('../features/app/hydrate-spec.js');
const { DEFAULT_MAX_SIZE_KB } = require('../contract/column-types.js');
const { mapLimit } = require('../support/map-limit.js');
const { downloadedChoiceOptions, downloadedColumnFeatures, downloadedTableFlags, readTableFlags } = require('../features/tables/schema-feature-contract.js');
const { readExistingDateBehaviors } = require('../features/tables/date-behavior.js');
const { labelFromDataverse, metadataEntityPath } = require('./download-basics.js');
const { foldPages, foldPage, deferredFold, pagedReader } = require('../managed/later-pages.js');
const { compareText } = require('../contract/compare-text.js');
const { diagnosticText } = require('../contract/token-shapes.js');

// Minimal entity spec (schemaName + primary name column). The build reuses existing tables/columns
// idempotently, so column fidelity isn't required to re-apply an edit.
//
// The primary-name attribute MUST come from real Dataverse metadata. It used to fall back to a
// `<first-segment-of-logical>_name` guess, which is wrong for most out-of-the-box tables - `account`
// became `account_name` (really `name`) and `contact` became `contact_name` (really `fullname`). The
// guess was invisible on custom tables (`co_ticket` -> `co_name`, which happens to be right), so the
// bug only surfaced on an app built from standard tables (ADO 6603392). The SDK's
// fetchEntityMetadata now $selects and returns PrimaryNameAttribute/SchemaName, so consume those.
//
// `primaryAttribute` is REQUIRED by App Spec validation, so this cannot simply omit it when metadata
// is missing - that would emit a spec the user cannot rebuild from at all. Instead the caller treats a
// missing primary name as a hard download failure, which is actionable at the point it happens rather
// than as a confusing validation error later. Returns `null` for `primaryAttribute` so the caller can
// detect and report it.
// Dataverse `AttributeType` -> App Spec column type. Only types the App Spec can actually declare
// are mapped; anything else (Lookup, Owner, State, Status, Uniqueidentifier, Virtual, ...) is a
// column the author never wrote - a Lookup comes from `relationships[]`, and the rest are platform
// plumbing - so it is left out of the hydrated spec entirely.
// See: https://learn.microsoft.com/en-us/dotnet/api/microsoft.xrm.sdk.metadata.attributetypecode
const SPEC_TYPE_FROM_ATTRIBUTE_TYPE = {
  String: 'Text', Memo: 'Memo', Picklist: 'Choice', MultiSelectPicklist: 'MultiChoice',
  Boolean: 'Boolean', Money: 'Money', DateTime: 'DateTime', Integer: 'Integer',
  BigInt: 'BigInt', Decimal: 'Decimal', Double: 'Double', File: 'File', Image: 'Image',
};

// Types whose App Spec declaration REQUIRES detail beyond their type: a Choice/MultiChoice needs
// options[] or a globalChoice reference. A failed typed expand cannot supply either. AutoNumber
// also requires a mask, but is emitted only when the String cast positively supplies one; otherwise
// its surviving String type remains Text and the missing-detail warning explains the loss.
//
// So the column is emitted WITHOUT a type rather than with one that makes the whole spec fail
// validation ("column X: Choice needs options[] or a globalChoice reference") - which is what
// happened the moment types started being carried, live.
//
// This is NOT free, and the cost is surfaced rather than described as harmless. On a rebuild into an
// org that does NOT already have the table, `provisionDataModel` decides create-vs-reuse from org
// DISCOVERY (not from `existing`) and computes buildable columns as `SDK_COLUMN_TYPE[c.type ||
// 'Text']` - so a type-less Choice column is created as TEXT. The now-asymmetric result (Memo, Money
// and DateTime round-trip while Choice quietly degrades) is harder to notice than the old
// everything-is-Text, so the affected columns are warned about by name.
const TYPES_NEEDING_COMPANION_DATA = new Set(['Choice', 'MultiChoice']);

// The two Dataverse attribute CASTS that carry an option set. `Attributes` is a heterogeneous
// collection, so `OptionSet` can only be `$expand`ed through a cast segment - an uncast
// `/Attributes?$expand=OptionSet` is rejected because most attribute types have no such property.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api
//
// `GlobalOptionSet` is deliberately NOT expanded, even though it is the obvious-looking way to tell a
// shared set from a local one. LIVE-MEASURED against a stock org: it is populated for a LOCAL set
// too, echoing that local set's own Name (`account.accountcategorycode` -> IsGlobal:false, yet
// GlobalOptionSet.Name === "account_accountcategorycode"). Keying off its presence, or off its Name,
// would classify every local set as global and emit a `globalChoice` reference to a shared set that
// does not exist - so the rebuild would bind the column to nothing. `OptionSet.IsGlobal` is the only
// honest discriminator, and `OptionSet.Options` is populated for BOTH kinds (confirmed on a
// global-bound column: `contact.mspp_userpreferredlcid` returned all 45 options through `OptionSet`).
const OPTION_SET_CASTS = [
  { cast: 'Microsoft.Dynamics.CRM.PicklistAttributeMetadata', type: 'Choice' },
  { cast: 'Microsoft.Dynamics.CRM.MultiSelectPicklistAttributeMetadata', type: 'MultiChoice' },
];

// Dataverse `AttributeTypeName` -> App Spec type, for the choice types ONLY. This is POSITIVE type
// evidence that does not depend on the option-set read succeeding, and it is why a Choice column now
// survives a failed or empty cast read instead of disappearing.
//
// It exists because `AttributeType` LIES for a multi-select: LIVE-MEASURED, a MultiSelectPicklist
// reports `AttributeType: "Virtual"` - indistinguishable from the synthetic `<column>name` shadows -
// and only `AttributeTypeName: "MultiSelectPicklistType"` identifies it. Relying on cast membership
// instead meant an unusable option label, a 503, or even a 200 with an empty `value[]` silently
// DELETED a real MultiChoice column from the spec, which is the loss this whole change exists to end.
// `AttributeTypeName` is a base `AttributeMetadata` property, so selecting it is safe on every
// supported Web API version.
const SPEC_TYPE_FROM_ATTRIBUTE_TYPE_NAME = { PicklistType: 'Choice', MultiSelectPicklistType: 'MultiChoice' };

// The App Spec type an attribute can be proven to have WITHOUT a successful option-set read.
function choiceTypeFromTypeName(a) {
  const name = a && a.AttributeTypeName && a.AttributeTypeName.Value;
  return name ? SPEC_TYPE_FROM_ATTRIBUTE_TYPE_NAME[name] : undefined;
}

// File and Image columns. Like a MultiSelectPicklist, both report `AttributeType: "Virtual"` - the vendored SDK creates them as
//   { "@odata.type": "Microsoft.Dynamics.CRM.FileAttributeMetadata",  "AttributeType": "Virtual", "AttributeTypeName": { "Value": "FileType" },  "MaxSizeInKB": 1024 }
//   { "@odata.type": "Microsoft.Dynamics.CRM.ImageAttributeMetadata", "AttributeType": "Virtual", "AttributeTypeName": { "Value": "ImageType" }, "IsPrimaryImage": false, "MaxSizeInKB": 10240 }
// - so the `File` / `Image` keys of SPEC_TYPE_FROM_ATTRIBUTE_TYPE were never hit, and every download left both out without a
// word: a downloaded-then-rebuilt app lost them. The type NAME is what identifies them (Microsoft Learn finds image columns the same
// way: AttributeTypeName equals ImageType), and it is what tells them from the platform's virtual companions of other columns,
// which are `VirtualType` and name the column they belong to:
//   { "LogicalName": "contoso_priorityname", "AttributeType": "Virtual", "AttributeTypeName": { "Value": "VirtualType" }, "AttributeOf": "contoso_priority" }
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/image-attributes#retrieve-image-column-definitions
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/file-attributes
const SPEC_TYPE_FROM_MEDIA_TYPE_NAME = { FileType: 'File', ImageType: 'Image' };

// An attribute's type NAME, from either place a download has it: the attribute read readEntityWithDescriptions merges in
// (`AttributeTypeName: { "Value": "FileType" }`), else the SDK's own projection of the table (`attributeTypeName: "FileType"`, ''
// when the platform sent none). The second keeps a File or Image column identifiable when the first read failed, which would
// otherwise drop both again.
function attributeTypeNameOf(a) {
  const merged = a && a.AttributeTypeName && a.AttributeTypeName.Value;
  if (typeof merged === 'string' && merged) return merged;
  return a && typeof a.attributeTypeName === 'string' && a.attributeTypeName ? a.attributeTypeName : undefined;
}

// 'File' or 'Image' for a column of one of the two types, else undefined. `Object.hasOwn`, because the name is the platform's
// text and must never resolve to something the map inherits.
function mediaTypeFromTypeName(a) {
  const name = attributeTypeNameOf(a);
  return name && Object.hasOwn(SPEC_TYPE_FROM_MEDIA_TYPE_NAME, name) ? SPEC_TYPE_FROM_MEDIA_TYPE_NAME[name] : undefined;
}

// What a maker did not author and a build never creates, left out by NAME as a system column is:
//   - the table's own primary image, `entityimage` - the platform's, made with the table's image option, not an Image column a
//     maker added - with its companions (the `*id`, `*_timestamp` and `*_url` the platform makes beside every image column);
//   - the companions of each File or Image column the download keeps: `<file>_name` beside a File column, and `<image>id`,
//     `<image>_timestamp` and `<image>_url` beside an Image column. The platform makes them WITH the column (none appears in the
//     designer). LIVE-MEASURED, `<file>_name` is `AttributeOf` the File column and `_timestamp` / `_url` are `AttributeOf`
//     `<image>id`, which the shadow rule in entityFromMetadata reads; but `<image>id` itself is a custom Uniqueidentifier that is
//     `AttributeOf` nothing and not logical (the Image column is `AttributeOf` IT), so no shadow rule sees it. Naming them here keeps
//     `<image>id` out (its type would as well: see the AttributeOf rule in entityFromMetadata), and every one of them when that read
//     failed. Kept in, a rebuild into a fresh environment would create them as Text and BigInt columns of their own, under the very
//     names the platform makes for the File or Image column itself.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/image-column-data#primary-images
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/file-column-data
const TABLE_IMAGE_COLUMNS = new Set(['entityimage', 'entityimage_url', 'entityimage_timestamp', 'entityimageid']);
const MEDIA_COMPANION_SUFFIXES = { File: ['_name'], Image: ['id', '_timestamp', '_url'] };

function attributeLogicalName(a) {
  return String((a && (a.logicalName || a.LogicalName || a.schemaName || a.SchemaName)) || '').toLowerCase();
}

// The lower-cased names of the companions of every File and Image column among `attrs` (see above).
function mediaCompanionNames(attrs) {
  const out = new Set();
  for (const a of attrs || []) {
    const type = mediaTypeFromTypeName(a);
    const name = attributeLogicalName(a);
    if (!type || !name) continue;
    for (const suffix of MEDIA_COMPANION_SUFFIXES[type]) out.add(`${name}${suffix}`);
  }
  return out;
}

// The size a File or Image column comes back with, when one is worth writing: the size the column was made with, unless it is the
// one a rebuild of a spec WITHOUT `maxSizeKb` gives it (DEFAULT_MAX_SIZE_KB, the build's own) - so a column authored without a size
// downloads as it was authored, and one made in Maker (32768 KB for a File column there) or with another size keeps it. Plus, for
// an image, `isPrimaryImage: true` when the platform reports the column as the table's primary image. The platform makes a table's
// FIRST Image column its primary image whatever the create sent (LIVE-MEASURED: a build sending `false` read back `true`; Microsoft
// Learn, image-attributes: "If there's only one image column for a table, this value is set by default"), so a spec whose one Image
// column sets no flag downloads with it: written all the same, as it is what the environment holds, and a rebuild sends nothing for
// a column that exists. `false` is what a build sends for a spec without the flag, so it is never written.
function mediaColumnFields(a, type) {
  const out = {};
  const size = a && a.MaxSizeInKB;
  if (usableMediaSize(size) && size !== DEFAULT_MAX_SIZE_KB) out.maxSizeKb = size;
  if (type === 'Image' && a && a.IsPrimaryImage === true) out.isPrimaryImage = true;
  return out;
}

// `MaxSizeInKB` is an Int32 the platform always fills for a File or Image column, so anything but a positive whole number is not a
// size this download can write - it is reported as missing (missingMediaDetail) rather than guessed.
function usableMediaSize(size) {
  return Number.isInteger(size) && size > 0;
}

// What an ANSWERED read of a File or Image column's cast did not give it: 'size', and for an image 'primary' - its row was not in the
// answer, or held a value that cannot be used (a size that is not a positive whole number, a flag that is not true or false). Checked
// against the columns a download writes, so an answer read while the table changes - a column added after the attribute read, say -
// is said rather than taken for a column at the build's default. [] when the read did not answer: a failed read is reported as
// such (mediaReadFailures), and no read is made for a column typed without a type name.
function missingMediaDetail(meta, a, type) {
  if (!(meta && meta.mediaReadsAnswered && meta.mediaReadsAnswered[type] === true)) return [];
  const missing = [];
  if (!usableMediaSize(a && a.MaxSizeInKB)) missing.push('size');
  if (type === 'Image' && typeof (a && a.IsPrimaryImage) !== 'boolean') missing.push('primary');
  return missing;
}

// One downloaded option set, or null when it carries nothing this spec can declare. Shape:
//   { name: 'new_ticket_new_status', isGlobal: false, options: [<Dataverse Label>, ...] }
//
// The RAW Label is kept rather than a flattened string because the same option has to be emitted TWO
// different ways depending on where it lands: an inline `columns[].options[]` may be a localized LCID
// map, while a `globalChoices[]` option may NOT be (validateAppSpec rejects it, because Dataverse
// stores only the base language for a shared set and reports nothing when it drops the rest).
// Deriving both from one source keeps them from drifting.
//
// Option ORDER is preserved exactly as Dataverse returned it and is NOT sorted by `Value`. Dataverse
// returns options in their DISPLAY order, and the App Spec assigns `value = 100000000 + index` - so
// the array order is what a rebuild reproduces on screen. Sorting by Value would silently reorder the
// picker for any set whose author arranged it by hand.
function optionSetFromRow(row) {
  const os = row && row.OptionSet;
  if (!os || !Array.isArray(os.Options) || !os.Options.length) return null;
  const name = typeof os.Name === 'string' && os.Name.trim() ? os.Name : null;
  const labels = os.Options.map((o) => o && o.Label);
  // EVERY option must yield a usable label. A partially readable set cannot be emitted: dropping the
  // unreadable ones would shift every later option's index, and therefore its value, so a rebuild
  // would silently re-point existing data. Refusing to type the column is the honest outcome, and it
  // falls through to the untyped warning that already exists for exactly this case.
  if (labels.some((l) => descriptionFromDataverse(l) === undefined)) return null;
  const displayName = descriptionFromDataverse(os.DisplayName);
  // `values` keeps each option's number beside its label (downloadedChoiceOptions): a set numbered other than 100000000 + index
  // is written as explicit `{ value, label }` options, so a rebuild keeps the numbers its data and filters use.
  return { ...(name ? { name } : {}), ...(displayName !== undefined ? { displayName } : {}), isGlobal: os.IsGlobal === true, options: labels, values: os.Options.map((o) => o && o.Value) };
}

// Inline Choice options and alternate-key display names can preserve LCID maps, unlike a
// `globalChoices[]` option, which must be a plain string.
// `labelFromDataverse` reads only `LocalizedLabels`, so a Label carrying just
// a `UserLocalizedLabel` falls back to the single-string unwrap rather than emitting `undefined`,
// which would fail validation with "options[i] must be a non-empty string".
// `languageCode` is the download's authoring language (labelFromDataverse).
function localizedSpecLabel(label, languageCode) {
  const localized = labelFromDataverse(label, languageCode);
  return localized !== undefined ? localized : descriptionFromDataverse(label);
}

// Read the option sets for every Choice / MultiChoice column on one table, keyed by lower-cased
// attribute logical name. THROWS on a failed read so the caller records WHY, rather than silently
// emitting a spec whose Choice columns degraded to Text.
async function readOptionSets(sdk, logical, names = null) {
  const byLogical = new Map();
  let failed = null;
  let partial = null;
  for (const { cast, type } of OPTION_SET_CASTS) {
    const url = `/${metadataEntityPath(logical)}/Attributes/${cast}?$select=LogicalName&$expand=OptionSet($select=Name,DisplayName,IsGlobal,Options)`;
    try {
      const client = pagedReader(requestClientOf(sdk));
      // The service pages this collection like any other: later pages are read too (managed/later-pages.js), not dropped. A later
      // page that cannot be read keeps the rows already read, and the list is recorded as read in PART (`partial`,
      // partialReadWarnings), not as failed: only a choice column whose row was on a page not read is left untyped, and named.
      // Only the rows of the table's own columns (`names`, when given: the attribute list these sets are merged onto) are kept, each
      // the LAST row of its name, as before; every page is read. Every keyed row is still parsed, kept or not, so a row that cannot
      // be read fails this cast as it did when every page was gathered first: after the last page, with the rows before it kept.
      const folder = deferredFold((row) => {
        const key = String((row && row.LogicalName) || '').toLowerCase();
        if (!key) return;
        // The CAST that returned the row is authoritative for the TYPE, and it is recorded even when
        // the OPTIONS could not be parsed (`optionSetFromRow` -> null). Conflating the two DELETED
        // the column: a MultiChoice reports `AttributeType: "Virtual"`, so discarding this entry
        // discarded the only evidence it was an authorable column at all, and it vanished from the
        // spec while the warning claimed it had merely lost its type.
        const entry = { ...(optionSetFromRow(row) || {}), type };
        if (!names || names.has(key)) byLogical.set(key, entry);
      });
      let res = await client.get(url);
      // `dataverse.get` RESOLVES on a non-2xx rather than throwing, so the status must be checked
      // explicitly - the same trap documented on the description reads above.
      if (!res || res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res && res.status}`);
      if (!res.body || !Array.isArray(res.body.value)) throw new Error('the response carried no value[] array');
      const link = foldPage(res.body, folder.fold);
      res = undefined; // the first page is let go before the next one is asked for
      const incomplete = await foldPages(client, url, link, 'the choice column rows', folder.fold);
      if (incomplete && !partial) partial = incomplete;
      if (folder.failed) throw folder.error;
    } catch (err) {
      // Per-cast, NOT fatal. The two casts are independent reads; throwing here discarded an
      // already-valid Picklist map whenever the multi-select cast failed, so a single transient 503
      // stripped the type off every Choice column on the table. Keep what was read, report the rest.
      if (!failed) failed = (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'read failed';
    }
  }
  return { byLogical, failed, partial };
}

// Gather the SHARED option sets a downloaded table binds to, into `into` (name-keyed, so one set
// bound by several columns is declared once). Global sets must be declared in `spec.globalChoices[]`
// or a rebuild into a FRESH environment has nothing to bind the column to - `createGlobalOptionSet`
// is idempotent (it probes by Name and reuses), so declaring one that already exists is safe.
//
// Options are FLATTENED to a single string here, unlike the inline case: `validateAppSpec` rejects a
// localized `globalChoices[]` option outright, because Dataverse accepts the multi-language payload
// for a shared set and stores only the base language without reporting the loss.
//
// Declared `existing: true` (#587 item 6): a global option set is org-wide and can be shared with other
// apps, and nothing here proves this app created it - so teardown retains it, as it does the tables.
function collectGlobalChoices(meta, into) {
  for (const a of (meta && meta.attributes) || []) {
    const os = a && a.optionSet;
    if (!os || !os.isGlobal || !os.name) continue;
    const key = String(os.name).toLowerCase();
    if (into.has(key)) continue;
    into.set(key, {
      name: os.name,
      ...(os.displayName !== undefined ? { displayName: os.displayName } : {}),
      // A set whose numbers cannot be read (downloadedChoiceOptions null) keeps the plain labels it was always written with.
      options: downloadedChoiceOptions(os.options.map((l) => descriptionFromDataverse(l)), os.values) || os.options.map((l) => descriptionFromDataverse(l)), existing: true,
    });
  }
  return into;
}

// Reduce the collected global-choice CANDIDATES to the ones an EMITTED column actually references,
// and canonicalize every reference to the declaration's own casing.
//
// Both halves close real defects. `collectGlobalChoices` scans RAW metadata, which runs before
// `entityFromMetadata` filters attributes and before an entity with no primary name is dropped - so
// a set bound only by a system attribute, or by a table that never made it into the spec, produced
// an ORPHAN declaration. That is not cosmetic: `provisionDataModel` calls `createGlobalOptionSet`
// for every declaration, so the rebuild wrote an option set into the target environment that nothing
// in the app uses.
//
// The casing half: declarations are de-duplicated on a lower-cased key, but each column kept the raw
// `OptionSet.Name` casing Dataverse happened to return for it. `entity-provision` then looks up
// `globalChoiceIds[c.globalChoice]` CASE-SENSITIVELY, so a second casing of the same set left that
// column unbound and it silently fell back to an EMPTY inline option list. Rewriting the references
// here keeps that fix in one place rather than relying on every consumer to normalize.
function finalizeGlobalChoices(entities, candidates) {
  const byKey = candidates instanceof Map ? candidates : new Map();
  const referenced = new Map(); // lower-cased name -> declaration
  for (const e of entities || []) {
    for (const c of (e && e.columns) || []) {
      if (!c || !c.globalChoice) continue;
      const key = String(c.globalChoice).toLowerCase();
      const decl = byKey.get(key);
      if (!decl) continue;
      c.globalChoice = decl.name;
      if (!referenced.has(key)) referenced.set(key, decl);
    }
  }
  return [...referenced.values()];
}

// Columns whose type could not be substantiated, so a `download -> rebuild into a fresh org` round
// trip does not silently create them as Text. `type` is absent for a Choice/MultiChoice (above), or
// for an attribute whose metadata carried no `attributeType` at all - an attribute with a type that
// simply has no App Spec equivalent is filtered out of `columns[]` entirely, so it never gets here.
function untypedColumnNames(entities) {
  const out = [];
  for (const e of entities || []) {
    for (const c of (e.columns || [])) {
      if (c && c.schemaName && c.type === undefined) out.push(`${e.schemaName}.${c.schemaName}`);
    }
  }
  return out;
}

// The warnings for the columns captured WITHOUT a type (`untyped`, untypedColumnNames). `clashes` maps
// the ones left untyped because one text names two of their options in a way the App Spec refuses
// (entityFromMetadata's `labelClashes`) to that clash, e.g.
//   "contoso_item.contoso_stage" -> "'Abierto' names options[0] and options[1]"
// Their option sets WERE read, so they are named with the clash: the warning for every other column
// says the likeliest cause is an option set that could not be read, which sent a maker to download
// again - and a download made again captures a clash the same way. Every other column keeps that
// warning word for word. Returns the lines to write, each ending in a newline.
function untypedColumnWarnings(untyped, clashes = new Map()) {
  const lines = [];
  const unexplained = untyped.filter((name) => !clashes.has(name));
  const clashed = untyped.filter((name) => clashes.has(name));
  if (unexplained.length) {
    lines.push(`WARNING: ${unexplained.length} column(s) were captured WITHOUT a type (${unexplained.join(', ')}) \u2014 most likely Choice/MultiChoice columns whose option set could not be read. Rebuilding this spec into an environment that already has the table is unaffected, but rebuilding into a FRESH environment would create them as single-line Text. Add the type and options[] (or a globalChoice reference) by hand before a cross-environment rebuild.\n`);
  }
  if (clashed.length) {
    lines.push(`WARNING: ${clashed.length} Choice/MultiChoice column(s) were captured WITHOUT a type because one text names two of their options (${clashed.map((name) => `${name}: ${clashes.get(name)}`).join('; ')}) and their two labels differ in at least one language, so the line does not show which option the text means and the App Spec refuses it. Their option sets were read: a download made again captures them the same way. Rebuilding this spec into an environment that already has the table is unaffected, but rebuilding into a FRESH environment would create them as single-line Text. Rename one of those options in Maker and download again, or add the type and options[] by hand before a cross-environment rebuild.\n`);
  }
  return lines;
}

// The lists a table's read took in PART: a later page could not be read (managed/later-pages.js), and every row that was read is kept
// with all it carries. That is a different fact from a read that failed outright - whose warnings say what EVERY column of the table
// lost - so it is said apart: which list, for which tables and why, and that only a column whose row was on a page not read may lack
// what the list carries. A column that does is named where that is established per column (the untyped and File/Image warnings).
// `partialReads` maps a listing (tables.js meta.partialReads) to Map<table logical name, reason>. Returns the lines to write.
const PARTIAL_LISTINGS = [
  ['columns', 'column list', "its labels and description fall back to ONE language, and the flags and type name that tell a lookup's synthetic '<lookup>name' column or a column of a type the App Spec cannot express from the rest were not read for it"],
  ['choices', 'Choice/MultiChoice option-set list', 'it is captured WITHOUT its type or options, and is named in the warning for columns captured without a type'],
  ['File', 'File column list', 'it is captured without its maximum size, and is named in the warning for File/Image columns that came back incomplete'],
  ['Image', 'Image column list', "it is captured without its maximum size or primary-image flag, and is named in the warning for File/Image columns that came back incomplete"],
];
function partialReadWarnings(partialReads) {
  return PARTIAL_LISTINGS.filter(([key]) => partialReads.has(key)).map(([key, what, lacks]) => {
    const tables = [...partialReads.get(key).entries()].sort(([a], [b]) => compareText(a, b)).map(([l, r]) => `${l} (${r})`);
    return `WARNING: the ${what} could not be read in full for ${tables.length} table(s) (${tables.join(', ')}). Every row that was read is kept with what it carries; only a column whose row was on a page not read may lack it \u2014 ${lacks}. Re-run the download to read the whole list before a cross-environment rebuild.\n`;
  });
}

// `unexpressible`, when given, is an array this fills with the attributes left out because the App Spec has no type for them although
// nothing shows they were not authored (`{ table, column, typeName }`), so the caller can name them (see the end of the filter).
// `incomplete`, when given, is filled with the File and Image columns written without detail an answered read should have carried
// (`{ table, column, type, missing }`, missingMediaDetail), so the caller can name those too.
// `languageLost`, when given, is filled with the inline Choice option labels written without the one language they hold
// (`{ table, column, option, label, languageCode }`, see the option screen below), so the caller can name them.
// `labelClashes`, when given, is filled with the Choice columns left untyped because one text names two of their options in a way
// the App Spec refuses (`{ table, column, clashes: [{ alias, first, second }] }`, the same screen), so the caller names the clash.
// --include-capabilities, for one downloaded table: the behaviour of each Date and Time column (one typed read, only when the table has
// one) and the table's flags (one read), written into `entity` where they differ from what a build creates by default. Returns the
// reasons a read gave no answer; each such fact is left out of the spec, so a rebuild uses the default rather than a guess.
async function downloadCapabilities(sdk, logical, entity) {
  const failed = [];
  const dateColumns = (entity.columns || []).filter((c) => c && c.type === 'DateTime');
  if (dateColumns.length) {
    const evidence = await readExistingDateBehaviors(sdk, logical);
    if (!evidence.complete) failed.push(`Date and Time behaviours: ${evidence.reason}`);
    else {
      // A complete answer can still leave a known column unstated: the typed list can omit it, or list it with
      // `DateTimeBehavior: null`. Either is unknown, not the UserLocal default, so it is named rather than silently omitted.
      const unstated = [];
      for (const c of dateColumns) {
        const row = evidence.columns.get(String(c.schemaName).toLowerCase());
        if (!row || !row.behavior) unstated.push(c.schemaName);
        Object.assign(c, downloadedColumnFeatures({}, row));
      }
      if (unstated.length) failed.push(`Date and Time behaviours: the answer does not state ${unstated.join(', ')}`);
    }
  }
  const flags = await readTableFlags(sdk, logical);
  if (!flags) failed.push('table flags: the read gave no answer');
  else {
    // readTableFlags answers `undefined` for a flag the 200 body does not state as a boolean (e.g. `{}`); that is unknown, not off.
    const unstated = ['duplicateDetectionEnabled', 'changeTrackingEnabled', 'searchEnabled'].filter((k) => typeof flags[k] !== 'boolean');
    if (unstated.length) failed.push(`table flags: the answer does not state ${unstated.join(', ')}`);
    Object.assign(entity, downloadedTableFlags(flags));
  }
  return failed;
}

// What a File or an Image column was made with. `MaxSizeInKB` and `IsPrimaryImage` belong to the derived metadata types, not to
// AttributeMetadata, so they are read through a cast segment, as the option sets and the Money flags are. Shapes (abridged):
//   GET EntityDefinitions(LogicalName='contoso_project')/Attributes/Microsoft.Dynamics.CRM.FileAttributeMetadata?$select=LogicalName,MaxSizeInKB
//     -> { "value": [ { "LogicalName": "contoso_contract", "MaxSizeInKB": 1024, "MetadataId": "<guid>" } ] }
//   GET EntityDefinitions(LogicalName='contoso_project')/Attributes/Microsoft.Dynamics.CRM.ImageAttributeMetadata?$select=LogicalName,MaxSizeInKB,IsPrimaryImage
//     -> { "value": [ { "LogicalName": "contoso_logo", "MaxSizeInKB": 10240, "IsPrimaryImage": false, "MetadataId": "<guid>" } ] }
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/fileattributemetadata
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/imageattributemetadata
const MEDIA_CASTS = [
  { type: 'File', cast: 'Microsoft.Dynamics.CRM.FileAttributeMetadata', select: 'LogicalName,MaxSizeInKB' },
  { type: 'Image', cast: 'Microsoft.Dynamics.CRM.ImageAttributeMetadata', select: 'LogicalName,MaxSizeInKB,IsPrimaryImage' },
];

// Reads the casts of the types `attributes` holds a column of (by type name; the table's own `entityimage` does not count, as it is
// never written to a spec), and returns, by type: `rows` (Map<lower-cased name, row>, empty for a type not read or not answered),
// `answered` (true for a read that answered with a value[]), `failed` (the reason for one that did not) and `partial` (the reason a
// later page of an answered read could not be read; its rows read are kept). A failed read is recorded,
// not thrown: the columns are kept either way, and the caller says what was lost (their sizes, an image's primary flag).
async function readMediaColumns(sdk, logical, attributes, concurrency) {
  const present = new Set((attributes || [])
    .filter((a) => !TABLE_IMAGE_COLUMNS.has(attributeLogicalName(a)))
    .map(mediaTypeFromTypeName)
    .filter(Boolean));
  const reads = MEDIA_CASTS.filter((m) => present.has(m.type));
  // The names each type's rows are looked up by (tables.js merges a row onto every column of its type, the table's own image too).
  // A column whose name or type cannot be read leaves them unknown, and then every named row is kept, as the whole list was.
  let wanted = { File: new Set(), Image: new Set() };
  try {
    for (const a of attributes || []) {
      const type = mediaTypeFromTypeName(a);
      if (type) wanted[type].add(attributeLogicalName(a));
    }
  } catch {
    wanted = null;
  }
  const results = await mapLimit(reads, concurrency, async ({ type, cast, select }) => {
    try {
      const client = pagedReader(requestClientOf(sdk));
      const path = `/${metadataEntityPath(logical)}/Attributes/${cast}?$select=${select}`;
      // The service pages this collection like any other: later pages are read too (managed/later-pages.js), not dropped. A later
      // page that cannot be read keeps the rows already read; the type is then an answered read (each of its columns is checked
      // against it, so one whose row was not read is named, missingMediaDetail) that was read in PART (partialReadWarnings).
      // Only the rows of this type's own columns are kept, each the LAST row of its name, as the map below kept them; every page is
      // read, as a column whose row is not found is named. A row whose name cannot be read fails the download where it did when
      // every page was gathered first: below, after every read.
      const rows = new Map();
      const folder = deferredFold((row) => {
        const key = String((row && row.LogicalName) || '').toLowerCase();
        if (key && (!wanted || wanted[type].has(key))) rows.set(key, row);
      });
      let res = await client.get(path);
      // `dataverse.get` RESOLVES on a non-2xx rather than throwing, so the status is checked here, as for every read above.
      if (!res || res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res && res.status}`);
      if (!res.body || !Array.isArray(res.body.value)) throw new Error('the response carried no value[] array');
      const link = foldPage(res.body, folder.fold);
      res = undefined; // the first page is let go before the next one is asked for
      const incomplete = await foldPages(client, path, link, 'the file and image column rows', folder.fold);
      return { type, rows, deferred: folder.failed, error: folder.error, ...(incomplete ? { incomplete } : {}) };
    } catch (err) {
      return { type, failed: (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'read failed' };
    }
  }, { firstInOrder: true });
  const out = { rows: { File: new Map(), Image: new Map() }, answered: {}, failed: {}, partial: {} };
  for (const r of results) {
    if (r.failed) { out.failed[r.type] = r.failed; continue; }
    if (r.incomplete) out.partial[r.type] = r.incomplete;
    out.answered[r.type] = true;
    if (r.deferred) throw r.error;
    out.rows[r.type] = r.rows;
  }
  return out;
}

module.exports = { SPEC_TYPE_FROM_ATTRIBUTE_TYPE, TYPES_NEEDING_COMPANION_DATA, choiceTypeFromTypeName, mediaTypeFromTypeName, TABLE_IMAGE_COLUMNS, attributeLogicalName, mediaCompanionNames, mediaColumnFields, missingMediaDetail, localizedSpecLabel, readOptionSets, readMediaColumns, collectGlobalChoices, finalizeGlobalChoices, untypedColumnNames, untypedColumnWarnings, partialReadWarnings, downloadCapabilities };
