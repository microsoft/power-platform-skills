'use strict';
// The Node host's `staging` port (engine/ports/staging.js): the local sink a read of an app writes into, over the maker's app
// folder `outDir`. It publishes what the download script (scripts/download-model-app.js) publishes, in the same steps and with the
// same code (page-tree-swap.js, lib/safe-fs.js, lib/deployed-baseline.js), so a read through the engine leaves the folder as a
// download does:
//
//   write('pages/<id>/<file>')  the file is written into a hidden staging folder inside <out> (makePageStage), made at the first
//                               page write — never at open, so a read refused before it stages a page has made nothing — and
//                               every read, write and removal in it goes through that folder's guarded fs (generatedFolders);
//   write('app-spec.json')      the spec's bytes are kept in memory, a copy;
//   read(key)                   a page file is read back from the staging folder (through the guard, held to what was written
//                               as the commit's read is, below), the spec from memory;
//   commit()                    'checks': the staged tree is read back whole — each file held to what this host wrote there:
//                               a plain file with one name, of the size and the bytes written (heldToWritten), so a file put in
//                               a staged one's place after it was written (a hard link to a file outside, or one rewritten
//                               in place) refuses the commit — and the staging folder removed (the download's
//                               WARNING lines when it cannot be), a folder found replaced by a link at any check refusing the
//                               commit; then, holding the folder's publication lock (PUBLISH_LOCK) until the baseline is
//                               written, the earlier app-spec.json held to what the run read of it (priorSpec, holdPriorSpec);
//                               then, for the managed download, its binding store held unchanged (managed.storeCheck); then,
//                               when a tree is due (the spec alone, for a managed download with none), the refusals
//                               writePageTree and the spec's write would make, made without writing (as the download makes
//                               them, before it publishes); then the managed download's fragments file (managed.fragments);
//                               'tree': writePageTree, the swap of pages/; 'spec': app-spec.json written; and the deployed
//                               baseline, best-effort, from the spec bytes staged, with an UNSAFE_OUTPUT failure named in a
//                               WARNING line as the download does.
//
// The managed fragments file is written by the host's own hook (managed.fragments, lib/managed-fragments.js), never through a key:
// it is made exclusively under a name chosen when it is made, so its key is refused at write().
// What failed, and the error it failed with, is kept for the invocation (`failure()`), never put in an answer: the port answers
// only the contract's kinds, and the caller says what they mean in its own words.
//
// The bounds are this host's own, declared on the port: a write is refused before anything is written when its change of count or
// bytes (a replacement counts its difference) would pass them. Each method does all of its work before it first yields, so two
// writes started together are reserved and written one after the other.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { assertSafeOutputDir, assertPlainFileTarget, assertFileReplaceable, writeFileSafe } = require('../../lib/safe-fs.js');
const { redactFileData } = require('../../lib/output-redaction.js');
const { writeBaseline: writeDeployedBaseline } = require('../../lib/deployed-baseline.js');
const { writePageTree, assertPageTreeReplaceable, makePageStage, removePageStage, stagedReadbackRefused } = require('./page-tree-swap.js');
const { stagingKeyOf, stagingOverLimit } = require('../../../engine/ports/staging.js');
const { confinePortableName } = require('../../../engine/support/logical-path.js');
const { withRecordLease } = require('../../lib/record-lease.js');

// The publication lock of one output folder: `<out>/.download-publish.lock`. Two downloads into the same folder each held the
// earlier spec to what they read and then replaced pages/ and the spec in turn; one could pass that check after the other had
// installed its pages and before it wrote its spec, and both answered published — the spec and the baseline of the one, the page
// tree of the other. So the whole publication, from the earlier spec's last check through the fragments file, pages/, the spec
// and the baseline, holds this lock. It lives in the folder itself, so every path that names the folder (an alias, a link above
// it) takes the same file. It is the workspace records' lease (lib/record-lease.js): taken over only from a download proven
// gone, and waited for about a second; one still held after that (a download paused, or one whose death cannot be proven) refuses
// this publication before it replaces anything, with the lock named, rather than blocking forever.
const PUBLISH_LOCK = '.download-publish';
const publishLocked = (reason) => Object.assign(new Error(`the download's publication lock was not taken: ${reason}. Another download into this folder may be publishing; nothing was replaced — run the same download again when it has finished (if none is running, delete that lock file first)`), { code: 'DOWNLOAD_LOCKED' });

