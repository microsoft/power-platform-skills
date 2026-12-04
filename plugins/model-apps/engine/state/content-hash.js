'use strict';
// Content-aware phase diff (#2 / changed-only deliverable #2).
//
// The pages and web-resources phase slices in phase-diff.js only see the SPEC. A page carries its
// `source.codeFile` PATH but not the file BYTES; a web resource may carry a `contentPath` instead of
// inline `content`/`contentBase64`. So editing the .tsx (or the referenced web-resource file) while
// leaving the spec JSON identical was INVISIBLE to diffPhases — a real content change reported as "no
// change since last apply". That false negative is exactly what makes a naive partial apply unsafe, so
// the changed-only design (docs/app-builder-design.md) fixes it by hashing the on-disk content and
// folding the hash into the diffed slice.
//
// annotateContentHashes returns a SHALLOW-CLONED spec (the pages/webResources arrays are re-mapped;
// nothing is mutated in place — the real spec object is still handed to the build engine untouched)
// whose implemented pages and contentPath web resources each carry a stable `__contentSha`. Because the
// phase-diff pages/web-resources slices serialize the whole page/web-resource object, that field flows
// into the diff automatically; no change to phase-diff.js's pure slice logic is needed.
//
// I/O is INJECTED via `readFile(relPath) -> string|Buffer|null` so this module stays pure and unit
// testable. A null/undefined return or a throw (missing, unreadable, or permission-denied file) yields
// `__contentSha: null`, which still DIFFERS from any real hex hash — so a vanished or unreadable source
// reads as CHANGED (fail-closed), never as a silent no-op that could bless an un-deployed edit.
//
// The two things this module cannot do in a realm with no Node are taken by createContentHash:
//   sha256(data) -> lowercase hex   the hash folded into the diff (engine/support/hash.js sha256: text as UTF-8, bytes as they are)
//   resolveAppSource(appDir, rel, deps) -> absolute path, or throws an Error whose message ends the source-check line
//                                   (scripts/host/app-source-path.js: the filesystem decides whether the file exists and stays in
//                                   the app folder, through no link or junction)
// The hash is taken, not required, so that what this module needs from outside comes through one port set: the Node binding hands in
// engine/support/hash.js sha256 (whose answer every recorded __contentSha is), and a hosted realm hands in a function with the same answers
// (leaf-goldens.test.js hands engine/support/sha256.js, which hash.js is built on, and compares the bytes).

const { normalizePageSource } = require('../contract/app-spec.js');
const { isAppSourcePath } = require('../contract/app-source-path.js');
const { requirePorts } = require('../support/required-ports.js');

// Resolve the on-disk source path a page's content lives at, or null for an intent (design-only) page
// that has nothing on disk to hash. Delegates to the canonical page-source normalizer so the legacy
// top-level `codeFile`, the `source:{kind:'tsx',codeFile}` shape, and whitespace-trimming rules are
// resolved identically to the build engine (app-spec.js normalizePageSource) — a second copy of that
// logic here could drift and hash the wrong path.
function pageContentPath(page) {
  const src = normalizePageSource(page);
  if (src && src.kind === 'tsx' && typeof src.codeFile === 'string' && src.codeFile) return src.codeFile;
  return null;
}

// The app-folder file a web resource's bytes are read from, or null. Same precedence as sdk-build.js webResourceOpts: inline
// `contentBase64`, then inline `content`, and only then `contentPath`, so a file the build will never read is not named. An unconfined
// path is a schema error from validateAppSpec, so it is not named here either.
function webResourceContentPath(wr) {
  if (!wr || typeof wr !== 'object') return null;
  if (wr.contentBase64 !== undefined || wr.content !== undefined) return null;
  const rel = wr.contentPath;
  return typeof rel === 'string' && isAppSourcePath(rel) ? rel : null;
}

// Every file in the app folder the spec names for the build to read (page code files, web resource contentPath files), as the spec
// spells them. It reads the spec only, never the disk, so an operation can ask it at admission whether the request needs an app folder
// (app-build.js): the checks below name the same files, because they go through the same two functions.
function appSourcePaths(spec) {
  if (!spec || typeof spec !== 'object') return [];
  const pages = Array.isArray(spec.pages) ? spec.pages.filter((p) => p && typeof p === 'object').map(pageContentPath) : [];
  const webResources = Array.isArray(spec.webResources) ? spec.webResources.map(webResourceContentPath) : [];
  return [...pages, ...webResources].filter((rel) => rel !== null);
}

/**
 * @param {{ sha256: (data: string|Uint8Array) => string, resolveAppSource: (appDir: string, rel: string, deps: object) => string }} ports
 */
