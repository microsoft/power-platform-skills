'use strict';
// Declared reconciliation of a global Standard dashboard (`dashboards[].reconcile: "declared"`) on the managed
// settlement (managed-feature-contract.js runManagedFeature, managed-bindings.js).
//
// Without the opt-in, an existing dashboard is reused as it is: tile edits in the spec are never applied on a rebuild.
// With it, every tile the spec declares carries a stable `key` and the dashboard follows the spec tile by tile:
//   * a keyed tile bound to a live control (by the committed group, or the first time by an explicit `componentId`)
//     gets its AUTHORED parts written: its target view/chart/url/web resource, and its name/colspan/rowspan when the
//     spec sets them, as same-type edits only;
//   * a keyed tile with no binding and no pin is appended after the occupied layout, with its control AND cell ids
//     derived from the create catalog (creates-catalog.js) under the dashboard's id, so a lost answer is proven by
//     exact id;
//   * everything else is kept: live control ids, positions, cell bags, foreign tiles, every tile the spec omits (an
//     omitted tile is never deleted) and the platform's per-tile defaults the spec never authored (RecordsPerPage, ...).
// A missing dashboard is created under its catalog id with its seed tab and section ids from the catalog too.
//
// The dashboard and its tiles are ONE managed group (family `dashboard`): the root record and one `dashboard-tile`
// record per declared tile commit together, or not at all. A root-only binding is never written.
//
// The wrapper's `preflight` runs on EVERY path - an ordinary run and every recovery of an earlier attempt - before
// anything is read into the workspace, proved or sent, and stops the dashboard (quarantined, the attempt kept) when:
//   * the creation record of this dashboard is not settled (`dashboard-creation-record-unsettled`): its ids are held
//     for the run, so no dashboard publish and no app publish ships them;
//   * a workspace copy of any id this dashboard may be holds edits the server has not seen (`create-completion-required`,
//     category `workspace-copy-unsent-edits`; no overwrite bypass: such a copy is a maker's unsent work, or another
//     path's, and the fetch with overwrite every read here makes would drop it).
// Then, before any write, the whole dashboard is checked, and any of these stops it with its code (nothing is sent):
//   * a table-scoped or non-Standard row, two tiles pinned to one control, one control on two live cells, a bound or
//     pinned tile whose control is gone (never re-added), a type change, an unresolved target, drift without approval;
//   * a published layer that cannot be read; a write to a dashboard this spec does not manage yet without its typed
//     adoption approval (`dashboard:<key>`; a pin names the row, it is not the maker's consent to manage it).
//
// Proof (proofSchema `dashboard-v1`): the expected proof persisted before the send names every managed tile's control
// id with the association of its type, cell, section and tab, and the sha256 of the INTENDED projection: the root's
// name, type, scope and description, and each managed tile's key, id, type, containers and full ownable parts. The
// root's name is the one the send leaves: a create's declared name, or an existing dashboard's live name (the spec's
// name only finds an existing dashboard, it never renames one). A fresh read
// must reproduce it exactly. Preservation is proven over everything the declaration does NOT own: the whole layout
// (every foreign cell and control, the tabs, sections and rows and their order) with each managed cell kept in place
// with only its authored parts taken out (its spans, the label the SDK writes its name to, its owned parameters), so its
// other attributes, labels and parameters (showlabel, RecordsPerPage, ...) are proved too. Before the send, the plan
// models the stored result with the SDK's own dashboard serializer and reader (intendedDashboard) and records the
// preservation hash of THAT: every appended cell and a create's seed whole, attribute by attribute. A send the model
// shows would not come out as declared, or would change anything the spec does not own, is refused before it is sent
// (`dashboard-layout-unsupported`). After the send, the stored row must hash exactly as modelled - no cut, no tolerance.
// A tile the write creates (a create's tiles, an append) is sent with its caption in the build's language alone. In an
// organization with more than one language the platform adds one in another, with text of its own; the proof sets those
// aside on the tiles this attempt created, and on no other (withSentLanguageAlone).
// Both hashes, and the root's type and table, are taken from the ONE saved row (read with its root fields) whose hash
// the publication records. So a run that stopped after the service accepted its change cannot bind or publish what
// someone changed on the dashboard since: recovery recomputes both hashes from a fresh read and the expected proof alone.
//
// Publication debt has a provenance: it is owed only for this attempt's own proved content write (the attempt's
// planned publication), or carried over from the committed group's unsent debt. A read that finds the saved layer
// ahead of the published one - someone's draft - never makes a debt, so it is never published by this build.
//
// The canonical declaration - every field the spec authors, with its authored value as written, and only those, an
// absent field absent - is the group's originalDeclaration: the plan hands it to the attempt before the send, the
// attempt records it, and the store commits that recorded one with the group. So a recovery commits the declaration it
// was sent with, never today's spec and never null, and the next run reconciles today's spec against it. A change of
// authorship alone rebinds without a content write. It is never copied into the consumer state, which keeps only what
// the proof derived (tiles, seed ids) and whose stricter value rule would refuse authored text such as a URL on the
// environment's own host. Verify and hydrate read it back with committedDeclaration. The original is required: a
// committed group without its originalDeclaration, or an attempt without its recorded declaration, is refused before
// anything is read, continued, committed or published (requireOriginalDeclaration). No released store predates it,
// and today's spec is not the lost input, so nothing is migrated from it.
//
// Publication goes through ONE adapter (publishDeclaredDashboard) over publishManagedScope: one permit, one scope, the
// dashboard's own id in a `<dashboard>` envelope. Its layers are read by the shared `dashboard` reader of
// engine/managed/layer-readers.js, so the publication debt records the hash that reader answers (systemFormRootLayerSha256:
// content, type and table).
// A layer read that fails there is a hold for the run, never a retry.
//
// Tile options are resolved by the build's own dashboardTileOpts and turned into a component by its dashboardComponent
// (sdk-build.js), injected as `resolveTile` / `toComponent` so that mapping exists once.

const { takeHandIns } = require('./hand-ins.js');
// A text's hash and length refused for a non-text as crypto and Buffer refused it before the fold (text-digest.js).
const { textSha256, textByteLength } = require('./text-digest.js');
const {
  canonicalJson,
  isApproved,
  projectionBaseline,
  partsDriftVerdict,
  pushChecked, wroteNothingAnswer,
  pushIfChanged,
  normalizeGuid,
  rulesOf, withWriteReceipt,
} = require('../../contract/declared-reconcile.js');
const { hasUnsyncedEdits } = require('../../support/unsynced-edits.js');
// Loaded lazily, by the one accessor below: reseedBag runs only for a declared dashboard's create, and a default build must not
// load the stable-identity modules (creates-port.test.js walks every require edge of the default build).
const identity = () => require('../../contract/creates-identity.js');
const { rootCreateAcknowledged: storeRootCreateAcknowledged, dashboardCreateAcknowledged } = require('../../managed/binding-facts.js');
const { CREATION_RECORD_UNSETTLED, PUBLICATION_UNVERIFIED, PUBLICATION_REFUSED } = require('../../managed/managed-feature-contract.js');
const { readSystemFormPublication, readSystemFormRootPresence, systemFormRootLayerSha256, dashboardLayerHashes, dashboardProofLanguage } = require('../../managed/systemform-published.js');
const { normalizeLanguageCode } = require('../../contract/app-spec.js');
const { LAYER_READERS } = require('../../managed/layer-readers.js');

