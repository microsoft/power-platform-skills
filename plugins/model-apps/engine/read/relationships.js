'use strict';
// The app download's relationships: the one-to-many and many-to-many relationships among the app's tables, read from each
// table's metadata and written as the spec states them, and the warning for those it could not read. Every read goes through
// the SDK the download is handed; a relationship the spec cannot state is named, never guessed.
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { normalizeLanguageCode, isLocalizedLabelMap, relationshipSchemaName, manyToManySchemaName, lookupLabelFor, isOldLookupColumnLabel } = require('../contract/app-spec.js');
const { labelsByLcid, pickLabel, sameLabel } = require('../features/tables/lookup-labels.js');
const { mapLimit } = require('../support/map-limit.js');
const { compareText } = require('../contract/compare-text.js');
const { labelFromDataverse, metadataEntityPath, singleLanguageText, validatedDownloadConcurrency } = require('./download-basics.js');

// Reconstruct relationships[] from live metadata (#567).
//
// Derived from the CHILD ("referencing") side via `ManyToOneRelationships`, because that is how App
// Spec indexes a 1:N: `referencing` is the table that carries the lookup column. Reading from the
// parent side instead would miss the documented "bridge to a standard table" pattern - where the
// parent is `systemuser`/`account` and is therefore never one of the downloaded entities, so its
// metadata is never read - which references/app-spec-schema.md explicitly supports.
//
// This deliberately does NOT use the SDK's `fetchEntityMetadata().relationships` projection, which
// LIVE-MEASURED returns entries shaped:
//   {"schemaName":"cfo_workorder_SyncErrors","type":"OneToMany","relatedEntity":"syncerror","relatedAttribute":"regardingobjectid"}
// and is missing the facts this needs: (1) no `IsCustomRelationship`, and on a 3-table app 20
// of 22 entries per table were platform plumbing (SyncErrors, AsyncOperations,
// MailboxTrackingFolders, BulkDeleteFailures, ...) that must not become spec relationships; (2) no
// properly-cased lookup `SchemaName` - App Spec wants `cfo_CustomerId`, the projection lowercases
// to `cfo_customerid`. The vendored SDK (8930278f) projection does include ManyToMany entries, so
// that is no longer a reason to avoid it - (1) and (2) still are, and this read also needs the
// cased lookup SchemaName the projection does not carry.
//
// Returns { relationships, skipped } - `skipped` feeds the not-round-tripped report so a
// relationship this cannot express is DECLARED missing rather than silently absent, which was the
// whole complaint in #567.
//
// `prefixUnknown`: the spec's publisher prefix is a placeholder (see readModelApp), so every deployed name is
// carried as it is. Omitting one because it equals the name the build would generate is only safe under the
// REAL prefix: under the placeholder, a rebuild generates another name and creates the relationship twice.
// A name that is not the one this prefix would generate is the name a same-environment rebuild
// must send. Dropping a foreign name onto the generated default makes the CREATE fail on the
// lookup that already exists, and the name search then finds nothing. One warning per such name:
// a new environment cannot create it under this publisher.
function adoptDeployedName(rel, deployed, auto, publisherPrefix, prefixUnknown, where, warn) {
  const lc = (s) => String(s || '').toLowerCase();
  if (deployed && (prefixUnknown || lc(deployed) !== lc(auto))) rel.schemaName = deployed;
  if (!deployed || !publisherPrefix || lc(deployed).startsWith(`${lc(publisherPrefix)}_`)) return;
  if (typeof warn === 'function') {
    warn(`relationship '${deployed}' on '${where}' does not start with this solution's publisher prefix '${publisherPrefix}_'. A new environment cannot create that name under this publisher; rename it explicitly there.`);
  }
}

// The relationship the platform makes WITH a File or an Image column, as a table's ManyToOneRelationships answers it (LIVE-MEASURED):
//   { "SchemaName": "FileAttachment_<table>_<file>", "ReferencedEntity": "fileattachment", "ReferencingEntity": "<table>",
//     "ReferencingAttribute": "<file>", "IsCustomRelationship": true }
//   { "SchemaName": "ImageDescriptor_<table>_<image>", "ReferencedEntity": "imagedescriptor", "ReferencingEntity": "<table>",
//     "ReferencingAttribute": "<image>id", "IsCustomRelationship": false }
// Nothing but the column makes it, so a build that creates the column gets it back and relationships[] has nothing to say of it. The
// Image one is not custom, so the custom filter drops it; the File one IS custom and its parent a stock table, so it was carried as an
// `existing` relationship under a name with no publisher prefix, and warned about for that. Recognised by the column, not by the parent
// table alone: the referencing attribute must be a File column of the table (or an Image column's `<name>id`) as this download typed it
// (entityFromMetadata), so a relationship to either table that is no such column's reads as it always did.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/file-attributes
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/image-attributes
const MEDIA_RELATIONSHIP_PARENT = { File: 'fileattachment', Image: 'imagedescriptor' };

