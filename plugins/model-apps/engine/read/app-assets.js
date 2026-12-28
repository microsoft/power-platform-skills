'use strict';
// The app download's assets besides pages and tables: the icon web resources its sitemap names (iconWebResources), the theme's
// logo (classifyThemeLogo), the sitemap entries a spec cannot hold, and the app's solution and publisher prefix, recovered from
// the app's components when the app does not name them.
const { withDescription } = require('../features/app/hydrate-spec.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');
const { compareText } = require('../contract/compare-text.js');
const { rowsByIds, prepareReads: prepareBasicReads } = require('./download-basics.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { lazyFunctions, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them
const { odataGuid, [PREPARE]: loadGuid } = lazyFunctions(() => require('../contract/odata-guid.js'));
const { odataLit, [PREPARE]: loadOData } = lazyFunctions(() => require('../contract/odata.js'));

// webresourcetype (int) -> app-spec web-resource type.
const WR_TYPE = { 1: 'html', 2: 'css', 3: 'js', 4: 'xml', 5: 'png', 6: 'jpg', 7: 'gif', 8: 'xap', 9: 'xsl', 10: 'ico', 11: 'svg', 12: 'resx' };

// Image webresourcetypes (png/jpg/gif/ico/svg) - an icon reference must resolve to one of these to be
// re-declared. See WR_TYPE. Guards against re-declaring a non-image WR that a path happens to name.
const IMAGE_WR_TYPES = new Set([5, 6, 7, 10, 11]);

// Fetch the icon web resources referenced by the sitemap, looked up by NAME (the sitemap stores the
// web-resource name, not its id - sdk.getWebResource keys by id and 400s on a name). Returns
// `{ webResources, unresolved }`:
//   webResources - app-spec webResources[] entries (content as base64).
//     `icons`      (BARE names the author declared) -> re-declared (any found WR). Deletable on teardown
//                  UNLESS the same name is ALSO a `customRefs` path reference, in which case it inherits
//                  `external:true` (a shared nav icon referenced both ways must keep teardown protection).
//     `customRefs` (names extracted from a PLATFORM path/`$webresource:` ref on an icon OR vectorIcon)
//                  -> re-declared ONLY when the WR is (a) OWNED by this app (name starts with
//                  `ownPrefix + '_'`), (b) CUSTOM (unmanaged), and (c) an IMAGE type - so a modern custom
//                  nav icon survives a cross-env rebuild. Such an entry is flagged `external:true` so the
//                  build creates-if-missing / reuses-if-present, but TEARDOWN does NOT delete it: prefix +
//                  unmanaged does NOT prove the WR is exclusively this app's (a publisher's WRs are shared
//                  across all its solutions), and deleting a WR another app shares would break it (fail-safe
//                  - an orphan is recoverable, a deleted shared resource is not; mirrors the `existing:true`
//                  protection on downloaded tables). A FOREIGN-prefix / managed / OOB / non-existent ref is
//                  SKIPPED -> left as a bare reference (re-creating a foreign prefix on a fresh env would
//                  hard-fail the build). Path refs are processed BEFORE bare names so this stricter
//                  classification wins on an overlap.
//   unresolved   - customRefs we could NOT safely round-trip (a custom nav icon that will dangle on a
//                  cross-env rebuild), so the caller surfaces a warning (the build-time portability warning
//                  is the backstop). Deduped by name.
//
// `prefixResolved` - whether `ownPrefix` is the app's REAL publisher customizationprefix (recovered from
//   Dataverse) or the unverified `'new'` fallback (recoverAppSolution's publisher read failed / found no
//   solution). This gates own-vs-foreign classification and MUST NOT be conflated with an app whose prefix
//   genuinely IS 'new': when the prefix is UNVERIFIED we cannot trust `startsWith(ownPrefix)`, so a genuine
//   own custom icon (e.g. `crba3_nav.svg` while the fallback prefix is `new`) would fail the own-prefix test
//   and - without this guard - be silently skipped with NO warning, re-introducing the exact broken-icon bug
//   this fix exists to prevent. So when `prefixResolved` is false we do NOT re-declare
//   any path-derived WR (an unknown non-'new' prefix would BuildHalt on a fresh env) but we PROBE every
//   customRef and surface each genuine CUSTOM (unmanaged image) one as `unresolved` - a managed/OOB/absent
//   ref is a system icon present in every env, so it stays silent (no false alarm).
//
// `onRead(name, row, failed)` - optional; told what each PASS-1 read returned (`row` undefined when no row came back,
//   `failed` true when the read threw), so a caller that needs a stricter answer than `unresolved` (the theme logo's
//   classifyThemeLogo) can have it without reading the resource twice. It changes nothing this helper returns.
async function iconWebResources(sdk, icons, customRefs, ownPrefix, prefixResolved, navRefs, tableRefs, onRead) {
  const out = [];
  const seen = new Set();                 // lowercased names actually re-declared into `out`
  const prefixLc = ownPrefix ? String(ownPrefix).toLowerCase() + '_' : null;
  const tableRefSet = new Set((tableRefs || []).map((n) => String(n).toLowerCase()));
  const customRefSet = new Set([...(customRefs || []), ...(tableRefs || [])].map((n) => String(n).toLowerCase()));
  // `navRefs` are web resources a URL SUBAREA targets (the Site Map Designer's "custom page backed by
  // an HTML web resource"), as opposed to an icon. They take the SAME safety gates as a path-derived
  // icon - own prefix, unmanaged, has content, `external: true` so teardown never deletes it - but
  // NOT the image-type gate: such a page is `html` (type 1), which `IMAGE_WR_TYPES` excludes by
  // design. Without this distinction the page is never re-declared and a rebuild's nav entry points
  // at a resource the spec cannot recreate.
  const navRefSet = new Set((navRefs || []).map((n) => String(n).toLowerCase()));
  const allowedTypeFor = (key) => (navRefSet.has(key) ? null : tableRefSet.has(key) ? new Set([11]) : IMAGE_WR_TYPES); // null = any type
  const candidateUnresolved = new Map();  // key -> original name; a path ref we could NOT re-declare in PASS 1
  const queryWr = async (name) =>
    (await familiesOf(sdk).records.queryRecords('webresource', { select: ['name', 'displayname', 'webresourcetype', 'content', 'ismanaged'], filter: `name eq '${odataLit(name)}'`, top: 1 }))?.[0];
  const isCustomImage = (wr) => !!(wr && wr.content && wr.ismanaged === false && IMAGE_WR_TYPES.has(wr.webresourcetype));

  // PASS 1 - path-derived custom icons (safety-gated). Done FIRST so a name referenced BOTH by a platform
  // path AND by a bare name is classified by the STRICTER path rules (and flagged `external`) before the
  // lenient bare pass can re-declare it as deletable - otherwise the overlap silently loses teardown
  // protection and a shared nav icon gets deleted.
  for (const name of [...(customRefs || []), ...(navRefs || []), ...(tableRefs || [])]) {
    const key = String(name).toLowerCase();
    if (seen.has(key)) continue;
    const ownScoped = !!prefixLc && key.startsWith(prefixLc);
    // TRUSTED prefix: only an OWN-prefix ref is a candidate; a foreign/OOB ref is left as a bare reference
    // (never queried). UNTRUSTED prefix: fall through and probe EVERY ref to classify it (see below).
    if (prefixResolved && !ownScoped) continue;
    let read = false;
    try {
      const wr = await queryWr(name);
      read = true;
      if (onRead) onRead(name, wr, false);
      if (!prefixResolved) {
        // Unverified prefix - classify only, NEVER re-declare (an unknown non-'new' prefix would BuildHalt).
        // Flag a genuine custom icon as a candidate so a transient recovery failure degrades to a warning,
        // not a silent drop; a managed/OOB/absent ref exists in every env, so stay silent (no false alarm).
        if (isCustomImage(wr)) candidateUnresolved.set(key, name);
        continue;
      }
      if (!wr || !wr.content) { candidateUnresolved.set(key, name); continue; }         // own-prefix but absent on source -> will dangle
      const allowed = allowedTypeFor(key);
      // A table's vector icon can be recreated only from an SVG this publisher owns. An absent
      // management flag is unknown, not proof of an unmanaged resource safe to copy.
      if (tableRefSet.has(key) && wr.ismanaged !== false) continue;
      if (wr.ismanaged === true || (allowed && !allowed.has(wr.webresourcetype))) continue;   // managed / wrong type -> leave as a bare reference
      seen.add(key);
      out.push({ name, ...(wr.displayname ? { displayName: wr.displayname } : {}), type: WR_TYPE[wr.webresourcetype] || 'png', contentBase64: wr.content, external: true });
    } catch { if (onRead && !read) onRead(name, undefined, true); candidateUnresolved.set(key, name); /* read failure -> candidate (surface unless a bare pass resolves it) */ }
  }

  // PASS 2 - author-declared BARE names. A bare name MUST be re-declared (validation requires a bare icon
  // to be a declared image WR). Flag it `external` iff it is ALSO path-referenced (the shared-resource
  // signal), so the overlap keeps teardown protection. A read failure on a bare-only icon is a silent skip
  // (a hand-authored bare icon name that can't be read isn't a cross-env regression signal).
  for (const name of icons || []) {
    const key = String(name).toLowerCase();
    if (seen.has(key)) continue;
    // A second navigation spelling must not turn a rejected table resource into a portable SVG.
    if (tableRefSet.has(key)) continue;
    try {
      const wr = await queryWr(name);
      if (!wr || !wr.content) continue;
      seen.add(key);
      const entry = { name, ...(wr.displayname ? { displayName: wr.displayname } : {}), type: WR_TYPE[wr.webresourcetype] || 'png', contentBase64: wr.content };
      if (customRefSet.has(key)) entry.external = true; // also path-referenced -> protect from teardown
      out.push(entry);
    } catch { /* a bare author icon that fails to read is skipped (unchanged) */ }
  }

  // A path ref is unresolved ONLY if it was never re-declared (a bare pass may have re-declared an
  // overlapping name - that resolves it, so it must not also warn). Dedup preserved by the Map key.
  const unresolved = [...candidateUnresolved].filter(([key]) => !seen.has(key)).map(([, name]) => name);
  return { webResources: out, unresolved };
}

// The theme's header logo, as a strict download must classify it - three ways, each one established, never inferred:
//   exported     - this publisher's own image with content, read with `ismanaged: false`: iconWebResources re-declared it
//                  `external: true`. An absent flag is unknown, not unmanaged: exporting it would let a build create, under
//                  this publisher's prefix, a resource that may be another solution's managed one (as for a table's icon);
//   reference    - POSITIVELY another publisher's (the app's publisher prefix is known and the name is outside it) or
//                  managed (read, with content, `ismanaged: true`): left as a bare reference, as such a navigation icon is;
//   unexportable - anything else: unread, gone, empty, or a resource not known to be another publisher's or managed.
// Absence from iconWebResources' `unresolved` list is NOT evidence of "reference": with an unverified publisher prefix
// that helper deliberately stays silent about a missing row, an empty image or an unstated management flag (for a
// navigation icon that state is most likely a system icon, and a warning would be a false alarm). A theme logo the spec
// names but does not carry has no such benign reading: a rebuild into a fresh environment refuses the theme for it.
// `read` is what the helper's single read returned ({ row, failed }), or undefined when it made none.
function classifyThemeLogo(themeLogo, trustedPrefix, logoExport, read) {
  const key = String(themeLogo).toLowerCase();
  const unmanaged = !!(read && !read.failed && read.row && read.row.ismanaged === false);
  if (unmanaged && logoExport.webResources.some((wr) => wr.name.toLowerCase() === key)) return { kind: 'exported' };
  if (trustedPrefix && !key.startsWith(`${String(trustedPrefix).toLowerCase()}_`)) return { kind: 'reference', what: "another publisher's" };
  if (!read || read.failed) return { kind: 'unexportable', why: 'it could not be read' };
  const row = read.row;
  if (!row) return { kind: 'unexportable', why: 'it was not found' };
  if (!row.content) return { kind: 'unexportable', why: 'it has no content' };
  if (row.ismanaged === true) return { kind: 'reference', what: 'managed' };
  if (trustedPrefix && row.ismanaged !== false) return { kind: 'unexportable', why: 'it does not say it is unmanaged, so it is not known to be unmanaged' };
  return { kind: 'unexportable', why: trustedPrefix
    ? 'it is not an image this publisher can export'
    : "the app's publisher could not be verified, so it is neither known to be this publisher's (to export) nor another publisher's or managed (to reference)" };
}

// Count sitemap subareas hydrateSpec could not round-trip (present in the deployed sitemap but not in
// the reconstructed spec - e.g. classic DashBoard subareas). A rebuild from the spec drops these.
function droppedSubareaCount(app, spec) {
  const countSub = (areas) => (areas || []).reduce((n, a) => n + (a.groups || []).reduce((m, g) => m + (g.subAreas || []).length, 0), 0);
  return countSub(app && app.siteMap && app.siteMap.areas) - countSub(spec && spec.appShell && spec.appShell.areas);
}

// Recover the REAL unmanaged solution an app module belongs to. An app is a `solutioncomponent` of
// EVERY solution it lives in - always the built-in system solutions (Active/Default/Basic) AND the
// real unmanaged solution(s) it was added to. The naive `top:1` query returned an arbitrary row (often
// 'Default', which is itself ismanaged=false, so an ismanaged filter does not exclude it), so the real
// solution was never recovered and a downloaded spec defaulted to the restricted 'Default' - which
// teardown then 400s on, orphaning the real solution. So every membership is read (`paginate`, which
// the SDK refuses to combine with `top`: `$top` is a hard cap that suppresses `@odata.nextLink`).
// Never throws. Returns one of:
//   null                                               - no real (unmanaged, non-system) solution
//   { uniqueName, description?, publisherPrefix?, publisherUnreadable? }  - exactly one: the app's solution
//   { ambiguous: [uniqueName, ...], publisherPrefix?, publisherUnreadable? } - several (#587 item 9)
//   { unreadable: reason }                                                 - the membership could not be read
//
// SEVERAL is never resolved to one. Dataverse has no "owning" solution - a component is simply a
// member of each - and the pick is not cosmetic: a rebuild adds components to the spec's solution and
// teardown deletes that container. The rule this replaced took the first qualifying row of a capped
// first page, so two downloads of one app could name different solutions on row order alone; a
// heuristic such as "the one whose publisher matches the app name's prefix" rests on the app-name
// guess ADO 6603390 showed is unreliable. The caller keeps 'Default' - which teardown never deletes -
// and names the candidates. UNREADABLE stays apart from null for the reason it does everywhere else in
// this file: "the app is in no solution" and "we could not look" must not look alike.
//
// `publisherPrefix` is read from the solution's OWNING PUBLISHER via the SDK's `getSolution`, the only
// authoritative source: the prefix used to be guessed from the app's uniquename, which breaks whenever
// the app name doesn't encode the publisher - an app named `new_customermanagement` inside publisher
// `contoso`, an app with no prefix, or a prefix longer than the guess's length bound all collapsed to
// the literal `'new'` (ADO 6603390). With several candidates it is reported only when EVERY
// candidate's prefix was read and they agree: the prefix shapes the relationship schema names the
// download emits, so a wrong one makes a same-environment rebuild create duplicates - a failed read
// never counts as agreement. A publisher read that FAILS, for the one solution or any of several, is
// reported as `publisherUnreadable` (the reason), and the caller then treats the prefix as unknown rather
// than guess it: a failed read says nothing about the publisher. Only when there is simply no usable
// prefix - a bundle without getSolution, or a publisher without a customization prefix - does the caller
// fall back to the app-derived guess.
async function recoverAppSolution(sdk, appId) {
  let real;
  try {
    const comps = await familiesOf(sdk).records.queryRecords('solutioncomponent', { select: ['_solutionid_value'], filter: `objectid eq ${odataGuid(appId)}`, paginate: true });
    const solIds = [...new Set((comps || []).map((c) => c && c._solutionid_value).filter(Boolean))];
    if (!solIds.length) return null;
    const sols = await rowsByIds(sdk, 'solution', 'solutionid', solIds, ['solutionid', 'uniquename', 'friendlyname', 'ismanaged', 'description'], (r) => r);
    // Sorted so the candidates - and everything derived from them - are order-independent.
    real = sols
      .filter((s) => s && s.ismanaged === false && !isRestrictedSolution(s.uniquename))
      .sort((a, b) => compareText(a.uniquename, b.uniquename));
  } catch (e) {
    if (e instanceof require('../contract/odata-guid.js').InvalidODataGuid) throw e;
    return { unreadable: (e && e.message) ? diagnosticText(e.message).slice(0, 200) : 'read failed' };
  }
  if (!real.length) return null;
  // Resolves to the prefix, to null when there is none to use, or to { failed: reason } when the read
  // itself failed. Guarded on the method existing so an older vendored bundle (pre-getSolution) degrades
  // to the caller's fallback. An empty-string prefix is legitimate for some first-party publishers, but it
  // is not usable as a customization prefix, so it reads as "none".
  const prefixOf = async (s) => {
    if (typeof familiesOf(sdk).solutions.getSolution !== 'function') return null;
    try {
      const info = await familiesOf(sdk).solutions.getSolution(s.uniquename);
      return info && info.publisherPrefix ? String(info.publisherPrefix).toLowerCase() : null;
    } catch (e) {
      return { failed: (e && e.message) ? diagnosticText(e.message).slice(0, 200) : 'read failed' };
    }
  };
  if (real.length === 1) {
    const out = withDescription({
      uniqueName: real[0].uniquename,
      ...(typeof real[0].friendlyname === 'string' && real[0].friendlyname.trim() ? { displayName: real[0].friendlyname } : {}),
    }, real[0].description);
    const prefix = await prefixOf(real[0]);
    if (typeof prefix === 'string') out.publisherPrefix = prefix;
    else if (prefix) out.publisherUnreadable = prefix.failed;
    return out;
  }
  const prefixes = [];
  for (const s of real) prefixes.push(await prefixOf(s));
  const out = { ambiguous: real.map((s) => String(s.uniquename)) };
  if (prefixes.every((p) => typeof p === 'string') && new Set(prefixes).size === 1) out.publisherPrefix = prefixes[0];
  const failed = prefixes.find((p) => p && typeof p === 'object');
  if (failed) out.publisherUnreadable = failed.failed;
  return out;
}

// The publisher prefix a download may trust, from recoverAppSolution's answer and the app's real uniquename. Pure: the
// warnings that name each case stay in readModelApp, which explains the precedence. Shared by readModelApp's solution
// block and the app theme's logo preflight, which must judge "this publisher's own logo" exactly as the export does.
//   solutionPrefix   the recovered solution's owning publisher (authoritative)
//   appDerivedPrefix the leading segment of a '<prefix>_<name>' uniquename (fallback only)
//   prefixUnknown    several solutions, an unread membership or an unread publisher, and no solution prefix
//   trustedPrefix    solutionPrefix, else appDerivedPrefix unless the prefix is unknown, else null
function downloadPublisherPrefix(recovered, appUnique) {
  const appPrefixMatch = /^([a-z][a-z0-9]{1,7})_.+$/.exec(String(appUnique || '').toLowerCase());
  const appDerivedPrefix = appPrefixMatch ? appPrefixMatch[1] : null;
  const solutionCandidates = recovered && Array.isArray(recovered.ambiguous) ? recovered.ambiguous : null;
  const solutionUnreadable = recovered && recovered.unreadable ? recovered.unreadable : null;
  const solutionPrefix = (recovered && recovered.publisherPrefix) || null;
  const publisherUnreadable = (recovered && recovered.publisherUnreadable) || null;
  const prefixUnknown = !solutionPrefix && !!(solutionCandidates || solutionUnreadable || publisherUnreadable);
  const trustedPrefix = solutionPrefix || (prefixUnknown ? null : appDerivedPrefix);
  return { appDerivedPrefix, solutionCandidates, solutionUnreadable, solutionPrefix, publisherUnreadable, prefixUnknown, trustedPrefix };
}

// Loads the family selector this file takes lazily (and the files its reads reach), ahead of a read's first call, so the read loads nothing
// while it runs: an entry that hands a read out calls it when the read is acquired (engine/support/lazy-functions.js PREPARE).
function prepareReads() { loadFamilies(); prepareBasicReads(); loadGuid(); loadOData(); }

module.exports = { iconWebResources, classifyThemeLogo, droppedSubareaCount, recoverAppSolution, downloadPublisherPrefix, prepareReads };