const KIND = 'dashboard';
const { lazyFunctions } = require('../../support/lazy-functions.js');
const { captionsAsDeclared, withoutRepeatedCaptions, asLastDeclared } = lazyFunctions(() => require('./answered-captions.js'));
const TILE_KIND = 'dashboard-tile';
const PROOF_SCHEMA = 'dashboard-v1';
// Both hashes of a proof are made in the language of the build (strippedManagedCell takes the caption in it out; the name is read in it), so the
// proof says which: `dashboard-v1;1031`. A plain `dashboard-v1` is one an earlier release made, in any language. The store takes the text as it is,
// in every release, so a workspace is still read by an earlier one.
const proofSchemaIn = (languageCode) => `${PROOF_SCHEMA};${normalizeLanguageCode(languageCode) || DEFAULT_LCID}`;
// Whether an attempt (its `expected`) is one releases 2.21.0 to 2.32.0 planned: its schema names no language, and each tile it creates is sent with its caption in
// every installed language. Sent or proved again, it is planned in its own format and by its own caption rule, so that it is the plan it recorded or is refused.
const plannedInEveryLanguage = (expected) => !!expected && expected.proofSchema === PROOF_SCHEMA;
// Whether a committed proof can stay as it is for a build in `languageCode`: it says that language, or it says none and is read in 1033 anyway.
const provedIn = (group, languageCode) => group.proofSchema === proofSchemaIn(languageCode) || (group.proofSchema === PROOF_SCHEMA && proofSchemaIn(languageCode) === proofSchemaIn(DEFAULT_LCID));
const { OWNED_PARAMS, lc, isDeclaredDashboard, dashboardKey, validateDeclaredDashboard } = require('../../contract/dashboard-reconcile.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { outcomeUnknown } = require('../../transport/write-outcome.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
const GUID_PARAMS = new Set(['ViewId', 'VisualizationId']);
// Catalog locators of a dashboard's children (creates-capabilities.js CHILD_KINDS).
const SEED_TAB = 'seed-tab';
const SEED_SECTION = 'seed-section';
const SEED_CHILDREN = [
  { locator: SEED_TAB, childKind: 'dashboardSeedTab', keyParts: ['seed-tab'] },
  { locator: SEED_SECTION, childKind: 'dashboardSeedSection', keyParts: ['seed-section'] },
];
const controlLocator = (tileKey) => `control:${tileKey}`;
const cellLocator = (tileKey) => `cell:${tileKey}`;
const tileChildren = (tileKey) => [
  { locator: controlLocator(tileKey), childKind: 'dashboardControl', keyParts: [tileKey, 'control'] },
  { locator: cellLocator(tileKey), childKind: 'dashboardCell', keyParts: [tileKey, 'cell'] },
];
const bareId = (id) => String(id == null ? '' : id).replace(/[{}]/g, '').toLowerCase();
const braced = (id) => `{${bareId(id)}}`;
const sha = (value) => textSha256(canonicalJson(value));
const isNotFound = (err) => !!err && (err.statusCode === 404 || err.status === 404);
// A declared dashboard is a GLOBAL one: the SDK reads a row's `objecttypecode` into `entityLogicalName`, null for
// "none" and the table's logical name for a dashboard that belongs to a table.
const isGlobal = (art) => !!art && (art.entityLogicalName === null || art.entityLogicalName === undefined);
const scopeOf = (id) => ({ type: KIND, id: bareId(id) });

/** A coded stop; runManagedFeature hands its code to the build's halt. `details` ride along for the report. */
function stop(code, message, details = {}) {
  return Object.assign(new Error(message), { code }, details);
}

// The maker's workspace SDK: the scope's source when the settle has a workspace scope (dashboard-recovery-workspace.js),
// whose `currentSdk` may be an isolated one; the settle's own SDK otherwise.
const sourceSdkOf = (s) => (s.workspaceScope && s.workspaceScope.sourceSdk) || s.sdk;

/** Owned value of a parameter, normalized the way the platform compares it. */
function paramValue(name, value) {
  if (value === undefined || value === null) return '';
  if (GUID_PARAMS.has(name)) return bareId(value);
  if (name === 'TargetEntityType') return lc(value);
  return String(value);
}

const paramPart = (p) => `parameters/${p}`;

/** The FULL ownable projection of a live (or about-to-be-added) component of `type`. */
function liveTile(component, type) {
  const out = {};
  out.name = component.name === undefined || component.name === null ? null : String(component.name);
  out.colspan = component.colspan === undefined ? null : component.colspan;
  out.rowspan = component.rowspan === undefined ? null : component.rowspan;
  for (const p of OWNED_PARAMS[type] || []) out[paramPart(p)] = paramValue(p, (component.parameters || {})[p]);
  return out;
}

/** The full projection after this run: the authored parts of `tile` laid over `live`. */
function desiredTile(tile, component, live) {
  const out = { ...live };
  for (const p of OWNED_PARAMS[component.type]) out[paramPart(p)] = paramValue(p, component.parameters[p]);
  if (tile.name !== undefined) out.name = tile.name;
  if (tile.colspan !== undefined) out.colspan = tile.colspan;
  if (tile.rowspan !== undefined) out.rowspan = tile.rowspan;
  return out;
}

const changedParts = (live, desired) => Object.keys(desired).filter((k) => canonicalJson(desired[k]) !== canonicalJson(live[k]));
const sameParams = (type, a, b) => (OWNED_PARAMS[type] || []).every((p) => a[paramPart(p)] === b[paramPart(p)]);

/** Whether every owned target of a resolved component names something: a view, chart, url or web resource. */
function targetsResolved(component) {
  return (OWNED_PARAMS[component.type] || []).every((p) => {
    const v = component.parameters && component.parameters[p];
    if (GUID_PARAMS.has(p)) return !!normalizeGuid(v);
    return typeof v === 'string' && v.trim() !== '';
  });
}

// The SDK's hybrid bag: an element is { n, a: [[name, value], ...], c: [child, ...] }, where a child is either
// an element or, at the root, a positioned wrapper { i, node: element }, e.g.
//   {"a":[],"c":[{"i":0,"node":{"n":"tabs","a":[],"c":[{"n":"tab","a":[["id","{...}"]],"c":[...]}]}}]}
const nodeOf = (child) => (child && child.node) || child;
const childrenNamed = (el, name) => ((el && el.c) || []).map(nodeOf).filter((x) => x && x.n === name);
const attrOf = (el, name) => {
  const pair = ((el && el.a) || []).find((p) => Array.isArray(p) && p[0] === name);
  return pair ? pair[1] : undefined;
};

/**
 * The first section of the first tab's first column, as the SDK indexes positions (indexCellsByPosition): tabs,
 * columns, sections and rows are each flattened across their container elements. null when the bag has no such
 * section - a layout this helper does not append into.
 */
function firstSection(bag) {
  const tab = childrenNamed(bag, 'tabs').flatMap((t) => childrenNamed(t, 'tab'))[0];
  const column = childrenNamed(tab, 'columns').flatMap((c) => childrenNamed(c, 'column'))[0];
  const section = childrenNamed(column, 'sections').flatMap((s) => childrenNamed(s, 'section'))[0];
  return section ? { tab, section, rows: childrenNamed(section, 'rows').flatMap((r) => childrenNamed(r, 'row')) } : null;
}

/**
 * Where each container and cell of a bag sits: every `tab` id, every `section` id with the tab that holds it, and
 * every `cell` id with its section and tab - bare and lowercased, a repeated id listed once per element. A role is
 * the element's name, so an id found on a section is never taken for a tab.
 */
function layoutOf(bag) {
  const out = { tabs: [], sections: [], cells: [] };
  const walk = (el, tab, section) => {
    if (!el || typeof el !== 'object') return;
    const id = attrOf(el, 'id') ? bareId(attrOf(el, 'id')) : '';
    if (el.n === 'tab') {
      out.tabs.push(id);
      tab = id;
    } else if (el.n === 'section') {
      out.sections.push({ id, tab });
      section = id;
    } else if (el.n === 'cell') {
      out.cells.push({ id, section, tab });
    }
    for (const child of el.c || []) walk(nodeOf(child), tab, section);
  };
  walk(bag, null, null);
  return out;
}

/**
 * Whether the catalog's seed tab and section of a create are where the create put them: exactly one `tab` element
 * carries the tab id, exactly one `section` element carries the section id, and that section is in that tab.
 */
function seedInPlace(layout, seed) {
  const tab = bareId(seed && seed.tab);
  const section = bareId(seed && seed.section);
  if (!tab || !section) return false;
  const sections = layout.sections.filter((s) => s.id === section);
  return layout.tabs.filter((t) => t === tab).length === 1 && sections.length === 1 && sections[0].tab === tab;
}

/** The cell id carried by a component's bag (parseCell keeps the cell's attributes there). */
const cellIdOf = (component) => bareId(attrOf(component && component.bag, 'id'));

/** Where a component's cell sits in `layout`: { cell, section, tab }, with '' for what the bag does not say. */
function placeOf(component, layout) {
  const cell = cellIdOf(component);
  const hits = layout.cells.filter((c) => c.id === cell);
  return hits.length === 1 ? { cell, section: hits[0].section || '', tab: hits[0].tab || '' } : { cell, section: '', tab: '' };
}

/** What one expected child is bound to: its key, type and containers. Its hash is the child's associationSha256. */
const associationOf = (tileKey, type, place) => sha({ tileKey, type, cell: place.cell, section: place.section, tab: place.tab });

/**
 * The hash of a dashboard's managed projection: the root's name, type, scope and description, and every managed tile - key,
 * control id, type, containers and full ownable parts - in key order. Built from the INTENDED state before the send, and
 * from a fresh read in the proof; the two must be equal.
 */
function projectionSha256(root, tiles) {
  const sorted = [...tiles].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return sha({ root, tiles: sorted });
}

// The cell attributes a declared tile authors: its spans. The semantic projection compares them.
const AUTHORED_CELL_ATTRS = new Set(['colspan', 'rowspan']);
// The label a tile's name is read from when a READER names no language (verify and download read with an SDK made without one).
// A read only: a proof made in another language then does not match here, and declared-dashboard-io.js reads it in its own.
// A settle never uses it: it refuses without a resolved language (settleDeclaredDashboard, dashboardAdapter).
const DEFAULT_LCID = 1033;

const mapChildren = (el, fn) => ({ ...el, c: (el.c || []).map((ch) => (ch && ch.node ? { ...ch, node: fn(ch.node) } : fn(ch))) });
const withoutAttrs = (el, names) => ({ ...el, a: (el.a || []).filter((p) => !(Array.isArray(p) && names.has(p[0]))) });

/**
 * A managed cell with exactly the parts the declaration authors taken out, so the semantic projection compares those
 * and preservation compares everything else:
 *   - the cell's colspan and rowspan;
 *   - the <label> of the SDK's language in the cell's first <labels> - the label the SDK WRITES a tile's name to. The
 *     SDK's write (CSe in the bundled SDK) sets the description of the first label whose languagecode is its language,
 *     and when the cell has none it ADDS one, keeping every other label; so that label is taken out whole (and a
 *     <labels> it leaves empty with it), whether the write updated or added it. Every other label stays and is proved,
 *     including the fallback label a cell with no label in the SDK's language is read from;
 *   - the owned <parameters> of its control (OWNED_PARAMS of its type).
 * Everything else in the cell stays and is proved: its other attributes (showlabel, auto, ...), every other label and
 * language, the control's attributes, its non-authored parameters (RecordsPerPage, ...) and any other child. The
 * tile's name itself is in the semantic projection, read by the SDK's read rule (its language, else the first label).
 * The proof of a send sets aside the captions in other languages on the tiles that send created (withSentLanguageAlone).
 */
function strippedManagedCell(cell, type, languageCode) {
  const owned = new Set(OWNED_PARAMS[type] || []);
  const labelsEl = childrenNamed(cell, 'labels')[0] || null;
  const labels = childrenNamed(labelsEl, 'label');
  const written = labels.find((l) => attrOf(l, 'languagecode') === String(languageCode)) || null;
  const DROP = {};
  const stripped = mapChildren(withoutAttrs(cell, AUTHORED_CELL_ATTRS), (child) => {
    if (written && child === labelsEl) {
      const rest = { ...child, c: (child.c || []).filter((x) => nodeOf(x) !== written) };
      // The SDK creates the <labels> element for the label it adds, so one left holding no label goes with it.
      return childrenNamed(rest, 'label').length ? rest : DROP;
    }
    if (child && child.n === 'control') {
      return mapChildren(child, (p) => (p && p.n === 'parameters' ? { ...p, c: (p.c || []).filter((x) => !owned.has(nodeOf(x) && nodeOf(x).n)) } : p));
    }
    return child;
  });
  return { ...stripped, c: (stripped.c || []).filter((x) => nodeOf(x) !== DROP) };
}

/**
 * Whether `el` is the caption the platform gives a tab or a section that a write left without one. The SDK writes no
 * <labels> on a declared dashboard's seed tab or section, e.g.
 *   <tab id="{...}" name="General" showlabel="true" expanded="true" verticallayout="true"><columns>...
 *   <section id="{...}" name="Section 1" showlabel="false" columns="2"><rows>...
 * and the saved row read straight after the create (RetrieveUnpublished; live-measured, on every create and re-create)
 * holds, as the FIRST child of each, nothing changed besides:
 *   <labels><label description="" languagecode="1033" /></labels>
 * A caption with no text shows nothing, so it is not content anyone wrote: compared, it made every create's stored row
 * differ from the layout the send was modelled to leave, permanently (create-completion-required on every run).
 * It is exactly: a <labels> with no attribute, holding one or more <label> elements and nothing else, each with no
 * content and only a `description` that is EMPTY and a numeric `languagecode`. A caption with any text, any other
 * attribute or child, or a <labels> holding anything else, is not this and stays compared - so a maker's tab or section
 * label stays proved, and clearing one is a change (its text is gone). What this cannot see is a tab or section label
 * set to empty where there was none, which shows nothing either. The rule is applied to EVERY tab and section of the
 * layout (preservedLayout), those that were there before the write included, not only the seed of a create: an empty
 * caption shows nothing wherever it is. Should the platform ever write a caption WITH text, or
 * should an empty one come to mean something, this stops being safe and must go.
 */
const EMPTY_CAPTION_ATTRS = new Set(['description', 'languagecode', '#empty']);
function isPlatformEmptyCaption(el) {
  if (!el || el.n !== 'labels' || (el.a || []).some((p) => !Array.isArray(p) || p[0] !== '#empty')) return false;
  const labels = (el.c || []).map(nodeOf);
  return labels.length > 0 && labels.every((l) => l && l.n === 'label' && !(l.c || []).length &&
    (l.a || []).every((p) => Array.isArray(p) && EMPTY_CAPTION_ATTRS.has(p[0])) &&
    attrOf(l, 'description') === '' && /^\d+$/.test(String(attrOf(l, 'languagecode') || '')));
}

/** `bag` with `fn` applied to the cell of each tile in `createdIds` (bare control ids); every other element as it is. */
function mapCreatedCells(bag, createdIds, fn) {
  const walk = (el) => {
    if (!el || typeof el !== 'object') return el;
    if (el.n !== 'cell') return mapChildren(el, walk);
    const controls = childrenNamed(el, 'control');
    const id = controls.length === 1 ? bareId(attrOf(controls[0], 'id')) : '';
    return id && createdIds.has(id) ? fn(el, id) : el;
  };
  return walk(bag);
}

/**
 * `bag` with every caption in another language than the one sent taken off the cells of the tiles this write created, for
 * the proof's comparison with what was sent. Used for that comparison only: the proof commits the hash of the row as read.
 *
 * Why: such a tile is sent with its caption in the build's language alone, and in an organization with more languages the
 * platform adds one of its own in another, the name of the tile's table there, after the caption sent or ahead of it.
 * Live-measured straight after a create, for a build in 1033 where the base language is 1031:
 *   sent   <cell ...><labels><label description="Items by kind" languagecode="1033" /></labels><control ...
 *   saved  <cell ...><labels><label description="Items" languagecode="1031" /><label description="Items by kind" languagecode="1033" /></labels><control ...
 * Its text is the platform's, so no rule can tell it from a translation somebody types on the new tile before the proof:
 * that one is set aside too, and is published with the dashboard. Nothing typed is written over. The captions sent in
 * every language instead (releases 2.21.0 to 2.32.0) made the published layer show the table's name in the build's own
 * language to a reader of another one, so that the publish was never confirmed (live-measured).
 * The caller has first held each cell to createdCaptionProblem, so the caption sent is there, plain, and once.
 */
const withSentLanguageAlone = (bag, createdIds, languageCode) => mapCreatedCells(bag, createdIds, (cell) => mapChildren(cell, (child) => (child && child.n === 'labels'
  ? { ...child, c: (child.c || []).filter((l) => normalizeLanguageCode(attrOf(nodeOf(l), 'languagecode')) === normalizeLanguageCode(languageCode)) } : child)));

/**
 * `bag` with the captions put back that the account was not answered on the cells of tiles this write created (`createdIds`, bare control ids), so the proof can
 * compare it with what was sent. For that comparison only: the proof commits the hash of the row as read. Only for an attempt an earlier release planned (its
 * proof schema names no language): it sent such a tile with its caption in every provisioned language. Live-measured, a view's tile answers them all, an iframe's
 * one alone (answered-captions.js):
 *   list    sent   <cell ...><labels><label description="Open work orders" languagecode="1033" /><label description="Open work orders" languagecode="3082" /></labels><control ... classid="{E7A81278-...}">
 *           read   the same, byte for byte
 *   iframe  sent   <cell ...><labels><label description="Crew map" languagecode="1033" /><label description="Crew map" languagecode="3082" /></labels><control ... classid="{FD2A7985-...}">
 *           read   <cell ...><labels><label description="Crew map" languagecode="1033" /></labels><control ... classid="{FD2A7985-...}">
 * A caption that is not answered is nothing anyone wrote, so only those are put back, and only on a cell whose captions are in the shape that was sent
 * (createdCaptionProblem) and whose languages are a part of the sent order: the SDK's, then the other provisioned ones in `languages` order. Each missing one
 * is put where it was sent, with the text of the SDK's. A created cell that is no such candidate makes the answer null, and the proof does not accept the
 * restored layout at all; a label that is there is compared as it is. Existing tiles and foreign cells are never touched.
 */
function withUnansweredCaptions(bag, createdIds, languages, languageCode) {
  const own = normalizeLanguageCode(languageCode);
  const order = [own, ...(languages || []).filter((l) => l !== own)];
  if (!bag || order.length < 2 || !createdIds || !createdIds.size) return bag;
  let invalid = false;
  const restored = (cell) => {
    if (createdCaptionProblem(cell, own)) { invalid = true; return cell; }
    const labelsEl = childrenNamed(cell, 'labels')[0];
    const labels = labelsEl.c;
    const codes = labels.map((l) => normalizeLanguageCode(attrOf(l, 'languagecode')));
    let at = 0;
    for (const code of codes) {
      const k = order.indexOf(code, at);
      if (k < 0) { invalid = true; return cell; }
      at = k + 1;
    }
    if (codes.length === order.length) return cell;
    const byCode = new Map(labels.map((l, i) => [codes[i], l]));
    const base = labels[0];
    const rebuilt = order.map((l) => byCode.get(l) || { ...base, a: base.a.map((p) => (p[0] === 'languagecode' ? ['languagecode', String(l)] : [...p])), c: [] });
    return mapChildren(cell, (child) => (child === labelsEl ? { ...child, c: rebuilt } : child));
  };
  const out = mapCreatedCells(bag, createdIds, restored);
  return invalid ? null : out;
}

/**
 * Why the cell of a tile this attempt created does not carry its captions in the shape the write sent them, or null.
 * The write sends:
 *   <labels><label description="<declared caption>" languagecode="<SDK language>" /></labels>
 * and the platform may add labels in other languages, before or after it. So the cell must hold exactly one <labels>, with
 * no attribute, holding only <label> elements, each with no child and exactly one `description` and one `languagecode`
 * (numeric) and nothing else, no language twice, and the label in the SDK's language (`own`). With `first` that one must
 * be the first: what an earlier release sent, with the labels in the other languages after it.
 *
 * Why this is checked on its own, before EITHER preservation hash: preservation takes the SDK-language label out of a
 * managed cell WHOLE, attributes and all (strippedManagedCell), and the semantic projection reads the tile's name from
 * the first label when that one is missing - so, with that label deleted while a sent caption in another language with
 * the same text stays, or with an attribute added to it, both hashes still matched and the row was certified and
 * published. With the base label present and plain, the semantic projection reads the name from IT, so the
 * semantic hash proves its text is the one sent.
 * The SDK's fallback name (read from another label) is never taken as proof that the base caption is there.
 */
function createdCaptionProblem(cell, own, first = true) {
  const labelsAt = childrenNamed(cell, 'labels');
  if (labelsAt.length !== 1) return labelsAt.length ? 'more than one caption list' : 'no caption';
  const labelsEl = labelsAt[0];
  if ((labelsEl.a || []).length) return 'an attribute on its caption list';
  const labels = labelsEl.c || [];
  const plain = (x) => !!x && !x.node && x.n === 'label' && !(x.c || []).length && (x.a || []).length === 2 &&
    (x.a || []).every(Array.isArray) && attrOf(x, 'description') != null && /^\d+$/.test(String(attrOf(x, 'languagecode') || ''));
  if (!labels.length) return 'no caption';
  if (!labels.every(plain)) return 'a caption not in the shape sent';
  const codes = labels.map((l) => normalizeLanguageCode(attrOf(l, 'languagecode')));
  if (new Set(codes).size !== codes.length) return 'a language captioned twice';
  if (first ? codes[0] !== own : !codes.includes(own)) return `no caption in the base language${first ? ' first' : ''}`;
  return null;
}

/** The bare control ids, in `bag`, of the created tiles (`createdIds`) whose cell fails createdCaptionProblem. */
function createdCaptionProblems(bag, createdIds, languageCode, first) {
  const own = normalizeLanguageCode(languageCode);
  const bad = [];
  mapCreatedCells(bag, createdIds, (cell, id) => { if (createdCaptionProblem(cell, own, first)) bad.push(id); return cell; });
  return bad;
}

/**
 * The layout as the declaration does NOT own it: the whole bag (tabs, columns, sections, rows and their order, every
 * foreign cell and its control, the root's other parts), each managed cell - a cell whose one control is a managed
 * tile's - kept in place by strippedManagedCell, and without the empty caption the platform gives a tab or section
 * written without one (isPlatformEmptyCaption). `managedTypes` maps each managed control id (bare) to its tile type.
 * null for no bag. `{ raw: true }` keeps those empty captions: the layout as a proof before this rule hashed it.
 * Nothing else is set aside: every caption with text, in every language, is in the layout.
 */
function preservedLayout(bag, managedTypes, languageCode, { raw = false } = {}) {
  if (!bag) return null;
  const walk = (el) => {
    if (!el || typeof el !== 'object') return el;
    if (el.n === 'cell') {
      const controls = childrenNamed(el, 'control');
      const id = controls.length === 1 ? bareId(attrOf(controls[0], 'id')) : '';
      // A cell with several controls is never stripped: an authored change in it then fails the proof (fail closed).
      if (id && managedTypes.has(id)) return strippedManagedCell(el, managedTypes.get(id), languageCode);
    }
    const kept = !raw && (el.n === 'tab' || el.n === 'section') ? { ...el, c: (el.c || []).filter((ch) => !isPlatformEmptyCaption(nodeOf(ch))) } : el;
    return mapChildren(kept, walk);
  };
  return walk(bag);
}

/**
 * The hash of everything the declaration does NOT own: the preserved layout above. A component's `position` is not
 * hashed: it is an index the SDK assigns on read; the layout tree carries the order it is derived from.
 */
function preservationSha256(bag, managedTypes, languageCode, options) {
  return sha({ layout: preservedLayout(bag, managedTypes, languageCode, options) });
}

/**
 * Whether a projection's preserved layout is the one `recorded` (an expected or committed preservationSha256) holds.
 * It is when `recorded` is the projection's preservationSha256; or its rawPreservationSha256, the hash an earlier build
 * of this release recorded before the platform's empty tab and section captions were set aside - that is the very
 * layout it proved, captions included, so it is no weaker. A recorded hash is never rewritten here; the next proof
 * commits the current one.
 */
function preservationMatches(projected, recorded) {
  return typeof recorded === 'string' && !!projected && (projected.preservationSha256 === recorded || projected.rawPreservationSha256 === recorded);
}

/**
 * `bag` without the last `count` cells of its first section in reading order (rows flattened across their <rows>
 * containers, as the SDK indexes them), and without each row those cells emptied. That is exactly what an append adds:
 * the SDK fills the free columns of the last occupied row of the first section, then adds rows after it. Answers
 * { bag, removed } - `removed` the control ids of the cut cells in reading order - or null when one of those cells does
 * not hold exactly one control of `removable`: nothing else is ever cut. The input is not changed.
 */
function withoutTrailingCells(bag, count, removable) {
  if (!count) return { bag, removed: [] };
  if (!bag) return null;
  const copy = JSON.parse(JSON.stringify(bag));
  const first = firstSection(copy);
  if (!first) return null;
  const slots = [];
  for (const rowsEl of childrenNamed(first.section, 'rows')) {
    for (const row of childrenNamed(rowsEl, 'row')) for (const cell of childrenNamed(row, 'cell')) slots.push({ rowsEl, row, cell });
  }
  if (slots.length < count) return null;
  const tail = slots.slice(slots.length - count);
  const removed = [];
  for (const { cell } of tail) {
    const controls = childrenNamed(cell, 'control');
    const id = controls.length === 1 ? bareId(attrOf(controls[0], 'id')) : '';
    if (!id || !removable.has(id)) return null;
    removed.push(id);
  }
  const cut = new Set(tail.map((t) => t.cell));
  const emptied = new Set();
  for (const { row } of tail) {
    row.c = (row.c || []).filter((ch) => !cut.has(nodeOf(ch)));
    if (!childrenNamed(row, 'cell').length) emptied.add(row);
  }
  for (const { rowsEl } of tail) rowsEl.c = (rowsEl.c || []).filter((ch) => !emptied.has(nodeOf(ch)));
  return { bag: copy, removed };
}

// The SDK's XML parser marks an element written with no children, e.g. `<rows></rows>`, with the pseudo-attribute
// ["#empty", "1"] in its bag (`{ n: 'rows', a: [['#empty', '1']], c: [] }`), so its serializer can write it back the
// same way. It is no content: an append fills such an element and the marker goes, so the layout before an append is
// compared with the one after it, its appended cells taken away, without it.
const EMPTY_MARK = new Set(['#empty']);
function withoutEmptyMarks(el) {
  if (!el || typeof el !== 'object') return el;
  if (Array.isArray(el)) return el.map(withoutEmptyMarks);
  if (el.node) return { ...el, node: withoutEmptyMarks(el.node) };
  return { ...withoutAttrs(el, EMPTY_MARK), ...(el.c ? { c: el.c.map(withoutEmptyMarks) } : {}) };
}

/**
 * Whether the send planned for an existing dashboard leaves everything the declaration does not own as it is: `intended`
 * (intendedDashboard), with the cells the plan appends cut away - exactly those, last in the first section and in the
 * planned order - must hold the preserved layout `live` holds, apart from the parser's empty-element marker. Every
 * other change the SDK's write would make (a row it drops, a foreign cell it touches, a managed cell's non-authored
 * part it rewrites) fails this, before anything is sent.
 */
function appendKeepsLayout(live, intended, additionIds, managedTypes, languageCode) {
  const cut = withoutTrailingCells(intended && intended.bag, additionIds.length, new Set(additionIds));
  if (!cut || cut.removed.join('\n') !== additionIds.join('\n')) return false;
  const before = withoutEmptyMarks(preservedLayout(live && live.bag, managedTypes, languageCode));
  const after = withoutEmptyMarks(preservedLayout(cut.bag, managedTypes, languageCode));
  return sha(before) === sha(after);
}

/**
 * THE read-only projection of a stored dashboard: the one surface the proof, verify and hydrate share, so that no later
 * reader rebuilds a looser one. It reads and writes nothing. Call it with ONE input object:
 *
 *   const artifact = await sdk.getArtifact('dashboard', id);   // after sdk.fetchArtifact('dashboard', id, { overwrite: true })
 *   const p = projectDashboard(artifact, { ...committedProjectionInput(group), languageCode: sdk.languageCode });
 *   const certified = p.invalid.length === 0 && p.missing.length === 0 && p.duplicated.length === 0 &&
 *     p.semanticSha256 === group.proof.semanticSha256 && preservationMatches(p, group.proof.preservationSha256);
 *
 * Every one of those five checks is needed: a tile in `missing` or `duplicated` is absent from both hashes.
 *   art           the dashboard as the SDK reads it;
 *   managed       the managed tiles by key and bare control id, [{ key, id }];
 *   seedIds       [tabId, sectionId] of the catalog seed for a dashboard this build created, [] otherwise. When given,
 *                 the seed tab and section must each be on exactly one element of their role, the section in the tab;
 *   languageCode  the SDK's language (sdk.languageCode; DEFAULT_LCID when omitted): which label a tile's name is read from.
 * Answers:
 *   root                { name, dashboardType, global, description } as read. Both hashes are of the root as read, so a
 *                       table-scoped or non-Standard root never matches a committed proof (always Standard and global),
 *                       and neither does a root renamed since the proof;
 *   invalid             why the root or seed is not one a declared dashboard may be: 'dashboard-interactive-unsupported'
 *                       (not Standard), 'dashboard-scope-unsupported' (belongs to a table), 'dashboard-seed-unrecognized'
 *                       (seedIds is neither empty nor two ids), 'dashboard-seed-not-in-place' (the seed is not where the
 *                       create put it; also listed in `missing` as 'seed');
 *   tiles               each managed tile found exactly once: { key, id, type, cell, section, tab, parts };
 *   missing, duplicated the managed keys found on no tile or on several;
 *   semanticSha256      the managed projection (a committed group's proof.semanticSha256);
 *   preservationSha256  everything the declaration does not own: the whole layout with each managed cell's authored
 *                       parts taken out (strippedManagedCell) - every foreign cell and control, every tab, section and
 *                       row and their order, and each managed cell's other attributes, labels and parameters (a
 *                       committed group's proof.preservationSha256). The empty caption the platform gives a tab or
 *                       section written without one is not in it (isPlatformEmptyCaption);
 *   rawPreservationSha256  the same with those empty captions kept: what an earlier build of this release recorded.
 *                       Compare a recorded hash with preservationMatches, never with either field alone.
 */
function projectDashboard(art, { managed = [], seedIds = [], languageCode = DEFAULT_LCID } = {}) {
  const components = (art && art.components) || [];
  const layout = layoutOf(art && art.bag);
  const root = rootProjection(art && art.dashboardType, isGlobal(art), art && art.description, art && art.name);
  const invalid = [];
  if (root.dashboardType !== 'Standard') invalid.push('dashboard-interactive-unsupported');
  if (!root.global) invalid.push('dashboard-scope-unsupported');
  const tiles = [];
  const types = new Map();
  const missing = [];
  const duplicated = [];
  for (const { key, id } of managed) {
    const hits = components.filter((c) => bareId(c.id) === bareId(id));
    if (hits.length !== 1) { (hits.length ? duplicated : missing).push(key); continue; }
    const c = hits[0];
    tiles.push({ key, id: bareId(id), type: c.type, ...placeOf(c, layout), parts: liveTile(c, c.type) });
    types.set(bareId(id), c.type);
  }
  if (!Array.isArray(seedIds) || (seedIds.length !== 0 && seedIds.length !== 2)) {
    invalid.push('dashboard-seed-unrecognized');
  } else if (seedIds.length && !seedInPlace(layout, { tab: seedIds[0], section: seedIds[1] })) {
    invalid.push('dashboard-seed-not-in-place');
    missing.push('seed');
  }
  return {
    root,
    invalid,
    tiles,
    missing,
    duplicated,
    semanticSha256: projectionSha256(root, tiles),
    preservationSha256: preservationSha256(art ? art.bag : null, types, languageCode),
    rawPreservationSha256: preservationSha256(art ? art.bag : null, types, languageCode, { raw: true }),
  };
}

/**
 * projectDashboard's `managed` and `seedIds` for a committed dashboard group: the managed tiles from
 * consumerState.tiles, and the catalog seed ids the store keeps (consumerState.seedIds) only on the commit of the
 * attempt that created the dashboard - every later commit records none, and nothing then checks the seed.
 */
function committedProjectionInput(group) {
  const cs = (group && group.consumerState) || {};
  return {
    managed: Object.entries(cs.tiles || {}).map(([key, t]) => ({ key, id: bareId(t.id) })),
    seedIds: Array.isArray(cs.seedIds) ? [...cs.seedIds] : [],
  };
}

// Every field a declared dashboard and its tiles may author (the app spec's dashboards[] entry, plus the declared
// mode's `reconcile`, `key` and tile `componentId`). The canonical declaration keeps exactly the ones the spec sets,
// each with its value as authored: an absent field stays absent, so "not authored" and "authored as the live value"
// stay different, and the declaration read back is the spec entry itself. A field outside these lists has no effect on
// what the build writes, and is not kept.
const DECLARED_FIELDS = ['reconcile', 'key', 'name', 'description', 'dashboardId', 'tiles'];
const DECLARED_TILE_FIELDS = ['key', 'type', 'name', 'view', 'chart', 'entity', 'viewId', 'visualizationId', 'url', 'webResource', 'componentId', 'colspan', 'rowspan'];

/**
 * The canonical declaration of a declared dashboard: the ORIGINAL declaration the attempt records before its send
 * (prepareAttempt `declaration`) and the group commits as its originalDeclaration; `declarationSha256` hashes it.
 * Free text (names, descriptions, view and chart names, urls) is kept as authored: the binding store accepts it in a
 * declaration and refuses, before anything is written or sent (`managed-declaration-refused`), a value it must not
 * hold, such as a token or a credential in a url.
 */
function canonicalDeclaration(dashboard) {
  const pick = (from, fields) => {
    const out = {};
    for (const f of fields) if (from[f] !== undefined) out[f] = from[f];
    return out;
  };
  const out = pick(dashboard || {}, DECLARED_FIELDS);
  if (Array.isArray(out.tiles)) out.tiles = out.tiles.map((t) => pick(t || {}, DECLARED_TILE_FIELDS));
  return out;
}

/**
 * The declaration a committed dashboard group was settled for, read back as the spec entry it was authored as (a deep
 * copy: changing it changes nothing stored), or null for a group committed without one. It is what verify compares
 * the spec with and what hydrate writes back; it passes validateDeclaredDashboard as the spec did. The group's
 * originalDeclaration is the only authority: the store keeps it from the attempt that sent, and nothing a consumer
 * state holds stands in for it.
 */
function committedDeclaration(group) {
  const d = group ? group.originalDeclaration : null;
  return d && typeof d === 'object' ? JSON.parse(JSON.stringify(d)) : null;
}

// The root fields both hashes of a dashboard cover. The row's name is one: the name the send leaves must be the name
// proved, or a maker's rename landing after the send (or between the proof's reads) would be certified and published
// as this build's change.
const rootProjection = (dashboardType, global, description, name) => ({
  name: String(name == null ? '' : name),
  dashboardType: dashboardType === undefined ? null : dashboardType,
  global: !!global,
  description: String(description == null ? '' : description),
});
// The root a declared dashboard is written as and proved against: global and Standard, with the resolution's
// description and name (rootName: a create's declared name, an existing dashboard's live one).
const declaredRoot = (r) => rootProjection('Standard', true, r.desiredRoot.description, r.rootName);

/** Read a dashboard by exact id from the service (never the workspace copy); throws what the read threw. */
async function readDashboard(sdk, id) {
  await familiesOf(sdk).session.fetchArtifact(KIND, id, { overwrite: true });
  return (await familiesOf(sdk).session.getArtifact(KIND, id)) || null;
}

const snapshotSha256 = (art) => sha(JSON.parse(JSON.stringify({
  name: art.name, description: art.description, dashboardType: art.dashboardType, entityLogicalName: art.entityLogicalName == null ? null : art.entityLogicalName,
  layoutType: art.layoutType, components: art.components, bag: art.bag,
})));

/**
 * The SDK's own dashboard row codec - the functions its fetch and push use, exported from the bundle root (readDashboardRow,
 * writeDashboardRow, defaultDashboard) - bound to `languageCode`: the language a tile's caption is written and read in. The
 * SDK requires one, and so does this: a dashboard is never modelled in a language nobody resolved (on an organization whose
 * base language is not English a guessed 1033 would model captions the write does not make). Throws `dashboard-unreadable`
 * when the bundle has no codec or the language is not a language code.
 */
function dashboardAdapter(languageCode, key, env) {
  const bundle = env.makerSdk.load();
  const lcid = normalizeLanguageCode(languageCode);
  if (lcid === null) throw stop('dashboard-unreadable', `no language was resolved to read and write dashboard "${key}" in, so it cannot be proved against its saved row`);
  if (['readDashboardRow', 'writeDashboardRow', 'defaultDashboard'].some((f) => typeof bundle[f] !== 'function')) {
    throw stop('dashboard-unreadable', `the SDK offers no reader and writer of a dashboard row, so dashboard "${key}" cannot be proved against its saved row`);
  }
  return {
    toArtifact: (row) => bundle.readDashboardRow(row, lcid),
    fromArtifact: (art) => bundle.writeDashboardRow(art, lcid),
    createDefault: (definition) => bundle.defaultDashboard(definition, lcid),
  };
}

// A dashboard's systemform `type`: 0 a Standard dashboard, 10 an interactive one. Any other type is not a dashboard
// this build reconciles, so it is named as it is and never read as Standard (the SDK's reader would).
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform
const dashboardTypeOf = (type) => (type === 0 ? 'Standard' : type === 10 ? 'Interactive' : `systemform type ${type}`);

/**
 * The dashboard as stored in ONE saved row: `saved` is the row readSystemFormPublication answered with its root fields,
 *   { formid, name, description, formxml, type, objecttypecode }
 * (its RetrieveUnpublished layer, the row systemFormRootLayerSha256 hashes), turned into the SDK's artifact by the
 * SDK's own dashboard row reader (dashboardAdapter) - the very function its fetch uses - so its components and bag are parsed exactly as the
 * SDK's read was. Its content, its type and its table all come from that one GET: a row whose type or table changed
 * after the SDK's read is read as it now is, never with the root of an earlier read. Throws `dashboard-unreadable`
 * when the SDK offers no such adapter or cannot parse the row: without it no proof can be bound to the hashed row.
 */
function savedSnapshot(languageCode, saved, key, env) {
  const adapter = dashboardAdapter(languageCode, key, env);
  let parsed;
  try {
    parsed = JSON.parse(JSON.stringify(adapter.toArtifact({
      formid: saved.formid, name: saved.name, description: saved.description, formxml: saved.formxml, type: saved.type, objecttypecode: saved.objecttypecode,
    })));
  } catch (err) {
    throw stop('dashboard-unreadable', `the saved row of dashboard "${key}" could not be read as a dashboard`, { cause: err });
  }
  return { ...parsed, id: saved.formid, dashboardType: dashboardTypeOf(saved.type), entityLogicalName: parsed.entityLogicalName == null ? null : parsed.entityLogicalName };
}

/**
 * Replace the seed tab's and section's ids in the SDK's freshly generated local seed with the catalog's, and the id of
 * each cell the seed section holds with one derived from the section's id and its ordinal; throws on any other shape.
 *
 * Why the cells: the SDK's default dashboard layout mints a random id for its empty cell on every call, e.g.
 *   section {4fc1...af09} > rows > row > cell [["id","{06f0c1b3-...-fb009c3dbbfa}"],["rowspan","12"],["colspan","2"],...]
 * then, from another call,  cell [["id","{9b2e...}"], ...]
 * so the same declaration gave a different create draft on every run. A create's receipt pins the POST to the hash of
 * that whole draft, and a proven-unsent create continued by a later run must send the same one, so the id is derived
 * (UUIDv5 under the section's catalog id, so the same declaration always gives the same bytes) rather than kept.
 */
function reseedBag(seedBag, tabId, sectionId) {
  const bag = JSON.parse(JSON.stringify(seedBag || {}));
  const found = { tab: [], section: [] };
  const walk = (el) => {
    if (!el || typeof el !== 'object') return;
    if ((el.n === 'tab' || el.n === 'section') && (el.a || []).some((p) => Array.isArray(p) && p[0] === 'id')) found[el.n].push(el);
    for (const child of el.c || []) walk(nodeOf(child));
  };
  walk(bag);
  if (found.tab.length !== 1 || found.section.length !== 1) throw stop('dashboard-seed-unrecognized', 'the SDK seeded a dashboard layout this build does not recognize; nothing was sent');
  found.tab[0].a.find((p) => p[0] === 'id')[1] = braced(tabId);
  found.section[0].a.find((p) => p[0] === 'id')[1] = braced(sectionId);
  let n = 0;
  const rekeyCells = (el) => {
    if (!el || typeof el !== 'object') return;
    const idAttr = el.n === 'cell' ? (el.a || []).find((p) => Array.isArray(p) && p[0] === 'id') : null;
    if (idAttr) {
      idAttr[1] = braced(identity().uuidV5(normalizeGuid(sectionId), JSON.stringify(['dashboard-seed-cell', 1, n])));
      n += 1;
    }
    for (const child of el.c || []) rekeyCells(nodeOf(child));
  };
  rekeyCells(found.section[0]);
  return bag;
}

const newTileComponent = (e) => ({ ...e.component, id: braced(e.controlId), bag: { a: [['id', braced(e.cellId)]], c: [] } });

/**
 * The languages the organization has provisioned (LCIDs, de-duplicated, in the order read), or null when they cannot be read
 * (null, an empty or unusable list, a throw): the build's `provisionedLanguages`. Read only to send again or to prove an attempt an
 * earlier release planned, whose new tiles were sent with a caption in each of them (tileCaptionEdits, withUnansweredCaptions).
 */
async function provisionedLanguagesOf(s) {
  let answered = null;
  try {
    answered = typeof s.provisionedLanguages === 'function' ? await s.provisionedLanguages() : s.provisionedLanguages;
  } catch {
    answered = null;
  }
  const list = Array.isArray(answered) ? [...new Set(answered.map(normalizeLanguageCode).filter((l) => l !== null))] : [];
  return list.length ? list : null;
}

/**
 * The edits that give each tile an attempt of an earlier release creates its caption in every installed language, as that release sent it
 * (plannedInEveryLanguage), on `art` as the SDK holds it once the tiles are added (`sent`: that artifact as the SDK serializes and reads it back); [] when
 * there is no language besides the SDK's own. Only for sending such an attempt again: the plan must be the one it recorded. The SDK has no input for a new
 * cell's other labels, so the edits replace `/bag` with the serialized layout carrying them, each with the text of the SDK's own after it, and move each new
 * tile's component to the position its cell has there.
 */
function tileCaptionEdits(art, sent, r, languages, languageCode) {
  const own = normalizeLanguageCode(languageCode);
  const others = (languages || []).filter((l) => l !== own);
  if (!others.length || !r.additions.length) return [];
  const ids = new Set(r.additions.map((e) => bareId(e.controlId)));
  const captioned = new Set();
  const walk = (el) => {
    if (!el || typeof el !== 'object') return el;
    if (el.n === 'cell') {
      const controls = childrenNamed(el, 'control');
      const id = controls.length === 1 ? bareId(attrOf(controls[0], 'id')) : '';
      if (id && ids.has(id)) {
        const labelsEl = childrenNamed(el, 'labels')[0] || null;
        const labels = childrenNamed(labelsEl, 'label');
        const written = labels.find((l) => normalizeLanguageCode(attrOf(l, 'languagecode')) === own);
        if (!written || captioned.has(id)) throw new Error(`the SDK did not write the caption of the new tile ${id} as modelled`);
        captioned.add(id);
        const text = String(attrOf(written, 'description') == null ? '' : attrOf(written, 'description'));
        const has = new Set(labels.map((l) => normalizeLanguageCode(attrOf(l, 'languagecode'))));
        const added = others.filter((l) => !has.has(l)).map((l) => ({ n: 'label', a: [['description', text], ['languagecode', String(l)]], c: [] }));
        return mapChildren(el, (child) => (child === labelsEl ? { ...child, c: [...(child.c || []), ...added] } : child));
      }
    }
    return mapChildren(el, walk);
  };
  const bag = walk(JSON.parse(JSON.stringify(sent.bag)));
  const positions = new Map((sent.components || []).filter((c) => ids.has(bareId(c.id))).map((c) => [bareId(c.id), c.position]));
  if (captioned.size !== ids.size || positions.size !== ids.size) throw new Error('the SDK did not place every new tile as modelled');
  return layoutEdits(art, bag, positions);
}
// The edits that put `bag` in place of the layout of `art`, and each new tile's component where its cell stands in it (`positions`, by bare control id).
const layoutEdits = (art, bag, positions) => [{ path: '/bag', value: bag }, ...(art.components || []).flatMap((c, k) => (positions.has(bareId(c.id)) ? [{ path: `/components/${k}/position`, value: positions.get(bareId(c.id)) }] : []))];

// The in-place edits of an existing dashboard's bound tiles, as the SDK's updateElement paths and values: one per
// authored part that changes. applyDashboard sends them; intendedDashboard models them.
const inPlaceEdits = (r) => r.entries.filter((e) => e.changed && e.changed.length).flatMap((e) => e.changed.map((part) => ({
  path: `/components/${e.index}/${part}`,
  value: part.startsWith('parameters/') ? e.component.parameters[part.slice('parameters/'.length)] : e.desired[part],
})));

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// The SDK's updateElement on an artifact (a JSON pointer set): an object onto an object merges, anything else replaces.
function setAtPointer(obj, pointer, value) {
  const parts = pointer.split('/').slice(1).map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let at = obj;
  for (const p of parts.slice(0, -1)) {
    if (!isObject(at) && !Array.isArray(at)) throw new Error(`no element at ${pointer}`);
    at = at[p];
  }
  if (!isObject(at) && !Array.isArray(at)) throw new Error(`no element at ${pointer}`);
  const last = parts[parts.length - 1];
  at[last] = isObject(at[last]) && isObject(value) ? { ...at[last], ...value } : JSON.parse(JSON.stringify(value));
}

/**
 * The dashboard the planned send stores, as the SDK will read it back - modelled BEFORE the send with the SDK's own
 * dashboard adapter, so what the proof holds the stored row to is what this build's write makes of it, cell by cell,
 * attribute by attribute: the same edits on the same artifact as applyDashboard (its seed for a create, re-keyed to the
 * catalog ids; the SDK's read of the live row otherwise), then the adapter's own serializer (fromArtifact: the formxml
 * its push sends) and its own reader (toArtifact). That covers what the SDK writes and the declaration does not author:
 * an appended cell's showlabel, rowspan default and label, the seed tab's and section's attributes, the label the SDK
 * adds for a renamed tile (keeping every other one), and the rows it drops or adds. The service stores the formxml it is
 * sent, so the proof after the send compares the stored row with this one exactly, but for the captions the platform adds
 * to a new tile in other languages (withSentLanguageAlone).
 * Answers { intended, captionEdits }: the modelled dashboard, and the caption edits applyDashboard makes after its own, for an attempt
 * of an earlier release alone (tileCaptionEdits; else []). Throws `dashboard-rejected` when the SDK's serializer refuses the planned
 * artifact (nothing was sent).
 */
function intendedDashboard(s, r) {
  const adapter = dashboardAdapter(s.languageCode, s.key, s.env);
  try {
    let art;
    if (r.create) {
      art = JSON.parse(JSON.stringify(adapter.createDefault({ name: s.dashboard.name, ...(r.description ? { description: r.description } : {}), id: r.id })));
      setAtPointer(art, '/bag', reseedBag(art.bag, r.seed.tab, r.seed.section));
    } else {
      art = JSON.parse(JSON.stringify(r.live));
      for (const { path, value } of inPlaceEdits(r)) setAtPointer(art, path, value);
    }
    art.components = [...(art.components || []), ...r.additions.map((e) => JSON.parse(JSON.stringify(newTileComponent(e))))];
    if (!r.create && r.description !== undefined) art.description = r.description;
    const readBack = (row) => JSON.parse(JSON.stringify(adapter.toArtifact({ formid: r.id, name: row.name, description: row.description, formxml: row.formxml, type: row.type, objecttypecode: row.objecttypecode })));
    let intended = readBack(adapter.fromArtifact(art));
    // The SDK names a tile by the caption it is answered, and sends nothing for a name that reads the same: one this account is not shown in the language of the
    // build is written with the layout that holds it.
    const unseen = (r.unshown || new Set()).size > 0 && r.entries.some((e) => r.unshown.has(e.controlId) && e.changed && e.changed.includes('name'));
    const captionEdits = [...(unseen ? layoutEdits(art, intended.bag, new Map(intended.components.filter((c) => r.additions.some((e) => e.controlId === bareId(c.id))).map((c) => [bareId(c.id), c.position]))) : []), ...tileCaptionEdits(art, intended, r, r.tileLanguages, s.languageCode)];
    if (captionEdits.length) {
      for (const { path, value } of captionEdits) setAtPointer(art, path, value);
      intended = readBack(adapter.fromArtifact(art));
    }
    // A create's complete local draft, as applyDashboard must assemble it in the workspace: the one its create receipt
    // pins the POST to (applyDashboard compares the assembled artifact with it, whole, before anything is sent).
    return { intended, captionEdits, ...(r.create ? { createDraft: JSON.parse(JSON.stringify(art)) } : {}) };
  } catch (err) {
    if (err && err.code === 'dashboard-seed-unrecognized') throw err;
    throw stop('dashboard-rejected', `the planned edit of dashboard "${s.key}" could not be written by the SDK; nothing was sent`, { cause: err });
  }
}

/**
 * The pre-send gates on the modelled result (intendedDashboard): refusals, before anything is sent, of a send whose
 * stored result this build could not prove or that would change what it does not own.
 *   - What the declaration authors must come out as declared: the modelled dashboard projects to the projection the
 *     plan sends (an SDK clamp of a declared span, a parameter it rewrites, a seed out of place all fail this);
 *   - for an existing dashboard, everything else must be kept (appendKeepsLayout).
 * Answers the refusal message, or null when the send may go ahead.
 */
function unpreservableSend(s, r, intended, tiles) {
  const managedTypes = new Map(r.entries.map((e) => [e.controlId, e.component.type]));
  const projected = projectDashboard(intended, {
    managed: r.entries.map((e) => ({ key: e.tileKey, id: e.controlId })),
    seedIds: r.create ? [r.seed.tab, r.seed.section] : [],
    languageCode: s.languageCode,
  });
  if (projected.invalid.length || projected.missing.length || projected.duplicated.length ||
    projected.semanticSha256 !== projectionSha256(declaredRoot(r), tiles)) {
    return 'the SDK would not store this change as declared';
  }
  if (!r.create && !appendKeepsLayout(r.live, intended, r.additions.map((e) => e.controlId), managedTypes, s.languageCode)) {
    return 'the SDK would change parts of the dashboard the spec does not own';
  }
  return null;
}

/** The tiles of a resolution as the plan sends them: the semantic projection's input. */
const plannedTiles = (r) => r.entries.map((e) => ({ key: e.tileKey, id: e.controlId, type: e.component.type, cell: e.place.cell, section: e.place.section, tab: e.place.tab, parts: e.desired }));

function resolveComponent(tile, index, resolveTile, toComponent) {
  let component;
  try {
    component = toComponent(resolveTile(tile), index);
  } catch {
    component = null;
  }
  return component && OWNED_PARAMS[component.type] && targetsResolved(component) ? component : null;
}

/**
 * A declared dashboard's binding is settled for its ORIGINAL declaration, the maker's authored input, which nothing else
 * restores: a committed group keeps it as originalDeclaration and an attempt as its recorded declaration. The store
 * makes both optional for families that keep none; a dashboard requires both. One that lacks either was changed outside
 * the build (no released store predates the field), so it is refused (`create-completion-required`, category
 * `dashboard-declaration-missing`) and nothing is migrated: today's spec is not the lost input, and committing a
 * recovered group without one would certify a binding no run can reconcile against. The attempt, its token and the
 * workspace are left as they are.
 */
function requireOriginalDeclaration(key, { committed, pending }) {
  const lacks = (v) => !v || typeof v !== 'object' || Array.isArray(v);
  const missing = committed && lacks(committed.originalDeclaration) ? 'its committed binding'
    : pending && lacks(pending.declaration) ? 'its unfinished attempt' : null;
  if (missing) {
    throw stop('create-completion-required', `the original declaration of dashboard "${key}" is missing from ${missing} in the binding store; it is not reconciled, bound or published until the binding store is restored`, { category: 'dashboard-declaration-missing' });
  }
}

/**
 * The wrapper's preflight (runManagedFeature `preflight`), run on every path before anything is read into the
 * workspace, proved or sent; it reads nothing from the service and writes nothing. Refuses by throwing:
 *   - a committed group or an attempt without its original declaration (requireOriginalDeclaration);
 *   - a retained creation record of this dashboard (`dashboard-creation-record-unsettled`): runManagedFeature
 *     quarantines every id it knows by then - the retained ids, the pin, the name lookup, the catalog id and the
 *     committed and pending roots - so neither a dashboard publish nor an app publish ships any of them;
 *   - a workspace copy with edits the server has not seen, of ANY id this dashboard may be read under: the committed
 *     root, the pending root, the pin, the name lookup and the catalog id. Every read here fetches with overwrite, so
 *     such a copy is checked before the first one. `create-completion-required`, category `workspace-copy-unsent-edits`:
 *     the maker saves the edit into the spec or discards the copy; an identical rerun stops the same way.
 *     A copy the SDK cannot diff reads as edited (hasUnsyncedEdits fails open), so a doubtful copy is never dropped.
 *     The one exception is this build's own create draft, retained when a run stopped after the service acknowledged
 *     the create and before the SDK recorded it (retainedCreateDraft): with a workspace scope, the copy is left as it
 *     is and the rest of the settle reads and writes through an isolated workspace (`s.sdk` from here on).
 */
async function preflightDashboard(s, { committed, pending, effects }) {
  const { key, dashboard, catalog } = s;
  // The maker's own workspace is the one inspected, even when an earlier preflight of this settle already isolated it.
  const sdk = sourceSdkOf(s);
  requireOriginalDeclaration(key, { committed, pending });
  if (s.retainedCreationIds.length) throw stop(CREATION_RECORD_UNSETTLED, `the creation record of dashboard "${key}" is not settled; it is not written or published in this run`);
  const ids = [committed && committed.root.id, pending && pending.root && pending.root.id, dashboard && dashboard.dashboardId, s.resolvedId];
  try { ids.push(catalog.identityFor(KIND, key).derivedId); } catch { /* not in the catalog: resolve stops it */ }
  let isolate = null;
  for (const id of [...new Set(ids.map(normalizeGuid).filter(Boolean))]) {
    if (!(await hasUnsyncedEdits(sdk, KIND, id))) continue;
    const draftSha256 = await retainedCreateDraft(s, id, { committed, pending, effects });
    if (!draftSha256) {
      throw stop('create-completion-required', (await (0, s.env.recovery.unsentCopyMessage)(key, id, pending, sdk)) || `the workspace copy of dashboard "${key}" holds edits that were never sent; save them into the spec or discard the copy before the build reconciles it`, { category: 'workspace-copy-unsent-edits', id });
    }
    isolate = { id, draftSha256 };
  }
  // The retained copy of this build's own acknowledged create is left exactly as it is: every SDK read and write of this
  // settle (and of its publish) goes through an isolated workspace from here on, over the same connection.
  if (isolate) {
    await s.workspaceScope.activateIsolated(isolate);
    s.sdk = s.workspaceScope.currentSdk;
  }
}

/**
 * Whether the edited workspace copy at `id` is this build's own create draft, retained because the run that sent it
 * stopped after the service acknowledged the create and before the SDK recorded it as synced. Answers the recorded
 * draft hash when it is, null otherwise (the caller's unsent-edits refusal stands). It is only when all of these hold:
 *   - `id` is the pending attempt's root and that attempt durably recorded the create's acknowledgement (its receipt,
 *     managed-bindings.js dashboardCreateAcknowledged), or the committed group's root created by this build, whose
 *     record keeps the create evidence (`localCreateDraft`); a create the store proves never started continues (`effects`:
 *     dashboard-create-reopen.js); one whose answer was lost, or a root adopted from one, is the maker's to adopt (retainedAdoption);
 *   - the settle has a workspace scope to isolate the rest of its work in (a caller without one keeps the refusal);
 *   - the SDK reads the copy locally and consistently, as a pending create or a synced copy (creates-local.js), and
 *     the whole artifact hashes to the recorded draft hash. Nothing is normalised first: any change refuses.
 */
async function retainedCreateDraft(s, id, { committed, pending, effects }) {
  const scope = s.workspaceScope;
  if (!scope || typeof scope.activateIsolated !== 'function' || typeof scope.assertSourceUnchanged !== 'function') return null;
  let recorded = null;
  if (pending && pending.root && normalizeGuid(pending.root.id) === id && dashboardCreateAcknowledged(pending)) {
    recorded = pending.dashboardCreate.draftSha256;
  } else if (committed && normalizeGuid(committed.root.id) === id) {
    const rootRec = committed.records.find((x) => x.kind === KIND && x.key === s.key);
    const marker = rootRec && rootRec.origin === 'created' ? rootRec.localCreateDraft : null;
    if (marker && normalizeGuid(marker.rootId) === id) recorded = marker.draftSha256;
  }
  if (!recorded) return (effects && pending?.sendWindow?.notStarted > 0 && await s.env.reopen.reopenedDraft(s, id, { committed, pending, effects })) || (0, s.env.recovery.retainedAdoption)(s, id, { committed, pending }, readSystemFormRootPresence);
  try {
    const art = await (0, s.env.recovery.readRetainedCopy)(sourceSdkOf(s), id);
    return art && typeof art === 'object' && sha(art) === recorded ? recorded : null;
  } catch {
    return null;
  }
}

/**
 * Read and check one declared dashboard: GET only, and every refusal is a coded throw before any write.
 * Answers the resolution plan() turns into the expected proof. The preflight above has already run.
 */
async function resolveDashboard(s, committed, pending) {
  const { dashboard, key, sdk, catalog, approvals } = s;
  const errors = validateDeclaredDashboard(dashboard);
  if (errors.length) throw stop('dashboard-spec-invalid', `declared dashboard "${key}" does not compile: ${errors.join('; ')}`, { errors });

  const records = committed ? committed.records : [];
  const boundId = committed ? bareId(committed.root.id) : '';
  const pin = normalizeGuid(dashboard.dashboardId);
  const named = normalizeGuid(s.resolvedId);
  const others = [pin, named].filter(Boolean);
  if (boundId ? others.some((o) => o !== boundId) : new Set(others).size > 1) {
    throw stop('dashboard-binding-mismatch', `declared dashboard "${key}" is bound to one dashboard and the spec or the name lookup names another; settle which one it is before the build writes it`);
  }
  const derived = catalog.identityFor(KIND, key).derivedId;
  const id = boundId || pin || named || derived;
  const source = boundId ? 'bound' : pin ? 'pinned' : named ? 'named' : 'derived';

  let live = null;
  try {
    live = await readDashboard(sdk, id);
  } catch (err) {
    if (!isNotFound(err)) throw stop('dashboard-unreadable', `dashboard "${key}" could not be read`, { cause: err });
  }
  if (!live) {
    if (source === 'bound') throw stop('dashboard-bound-row-missing', `the dashboard "${key}" is bound to is gone; repair the binding explicitly before it can be recreated`);
    if (source !== 'derived') throw stop('dashboard-pinned-not-found', `the dashboard "${key}" names is not in the environment; remove the id or bind the dashboard`);
    return resolveCreate(s, id, pending);
  }

  let pub;
  try {
    pub = await readSystemFormPublication(requestClientOf(sdk), id, { rootFields: true });
  } catch (err) {
    throw stop('dashboard-published-unreadable', `whether the saved state of dashboard "${key}" is published could not be read`, { cause: err });
  }
  // The root is judged on the saved row the publication read answered - its type and table read in the same GET as
  // its content - and the SDK's read must be that same snapshot (below).
  const snap = savedSnapshot(s.languageCode, pub.saved, key, s.env);
  if (live.dashboardType !== 'Standard' || snap.dashboardType !== 'Standard') throw stop('dashboard-interactive-unsupported', `dashboard "${key}" is not a standard dashboard; only a standard one is reconciled, and it was left as it is`);
  if (!isGlobal(live) || !isGlobal(snap)) throw stop('dashboard-scope-unsupported', `dashboard "${key}" belongs to a table; only a global dashboard is reconciled, and it was left as it is`);
  // The plan below is built from the SDK's read, and its base observation hashes the publication read's saved row: two
  // GETs. They must be one snapshot - content, type and table - or the plan would describe one row and record the hash
  // of another.
  if (snapshotSha256(snap) !== snapshotSha256(live)) {
    throw stop('dashboard-unreadable', `dashboard "${key}" changed while it was read; nothing was sent, run again`);
  }
  // A tile's caption this account is not shown is the one last declared. One it is shown in another language is somebody's when it is neither that text nor what
  // the last proof held: that tile is then compared as it is read, and stops as one changed outside the spec.
  let unshown = new Set();
  if (committed) {
    const tiles = committedProjectionInput(committed).managed;
    const asked = { declaration: committed.originalDeclaration, key, tiles, languageCode: s.languageCode };
    const read = captionsAsDeclared(live, asked);
    unshown = read.unshown;
    const proved = !read.others.size || preservationMatches(projectDashboard(asLastDeclared(committed, live, s.languageCode), { ...committedProjectionInput(committed), languageCode: s.languageCode }), committed.proof.preservationSha256);
    live = proved ? read.art : captionsAsDeclared(live, { ...asked, except: read.others }).art;
  }

  // Before any part is compared with the spec: what was changed is not judged as the spec's or not while it could go live with what is owed.
  if (!pending && owes(committed)) {
    s.earlierDebt = owedRules().earlierDebt(s, pub, committed);
    if (s.earlierDebt === 'pay') return { id };
    owedRules().refuseChangedWhileOwed(s, pub, committed);
  }

  const components = live.components || [];
  const occurrences = new Map();
  components.forEach((c, i) => occurrences.set(bareId(c.id), [...(occurrences.get(bareId(c.id)) || []), i]));
  // A control id on two live cells: an edit by id could land on either, so nothing is written.
  if ([...occurrences.values()].some((at) => at.length > 1)) throw stop('dashboard-live-control-duplicate', `one control id appears on more than one tile of dashboard "${key}"; repair it in Maker first`);

  const layout = layoutOf(live.bag);
  const rootRecord = records.find((r) => r.kind === KIND && r.key === key) || null;
  const refusals = [];
  const refuse = (k, code, message) => refusals.push({ key: k, code, message });
  const claimed = new Set();
  const entries = [];
  const additions = [];
  let writes = 0;
  for (const tile of dashboard.tiles) {
    const tileKey = `${key}/${tile.key}`;
    const component = resolveComponent(tile, 0, s.resolveTile, s.toComponent);
    if (!component) { refuse(tileKey, 'dashboard-tile-unresolved', 'the tile\'s view, chart, url or web resource could not be resolved'); continue; }
    const record = records.find((r) => r.kind === TILE_KIND && r.key === tileKey) || null;
    const recId = record ? bareId(record.id) : '';
    const pinned = normalizeGuid(tile.componentId);
    if (recId && pinned && recId !== pinned) { refuse(tileKey, 'dashboard-tile-binding-mismatch', 'the tile is bound to one control and its componentId names another; repair the binding explicitly'); continue; }
    const controlId = recId || pinned;
    const entry = { tile, tileKey, component, record };
    if (controlId) {
      if (claimed.has(controlId)) { refuse(tileKey, 'dashboard-tile-claimed-twice', 'the tile\'s control is already managed under another key; one control belongs to one key'); continue; }
      claimed.add(controlId);
      const at = occurrences.get(controlId);
      // Never re-added, whatever the approvals: the key already had a control, and a second one would be a
      // replacement the binding never named.
      if (!at) { refuse(tileKey, record ? 'dashboard-tile-missing' : 'dashboard-tile-pinned-not-found', 'the tile this spec manages is not on the dashboard; restore it in Maker or repair the binding explicitly'); continue; }
      const hit = components[at[0]];
      if (hit.type !== component.type) { refuse(tileKey, 'dashboard-tile-type-change', 'the tile\'s type cannot change in place; remove the tile in Maker or give it a new key'); continue; }
      Object.assign(entry, { controlId, index: at[0], place: placeOf(hit, layout), origin: record ? record.origin : 'adopted' });
      entry.liveParts = liveTile(hit, component.type);
      entry.desired = desiredTile(tile, component, entry.liveParts);
      entry.changed = changedParts(entry.liveParts, entry.desired);
      if (entry.changed.length) {
        // Judged only on the parts this run writes: a part someone else changed and the spec leaves alone is theirs.
        if (partsDriftVerdict(record, entry.liveParts, entry.desired) === 'drift' && !isApproved(approvals.overwrite, KIND, tileKey)) {
          refuse(tileKey, 'dashboard-tile-drift', 'an authored part of the tile was changed outside the spec; refresh the spec or approve the overwrite');
          continue;
        }
        writes += 1;
      }
      entries.push(entry);
      continue;
    }
    entry.desired = desiredTile(tile, component, liveTile(component, component.type));
    // A new tile on a dashboard this spec does not manage yet: a live tile showing the same target is almost
    // certainly this tile created by an earlier build, and appending would show it twice.
    if (!committed) {
      const twin = components.find((c) => !claimed.has(bareId(c.id)) && c.type === component.type && sameParams(c.type, liveTile(c, c.type), entry.desired));
      if (twin) { refuse(tileKey, 'dashboard-tile-match-unpinned', 'a live tile already shows this target; set the tile\'s componentId to adopt it'); continue; }
    }
    entry.origin = 'created';
    additions.push(entry);
    entries.push(entry);
    writes += 1;
  }

  if (additions.length && !refusals.length) {
    // A new tile goes AFTER the occupied layout: its position must map to no existing cell, or the SDK overlays that
    // cell with it. The row count of the first section is the first row index no cell can occupy. The SDK appends into
    // that section and, on the way, drops every row of it with no control in any cell (its cleanup of the seed
    // placeholder): an existing empty or spacer row of a maker's layout would be lost, so such a layout is refused.
    const first = firstSection(live.bag);
    const hasControl = (row) => childrenNamed(row, 'cell').some((cell) => childrenNamed(cell, 'control').length > 0);
    if (!first || first.rows.some((row) => !hasControl(row))) {
      for (const e of additions) refuse(e.tileKey, 'dashboard-layout-unsupported', 'a tile cannot be added to this dashboard\'s layout without changing rows it already has; add it in Maker');
    } else {
      const { childIds } = catalog.reserveChildren(KIND, key, { actualRootId: id, children: additions.flatMap((e) => tileChildren(e.tile.key)) });
      const place = { section: bareId(attrOf(first.section, 'id')), tab: bareId(attrOf(first.tab, 'id')) };
      additions.forEach((e, j) => {
        e.controlId = childIds[controlLocator(e.tile.key)];
        e.cellId = childIds[cellLocator(e.tile.key)];
        // A live control that already carries the reserved id is an earlier append whose binding was lost: adopting
        // it is the maker's call (pin it), never a second append under the same id.
        if (occurrences.has(e.controlId)) refuse(e.tileKey, 'dashboard-tile-match-unpinned', 'a live tile already carries the id this build reserves for the tile; set the tile\'s componentId to adopt it');
        e.place = { cell: e.cellId, ...place };
        e.component = s.toComponent(s.resolveTile(e.tile), first.rows.length + j);
      });
    }
  }

  const liveRoot = { description: String(live.description == null ? '' : live.description) };
  const desiredRoot = { description: typeof dashboard.description === 'string' ? dashboard.description : liveRoot.description };
  let description;
  if (desiredRoot.description !== liveRoot.description) {
    if (partsDriftVerdict(rootRecord, liveRoot, desiredRoot) === 'drift' && !isApproved(approvals.overwrite, KIND, key)) {
      refuse(key, 'dashboard-drift', 'the dashboard description was changed outside the spec; refresh the spec or approve the overwrite');
    } else if (desiredRoot.description === '' && !isApproved(approvals.destructive, KIND, key)) {
      refuse(key, 'dashboard-description-clear-not-authorized', 'clearing the dashboard description removes text the dashboard holds; approve the destructive change');
    } else {
      description = desiredRoot.description;
      writes += 1;
    }
  }
  // A dashboard this spec does not manage yet is written only with its typed adoption approval. A pin names the row;
  // it is not the maker's consent to manage it, and the wrapper and the store refuse to bind an existing root without
  // that approval anyway - refusing here keeps the content unwritten rather than written and then left unbound.
  const adoptable = !!committed || s.adoptApproved;
  if (!refusals.length && writes && !adoptable) refuse(key, 'dashboard-adoption-not-authorized', `the dashboard exists and is not yet managed by this spec; approve adopting it first (dashboard:${key})`);
  if (refusals.length) throw stop(refusals[0].code, `declared dashboard "${key}": ${refusals.map((r) => `${r.key}: ${r.message}`).join('; ')}`, { refusals });

  // The spec's name found this dashboard (or a pin or binding did); it is not a rename. The send keeps the live name,
  // and the proof holds the stored row to it.
  const rootName = live.name;
  const resolution = { create: false, id, source, live, unshown, pub, layout, entries, additions, description, desiredRoot, rootName, writes, adoptable, pending: !!pending, inEveryLanguage: plannedInEveryLanguage(pending && pending.expected) };
  return withIntended(s, resolution);
}

/**
 * A resolution with its modelled result (`intended`, intendedDashboard) when it sends anything, after the pre-send
 * gates (unpreservableSend): a send whose result could not be proved, or that would change what the spec does not own,
 * is refused with `dashboard-layout-unsupported` for every tile it would add or edit - nothing sent.
 */
async function withIntended(s, r) {
  if (!r.writes) return r;
  const tileLanguages = r.inEveryLanguage && r.additions.length ? await provisionedLanguagesOf(s) : null;
  if (r.inEveryLanguage && r.additions.length && !tileLanguages) {
    throw stop('dashboard-languages-unreadable', `the languages of the environment could not be read, so the change an earlier release prepared for dashboard "${s.key}" cannot be sent as it was planned; nothing was sent. Run the build again`);
  }
  const { intended, captionEdits, createDraft } = intendedDashboard(s, { ...r, tileLanguages });
  const why = unpreservableSend(s, r, intended, plannedTiles(r));
  if (why) {
    const keys = r.entries.filter((e) => r.create || r.additions.includes(e) || (e.changed && e.changed.length)).map((e) => e.tileKey);
    const refusals = (keys.length ? keys : [s.key]).map((k) => ({ key: k, code: 'dashboard-layout-unsupported', message: `${why}; make this change in Maker` }));
    throw stop('dashboard-layout-unsupported', `declared dashboard "${s.key}": ${refusals.map((x) => `${x.key}: ${x.message}`).join('; ')}`, { refusals });
  }
  return { ...r, tileLanguages, intended: withoutRepeatedCaptions(intended, r.unshown || new Set(), s.languageCode), captionEdits, ...(createDraft ? { createDraft } : {}) };
}

// What a publish still owed means for a dashboard (owed-dashboard.js), loaded only where one is: whether its saved row changed since it was proved, and is live.
const owes = (group) => !!group && !!group.publication && group.publication.state === 'owed';
const owedRules = () => require('./owed-dashboard.js').createOwedRules({ projectDashboard, preservationMatches, committedProjectionInput, savedSnapshot, stop, provedIn });
// An earlier release's debt names no language: the settle finds what comes of it (earlierDebt).
const owesInAnotherLanguage = (group, languageCode) => owes(group) && dashboardProofLanguage(group) !== null && !provedIn(group, languageCode);

/** A dashboard no id names that is not there: it is created under its catalog id, every tile a catalog child of it. */
function resolveCreate(s, id, pending) {
  const { dashboard, key } = s;
  const refusals = [];
  const entries = [];
  dashboard.tiles.forEach((tile, i) => {
    const tileKey = `${key}/${tile.key}`;
    if (tile.componentId !== undefined) { refusals.push({ key: tileKey, code: 'dashboard-tile-pinned-not-found', message: 'the tile names a control on a dashboard this build did not find; remove the componentId or bind the dashboard' }); return; }
    const component = resolveComponent(tile, i, s.resolveTile, s.toComponent);
    if (!component) { refusals.push({ key: tileKey, code: 'dashboard-tile-unresolved', message: 'the tile\'s view, chart, url or web resource could not be resolved' }); return; }
    entries.push({ tile, tileKey, component, origin: 'created', desired: desiredTile(tile, component, liveTile(component, component.type)) });
  });
  if (refusals.length) throw stop(refusals[0].code, `declared dashboard "${key}": ${refusals.map((r) => `${r.key}: ${r.message}`).join('; ')}`, { refusals });
  const { childIds } = s.catalog.reserveChildren(KIND, key, { actualRootId: id, children: [...SEED_CHILDREN, ...dashboard.tiles.flatMap((t) => tileChildren(t.key))] });
  const seed = { tab: childIds[SEED_TAB], section: childIds[SEED_SECTION] };
  for (const e of entries) {
    e.controlId = childIds[controlLocator(e.tile.key)];
    e.cellId = childIds[cellLocator(e.tile.key)];
    e.place = { cell: e.cellId, section: seed.section, tab: seed.tab };
  }
  const description = typeof dashboard.description === 'string' ? dashboard.description : '';
  return withIntended(s, { create: true, id, source: 'derived', seed, entries, additions: entries, description, desiredRoot: { description }, rootName: dashboard.name, writes: 1 + entries.length, adoptable: true, pending: !!pending, inEveryLanguage: plannedInEveryLanguage(pending && pending.expected) });
}

/**
 * The expected proof of a resolution, persisted before the send; { noop: true } when nothing is to be sent or bound.
 * Rebuilt from the same declaration and the same service state it answers the same plan, which is what a continued or
 * resumed attempt (runManagedFeature `continuing` / `resuming`) must reproduce: the root id is the bound, pinned,
 * name-found or catalog id, the child ids are catalog ids, and every hash is of the declaration and the read.
 */
function planDashboard(s, resolution, committed) {
  const r = resolution;
  if (s.earlierDebt === 'pay') return { noop: true };
  const savedSha = r.create ? null : systemFormRootLayerSha256(r.pub.saved);
  const declaration = canonicalDeclaration(s.dashboard);
  if (!r.create && r.writes === 0) {
    if (!r.adoptable) return { noop: true };
    const recorded = committed && r.entries.every((e) => e.record && e.record.intentSha256 === projectionBaseline(e.liveParts).intentSha256);
    const rootRec = committed && committed.records.find((x) => x.kind === KIND && x.key === s.key);
    const rootSame = !!rootRec && rootRec.intentSha256 === projectionBaseline({ description: r.desiredRoot.description }).intentSha256;
    const declared = committed && canonicalJson(committedDeclaration(committed)) === canonicalJson(declaration);
    // A true no-op: the committed group already says what is there and what the spec declares. Whether the published
    // layer is behind the saved one does not matter here: only debt the group already owes is published (below), and
    // a read never makes a debt. Otherwise the group is (re)bound without a content write.
    // A proof that is not one in this build's language is recorded again, which writes only the binding store.
    if (!r.pending && recorded && rootSame && declared && committed.proof.savedSha256 === savedSha && provedIn(committed, s.languageCode) && !s.earlierDebt) return { noop: true };
  }
  const tiles = plannedTiles(r);
  const children = r.entries.map((e) => ({ kind: TILE_KIND, key: e.tileKey, namespaceParentId: r.id, id: e.controlId, associationSha256: associationOf(e.tileKey, e.component.type, e.place) }));
  // What the declaration does not own, as the send leaves it: for a send, the whole modelled result (intendedDashboard)
  // with each managed cell's authored parts taken out - every appended cell's other attributes, labels and parameters,
  // the seed tab and section of a create, and the layout kept around them, which the pre-send gate already held to the
  // live one; with nothing to send, the layout read now. The proof holds the stored row to it exactly.
  const managedTypes = new Map(r.entries.map((e) => [e.controlId, e.component.type]));
  const expected = {
    proofVersion: 1,
    proofSchema: r.inEveryLanguage ? PROOF_SCHEMA : proofSchemaIn(s.languageCode),
    rootId: r.id,
    baseProofSha256: committed ? committed.proof.semanticSha256 : null,
    sentProjectionSha256: projectionSha256(declaredRoot(r), tiles),
    preservationSha256: preservationSha256(r.writes ? r.intended.bag : withoutRepeatedCaptions(r.live, r.unshown || new Set(), s.languageCode).bag, managedTypes, s.languageCode),
    baseObservation: r.create ? null : { rowVersion: null, savedSha256: savedSha },
    children,
  };
  return {
    root: { kind: KIND, key: s.key, id: r.id },
    expected,
    declarationSha256: sha(declaration),
    // The original declaration, recorded with the attempt before the send and committed with the group: a recovery
    // commits this one, not the spec of the run that recovers it.
    declaration,
    // The debt this attempt may create: only for its own content write. A rebind without one owes nothing new.
    publication: r.writes ? { scope: scopeOf(r.id), state: 'owed' } : null,
    completionBytes: completionBound(s, r.entries, declaration),
  };
}

// What one declared dashboard's completion may add to the binding store, from its send to its commit: the expected
// children and receipts the attempt records, then the committed group (one record and one consumer-state entry per
// tile, the root record, proof, publication and seed ids). The store's default reservation (256 KiB plus one copy of
// the declaration) stops covering that at about 250 tiles - each tile adds about 1.2 KiB, nearly all of it fixed-width
// (GUIDs, sha256 hex, small enums) - and a completion beyond its reservation can be refused AFTER its send, leaving a
// saved change that cannot commit. So the plan answers a bound with margin: per tile a fixed 2 KiB (a chart, the tile
// with the most owned parameters, needs about 1.4 KiB), plus four copies of the strings a tile's entries repeat (its
// `<dashboard>/<tile>` key and the app's unique name), and a fixed 64 KiB for the root, proof and publication, plus one
// indented copy of the declaration as the store counts it. Names, URLs and descriptions are kept only in the
// declaration. A bound over the store's COMPLETION_MAX_BYTES is refused by prepareAttempt before anything is written
// or sent. The 1 MiB declaration cap does not keep every dashboard below it (thousands of tiles can exceed it), so a
// very large dashboard is refused before its send rather than sent with a reservation too small for its completion.
const COMPLETION_TILE_BYTES = 2048;
const COMPLETION_FIXED_BYTES = 64 * 1024;
// A create's receipt (the attempt's `dashboardCreate`, about 330 bytes) and the create evidence its committed root keeps
// (`localCreateDraft`, about 300): fixed-width ids and hashes, with margin.
const COMPLETION_CREATE_EVIDENCE_BYTES = 2048;
const COMPLETION_COPY_DEPTH = 8;
function completionBound(s, entries, declaration) {
  const app = textByteLength(String((s.ctx && s.ctx.appUniqueName) || ''));
  let bytes = COMPLETION_FIXED_BYTES + COMPLETION_CREATE_EVIDENCE_BYTES;
  for (const e of entries) bytes += COMPLETION_TILE_BYTES + 4 * (textByteLength(`${s.key}/${e.tileKey}`) + app);
  const text = JSON.stringify(declaration, null, 2);
  return bytes + textByteLength(text) + text.split('\n').length * 2 * COMPLETION_COPY_DEPTH;
}

/**
 * Send the planned change once: a create, or the edits and appends of an existing dashboard, in one push.
 * A create sent through the build's gated, observed connection (the run's publication barrier gates it and the send
 * observer is installed on it) is receipted (createReceipted): the service's answer to the one create POST is recorded
 * in the binding store before the SDK sees it. Without that connection a create is sent as before, with no receipt. On the engine route (a scope of the lease) every create is receipted through the apply's own receipt and its selection's dry create (createWiring), and refused when either is missing.
 */
async function applyDashboard(s, r, { token = null, sendEpoch = null } = {}, engine) {
  const { sdk, key } = s;
  const id = r.id;
  if (!r.writes) return { createdRoot: false, createdTiles: [] };
  let pushed;
  let wire = null; const receipted = r.create && (engine ? (wire = (0, s.env.recovery.createWiring)(s.workspaceScope, engine.receipt, s.barrier)) : receiptable(s, token, sendEpoch));
  try {
    if (r.create) {
      const art = await sdk.createArtifact(KIND, { name: s.dashboard.name, ...(r.description ? { description: r.description } : {}), id });
      // The catalog id is the expected proof's root: a dashboard stored under another id could not be recovered.
      if (normalizeGuid(art && art.id) !== id) throw stop('dashboard-create-id-not-kept', `the SDK did not keep the id of dashboard "${key}"; nothing was sent`);
      await sdk.updateElement(KIND, id, '/bag', reseedBag(art.bag, r.seed.tab, r.seed.section));
      for (const e of r.entries) await sdk.addElement(KIND, id, '/components', newTileComponent(e));
    } else {
      for (const { path, value } of inPlaceEdits(r)) await sdk.updateElement(KIND, id, path, value);
      for (const e of r.additions) await sdk.addElement(KIND, id, '/components', newTileComponent(e));
      if (r.description !== undefined) await sdk.updateElement(KIND, id, '/description', r.description);
    }
    for (const { path, value } of r.captionEdits || []) await sdk.updateElement(KIND, id, path, value);
  } catch (err) {
    if (err && err.code === 'dashboard-create-id-not-kept') throw err;
    throw stop(err && err.code === 'dashboard-seed-unrecognized' ? err.code : 'dashboard-rejected', `the edit of dashboard "${key}" was refused before it was sent`, { cause: err, rules: rulesOf(err) });
  }
  let descriptor = false;
  if (receipted) {
    pushed = await createReceipted(s, r, { token, sendEpoch }, wire);
    descriptor = true;
  } else {
    pushed = r.create ? await pushChecked(sdk, KIND, id) : await pushIfChanged(sdk, KIND, id);
  }
  if (pushed.outcome === 'refused') throw stop('dashboard-rejected', `the edit of dashboard "${key}" was refused`, { rules: pushed.rules || [] });
  if (outcomeUnknown(pushed)) throw (0, s.env.recovery.unknownWriteStop)(s, r, pushed, stop);
  return { createdRoot: r.create && !wroteNothingAnswer(pushed), createdTiles: wroteNothingAnswer(pushed) ? [] : r.additions.map((e) => e.tileKey), ...(descriptor ? { descriptor: true } : {}) };
}

// Whether this create can be receipted: an installed send observer that scopes a create receipt, a barrier that gates the
// connection the push uses (so the create can be pinned to its body), the attempt's token and its send epoch. Without
// all of them the create is sent as before, with no receipt (and a lost answer stays a manual recovery).
function receiptable(s, token, sendEpoch) {
  const observer = s.sendObserver;
  const barrier = s.barrier;
  return !!(observer && typeof observer.withDashboardReceiptView === 'function' && observer.installed
    && barrier && typeof barrier.pinCreate === 'function' && typeof barrier.gatesTransport === 'function' && barrier.gatesTransport()
    && typeof token === 'string' && token && Number.isSafeInteger(sendEpoch) && sendEpoch > 0);
}

/**
 * The receipted create of a dashboard. In order:
 *   1. the artifact the workspace now holds must be, whole, the draft intendedDashboard modelled (`r.createDraft`): any
 *      other content (an edit made to the copy meanwhile, an SDK assembly the model does not reproduce) is refused
 *      before anything is sent (`create-local-draft-changed`);
 *   2. the body the SDK's push sends for that draft is worked out without sending it (create-request-body.js);
 *   3. the draft's and the body's hashes are recorded on the attempt (noteDashboardCreateDraft) before the POST;
 *   4. the create POST is pinned to exactly that body (a different body is refused with no request sent) and sent inside
 *      the observer's receipt scope (a view of the SDK, withDashboardReceiptView), which records its dispatch before it leaves and the service's answer before the SDK
 *      sees it. A store failure there is raised as itself after the push, never read as the push's own outcome.
 */
async function createReceipted(s, r, { token, sendEpoch }, wire) {
  const { sdk, key, store, barrier } = s;
  const id = r.id;
  const changed = (why, extra = {}) => stop('create-local-draft-changed', `the local copy of dashboard "${key}" is not the draft this build assembled (${why}); nothing was sent`, { id, ...extra });
  if (!r.createDraft || typeof r.createDraft !== 'object') throw changed('no draft was modelled');
  const local = await familiesOf(sdk).session.getArtifact(KIND, id);
  if (canonicalJson(local) !== canonicalJson(r.createDraft)) throw changed('the assembled copy differs from the modelled one');
  let body; try { body = await (0, s.env.expectedCreateBody)(sdk, { kind: KIND, collection: 'systemforms', idField: 'formid', load: 'write' }, id, r.createDraft, ...(wire ? [wire.dry] : [])); }
  catch (err) { throw changed('the body its create would send could not be worked out', { cause: err }); }
  // The maker's copy an isolated scope keeps (a refused create continued, preflightDashboard) must still be, whole, the draft it
  // was isolated as when its create is sent again: checked here, after the local work and just before the send. Not asked
  // when the scope is not isolated, so a create from the maker's own workspace takes no turn more than it did.
  if (s.workspaceScope && s.workspaceScope.isolated) await s.workspaceScope.assertSourceUnchanged();
  const want = canonicalJson(body);
  const bodySha256 = textSha256(want);
  const runReceipt = wire ? wire.prepare({ rootId: id, draftSha256: sha(r.createDraft), bodySha256 }) : void store.noteDashboardCreateDraft(token, { sendEpoch, rootId: id, draftSha256: sha(r.createDraft), bodySha256 });
  const pin = barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id, matches: (b) => canonicalJson(b) === want });
  let pushed;
  try {
    pushed = await (runReceipt ? runReceipt((f) => pushChecked(f, KIND, id)) : s.sendObserver.withDashboardReceiptView({ store, token, sendEpoch, rootId: id, bodySha256 }, (view) => pushChecked(view(sdk), KIND, id)));
  } finally {
    pin.release();
  }
  if (pin.refused) throw changed('the create the push sent was not the one recorded');
  return pushed;
}

