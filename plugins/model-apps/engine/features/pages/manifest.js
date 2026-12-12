'use strict';
// Pure builder/parser/reconciler for the durable `<appUnique>_pagemanifest` web resource. The manifest
// carries the FULL design-time page semantics - { schemaVersion, pages:[{ key, name, pageId, purpose,
// dataSources, navigatesTo, pageInput, source }], design } - so a download->edit->rebuild round-trip
// restores intent + navigation that pac's page download (name + resolved-GUID source only) drops. It
// travels inside the solution and survives export/import. See docs/app-builder-design.md section 7.3.
// PURE: the engine reads/writes the web-resource bytes; this module only shapes/parses strings (no I/O,
// no SDK handle). It imports app-spec's `DIRECT_ENTRY_BEHAVIORS` - also pure, and shared rather
// than mirrored so the manifest parser and App Spec validation cannot drift into disagreeing about
// which values are legal (a drift here would let a manifest round-trip a value the next build rejects).
const { DIRECT_ENTRY_BEHAVIORS } = require('../../contract/app-spec.js');
// The engine's base64 and UTF-8 decode Buffer's way, quirks included (engine/tests/support-base64.test.js,
// support-utf8.test.js), so the download's read parses the same manifest with no Node.
const { decodeBase64 } = require('../../support/base64.js');
const { decodeUtf8, UTF8_MODES } = require('../../support/utf8.js');

// Manifest payload schema version. `parseManifest` rejects any other version fail-closed: an unknown
// version means an incompatible producer, so reconstruct from live state rather than mis-read the payload.
const MANIFEST_SCHEMA_VERSION = 1;

// Stable key grammar: lowercase alphanumeric, internal hyphens allowed, must not start or end with
// a hyphen. Matches the page-spec key rule in app-spec.js and references/rules.md.
// E.g. "overview", "wo-detail", "1st-run" are valid; "Overview", "wo_detail", "-lead" are not.
const KEY_GRAMMAR = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// 36-char GUID pattern used to validate spec-supplied pageIds before treating them as live-page
// identity. Matches upper- and lower-case hex. See provenance guard in reconcilePageIds.
const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function manifestResourceName(appUnique) {
  return `${appUnique}_pagemanifest`;
}

// Build the manifest payload from the spec + reconciled key->pageId map. Keyed by the stable page key
// (falling back to name for a legacy page with no key). Empty/undefined optional fields are omitted so
// the serialized manifest stays minimal and diff-friendly (content-dedup depends on stable output).
function buildManifest(spec, keyToId) {
  const km = keyToId || new Map();
  const pages = ((spec && spec.pages) || []).map((p) => {
    const key = p.key || p.name;
    const entry = { key, name: p.name };
    const id = km.get(key);
    if (id) entry.pageId = id;
    if (p.purpose !== undefined) entry.purpose = p.purpose;
    if (p.dataSources && p.dataSources.length) entry.dataSources = p.dataSources;
    if (p.navigatesTo && p.navigatesTo.length) entry.navigatesTo = p.navigatesTo;
    if (p.pageInput !== undefined) entry.pageInput = p.pageInput;
    // Carried with pageInput, not separately: a page that declares an input is REQUIRED to declare
    // what direct entry renders (validation rejects one without the other), so dropping it here
    // would make a downloaded spec fail its own validation on the next build.
    if (p.directEntry !== undefined) entry.directEntry = p.directEntry;
    // Carry the source discriminant so the download round-trip can reconstruct the full spec shape
    // (section 7.3): intent pages stay intent, tsx pages remember their codeFile. Omit when absent.
    if (p.source !== undefined) entry.source = p.source;
    return entry;
  });
  const m = { schemaVersion: MANIFEST_SCHEMA_VERSION, pages };
  if (spec && spec.design !== undefined) m.design = spec.design;
  return m;
}

function serializeManifest(manifest) {
  return JSON.stringify(manifest, null, 2);
}

// Validate a `source` discriminant. Valid shapes (mirrors app-spec.js normalizePageSource):
//   { kind: 'intent' }
//   { kind: 'tsx', codeFile: <non-empty string> }
// Any other shape is a corrupt manifest entry - return false so the caller yields null.
function isValidSource(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return false;
  if (src.kind === 'intent') return true;
  if (src.kind === 'tsx') return typeof src.codeFile === 'string' && src.codeFile.length > 0;
  return false; // unknown kind
}

