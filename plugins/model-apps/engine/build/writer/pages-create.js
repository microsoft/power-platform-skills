'use strict';
// The pages phase, part: the create path (`createPage`, persisted after every create) and the scan of each implemented page's source (navigation
// targets, styling warnings, source hashes). Cut from pagesPhase (pages.js) unchanged; it awaits nothing while it runs (the async functions it
// declares run when the phase calls them), so what the phase sends, and in what order, is the same.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { normalizePageSource } = require('../../contract/app-spec.js');
const { pagesMadeUnchecked } = require('../../features/pages/page-binding-targets.js');
// The page backend's pure half (host/genpage-sdk.js re-exports these same functions; the backend itself stays on the host).
const { suppliedButBlank, sourceText } = require('../../features/app/genpage-sdk.js');
// Structural nav oracle - used in the section 9 PAGEREF_ scan/parity/resolve pipeline. `extractNavTargets`
// classifies every generative navigateTo pageId at a REAL call site (never a decoy string / comment GUID).
// The engine's oracle, handed the page readers from the writer's `pageViews` port: on Node that is host/typescript-views.js's set, the one
// host/pageref-resolver.js injected before, so every page is read the same way.
const {
  extractNavTargets,
  navReferencedKeys,
  navMalformedRefs,
  navTargetParity,
  strayPageRefs,
  describePageRefLocations,
  pageRefAdvice,
  frontierNote,
  resolvePageRefs,
  PAGEREF_RULE,
} = require('../../features/pages/pageref-resolver.js');
const { takePorts } = require('../../support/required-ports.js');
const { isBytes, bytesView } = require('../../support/bytes.js');
const { PAGE_VIEWS_METHODS } = require('../../ports/page-views.js');
const { griffelStyleProblems, describeGriffelRefusal, describeGriffelWarning } = require('../../features/pages/griffel-styles.js');
const { createContentHash } = require('../../state/content-hash.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('./common.js');
const { isUnconfirmedWrite } = require('./web-resource-writes.js');
const { persistPageManifest } = require('./app-artifacts.js');
const { bindingCheckScope } = require('./page-checks.js');
// The stock page readers, made here with no loader for the command line's streaming check only (streamedPageNeedingParser), and loaded at its
// first page: every other build loads typescript-views.js when it always did, through the readers its writer was handed.
const createPageViews = (options) => require('../../features/pages/typescript-views.js').createPageViews(options);

// Whether a view bytesView made begins with the UTF-8 byte order mark (EF BB BF).
const startsWithBom = ({ view, length }) => length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf;

// The page readers (the writer's `pageViews` port), taken ONCE per pages phase and kept on `pagesRun`: every read of a page below asks the
// function taken here. The port is a host's object, and read again it can answer something else - a getter that hands a reader once and null
// after, or one that throws - which would surface as an untyped TypeError (or the getter's own error) AFTER a source was read and hashed. Taken
// here, a port that is absent, null, not a function or a getter that throws is refused at once, typed (PORT_MISSING, naming
// `pageViews.guessedPageViews`: engine/support/required-ports.js takePorts), before anything is read.
function takePageReader(pagesRun) {
  if (!pagesRun.pageReader) pagesRun.pageReader = takePorts('pages phase', pagesRun.callInputs.ports, { pageViews: PAGE_VIEWS_METHODS }).pageViews;
  return pagesRun.pageReader;
}

// A page id's shape, standing in for the ids the targets are given: the resolved copy is read again (resolvePageRefs), and what the lexer
// guesses there depends on where each character is, and on nothing inside a double-quoted literal but its quotes and backslashes - so a copy
// with this id in every target's place is guessed in exactly where the copy with the real ids will be.
const STAND_IN_PAGE_ID = '00000000-0000-0000-0000-000000000000';

// A host may hand page readers with no parser (typescript-views.js createPageViews with no loader: PAGE_PARSER_UNAVAILABLE where a parse is
// needed, and only there). Such a reader reads most pages; one whose source - or the copy of it with its targets' ids in place, read after
// those targets are created - holds a construct only the parser settles, it cannot read. Found only where the scan or the resolve meets it,
// that failure would come after this phase took its lease, or after it created the targets. So every page the phase would read is asked here
// first, as the scan and the resolve will ask it, and a reader that cannot read one is refused before the phase writes anything: no lease, no
// pending record, no request. Only that failure is acted on: a source that cannot be read or decoded, or any other error, is left for the scan
// to report as it always has. With a reader that has its parser (the plugin's command line), nothing here throws and nothing is sent; the
// reader keeps what it parsed, so the scan does not parse a source twice.
// Only the plugin's own command line checks each page as it reads it (streamedPageNeedingParser): its invocation is the only one that
// carries `pageCheck: 'streaming'` (set by the pair scripts/host/sdk-build.js composes for it, through engine/build/entry-pair.js, entry.js
// and run.js), and every other caller keeps the check below exactly as it was.
function refuseParserlessReader(pagesRun) {
  const unread = pagesRun.callInputs.pageCheck === 'streaming'
    ? streamedPageNeedingParser(takePageReader(pagesRun), pagesRun.callInputs.ports.files, pagesRun.spec, pagesRun.opts, pagesRun.callInputs.ports.utf8)
    : pageNeedingParser(takePageReader(pagesRun), pagesRun.callInputs.ports.files, pagesRun.spec, pagesRun.opts, undefined, pagesRun.callInputs.ports.utf8);
  if (unread) throw parserlessHalt(unread, 'nothing in the pages phase was written');
}

// What the writer has done when the entry refuses: nothing. A command line may have read the environment before it handed the build its
// spec (its own preflight reads), so this speaks for the writer, not for the whole command.
const WRITER_DID_NOTHING = 'the build\'s writer has sent nothing and written nothing';

// The same refusal at the writer's entry (engine/build/writer/entry.js runSdkBuild), before the build lease and before ANY request of the
// build: earlier phases send, and five of them write, before the pages phase is reached. Only an apply whose phases include the pages
// phase is asked, and only when the host's page readers say they have no parser (engine/ports/page-views.js `parser` exactly false, carried
// on the taken ports by engine/ports/writer.js takeWriterPorts): a reader that has its parser, or says nothing, is left to the phase as
// before, and is answered the very ports it was handed. Every page the phase would read is read and asked here as the phase will ask it,
// so a source the reader can read without a parser is not refused - the build completes as it did. A spec this cannot walk (it is not yet
// validated here) is left to the build to refuse as it always has.
// A port that only reads does not make the files still: a source can fail to read once and then read, or be saved again (an editor's
// atomic replace) between this read and the pages phase's. So, on this path only:
//   - a source this cannot read or decode is refused here, typed and named with its read error, since a source never checked cannot be
//     known to build (the phase would meet the parser it lacks after earlier phases wrote);
//   - what is answered is the ports the attempt then runs on, whose `files.readBytes` answers, for each source checked here, the very
//     bytes checked - the build's own copy, held for this attempt, so the pages phase scans, hashes and deploys what was checked, and its own late refusal
//     (refuseParserlessReader) meets the same text. Any other file reads through as before.
// The command line's reader has its parser, so it never comes here: its reads, their moments and their count are unchanged.
function refuseParserlessBuild(ports, spec, opts, phases) {
  if (!opts.apply || !phases.includes('pages') || ports.pageViews.parser !== false) return ports;
  const held = new Map();
  let unread;
  try {
    unread = pageNeedingParser(ports.pageViews, ports.files, spec, opts, held, ports.utf8);
  } catch {
    return ports;
  }
  if (unread && unread.unreadable) throw unreadableHalt(unread);
  if (unread) throw parserlessHalt(unread, WRITER_DID_NOTHING);
  const { readBytes } = ports.files;
  return Object.freeze({ ...ports, files: Object.freeze({ ...ports.files, readBytes: (file) => (held.has(file) ? held.get(file) : readBytes(file)) }) });
}

function parserlessHalt({ p, e }, written) {
  return new BuildHalt(`page "${p.name}" cannot be read for certain on this host: its source holds a construct only the TypeScript parser settles, and the page reader the host handed the build has no parser (${e.message}) \u2014 ${written}; build it where the page reader has a TypeScript parser (the plugin's command line does)`, { phase: 'pages', code: 'pages-parser-unavailable', recoverable: false, retry: RETRY.NEVER });
}

// A source the entry's check could not read (`pages-source-unreadable`) or decode (`pages-source-not-utf8`, the scan's own refusal of
// such a source): never retried within the build, as the parser refusal is not - the maker re-runs once the file reads.
function unreadableHalt({ p, file, stage, unreadable: e }) {
  const why = stage === 'decode' ? `${e.message}` : `its source ${file} could not be read (${e.message})`;
  const message = `page "${p.name}" cannot be deployed: ${why} \u2014 the page reader the host handed the build has no parser, so a source it has not read cannot be known to build; ${WRITER_DID_NOTHING}`;
  if (stage === 'decode') return new BuildHalt(message, { phase: 'pages', code: 'pages-source-not-utf8', recoverable: false, retry: RETRY.NEVER });
  return new BuildHalt(message, { phase: 'pages', code: 'pages-source-unreadable', recoverable: false, retry: RETRY.NEVER });
}

// The first page `pageViews` cannot read without its parser, as { p, e } (e: the reader's PAGE_PARSER_UNAVAILABLE error), or undefined.
// Handed `held` (the entry's check), a source that cannot be read or decoded is answered first, as { p, file, stage, unreadable }, and
// the bytes of every source read are kept in `held` by the path the phase reads them by (`files.appSource`, as its canonicalPath);
// without it (the phase's own check), such a source is left to the scan to report as it always has.
// `utf8` is the host's optional decoder (engine/ports/writer.js), with which the bytes are decoded as the scan decodes them.
function pageNeedingParser(pageViews, files, spec, opts, held, utf8) {
  const readers = { pageViews };
  const read = [];
  for (const p of spec.pages || []) {
    const src = normalizePageSource(p);
    if (!src || src.kind !== 'tsx' || !src.codeFile) continue;
    let file;
    let bytes;
    let code;
    try {
      file = files.appSource(opts.appDir, src.codeFile);
      bytes = files.readBytes(file);
      if (held !== undefined) bytes = ownCopy(bytes);
    } catch (e) {
      if (held === undefined) continue;
      return { p, file: file === undefined ? src.codeFile : file, stage: 'read', unreadable: e };
    }
    try { code = sourceText(bytes, utf8 && utf8.decodeFatal); } catch (e) {
      if (held === undefined) continue;
      return { p, file, stage: 'decode', unreadable: e };
    }
    if (held !== undefined) held.set(file, bytes);
    read.push({ p, code });
  }
  const standIns = new Map();
  for (const { p } of read) for (const n of p.navigatesTo || []) standIns.set(n.targetKey, STAND_IN_PAGE_ID);
  for (const { p, code } of read) {
    try {
      extractNavTargets(code, readers);
      if ((p.navigatesTo || []).length) resolvePageRefs(new Map([[p.key || p.name, { code }]]), standIns, readers);
    } catch (e) {
      if (!e || e.code !== 'PAGE_PARSER_UNAVAILABLE') continue;
      return { p, e };
    }
  }
  return undefined;
}

// The plugin's command line asks the same question with the same answer, in the same order of reads, but does not hold every page's text
// until the last page is read: a rebuild of a 200-page app held all 200 sources at once here. As each source is read and decoded, it is
// read once more by a private reader (`probe`) that is the stock reader with no loader and a switch that, where the real reader would
// parse, notes that it was asked (`parserRequested`) and answers no parse. That reader calls nothing outside the engine, loads nothing
// and keeps nothing but its reading of the last text, and what it reads is what the real reader reads, character for character, wherever the
// real reader would not parse
// (typescript-views.js guessedPageViews parses only where the lexer guessed, and asks the switch before its cache and its loader). So a
// page whose read neither throws nor asks for the parser is one the real reader reads without its parser, and its text is let go:
//   - with no canonical target the resolve rewrites (resolvePageRefs: `kind: 'pageref'`, not after the frontier), the resolved copy is
//     the source itself, so the source's read answers for it;
//   - with one such key, the resolved copy is the source with that key's stand-in in place or the source as it is (the key is or is not
//     one the pages name), so the copy with the stand-in is read too, and the text is let go only if that read also needs no parser;
//   - with two or more, the text is kept and read below with the real reader, as pageNeedingParser reads it.
// Every text kept, and every page whose probe threw or asked for the parser, is read below with the real reader, in the order of the
// pages, exactly as pageNeedingParser reads it, so the parser is loaded and asked for the same pages in the same order. A page let go
// still has its metadata read where pageNeedingParser reads it (`navigatesTo`, then `key` or `name`), inside the same catch.
// Read each eligible page occurrence once; an editor may replace the file before a later read.
function streamedPageNeedingParser(pageViews, files, spec, opts, utf8) {
  const readers = { pageViews };
  let parserRequested = false;
  const probe = { pageViews: createPageViews({ parserCheck: () => { parserRequested = true; return false; } }) };
  const readsWithoutParser = (code) => {
    parserRequested = false;
    try {
      const keys = new Set();
      for (const t of extractNavTargets(code, probe)) if (t.kind === 'pageref' && !t.afterFrontier) keys.add(t.key);
      if (parserRequested || keys.size > 1) return false;
      if (keys.size === 1) resolvePageRefs(new Map([['', { code }]]), new Map([[[...keys][0], STAND_IN_PAGE_ID]]), probe);
      return !parserRequested;
    } catch {
      return false;
    }
  };
  const read = [];
  for (const p of spec.pages || []) {
    const src = normalizePageSource(p);
    if (!src || src.kind !== 'tsx' || !src.codeFile) continue;
    let bytes;
    let code;
    try {
      const file = files.appSource(opts.appDir, src.codeFile);
      bytes = files.readBytes(file);
    } catch {
      continue;
    }
    try { code = sourceText(bytes, utf8 && utf8.decodeFatal); } catch {
      continue;
    }
    bytes = undefined;
    read.push(readsWithoutParser(code) ? { p } : { p, code });
  }
  const standIns = new Map();
  for (const { p } of read) for (const n of p.navigatesTo || []) standIns.set(n.targetKey, STAND_IN_PAGE_ID);
  for (const { p, code } of read) {
    try {
      if (code === undefined) {
        if ((p.navigatesTo || []).length) void (p.key || p.name);
        continue;
      }
      extractNavTargets(code, readers);
      if ((p.navigatesTo || []).length) resolvePageRefs(new Map([[p.key || p.name, { code }]]), standIns, readers);
    } catch (e) {
      if (!e || e.code !== 'PAGE_PARSER_UNAVAILABLE') continue;
      return { p, e };
    }
  }
  return undefined;
}

// The entry's own copy of a source it read, made before the copy is decoded, so the text checked is the text deployed even when the host's
// files port answers a buffer it reuses or writes over later (a pooled reader). A typed array is copied as its own kind:
// %TypedArray%.prototype.slice makes its result with the receiver's species, so a Node Buffer stays a Buffer (a fresh one, not a view, as
// Buffer#slice would be) and a bare realm's Uint8Array stays one. An Array is copied; a string cannot change.
function ownCopy(bytes) {
  if (ArrayBuffer.isView(bytes) && !(bytes instanceof DataView)) return Uint8Array.prototype.slice.call(bytes);
  return Array.isArray(bytes) ? bytes.slice() : bytes;
}

// `pagesRun` is the pages phase's one shared state object (pagesPhase in pages.js): what this reads from it was set before the call, and what a later part needs
// is put back on it as soon as it is declared.
function setupPageCreation(pagesRun) {
  const { spec, opts, provision, phases, sol, runner, unconfirmedWebResources, solutionMembers, genpage, appUnique, resumeIds, resumeSent, keyToId } = pagesRun;
  // The page creation records, the read of a page's source and its hash come from the writer's ports (engine/ports/writer.js): on Node
  // `files.appSource` is host/app-source-path.js resolveAppSource, `files.readBytes` fs.readFileSync and `hash.sha256Hex` Node's native
  // digest with the library sha256's answers (host/node/ports/hash.js), the calls this made itself before - so the bytes read, and the hash recorded as the source sent, are the same.
  // The page readers are taken first (takePageReader), before the other ports are read and before any source is read or hashed.
  const readers = { pageViews: takePageReader(pagesRun) };
  const { stores: { pageOwnership }, files, hash, utf8 } = pagesRun.callInputs.ports;
  // Only its pure reader of the baseline's recorded hash is used; the factory checks the two ports it is handed before anything is read.
  const { recordedContentSha } = createContentHash({ sha256: hash.sha256Hex, resolveAppSource: files.appSource });

      // A write the SDK could not confirm leaves the manifest's row under the error's id: kept, so that this run's next persist writes it again by that id,
      // and the record gives the next run the id to write it by where its published copy is not what that run wants (where it is, that run keeps it) -
      // never a second create of the name (persistPageManifest).
      const persistNow = async () => {
        let pr;
        try { pr = await persistPageManifest(provision, spec, keyToId, sol, appUnique, pagesRun.manifestId, pagesRun.lastManifestContent, solutionMembers, unconfirmedWebResources); } catch (e) {
          if (isUnconfirmedWrite(e)) pagesRun.manifestId = e.id;
          throw e;
        }
        pagesRun.manifestId = pr.id;
        pagesRun.lastManifestContent = pr.content;
      };
      pagesRun.persistNow = persistNow;
      const recordCreate = (p, id) => {
        // No workspace means no durable creation authority. Normal CLI builds always supply one.
        if (!opts.workspaceDir) {
          if (typeof opts.warn === 'function') opts.warn(`page "${p.name}" created as ${id}, but no workspace was supplied; an off-sitemap retry will require explicit resolution.`);
          return;
        }
        try { pageOwnership.recordPageCreation(opts.workspaceDir, appUnique, p.key || p.name, id, p.name, opts.env); } catch (e) {
          // `transient: false`: the page exists and nothing records it, so the build's own re-run of a halt it takes for transient (isTransientHalt, build-model-app.js - which reads this
          // message, and so the page's name: "SQL Timeouts" would match) would create a second one beside it.
          throw new BuildHalt(`page "${p.name}" was created as ${id}, but its local receipt could not be saved (${e.message}); stopping before manifest or sitemap changes`, { phase: 'pages', code: 'pages-creation-receipt-failed', recoverable: false, retry: RETRY.NEVER });
        }
        // The receipt is what the page's creation is now known by; the record that stood for it while it was not is consumed after it, never before. One that cannot be
        // removed is harmless - the next build finds the receipt for the same key and id when it settles the pending records (above), and consumes the record without proving the page again - so it is not a halt.
        // The record is consumed even when an earlier send of this create is still in flight (the first of two that got no answer, with the resend acknowledged): the page exists, so a late send collides on its id
        // and makes nothing. What this does not cover is that send landing after the page was DELETED - it would make the page again, and nothing would name it. Accepted, for the reason AGENTS.md gives next
        // to the pending records: no client can cancel a request it gave up on or know when it can no longer arrive, so a record kept until then could never be consumed.
        try { pageOwnership.completePendingCreations(opts.workspaceDir, appUnique, [id], opts.env); } catch (e) {
          if (typeof opts.warn === 'function') opts.warn(`page "${p.name}": the record of its create (${id}) could not be removed after the page was recorded (${e.message}); a later build removes it`);
        }
      };
      pagesRun.recordCreate = recordCreate;

      const keyOf = (p) => p.key || p.name;
      pagesRun.keyOf = keyOf;
      const canonicalPath = (p) => files.appSource(opts.appDir, normalizePageSource(p).codeFile);
      // One create, with its identity written down FIRST. The id the page is created under is recorded (recordPagePending) before the first request is sent, with the name and the
      // source it sends, so a create whose answer never arrives - and whose page cannot be read back either - is not forgotten: the next build finds the record (above) and adopts the
      // page if it holds what was sent, or sends the create again under the same id. `resumeIds` holds the id an earlier build minted for this key when its page is not in the
      // environment, and `resumeSent` what that build (and any after it) sent under it: the backend treats such a create as one with an earlier send still open, and recognises a page that
      // appears under the id by them.
      // The record is settled here too: acknowledged - recordCreate writes the receipt and consumes it - or known to have written nothing, which leaves nothing that
      // could land, so it is consumed; an outcome that is not known keeps it. No workspace, no record (recordCreate says so).
      const createPage = async (p, fields) => {
        const key = keyOf(p);
        let sentUnder = null, sentWhat = null;
        try {
          return await genpage.create({
            ...fields,
            caller: 'build',
            // The hash of the compiled output the draft holds when the page is published, for the publish record: what is certified is the runtime, not only the source (`provedVersions`).
            runtimeEvidence: true,
            // The budget of waiting a throttle costs this run: one for every page, and for the build's own waits (engine/transport/throttle-budget.js). Absent when the engine is run with none, and the write then has one of its own.
            ...(opts.throttle ? { throttle: opts.throttle } : {}),
            ...(resumeIds.has(key) ? { pageId: resumeIds.get(key), sentBefore: resumeSent.get(key) } : {}),
            beforeSend: async (id, sent) => {
              sentUnder = id; sentWhat = sent;
              if (opts.workspaceDir) pageOwnership.recordPagePending(opts.workspaceDir, appUnique, key, id, sent.name, opts.env, sent.sourceSha256);
            },
          });
        } catch (e) {
          // A page found under the id that no create under it sent: the conflict a page listed under a pending id is, said the same way. Nothing was adopted, published or updated.
          if (e && e.code === 'GENPAGE_CREATE_DIVERGED') throw new BuildHalt(e.message, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, cause: e, retry: RETRY.NEVER });
          // Only for a create this build started itself. A resumed one may share its id with a request an earlier build sent that has still not arrived, which a refusal of THIS send says nothing about.
          if (sentUnder && opts.workspaceDir && e && e.outcome === 'nothing' && !resumeIds.has(key)) {
            try { pageOwnership.completePendingCreations(opts.workspaceDir, appUnique, [sentUnder], opts.env); } catch { /* the record of a create that wrote nothing: the next build resumes it, or keeps it while the key is bound to another page - not a reason to halt */ }
          }
          if (sentUnder && opts.workspaceDir) { try { pageOwnership.recordPageVerdict(opts.workspaceDir, appUnique, key, sentUnder, sentWhat, opts.env, e); } catch (w) { if (typeof opts.warn === 'function') opts.warn(`page "${key}": its create (${sentUnder}) must not be sent again, but its pending record could not say so (${w.message}); review page ${sentUnder} before building again`); } } throw e; // a final answer is kept in the record, so no later build sends it again (recordPageVerdict)
        }
      };
      pagesRun.createPage = createPage;
      const implemented = [];
      pagesRun.implemented = implemented;
      // `spec.pages || []` - the phase can run with no spec pages (a removal-only / detach run reaches here
      // for the removal gate + sitemap finalize), so never assume spec.pages is an array.
      for (const p of spec.pages || []) {
        const src = normalizePageSource(p);
        if (src && src.kind === 'tsx' && src.codeFile) implemented.push(p);
        else runner.skip('pages', `page "${p.name}" (no tsx source)`);
      }

      // A page that SUPPLIES an empty prompt or agent message would otherwise have generated text
      // deployed in its place. Checked here, before ANY upload, so a bad spec fails whole rather than
      // leaving half the pages deployed. Absent keys are untouched - only a present-but-blank value is
      // an authoring mistake. Same rule as the standalone CLI, via the same predicate.
      for (const p of implemented) {
        for (const [field, value] of [['prompt', p.prompt], ['agentMessage', p.agentMessage]]) {
          if (suppliedButBlank(value)) {
            throw new BuildHalt(`page "${p.name || keyOf(p)}": ${field} is present but blank \u2014 refusing to deploy generated text in its place. Give it real content or remove the key.`, { phase: 'pages', code: 'pages-blank-provenance', recoverable: false, retry: RETRY.NEVER });
          }
        }
      }
      // (1) STRUCTURAL SCAN of every implemented canonical source BEFORE any write, via the single
      //     nav oracle (extractNavTargets). Reject a malformed (non-canonical) nav PAGEREF and enforce EXACT
      //     parity between declared navigatesTo targetKeys and the keys the source references at REAL nav
      //     call sites - a decoy "PAGEREF_" string or a stray GUID in a comment can never pass.
      //     It also rejects `dynamic` (variable/expression) and `literal`
      //     (hardcoded GUID) nav pageIds - a nav target must always be a declared "PAGEREF_<key>" symbol.
      //     The Griffel check (AB#6691124) rides the same scan: a `makeStyles` key Griffel drops at runtime ships a page
      //     without its border, colour or reset, and nothing else on the way to the service notices - so a page that would
      //     ship one is refused here, with the file, line, column and longhands, whoever wrote it and whatever instructions
      //     they followed (scripts/check-griffel-styles.js is the same check, run earlier for quicker feedback).
      // Which pages THIS run uploads: the Griffel check is held only against those. A changed-only run uploads its selected keys and
      // mints an absent navigation target, and nothing else; a page it does not upload is not shipped, so it is not refused for a defect
      // it is not shipping (the rest of this scan still covers every page, because navigation resolves across all of them).
      const navTargets = new Set();
      pagesRun.navTargets = navTargets;
      for (const p of implemented) for (const n of p.navigatesTo || []) navTargets.add(n.targetKey);
      const selectedKeys = opts.changedOnly && Array.isArray(opts.changedOnly.selectedKeys) ? new Set(opts.changedOnly.selectedKeys) : null;
      pagesRun.selectedKeys = selectedKeys;
      const uploadedThisRun = (p) => !selectedKeys || selectedKeys.has(keyOf(p)) || (navTargets.has(keyOf(p)) && !keyToId.has(keyOf(p)));
      pagesRun.uploadedThisRun = uploadedThisRun;
      // ...and of those, which would ship something NEW. A full build re-sends every page, and a page deployed by an earlier version of the plugin can already carry a key
      // Griffel drops (its only guard was a grep for `borderWidth`, so `borderColor` under `:hover` passed). Re-sending the same bytes ships nothing new, and refusing it would stop
      // a rebuild after a change to a view - over a page nobody touched, with earlier phases already written - whose only way through is to edit the page, and switching to
      // longhands changes how it renders. So the page's standing decides, without a download per page (the build holds no copy of what is deployed):
      //   'new'        no deployed page (it is created): held to the check.
      //   'changed'    the page exists and its source is not the one the last recorded apply sent - last-applied.json (written by every apply and download, for this app in
      //                this environment only: opts.baselineSpec) records each page's `__contentSha`, the changed-only flow's own measure of "this page changed": held to the check.
      //   'unchanged'  its source hashes to that record: it ships nothing new, so it is warned about.
      //   'unrecorded' the page exists, but there is no record for it (a workspace that is new, moved or cleared, or an apply that predates the record): the build cannot tell, and
      //                warns. This fails OPEN, on purpose - a release that predates this check built such pages (the key silently dropped), and a build that stops them now
      //                regresses a rebuild it used to complete; the cost is that an edit that ADDS a key to such a page is warned about, not stopped, until a recorded apply exists.
      const griffelStanding = (p, sourceSha) => {
        if (!keyToId.has(keyOf(p))) return 'new';
        const recorded = recordedContentSha(opts.baselineSpec, keyOf(p));
        if (recorded === null) return 'unrecorded';
        return recorded === sourceSha ? 'unchanged' : 'changed';
      };
      const griffelWarnings = [];
      pagesRun.griffelWarnings = griffelWarnings;
      const sourceByKey = new Map();
      pagesRun.sourceByKey = sourceByKey;
      // The hash of each page's source as this scan READ it - what every check below is made on, and so what the apply may record as the source it sent (`created.pageSourceShas`, below).
      // The baseline (deployed-baseline.js) used to hash the files again when the build ENDED, so a page saved while the build ran was recorded as applied: the next build then found the
      // source it was about to send "unchanged" and let a key it never checked through with a warning.
      const scannedSha = new Map();
      pagesRun.scannedSha = scannedSha;
      // Page-source digests, memoised for this run by content (the text). Scan and deployed-record generation reuse the digest of each
      // distinct decoded text. A create hashes its own source. BOM-prefixed file bytes are hashed separately; baseline annotation re-reads
      // and hashes each file.
      // The two asks: the scan reads a page's bytes, and a page's deployed text is recorded (`pageDeployedShas`, pages.js), which for a
      // page with no navigation to rewrite is the scanned text. A create names its source in its pending record with the backend's own
      // digest (genpage-backend.js create): no create is handed this lookup, so no caller can supply the digest recorded as sent. A file
      // with a leading BOM is not its text's UTF-8, so the scan hashes its bytes and the text is hashed when first asked for - and those
      // may be another file's exact bytes again (`BOM + BOM + text` decodes to the bytes of `BOM + text`). The baseline the command writes
      // when the build has applied (state/deployed-baseline.js annotateForBaseline) reads each page file again and hashes what it read - a
      // fresh read, through the content-hash port, outside this run.
      // Keyed by texts the run already holds (`sourceByKey`, the rewritten navigation pages), so it
      // keeps nothing they do not; per run, so nothing outlives the build. A text's digest is the digest of its UTF-8 bytes, so it is the digest of the file's bytes exactly
      // when the file decoded to it with nothing dropped - no leading BOM - (a strict decode of UTF-8 and the encode are inverses), and
      // only such a file's digest is answered from, or recorded in, the memo; any other is hashed from its bytes as it always was.
      // The host's fatal UTF-8 decoder where it hands one (engine/ports/writer.js `utf8`, optional), the engine's otherwise (sourceText).
      const decodeFatal = utf8 && utf8.decodeFatal;
      const sourceDigests = new Map();
      pagesRun.sourceDigestOf = (source) => {
        if (typeof source !== 'string') return hash.sha256Hex(source);
        let digest = sourceDigests.get(source);
        if (digest === undefined) {
          digest = hash.sha256Hex(source);
          sourceDigests.set(source, digest);
        }
        return digest;
      };
      // What every check below is made on, and what is written to the page, is the TEXT of the bytes this scan read - `sourceByKey` - never
      // a new read of the canonical file, which may have been saved again since: the checks, the hash recorded for the page and the page's
      // content are then about exactly the same text. It is the file's bytes as they are, bar one leading BOM (the maker stores none); a file
      // that is not UTF-8 stops the build here, before anything is written - the page is stored as UTF-8 text, so a decode that replaced a
      // byte would deploy something nobody checked.
      for (const p of implemented) {
        const bytes = files.readBytes(canonicalPath(p));
        // Decoded before it is hashed, so a file whose bytes are exactly a decoded text already hashed this run reuses that digest; a file
        // with a leading BOM, or one that is not UTF-8, has its bytes hashed (the latter still recorded below before the build stops on it,
        // as it always was). The bytes are hashed as they are (no encode), and the digest is recorded for their text only where it is the text's.
        let code;
        let notText = null;
        try { code = sourceText(bytes, decodeFatal); } catch (e) { notText = e; }
        // The BOM is looked for in the bytes the decoder and the digest read, by their intrinsic length (bytes.js bytesView): a `length`
        // property an object redefines would otherwise let a BOM file's digest be recorded for its text. Text decoded, so the bytes are readable.
        const exact = notText === null && !(isBytes(bytes) && startsWithBom(bytesView(bytes, 'the page source')));
        const sourceSha = exact && sourceDigests.has(code) ? sourceDigests.get(code) : hash.sha256Hex(bytes);
        if (exact) sourceDigests.set(code, sourceSha);
        scannedSha.set(keyOf(p), sourceSha);
        if (notText !== null) {
          throw new BuildHalt(`page "${p.name}" cannot be deployed: ${notText.message}`, { phase: 'pages', code: 'pages-source-not-utf8', recoverable: false, retry: RETRY.NEVER });
        }
        sourceByKey.set(keyOf(p), code);
        const malformed = navMalformedRefs(code, readers);
        if (malformed.length) throw new BuildHalt(`page "${p.name}" has malformed navigation reference(s): ${malformed.join(', ')} \u2014 a cross-page link must be a double-quoted "PAGEREF_<key>" pageId literal, alone or followed only by casts such as \`as const\`; ${PAGEREF_RULE}`, { phase: 'pages', code: 'pages-malformed-navref', recoverable: false, retry: RETRY.NEVER });
        const { declaredNotReferenced, referencedNotDeclared } = navTargetParity((p.navigatesTo || []).map((n) => n.targetKey), navReferencedKeys(code, readers));
        // A declared call can be absent only because the lexer cannot see it (it read a regex or a comment over it), and "declared-but-absent"
        // alone sends the author looking for a call that is plainly there: when the page has a guess, the halt names it.
        const hidden = declaredNotReferenced.length ? frontierNote(code, readers) : '';
        if (declaredNotReferenced.length || referencedNotDeclared.length) throw new BuildHalt(`page "${p.name}" navigation parity mismatch \u2014 declared-but-absent: [${declaredNotReferenced.join(', ')}], referenced-but-undeclared: [${referencedNotDeclared.join(', ')}]${hidden ? ` \u2014 ${hidden}` : ''}`, { phase: 'pages', code: 'pages-nav-parity', recoverable: false, retry: RETRY.NEVER });
        // Fail-closed: a nav pageId must be a DECLARED "PAGEREF_<key>" - never a dynamic
        // expression (unverifiable target) or a hardcoded GUID literal in CANONICAL source (breaks cross-env
        // recreate and ships nav the design never declared). extractNavTargets classifies each nav call site's
        // pageId; 'pageref'-not-declared is already caught by navTargetParity, so here reject 'dynamic' + 'literal'.
        const badNav = extractNavTargets(code, readers).filter((t) => t.kind === 'dynamic' || t.kind === 'literal');
        if (badNav.length) throw new BuildHalt(`page "${p.name}" has ${badNav.length} undeclared/non-symbolic navigation target(s) (dynamic expression or hardcoded page GUID) \u2014 cross-page navigation must use a double-quoted "PAGEREF_<key>" pageId declared via navigatesTo`, { phase: 'pages', code: 'pages-nav-parity', recoverable: false, retry: RETRY.NEVER });
        // A PAGEREF_ token nothing resolves (anywhere but the canonical pageId of a call the checker trusts - no comment is exempt) would ship as the literal
        // string - a dead link - so it halts here, before any page is created, naming the page and where the token is.
        const stray = strayPageRefs(code, readers);
        if (stray.length) throw new BuildHalt(`page "${p.name}" has PAGEREF_ token(s) that no navigation rewrite will resolve, so they would ship as literal text: ${describePageRefLocations(stray)} \u2014 ${pageRefAdvice(stray)}`, { phase: 'pages', code: 'pages-stray-pageref', recoverable: false, retry: RETRY.NEVER });
        // The Griffel check, last, so a page's navigation problems - which a style fix does not touch - are reported first. The file named is the canonical source, as the spec gives it.
        // A page that is created, or whose source changed since the last recorded apply, is held to it; one that is sent again as it is gets a warning (griffelStanding above).
        if (uploadedThisRun(p)) {
          const problems = griffelStyleProblems(code).problems;
          if (problems.length) {
            const standing = griffelStanding(p, sourceSha);
            // A page that is not new is deployed already, possibly without a scroll context, so the suggested checker run passes `--existing`: its scroll findings are then
            // notes, and the Griffel fix asked for here is not turned into a layout rewrite the maker did not ask for (references/rules.md, Styling gotchas 6).
            const words = { surface: 'build', subject: `page "${p.name}"`, command: `node scripts/check-griffel-styles.js --file <page.tsx>${standing === 'new' ? '' : ' --existing'}` };
            const file = normalizePageSource(p).codeFile;
            if (standing === 'new' || standing === 'changed') {
              const note = standing === 'changed' ? 'Its source changed since the last build recorded for it, so it is held to the check as a new page is; left as it was, it would only be warned about.' : '';
              // `transient: false`, as for the receipt halt: this refuses the page's own source, before anything in the pages phase is written, so running the build again cannot change
              // the answer - but isTransientHalt (build-model-app.js) reads the halt's TEXT, which opens with the page's name, and a page called "SQL Timeout Report" would read as a
              // transient error: three more runs of every earlier phase, and a log that blames the service.
              throw new BuildHalt(describeGriffelRefusal(problems, file, { ...words, note }), { phase: 'pages', code: 'pages-griffel-shorthand', recoverable: false, retry: RETRY.NEVER });
            }
            griffelWarnings.push(describeGriffelWarning(problems, file, { ...words, standing }));
          }
        }
      }
      // The navigation targets this run MAKES (absent: `keyToId` holds no id for them) whose bindings the check before writing did not judge, because the run was told the page is deployed
      // (bindingCheckScope, `changedOnly.deployedKeys`) - one deleted in Maker since the last apply. The create sends the page's spec entry, bindings and all, so they are judged now, before the
      // first page is written, by the same verdict and with the same halt as that check (`preflight`: nothing is written yet - such a run writes nothing before its pages phase), and by what the
      // attempt has already read (bindingReadsOfAttempt): a name that check read is not read again, so a read here can neither add a request for it nor, failing, undo what that read proved. A
      // refused throttle wait stops the run here, as it does after that check. A run that was told nothing has none: every target was checked before it wrote anything.
      const madeUnchecked = pagesMadeUnchecked(spec, { changedOnly: bindingCheckScope(phases, opts.changedOnly), made: new Set(implemented.filter((p) => navTargets.has(keyOf(p)) && !keyToId.has(keyOf(p))).map(keyOf)) });
      pagesRun.madeUnchecked = madeUnchecked;
}

module.exports = { setupPageCreation, takePageReader, refuseParserlessReader, refuseParserlessBuild };