// `<parent>:<referencing attribute>` of every such relationship, by the table's logical name, from the downloaded tables' columns.
function mediaRelationshipKeys(entities) {
  const lc = (s) => String(s || '').toLowerCase();
  const out = new Map();
  for (const e of entities || []) {
    if (!e || !e.schemaName) continue;
    const keys = new Set();
    for (const c of Array.isArray(e.columns) ? e.columns : []) {
      if (!c || !c.schemaName || !Object.hasOwn(MEDIA_RELATIONSHIP_PARENT, c.type)) continue;
      keys.add(`${MEDIA_RELATIONSHIP_PARENT[c.type]}:${lc(c.schemaName)}${c.type === 'Image' ? 'id' : ''}`);
    }
    if (keys.size) out.set(lc(e.schemaName), keys);
  }
  return out;
}

// Per-table relationship reads overlap because they are independent network fetches, but the
// TABLE-ORDER processing that dedupes, warns and chooses the surviving N:N owner stays sequential so
// the emitted notes and winners do not depend on response timing.
//
// A failed read is captured as `{ error }` (the caught value itself) rather than as text, so the
// ordered pass below words the note from it exactly as the sequential loop did - including for a
// rejection that is not an Error, where `e && e.message` reads as undefined - and never mistakes a
// falsy rejection for "no failure".
//
// `mediaKeys` is the table's entry of mediaRelationshipKeys: a File or Image column's own relationship is dropped with the platform's
// others, before the lookup read below - which it would otherwise cost a table that has no other custom relationship.
async function readRelationshipMetadataForTable(sdk, logical, mediaKeys) {
  const lc = (s) => String(s || '').toLowerCase();
  const isMediaRelationship = (r) => !!mediaKeys && mediaKeys.has(`${lc(r.ReferencedEntity)}:${lc(r.ReferencingAttribute)}`);
  let rows = null;
  let rowsFailure = null;
  try {
    // `dataverse.get` RESOLVES on a non-2xx rather than throwing, so the status must be checked
    // explicitly - a bare try/catch would turn a 403 into "this table has no relationships".
    const res = await requestClientOf(sdk).get(`/${metadataEntityPath(logical)}/ManyToOneRelationships`
      + '?$select=SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute,IsCustomRelationship');
    if (!res || res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res && res.status}`);
    rows = ((res.body && res.body.value) || []).filter((r) => r && r.IsCustomRelationship && !isMediaRelationship(r));
  } catch (e) {
    rowsFailure = { error: e };
  }

  if (rows === null) rows = [];
  // Properly-cased lookup SchemaName + label. Best-effort: on failure the relationship still
  // round-trips using the lowercase logical name, which produces the same Dataverse column.
  // Skipped entirely when there is no relationship to label, so a table whose 1:N read failed
  // does not also pay for an attribute read whose result nothing would consume.
  const lookups = new Map();
  if (rows.length) {
    try {
      const res = await requestClientOf(sdk).get(`/${metadataEntityPath(logical)}/Attributes/Microsoft.Dynamics.CRM.LookupAttributeMetadata`
        + '?$select=LogicalName,SchemaName,DisplayName,Targets');
      for (const a of ((res && res.body && res.body.value) || [])) lookups.set(String(a.LogicalName || '').toLowerCase(), a);
    } catch { /* fall back to the relationship's own ReferencingAttribute */ }
  }

  let manyToManyRows = [];
  let manyToManyFailure = null;
  try {
    // Many-to-many. Both ends must be in the app: the intersect table is created by the platform,
    // so there is nothing to declare for a partner table a rebuild target would not have.
    // Attempted INDEPENDENTLY of the 1:N read above: a failed 1:N read says nothing about whether
    // N:N metadata is readable.
    const res = await requestClientOf(sdk).get(`/${metadataEntityPath(logical)}/ManyToManyRelationships`
      + '?$select=SchemaName,Entity1LogicalName,Entity2LogicalName,IsCustomRelationship');
    if (!res || res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res && res.status}`);
    manyToManyRows = ((res.body && res.body.value) || []).filter((x) => x && x.IsCustomRelationship);
  } catch (e) {
    manyToManyFailure = { error: e };
  }
  return { logical, rows, rowsFailure, lookups, manyToManyRows, manyToManyFailure };
}