// Parse a manifest string FAIL-CLOSED with FULL per-page schema validation:
// bad JSON, unknown schemaVersion, non-array pages, a page missing a string key/name, a key that
// violates grammar, a DUPLICATE key, or any malformed optional field all yield null so the caller
// reconstructs from live enumeration rather than trusting a corrupt/incompatible payload.
//
// Per-page field validation summary:
//   key        - string, non-empty, grammar ^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$
//   name       - string, non-empty
//   pageId     - string, non-empty (when present)
//   purpose    - string (when present)
//   dataSources- array of strings (when present); each element must be a string
//   navigatesTo- array of { targetKey:string, data?:plain-object } (when present); each entry validated
//   pageInput  - non-null, non-array object (when present)
//   source     - discriminated { kind:'intent' } | { kind:'tsx', codeFile:string } (when present)
// top-level:
//   design     - non-null, non-array object (when present)
function parseManifest(text) {
  let m;
  try { m = JSON.parse(String(text)); } catch { return null; }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  if (m.schemaVersion !== MANIFEST_SCHEMA_VERSION) return null;
  if (!Array.isArray(m.pages)) return null;

  // Top-level `design` must be a plain object when present (not null, not array).
  if (m.design !== undefined) {
    if (!m.design || typeof m.design !== 'object' || Array.isArray(m.design)) return null;
  }

  const seen = new Set();       // duplicate key check
  const seenPageIds = new Set(); // duplicate pageId check: two keys -> same id is a 1:1 violation
  for (const p of m.pages) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;

    // key - required, must be a non-empty string matching the stable grammar
    if (typeof p.key !== 'string' || !p.key) return null;
    if (!KEY_GRAMMAR.test(p.key)) return null;

    // name - required, non-empty string
    if (typeof p.name !== 'string' || !p.name) return null;

    // key uniqueness - a duplicate key means the manifest is corrupt; reconstruct from live state
    if (seen.has(p.key)) return null;
    seen.add(p.key);

    // pageId - when present, must be a non-empty string
    if (p.pageId !== undefined && (typeof p.pageId !== 'string' || !p.pageId)) return null;

    // pageId uniqueness - a manifest where two keys share the same pageId is a 1:1 identity
    // violation. Case-insensitive: 'ABC' and 'abc' are the same live page id.
    if (p.pageId !== undefined) {
      const pidLow = p.pageId.toLowerCase();
      if (seenPageIds.has(pidLow)) return null;
      seenPageIds.add(pidLow);
    }

    // purpose - when present, must be a string
    if (p.purpose !== undefined && typeof p.purpose !== 'string') return null;

    // dataSources - when present, must be an array; every element must be a string (not null/number/object)
    if (p.dataSources !== undefined) {
      if (!Array.isArray(p.dataSources)) return null;
      for (const ds of p.dataSources) {
        if (typeof ds !== 'string') return null;
      }
    }

    // navigatesTo - when present, must be an array; every entry must be { targetKey:string, data?:object }
    if (p.navigatesTo !== undefined) {
      if (!Array.isArray(p.navigatesTo)) return null;
      for (const edge of p.navigatesTo) {
        if (!edge || typeof edge !== 'object' || Array.isArray(edge)) return null;
        if (typeof edge.targetKey !== 'string') return null;
        // `data` is optional, but when present must be a plain non-null object (not array)
        if (edge.data !== undefined) {
          if (!edge.data || typeof edge.data !== 'object' || Array.isArray(edge.data)) return null;
        }
      }
    }

    // pageInput - when present, must be a plain non-null, non-array object
    if (p.pageInput !== undefined) {
      if (!p.pageInput || typeof p.pageInput !== 'object' || Array.isArray(p.pageInput)) return null;
    }

    // directEntry - a plain object whose `behavior` is one of the values App Spec validation
    // accepts. Checking only the object-ness would let a corrupt `behavior` round-trip into a
    // rebuild that then fails App Spec validation, which is exactly what parsing the manifest
    // strictly is supposed to prevent - the manifest is a stored artifact and can be edited or
    // truncated, so a bad value here surfaces far from its cause.
    if (p.directEntry !== undefined) {
      if (!p.directEntry || typeof p.directEntry !== 'object' || Array.isArray(p.directEntry)) return null;
      if (!DIRECT_ENTRY_BEHAVIORS.includes(p.directEntry.behavior)) return null;
    }

    // source - when present, must be a valid discriminated intent|tsx shape
    if (p.source !== undefined && !isValidSource(p.source)) return null;
  }

  return m;
}