/**
 * The bare control ids of the tiles this attempt created, on whose cells the platform adds captions of its own in other
 * languages:
 *   - this run's own send: those applyDashboard answers it added (`applied.createdTiles`);
 *   - a recovered create (no base observation): every expected tile, all created with the root;
 *   - a recovered append: the tiles of the attempt's own declaration that no componentId pins and no record of the
 *     committed group binds - exactly the ones resolveDashboard appends.
 */
function createdTileIds(s, expected, applied, { recovering, created, declaration, committed }) {
  let keys;
  if (!recovering) {
    keys = (applied && applied.createdTiles) || [];
  } else if (created) {
    keys = expected.children.map((c) => c.key);
  } else {
    const bound = new Set(((committed && committed.records) || []).filter((r) => r.kind === TILE_KIND).map((r) => r.key));
    const tiles = declaration && Array.isArray(declaration.tiles) ? declaration.tiles : [];
    keys = tiles.filter((t) => t && !normalizeGuid(t.componentId) && !bound.has(`${s.key}/${t.key}`)).map((t) => `${s.key}/${t.key}`);
  }
  return new Set(expected.children.filter((c) => keys.includes(c.key)).map((c) => bareId(c.id)));
}

/**
 * The preservation hash of the stored row with the captions of the tiles this attempt created (`ids`, createdTileIds) that were not answered put back as they
 * were sent (withUnansweredCaptions), for the proof to match with the expected model; null when no tile was created or a created cell is no candidate for it.
 * Only for an attempt an earlier release planned, and only when the row as read does not already match. When the languages of the organization cannot be read, the
 * proof cannot be made either way: that is `dashboard-languages-unreadable`, a read to retry, and not a content mismatch.
 */
