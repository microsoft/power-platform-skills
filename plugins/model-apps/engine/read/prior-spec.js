'use strict';
// What the app download keeps from the earlier app-spec.json in its output folder: the page keys an earlier download gave the pages
// (pageKeysRead, assignPageKeys, and the refusal when they cannot be told apart), and the authored languageCode and plugin version
// floor (preserveAuthoredLanguageCodeFrom). It reads that spec only through the readers it is handed (`prior`, readModelApp), so a
// host with a disk and one holding the text are read alike.
const { KEY_GRAMMAR } = require('../features/pages/manifest.js');
const { normalizeLanguageCode } = require('../contract/app-spec.js');
const { setAppMembershipFloor, setAppThemeFloor } = require('../managed/app-components.js');
const { compareText } = require('../contract/compare-text.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { comparePageIds, comparePages } = require('./download-basics.js');

// readPreviousPageKeys over the earlier spec's text as `readText` answers it, or throws why it cannot: the file's (readPreviousPageKeys) or one a caller holds (priorSpecReaders).
function pageKeysRead(readText, appUnique, livePageIds) {
  const none = (extra = {}) => ({ keys: new Map(), conflicts: [], problem: null, unidentified: false, ...extra });
  let prior;
  try {
    prior = JSON.parse(readText().replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error && error.code === 'ENOENT') return none();
    if (error && error.code === 'UNSAFE_OUTPUT') return none({ problem: `it is not a regular file with one name (${error.reason})` });
    return none({ problem: error instanceof SyntaxError ? 'it is not valid JSON' : String((error && error.code) || (error && error.message) || error) });
  }
  if (!prior || typeof prior !== 'object' || !Array.isArray(prior.pages)) return none();
  const live = livePageIds ? new Set(Array.from(livePageIds, (id) => String(id).trim().toLowerCase())) : null;
  const rows = [];
  for (const page of prior.pages) {
    if (!page || typeof page.key !== 'string' || !KEY_GRAMMAR.test(page.key) || typeof page.pageId !== 'string' || !page.pageId.trim()) continue;
    const id = page.pageId.trim().toLowerCase();
    if (!live || live.has(id)) rows.push({ id, key: page.key });
  }
  const ours = typeof appUnique === 'string' ? appUnique.trim().toLowerCase() : '';
  if (!ours) return none();
  const said = prior.app && typeof prior.app.uniqueName === 'string' && prior.app.uniqueName.trim() ? appUniqueName(prior).trim().toLowerCase() : '';
  if (!said) return none({ unidentified: rows.length > 0 });
  if (said !== ours) return none();
  const idsOfKey = new Map();
  const keysOfId = new Map();
  const add = (map, from, to) => { if (!map.has(from)) map.set(from, new Set()); map.get(from).add(to); };
  for (const { id, key } of rows) {
    add(idsOfKey, key, id);
    add(keysOfId, id, key);
  }
  const keys = new Map();
  const ofSeveralKeys = [];
  const ofSeveralPages = [];
  for (const [id, own] of keysOfId) {
    const [key] = own;
    if (own.size === 1 && idsOfKey.get(key).size === 1) keys.set(id, key);
    if (own.size > 1) ofSeveralKeys.push({ keys: [...own].sort(compareText), pageIds: [id] });
  }
  for (const [key, owners] of idsOfKey) {
    if (owners.size > 1) ofSeveralPages.push({ keys: [key], pageIds: [...owners].sort(compareText) });
  }
  // In an order of their own, not the file's: pages given several keys by page id, then keys given to several pages by key.
  ofSeveralKeys.sort((a, b) => compareText(a.pageIds[0], b.pageIds[0]));
  ofSeveralPages.sort((a, b) => compareText(a.keys[0], b.keys[0]));
  return { keys, conflicts: [...ofSeveralKeys, ...ofSeveralPages], problem: null, unidentified: false };
}

// How a warning or a refusal names the earlier spec: as its readers name it (`path`: specFileReaders' file, as the download always named it), or,
// for readers over a text a caller holds, as <out>/app-spec.json.
function priorSpecName(prior, outDir) {
  if (prior && typeof prior.path === 'string') return prior.path;
  const out = String(outDir).replace(/[\\/]+$/, '');
  return out === '.' || out === '' ? 'app-spec.json' : `${out}/app-spec.json`;
}

// The same readers over the text of an earlier spec a caller holds (a caller with no disk), or null for none: they read no file, and answer what
// specFileReaders answers for a plain file holding that text, or for a missing one.
function priorSpecReaders(held) {
  const text = () => {
    if (held === null || held === undefined) throw Object.assign(new Error('ENOENT: there is no earlier app-spec.json'), { code: 'ENOENT' });
    return String(held);
  };
  return { pageKeys: (appUnique, { livePageIds } = {}) => pageKeysRead(text, appUnique, livePageIds), exists: () => held !== null && held !== undefined, text };
}

// The pages the earlier spec's keys leave undecided, and what is wrong with them: `conflicts` is what readPreviousPageKeys found (about the pages of this download
// only) and `keyToId` the keys the page manifest binds (key -> id). A page the manifest binds is not undecided, whatever the file says of it: the manifest is the
// authority, and its key is used. Of every other page in a conflict the file cannot say which key a deployed copy was built with. Returns the pages (by name, then
// id, as { pageId, name }) and the conflicts that concern one of them, or null when there are none.
function undecidedPageKeys(conflicts, keyToId, nameById) {
  const bound = new Set(Array.from((keyToId || new Map()).values(), (id) => String(id).toLowerCase()));
  const undecided = new Map();
  const concerning = [];
  for (const conflict of conflicts || []) {
    const open = conflict.pageIds.filter((id) => !bound.has(id));
    if (!open.length) continue;
    concerning.push(conflict);
    for (const id of open) undecided.set(id, (nameById && nameById.get(id)) || id);
  }
  if (!undecided.size) return null;
  return { pages: [...undecided].map(([pageId, name]) => ({ pageId, name })).sort(comparePages), conflicts: concerning };
}

// The refusal of a download whose earlier spec leaves page keys undecided (undecidedPageKeys). It names each page with its id and each key, says why guessing is
// not safe and what the two ways on are. It is the only thing the download answers then: nothing has been written.
function pageKeysRefusal(specPath, undecided, nameById) {
  const quoted = (list) => list.map((key) => `'${key}'`).join(', ');
  const named = (id) => ({ pageId: id, name: (nameById && nameById.get(id)) || id });
  const describe = (pages) => pages.map((p) => `${JSON.stringify(p.name)} (${p.pageId})`).join(', ');
  const found = undecided.conflicts.map((c) => (c.pageIds.length > 1
    ? `the key ${quoted(c.keys)} is given to ${c.pageIds.length} pages: ${describe(c.pageIds.map(named).sort(comparePages))}`
    : `${describe(c.pageIds.map(named))} is given ${c.keys.length} keys: ${quoted(c.keys)}`));
  return {
    ok: false,
    code: 'page-keys-ambiguous',
    error: `the page keys in ${specPath} cannot be told apart for ${undecided.pages.length} page(s) that the app's page manifest does not bind: ${found.join('; ')}. `
      + 'A page\'s key is its identity in a rebuild: a copy of an earlier spec that was deployed to another environment has each key bound to the page it built there, '
      + 'so giving these pages fresh keys could make that copy update the wrong pages. Nothing was written. Correct the file so that each page has one key and each key one page '
      + '(the keys an earlier download wrote are the ones a deployed copy was built with) and download again; or download again with --reset-page-keys to give exactly these pages '
      + 'fresh keys, minted in page-id order (every other page keeps its key), and check each key against every environment that holds a copy of the earlier spec before you deploy this spec there.',
    pages: undecided.pages,
    conflicts: undecided.conflicts,
  };
}

// Assign a STABLE key to every downloaded page + carry the manifest's v2 semantics. A page's key is its identity in a rebuild (a spec
// deployed to another environment holds no page ids, so that environment binds each key to the page it created there): once a page has
// one it keeps it, and a key never depends on the order pages are read or written in. It comes from, in this order:
//   1. the manifest: `keyToId` (from reconcilePageIds - the authority: manifest-confirmed-live id -> unique live-name, ambiguous already
//      HALTed upstream) binds manifest keys to live ids; a page bound there reuses that key + purpose/navigatesTo/pageInput/dataSources;
//   2. `previousKeys` (Map<lower-cased page id, key>, readPreviousPageKeys): the key an earlier download of this app gave the page,
//      matched by the page's id - unless the manifest already gave that key to another page;
//   3. a FRESH unique slug of the page's name, for a page with neither (legacy app / Maker-authored; design section 7.3 - NOT the old name
//      shape, which drifted on rename). Only these are minted, after every key above is taken, and in the order of the pages' IDS: when two
//      names make one slug, the lower id gets the plain slug and the next `-2`. Never by name, which is not stable, never by the order
//      the pages arrive in. (It is the order earlier releases minted in on a file system that lists its folders by name.)
// Returns idToKey for reverse-normalizing nav literals. Mutates pages. This uses reconcilePageIds, NOT a name-collapsing Map.
function assignPageKeys(pages, manifest, keyToId, previousKeys) {
  const idToKey = new Map();
  const used = new Set();
  const manifestByKey = new Map(((manifest && manifest.pages) || []).map((m) => [m.key, m]));
  // Build idToKey (lowercase-id -> key) from the reconciled binding so reverseResolveNavIds can
  // rewrite nav pageId literals back to their symbolic keys (structural, nav literals only).
  for (const [key, id] of (keyToId || new Map())) { idToKey.set(String(id).toLowerCase(), key); used.add(key); }
  // Slug-minter: converts a display name to a stable lowercase slug. De-dupes with a -N suffix when
  // the same slug has already been assigned to another page (collision on rename or duplicate names).
  const mint = (name) => {
    const base = String(name || 'page').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
    let k = base;
    let i = 2;
    while (used.has(k)) k = `${base}-${i++}`;
    used.add(k);
    return k;
  };
  // First pass: assign keys to pages that are bound (manifest-confirmed-live id) + carry v2 semantics.
  for (const p of pages) {
    const bound = idToKey.get(String(p.pageId).toLowerCase());
    if (!bound) continue;
    p.key = bound;
    const m = manifestByKey.get(bound);
    if (m) {
      if (m.purpose !== undefined) p.purpose = m.purpose;
      if (m.navigatesTo) p.navigatesTo = m.navigatesTo;
      if (m.pageInput !== undefined) p.pageInput = m.pageInput;
      // Only copy manifest dataSources when the download gave us nothing (the page's own config normally carries them).
      if (m.dataSources && !(p.dataSources || []).length) p.dataSources = m.dataSources;
    }
  }
  // Second pass: a page the manifest does not bind keeps the key an earlier download of this app gave it. Taken in id order, so that even
  // a map that gives one key to two pages has one answer; a key the manifest bound to another page is not taken twice (it stays with the
  // manifest's page, and this one is minted below).
  const unkeyed = () => pages.filter((q) => !q.key).sort(comparePageIds);
  for (const p of unkeyed()) {
    const id = String(p.pageId).toLowerCase();
    const kept = previousKeys && previousKeys.get(id);
    if (!kept || used.has(kept)) continue;
    p.key = kept;
    used.add(kept);
    idToKey.set(id, kept);
  }
  // Third pass: the pages that are new get a fresh unique slug key, minted in the order of their ids (comparePageIds) after every key above
  // is reserved: a new page cannot take a key an existing page holds, and the page that gets the plain slug of a shared one does not depend
  // on the order of `pages`, which is the order they are written in (name, then id), nor on how the names compare. Minted in arrival or
  // name order, an app downloaded again could swap two pages' keys, and a deployed copy of the spec would swap what the pages hold.
  for (const p of unkeyed()) {
    p.key = mint(p.name);
    idToKey.set(String(p.pageId).toLowerCase(), p.key);
  }
  return idToKey;
}

// Carry an AUTHOR-PINNED `languageCode` across a download, and only from the spec already on disk.
//
// Download deliberately does not read `languageCode` from Dataverse. An LCID copied out of the source
// org would be re-applied verbatim when the spec is rebuilt somewhere else, which is exactly how a
// spec starts failing in an org that has not provisioned that language (#447) - leaving it absent lets
// every target org resolve its own base language, which is the right default.
//
// But silently dropping a value the author WROTE is its own bug, and a quiet one: the next build
// resolves the org default, so newly created columns get one language while the ones from the pinned
// build keep another. A mixed-language app, no error anywhere. So the value is restored from the
// previous spec at this path - the author's own file - and never synthesized from the environment.
//
// Best-effort by design: a missing, unreadable or malformed previous spec just means there is nothing
// to preserve. Failing the download over it would be worse than the wart this fixes. Only a value that
// would itself pass validation is restored - carrying a broken one forward would fail the next build
// for a reason the operator did not cause on this run.
// It reads the earlier spec only through the readers it is handed ({ existsSync, readFileSync }, each called with `specPath`) and says what it
// could not read through `warn`; preserveAuthoredLanguageCode (download-model-app.js) hands it node's fs and stderr.
function preserveAuthoredLanguageCodeFrom(spec, specPath, { existsSync, readFileSync, warn = () => {} }) {
  if (typeof existsSync !== 'function' || typeof readFileSync !== 'function') throw new TypeError('preserveAuthoredLanguageCodeFrom needs the readers of the earlier spec ({ existsSync, readFileSync })');
  if (!spec) return spec;
  const membership = spec.app && (spec.app.tables !== undefined || spec.app.mainForms !== undefined || spec.app.theme !== undefined);
  if (spec.languageCode !== undefined && !membership) return spec;
  try {
    if (!existsSync(specPath)) return spec;
    const prior = JSON.parse(readFileSync(specPath, 'utf8'));
    // Assign the NORMALIZED value, not the raw one. `"1031"` and `" 1031 "` both validate, but a
    // downloaded spec is a generated artifact and should be canonical - writing the author's
    // whitespace or string form back out makes the file's diff noisy and its type inconsistent with
    // every other numeric field the download emits.
    const lcid = prior ? normalizeLanguageCode(prior.languageCode) : null;
    if (spec.languageCode === undefined && lcid !== null) spec.languageCode = lcid;
    // Retain the established API name, but read both authored options once. A lower generated floor
    // must not weaken a newer capability requirement the author already wrote.
    if (membership) {
      setAppMembershipFloor(spec, prior && prior.minimumPluginVersion);
      setAppThemeFloor(spec, prior && prior.minimumPluginVersion);
    }
  } catch (error) {
    if (membership && error.code !== 'ENOENT') {
      warn(`previous app-spec.json options could not be read (${(error && error.message) || error}); a higher authored minimumPluginVersion could not be preserved`);
    }
  }
  return spec;
}

module.exports = { pageKeysRead, priorSpecName, priorSpecReaders, undecidedPageKeys, pageKeysRefusal, assignPageKeys, preserveAuthoredLanguageCodeFrom };
