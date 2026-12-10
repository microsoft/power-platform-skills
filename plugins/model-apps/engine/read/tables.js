'use strict';
// The app download's tables: each table the app holds, read through the SDK (its metadata, option sets, media columns and
// descriptions) and turned into the spec's table entry (entityFromMetadata). What a table holds that the spec cannot state is
// reported by the caller, never dropped silently.
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { descriptionFromDataverse, withDescription } = require('../features/app/hydrate-spec.js');
const { isLocalizedLabelMap, derivedPluralName, ambiguousChoiceAliases } = require('../contract/app-spec.js');
const { mapLimit } = require('../support/map-limit.js');
const { downloadedChoiceOptions, downloadedColumnFeatures } = require('../features/tables/schema-feature-contract.js');
const { readColumnOptions, columnOptionFields, primaryColumnOptionFields } = require('../features/tables/download-column-options.js');
const { readStatusOptions, statusReasonsFromOptions, alternateKeysFromMetadata } = require('../features/tables/schema-metadata.js');
const { SPEC_TYPE_FROM_ATTRIBUTE_TYPE, TABLE_IMAGE_COLUMNS, TYPES_NEEDING_COMPANION_DATA, attributeLogicalName, choiceTypeFromTypeName, localizedSpecLabel, mediaColumnFields, mediaCompanionNames, mediaTypeFromTypeName, missingMediaDetail, readMediaColumns, readOptionSets } = require('./table-columns.js');
const { columnDisplayName, labelFromDataverse, metadataEntityPath, validatedDownloadConcurrency, prepareReads: prepareBasicReads } = require('./download-basics.js');
const { foldPages, foldPage, deferredFold, pagedReader } = require('../managed/later-pages.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { lazyFunctions, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them

function entityFromMetadata(meta, logical, { unexpressible, incomplete, schemaOmissions = [], languageCode, languageLost, labelClashes } = {}) {
  const primary = meta && (meta.primaryNameAttribute || meta.primaryNameLogicalName);
  const attrs = Array.isArray(meta && meta.attributes) ? meta.attributes : (Array.isArray(meta && meta.Attributes) ? meta.Attributes : []);
  const primaryLower = String(primary || '').toLowerCase();
  const companions = mediaCompanionNames(attrs);
  const columns = attrs.filter((a) => {
    if (!a) return false;
    const name = String(a.schemaName || a.SchemaName || a.logicalName || a.LogicalName || '').toLowerCase();
    // The primary name column is declared separately as `primaryAttribute`, so it must not ALSO
    // appear in `columns[]`.
    if (!name || name === primaryLower) return false;
    // CUSTOM attributes only. `fetchEntityMetadata` returns the FULL attribute list - `createdon`,
    // `versionnumber`, `importsequencenumber`, `owningbusinessunit` and the rest - and emitting
    // those as spec columns is not merely noisy, it is destructive: `columns[]` feeds
    // `defaultViewColumns`, which `enrichDefaultViews` uses to REPLACE the Active/Inactive views'
    // column set. A downloaded spec that listed system attributes would rewrite a customer's
    // default views to `Created On` / `Import Sequence Number` on the next rebuild, undoing fix #7
    // ("drop Created On from enriched default views") whose invariant is stated at
    // default-view-enrichment.js `defaultViewColumns`: the set only ever contains DECLARED spec columns.
    const isCustom = a.isCustomAttribute !== undefined ? a.isCustomAttribute : a.IsCustomAttribute;
    if (isCustom === false) return false;
    // The table's own primary image, and the platform's companions of a File or Image column - never authored, never created by a
    // build (TABLE_IMAGE_COLUMNS). A column the type name itself proves to be a File or Image column is never a companion.
    if (TABLE_IMAGE_COLUMNS.has(name) || (companions.has(name) && mediaTypeFromTypeName(a) === undefined)) return false;
    // SYNTHETIC SHADOW attributes. Creating a lookup also creates a formatted-name attribute
    // (`<lookup>name`) which LIVE-MEASURED reports `AttributeType: "String"` AND
    // `IsCustomAttribute: true` - so neither the type map nor the custom-only filter above excludes
    // it, and a downloaded spec declared a REAL Text column named after a lookup's shadow. Measured
    // consequence: a fresh-environment rebuild created `<table>.<lookup>name (Text)`, an invented
    // column that also collides with the name the real lookup's own shadow needs. `IsLogical` (the
    // value is not stored on this table) is the distinguishing fact.
    //
    // Gated on positive TYPE EVIDENCE, not on "logical" alone: an attribute is dropped only when it
    // is logical AND nothing proves it is a real choice column (no parsed option set, and no
    // `AttributeTypeName` saying Picklist/MultiSelectPicklist). Keying only off `optionSet ===
    // undefined` dropped a genuine logical Choice whenever its option-set read failed, and the
    // untyped warning then promised a Text column that a rebuild would never create.
    //
    // HONESTY NOTE on the example this rule is often justified with: every logical choice attribute
    // found on stock tables - `address1_addresstypecode` and its five `address1_`/`address2_` twins
    // on account, plus the equivalents on contact/systemuser/businessunit, 23 in total - is
    // `IsCustomAttribute: false`, so the custom-only check above already drops them and they never
    // reach this rule. No CUSTOM logical choice column was found on a live org, so the exemption is
    // DEFENSIVE rather than demonstrated load-bearing. It is kept because dropping on "logical"
    // alone becomes a silent column deletion the moment such a column does exist, which is the exact
    // failure class this change exists to end.
    //
    // An ABSENT flag KEEPS the attribute, matching the `isCustom === false` rule above: "we could not
    // look" must not be turned into a deletion. The direction matters - `IsLogical` is absent for
    // EVERY attribute when the read fails, so dropping on absent would empty the table's `columns[]`
    // entirely. The residual cost is that a failed read re-enables the shadow leak, which is why the
    // label-read warning now names that consequence explicitly.
    //
    // A File or Image column is exempt for the same reason a choice is: its type name is positive evidence of an authored column.
    // And the exemption is load-bearing, not defensive: LIVE-MEASURED, the platform reports an Image column `IsLogical: true` (it is
    // `AttributeOf` the `<image>id` beside it - see the AttributeOf rule below), and a File column `IsLogical: false`.
    const isLogical = a.IsLogical !== undefined ? a.IsLogical : a.isLogical;
    if (isLogical === true && a.optionSet === undefined && choiceTypeFromTypeName(a) === undefined && mediaTypeFromTypeName(a) === undefined) return false;
    // SHADOW-OF, the precise form of the same rule. `AttributeOf` names the attribute this one is a
    // projection of, so a non-empty value is positive proof the column was never authored - no type
    // inference and no relationship context needed.
    //
    // This is not redundant with the `IsLogical` rule above. LIVE-MEASURED on a polymorphic
    // (`Customer`-type) lookup `cfo_billto` targeting account + contact:
    //   cfo_billtoname      AttributeOf=cfo_billto  IsLogical=FALSE  AttributeType=String
    //   cfo_billtoyominame  AttributeOf=cfo_billto  IsLogical=FALSE  AttributeType=String
    //   cfo_customeridname  AttributeOf=cfo_customerid  IsLogical=TRUE  (single-target - already caught)
    // The polymorphic shadows are physically stored, so `IsLogical` is false and the rule above
    // cannot see them; they were emitted as real Text columns and a fresh-environment rebuild
    // invented two text fields where a lookup used to be (#574). A real column - including the
    // lookup itself - reports `AttributeOf: null`, so nothing authored is at risk.
    //
    // Absent KEEPS the attribute, matching every other rule here: when the label read fails no
    // attribute carries `AttributeOf`, and "we could not look" must not become a column deletion.
    //
    // A File or Image column is exempt, because for an Image column "a projection, so never authored" is false. LIVE-MEASURED (the
    // names here are placeholders), the same for the columns a build made and the ones made in Maker:
    //   contoso_contract            AttributeOf=null              IsLogical=FALSE  AttributeType=Virtual  AttributeTypeName=FileType
    //   contoso_contract_name       AttributeOf=contoso_contract  IsLogical=TRUE   AttributeType=String
    //   contoso_photo               AttributeOf=contoso_photoid   IsLogical=TRUE   AttributeType=Virtual  AttributeTypeName=ImageType
    //   contoso_photoid             AttributeOf=null              IsLogical=FALSE  AttributeType=Uniqueidentifier  IsCustomAttribute=true
    //   contoso_photo_timestamp     AttributeOf=contoso_photoid   IsLogical=TRUE   AttributeType=BigInt
    //   contoso_photo_url           AttributeOf=contoso_photoid   IsLogical=TRUE   AttributeType=String
    // The authored Image column is itself `AttributeOf` the `<image>id` that holds the image's id, so this rule dropped every Image
    // column a maker or a build made, without a word. Its type name is positive evidence of an authored column, as for the IsLogical
    // rule above: no companion is FileType or ImageType, so the exemption admits none - `_timestamp`, `_url` and `<file>_name` are
    // still dropped here. `<image>id` is `AttributeOf` nothing and not logical, so no shadow rule sees it: its NAME keeps it out (the
    // companion rule above), and its type would too - a Uniqueidentifier is no App Spec column type, and not being Virtual it is left
    // out without being named (the type rule below). The table's own image, `entityimage`, which is ImageType, is out by name first.
    if (a.AttributeOf && mediaTypeFromTypeName(a) === undefined) return false;
    // BASE-CURRENCY TWIN. Dataverse generates a `<money>_base` column beside every Money column. It
    // carries no `AttributeOf`, is not logical, and reports `IsCustomAttribute: true`, so every rule
    // above is blind to it - and emitting it meant a rebuild tried to CREATE a column the platform
    // generates for itself.
    //
    // `IsBaseCurrency` is the ONLY unambiguous signal. `IsValidForCreate: false` is NOT a substitute:
    // it is a per-column write capability this spec deliberately supports on authored columns
    // (`isValidForCreate` in app-spec-schema.md), so filtering on it turns a round-trip into a
    // deletion of a legitimately read-only column. LIVE-MEASURED on stock `opportunity`:
    //   estimatedvalue       IsBaseCurrency=false  IsValidForCreate=true
    //   estimatedvalue_base  IsBaseCurrency=TRUE   IsValidForCreate=false
    //   totalamount          IsBaseCurrency=false  IsValidForCreate=FALSE  <- real column, must KEEP
    // `totalamount` is exactly the column the capability flag would have wrongly deleted.
    //
    // Absent KEEPS the attribute, like every other rule here: `IsBaseCurrency` only rides along when
    // the Money cast read succeeded, and "we could not look" must never become a column deletion.
    if (a.IsBaseCurrency === true) return false;
    // Keep only attribute types the App Spec can declare (see the map above), PLUS any attribute the
    // option-set read matched, PLUS any attribute `AttributeTypeName` proves is a choice. That last
    // clause is what keeps a MultiChoice when the cast read failed or came back empty: its
    // `AttributeType` is `Virtual`, so nothing else would admit it. A File or Image column is
    // `Virtual` too, and its type name admits it the same way (SPEC_TYPE_FROM_MEDIA_TYPE_NAME).
    const at = a.attributeType || a.AttributeType;
    if (at === undefined || SPEC_TYPE_FROM_ATTRIBUTE_TYPE[at] !== undefined || a.optionSet !== undefined || choiceTypeFromTypeName(a) !== undefined || mediaTypeFromTypeName(a) !== undefined) return true;
    // Any OTHER `Virtual` column that got this far - custom, not logical, the companion of nothing - has a type the App Spec cannot
    // express, and leaving it out costs a rebuild into a fresh environment that column. So it is NAMED (by the caller, from
    // `unexpressible`), never dropped without a word. Only when the attribute read gave its type name: without it the platform's
    // virtual companions cannot be told from such a column (that read also carries `AttributeOf`), and the read's own failure is
    // what is reported then. Every other type left out here is one a spec never declares as a column - a Lookup comes from
    // relationships[], an Owner, State, Status or Uniqueidentifier is the platform's - and stays out silently, as before.
    const typeName = a.AttributeTypeName && a.AttributeTypeName.Value;
    if (at === 'Virtual' && typeof typeName === 'string' && typeName && Array.isArray(unexpressible)) {
      unexpressible.push({ table: logical, column: a.schemaName || a.SchemaName || a.logicalName || a.LogicalName, typeName });
    }
    return false;
  }).map((a) => {
    const schemaName = (a && (a.schemaName || a.SchemaName || a.logicalName || a.LogicalName)) || '';
    // The SDK projects `attributeType`, NOT `type`. Reading `a.type` yielded `undefined` on every
    // column, which silently disabled every type-based filter downstream (`DEFAULT_VIEW_SKIP_TYPES`
    // skips Memo/File/Image; `SDK_COLUMN_TYPE` decides what an auto form layout places).
    const at = a && (a.attributeType || a.AttributeType);
    // The option set's own type WINS over the attributeType map, because for a MultiChoice the map
    // is wrong: Dataverse reports `Virtual`. `readOptionSets` always stamps `type` from the CAST
    // that returned the row - even when the options themselves were unparseable - so this covers
    // every attribute either cast saw.
    //
    // `choiceTypeFromTypeName` is deliberately NOT consulted here. It is load-bearing in the two
    // FILTER decisions below (keeping a column the casts never returned, and not mistaking a real
    // logical Choice for a shadow), but for the TYPE it would be redundant: whenever it could speak,
    // either `os.type` already said the same thing, or there is no option set and the column is left
    // untyped regardless. A mutation removing it from this expression was not detectable by any
    // test, which is the signal that it was decoration rather than logic.
    const os = (a && a.optionSet) || null;
    // A File or Image column's type comes from its type NAME, before the AttributeType map (which sees only `Virtual` for both).
    const mapped = (a && a.type) || (os && os.type) || mediaTypeFromTypeName(a) || SPEC_TYPE_FROM_ATTRIBUTE_TYPE[at];
    // Companion data for a Choice/MultiChoice (see TYPES_NEEDING_COMPANION_DATA). Present -> the
    // column carries its REAL type plus the `options[]`/`globalChoice` its declaration requires.
    // Absent -> it stays untyped and is named in the untyped-column warning, because emitting
    // `type: "Choice"` with neither companion produces a spec that fails its own validation.
    //
    // `os.options` can be absent even when `os` exists: the cast identified the column but its
    // labels were unreadable. That is deliberately treated as "no companion data" - the column is
    // kept (it IS a real column) but left untyped.
    const optionSet = TYPES_NEEDING_COMPANION_DATA.has(mapped) && os && Array.isArray(os.options) ? os : null;
    // A shared set is REFERENCED, not inlined, so a rebuild binds all its columns to one option set
    // instead of minting a private copy per column. An unnamed global set (no `Name` came back) has
    // nothing to reference, so it degrades to inline options rather than emitting a dangling ref.
    //
    // INLINE labels are additionally screened for an AMBIGUOUS alias, and that screen is the
    // difference between one bad column and no download at all. Option labels need not be unique
    // across options OR languages in Dataverse, so `["Open", {1033:"Closed", 3082:"Open"}]` is legal
    // - but "Open" then names two options, which `validateAppSpec` treats as an ERROR whenever
    // either side is localized (the collision is invisible on the page, so it cannot be a warning).
    // The download validates before writing and returns on failure, so emitting such a set aborted
    // the ENTIRE app's download, and `--allow-lossy-download` does not bypass that gate. Refusing to
    // type just this column falls back to the untyped warning that already exists for an unreadable
    // label, which is what the download did before types were carried at all - named with the clash
    // (`labelClashes`), because this option set WAS read.
    //
    // The shared `ambiguousChoiceAliases` is reused rather than reimplemented, so this screen and
    // the validator can never disagree about what "ambiguous" means. Two options labelled alike are not
    // ambiguous in its sense when their labels are identical in every language they hold - the shape
    // Dataverse stores for them (it fills the base language in with the same text) - so such a column
    // keeps its type and options, with the duplicate warning the validator gives two equal plain strings.
    //
    // Options held in one language other than the authoring one come back as one-entry LCID maps
    // (labelFromDataverse). Two of them sharing their text in the SAME language are a duplicate the
    // validator warns about, as it does two plain strings, so they keep their language. One that shares
    // its text with an option in ANOTHER language - a plain label (the authoring language) or a one-entry
    // map of another - is a collision the validator refuses, which would leave the column untyped. Only
    // the one-entry maps of such a collision are written as the plain strings an earlier download wrote
    // (a visible duplicate, which the validator only warns about), and each is reported in `languageLost`,
    // because a rebuild labels it in the language it resolves rather than its own; every other option
    // keeps its language. A collision involving a label of several languages that is not identical to the
    // other has no plain-string form: the column is left untyped, as before, and the clash is reported.
    const inlineLabels = (lcid) => optionSet.options.map((l) => localizedSpecLabel(l, lcid));
    const hiddenCollision = (options) => ambiguousChoiceAliases(options).some((c) => c.hidden);
    let inlineOptions = optionSet && !(optionSet.isGlobal && optionSet.name) ? inlineLabels(languageCode) : null;
    let lostLanguages = [];
    if (inlineOptions && hiddenCollision(inlineOptions)) {
      const hidden = new Set(ambiguousChoiceAliases(inlineOptions).filter((c) => c.hidden).map((c) => c.alias));
      const lost = [];
      const flattened = inlineOptions.map((label, i) => {
        const keys = isLocalizedLabelMap(label) ? Object.keys(label) : [];
        if (keys.length !== 1 || !hidden.has(label[keys[0]])) return label;
        lost.push({ option: i, label: label[keys[0]], languageCode: Number(keys[0]) });
        return label[keys[0]];
      });
      if (!hiddenCollision(flattened)) {
        inlineOptions = flattened;
        lostLanguages = lost;
      }
    }
    const inlineIsAmbiguous = inlineOptions ? hiddenCollision(inlineOptions) : false;
    // The options as the spec writes them: plain labels when every number is its place's default, else `{ value, label }`. A set whose
    // numbers were read but cannot be written (null) is left untyped, as an ambiguous one is, rather than renumbered by a rebuild. A set\r
    // given with no numbers (an option set attached by a caller) keeps its plain labels, as before.
    const valuedOptions = inlineOptions && !inlineIsAmbiguous
      ? (Array.isArray(optionSet.values) ? downloadedChoiceOptions(inlineOptions, optionSet.values) : inlineOptions) : null;
    const usableOptionSet = inlineIsAmbiguous || (inlineOptions && !valuedOptions) ? null : optionSet;
    const specType = TYPES_NEEDING_COMPANION_DATA.has(mapped) && !usableOptionSet ? undefined : mapped;
    const choice = !usableOptionSet ? {}
      : (usableOptionSet.isGlobal && usableOptionSet.name
        ? { globalChoice: usableOptionSet.name }
        : { options: valuedOptions });
    if (schemaName && Array.isArray(languageLost)) for (const l of lostLanguages) languageLost.push({ table: logical, column: schemaName, ...l });
    if (inlineIsAmbiguous && schemaName && Array.isArray(labelClashes)) {
      labelClashes.push({ table: logical, column: schemaName, clashes: ambiguousChoiceAliases(inlineOptions).filter((c) => c.hidden).map(({ alias, first, second }) => ({ alias, first, second })) });
    }
    if ((specType === 'File' || specType === 'Image') && schemaName && Array.isArray(incomplete)) {
      const missing = missingMediaDetail(meta, a, specType);
      if (missing.length) incomplete.push({ table: logical, column: schemaName, type: specType, missing });
    }
    return withDescription({
      schemaName,
      // A column labelled in several languages round-trips as an LCID map; one language stays a
      // plain string (AB#6686428). Resolution order, and every step must yield a STRING or a map -
      // never a raw Dataverse Label object:
      //   1. the RAW `DisplayName` Label merged in by readEntityWithDescriptions (the only source
      //      that carries every language),
      //   2. the SDK's own already-flattened `displayName` string,
      //   3. a single-language Label unwrapped by descriptionFromDataverse.
      //
      // Step 2 is not optional tidiness. LIVE-MEASURED: a synthetic lookup `*name` column such as
      // `cfo_customeridname` carries `{"LocalizedLabels":[],"UserLocalizedLabel":null}` - a wholly
      // EMPTY Label. `labelFromDataverse` correctly returns undefined for it, and an `|| a.DisplayName`
      // tail would then emit that raw object as the column's displayName, producing a spec that fails
      // its own validation with "'LocalizedLabels' is not an LCID". Omitting the label entirely is the
      // right answer: Dataverse has none either.
      ...(columnDisplayName(a, languageCode) !== undefined ? { displayName: columnDisplayName(a, languageCode) } : {}),
      ...(specType ? { type: specType } : {}),
      ...choice,
      ...columnOptionFields(a, specType),
      // isSecured: true where the column is secured (the attribute row's IsSecured); a Customer column cannot declare it. The date
      // behaviour needs the typed per-table read, so it is not written here (dateEvidence null).
      ...(specType && specType !== 'Customer' ? downloadedColumnFeatures(a, null) : {}),
      // The size (and, for an image, the primary-image flag) the column was made with, where a rebuild needs it (mediaColumnFields).
      ...(specType === 'File' || specType === 'Image' ? mediaColumnFields(a, specType) : {}),
    }, a && (a.description !== undefined ? a.description : a.Description));
  }).filter((c) => c.schemaName);
  // Table label + plural. When the table carries more than one language, BOTH must round-trip and
  // `pluralName` becomes required (validateAppSpec refuses to derive a plural from a label map), so
  // the plural is emitted whenever the display name is localized. A label held in one language other
  // than the authoring one keeps its language as a one-entry map (labelFromDataverse).
  const displayName = labelFromDataverse(meta && meta.DisplayName, languageCode);
  let pluralName = labelFromDataverse(meta && meta.DisplayCollectionName, languageCode);
  // The primary column's own label. It is EXCLUDED from `columns[]` (it is declared separately as
  // `primaryAttribute`), so its label has to be read from the un-filtered attribute list here -
  // otherwise a table whose primary column is called "Order Title" / "T\u00edtulo del pedido" downloads
  // as the hardcoded "Name", and a fresh-environment rebuild loses both the real label and its
  // translations. `'Name'` remains the fallback for a metadata read that carried no label at all.
  const primaryAttr = primaryLower ? attrs.find((a) => String((a && (a.logicalName || a.LogicalName || a.schemaName || a.SchemaName)) || '').toLowerCase() === primaryLower) : null;
  const primaryLabel = columnDisplayName(primaryAttr, languageCode);
  const tableSchemaName = (meta && (meta.schemaName || meta.logicalName)) || logical;
  const tableLabel = displayName !== undefined ? displayName : ((meta && meta.displayName) || logical);
  // A display name kept in its one language as a map needs a plural beside it (validateAppSpec). When the table has no plural label to
  // read, it is the plural a rebuild of the plain label derived before - derivedPluralName - in that same language, so the text a rebuild
  // writes is what it always was and only its language is right.
  const singleLanguage = isLocalizedLabelMap(displayName) && Object.keys(displayName).length === 1;
  if (pluralName === undefined && singleLanguage) {
    const [lcid] = Object.keys(displayName);
    pluralName = { [lcid]: derivedPluralName({ schemaName: tableSchemaName, displayName: displayName[lcid] }) };
  }
  const statusReasons = statusReasonsFromOptions(meta && meta.statusOptions, { customTable: !meta || meta.isCustomEntity !== false, languageCode, omitted: schemaOmissions });
  const alternateKeys = alternateKeysFromMetadata(meta && meta.Keys, (label) => localizedSpecLabel(label, languageCode), schemaOmissions);
  return {
    schemaName: tableSchemaName,
    displayName: tableLabel,
    // Emitted when EITHER label is localized, not only when the singular is. `validateAppSpec`
    // requires `pluralName` beside a localized `displayName`, which is why the singular's shape is
    // checked - but a table can carry a single-language `DisplayName` and a multi-language
    // `DisplayCollectionName` (the two are independent in Dataverse, and an unprovisioned language is
    // dropped per-label on read). Keying only off the singular silently discarded those plural
    // translations and a rebuild then derived an English plural.
    //
    // Two PLAIN labels omit it only when the plural is the one a rebuild of a spec without it would
    // write - derivedPluralName, the build's own rule, applied to what this spec says - so every
    // download of an ordinary table ("Order" / "Orders") stays byte-identical. Any other plural is
    // kept, because leaving it out was a silent rename: "Tag Catalog" is not derivable from "Tag", and
    // a rebuild into another environment named the table "Tags". The comparison is exact (case and
    // spacing included), because that is how the build writes the derivation.
    ...(pluralName !== undefined && (isLocalizedLabelMap(displayName) || isLocalizedLabelMap(pluralName)
      || pluralName !== derivedPluralName({ schemaName: tableSchemaName, displayName: tableLabel })) ? { pluralName } : {}),
    ...(descriptionFromDataverse(meta && (meta.description !== undefined ? meta.description : meta.Description)) ? { description: descriptionFromDataverse(meta && (meta.description !== undefined ? meta.description : meta.Description)) } : {}),
    // Never synthesized: a fabricated attribute name yields a spec that references a column Dataverse
    // does not have, which is exactly the bug this fixes.
    primaryAttribute: primary ? { schemaName: primary, displayName: primaryLabel !== undefined ? primaryLabel : 'Name', ...primaryColumnOptionFields(primaryAttr) } : null,
    columns,
    ...(statusReasons.length ? { statusReasons } : {}),
    ...(alternateKeys.length ? { alternateKeys } : {}),
    // Flag every recovered table as pre-existing so a teardown of THIS downloaded spec never deletes the
    // table (+ its data). Download cannot prove which tables the app CREATED vs merely REFERENCED, and
    // deleting a customer's table/data is unrecoverable while an orphaned table is not - so fail safe.
    // (The build re-applies a downloaded spec by discovery regardless of this flag; and hydrate emits no
    // forms, so the build's `existing`-gated default-form promotion path is not reached here anyway.)
    existing: true,
  };
}

// The lower-cased names of a table's columns, as the merges below look each column's row up: the auxiliary reads keep only the rows
// of these names, since a row of any other name is never looked up (a page of 5,000 rows is dropped once its few are taken). null when
// a column's name cannot be read: the reads then keep every named row, as the whole list did, and that column fails the merge below,
// where it always did.
function attributeNames(attributes) {
  try {
    return new Set((attributes || []).map((a) => String((a && (a.logicalName || a.LogicalName)) || '').toLowerCase()));
  } catch {
    return null;
  }
}

// The SDK already fans a single table metadata fetch out across several concurrent reads. Keep the
// TABLE loop ordered so the download never multiplies that environment-sized load; only the
// post-hydration auxiliary reads below overlap, and their MERGE still runs in the original fixed
// order so the emitted metadata stays byte-identical to the sequential download.
async function readEntityAuxMetadata(sdk, logical, names, concurrency) {
  const entityPath = `/${metadataEntityPath(logical)}`;
  const tasks = [
    async () => {
      try {
        const res = await requestClientOf(sdk).get(`${entityPath}?$select=LogicalName,Description,DisplayName,DisplayCollectionName,IconVectorName&$expand=Keys($select=SchemaName,DisplayName,KeyAttributes,IsManaged)`);
        if (res && res.status >= 200 && res.status < 300 && res.body) {
          return { kind: 'entityLabels', body: res.body };
        }
        return { kind: 'entityLabels', failed: `HTTP ${res && res.status}` };
      } catch (err) {
        return { kind: 'entityLabels', failed: (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'read failed' };
      }
    },
    async () => {
      try {
        const client = pagedReader(requestClientOf(sdk));
        const path = `${entityPath}/Attributes?$select=LogicalName,Description,DisplayName,IsLogical,AttributeOf,AttributeTypeName`;
        // The service pages this collection like any other: later pages are read too (managed/later-pages.js), not dropped. A later
        // page that cannot be read keeps the rows already read, merged as any row is, and the list is recorded as read in PART
        // (`partial`, partialReadWarnings): only a column whose row was on a page not read lacks what this read carries.
        // Only the rows of the table's own columns (`names`, the SDK's attribute list they are merged onto) are kept, each the LAST
        // row of its name, as the whole list keyed by name kept it; every page is read. A row whose name cannot be read fails the
        // download at the merge below, where it did when every page was gathered first (`deferred`).
        const byLogical = new Map();
        const folder = deferredFold((r) => {
          if (!r || !r.LogicalName) return;
          const key = String(r.LogicalName).toLowerCase();
          if (!names || names.has(key)) byLogical.set(key, r);
        });
        let res = await client.get(path);
        if (!res || res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res && res.status}`);
        if (!res.body || !Array.isArray(res.body.value)) throw new Error('the response carried no value[] array');
        const link = foldPage(res.body, folder.fold);
        res = undefined; // the first page is let go before the next one is asked for
        const incomplete = await foldPages(client, path, link, 'the column rows', folder.fold);
        return {
          kind: 'attributeLabels', byLogical, deferred: folder.failed, error: folder.error,
          ...(incomplete ? { partial: incomplete } : {}),
        };
      } catch (err) {
        return { kind: 'attributeLabels', failed: (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'read failed' };
      }
    },
    async () => {
      try {
        const res = await requestClientOf(sdk).get(`${entityPath}/Attributes/Microsoft.Dynamics.CRM.MoneyAttributeMetadata?$select=LogicalName,IsBaseCurrency,MinValue,MaxValue,Precision,PrecisionSource`);
        if (res && res.status >= 200 && res.status < 300 && res.body && Array.isArray(res.body.value)) {
          return {
            kind: 'moneyFlags',
            rows: res.body.value,
            baseCurrency: new Set(res.body.value
              .filter((r) => r && r.LogicalName && r.IsBaseCurrency === true)
              .map((r) => String(r.LogicalName).toLowerCase())),
          };
        }
      } catch { /* best-effort: absent IsBaseCurrency keeps the column, which is the safe direction */ }
      return { kind: 'moneyFlags', baseCurrency: new Set() };
    },
    async () => {
      try {
        const { byLogical, failed, partial } = await readOptionSets(sdk, logical, names);
        return { kind: 'optionSets', byLogical, failed: failed || null, ...(partial ? { partial } : {}) };
      } catch (err) {
        return {
          kind: 'optionSets',
          byLogical: new Map(),
          failed: (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'read failed',
        };
      }
    },
  ];
  return mapLimit(tasks, concurrency, (task) => task(), { firstInOrder: true });
}

async function readEntityWithDescriptions(sdk, logical, { concurrency } = {}) {
  concurrency = validatedDownloadConcurrency(concurrency);
  const meta = { ...(await familiesOf(sdk).session.fetchEntityMetadata(logical)) };
  // The SDK's fetchEntityMetadata projection is enough for identity but carries NO descriptions -
  // measured against a live org, its entity keys are logicalName/schemaName/displayName/
  // entitySetName/primaryNameAttribute/primaryIdAttribute/isCustomEntity/attributes/relationships,
  // and each attribute is {logicalName, displayName, attributeType, isCustomAttribute, targets}.
  // So descriptions require a second read against the metadata endpoints.
  //
  // This deliberately does NOT go through `sdk.queryRecords`. That helper first resolves its
  // argument to an entity SET name via `EntityDefinitions(LogicalName='<arg>')?$select=EntitySetName`,
  // so handing it a metadata path produces a nested nonsense URL and a 404:
  //   .../EntityDefinitions(LogicalName='EntityDefinitions(LogicalName=''contoso_workitem'')')?$select=EntitySetName
  // Combined with the best-effort catch below, that failed silently for EVERY table - the download
  // reported success and dropped every table and column description. The request client
  // (`requestClientOf(sdk)`) takes an API-relative path verbatim, as the raw client does.
  //
  // NOTE `dataverse.get` RESOLVES with `{ status, headers, body }` on a non-2xx rather than throwing
  // (a 404 returns status 404), so the status MUST be checked explicitly. A try/catch alone would
  // reintroduce exactly the silence this replaces.
  const [entityLabels, attributeLabels, moneyFlags, optionSets] = await readEntityAuxMetadata(sdk, logical, attributeNames(meta.attributes), concurrency);
  if (entityLabels.body) {
    // DisplayName / DisplayCollectionName are read alongside Description so a table labelled in more
    // than one language round-trips (AB#6686428). The SDK's own `fetchEntityMetadata` projection
    // flattens `displayName` to ONE string, which is enough for identity but silently loses every
    // other language - a rebuild from such a spec would recreate the table English-only.
    meta.Description = entityLabels.body.Description;
    meta.DisplayName = entityLabels.body.DisplayName;
    meta.DisplayCollectionName = entityLabels.body.DisplayCollectionName;
    meta.IconVectorName = entityLabels.body.IconVectorName;
    meta.Keys = entityLabels.body.Keys;
  } else if (entityLabels.failed) {
    // A non-2xx is NOT "this table has no extra languages" - it is "we could not look". Recorded so
    // the caller can say so; see the catch below for why silence here is the wrong default.
    meta.labelReadFailed = entityLabels.failed;
    // WHICH read failed is recorded too, because the two carry different things - this one the table's own labels (and with them
    // its plural, which no other read carries), the one below the columns' labels with the flags and type names the column filters
    // read - and a warning must say only what the read that failed carries (readModelApp).
    meta.tableLabelReadFailed = entityLabels.failed;
  }
  if (attributeLabels.byLogical) {
    // Merge onto the SDK's attribute list rather than replacing it: `fetchEntityMetadata` supplies
    // `targets` (lookup target tables) and `attributeType`, which this projection does not, and
    // entityFromMetadata/other callers rely on them.
    //
    // This read carries the SAME weight as the table-level one above: it is the only source of
    // multi-language labels for every non-primary COLUMN and for the primary attribute. Treating it
    // as "column descriptions are best-effort" was right when descriptions were all it fetched, and
    // became wrong the moment labels rode along - a 403 here returns a spec whose columns are
    // single-language, with nothing saying so. Same recording, same reason.
    // `IsLogical` rides along for the synthetic-shadow filter in entityFromMetadata: a lookup's
    // formatted-name attribute (`<lookup>name`) reports IsCustomAttribute TRUE and AttributeType
    // String, so nothing else distinguishes it from a real Text column the author wrote.
    // `AttributeOf` rides along for the same filter and is the STRONGER signal: it names the
    // attribute a shadow belongs to, and a POLYMORPHIC lookup's shadows report `IsLogical: false`
    // (live-measured), so `IsLogical` alone cannot see them.
    if (attributeLabels.deferred) throw attributeLabels.error;
    const { byLogical } = attributeLabels;
    meta.attributes = (meta.attributes || []).map((a) => {
      const key = String((a && (a.logicalName || a.LogicalName)) || '').toLowerCase();
      const row = byLogical.get(key);
      return row ? { ...a, Description: row.Description, DisplayName: row.DisplayName, IsLogical: row.IsLogical, AttributeOf: row.AttributeOf, AttributeTypeName: row.AttributeTypeName } : a;
    });
  }
  if (attributeLabels.failed) {
    // Recorded, not swallowed - and it does NOT overwrite a table-level failure already recorded
    // above, because the first reason is the more useful one to show and both describe the same
    // outcome for the operator: this table came back single-language.
    if (!meta.labelReadFailed) meta.labelReadFailed = attributeLabels.failed;
    meta.attributeReadFailed = attributeLabels.failed;
  }
  // Base-currency twins. `IsBaseCurrency` lives on MoneyAttributeMetadata, not on the base
  // attribute type, so it needs its own CAST read - the same shape the option-set reads below use.
  //
  // This is the only unambiguous way to recognise the `<money>_base` column Dataverse generates
  // beside every Money column. It reports no `AttributeOf`, is not logical, and is
  // `IsCustomAttribute: true`, so nothing else in the projection distinguishes it from a column the
  // author wrote - and emitting it made a rebuild try to create a column the platform owns.
  //
  // Best-effort on purpose: a failure leaves `IsBaseCurrency` absent on every attribute, and the
  // filter KEEPS an attribute whose flag it could not read. The cost of a failed read is the twin
  // reappearing, never a real column disappearing.
  if (moneyFlags.baseCurrency && moneyFlags.baseCurrency.size) {
    meta.attributes = (meta.attributes || []).map((a) => {
      const key = String((a && (a.logicalName || a.LogicalName)) || '').toLowerCase();
      return moneyFlags.baseCurrency.has(key) ? { ...a, IsBaseCurrency: true } : a;
    });
  }
  const moneyByName = new Map((moneyFlags.rows || []).filter((a) => a && a.LogicalName).map((a) => [attributeLogicalName(a), a]));
  meta.attributes = (meta.attributes || []).map((a) => {
    const row = moneyByName.get(attributeLogicalName(a));
    return row ? { ...a, MinValue: row.MinValue, MaxValue: row.MaxValue, Precision: row.Precision, PrecisionSource: row.PrecisionSource } : a;
  });
  // Choice / MultiChoice option sets (#564). A SEPARATE read from the attribute one above, and it
  // has to be: `OptionSet` can only be `$expand`ed through a type CAST, which the heterogeneous
  // `Attributes` collection cannot carry (see OPTION_SET_CASTS). Without it every Choice column
  // downloads WITHOUT a type, and a rebuild into a FRESH environment creates it as single-line
  // Text while a rebuild into the ORIGINAL environment silently reuses the real column - an
  // asymmetry that is much harder to notice than an outright failure.
  //
  // Merged onto the attribute list, never replacing it: the SDK's own projection supplies
  // `attributeType`/`targets`, and the cast read returns ONLY picklist attributes.
  meta.attributes = (meta.attributes || []).map((a) => {
    const os = optionSets.byLogical.get(String((a && (a.logicalName || a.LogicalName)) || '').toLowerCase());
    return os ? { ...a, optionSet: os } : a;
  });
  // A cast that failed is recorded WITHOUT discarding what the other one returned.
  if (optionSets.failed) meta.optionSetReadFailed = optionSets.failed;
  // File and Image columns: the size each was made with, and whether an image is the table's primary one (readMediaColumns). Read
  // AFTER the reads above, because only their type names say whether the table has such a column at all - a table without one
  // sends no more requests than it did before. A row of the File answer is taken only for a File column, and one of the Image answer
  // only for an Image column.
  const media = await readMediaColumns(sdk, logical, meta.attributes, concurrency);
  if (media.rows.File.size || media.rows.Image.size) {
    meta.attributes = (meta.attributes || []).map((a) => {
      const type = mediaTypeFromTypeName(a);
      const row = type ? media.rows[type].get(attributeLogicalName(a)) : undefined;
      if (!row) return a;
      return {
        ...a,
        ...(row.MaxSizeInKB !== undefined ? { MaxSizeInKB: row.MaxSizeInKB } : {}),
        ...(type === 'Image' && row.IsPrimaryImage !== undefined ? { IsPrimaryImage: row.IsPrimaryImage } : {}),
      };
    });
  }
  // By type, because each read carries only its own columns' detail, and what the caller says must name only what the read that
  // failed carries (mediaReadFailures). The columns are kept, typed, either way. A read that answered is what entityFromMetadata
  // checks each of its columns against, so an answer that lacks one is said too (missingMediaDetail).
  if (Object.keys(media.answered).length) meta.mediaReadsAnswered = media.answered;
  if (Object.keys(media.failed).length) meta.mediaReadFailures = media.failed;
  // The lists read in PART - a later page that could not be read, every row read kept - by listing (table-columns.js
  // partialReadWarnings): kept apart from the failures above, whose warnings say what EVERY column of the table lost.
  const partialReads = { ...(attributeLabels.partial ? { columns: attributeLabels.partial } : {}), ...(optionSets.partial ? { choices: optionSets.partial } : {}), ...media.partial };
  if (Object.keys(partialReads).length) meta.partialReads = partialReads;
  const columnOptions = await readColumnOptions(sdk, logical, meta.attributes, concurrency);
  meta.attributes = (meta.attributes || []).map((a) => {
    const row = columnOptions.rows.get(attributeLogicalName(a));
    return row ? { ...a, ...row } : a;
  });
  const statuses = await readStatusOptions(requestClientOf(sdk), logical);
  if (statuses.options) meta.statusOptions = statuses.options;
  meta.schemaReadFailures = [
    ...columnOptions.failures,
    ...(statuses.failed ? [`status reasons: ${statuses.failed}`] : []),
    ...(entityLabels.failed ? [`alternate keys and table icon: ${entityLabels.failed}`] : []),
    ...(entityLabels.body && !Array.isArray(meta.Keys) ? ['alternate keys: the response carried no Keys[] array'] : []),
    ...(!moneyFlags.rows && (meta.attributes || []).some((a) => (a.attributeType || a.AttributeType) === 'Money') ? ['Money: the column detail read did not answer'] : []),
  ];
  return meta;
}

// Loads the family selector this file takes lazily (and the files its reads reach), ahead of a read's first call, so the read loads nothing
// while it runs: an entry that hands a read out calls it when the read is acquired (engine/support/lazy-functions.js PREPARE).
function prepareReads() { loadFamilies(); prepareBasicReads(); }

module.exports = { entityFromMetadata, readEntityWithDescriptions, prepareReads };