async function withSentTileCaptions(s, saved, projected, ids) {
  if (!ids.size) return null;
  const languages = await provisionedLanguagesOf(s);
  if (!languages) throw stop('dashboard-languages-unreadable', `the languages of the environment could not be read, so dashboard "${s.key}" could not be proved; it was left as it is and was not bound or published. Run the build again`);
  const bag = withUnansweredCaptions(saved.bag, ids, languages, s.languageCode);
  return bag ? preservationSha256(bag, new Map(projected.tiles.map((t) => [t.id, t.type])), s.languageCode) : null;
}

/**
 * The all-or-error proof of the stored dashboard against `expected` alone (a recovery has no plan): every expected
 * control once, in its expected cell, section and tab with its type; for a create, the catalog seed tab and section
 * in their roles; the managed projection exactly the one sent; everything the declaration does not own exactly as
 * before.
 */
async function proveDashboard(s, expected, applied, { token = null, recovering = false, declaration } = {}) {
  const { sdk, key, store } = s;
  const id = expected.rootId;
  let art;
  let pub;
  try {
    art = await readDashboard(sdk, id);
  } catch (err) {
    throw stop('dashboard-unreadable', `dashboard "${key}" was written and could not be read back to prove it`, { cause: err });
  }
  try {
    pub = await readSystemFormPublication(requestClientOf(sdk), id, { rootFields: true });
  } catch (err) {
    throw stop('dashboard-published-unreadable', `whether the saved state of dashboard "${key}" is published could not be read`, { cause: err });
  }
  // A dashboard this build created and could not prove is a row nothing binds, publishes or adds to the solution, so
  // every refusal below names it. The remedy depends on whose row it is. Only this build's own answer to its create -
  // this run's (`applied.createdRoot`) or one the pending attempt durably recorded before a run stopped - says the row
  // under the catalog id is this build's: then removing it is the one remedy that works (the next run resumes the
  // create under the same id and settles it; adopting it as stored is no remedy: the next run proves the same pending
  // create again and stops the same way, `--authorize "adopt:dashboard:<key>"` or not). A PLANNED create
  // (`expected.baseObservation === null`) is no such receipt, nor is the catalog id or a read of the row: someone else
  // may have created a row under that id while this build's own create was not applied, and advice to delete it would
  // delete their work. Then the stop names the row and asks for it to be inspected, never deleted.
  const created = expected.baseObservation === null;
  const { committed, pending } = store.readGroup(KIND, key);
  const attempt = recovering ? (pending && (!token || pending.token === token) ? pending : null) : null;
  // The root create is acknowledged only by this build's own answer to its create, never by a read: the shared rule
  // (managed-bindings.js rootCreateAcknowledged) that consent and the commit apply too. A recovered attempt counts it
  // only when the attempt itself durably recorded that acknowledgement - its create receipt, or the saved answer -
  // before the run stopped. This run's receipted create (`applied.descriptor`) counts it only when the receipt was
  // recorded; a create sent without a receipt (no observed connection) counts this run's own answer, as before.
  const current = !recovering && applied && applied.descriptor && pending && token && pending.token === token ? pending : null;
  const rootCreateAcknowledged = recovering
    ? created && !!attempt && storeRootCreateAcknowledged(attempt)
    : applied && applied.descriptor ? created && !!current && storeRootCreateAcknowledged(current)
      : !!(applied && applied.createdRoot);
  const orphan = !created ? ''
    : rootCreateAcknowledged
      ? `. This build created dashboard ${id} and nothing binds it: delete it (in Maker, or by its id), then run the build again to create it anew`
      : `. Dashboard ${id} is the one this build planned to create, and nothing binds it, but the build cannot tell who created the row stored under that id: inspect it in Maker, as it may be someone else's work`;
  if (!art || art.dashboardType !== 'Standard' || !isGlobal(art)) throw stop('dashboard-stored-mismatch', `the stored dashboard "${key}" is not a global standard dashboard${orphan}`);
  // Everything below is proved on the saved row the publication read answered - its content, type and table from one
  // GET, the row whose hash becomes the committed savedSha256 and the publication's desired hash - never on the SDK's
  // earlier read of it: a change landing between the two GETs would otherwise be published without ever being proved.
  const read = captionsAsDeclared(savedSnapshot(s.languageCode, pub.saved, key, s.env), { declaration, key, tiles: expected.children, languageCode: s.languageCode });
  const saved = withoutRepeatedCaptions(read.art, read.unshown, s.languageCode);
  let seedIds = [];
  if (created) {
    const { childIds } = s.catalog.reserveChildren(KIND, key, { actualRootId: id, children: SEED_CHILDREN });
    seedIds = [childIds[SEED_TAB], childIds[SEED_SECTION]];
  }
  const projected = projectDashboard(saved, { managed: expected.children.map((c) => ({ key: c.key, id: c.id })), seedIds, languageCode: s.languageCode });
  if (projected.invalid.some((code) => code === 'dashboard-interactive-unsupported' || code === 'dashboard-scope-unsupported')) {
    throw stop('dashboard-stored-mismatch', `the stored dashboard "${key}" is not a global standard dashboard${orphan}`);
  }
  const missing = projected.missing.map((k) => (k === 'seed' ? key : k));
  const mismatch = [...projected.duplicated];
  const found = [];
  for (const t of projected.tiles) {
    const child = expected.children.find((c) => c.key === t.key);
    if (associationOf(t.key, t.type, t) !== child.associationSha256) { mismatch.push(t.key); continue; }
    found.push({ child, parts: t.parts, place: { cell: t.cell, section: t.section, tab: t.tab }, type: t.type });
  }
  if (missing.length) throw stop('create-completion-required', `a part of dashboard "${key}" is not on the stored dashboard (${missing.join(', ')}); ${created ? 'it was not bound or published' : 'complete or remove it in Maker, then run again'}${orphan}`);
  if (mismatch.length) throw stop('dashboard-stored-mismatch', `the stored dashboard "${key}" does not hold what was written (${mismatch.join(', ')}); ${created ? 'it was not bound or published' : 'check the dashboard'}${orphan}`);
  const semantic = projected.semanticSha256;
  // What is stored now is not what was sent, or anything the spec does not own differs from what the send was modelled
  // to leave (expected.preservationSha256, intendedDashboard): an attribute of an appended cell or of the seed, a label,
  // a foreign cell, a row. Binding or publishing it would claim content this build never wrote - after a crash,
  // someone's edit made since. The committed preservation is then the stored row's, as projectDashboard answers it to
  // verify and hydrate. An attempt an earlier build of this release planned recorded the raw hash (preservationMatches).
  // This proof holds the saved row AS READ, captions in every language that is answered, and never the publication view (savedCompared), which sets aside captions
  // in a language the published read does not return: a maker's caption with text, added between the send and this read, would be certified and published as
  // this build's. Only these are set aside: the EMPTY caption on a tab or section (isPlatformEmptyCaption), and on the tiles this attempt created a caption in
  // another language than the one sent (withSentLanguageAlone), which the platform adds itself and whose text cannot be told from somebody's. First, though, every
  // created cell must hold the caption sent, plain and once (createdCaptionProblem), or, where this account is answered it in another language alone, no other text
  // there: both hashes set the sent one aside, so neither can see it go. A recovery compares the same way; an attempt an earlier release planned sent a caption in
  // every language and is held to all of them that this account is answered (withUnansweredCaptions).
  const sentInEvery = plannedInEveryLanguage(expected);
  const createdIds = createdTileIds(s, expected, applied, { recovering, created, declaration, committed });
  const unshaped = [...createdCaptionProblems(saved.bag, createdIds, s.languageCode, sentInEvery), ...[...read.others].filter((t) => createdIds.has(t))];
  const sentKeys = (ids) => expected.children.filter((c) => ids.includes(bareId(c.id))).map((c) => c.key).join(', ');
  if (unshaped.length) {
    throw stop('create-completion-required', `the stored dashboard "${key}" does not hold the captions this build sent on its new tiles (${sentKeys(unshaped)}): the caption in the language of the build is missing, a caption has another form than the one sent, or the one this account is shown in another language is not the text sent; it was not bound or published${orphan}`);
  }
  if (semantic !== expected.sentProjectionSha256 || !(preservationMatches(projected, expected.preservationSha256) ||
    (sentInEvery ? await withSentTileCaptions(s, saved, projected, createdIds)
      : preservationSha256(withSentLanguageAlone(saved.bag, createdIds, s.languageCode), new Map(projected.tiles.map((t) => [t.id, t.type])), s.languageCode)) === expected.preservationSha256)) {
    throw stop('create-completion-required', `the stored dashboard "${key}" is not the one this build sent; it was not bound or published${orphan}`);
  }
  const preserved = projected.preservationSha256;

  const prior = (kind, k) => (committed ? committed.records.find((x) => x.kind === kind && x.key === k) : null);
  // A record this group does not hold yet claims `created` only when this attempt's root create is acknowledged (the
  // store allows `created` on nothing else): tiles appended to a dashboard that already existed are `adopted`, the
  // dashboard being someone else's row this build now manages. A recovered one (a lost answer) is adopted too.
  const originOf = (kind, k, createdNow) => {
    const old = prior(kind, k);
    if (old) return old.origin;
    return rootCreateAcknowledged && createdNow ? 'created' : 'adopted';
  };
  const record = (kind, k, rid, parts, extra) => ({
    formatVersion: 1, appUniqueName: s.ctx.appUniqueName, environmentFingerprint: s.ctx.environmentFingerprint,
    kind, key: k, id: rid, ...projectionBaseline(parts), ...extra,
  });
  // On a recovered create every expected child was created with the root; otherwise only this run's own additions.
  const createdTiles = new Set(recovering ? (created ? expected.children.map((c) => c.key) : []) : ((applied && applied.createdTiles) || []));
  const records = [
    ...found.map(({ child, parts }) => record(TILE_KIND, child.key, child.id, parts, { origin: originOf(TILE_KIND, child.key, createdTiles.has(child.key)), parentKey: key })),
    record(KIND, key, id, { description: String(saved.description == null ? '' : saved.description) }, { origin: originOf(KIND, key, created) }),
  ];
  // A recovered create no answer acknowledged asks the store for its isolated draft's digest (dashboard-retained-draft.js).
  if (recovering && !rootCreateAcknowledged) (0, s.env.recovery.requestRetainedDigest)(s, attempt, records[records.length - 1]);
  // The debt's desired hash is the one the shared `dashboard` layer reader answers, so publishManagedScope compares like with like:
  // of the saved row as compared with the published one, in the language of this proof (dashboardLayerHashes). The proof's savedSha256 stays
  // the hash of the saved row as read - it says which saved layer was proved, and compares with no other layer.
  const savedSha = systemFormRootLayerSha256(pub.saved);
  const layers = dashboardLayerHashes(pub, normalizeLanguageCode(s.languageCode) || DEFAULT_LCID);
  const desiredSha = layers.savedSha256;
  // Live in the language of this proof, and in every other the published read carries: a publish owed for a text in another one is not paid by this one.
  // A caption this account is not shown can not be seen live: what was written is then published, and not taken for published.
  const live = pub.state === 'equal' && desiredSha === layers.publishedSha256 && !layers.captionsUnseen && !read.unshown.size;
  const scope = scopeOf(id);
  const notNeeded = { scope, state: 'not-needed', desiredSha256: null, dispatchToken: null };
  // Publication provenance: a debt is owed only for THIS attempt's proved content write (its planned publication - the
  // attempt record's when recovering, this run's plan otherwise), or carried over unchanged from the committed group's
  // own unsent debt. A saved layer read ahead of the published one is someone's draft (a Maker save, another tool's
  // write) and never becomes this build's debt: publishing it would put live what the build did not write.
  const plannedPub = recovering ? (attempt ? attempt.publication : null) : (s.lastPlan ? s.lastPlan.publication : null);
  let publication = notNeeded;
  if (plannedPub && plannedPub.state === 'owed') {
    publication = live ? notNeeded : { scope, state: 'owed', desiredSha256: desiredSha, dispatchToken: null };
  } else if (owes(committed) && !live && !(committed.proof.savedSha256 !== savedSha && owedRules().layersAgreeWhole(s, pub, committed))) {
    // What an earlier release's proof owes was hashed as that release compares the layers; owed of the same saved row, it is taken over as this proof does.
    const owed = committed.publication.desiredSha256;
    publication = { ...committed.publication, desiredSha256: owed === dashboardLayerHashes(pub, dashboardProofLanguage(committed)).savedSha256 ? desiredSha : owed };
  }
  // The declaration this attempt was sent with: the one the attempt recorded before the send (the wrapper's
  // `declaration`; on a recovery always the attempt's), never rebuilt from today's spec. It must be the one the
  // attempt's declaration hash names, or the commit would bind a declaration the attempt was not planned with. The
  // store commits the attempt's recorded one as the group's originalDeclaration; the consumer state never holds a copy.
  // An attempt without one never reaches here (the preflight refuses it: requireOriginalDeclaration), and a declaration
  // absent here is refused as well, so no group commits without its original.
  const sentDeclarationSha = recovering ? (attempt ? attempt.declarationSha256 : null) : (s.lastPlan ? s.lastPlan.declarationSha256 : null);
  if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
    throw stop('create-completion-required', `dashboard "${key}" has no recorded original declaration; it was not bound or published`, { category: 'dashboard-declaration-missing' });
  }
  if (sha(declaration) !== sentDeclarationSha) {
    throw stop('create-completion-required', `the declaration recorded for dashboard "${key}" is not the one its change was planned with; it was not bound or published`);
  }
  return {
    savedProof: { savedSha256: savedSha },
    // Acknowledged only by this build's own answer to its create (rootCreateAcknowledged above): never on a recovery,
    // never from a read. The store refuses it, too, for a receipted create whose receipt was not recorded.
    acknowledgedRoot: !recovering && rootCreateAcknowledged,
    records,
    proof: { savedSha256: savedSha, semanticSha256: semantic, preservationSha256: preserved, expectedChildrenSha256: expected.children.length ? sha(expected.children) : null },
    consumerState: {
      tiles: Object.fromEntries(found.map(({ child, place, type }) => [child.key, { id: child.id, type, cell: place.cell, section: place.section, tab: place.tab }])),
      seedIds,
    },
    publication,
    proofSchema: proofSchemaIn(s.languageCode),
  };
}