// Far above any app's page tree; the download held everything in memory before it had bounds at all.
const DEFAULT_LIMITS = Object.freeze({ maxEntries: 100000, maxTotalBytes: 1024 * 1024 * 1024 });

const REFUSED = Object.freeze({ kind: 'refused' });
const uncertain = (confirmed, unknown) => Object.freeze({ kind: 'uncertain', confirmed, unknown });
const published = (baseline) => Object.freeze({ kind: 'published', baseline });
const refusal = (code, message) => Object.assign(new Error(`staging: ${message}`), { code });
const textOf = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const changedSince = (file, what) => Object.assign(new Error(`refusing to publish ${file}: it is not the file this download staged there (${what}), so the pages read back are not used, and pages/ was not written`), { code: 'UNSAFE_OUTPUT', reason: 'changed' });
const priorChanged = (file, what) => Object.assign(new Error(`${file} changed while the download ran (${what})`), { code: 'PRIOR_SPEC_CHANGED' });
// O_NOFOLLOW where the platform has it; where it does not (Windows) the descriptor's identity, checked against the capture's, is
// what tells a link's target from the file captured.
const PRIOR_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
// The entry's identity and size, never its modification time: a backup, a sync client or an editor that saves the same bytes moves
// the time without changing anything the run pinned, and the bytes themselves are compared by hash below.
const sameEntry = (st, id) => st.dev === id.dev && st.ino === id.ino && st.size === id.size;

