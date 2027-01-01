'use strict';
// App Spec schema + validator. The App Spec is the reviewable contract between
// the app-builder's LLM proposal and the deterministic builder.

const { isAppSourcePath, normalizePosix } = require('./app-source-path.js');
const { normalizeSpecShape, tag, each, eachOf, during, findingList, addFindings, traced } = require('./spec-shape.js');
const { isMainForm, selectDefaultForm, ordersByHand } = require('./form-order.js');
const { AUTO_TAB_NAME, AUTO_SECTION_NAME, placementOf, resolvePlacement } = require('./form-subgrid-placement.js');
const { PAGE_BINDINGS, pageBindingsProblem, statedPageBindings, statableBinding, bindingProblemText } = require('./page-bindings.js');
const { nearestName } = require('./nearest-name.js');
const { navigationHolds, NO_TABLE_FINDING } = require('./app-navigation.js');

// URL scheme allowlist for spec-supplied URLs that the built app will RENDER (iframe dashboard tiles,
// sitemap URL subareas). Only http(s) is allowed - a `javascript:`, `data:`, `vbscript:`, or `file:`
// URL in an app the maker ships would be a script-injection / local-file-exfil vector for whoever opens
// the app. Anything unparseable or non-http(s) is rejected by the validator, and so is a host with an ACE (`xn--`) label that does not
// decode (punycode-label.js), whatever the parser answered: conformant parsers disagree on that label, and the verdict must not.
// The parse is the host's WHATWG URL parser, passed in as `parseUrl` (text -> URL, throwing when the text is no URL): the contract runs where
// no `URL` global exists, and a hand-written parser would decide differently from the browser that renders the URL. With no parser, every
// URL is refused (fail closed), never accepted.
function isSafeHttpUrl(u, parseUrl) {
  if (typeof u !== 'string' || !u || typeof parseUrl !== 'function') return false;
  let parsed;
  try { parsed = parseUrl(u); } catch { return false; }
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && aceLabelsDecode(parsed.hostname);
}

// Dataverse systemform.type codes. A form NAME is unique only per (entity, TYPE) - a table's auto-created
// Main / Quick View / Card forms are commonly ALL named "Information" - so any code that RESOLVES a form
// (build reconcile, preflight discovery, verify) must scope by type or a name-only match hits multiple
// rows. Shared here (the lowest-level spec module) so build + verify agree. Values per the option set:
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform#type-choicesoptions
const FORM_TYPE_CODE = { Main: 2, QuickView: 6, QuickCreate: 7, Card: 11 };

// Later phases must address the same type-scoped identity as the forms phase, not whichever
// same-named Main/QuickView sibling happened to be built last.
function formIdentityKey(f) {
  return `${String(f.entity).toLowerCase()}|${f.formType || 'Main'}|${f.name || ''}`;
}

// A canonical GUID for an author-pinned forms[].formId (app-spec-data.js).
const { FORM_GUID_RE } = require('./app-spec-data.js');
// A page's model id (`pages[].model`), e.g. `gpt-4.1` or `claude-3-5-sonnet@20240620`: a short token, stored as the page's
// `model` in its config.json. Shared with download, which carries only a model the spec can hold.
const PAGE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/;

// A generative page's connector and Custom API bindings: what a spec states of them (an allowlist of properties, each with the kind of value it holds) and how a rebuild reads it is defined in page-bindings.js.
// The validator below holds a page to it, and the download holds what it writes to the same rule, so a download never writes a spec this refuses. Re-exported here for the callers that take them from the spec module.

// Security-authoring enums (personas[]). These mirror the vendored SDK's security surface
// (`AccessLevel` and its neighbours in scripts/vendor/cds-maker-sdk.d.ts) EXACTLY - the app-spec validator is a lint-time echo of the
// SDK's own guards so an author sees a bad access/scope at author time instead of only on apply.
//   AccessLevel  -> Dataverse PrivilegeType (read->Read, appendTo->AppendTo, ...)
//   PrivilegeScope depth, least->most permissive (user->Basic ... organization->Global)
// Keep these in lockstep with the SDK; vendor-sdk-smoke asserts the vendored bundle still exposes them.
const ACCESS_LEVELS = new Set(['read', 'create', 'write', 'delete', 'append', 'appendTo', 'assign', 'share']);
const { AI_FEATURE_KEYS, AI_FEATURE_MAX_VALUE, AI_SETTING_CODEC } = require('./ai-app-settings.js');
const { normalizeChoiceOptions, isChoiceOptionObject, validateSchemaFeatures, choiceRecordResolver } = require('./schema-feature-contract.js');
const { isDeclaredView, compileViewIntent, BLANK_NAME_PATH: BLANK_VIEW_NAME_PATH } = require('./view-reconcile.js');
const { isDeclaredChart, compileChartIntent } = require('./chart-reconcile.js');
const { approvalKey } = require('./reconcile-common.js');
const { validateManagedCommands } = require('./command-reconcile.js');
const { validateQuickFindSpec } = require('./quick-find.js');
const { declaredFeatureOn } = require('./declared-features.js');
const { isDeclaredDashboard, dashboardKey, validateDeclaredDashboard } = require('./dashboard-reconcile.js');
const { isDeclaredForm, formLayoutKey } = require('./form-layout-reconcile.js');
const { validateConfiguration } = require('./configuration-artifacts.js');
const { validateAppTheme } = require('./app-theme.js');
const { validateCommandStates } = require('./command-state-contract.js');
const { validateDeclaredRule, ruleKey } = require('./rule-settlement.js');
const { validateDeclaredBpf } = require('./bpf-settlement.js');
const { validateFormPageEmbeds } = require('./form-page-embeds.js');
const { sampleKeyIdentity, sampleRecordValue, sampleRowKeyOf, sampleRowKeyOfStockPlanCopyInternal, sampleRowWrites, reportSampleRowKey, sampleRowKeyFinding, sentKeyValue, textKeyColumns, sampleKeyAsk } = require('./sample-row-key.js');
const PRIVILEGE_SCOPES = new Set(['user', 'businessUnit', 'parentChild', 'organization']), GRANT_TABLE_RE = /^[a-z][a-z0-9_]*$/; // GRANT_TABLE_RE: a granted table's logical name, case-folded; its approval key (features/security/grant-approval.js) names it so, so it carries no key delimiter

// The exact ownership marker the vendored SDK (cds-maker-sdk SecurityApi) stamps on the `description`
// of every security role it authors. The SDK deletes/reuses ONLY a role carrying this marker (SEC-1);
// the plugin re-implements that guard in teardown (deleteSecurityRole takes a raw id and does not
// re-check ownership) and in verify (a same-name role someone else built is NOT the one we authored),
// so the string lives here as the single source of truth. Keep in lockstep with the SDK - vendor-sdk-
// smoke asserts the vendored bundle still contains it.
const SDK_ROLE_MARKER = 'Authored by @maker-studio/cds-maker-sdk (persona/security role).';

// A sitemap icon / vectorIcon VALUE the platform resolves DIRECTLY (as opposed to a locally-declared
// `webResources[]` NAME): a relative WebResources path (`/WebResources/...`, `/_imgs/...`) or a
// `$webresource:` reference. These are exactly what a DOWNLOADED app carries verbatim on its subareas -
// including OOB system icons like `/WebResources/msdyn_OmnichannelBase/_imgs/SitemapIcon/CDSEntity` - and
// what a modern custom nav icon uses (`/WebResources/<pub>/icons/x.svg`). They must ROUND-TRIP: the build
// emits them verbatim (case-preserved) and validation must NOT reject them for not being a declared web
// resource (that rejection broke download->build on every real app).
// The signal is a leading `/` or a `$webresource:` prefix - NOT a file extension: a web-resource NAME
// legitimately ends in an extension (e.g. `new_appicon.png`), so an extension alone can't distinguish a
// path from a declared name. A BARE token (no `/`, no scheme - e.g. a Fluent icon name `Shop`, or even a
// bare `x.svg`) is NOT a platform ref: as an `icon` it is a local web-resource name that must be declared,
// and as an entity-subarea `VectorIcon` it breaks the modern app-designer property pane (build drops it).
// Grounded by a live probe of the vendored SDK: it serializes
// `<SubArea Entity="..." ... VectorIcon="/WebResources/<pub>/icons/x.svg">` correctly for a path value.
function isPlatformIconRef(v) {
  const s = String(v == null ? '' : v);
  return s.startsWith('/') || /^\$webresource:/i.test(s);
}

// `iconDescription` is a DOCUMENTARY field: what the icon's glyph will DEPICT, in plain language
// ("a briefcase", "an outlined clipboard with a checkmark"). It is never written to Dataverse - it
// exists so `model-app-plan.md` can show the user what they are approving BEFORE the SVG is drawn.
//
// Why a Fluent token name is rejected outright: the SVG is authored fresh in this phase, so there is
// no icon library to look a token up in - and a token name the user has never seen ("ClipboardTask")
// tells them nothing about what the glyph will look like, which defeats the entire point of the
// field. Detect a token by SHAPE: a single word (no whitespace) that is either Capitalised the way
// every Fluent name is ("Briefcase", "ClipboardTask") or carries a Fluent style/size suffix
// ("...24Regular"). A single lowercase word ("briefcase") is terse but still a real depiction, so it
// passes - the rule targets library-name pasting, not brevity.
const FLUENT_TOKENISH = /^(?=\S+$)(?:[A-Z].*|.*[a-z0-9][A-Z].*|.*(?:Regular|Filled|Light|Color)\d*$)/;
function validateIconDescription(value, label, errors) {
  if (value === undefined) return;
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(tag(errors, 'icon-description.text', ['iconDescription'], `${label}: iconDescription must be a non-empty string describing what the glyph depicts (e.g. "a briefcase")`));
    return;
  }
  if (FLUENT_TOKENISH.test(value.trim())) {
    errors.push(tag(errors, 'icon-description.token', ['iconDescription'], `${label}: iconDescription '${value}' looks like a Fluent icon token, not a description. The SVG is drawn fresh, so describe what the glyph will DEPICT (e.g. "an outlined clipboard with a checkmark") \u2014 a token name the user has not seen tells them nothing.`));
  }
}

// The web-resource NAME a PLATFORM icon reference points at, or null when it isn't a resolvable
// web-resource reference. Two forms the platform emits:
//   `/WebResources/<name>`  -> <name>   (the runtime path a modern nav icon uses)
//   `$webresource:<name>`   -> <name>
// A `<name>` may itself contain `/` (web-resource names are folder-like, e.g. `pub_/icons/x.svg`), so
// strip ONLY the known prefix, verbatim. A non-WebResources path (an OOB static image like
// `/_imgs/TableIconsFluentV9/x.svg`) returns null - not a queryable web resource, so it stays a bare
// reference present on every env.
function webResourceNameFromRef(ref) {
  const s = String(ref == null ? '' : ref);
  let m = /^\/WebResources\/(.+)$/i.exec(s);
  if (m) return m[1];
  m = /^\$webresource:(.+)$/i.exec(s);
  if (m) return m[1];
  return null;
}

// App Spec column type -> { dv: Dataverse attribute type name }. (The SDK build engine
// maps App Spec types to the SDK's own ColumnType in host/sdk-build.js.)
const TYPE_MAP = {
  Text: { dv: 'string' },
  Memo: { dv: 'memo' },
  Choice: { dv: 'picklist' },
  MultiChoice: { dv: 'multiselectpicklist' },
  Boolean: { dv: 'boolean' },
  Money: { dv: 'money' },
  DateTime: { dv: 'datetime' },
  Integer: { dv: 'integer' },
  BigInt: { dv: 'bigint' },
  Decimal: { dv: 'decimal' },
  Double: { dv: 'double' },
  File: { dv: 'file' },
  Image: { dv: 'image' },
  AutoNumber: { dv: 'string' },
  Customer: { dv: 'lookup' }, // polymorphic account/contact - built via createCustomerColumn
  Lookup: { dv: null }, // lookups come from relationships, not a column
};

function columnTypeMap(t) {
  return TYPE_MAP[t] || TYPE_MAP.Text;
}

// Map every Choice / MultiChoice column's option LABELS to the integer values the
// builder assigns (value = 100000000 + index - the same convention used for inline
// option sets AND global option sets; see host/sdk-build.js). Resolves inline `options[]`
// columns AND columns bound to a `globalChoice` (looked up in spec.globalChoices). Pass
// `spec` to resolve global choices; without it, only inline-option columns resolve.
// { columnLogicalName: { "Platinum": 100000000, ... } }.
function choiceValueMap(entity, spec) {
  // Index each option under EVERY string it can be named by - the label itself when plain, or each
  // per-language string when localized (AB#6686428). A localized option has ONE value and N labels,
  // so `sampleData` written in either language must resolve to the same value; keying on
  // `String(label)` alone would turn a label map into the literal key "[object Object]".
  //
  // FIRST alias wins on collision, and `invalidChoiceSampleTokens` rejects an ambiguous alias
  // outright. Last-wins was the original and is silently wrong: given
  //   [ { "1033": "Open",    "3082": "Abierto" },
  //     { "1033": "Abierto", "3082": "Cerrado" } ]
  // the alias "Abierto" belongs to BOTH options, and last-wins resolved a sample record's "Abierto"
  // to the SECOND option - the English label of a different choice quietly beating the Spanish label
  // of the one the author meant.
  // Every dictionary here is keyed by an AUTHOR-CONTROLLED string - an option label, a global-choice
  // name, a column schema name - so all three are `Object.create(null)`. On a plain `{}` the label
  // "__proto__" is not merely unwritable (the write hits the prototype SETTER and is dropped): the
  // READ `byLabel['__proto__']` returns `Object.prototype`, which is `!== undefined`. That made
  // `invalidChoiceSampleTokens` accept "__proto__" as a known label and `resolveSampleRecords`
  // resolve it to `Object.prototype`, which serializes into the Web API body as `{}` - a silently
  // corrupted record that passed every gate. Measured: a Choice with options ["__proto__", "Open"]
  // validated clean and produced `{"new_state": {}}`.
  const indexOptions = (options) => {
    const byLabel = Object.create(null);
    // The value an option is written with: its explicit `value`, else 100000000 + its place (normalizeChoiceOptions).
    for (const { value, label } of normalizeChoiceOptions(Array.isArray(options) ? options : [])) {
      for (const alias of labelAliases(label)) {
        if (!Object.prototype.hasOwnProperty.call(byLabel, alias)) byLabel[alias] = value;
      }
    }
    return byLabel;
  };
  const globalByName = Object.create(null);
  for (const g of (spec && spec.globalChoices) || []) {
    globalByName[String(g.name).toLowerCase()] = indexOptions(g.options);
  }
  const map = Object.create(null);
  for (const c of entity.columns || []) {
    // A column with no string schemaName cannot be keyed; validateAppSpec reports it by name
    // ("a column is missing schemaName") - this helper must not crash that report instead.
    if (!c || (c.type !== 'Choice' && c.type !== 'MultiChoice') || typeof c.schemaName !== 'string') continue;
    let byLabel = null;
    if (Array.isArray(c.options) && c.options.length) {
      byLabel = indexOptions(c.options);
    } else if (c.globalChoice && globalByName[String(c.globalChoice).toLowerCase()]) {
      byLabel = globalByName[String(c.globalChoice).toLowerCase()];
    }
    if (byLabel) map[c.schemaName.toLowerCase()] = byLabel;
  }
  return map;
}

// Shared choice-value linter (#4). Returns [{ field, token }] for each Choice/MultiChoice sample VALUE in `record` that is neither a
// declared option label nor a raw integer option value (an author may use the stable option value instead of the label). The hard validator
// (validateAppSpec) and the guardrail linter (spec-lint.js) both call this, so the two gates never diverge. A MultiChoice value is a
// comma-separated token list, a single Choice one token: a label that contains a comma is matched WHOLE first (byLabel[val]), never mis-split.
function invalidChoiceSampleTokens(spec, entity, record) { return choiceTokenChecker(spec, entity)(record); }
// The check above as a function of the record, its index built at the first record it checks and held by nothing but that function.
function choiceTokenChecker(spec, entity) {
  let index = null;
  return (record) => {
    if (!entity || !record || typeof record !== 'object' || Array.isArray(record)) return [];
    index = index || { byField: choiceValueMap(entity, spec), multi: new Set((entity.columns || []).filter((c) => c.type === 'MultiChoice').map((c) => String(c.schemaName).toLowerCase())) };
    const { byField, multi } = index;
    const out = [];
    for (const [field, val] of Object.entries(record)) {
      if (field.startsWith('$') || field === 'statusReason') continue;
      const byLabel = byField[field.toLowerCase()];
      if (!byLabel || typeof val !== 'string') continue; // not a choice column, or already an int
      if (byLabel[val] !== undefined) continue; // whole value is a known label (incl. labels with commas)
      const tokens = multi.has(field.toLowerCase()) ? val.split(',').map((t) => t.trim()).filter(Boolean) : [val];
      for (const tok of tokens) {
        if (tok === '' || /^-?\d+$/.test(tok)) continue; // blank or a raw option int
        if (byLabel[tok] === undefined) out.push({ field, token: tok });
      }
    }
    return out;
  };
}

// The sample records declared for an entity (keyed by schemaName, case-insensitive).
function sampleRecordsFor(spec, entity) {
  const sd = spec.sampleData || {};
  const key = Object.keys(sd).find((k) => k.toLowerCase() === entity.schemaName.toLowerCase());
  return (key && Array.isArray(sd[key]) && sd[key]) || [];
}

// Valid chart types (SDK ChartSeriesType values).
const CHART_TYPES = ['Column', 'Bar', 'Pie', 'Line'];

// Find the OneToMany relationship in the spec whose `referenced` = parentEntity and
// `referencing` = childEntity (case-insensitive on both schema names). Returns the
// relationship object (its `lookup.schemaName` is the @odata.bind nav-property; the
// sub-grid RelationshipName is relationshipSchemaName(rel)), or null when none exists.
function relationshipFor(spec, parentEntity, childEntity) {
  const p = String(parentEntity || '').toLowerCase();
  const c = String(childEntity || '').toLowerCase();
  return (
    (spec.relationships || []).find(
      (r) =>
        r.type === 'OneToMany' &&
        String(r.referenced || '').toLowerCase() === p &&
        String(r.referencing || '').toLowerCase() === c
    ) || null
  );
}

// Resolve WHICH 1:N relationship a sample-data `$parent` / `$parents` bind goes through.
//
// `relationshipFor` returns the FIRST OneToMany declared for the pair, which is right when there is
// only one. A pair can legitimately have TWO - a hierarchy table with both a "parent org" and a
// "group ancestor" self-lookup is the common shape, and self-referencing sample data (#544) makes
// that shape reachable for the first time. Silently binding the first one links the rows through a
// relationship the author did not mean, which asserts something false about the data and is
// invisible in the build output. So an ambiguous bind is an error, and `$parent.lookup` (the
// lookup's schemaName) is how an author resolves it.
//
// Returns { rel, error } and never throws: validateAppSpec pushes `error` at LINT time (the issue's
// point - halting mid-build, after other data is written, is the worst outcome), and the runtime in
// entity-provision.js throws it as a backstop for a build that skipped validation. One function so
// the two cannot drift.
function resolveParentRelationship(spec, parentEntity, childEntity, wanted) {
  const p = String(parentEntity || '').toLowerCase();
  const c = String(childEntity || '').toLowerCase();
  const all = ((spec && spec.relationships) || []).filter(
    (r) => r && r.type === 'OneToMany' &&
      String(r.referenced || '').toLowerCase() === p &&
      String(r.referencing || '').toLowerCase() === c
  );
  const nameOf = (r) => (r.lookup && r.lookup.schemaName) || '';
  const listed = all.map(nameOf).filter(Boolean).map((n) => `'${n}'`).join(', ');
  if (wanted !== undefined && wanted !== null && String(wanted).trim()) {
    const want = String(wanted).trim().toLowerCase();
    const hit = all.find((r) => nameOf(r).toLowerCase() === want);
    if (hit) return { rel: hit, error: null };
    // Name the valid options: the author already knows the name they typed, not the ones that exist.
    return { rel: null, error: `binds parent '${parentEntity}' through lookup '${wanted}', which no OneToMany between them declares \u2014 valid: ${listed || '(none)'}` };
  }
  if (all.length > 1) {
    return { rel: null, error: `declares a parent on '${parentEntity}', but ${all.length} OneToMany relationships connect them (${listed}) \u2014 the bind is ambiguous. Add "lookup": "<schemaName>" to say which one.` };
  }
  return { rel: all[0] || null, error: null };
}

// The 1:N lookup columns a relationship places ON `entityLogical` (the referencing/child side).
// These lookups are NOT part of entities[].columns - they come from relationships[] - so form
// auto-layout and default-view enrichment call this to surface the parent links (otherwise the
// parent lookup is invisible on the form/grid). N:N relationships use an intersect table and place
// no lookup column on either side, so they're excluded. Deduped by logical name; declared order
// preserved. Returns [{ logical, displayName, source, rel }] - `displayName` is the label the column
// carries (see lookupLabelFor), `source` where it came from, and `rel` the relationship it belongs to.
function lookupColumnsFor(spec, entityLogical) {
  const child = String(entityLogical || '').toLowerCase();
  const seen = new Set();
  const out = [];
  for (const r of spec.relationships || []) {
    // A relationship that is not an object is the shape gate's finding; it places no lookup.
    if (!r || r.type !== 'OneToMany') continue;
    if (String(r.referencing || '').toLowerCase() !== child) continue;
    const logical = String((r.lookup && r.lookup.schemaName) || '').toLowerCase();
    if (!logical || seen.has(logical)) continue;
    seen.add(logical);
    const { label, source } = lookupLabelFor(spec, r);
    out.push({ logical, displayName: labelText(label, spec && spec.languageCode) || (r.lookup && r.lookup.schemaName) || logical, source, rel: r });
  }
  return out;
}

// --- 1:N lookup column labels (ADO 6691205) ------------------------------------------------------
//
// A relationship's lookup column is labelled by `relationships[].lookup.displayName`. When the author
// omits it the label used to be whatever the SDK fell back to: the build passed `lookupDisplayName:
// undefined` and the vendored SDK substitutes the REFERENCED table's LOGICAL name -
//     DisplayName: label(opts.lookupDisplayName ?? opts.referencedEntity, lcid)      // "new_project"
// - so the column read "new_project" where a maker expects "Project", and so did every form cell: the
// SDK derives a bound control's label from the column's DisplayName when it pushes. The maker portal
// does the opposite and labels a new lookup with the related table's display name.
//
// ONE rule serves every consumer - the build (what is sent), the form/preview/doc/eval surfaces (what
// is shown) and the rebuild repair (what an old default becomes) - so none can disagree. In order:
//   1. an explicit `lookup.displayName`, string or LCID map, kept as written ('explicit');
//   2. the referenced table's own `displayName` when entities[] declares it, string or LCID map, kept
//      as the map: the SDK serializes a map into one LocalizedLabel per language ('table');
//   3. the display name the ENVIRONMENT reports for a parent whose name the spec cannot give: a table
//      it does not declare - account, contact, systemuser... - or one it declares WITHOUT a displayName
//      that the build does not create (see lookupParentNeedsEnvironment). Only a caller that read it can
//      supply `liveReferencedLabel`, so offline surfaces skip this step ('environment');
//   4. a humanized form of the table's name ("contoso_ProjectPhase" -> "Project Phase"), only when
//      nothing above applies: an offline surface, a failed environment read, or a declared table that
//      has no displayName of its own and is created by the build ('derived').
// A blank explicit label counts as omitted, because every create site already treats it that way
// (`x.displayName || x.schemaName`), so "" and undefined reach Dataverse identically.
//
// `liveReferencedLabel` is ignored when it is only the table's own identifier - its logical name, or its
// schema name as written (exact, case-sensitive: "Contact" is a name, "contact" is not). That is what a
// build writes as the label of a table whose spec sets no displayName, so reading it back is no more a
// name than the humanized fallback is, and using it would reproduce the very label this rule replaces.
function lookupLabelFor(spec, rel, opts = {}) {
  const explicit = rel && rel.lookup && rel.lookup.displayName;
  if (!labelIsMissing(explicit)) return { label: explicit, source: 'explicit' };
  const wanted = String((rel && rel.referenced) || '').toLowerCase();
  const parent = ((spec && spec.entities) || []).find((e) => e && String(e.schemaName || '').toLowerCase() === wanted);
  if (parent && !labelIsMissing(parent.displayName)) return { label: parent.displayName, source: 'table' };
  const live = opts && opts.liveReferencedLabel;
  if (typeof live === 'string' && live.trim() && live !== wanted && !(parent && live === parent.schemaName)) return { label: live, source: 'environment' };
  return { label: humanizeTableName(parent ? parent.schemaName : rel && rel.referenced), source: 'derived' };
}

// Must a build ask the ENVIRONMENT for this lookup's parent name? (It does the asking - this file does no
// I/O.) Meaningful only when the lookup sets no label of its own.
//   * a parent the spec does not declare: always - account, contact, systemuser... have no displayName here;
//   * a parent the spec declares WITH a displayName: never - the spec names it (lookupLabelFor, step 2);
//   * a parent declared WITHOUT one: when the build did not create it. `existing: true` says the table
//     pre-exists (incident is "Case", systemuser is "User", which a humanized "Incident"/"Systemuser" would
//     contradict), and `reused` - the declared tables, lower-case, that the data-model phase found already
//     in the environment - covers one that merely was there. `existing` records ownership, not presence,
//     so a flagged table the build had to create is still labelled by what the build wrote (its schema
//     name, which lookupLabelFor discards) and falls through to the humanized name.
// A declared table the build creates with no displayName has nothing worth reading: it is labelled with
// its own schema name, so the answer would only ever be the identifier.
function lookupParentNeedsEnvironment(spec, rel, { reused } = {}) {
  const wanted = String((rel && rel.referenced) || '').toLowerCase();
  const parent = ((spec && spec.entities) || []).find((e) => e && String(e.schemaName || '').toLowerCase() === wanted);
  if (!parent) return true;
  if (!labelIsMissing(parent.displayName)) return false;
  return parent.existing === true || !!(reused && reused.has(wanted));
}

// A person's name for a table, from its Dataverse name:
//   contoso_ProjectPhase -> "Project Phase"      new_project -> "Project"      account -> "Account"
//   contoso_work_item    -> "Work Item"          contoso_SLA -> "SLA"
// A Dataverse table name is `<publisher prefix>_<name>`; the prefix is bookkeeping, not part of what a
// person calls the table, and a name with no underscore (`account`) has none. A cased schema name
// ("ProjectPhase") splits on its capitals; an all-lowercase logical name has nothing to split on, so
// "budgetline" stays one word - the reason this is the LAST resort rather than the rule.
function humanizeTableName(name) {
  const parts = String(name == null ? '' : name).trim().split('_').filter(Boolean);
  const words = [];
  for (const part of parts.length > 1 ? parts.slice(1) : parts) {
    for (const word of part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' ')) {
      if (word) words.push(word.charAt(0).toUpperCase() + word.slice(1));
    }
  }
  return words.join(' ');
}

// The strings a lookup was labelled with when no label was supplied. All of them are identifiers, never
// something a person writes as a label, which is what lets a rebuild repair them without risking a label a maker
// chose. Which strings count depends on what carries the label, because each is exactly what some build wrote
// THERE and nothing else is:
//   * the COLUMN: the referenced table's LOWER-CASE logical name - what the vendored SDK substitutes for an
//     omitted `lookupDisplayName` (this plugin hands it `referenced` lower-cased). No build wrote anything else on
//     a column, so a column labelled with the lookup's own name is somebody's label, and is never repaired;
//   * the form FIELD: that same name, inherited from the column, or - when the SDK cannot resolve the column at
//     push - the field's own LOWER-CASE logical name, because its control normalization defaults `label` to
//     `fieldName`, which is the lower-case logical name, not the schema name the spec spells with capitals.
//
// Exactly those strings, not their case variants. A match that ignored case would call a correct "Contact"
// (the display name of the table `contact`) an old default: every rebuild would read the label and then the
// table's name to find out it was already right, and a maker's "Contact" on a table the org later renamed
// would be overwritten. A map is never the default either: the old default was written in one language only,
// so a label carrying several was touched since.
const lowerName = (n) => (n == null ? '' : String(n).toLowerCase());
const isExactlyOneOf = (label, names) => typeof label === 'string' && label !== '' && names.includes(label);

function isOldLookupColumnLabel(rel, label) {
  return isExactlyOneOf(label, [lowerName(rel && rel.referenced)]);
}

function isOldLookupFieldLabel(rel, label) {
  return isExactlyOneOf(label, [lowerName(rel && rel.referenced), lowerName(rel && rel.lookup && rel.lookup.schemaName)]);
}

// The child relationships to show as sub-grids on `entityLogical`'s (parent) form: every 1:N where
// this entity is the REFERENCED (parent) side, plus every N:N it participates in. Returns the child
// (the "many"/other side) as [{ childEntity }], deduped, declared order preserved. Used by the opt-in
// forms[].autoSubgrids to give a hub table a "list of its children" grid without hand-authoring each.
function childRelationshipsFor(spec, entityLogical) {
  const parent = String(entityLogical || '').toLowerCase();
  const seen = new Set();
  const out = [];
  for (const r of spec.relationships || []) {
    let child = null;
    if (r.type === 'OneToMany' && String(r.referenced || '').toLowerCase() === parent) {
      child = String(r.referencing || '').toLowerCase();
    } else if (r.type === 'ManyToMany') {
      const a = String(r.entity1 || '').toLowerCase();
      const b = String(r.entity2 || '').toLowerCase();
      if (a === parent) child = b;
      else if (b === parent) child = a;
    }
    if (!child || seen.has(child)) continue;
    seen.add(child);
    out.push({ childEntity: child });
  }
  return out;
}

// The 1:N relationship's SCHEMA name (used for entity provisioning and the
// sub-grid RelationshipName). This MUST be distinct from the lookup attribute's
// schema name - Dataverse rejects a relationship whose name collides with the
// lookup column on the referencing table. Defaults to `<referenced>_<referencing>`,
// with the solution's publisher prefix guaranteed at the front (see
// prefixedRelationshipName) so a relationship to a STANDARD/system table (systemuser,
// account, ...) - which has no custom prefix - still gets a valid, prefixed name that
// Dataverse accepts. An explicit `rel.schemaName` is honored verbatim.
function relationshipSchemaName(rel, publisherPrefix) {
  if (rel && rel.schemaName) {
    return rel.schemaName;
  }
  return prefixedRelationshipName(rel.referenced, rel.referencing, publisherPrefix);
}

// Compose a relationship schema name from two entity schema names, guaranteeing the result starts
// with the solution's publisher prefix. Dataverse REQUIRES a relationship schema name to start with
// the publisher prefix; the naive `<a>_<b>` only satisfies that when `a` is a custom (prefixed)
// table. When `a` is a standard/system table (systemuser, account, ...) the composed name starts with
// the table name instead and Dataverse rejects the create with a 400. So when the composed name
// doesn't already start with `<prefix>_`, prepend it (stripping a redundant prefix from `b` so we
// don't double it). With no prefix supplied the legacy `<a>_<b>` is returned unchanged.
function prefixedRelationshipName(a, b, publisherPrefix) {
  const first = String(a || '').toLowerCase();
  const second = String(b || '').toLowerCase();
  const prefix = String(publisherPrefix || '').toLowerCase();
  const composed = `${first}_${second}`;
  if (!prefix || composed.startsWith(`${prefix}_`)) {
    return composed;
  }
  const secondStripped = second.startsWith(`${prefix}_`) ? second.slice(prefix.length + 1) : second;
  return `${prefix}_${first}_${secondStripped}`;
}

// Find the ManyToMany relationship linking two entities (order-independent), or null.
function manyToManyFor(spec, entityA, entityB) {
  const a = String(entityA || '').toLowerCase();
  const b = String(entityB || '').toLowerCase();
  return (
    (spec.relationships || []).find((r) => {
      if (r.type !== 'ManyToMany') return false;
      const e1 = String(r.entity1 || '').toLowerCase();
      const e2 = String(r.entity2 || '').toLowerCase();
      return (e1 === a && e2 === b) || (e1 === b && e2 === a);
    }) || null
  );
}

// The N:N relationship's SCHEMA name (the intersect/RelationshipName). #3: an N:N is symmetric, so the
// name is composed from the two entity logical names SORTED ALPHABETICALLY - this makes the name STABLE
// regardless of authoring order (the same pair authored `entity1/entity2` either way yields ONE name,
// fixing the V1/V2 reversal that broke a data-load assuming a fixed order). The publisher prefix is then
// guaranteed at the front (see prefixedRelationshipName). An explicit `schemaName` still wins verbatim.
// NOTE: only N:N sorts - a 1:N name (relationshipSchemaName) keeps its semantic `referenced_referencing`
// (parent_child) order and must NOT be sorted.
function manyToManySchemaName(rel, publisherPrefix) {
  if (rel && rel.schemaName) {
    return rel.schemaName;
  }
  const [a, b] = [String(rel.entity1 || '').toLowerCase(), String(rel.entity2 || '').toLowerCase()].sort();
  return prefixedRelationshipName(a, b, publisherPrefix);
}

// The relationship a form's sub-grid for `childEntity` shows - a 1:N where the child holds the lookup, else an N:N
// - as the schema name the grid control carries (`RelationshipName`), or null when the two tables have none. One
// definition for the build, which writes the control, and `--verify`, which looks for it by that name.
function subgridRelationshipName(spec, formEntity, childEntity) {
  const prefix = spec && spec.solution && spec.solution.publisherPrefix;
  const oneToMany = relationshipFor(spec, formEntity, childEntity);
  if (oneToMany) return relationshipSchemaName(oneToMany, prefix);
  const manyToMany = manyToManyFor(spec, formEntity, childEntity);
  return manyToMany ? manyToManySchemaName(manyToMany, prefix) : null;
}

// Effective schema name, or null when the entry cannot name one. An explicit schemaName wins
// verbatim (the same rule relationshipSchemaName / manyToManySchemaName use). Incomplete entries
// are skipped: composing them would yield a shared "_" name and a false collision.
function effectiveRelationshipSchemaName(rel, publisherPrefix) {
  if (!rel || typeof rel !== 'object' || Array.isArray(rel)) return null;
  const explicit = typeof rel.schemaName === 'string' && rel.schemaName.trim() ? rel.schemaName : '';
  if (rel.type === 'ManyToMany') {
    if (explicit) return explicit;
    if (typeof rel.entity1 !== 'string' || !rel.entity1.trim() || typeof rel.entity2 !== 'string' || !rel.entity2.trim()) return null;
    return manyToManySchemaName(rel, publisherPrefix);
  }
  if (rel.type === 'OneToMany') {
    if (explicit) return explicit;
    if (typeof rel.referenced !== 'string' || !rel.referenced.trim() || typeof rel.referencing !== 'string' || !rel.referencing.trim()) return null;
    return relationshipSchemaName(rel, publisherPrefix);
  }
  return null;
}

// Pairs whose EFFECTIVE schema names compare equal, ignoring case.
// Dataverse allows one relationship per name. The RelationshipDefinitions alternate key is
// case-sensitive (a differently-cased spelling 404s), but a create of the other casing still
// collides, so the gate compares the names the build would actually send.
// -> [{ name, first, second }] with name lower-cased and indices into relationships[].
function relationshipNameCollisions(relationships, publisherPrefix) {
  const named = [];
  (Array.isArray(relationships) ? relationships : []).forEach((rel, index) => {
    let name;
    try { name = effectiveRelationshipSchemaName(rel, publisherPrefix); } catch { name = null; }
    if (!name) return;
    named.push({ index, name: String(name).toLowerCase() });
  });
  const hits = [];
  for (let i = 0; i < named.length; i += 1) {
    for (let j = i + 1; j < named.length; j += 1) {
      if (named[i].name === named[j].name) hits.push({ name: named[i].name, first: named[i].index, second: named[j].index });
    }
  }
  return hits;
}

function relationshipEndsBrief(rel) {
  const lc = (v) => String(v || '').toLowerCase();
  if (!rel || typeof rel !== 'object') return 'invalid relationship';
  if (rel.type === 'ManyToMany') return `N:N ${lc(rel.entity1)} <-> ${lc(rel.entity2)}`;
  if (rel.type === 'OneToMany') return `1:N ${lc(rel.referenced)} -> ${lc(rel.referencing)}`;
  return String(rel.type || 'relationship');
}

// Both gates must emit this exact sentence. Built here so they cannot drift.
function relationshipCollisionMessage(relationships, collision) {
  const list = Array.isArray(relationships) ? relationships : [];
  const a = relationshipEndsBrief(list[collision.first]);
  const b = relationshipEndsBrief(list[collision.second]);
  return `relationships[${collision.first}] (${a}) and relationships[${collision.second}] (${b}) both use the schema name '${collision.name}'. Dataverse allows one relationship per name, so the second would not be created. Give one of them an explicit "schemaName".`;
}

// Turn author-friendly sample records into Web-API bodies: Choice / MultiChoice values written as labels ("Platinum", or "Low,High" for
// multi-select) are resolved to their option ints - for inline-option AND global-choice columns (pass `spec` so global choices resolve).
// Everything else passes through unchanged (raw ints, strings, booleans, ISO dates, and unknown tokens all still work).
function resolveSampleRecords(entity, records, spec) { const resolve = sampleRecordResolver(entity, spec); return (records || []).map(resolve); }
// The resolution above as a function of one record (schema-feature-contract.js choiceRecordResolver, which sets `report.identity`).
function sampleRecordResolver(entity, spec, report = {}) { return choiceRecordResolver(entity, choiceValueMap(entity, spec), report); }

// Valid validation profiles (app-spec-data.js): `deploy` (default) is the strictest; see docs/app-builder-design.md section 7.1.
const { VALIDATION_PROFILES } = require('./app-spec-data.js');

// What a page does when a user opens it straight from the app navigation with no caller input.
// Every page is sitemap-placed, so this state is always reachable for a page that declares
// `pageInput`; these are the two honest answers.
//   selector   - render a picker/list so the user can choose the record the page needs.
//   emptyState - render an explanatory empty state ("open a row from X to see its detail").
const DIRECT_ENTRY_BEHAVIORS = ['selector', 'emptyState'];

// Per-column grid data visualization (PREVIEW). MIRRORS the vendored SDK's `ColumnVisualizationType`
// (scripts/vendor/cds-maker-sdk.d.ts) exactly - widening here without widening there produces a mid-build throw.
//
// Semantics are per COLUMN, not per view: the platform renders the graphic in EVERY grid and view
// that shows the column, which is why this lives on `entities[].columns[]` rather than on `views[]`.
// Persisted as a `controlconfiguration` row bound to the attribute.
//
// `None` is the platform default (plain text) and is accepted so a spec can explicitly CLEAR a
// visualization set by an earlier build or by a maker in the portal. OMITTING the field is NOT the
// same as `None`: an omitted column is left exactly as deployed, because converging every undeclared
// column to "plain text" would cost one extra read per column on every build to find out whether
// there was anything to clear.
const COLUMN_VISUALIZATIONS = ['None', 'RadialDial', 'LineChart', 'HeatMap', 'StarRating'];

// Whole Number display Format (AB#6648522). MIRRORS the vendored SDK's `integerFormat` union
// (scripts/vendor/cds-maker-sdk.d.ts) exactly, same reasoning as COLUMN_VISUALIZATIONS above - widening one without
// the other produces a mid-build InvalidArgumentError instead of a spec-gate rejection.
//
// 'None' is the platform default (plain integer). It is accepted here, same as visualization's
// 'None', so a spec can explicitly clear a Format set by an earlier build or a maker in the portal.
// Unlike visualization, this is Integer-type-only - the SDK throws InvalidArgumentError for any
// other numeric type (BigInt/Decimal/Double/Money), so validated below alongside the enum check.
const INTEGER_FORMATS = ['None', 'Duration', 'TimeZone', 'Language', 'Locale'];

// Business rules. These MIRROR the vendored SDK's supported slice.
//
// The list is the SDK's operator TABLE, not a subset of it, and that table is the authority for a
// sharp reason: the serializer resolves an operator with
// `Uf[operator] ?? WorkflowConditionOperator.Equal`, so an operator it does not know becomes
// **Equals**. `IsGreaterThan` is in the table; `GreaterThan` is not - writing the latter silently
// deploys an equality test. That is a wrong rule behind a green build, which is exactly what this
// gate exists to prevent, so `business-rules.test.js` pins this list against the bundle's own table.
//
// The list was four entries long for a long time. That was never a platform limit: the SDK used to
// fall back to a client-side workflow-XAML compiler that could only express those four, and the
// restriction outlived it. The compiler has been deleted upstream, so the JSON path's full table is
// available.
const BUSINESS_RULE_OPERATORS = [
  'Equals', 'DoesNotEqual',
  'IsGreaterThan', 'IsGreaterThanEqualTo', 'IsLessThan', 'IsLessThanEqualTo',
  'Contains', 'DoesNotContain',
  'BeginsWith', 'DoesNotBeginWith', 'EndsWith', 'DoesNotEndWith',
  'On', 'NotOn',
  'ContainsData', 'DoesNotContainData',
];
// Nothing is blocked at present. Kept (empty) so a future platform-side breakage can be re-declared
// here with an explanation, rather than being folded into "unknown operator".
const BUSINESS_RULE_BLOCKED_OPERATORS = new Set([]);
// Operators that take NO value: they test presence, so a `value` would be meaningless. Measured -
// the serializer emits an EMPTY right-hand operand list for exactly these two.
const BUSINESS_RULE_VALUELESS_OPERATORS = new Set(['ContainsData', 'DoesNotContainData']);
// action type -> the field carrying its payload. `null` = no payload (none currently).
//
// The SDK models seven action types (adding `SetDefaultValue`, `ShowErrorMessage` and
// `Recommendation`), and all seven were measured serializing correctly through the real bundle.
// They are deliberately NOT exposed yet: each needs new mapping in `businessRuleDef`, and business
// rules cannot be exercised end to end on an environment that does not declare
// `CreateProcessWithWfomJson` - which is the environment this was developed against. Shipping
// mapping code that has never round-tripped against the platform is how a rule deploys and quietly
// does the wrong thing. Expose them from an environment where they can be live-verified.
const BUSINESS_RULE_ACTIONS = { SetVisibility: 'visible', LockUnlock: 'lock', SetBusinessRequired: 'required', SetFieldValue: 'value' };
const BUSINESS_RULE_ACTION_TYPES = Object.keys(BUSINESS_RULE_ACTIONS);
// The three shapes above that a DECLARED business rule takes (host/rule-settlement.js compiles, proves and live-verifies them as
// one managed workflow). An undeclared rule still refuses them, for the reason above.
const DECLARED_RULE_ONLY_ACTION_TYPES = ['SetDefaultValue', 'ShowErrorMessage', 'Recommendation'];
// Boolean-payload actions, so a string "false" (truthy in JS) is rejected rather than silently
// inverting the author's intent - the same trap `app.newLook` validation exists to close.
const BUSINESS_RULE_BOOLEAN_ACTIONS = new Set(['SetVisibility', 'LockUnlock', 'SetBusinessRequired']);
// `valueWorkflowType` in SDK terms: how the platform should interpret the literal. Named `dataType`
// in the App Spec because `valueType` in the SDK means something else (Value vs Field vs Lookup),
// and only `Value` is supported - so exposing that name would invite a distinction authors cannot use.
//
// This list has NO counterpart in the bundle any more, and nothing pins it. It used to mirror the
// XAML compiler's literal-type map, which this SDK uptake deleted along with the compiler.
//
// MEASURED against the replacement JSON path: `dataType` is IGNORED. Across all ten tokens below -
// and a made-up one - on both the condition path and the SetFieldValue action path, the serializer
// emits WorkflowAttributeType String ("14") every time:
//   let r = valueType==='Lookup' ? ... : valueType==='Clear' ? (valueWorkflowType ?? String)
//                                    : WorkflowAttributeType.String
// So this is a curated closed set kept for two reasons only: it catches a typo at the spec gate, and
// it keeps the surface forward-compatible if the SDK starts honouring the field. Do NOT add a token
// on the assumption a test will validate it against the SDK - no such test can exist while there is
// nothing to validate against. `business-rules.test.js` instead pins the measured no-op.
const BUSINESS_RULE_DATA_TYPES = ['String', 'Memo', 'Picklist', 'State', 'Status', 'Boolean', 'Integer', 'Double', 'Decimal', 'Money'];
// Only entity scope is supported. A form-scoped rule needs `processtriggerscope 1` plus a form id,
// which cannot be resolved before the forms phase has run.
const BUSINESS_RULE_SCOPES = ['Entity'];

// --- Business process flows (BPF) ---------------------------------------------------------------
//
// A BPF is a `workflows` row (category 4 / type 1 / businessprocesstype 0) whose XAML the platform
// reads to materialize the read-only `processstage` rows. The vendored SDK owns that serialization;
// the plugin owns the judgment below.
//
// v1 is deliberately a SINGLE-ENTITY, linear flow: ordered stages, each with ordered steps bound to
// columns of that same entity. The SDK's artifact additionally models `category`, `nextStageId`,
// `relationshipName`, `branch` and stage `actions`, and those are NOT exposed here: cross-entity
// stages and branching change what the flow MEANS and need live verification per shape before being
// offered. Offering a knob the build cannot verify is how a spec deploys something the author did not
// mean. The SDK's `securityRoles` started on this list and has since shipped, in a different shape:
// persona names rather than role ids (validateBpfSecurityRoles below), applied by the `security`
// phase - the grants are privileges on the backing table that ACTIVATION creates, so they can only be
// written once both the flow and the personas' roles exist.
const BPF_STATUSES = ['Active', 'Draft'];

// `businessProcessFlows[].securityRoles` - who may run a flow. #513.
//
// The mechanic is NOT the one `forms[].securityRoles` uses. A form's roles live inside its formxml;
// a flow's live on a TABLE. Activating a flow makes the platform create an org-owned backing table,
// and holding privileges on that table is what lets a persona run the process.
//
// Three things measured live against a real environment before this surface was designed, because
// #513 asked for exactly that - and two of them contradict what the issue assumed:
//
//   1. The backing table's logical name is EXACTLY `bpfUniqueName(flow.name)`, the derivation this
//      file already duplicates for its collision check. The issue expected it to need resolving from
//      the deployed workflow's `uniquename`; measured, `uniquename` IS the derived value, so nothing
//      has to be read back and the grant can be planned before the flow exists.
//   2. The table is ORGANIZATION-OWNED and every privilege it exposes reports
//      `CanBeGlobal: true, CanBeLocal: false, CanBeDeep: false, CanBeBasic: false`. So there is no
//      `scope` to author - Global is the only depth the platform will accept, and requesting any
//      other is rejected by the SDK. (This is also why the SDK's own internal BPF role helper
//      hardcodes `Depth: "Global"`: a platform constraint, not a shortcut.)
//   3. The exposed privileges are Create, Read, Write, Delete, Append and AppendTo - no Assign or
//      Share, which org-owned tables do not have.
//
// So the surface is deliberately just `{ personas: [...] }`: the same key name and the same persona
// idiom as forms, minus every knob that would be a lie here. `everyone`, `fallbackForm` and `order`
// are formxml concepts and are rejected by name rather than ignored.
const BPF_SECURITY_ROLE_KEYS = new Set(['personas']);
// The access a persona needs on the backing table to run the flow. Fixed, not authorable: these are the four the platform's own BPF
// role reconciliation grants, and a partial set produces a flow a user can see but not advance - a worse outcome than not granting at
// all. Frozen where defined: the grant boundary checks every flow grant against exactly these four, so no caller may change them.
const BPF_ROLE_ACCESS = Object.freeze(['create', 'read', 'write', 'delete']);

function validateBpfSecurityRoles(flow, spec, label, errors) {
  const sr = flow && flow.securityRoles;
  if (sr === undefined) return;
  if (!sr || typeof sr !== 'object' || Array.isArray(sr)) {
    errors.push(`${label}: securityRoles must be an object like { "personas": ["Dispatcher"] }`);
    return;
  }
  for (const k of Object.keys(sr)) {
    if (BPF_SECURITY_ROLE_KEYS.has(k)) continue;
    const formOnly = k === 'everyone' || k === 'fallbackForm' || k === 'order';
    errors.push(`${label}: securityRoles has unknown key '${k}'`
      + (formOnly
        ? ` \u2014 that is a forms[].securityRoles concept written into formxml. A flow's access is a PRIVILEGE on its backing table, so there is no <Everyone /> equivalent and no ordering; list the personas that may run it.`
        : ` (allowed: ${[...BPF_SECURITY_ROLE_KEYS].join(', ')})`));
  }
  if (!Array.isArray(sr.personas) || sr.personas.some((p) => typeof p !== 'string' || !p.trim())) {
    errors.push(`${label}: securityRoles.personas must be an array of persona names`);
    return;
  }
  if (!sr.personas.length) {
    // Unlike a form - which is offered to everyone until it is restricted - a flow is reachable by
    // NOBODY until a privilege is granted, so an empty list is not a no-op, it is a request that
    // cannot be satisfied. Say so rather than silently granting nothing.
    errors.push(`${label}: securityRoles.personas is empty \u2014 a flow's backing table grants access to nobody by default, so an empty list would leave the flow unusable. List at least one persona, or omit securityRoles and grant access in Maker.`);
    return;
  }
  const declared = new Set((spec.personas || []).map((p) => String(canonicalPersonaName(p) || '').toLowerCase()));
  for (const p of sr.personas) {
    if (!declared.has(String(p).trim().toLowerCase())) {
      errors.push(`${label}: securityRoles names persona '${p}', which is not declared in personas[]`);
    }
  }
  const dupes = sr.personas.map((p) => String(p).trim().toLowerCase()).filter((p, i, a) => a.indexOf(p) !== i);
  if (dupes.length) errors.push(`${label}: securityRoles lists persona '${dupes[0]}' more than once`);
  // A DRAFT flow has no backing table: the table is created by ACTIVATION (measured). Granting on it
  // would fail against a table that does not exist, so this is an authoring error, not a runtime one.
  if (flow.status === 'Draft') {
    errors.push(`${label}: securityRoles cannot be applied to a Draft flow \u2014 the backing table that carries the privileges is created by ACTIVATION, so there is nothing to grant on yet. Set status "Active", or drop securityRoles.`);
  }
}

// Mirror of the vendored SDK's BPF `uniquename` derivation:
//   uniqueName || `new_${name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'businessprocessflow'}`
// Two properties of it drive the collision check below, and both are easy to get wrong:
//   * it IGNORES the entity, so two flows on DIFFERENT tables can derive one unique name; and
//   * it strips case and punctuation, so "Ticket Handling" and "ticket-handling" derive the same one.
// The plugin does not supply an explicit `uniqueName` (bpfDef leaves it to the SDK), so an author has
// no way to disambiguate. This is not merely a name clash: ACTIVATION creates an org-owned backing
// TABLE named after the derived value, so the second flow cannot deploy at all.
function bpfUniqueName(name) {
  const normalized = String(name === undefined || name === null ? '' : name).toLowerCase().replace(/[^a-z0-9]/g, '');
  return `new_${normalized || 'businessprocessflow'}`;
}

// The keys a stage / step may carry. Everything else is REJECTED rather than dropped: the SDK's own
// normalizers copy a fixed key set (stage: id/name/entityLogicalName/steps + category/nextStageId/
// relationshipName/actions/branch; step: id/name/fieldName/required) and discard the rest, so an
// unmapped key an author wrote - a stage `branch`, or the very plausible `fieldLogicalName` instead of
// `field` - would otherwise validate clean and deploy as if it had never been written.
const BPF_STAGE_KEYS = new Set(['name', 'entity', 'steps']);
const BPF_STEP_KEYS = new Set(['name', 'field', 'required']);
// Hard ceilings the vendored SDK enforces on a BPF. Pinned here so an over-large flow is a spec
// error, not a throw from inside the bundle in a late build phase.
const BPF_MAX_STAGES = 30;
const BPF_MAX_STEPS = 30;

// The keys an `entities[]` table may carry. Everything else is REJECTED rather than dropped.
//
// Entities were the one authorable block with NO allow-list, and the gap was not theoretical: the
// two most natural ways to ask for a second language - `entities[].languageCode` and
// `entities[].localizedLabels` - both validated clean and were then silently ignored, so an author
// asking for one table in Spanish got a SUCCESSFUL build with the request dropped and nothing
// reporting the loss (#537). Neither key is read anywhere in scripts/ or scripts/lib/.
//
// They cannot be honoured today, which is precisely why they must fail loudly rather than validate
// clean. The authoring language is BUILD-WIDE: provisionDataModel resolves ONE LCID and passes it to
// every createTable / createColumn / createGlobalOptionSet / insertStatusValue / createRelationship /
// createAlternateKey call, and the SDK takes it as a CONSTRUCTION-TIME option (the App/Form/Dashboard
// adapters bake it in), so a per-table language would need a second SDK instance. Multi-language
// labelling is blocked a layer lower still - the SDK's label serializer emits a ONE-element
// LocalizedLabels array by design, and pushing an artifact read under a different LCID throws
// ARTIFACT_LANGUAGE_MISMATCH.
//
// This list is the set the build actually READS. Adding a key here without a reader would re-open
// the very silent-drop hole it exists to close.
const ENTITY_KEYS = new Set([
  'schemaName', 'displayName', 'pluralName', 'description', 'primaryAttribute', 'columns',
  'hasNotes', 'quickCreate', 'existing', 'enrichDefaultViews',
  'vectorIcon', 'iconDescription', 'icon',
  'statusReasons', 'alternateKeys', 'mainFormOrder',
  'searchEnabled', 'changeTrackingEnabled', 'duplicateDetectionEnabled',
  'quickFind',
]);

// What to write INSTEAD, for the keys an author is most likely to reach for. A bare "unknown key"
// names the mistake but not the fix, and for these two the fix is not guessable from the schema.
//
// Prototype-less on purpose: the lookup key comes from the SPEC, so a table carrying `constructor`
// or `toString` would otherwise inherit a value from Object.prototype and splice
// "function Object() { [native code] }" into the error message.
const ENTITY_KEY_HINTS = Object.assign(Object.create(null), {
  languageCode: ' \u2014 the authoring language is build-wide, not per-table: set the spec-level `languageCode`, which applies to every table',
  localizedLabels: ' \u2014 write the LCID map on the label FIELD itself (e.g. "displayName": { "1033": "Baseline", "3082": "L\u00ednea base" }), not in a separate per-table block; see references/app-spec-schema.md \u2192 "Localized labels"',
});

// The keys of a table's `primaryAttribute`: exactly what the build reads from it - the name column's schema name and label for the
// table's create, its number format (autoNumberFormat), its level (required) and its length (maxLength) - and what a download writes
// (primaryColumnOptionFields). The same rule as ENTITY_KEYS one level down: any other key used to validate clean and be ignored, so a
// `maxlength`, an `autonumberFormat` or a `requiredLevel` made the table without the length, the format or the level its author wrote.
// Frozen, in the order the messages list them.
const PRIMARY_ATTRIBUTE_KEYS = Object.freeze(['schemaName', 'displayName', 'autoNumberFormat', 'required', 'maxLength']);

// What to write instead, for a key a near spelling cannot explain. Prototype-less for the reason ENTITY_KEY_HINTS is: the lookup key
// comes from the spec. `type` is the one most likely to look harmless - the name column has no type to choose, so `"AutoNumber"` there
// made a plain text name.
const PRIMARY_ATTRIBUTE_KEY_HINTS = Object.assign(Object.create(null), {
  requiredLevel: ' \u2014 the level is \'required\': true, "recommended" or false',
  type: " \u2014 the primary name column is always a single line of text: leave 'type' out (for an auto-numbered name, give 'autoNumberFormat')",
});

// The findings for the keys of one table's `primaryAttribute`, each with `label` (how the caller names the table) in front: one per
// unknown key, naming the key it most likely meant (a written hint first, then the shared single-edit matcher, which also settles a
// casing slip such as `maxlength`) and the allowed keys. Nothing for a value that is not a plain object - the caller's
// `primaryAttribute.schemaName` check already reports that, and `Object.keys('x')` would turn it into a bogus "unknown key '0'".
// The ONE rule behind both gates - validateAppSpec and the provision-entities input validator - so that neither accepts what the other
// refuses. Enumerating is guarded because the object comes from the caller, and a validator RETURNS problems rather than throw them.
function primaryAttributeKeyProblems(primaryAttribute, label) {
  if (!primaryAttribute || typeof primaryAttribute !== 'object' || Array.isArray(primaryAttribute)) return [];
  let keys;
  try {
    keys = Object.keys(primaryAttribute);
  } catch {
    return [`${label}: primaryAttribute could not be inspected \u2014 enumerating its keys threw`];
  }
  const hintFor = (key) => {
    if (PRIMARY_ATTRIBUTE_KEY_HINTS[key]) return PRIMARY_ATTRIBUTE_KEY_HINTS[key];
    const near = nearestName(key, PRIMARY_ATTRIBUTE_KEYS.map((k) => k.toLowerCase()));
    const meant = near && PRIMARY_ATTRIBUTE_KEYS.find((k) => k.toLowerCase() === near);
    return meant ? ` \u2014 did you mean '${meant}'?` : '';
  };
  return keys.filter((key) => !PRIMARY_ATTRIBUTE_KEYS.includes(key))
    .map((key) => `${label}: unknown key '${key}' on primaryAttribute${hintFor(key)} (allowed: ${PRIMARY_ATTRIBUTE_KEYS.join(', ')})`);
}

// The most characters a table's primary name column may be asked for. A single line of text elsewhere in a table takes up
// to 4,000, but the name column of a table does not: asked for more than 850 in a table create that also carried other columns, the
// platform refuses it - HTTP 400, "The maximum length of Primary attribute 'new_name' is 4000. The maximum allowed limit
// is 850." (live-measured, with 4000 asked for). `primaryAttribute.maxLength` was accepted and ignored until the build
// began sending it, so a value the platform cannot take is refused at the spec gate rather than part-way through a build.
// See: https://learn.microsoft.com/en-us/power-apps/maker/data-platform/types-of-fields
const PRIMARY_NAME_MAX_LENGTH = 850;

// Why a `primaryAttribute.maxLength` cannot be used, or null when it can; an omitted one is fine (the build then asks for
// 100, as it always has). The ONE rule behind both gates - validateAppSpec and the
// provision-entities input validator, the entry point of /genpage and /app-builder - so that neither accepts what the other
// refuses. `!== undefined`, so an explicit null or 0 is refused rather than read as "not given".
function primaryNameLengthProblem(length) {
  if (length === undefined) return null;
  if (Number.isInteger(length) && length >= 1 && length <= PRIMARY_NAME_MAX_LENGTH) return null;
  return `primaryAttribute.maxLength must be a whole number from 1 to ${PRIMARY_NAME_MAX_LENGTH} (got ${describeSpecValue(length)})`;
}

// A column of type `AutoNumber` needs a format to be created with. The SDK refuses to create one without - an InvalidArgumentError raised before
// any request, for a missing, null, empty or blank format (measured against the vendored bundle for createColumn and createColumns alike; a format
// that is not a string does not get that far: the SDK throws a TypeError of its own) - where the SDK it replaced created a plain text column,
// which is all an autonumber column is until it carries a format.
// See: https://learn.microsoft.com/en-us/power-apps/maker/data-platform/autonumber-fields
// So a spec with an AutoNumber column and no format used to build, as text, and now halts the data-model phase at that column, after the solution
// and the tables exist. It is refused here instead, where nothing has been written, with both ways out: give the column a format, or declare it
// `Text`, which is also what a column an earlier release made from such a spec is.
//
// The ONE rule behind both gates - validateAppSpec and the provision-entities input validator, the entry point of /genpage and /app-builder - so
// that neither accepts what the other refuses. Each puts the table and the column in front of the text it returns (null when the column is fine).
// It looks at the AutoNumber TYPE only: a `Text` column that carries an `autoNumberFormat` is built as it always was (the format is not passed on),
// and the primary name column keeps its own rule - an absent or blank `primaryAttribute.autoNumberFormat` has always meant a plain text name column
// (the table create sends no format for it), a valid spec that builds as before. A format with no {SEQNUM} token stays the lint's warning.
function autoNumberFormatProblem(column) {
  if (!column || column.type !== 'AutoNumber') return null;
  const format = column.autoNumberFormat;
  let found;
  if (format === undefined || format === null) found = 'missing';
  else if (typeof format !== 'string') found = `not a string (got ${describeSpecValue(format)})`;
  else if (!format.trim()) found = 'blank';
  else return null;
  return `is an AutoNumber column but its autoNumberFormat is ${found} \u2014 give it a format such as "C-{SEQNUM:5}", or use type "Text" for a plain text column`;
}

// What a column's - or the primary name column's - `required` may be: true (Dataverse's ApplicationRequired, "Business Required"), "recommended"
// (Recommended) or false (None); or nothing, which asks nothing of a new column's create (it is created not required) and leaves an existing column as
// it is. The build reads exactly these (REQUIRED, host/entity-provision.js) and took every other value for None, so every other value was a silent
// one: `"ApplicationRequired"`, `"true"`, `"required"`, `"Recommended"`, `1` or `null` made a new column not required and, on an existing column -
// which the build reconciles whenever the spec states a `required` - wrote None where the level differed, demoting a column a maker had made
// Business Required. Refused here instead, naming what was written and what to write. `undefined` is "not stated", as it is for every optional
// field of the spec (JSON cannot carry one), and the build reads it that way too (hasExplicitRequired).
// Not the other `required`s of a spec: a business process flow step's (a boolean, gated where the flow is), a business rule's SetBusinessRequired
// action's, a form's.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/attributerequiredlevel
// The ONE rule behind both gates, like autoNumberFormatProblem; the callers put the column - or `primaryAttribute.required` - in front of the text it
// returns.
function requiredValueProblem(value) {
  if (value === undefined || value === true || value === false || value === 'recommended') return null;
  // The usual slips are the names Dataverse gives the levels, a boolean written as text, and a flag written as a number.
  const spelled = typeof value === 'string' ? value.trim().toLowerCase() : value;
  let hint;
  if (['applicationrequired', 'true', 'required', 'yes', 1].includes(spelled)) hint = 'write true for a required column';
  else if (spelled === 'recommended') hint = 'write "recommended" for a recommended column';
  else if (['none', 'false', 'no', 'optional', 0].includes(spelled)) hint = 'write false for a column that is not required';
  else hint = 'true makes a column required, "recommended" makes it recommended and false makes it not required';
  return `must be true, false or "recommended" (got ${describeSpecValue(value)}) \u2014 ${hint}; omit the key to leave an existing column's level as it is`;
}

// The length the spec asks for a table's primary name column, or undefined when it does not ask. The build, its dry-run plan
// and its progress total all key on this one answer - it decides whether the build has a "primary column length" step for
// the table - so they cannot disagree about it (the same arrangement as quickCreateEnabledFor).
function askedPrimaryNameLength(entity) {
  const asked = entity && entity.primaryAttribute && entity.primaryAttribute.maxLength;
  return asked === undefined || asked === null ? undefined : asked;
}

// Whether an alternate key is over its table's primary name column while the spec asks that column for a length (askedPrimaryNameLength):
// the key is then in the way of the length. The platform validates a key when it is created, and a key may hold at most 1,700 bytes
// (KEY_BYTES_LIMIT) - 2 for each character of a text column.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/define-alternate-keys-entity#create-alternate-keys
// A new table's name column is created asking for a length, but some environments make it 850 characters (1,700 bytes) whatever is
// asked (DEFAULT_PRIMARY_NAME_LENGTH, host/entity-provision.js) - the whole of what a key may hold, so a key over it and another column
// can be created only once the build has set the length the spec asks for (keyHasRoomOnlyAfterLength). Matched case-insensitively: a
// column's logical name is its schema name in lower case.
function keyNeedsNameLength(entity, key) {
  if (askedPrimaryNameLength(entity) === undefined || !key || !Array.isArray(key.columns)) return false;
  const name = String(entity.primaryAttribute.schemaName || '').toLowerCase();
  return name !== '' && key.columns.some((column) => String(column).toLowerCase() === name);
}

// Whether a label goes out in ONE language: what the SDK sends for it is a single `LocalizedLabels` entry. The SDK writes a plain string as one
// entry in the language the build writes in, and a language map as one entry per language it names, so a string and a map that names one
// language are the same request, byte for byte, whichever language that is. What decides is what is sent - not the shape of the value, and not
// the language the build is authored in, which a map does not use (it names its own) and a string takes: the same request is the same label
// under every authoring language, so where its key is made cannot depend on it. A map that names several languages or none, or a name that is
// not an LCID, is not one label.
function labelGoesOutInOneLanguage(value) {
  if (!isLocalizedLabelMap(value)) return true;
  const languages = Object.keys(value);
  return languages.length === 1 && /^[1-9]\d*$/.test(languages[0]);
}

// Whether an alternate key must wait for its table's primary name column to get the length the spec asks for. The one rule behind the
// data-model phase and both plans, so that they cannot disagree about where such a key is made: true when the key needs the length
// (keyNeedsNameLength) and its label goes out in ONE language (labelGoesOutInOneLanguage).
//
// The build sets the length LAST in the phase: the SDK's update reads the column with its labels, and a read that carries labels ahead of
// a create that carries several languages is what makes Dataverse keep only the base one. A key with one label has nothing for such a read
// to strip, so it may follow the step; a key labelled in several languages keeps the place it has always had, ahead of it - except where
// the environment made the name column too long for the key to fit beside the others, which only the environment can say
// (keyHasRoomOnlyAfterLength, decided by the build from the length it reads) - and where the platform then refuses it for the length of
// its column, the build says so (alternateKeyAheadOfLength, host/entity-provision.js).
//
// It does not depend on the language the build writes in, so the dry run and the apply cannot disagree about it however either is given one.
//
// This is the half of the rule the spec decides. The other half is the build's: a table that already existed is never written to, so
// its keys are made where they always were, and only a table whose length is still to be set (one this build created, or one a failed
// attempt of the same build left unset) makes its keys wait.
function keyWaitsForNameLength(entity, key) {
  return keyNeedsNameLength(entity, key) && labelGoesOutInOneLanguage(key.displayName);
}

// The most bytes an alternate key may hold. The platform's own answer to a key that is too large names the limit - HTTP 400, code 0x80060895:
//   { "error": { "code": "0x80060895", "message": "Index size exceeded the size limit of 1700 bytes. The key is too large. Try removing some columns or making the strings in string columns shorter." } }
// That was measured at 1,700 bytes: a key over a name column of 850 characters (2 bytes each, the most a name column may have: PRIMARY_NAME_MAX_LENGTH)
// alone was accepted, and one that held any other column beside it - even one of a single character - was refused. Microsoft Learn documents 900
// bytes, so this number is what one environment answered, not a promise about all of them: the build uses it only to know that a key CANNOT fit in a
// place (keyHasRoomOnlyAfterLength) - never to refuse one, which the platform does.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/define-alternate-keys-entity#create-alternate-keys
const KEY_BYTES_LIMIT = 1700;

// The length the SDK gives a text column it is asked to create without one. The attribute it sends for a `string` and for an `autonumber` column
// alike is built with `MaxLength: t.maxLength ?? 100` (vendor/cds-maker-sdk.core.cjs, for createColumn and createColumns).
const SDK_TEXT_MAX_LENGTH = 100;

// The `maxLength` the build passes on to the SDK when it creates a column of the spec, or undefined when it passes none: only a column that names its
// type `Text` or `Memo` carries one, and only a value that is truthy, as written - the platform judges it. So an auto-number column, and a column that
// gives no type (which the build creates as text all the same), are made SDK_TEXT_MAX_LENGTH characters long whatever `maxLength` the spec writes for
// them. The ONE rule behind what the build sends (columnOptions, host/entity-provision.js) and the length a key counts a column at (keyBytesAtLeast), so
// that a key is never sized from a length the build does not create.
function maxLengthSent(column) {
  return column && (column.type === 'Text' || column.type === 'Memo') && column.maxLength ? column.maxLength : undefined;
}

// The types of the spec the build creates as a single line of text - a StringAttributeMetadata, which a key holds at 2 bytes a character: `Text`, which
// is also what a column that gives no type is made as (SDK_COLUMN_TYPE[c.type || 'Text'], host/entity-provision.js), and `AutoNumber`, a text column
// with a format.
const TEXT_COLUMN_TYPES = new Set(['Text', 'AutoNumber']);

// How many characters long the build creates a column of the spec that it creates as a single line of text, or undefined for a column it creates as
// something else (or not at all): the length it sends (maxLengthSent), else the SDK's. A value it sends that is not a whole number of characters is
// the platform's to refuse or to read as it will, so it counts for the one character every text column has.
function textLengthCreated(column) {
  if (!column || typeof column !== 'object' || !TEXT_COLUMN_TYPES.has(column.type || 'Text')) return undefined;
  const sent = maxLengthSent(column);
  if (sent === undefined) return SDK_TEXT_MAX_LENGTH;
  return Number.isInteger(sent) && sent > 0 ? sent : 1;
}

// The fewest bytes a key holds when its table's name column is `nameLength` characters long: a floor, so that what it shows is certain. Each column
// counts as the build creates it. A single line of text takes 2 bytes for each character - the name column at the length the environment made it, and a
// column of the spec at the length the build creates it with (textLengthCreated: a `Text` column's `maxLength`, else 100; an auto-number column, and a
// column that gives no type, 100 whatever `maxLength` they carry). Every other column counts for 1 byte: a column of another type a key can hold -
// Integer, Decimal, DateTime, Choice, a lookup - whose size the limit was not measured with, and one the spec does not describe. That can leave the
// floor under what the platform counts, never over it, and it changes nothing for a key that fits at the length the spec asks: beside a name column of
// 850 characters, 1,700 bytes by themselves, one byte is already too much, and at the length asked such a key's floor is within the limit whatever its
// other columns take. A key whose floor is over KEY_BYTES_LIMIT cannot fit; one whose floor is under it may or may not, and the platform decides.
// Never throws: a key or an entity that is not what it should be holds what can be counted of it.
function keyBytesAtLeast(entity, key, nameLength) {
  const name = String((entity && entity.primaryAttribute && entity.primaryAttribute.schemaName) || '').toLowerCase();
  const declared = (entity && Array.isArray(entity.columns)) ? entity.columns : [];
  let bytes = 0;
  for (const column of (key && Array.isArray(key.columns)) ? key.columns : []) {
    const logical = String(column).toLowerCase();
    if (name !== '' && logical === name) {
      bytes += 2 * (Number.isInteger(nameLength) && nameLength > 0 ? nameLength : 1);
      continue;
    }
    const length = textLengthCreated(declared.find((c) => c && String(c.schemaName).toLowerCase() === logical));
    bytes += length === undefined ? 1 : 2 * length;
  }
  return bytes;
}

// Whether the key cannot fit while the name column is `nameLength` characters long (see keyBytesAtLeast).
const keyCannotFitAt = (entity, key, nameLength) => keyBytesAtLeast(entity, key, nameLength) > KEY_BYTES_LIMIT;

// Whether the length of the name column decides where a key can be made: the key holds the name column (keyNeedsNameLength), cannot fit while that column
// is as long as a name column can be - PRIMARY_NAME_MAX_LENGTH characters are KEY_BYTES_LIMIT bytes by themselves, so any other column in the key is
// too much - and may fit at the length the spec asks. Only then can the length the environment made of the column (850 where it ignores the length asked
// of the create) keep the platform from taking the key, and only then can setting the length first change the platform's answer. A key over the name
// column alone always fits, and one that cannot fit at the length asked either would be refused after the length step as well: waiting helps neither.
// This is the half the spec decides; the other is the length the environment made, which the build reads.
function keyHasRoomOnlyAfterLength(entity, key) {
  return keyNeedsNameLength(entity, key)
    && keyCannotFitAt(entity, key, PRIMARY_NAME_MAX_LENGTH)
    && !keyCannotFitAt(entity, key, askedPrimaryNameLength(entity));
}

// The keys the build READS on each `appShell` level (appDef, sdk-build.js), for the same reason as
// ENTITY_KEYS (#537). The levels name their title differently - areas and groups take `label`,
// subareas take `title` - and a key with no reader was accepted and dropped: an area written with
// `title` deployed untitled while lint, the build and `--verify` all passed (#631). Adding a key here
// without a reader would re-open that hole. `iconDescription` is read by the icon-authoring step,
// not the build, and is validated where it is used.
const APP_SHELL_KEYS = {
  area: new Set(['label', 'icon', 'vectorIcon', 'iconDescription', 'groups']),
  group: new Set(['label', 'iconDescription', 'subAreas']),
  subArea: new Set(['title', 'entity', 'dashboard', 'url', 'page', 'icon', 'vectorIcon', 'iconDescription']),
};
// The mix-ups an author is most likely to make, with the fix. Prototype-less for the reason given
// on ENTITY_KEY_HINTS: the lookup key comes from the spec.
const LABEL_NOT_TITLE = ' \u2014 did you mean `label`? Areas and groups take `label`; only subAreas take `title`';
const APP_SHELL_KEY_HINTS = {
  area: Object.assign(Object.create(null), { title: LABEL_NOT_TITLE, subAreas: ' \u2014 subAreas belong to a group: areas[].groups[].subAreas' }),
  group: Object.assign(Object.create(null), {
    title: LABEL_NOT_TITLE,
    icon: ' \u2014 a sitemap group has no icon; set it on the area or on each subArea',
    vectorIcon: ' \u2014 a sitemap group has no icon; set it on the area or on each subArea',
    groups: ' \u2014 groups belong to an area: areas[].groups',
  }),
  subArea: Object.assign(Object.create(null), {
    label: ' \u2014 did you mean `title`? SubAreas take `title`; areas and groups take `label`',
    table: ' \u2014 did you mean `entity`?',
  }),
};

// Report every key on one `appShell` node that the build does not read. Guarded like the entity
// check: a non-object node is reported by the shape checks, and enumerating a caller's object can
// throw (a Proxy), which must become an error rather than escape the validator.
function reportUnknownAppShellKeys(node, level, where, errors) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return;
  let keys;
  try {
    keys = Object.keys(node);
  } catch {
    errors.push(`${where} could not be inspected: enumerating its keys threw`);
    return;
  }
  for (const k of keys) {
    if (APP_SHELL_KEYS[level].has(k)) continue;
    errors.push(tag(errors, 'app-shell.key-unknown', [node, k], `${where}: unknown key '${k}'${APP_SHELL_KEY_HINTS[level][k] || ''} (allowed: ${[...APP_SHELL_KEYS[level]].join(', ')})`));
  }
}

// The keys the build READS on a `views[]` entry (viewDef in sdk-build.js; compileViewIntent in view-reconcile.js, which also reads `key`,
// `viewId` and `linkEntities` of a declared view; `description` is written to the view by both) and on each of its filter items
// (`attr`, `op`, `value`, `values`; `relatedEntity` scopes a condition to a declared join). Any other key is dropped without a trace,
// so a view written with `filter` instead of `filters` was built WITHOUT its filter and listed every active row (#799, #827). Frozen, in the
// order the messages list them.
const VIEW_KEYS = Object.freeze(['entity', 'name', 'description', 'columns', 'sort', 'filters', 'activeOnly', 'reconcile', 'key', 'viewId', 'linkEntities']);
const VIEW_FILTER_KEYS = Object.freeze(['attr', 'op', 'value', 'values', 'relatedEntity']);
// Keys no code reads that are nevertheless accepted without a message, because the docs and samples of earlier releases showed them
// and they never changed what is built. Frozen: the list is closed, a new entry needs the same reason.
const IGNORED_VIEW_KEYS = Object.freeze(['type']);

// What to write instead, for the keys an author is most likely to reach for that a near spelling does not explain (`filter`, `column`
// and `activeonly` are caught by the single-edit matcher). Prototype-less for the reason ENTITY_KEY_HINTS is: the lookup key comes from the
// spec.
//
// `type` is deliberately not reported (see IGNORED_VIEW_KEYS): older docs and the shipped samples put it on a view, it never had an effect
// (a view is always a public view of its table), and a spec written from them must keep validating. The keys that ARE reported are the
// ones whose silent loss changes the view (a misspelled `filters` drops the filter).
const VIEW_KEY_HINTS = Object.assign(Object.create(null), {
  where: " \u2014 did you mean 'filters'?",
  conditions: " \u2014 did you mean 'filters'?",
  orderBy: " \u2014 did you mean 'sort'? ([{ \"attr\": \"<column>\", \"dir\": \"asc\" | \"desc\" }])",
  order: " \u2014 did you mean 'sort'? ([{ \"attr\": \"<column>\", \"dir\": \"asc\" | \"desc\" }])",
  table: " \u2014 did you mean 'entity'?",
  active: " \u2014 did you mean 'activeOnly'?",
});
const VIEW_FILTER_KEY_HINTS = Object.assign(Object.create(null), {
  column: " \u2014 did you mean 'attr'? A filter names its column in 'attr'",
  field: " \u2014 did you mean 'attr'? A filter names its column in 'attr'",
  attribute: " \u2014 did you mean 'attr'? A filter names its column in 'attr'",
  name: " \u2014 did you mean 'attr'? A filter names its column in 'attr'",
  operator: " \u2014 did you mean 'op'? A filter names its comparison in 'op'",
  operation: " \u2014 did you mean 'op'? A filter names its comparison in 'op'",
  val: " \u2014 did you mean 'value'? (or 'values', for in / not-in)",
  table: " \u2014 did you mean 'relatedEntity'? Only a condition on a declared join takes one",
  entity: " \u2014 did you mean 'relatedEntity'? Only a condition on a declared join takes one",
});

// The findings for the keys of one `views[]` entry and of its filter items (`filters[]`, and the `filters[]` of each `linkEntities[]` join, which are
// the same shape), each with `vlabel` in front: one per unknown key, naming the key it most likely meant (a written hint first, then the shared
// single-edit matcher, which also settles a casing slip). The caller decides whether they are errors or warnings (see `viewKeyFindings`): every
// profile that builds or plans a build refuses them. They were warnings (#799), but a key the build drops silently changes what is built - a view
// written with `filter` listed every active row while the author told the maker it was filtered - and a warning among the advisory ones was not
// acted on, so the build now stops before it writes anything (#827), as it does for an unknown key of a form's `fieldOptions` entry. Only a plain
// object is inspected - a non-object entry or filter is reported by the shape checks - and enumeration is guarded because the spec comes from the caller.
function viewKeyProblems(v, vlabel) {
  const unknown = (obj, allowed, hints, where, accepted = []) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
    let keys;
    try {
      keys = Object.keys(obj);
    } catch {
      return [`${vlabel}: ${where || 'the view'} could not be inspected \u2014 enumerating its keys threw`];
    }
    return keys.filter((k) => !allowed.includes(k) && !accepted.includes(k)).map((k) => {
      let hint = hints[k];
      if (!hint) {
        const near = nearestName(k, allowed.map((a) => a.toLowerCase()));
        const meant = near && allowed.find((a) => a.toLowerCase() === near);
        hint = meant ? ` \u2014 did you mean '${meant}'?` : '';
      }
      return `${vlabel}: ${where ? `${where}: ` : ''}unknown key '${k}'${hint}; the build does not read it, so it is refused rather than built without it (allowed: ${allowed.join(', ')})`;
    });
  };
  const out = unknown(v, VIEW_KEYS, VIEW_KEY_HINTS, '', IGNORED_VIEW_KEYS);
  const filterLists = [['filters', v && v.filters]];
  if (v && Array.isArray(v.linkEntities)) v.linkEntities.forEach((l, i) => filterLists.push([`linkEntities[${i}].filters`, l && l.filters]));
  for (const [path, list] of filterLists) {
    if (Array.isArray(list)) list.forEach((f, i) => out.push(...unknown(f, VIEW_FILTER_KEYS, VIEW_FILTER_KEY_HINTS, `${path}[${i}]`)));
  }
  return out;
}

// The column logical names an entity legitimately exposes to a rule / process step: its declared
// columns, its primary name column, and any lookup a relationship creates ON it (a lookup is a real
// column on the referencing table, just declared elsewhere in the spec).
//
// Shared by the business-rule and BPF validators - they ask the identical question, and an answer
// that drifts between them would let one accept a field the other rejects.
function declaredColumnLogicals(spec, entitySchemaName) {
  const ent = (spec.entities || []).find((e) => e && e.schemaName === entitySchemaName);
  const cols = new Set();
  if (!ent) return cols;
  if (ent.primaryAttribute && ent.primaryAttribute.schemaName) cols.add(String(ent.primaryAttribute.schemaName).toLowerCase());
  for (const c of ent.columns || []) if (c && c.schemaName) cols.add(String(c.schemaName).toLowerCase());
  for (const rel of spec.relationships || []) {
    if (rel && rel.referencing === entitySchemaName && rel.lookup && rel.lookup.schemaName) {
      cols.add(String(rel.lookup.schemaName).toLowerCase());
    }
  }
  return cols;
}

// Does the spec itself create column `attributeLogical` on table `tableLogical`? Counts the table's primary
// name column, its declared columns, and the lookup a 1:N relationship places on its referencing side.
//
// Both names compare case-insensitively, because the caller holds what DATAVERSE reported - logical, so
// lower-case ('new_customerid') - while the spec carries schema names ('new_CustomerId'). That is also why
// this is not `declaredColumnLogicals`: that one matches the entity schemaName EXACTLY, the contract the
// business-rule and BPF validators were written against, and loosening it would change what they accept.
function specDeclaresAttribute(spec, tableLogical, attributeLogical) {
  const table = String(tableLogical || '').toLowerCase();
  const attribute = String(attributeLogical || '').toLowerCase();
  if (!spec || !table || !attribute) return false;
  const lc = (v) => String(v || '').toLowerCase();
  for (const ent of spec.entities || []) {
    if (!ent || lc(ent.schemaName) !== table) continue;
    // Only attributes this build can MATERIALIZE count - lag can explain a column the build just
    // created, never one it skips. A `Lookup` entry in columns[] is skipped by provisioning (a lookup is
    // the side effect of a OneToMany relationship, handled below), so it is not a column this build
    // creates. The primary attribute always counts: `existing: true` records ownership, not presence -
    // a downloaded spec rebuilt into another environment still creates the table and its primary column.
    if (ent.primaryAttribute && lc(ent.primaryAttribute.schemaName) === attribute) return true;
    if ((ent.columns || []).some((c) => c && lc(c.type) !== 'lookup' && lc(c.schemaName) === attribute)) return true;
  }
  return (spec.relationships || []).some((rel) => rel && rel.type === 'OneToMany'
    && lc(rel.referencing) === table && rel.lookup && lc(rel.lookup.schemaName) === attribute);
}

// Normalize a Dataverse language identifier (LCID) to a positive integer, or null if it is not one.
//
// This is the SINGLE definition used by all three entry points an LCID can arrive from, so they can
// never disagree about what is valid: the `--language-code` CLI flag (always a string), the App Spec
// `languageCode` field (JSON, so nominally a number but in practice anything), and a programmatic
// caller of resolveLanguageCode().
//
// It deliberately does NOT use a bare `Number(value)` cast, which is far too lenient for a value that
// is sent straight to Dataverse as a label LanguageCode:
//   Number(true)   === 1     -> `"languageCode": true` would build every label with LCID 1
//   Number([1033]) === 1033  -> a one-element array would silently "work"
//   Number('1e3')  === 1000  -> exponent notation is never a real LCID
// Each of those passes a naive positive-integer check and then fails deep inside the data-model phase
// with an opaque Dataverse 400, instead of a clear spec/CLI error up front. Accept only a real number
// or an all-digits string, and bound it: an LCID is a 16-bit value, so anything above 0xFFFF cannot be
// one and would fail the same opaque way (65536, 1e20 and MAX_SAFE_INTEGER all cleared an unbounded
// positive-integer check).
// LCID reference: https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-lcid/
const MAX_LCID = 0xFFFF;
function normalizeLanguageCode(value) {
  const ok = (n) => (n > 0 && n <= MAX_LCID ? n : null);
  if (typeof value === 'number') return Number.isInteger(value) ? ok(value) : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return ok(Number(value.trim()));
  return null;
}

// --- localized Dataverse metadata labels (AB#6686428) --------------------------------------------
//
// Every author-facing NAME in the spec - a table's `displayName`/`pluralName`, its primary column's,
// a column's, a lookup's, a Choice option's, an alternate key's - may be EITHER a plain string or a
// map keyed by LCID:
//
//   "displayName": "Project Baseline"
//   "displayName": { "1033": "Project Baseline", "3082": "L\u00ednea base del proyecto" }
//
// The map form is the vendored SDK's own label shape (measured on the wire: each of createTable,
// createColumn, createGlobalOptionSet, createRelationship and createAlternateKey serializes a map
// into a multi-entry `LocalizedLabels` array), so the spec passes it straight through rather than
// pre-flattening it. A string still emits exactly one label at the build's `languageCode`, so every
// existing spec is byte-identical.
//
// WHY a map on the field rather than a sibling `localizedLabels` block: the label belongs next to
// the name it labels. A table-level block cannot address a Choice OPTION or a lookup's display name
// without inventing a parallel addressing scheme, and it separates the two halves of one value so
// they drift.
//
// The reported workaround is instructive about the failure mode: labels must be written for ALL
// languages in one request, "because a single-language PUT can overwrite 1033 even with merge
// labels". That is why an author who supplies a map omitting the build's base language gets a
// warning - the base label is what everyone without a matching UI language sees.
// Label shape: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/label
function isLocalizedLabelMap(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Is a label ABSENT for the purpose of a required-label check?
//
// `undefined` alone is not enough. `null` is what a JSON author writes for "nothing", and a blank or
// whitespace-only string is the same statement typed differently - yet all three would satisfy an
// `=== undefined` test while meaning the opposite. That gap shipped once: the "a localized
// displayName needs an explicit pluralName" guard checked only `undefined`, so `pluralName: null`,
// `""` and `"   "` all passed validation and the build then derived an ENGLISH plural for a
// bilingual table (or wrote the whitespace through as the label), silently discarding the very
// thing the guard exists to demand. A localized MAP is always present - `validateLabel` checks what
// is inside it separately.
function labelIsMissing(value) {
  if (value === undefined || value === null) return true;
  return typeof value === 'string' && value.trim() === '';
}

// The LCIDs a localized label declares, in ASCENDING numeric order. That is not a choice: V8
// enumerates integer-like object keys ascending regardless of how they were written, so this can
// never reflect the author's write order. Returns [] for a string or a non-canonical key.
function localizedLabelLcids(value) {
  if (!isLocalizedLabelMap(value)) return [];
  return Object.keys(value).filter((k) => /^[1-9]\d*$/.test(k)).map(Number);
}

// Resolve a label to ONE display string, for everything that must render or derive from it (the
// design doc, the app preview, eval facts, surface resolution, lint messages).
//
// Preference: the requested language (normally the spec's build-wide `languageCode`), then 1033,
// then the LOWEST declared LCID. The 1033 step is load-bearing and not merely a tidy default: V8
// orders integer-like object keys ASCENDING regardless of how they were written, so the last step
// picks the numerically smallest LCID - for `{ 1031: "...", 1033: "..." }` that would be German. 1033 is
// also the platform's own fallback for a user whose UI language has no label, so preferring it
// keeps a document and Dataverse telling the same story.
function labelText(value, languageCode) {
  if (typeof value === 'string') return value;
  if (!isLocalizedLabelMap(value)) return '';
  const wanted = normalizeLanguageCode(languageCode);
  const pick = (lcid) => (lcid != null && typeof value[String(lcid)] === 'string' ? value[String(lcid)] : undefined);
  const first = localizedLabelLcids(value)[0];
  const hit = pick(wanted) ?? pick(1033) ?? pick(first);
  return typeof hit === 'string' ? hit : '';
}

// The plural a build gives a table whose spec sets no `pluralName`: its display name in the build's
// language, else its schema name, plus "s" - "Ticket" -> "Tickets", "Tag" -> "Tags". This is the ONE
// derivation, so nothing that relies on it can disagree with what the build writes: the build sends it
// as the table's DisplayCollectionName (entity-provision.js), lint predicts the "Active <plural>"
// default-view names with it (spec-lint.js), and a download leaves out exactly the plural that equals
// it (download-model-app.js entityFromMetadata) - a "Tag Catalog" is kept, because a rebuild of a spec
// without it would name the table "Tags". English only: appending "s" is not a plural rule in most
// languages, which is why validateAppSpec requires an explicit `pluralName` beside a localized
// `displayName` rather than reaching this.
function derivedPluralName(entity, languageCode) {
  return `${labelText(entity && entity.displayName, languageCode) || (entity && entity.schemaName)}s`;
}

// Every string a label can legitimately be NAMED by: a plain label is itself; a localized label is
// each of its per-language strings. Used wherever an author may reference a label by text - Choice
// option -> value resolution for `sampleData`, and `personas[].jobs[].surfaces[]` - so a reference
// written in ANY provisioned language resolves to the same artifact. Ordered by ascending LCID
// (V8's own ordering for integer-like keys), which is stable but is NOT the author's write order.
function labelAliases(value) {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (!isLocalizedLabelMap(value)) return [];
  return Object.values(value).filter((v) => typeof v === 'string' && v.trim());
}

// Reject a Choice option list in which one LABEL STRING names more than one option. AB#6686428.
//
// Only reachable once options may be localized: with plain string labels a duplicate is already
// obviously wrong, but across languages it hides. Given
//   [ { "1033": "Open", "3082": "Abierto" }, { "1033": "Abierto", "3082": "Cerrado" } ]
// the string "Abierto" names option 0 in Spanish and option 1 in English. Any resolution rule is
// then a coin flip that silently picks one - so the SPEC is what must be fixed, not the tie-break.
// Returns the offending aliases so the error can name them, each flagged `hidden` when at least one
// side is a LOCALIZED label - that is the case the author cannot see by reading the line, and the
// only one severe enough to fail a spec that provisioned correctly before this rule existed.
//
// One localized shape is NOT hidden: two labels that are IDENTICAL - the same text in each of the
// same languages, whether one language or several:
//   [ { "1036": "Ouvert" }, { "1036": "Ouvert" } ]
//   [ { "1033": "Abierto", "3082": "Abierto" }, { "1033": "Abierto", "3082": "Abierto" } ]
// The two lines read alike, so this is the duplicate `["Ouvert", "Ouvert"]` is, in stated languages,
// and it is reported the same way (a warning). It is what a download finds for two options a maker
// labelled alike, which Dataverse allows: in one language other than the download's authoring one,
// or - as Dataverse holds them, MEASURED - in two, because it fills the environment's base language
// in with the same text when a label is created in another language only. Refusing it made the
// download write the labels as plain strings, which a rebuild labels in another language, or leave
// the column untyped, which a rebuild into a fresh environment makes a text column. A map beside a
// plain string, or beside a map that differs from it in any language, still names two options in a
// way the line does not show, and stays hidden.
//
// One clash per text: a label that holds one text in several languages names it once.
function ambiguousChoiceAliases(options) {
  const list = options || [];
  const seen = new Map(); // alias -> { index, localized }
  const clashes = [];
  list.forEach((label, i) => {
    const localized = isLocalizedLabelMap(label);
    for (const alias of new Set(labelAliases(label))) {
      const prior = seen.get(alias);
      if (prior && prior.index !== i) clashes.push({ alias, first: prior.index, second: i, hidden: (localized || prior.localized) && !identicalLocalizedLabels(label, list[prior.index]) });
      else if (!prior) seen.set(alias, { index: i, localized });
    }
  });
  return clashes;
}

// Are two labels the same LOCALIZED label: both maps, keyed by the same canonical LCIDs, with the same
// text at each? A map with a key that is no canonical LCID is never the same (validateLabel refuses it).
function identicalLocalizedLabels(a, b) {
  if (!isLocalizedLabelMap(a) || !isLocalizedLabelMap(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length || localizedLabelLcids(a).length !== keys.length) return false;
  return keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
}

// Reject a LOCALIZED label on a global choice. AB#6686428.
//
// Not a validation nicety: Dataverse ACCEPTS the multi-language payload and stores only the base
// language, reporting nothing. Measured 0/4 on an org with 1033 and 3082 provisioned - including
// through a raw `POST /GlobalOptionSetDefinitions` that bypasses the SDK entirely, so this is a
// platform limitation rather than a serialization bug we could fix. Every other localized surface
// verified 4/4 on the same org in the same session.
//
// Accepting it would reproduce the exact defect this feature exists to end: a green build with the
// author's request silently gone. Rejecting is loud, happens BEFORE any write, and has a working
// workaround - an inline Choice on the column, which is verified. Plain-string labels are untouched;
// only a map is rejected.
function rejectLocalizedGlobalChoice(gc, label, errors) {
  if (!gc || typeof gc !== 'object') return;
  const WHY = 'Dataverse accepts the multi-language payload for a global option set and stores ONLY the base '
    + 'language, reporting nothing (measured, including through a raw POST that bypasses the SDK). Use an inline '
    + 'Choice on the column \u2014 `columns[].options[]` localizes correctly \u2014 or set this option set\'s labels in Maker.';
  if (isLocalizedLabelMap(gc.displayName)) {
    errors.push(`${label}: displayName cannot be localized. ${WHY}`);
  }
  (Array.isArray(gc.options) ? gc.options : []).forEach((o, i) => {
    if (isLocalizedLabelMap(isChoiceOptionObject(o) ? o.label : o)) errors.push(`${label}: options[${i}] cannot be localized. ${WHY}`);
  });
}

function validateChoiceOptionLabels(options, label, errors, opts = {}) {
  if (!Array.isArray(options)) return;
  // An explicit `{ value, label }` option's label is checked as a plain one is; its shape and value are schema-feature-contract's
  // (choiceOptionErrors). The aliases are judged on the labels, in the author's order.
  const labels = options.map((o) => (isChoiceOptionObject(o) ? o.label : o));
  labels.forEach((o, i) => validateLabel(o, `${label}: options[${i}]`, errors, opts));
  for (const c of ambiguousChoiceAliases(labels)) {
    const msg = `${label}: the label '${c.alias}' names BOTH options[${c.first}] and options[${c.second}] \u2014 one string cannot select two values, so a sample record or view filter using it resolves to options[${c.first}].`;
    if (c.hidden) {
      // At least one side is localized, so the collision is INVISIBLE on the page: the author reads
      // two different Spanish labels and cannot see that one matches the other option's English.
      errors.push(tag(errors, 'choice-label.repeated', [options, c.second], `${msg} It is not visible on the line because at least one of them is a localized label. Rename one.`, [[options, c.first]]));
    } else if (Array.isArray(opts.warnings)) {
      // Both sides are plain strings, so the duplicate is visible on the line - and Dataverse allows
      // it, so specs written before this rule existed provisioned fine. Failing them would break
      // working input to restate something the author can already see; warn instead.
      opts.warnings.push(tag(opts.warnings, 'choice-label.repeated', [options, c.second], `${msg} Rename one if they were meant to be different.`, [[options, c.first]]));
    }
  }
}

// Validate a label that may be localized. `errors` gets a message per problem; `warnings` (optional)
// gets the base-language advisory, which is guidance rather than a rule - a spec that deliberately
// labels a table only in Spanish is legal, just probably not what the author meant.
function validateLabel(value, label, errors, opts = {}) {
  const { required = false, warnings = null, baseLanguageCode = null } = opts;
  if (value === undefined || value === null) {
    if (required) errors.push(`${label} is required`);
    return;
  }
  if (typeof value === 'string') {
    // A blank PLAIN-STRING label is treated exactly as an absent one, because that is precisely what
    // the runtime does with it: every create site falls back with `x.displayName || x.schemaName`
    // (entity-provision.js:204, :737, :804, :960), so "" and undefined are indistinguishable by the
    // time they reach Dataverse. Rejecting "" while accepting undefined would fail specs that build
    // correctly today for no behavioural gain - the same reasoning already applied to
    // `validateDescription`'s `allowEmpty`. A blank entry INSIDE a localized map is a different
    // matter and is still rejected below: a non-empty map is truthy, so the `||` fallback never
    // fires and the blank per-language label reaches the platform.
    if (required && !value.trim()) errors.push(tag(errors, 'label.missing', null, `${label} is required`));
    return;
  }
  if (!isLocalizedLabelMap(value)) {
    errors.push(tag(errors, 'label.form', null, `${label} must be a string, or a localized label keyed by LCID like { "1033": "Baseline", "3082": "L\u00ednea base" } (got ${typeof value})`));
    return;
  }
  let keys;
  try {
    keys = Object.keys(value);
  } catch {
    // A Proxy whose ownKeys trap throws would otherwise take down the whole validation pass.
    errors.push(`${label} could not be read as a localized label`);
    return;
  }
  if (!keys.length) {
    errors.push(`${label} is an empty localized label \u2014 give it at least one LCID, e.g. { "1033": "Baseline" } (the SDK rejects an empty label)`);
    return;
  }
  for (const k of keys) {
    // Canonical positive integers only, mirroring the SDK's own key check. "01033" and "en-US" are
    // rejected rather than coerced: a tag is ambiguous (es-ES is 3082 or 1034 depending on sort
    // order) and guessing wrong would not fail - it would label everything in the wrong language.
    if (!/^[1-9]\d*$/.test(k)) {
      errors.push(`${label}: '${k}' is not an LCID \u2014 use a canonical positive integer like 1033 (en-US) or 3082 (es-ES), not a language tag`);
      continue;
    }
    if (Number(k) > MAX_LCID) {
      errors.push(tag(errors, 'label.language-code', [value, k], `${label}: LCID ${k} is out of range (max ${MAX_LCID})`));
      continue;
    }
    if (typeof value[k] !== 'string' || !value[k].trim()) {
      errors.push(tag(errors, 'label.empty', [value, k], `${label}: the label for LCID ${k} must be a non-empty string`));
    }
  }
  // Advisory, not an error. Dataverse serves the base-language label to every user whose UI language
  // has none, so a localized label that omits it leaves those users reading a schema name.
  const base = normalizeLanguageCode(baseLanguageCode);
  if (warnings && base && keys.length && !keys.includes(String(base))) {
    warnings.push(tag(warnings, 'label.base-language-missing', [value], `${label}: no label for the spec's languageCode ${base} \u2014 that is the label users without a matching UI language will see. Add "${base}" alongside ${keys.filter((k) => /^[1-9]\d*$/.test(k)).join(', ')}.`));
  }
}
// Describe a rejected value for an error message WITHOUT being able to throw doing it.
// `JSON.stringify` throws on a BigInt and on a getter that throws, which would turn a structured
// validation error into a raw crash - the exact outcome this validator exists to prevent.
// The FALLBACK is guarded too: `Object.prototype.toString` itself throws on a revoked Proxy, so an
// unguarded fallback would reintroduce the crash it exists to avoid.
// Module-level so checks that run BEFORE validateAppSpec's local helpers are initialised can use it
// too (a `const` arrow declared later in the function is in the temporal dead zone until then).
function describeSpecValue(v) {
  try { return JSON.stringify(v); } catch { /* fall through */ }
  try { return Object.prototype.toString.call(v); } catch { return '<unprintable>'; }
}

// The single wording for a rejected LCID, shared by every entry point that accepts one.
//
// It is a function rather than a constant because the offending value is quoted back: the most
// common wrong input is a BCP-47 language TAG ("es-ES", "de-DE") - the thing a person naturally
// writes - and "must be a positive integer LCID" is true but leaves that author with nothing to act
// on. Shared for the same reason `ENTITY_KEYS` is: two entry points that disagree about what a bad
// LCID *is* teach the author two different rules for one field.
// LCID reference: https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-lcid/
function invalidLanguageCodeMessage(value) {
  return `languageCode must be a positive integer LCID up to ${MAX_LCID} \u2014 e.g. 1033 (en-US) or 1031 (de-DE), `
    + `not a language tag like "de-DE" (got ${describeSpecValue(value)})`;
}

// Normalize a page's implementation source into a discriminated shape:
//   { kind: 'tsx', codeFile } | { kind: 'intent' } | null
// A legacy top-level `codeFile` (schemaVersion < 2) is treated as an implemented tsx page. `null`
// means the page declares neither a source nor a codeFile. Whitespace-only codeFile values are
// treated as absent (codeFile trimmed to undefined) so a blank value fails the structural check
// rather than silently being treated as an implemented page.
function normalizePageSource(page) {
  if (page && page.source && typeof page.source === 'object') {
    if (page.source.kind === 'intent') return { kind: 'intent' };
    if (page.source.kind === 'tsx') {
      // Trim so '   ' is treated identically to undefined - blank is not an implemented codeFile.
      const codeFile = typeof page.source.codeFile === 'string' ? page.source.codeFile.trim() || undefined : page.source.codeFile;
      return { kind: 'tsx', codeFile };
    }
    return { kind: page.source.kind }; // malformed - surfaced by the validator below
  }
  // Treat a whitespace-only legacy codeFile as absent so it fails the implemented check.
  if (page && typeof page.codeFile === 'string' && page.codeFile.trim()) {
    return { kind: 'tsx', codeFile: page.codeFile.trim() };
  }
  return null;
}

// Whether the build should enable "Allow quick create" (`IsQuickCreateEnabled`) on a table.
// TWO triggers, both author-controlled:
//   1. explicit `entities[].quickCreate === true`, OR
//   2. the spec authors a `formType: 'QuickCreate'` form for that entity - enabling the flag then
//      just makes the form the author already declared actually reachable (the inline "+ New" from a
//      lookup / sub-grid). Authoring a Quick Create form but leaving the table flag OFF is a footgun:
//      the form exists but the platform never surfaces it, so we treat the authored QC form as intent.
// PURE: both the build engine (entity-provision.js) and the eval fact extractor (schema-facts.js) call
// this so the eval grades the EXACT rule the engine applies (DRY - never a naive spec echo).
function quickCreateEnabledFor(spec, entity) {
  if (!entity) return false;
  if (entity.quickCreate === true) return true;
  const logical = String(entity.schemaName || '').toLowerCase();
  if (!logical) return false;
  return (spec && spec.forms || []).some(
    (f) => f && f.formType === 'QuickCreate' && String(f.entity || '').toLowerCase() === logical,
  );
}

// A maker-facing `description`, supported on every artifact whose SDK create surface accepts one
// (table, column, view, chart, form, dashboard, business rule, app, web resource).
//
// Deliberately a soft contract: descriptions are OPTIONAL, because making them mandatory would fail
// every spec authored before they existed. What is validated is only that a supplied value is usable
// - a number or an object here means the author meant something else, and silently stringifying it
// would write "[object Object]" into Dataverse.
//
// 2000 is the Dataverse ceiling for a description Label; the platform truncates past it rather than
// erroring, so catching it here is the only place the author finds out.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/entity-attribute-metadata
const DESCRIPTION_MAX = 2000;
function validateDescription(value, label, errors, opts = {}) {
  if (value === undefined || value === null) return;
  if (typeof value !== 'string') {
    errors.push(tag(errors, 'description.text', label === 'solution' || label === 'app' ? ['/', label, 'description'] : ['description'], `${label}: description must be a string`));
    return;
  }
  // `app.description` predates this contract and countless existing specs (and every spec emitted by
  // `download-model-app`) carry it as `""`. Rejecting that would fail specs that are otherwise fine,
  // so emptiness is tolerated exactly where it is already established - never for a NEW surface,
  // where an empty string is the one value that could blank a maker's text on rebuild.
  if (!value.trim()) {
    if (opts.allowEmpty) return;
    errors.push(`${label}: description must not be blank \u2014 omit the field instead of setting an empty string`);
    return;
  }
  if (value.length > DESCRIPTION_MAX) {
    errors.push(`${label}: description is ${value.length} characters (max ${DESCRIPTION_MAX})`);
  }
}

// `app.aiDescription` (#583) - the app's ROUTING description: what an agent or router reads to choose
// between sibling apps over the same tables ("prefer My Work when the request is about the signed-in
// contributor's own assigned work"). It is distinct from `app.description`, which is the text on the
// app tile. It maps to the platform's `appmodule.aiappdescription`, a Memo of up to 1,048,576 characters:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appmodule#BKMK_aiappdescription
//
// ABSENT means "leave the deployed value alone": the platform can write this text itself, so the build
// never writes the field unless the spec sets it. That makes an empty string the one value that could
// blank a description nobody asked to remove, so it is refused rather than written.
const AI_DESCRIPTION_MAX = 1048576;
function validateAiDescription(value, errors) {
  if (value === undefined || value === null) return;
  if (typeof value !== 'string') {
    errors.push('app.aiDescription must be a string');
  } else if (!value.trim()) {
    errors.push('app.aiDescription must not be blank \u2014 omit it to leave the deployed value alone');
  } else if (value.length > AI_DESCRIPTION_MAX) {
    errors.push(`app.aiDescription is ${value.length} characters (max ${AI_DESCRIPTION_MAX})`);
  }
}

// Per-control form-field options: `readOnly`, `hidden`, `after`.
//
// Reachable two ways - inline on an EXPLICIT layout's `sections[].fields[]` entry, or via the
// form-level `fieldOptions` map (the only route under an AUTO layout, which has no field list).
//
// Only the ENABLED state is written by the build (`isReadOnly: true` / `visible: false`); `false` is
// a no-op rather than an un-set, so it is rejected here instead of being accepted and quietly
// ignored - an author who writes `readOnly: false` expecting it to clear an existing lock would
// otherwise get a green build and no change.
// `forms[].securityRoles` - who a form is offered to. AB#6648526.
//
// Direction matters and is easy to get backwards: a form with NO assignment is offered to EVERY
// role, so declaring this RESTRICTS the form. That makes every failure mode here access-relevant -
// a typo'd persona or an empty list narrows a form to nobody - so each is a hard error rather than
// a warning, and the build additionally halts on an unresolvable persona.
//
// `everyone` and `roleIds` are mutually exclusive in the PLATFORM's model (`<Everyone />` replaces
// the `<Role>` list rather than adding to it), not merely in this validator; the SDK rejects the
// combination with INVALID_ARGUMENT, so catching it here just names the form.
function validateFormSecurityRoles(f, spec, errors) {
  const sr = f.securityRoles;
  if (sr === undefined) return;
  const label = `form '${f.name || f.entity}'`;
  if (!sr || typeof sr !== 'object' || Array.isArray(sr)) {
    errors.push(`${label}: securityRoles must be an object like { "personas": ["Dispatcher"] } or { "everyone": true }`);
    return;
  }
  const known = new Set(['personas', 'everyone', 'fallbackForm', 'order']);
  for (const k of Object.keys(sr)) {
    if (!known.has(k)) errors.push(`${label}: securityRoles has unknown key '${k}' \u2014 expected ${[...known].join(', ')}`);
  }

  const hasEveryone = sr.everyone !== undefined;
  if (hasEveryone && typeof sr.everyone !== 'boolean') {
    errors.push(`${label}: securityRoles.everyone must be a boolean`);
  }
  // `everyone: false` is not "restrict to nobody" - it is an author reaching for a switch that does
  // not exist.
  if (sr.everyone === false) {
    errors.push(`${label}: securityRoles.everyone: false does nothing \u2014 use "everyone": true to make the form available to every role again, or list personas to restrict it`);
  }

  if (sr.personas !== undefined) {
    if (!Array.isArray(sr.personas) || sr.personas.some((p) => typeof p !== 'string' || !p.trim())) {
      errors.push(`${label}: securityRoles.personas must be an array of persona names`);
    } else if (!sr.personas.length) {
      errors.push(`${label}: securityRoles.personas is empty \u2014 that would offer the form to NO role. List at least one persona, or use "everyone": true.`);
    } else {
      // Resolved against `personas[]` at author time so a typo is a spec error naming the form,
      // rather than a build halt two minutes into a run.
      const declared = new Set((spec.personas || []).map((p) => String(canonicalPersonaName(p) || '').toLowerCase()));
      for (const p of sr.personas) {
        if (!declared.has(String(p).trim().toLowerCase())) {
          errors.push(`${label}: securityRoles names persona '${p}', which is not declared in personas[]`);
        }
      }
      const dupes = sr.personas.map((p) => String(p).trim().toLowerCase()).filter((p, i, a) => a.indexOf(p) !== i);
      if (dupes.length) errors.push(`${label}: securityRoles lists persona '${dupes[0]}' more than once`);
    }
  }

  if (sr.everyone === true && sr.personas !== undefined) {
    errors.push(`${label}: securityRoles cannot set both 'everyone' and 'personas' \u2014 the platform models <Everyone /> as a replacement for the role list, not an addition to it`);
  }
  if (!hasEveryone && sr.personas === undefined) {
    errors.push(`${label}: securityRoles must say who the form is for \u2014 set 'personas' or 'everyone': true`);
  }

  if (sr.fallbackForm !== undefined && typeof sr.fallbackForm !== 'boolean') {
    errors.push(`${label}: securityRoles.fallbackForm must be a boolean`);
  }
  if (sr.order !== undefined && (!Number.isInteger(sr.order) || sr.order < 0)) {
    errors.push(`${label}: securityRoles.order must be a non-negative integer (got ${JSON.stringify(sr.order)})`);
  }

  // The build addresses this form by (entity, formType, name) - `created.forms` is keyed by entity
  // and holds only the Main form, so a later phase cannot reach a sibling any other way. Duplicate
  // (entity, formType, name) is otherwise LEGAL here: only QuickView forms are checked for a unique
  // (entity, name), because Main and Card may both be called "Information" harmlessly.
  //
  // Harmless, that is, until one of them declares securityRoles: the map would keep whichever was
  // built last, and the restriction would land on the wrong form while every structural check passed
  // and the build reported success. Reject the ambiguity instead of picking a winner.
  const twin = (spec.forms || []).filter((o) => o
    && String(o.entity || '').toLowerCase() === String(f.entity || '').toLowerCase()
    && (o.formType || 'Main') === (f.formType || 'Main')
    && String(o.name || '') === String(f.name || ''));
  if (twin.length > 1) {
    errors.push(`${label}: securityRoles needs a form this spec can identify unambiguously, but ${twin.length} forms share (entity ${f.entity}, type ${f.formType || 'Main'}, name '${f.name || ''}') \u2014 rename one, or move the assignment to the form you meant`);
  }
}

// The per-field control options, ONE list for both routes that declare them: a form-level
// `fieldOptions` entry takes exactly these, and an inline `fields[]` entry takes these plus its `name`
// (FORM_FIELD_ENTRY_KEYS). A map entry takes no `name`, because its KEY names the field.
//
// It is also the list the compiler projects (artifact-intent.js `projectFieldOptions`), so validation
// and the build cannot disagree about what an option is. A `fieldOptions` entry used to be checked only
// for the values of these keys, so any other key (`readOnlyy`, `colSpan`, a subgrid's `before`)
// validated clean and was then dropped by the projection: a green build that never applied the option.
// Frozen, and in the order of the compiled entry.
const FIELD_OPTION_KEYS = Object.freeze(['readOnly', 'hidden', 'after', 'colspan', 'rowspan']);
// `readOnly?, hidden?, after?, colspan?, rowspan?`, for the messages that describe an entry's shape.
const FIELD_OPTION_SHAPE = FIELD_OPTION_KEYS.map((k) => `${k}?`).join(', ');

// What to write instead, for a key of a `fieldOptions` entry that a near spelling cannot explain.
// Prototype-less for the reason ENTITY_KEY_HINTS is: the lookup key comes from the spec, and
// `constructor` must not find Object's own function.
const FIELD_OPTION_KEY_HINTS = Object.assign(Object.create(null), {
  name: " \u2014 a fieldOptions entry is keyed by the field's logical name, so it takes no 'name'",
  visible: " \u2014 to keep the field on the form but not show it, use 'hidden': true",
});

// The message suffix naming the option an unknown `fieldOptions` key most likely meant: a written hint
// first, then the shared single-edit matcher, which also settles a casing slip (`colSpan` for
// `colspan`). nearestName answers in lower case, so its match is mapped back to the spelling the spec
// must use.
function fieldOptionKeyHint(key) {
  if (FIELD_OPTION_KEY_HINTS[key]) return FIELD_OPTION_KEY_HINTS[key];
  const near = nearestName(key, FIELD_OPTION_KEYS.map((k) => k.toLowerCase()));
  const meant = near && FIELD_OPTION_KEYS.find((k) => k.toLowerCase() === near);
  return meant ? ` \u2014 did you mean '${meant}'?` : '';
}

// Allow-listed keys for an explicit form layout, with the reason each rejection exists.
//
// `tabs[]`/`sections[]` had no allow-list at all, so an invented or misspelled key validated clean
// and then vanished - the same class of silent loss that let `entities[].localizedLabels` ship as a
// no-op. A tab reaches FormXml with only name/expanded/visible + label, and a section with only
// name/showlabel/visible/columns + label; anything else would promise a layout Dataverse will not
// render.
//
// The SDK now REFUSES an unrecognised tab/section key rather than dropping it - measured against the
// vendored bundle, `addElement` throws `'<key>' is not a tab property, and would be SILENTLY DROPPED
// at serialization` for `showLabel`/`labelPosition` on a tab and `labelPosition`/`locked` on a
// section. That is the upstream half of this rule, and it did NOT make this gate redundant: this one
// fails at AUTHOR time, before any workspace or network call, and names the real mechanism in
// FORM_LAYOUT_KEY_HINTS instead of pointing at a JSON pointer. Keeping both means a typo is caught
// at the earliest point that can see it, and a re-vendor that loses the upstream check cannot
// silently reopen the hole.
const FORM_TAB_KEYS = new Set(['name', 'label', 'expanded', 'visible', 'sections', 'columns']);
const FORM_TAB_COLUMN_KEYS = new Set(['width', 'sections']);
const FORM_SECTION_KEYS = new Set(['name', 'label', 'columns', 'showLabel', 'visible', 'fields']);
const FORM_FIELD_ENTRY_KEYS = new Set(['name', ...FIELD_OPTION_KEYS]);
// The key a table's sample rows are found by on a re-run (./sample-row-key.js), bound to the two facts only this contract holds.
// First, each key column's kind: a relationship's lookup or a declared Lookup / Customer column is 'lookup'; a column whose Dataverse
// type is text (Text, AutoNumber, or the primary name column, declared or not) is 'text'; a column the spec does not declare (e.g. a
// stock table's `numberofemployees`) is 'unknown', because its type is not known here and taking it for text sent a whole-number
// key's lookup as quoted text; any other is its App Spec type. Second, Dataverse's collation fold (dashboardNameKey). Third, the parent
// row and status each row's binds and status reason write (`bindRows` carry them: the loader's bodies are stripped of them). The ONE
// sampleRowKey the gate below, the loader (chooseMatchOn and its check before any group is sent, entity-provision.js), the
// provision-entities input check, the request policy's sampleDataKeyed / sampleDataBounded rules and the auto-number lint all call.
function sampleRowKey(entity, rows, spec, bindRows = rows) { return sampleRowKeyOf(entity, rows, sampleRowKeyFacts(entity, spec, bindRows)); }
function sampleRowKeyFacts(entity, spec, bindRows) {
  const logical = String((entity && entity.schemaName) || '').toLowerCase();
  // The lookups relationships[] places on this table, as lookupColumnsFor finds them, read without their labels: only the names matter.
  const lookups = new Set();
  for (const r of (spec && Array.isArray(spec.relationships) ? spec.relationships : [])) {
    if (!r || typeof r !== 'object' || r.type !== 'OneToMany' || String(r.referencing || '').toLowerCase() !== logical) continue;
    const name = String((r.lookup && r.lookup.schemaName) || '').toLowerCase();
    if (name) lookups.add(name);
  }
  const declared = new Map();
  for (const c of (entity && Array.isArray(entity.columns) ? entity.columns : [])) {
    if (c && typeof c === 'object' && typeof c.schemaName === 'string' && !declared.has(c.schemaName.toLowerCase())) declared.set(c.schemaName.toLowerCase(), c);
  }
  const primary = String((entity && entity.primaryAttribute && entity.primaryAttribute.schemaName) || '').toLowerCase();
  const columnKind = (col) => {
    if (lookups.has(col)) return 'lookup';
    const c = declared.get(col);
    if (!c) return col === primary ? 'text' : 'unknown';
    if (c.type === 'Lookup' || c.type === 'Customer') return 'lookup';
    return columnTypeMap(c.type).dv === 'string' ? 'text' : String(c.type);
  };
  return { columnKind, collationKey: dashboardNameKey, written: sampleRowWrites(spec, entity, bindRows, resolveParentRelationship) };
}
// A table's sample rows as the loader keys them, each record row resolved alone as buildSeedGroup resolves it ('Open' and 100000000 are
// one key). A row that is not a record, or does not resolve, is kept as written: its failure is reported where it always was.
function sampleRowsResolved(entity, rows, spec) {
  return (Array.isArray(rows) ? rows : []).map((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
    try { return resolveSampleRecords(entity, [r], spec)[0]; } catch { return r; }
  });
}
// Resolved rows as the loader sends them: each value in a text column of the name or of a key as text (sentKeyValue, the rule the key check compares by).
function sampleRowsAsSent(entity, resolved, spec) {
  const columns = textKeyColumns(entity, sampleRowKeyFacts(entity, spec, []).columnKind);
  return resolved.map((row) => columns.reduce((sent, c) => (sentKeyValue('text', sampleRecordValue(row, c)) === sampleRecordValue(row, c) ? sent : { ...sent, [c]: sentKeyValue('text', row[c]) }), row));
}
// sampleRowKey over the rows as the author wrote them: the entry point for every caller that holds authored rows (the gate below,
// the provision-entities input check, the loader's check before any group is sent, data.plan, the request policy, the lint), so
// they all decide on the same resolved values. The loader's chooseMatchOn holds resolved bodies and calls sampleRowKey with the authored rows.
function sampleRowKeyResolved(entity, rows, spec) {
  return sampleRowKey(entity, sampleRowsResolved(entity, rows, spec), spec);
}
// What a plan's line says of a table's rows that an undeclared key column may be the key of (`ask`): the run reads its type first, and that decides
// how they are found, or whether it goes on. '' for every other table.
function sampleKeyNote(entity, rows, spec) {
  const report = {};
  const resolve = sampleRecordResolver(entity, spec, report);
  const { column, ask } = sampleKeyAsk(entity, rows, sampleRowKeyFacts(entity, spec, []), report.identity ? (_, v) => v : (c, v) => resolve({ [c]: v })[c]);
  if (!ask.length) return '';
  return ` (found by ${ask.join(' or ')} if it is a text column, else ${column ? `by ${column}; the run reads its type first, and stops if it cannot` : 'added only while the table is empty'})`;
}
// The same on app.plan's stock plan copy (validateStockBuildCliPlanCopyInternal): one resolver per traversal, made at the first row it can be,
// a row it would only copy kept as it is, and the repeat passes made by index (sample-row-key.js sampleRowKeyOfStockPlanCopyInternal).
function sampleRowKeyResolvedOnce(entity, rows, spec) {
  return sampleRowKeyOfStockPlanCopyInternal(entity, rows, (report) => sampleRecordResolver(entity, spec, report), (list) => sampleRowKeyFacts(entity, spec, list));
}

// Identity of a dashboard NAME, shared by the author-time gate in `validateAppSpec` and the download's
// withholding in `readDashboards` (download-model-app.js). The two MUST agree, or a download could
// hand back a spec that its own gate then rejects.
//
// A dashboard has no identity but its name: a sitemap subarea names it, and the build reuses an
// existing one that a server-side `name eq '...'` filter finds (resolveArtifact, sdk-build.js). That
// comparison follows the environment's SQL collation - case-insensitive in every language, accent-
// insensitive in most - so two names can differ on the page and still be ONE dashboard to the lookup.
// See: https://learn.microsoft.com/en-us/power-platform/admin/language-collations
//
// What this folds is MEASURED, not assumed: pairs were written to a live English environment and read
// back with `eq`. The server treated as EQUAL: case (Latin, Greek, Cyrillic); Latin, Greek and
// Vietnamese accents, whether precomposed or decomposed; Hebrew points; the Devanagari nukta; kana
// voicing marks; katakana vs hiragana; full- vs half-width; the ligatures and expansions \u00df/ss, \u00c6/AE,
// \u0152/OE, \ufb01/fi; the stroke letters \u00d8 \u0141 \u0110; final vs medial sigma; Arabic tatweel; and TRAILING spaces.
// It kept as DIFFERENT: a LEADING space; a trailing tab or no-break space; Devanagari and Thai vowel
// signs and Arabic harakat (letters, not accents); and Cyrillic \u0439 vs \u0438 - though \u0451 vs \u0435 is equal, so
// on Cyrillic only the breve counts. An earlier version stripped every combining mark and trimmed
// both ends, which rejected distinct names such as '\u0915\u093e\u0930' / '\u0915\u0930' (a vowel sign is a letter).
//
// Where it cannot mirror the server exactly it folds MORE - accents in the accent-sensitive
// languages, and a decomposed Hangul syllable, which the server keeps distinct from its precomposed
// form. The costs are lopsided: a false rejection is loud and fixed by a rename, while a missed
// collision silently drops a dashboard from the app.
const DASHBOARD_FOLDED_MARK = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u093c\u09bc\u0a3c\u0abc\u0b3c\u0cbc\u3099\u309a\u0640]/u;
const DASHBOARD_LETTER_FOLDS = { '\u00df': 'ss', '\u00e6': 'ae', '\u0153': 'oe', '\u00f8': 'o', '\u0142': 'l', '\u0111': 'd', '\u03c2': '\u03c3' };
function dashboardNameKey(name) {
  // Trailing U+0020 is stripped BEFORE the compatibility decomposition: NFKD turns a no-break space
  // into a plain one, and the server keeps a trailing no-break space significant.
  const raw = String(name == null ? '' : name).replace(/ +$/, '');
  let out = '';
  let cyrillicBase = false;
  for (const ch of raw.normalize('NFKD')) {
    if (DASHBOARD_FOLDED_MARK.test(ch)) {
      if (ch === '\u0306' && cyrillicBase) out += ch; // \u0439 / \u045e are letters of their own, not accented \u0438 / \u0443
      continue;
    }
    cyrillicBase = /\p{Script=Cyrillic}/u.test(ch);
    out += ch;
  }
  return out.toLowerCase()
    .replace(/[\u00df\u00e6\u0153\u00f8\u0142\u0111\u03c2]/g, (c) => DASHBOARD_LETTER_FOLDS[c])
    // Katakana -> hiragana: the same kana, one code-point block apart (0x60).
    .replace(/[\u30a1-\u30f6\u30fd\u30fe]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

// The names the form compiler generates for an UNNAMED tab/section, shared with artifact-intent.js
// so the spec gate and the compiler cannot disagree about what a container will actually be called.
//
// This matters because the generated name is a real identity, not a placeholder: the topology
// reconcile matches a deployed container by name, so an authored `name: "section_0_0"` and an
// unnamed first section are the SAME container to every rebuild path even though the create path
// emits two. Uniqueness therefore has to be checked on the EFFECTIVE name, which means the gate has
// to know these formulas exactly.
//
// The `ci` segment is appended only for ci > 0, and that asymmetry is load-bearing: adding it
// unconditionally would rename every section on every already-deployed single-column form, and each
// rebuild would then create a duplicate section beside the original instead of converging onto it.
function generatedTabName(ti) {
  return 'tab_' + ti;
}

function generatedSectionName(ti, ci, si) {
  return 'section_' + ti + (ci > 0 ? '_' + ci : '') + '_' + si;
}

// The form-columns a tab declares, in the shape the compiler reads them: `columns[]` is the explicit
// multi-column form, and `sections[]` is the single-full-width-column shorthand. Shared for the same
// reason as the name helpers - the section index that feeds `generatedSectionName` is the index
// WITHIN a form-column, so anything computing an effective name has to walk the same structure.
function formColumnsOf(tab) {
  if (!tab || typeof tab !== 'object') return [];
  if (Array.isArray(tab.columns)) return tab.columns;
  return [{ width: '100%', sections: Array.isArray(tab.sections) ? tab.sections : [] }];
}

// Every section name an explicit layout DECLARES, under the name the compiler gives it, lower-cased.
// The build and verify both take it from here, so their label and position passes skip exactly the
// same containers (form-container-match.js `claimedByAuthoredName`). Engine-owned sections - the
// notes section, sub-grid hosts - are never in it: the compiler appends those, the author does not.
// `{ named: true }` keeps only the names the author GAVE, leaving out the ones generated from a
// section's position.
function authoredSectionNames(formSpec, { named = false } = {}) {
  const names = new Set();
  const tabs = formSpec && Array.isArray(formSpec.tabs) ? formSpec.tabs : [];
  tabs.forEach((t, ti) => formColumnsOf(t).forEach((col, ci) => {
    ((col && Array.isArray(col.sections)) ? col.sections : []).forEach((sec, si) => {
      if (sec && typeof sec === 'object' && (!named || sec.name)) names.add(String(sec.name || generatedSectionName(ti, ci, si)).toLowerCase());
    });
  }));
  return names;
}

// Every tab name an explicit layout declares, under the name the compiler gives it, lower-cased - the
// tabs' counterpart of authoredSectionNames, for the same reason: a deployed tab another tab of the
// layout claims by name is not handed to a different one by label or position. Without it, a tab
// declared mid-layout took the next existing tab by POSITION, and that tab's own want - its name now
// taken - created a second tab of the same name.
function authoredTabNames(formSpec) {
  const names = new Set();
  const tabs = formSpec && Array.isArray(formSpec.tabs) ? formSpec.tabs : [];
  tabs.forEach((t, ti) => { if (t && typeof t === 'object') names.add(String(t.name || generatedTabName(ti)).toLowerCase()); });
  return names;
}

// The tabs, form-columns and sections a form's layout DECLARES, under the names the compiler gives them,
// lower-cased - the vocabulary `subgrids[].tab/after/before` is written in, and what the build, verify and the
// wireframe resolve a placement against (engine/contract/form-subgrid-placement.js). Unlike the name sets above it keeps the
// STRUCTURE, because "right after this section" and "in this tab's second form-column" need to know which
// column a section is in. An auto layout (no `tabs`) is its one tab, holding one section.
function formLayoutNames(formSpec) {
  if (!formSpec || !Array.isArray(formSpec.tabs)) return [{ name: AUTO_TAB_NAME, columns: [{ sections: [AUTO_SECTION_NAME] }] }];
  return formSpec.tabs.map((t, ti) => ({
    name: String((t && t.name) || generatedTabName(ti)).toLowerCase(),
    columns: formColumnsOf(t).map((col, ci) => ({
      sections: ((col && Array.isArray(col.sections)) ? col.sections : [])
        .map((s, si) => String((s && s.name) || generatedSectionName(ti, ci, si)).toLowerCase()),
    })),
  }));
}

// The keys a `subgrids[]` entry reads. The build ignores any other, so a mistyped placement key (`After`,
// `afterSection`) would leave the grid at the end of the form with nothing said - hence a warning. A warning,
// not an error: entries written before the placement keys existed carry whatever extra keys their authors
// tried, and the build never read them, so refusing those now would break a spec that built.
const SUBGRID_KEYS = ['childEntity', 'view', 'label', 'tab', 'column', 'after', 'before'];

// The keys of a `subgrids[]` entry that nothing reads, as messages that start with the entry (the caller adds
// the form) - with the key it most likely meant when the name differs only in case or by a suffix.
function subgridUnknownKeys(sg) {
  if (!sg || typeof sg !== 'object' || Array.isArray(sg)) return [];
  return Object.keys(sg).filter((k) => !SUBGRID_KEYS.includes(k)).map((k) => {
    const lower = k.toLowerCase();
    const meant = SUBGRID_KEYS.find((known) => lower === known.toLowerCase() || (known.length >= 3 && lower.startsWith(known.toLowerCase())));
    return `subgrid '${sg.childEntity}' has the key '${k}', which nothing reads${meant ? ` \u2014 did you mean '${meant}'?` : ''} (the keys are ${SUBGRID_KEYS.join(', ')})`;
  });
}

// What is wrong with where a `subgrids[]` entry places its grid, as messages that start with the entry (the
// caller adds the form). Empty for an entry that places nothing. The spec gate and the standalone lint both ask
// this one function, so they cannot disagree about what is a valid placement - a placement that validates here
// is one the build resolves, and one it resolves is one `--verify` can check.
//
// Types are checked first and stop the rest: a placement whose values are not names or a whole number cannot be
// resolved against the layout, and a second message about it would only restate the first.
function subgridPlacementProblems(formSpec, sg) {
  const out = [];
  if (!sg || typeof sg !== 'object' || Array.isArray(sg)) return out;
  const who = `subgrid '${sg.childEntity}'`;
  for (const key of ['tab', 'after', 'before']) {
    if (sg[key] !== undefined && !(typeof sg[key] === 'string' && sg[key].trim() !== '')) {
      out.push(`${who} has ${key} ${JSON.stringify(sg[key])} \u2014 it must be the name of a ${key === 'tab' ? 'tab' : 'section'} on this form, as a non-empty string`);
    }
  }
  if (sg.column !== undefined && (!Number.isInteger(sg.column) || sg.column < 0)) {
    out.push(`${who} has column ${JSON.stringify(sg.column)} \u2014 it must be a whole number from 0, the first form-column of its tab`);
  }
  if (out.length) return out;
  const placement = placementOf(sg);
  if (!placement) return out;
  const layout = formLayoutNames(formSpec);
  const resolved = resolvePlacement(layout, placement);
  if (resolved.ok) return out;
  const explicit = Array.isArray(formSpec && formSpec.tabs);
  const tabs = layout.map((t) => t.name).join(', ');
  const sections = layout.flatMap((t) => t.columns.flatMap((c) => c.sections)).join(', ');
  const autoNote = explicit ? '' : ` (an auto layout has the one tab '${AUTO_TAB_NAME}' holding the one section '${AUTO_SECTION_NAME}' \u2014 declare tabs[] for more)`;
  switch (resolved.code) {
    case 'both':
      out.push(`${who} sets both 'after' and 'before' \u2014 give one: the grid goes right after a section or right before one, not both`);
      break;
    case 'tab':
      out.push(`${who} places the grid in tab '${sg.tab}', which this form does not declare (its tabs: ${tabs})${autoNote}`);
      break;
    case 'column':
      out.push(`${who} places the grid in column ${sg.column} of tab '${layout[resolved.tabIndex].name}', which has ${resolved.columns} form-column(s) \u2014 count from 0`);
      break;
    case 'anchor':
      out.push(`${who} places the grid ${resolved.anchor.side} section '${sg[resolved.anchor.side]}', which this form does not declare (its sections: ${sections || 'none'})${autoNote}`);
      break;
    case 'anchor-tab':
      out.push(`${who} places the grid ${resolved.anchor.side} section '${sg[resolved.anchor.side]}', which is in tab '${resolved.actualTab}', not in tab '${sg.tab}' \u2014 the grid goes in its anchor's tab, so drop 'tab' or name the right one`);
      break;
    case 'anchor-column':
      out.push(`${who} places the grid ${resolved.anchor.side} section '${sg[resolved.anchor.side]}', which is in form-column ${resolved.actualColumn} of its tab, not ${sg.column} \u2014 the grid goes in its anchor's column, so drop 'column' or name the right one`);
      break;
    default:
      break;
  }
  return out;
}

// The entries of a form's `subgrids[]` that name ONE relationship, as { errors, warnings } of messages that start with
// the entry (the caller adds the form). A form holds one grid per relationship - the build finds a grid by it, and an
// entry whose grid is already there adds nothing - so of several entries only one can say where the grid goes, and the
// others' placement could never be honoured, silently: a check looks a grid up by its relationship, so every entry
// for it would read the same grid and pass or fail together.
//
// An ERROR when any of the entries declares where the grid goes. Those keys are new, so no spec that built before can
// carry one. A repeat that places nothing is a WARNING: specs have always been able to carry it and the build has always
// ignored the extra entry, so refusing it now would break a spec that built. Entries are grouped by the relationship
// they resolve to (subgridRelationshipName - what the build writes and verify looks for), so the same table spelled in
// another case counts, and an entry with no relationship is left to the error it already gets. The gate and the lint
// both ask this one function.
function subgridDuplicateProblems(spec, formSpec) {
  const out = { errors: [], warnings: [] };
  const groups = new Map();
  (Array.isArray(formSpec && formSpec.subgrids) ? formSpec.subgrids : []).forEach((sg, index) => {
    if (!sg || typeof sg !== 'object' || Array.isArray(sg) || typeof sg.childEntity !== 'string') return;
    const relationship = subgridRelationshipName(spec, formSpec.entity, sg.childEntity);
    if (!relationship) return;
    const key = relationship.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ index, sg });
  });
  for (const entries of groups.values()) {
    if (entries.length < 2) continue;
    const which = entries.map((e) => `subgrids[${e.index}]`).join(', ');
    const said = `subgrids lists the sub-grid for '${entries[0].sg.childEntity}' more than once (${which}) \u2014 a form holds one grid per relationship`;
    if (entries.some((e) => placementOf(e.sg))) out.errors.push(`${said}, so only one entry can say where it goes; keep one`);
    else out.warnings.push(`${said}, so the build adds one and ignores the rest`);
  }
  return out;
}

// The plugin's own version, for the `minimumPluginVersion` capability gate, is a FACT the caller passes
// (`validateAppSpec(spec, opts, { pluginVersion })`; scripts/host/app-spec.js reads it from the manifest). The contract
// reads no file, so whoever hosts it says which version it is.
//
// NULL when the caller has none. The caller decides what that means, and it is not "satisfied":
// `validateAppSpec` REJECTS a spec that declares a minimum when the version is unknown, because
// "we could not read our own version" must not wave an incompatible install through to the write
// path. A spec that declares NO minimum never consults this at all, so a missing version cannot
// break an existing spec.
function pluginVersionFact(facts) {
  return facts && typeof facts.pluginVersion === 'string' ? facts.pluginVersion : null;
}

// Compare two dotted versions numerically. Returns <0, 0 or >0.
//
// Deliberately NOT a semver library: this repo vendors nothing for it, and the only versions being
// compared are this plugin's own `major.minor.patch` manifest values.
//
// The `-`/`+` suffix is stripped BEFORE splitting on dots, not after. Splitting first turned
// `2.8.0-beta.1` into `[2, 8, 0, 1]`, so a running `2.8.0` compared as OLDER than a `2.8.0-beta.1`
// requirement and refused to build - the opposite of the intended behaviour, and my earlier comment
// claiming the suffix "sorts by its numeric prefix" was only true for a suffix with no dot in it.
// Comparing the release CORE means a pre-release or build-metadata requirement is satisfied by the
// corresponding release, which is the safe direction: it cannot spuriously block a build.
function compareVersions(a, b) {
  const core = (v) => String(v || '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const [pa, pb] = [core(a), core(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

const APP_MEMBERSHIP_MIN_VERSION = '2.13.0';
// app.mainFormsOnUpdate and app.pinDeclaredArtifacts: a plugin older than this ignores both, so an "exact" list would
// only ADD forms there and a declared chart off the navigation would stay out of the app.
const APP_MEMBERSHIP_UPDATE_MIN_VERSION = '2.21.0';
// app.theme (Preview) ships in 2.21.0: an older plugin ignores the field, so a spec that uses it asks for 2.21.0 or newer.
const APP_THEME_MIN_VERSION = '2.21.0';
// createIdentity: "stable-v1" (stable create ids for declared views and charts) first shipped in 2.21.0.
const CREATE_IDENTITY_MIN_VERSION = '2.21.0';
const CREATE_IDENTITY_STABLE = 'stable-v1';
// configurationIdentity: "stable-v1" (exact ids and a binding store for declared environment variables, connection references,
// Custom APIs and duplicate detection rules) first ships in 2.23.0. It takes the same one value as createIdentity.
const CONFIGURATION_IDENTITY_MIN_VERSION = '2.23.0';
const { isPluginVersion } = require('./app-spec-data.js');
// Declared reconciliation (views, charts and web resources with reconcile: "declared", a view's viewId pin and joins, a chart title, command
// keys and row pins, a table's quickFind): an older plugin ignores these fields (or, for quickFind, refuses the table), so a
// spec that uses one names the release that reads it.
const DECLARED_RECONCILE_MIN_VERSION = '2.21.0';
function usesDeclaredReconcile(spec) {
  const any = (list, f) => (Array.isArray(list) ? list : []).some((x) => !!x && typeof x === 'object' && f(x));
  const keyed = (c) => c.key !== undefined || c.rowId !== undefined || any(c.children, keyed);
  return any(spec.views, (v) => v.reconcile !== undefined || v.viewId !== undefined || v.linkEntities !== undefined)
    || any(spec.charts, (ch) => ch.reconcile !== undefined || ch.title !== undefined)
    || any(spec.webResources, (wr) => wr.reconcile !== undefined)
    || any(spec.commands, keyed)
    || any(spec.entities, (e) => e.quickFind !== undefined)
    || (declaredFeatureOn('forms') && any(spec.forms, (f) => f.reconcile !== undefined))
    || (declaredFeatureOn('dashboards') && any(spec.dashboards, (d) => d.reconcile !== undefined))
    || (declaredFeatureOn('rules') && any(spec.businessRules, (r) => r.reconcile !== undefined))
    || (declaredFeatureOn('bpf') && any(spec.businessProcessFlows, (p) => p.reconcile !== undefined));
}

// A declared dashboard (dashboards[].reconcile: "declared", host/dashboard-reconcile.js) is one managed group: its root row, its seed
// tab and section and its keyed tiles, proved and published as one dashboard. Refused here, before any build work:
//   - the tile grammar the helper needs (validateDeclaredDashboard: a key on every tile, a supported type, a GUID componentId);
//   - a dashboard `key` outside the tile key grammar, and a name with '/' and no `key`: the approval of one tile is
//     `dashboard:<key>/<tile>`, so a '/' in the dashboard's own key could make one approval name another dashboard's tile;
//   - two declared dashboards with one key (any case): one `dashboard:<key>` approval would approve both.
// `findings` takes the same-key finding, as validateDeclaredForms does.
const DECLARED_DASHBOARD_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
function validateDeclaredDashboards(spec, errors, findings) {
  const first = new Map();
  eachOf(errors, Array.isArray(spec.dashboards) ? spec.dashboards : [], (d, i) => {
    if (!d || typeof d !== 'object' || d.reconcile === undefined) return;
    const label = `dashboards[${i}] '${d.name || '(unnamed)'}'`;
    if (!isDeclaredDashboard(d)) { errors.push(`${label}: reconcile must be "declared" (or left out)`); return; }
    if (d.key !== undefined && (typeof d.key !== 'string' || !DECLARED_DASHBOARD_KEY_RE.test(d.key))) {
      errors.push(`${label}: key must be letters, digits, '_', '.' or '-' (at most 64)`);
      return;
    }
    if (d.key === undefined && typeof d.name === 'string' && d.name.includes('/')) {
      errors.push(tag(errors, 'dashboard.key-needed', [d, 'key'], `${label}: a declared dashboard whose name holds '/' needs a key (letters, digits, '_', '.' or '-'), because its approvals are spelled dashboard:<key>/<tile>`));
      return;
    }
    for (const message of validateDeclaredDashboard(d)) errors.push(tag(errors, null, [d], `${label}: ${message}`));
    const key = dashboardKey(d);
    const folded = key.toLowerCase();
    if (first.has(folded)) findings.push(`${first.get(folded)} and ${label} are declared dashboards with the same key (dashboard:${key}): one --authorize adopt:dashboard:${key} or overwrite:dashboard:${key} would approve both, so give each its own key`);
    else first.set(folded, label);
  });
}

// A declared form (forms[].reconcile: "declared", engine/features/forms/form-layout-reconcile.js) is one managed group whose saved layer the build
// proves and publishes per table. Refused here, before any build work, is what the declared build cannot do without breaking that:
//   - `prune` (a declared form never deletes what the spec omits) and `genPages` (embedding a generative page edits the form after
//     its proof) - the helper refuses both too, but only once the build has started;
//   - `isDefault`, `deactivateOtherMainForms`, a place in `entities[].mainFormOrder` and `securityRoles`: the build writes the
//     table's default flag, deactivations, form order and role list onto the form's own row and formxml (DisplayConditions) after
//     the forms phase, so each would change the saved layer the declared form just proved, and the next build would find it
//     drifted. Set them in Maker, or keep the form undeclared;
//   - two declared forms with one key (`<table>/<formType>/<name>`, any case): one `form:<key>` approval would approve both.
// `findings` takes the same-key finding: an error for every profile that builds, a warning for teardown and verification (as for
// views and charts, sameKeyFindings).
function validateDeclaredForms(spec, errors, findings) {
  const forms = Array.isArray(spec.forms) ? spec.forms : [];
  const lc = (v) => String(v == null ? '' : v).toLowerCase();
  const first = new Map();
  eachOf(errors, forms, (f, i) => {
    if (!f || typeof f !== 'object' || f.reconcile === undefined) return;
    const label = `forms[${i}] '${f.name || f.entity || '(unnamed)'}'`;
    if (!isDeclaredForm(f)) { errors.push(`${label}: reconcile must be "declared" (or left out)`); return; }
    if (f.prune !== undefined) errors.push(`${label}: a declared form never deletes what the spec omits; remove "prune"`);
    if (Array.isArray(f.genPages) && f.genPages.length) errors.push(`${label}: generative pages cannot be embedded in a declared form yet; remove "genPages" or leave out reconcile`);
    for (const field of ['isDefault', 'deactivateOtherMainForms', 'securityRoles']) {
      if (f[field] !== undefined) errors.push(`${label}: ${field} is not supported on a declared form \u2014 the build would write it onto the form after proving its layout; set it in Maker, or leave out reconcile`);
    }
    const entity = (spec.entities || []).find((e) => e && lc(e.schemaName) === lc(f.entity));
    if (entity && Array.isArray(entity.mainFormOrder) && entity.mainFormOrder.some((n) => typeof n === 'string' && f.name && n === f.name) && lc(f.formType || 'Main') === 'main') {
      errors.push(`${label}: a declared form cannot be listed in entities[].mainFormOrder \u2014 the build would write the order onto the form after proving its layout; set the order in Maker, or leave out reconcile`);
    }
    const key = formLayoutKey(f);
    if (first.has(key)) findings.push(`${first.get(key)} and ${label} are declared forms with the same key (form:${key}): one --authorize adopt:form:${key} or overwrite:form:${key} would approve both, so give each its own name, type or table`);
    else first.set(key, label);
  });
}

function sitemapEntityTables(spec) {
  const tables = new Set();
  for (const area of (spec.appShell && spec.appShell.areas) || []) {
    for (const group of area.groups || []) {
      for (const sub of group.subAreas || []) {
        if (sub && typeof sub.entity === 'string' && !sub.page && !sub.dashboard && !sub.url) {
          tables.add(sub.entity.toLowerCase());
        }
      }
    }
  }
  return [...tables];
}

// Closed values. "exact" with no Main form listed would mean "every form" (an app with no Main form offers them all), so
// it needs at least one table with a non-empty list; the build refuses the same before any read
// (APP_MAIN_FORMS_EXACT_INVALID, engine/managed/app-components.js). pinDeclaredArtifacts only adds, so true is its one value.
function validateAppMembershipUpdate(app, errors) {
  if (app.mainFormsOnUpdate !== undefined) {
    if (app.mainFormsOnUpdate !== 'addOnly' && app.mainFormsOnUpdate !== 'exact') {
      errors.push('app.mainFormsOnUpdate must be "addOnly" or "exact"');
    } else if (app.mainFormsOnUpdate === 'exact') {
      const lists = app.mainForms && typeof app.mainForms === 'object' && !Array.isArray(app.mainForms) ? Object.values(app.mainForms) : [];
      if (!lists.some((names) => Array.isArray(names) && names.length > 0)) {
        errors.push('app.mainFormsOnUpdate "exact" needs app.mainForms with at least one table and form');
      }
    }
  }
  if (app.pinDeclaredArtifacts !== undefined && app.pinDeclaredArtifacts !== true) {
    errors.push('app.pinDeclaredArtifacts must be true or omitted');
  }
}

function validateAppMembership(spec, errors) {
  const app = spec.app || {};
  validateAppMembershipUpdate(app, errors);
  if (app.tables !== undefined) {
    if (!Array.isArray(app.tables) || app.tables.some((name) => typeof name !== 'string' || !name.trim())) {
      errors.push(tag(errors, 'app-tables.value', ['/', 'app', 'tables'], 'app.tables must be an array of non-empty table logical names'));
    } else {
      const seen = new Set();
      for (const table of app.tables) {
        const key = table.toLowerCase();
        if (seen.has(key)) errors.push(`app.tables lists table '${table}' more than once (logical names compare case-insensitively)`);
        seen.add(key);
      }
    }
  }
  if (app.mainForms === undefined) return;
  if (!app.mainForms || typeof app.mainForms !== 'object' || Array.isArray(app.mainForms)) {
    errors.push('app.mainForms must be an object mapping a sitemap table to a non-empty list of Main form names');
    return;
  }
  const navigated = new Set(sitemapEntityTables(spec));
  const seenTables = new Set();
  for (const [table, names] of Object.entries(app.mainForms)) {
    const key = table.toLowerCase();
    const label = `app.mainForms['${table}']`;
    if (seenTables.has(key)) errors.push(`${label}: table is listed more than once (logical names compare case-insensitively)`);
    seenTables.add(key);
    if (!navigated.has(key)) {
      errors.push(tag(errors, 'main-forms.table-unknown', ['/', 'app', 'mainForms', table], `${label}: '${table}' is not a sitemap Entity table (sitemap tables: ${[...navigated].join(', ') || 'none'})`));
    }
    if (!Array.isArray(names) || !names.length || names.some((name) => typeof name !== 'string' || !name.trim())) {
      errors.push(tag(errors, 'main-forms.value', ['/', 'app', 'mainForms', table], `${label}: must be a non-empty array of Main form names; an app with no Main form offers every form of the table`));
      continue;
    }
    const seenNames = new Set();
    const mains = (spec.forms || []).filter((form) => isMainForm(form) && String(form.entity || '').toLowerCase() === key);
    for (const name of names) {
      const normalized = dashboardNameKey(name);
      if (seenNames.has(normalized)) errors.push(`${label}: Main form '${name}' is listed more than once (names compare ignoring case and accents)`);
      seenNames.add(normalized);
      if (mains.filter((form) => dashboardNameKey(form.name) === normalized).length > 1) {
        errors.push(`${label}: '${name}' is ambiguous among the declared Main forms of this table \u2014 rename one`);
      }
      // A declared QuickView named "Information" can coexist with an undeclared stock Main of that
      // name. Only the active Main catalog can prove a wrong type, so resolution makes that decision.
    }
  }
}

function appMembershipWarnings(spec, warnings = []) {
  const app = spec.app || {};
  const floor = spec.minimumPluginVersion;
  if ((app.mainFormsOnUpdate !== undefined || app.pinDeclaredArtifacts !== undefined)
    && (!isPluginVersion(floor) || compareVersions(floor, APP_MEMBERSHIP_UPDATE_MIN_VERSION) < 0)) {
    warnings.push(tag(warnings, 'plugin-version.app-membership-update', ['/', 'minimumPluginVersion'], `set minimumPluginVersion to '${APP_MEMBERSHIP_UPDATE_MIN_VERSION}' or newer when using app.mainFormsOnUpdate or app.pinDeclaredArtifacts \u2014 older plugins ignore these fields`));
  }
  if (app.theme !== undefined && (!isPluginVersion(floor) || compareVersions(floor, APP_THEME_MIN_VERSION) < 0)) {
    warnings.push(tag(warnings, 'plugin-version.app-theme', ['/', 'minimumPluginVersion'], `set minimumPluginVersion to '${APP_THEME_MIN_VERSION}' or newer when using app.theme \u2014 older plugins ignore it`));
  }
  if (Object.prototype.hasOwnProperty.call(spec, 'createIdentity')
    && (!isPluginVersion(floor) || compareVersions(floor, CREATE_IDENTITY_MIN_VERSION) < 0)) {
    warnings.push(tag(warnings, 'plugin-version.create-identity', ['/', 'minimumPluginVersion'], `set minimumPluginVersion to '${CREATE_IDENTITY_MIN_VERSION}' or newer when using createIdentity \u2014 older plugins ignore it and create with fresh ids`));
  }
  if (Object.prototype.hasOwnProperty.call(spec, 'configurationIdentity')
    && (!isPluginVersion(floor) || compareVersions(floor, CONFIGURATION_IDENTITY_MIN_VERSION) < 0)) {
    warnings.push(tag(warnings, 'plugin-version.configuration-identity', ['/', 'minimumPluginVersion'], `set minimumPluginVersion to '${CONFIGURATION_IDENTITY_MIN_VERSION}' or newer when using configurationIdentity \u2014 older plugins ignore it, keep no binding store for configuration and find it by name`));
  }
  if (app.tables === undefined && app.mainForms === undefined) return warnings;
  if (!isPluginVersion(floor) || compareVersions(floor, APP_MEMBERSHIP_MIN_VERSION) < 0) {
    warnings.push(tag(warnings, 'plugin-version.app-membership', ['/', 'minimumPluginVersion'], `set minimumPluginVersion to '${APP_MEMBERSHIP_MIN_VERSION}' or newer when using app.tables or app.mainForms \u2014 older plugins ignore these fields`));
  }
  const navigated = new Set(sitemapEntityTables(spec));
  for (const table of Array.isArray(app.tables) ? app.tables : []) {
    if (typeof table === 'string' && navigated.has(table.toLowerCase())) {
      warnings.push(tag(warnings, null, ['/', 'app', 'tables'], `app.tables: '${table.toLowerCase()}' is already in the navigation; listing it again is redundant`));
    }
  }
  if (!app.mainForms || typeof app.mainForms !== 'object' || Array.isArray(app.mainForms)) return warnings;
  for (const [table, names] of Object.entries(app.mainForms)) {
    if (!Array.isArray(names)) continue;
    const allowed = new Set(names.filter((name) => typeof name === 'string').map(dashboardNameKey));
    const key = table.toLowerCase();
    const flagged = (spec.forms || []).find((form) => isMainForm(form) && String(form.entity || '').toLowerCase() === key && form.isDefault === true);
    const entity = (spec.entities || []).find((entry) => entry && String(entry.schemaName || '').toLowerCase() === key);
    const ordered = entity && Array.isArray(entity.mainFormOrder) && entity.mainFormOrder[0];
    const defaults = new Set([flagged && flagged.name, ordered].filter(Boolean));
    for (const name of defaults) {
      if (!allowed.has(dashboardNameKey(name))) {
        warnings.push(tag(warnings, null, ['/', 'app', 'mainForms', table], `app.mainForms['${table}'] excludes '${name}', the explicit default or first mainFormOrder form \u2014 the app cannot offer that form`));
      }
    }
  }
  return warnings;
}

// Keys an author reasonably reaches for that FormXml has no place for. Naming the real mechanism is
// the difference between an actionable error and a scavenger hunt - the SDK's own refusal reports a
// JSON pointer into the compiled intent, which an author who wrote a spec cannot map back to a key.
const FORM_LAYOUT_KEY_HINTS = {
  showLabel: " \u2014 a TAB has no label toggle in FormXml; use the tab's `label`, or move the toggle to a section's `showLabel`",
  labelPosition: ' \u2014 label position is not expressible per tab/section through this SDK',
  locked: ' \u2014 section locking is not expressible through this SDK',
  column: " \u2014 did you mean 'columns'?",
  field: " \u2014 did you mean 'fields'?",
  title: " \u2014 did you mean 'label'?",
  visibility: " \u2014 did you mean 'visible'?",
  colSpan: " \u2014 did you mean 'colspan'?",
  rowSpan: " \u2014 did you mean 'rowspan'?",
  readonly: " \u2014 did you mean 'readOnly'?",
};

// Sections a tab declares, from EITHER shape: directly on `sections` (the single-full-width-column
// shorthand) or nested inside `columns[]` (the multi-column form). Every raw-spec reader must go
// through this - reading `tab.sections` alone silently skips every check for a multi-column tab,
// which is how a lint rule came to report such a tab as having no sections at all.
function formSectionsOf(tab) {
  if (!tab || typeof tab !== 'object') return [];
  if (Array.isArray(tab.columns)) return tab.columns.flatMap((c) => (c && Array.isArray(c.sections) ? c.sections : []));
  return Array.isArray(tab.sections) ? tab.sections : [];
}

function validateFormLayoutKeys(f, errors) {
  if (!f || !Array.isArray(f.tabs)) return;
  const label = `form '${f.name || f.entity}'`;
  // An explicit layout has to supply real structure, and this is the gate that decides: the BUILD
  // runs `validateAppSpec` only - it never calls the standalone lint - so a rule that lives only in
  // `spec-lint.js` does not stop a deploy.
  //
  // MEASURED before this check, all with `validate.ok === true`:
  //   tabs: []                        -> compiled 0 tabs, 0 sections, 0 bound cells
  //   tab with sections: []           -> compiled 1 tab,  0 sections, 0 bound cells
  //   tab with columns: []            -> same
  //   tab with columns:[{sections:[]}]-> same
  // Every declared field was silently dropped, because there is nowhere to place one
  // (`firstSectionRowsPointer` returns ''). `tabs: []` is worse still: with notes enabled the
  // compiler throws a raw `Cannot read properties of undefined (reading 'columns')` rather than
  // reporting anything an author can act on.
  //
  // `layout: 'explicit'` with no `tabs` key at all is already rejected elsewhere, so only the
  // present-but-empty shapes are handled here.
  if (f.tabs.length === 0) {
    errors.push(tag(errors, 'form.no-tabs', [f, 'tabs'], `${label}: uses an explicit layout but declares no tabs \u2014 add at least one tab with a section, or use layout:'auto'`));
  }
  const unknown = (where, obj, allowed) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const k of Object.keys(obj)) {
      if (allowed.has(k)) continue;
      errors.push(tag(errors, 'form.key-unknown', [obj, k], `${label}: unknown key '${k}' on ${where}${FORM_LAYOUT_KEY_HINTS[k] || ''} (allowed: ${[...allowed].join(', ')})`));
    }
  };
  const checkSpan = (where, entry) => {
    for (const key of ['colspan', 'rowspan']) {
      const v = entry[key];
      if (v === undefined) continue;
      if (!Number.isInteger(v) || v < 1) errors.push(`${label}: ${where} has ${key} '${v}' \u2014 it must be a whole number of ${key === 'colspan' ? 'columns' : 'rows'}, 1 or greater`);
    }
  };
  // A tab/section/form-column entry the compiler will DEREFERENCE. `unknown` deliberately ignores a
  // non-object, so `tabs: [null]` used to reach compileFormIntent - which reads `t.columns` - as a raw
  // TypeError instead of a structural validation error.
  const mustBeObject = (where, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) return true;
    errors.push(`${label}: ${where} must be an object, got ${Array.isArray(v) ? 'an array' : JSON.stringify(v)}`);
    return false;
  };
  // `expanded`/`visible`/`showLabel` are only ever truth-tested by the compiler (`!== false`), so a
  // STRING "false" compiles as true and silently deploys the opposite of what was authored - the same
  // silent-no-op class the allow-list exists to end.
  const checkBooleans = (where, o, keys) => {
    for (const k of keys) {
      if (o[k] === undefined) continue;
      if (typeof o[k] !== 'boolean') errors.push(`${label}: ${where} has ${k} '${o[k]}' \u2014 it must be true or false, not a ${typeof o[k]}`);
    }
  };
  // Names are IDENTITY for the build's topology reconcile (it matches a deployed container by name,
  // and keys its placement targets by name), so two containers sharing one name make both
  // declarations resolve to the same live container.
  //
  // Checked on the EFFECTIVE name - the authored one, or the compiler's generated fallback - because
  // a generated name is just as real an identity. An unnamed first section and an explicit
  // `name: "section_0_0"` both compile to `section_0_0`, so create emits two sections while
  // `declaredSectionByField`/`sectionTargets` route both their fields to one. MEASURED before this
  // gate: the compiled intent carried two sections named `section_0_0`.
  //
  // Reserving the generated namespace instead would be wrong: a spec DOWNLOADED from a deployed app
  // carries the real deployed section names, which for an app this compiler built are exactly these
  // generated ones - rejecting them would break every download -> rebuild round-trip.
  const seenTabNames = new Map();
  const seenSectionNames = new Map();
  const checkUniqueName = (where, authored, effective, seen, kind) => {
    if (effective === undefined || effective === null || effective === '') return;
    const key = String(effective).toLowerCase();
    if (seen.has(key)) {
      const prev = seen.get(key);
      // Name the generated side explicitly - an author who wrote only one of the two names would
      // otherwise get an error about a name they cannot find anywhere in their spec.
      const origin = (!authored || !prev.authored)
        ? ` \u2014 an unnamed ${kind} is given the generated name '${effective}', so this collides with it`
        : '';
      errors.push(tag(errors, 'form.part-name-repeated', [f], `${label}: ${where} reuses the ${kind} name '${effective}', already used by ${prev.where}${origin} \u2014 a ${kind} name is its identity on a rebuild, so duplicates make both declarations target the same deployed ${kind}. Give one of them a different \`name\`.`));
      return;
    }
    seen.set(key, { where, authored: !!authored });
  };
  // A FIELD is identity too, and form-wide. The create path emits one cell per entry, but every
  // reconcile path keys placement by logical name and takes the FIRST: `declaredSectionByField`
  // resolves a field to one section, `findFieldCellPointer` targets the first matching cell, and
  // `formFieldLogicals` de-duplicates. So a field listed twice deploys TWO cells on a fresh create
  // and ONE on a rebuild - the same spec producing two different forms, which is the silent
  // disagreement this whole gate exists to end.
  //
  // MEASURED on a two-section form listing `contoso_name` in both: the compiled intent carries 2
  // bound cells while declaredSectionByField resolves the field to the first section only.
  //
  // Rejecting rather than implementing multi-placement because one-cell-per-field is what the rest
  // of the pipeline is built on; supporting a second placement would mean teaching the reconcile,
  // the prune and the verifier oracle to carry a set of pointers per field.
  const seenFieldNames = new Map();
  const checkUniqueField = (where, name) => {
    if (typeof name !== 'string' || !name) return;
    const key = name.toLowerCase();
    if (seenFieldNames.has(key)) {
      errors.push(`${label}: ${where} places field '${name}' again \u2014 it is already placed by ${seenFieldNames.get(key)}. A form places each field once: a rebuild resolves the field to its first placement, so the second cell would deploy on a fresh create and then vanish on the next build. Remove the duplicate, or move the field to the section you want it in.`);
      return;
    }
    seenFieldNames.set(key, where);
  };
  f.tabs.forEach((t, ti) => {
    const where = `tab ${t && t.label ? `'${t.label}'` : `#${ti + 1}`}`;
    if (!mustBeObject(where, t)) return;
    unknown(where, t, FORM_TAB_KEYS);
    checkBooleans(where, t, ['expanded', 'visible']);
    checkUniqueName(where, t.name, t.name || generatedTabName(ti), seenTabNames, 'tab');
    // Section names are checked COLUMN-AWARE, because the index that feeds the generated name is the
    // section's position within its form-column - not its position in the flattened list the
    // per-section checks below walk. Done in its own pass so those checks keep their existing
    // flattened numbering, and their messages do not churn.
    formColumnsOf(t).forEach((c, ci) => {
      const colSections = (c && Array.isArray(c.sections)) ? c.sections : [];
      colSections.forEach((s, si) => {
        if (!s || typeof s !== 'object' || Array.isArray(s)) return;
        const nwhere = `${where} section ${s.label ? `'${s.label}'` : `#${si + 1}`}${ci > 0 ? ` (column #${ci + 1})` : ''}`;
        checkUniqueName(nwhere, s.name, s.name || generatedSectionName(ti, ci, si), seenSectionNames, 'section');
      });
    });
    // A tab is EITHER the single-full-width-column shorthand or the explicit multi-column shape.
    // Accepting both would leave the compiler to pick one and silently discard the other's sections.
    if (t && Array.isArray(t.columns) && Array.isArray(t.sections)) {
      errors.push(`${label}: ${where} declares both 'sections' and 'columns' \u2014 'sections' is the shorthand for one full-width column, so use one or the other (move those sections into columns[0].sections).`);
    }
    // `columns` means an INTEGER grid width on a section but an ARRAY of form-columns on a tab - the
    // single most confusable key in this schema. A non-array tab `columns` used to validate clean and
    // then be discarded by the compiler (which reads `Array.isArray(t.columns)`), so `"columns": 2`
    // on a tab silently produced a one-column form: exactly the silent no-op this allow-list exists
    // to end.
    if (t && t.columns !== undefined && !Array.isArray(t.columns)) {
      errors.push(`${label}: ${where} has columns '${t.columns}' \u2014 on a TAB, 'columns' is the list of form-columns ([{ "width": "60%", "sections": [...] }]). To give a SECTION a multi-column grid, put 'columns': ${t.columns} on the section instead.`);
    }
    const columns = (t && Array.isArray(t.columns)) ? t.columns : [];
    columns.forEach((c, ci) => {
      const cwhere = `${where} column #${ci + 1}`;
      if (!mustBeObject(cwhere, c)) return;
      unknown(cwhere, c, FORM_TAB_COLUMN_KEYS);
      // Dataverse omits an undefined width from columnToRaw and then rejects the push, and a width
      // that is not a percentage does not lay out at all.
      if (c && c.width !== undefined && !/^\d{1,3}%$/.test(String(c.width))) {
        errors.push(`${label}: ${where} column #${ci + 1} has width '${c.width}' \u2014 a form-column width must be a percentage such as '60%'`);
      }
      // A non-array `sections` is treated as absent by formSectionsOf, so the column's whole layout
      // would be silently dropped rather than rejected.
      if (c && c.sections !== undefined && !Array.isArray(c.sections)) {
        errors.push(`${label}: ${where} column #${ci + 1} has a non-array 'sections' \u2014 it must be a list of sections`);
      }
    });
    const sections = formSectionsOf(t);
    // A tab with no section has nowhere to place a field, a sub-grid or a quick-view, so everything
    // the author declared for it is dropped in silence. Checked against the FLATTENED list, so the
    // multi-column shape counts too - looking at `t.sections` alone would report every multi-column
    // tab as empty, which is the same silent disagreement in the other direction.
    if (sections.length === 0) {
      errors.push(tag(errors, 'form.tab-empty', [t], `${label}: ${where} has no sections \u2014 add at least one section with fields, or drop the tab.`));
    }
    sections.forEach((s, si) => {      const swhere = `${where} section ${s && s.label ? `'${s.label}'` : `#${si + 1}`}`;
      if (!mustBeObject(swhere, s)) return;
      unknown(swhere, s, FORM_SECTION_KEYS);
      checkBooleans(swhere, s, ['showLabel', 'visible']);
      if (s && s.columns !== undefined && (!Number.isInteger(s.columns) || s.columns < 1 || s.columns > 4)) {
        errors.push(`${label}: ${swhere} has columns '${s.columns}' \u2014 a section may span 1 to 4 columns`);
      }
      const entries = (s && Array.isArray(s.fields) ? s.fields : []);
      entries.forEach((entry, fi) => {
        // Runs for BOTH entry shapes - a bare logical-name string and a `{ name, ... }` object -
        // because either one places a cell, so either one can be the duplicate.
        checkUniqueField(swhere, typeof entry === 'string'
          ? entry
          : (entry && typeof entry === 'object' && !Array.isArray(entry) ? entry.name : undefined));
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
        const fwhere = `${swhere} field '${entry.name || '?'}'`;
        unknown(fwhere, entry, FORM_FIELD_ENTRY_KEYS);
        checkSpan(fwhere, entry);
        // A cell that spans DOWN reserves its column in the rows beneath it, and the following row's
        // cells fill the section left to right - so a field declared after a spanning one lands in
        // the reserved slot. Every stock Dataverse form that uses `rowspan` puts it on the LAST cell
        // of its section (measured on the account and contact Main forms), so that is the shape this
        // compiler emits.
        //
        // This is a COMPILER limitation, not a platform one: an empty SPACER cell occupies the
        // reserved slot and the SDK serializes it correctly (measured against the vendored bundle -
        // `{}` pushes as `<cell ... colspan="1" rowspan="1" />`). Emitting spacers would lift this
        // restriction; until the compiler does, rejecting is better than silently mispositioning a
        // control. Tracked in #581.
        if (Number.isInteger(entry.rowspan) && entry.rowspan > 1 && fi !== entries.length - 1) {
          errors.push(`${label}: ${fwhere} has rowspan ${entry.rowspan} but is not the last field in its section \u2014 a cell that spans rows reserves its column underneath, and this compiler does not yet emit the spacer cell needed to place a field beside it. Move this field to the end of the section, or drop the rowspan.`);
        }
      });
    });
  });
}

function validateFormFieldOptions(f, entityByLower, errors, warnings, unknownKeyFindings = errors) {
  const label = `form '${f.name || f.entity}'`;
  const entity = entityByLower.get(String(f.entity || '').toLowerCase());
  const columnType = (logical) => {
    if (!entity) return undefined;
    const c = (entity.columns || []).find((x) => x && x.schemaName && x.schemaName.toLowerCase() === logical);
    return c && (c.type || 'Text');
  };
  const explicit = Array.isArray(f.tabs) || f.layout === 'explicit';
  // Every field this form declares an option for, from either route, so the checks below run once
  // per (field, source) pair with a source-accurate message.
  const seen = [];
  // Fields the EXPLICIT layout lists by position. An `after` anchor for one of these - from either
  // route - would give the form two competing orderings.
  const listedByLayout = new Set();

  for (const t of (Array.isArray(f.tabs) ? f.tabs : [])) {
    for (const s of formSectionsOf(t)) {
      if (s && s.fields !== undefined && !Array.isArray(s.fields)) {
        // Guard the compiler, which does `(s.fields || []).map(...)`. A string is ITERABLE and every
        // character of it IS a string, so a `fields: "new_name"` typo would pass a naive per-entry
        // check and then throw a raw TypeError at compile time instead of producing a finding. A
        // non-iterable value (`{}`, `3`) would throw right here. Note `spec-shape.js` does not model
        // `fields`, so `normalizeSpecShape` does not coerce it - this check is load-bearing.
        errors.push(tag(errors, 'form.section-fields', [s, 'fields'], `${label}: a section's fields must be an array of column logical names`));
        continue;
      }
      for (const entry of ((s && s.fields) || [])) {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          if (!entry.name || typeof entry.name !== 'string') {
            errors.push(`${label}: a field entry object is missing a string 'name'`);
            continue;
          }
          listedByLayout.add(String(entry.name).toLowerCase());
          seen.push({ name: String(entry.name).toLowerCase(), opt: entry, where: `field '${entry.name}'`, inline: true });
        } else if (typeof entry === 'string') {
          listedByLayout.add(entry.toLowerCase());
        } else {
          errors.push(`${label}: a field entry must be a column logical name or an object { name, ${FIELD_OPTION_SHAPE} }`);
        }
      }
    }
  }

  if (f.fieldOptions !== undefined) {
    if (!f.fieldOptions || typeof f.fieldOptions !== 'object' || Array.isArray(f.fieldOptions)) {
      errors.push(`${label}: fieldOptions must be an object keyed by column logical name`);
    } else {
      for (const key of Object.keys(f.fieldOptions)) {
        const v = f.fieldOptions[key];
        if (!v || typeof v !== 'object' || Array.isArray(v)) {
          errors.push(`${label}: fieldOptions['${key}'] must be an object { ${FIELD_OPTION_SHAPE} }`);
          continue;
        }
        // Only the entry's OWN keys (Object.keys): a key the entry does not take is reported here, worded
        // like the inline entry's check (validateFormLayoutKeys), instead of being dropped by the compiler -
        // as an error, or as a warning where validateAppSpec says the spec is only read (fieldOptionKeyFindings).
        // A named form also names its table: a field belongs to a table, and two tables' forms can share
        // a name.
        for (const k of Object.keys(v)) {
          if (FIELD_OPTION_KEYS.includes(k)) continue;
          unknownKeyFindings.push(tag(unknownKeyFindings, 'form.field-option-unknown', [v, k], `${label}${f.name && f.entity ? ` (table ${f.entity})` : ''}: unknown key '${k}' on fieldOptions['${key}']${fieldOptionKeyHint(k)} (allowed: ${FIELD_OPTION_KEYS.join(', ')})`));
        }
        seen.push({ name: String(key).toLowerCase(), opt: v, where: `fieldOptions['${key}']`, inline: false });
      }
    }
  }

  // A declared form (forms[].reconcile "declared", while its build path is enabled) owns the flags the spec states, an explicit
  // false included: engine/features/forms/form-layout-reconcile.js clears the flag and records false apart from absent. The additive path only ever
  // writes the enabled state, so everywhere else false stays refused.
  const declaredFalseApplies = declaredFeatureOn('forms') && !!f && f.reconcile === 'declared';
  for (const { name, opt, where, inline } of seen) {
    // A form-level span reaches the compiler exactly as an inline one does (mergeFieldOptions), so it
    // gets the same whole-number check. Inline entries are already checked by the layout validator;
    // before this, a `fieldOptions` `colspan: 0` or `"abc"` was dropped in silence.
    if (!inline) {
      for (const key of ['colspan', 'rowspan']) {
        const n = opt[key];
        if (n === undefined) continue;
        if (!Number.isInteger(n) || n < 1) {
          errors.push(`${label}: ${where} has ${key} '${n}' \u2014 it must be a whole number of ${key === 'colspan' ? 'columns' : 'rows'}, 1 or greater`);
        } else if (key === 'rowspan' && n > 1) {
          // A row-spanning cell is only safe as the LAST cell of its section (the trailing rule in
          // the layout validator). A form-level option cannot see where its field lands - an auto
          // layout picks the order, and adding a column later can make a trailing span non-trailing -
          // so the compiler would emit a reservation directly above the next field. Measured: under
          // an auto layout `fieldOptions: { new_a: { rowspan: 2 } }` compiled new_a[r2] above new_b.
          errors.push(`${label}: ${where} sets rowspan ${n}, which only an explicit layout can place safely \u2014 declare it inline on the LAST field of its section, as { "name": "${name}", "rowspan": ${n} }.`);
        }
      }
    }
    for (const flag of ['readOnly', 'hidden']) {
      if (opt[flag] === undefined) continue;
      if (typeof opt[flag] !== 'boolean') {
        errors.push(tag(errors, 'form.field-flag', [opt, flag], `${label}: ${where} ${flag} must be a boolean`));
      } else if (opt[flag] === false && !declaredFalseApplies) {
        errors.push(tag(errors, 'form.field-flag-false', [opt, flag], `${label}: ${where} sets ${flag}: false, which the build cannot apply \u2014 it only ever writes the ENABLED state, so a maker's existing setting is never silently cleared. Omit the flag, or clear it in the form designer.`));
      }
    }
    if (opt.after !== undefined) {
      if (typeof opt.after !== 'string' || !opt.after.trim()) {
        errors.push(`${label}: ${where} after must be the logical name of another field on this form`);
      } else if (String(opt.after).toLowerCase() === name) {
        errors.push(`${label}: ${where} anchors '${name}' after itself`);
      } else if (inline || listedByLayout.has(name)) {
        // An explicit layout already expresses order by listing position, so honouring `after` for a
        // listed field would give the form two competing orderings - and they would DISAGREE: the
        // create path follows the authored list, while the reconcile applies the anchor, so the same
        // spec would produce one order on a new form and another on the first rebuild.
        // A form-level anchor for a field the layout does NOT list stays legal: that is the
        // `prune: false` case, where the point is to position a control on a deployed form without
        // re-declaring the rest of it.
        errors.push(`${label}: ${where} cannot use 'after' for a field an explicit tabs layout already lists \u2014 the listed order positions it. Move it in the list instead, or drop it from the list if you mean to position it against fields this layout does not declare.`);
      }
    }
    // A BigInt has no Unified Interface control, so a form placement renders "Error loading control".
    // Auto layout skips them outright; an explicit layout still honours the author, but declaring
    // per-control options for one is almost certainly a mistake worth surfacing.
    if (columnType(name) === 'BigInt') {
      warnings.push(`${label}: ${where} targets '${name}', a BigInt column \u2014 Big Integer has no Unified Interface form control, so it renders "Error loading control" wherever it is placed`);
    }
  }

  // Two contradictory anchor shapes. Both are silently unstable rather than wrong-but-stable: the
  // reconcile moves each field to its anchor on every build and they undo each other, so the form
  // never converges and a rebuild issues writes forever. Neither can be resolved automatically -
  // "immediately after X" cannot be true of two fields at once, and a cycle has no valid order - so
  // they are rejected at author time instead of being papered over by the placement code.
  const anchorOf = new Map();
  for (const { name, opt } of seen) {
    if (opt.after && typeof opt.after === 'string') anchorOf.set(name, String(opt.after).toLowerCase());
  }
  const claimants = new Map();
  for (const [name, anchor] of anchorOf) {
    if (!claimants.has(anchor)) claimants.set(anchor, []);
    claimants.get(anchor).push(name);
  }
  for (const [anchor, names] of claimants) {
    if (names.length > 1) {
      errors.push(`${label}: ${names.map((n) => `'${n}'`).join(' and ')} are both anchored after '${anchor}' \u2014 only one field can sit immediately after another. Chain them instead (anchor the second one after the first).`);
    }
  }
  for (const start of anchorOf.keys()) {
    const seenInWalk = new Set([start]);
    let cur = anchorOf.get(start);
    while (cur !== undefined) {
      if (seenInWalk.has(cur)) {
        if (cur === start) errors.push(tag(errors, 'form.anchor-cycle', [f], `${label}: the 'after' anchors form a cycle through '${start}' \u2014 there is no order that satisfies them all.`));
        break;
      }
      seenInWalk.add(cur);
      cur = anchorOf.get(cur);
    }
  }

  if (f.prune !== undefined) {
    if (typeof f.prune !== 'boolean') {
      errors.push(tag(errors, 'form.prune', [f, 'prune'], `${label}: prune must be a boolean`));
    } else if (f.prune === false && !explicit) {
      warnings.push(tag(warnings, 'form.prune-auto', [f, 'prune'], `${label}: prune: false has no effect on an auto layout \u2014 an auto layout is already additive and never removes a field`));
    }
  }

  // What the auto layout of a Quick Create form leaves out (artifact-intent.js refusedOnForm), said so that the maker does not look for it there.
  const files = f.formType === 'QuickCreate' && !explicit ? ((entity && entity.columns) || []).filter((c) => c && c.type === 'File').map((c) => c.schemaName) : [];
  if (files.length) warnings.push(tag(warnings, 'form.file-column-left-out', [f], `${label}: Dataverse does not take a File column on a Quick Create form, so the generated layout leaves out ${files.join(', ')}. Users add the file on the Main form, once the row is saved.`));

  // An explicit layout that names a BigInt column produces a broken control on a live record. It is a
  // warning, not an error: the author asked for it by name and may be pairing it with a custom control.
  if (explicit) {
    for (const t of (Array.isArray(f.tabs) ? f.tabs : [])) {
      for (const s of formSectionsOf(t)) {
        // Re-guard: the array check in the first loop `continue`s that loop only. Without repeating
        // it here a non-iterable `fields` (e.g. `{}` or `3`) throws a raw TypeError out of
        // validateAppSpec - discarding the correct finding the first loop already pushed.
        if (!Array.isArray(s && s.fields)) continue;
        for (const entry of s.fields) {
          const nm = String((entry && typeof entry === 'object' ? entry.name : entry) || '').toLowerCase();
          if (nm && columnType(nm) === 'BigInt') {
            warnings.push(`${label}: field '${nm}' is a BigInt column \u2014 Big Integer has no Unified Interface form control, so it will render "Error loading control" on every record. Keep it off the form (it stays readable through the API).`);
          } else if (nm && f.formType === 'QuickCreate' && columnType(nm) === 'File') warnings.push(tag(warnings, 'form.file-column', [entry && typeof entry === 'object' ? entry : s.fields], `${label}: field '${nm}' is a File column, which Dataverse does not take on a Quick Create form, so the build stops when it saves this form, after the tables. Leave it out: users add the file on the Main form, once the row is saved.`));
        }
      }
    }
  }
}

// Every sample-data row must be a real record object. The seeder spreads each row into a column map,
// and JS spreads a non-object into something plausible rather than failing, so these reached
// Dataverse as garbage instead of being rejected up front (MEASURED):
//   null    -> TypeError at Object.keys - a raw crash, not a diagnosable spec error
//   'abc'   -> { "0":"a", "1":"b", "2":"c" }  - index-keyed "columns"
//   42/true -> {}                             - an empty record, silently seeded
//   ['x']   -> { "0":"x" }                    - same index-keyed shape
// An array is rejected explicitly because `typeof [] === 'object'`.
//
// SHARED deliberately. There are TWO public provisioning entry points - `validateAppSpec` (the
// app-builder path) and `validateProvisionInput` (the provision-entities CLI) - and both seed through
// the same `provisionSampleData`. Gating only one left the other crashing on `null` and coercing
// primitives, AFTER the solution and data model had already been written. One rule, one place.
function validateSampleDataRows(entityKey, records, errors) {
  if (!Array.isArray(records)) return errors;
  records.forEach((rec, i) => {
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) {
      errors.push(tag(errors, 'sample.row-form', [records, i], `sampleData['${entityKey}'][${i}] must be an object mapping column names to values, got `
        + `${rec === null ? 'null' : Array.isArray(rec) ? 'an array' : typeof rec}`));
    }
  });
  return errors;
}

// `facts` are what the contract cannot know by itself, passed by its host: { pluginVersion, parseUrl } (see pluginVersionFact and
// isSafeHttpUrl). The contract keeps nothing between calls, so each call states its own.
function validateAppSpec(spec, opts = {}, facts = {}) { return traced(facts, spec, () => validateSpecWith(spec, opts, facts, false)); }
// Only for app.plan's own copy on the shipped stock build CLI route. Assumes no foreign delegate can reach that graph through validation.
// For arbitrary input use validateAppSpec.
function validateStockBuildCliPlanCopyInternal(spec, opts = {}, facts = {}) { return validateSpecWith(spec, opts, facts, true); }
function validateSpecWith(spec, opts, facts, stockCopy) {
  const profile = opts.profile || 'deploy';
  const parseUrl = facts && facts.parseUrl;
  // The column rules below (an AutoNumber column's format, a `required` value) say what the BUILD can use, so every profile that builds or plans a
  // build holds a spec to them. The structural profile - teardown's, which also serves preview and the eval harness - does not: it reads a spec for
  // the tables and components it names, and a spec an earlier release accepted and built (an AutoNumber column made as text, a `required: "true"`
  // made not required) must still be torn down. The same arrangement as the relationship-name collisions checked at the end of this function.
  const checksColumnValues = profile !== 'structural';
  const errors = findingList(facts);
  // Non-blocking advisories (e.g. a PRE-EXISTING duplicate page name the current run did not create).
  // Additive to the return shape - callers that only read { ok, errors } are unaffected.
  const warnings = findingList(facts);
  // Where the two column rules' findings go: errors, or - for read-only verification, which passes `columnValues: 'warn'` - warnings. Verification creates
  // and updates nothing and only reads whether each column exists, so rules that keep a BUILD from misreading a column's declaration have nothing to
  // protect there, and the spec of an app an earlier release built from a value they refuse must still reach its deployment. The same arrangement as
  // `relationshipCollisions: 'warn'` at the end of this function; every other caller keeps the error.
  const columnValueFindings = opts.columnValues === 'warn' ? warnings : errors;
  // Where an unknown key of a form's `fieldOptions` entry goes (validateFormFieldOptions). Every profile that builds or plans a build
  // keeps it an error: the build drops such a key, so the option would never be applied. A release before that check accepted and built
  // a spec carrying one (the key was ignored), and a spec that is only READ to act on its deployment must still be read - so the
  // structural profile (teardown, preview) takes it as a warning in the same words, and so does read-only verification, which keeps the
  // deploy profile and passes `fieldOptionKeys: 'warn'`, as it passes `columnValues: 'warn'`. Nothing else about the entry moves.
  const fieldOptionKeyFindings = profile === 'structural' || opts.fieldOptionKeys === 'warn' ? warnings : errors;
  // Where an unknown key of a table's `primaryAttribute` goes (primaryAttributeKeyProblems), by the same arrangement as fieldOptions keys
  // above: the build ignores such a key, so every profile that builds or plans a build keeps it an error, while a release before the check
  // accepted and built a spec carrying one - so the structural profile and read-only verification (`primaryAttributeKeys: 'warn'`) take it
  // as a warning in the same words.
  const primaryAttributeKeyFindings = profile === 'structural' || opts.primaryAttributeKeys === 'warn' ? warnings : errors;
  // Where an unknown key of a `views[]` entry or of one of its filter items goes (viewKeyProblems), by the same arrangement again: the build
  // drops such a key, so every profile that builds or plans a build keeps it an error, while a release before the check accepted and built a
  // spec carrying one (the view without its filter) - so the structural profile and read-only verification (`viewKeys: 'warn'`) take it as a
  // warning in the same words, and an app built from such a spec can still be torn down, previewed and verified.
  const viewKeyFindings = profile === 'structural' || opts.viewKeys === 'warn' ? warnings : errors;
  // Where a sample-data key problem goes (sampleRowKey; the sampleData gate below; no key at all is always a warning), by the same arrangement: every profile that builds or plans a build keeps it an error, while a release before the
  // check accepted and built such a spec - so the structural profile and read-only verification (`sampleDataKeys: 'warn'`) take it as a
  // warning in the same words. Those two refuse a repeated value only where 2.30.0 did (sample-row-key.js repeatsOlderKey): what it accepted may be deployed.
  // A plan made with the structural profile that adds the rows says so (`sampleDataLoaded`), and is held to them as the build is.
  const sampleDataKeyFindings = (profile === 'structural' && opts.sampleDataLoaded !== true) || opts.sampleDataKeys === 'warn' ? warnings : errors;
  // Where a granted table that is no table logical name goes, by the same arrangement: a build refuses it, but 2.30.0 accepted it and stopped only at its security
  // phase, after it had made the tables and the app - so the structural profile and read-only verification (`grantTables: 'warn'`) take it as a warning.
  const grantTableFindings = profile === 'structural' || opts.grantTables === 'warn' ? warnings : errors;
  if (!VALIDATION_PROFILES.includes(profile)) {
    return { ok: false, errors: [`unknown validation profile '${profile}' (valid: ${VALIDATION_PROFILES.join(', ')})`], warnings };
  }
  if (!spec || typeof spec !== 'object') {
    errors.push(tag(errors, 'document.form', ['/'], 'spec is not an object'));
    return { ok: false, errors, warnings };
  }
  // Structural normalization (shared with lintAppSpec) so a half-typed collection produces findings
  // rather than a raw TypeError. Covers NESTED collections too - `entity.columns: {}` and
  // `appShell.areas: {}` are realistic mid-edit states that reach `for...of` and throw.
  const shape = normalizeSpecShape(spec, facts);
  addFindings(errors, shape.errors);
  spec = shape.spec;
  // CAPABILITY GATE (#584 item 5). A spec may declare the minimum plugin version that can build it;
  // an older plugin refuses rather than mis-compiling it.
  //
  // \u26a0 MEASURED LIMITATION, stated here because it is easy to over-promise: this gate protects
  // FORWARD only. Consumers already shipped cannot be made to reject anything - the 2.8.0 validator
  // accepts an unknown top-level key, `schemaVersion: 3` and even `schemaVersion: 99`, all with
  // `ok: true`, because it validates none of them. So this does NOT retroactively protect a maker
  // running an older plugin; it makes the requirement explicit and machine-checkable from here on,
  // and every future consumer inherits it.
  //
  // What DOES protect the reported harm today is the destructive preflight: the failure mode in
  // #584 (an old compiler reducing a columns-only form to an empty field set) surfaces as a plan to
  // remove every non-primary field, which requires authorization before it can be written.
  // createIdentity (creates-identity.js readCreateIdentityMode): absent, or exactly "stable-v1" (stable create ids for the
  // declared views and charts). Any other value is refused here and never read as absent: a typo must not fall back to fresh ids
  // on the build that was meant to keep them.
  if (Object.prototype.hasOwnProperty.call(spec, 'createIdentity') && spec.createIdentity !== CREATE_IDENTITY_STABLE) {
    // Checked here rather than through creates-identity.js readCreateIdentityMode, which says the same: a default build must not load
    // the stable-identity modules, and creates-identity.js requires this module. A test pins the two to one value.
    errors.push(tag(errors, 'identity.value', ['/', 'createIdentity'], `create-identity-invalid: createIdentity must be "${CREATE_IDENTITY_STABLE}" or absent; got ${JSON.stringify(spec.createIdentity)}`));
  }
  // configurationIdentity: absent, or exactly "stable-v1" (exact ids and a binding store for the declared environment variables,
  // connection references, Custom APIs and duplicate detection rules). Like createIdentity, any other value is refused and never
  // read as absent: a typo must not fall back to name lookups on the build that was meant to keep exact ids.
  if (Object.prototype.hasOwnProperty.call(spec, 'configurationIdentity') && spec.configurationIdentity !== CREATE_IDENTITY_STABLE) {
    errors.push(tag(errors, 'identity.value', ['/', 'configurationIdentity'], `create-identity-invalid: configurationIdentity must be "${CREATE_IDENTITY_STABLE}" or absent; got ${JSON.stringify(spec.configurationIdentity)}`));
  }
  if (spec.minimumPluginVersion !== undefined) {
    const want = spec.minimumPluginVersion;
    // ANCHORED at BOTH ends on purpose. A prefix-only pattern accepted `2..9` on its leading `2`,
    // and compareVersions' `parseInt(n, 10) || 0` then read the empty component as 0 and enforced
    // 2.0.9 - a different floor than the author wrote, with no error. The optional `-pre`/`+build`
    // suffix is permitted because compareVersions deliberately compares the release CORE.
    if (!isPluginVersion(want)) {
      errors.push(tag(errors, 'plugin-version.form', ['/', 'minimumPluginVersion'], `minimumPluginVersion must be a dotted version string like '2.9.0', got ${JSON.stringify(want)}`));
    } else {
      const have = pluginVersionFact(facts);
      if (!have) {
        // FAIL CLOSED. The spec has explicitly declared a floor, so "we could not read our own
        // version" must not become "requirement satisfied" - that would let an incompatible install
        // reach the write path with no check and no override. A spec that declares NO minimum is
        // unaffected, so this cannot break any existing spec.
        errors.push(tag(errors, 'plugin-version.unreadable', ['/', 'minimumPluginVersion'], `this spec requires model-apps ${want} or newer, but this plugin's own manifest version could not be read, `
          + 'so the requirement cannot be checked. Reinstall or repair the plugin rather than removing this line.'));
      } else if (compareVersions(have, want) < 0) {
        errors.push(tag(errors, 'plugin-version.too-old', ['/', 'minimumPluginVersion'], `this spec requires model-apps ${want} or newer, but the running plugin is ${have}. `
          + 'It declares capabilities this version would not build correctly \u2014 upgrade the plugin rather than removing this line.'));
      }
    }
  }
  if (!spec.solution || !spec.solution.uniqueName) {
    errors.push(tag(errors, 'solution.name-missing', ['/', 'solution', 'uniqueName'], 'solution.uniqueName is required'));
  }
  if (!spec.solution || !spec.solution.publisherPrefix) {
    errors.push(tag(errors, 'solution.prefix-missing', ['/', 'solution', 'publisherPrefix'], 'solution.publisherPrefix is required'));
  }
  if (!spec.app || !spec.app.name) {
    errors.push(tag(errors, 'app.name-missing', ['/', 'app', 'name'], 'app.name is required'));
  }
  during(errors, null, ['/', 'solution', 'description'], null, () => validateDescription(spec.solution && spec.solution.description, 'solution', errors));
  // allowEmpty: `app.description: ""` is the established shape (download-model-app emits it).
  during(errors, null, ['/', 'app', 'description'], null, () => validateDescription(spec.app && spec.app.description, 'app', errors, { allowEmpty: true }));
  for (const gc of each(errors, spec.globalChoices || [])) {
    validateDescription(gc && gc.description, `globalChoice '${(gc && gc.name) || '(unnamed)'}'`, errors);
    // Choice labels may be localized (AB#6686428). The SDK serializes an LCID map into a multi-entry
    // LocalizedLabels array on BOTH the option-set display name and each option's label.
    const gcLabel = `globalChoice '${(gc && gc.name) || '(unnamed)'}'`;
    validateLabel(gc && gc.displayName, `${gcLabel}: displayName`, errors, { warnings, baseLanguageCode: spec.languageCode });
    validateChoiceOptionLabels(gc && gc.options, gcLabel, errors, { warnings, baseLanguageCode: spec.languageCode });
    rejectLocalizedGlobalChoice(gc, gcLabel, errors);
  }
  // 2.21.0 schema fields: explicit option values, dateTimeBehavior, isSecured, the table flags and fieldSecurityProfiles.
  {
    const features = validateSchemaFeatures(spec, { newList: () => findingList(facts) });
    addFindings(errors, features.errors);
    addFindings(warnings, features.warnings);
  }
  // 2.21.0 configuration kinds: environmentVariables, connectionReferences, customApis, duplicateDetectionRules and solution.version
  // (host/configuration-artifacts.js). The App Spec is the portable file, so a secret default is refused outright. The structural profile
  // (teardown, preview) reads a spec only for what it names, so there its findings are warnings, as for the column rules above.
  {
    const configuration = validateConfiguration(spec, { profile: 'portable', newList: () => findingList(facts) });
    addFindings(profile === 'structural' ? warnings : errors, configuration.errors);
    addFindings(warnings, configuration.warnings);
  }
  // The modern ("new look") shell is an opt-in per-app SETTING, not an appmodule column -
  // `navigationtype` only selects Single/Multi session and is unrelated. Boolean-only: a string
  // "false" is truthy in JS and would silently turn the new look ON for an author who meant to
  // disable it.
  if (spec.app && spec.app.newLook !== undefined && typeof spec.app.newLook !== 'boolean') {
    errors.push(tag(errors, 'app.flag', ['/', 'app', 'newLook'], 'app.newLook must be a boolean'));
  }
  // The Wave 2 header/navigation refresh is a SEPARATE public-preview setting from the new look;
  // enabling one does not enable the other. Boolean-only for the same reason as newLook - a string
  // "false" is truthy and would silently turn the feature ON for an author who meant to disable it.
  if (spec.app && spec.app.headerNavigationRefresh !== undefined && typeof spec.app.headerNavigationRefresh !== 'boolean') {
    errors.push(tag(errors, 'app.flag', ['/', 'app', 'headerNavigationRefresh'], 'app.headerNavigationRefresh must be a boolean'));
  }
  // app.theme (Preview): validated by app-theme.js. The build's own plan refuses an invalid theme too, before it reads or writes anything.
  if (spec.app && spec.app.theme !== undefined) during(errors, null, ['/', 'app', 'theme'], null, () => errors.push(...validateAppTheme(spec.app.theme).errors));
  during(errors, null, ['/', 'app', 'aiDescription'], null, () => validateAiDescription(spec.app && spec.app.aiDescription, errors));
  if (profile !== 'structural') during(errors, null, ['/', 'app'], null, () => validateAppMembership(spec, errors));
  if (spec.languageCode !== undefined && normalizeLanguageCode(spec.languageCode) === null) {
    // Keep the leading clause stable - the CLI flag and two test suites match on it. The appended
    // guidance exists because the bare message named the mistake without naming the fix, and a
    // language TAG is the most likely thing an author reaches for.
    //
    // A tag is NOT accepted as an alias, deliberately: the mapping is genuinely ambiguous where it
    // matters (es-ES is 3082 with the international sort and 1034 with the traditional one), and a
    // wrong guess would not fail - it would build every label in the wrong language, which is the
    // same silent-corruption class this validator exists to prevent. Naming the LCID is safe;
    // inferring one is not.
    errors.push(tag(errors, null, ['/', 'languageCode'], invalidLanguageCodeMessage(spec.languageCode)));
  }
  const entityNames = new Set();
  const entityByLower = new Map(); // logical (lowercased schemaName) -> entity
  // Describe a rejected value for an error message WITHOUT being able to throw doing it.
  // See describeSpecValue above for why a bare JSON.stringify is unsafe here.
  const describeValue = describeSpecValue;
  // A table reference an author writes becomes a Dataverse METADATA NAME, so it has to be a string
  // BEFORE it is compared. `String([["new_ticket"]])` is `"new_ticket"`, so a nested array passes an
  // entity-membership check and then throws a raw TypeError deep in the build, where the engine
  // calls `.toLowerCase()` on the array itself. It is the same trap as `views[].columns` (#525):
  // coercing during validation makes the validator agree with a value the builder cannot use.
  // Returns true when it reported a problem, so callers can `continue`.
  const badEntityRef = (value, where) => {
    if (typeof value === 'string' && value.trim()) return false;
    errors.push(tag(errors, 'reference.table-form', null, `${where}: entity must be a table name (a string), got ${describeValue(value)}`));
    return true;
  };
  for (const e of each(errors, spec.entities || [])) {
    // Reject unknown keys (#537). A key with no reader is otherwise accepted and dropped, so an
    // explicit authoring instruction disappears into a successful build.
    //
    // Guarded to plain objects: a malformed entity already fails the schemaName check below, and
    // `Object.keys('x')` would turn one bad value into a bogus "unknown key '0'".
    //
    // The enumeration itself is guarded because the object comes from the CALLER: a programmatic
    // caller can pass a Proxy whose `ownKeys` trap throws, and this validator's contract is to
    // RETURN problems, not to throw them.
    if (e && typeof e === 'object' && !Array.isArray(e)) {
      // The label is resolved BEFORE `schemaName` is validated, and reading it can itself fail (a
      // getter that throws). Without a fallback a malformed entity reported `entity undefined:
      // unknown key ...` next to the real `entity.schemaName is required` - two errors for one
      // problem, one of them naming a table that does not exist.
      let label;
      try {
        label = typeof e.schemaName === 'string' && e.schemaName.trim() ? `entity ${e.schemaName}` : 'an entity with no schemaName';
      } catch {
        label = 'an entity whose schemaName could not be read';
      }
      let keys;
      try {
        keys = Object.keys(e);
      } catch {
        keys = null;
        errors.push('an entity could not be inspected: enumerating its keys threw');
      }
      for (const k of keys || []) {
        if (ENTITY_KEYS.has(k)) continue;
        errors.push(tag(errors, 'entity.key-unknown', [e, k], `${label}: unknown key '${k}'${ENTITY_KEY_HINTS[k] || ''} (allowed: ${[...ENTITY_KEYS].join(', ')})`));
      }
    }
    // `schemaName` must be a non-empty STRING, and the check says so rather than only testing
    // truthiness. `!e.schemaName` let `42`, `{}` and `[]` through, and the very next line called
    // `.toLowerCase()` on them - so a spec carrying `"schemaName": 42` CRASHED the validator with a
    // raw TypeError instead of being told what was wrong. That is the one outcome this function must
    // never produce: its whole contract is to turn bad input into structured errors, and a caller
    // that gets a TypeError loses every finding collected so far, not just this one. Reachable from
    // any hand- or model-authored JSON file, which is how every spec arrives.
    //
    // The read itself is wrapped only because it is cheap to do so. A getter or Proxy trap that
    // throws is NOT comprehensively defended against in this validator - several later passes
    // interpolate `e.schemaName` directly - and no attempt is made to pretend otherwise; that shape
    // cannot come from `JSON.parse`, only from a programmatic caller.
    let schemaNameValue;
    let schemaNameReadable = true;
    try { schemaNameValue = e.schemaName; } catch { schemaNameReadable = false; }
    if (!schemaNameReadable) {
      errors.push('entity.schemaName could not be read');
    } else if (typeof schemaNameValue !== 'string' || !schemaNameValue.trim()) {
      // `undefined`/`null`/`""` keep the original wording: it is the overwhelmingly common case and
      // "is required" is the right thing to say about an absent value. A present-but-wrong value
      // gets its own message, quoting what was found, because "required" would be actively
      // misleading to someone who did supply one.
      errors.push(tag(errors, 'entity.name', ['schemaName'], schemaNameValue === undefined || schemaNameValue === null || schemaNameValue === ''
        ? 'entity.schemaName is required'
        : `entity.schemaName must be a non-empty string (got ${describeSpecValue(schemaNameValue)})`));
    } else {
      entityNames.add(schemaNameValue);
      entityByLower.set(schemaNameValue.toLowerCase(), e);
    }
    if (!e.primaryAttribute || !e.primaryAttribute.schemaName) {
      errors.push(tag(errors, 'entity.primary-name', ['primaryAttribute', 'schemaName'], `entity ${e.schemaName}: primaryAttribute.schemaName required`));
    }
    primaryAttributeKeyFindings.push(...primaryAttributeKeyProblems(e.primaryAttribute, `entity ${e.schemaName}`));
    // The length of the table's name column, asked for when the table is created (an existing table's column is left as it
    // is).
    if (e.primaryAttribute && typeof e.primaryAttribute === 'object') {
      const lengthProblem = primaryNameLengthProblem(e.primaryAttribute.maxLength);
      if (lengthProblem) errors.push(tag(errors, 'entity.primary-name-length', ['primaryAttribute', 'maxLength'], `entity ${e.schemaName}: ${lengthProblem}`));
      if (checksColumnValues) {
        const requiredProblem = requiredValueProblem(e.primaryAttribute.required);
        if (requiredProblem) columnValueFindings.push(tag(columnValueFindings, 'column.required-value', ['primaryAttribute', 'required'], `entity ${e.schemaName}: primaryAttribute.required ${requiredProblem}`));
      }
    }
    if (e.quickCreate !== undefined && typeof e.quickCreate !== 'boolean') {
      errors.push(`entity ${e.schemaName}: quickCreate must be a boolean`);
    }
    // Table + primary-column labels may be localized (AB#6686428).
    validateLabel(e.displayName, `entity ${e.schemaName}: displayName`, errors, { warnings, baseLanguageCode: spec.languageCode });
    validateLabel(e.pluralName, `entity ${e.schemaName}: pluralName`, errors, { warnings, baseLanguageCode: spec.languageCode });
    if (e.primaryAttribute) validateLabel(e.primaryAttribute.displayName, `entity ${e.schemaName}: primaryAttribute.displayName`, errors, { warnings, baseLanguageCode: spec.languageCode });
    // A LOCALIZED displayName cannot derive a plural. The English fallback appends "s"
    // (`${displayName}s`), which is wrong in most languages and meaningless for a label map - so
    // rather than write "L\u00ednea base del proyectos" into Dataverse, require the author to say it.
    // `labelIsMissing` rather than `=== undefined`: `null`, `""` and `"   "` are the same statement
    // and all three used to slip through into that English derivation.
    if (isLocalizedLabelMap(e.displayName) && labelIsMissing(e.pluralName)) {
      errors.push(tag(errors, 'entity.plural-missing', ['pluralName'], `entity ${e.schemaName}: pluralName is required when displayName is a localized label \u2014 the plural cannot be derived by appending "s" in every language`));
    }
    validateDescription(e.description, `entity ${e.schemaName}`, errors);
    for (const c of each(errors, e.columns || [])) {
      if (!c.schemaName) {
        errors.push(tag(errors, 'column.name-missing', ['schemaName'], `entity ${e.schemaName}: a column is missing schemaName`));
      }
      validateDescription(c.description, `entity ${e.schemaName}: column ${c.schemaName}`, errors);
      validateLabel(c.displayName, `entity ${e.schemaName}: column ${c.schemaName} displayName`, errors, { warnings, baseLanguageCode: spec.languageCode });
      // Local (per-column) Choice options carry labels too, and take the same localized shape.
      validateChoiceOptionLabels(c.options, `entity ${e.schemaName}: column ${c.schemaName}`, errors, { warnings, baseLanguageCode: spec.languageCode });
      // A Customer column is created through `createCustomerColumn`, whose payload is only
      // { Lookup, OneToManyRelationships } - the SDK has nowhere to put a description, so one
      // authored here is silently discarded. Warn rather than error: the spec is still valid and
      // still builds; the author just needs to know the value will not appear in Dataverse.
      if (c.type === 'Customer' && c.description) {
        warnings.push(`entity ${e.schemaName}: column ${c.schemaName} is a Customer column \u2014 the SDK's createCustomerColumn accepts no description, so this one will NOT be written to Dataverse`);
      }
      // An own key of TYPE_MAP: `constructor`, `toString` and the other members of Object.prototype are no column type, and a plain
      // `TYPE_MAP[c.type]` read answered them with the inherited member, so a column of such a type passed this check.
      if (c.type && !Object.hasOwn(TYPE_MAP, c.type)) {
        errors.push(tag(errors, 'column.type-unknown', ['type'], `entity ${e.schemaName}: column ${c.schemaName} has unknown type '${c.type}'`));
      }
      // An AutoNumber column needs a format, and `required` is true, false or "recommended" (see checksColumnValues).
      if (checksColumnValues) {
        const formatProblem = autoNumberFormatProblem(c);
        if (formatProblem) columnValueFindings.push(tag(columnValueFindings, 'column.auto-number-format', ['autoNumberFormat'], `entity ${e.schemaName}: column ${c.schemaName} ${formatProblem}`));
        const requiredProblem = requiredValueProblem(c.required);
        if (requiredProblem) columnValueFindings.push(tag(columnValueFindings, 'column.required-value', ['required'], `entity ${e.schemaName}: column ${c.schemaName} required ${requiredProblem}`));
      }
      if ((c.type === 'Choice' || c.type === 'MultiChoice') && !(Array.isArray(c.options) && c.options.length) && !c.globalChoice) {
        errors.push(`column ${c.schemaName}: ${c.type} needs options[] or a globalChoice reference`);
      }
      // Grid data visualization (preview). Only the enum is enforced. Column-TYPE compatibility is
      // deliberately NOT enforced: the SDK does not constrain it either, and the sensible pairings
      // are not a clean "numeric only" rule (LineChart is documented for a TEXT column holding
      // comma-separated numbers). Guessing a constraint the platform does not have would reject
      // valid specs, so type guidance lives in the schema doc instead.
      if (c.visualization !== undefined && !COLUMN_VISUALIZATIONS.includes(c.visualization)) {
        errors.push(`entity ${e.schemaName}: column ${c.schemaName} has unknown visualization '${c.visualization}' \u2014 must be one of ${COLUMN_VISUALIZATIONS.join('|')}`);
      }
      // AB#6648523: Boolean default value. The SDK used to hardcode `DefaultValue: false`; the
      // vendored bundle now honours an explicit value on create AND update (measured against
      // the retired v1 SDK bundle). Boolean-only for the same reason as the form-event flags below -  a
      // truthy-but-non-boolean value (e.g. the string "false") must be rejected, not coerced - and
      // type-gated to the exact 'Boolean' column: the SDK itself throws InvalidArgumentError for
      // defaultValue on any other type, so this just moves that same failure to the spec gate and
      // names the column instead of surfacing mid-build.
      if (c.defaultValue !== undefined) {
        if (typeof c.defaultValue !== 'boolean') {
          errors.push(`entity ${e.schemaName}: column ${c.schemaName} defaultValue must be a boolean (got ${JSON.stringify(c.defaultValue)})`);
        } else if (c.type !== 'Boolean') {
          errors.push(`entity ${e.schemaName}: column ${c.schemaName} defaultValue is only valid on a Boolean column (this one is '${c.type || 'Text'}')`);
        }
      }
      // AB#6648522: Whole Number display Format (e.g. render a raw integer count of minutes as a
      // Duration picker in the maker UI). Restricted to the exact 'Integer' App Spec type, NOT the
      // wider Integer/BigInt/Decimal/Double/Money switch case columnOptions() shares for min/max/
      // precision - the SDK's Format option is Integer-only, so a spec targeting Decimal would
      // otherwise pass this gate and hit the SDK's own InvalidArgumentError deep inside the
      // data-model phase instead of here.
      if (c.integerFormat !== undefined) {
        if (!INTEGER_FORMATS.includes(c.integerFormat)) {
          errors.push(`entity ${e.schemaName}: column ${c.schemaName} has unknown integerFormat '${c.integerFormat}' \u2014 must be one of ${INTEGER_FORMATS.join('|')}`);
        } else if (c.type !== 'Integer') {
          errors.push(`entity ${e.schemaName}: column ${c.schemaName} integerFormat is only valid on an Integer column (this one is '${c.type || 'Text'}')`);
        }
      }
      // AB#6651276: per-verb write/read permissions (e.g. isValidForUpdate:false makes a column
      // write-once after creation - the entire point of the feature, so `false` must validate and
      // build identically to `true`). Boolean-only, same reasoning as the form-event flags below.
      // Type-agnostic per the SDK - every buildable column type accepts these on BOTH create and
      // update (measured) - EXCEPT Customer, which is created through createCustomerColumn, a
      // wholly separate SDK call whose options carry no such fields. Warned rather than rejected
      // there, matching the Customer + description precedent above: the spec stays valid and still
      // builds, the author just needs to know the flag will not reach Dataverse.
      let hasValidForFlag = false;
      for (const flag of ['isValidForCreate', 'isValidForUpdate', 'isValidForRead']) {
        if (c[flag] === undefined) continue;
        hasValidForFlag = true;
        if (typeof c[flag] !== 'boolean') {
          errors.push(`entity ${e.schemaName}: column ${c.schemaName} ${flag} must be a boolean (got ${JSON.stringify(c[flag])})`);
        }
      }
      if (hasValidForFlag && c.type === 'Customer') {
        warnings.push(`entity ${e.schemaName}: column ${c.schemaName} is a Customer column \u2014 the SDK's createCustomerColumn accepts no isValidForCreate/isValidForUpdate/isValidForRead, so these will NOT be written to Dataverse`);
      }
    }
  }
  // A spec with no table is an app only when its navigation shows something else: generative pages, dashboards over tables
  // the environment already has, or URLs. Such an app is real - `apps.js create --page-id` makes one, and the build makes one
  // from a navigation of pages only by creating the pages first (app-navigation.js) - so a download of it must give a spec the
  // build takes. Without a table AND without a navigation entry there is nothing to build an app from.
  if (!entityNames.size && !navigationHolds(spec).entries) {
    errors.push(tag(errors, 'entities.none', ['/', 'entities'], NO_TABLE_FINDING));
  }
  // Web resources (optional - JS/HTML/CSS shipped for form logic).
  const WEB_RESOURCE_KINDS = new Set(['js', 'html', 'css', 'xml', 'png', 'jpg', 'gif', 'xsl', 'ico', 'svg', 'resx']);
  const FORM_EVENTS = new Set(['onload', 'onsave', 'onchange']);
  const webResourceNames = new Set();
  const IMAGE_WR_TYPES = new Set(['png', 'jpg', 'gif', 'svg', 'ico']);
  const imageWebResourceNames = new Set();
  const svgWebResourceNames = new Set();      // SVG only - valid for a table's vector icon
  const rasterWebResourceNames = new Set();   // png/jpg/gif/ico - valid for a table's raster icon
  for (const wr of each(errors, spec.webResources || [])) {
    if (!wr || typeof wr.name !== 'string' || !wr.name) { errors.push(wr && wr.name ? 'a webResource name must be text' : 'a webResource is missing a name'); continue; }
    validateDescription(wr.description, `webResource '${wr.name}'`, errors);
    if (wr.reconcile !== undefined && wr.reconcile !== 'declared') errors.push(`webResource ${wr.name}: reconcile must be "declared" when it is given`);
    if (wr.reconcile === 'declared' && wr.external === true) errors.push(`webResource ${wr.name}: an external web resource is shared and never written by a build, so it cannot also be declared for reconciliation`);
    webResourceNames.add(wr.name.toLowerCase());
    const wrType = String(wr.type || '').toLowerCase();
    if (IMAGE_WR_TYPES.has(wrType)) imageWebResourceNames.add(wr.name.toLowerCase());
    if (wrType === 'svg') svgWebResourceNames.add(wr.name.toLowerCase());
    else if (IMAGE_WR_TYPES.has(wrType)) rasterWebResourceNames.add(wr.name.toLowerCase());
    if (!WEB_RESOURCE_KINDS.has(String(wr.type || 'js').toLowerCase())) {
      errors.push(`webResource ${wr.name}: type must be one of ${[...WEB_RESOURCE_KINDS].join('|')}`);
    }
    if (wr.content === undefined && wr.contentBase64 === undefined && !wr.contentPath) {
      errors.push(`webResource ${wr.name}: needs content, contentBase64, or contentPath`);
    }
    // The path is read only when it is the effective source (sdk-build.js webResourceOpts takes
    // contentBase64, then content, then contentPath) and only by a profile that builds or verifies.
    // Teardown's structural profile reads no source, so a spec an earlier release accepted with an
    // unconfined path can still be torn down; build and verify refuse it until the path is fixed.
    const readsContentPath = wr.contentBase64 === undefined && wr.content === undefined && wr.contentPath !== undefined;
    if (readsContentPath && profile !== 'structural' && !isAppSourcePath(wr.contentPath)) {
      errors.push(tag(errors, 'web-resource.content-path', ['contentPath'], `webResource ${wr.name}: contentPath must be an app-folder-confined relative path (no parent escape, rooted or drive path, or alternate stream)`));
    }
  }
  // Dataverse matches web resource names without regard to letter case, so entries whose names differ only in case are one
  // row. A declared web resource (reconcile: "declared") must own its row: on a shared row a rebuild would ask to adopt one
  // entry's content over the other's, and no approval could name either alone (authorizationKeys in build-model-app.js refuses
  // that key as ambiguous). Refuse it here, before anything is created. Undeclared duplicates keep the acceptance earlier
  // releases gave them.
  const webResourcesByFoldedName = new Map();
  for (const wr of each(errors, spec.webResources || [])) {
    if (!wr || typeof wr.name !== 'string' || !wr.name) continue;
    const folded = wr.name.toLowerCase();
    if (!webResourcesByFoldedName.has(folded)) webResourcesByFoldedName.set(folded, []);
    webResourcesByFoldedName.get(folded).push(wr);
  }
  for (const group of webResourcesByFoldedName.values()) {
    if (group.length < 2 || !group.some((wr) => wr.reconcile === 'declared')) continue;
    errors.push(tag(errors, null, [group[1], 'name'], `webResources: ${group.map((wr) => `'${wr.name}'`).join(' and ')} name one web resource (Dataverse matches web resource names without regard to letter case), so a declared web resource (reconcile: "declared") needs a name no other entry shares`));
  }
  // AB#6686426: `isDefault` picks which Main form a table opens with. Explicit beats the fallback
  // (first Main form in spec order), and both are order-independent - which is the property the old
  // behaviour lacked, when every Main form promoted itself from inside a concurrent loop and the last
  // to finish won.
  // Null-prototype maps here and in the Main-form counts below: the key is the table a form names, as the spec writes it, and this loop
  // runs before that name is checked - `(map[key] = map[key] || []).push(...)` on a plain object threw for `constructor` and `__proto__`
  // (it read the inherited member), and the counts below turned into text. A table the spec does not declare is reported further down.
  const defaultByEntity = Object.create(null);
  for (const f of spec.forms || []) {
    if (!f) continue;
    if (f.isDefault !== undefined && typeof f.isDefault !== 'boolean') {
      errors.push(`form '${f.name || f.entity}': isDefault must be a boolean (got ${describeValue(f.isDefault)})`);
      continue;
    }
    if (f.isDefault !== true) continue;
    if (f.formType !== undefined && f.formType !== 'Main') {
      errors.push(`form '${f.name || f.entity}': isDefault is only meaningful on a Main form (this one is '${f.formType}') \u2014 only Main forms are promoted`);
      continue;
    }
    const key = String(f.entity || '').toLowerCase();
    (defaultByEntity[key] = defaultByEntity[key] || []).push(f.name || '(unnamed)');
  }
  for (const [ent, names] of Object.entries(defaultByEntity)) {
    if (names.length > 1) {
      errors.push(`entity '${ent}': ${names.length} Main forms set isDefault (${names.join(', ')}) \u2014 exactly one form can be the table's default`);
    }
  }

  // AB#6736948: `entities[].mainFormOrder` - the table's Main Form Set order, first to last. The first
  // form is the one the table opens with; engine/contract/form-order.js has the platform's model of it and what
  // was measured. Every name must address exactly one Main form of the table in forms[], because the
  // build writes the order onto the forms it resolves, and a name it cannot resolve would silently
  // leave a different form first.
  for (const e of each(errors, spec.entities || [])) {
    if (!e || typeof e !== 'object' || e.mainFormOrder === undefined) continue;
    const label = `entity '${e.schemaName}'`;
    const list = e.mainFormOrder;
    if (!Array.isArray(list) || !list.length || list.some((n) => typeof n !== 'string' || !n.trim())) {
      errors.push(tag(errors, 'form-order.value', ['mainFormOrder'], `${label}: mainFormOrder must be a non-empty array of Main form names from forms[] (got ${describeSpecValue(list)})`));
      continue;
    }
    const key = String(e.schemaName || '').toLowerCase();
    const formsOfEntity = (spec.forms || []).filter((f) => f && typeof f === 'object' && String(f.entity || '').toLowerCase() === key);
    const mains = formsOfEntity.filter(isMainForm);
    const seen = new Set();
    for (const name of list) {
      // Repeats are compared case-insensitively: Dataverse matches a form name that way, so two
      // spellings of one name would still be one form.
      const k = name.trim().toLowerCase();
      if (seen.has(k)) { errors.push(`${label}: mainFormOrder lists '${name}' more than once`); continue; }
      seen.add(k);
      // The build finds a deployed form with a server-side `name eq` filter, which compares names the way
      // Dataverse does - ignoring case and, in most languages, accents (dashboardNameKey: a dashboard is a
      // systemform too, so its measured folding is a form name's) - so Main forms whose names compare
      // equal there are one name to the build, and the order could not address either. The listed name
      // must still be spelled exactly as in forms[]: it is a cross-reference into this spec, resolved
      // exactly (listedMainForms, form-order.js).
      const twins = mains.filter((f) => dashboardNameKey(f.name) === dashboardNameKey(name));
      const matches = twins.filter((f) => f.name === name);
      if (twins.length > 1) {
        const spellings = [...new Set(twins.map((f) => `'${f.name}'`))];
        errors.push(`${label}: mainFormOrder names '${name}', but ${twins.length} Main forms of this table share that name${spellings.length > 1 ? ` (${spellings.join(', ')}: Dataverse compares form names ignoring case and, in most languages, accents)` : ''} \u2014 rename one so the order can address it`);
      } else if (!matches.length) {
        const other = formsOfEntity.find((f) => f.name === name);
        errors.push(other
          ? `${label}: mainFormOrder names '${name}', a ${other.formType} form \u2014 only Main forms are in the Main Form Set`
          : `${label}: mainFormOrder names '${name}', which is not a Main form of this table in forms[] (its Main forms: ${mains.map((f) => `'${f.name || '(unnamed)'}'`).join(', ') || 'none'})`);
      }
    }
    const flagged = mains.find((f) => f.isDefault === true);
    if (flagged && list[0] !== flagged.name) {
      errors.push(`${label}: form '${flagged.name}' sets isDefault, so it must come first in mainFormOrder (which starts with '${list[0]}') \u2014 the first form in the order is the one the table opens with`);
    }
    const byHand = mains.filter((f) => f.securityRoles && typeof f.securityRoles === 'object' && f.securityRoles.order !== undefined);
    if (byHand.length) {
      errors.push(`${label}: mainFormOrder and forms[].securityRoles.order (on ${byHand.map((f) => `'${f.name || f.entity}'`).join(', ')}) both set this table's form order \u2014 keep one of them`);
    }
  }
  // `securityRoles.order` writes the same attribute, so a table ordered that way is ordered by hand and
  // the build leaves it alone - which means the default form opens first only when ITS order is the
  // lowest. Warned, not rejected: the combination is legal and can be exactly what the author meant.
  const orderedByHandSeen = new Set();
  for (const f of each(errors, spec.forms || [])) {
    if (!isMainForm(f)) continue;
    const key = String(f.entity || '').toLowerCase();
    if (orderedByHandSeen.has(key)) continue;
    orderedByHandSeen.add(key);
    const entSpec = (spec.entities || []).find((e) => e && String(e.schemaName || '').toLowerCase() === key);
    if (!ordersByHand(spec, key) || (entSpec && entSpec.mainFormOrder !== undefined)) continue;
    const chosen = selectDefaultForm(spec, key);
    if (!chosen) continue;
    const mine = chosen.form.securityRoles && chosen.form.securityRoles.order;
    const rivals = (spec.forms || []).filter((o) => o !== chosen.form && isMainForm(o) && String(o.entity || '').toLowerCase() === key
      && o.securityRoles && Number.isInteger(o.securityRoles.order) && (!Number.isInteger(mine) || o.securityRoles.order <= mine));
    if (!Number.isInteger(mine) || rivals.length) {
      warnings.push(`entity '${key}': forms[].securityRoles.order sets this table's form order, so the build does not reorder its Main forms \u2014 '${chosen.form.name || key}' opens first only if its securityRoles.order is lower than every other Main form's${rivals.length ? ` (${rivals.map((o) => `'${o.name || key}': ${o.securityRoles.order}`).join(', ')})` : ''}. Or declare entities[].mainFormOrder instead.`);
    }
  }

  // #6: a Main form that sets deactivateOtherMainForms must be the ONLY Main form declared for its
  // entity. NOTE the original rationale - "forms build concurrently and every Main form is promoted,
  // so a sibling can win the isdefault race" - no longer holds: promotion is now a single serialized
  // pass after all forms exist (AB#6686426). The rule is kept anyway on the surviving, independent
  // ground: deactivating every other Main form is a DESTRUCTIVE, entity-wide act, and a spec that
  // declares a sibling Main form alongside a flagged one is asking for that sibling to be built and
  // then immediately deactivated - almost certainly not what the author meant.
  const mainFormsByEntity = Object.create(null);
  const flaggedByEntity = Object.create(null);
  for (const f of each(errors, spec.forms || [])) {
    if (!f || (f.formType !== undefined && f.formType !== 'Main')) continue;
    const key = String(f.entity || '').toLowerCase();
    mainFormsByEntity[key] = (mainFormsByEntity[key] || 0) + 1;
    if (f.deactivateOtherMainForms === true) flaggedByEntity[key] = (flaggedByEntity[key] || 0) + 1;
  }
  for (const [ent, n] of Object.entries(flaggedByEntity)) {
    if (n > 1) {
      errors.push(`entity '${ent}': ${n} Main forms set deactivateOtherMainForms \u2014 at most one may (two would deactivate each other)`);
    } else if ((mainFormsByEntity[ent] || 0) > 1) {
      errors.push(`entity '${ent}': a Main form sets deactivateOtherMainForms but the entity declares ${mainFormsByEntity[ent]} Main forms \u2014 a flagged form must be the ONLY Main form for its entity (a concurrent build would nondeterministically deactivate the sibling and could leave the default form inactive)`);
    }
  }
  for (const f of each(errors, spec.forms || [])) {
    validateDescription(f.description, `form '${f.name || f.entity}'`, errors);
    if (!entityNames.has(f.entity)) {
      errors.push(tag(errors, 'form.table-unknown', ['entity'], `form references unknown entity '${f.entity}'`));
    }
    if (f.layout !== undefined && f.layout !== 'auto' && f.layout !== 'explicit') {
      errors.push(tag(errors, 'form.layout', ['layout'], `form ${f.entity}: layout must be 'auto' or 'explicit'`));
    }
    const formType = f.formType === undefined ? 'Main' : f.formType;
    if (!['Main', 'QuickCreate', 'QuickView'].includes(formType)) {
      errors.push(`form ${f.entity}: formType must be one of Main|QuickCreate|QuickView`);
    }
    // Optional author-pinned target: a GUID that reconciles an EXACT existing form when a table has two
    // forms of the same (entity, type, name) that type-scoped resolution can't disambiguate. Validated
    // here because the build interpolates it UNQUOTED into an Edm.Guid OData filter (a non-GUID would both
    // break the query and be an injection seam).
    if (f.formId !== undefined && !FORM_GUID_RE.test(String(f.formId))) {
      errors.push(tag(errors, 'form.id', ['formId'], `form ${f.entity}: formId '${f.formId}' is not a valid GUID`));
    }
    if (formType !== 'Main' && Array.isArray(f.subgrids) && f.subgrids.length) {
      errors.push(tag(errors, 'form.subgrids-place', ['subgrids'], `form ${f.entity}: ${formType} forms can't host sub-grids (Main forms only)`));
    }
    if (formType === 'QuickView' && Array.isArray(f.events) && f.events.length) {
      errors.push(`form ${f.entity}: QuickView forms are read-only and can't have event handlers`);
    }
    for (const ev of each(errors, f.events || [])) {
      if (!ev || !FORM_EVENTS.has(ev.event)) { errors.push(`form ${f.entity}: event must be one of ${[...FORM_EVENTS].join('|')}`); continue; }
      if (!ev.library) errors.push(`form ${f.entity}: ${ev.event} handler is missing a library (web-resource name)`);
      else if (!webResourceNames.has(String(ev.library).toLowerCase())) errors.push(`form ${f.entity}: ${ev.event} handler references undeclared web resource '${ev.library}'`);
      if (!ev.function) errors.push(`form ${f.entity}: ${ev.event} handler is missing a function name`);
      if (ev.event === 'onchange' && !ev.attribute) errors.push(`form ${f.entity}: onchange handler requires an attribute (column logical name)`);
      // These three are documented as optional with defaults, and are now actually honoured by the
      // build (they used to be hardcoded and the authored value discarded). Validate the types so a
      // string "false" - which is truthy in JS and would silently enable a handler the author meant
      // to disable - is rejected rather than coerced.
      for (const flagKey of ['enabled', 'passExecutionContext']) {
        if (ev[flagKey] !== undefined && typeof ev[flagKey] !== 'boolean') {
          errors.push(`form ${f.entity}: ${ev.event} handler ${flagKey} must be a boolean (got ${JSON.stringify(ev[flagKey])})`);
        }
      }
      if (ev.parameters !== undefined && typeof ev.parameters !== 'string') {
        errors.push(`form ${f.entity}: ${ev.event} handler parameters must be a string (a comma-separated argument list)`);
      }
    }
    for (const qv of each(errors, f.quickViews || [])) {
      if (!qv || !qv.lookup) { errors.push(`form ${f.entity}: a quickView is missing lookup (the lookup column logical name on this form)`); continue; }
      if (!qv.targetEntity || !entityByLower.has(String(qv.targetEntity).toLowerCase())) errors.push(`form ${f.entity}: quickView references unknown targetEntity '${qv.targetEntity}'`);
      if (!qv.form) { errors.push(`form ${f.entity}: quickView is missing form (the name of a QuickView form in forms[])`); continue; }
      // Resolve by (name, targetEntity) AND prefer the QuickView - a same-named Main on the target entity
      // must not shadow the intended QuickView (order-dependent otherwise). The build keys the
      // quick-view lookup by (entity, QuickView, name) too.
      const qvCandidates = (spec.forms || []).filter((x) => x.name === qv.form && String(x.entity).toLowerCase() === String(qv.targetEntity || '').toLowerCase());
      const qf = qvCandidates.find((x) => (x.formType || 'Main') === 'QuickView') || qvCandidates[0];
      if (!qf) errors.push(`form ${f.entity}: quickView references form '${qv.form}' (a QuickView on '${qv.targetEntity}') not found in forms[]`);
      else if ((qf.formType || 'Main') !== 'QuickView') errors.push(`form ${f.entity}: quickView form '${qv.form}' must have formType: "QuickView"`);
    }
    if (f.subgrids !== undefined) {
      if (!Array.isArray(f.subgrids)) {
        errors.push(`form ${f.entity}: subgrids must be an array`);
      } else {
        for (const sg of each(errors, f.subgrids)) {
          if (!sg || !sg.childEntity) {
            errors.push(`form ${f.entity}: a subgrid is missing childEntity`);
            continue;
          }
          for (const message of subgridUnknownKeys(sg)) warnings.push(tag(warnings, null, [sg], `form ${f.entity}: ${message}`));
          if (badEntityRef(sg.childEntity, `form ${f.entity}: subgrid childEntity`)) continue;
          if (!entityByLower.has(String(sg.childEntity).toLowerCase())) {
            errors.push(tag(errors, 'subgrid.table-unknown', [sg, 'childEntity'], `form ${f.entity}: subgrid references unknown childEntity '${sg.childEntity}'`));
            continue;
          }
          if (!relationshipFor(spec, f.entity, sg.childEntity) && !manyToManyFor(spec, f.entity, sg.childEntity)) {
            errors.push(
              tag(errors, 'subgrid.no-relationship', [sg, 'childEntity'], `form ${f.entity}: no OneToMany or ManyToMany relationship between '${f.entity}' and subgrid childEntity '${sg.childEntity}'`)
            );
          }
          // Where the grid goes (tab / column / after / before). A non-Main form already fails for hosting a
          // grid at all, so its placement is not judged on top of that.
          if (formType === 'Main') {
            for (const message of subgridPlacementProblems(f, sg)) errors.push(tag(errors, null, [sg], `form ${f.entity}: ${message}`));
          }
        }
        // ...and a relationship listed more than once (an error when an entry places the grid, else a warning).
        if (formType === 'Main') {
          const duplicates = subgridDuplicateProblems(spec, f);
          for (const message of duplicates.errors) errors.push(`form ${f.entity}: ${message}`);
          for (const message of duplicates.warnings) warnings.push(`form ${f.entity}: ${message}`);
        }
      }
    }
    validateFormFieldOptions(f, entityByLower, errors, warnings, fieldOptionKeyFindings);
    validateFormLayoutKeys(f, errors);
    validateFormSecurityRoles(f, spec, errors);
    // `layout: 'explicit'` with no `tabs[]` is a spec that asks for one thing and builds another.
    // `compileFormIntent` takes the explicit path only when `tabs` is an ARRAY, so this combination
    // silently compiles an AUTO layout - while `prune` and the field-positioning rules read as
    // explicit-layout behaviour to the author. Rejected rather than warned: the two layouts differ in
    // whether a rebuild REMOVES deployed fields, so guessing wrong is destructive.
    if (f && f.layout === 'explicit' && !Array.isArray(f.tabs)) {
      errors.push(`form '${f.name || f.entity}': layout is 'explicit' but no tabs[] were authored \u2014 an explicit layout IS its tabs. Author tabs[], or drop layout: 'explicit' to use the auto layout.`);
    }
  }
  // Two QuickView forms sharing (entity, name) make a quick-view reference - which resolves a QuickView by
  // (targetEntity, name) - ambiguous (the build map keeps only one, order-dependently). Reject the
  // ambiguity at author time. Main/Card share the "Information" name harmlessly (they're not
  // quick-view targets), so this is scoped to QuickView.
  const qvIdentity = new Set();
  for (const f of spec.forms || []) {
    if (!f || (f.formType || 'Main') !== 'QuickView' || !f.name) continue;
    const key = `${String(f.entity).toLowerCase()}|${String(f.name).toLowerCase()}`;
    if (qvIdentity.has(key)) errors.push(`form ${f.entity}: duplicate QuickView form '${f.name}' \u2014 two QuickView forms on one table can't share a name (a quick-view reference resolves a QuickView by name)`);
    qvIdentity.add(key);
  }
  for (const ch of each(errors, spec.charts || [])) {
    validateDescription(ch && ch.description, `chart '${(ch && (ch.name || ch.entity)) || '(unnamed)'}'`, errors);
    if (ch && ch.reconcile !== undefined && ch.reconcile !== 'declared') errors.push(`chart '${ch.name || ch.entity}': reconcile must be "declared" (or left out)`);
    if (ch && ch.title !== undefined) {
      if (typeof ch.title !== 'string') errors.push(`chart '${ch.name || ch.entity}': title must be a string`);
      else if (!isDeclaredChart(ch)) warnings.push(`chart '${ch.name || ch.entity}': title is written only on a chart with reconcile: "declared"; this chart ignores it`);
    }
    // The checks below are the legacy chart's; a declared chart also owns its measure, which must be one the reconcile
    // can compare (engine/managed/chart-reconcile.js). Its other intent errors repeat the checks below, so only that one is added.
    if (isDeclaredChart(ch)) for (const m of compileChartIntent(ch).errors) if (/^measure /.test(m)) errors.push(`chart '${ch.name || ch.entity}': ${m}`);
    if (!ch || badEntityRef(ch.entity, `chart '${(ch && (ch.name || ch.entity)) || '(unnamed)'}'`)) continue;
    if (!ch.entity || !entityByLower.has(String(ch.entity).toLowerCase())) {
      errors.push(tag(errors, 'chart.table-unknown', ['entity'], `chart references unknown entity '${ch && ch.entity}'`));
      continue;
    }
    if (!ch.name) {
      errors.push(tag(errors, 'chart.name-missing', ['name'], `chart on '${ch.entity}': name is required`));
    }
    if (!CHART_TYPES.includes(ch.chartType)) {
      errors.push(tag(errors, 'chart.type', ['chartType'], `chart '${ch.name || ch.entity}': chartType must be one of ${CHART_TYPES.join('|')}`));
    }
    const entity = entityByLower.get(String(ch.entity).toLowerCase());
    const choiceCol =
      entity &&
      (entity.columns || []).find(
        (c) => c.type === 'Choice' && c.schemaName.toLowerCase() === String(ch.groupBy || '').toLowerCase()
      );
    if (!choiceCol) {
      errors.push(tag(errors, 'chart.group-by', ['groupBy'], `chart '${ch.name || ch.entity}': groupBy '${ch.groupBy}' is not a Choice column on '${ch.entity}'`));
    }
  }
  for (const v of each(errors, spec.views || [])) {
    const vlabel = `view '${specText((v && (v.name || v.entity)) || '(unnamed)')}'`;
    validateDescription(v && v.description, vlabel, errors);
    if (!entityNames.has(v.entity)) {
      errors.push(tag(errors, 'view.table-unknown', ['entity'], `view references unknown entity '${specText(v.entity)}'`));
    }
    // A column/attribute reference is STRINGIFIED downstream, never type-checked: `viewDef` maps
    // every one of them with `String(x).toLowerCase()`. So a non-string is not rejected - it is
    // silently turned into text, and an object becomes the literal `[object object]`, which lands
    // in the view's fetchxml. Dataverse refuses it with an opaque metadata error ("entity doesn't
    // contain attribute with Name = '[object object]'") mid-build, after the solution, tables and
    // columns already exist.
    //
    // The damage outlives that run. The savedquery row is created holding the bad fetchxml, so
    // every later READ of it also 400s and the next build dies at the same step; Dataverse reports
    // the row as system-defined and refuses to delete it, so recovery means tearing the table down.
    // https://github.com/microsoft/power-platform-skills/issues/525
    //
    // `{ "name": "..." }` is not an exotic mistake: it is exactly the shape `forms[]` uses for its
    // fields, so an author moving between the two surfaces writes it naturally.
    const attrRef = (value, where) => {
      if (typeof value !== 'string' || !value.trim()) {
        errors.push(tag(errors, 'view.column-form', [v, ...where.split(/[.[\]]+/).filter(Boolean)], `${vlabel}: ${where} must be a non-empty column name (a string), got ${describeValue(value)}`));
      }
    };
    if (v && v.columns !== undefined) {
      if (!Array.isArray(v.columns)) errors.push(`${vlabel}: columns must be an array of column names`);
      // A declared view's column may also be an object ({ name, relatedEntity, width }); compileViewIntent checks it below.
      else v.columns.forEach((c, i) => { if (!(isDeclaredView(v) && c && typeof c === 'object' && !Array.isArray(c))) attrRef(c, `columns[${i}]`); });
    }
    if (v && v.sort !== undefined) {
      if (!Array.isArray(v.sort)) errors.push(`${vlabel}: sort must be an array`);
      else v.sort.forEach((s, i) => attrRef(s && s.attr, `sort[${i}].attr`));
    }
    if (v && v.filters !== undefined) {
      if (!Array.isArray(v.filters)) errors.push(`${vlabel}: filters must be an array`);
      else v.filters.forEach((f, i) => attrRef(f && f.attr, `filters[${i}].attr`));
    }
    if (v && v.reconcile !== undefined && v.reconcile !== 'declared') errors.push(`${vlabel}: reconcile must be "declared" (or left out)`);
    viewKeyFindings.push(...viewKeyProblems(v, vlabel));
    if (isDeclaredView(v)) {
      // compileViewIntent walks columns, sort, filters and joins as lists; a non-list one is already reported above (or by
      // the shape normalization), so it is not walked again into a TypeError.
      if (['columns', 'sort', 'filters', 'linkEntities'].every((k) => v[k] === undefined || Array.isArray(v[k]))) {
        // A release before the blank-name check built such a view, so that one finding goes where an unknown view key goes
        // (viewKeyFindings): a build refuses it, teardown, preview and verification still read the spec. Every other finding stays an error.
        for (const f of compileViewIntent(v).errors) (f.path === BLANK_VIEW_NAME_PATH ? viewKeyFindings : errors).push(`${vlabel}: ${f.path}: ${f.message}`);
      }
    } else if (v && (v.viewId !== undefined || v.linkEntities !== undefined)) {
      warnings.push(`${vlabel}: viewId and linkEntities are read only on a view with reconcile: "declared"; this view ignores them`);
    }
  }
  // Two declared views (or two declared charts) on one table whose reconcile keys are equal would share one approval. The key is
  // `<table>/<name>` (engine/managed/view-reconcile.js, engine/managed/chart-reconcile.js), and `--authorize adopt:view:<key>` / `overwrite:view:<key>`
  // (build-model-app.js authorizationKeys) names that key, not a row: one approval would adopt or replace the workspace copies of
  // both, discarding each one's unsent edits. A view's viewId pin picks the row it reconciles but is not part of the key, so it
  // cannot tell the two approvals apart. Refused here, before any build work: each declared artifact of a family needs its own name.
  // Only a build reconciles views and charts and takes those approvals, so every profile that builds or plans a build refuses the pair. Teardown's
  // structural profile and read-only verification (`declaredKeyCollisions: 'warn'`, as it passes `relationshipCollisions: 'warn'`) take it as a
  // warning in the same words: neither uses an adopt/overwrite approval, and an app built from such a spec before this check must still be planned
  // for teardown and verified.
  const sameKeyFindings = profile === 'structural' || opts.declaredKeyCollisions === 'warn' ? warnings : errors;
  const sameKey = (family, list, isDeclared, compile, compilable) => {
    const first = new Map();
    (Array.isArray(list) ? list : []).forEach((item, i) => {
      if (!isDeclared(item) || !compilable(item)) return;
      const { errors: faults, intent } = compile(item);
      // A view whose only fault is a blank name is still read on the lax paths and was built by an earlier release under its explicit
      // key, so it reserves that key (only an explicit one: a derived `<table>/<name>` key of a blank name names nothing).
      const blankOnly = family === 'view' && faults.length > 0 && faults.every((f) => f.path === BLANK_VIEW_NAME_PATH);
      const reserved = intent ? intent.key : blankOnly && typeof item.key === 'string' && item.key ? item.key : null;
      if (!reserved) return;
      const label = `${family}s[${i}] '${item.name}'`;
      const key = approvalKey(family, reserved);
      if (first.has(reserved)) sameKeyFindings.push(tag(sameKeyFindings, 'component.key-repeated', [item], `${first.get(reserved)} and ${label} are declared ${family}s with the same key (${key}): one --authorize adopt:${key} or overwrite:${key} would approve both, so give each its own name on the table`));
      else first.set(reserved, label);
    });
  };
  sameKey('view', spec.views, isDeclaredView, compileViewIntent, (v) => ['columns', 'sort', 'filters', 'linkEntities'].every((k) => v[k] === undefined || Array.isArray(v[k])));
  sameKey('chart', spec.charts, isDeclaredChart, compileChartIntent, () => true);
  // Commands (modern command-bar buttons). A functional button needs a JS library + function;
  // the library must be a declared web resource (the on-click binds to it).
  const COMMAND_LOCATIONS = new Set(['MainTab', 'HomeTab', 'ContextualTab']);
  const COMMAND_TYPES = new Set(['Button', 'FlyoutAnchor', 'SplitButton']);
  // A leaf button (top-level or a flyout child) needs a JS library + function; the library must be
  // a declared web resource (the on-click binds to it).
  const checkCmdAction = (where, library, fn) => {
    if (!library) errors.push(tag(errors, 'command.library-missing', ['library'], `${where}: library (web-resource name) is required`));
    else if (!webResourceNames.has(String(library).toLowerCase())) errors.push(tag(errors, 'command.library-unknown', ['library'], `${where}: library '${library}' is not a declared webResources[] name`));
    if (!fn) errors.push(tag(errors, 'command.function-missing', ['function'], `${where}: function (JS function name) is required`));
  };
  for (const c of each(errors, spec.commands || [])) {
    if (!c || !c.entity || !entityNames.has(c.entity)) { errors.push(`command references unknown entity '${c && c.entity}'`); continue; }
    // The SDK's command surface drops `description` (the artifact it returns carries only
    // commandBars/entityLogicalName/id), so one authored here never reaches Dataverse. Warn rather
    // than error - the spec is otherwise valid - but do not let it pass silently.
    if (c.description) {
      warnings.push(`command '${c.label || c.entity}': the SDK's command surface accepts no description, so this one will NOT be written to Dataverse`);
    }
    if (!c.label) errors.push(`command on ${c.entity}: label is required`);
    if (c.location && !COMMAND_LOCATIONS.has(c.location)) errors.push(`command '${c.label}' on ${c.entity}: location must be MainTab|HomeTab|ContextualTab`);
    const type = c.type || 'Button';
    if (!COMMAND_TYPES.has(type)) errors.push(`command '${c.label}' on ${c.entity}: type must be Button|FlyoutAnchor|SplitButton`);
    if (type === 'FlyoutAnchor' || type === 'SplitButton') {
      // A flyout/split container holds child buttons; it has no on-click of its own.
      if (!Array.isArray(c.children) || !c.children.length) errors.push(`command '${c.label}' on ${c.entity}: a ${type} needs children[] (its menu buttons)`);
      for (const ch of each(errors, c.children || [])) {
        if (!ch || !ch.label) { errors.push(`command '${c.label}' on ${c.entity}: a child button is missing a label`); continue; }
        checkCmdAction(`command '${c.label}' child '${ch.label}' on ${c.entity}`, ch.library, ch.function);
      }
    } else {
      checkCmdAction(`command '${c.label}' on ${c.entity}`, c.library, c.function);
    }
  }
  // commandStates (2.24.0): the hidden / disabled state of existing modern command rows, by row id (host/command-state-contract.js). Loaded only for a
  // spec that has the key, so every other spec validates exactly as before. Nothing here touches commands[] above: the two never share an entry.
  // The structural profile (teardown, preview) reads a spec only for what it names, so there the findings are warnings, as for configuration.
  if (Object.prototype.hasOwnProperty.call(spec, 'commandStates')) {
    (profile === 'structural' ? warnings : errors).push(...validateCommandStates(spec).errors);
  }
  // Declared reconciliation (2.21.0). Command keys and row pins, a table's Quick Find columns, and the kinds that do NOT take
  // `reconcile` in this release. Every field is optional; a spec that uses none of them gets no finding from this block.
  {
    const managed = validateManagedCommands(spec);
    errors.push(...managed.errors);
    warnings.push(...managed.warnings);
    (spec.entities || []).forEach((e, i) => {
      // Only quickFind is checked here: the search and tracking flags validateQuickFindSpec also reads are the schema
      // features' (validateSchemaFeatures), and checking them twice would report every mistake twice.
      if (!e || typeof e !== 'object' || e.quickFind === undefined) return;
      for (const f of validateQuickFindSpec({ quickFind: e.quickFind }, `entities[${i}] (${e.schemaName})`)) errors.push(`${f.path}: ${f.message}`);
    });
    // Business process flows are left out: while their declared build is off, their key allow-list refuses `reconcile` (below), and
    // once it is on they take it there. A kind whose declared build is switched on (engine/contract/declared-features.js) takes `reconcile` and
    // is checked below instead; while it is off, the refusal and its words are exactly what they were.
    const formsDeclarable = declaredFeatureOn('forms');
    const dashboardsDeclarable = declaredFeatureOn('dashboards');
    const rulesDeclarable = declaredFeatureOn('rules');
    const bpfDeclarable = declaredFeatureOn('bpf');
    const declarable = ['views', 'charts', formsDeclarable && 'forms', dashboardsDeclarable && 'dashboards', rulesDeclarable && 'business rules', bpfDeclarable && 'business process flows', 'web resources'].filter(Boolean);
    const reconcilable = `${declarable.slice(0, -1).join(', ')} and ${declarable[declarable.length - 1]}`;
    for (const kind of ['dashboards', 'forms', 'businessRules']) {
      if (kind === 'forms' && formsDeclarable) continue;
      if (kind === 'dashboards' && dashboardsDeclarable) continue;
      if (kind === 'businessRules' && rulesDeclarable) continue;
      for (const x of spec[kind] || []) {
        if (x && typeof x === 'object' && x.reconcile !== undefined) {
          errors.push(`${kind}: '${x.name || x.entity || '(unnamed)'}' \u2014 reconcile is supported only on ${reconcilable}; leave it out (this artifact keeps the existing build behaviour)`);
        }
      }
    }
    if (formsDeclarable) validateDeclaredForms(spec, errors, sameKeyFindings);
    if (dashboardsDeclarable) validateDeclaredDashboards(spec, errors, sameKeyFindings);
    if (usesDeclaredReconcile(spec) && compareVersions(spec.minimumPluginVersion, DECLARED_RECONCILE_MIN_VERSION) < 0) {
      warnings.push(tag(warnings, 'plugin-version.managed', ['/', 'minimumPluginVersion'], `set minimumPluginVersion to '${DECLARED_RECONCILE_MIN_VERSION}' or newer when using reconcile: "declared", a view's viewId or linkEntities, a chart title, command keys or rowId, or quickFind \u2014 older plugins ignore or reject these fields`));
    }
  }
  // Business rules. Every reference is checked against the spec's own columns, because a rule that
  // names a column the app does not create is authored against nothing - and the platform accepts it
  // silently (the rule just never fires), so nothing downstream would catch it.
  //
  // A declared rule (reconcile: "declared", while its build is switched on in engine/contract/declared-features.js) is managed whole by
  // host/rule-settlement.js, which compiles and proves every action shape the SDK models. So it also takes the three shapes the
  // rules below keep closed (SetDefaultValue, ShowErrorMessage, Recommendation), the AllForms scope and conditionLogic, and must
  // carry the helper's grammar (validateDeclaredRule: a key on every condition, action and apply-action, closed key sets, literal
  // values). Its approval is typed by the table and name (rule:<table>/<name>, whatever its key), so two rules on one table with
  // one name (any case) cannot both be declared: one approval would approve both, and the undeclared one's state convergence
  // would write to the declared one's row.
  const rulesDeclared = declaredFeatureOn('rules');
  const declaredRuleKeys = new Map();
  const ruleApprovalIds = new Map();
  for (const r of each(errors, spec.businessRules || [])) {
    const label = `business rule '${(r && r.name) || '(unnamed)'}'`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) { errors.push('businessRules[] entries must be objects'); continue; }
    validateDescription(r.description, label, errors);
    if (!r.name) errors.push(tag(errors, 'rule.name', ['name'], `${label}: name is required`));
    if (!r.entity || !entityNames.has(r.entity)) { errors.push(tag(errors, 'rule.table-unknown', ['entity'], `${label}: references unknown entity '${r.entity}'`)); continue; }
    const declaredRule = rulesDeclared && r.reconcile === 'declared';
    if (rulesDeclared && r.reconcile !== undefined && !declaredRule) errors.push(`${label}: reconcile must be "declared" (or left out)`);
    if (!declaredRule && r.scope !== undefined && !BUSINESS_RULE_SCOPES.includes(r.scope)) {
      errors.push(`${label}: scope must be ${BUSINESS_RULE_SCOPES.join('|')} (a form-scoped rule needs a form id that does not exist until the forms phase runs)`);
    }
    if (r.status !== undefined && !['Active', 'Draft'].includes(r.status)) {
      errors.push(`${label}: status must be Active|Draft`);
    }

    // Columns the rule may reference: the entity's own declared columns plus its primary name.
    const cols = declaredColumnLogicals(spec, r.entity);
    const checkField = (field, what) => {
      if (!field) { errors.push(`${label}: ${what} needs a field`); return; }
      if (cols.size && !cols.has(String(field).toLowerCase())) {
        errors.push(`${label}: ${what} references '${field}', which is not a column on ${r.entity}`);
      }
    };

    if (!Array.isArray(r.conditions) || !r.conditions.length) {
      errors.push(tag(errors, 'rule.conditions-missing', ['conditions'], `${label}: conditions[] is required (a rule with no condition would apply unconditionally, which the SDK serializes as an empty rule that silently never fires)`));
    }
    for (const c of each(errors, r.conditions || [])) {
      if (!c || typeof c !== 'object') { errors.push(`${label}: each condition must be an object`); continue; }
      checkField(c.field, 'condition');
      if (!BUSINESS_RULE_OPERATORS.includes(c.operator)) {
        // Name the platform failure rather than pretending the operator is unrecognised: an author
        // who reaches for a blocked operator has written something reasonable that we cannot deploy.
        if (BUSINESS_RULE_BLOCKED_OPERATORS.has(c.operator)) {
          errors.push(`${label}: operator '${c.operator}' is not usable \u2014 see https://github.com/microsoft/power-platform-skills/issues/481`);
        } else {
          // The near-misses matter more than the nonsense here. `GreaterThan` is a natural thing to
          // write and is NOT in the SDK's table, and the serializer resolves an unknown operator to
          // Equals - so without this gate that spec would deploy an equality test. Name the closest
          // legal spelling so the fix is obvious.
          const near = BUSINESS_RULE_OPERATORS.find((o) => o.toLowerCase() === `is${String(c.operator).toLowerCase()}`
            || o.toLowerCase().replace(/^is/, '') === String(c.operator).toLowerCase()
            || o.toLowerCase() === String(c.operator).toLowerCase());
          errors.push(`${label}: condition operator must be one of ${BUSINESS_RULE_OPERATORS.join('|')} (got '${c.operator}')${near ? ` \u2014 did you mean '${near}'?` : ''}`);
        }
        continue;
      }
      const valueless = BUSINESS_RULE_VALUELESS_OPERATORS.has(c.operator);
      if (valueless && c.value !== undefined) {
        errors.push(`${label}: '${c.operator}' tests presence, so it must not carry a value`);
      }
      if (!valueless && (c.value === undefined || c.value === null || c.value === '')) {
        errors.push(`${label}: '${c.operator}' needs a value`);
      }
      if (c.dataType !== undefined && !BUSINESS_RULE_DATA_TYPES.includes(c.dataType)) {
        // Name the offending value: this is a curated closed set with no bundle counterpart, and the
        // most likely mistake is a plausible-but-absent type (DateTime is the classic one), so
        // echoing what was written is what makes the message actionable.
        errors.push(`${label}: condition dataType '${c.dataType}' is not supported \u2014 must be one of ${BUSINESS_RULE_DATA_TYPES.join('|')}`);
      }
    }

    if (!Array.isArray(r.actions) || !r.actions.length) {
      errors.push(tag(errors, 'rule.actions-missing', ['actions'], `${label}: actions[] is required (a rule that does nothing is not worth deploying)`));
    }
    for (const a of each(errors, r.actions || [])) {
      if (!a || typeof a !== 'object') { errors.push(`${label}: each action must be an object`); continue; }
      if (declaredRule && DECLARED_RULE_ONLY_ACTION_TYPES.includes(a.type)) {
        // Its payload is checked by validateDeclaredRule, below.
        checkField(a.field, `action '${a.type}'`);
        continue;
      }
      if (!BUSINESS_RULE_ACTION_TYPES.includes(a.type)) {
        errors.push(`${label}: action type must be one of ${(declaredRule ? [...BUSINESS_RULE_ACTION_TYPES, ...DECLARED_RULE_ONLY_ACTION_TYPES] : BUSINESS_RULE_ACTION_TYPES).join('|')} (got '${a.type}')`);
        continue;
      }
      checkField(a.field, `action '${a.type}'`);
      const payload = BUSINESS_RULE_ACTIONS[a.type];
      if (a[payload] === undefined) {
        errors.push(`${label}: action '${a.type}' needs '${payload}'`);
      } else if (BUSINESS_RULE_BOOLEAN_ACTIONS.has(a.type) && typeof a[payload] !== 'boolean') {
        // A string "false" is truthy, so coercing here would invert the author's intent silently.
        errors.push(`${label}: action '${a.type}'.${payload} must be a boolean`);
      }
      if (a.type === 'SetFieldValue' && a.dataType !== undefined && !BUSINESS_RULE_DATA_TYPES.includes(a.dataType)) {
        errors.push(`${label}: action dataType must be one of ${BUSINESS_RULE_DATA_TYPES.join('|')}`);
      }
    }
    if (rulesDeclared) {
      const approvalId = `${String(r.entity).toLowerCase()}/${String(r.name || '').toLowerCase()}`;
      const seen = ruleApprovalIds.get(approvalId);
      if (seen && (seen.declared || declaredRule)) {
        sameKeyFindings.push(`${seen.label} and ${label} are business rules on ${r.entity} with the same name: a declared rule is approved and found by its table and name (rule:${String(r.entity).toLowerCase()}/${r.name}), so give each its own name`);
      } else if (!seen) ruleApprovalIds.set(approvalId, { label, declared: declaredRule });
      else if (declaredRule) seen.declared = true;
    }
    if (declaredRule) {
      errors.push(...validateDeclaredRule(r, { checkField: (field, what) => checkField(field, what) }));
      const key = ruleKey(r);
      const folded = key.toLowerCase();
      if (declaredRuleKeys.has(folded)) sameKeyFindings.push(`${declaredRuleKeys.get(folded)} and ${label} are declared business rules with the same key (${key}): give each its own key`);
      else declaredRuleKeys.set(folded, label);
    }
  }
  // Business process flows. Same discipline as business rules and for the same reason: the platform
  // accepts a BPF whose step names a column that does not exist, materializes its stages, and then
  // simply renders a step bound to nothing - no error at deploy time, and nothing downstream to
  // catch it. So every field is checked against the flow's own entity here.
  //
  // A declared flow (reconcile: "declared", while its build is switched on in engine/contract/declared-features.js) is managed whole by
  // host/bpf-settlement.js: it must also carry the helper's grammar (validateDeclaredBpf: a key on every stage and step, unique in
  // its level, closed key sets), because the keys are what keep a stage's and a step's id across a rename or a retry. It may omit
  // `stages` to manage only the flow's own settings (name, description, order, status) of a flow already bound; the helper refuses
  // to create or adopt one without them. Its approval is `bpf:<table>/<name>`; two flows cannot share a name (the derived unique
  // name check below), so one approval never names two flows.
  const bpfDeclared = declaredFeatureOn('bpf');
  const bpfUniques = new Map();
  for (const p of each(errors, spec.businessProcessFlows || [])) {
    const label = `business process flow '${(p && p.name) || '(unnamed)'}'`;
    if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push('businessProcessFlows[] entries must be objects'); continue; }
    const declaredFlow = bpfDeclared && p.reconcile === 'declared';
    if (bpfDeclared && p.reconcile !== undefined && !declaredFlow) errors.push(tag(errors, 'flow.reconcile', ['reconcile'], `${label}: reconcile must be "declared" (or left out)`));
    if (!p.name) errors.push(tag(errors, 'flow.name', ['name'], `${label}: name is required`));
    else if (typeof p.name !== 'string' || !p.name.trim()) {
      // The SDK derives the server unique name by lower-casing this value, so a non-string reaches
      // `.toLowerCase()` and dies with a TypeError inside the bundle rather than a spec error here.
      errors.push(tag(errors, 'flow.name', ['name'], `${label}: name must be a non-empty string`));
    } else {
      // Keyed on the DERIVED unique name, not on (entity, name). The build identifies a flow by
      // (entity, name) for reuse, but the SERVER identity the SDK derives ignores the entity and
      // strips case/punctuation - so an (entity, name) key would let two flows through that cannot
      // both exist. See bpfUniqueName.
      const unique = bpfUniqueName(p.name);
      const clash = bpfUniques.get(unique);
      if (clash !== undefined) {
        errors.push(`${label}: collides with '${clash}' \u2014 both derive the Dataverse unique name '${unique}' (the derivation lower-cases the name, strips punctuation, and ignores the table). Activation creates a backing table with that name, so the second flow cannot deploy. Rename one, e.g. "${p.name} (Cases)".`);
      } else {
        bpfUniques.set(unique, p.name);
      }
      // The derived name is a TABLE name, so it collides with tables too - not only with other
      // flows. Activation creates an org-owned backing table called `unique`, and a table with that
      // logical name cannot be created twice.
      //
      // This axis is easy to hit precisely because the derivation ignores the solution's publisher
      // prefix and always emits `new_`: on a spec using the default `new` prefix, a flow named after
      // its own table ("Ticket" on `new_ticket`) derives exactly that table's logical name. Without
      // this check it validates clean and then fails in the business-process-flows phase - after the
      // solution, tables, columns, views, forms and the app already exist - with a platform error
      // naming a table the author never meant to create.
      //
      // `existing: true` tables are included deliberately: the build does not create them, but they
      // are still in the org, so the backing table clashes just the same.
      const tableClash = entityByLower.get(unique);
      if (tableClash) {
        errors.push(tag(errors, 'flow.name-is-table', ['name'], `${label}: derives the Dataverse unique name '${unique}', which is already the logical name of the table '${tableClash.schemaName}' in this spec. Activating a flow creates a backing table with that name (the derivation lower-cases the name, strips punctuation, and always uses the 'new_' prefix regardless of your publisher prefix), so the flow cannot deploy. Rename the flow, e.g. "${p.name} Process".`, [[tableClash]]));
      }
    }
    if (!p.entity || !entityNames.has(p.entity)) { errors.push(tag(errors, 'flow.table-unknown', ['entity'], `${label}: references unknown entity '${p.entity}'`)); continue; }
    if (p.status !== undefined && !BPF_STATUSES.includes(p.status)) {
      errors.push(`${label}: status must be ${BPF_STATUSES.join('|')}`);
    }
    if (p.order !== undefined && (!Number.isInteger(p.order) || p.order < 1)) {
      errors.push(`${label}: order must be a positive integer (it becomes the workflow's processorder)`);
    }
    // Allow-list the flow's own keys for the same reason as the stage/step ones below: naming only the
    // three knobs we knew about left others (the SDK also models `globalActions`) neither mapped nor
    // rejected - silently dropped, which is the failure this guard exists to prevent.
    const BPF_FLOW_KEYS = new Set(['name', 'entity', ...(bpfDeclared ? ['reconcile'] : []), 'description', 'status', 'order', 'stages', 'securityRoles']);
    for (const k of Object.keys(p)) {
      if (!BPF_FLOW_KEYS.has(k)) {
        errors.push(tag(errors, 'flow.key-unknown', [p, k], `${label}: unsupported key '${k}' (allowed: ${[...BPF_FLOW_KEYS].join(', ')}). Branching and process actions are modelled by the SDK but cannot be verified by this build, so they are rejected rather than silently dropped \u2014 configure them in Maker after the flow deploys.`));
      }
    }
    validateBpfSecurityRoles(p, spec, label, errors);
    const cols = declaredColumnLogicals(spec, p.entity);
    validateDescription(p.description, label, errors);
    if (declaredFlow) {
      for (const e of validateDeclaredBpf(p)) errors.push(tag(errors, null, null, `${label}: ${e}`));
      if (p.stages === undefined) continue;
    }
    // A declared flow's stages and steps also take their `key`; checked by validateDeclaredBpf above.
    const stageKeys = declaredFlow ? new Set([...BPF_STAGE_KEYS, 'key']) : BPF_STAGE_KEYS;
    const stepKeys = declaredFlow ? new Set([...BPF_STEP_KEYS, 'key']) : BPF_STEP_KEYS;
    if (!Array.isArray(p.stages) || !p.stages.length) {
      errors.push(tag(errors, 'flow.stages-missing', ['stages'], `${label}: stages[] is required (a flow with no stage is not a process)`));
      continue;
    }
    // The SDK enforces a hard ceiling of 30 stages per flow and 30 steps per stage. Without these
    // the spec validates, the build runs, and the SDK throws in a late phase with the earlier
    // artifacts already created - the same half-built-app failure the step-field rule above exists
    // to prevent.
    if (p.stages.length > BPF_MAX_STAGES) {
      errors.push(`${label}: ${p.stages.length} stages \u2014 the platform allows at most ${BPF_MAX_STAGES}`);
    }
    const stageNames = new Set();
    for (const st of each(errors, p.stages)) {
      if (!st || typeof st !== 'object' || Array.isArray(st)) { errors.push(`${label}: each stage must be an object`); continue; }
      if (!st.name) { errors.push(`${label}: every stage needs a name`); continue; }
      if (stageNames.has(st.name)) errors.push(`${label}: duplicate stage name '${st.name}'`);
      stageNames.add(st.name);
      // Reject an unmapped stage key rather than dropping it. `branch`, `actions`, `nextStageId`,
      // `category` and `relationshipName` are STAGE-level in the SDK's model - which is exactly where
      // an author would write them - and bpfDef maps only name/entity/steps, so without this they
      // would vanish silently.
      for (const k of Object.keys(st)) {
        if (!stageKeys.has(k)) {
          errors.push(tag(errors, 'stage.key-unknown', [st, k], `${label}: stage '${st.name}' has unsupported key '${k}' (allowed: ${[...stageKeys].join(', ')}). Branching, stage actions and cross-entity flow are modelled by the SDK but cannot be verified by this build, so they are rejected rather than silently dropped \u2014 configure them in Maker.`));
        }
      }
      // v1 is single-entity: a stage on another table is a cross-entity flow, which changes what the
      // process means (it spans records) and is rejected rather than silently retargeted.
      if (st.entity !== undefined && st.entity !== p.entity) {
        errors.push(`${label}: stage '${st.name}' targets '${st.entity}' \u2014 cross-entity flows are not supported; every stage must be on ${p.entity}`);
      }
      if (st.steps !== undefined && !Array.isArray(st.steps)) {
        errors.push(`${label}: stage '${st.name}': steps must be an array`);
        continue;
      }
      // A stage MUST carry at least one step. The SDK's createDefault substitutes a placeholder step
      // literally named "New Step" when a stage has none, so an empty stage deploys a step the author
      // never wrote (and the SDK's own `stage-needs-step` rule never fires, because the placeholder is
      // injected before it looks).
      if (!(st.steps || []).length) {
        errors.push(`${label}: stage '${st.name}' has no steps \u2014 a stage with none deploys a placeholder step named "New Step" that you did not author`);
      }
      if ((st.steps || []).length > BPF_MAX_STEPS) {
        errors.push(`${label}: stage '${st.name}' has ${st.steps.length} steps \u2014 the platform allows at most ${BPF_MAX_STEPS} per stage`);
      }
      const stepNames = new Set();
      for (const step of each(errors, st.steps || [])) {
        if (!step || typeof step !== 'object' || Array.isArray(step)) { errors.push(`${label}: stage '${st.name}': each step must be an object`); continue; }
        if (!step.name) { errors.push(`${label}: stage '${st.name}': every step needs a name`); continue; }
        if (stepNames.has(step.name)) errors.push(`${label}: stage '${st.name}': duplicate step name '${step.name}'`);
        stepNames.add(step.name);
        // Same reason as the stage allow-list, and the likeliest instance of it: a step written with
        // `fieldLogicalName` (the name used elsewhere in the SDK's own artifact shapes) is dropped by
        // the step normalizer and deploys bound to nothing.
        for (const k of Object.keys(step)) {
          if (!stepKeys.has(k)) {
            errors.push(tag(errors, 'step.key-unknown', [step, k], `${label}: stage '${st.name}' step '${step.name}' has unsupported key '${k}' (allowed: ${[...stepKeys].join(', ')}${k === 'fieldLogicalName' ? " \u2014 the column key is 'field'" : ''})`));
          }
        }
        // `field` is REQUIRED on every step. This was originally modelled as optional - a step with
        // no field was documented as a "checklist item" - but the platform rejects it outright:
        //
        //   HTTP 400 from .../api/data/v9.0/workflows(<id>)
        //   Attribute - datafieldname of ControlStep cannot be null or empty
        //
        // MEASURED live, and isolated by A/B: the identical flow with every step bound to a column
        // deploys and activates cleanly. Because the push happens in a late phase, accepting the
        // shape here meant the build HALTED after the solution, table, columns, views and forms were
        // already created - the author got a half-built app and a platform error naming an internal
        // XAML element they never wrote. So it is rejected up front, where it is actionable.
        //
        // `null` and a blank/whitespace string are the SAME defect as `undefined` and must give the
        // same message. Treating only `undefined` as missing let them fall through to the column
        // check, which reported `references ''` - or, worse, `references 'null'` from stringifying
        // the value - instead of saying what was actually wrong.
        const fieldGiven = step.field !== undefined && step.field !== null && String(step.field).trim() !== '';
        if (!fieldGiven) {
          errors.push(tag(errors, 'step.field-missing', ['field'], `${label}: stage '${st.name}' step '${step.name}' binds no field \u2014 every step must set 'field' (the platform rejects a step with no column: "datafieldname of ControlStep cannot be null or empty"). For a manual check-off, bind a Boolean column such as a "Confirmed" flag.`));
        } else if (cols.size && !cols.has(String(step.field).toLowerCase())) {
          errors.push(tag(errors, 'step.field-unknown', ['field'], `${label}: stage '${st.name}' step '${step.name}' references '${step.field}', which is not a column on ${p.entity}`));
        }
        if (step.required !== undefined && typeof step.required !== 'boolean') {
          errors.push(`${label}: stage '${st.name}' step '${step.name}': required must be a boolean`);
        }
      }
    }
  }
  // Dashboards: chart/list tiles reference a declared chart/view; iframe needs a url; webresource a
  // declared web resource.
  const DASH_TILE_TYPES = new Set(['chart', 'list', 'iframe', 'webresource']);
  const viewNamesSet = new Set((spec.views || []).map((v) => v.name));
  const chartNamesSet = new Set((spec.charts || []).map((c) => c.name));
  // Name -> the tables that declare it. A tile names its view and chart, but both are unique only PER
  // TABLE, and the build resolves them on the tile's table: when names repeat across tables, a tile
  // that does not pin its table - or whose chart lives on a different one - deploys one table's view
  // under another table's chart, which the platform accepts and publishes (live-measured).
  const entitiesByName = (items) => {
    const m = new Map();
    for (const x of items || []) {
      if (!x || !x.name || !x.entity) continue;
      if (!m.has(x.name)) m.set(x.name, new Set());
      m.get(x.name).add(specText(x.entity).toLowerCase());
    }
    return m;
  };
  const viewTables = entitiesByName(spec.views);
  const chartTables = entitiesByName(spec.charts);
  const seenDashboardNames = new Map(); // dashboardNameKey -> the first dashboard's name as written
  const seenDashboardIds = new Map(); // pinned dashboardId (bare, lower) -> the dashboard's name as written
  // The table a name-based chart/list tile shows, or null when it cannot be determined (reported).
  const tileTable = (d, t) => {
    const tables = viewTables.get(t.view);
    if (!tables) return null; // unknown view - reported by the caller
    if (t.entity) {
      const want = String(t.entity).toLowerCase();
      if (!tables.has(want)) {
        errors.push(`dashboard '${d.name}': ${t.type} tile names view '${t.view}' on ${t.entity}, but that view is declared on ${[...tables].join(', ')}`);
        return null;
      }
      return want;
    }
    if (tables.size > 1) {
      errors.push(`dashboard '${d.name}': ${t.type} tile's view '${t.view}' is declared on more than one table (${[...tables].join(', ')}) \u2014 set the tile's entity to say which`);
      return null;
    }
    return [...tables][0];
  };
  for (const d of each(errors, spec.dashboards || [])) {
    if (!d || !d.name) { errors.push('a dashboard is missing a name'); continue; }
    // A DOWNLOADED dashboard carries its deployed id (edit-snapshot only, like pages[].pageId), which a
    // rebuild binds to before trying the name. Two entries pinning one id would bind two nav targets
    // to one dashboard, so each must be a distinct GUID.
    if (d.dashboardId !== undefined) {
      // A bare GUID, or one in braces as Dataverse writes it in sitemap XML - both braces or none: an id
      // with a lone brace is malformed, not one to bind a dashboard to.
      const raw = typeof d.dashboardId === 'string' ? d.dashboardId.trim() : '';
      const pin = (/^\{.*\}$/.test(raw) ? raw.slice(1, -1) : raw).toLowerCase();
      if (!FORM_GUID_RE.test(pin)) {
        errors.push(tag(errors, 'dashboard.id', ['dashboardId'], `dashboard '${d.name}': dashboardId must be a GUID (got ${JSON.stringify(d.dashboardId)}) \u2014 it is the deployed dashboard's id, which a download writes; leave it out of an authored spec`));
      } else if (seenDashboardIds.has(pin)) {
        errors.push(`dashboard '${d.name}': has the same dashboardId as dashboard '${seenDashboardIds.get(pin)}' \u2014 each entry must pin a different dashboard`);
      } else {
        seenDashboardIds.set(pin, d.name);
      }
    }
    // A sitemap subarea and the build both find a dashboard BY NAME, the build through a server-side
    // filter that ignores case (and usually accents), so two names that compare equal there cannot be
    // told apart: both subareas resolve to one dashboard and the other silently leaves the nav
    // (#586 item 4). See dashboardNameKey for exactly what is folded.
    const dashKey = dashboardNameKey(d.name);
    if (seenDashboardNames.has(dashKey)) {
      errors.push(`dashboard '${d.name}': has the same name as dashboard '${seenDashboardNames.get(dashKey)}' \u2014 Dataverse compares names ignoring case (and, in most languages, accents), and a sitemap subarea and the build find a dashboard by name, so each name must be unique`);
    } else {
      seenDashboardNames.set(dashKey, d.name);
    }
    // A declared dashboard's "" is the explicit clear of its live description (approved with --allow-destructive, host/dashboard-reconcile.js).
    validateDescription(d.description, `dashboard '${d.name}'`, errors, { allowEmpty: declaredFeatureOn('dashboards') && d.reconcile === 'declared' });
    if (!Array.isArray(d.tiles) || !d.tiles.length) { errors.push(tag(errors, 'dashboard.tiles-missing', ['tiles'], `dashboard '${d.name}': needs tiles[]`)); continue; }
    for (const t of each(errors, d.tiles)) {
      if (!t || !DASH_TILE_TYPES.has(t.type)) { errors.push(`dashboard '${d.name}': tile type must be chart|list|iframe|webresource`); continue; }
      // ID-passthrough tiles (from a round-tripped/downloaded app) carry the deployed view/chart ids
      // + entity directly instead of names - they bind to existing artifacts, so skip the name checks.
      // `visualizationId` identifies a CHART and means nothing on a list tile; sharing one id test
      // across both let a list tile with a stray visualizationId skip its viewId requirement.
      const byId = t.type === 'chart' ? (t.viewId || t.visualizationId) : t.viewId;
      if (t.type === 'chart') {
        if (byId) {
          // BOTH ids are load-bearing: a chart renders a visualization OVER a view. This mirrors
          // spec-lint exactly - the two gates disagreeing meant a spec could validate clean and then
          // fail its own structural lint.
          if (!t.viewId) errors.push(`dashboard '${d.name}': chart tile with visualizationId also needs viewId`);
          if (!t.visualizationId) errors.push(tag(errors, 'tile.visualization-missing', ['visualizationId'], `dashboard '${d.name}': id-based chart tile with viewId also needs visualizationId`));
          if (!t.entity) errors.push(tag(errors, 'tile.table-missing', ['entity'], `dashboard '${d.name}': id-based chart tile needs entity`));
          else badEntityRef(t.entity, `dashboard '${d.name}': chart tile`);
        } else {
          if (!t.chart || !chartNamesSet.has(t.chart)) errors.push(tag(errors, 'tile.chart-unknown', ['chart'], `dashboard '${d.name}': chart tile references unknown chart '${t.chart}'`));
          if (!t.view || !viewNamesSet.has(t.view)) errors.push(tag(errors, 'tile.view-unknown', ['view'], `dashboard '${d.name}': chart tile needs a declared view for its data \u2014 '${t.view}' not found`));
          else {
            const table = tileTable(d, t);
            const chartOn = chartTables.get(t.chart);
            if (table && chartOn && !chartOn.has(table)) {
              errors.push(`dashboard '${d.name}': chart tile shows ${table} (view '${t.view}'), but chart '${t.chart}' is declared on ${[...chartOn].join(', ')} \u2014 a tile's chart and view must be on the same table`);
            }
          }
        }
      } else if (t.type === 'list') {
        if (byId) {
          if (!t.entity) errors.push(tag(errors, 'tile.table-missing', ['entity'], `dashboard '${d.name}': id-based list tile needs entity`));
          else badEntityRef(t.entity, `dashboard '${d.name}': list tile`);
        } else if (!t.view || !viewNamesSet.has(t.view)) {
          errors.push(tag(errors, 'tile.view-unknown', ['view'], `dashboard '${d.name}': list tile references unknown view '${t.view}'`));
        } else {
          tileTable(d, t);
        }
      } else if (t.type === 'iframe') {
        if (!t.url) errors.push(tag(errors, 'tile.url-missing', ['url'], `dashboard '${d.name}': iframe tile needs a url`));
        else if (!isSafeHttpUrl(t.url, parseUrl)) errors.push(tag(errors, 'tile.url-form', ['url'], `dashboard '${d.name}': iframe tile url must be an http(s) URL (got '${t.url}')`));
        if (!t.name) errors.push(tag(errors, 'tile.name-missing', ['name'], `dashboard '${d.name}': iframe tile needs a name`));
      } else if (t.type === 'webresource') {
        if (!t.webResource || !webResourceNames.has(String(t.webResource).toLowerCase())) errors.push(`dashboard '${d.name}': webresource tile references undeclared web resource '${t.webResource}'`);
        if (!t.name) errors.push(`dashboard '${d.name}': webresource tile needs a name`);
      }
    }
  }
  const dashNamesSet = new Set((spec.dashboards || []).map((d) => d && d.name).filter(Boolean));
  // Generative pages. Each needs a name. Implementation state is a discriminated `source`
  // (`intent` | `tsx`+codeFile); a legacy top-level `codeFile` is accepted as an implemented tsx.
  // The `deploy` profile requires every page implemented; `design`/`plan` allow intent (the page's
  // .tsx is produced by generate-pages after approval); `structural` ignores implementation.
  // isV2/pageKeysSet are declared here - before the page loop - so the appShell subarea loop that
  // follows can also reference them (both loops live in the same function scope). pageNamesSet is
  // kept for legacy (schemaVersion < 2) appShell page refs; pageRefSet selects the right set.
  const isV2 = (spec.schemaVersion || 0) >= 2;
  const pageKeysSet = new Set();
  const pageNamesSet = new Set();
  // Stable-key grammar (schemaVersion 2): lowercase slug - alphanumerics + internal single hyphens,
  // no leading/trailing hyphen, no underscores/spaces/uppercase. migrateAppSpec mints keys via
  // slugify (:686) which always conforms; a hand-authored v2 key must too, since the key is the
  // cross-reference identity (navigatesTo.targetKey, PAGEREF_<key>, appShell page subareas).
  const PAGE_KEY_GRAMMAR = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
  // GUID pattern for pages[].pageId - a 36-char hyphenated hex UUID as minted by Dataverse or by the SDK on a page create.
  // A spec page carrying this field is an EDIT-SNAPSHOT (env-specific, downloaded from a live app);
  // a portable fresh-authored spec omits it. When present it must be exactly this shape so
  // reconcilePageIds can use it as the highest identity authority without silently accepting garbage
  // (e.g. a cross-env GUID that happens to match an unrelated page).
  const PAGE_ID_GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  const pageCodeFilesNorm = new Set(); // implemented-page normalized codeFile uniqueness
  for (const p of each(errors, spec.pages || [])) {
    if (!p || !p.name) { errors.push('a page is missing a name'); continue; }
    pageNamesSet.add(p.name);
    // NOTE: case-insensitive page-name uniqueness is enforced in a dedicated pass AFTER this loop
    // (see "page-name uniqueness" below) so it can distinguish a NEW page from a PRE-EXISTING one.
    // A page MAY carry its own deployed `pageId` (edit-snapshot marker). A portable fresh-authored spec
    // omits it - absence is never an error. When present it MUST be a valid 36-char GUID: the
    // reconcilePageIds authority logic consumes it as the HIGHEST identity source,
    // so silently accepting a malformed / empty value would cause reconcile to bind the wrong page.
    if (p.pageId !== undefined && !PAGE_ID_GUID.test(String(p.pageId))) {
      errors.push(tag(errors, 'page.id', ['pageId'], `page '${p.key || p.name}': pageId must be a 36-char GUID`));
    }
    // The id of the model that generated the page - what the page's config.json records as `model`, and
    // what a download writes back. A short token (e.g. `gpt-4.1`).
    if (p.model !== undefined && (typeof p.model !== 'string' || !PAGE_MODEL_RE.test(p.model))) {
      errors.push(tag(errors, 'page.model', ['model'], `page '${p.key || p.name}': model must be a model id such as 'gpt-4.1' (letters, digits and . _ : / @ + -, at most 100 characters)`));
    }
    // The page's connector and Custom API bindings. That each is a list, and that none of its entries is missing, is reported above by normalizeSpecShape; an entry that is there and is no object (a string, a number) is
    // reported here, by the rule a download holds a page's bindings to (pageBindingsProblem), so a download never writes a spec this refuses.
    // An entry is stated by an allowlist of properties, each with a value of a shape known to be safe (page-bindings.js, which holds the threat model): a property outside it - a connection id, a credential,
    // anything the runtime or a later version adds - or a value of another shape is an ERROR that names the vetted property or says "an unrecognized property", and never a value or an unrecognized key (a key
    // can be the secret), because the spec is what is committed and shared, and refusing is the only thing that keeps a credential out of it.
    // What the page finds an entry by is only a warning: an entry is written as it is given, and a page a download read the bindings of may hold one with no such property, which a refusal would leave with no spec at all.
    for (const [kind, identity] of Object.entries(PAGE_BINDINGS)) {
      if (!Array.isArray(p[kind])) continue;
      const problem = pageBindingsProblem(kind, p[kind]);
      if (problem) errors.push(tag(errors, null, [p, kind], `page '${p.key || p.name}': ${problem}`));
      p[kind].forEach((entry, i) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
        const unstated = new Set(statableBinding(kind, entry, parseUrl).leftOut.map((found) => `page '${p.key || p.name}': ${bindingProblemText(kind, i, found)}`));
        for (const text of unstated) errors.push(tag(errors, null, [p, kind], text));
        if (typeof entry[identity] !== 'string' || !entry[identity].trim()) {
          warnings.push(tag(warnings, 'page.binding-unnamed', [p, kind, i, identity], `page '${p.key || p.name}': ${kind}[${i}] has no ${identity} \u2014 the page's code finds a binding by it, so this one can never be used`));
        }
      });
    }
    const src = normalizePageSource(p);
    // Track whether a structural source error was emitted so the profile check below doesn't
    // double-report (e.g. source:{kind:'tsx'} with no codeFile should get ONE error, not two).
    let structuralSourceOk = true;
    if (src && src.kind !== 'intent' && src.kind !== 'tsx') {
      errors.push(`page '${p.key || p.name}': source.kind must be 'intent' or 'tsx'`);
      structuralSourceOk = false;
    } else if (src && src.kind === 'tsx' && (typeof src.codeFile !== 'string' || !src.codeFile)) {
      errors.push(`page '${p.key || p.name}': source.kind 'tsx' needs a codeFile (path to the .tsx)`);
      structuralSourceOk = false;
    }
    if (structuralSourceOk) {
      if (profile === 'deploy') {
        if (!(src && src.kind === 'tsx' && typeof src.codeFile === 'string' && src.codeFile)) {
          errors.push(`page '${p.key || p.name}': must be implemented (source.kind 'tsx' with a codeFile) for a deploy build \u2014 run generate-pages`);
        }
      } else if (profile !== 'structural' && src === null) {
        // design/plan still require SOME declared source (intent or tsx) - a page with neither is a
        // spec error, not a valid design.
        errors.push(tag(errors, 'page.source-missing', ['source'], `page '${p.key || p.name}': needs a source ({ kind: 'intent' } or { kind: 'tsx', codeFile })`));
      }
    }
    // codeFile confinement + path-uniqueness. Only checked for implemented tsx pages
    // (intent pages have no codeFile; the codeFile presence was already validated above). Normalize
    // the path before checking so that 'pages/./x.tsx' and 'pages/../pages/x.tsx' are detected as
    // duplicates of 'pages/x.tsx'. Replace backslashes with forward slashes before
    // lowercasing for cross-platform-safe comparison in the set.
    if (src && src.kind === 'tsx' && typeof src.codeFile === 'string' && src.codeFile) {
      if (!isAppSourcePath(src.codeFile)) {
        errors.push(tag(errors, 'page.code-file', p.source && typeof p.source === 'object' ? ['source', 'codeFile'] : ['codeFile'], `page '${p.key || p.name}': codeFile '${src.codeFile}' must be a workspace-confined relative path (no parent escape, rooted or drive path, or alternate stream)`));
      }
      const cfNorm = normalizePosix(src.codeFile.replace(/\\/g, '/')).toLowerCase();
      if (pageCodeFilesNorm.has(cfNorm)) errors.push(`page '${p.key || p.name}': duplicate codeFile '${src.codeFile}' (another page already uses this path)`);
      else pageCodeFilesNorm.add(cfNorm);
    }
    // schemaVersion 2 adds a required, unique stable key per page so pages can be referenced by an
    // identity that survives renames. The key is also what navigatesTo.targetKey and appShell page
    // subareas use (key-based refs replace name-based refs for v2 specs).
    if (isV2) {
      if (!p.key || typeof p.key !== 'string') errors.push(tag(errors, 'page.key-missing', ['key'], `page '${p.name}': needs a stable key (schemaVersion 2)`));
      else if (!PAGE_KEY_GRAMMAR.test(p.key)) errors.push(tag(errors, 'page.key-form', ['key'], `page '${p.name}': key '${p.key}' has an invalid key grammar (lowercase slug: ^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$)`));
      else if (pageKeysSet.has(p.key)) errors.push(tag(errors, 'page.key-repeated', ['key'], `duplicate page key '${p.key}'`));
      else pageKeysSet.add(p.key);
    }
  }
  // Page-name uniqueness (case-insensitive) - SCOPED to what the current run authors. Two pages that
  // share a name (e.g. 'Overview' vs 'overview') are confusing in the app navigation. BUT a downloaded
  // edit-snapshot can legitimately carry a PRE-EXISTING duplicate the run did NOT create (two pages
  // authored by different people/tools), and blocking every build - even an unrelated form edit that
  // never touches pages - on a dupe the run is not changing is wrong (the pages phase matches by id/key,
  // never by name: host/genpage-sdk.js enumerateEnv is id-keyed, and download's assignPageKeys de-dups keys
  // with a -N suffix, so distinct-id same-name pages build fine). Signal: a page carrying a deployed
  // `pageId` is PRE-EXISTING (an edit-snapshot marker); a page WITHOUT one is NEW (authored this run).
  //   - collision involving a NEW page  -> ERROR  (prevent authoring/adding a duplicate)
  //   - collision purely among PRE-EXISTING pages -> WARNING (tolerate; rename one in Maker to fix nav)
  const nameGroups = new Map(); // nameLower -> { display, count, anyNew }
  for (const p of each(errors, spec.pages || [])) {
    if (!p || !p.name) continue;
    const nl = String(p.name).toLowerCase();
    const g = nameGroups.get(nl) || { display: p.name, count: 0, anyNew: false };
    g.count += 1;
    if (!p.pageId) g.anyNew = true; // no deployed id => this page is being created/authored by this run
    nameGroups.set(nl, g);
  }
  for (const g of nameGroups.values()) {
    if (g.count <= 1) continue;
    if (g.anyNew) errors.push(`duplicate page name '${g.display}' (page names must be unique, case-insensitive)`);
    else warnings.push(`pre-existing duplicate page name '${g.display}' \u2014 ${g.count} deployed pages share this name (case-insensitive); tolerated because this build does not create them, but the app navigation is ambiguous. Rename one in Maker (or a fresh spec) to disambiguate.`);
  }
  // Navigation graph (v2 only - these fields don't exist in hand-authored legacy specs):
  // every navigatesTo.targetKey must resolve to a known page key. pageInput shape is validated
  // here too (object, not array/null).
  if (isV2) {
    for (const p of each(errors, spec.pages || [])) {
      for (const nav of each(errors, p.navigatesTo || [])) {
        if (!nav || typeof nav.targetKey !== 'string') { errors.push(`page '${p.key || p.name}': navigatesTo entry needs a targetKey`); continue; }
        if (!pageKeysSet.has(nav.targetKey)) errors.push(`page '${p.key || p.name}': navigatesTo target '${nav.targetKey}' is not a known page key`);
        if (nav.data !== undefined && (typeof nav.data !== 'object' || nav.data === null || Array.isArray(nav.data))) errors.push(`page '${p.key || p.name}': navigatesTo.data must be an object`);
      }
      if (p.pageInput !== undefined) {
        if (typeof p.pageInput !== 'object' || p.pageInput === null || Array.isArray(p.pageInput)) errors.push(`page '${p.key || p.name}': pageInput must be an object`);
      }
    }
    // INPUT CONTRACT. These two rules together resolve a policy conflict that was previously left
    // implicit, and that a page author had no way to satisfy:
    //
    //   - Every page MUST be sitemap-placed (the MEMBERSHIP invariant above): the sitemap is the
    //     download's only membership oracle, so a page reached only by navigation is invisible to
    //     download and gets re-created as a duplicate on the next build.
    //   - But a DETAIL page declares `pageInput` (e.g. `{ data: { orderId: 'string' } }`) because it
    //     is opened from a list with a row id.
    //
    // Being sitemap-placed means the page is ALSO reachable straight from the app's navigation, with
    // NO input at all. That is a real, user-reachable state - it is what a user gets by clicking the
    // nav entry - and previously nothing made the author account for it, so the generated page would
    // render against `undefined` context. Rather than weaken the membership invariant (which would
    // reintroduce duplicate pages on every rebuild), require the author to say what direct entry
    // does. `directEntry` is that answer, and page-plan feeds it to the generator.
    for (const p of each(errors, spec.pages || [])) {
      const key = p.key || p.name;
      const inputKeys = Object.keys((p.pageInput && p.pageInput.data) || {});
      if (!inputKeys.length) continue;

      if (p.directEntry === undefined) {
        errors.push(`page '${key}' declares pageInput (${inputKeys.join(', ')}) but no directEntry \u2014 every page is sitemap-placed, so a user can open it from the app navigation with no input. Declare directEntry: { "behavior": "selector" | "emptyState", "note": "\u2026" } to say what that shows.`);
      } else if (typeof p.directEntry !== 'object' || p.directEntry === null || Array.isArray(p.directEntry)) {
        errors.push(`page '${key}': directEntry must be an object`);
      } else if (!DIRECT_ENTRY_BEHAVIORS.includes(p.directEntry.behavior)) {
        errors.push(`page '${key}': directEntry.behavior must be one of ${DIRECT_ENTRY_BEHAVIORS.join('|')}`);
      }

      // Trace each declared input back to a navigation edge that actually produces it. An input no
      // caller supplies is either a typo or a page that can ONLY ever be entered directly - both are
      // worth failing on, because the generated page would read a key nothing ever sets.
      //
      // EXCEPT when the spec was RECONSTRUCTED from a deployed app (`opts.reconstructed`, set by
      // download). This is an authoring rule: it gates what you are about to create. A reconstruction
      // describes an app that ALREADY EXISTS, and download validates before it writes - so treating
      // it as fatal there produces no spec file at all and strands the author with nothing to edit,
      // which is the #430 failure this release exists to fix. A page whose manifest predates the rule
      // (input supplied externally, or from its own .tsx) hits exactly that. Reported as a warning
      // instead: the author gets the file, the finding, and the chance to fix it.
      const produced = new Set();
      for (const other of spec.pages || []) {
        for (const nav of other.navigatesTo || []) {
          if (nav && nav.targetKey === key) for (const k of Object.keys((nav.data) || {})) produced.add(k);
        }
      }
      const orphaned = inputKeys.filter((k) => !produced.has(k));
      if (orphaned.length) {
        const msg = `page '${key}': pageInput declares ${orphaned.map((k) => `'${k}'`).join(', ')} but no page navigates to it with that data \u2014 add it to the producing page's navigatesTo[].data, or drop it from pageInput.`;
        if (opts.reconstructed) warnings.push(msg);
        else errors.push(msg);
      }
    }
  }
  // Icons are chrome, not a target. An `icon` that is a **platform reference** (a path or
  // `$webresource:` - see isPlatformIconRef) is a live/OOB value a downloaded app carries and is valid
  // AS-IS (rejecting it broke the download->build round-trip on real apps). Only a BARE NAME is treated
  // as a local web-resource reference and must be a declared IMAGE web resource. `vectorIcon` handling
  // is per-subarea below (entity vs non-entity differ).
  const checkIcon = (icon, label) => {
    if (!icon) return;
    if (isPlatformIconRef(icon)) return; // live/OOB platform reference - pass through
    const ic = String(icon).toLowerCase();
    if (!webResourceNames.has(ic)) errors.push(`${label}: icon '${icon}' is not a declared web resource`);
    else if (!imageWebResourceNames.has(ic)) errors.push(`${label}: icon '${icon}' must be an image web resource (png/jpg/gif/svg/ico)`);
  };
  // Portability advisory: a platform icon/vectorIcon that references THIS app's OWN custom web resource
  // (by the solution publisher prefix) but does NOT declare it in webResources[] will render only on an
  // env that already has that web resource - on a fresh/other env it dangles (a broken icon). A DOWNLOADED
  // spec re-declares its OWN-prefix UNMANAGED image icon web resources automatically (download-model-app
  // collectSitemap + iconWebResources), so this normally fires only for a hand-authored spec (a rare
  // exception: an own-prefix MANAGED icon WR, which download can't recreate and so leaves undeclared). An
  // OOB/system reference (a different prefix, or a non-WebResources `/_imgs/...` path) is assumed present on
  // every env -> not flagged.
  const pubPrefix = (spec.solution && spec.solution.publisherPrefix) ? String(spec.solution.publisherPrefix).toLowerCase() : '';
  const checkPortableIconRef = (val, label) => {
    if (!val || !isPlatformIconRef(val)) return;
    const wrName = webResourceNameFromRef(val);
    if (!wrName || !pubPrefix) return;
    const lc = wrName.toLowerCase();
    if (lc.startsWith(pubPrefix + '_') && !webResourceNames.has(lc)) {
      warnings.push(tag(warnings, 'icon.web-resource-undeclared', null, `${label}: icon reference '${val}' points at a custom web resource ('${wrName}') that is NOT declared in webResources[] \u2014 it will render only on an environment that already has it (a rebuild into a fresh env shows a broken icon). Declare that web resource so the build recreates it; a downloaded spec does this automatically.`));
    }
  };
  (spec.appShell && spec.appShell.areas || []).forEach((a, ai) => {
    // Named by whatever the author wrote, so a mistaken `title` still identifies the node it is on.
    const nodeName = (n, i) => {
      const v = n && typeof n === 'object' ? (n.label || n.title) : '';
      return typeof v === 'string' && v.trim() ? `"${v}"` : `#${i + 1}`;
    };
    reportUnknownAppShellKeys(a, 'area', `sitemap area ${nodeName(a, ai)}`, errors);
    ((a && a.groups) || []).forEach((g, gi) => {
      reportUnknownAppShellKeys(g, 'group', `sitemap group ${nodeName(g, gi)} in area ${nodeName(a, ai)}`, errors);
      ((g && g.subAreas) || []).forEach((sa, si) => {
        reportUnknownAppShellKeys(sa, 'subArea', `sitemap subArea ${nodeName(sa, si)} in group ${nodeName(g, gi)}`, errors);
      });
    });
  });
  for (const a of each(errors, (spec.appShell && spec.appShell.areas) || [])) {
    checkIcon(a.icon, `sitemap area "${a.label || ''}"`);
    checkPortableIconRef(a.icon, `sitemap area "${a.label || ''}"`);
    checkPortableIconRef(a.vectorIcon, `sitemap area "${a.label || ''}"`);
    validateIconDescription(a.iconDescription, `sitemap area "${a.label || ''}"`, errors);
    for (const g of each(errors, a.groups || [])) {
      validateIconDescription(g && g.iconDescription, `sitemap group "${(g && g.label) || ''}"`, errors);
      for (const sa of each(errors, g.subAreas || [])) {
        const targets = ['entity', 'dashboard', 'url', 'page'].filter((k) => sa[k]);
        if (targets.length === 0) errors.push(`sitemap subArea "${sa.title || ''}" needs an entity, dashboard, url, or page`);
        else if (targets.length > 1) errors.push(`sitemap subArea "${sa.title || ''}" sets multiple targets (${targets.join(', ')}) \u2014 pick one`);
        // Case-insensitive: Dataverse logical names are lower-case while `schemaName` is cased
        // (`Account`), and a sitemap subarea's `entity` comes from the deployed sitemap XML as a
        // LOGICAL name. A downloaded spec therefore legitimately pairs `schemaName: "Account"` with
        // `entity: "account"`. Matches the chart check above, which already uses `entityByLower`.
        if (sa.entity && !badEntityRef(sa.entity, 'sitemap subArea') && !entityByLower.has(String(sa.entity).toLowerCase())) errors.push(tag(errors, 'subarea.table-unknown', ['entity'], `sitemap subArea references unknown entity '${sa.entity}'`));
        if (sa.dashboard && !dashNamesSet.has(sa.dashboard)) errors.push(tag(errors, 'subarea.dashboard-unknown', ['dashboard'], `sitemap subArea references unknown dashboard '${sa.dashboard}' (declare it in dashboards[])`));
        // A sitemap URL subarea is EITHER a real link OR a web-resource reference -
        // `$webresource:<name>` (what the Site Map Designer writes for a "custom page backed by an
        // HTML web resource") or the equivalent `/WebResources/<name>` path.
        //
        // A web-resource reference passes through AS-IS, exactly like a platform icon ref above,
        // and for the same reason recorded there: it is a live/OOB value a downloaded app carries,
        // and rejecting it broke the download->build round-trip on real apps. Requiring it to be
        // DECLARED would re-make that mistake in a new place - the referenced resource is often
        // managed or owned by another publisher, which download deliberately leaves as a bare
        // reference (it exists in the target env; re-creating a foreign prefix would hard-fail a
        // fresh build). Download still captures the CONTENT when it can safely do so, so an
        // own-prefix unmanaged page travels with the app.
        //
        // This does not weaken the http(s) guard, which exists to stop an ARBITRARY scheme
        // (`javascript:`, `file:`) becoming a nav entry in a shipped app. A web-resource reference
        // is not arbitrary: it names a resource inside Dataverse, not a script or a local file.
        if (sa.url && !webResourceNameFromRef(sa.url) && !isSafeHttpUrl(sa.url, parseUrl)) {
          errors.push(tag(errors, 'subarea.url-form', ['url'], `sitemap subArea "${sa.title || ''}" url must be an http(s) URL or a $webresource:<name> reference (got '${sa.url}')`));
        }
        // schemaVersion 2 references pages by stable KEY; legacy specs still reference by name.
        const pageRefSet = isV2 ? pageKeysSet : pageNamesSet;
        if (sa.page && !pageRefSet.has(sa.page)) errors.push(tag(errors, 'subarea.page-unknown', ['page'], `sitemap subArea references unknown page '${sa.page}' (declare it in pages[])`));
        checkIcon(sa.icon, `sitemap subArea "${sa.title || ''}"`);
        checkPortableIconRef(sa.icon, `sitemap subArea "${sa.title || ''}"`);
        checkPortableIconRef(sa.vectorIcon, `sitemap subArea "${sa.title || ''}"`);
        validateIconDescription(sa.iconDescription, `sitemap subArea "${sa.title || ''}"`, errors);
        // Don't SILENTLY drop an entity-subarea vectorIcon. A valid platform ref round-trips
        // (emitted by the build); a BARE token can't be emitted on an entity subarea (it breaks the
        // modern app-designer), so surface it as a warning at author time rather than a silent drop.
        if (sa.entity && sa.vectorIcon && !isPlatformIconRef(sa.vectorIcon)) {
          warnings.push(`sitemap subArea "${sa.title || ''}": vectorIcon '${sa.vectorIcon}' is a bare token \u2014 on an entity subarea a bare Fluent token breaks the app designer and is DROPPED from the sitemap. Use an SVG path (e.g. /WebResources/<pub>/icons/x.svg) or a $webresource:<name>.svg reference, or set entities[].vectorIcon (the table icon) for a custom nav glyph.`);
        }
        // `icon` on a subarea is the LEGACY RASTER slot; `vectorIcon` is the modern SVG one. Putting
        // an SVG in `icon` is accepted by Dataverse and then renders as a placeholder - which is the
        // first half of AB#6688906: the author sees a broken glyph, switches to `vectorIcon`, and is
        // then left with both attributes deployed because the SDK's sitemap reconcile MERGES the new
        // attribute list onto the deployed node instead of replacing it, so the dropped `Icon`
        // survives in the XML.
        //
        // Only the authoring half is fixable here, so only that is claimed. Declaring BOTH is left
        // legal on purpose - a raster `icon` alongside a vector `vectorIcon` is a legitimate
        // legacy-fallback pair, and the shipped smoke spec uses exactly that.
        if (typeof sa.icon === 'string' && /\.svg$/i.test(sa.icon.trim()) && !isPlatformIconRef(sa.icon)) {
          warnings.push(`sitemap subArea "${sa.title || ''}": icon '${sa.icon}' is an SVG, but 'icon' is the legacy RASTER slot \u2014 the modern navigation renders a placeholder for it. Use vectorIcon: "$webresource:${sa.icon.trim()}" instead. If this subarea was already deployed with the icon, note that dropping it from the spec does NOT currently remove the Icon attribute from the deployed sitemap (the reconcile merges attributes rather than replacing them), so clear it once in the sitemap.`);
        }
      }
    }
  }
  // MEMBERSHIP invariant: every generative page MUST appear as a sitemap subarea.
  // A model-driven app's membership IS sitemap presence - there is no hidden-but-navigable subarea.
  // A page that is only a navigatesTo target (no subarea) is NOT owned by the app's navigation: build
  // will create it, but download enumeration (membership = sitemap) and verify (membership check) will
  // both miss it, and the next build from a downloaded spec will then re-create it as a duplicate.
  // Enforced for specs that will be BUILT: deploy / plan / design. The `structural` profile is shape-
  // only (used by the eval harness and teardown / cleanup) and is explicitly excluded.
  if (isV2 && profile !== 'structural') {
    const sitemappedPageKeys = new Set();
    for (const a of (spec.appShell && spec.appShell.areas) || [])
      for (const g of a.groups || [])
        for (const sa of g.subAreas || []) if (sa && sa.page) sitemappedPageKeys.add(sa.page);
    for (const p of each(errors, spec.pages || [])) {
      // A page declared `placement: "form"` is shown inside a form (forms[].genPages), not in the navigation: its membership is the
      // form that embeds it, which validateFormPageEmbeds below requires - a form-only page that no form embeds is still an error, there.
      if (p && p.placement === 'form') continue;
      const key = p.key || p.name;
      if (!sitemappedPageKeys.has(key)) {
        errors.push(tag(errors, 'page.not-in-navigation', null, `page '${key}' is not placed in the sitemap \u2014 every page must be an appShell subarea (a page reached only by navigation is not owned by the app; add a subarea for it)`));
      }
    }
  }
  // Generative pages on forms (pages[].placement, forms[].genPages): the rules are engine/contract/form-page-embeds.js's, the one place the build's step
  // reads them from too. Shape-only (`structural`) validation reports them
  // as warnings, as it does the membership rule above, so a spec mid-edit can still be torn down or evaluated.
  if (spec.pages !== undefined || spec.forms !== undefined) {
    const embeds = validateFormPageEmbeds(spec);
    if (profile === 'structural') warnings.push(...embeds.errors, ...embeds.warnings);
    else { errors.push(...embeds.errors); warnings.push(...embeds.warnings); }
  }
  // Table (entity) icons - these set the table's OWN icon (what the modern app designer and app
  // nav render for the table). Unlike a sitemap subarea's `vectorIcon` (a free-form Fluent token),
  // a TABLE's icon must be a declared, buildable web resource: `vectorIcon` an SVG web resource
  // (Dataverse IconVectorName), `icon` a raster PNG/JPG/GIF/ICO web resource (IconMediumName). An
  // unresolvable value is exactly what leaves the designer's property pane stuck on a glimmer, so
  // this is a hard error, not a lint warning.
  for (const e of each(errors, spec.entities || [])) {
    const label = `entity ${e.schemaName || ''}`;
    if (e.vectorIcon) {
      const v = String(e.vectorIcon).toLowerCase();
      if (!webResourceNames.has(v)) errors.push(`${label}: vectorIcon '${e.vectorIcon}' is not a declared web resource (a table's vectorIcon must be an SVG web resource \u2014 declare it in webResources[])`);
      else if (!svgWebResourceNames.has(v)) errors.push(`${label}: vectorIcon '${e.vectorIcon}' must be an SVG web resource (type "svg")`);
    }
    if (e.icon) {
      const ic = String(e.icon).toLowerCase();
      if (!webResourceNames.has(ic)) errors.push(`${label}: icon '${e.icon}' is not a declared web resource`);
      else if (!rasterWebResourceNames.has(ic)) errors.push(`${label}: icon '${e.icon}' must be a raster image web resource (png/jpg/gif/ico); use vectorIcon for an SVG`);
    }
    validateIconDescription(e.iconDescription, label, errors);
  }
  // App tile icon (optional). When set it must be a declared IMAGE web resource so the app is
  // self-contained on export/import; when omitted, the build generates a default icon in-solution.
  if (spec.app && spec.app.icon) {
    const ai = String(spec.app.icon).toLowerCase();
    if (!webResourceNames.has(ai)) errors.push(tag(errors, null, ['/', 'app', 'icon'], `app.icon '${spec.app.icon}' is not a declared web resource`));
    else if (!imageWebResourceNames.has(ai)) errors.push(tag(errors, null, ['/', 'app', 'icon'], `app.icon '${spec.app.icon}' must be an image web resource (png/jpg/gif/svg/ico)`));
  }
  if (spec.sampleData !== undefined) {
    if (typeof spec.sampleData !== 'object' || spec.sampleData === null || Array.isArray(spec.sampleData)) {
      errors.push(tag(errors, null, ['/', 'sampleData'], 'sampleData must be an object keyed by entity schemaName'));
    } else {
      const lower = new Set([...entityNames].map((n) => n.toLowerCase()));
      for (const [k, v] of each(errors, Object.entries(spec.sampleData), ([, held]) => held)) {
        if (!lower.has(k.toLowerCase())) {
          errors.push(tag(errors, 'sample.table-unknown', ['/', 'sampleData', k], `sampleData references unknown entity '${k}'`));
        }
        if (!Array.isArray(v)) {
          errors.push(tag(errors, 'sample.rows-form', ['/', 'sampleData', k], `sampleData['${k}'] must be an array of records`));
          continue;
        }
        // Every row must be a real record object - rejected here, before anything deploys (validateSampleDataRows says why).
        validateSampleDataRows(k, v, errors);
        // #4: a Choice/MultiChoice sample value that is NOT a declared option label would pass resolveChoiceValue() unchanged and reach
        // Dataverse as a raw string (a 400 late in the build, or a silently wrong MultiChoice), so a typo like 'Urgnet' fails here, by the
        // token linter spec-lint's guardrail shares. Its index is built once per traversal on the stock plan copy, else once per row.
        const ent = lower.has(k.toLowerCase())
          ? (spec.entities || []).find((e) => String(e.schemaName).toLowerCase() === k.toLowerCase())
          : null;
        // The key a re-run finds these rows by, decided by the SAME sampleRowKey as the loader's chooseMatchOn (entity-provision.js), so this gate
        // refuses what the loader would, but before anything is deployed (two tickets both called 'Printer issue' used to stop a build halfway). On
        // RESOLVED values, as buildSeedGroup resolves them first: a label, its other-language alias and the option integer ('Open', 'Ouvert',
        // 100000000) are ONE key (#586 item 2); a row resolved alone, or on the stock plan copy with one resolver per traversal. Not decided while
        // any row is not a record (refused above): its finding would only name a row the maker must rewrite anyway. Routed by sampleRowKeyRoute: a
        // value repeated exactly in a single-column key is an error where the spec is built, and elsewhere only where 2.30.0 refused it; a whole key over several columns or on a lookup,
        // repeated, is an error where the spec is built and nothing where it is only read. No key at all is a warning in
        // every profile: the build decides by the table's own rows (features/tables/unkeyed-sample-rows.js). The rest - a value equal to another only to the
        // collation, a key column of mixed types, another text key's value equal only to the collation - could be added again on every re-run; a
        // release before built such specs, so the structural profile and read-only verification take them as warnings in the same words.
        const isRow = (r) => r && typeof r === 'object' && !Array.isArray(r);
        if (ent && !opts.deferSampleRowKeys && v.every(isRow)) {
          const { problem } = (stockCopy ? sampleRowKeyResolvedOnce : sampleRowKeyResolved)(ent, v, spec);
          if (problem) during(errors, `sample.key-${problem.kind}`, [v, problem.row], [[ent]], () => reportSampleRowKey({ entity: ent, table: k, rows: v, problem, errors, warnings, keyFindings: sampleDataKeyFindings, notLoaded: opts.sampleDataNotLoaded === true, resolved: () => sampleRowsResolved(ent, v, spec) }));
        }
        // A value no column of its type takes: like the keys, not asked of a run that has not yet decided whether it adds the rows.
        if (ent && v.length && !opts.deferSampleRowKeys) {
          during(errors, 'sample.value', null, [[ent]], () => require('./sample-row-values.js').reportSampleRowValues({ spec, entity: ent, table: k, rows: v, errors, warnings, refuse: sampleDataKeyFindings === errors, notLoaded: opts.sampleDataNotLoaded === true }));
        }
        const tokensOf = stockCopy ? choiceTokenChecker(spec, ent) : null;
        for (const rec of each(errors, v)) {
          for (const { field, token } of tokensOf ? tokensOf(rec) : invalidChoiceSampleTokens(spec, ent, rec)) {
            errors.push(tag(errors, 'sample.choice-unknown', [rec, field], `sampleData['${k}']: value '${token}' for choice column '${field}' is not a declared option label`, ent && [[ent]]));
          }
          if (!rec || typeof rec !== 'object') {
            continue;
          }
          // `_seedKey` is not a loader sentinel and never has been: only `$parent`, `$parents` and
          // `statusReason` are stripped before a record body is sent, so a `_seedKey` reaches
          // Dataverse as an attribute no table has. Rejected rather than silently stripped because
          // an author writing one is asking for dedupe/identity behavior that does not exist - the
          // real mechanism is a single-column alternate key, which `matchOn` resolves.
          if (Object.prototype.hasOwnProperty.call(rec, '_seedKey')) {
            errors.push(tag(errors, 'sample.seed-key', [rec, '_seedKey'], `sampleData['${k}']: '_seedKey' is not a supported sample-record key \u2014 it is sent to Dataverse as an unknown attribute. Declare a single-column alternate key on the table for identity/dedupe instead.`));
          }
          // #1: validate the parent bind(s) - one `$parent` (singular) and/or many `$parents` (a
          // junction row binding multiple sides). Each must name a known parent entity, carry a
          // non-empty match, have an existing OneToMany relationship, AND a match that resolves to
          // EXACTLY ONE parent sample record. Zero matches silently drops the bind (child created with
          // the lookup UNSET); more than one is ambiguous and the seeder would silently pick the first
          // (a mis-bind) - both fail loud here at lint time instead of shipping a wrong/half-linked row.
          if (rec.$parents !== undefined && !Array.isArray(rec.$parents)) {
            // A non-array $parents is silently ignored by the array-guarded map below but IS processed
            // by the seeder ([].concat(..., nonArray) keeps it as one element), so validation must
            // reject it rather than diverge from runtime.
            errors.push(tag(errors, 'sample.parents-form', [rec, '$parents'], `sampleData['${k}']: $parents must be an array of { entity, match } binds`));
          }
          const parentBinds = [].concat(
            rec.$parent !== undefined ? [{ p: rec.$parent, key: '$parent' }] : [],
            Array.isArray(rec.$parents) ? rec.$parents.map((pp) => ({ p: pp, key: '$parents' })) : []
          );
          for (const { p, key } of parentBinds) {
            if (!p || typeof p !== 'object' || Array.isArray(p) || !p.entity || !lower.has(String(p.entity).toLowerCase())) {
              errors.push(tag(errors, 'sample.parent-table-unknown', p && typeof p === 'object' ? [p, 'entity'] : [rec, key], `sampleData['${k}']: ${key}.entity '${p && p.entity}' is unknown`));
              continue;
            }
            if (!p.match || typeof p.match !== 'object' || Array.isArray(p.match) || !Object.keys(p.match).length) {
              errors.push(tag(errors, 'sample.parent-match-form', [p, 'match'], `sampleData['${k}']: ${key}.match must be a non-empty object`));
              continue;
            }
            if (!relationshipFor(spec, p.entity, k)) {
              errors.push(tag(errors, 'sample.parent-no-relationship', [p, 'entity'], `sampleData['${k}']: no OneToMany relationship from ${key} '${p.entity}' to '${k}'`, ent && [[ent]]));
              continue;
            }
            // Which relationship - an ambiguous pair, or a `lookup` naming none, is a build failure
            // partway through the sample-data phase. Catch it here instead. #544.
            const { error: relErr } = resolveParentRelationship(spec, p.entity, k, p.lookup);
            if (relErr) {
              errors.push(`sampleData['${k}']: ${key} ${relErr}`);
              continue;
            }
            // The match must resolve to EXACTLY ONE parent sample record.
            const pKey = Object.keys(spec.sampleData).find((kk) => kk.toLowerCase() === String(p.entity).toLowerCase());
            const parentRecs = (pKey && Array.isArray(spec.sampleData[pKey])) ? spec.sampleData[pKey] : [];
            const matchCount = parentRecs.filter((pr) => pr && typeof pr === 'object' && Object.entries(p.match).every(([mk, mv]) => {
              const rk = Object.keys(pr).find((x) => x.toLowerCase() === mk.toLowerCase());
              return rk !== undefined && pr[rk] === mv;
            })).length;
            if (matchCount === 0) {
              errors.push(tag(errors, 'sample.parent-row-unknown', [p, 'match'], `sampleData['${k}']: ${key}.match ${JSON.stringify(p.match)} matched no '${String(p.entity).toLowerCase()}' sample record \u2014 the lookup would be left unset`));
            } else if (matchCount > 1) {
              errors.push(tag(errors, 'sample.parent-row-several', [p, 'match'], `sampleData['${k}']: ${key}.match ${JSON.stringify(p.match)} is ambiguous \u2014 it matches ${matchCount} '${String(p.entity).toLowerCase()}' sample records; tighten the match to select exactly one`));
            }
          }
        }
        // A SELF-reference cycle among this entity's own rows. The seeder creates self-referencing
        // rows in waves (#544), so a row can point at an earlier one - but a cycle (including a row
        // that is its own parent) can never be created in any order. Detecting it here keeps the
        // build from halting partway through sample-data, after other data has already been written.
        const selfIdx = v.map((rec) => {
          if (!rec || typeof rec !== 'object') return [];
          const binds = [].concat(rec.$parent !== undefined ? [rec.$parent] : [], Array.isArray(rec.$parents) ? rec.$parents : []);
          return binds
            .filter((p) => p && typeof p === 'object' && p.match && typeof p.match === 'object' && String(p.entity || '').toLowerCase() === k.toLowerCase())
            .map((p) => v.findIndex((pr) => pr && typeof pr === 'object' && Object.entries(p.match).every(([mk, mv]) => {
              const rk = Object.keys(pr).find((x) => x.toLowerCase() === mk.toLowerCase());
              return rk !== undefined && pr[rk] === mv;
            })))
            .filter((i) => i >= 0);
        });
        if (selfIdx.some((s) => s.length)) {
          const settled = new Array(v.length).fill(false);
          let remaining = v.map((_, i) => i);
          for (;;) {
            const ready = remaining.filter((i) => selfIdx[i].every((p) => settled[p]));
            if (!ready.length) break;
            for (const i of ready) settled[i] = true;
            const readySet = new Set(ready);
            remaining = remaining.filter((i) => !readySet.has(i));
          }
          if (remaining.length) {
            // `remaining` holds the rows below a circle as well: followed from parent to unsettled parent, a row comes back to one that is in it.
            const above = (i) => selfIdx[i].find((p) => !settled[p]);
            const met = new Set();
            let inCircle = remaining[0];
            while (!met.has(inCircle)) { met.add(inCircle); inCircle = above(inCircle); }
            errors.push(tag(errors, 'sample.parent-cycle', [v, inCircle], `sampleData['${k}']: $parent cycle among its own rows (record index ${remaining.join(', ')}) \u2014 a row cannot be created before its parent. Break the cycle, or set the lookup after the build.`, [[v, above(inCircle)]]));
          }
        }
      }
    }
  }
  // ai block (optional) - validates appFeatures flags and summaries table references.
  if (spec.ai !== undefined) {
    if (!spec.ai || typeof spec.ai !== 'object' || Array.isArray(spec.ai)) {
      errors.push('ai must be an object');
    } else {
      const AI_FEATURE_KEYS_LIST = [...AI_FEATURE_KEYS].join(', ');
      if (spec.ai.appFeatures !== undefined) {
        if (!spec.ai.appFeatures || typeof spec.ai.appFeatures !== 'object' || Array.isArray(spec.ai.appFeatures)) {
          errors.push(tag(errors, null, ['/', 'ai', 'appFeatures'], 'ai.appFeatures must be an object'));
        } else {
          for (const [k, v] of Object.entries(spec.ai.appFeatures)) {
            if (!AI_FEATURE_KEYS.has(k)) errors.push(tag(errors, null, ['/', 'ai', 'appFeatures', k], `ai.appFeatures: unknown key '${k}' (allowed: ${AI_FEATURE_KEYS_LIST})`));
            // These map to NUMERIC Dataverse app settings, not booleans: `true`/`false` are the
            // ergonomic spellings of each setting's On/Off value (see AI_SETTING_CODEC), but every one
            // of them is a tri-state, and a boolean-only contract made the third state - notably `0`,
            // the platform default for most - inexpressible (ADO 6560699).
            // Accept a boolean or a non-negative integer; reject anything else (a string like '2'
            // would silently bypass the range check downstream).
            //
            // The upper bound MIRRORS the SDK's internal `MAX_SETTING_VALUE` (bundled, not exported). The SDK THROWS
            // an InvalidArgumentError for an out-of-range value, so without this bound a spec would
            // validate cleanly and then abort the build half-applied - validation must reject it up
            // front, where the maker gets a message naming the field. `isSafeInteger` (not
            // `isInteger`) because beyond 2^53 an "integer" double no longer round-trips.
            if (typeof v !== 'boolean' && !(typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= AI_FEATURE_MAX_VALUE)) {
              // The example names THIS setting's platform default: it is 0 for most, but 1 (Auto) for
              // nlChart, where 0 means Off.
              const platformDefault = AI_SETTING_CODEC[k] ? AI_SETTING_CODEC[k].platformDefault : '0';
              errors.push(tag(errors, 'ai.feature-value', ['/', 'ai', 'appFeatures', k], `ai.appFeatures.${k}: must be a boolean or an integer between 0 and ${AI_FEATURE_MAX_VALUE} (e.g. true, false, or ${platformDefault} to leave it to the platform default)`));
            }
          }
        }
      }
      if (spec.ai.summaries !== undefined) {
        if (!spec.ai.summaries || typeof spec.ai.summaries !== 'object' || Array.isArray(spec.ai.summaries)) {
          errors.push(tag(errors, null, ['/', 'ai', 'summaries'], 'ai.summaries must be an object'));
        } else {
          if (spec.ai.summaries.default !== undefined && !['auto', 'off'].includes(spec.ai.summaries.default)) {
            errors.push(tag(errors, null, ['/', 'ai', 'summaries', 'default'], `ai.summaries.default must be 'auto' or 'off'`));
          }
          if (spec.ai.summaries.tables !== undefined) {
            if (!spec.ai.summaries.tables || typeof spec.ai.summaries.tables !== 'object' || Array.isArray(spec.ai.summaries.tables)) {
              errors.push(tag(errors, null, ['/', 'ai', 'summaries', 'tables'], 'ai.summaries.tables must be an object'));
            } else {
              for (const [k, v] of each(errors, Object.entries(spec.ai.summaries.tables), ([, held]) => held)) {
                const ent = entityByLower.get(k.toLowerCase());
                if (!ent) {
                  errors.push(`ai.summaries.tables: unknown table '${k}'`);
                  continue;
                }
                if (!v || typeof v !== 'object' || Array.isArray(v)) {
                  errors.push(`ai.summaries.tables['${k}']: must be an object`);
                  continue;
                }
                if (v.enabled !== undefined && typeof v.enabled !== 'boolean') errors.push(`ai.summaries.tables['${k}'].enabled: must be a boolean`);
                if (v.instruction !== undefined && typeof v.instruction !== 'string') errors.push(`ai.summaries.tables['${k}'].instruction: must be a string`);
                if (v.columns !== undefined) {
                  if (!Array.isArray(v.columns)) {
                    errors.push(`ai.summaries.tables['${k}'].columns: must be an array`);
                  } else {
                    const entCols = new Set([
                      ...(ent.columns || []).map((c) => c.schemaName.toLowerCase()),
                      ...(ent.primaryAttribute && ent.primaryAttribute.schemaName ? [ent.primaryAttribute.schemaName.toLowerCase()] : []),
                    ]);
                    for (const c of each(errors, v.columns)) {
                      if (typeof c !== 'string') {
                        errors.push(tag(errors, 'ai.summary-column-form', null, `ai.summaries.tables['${k}'].columns: each entry must be a string`));
                      } else if (!entCols.has(c.toLowerCase())) {
                        errors.push(tag(errors, 'ai.summary-column-unknown', null, `ai.summaries.tables['${k}'].columns: unknown column '${c}'`));
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  // Page design contract (optional, v2 only). Shape-only in this plan; the token->Fluent mapping
  // and generated-page validation land in the Pages plan. Reject unknown keys so typos fail early.
  // Gated on isV2 so a hand-authored legacy spec is not rejected for a v2-only field.
  if (isV2 && spec.design !== undefined) {
    if (typeof spec.design !== 'object' || spec.design === null || Array.isArray(spec.design)) {
      errors.push(tag(errors, null, ['/', 'design'], 'design must be an object'));
    } else {
      const allowed = new Set(['accentColor', 'density', 'cornerRadius', 'darkMode', 'layout', 'style']);
      for (const k of Object.keys(spec.design)) if (!allowed.has(k)) errors.push(tag(errors, 'design.key-unknown', ['/', 'design', k], `design: unknown key '${k}' (allowed: ${[...allowed].join(', ')})`));
      // `style` is the maker's own look in words (a screenshot read into colors and fonts, a website to match, a description), which the page plan
      // carries as a `Maker-requested:` styling line that wins over the default look (features/pages/page-plan.js designPreferences). Text, or it says nothing.
      if (spec.design.style !== undefined && (typeof spec.design.style !== 'string' || !spec.design.style.trim())) errors.push(tag(errors, 'design.style', ['/', 'design', 'style'], 'design.style must be a non-empty string: the look the maker asked for, in words'));
    }
  }
  // Security personas (optional; additive - validated on v1 and v2 specs). Each persona authors ONE
  // security role (role name = persona) whose privilege set is the UNION of the entity access every
  // one of its jobs-to-be-done declares (the SDK unions them, max scope wins per entity+access). The
  // planner DECLARES the access each job needs - the engine never infers it - so this validator only
  // checks the declared SHAPE: valid Dataverse access/scope tokens and well-formed GUIDs. Two guards
  // are intentionally deferred to apply time because they need live entity metadata the lint pass does
  // not have: (1) whether an entity actually supports a requested access, and (2) the SDK's shared-
  // privilege rule (entities that alias to the same prv* must request one scope). Those surface as a
  // clean BuildHalt from the security phase, not here. Entity NAMES are likewise resolved against live
  // metadata by the SDK (a persona legitimately grants access to standard tables like `account` that
  // this spec does not author), so we validate only that `entity` is a non-empty string.
  if (spec.personas !== undefined) {
    if (!Array.isArray(spec.personas)) {
      errors.push('personas must be an array');
    } else {
      const personaNames = new Set();
      // Reject unknown keys so a typo fails loudly at author time instead of silently taking a default.
      // WHY this matters for security: `appAcces:false` (typo) would leave the REAL `appAccess` absent ->
      // defaulting to true -> the persona wrongly gets app-module read + the app association. Same pattern
      // the `design` block uses. Allowlists mirror the vendored SDK's PersonaRoleSpec/JobToBeDone/
      // EntityPrivilege shapes exactly.
      const PERSONA_KEYS = new Set(['persona', 'jobs', 'additionalPrivileges', 'appAccess', 'businessUnitId', 'assignTo', 'excludes']);
      const JOB_KEYS = new Set(['name', 'description', 'privileges', 'surfaces']);
      const PRIVILEGE_KEYS = new Set(['entity', 'access', 'scope']);
      const rejectUnknown = (obj, allowed, ctx) => {
        for (const k of Object.keys(obj)) if (!allowed.has(k)) errors.push(`${ctx}: unknown key '${k}' (allowed: ${[...allowed].join(', ')})`);
      };
      // Validate a persona/JTBD EntityPrivilege[] (shape + enum only - see the deferral note above).
      const validatePrivileges = (privs, ctx, { allowEmpty = false } = {}) => {
        if (privs === undefined) {
          if (!allowEmpty) errors.push(`${ctx}: privileges[] is required`);
          return;
        }
        if (!Array.isArray(privs) || (!allowEmpty && !privs.length)) {
          errors.push(`${ctx}: privileges must be a non-empty array`);
          return;
        }
        for (const pr of privs) {
          if (!pr || typeof pr !== 'object' || Array.isArray(pr)) { errors.push(`${ctx}: each privilege must be an object`); continue; }
          rejectUnknown(pr, PRIVILEGE_KEYS, `${ctx}: privilege`);
          if (!pr.entity || typeof pr.entity !== 'string') errors.push(`${ctx}: privilege.entity (a table logical name) is required`); else if (!GRANT_TABLE_RE.test(pr.entity.trim().toLowerCase())) grantTableFindings.push(`${ctx}: privilege.entity '${pr.entity}' is not a table logical name (a letter, then letters, digits or underscores)`);
          if (!Array.isArray(pr.access) || !pr.access.length) {
            errors.push(`${ctx}: privilege on '${pr.entity || '?'}' needs a non-empty access[]`);
          } else {
            for (const a of pr.access) if (!ACCESS_LEVELS.has(a)) errors.push(`${ctx}: unknown access '${a}' on '${pr.entity}' (valid: ${[...ACCESS_LEVELS].join(', ')})`);
          }
          if (pr.scope !== undefined && !PRIVILEGE_SCOPES.has(pr.scope)) errors.push(`${ctx}: unknown scope '${pr.scope}' on '${pr.entity}' (valid: ${[...PRIVILEGE_SCOPES].join(', ')})`);
        }
      };
      for (const p of each(errors, spec.personas)) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push('personas[]: each persona must be an object'); continue; }
        rejectUnknown(p, PERSONA_KEYS, 'persona');
        // The SDK TRIMS the role name before its (name, business-unit) lookup, so validate + dedup on the
        // TRIMMED name - otherwise "Agent" and " Agent " pass as distinct here but collapse onto one role
        // (the second silently REPLACES the first's privileges), and teardown/verify would query the wrong
        // (untrimmed) name and miss the role.
        const pname = typeof p.persona === 'string' ? p.persona.trim() : p.persona;
        if (!pname || typeof pname !== 'string') {
          errors.push('persona: persona (the role name) is required and cannot be blank/whitespace-only');
        } else {
          const key = pname.toLowerCase();
          if (personaNames.has(key)) errors.push(`persona "${pname}": duplicate persona name (each persona authors one role \u2014 names must be unique after trimming)`);
          personaNames.add(key);
        }
        const label = pname || '?';
        if (p.appAccess !== undefined && typeof p.appAccess !== 'boolean') errors.push(`persona "${label}": appAccess must be a boolean`);
        // excludes[]: what this persona deliberately does NOT do in this app (#583). An app's scope is
        // defined as much by what it leaves out as by what it includes, and the exclusions are what let a
        // reviewer tell two apps over the same tables apart. Purely DOCUMENTARY - like jobs[].surfaces it
        // is rendered into the design doc and never applied to Dataverse. `personaRoleSpecFor` projects
        // explicit fields only, so this can never reach the SDK and be silently discarded there.
        if (p.excludes !== undefined) {
          if (!Array.isArray(p.excludes)) errors.push(`persona "${label}": excludes must be an array of strings`);
          else for (const x of p.excludes) if (typeof x !== 'string' || !x.trim()) errors.push(`persona "${label}": each excludes[] entry must be a non-empty string`);
        }
        if (p.businessUnitId !== undefined && (typeof p.businessUnitId !== 'string' || !FORM_GUID_RE.test(p.businessUnitId))) errors.push(tag(errors, 'persona.business-unit', ['businessUnitId'], `persona "${label}": businessUnitId must be a GUID`));
        if (!Array.isArray(p.jobs) || !p.jobs.length) {
          errors.push(tag(errors, 'persona.jobs-missing', ['jobs'], `persona "${label}": at least one job (jobs[]) is required`));
        } else {
          for (const j of each(errors, p.jobs)) {
            if (!j || typeof j !== 'object' || Array.isArray(j)) { errors.push(`persona "${label}": each job must be an object`); continue; }
            rejectUnknown(j, JOB_KEYS, `persona "${label}" job`);
            if (!j.name || typeof j.name !== 'string') errors.push(`persona "${label}": a job is missing name`);
            // surfaces[]: the view/form/page names (or page keys) that let this persona DO the job.
            // Purely documentary - it drives the design doc's traceability table and the "job with no
            // surface" lint warning, and is never applied to Dataverse. Shape-only validation, because
            // a surface may legitimately name an artifact this spec doesn't author (a stock view).
            if (j.surfaces !== undefined) {
              if (!Array.isArray(j.surfaces)) errors.push(`persona "${label}" job "${j.name || '?'}": surfaces must be an array of strings`);
              else for (const s of j.surfaces) if (typeof s !== 'string' || !s.trim()) errors.push(`persona "${label}" job "${j.name || '?'}": each surfaces[] entry must be a non-empty string`);
            }
            validatePrivileges(j.privileges, `persona "${label}" job "${(j && j.name) || '?'}"`);
          }
        }
        if (p.additionalPrivileges !== undefined) validatePrivileges(p.additionalPrivileges, `persona "${label}" additionalPrivileges`, { allowEmpty: true });
        // assignTo (optional, grant-only). Team/user ids are Dataverse GUIDs - validate the shape so a
        // typo'd id fails at author time rather than as an opaque SDK GUID-normalization error on apply.
        if (p.assignTo !== undefined) {
          if (typeof p.assignTo !== 'object' || p.assignTo === null || Array.isArray(p.assignTo)) {
            errors.push(`persona "${label}": assignTo must be an object with teams[]/users[]`);
          } else {
            for (const k of Object.keys(p.assignTo)) if (k !== 'teams' && k !== 'users') errors.push(`persona "${label}": assignTo unknown key '${k}' (allowed: teams, users)`);
            for (const k of ['teams', 'users']) {
              if (p.assignTo[k] === undefined) continue;
              if (!Array.isArray(p.assignTo[k])) { errors.push(`persona "${label}": assignTo.${k} must be an array of GUIDs`); continue; }
              for (const id of p.assignTo[k]) if (typeof id !== 'string' || !FORM_GUID_RE.test(id)) errors.push(`persona "${label}": assignTo.${k} contains a non-GUID value`);
            }
          }
        }
      }
    }
  }
  // Lookup + alternate-key labels may be localized too (AB#6686428). Validated in one pass here
  // rather than inside the entities loop, because relationships[] is a top-level block and an
  // entity's alternateKeys[] have no other label check.
  eachOf(errors, spec.relationships || [], (r, i) => {
    if (r && r.lookup) validateLabel(r.lookup.displayName, `relationships[${i}] (${r.lookup.schemaName || '?'}): lookup.displayName`, errors, { warnings, baseLanguageCode: spec.languageCode });
  });
  // Structural is teardown: an already-built colliding spec must still tear down. Read-only verify
  // passes relationshipCollisions: 'warn' so a spec built before this check can still be verified;
  // the endpoint-aware checks then name whatever holds the name. Every other profile refuses,
  // because the second create would be swallowed as "already exists" and never materialize.
  if (profile !== 'structural') {
    const prefix = spec.solution && spec.solution.publisherPrefix;
    for (const hit of relationshipNameCollisions(spec.relationships, prefix)) {
      const msg = relationshipCollisionMessage(spec.relationships, hit);
      if (opts.relationshipCollisions === 'warn') warnings.push(tag(warnings, null, ['/', 'relationships', hit.second], msg));
      else errors.push(tag(errors, null, ['/', 'relationships', hit.second], msg));
    }
  }
  for (const e of spec.entities || []) {
    eachOf(errors, e && Array.isArray(e.alternateKeys) ? e.alternateKeys : [], (k, i) => {
      if (k) validateLabel(k.displayName, `entity ${e.schemaName}: alternateKeys[${i}] displayName`, errors, { warnings, baseLanguageCode: spec.languageCode });
    });
  }
  validateRoleGrants(spec, errors, grantTableFindings);
  return { ok: errors.length === 0, errors, warnings };
}

// String(x), except that a value String() cannot convert (a parsed `{"toString": 1}` is valid JSON and makes it throw) is described
// instead: the answer for every other value stays what String() gave. Declared here, below the validator, so the lines above keep
// the numbers the recorded crash reports quote (scripts/tests/golden/crash-stderr-of-commands.json).
function specText(x) {
  try { return String(x); } catch { return describeSpecValue(x); }
}

// Slugify a page name into a stable key candidate: lowercase, non-alphanumerics -> '-', trimmed.
//   "Sales Overview"  -> "sales-overview"
//   "KPI / Analytics" -> "kpi-analytics"
function slugify(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
}

// The canonical role name for a persona: the TRIMMED `persona` string. The vendored SDK trims the name
// before its (name, business-unit) role lookup/create, so every plugin site that identifies the role -
// the create mapper (personaRoleSpecFor), teardown, and verify - MUST use this same trimmed form or they
// will disagree on the role's identity (create "Agent" but tear down / verify " Agent ").
function canonicalPersonaName(persona) {
  const n = persona && persona.persona;
  return typeof n === 'string' ? n.trim() : n;
}

// `roleGrants[]` - ADD privileges for a table to a security role this spec did NOT author. AB#6686429.
//
// WHY a separate block rather than another persona. `personas[]` OWNS its role: the SDK writes it with
// `ReplacePrivilegesRole`, which CONVERGES the role onto exactly the declared set - every privilege not
// in the spec is REMOVED. That is the right semantics for a role the spec created, and the wrong one for
// a role that already exists: pointing a persona at "Contoso PM - Project Manager" to add one table's
// privileges would silently strip every OTHER privilege that role held. `roleGrants[]` therefore compiles
// to `AddPrivilegesRole` (`sdk.addEntityPrivilegesToRole`), which is purely ADDITIVE - it never removes.
//
// The consequence the author must understand, and which the docs state: a roleGrant cannot REVOKE. To
// take a privilege away, edit the role in Maker. Dropping the entry from the spec leaves the grant in
// place; that is deliberate (a grant-only surface cannot know whether it put the privilege there) and it
// is what makes teardown safe - see sdk-teardown.js, which deletes only SDK-marked persona roles.
//
// Depth is honoured, not fixed: the SDK maps scope -> Depth with the SAME table this plugin uses
// ({ user: Basic, businessUnit: Local, parentChild: Deep, organization: Global } - verified against the
// vendored bundle), so a declared `scope` reaches Dataverse intact.
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/addprivilegesrole
const ROLE_GRANT_KEYS = new Set(['role', 'roleId', 'businessUnitId', 'privileges', 'description']);

// How every roleGrants[] message names its entry: `roleGrants[1] (role "Viewer")`, `roleGrants[0] (roleId <guid>)`, or `roleGrants[2]`.
// `i` is the entry's index in the spec's roleGrants[] as written.
function roleGrantEntryLabel(g, i) {
  const roleName = typeof g.role === 'string' ? g.role.trim() : g.role;
  return `roleGrants[${i}]${roleName ? ` (role "${roleName}")` : g.roleId ? ` (roleId ${g.roleId})` : ''}`;
}

// The ONE check of which role a roleGrants[] entry names: exactly one of `role` (an existing role's display name) and `roleId` (its
// GUID). Answers the gate's messages, [] for an entry that names one role. validateRoleGrants (the gate a build and lint-app-spec.js
// run) reports them, and the design document repeats them word for word (engine/contract/app-access.js roleGrantRefusals -> engine/features/app/spec-doc.js and
// the warnings of write-app-spec-doc.js), which used to show an entry with both as a grant the build would make.
function roleGrantIdentityErrors(g, label) {
  const describeValue = (v) => { try { return JSON.stringify(v); } catch { return Object.prototype.toString.call(v); } };
  const errors = [];
  const roleName = typeof g.role === 'string' ? g.role.trim() : g.role;
  // Exactly one identity. Accepting both would let them disagree, and the apply path can only follow
  // one - resolving the id and ignoring a mismatched name would grant on a role the author did not name.
  const hasName = g.role !== undefined;
  const hasId = g.roleId !== undefined;
  if (hasName && hasId) {
    errors.push(`${label}: set either 'role' (the existing role's display name) or 'roleId' (its GUID), not both \u2014 they can disagree and only one can be honoured`);
  } else if (!hasName && !hasId) {
    errors.push(`${label}: name the existing role to extend \u2014 set 'role' (display name) or 'roleId' (GUID)`);
  }
  if (hasName && (typeof roleName !== 'string' || !roleName)) {
    errors.push(`${label}: role must be the non-empty display name of an EXISTING security role (got ${describeValue(g.role)})`);
  }
  if (hasId && (typeof g.roleId !== 'string' || !FORM_GUID_RE.test(g.roleId))) {
    errors.push(`${label}: roleId must be a GUID (got ${describeValue(g.roleId)})`);
  }
  return errors;
}

function validateRoleGrants(spec, errors, grantTableFindings) {
  const grants = spec && spec.roleGrants;
  if (grants === undefined) return;
  if (!Array.isArray(grants)) {
    errors.push(tag(errors, null, ['/', 'roleGrants'], 'roleGrants must be an array of { role | roleId, privileges[] } entries'));
    return;
  }
  // A role's identity is (trimmed+folded NAME, business unit) - the same key the SDK uses. Two roles
  // may legitimately share a name in different business units, so the BU must be part of the key or
  // that valid pair is rejected; an absent BU means "the org root", which is one specific BU.
  //
  // The BU half is a TEXTUAL comparison, and cannot be otherwise here: the root business unit's GUID
  // is an environment fact, and nothing in this file may read the environment. So an implicit root
  // (`businessUnitId` absent -> "root") and an EXPLICIT root (`businessUnitId` set to the root's
  // GUID) key differently even though they name one business unit, and an overlap spanning that pair
  // is invisible to this check. It is caught at apply time on the RESOLVED role id, which is the
  // identity that actually matters - and since the apply path resolves and guards every grant before
  // writing any of them, nothing is granted before it halts.
  const personaKey = (name, businessUnitId) => `${String(name || '').trim().toLowerCase()}@${String(businessUnitId || 'root').trim().toLowerCase()}`;
  const personaNames = new Set(
    (Array.isArray(spec.personas) ? spec.personas : [])
      .filter((p) => p && typeof canonicalPersonaName(p) === 'string' && canonicalPersonaName(p).trim())
      .map((p) => personaKey(canonicalPersonaName(p), p.businessUnitId)),
  );
  const seenTargets = new Set();
  eachOf(errors, grants, (g, i) => {
    if (!g || typeof g !== 'object' || Array.isArray(g)) { errors.push(`roleGrants[${i}]: each entry must be an object`); return; }
    for (const k of Object.keys(g)) {
      if (!ROLE_GRANT_KEYS.has(k)) errors.push(`roleGrants[${i}]: unknown key '${k}' (allowed: ${[...ROLE_GRANT_KEYS].join(', ')})`);
    }
    const roleName = typeof g.role === 'string' ? g.role.trim() : g.role;
    const label = roleGrantEntryLabel(g, i);
    errors.push(...roleGrantIdentityErrors(g, label));
    const hasId = g.roleId !== undefined;
    if (g.businessUnitId !== undefined && (typeof g.businessUnitId !== 'string' || !FORM_GUID_RE.test(g.businessUnitId))) {
      errors.push(`${label}: businessUnitId must be a GUID`);
    }
    // A name lookup is scoped to a business unit; an id already IS the identity, so a BU alongside it is
    // dead configuration that reads as if it constrains the lookup. Reject rather than ignore.
    if (hasId && g.businessUnitId !== undefined) {
      errors.push(`${label}: businessUnitId only scopes a lookup by 'role' name \u2014 remove it, or target the role by name instead of roleId`);
    }
    validateDescription(g.description, label, errors);
    // Extending a role this SAME spec authors is self-defeating: the security phase runs personas first
    // and `ReplacePrivilegesRole` converges that role onto the persona's declared set, so the grant would
    // be added, then removed on the next build's persona pass, then re-added - churn that reads as an
    // intermittent access bug. Declare the privileges on the persona's job instead, where they converge.
    //
    // This is a NAME check only, and cannot be otherwise: a persona role is identified by (name, BU) and
    // does not exist yet at lint time, so a `roleId` pinned at the same role is invisible here. The apply
    // path therefore re-checks on the RESOLVED role id, which is the identity that actually matters.
    if (roleName && personaNames.has(personaKey(roleName, g.businessUnitId))) {
      errors.push(`${label}: '${roleName}' is a persona in this spec, whose role the build CONVERGES (privileges not declared on the persona are removed) \u2014 declare these privileges on that persona's job instead of as a roleGrant`);
    }
    if (roleName || g.roleId) {
      // One grant per role. Two grants on the same role are not additive-safe to validate: the SDK
      // detects the "entities sharing one Dataverse privilege must request one depth" conflict only
      // WITHIN a single call, so splitting a role's privileges across entries would let a conflicting
      // pair through to two separate writes, where the second silently wins.
      //
      // Keyed on (name, BU) rather than name alone, because a role is identified by BOTH: two roles
      // legitimately share a name in different business units, and rejecting that pair was wrong.
      // A `roleId` keys on itself. A name and an id can still ALIAS the same role, which no static
      // check can see - the apply path catches that on the resolved id.
      const key = g.roleId ? `id:${String(g.roleId).trim().toLowerCase()}` : `name:${personaKey(roleName, g.businessUnitId)}`;
      if (seenTargets.has(key)) errors.push(tag(errors, 'role-grant.repeated', [g], `${label}: duplicate roleGrant for the same role \u2014 merge the privileges into one entry (two entries can request conflicting depths for one shared Dataverse privilege, and the later write would silently win)`));
      seenTargets.add(key);
    }
    // Privilege shape: identical to a persona's, and validated the same way - enum-only here, because
    // whether a table actually EXPOSES an access, and the shared-privilege depth rule, both need live
    // metadata. Those surface as a BuildHalt from the security phase.
    if (!Array.isArray(g.privileges) || !g.privileges.length) {
      errors.push(`${label}: privileges must be a non-empty array \u2014 a roleGrant with nothing to grant is a no-op the SDK rejects`);
      return;
    }
    for (const pr of g.privileges) {
      if (!pr || typeof pr !== 'object' || Array.isArray(pr)) { errors.push(`${label}: each privilege must be an object`); continue; }
      for (const k of Object.keys(pr)) if (k !== 'entity' && k !== 'access' && k !== 'scope') errors.push(`${label}: privilege unknown key '${k}' (allowed: entity, access, scope)`);
      if (!pr.entity || typeof pr.entity !== 'string') errors.push(`${label}: privilege.entity (a table logical name) is required`); else if (!GRANT_TABLE_RE.test(pr.entity.trim().toLowerCase())) grantTableFindings.push(`${label}: privilege.entity '${pr.entity}' is not a table logical name (a letter, then letters, digits or underscores)`);
      if (!Array.isArray(pr.access) || !pr.access.length) {
        errors.push(`${label}: privilege on '${pr.entity || '?'}' needs a non-empty access[]`);
      } else {
        for (const a of pr.access) if (!ACCESS_LEVELS.has(a)) errors.push(`${label}: unknown access '${a}' on '${pr.entity}' (valid: ${[...ACCESS_LEVELS].join(', ')})`);
      }
      if (pr.scope !== undefined && !PRIVILEGE_SCOPES.has(pr.scope)) errors.push(`${label}: unknown scope '${pr.scope}' on '${pr.entity}' (valid: ${[...PRIVILEGE_SCOPES].join(', ')})`);
    }
  });
}

// Upgrade a legacy App Spec to schemaVersion 2 in one pure pass (no I/O; returns a deep copy):
//   - mint a stable, unique `key` per page (slug of name, de-duplicated with a -N suffix)
//   - wrap a legacy top-level `codeFile` into `source: { kind: 'tsx', codeFile }`
//   - rewrite name-based references (appShell page subareas + navigatesTo.targetKey) to keys
// Idempotent: a spec already at schemaVersion >= 2 is returned as-is. Runs on load before validate,
// so downstream code only ever sees the v2 shape. See docs/app-builder-design.md section 7.3.
//
// Two-pass design: pass 1 mints ALL keys first so nameToKey is fully populated before any
// rewrite. A single rewrite pass (pass 2) then replaces every name-ref exactly once, preventing
// the double-rewrite bug that occurred when a minted key collided with another page's name
// (e.g. pages "Detail" -> key "detail" and "detail" -> key "detail-2": the old two-pass code
// would rewrite a "Detail" name-ref to "detail" in pass 1, then re-apply nameToKey in pass 2
// and wrongly map "detail" (now a key, but also the name of the second page) to "detail-2").
function migrateAppSpec(spec) {
  if (!spec || typeof spec !== 'object' || (spec.schemaVersion || 0) >= 2) return spec;
  const out = JSON.parse(JSON.stringify(spec));
  out.schemaVersion = 2;
  const nameToKey = new Map();
  const used = new Set();
  // Migration runs BEFORE validateAppSpec at every CLI entry point (build/preview/verify/teardown
  // all migrate the file they just read, then validate), so a malformed collection reached these
  // loops and threw a raw TypeError before the gate that is supposed to report it ever ran. Iterate
  // defensively - but do NOT rewrite the value, or validateAppSpec would see a repaired spec and
  // report nothing. The shape error stays for the gate to find.
  const arr = (v) => (Array.isArray(v) ? v : []);
  // A key the author actually wrote AND that is usable as an identifier. A present-but-malformed
  // `key` (42, null, "", "   ") is deliberately NOT usable: it is neither reserved nor used to
  // resolve a reference, but it is still preserved on the page (see pass 1) so validateAppSpec
  // reports the author's real mistake instead of this pass papering over it.
  const usableKey = (p) => (typeof p.key === 'string' && p.key.trim() ? p.key : '');
  const authoredKeys = new Set();
  // Pass 0: RESERVE every hand-authored key before minting anything.
  //
  // A spec can declare `schemaVersion: 2` on each PAGE - with hand-authored stable keys and
  // key-based `navigatesTo`/appShell refs - while omitting the TOP-LEVEL `schemaVersion`, which is
  // precisely what routes it here. Minting `slugify(name)` over an authored key silently re-keys
  // the page, and because the refs hold KEYS (not names) pass 2 never rewrites them, so every
  // reference dangles and validation reports one "not a known page key" / "unknown page" error per
  // page - none of them naming the real cause. Reserving first also stops a key minted for an
  // earlier page from stealing a key that a later page authored. See #545.
  for (const p of arr(out.pages)) {
    if (!p || typeof p !== 'object') continue;
    const k = usableKey(p);
    if (k) { used.add(k); authoredKeys.add(k); }
  }
  // Pass 1: mint keys for KEYLESS pages only, and wrap legacy codeFile->source. nameToKey is fully
  // populated after this loop so the rewrite pass below needs only a single scan (no forward-ref gaps).
  for (const p of arr(out.pages)) {
    if (!p || typeof p !== 'object') continue;
    // An authored key is kept verbatim - including a malformed one. validateAppSpec then reports it
    // by name ("key 'X' has an invalid key grammar", or "needs a stable key" for a non-string),
    // which the author can act on; replacing it with a slug here would either resurrect the
    // dangling-reference failure above or silently repair a typo the author needs to see. A key is
    // minted ONLY when the page carries no `key` property at all.
    let key = usableKey(p);
    if (!key) {
      const declared = Object.prototype.hasOwnProperty.call(p, 'key') && p.key !== undefined;
      if (declared) {
        key = p.key; // present but malformed - hand it to validation unchanged
      } else {
        key = slugify(p.name);
        let n = 1;
        while (used.has(key)) { n += 1; key = `${slugify(p.name)}-${n}`; }
        used.add(key);
      }
    }
    p.key = key;
    // Only a usable key can stand in for this page in a reference. Registering a malformed one
    // would rewrite a legacy name-ref to `42` or `""` and bury the real error under a second one.
    if (typeof key === 'string' && key.trim()) nameToKey.set(p.name, key);
    if (!p.source && typeof p.codeFile === 'string') { p.source = { kind: 'tsx', codeFile: p.codeFile }; delete p.codeFile; }
  }
  // Pass 2: rewrite name-refs to keys exactly once. Because nameToKey is complete, forward refs
  // (a page referencing a later-declared page) resolve correctly without a repeated second pass.
  //
  // An exact AUTHORED-key match wins over a name match. Once authored keys survive migration
  // (pass 0), a reference can legitimately already BE a key - and a spec may contain a page whose
  // authored key equals a DIFFERENT page's name (key 'orders' on "All Orders", plus a page actually
  // named "orders"). Rewriting unconditionally would silently retarget that reference to the other
  // page and still validate, because the substituted value is itself a valid key.
  //
  // The test is `authoredKeys`, NOT every final key: a MINTED key is derived from a name, so it can
  // collide with a different page's name by construction (pages "All Orders" and "all-orders" mint
  // 'all-orders' and 'all-orders-2'). Treating a minted key as authoritative would leave a legacy
  // name-ref to the second page pointing at the first. A legacy spec has no authored keys at all,
  // so it keeps exactly its previous name-first behaviour.
  const rewrite = (ref) => (authoredKeys.has(ref) ? ref : (nameToKey.has(ref) ? nameToKey.get(ref) : ref));
  for (const p of arr(out.pages)) {
    if (!p || typeof p !== 'object') continue;
    for (const nav of arr(p.navigatesTo)) { if (nav && typeof nav.targetKey === 'string') nav.targetKey = rewrite(nav.targetKey); }
  }
  for (const a of arr(out.appShell && out.appShell.areas)) {
    if (!a || typeof a !== 'object') continue;
    for (const g of arr(a.groups)) {
      if (!g || typeof g !== 'object') continue;
      for (const sa of arr(g.subAreas)) { if (sa && typeof sa.page === 'string') sa.page = rewrite(sa.page); }
    }
  }
  return out;
}

// Required here, after every rule that calls it, and not with the requires at the top: the command line's recorded crash output
// (scripts/tests/golden/crash-stderr-of-commands.json) names a line of this file, which a line added above it would move.
const { aceLabelsDecode } = require('./punycode-label.js');

module.exports = {
  roleGrantEntryLabel,
  roleGrantIdentityErrors,
  rejectLocalizedGlobalChoice,
  sampleKeyIdentity,
  dashboardNameKey,
  sampleRowKey,
  sampleRowsResolved,
  sampleRowKeyResolved,
  sampleRowsAsSent,
  sampleKeyNote,
  sampleRowKeyFinding,
  compareVersions,
  APP_MEMBERSHIP_MIN_VERSION,
  APP_MEMBERSHIP_UPDATE_MIN_VERSION,
  APP_THEME_MIN_VERSION,
  CREATE_IDENTITY_MIN_VERSION,
  CREATE_IDENTITY_STABLE,
  CONFIGURATION_IDENTITY_MIN_VERSION,
  isPluginVersion,
  sitemapEntityTables,
  appMembershipWarnings,
  generatedTabName,
  generatedSectionName,
  formColumnsOf,
  authoredSectionNames,
  authoredTabNames,
  formLayoutNames,
  subgridPlacementProblems,
  subgridDuplicateProblems,
  subgridUnknownKeys,
  validateAppSpec,
  validateStockBuildCliPlanCopyInternal,
  PRIMARY_NAME_MAX_LENGTH,
  primaryNameLengthProblem,
  autoNumberFormatProblem,
  requiredValueProblem,
  askedPrimaryNameLength,
  keyNeedsNameLength,
  keyWaitsForNameLength,
  KEY_BYTES_LIMIT,
  maxLengthSent,
  keyBytesAtLeast,
  keyCannotFitAt,
  keyHasRoomOnlyAfterLength,
  validateSampleDataRows,
  normalizePageSource,
  normalizeLanguageCode,
  validateChoiceOptionLabels,
  ambiguousChoiceAliases,
  labelText,
  derivedPluralName,
  labelAliases,
  isLocalizedLabelMap,
  labelIsMissing,
  localizedLabelLcids,
  validateLabel,
  quickCreateEnabledFor,
  isPlatformIconRef,
  webResourceNameFromRef,
  FIELD_OPTION_KEYS,
  FORM_TYPE_CODE,
  formIdentityKey,
  FORM_GUID_RE,
  PAGE_MODEL_RE,
  PAGE_BINDINGS,
  pageBindingsProblem,
  statedPageBindings,
  ACCESS_LEVELS,
  PRIVILEGE_SCOPES,
  ROLE_GRANT_KEYS,
  SDK_ROLE_MARKER,
  canonicalPersonaName,
  VALIDATION_PROFILES,
  ENTITY_KEYS,
  invalidLanguageCodeMessage,
  ENTITY_KEY_HINTS,
  PRIMARY_ATTRIBUTE_KEYS,
  primaryAttributeKeyProblems,
  DIRECT_ENTRY_BEHAVIORS,
  COLUMN_VISUALIZATIONS,
  INTEGER_FORMATS,
  BUSINESS_RULE_OPERATORS,
  BUSINESS_RULE_VALUELESS_OPERATORS,
  BUSINESS_RULE_ACTIONS,
  BUSINESS_RULE_ACTION_TYPES,
  BUSINESS_RULE_DATA_TYPES,
  BPF_STATUSES,
  BPF_ROLE_ACCESS,
  BPF_SECURITY_ROLE_KEYS,
  bpfUniqueName,
  declaredColumnLogicals,
  BUSINESS_RULE_SCOPES,
  migrateAppSpec,
  columnTypeMap,
  TYPE_MAP,
  choiceValueMap,
  invalidChoiceSampleTokens,
  sampleRecordsFor,
  resolveSampleRecords,
  relationshipFor,
  resolveParentRelationship,
  lookupColumnsFor,
  lookupLabelFor,
  lookupParentNeedsEnvironment,
  humanizeTableName,
  isOldLookupColumnLabel,
  isOldLookupFieldLabel,
  // Exported so every raw-spec form reader - including the offline eval harness - goes through the
  // one helper that understands BOTH tab shapes. A reader that opens `tab.sections` directly silently
  // skips every multi-column tab, which is exactly how a lint rule came to report such a tab as
  // having no sections at all.
  formSectionsOf,
  childRelationshipsFor,
  relationshipSchemaName,
  prefixedRelationshipName,
  manyToManyFor,
  manyToManySchemaName,
  subgridRelationshipName,
  relationshipNameCollisions,
  relationshipCollisionMessage,
  specDeclaresAttribute,
  isSafeHttpUrl,
  CHART_TYPES,
};