function createContentHash(ports) {
  // Both ports are checked here, before anything is read: a host without resolveAppSource would otherwise see every source check
  // answer "<path> could not be read" (a missing port read as a missing file), and one without sha256 would fail only after
  // readFile had already been called.
  const { sha256, resolveAppSource } = ports || {};
  requirePorts('createContentHash', { sha256, resolveAppSource }, { sha256: null, resolveAppSource: null });

  // Return a shallow clone of `spec` with `__contentSha` folded into every implemented page and every
  // contentPath web resource. `readFile` performs the actual I/O (see module header). Inline-content web
  // resources (content / contentBase64) are left untouched — their bytes already live in the spec, so the
  // spec diff catches those edits without a hash.
  function annotateContentHashes(spec, readFile) {
    if (!spec || typeof spec !== 'object' || typeof readFile !== 'function') return spec;
    const safeHash = (relPath) => {
      let bytes;
      try {
        bytes = readFile(relPath);
      } catch {
        // Missing / unreadable file: fail-closed to null (see header) rather than throwing out of a diff.
        return null;
      }
      if (bytes === null || bytes === undefined) return null;
      return sha256(bytes);
    };
    const clone = { ...spec };
    if (Array.isArray(spec.pages)) {
      clone.pages = spec.pages.map((p) => {
        const rel = p && typeof p === 'object' ? pageContentPath(p) : null;
        if (!rel) return p; // intent page (no tsx) — nothing on disk to hash
        return { ...p, __contentSha: safeHash(rel) };
      });
    }
    if (Array.isArray(spec.webResources)) {
      clone.webResources = spec.webResources.map((wr) => {
        // Only a contentPath web resource hides its bytes behind a path; inline ones diff via their own
        // content/contentBase64 fields already.
        if (!wr || typeof wr !== 'object' || !wr.contentPath) return wr;
        return { ...wr, __contentSha: safeHash(wr.contentPath) };
      });
    }
    return clone;
  }

  // The hash annotateContentHashes recorded for the page `key` in `spec` — the annotated spec an earlier apply (or a download) wrote to last-applied.json, read back by
  // deployed-baseline.js readBaseline, which returns it only for the app and environment being built — or null when there is none to compare with: no baseline, no page of that key,
  // an intent page (nothing on disk to hash), or a source that could not be read then (recorded as null, which no hash equals). A page is "the one that was last sent" when its
  // bytes hash to this (sha256 of the raw file, as annotateContentHashes hashes them), and nothing else about the page decides it.
  function recordedContentSha(spec, key) {
    const pages = spec && Array.isArray(spec.pages) ? spec.pages : [];
    const page = pages.find((p) => p && typeof p === 'object' && (p.key || p.name) === key);
    return page && typeof page.__contentSha === 'string' && page.__contentSha ? page.__contentSha : null;
  }

  // Validate the on-disk half of every implemented page declaration. Schema validation proves a
  // `source.kind: "tsx"` page NAMES a confined codeFile; this proves the named file exists and is a
  // regular file before lint/preview/dry-run can call the page "implemented". `isFile` is injectable
  // so tests stay hermetic.
  function pageSourceFileErrors(spec, appDir, deps = {}) {
    if (!spec || !Array.isArray(spec.pages) || !appDir) return [];
    const sourceDeps = typeof deps === 'function' ? { isFile: deps, realpath: (p) => p } : deps;
    const errors = [];
    for (const page of spec.pages) {
      const rel = pageContentPath(page);
      if (!rel) continue;
      try {
        resolveAppSource(appDir, rel, sourceDeps);
      } catch (e) {
        errors.push(`page '${page.key || page.name}': codeFile '${rel}' ${e.message}`);
      }
    }
    return errors;
  }

  // The same on-disk check for a web resource read from `contentPath`. Schema validation proves only
  // that the path TEXT stays in the app folder; the filesystem decides whether it names a regular file
  // that does not leave the folder through a link or junction. Without this, the build found out in its
  // web-resources phase — after the solution and tables were already written — and halted half-built.
  function webResourceSourceFileErrors(spec, appDir, deps = {}) {
    if (!spec || !Array.isArray(spec.webResources) || !appDir) return [];
    const sourceDeps = typeof deps === 'function' ? { isFile: deps, realpath: (p) => p } : deps;
    const errors = [];
    for (const wr of spec.webResources) {
      // A file the build will never read (inline content) or an unconfined path (a schema error already) is not this check's to refuse.
      const rel = webResourceContentPath(wr);
      if (rel === null) continue;
      try {
        resolveAppSource(appDir, rel, sourceDeps);
      } catch (e) {
        errors.push(`webResource '${wr.name}': contentPath '${rel}' ${e.message}`);
      }
    }
    return errors;
  }

  // Every app source the build reads from disk: page code files and web resource contentPath files.
  function appSourceFileErrors(spec, appDir, deps = {}) {
    return [...pageSourceFileErrors(spec, appDir, deps), ...webResourceSourceFileErrors(spec, appDir, deps)];
  }

  return { annotateContentHashes, recordedContentSha, pageContentPath, pageSourceFileErrors, webResourceSourceFileErrors, appSourceFileErrors };
}

module.exports = { createContentHash, appSourcePaths };
