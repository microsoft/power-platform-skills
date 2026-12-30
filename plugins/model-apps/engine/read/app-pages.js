'use strict';
// The app download's pages: exactly the pages the app's sitemap names, read through the page SDK a few at a time, keyed (the page
// manifest, then the earlier spec's keys) and put in the page sink the download is handed (readAppPages). Every refusal comes before
// a page is read or anything written, so a refused download leaves the output folder as it was.
const { unescapePacName, pageFolderFiles } = require('../features/pages/page-folder.js');
const { parseManifestBase64, manifestResourceName, reconcilePageIds } = require('../features/pages/manifest.js');
const { reverseResolveNavIdsReport } = require('../features/pages/pageref-resolver.js');
const { mapLimit } = require('../support/map-limit.js');
const { isThenable } = require('../support/thenable.js');
const { assignPageKeys, pageKeysRefusal, priorSpecName, undecidedPageKeys } = require('./prior-spec.js');
const { reportWithheld } = require('./prior-snapshot.js');
const { pageBindingsNote, pageBindingsReport } = require('./page-tree.js');
const { lazyFunctions, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them
const { odataLit, [PREPARE]: loadOData } = lazyFunctions(() => require('../contract/odata.js'));

// Entries of `a` whose pageId is absent from `b`. Used BOTH directions to require exact enumerated<->
// downloaded id equality. A gap either way means the download read a different set than exists -
// rebuilding from this spec would silently drop/add pages, so download FAILS instead.
function missingDownloads(a, b) {
  const have = new Set((b || []).map((p) => String(p.pageId).toLowerCase()));
  return (a || []).filter((p) => !have.has(String(p.pageId).toLowerCase()));
}

// Reads every page the sitemap names, by id - so nothing outside this app is read - a few at a time, and answers
// { ok: true, pages: [{ pageId, files }] } in the sitemap's order, or { ok: false, errors } naming each page that could not be read. A page that
// cannot be read is a page the spec would drop: the caller refuses to write one rather than report it as an app without that page. That includes
// a page the SDK holds as raw files, which has no source to put in a folder (the backend throws for it).
async function readSitemapPages(genpage, ids, concurrency) {
  const results = await mapLimit(ids, concurrency, async (id) => {
    try { return { id, page: await genpage.read(id) }; } catch (error) { return { id, error }; }
  }, { firstInOrder: true });
  const failed = results.filter((r) => r.error);
  if (failed.length) return { ok: false, errors: failed.map((r) => `${r.id}: ${(r.error && r.error.message) || r.error}`) };
  return { ok: true, pages: results.map(({ id, page }) => ({ pageId: String(id).toLowerCase(), files: pageFolderFiles(page) })) };
}

// The app's pages - exactly the ones its sitemap names (`smPages`) - read, keyed and put in the page sink (assembleModelApp's page part):
// the page manifest, the env-wide names, the keys an earlier spec gave them (judged before any page is read or anything written), the
// pages themselves, the reverse resolution of their navigation, and what their bindings come to. Answers { pages, manifest, navIdsLeft,
// pageBindings }, or { refusal }: what the download answers instead, with nothing written.
async function readAppPages(sdk, { genpage, outDir, appUnique, smPages, allowLossy, resetPageKeys, concurrency }, { say, pageSink, prior, pageViews, ensureParser }) {
  let pages = [];
  const navIdsLeft = [];
  let manifest = null;
  let pageBindings = null;
  // Durable manifest (stable key->id bindings + v2 semantics). Best-effort: a missing or corrupt
  // manifest falls back to fresh key minting (no v2 semantics for a first-ever download).
  if (appUnique) {
    const rows = await familiesOf(sdk).records.queryRecords('webresource', { select: ['content'], filter: `name eq '${odataLit(manifestResourceName(appUnique))}'`, top: 1 });
    if (rows && rows[0] && rows[0].content) manifest = parseManifestBase64(rows[0].content);
  }

  // Real names from the ENV-WIDE list (env names != sitemap titles). The env-wide
  // list holds each page's actual configured name; the sitemap title is what the
  // Maker chose for the subarea label, which can differ. Using the sitemap title as the page name
  // was the root of the name-vs-title mismatch (live-confirmed).
  const envResult = await genpage.enumerateEnv();
  if (!envResult.ok) {
    return { refusal: { ok: false, error: `page enumeration failed during download: ${envResult.error}` } };
  }
  const envNameById = new Map(
    (envResult.pages || []).filter((p) => p.pageId && p.name)
      .map((p) => [String(p.pageId).toLowerCase(), p.name])
  );

  // Read EXACTLY the sitemap's pages (by id - headless-free, no env-wide over-pull). The
  // sitemap is the MEMBERSHIP authority: we pull precisely this app's pages, no more, no less.
  // The sink and the readers may answer at once (the command line's) or later (a host's staging): each is waited for only when its
  // answer is a thenable, so an answer at once adds no promise turn to the command line's schedule (support/thenable.js).
  const prepared = pageSink.prepare();
  if (isThenable(prepared)) await prepared;
  const sitemapIds = smPages.map((p) => p.pageId);

  // Name resolver: env-wide name (real, stable) primary; sitemap title (XML-entity-decoded) as
  // fallback when the env-wide list doesn't cover an id (shouldn't happen in practice - env-wide
  // lists all pages - but guards against an eventual stale or truncated listing). Either one may hold
  // the `\"` an earlier release's `pac` stored for a `"` (the page's own name always did; a navigation title did when
  // pac wrote it), and the spec's name is what a rebuild sends back - which must not gain a backslash every
  // round trip. So the spec gets the name the page was given (`unescapePacName`).
  const nameById = new Map(smPages.map((p) => {
    const id = String(p.pageId).toLowerCase();
    return [id, unescapePacName(envNameById.get(id) || p.title || p.pageId)];
  }));

  // Reconcile by MEMBERSHIP. For download, existence AND membership are both the sitemap ids
  // (the pages we are about to pull - a page of the sitemap that cannot be pulled fails the download below). This differs from the build path, which
  // uses the env-wide EXISTENCE set (because a build must find crash-orphaned pages that are not yet in the sitemap). It needs no page content, so it
  // is done first: the keys below are judged before anything is read or written.
  const { keyToId, conflicts } = reconcilePageIds(
    (manifest && manifest.pages) || [],
    manifest,
    sitemapIds, // existenceIds: confirmed present (the sitemap names them)
    sitemapIds  // sitemapIds: membership = same set as existence for the download path
  );
  if (conflicts.length) {
    return { refusal: { ok: false, error: `page identity conflict during download: ${conflicts.map((c) => c.pageId || c.key).join(', ')} \u2014 cannot safely reconstruct` } };
  }

  // The keys an earlier download of this app gave these pages are read, and judged, BEFORE a page is read from the backend or anything is written, so that a
  // refusal leaves the working folder exactly as it was: the file is the maker's only record of those keys, and the page folders may hold edits. Only the rows of
  // the pages this app has now count: a row of a page that is gone says nothing about a page that is here.
  const priorSpecPath = priorSpecName(prior, outDir);
  let previous = prior.pageKeys(appUnique, { livePageIds: sitemapIds });
  if (isThenable(previous)) previous = await previous;
  if (previous.problem) {
    say(`WARNING: the app-spec.json in ${outDir} could not be read (${previous.problem}), so the page keys of an earlier download were not kept: a page that the page manifest does not bind is given a fresh key, which can differ from the one a copy of that spec already deployed to another environment was built with.\n`);
  }
  if (previous.unidentified) {
    say(`WARNING: the app-spec.json in ${outDir} does not say which app it describes (its app.uniqueName is missing, blank or not a text), so its page keys were not used as the earlier keys of this app: a page that the page manifest does not bind is given a fresh key, which can differ from the one a copy of that spec already deployed to another environment was built with. A spec an earlier download of this app wrote names the app in app.uniqueName.\n`);
  }
      // A spec the host refused to read through (a link: prior-snapshot.js) is said to have preserved nothing, here, right after the
      // page-keys warning - the first point that consults it.
      reportWithheld(prior, say);
  // Keys that cannot be told apart for a page the manifest does not bind are not minted afresh behind the maker's back - that is how two pages of a
  // deployed copy swap what they hold - unless the maker has said to (--reset-page-keys).
  const undecided = undecidedPageKeys(previous.conflicts, keyToId, nameById);
  if (undecided && !resetPageKeys) return { refusal: pageKeysRefusal(priorSpecPath, undecided, nameById) };

  const read = await readSitemapPages(genpage, sitemapIds, concurrency);
  if (!read.ok) return { refusal: { ok: false, error: `page download failed: ${read.errors.join('; ')}` } };
  // The sink writes the tree (or holds it) and reads it back as a download writes it: the pages, by name then id, and what of their
  // configs could not be read or kept.
  let received = pageSink.receive(read, nameById);
  if (isThenable(received)) received = await received;
  const { unreadableConfigs, unkeptModels, unkeptBindings } = received;
  pages = received.pages;
  // Reported, not gated: a page whose model is left out rebuilds exactly as every page did before the spec carried models - an
  // update leaves the model the page already has as it is (the SDK writes only what a spec names), and a page the rebuild creates
  // gets none.
  if (unkeptModels.length) {
    say(`WARNING: ${unkeptModels.length} page model id(s) the App Spec cannot hold were left out, so a rebuild keeps the model of a page that exists as it is and stores none on a page it creates: ${unkeptModels.map((u) => `${u.pageId} (${JSON.stringify(u.model)})`).join(', ')}\n`);
  }
  // A page whose config.json could not be read has UNKNOWN data sources, and the spec would claim
  // it has none - rebuilding it with no table bindings while its source still queries the table.
  // That is exactly the class of silent loss `--allow-lossy-download` exists to gate.
  if (unreadableConfigs.length) {
    const detail = unreadableConfigs.map((u) => `${u.pageId} (${u.reason})`).join(', ');
    if (!allowLossy) {
      return { refusal: { ok: false, error: `could not read config.json for page(s): ${detail} \u2014 their data-source bindings are unknown, so refusing to write a spec that would silently rebuild them unbound. Re-run with --allow-lossy-download to accept the loss.` } };
    }
    say(`WARNING: ${unreadableConfigs.length} page config(s) unreadable; their data-source bindings are DROPPED, and their connector and Custom API bindings are not in the spec either (a rebuild into this environment leaves those as they are): ${detail}\n`);
  }

  // Bidirectional exact equality: sitemap ids <-> downloaded ids. A gap either way means the download
  // read a different set than the sitemap declares - rebuilding from this spec would silently
  // drop or add pages, so download FAILS instead.
  const missing = missingDownloads(smPages, pages);
  if (missing.length) {
    return { refusal: { ok: false, error: `sitemap page(s) not downloaded: ${missing.map((p) => p.title || p.pageId).join(', ')} \u2014 refusing to write a spec that would drop them` } };
  }
  const extra = missingDownloads(pages, smPages);
  if (extra.length) {
    return { refusal: { ok: false, error: `downloaded page(s) not in the sitemap: ${extra.map((p) => p.pageId).join(', ')} \u2014 inconsistent page set` } };
  }

  // Assign stable keys + carry v2 semantics (navigatesTo/purpose/pageInput) from the manifest.
  // Pages bound to manifest keys reuse their key and semantics; the other pages keep the key an earlier download of this app
  // gave them (the app-spec.json this download replaces); only pages with neither (Maker-added, not in the manifest) get a
  // fresh slug key minted from their env-wide name - and so do the pages whose earlier keys cannot be told apart, when the maker said to (--reset-page-keys).
  const idToKey = assignPageKeys(pages, manifest, keyToId, previous.keys);
  if (undecided) {
    const keyOf = new Map(pages.map((p) => [String(p.pageId).toLowerCase(), p.key]));
    say(`WARNING: --reset-page-keys: ${undecided.pages.length} page(s) were given a fresh key because the app-spec.json in ${outDir} gave them keys that cannot be told apart (${undecided.pages.map((p) => `${JSON.stringify(p.name)} (${keyOf.get(p.pageId)})`).join(', ')}). A key is a page's identity in a rebuild: another environment that holds a copy of the earlier spec has the earlier keys bound to its pages, so deploying this spec there could update a different page than the earlier one did. Check each key against that environment before you deploy this spec there.\n`);
  }
  // A key that is not the earlier one was given by the manifest (it outranks the file, and it holds a key for a page, or a page for a key,
  // that the file says otherwise of). Say so: a copy of the earlier spec deployed to another environment binds the earlier keys there.
  const moved = pages.filter((p) => previous.keys.has(String(p.pageId).toLowerCase()) && previous.keys.get(String(p.pageId).toLowerCase()) !== p.key);
  if (moved.length) {
    say(`WARNING: ${moved.length} page(s) have a different key than in the app-spec.json this download replaces (${moved.map((p) => `${JSON.stringify(p.name)} (${previous.keys.get(String(p.pageId).toLowerCase())} -> ${p.key})`).join(', ')}) because the app's page manifest binds them differently. A key is a page's identity in a rebuild: another environment that holds a copy of the earlier spec has the earlier keys bound to its pages, so deploying this spec there would update a different page than the earlier one did. Check each key against that environment before you deploy this spec there, or give each page its earlier key again (in app-spec.json, in navigatesTo and in the PAGEREF_ tokens of the page source).\n`);
  }

  // Reverse-resolve nav pageId literals -> symbolic PAGEREF_<key> tokens (structural, oracle-safe). Only a double-quoted literal before any
  // place the lexer reads by guess is turned back, and only if the build would take the page written that way (see
  // reverseResolveNavIdsReport); the ids it leaves are reported below.
  for (const p of pages) {
    let src = pageSink.source(p.codeFile);                      // FAIL on a planted link or a read error (no swallow)
    if (isThenable(src)) src = await src;
    let rev;
    try {
      rev = reverseResolveNavIdsReport(src, idToKey, { pageViews }); // structural - nav pageId literals only
    } catch (error) {
      if (!(error && error.code === 'PAGE_PARSER_UNAVAILABLE')) throw error;
      // A host whose parser loads lazily is asked to load it once, now that a page needs it; the page is then read again.
      rev = ensureParser && await ensureParser() ? retryWithParser(src, idToKey, pageViews) : null;
      if (rev === null) {
        return { refusal: { ok: false, code: 'PAGE_PARSER_REQUIRED', error: `page ${JSON.stringify(p.name)} (${p.pageId}) could not be reverse-resolved: its navigation is read only with the page parser (the lexer had to guess at it), and none was handed to readModelApp. Nothing was written. Hand in \`parser\` (a function that answers the TypeScript compiler), as the command-line download does.` } };
      }
    }
    if (rev.code !== src) {
      const replaced = pageSink.replaceSource(p.codeFile, rev.code); // FAIL on a write error (no swallow)
      if (isThenable(replaced)) await replaced;
    }
    for (const left of rev.left) navIdsLeft.push({ page: p.name, ...left });
  }
  const settled = pageSink.settle();
  if (isThenable(settled)) await settled;
  // Every page id of this app still in a downloaded page is reported, whether a call the checker recognised holds it or not (see
  // knownIdsLeft in pageref-resolver.js). One in a navigation call is a hardcoded page id to the build, which refuses one, so say so now
  // rather than at the rebuild; one that is data can stay.
  if (navIdsLeft.length) {
    const why = (l) => {
      if (l.why === 'quote') return 'not a double-quoted literal';
      if (l.why === 'text') return 'not a navigation pageId literal (data, text or a comment)';
      // The page as tokens would not rebuild (see rebuildRefusal in pageref-resolver.js): none was written, so every id of the page is as deployed.
      if (l.why === 'would-not-rebuild') return `kept as the id: written as tokens the page would not rebuild${l.frontier ? ` \u2014 it would have a "${l.frontier.kind}" ambiguity at line ${l.frontier.line}, column ${l.frontier.column}, where the build stops trusting what it reads` : ''}`;
      return `${l.frontier.reaches ? 'in a call that reaches' : 'after'} the "${l.frontier.kind}" ambiguity at line ${l.frontier.line}, column ${l.frontier.column}`;
    };
    say(`WARNING: ${navIdsLeft.length} page id(s) of this app remain in the downloaded page source instead of PAGEREF_ tokens (${navIdsLeft.map((l) => `page "${l.page}" line ${l.line}, column ${l.column}: ${why(l)}`).join('; ')}) \u2014 a navigation call that keeps one is a hardcoded page id, which a rebuild refuses: write it as a double-quoted "PAGEREF_<key>" literal in a navigateTo call whose options object is written inline, before any construct this check reads by guess, then rebuild. An id that is data \u2014 a record id, text, a comment \u2014 can stay.\n`);
  }

  // The connector and Custom API bindings the pages hold. The spec states them (parseDownloadedPages), so a rebuild writes them back; what it cannot do in another environment is said here - and in the result - rather
  // than left for the first call through a binding that cannot resolve. Silent when no page holds one.
  pageBindings = pageBindingsReport(pages, unkeptBindings);
  if (pageBindings) say(pageBindingsNote(pageBindings));

  // Warn about manifest pages no longer in the sitemap (Maker-deleted in the live app). The
  // rebuilt spec drops these pages; the warning mirrors the droppedSubareaCount WARNING below.
  const liveSet = new Set(sitemapIds.map((id) => String(id).toLowerCase()));
  const goneManifestPages = ((manifest && manifest.pages) || []).filter(
    (mp) => mp.pageId && !liveSet.has(String(mp.pageId).toLowerCase())
  );
  if (goneManifestPages.length) {
    say(`WARNING: ${goneManifestPages.length} manifest page(s) are no longer in the app sitemap (deleted in Maker): ${goneManifestPages.map((p) => p.name || p.pageId).join(', ')} \u2014 the rebuilt spec drops them.\n`);
  }
  return { pages, manifest, navIdsLeft, pageBindings };
}

// The second reading of a page once the host loaded its parser (readAppPages): null when the parser is still not there.
function retryWithParser(src, idToKey, pageViews) {
  try {
    return reverseResolveNavIdsReport(src, idToKey, { pageViews });
  } catch (error) {
    if (error && error.code === 'PAGE_PARSER_UNAVAILABLE') return null;
    throw error;
  }
}

// Loads the family selector this file takes lazily (and the files its reads reach), ahead of a read's first call, so the read loads nothing
// while it runs: an entry that hands a read out calls it when the read is acquired (engine/support/lazy-functions.js PREPARE).
function prepareReads() { loadFamilies(); loadOData(); }

module.exports = { missingDownloads, readAppPages, prepareReads };