// The earlier spec's last check, made just before the publication replaces anything: the name still holds what the run read
// before sign-in (`prior`: { absent } | { identity, sha256 } | { identity, linked }) — nothing there when nothing was, the same
// entry with the same bytes (read through ONE descriptor) when a file was, the same link when a link was. The run read the spec
// once and kept its pins from that read; a spec put there, removed or rewritten since was never read, and publishing over it
// would drop what it pins, so any difference refuses the publication (the older read re-read the file at this point instead).
// This is the last look before the write, not a lock: a save that lands after it is overwritten by the download, as one landing
// after the older read's re-read was (download-prior-spec.test.js pins that window).
function holdPriorSpec(file, prior, fsImpl) {
  let st = null;
  try { st = fsImpl.lstatSync(file, { bigint: true }); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
  if (prior.absent) {
    if (st) throw priorChanged(file, 'it was put there after the download read the folder');
    return;
  }
  if (!st) throw priorChanged(file, 'it was removed after the download read it');
  const id = prior.identity;
  if (!id || !sameEntry(st, id) || st.isSymbolicLink() !== id.link) throw priorChanged(file, 'it is not the file the download read');
  if (prior.linked) {
    // A link is not read through, so its own entry is all the run held. A hard link's entry is a regular file's: it holds the run
    // to nothing unless it is still one (more than one name), which the spec's own write then refuses to replace (safe-fs.js) — a
    // regular file with one name in its place was never read, and its hash is not skipped for a label.
    if (id.link || Number(st.nlink) > 1) return;
    throw priorChanged(file, 'it is not the link the download met');
  }
  const fd = fsImpl.openSync(file, PRIOR_FLAGS);
  try {
    const now = fsImpl.fstatSync(fd, { bigint: true });
    if (!now.isFile() || !sameEntry(now, id)) throw priorChanged(file, 'it is not the file the download read');
    const bytes = Buffer.alloc(Number(id.size));
    let at = 0;
    while (at < bytes.length) {
      const read = fsImpl.readSync(fd, bytes, at, bytes.length - at, at);
      if (read === 0) break;
      at += read;
    }
    if (at !== bytes.length || fsImpl.readSync(fd, Buffer.alloc(1), 0, 1, at) !== 0 || sha256(bytes) !== prior.sha256) {
      throw priorChanged(file, 'its bytes are not the ones the download read');
    }
  } finally {
    fsImpl.closeSync(fd);
  }
}

// Every read of a staged page — the engine's and the commit's last one — held to what was written (`written`: its size and SHA-256): the name is a plain file with one name
// (assertPlainFileTarget refuses a link, a non-file and a hard link), and the file read through ONE descriptor is still that — a
// regular file, one name, the size written — and holds exactly the bytes written. Reading through the descriptor that was checked
// leaves no moment between the check and the read in which another file can be put in its place.
function heldToWritten(stageFs, file, written) {
  assertPlainFileTarget(file, { fs: stageFs });
  const fd = stageFs.openSync(file, 'r');
  try {
    const st = stageFs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw changedSince(file, st.isFile() ? `${st.nlink} names share it` : 'not a regular file');
    if (st.size !== written.size) throw changedSince(file, `${st.size} bytes, not the ${written.size} written`);
    const bytes = Buffer.alloc(written.size);
    let at = 0;
    while (at < bytes.length) {
      const read = stageFs.readSync(fd, bytes, at, bytes.length - at, at);
      if (read === 0) break;
      at += read;
    }
    if (at !== written.size || stageFs.readSync(fd, Buffer.alloc(1), 0, 1, at) !== 0) throw changedSince(file, 'its size changed while it was read');
    if (sha256(bytes) !== written.sha256) throw changedSince(file, 'its bytes are not the ones written');
    return bytes;
  } finally {
    stageFs.closeSync(fd);
  }
}

/**
 * @param {object} options
 * @param {string} options.outDir          the maker's app folder
 * @param {string} options.environment     the environment's canonical origin, recorded in the baseline
 * @param {string} options.appUniqueName   the app's unique name, recorded in the baseline
 * @param {(line: string) => void} options.warn  where each WARNING line goes (the download's stderr)
 * @param {{ absent: true } | { identity: object, sha256: string } | { identity: object, linked: true }} [options.priorSpec]
 *        the earlier app-spec.json as the run read it; when given, the publication refuses (step 'checks', subject 'prior-spec')
 *        before replacing anything unless the name still holds exactly that (holdPriorSpec)
 * @param {{ maxEntries: number, maxTotalBytes: number }} [options.limits]
 * @param {typeof fs} [options.fs]          for tests: a faulty fs under every check and write
 * @param {Function} [options.writeBaseline] for tests: a baseline write that fails
 * @param {{ attempts?: number, sleep?: Function, owner?: object }} [options.leaseDeps]
 *        for tests: the publication lock's wait and owner seams (lib/record-lease.js withRecordLease `deps`)
 * @param {{ storeCheck: () => void, fragments: () => void }} [options.managed]
 *        the managed download's two last checks, each refusing the publication (step 'checks', subject 'managed-store' or
 *        'managed-fragments') when it throws: the binding store unchanged, and the fragments file written (see publish)
 * @returns {{ port: object, failure: () => ({ step: string, subject: string, error: unknown } | null) }}
 */
function createNodeStaging({ outDir, environment, appUniqueName, warn, priorSpec = null, limits = DEFAULT_LIMITS, fs: fsImpl = fs, writeBaseline = writeDeployedBaseline, managed = null, leaseDeps = {} } = {}) {
  for (const [name, value] of Object.entries({ outDir, environment, appUniqueName })) {
    if (typeof value !== 'string' || value.length === 0) throw new TypeError(`createNodeStaging: \`${name}\` is a non-empty string`);
  }
  if (typeof warn !== 'function') throw new TypeError('createNodeStaging: `warn` is a function');
  if (managed !== null && (typeof managed.storeCheck !== 'function' || typeof managed.fragments !== 'function')) {
    throw new TypeError('createNodeStaging: `managed` is { storeCheck(), fragments() }');
  }
  const bounds = Object.freeze({ maxEntries: limits.maxEntries, maxTotalBytes: limits.maxTotalBytes });
  stagingOverLimit(bounds, { entries: 0, bytes: 0 });
  // As the download names them: pages/ under the resolved folder, the spec and the workspace under the folder as given.
  const pagesRoot = path.join(path.resolve(outDir), 'pages');
  const publishRoot = path.resolve(outDir);
  const specPath = path.join(outDir, 'app-spec.json');
  let lastFailure = null;
  const fail = (step, subject, error) => { lastFailure = Object.freeze({ step, subject, error }); };

  function openSession() {
    const staged = new Map(); // key → { kind, size, bytes (the spec's only) }, in the order first staged
    let total = 0;
    let state = 'open'; // 'open' | 'broken' (a write failed part way) | 'committed' | 'closed'
    let stage = null;
    let stageRemoved = false;
    const live = (op) => {
      if (state === 'committed' || state === 'closed') throw refusal('STAGING_CLOSED', `${op}: the session was committed or aborted`);
    };
    const fileOf = (key) => path.join(stage.dir, ...key.split('/'));
    const removeStage = () => {
      if (!stage || stageRemoved) return null;
      stageRemoved = true;
      return removePageStage(stage, warn);
    };

    // The staged tree as it now is in the staging folder, read back whole through the guard: the bytes writePageTree publishes.
    function readBack() {
      const pages = new Map();
      for (const [key, entry] of staged) {
        if (entry.kind !== 'page') continue;
        const { pageId, file } = stagingKeyOf(key);
        if (!pages.has(pageId)) pages.set(pageId, {});
        pages.get(pageId)[file] = heldToWritten(stage.fs, fileOf(key), entry.written).toString('utf8');
      }
      return [...pages].map(([pageId, files]) => ({ pageId, files }));
    }

    function publish() {
      const spec = staged.get('app-spec.json');
      const treeDue = [...staged.values()].some((entry) => entry.kind === 'page');
      let pages = null;
      let readError = null;
      if (treeDue) {
        try { pages = readBack(); } catch (e) { readError = e; }
      }
      const left = removeStage();
      if (!spec) return REFUSED;
      if (stage && (left === 'UNSAFE_OUTPUT' || stage.refused())) { fail('checks', 'staging-folder', stagedReadbackRefused(stage.dir)); return REFUSED; }
      if (readError) { fail('checks', 'staging-folder', readError); return REFUSED; }
      // Everything from the earlier spec's last check to the baseline runs under the folder's publication lock (PUBLISH_LOCK).
      const leased = withRecordLease(publishRoot, PUBLISH_LOCK, () => publishHeld(spec, pages, treeDue), leaseDeps);
      if (!leased.ok) { fail('checks', 'publish-lock', publishLocked(leased.reason)); return REFUSED; }
      return leased.value;
    }

    function publishHeld(spec, pages, treeDue) {
      if (priorSpec) {
        try { holdPriorSpec(specPath, priorSpec, fsImpl); } catch (e) { fail('checks', 'prior-spec', e); return REFUSED; }
      }
      // The managed download's order (download-model-app.js before the read moved): the binding store is held to the revision its
      // restore first read, then the tree and the spec are checked as replaceable — the spec even with no tree, so that every
      // refusal a look beforehand can make comes before the fragments file is written — and only then is the fragments file
      // written, before the tree and the spec.
      if (managed) {
        try { managed.storeCheck(); } catch (e) { fail('checks', 'managed-store', e); return REFUSED; }
      }
      if (treeDue) {
        try { assertPageTreeReplaceable(pagesRoot, fsImpl); } catch (e) { fail('checks', 'pages', e); return REFUSED; }
      }
      if (treeDue || managed) {
        try { assertFileReplaceable(specPath, { fs: fsImpl }); } catch (e) { fail('checks', 'spec', e); return REFUSED; }
      }
      if (managed) {
        try { managed.fragments(); } catch (e) { fail('checks', 'managed-fragments', e); return REFUSED; }
      }
      if (treeDue) {
        try { writePageTree(pagesRoot, pages, { fs: fsImpl, warn }); } catch (e) { fail('tree', 'pages', e); return uncertain('checks', 'tree'); }
      }
      const specText = textOf(spec.bytes);
      try {
        writeFileSafe(specPath, specText, { fs: fsImpl });
      } catch (e) {
        fail('spec', 'spec', e);
        return uncertain(treeDue ? 'tree' : 'checks', 'spec');
      }
      // Best-effort: a copy with no baseline still builds. A link at .maker-workspace is named, not followed.
      try {
        const baselineDir = path.join(outDir, '.maker-workspace');
        assertSafeOutputDir(baselineDir, { create: true, fs: fsImpl });
        writeBaseline(baselineDir, JSON.parse(specText), { appDir: outDir, environment, appUniqueName, fromSpec: true });
      } catch (e) {
        if (e && e.code === 'UNSAFE_OUTPUT') warn(`WARNING: ${e.message}\n`);
        fail('baseline', 'baseline', e);
        return published('not-written');
      }
      return published('written');
    }

    return Object.freeze({
      async write(key, bytes) {
        live('write');
        if (state === 'broken') throw refusal('STAGING_BROKEN', 'write: an earlier write failed part way');
        const named = stagingKeyOf(key);
        if (named === null) throw refusal('STAGING_KEY', 'write: a key names the spec or a page file');
        if (named.kind === 'fragments') throw refusal('STAGING_KEY', 'write: this host does not publish the managed fragments file');
        try {
          confinePortableName(key, [...staged.keys()].filter((other) => other !== key));
        } catch {
          throw refusal('STAGING_KEY', 'write: the key is another spelling of one already staged');
        }
        if (!(bytes instanceof Uint8Array)) throw new TypeError('staging: write(key, bytes) takes a Uint8Array');
        const copy = Uint8Array.from(bytes);
        const before = staged.has(key) ? staged.get(key).size : 0;
        const counts = { entries: staged.size + (staged.has(key) ? 0 : 1), bytes: total - before + copy.length };
        const over = stagingOverLimit(bounds, counts);
        if (over !== null) throw refusal('STAGING_LIMIT', `write: past the bound ${over}`);
        total = counts.bytes;
        // A page is written as UTF-8 text (as the download writes it), so what is held for its last read is the bytes of that text — as
        // today's writer puts it on disk: writeFileSafe masks every token the process noted (lib/output-redaction.js, the Node host's
        // tokens port notes the one it obtains), so a token a successful reply echoed into a page's source is masked here as the
        // download masks it, and the page's last read is held to the masked bytes, not refused for them.
        const text = named.kind === 'spec' ? null : redactFileData(textOf(copy), { encoding: 'utf8' });
        const onDisk = text === null ? null : Buffer.from(text, 'utf8');
        staged.set(key, { kind: named.kind, size: copy.length, bytes: named.kind === 'spec' ? copy : null, written: onDisk && { size: onDisk.length, sha256: sha256(onDisk) } });
        if (named.kind === 'spec') return;
        try {
          if (!stage) stage = makePageStage(outDir, fsImpl);
          const file = fileOf(key);
          stage.fs.mkdirSync(path.dirname(file), { recursive: true });
          writeFileSafe(file, text, { encoding: 'utf8', fs: stage.fs });
        } catch (e) {
          state = 'broken';
          throw e;
        }
      },
      async read(key) {
        live('read');
        const entry = staged.get(key);
        if (!entry) return null;
        if (entry.kind === 'spec') return Uint8Array.from(entry.bytes);
        return Uint8Array.from(heldToWritten(stage.fs, fileOf(key), entry.written));
      },
      async commit() {
        live('commit');
        const wasBroken = state === 'broken';
        state = 'committed';
        if (wasBroken) { removeStage(); return REFUSED; }
        return publish();
      },
      async abort() {
        if (state === 'closed') return;
        state = 'closed';
        removeStage();
        staged.clear();
      },
    });
  }

  const port = Object.freeze({
    purposes: Object.freeze(['download']),
    limits: bounds,
    async open(request) {
      if (!request || request.purpose !== 'download') throw new TypeError("staging.open: { purpose: 'download' }");
      return openSession();
    },
  });
  return Object.freeze({ port, failure: () => lastFailure });
}

module.exports = { createNodeStaging, DEFAULT_LIMITS };