// Dataverse stores webresource.content as base64. Decode to utf8, then parse (same fail-closed
// contract - bad base64 yields utf8 garbage that JSON.parse rejects -> null).
function parseManifestBase64(b64) {
  if (typeof b64 !== 'string' || !b64) return null;
  let text;
  try { text = decodeUtf8(decodeBase64(b64), UTF8_MODES.REPLACE); } catch { return null; }
  return parseManifest(text);
}

// Reconcile the spec's declared pages against the durable manifest, the env-wide EXISTENCE set,
// and the app's own sitemap (MEMBERSHIP). Three-authority + provenance model:
//
//   1. Spec page's own `pageId` - PROVENANCE-GATED (SAFETY-critical):
//      A spec pageId may ONLY bind when its ownership is proven. Binding an unprovenanced GUID
//      that merely exists env-wide would silently overwrite an UNRELATED live page.
//      Binding is allowed ONLY when EITHER: (i) in sitemapIds (proven this app's page via
//      membership), OR (ii) a local creation receipt for this key/id plus a corroborating stored name. The id must be
//      in existenceIds (page still exists). Stale or unprovenanced ids fall through to the manifest.
//
//   2. Manifest key->pageId - live and proven by membership or a local creation receipt plus name.
//      This retains interrupted-create recovery without treating an editable manifest as proof.
//
//   3. Absent -> create (mint a fresh id).
//
// `existenceIds` - array/Set of ALL page ids that EXIST in the environment (create-vs-reuse).
// `sitemapIds`   - array/Set of ids in THIS app's sitemap (membership / ownership proof).
// `storedNames`  - Map<id, decoded stored name>, read only for unplaced live manifest candidates.
// `createdIds`   - Map<key, Set<id>> from this app's local creation receipts; never remote metadata.
//
// Conflicts (caller HALTs `pages-identity-conflict` when conflicts.length > 0):
//   { key, reason:'invalid-pageid', pageId }          - p.pageId is not a valid 36-char GUID.
//   { key, reason:'spec-manifest-disagree', pageId, manifestId }
//                                                     - both ids live and differ.
//   { key, reason:'unproven-manifest-id', manifestId, storedName, requestedName }
//                                                     - no membership or corroborated local receipt.
//   { pageId, keys:[...] }                              - >=2 distinct keys -> same live id (1:1 violation).
//
// Returns { keyToId: Map<key,id>, absentKeys: string[], conflicts: object[] }.
// No name-based lookup; no `ambiguous` field - id matching is unambiguous.
function reconcilePageIds(pages, manifest, existenceIds, sitemapIds, storedNames = new Map(), createdIds = new Map()) {
  // Normalise id sets to lower-case for case-insensitive membership tests. Original-case ids are
  // preserved on source objects (mp.pageId, p.pageId) so keyToId and conflict payloads round-trip
  // the casing the caller provided.
  const existSet = new Set(Array.from(existenceIds || [], (id) => String(id).toLowerCase()));
  const sitemapSet = new Set(Array.from(sitemapIds || [], (id) => String(id).toLowerCase()));
  const names = new Map(Array.from(storedNames, ([id, name]) => [String(id).toLowerCase(), name]));
  const receipts = new Map(Array.from(createdIds, ([key, ids]) => [key, new Set(Array.from(ids, (id) => String(id).toLowerCase()))]));

  // Manifest pages indexed by key for O(1) lookup.
  const manifestByKey = new Map(
    ((manifest && manifest.pages) || [])
      .filter((p) => p && p.key)
      .map((p) => [p.key, p]),
  );

  const keyToId = new Map();
  const absentKeys = [];
  const conflicts = [];
  const proveManifest = (key, page, mp, id) => {
    if (sitemapSet.has(id) || (receipts.get(key)?.has(id) && typeof names.get(id) === 'string' && names.get(id) === page.name)) return true;
    conflicts.push({ key, reason: 'unproven-manifest-id', manifestId: mp.pageId, storedName: names.get(id) ?? null, requestedName: page.name, hasCreationReceipt: receipts.get(key)?.has(id) === true });
    return false;
  };

  for (const p of pages || []) {
    const key = p.key || p.name;
    const mp = manifestByKey.get(key);
    // manId: lowercase manifest id for comparison; mp.pageId: original-case for conflict payloads.
    const manId = mp && mp.pageId ? String(mp.pageId).toLowerCase() : null;

    if (p.pageId !== undefined && p.pageId !== null) {
      const specId = p.pageId;

      // GUID format validation - a spec pageId that is not a valid 36-char GUID cannot be a real
      // page id. Reject early to prevent a malformed value from accidentally matching an existenceId.
      if (!GUID_RE.test(specId)) {
        conflicts.push({ key, reason: 'invalid-pageid', pageId: specId });
        continue;
      }

      const specIdLow = specId.toLowerCase();
      const specInExistence = existSet.has(specIdLow);
      // Evaluate manInExistence only when manId is present; avoids false-positive disagreements.
      const manInExistence = manId !== null && existSet.has(manId);

      // Disagreement HALT: both the spec id and the manifest id are live and differ - binding
      // either would silently clobber the other's live page content. Caller must resolve.
      if (manId !== null && manId !== specIdLow && specInExistence && manInExistence) {
        conflicts.push({ key, reason: 'spec-manifest-disagree', pageId: specId, manifestId: mp.pageId });
        continue;
      }

      // Provenance-gated binding: adopt the spec pageId only when ownership is proven.
      //   (i)  in sitemapIds -> page is a confirmed member of THIS app.
      //   (ii) local receipt -> this build created the key/id, and the stored name corroborates it.
      // An id that merely exists env-wide but satisfies neither condition is unprovenanced -
      // it could belong to an entirely different app. Fall through to the manifest instead.
      if (specInExistence) {
        if (!proveManifest(key, p, mp || { pageId: specId }, specIdLow)) continue;
        keyToId.set(key, specId);
        continue;
      }

      // Unprovenanced or stale spec pageId - do not bind; fall through to manifest lookup.
    }

    // A live but unproven candidate is a conflict, not absence: recreating it would hide the
    // unresolved identity while leaving the original page behind.
    if (manId !== null && existSet.has(manId)) {
      if (!proveManifest(key, p, mp, manId)) continue;
      keyToId.set(key, mp.pageId);
    } else {
      // A crash can precede remote manifest persistence. A local CREATE receipt remains discovery
      // evidence, but multiple live receipts for one key are ambiguous and must not be guessed.
      const local = [...(receipts.get(key) || [])].filter((id) => existSet.has(id));
      if (local.length > 1) {
        conflicts.push({ key, reason: 'multiple-created-page-ids', pageIds: local });
      } else if (local.length === 1) {
        if (proveManifest(key, p, { pageId: local[0] }, local[0])) keyToId.set(key, local[0]);
      } else {
        absentKeys.push(key);
      }
    }
  }

  // 1:1 identity guard: two distinct keys resolving to the same live id means the manifest or
  // spec is corrupt (one page can only belong to one key). Surface as a conflict; caller HALTs.
  const idToKeys = new Map();
  for (const [k, id] of keyToId) {
    const idLow = id.toLowerCase();
    const arr = idToKeys.get(idLow) || [];
    arr.push(k);
    idToKeys.set(idLow, arr);
  }
  for (const [, keys] of idToKeys) {
    if (keys.length > 1) {
      conflicts.push({ pageId: keyToId.get(keys[0]), keys });
    }
  }

  return { keyToId, absentKeys, conflicts };
}

module.exports = {
  MANIFEST_SCHEMA_VERSION,
  KEY_GRAMMAR,
  manifestResourceName,
  buildManifest,
  serializeManifest,
  parseManifest,
  parseManifestBase64,
  reconcilePageIds,
};