async function readRelationships(sdk, logicals, publisherPrefix, warn, { prefixUnknown = false, entities = [], concurrency, languageCode } = {}) {
  concurrency = validatedDownloadConcurrency(concurrency);
  const inApp = new Set((logicals || []).map((l) => String(l).toLowerCase()));
  const lc = (s) => String(s || '').toLowerCase();
  const relationships = [];
  const skipped = [];
  const seen = new Set(); // relationship SchemaName (lower) - a 1:N read from both ends, and every N:N, appears twice
  const parentOk = new Map(); // logical -> can a rebuild target be relied on to have this table?
  // The Dataverse Label of each stock parent, from the SAME read that decides whether it is stock - so
  // knowing what a rebuild would label a lookup to it costs no request. See `omitsDefaultLabel` below.
  const stockLabels = new Map(); // logical -> raw DisplayName
  const note = (name, entity, reason) => {
    skipped.push({ name, entity, reason });
    if (typeof warn === 'function') warn(`relationship '${name}' on '${entity}' is not carried into the spec: ${reason}`);
  };

  // A parent OUTSIDE the app is only safe to declare when a fresh rebuild target is guaranteed to
  // have it - i.e. it is a stock table. A CUSTOM table this app does not include would not exist
  // there, so declaring the relationship would turn a silent omission into a failed build.
  // Three OUTCOMES, deliberately kept apart: the parent is in the app or is a stock table
  // ('rebuildable'); it is a confirmed custom table this app omits ('custom'); or its metadata could
  // not be read ('unknown'). Collapsing the last two into `false` made a transient 403/503 report
  // the confident and possibly wrong diagnosis "is a custom table this app does not include".
  const referencedRebuildability = async (logical) => {
    const key = lc(logical);
    if (inApp.has(key)) return 'rebuildable';
    if (parentOk.has(key)) return parentOk.get(key);
    let state = 'unknown';
    try {
      const res = await requestClientOf(sdk).get(`/${metadataEntityPath(logical)}?$select=IsCustomEntity,DisplayName`);
      if (res && res.status >= 200 && res.status < 300 && res.body) {
        state = res.body.IsCustomEntity === false ? 'rebuildable' : 'custom';
        if (res.body.DisplayName) stockLabels.set(key, res.body.DisplayName);
      }
    } catch { state = 'unknown'; }
    parentOk.set(key, state);
    return state;
  };

  // ADO 6691205: may this lookup's label be left out of the downloaded spec? Only when a rebuild writes (or
  // repairs it to) the same label for a lookup that sets none, so the downloaded spec stays minimal and a
  // rebuild reproduces the label. A label that differs is carried, as ever, and so is every label when there
  // is nothing to compare it with (no downloaded tables passed, or a stock parent whose label was not read):
  // omitting is a claim about what a rebuild writes.
  //   * a parent IN the app: its downloaded displayName, string or map, compared whole;
  //   * a STOCK parent: its label in the one language the lookup's label is written in;
  //   * the OLD DEFAULT an earlier build left on the column - the parent's logical name - is omitted too. It is an
  //     identifier, never a label anyone chose, and an explicit label is never repaired on a
  //     rebuild: writing it out would carry the defect through download -> edit -> rebuild for good,
  //     where leaving it out lets the rebuild repair it (the data-model phase's lookup label repair). The
  //     lookup's own name is NOT one: that is what the SDK left on a form FIELD it could not resolve, and no
  //     build ever wrote it on a column, so a column carrying it is somebody's label and is carried.
  // Those comparisons are made on the label's TEXT, the shape every download wrote before a label held in one language other than the
  // authoring one kept its language (labelFromDataverse), and a parent in the app is compared the same way (singleLanguageText). But a
  // label is a language too, and equal text no longer proves the label a rebuild writes: an English "Contact" on a lookup to a table
  // labelled only in French "Contact" is rebuilt as the French label it inherits, and a French "Utilisateur" on a lookup to `systemuser`
  // as the English "User" the build reads. So when the authoring language is known, a label is left out only where the text comparison
  // leaves it out AND the label a rebuild writes is this one, language for language (rebuildsAs). Requiring both never leaves out a label
  // that was carried before, and every label that is carried keeps its language. With no authoring language every label is written
  // without its language, as before, so the text comparison alone decides, as before.
  const authoring = normalizeLanguageCode(languageCode);
  // What a rebuild writes on a lookup that sets no label, as { LCID: text } - the label the build sends (lookupLabelFor) in the language
  // it sends it in (host/entity-provision.js, relationships): a parent in the app gives its downloaded displayName, a map as it is and a
  // plain string in the authoring language (the language a rebuild of this spec resolves, labelFromDataverse); a stock parent gives the
  // label the build reads for it in that language (pickLabel, as engine/features/tables/lookup-labels.js makeTableLabelReader reads it), written in that
  // language - assuming, as the text comparison always has, that the target labels its stock tables as this environment does. Undefined
  // for a name derived from the table's (lookupLabelFor's last step), which is no label a lookup holds.
  const rebuildsAs = (referenced, stockRaw) => {
    const live = stockRaw ? pickLabel(stockRaw, authoring) : null;
    const would = lookupLabelFor({ entities }, { referenced }, { liveReferencedLabel: live || undefined });
    if (would.source !== 'table' && would.source !== 'environment') return undefined;
    return isLocalizedLabelMap(would.label) ? would.label : { [String(authoring)]: would.label };
  };
  const omitsDefaultLabel = (referenced, rawLookupLabel) => {
    const lookupLabel = labelFromDataverse(rawLookupLabel);
    if (isOldLookupColumnLabel({ referenced }, lookupLabel)) return true;
    const lookupLanguages = Object.keys(labelsByLcid(rawLookupLabel));
    const stockRaw = stockLabels.get(lc(referenced));
    const live = stockRaw && lookupLanguages.length === 1 ? labelsByLcid(stockRaw)[lookupLanguages[0]] : undefined;
    const would = lookupLabelFor({ entities }, { referenced }, { liveReferencedLabel: live });
    const sameText = (would.source === 'table' || would.source === 'environment') && sameLabel(lookupLabel, singleLanguageText(would.label));
    if (!sameText || !authoring) return sameText;
    return sameLabel(labelsByLcid(rawLookupLabel), rebuildsAs(referenced, stockRaw));
  };

  const media = mediaRelationshipKeys(entities);
  const captured = await mapLimit(logicals || [], concurrency, (logical) => readRelationshipMetadataForTable(sdk, logical, media.get(lc(logical))), { firstInOrder: true });
  for (const { logical, rows, rowsFailure, lookups, manyToManyRows, manyToManyFailure } of captured) {
    if (rowsFailure) {
      // Report rather than swallow: "no relationships" and "the query failed" must not look alike.
      // `rows` stays null so the 1:N block below is skipped, but the N:N read still runs - an
      // earlier version `continue`d here, which meant a failed 1:N read ALSO skipped the N:N read
      // silently, leaving any N:N both unreconstructed and unmentioned.
      note('(all)', lc(logical), `their metadata could not be read (${rowsFailure.error && rowsFailure.error.message})`);
    }

    // POLYMORPHIC lookups. One lookup column that targets several tables surfaces as SEVERAL
    // relationships sharing ONE ReferencingAttribute - LIVE-MEASURED, `cfo_billto` with
    // Targets ["account","contact"] produced BOTH `cfo_cfo_workorder_account` and
    // `cfo_cfo_workorder_contact`. relationships[] has exactly one `referenced` per lookup, so
    // emitting both would declare the same lookup schema name twice and the rebuild would fail
    // creating the second. Skip the whole group and say so.
    const byAttr = new Map();
    for (const r of rows) {
      const k = lc(r.ReferencingAttribute);
      if (!byAttr.has(k)) byAttr.set(k, []);
      byAttr.get(k).push(r);
    }

    for (const [attr, group] of byAttr) {
      if (group.length > 1) {
        note(group.map((g) => g.SchemaName).sort().join(' + '), lc(logical),
          `lookup '${attr}' is polymorphic (targets ${group.map((g) => lc(g.ReferencedEntity)).sort().join(', ')}) and relationships[] declares exactly one referenced table per lookup`);
        continue;
      }
      const r = group[0];
      const key = lc(r.SchemaName);
      if (seen.has(key)) continue;
      const referenced = lc(r.ReferencedEntity);
      const referencing = lc(r.ReferencingEntity);
      const rebuildability = await referencedRebuildability(referenced);
      if (rebuildability !== 'rebuildable') {
        note(r.SchemaName, referencing, rebuildability === 'custom'
          ? `its parent table '${referenced}' is a custom table this app does not include, so a rebuild target would not have it`
          : `its parent table '${referenced}' could not be read, so whether a rebuild target would have it could not be determined`);
        continue;
      }
      seen.add(key);
      const a = lookups.get(attr);
      const lookup = { schemaName: (a && a.SchemaName) || r.ReferencingAttribute };
      // The label written keeps a language other than the authoring one (labelFromDataverse); whether it is left out is omitsDefaultLabel's.
      const displayName = a && labelFromDataverse(a.DisplayName, languageCode);
      if (displayName && !omitsDefaultLabel(referenced, a.DisplayName)) lookup.displayName = displayName;
      // Keep the deployed name whenever it is not the one this prefix would generate. Omitting a
      // foreign name used to rename it onto the generated default; the rebuild then created under
      // that name, the CREATE failed because the lookup already existed, and the name search found
      // nothing. Lint warns on an existing foreign name instead of refusing it (#572).
      const auto = relationshipSchemaName({ referenced, referencing }, publisherPrefix);
      const deployed = r.SchemaName;
      // `existing: true` for the reason the recovered TABLES carry it (#587 item 6): nothing here can
      // prove this app created the relationship, and a teardown that deleted it would take the lookup
      // column - and its data - off a table that teardown otherwise retains. A rebuild still creates a
      // missing one; only teardown reads the flag.
      const rel = { type: 'OneToMany', referenced, referencing, lookup, existing: true };
      adoptDeployedName(rel, deployed, auto, publisherPrefix, prefixUnknown, referencing, warn);
      relationships.push(rel);
    }

    // The N:N rows were read above; the processing stays inside the same try as before, so a failed
    // read - or anything thrown while processing - is still reported as the N:N metadata being unreadable.
    try {
      if (manyToManyFailure) throw manyToManyFailure.error;
      for (const r of manyToManyRows) {
        const key = lc(r.SchemaName);
        if (seen.has(key)) continue;
        seen.add(key);
        const e1 = lc(r.Entity1LogicalName);
        const e2 = lc(r.Entity2LogicalName);
        if (!inApp.has(e1) || !inApp.has(e2)) {
          note(r.SchemaName, lc(logical), `it links '${e1}' to '${e2}' and this app does not include both tables`);
          continue;
        }
        // `manyToManySchemaName` SORTS the two entity names before composing, so `auto` is computed
        // from the same pair that is emitted rather than from the order Dataverse happened to report.
        const rel = { type: 'ManyToMany', entity1: e1, entity2: e2, existing: true }; // ownership unprovable, as for 1:N above
        const auto = manyToManySchemaName({ entity1: e1, entity2: e2 }, publisherPrefix);
        adoptDeployedName(rel, r.SchemaName, auto, publisherPrefix, prefixUnknown, `${e1} <-> ${e2}`, warn);
        relationships.push(rel);
      }
    } catch (e) {
      note('(many-to-many)', lc(logical), `their metadata could not be read (${e && e.message})`);
    }
  }

  // Deterministic order: the metadata endpoints carry no ordering guarantee, and this block is
  // written to a file that operators diff between runs, so an unstable order reads as a change that
  // did not happen.
  relationships.sort((x, y) => compareText(JSON.stringify(x), JSON.stringify(y)));
  skipped.sort((x, y) => compareText(x.entity + x.name, y.entity + y.name) || compareText(x.reason, y.reason));
  return { relationships, skipped };
}

// Render the relationships this download could NOT express in relationships[] (#567).
//
// Deliberately NOT folded into `notRoundTrippedSummary`. That report describes classes this download
// does not reconstruct AT ALL and whose members are all recorded under `descriptionInventory` - both
// of its standing sentences ("this download does not reconstruct ...", "They are NOT lost: every one
// is listed under descriptionInventory") would be FALSE for relationships, which are now
// reconstructed apart from specific, individually-explained exceptions. A report whose value is that
// its claims are true cannot be extended with a claim that is not.
function relationshipsSkippedWarning(skipped) {
  if (!skipped || !skipped.length) return '';
  const lines = [
    `NOTE: ${skipped.length} relationship(s) could not be expressed in relationships[] and are absent from the rebuildable spec.`,
    '  They remain on the deployed app, so rebuilding into THIS environment leaves them untouched. Rebuilding into a',
    '  DIFFERENT environment will NOT recreate them \u2014 re-declare or re-create the ones you need there.',
  ];
  for (const s of skipped) lines.push(`    - ${s.entity}: ${s.name} \u2014 ${s.reason}`);
  return `${lines.join('\n')}\n`;
}

module.exports = { readRelationships, relationshipsSkippedWarning };