/**
 * A declared dashboard's settle and publish over the ports this instance is handed; every other member is the module's own and
 * reads nothing. An instance keeps no state of its own: what a run holds lives in the ports (the managed feature contract's
 * halt and pins, the recovery workspace's scopes), so a host hands the SAME instances its other callers use.
 *   contract            { runManagedFeature, publishManagedScope } of the managed feature contract instance the host keeps
 *   recovery            the recovery workspace instance (dashboard-recovery-workspace.js) whose scopes the build opens: a scope
 *                       one instance opened is unknown to another, so its runner, publication and recovered draft would be lost
 *   expectedCreateBody  (sdk, family, id, draft, dry?) the body a create would send (engine/managed/create-request-body.js)
 *   reopen              { reopenedDraft } the create reopen (dashboard-create-reopen.js), asked only for a create the store proves
 *                       never started; called as a method of its port, as the library called it on its sibling module
 *   makerSdk            { load() } the maker SDK module, whose dashboard row codec reads and writes a row (dashboardAdapter)
 * @param {{ contract: object, recovery: object, expectedCreateBody: Function, reopen: { reopenedDraft: Function }, makerSdk: { load: Function } }} ports
 */
function createDashboardReconcile(ports) {
  const env = takeHandIns('createDashboardReconcile', ports, {
    contract: ['runManagedFeature', 'publishManagedScope'],
    recovery: ['readRetainedCopy', 'runnerOf', 'permitFacet', 'createWiring', 'retainedAdoption', 'unsentCopyMessage', 'requestRetainedDigest', 'requireRetainedPresent', 'unknownWriteStop'],
    expectedCreateBody: null,
    reopen: ['reopenedDraft'],
    makerSdk: ['load'],
  }, ['contract', 'recovery', 'expectedCreateBody']);

  /**
   * Settle one declared dashboard on the managed settlement. Arguments:
   *   dashboard            the spec entry (`reconcile: "declared"`);
   *   catalog              the plan's create catalog (creates-catalog.js createIntentCatalog), holding this dashboard's
   *                        intent: { catalogKind: 'dashboard', key: dashboardKey(dashboard), scope, declaration };
   *   sdk                  the maker SDK, its `dataverse` client behind the run's publication barrier;
   *   store, barrier, halt the managed binding handle, the run's publication barrier, the build's halt factory;
   *   resolveTile, toComponent   the build's dashboardTileOpts and dashboardComponent;
   *   retainedCreationIds  the ids the dashboard creation record still retains for this dashboard's name: the build's
   *                        openDashboardCreations(...).idsOf(dashboard.name) (dashboard-creation-records.js), [] when it
   *                        answers none. Any of them stops it with `dashboard-creation-record-unsettled`;
   *   resolvedId           for a dashboard no committed group binds, the one id the build's name lookup singled out -
   *                        findDashboardsByName(sdk, dashboard.name) in sdk-build.js, narrowed to this app's solution when
   *                        it answers several - or none. It is where the dashboard is looked for, never consent to manage it;
   *   approvals            { adopt, overwrite, destructive }: the --authorize sets, keyed `dashboard:<key>` (and
   *                        `dashboard:<key>/<tile>` for a tile's overwrite). `adopt` holding `dashboard:<key>` is the
   *                        ONLY consent to manage a dashboard this build did not create (a pin is not);
   *   ensureMembership     solution membership of the root ({ root, records, recovering });
   *   sendObserver         the build-wide send observer (managed-feature-contract.js createAttemptSendObserver, installed
   *                        on the client every send goes through), or none: with it, an attempt proven unsent continues,
   *                        and a create sent through the barrier's gated connection is receipted (applyDashboard);
   *   workspaceScope       the dashboard workspace scope (dashboard-recovery-workspace.js withDashboardWorkspaceScope over
   *                        `sdk`), or none: with it, a workspace copy that is exactly this build's own acknowledged create
   *                        draft is kept as it is and the settle works in an isolated workspace instead
   *                        (preflightDashboard); without it such a copy stops as any other unsent edit does. A scope opened
   *                        over the lease's coordinator (engine route) runs the attempt on its bound runner (runnerOf);
   *   rootPresence         'present' when the caller has just read the pending create's row in both layers (gone-create.js): it is not read twice;
   *   provisionedLanguages the organization's languages: an async function answering LCIDs (the build's
   *                        `() => readProvisionedLanguages(env)`, dataverse-auth.js) or the list itself. Read only to send
   *                        again, or to prove, a change an earlier release planned (plannedInEveryLanguage);
   *   ctx                  { appUniqueName, environmentFingerprint } the records are written for.
   * Answers runManagedFeature's { result, committedGroup } plus { key, id }. Every failure throws the build's halt, and
   * every id this dashboard is known by stays quarantined for the run (no dashboard publish, no app publish of it).
   *
   * What an answer means, by how this build came to hold the dashboard:
   *   - inspection: a dashboard no group binds that already matches the spec, without `dashboard:<key>` adoption
   *     approval, answers { result: { noop: true } } and committedGroup null. It is read, never bound, never published;
   *   - acknowledged create: this run's own create answer acknowledged the new root; the root and its tiles commit with
   *     origin `created`, and only their write is owed a publication;
   *   - committed ownership: a group already binds the dashboard; a run writes only what the spec authors, proves the rest
   *     unchanged, and owes a publication only for its own proved write;
   *   - unacknowledged adoption: an existing dashboard, or a created root whose create answer was lost, binds only with
   *     `dashboard:<key>` adoption approval (its records origin `adopted`); without it nothing is bound or published, and
   *     an attempt and its proof are kept for the run that has the approval.
   */
  async function settleDeclaredDashboard(args) {
    const { dashboard, catalog, sdk, store, halt, ensureMembership } = args || {};
    const barrier = args.barrier || store;
    const key = dashboardKey(dashboard);
    const s = {
      dashboard, key, catalog, sdk, store,
      // This instance's ports (createDashboardReconcile), read by the steps below that send, read the maker SDK or the recovery workspace.
      env,
      // The run's publication barrier and the build's send observer, read by a create's receipt (applyDashboard), and the
      // workspace scope a retained create draft is isolated in (preflightDashboard); `s.sdk` becomes its isolated SDK then.
      barrier: args.barrier || null,
      sendObserver: args.sendObserver || null,
      workspaceScope: args.workspaceScope || null,
      resolveTile: args.resolveTile, toComponent: args.toComponent,
      retainedCreationIds: (args.retainedCreationIds || []).map(normalizeGuid).filter(Boolean),
      resolvedId: args.resolvedId || null,
      approvals: args.approvals || {},
      ctx: args.ctx || {},
      // The SDK's language as it was resolved for this build, and null when it was given none: the adapter then refuses before
      // anything is read or sent (dashboardAdapter), never labels a tile in a language nobody resolved.
      languageCode: normalizeLanguageCode(sdk && sdk.languageCode),
      provisionedLanguages: args.provisionedLanguages,
      lastPlan: null,
    };
    s.adoptApproved = isApproved(s.approvals.adopt, KIND, key) === true;
    const label = `declared dashboard "${key}"`;
    // Every row id this dashboard may be: the retained creation ids, the pin, the name lookup and the catalog id. The
    // wrapper registers them first and adds the committed and pending roots itself.
    const known = [...s.retainedCreationIds, normalizeGuid(dashboard && dashboard.dashboardId), normalizeGuid(s.resolvedId)];
    try { known.push(catalog.identityFor(KIND, key).derivedId); } catch { /* not in the catalog: resolve stops it below */ }
    const knownIds = [...new Set(known.filter(Boolean))];
    let resolution = null;
    let id = null;
    let run, runner;
    try {
      // On the engine route the scope's bound runner (runnerOf), which supplies the owner itself: no owner or observer is handed.
      run = await ((runner = (0, env.recovery.runnerOf)(s.workspaceScope)) || env.contract.runManagedFeature)({
        phase: 'dashboards', family: KIND, key, label, knownScopes: [], knownIds, store, barrier, halt,
        ...(args.sendObserver ? { sendObserver: args.sendObserver } : {}),
        adoptionApproved: s.adoptApproved,
        // The catalog's incarnation token of this key: a plan made before its root was retired again is refused by the store
        // under the lease (prepareAttempt `incarnation`), never prepared under a retired root.
        incarnation: catalog && typeof catalog.incarnationOf === 'function' ? catalog.incarnationOf(KIND, key) : undefined,
        // A publish of this dashboard that an earlier run may have sent and not confirmed is confirmed read-only (the
        // registered layer readers over the SDK's client) before a requested change; without the client every such run
        // stops, and the documented settle-then-publish sequence never reaches its publisher.
        client: requestClientOf(sdk),
        readers: LAYER_READERS,
        preflight: async ({ committed, pending, effects }) => preflightDashboard(s, { committed, pending, effects }),
        // A create names its root id (the catalog id), so an attempt whose create no answer acknowledged is resumed when
        // both layers of that row read absent; a read that fails is the wrapper's hold (never caught here). A recovered draft's row read present at preflight stops instead (requireRetainedPresent): its approval adopts, it never creates again.
        resumeCreate: async ({ pending }) => {
          const root = args.rootPresence || await readSystemFormRootPresence(requestClientOf(sdk), pending.root.id);
          if (root === 'absent') (0, env.recovery.requireRetainedPresent)(s, pending.root.id);
          return { root };
        },
        resolve: async ({ committed, pending }) => {
          if (!catalog || typeof catalog.identityFor !== 'function') throw stop('dashboard-spec-invalid', `${label} has no create catalog`);
          resolution = await resolveDashboard(s, committed, pending);
          id = resolution.id;
          return resolution;
        },
        plan: async ({ resolution: r, committed }) => {
          s.lastPlan = planDashboard(s, r, committed);
          return s.lastPlan;
        },
        apply: async ({ resolution: r, token, sendEpoch }, receipt) => applyDashboard(s, r, { token, sendEpoch }, runner ? { receipt } : undefined),
        prove: async ({ token, expected, applied, recovering, declaration }) => { id = expected.rootId; return proveDashboard(s, expected, applied, { token, recovering, declaration }); },
        // A retained create draft (preflightDashboard) must still be exactly as recorded when this settle binds: checked
        // before membership and again just before the commit. Neither claims a lock on the copy; it is never overwritten,
        // so a later edit survives and the next run sees it.
        ensureMembership: s.workspaceScope && typeof ensureMembership === 'function'
          ? async (...a) => { await s.workspaceScope.assertSourceUnchanged(); return ensureMembership(...a); }
          : ensureMembership,
        ...(s.workspaceScope ? { beforeCommit: async () => s.workspaceScope.assertSourceUnchanged() } : {}),
      });
    } catch (err) {
      // Second belt (the wrapper is the first): a dashboard that did not settle, whatever step failed, keeps every row
      // id it is known by withheld for the run - the bound, pinned, name-found, catalog and resolved ids. The wrapper
      // quarantines only the steps whose failure leaves the saved state unproved and holds an attempt it sent; an
      // earlier owed publish of a known row must not ship through the app publish while this declaration is stopped
      // either. A new dashboard no id names yet has no row to withhold.
      const stored = [];
      try {
        const { committed, pending } = store.readGroup(KIND, key);
        if (committed) stored.push(committed.root.id);
        if (pending && pending.expected) stored.push(pending.expected.rootId);
      } catch { /* an unreadable group: the wrapper already fenced what it could name */ }
      const ids = [...new Set([...knownIds, normalizeGuid(id), ...stored.map(normalizeGuid)].filter(Boolean))];
      if (ids.length && typeof barrier.quarantine === 'function') {
        try { barrier.quarantine(ids.map(scopeOf), ids, `${label} (it did not settle)`); } catch { /* the halt below still stops the build */ }
      }
      throw err;
    }
    return { ...run, key, ...(s.earlierDebt === 'pay' ? { payFirst: true } : {}), id: id || (run.committedGroup && run.committedGroup.root.id) || null };
  }

  // The SDK's publishArtifact answers by VALUE, never by a throw. Its PublishResult, as this path receives it:
  //   { type: 'dashboard', id, shipped: false, publish: { kind: 'submitted' }, publishScope: { envelope, targetIds } }
  //       PublishXml was accepted. `shipped` is true only after the SDK's own optional read-back ('verified'), which
  //       this path does not request: publishManagedScope reads the layers back itself, and judges a returned answer
  //       by its `publish.kind`, not by `shipped`.
  //   { type: 'dashboard', id, shipped: false, publish: { kind: 'failed', error } }
  //       refused, or no usable answer. A 503 can arrive after the service applied the publish, so this is NOT a
  //       request known not to have started.

  /**
   * Turns the SDK's answer into what publishManagedScope expects of its callback: a throw on a failure the SDK reports,
   * the answer itself otherwise. A `failed` answer is thrown with the SDK's error as its `cause`, and never with
   * `definiteNoStart`: whether the request started is unknown, so the helper keeps the debt unconfirmed and the scope
   * blocked, and a later read of a changed layer can confirm it without a resend. Thrown rather than returned so the
   * SDK's own error stays in the cause chain the caller sees.
   * Every other answer is returned unchanged: the helper judges it by `publish.kind` (an unknown kind is unconfirmed
   * there), so no flag of it is rewritten or dropped here.
   */
  function publishOutcome(answer, id) {
    const kind = answer && answer.publish && answer.publish.kind;
    if (kind === 'failed') {
      const error = answer.publish.error;
      throw stop('dashboard-publish-failed', `the publish of dashboard ${id} failed: ${(error && error.message) || 'no detail'}`, error ? { cause: error } : {});
    }
    return answer;
  }

  /**
   * THE one path a declared dashboard's publication takes: publishManagedScope with exactly one scope - this
   * dashboard's own id - and one group, published by the SDK's `<dashboard>` envelope:
   *   POST PublishXml {"ParameterXml":"<importexportxml><dashboards><dashboard>ID</dashboard></dashboards></importexportxml>"}
   * The pre-send check reads every committed group on the scope with its family's shared reader
   * (engine/managed/layer-readers.js; a dashboard is a systemform row, read by readSystemFormRootLayers) over the SDK's
   * Dataverse client; no group is filtered or skipped here, and this adapter brings no reader of its own. A publication
   * left uncertain by an earlier run (sent, its confirmation not written) is confirmed by that read first, not resent.
   * Outcomes:
   *   - a committed group or attempt without its original declaration (`create-completion-required`, category
   *     `dashboard-declaration-missing`) is refused before anything is read or sent, the scope blocked for the run;
   *   - `managed-publication-unverified` (a layer read failed before the send) is a HOLD: the scope is blocked for the
   *     rest of the run and the answer says `held`; it is never retried in the run;
   *   - `managed-publication-refused` (the request named other targets than this dashboard) is a REFUSAL: nothing was
   *     sent, the scope is blocked for the run, and the error is rethrown so the build stops on it;
   *   - `{ sent: false, withheld: true }` (the barrier withholds the scope, or a pending attempt covers it) is returned
   *     as it is, the debt still owed;
   *   - a publish the SDK answers as failed (by value, see publishOutcome) is thrown into the helper, which keeps the
   *     debt `unconfirmed` and the scope blocked (`managed-publication-unconfirmed`, the SDK error in its cause chain);
   *     it is never confirmed, never recorded as not started, and never resent; a later read of a changed layer
   *     confirms it;
   *   - every other error (pending, unconfirmed, create-completion-required on a drifted saved layer, and
   *     `managed-publication-reader-missing` - a covered family with no shared reader, a defect no rerun in the run heals)
   *     is rethrown, the scope blocked for the run.
   * Every managed dashboard publish goes through here, so a change of the publication contract touches one place.
   * `publication`, when the build's lease hands one, is the producer half for the scope's workspace selection; the publish runs under its permit, on the facet it hands.
   * Answers { sent, withheld, held, confirmed, code? }.
   */
  async function publishDeclaredDashboard({ store, barrier, sdk, key, id, newToken, settle, publication } = {}) {
    const gate = barrier || store;
    const scope = scopeOf(id);
    try {
      requireOriginalDeclaration(key, store.readGroup(KIND, key));
      const out = await (0, env.contract.publishManagedScope)({
        store, barrier: gate, scope, groups: [{ family: KIND, key }], path: `declared dashboard "${key}"`, newToken, settle,
        client: requestClientOf(sdk), publication,
        publish: async (facet, view) => {
          const via = publication ? (0, env.recovery.permitFacet)(facet) : view ? view(sdk) : sdk;
          await familiesOf(via).session.fetchArtifact(KIND, scope.id);
          return publishOutcome(await via.publishArtifact(KIND, scope.id), scope.id);
        },
      });
      return { ...out, held: false };
    } catch (err) {
      if (err && err.code === PUBLICATION_UNVERIFIED) {
        gate.blockScope(scope, `declared dashboard "${key}" (its saved and published layers could not be read)`);
        return { sent: false, withheld: true, held: true, confirmed: [], code: err.code };
      }
      // Fail closed on any other stop: a refusal, an unproved send or a drifted saved layer leaves nothing on this
      // dashboard shown safe to put live, so no later path in the run may publish it.
      gate.blockScope(scope, err && err.code === PUBLICATION_REFUSED
        ? `declared dashboard "${key}" (its publish named other targets and was refused)`
        : `declared dashboard "${key}" (its publish did not settle)`);
      throw err;
    }
  }

  return Object.freeze({
    KIND,
    TILE_KIND,
    PROOF_SCHEMA,
    OWNED_PARAMS,
    isDeclaredDashboard,
    dashboardKey,
    validateDeclaredDashboard,
    liveTile,
    layoutOf,
    seedInPlace,
    projectDashboard,
    preservationMatches,
    committedProjectionInput,
    canonicalDeclaration,
    committedDeclaration,
    settleDeclaredDashboard,
    publishDeclaredDashboard,
  });
}

module.exports = {
  KIND,
  TILE_KIND,
  PROOF_SCHEMA,
  DEFAULT_LCID,
  OWNED_PARAMS,
  isDeclaredDashboard,
  dashboardKey,
  validateDeclaredDashboard,
  liveTile,
  layoutOf,
  seedInPlace,
  projectDashboard,
  preservationMatches,
  committedProjectionInput,
  canonicalDeclaration,
  committedDeclaration,
  owesInAnotherLanguage,
  createDashboardReconcile,
};
