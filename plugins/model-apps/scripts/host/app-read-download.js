'use strict';
// The download command line's read of an app (scripts/download-model-app.js), run as the engine's `app.read` through this Node host: the
// composition of its invocation, and the translation of what the run says back into the words, payloads and errors it printed before.
//
// What is composed (engine/native-views.js reads each port):
//   sources   the earlier app-spec.json, read ONCE, before sign-in, from the output folder (node/sources.js) - the run captures it
//             from that one answer (engine/read/prior-snapshot.js), and the command line's own pin check reads the same capture;
//   http      the command line's Node socket for the environment (node-transport.js nodeEngineHttp), the run signing each request
//             with an Azure CLI token (host/node/engine-node-tokens.js, the sign-in probe's token reused for its first read, and every run
//             of the command held to the principal that token was issued to - read from its claims: a token for another account
//             stops the run, where the older read went on as that account); or, under a caller's own `{ request, getToken }` transport
//             (the lifecycle harness's fake environment), that transport (request-http.js, loaded only then);
//   reading   how the older route's client read that socket (node-transport.js NODE_SOCKET_READING, request-http.js requestReading):
//             its failure words, so a reset or a timeout is sent again as before, its date reader, and a caller transport's own
//             backoff `sleep` (no throttle budget, as before, is the session's setting on this local profile: read-policy.js);
//   staging   the output folder (node/staging.js), publishing what the download published, in its steps;
//   sdk       the vendored maker SDK, attested by the SHA-256 of the core bundle's bytes;
//   compiler  the vendored TypeScript parser, loaded the first time a page needs it; with the lexer-alone switch on
//             (MODEL_APPS_LEXER_ALONE) or a parser that cannot be loaded, an empty one, so the page is read as the lexer reads it -
//             what the download did when its loader gave no parser. Its provenance is optional to the run: one that cannot be read
//             gives the port a stand-in identity (provenanceIdentity), and the loader, which reads it again, gives no parser;
//   clock, entropy, cancel, url, storage: this host's adapters (node/*.js). The clock is always the Node clock, even under a caller's
//             transport: the run's drain waits on its sleep, which answers the contract's outcomes;
//   managed   on the explicit managed download only (--include-managed --managed-manifest): the command line's restore, which the
//             run calls inside its own read session, and the publication's two last checks of it (managedRestore).
// The token source, the socket's reading, the SDK port, the adapters and the invocation's frame are every command's
// (node-command-run.js); what is the download's own is below.
//
// The run is opened for the app the command line was given. When that is an id or a display name the run refuses it, naming the
// app it found (app-read.js `details.selection`), and is opened ONCE more for that app: the second run repeats the reads before the
// app was known (the language, the resolution), the price of naming the app before reading it.
//
// What is translated back (the run reads in a folder it knows as '.', and names the spec 'app-spec.json'):
//   - each warning, live, as the command line printed it: `the app-spec.json in .` is the output folder, and the page keys of a
//     linked spec are refused with the link the capture saw, as the command line worded it (see wordsOfPrior);
//   - an earlier spec that is there and cannot be read whole as the run's refusal before sign-in (capturePrior);
//   - the one fact an unsafe earlier spec gives (PRIOR_SPEC_UNSAFE_NOT_PRESERVED) as ONE warning line naming the folder;
//   - a refusal as the payload the command line answered (`details`, which this host's 'full' answers carry);
//   - a publication that failed as the error the command line threw at that step (staging.failure()), except an earlier spec that
//     changed after the run read it, which refuses the publication with its own answer (priorChangedRefusal), and the managed
//     download's store and fragments checks, which answer as the command line answered them;
//   - a managed restore that refused (its store not this app's, or unreadable) as the command line's refusal, and a managed
//     download's result with the restore's keys where the command line put them;
//   - an implementation's throw as that throw.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { constants: bufferConstants } = require('node:buffer');
const { createNodeEngine, prepareNodeRun } = require('./engine-node-core.js');
const { nodeEngineHttp, LOCAL_ANSWER_LIMITS } = require('./node-transport.js');
const { SOCKET_READING, vendoredSdk, commandTokens, hostPorts, localInvocation } = require('./node-command-run.js');
const { createNodeSources } = require('./node/sources.js');
const { createNodeStaging } = require('./node/staging.js');
const { removeStalePageStages } = require('./node/page-tree-swap.js');
const { probeProcess } = require('./process-owner.js');
const { createNodeClock } = require('./node/clock.js');
const { commandSignIn, signInLoading } = require('./node/engine-node-tokens.js');
const { dataverseOrigin, preflightAuth } = require('./dataverse-auth.js');
const { writeBaseline } = require('./deployed-baseline.js');
const { makeWritesBlocking } = require('./output-redaction.js');
const { enginePluginVersion, ownVersionWords, validateAppSpec } = require('./app-spec.js');
require('./lexer-alone.js'); // MODEL_APPS_LEXER_ALONE is sampled as this file loads, as when it loaded the page parser's module (see vendoredCompiler)
const { capturePriorSpec, priorSnapshotReaders, priorPinnedLanguageCode, PRIOR_SPEC_UNSAFE_NOT_PRESERVED, LOCAL_PRIOR_SPEC_MAX_BYTES } = require('../../engine/read/prior-snapshot.js');
const { pageKeysRead } = require('../../engine/read/prior-spec.js');
const { navigationLanguageRefusal } = require('../../engine/read/navigation-language.js');
const { displayNameResolved } = require('../../engine/read/app-identity.js');
const { takeCompilerIdentity } = require('../../engine/ports/compiler.js');
const NODE_UTF8 = require('./node/ports/utf8.js').utf8Port();

const SPEC = 'app-spec.json';
const PROVENANCE = path.join(__dirname, '..', 'vendor', 'typescript', 'PROVENANCE.json');
// A parser with nothing in it: the page views (host/typescript-views.js) cannot be built from it, so the lexer's reading stands.
const LEXER_ALONE = Object.freeze({});

// The largest earlier spec the command line read whole: its readFileSync with 'utf8' refuses a file whose byte length is AT or
// above the longest string this Node makes, whatever its text (ReadFileUtf8 in Node's src/node_file.cc), so the last size it took
// is one byte less - read from this Node, as it was, never a number fixed here. The engine's own local bound
// (LOCAL_PRIOR_SPEC_MAX_BYTES) is a ceiling above it on the Node versions this plugin runs on, and is kept as one.
const PRIOR_MAX_BYTES = Math.min(bufferConstants.MAX_STRING_LENGTH - 1, LOCAL_PRIOR_SPEC_MAX_BYTES);
// The earlier spec is read whole up to the size the command line's read took whole (PRIOR_MAX_BYTES), and the folder holding it may
// hold any number of entries. Unlike the command line's read, which opened the name alone, the sources port also lists that folder
// to hold the name to one entry (node/sources.js resolve): a folder that cannot be listed refuses the download, naming the folder.
const PRIOR_LIMITS = Object.freeze({
  maxBytes: PRIOR_MAX_BYTES, maxTotalBytes: PRIOR_MAX_BYTES, maxReadBytes: PRIOR_MAX_BYTES,
  maxScan: Number.MAX_SAFE_INTEGER, maxVisits: Number.MAX_SAFE_INTEGER,
});
// The one kind of earlier spec the run goes on without reading: a link or a hard link, which it declines to read through - and only
// one the capture MET as one, its own entry a link (or, for a hard link, a regular file the listing already saw with other names).
// A file that became one while it was read is a file that changed (node/sources.js), and is refused like any spec not read whole.
const declined = (seen) => Boolean(seen && seen.identity)
  && ((seen.cause === 'link' && seen.identity.link === true) || (seen.cause === 'hard-link' && seen.identity.link === false));

/**
 * The earlier spec in `outDir`, read once through the Node sources port: the answer the run's sources port replays, its capture,
 * the language it pins (as the command line's pin probe read it, from an ordinary file only), and what the port met at the name
 * (`seen`: its kind, why, and the entry's identity), which the warnings and the publication's last check use instead of a second
 * read. -> that, or `{ refusal }`: the payload of a run refused before sign-in, because the spec is there and cannot be read whole.
 */
async function capturePrior(outDir, { deps } = {}) {
  let answer;
  let seen;
  try {
    const sources = createNodeSources({ root: outDir, profile: 'local', limits: PRIOR_LIMITS, ...(deps ? { deps } : {}) });
    answer = await sources.port.snapshot({ spec: SPEC, include: [], prefixes: [] });
    seen = sources.observed(SPEC);
  } catch (error) {
    return { refusal: priorRefusal(outDir, (error && typeof error.code === 'string' && error.code) || 'unknown') };
  }
  const capture = await capturePriorSpec(replayed(answer), { maxBytes: PRIOR_MAX_BYTES });
  // Fail closed: a spec that is there but cannot be read (denied, not a file, too large, changing while it was read) is never
  // taken for no spec at all - that would drop the language and plugin floor it pins and replace it on publication.
  if (capture.state === 'problem' || (capture.state === 'unsafe' && !declined(seen))) {
    return { refusal: priorRefusal(outDir, (seen && seen.cause) || capture.kind, { unlisted: Boolean(seen && seen.unlisted) }) };
  }
  return { answer, capture, seen, pinned: priorPinnedLanguageCode(capture, { decode: NODE_UTF8.decodeReplace }) };
}

function priorRefusal(outDir, cause, { unlisted = false } = {}) {
  const spec = path.join(outDir, SPEC);
  const kept = 'the languageCode and minimumPluginVersion it may pin could not be kept. Nothing was asked of the environment and nothing was written.';
  return {
    ok: false,
    code: 'prior-spec-unreadable',
    error: unlisted
      ? `The folder ${outDir} could not be listed (${cause}), so its app-spec.json could not be read whole and ${kept} `
        + `Allow the folder to be listed, or move ${spec} away, and run the download again.`
      : `The app-spec.json in ${outDir} could not be read whole (${cause}), so ${kept} `
        + `Make ${spec} a readable regular file, or move it away, and run the download again.`,
  };
}

const replayed = (answer) => Object.freeze({ form: 'files', snapshot: async () => answer });

// What the publication holds the earlier spec to (node/staging.js holdPriorSpec): nothing there, the file read (its entry and the
// SHA-256 of the bytes the run read), or the link declined (its own entry). Fail closed: a spec read without the entry it was read
// from is held to an identity nothing matches, so the publication refuses rather than replace a file it cannot tell apart.
function priorHeld({ capture, seen }) {
  if (capture.state === 'absent') return Object.freeze({ absent: true });
  const identity = (seen && seen.identity) || null;
  if (capture.state === 'present') return Object.freeze({ identity, sha256: crypto.createHash('sha256').update(capture.bytes).digest('hex') });
  return Object.freeze({ identity, linked: true });
}

// The publication refused because the earlier spec changed after the run read it: the command line's answer, naming the file.
function priorChangedRefusal(specOnDisk) {
  return {
    ok: false,
    code: 'prior-spec-changed',
    error: `${specOnDisk} changed while the download ran, after the download had read the languageCode and minimumPluginVersion it pins, `
      + 'so nothing was replaced: the page tree and the spec are as they were. Wait until nothing else is changing that folder and run the download again.',
  };
}

// The compiler's identity as its provenance names it, or null where that file cannot name one: missing, unreadable, not JSON, or
// without a TypeScript 5.8 version and the hash of its minified bytes (the engine's own check, engine/ports/compiler.js). The
// compiler is optional: the download before the switch read this file only when a page asked for the parser, and when it could not,
// the loader failed and the lexer's reading stood. So an unusable provenance is no refusal here; the loader meets it again, at the
// same point as before, and fails the same way (see vendoredCompiler).
function provenanceIdentity() {
  let provenance;
  try {
    provenance = JSON.parse(fs.readFileSync(PROVENANCE, 'utf8'));
  } catch {
    return null;
  }
  const field = (holder, key) => (holder !== null && typeof holder === 'object' && !Array.isArray(holder) ? holder[key] : undefined);
  const taken = takeCompilerIdentity({ name: field(provenance, 'package'), version: field(provenance, 'version'), sha256: field(field(provenance, 'minified'), 'sha256') });
  return taken.problems.length === 0 ? taken.value : null;
}

// The identity the port carries when the provenance names none. The engine requires one on every compiler port, and app.read
// holds nothing to it (it compiles nothing; only work that compiles is approved against an identity, and the download hands this
// port to app.read alone). It names no bytes: an all-zero SHA-256 is the hash of no compiler, so anything that ever held work
// to it would refuse. The parser itself is still only the one the loader checked against the provenance, as before.
const COMPILER_UNIDENTIFIED = Object.freeze({ name: 'typescript', version: '5.8.0', sha256: '0'.repeat(64) });

function vendoredCompiler() {
  return Object.freeze({
    identity: provenanceIdentity() || COMPILER_UNIDENTIFIED,
    async load() {
      // The command line's loader, loaded at the first page that needs it: its refusal (the lexer-alone switch) or a parser that
      // cannot be loaded leaves the lexer's reading standing; a loader that cannot itself be loaded is no refusal and throws.
      const { loadPageParser } = require('./download-read.js');
      try {
        return loadPageParser();
      } catch {
        return LEXER_ALONE;
      }
    },
  });
}

/**
 * How the command line worded the earlier spec's page keys it would not read, beside how the run words them - so the warning is
 * printed as the command line printed it. Only a linked spec words anything differently (any other spec the run cannot read
 * refuses the download first, capturePrior): the run's reason is the sources port's kind ('unsafe'), the command line's the link
 * the file is ('link', 'hard-link'). That is what the capture itself saw at the name (`seen.cause`), so nothing is read again.
 */
function wordsOfPrior(capture, seen) {
  if (capture.state !== 'unsafe' || !declined(seen)) return [];
  const engineKeys = pageKeysRead(priorSnapshotReaders(capture, { decode: NODE_UTF8.decodeReplace }).text, 'x', null).problem;
  const oldKeys = pageKeysRead(() => { throw Object.assign(new Error('linked'), { code: 'UNSAFE_OUTPUT', reason: seen.cause }); }, 'x', null).problem;
  return [[`could not be read (${engineKeys})`, `could not be read (${oldKeys})`]];
}

/**
 * The warning listener: each warning the run gives, as the command line printed it, to `write`.
 * @param {{ outDir: string, capture: object, seen?: object, write: (text: string) => void }} context
 */
function warningPrinter({ outDir, capture, seen, write }) {
  const pairs = wordsOfPrior(capture, seen);
  return (warning) => {
    if (warning && typeof warning === 'object') {
      if (warning.code === PRIOR_SPEC_UNSAFE_NOT_PRESERVED) {
        write(`WARNING: the app-spec.json in ${outDir} was not read (it is not a regular file with one name), so its languageCode and minimumPluginVersion were not preserved.\n`);
      }
      return;
    }
    let text = String(warning);
    for (const [from, to] of pairs) text = text.split(from).join(to);
    write(text.split('the app-spec.json in . ').join(`the app-spec.json in ${outDir} `));
  };
}

// `error` with `sequel` added to its message, its code and reason kept and the original its cause (download-model-app.js withSequel).
function withSequel(error, sequel) {
  if (!error || typeof error.message !== 'string') return error;
  const told = new Error(`${error.message.replace(/\.\s*$/, '')}. ${sequel}`, { cause: error });
  if (error.code !== undefined) told.code = error.code;
  if (error.reason !== undefined) told.reason = error.reason;
  return told;
}

// The error the command line threw when publishing failed at `failure.step` (node/staging.js keeps it): a check refused before
// anything was replaced, the tree's swap, or the spec's write after (or without) a tree. A baseline that was not written is not a failure.
function publicationError(failure, { outDir, specOnDisk, treeDue }) {
  if (!failure || failure.step === 'baseline') return null;
  const pages = path.join(outDir, 'pages');
  if (failure.step === 'checks' && failure.subject === 'spec') {
    return withSequel(failure.error, `The download stopped before replacing anything: ${pages} and ${specOnDisk} are as they were`);
  }
  if (failure.step === 'spec' && treeDue) {
    return withSequel(failure.error, `This download had already published its page tree to ${pages} when the write of ${specOnDisk} reported this error, so whether ${specOnDisk} matches those pages has not been confirmed: resolve the error and run the same download again`);
  }
  return failure.error;
}

// What a failed run may have done to the maker's folder, in words: from the answer's `outcome` and the publication facts the engine
// settles every failure of a run that dispatched its commit with (engine/read/staging-publish.js publicationFacts). The answer itself
// is never shown: the maker is told what was replaced, what is not known, and what to do. Null for a failure the older route met
// with the same words (outcome 'nothing' and no session fault), so those stay as they were.
function outcomeWords(error, { outDir, specOnDisk }) {
  const facts = error.publication && typeof error.publication === 'object' ? error.publication : null;
  const fault = error.details && error.details.faultCode !== undefined;
  const verify = 'run the same download again to verify them';
  if (facts === null && error.outcome !== 'unknown') {
    return fault ? `The download stopped before replacing anything: the files under ${outDir} are as they were` : null;
  }
  if (facts && facts.state === 'published') {
    return `This download had already replaced the files under ${outDir} (${specOnDisk} and the pages it read) when this error came: ${verify}`;
  }
  if (facts && facts.state === 'partial') {
    // The steps up to `confirmed` are visible and `unknown` may be part done (host/node/staging.js publishes the tree, then the spec).
    const named = { tree: path.join(outDir, 'pages'), spec: specOnDisk };
    const done = named[facts.confirmed] ? `had already replaced ${named[facts.confirmed]}` : 'had replaced nothing yet';
    return `This download ${done} when this error came, and whether it replaced ${named[facts.unknown] || 'more'} is not known: ${verify}`;
  }
  // Dispatched with no answer back (or an outcome with no facts): any of the files may have been replaced. Fail closed - never "nothing".
  return `Whether this download replaced the files under ${outDir} is not known: ${verify}`;
}

// The implementation's own throw, as the command line met it: the Error itself when the answer still holds it, else one with its words.
function thrownAgain(error) {
  if (error.cause instanceof Error) return error.cause;
  const again = new Error(error.message);
  const cause = error.cause && typeof error.cause === 'object' ? error.cause : {};
  if (cause.code !== undefined) again.code = cause.code;
  if (cause.reason !== undefined) again.reason = cause.reason;
  return again;
}

// Loaded by a managed download alone: at the top they loaded about 120 modules into every download, a plain one included (AGENTS.md,
// "Download: the managed restore is loaded on demand"). The same literal requires, in the same order; kept once all ten have loaded.
let managedBindings = null;
function managedParts() {
  if (managedBindings) return managedBindings;
  const { restoreManagedForms } = require('./declared-form-io.js'), { restoreManagedDashboards } = require('./declared-dashboard-io.js'),
    { restoreManagedRules } = require('./declared-rule-io.js'), { restoreManagedBpfs } = require('./declared-bpf-io.js'),
    { restoreManagedViews } = require('./declared-view-io.js'), { restoreManagedCharts } = require('./declared-chart-io.js'),
    { restoreManagedConfiguration } = require('./declared-configuration-io.js'), { storeRevision, assertStoreUnchanged } = require('./managed-restore-report.js'),
    { settleFragments } = require('./managed-fragments.js'), { readConnections } = require('../list-connections.js');
  return (managedBindings = Object.freeze({ restoreManagedForms, restoreManagedDashboards, restoreManagedRules, restoreManagedBpfs, restoreManagedViews,
    restoreManagedCharts, restoreManagedConfiguration, storeRevision, assertStoreUnchanged, settleFragments, readConnections }));
}

/**
 * The explicit managed download's restore (--include-managed --managed-manifest), made for one run: the port the run calls inside
 * its own read session (engine/native-views.js `managed`, operations/app-read.js), the two last checks the publication makes
 * (node/staging.js `managed`), and what the command line answers of it. It is the command line's own restore, moved and not
 * changed: the seven families of lib/declared-*-io.js in the same order, each reading through the session's reads (the managed
 * read policy admits exactly theirs: engine/transport/read-policy.js MANAGED_READS), with the same lines on stderr and the
 * same result keys, so a managed download prints, writes and answers what it did before its read moved onto the engine.
 * @param {{ env: string, file: string, outDir: string, connections?: Function, callerId?: Function, write: (text: string) => void }} context
 */
function managedRestore({ env, file, outDir, connections, callerId, write }) {
  const { restoreManagedForms, restoreManagedDashboards, restoreManagedRules, restoreManagedBpfs, restoreManagedViews, restoreManagedCharts,
    restoreManagedConfiguration, storeRevision, assertStoreUnchanged, settleFragments, readConnections } = managedParts();
  // The proved items the restore leaves out only for what the download cannot bring (host/managed-fragments.js).
  const fragments = [];
  const restored = {};
  let storeRev = null;
  let appUnique;
  let refusal = null;
  let settled = null;
  const port = Object.freeze({
    async restore({ spec, reader, languageCode, appUniqueName, publisher }) {
      appUnique = appUniqueName;
      // The store's bytes as the restore first reads them: every family reads the file on its own, so a build that rewrote it in
      // between would have them prove against two revisions. Rechecked before anything is published (storeCheck). A store that
      // cannot be read here is left to the restore, which names a missing or foreign file in its own words.
      try { storeRev = storeRevision(file); } catch { /* named by the restore below */ }
      const source = {
        // The run's own session reads, with the language they were read in (the dashboard proof compares labels in it).
        sdk: Object.freeze({ ...reader, languageCode }),
        spec,
        file,
        environment: dataverseOrigin(env),
        appUniqueName,
        solutionUniqueName: spec.solution && spec.solution.uniqueName,
        validate: (s) => validateAppSpec(s, { profile: 'plan', reconstructed: true }),
        fragments, callerId, // the account a persona's role is judged by (signInCheck)
        publisher,
        // The environment's connections, read as a build reads them (list-connections.js readConnections), and only when a page names a
        // connection reference whose row holds a connection: such a reference is restored only when they prove it bound to its
        // connector (host/declared-configuration-io.js acceptReference). A failed read proves nothing, so the reference is left out
        // (page-unready); it never stops the download. It is the build's own read (list-connections.js: its own SDK, else pac), not
        // the run's session's, so it is kept as the command line made it; no recorded download reads it. Handed the process end:
        // Ctrl+C stops its token reads.
        connections: connections || (async () => (await readConnections(dataverseOrigin(env), { onProcessEnd: require('./node/exit-cleanup.js').onProcessEnd })).value),
      };
      try {
        restored.forms = await restoreManagedForms(source);
        restored.dashboards = await restoreManagedDashboards(source);
        restored.rules = await restoreManagedRules(source);
        restored.bpfs = await restoreManagedBpfs(source);
        restored.views = await restoreManagedViews(source);
        restored.charts = await restoreManagedCharts(source);
        restored.configuration = await restoreManagedConfiguration(source);
      } catch (e) {
        // The run's session ends failed and nothing is published; the command line answers this, not the run's generic failure.
        refusal = { ok: false, code: (e && e.code) || 'managed-manifest-unusable', error: `${(e && e.message) || e}. Nothing was written.` };
        throw e;
      }
      const { forms, dashboards, rules, bpfs, views, charts, configuration } = restored;
      for (const s of forms.stale) write(`WARNING: managed form ${s.key} was not restored: ${s.reason}. It is left out of forms[], as every form is without --include-managed.\n`);
      for (const l of forms.libraries || []) write(`NOTE: handler library '${l.name}' of managed form ${l.forms.join(', ')} was downloaded into webResources[] as external: a build reuses it where it exists without writing its content, creates it where it is missing, and a teardown never deletes it.\n`);
      for (const s of dashboards.stale) write(`WARNING: managed dashboard ${s.key} was not restored: ${s.reason}. Its dashboard is downloaded as every dashboard is without --include-managed.\n`);
      for (const s of rules.stale) write(`WARNING: managed business rule ${s.key} was not restored: ${s.reason}. It is left out of businessRules[], as every business rule is without --include-managed.\n`);
      for (const s of bpfs.stale) write(`WARNING: managed business process flow ${s.key} was not restored: ${s.reason}. It is left out of businessProcessFlows[], as every process flow is without --include-managed.\n`);
      for (const p of bpfs.personas || []) write(`NOTE: persona '${p.name}' was written from its role as it is now; a build owns a persona's role, so a privilege added to that role outside the spec is removed by the next build.\n`);
      for (const o of views.omitted) write(`WARNING: managed view ${o.key || o.id} was not restored: ${o.reason}. It is left out of views[], as every view is without --include-managed.\n`);
      for (const o of charts.omitted) write(`WARNING: managed chart ${o.key || o.id} was not restored: ${o.reason}. It is left out of charts[], as every chart is without --include-managed.\n`);
      // Protected configuration: an item left out is named as every family's is; an item restored without some of its parts (a
      // default, a value, a connection) names those parts, never their values.
      for (const [list, r] of Object.entries(configuration)) {
        for (const o of r.omitted) write(`WARNING: managed ${o.kind} ${o.key || o.id} was not restored: ${o.reason}. It is left out of ${list}[], as every ${o.kind} is without --include-managed.\n`);
        for (const w of r.withheld) write(`NOTE: managed ${w.kind} ${w.key || w.id} was restored without ${w.fields.join(', ')}: ${w.reason}.\n`);
      }
      // The ids put back into the spec, by inventory class: the run takes them off the report its read deferred.
      return { restoredIds: { views: views.restored.map((r) => r.id), charts: charts.restored.map((r) => r.id) } };
    },
  });
  const staging = Object.freeze({
    storeCheck: () => assertStoreUnchanged(file, storeRev),
    fragments: () => {
      settled = settleFragments(outDir, { app: appUnique, items: fragments });
      if (settled) write(`WARNING: ${settled.keys.length} managed item(s) left out only for what the download could not bring are written ready to paste in ${settled.file}: add each "paste" entry to app-spec.json together with what its "needs" lists (from the spec it was built from), then build.\n`);
    },
  });
  // The result's managed keys, each only when it has something to say, in the command line's order. A view or chart family says
  // something only when it restored or left out a group, and a configuration list only when it restored, left out or withheld
  // part of an item: a store with none of them answers what a managed download answered before they were restored, byte for byte.
  function results() {
    const { forms, dashboards, rules, bpfs, views, charts, configuration } = restored;
    const familyResult = (r) => (r && (r.restored.length || r.omitted.length) ? { restored: r.restored.map((x) => x.key), omitted: r.omitted } : null);
    const viewsResult = familyResult(views);
    const chartsResult = familyResult(charts);
    const configurationResults = {};
    for (const [list, r] of Object.entries(configuration || {})) {
      if (!r.restored.length && !r.omitted.length && !r.withheld.length) continue;
      configurationResults[CONFIGURATION_RESULTS[list]] = { restored: r.restored.map((x) => x.key), omitted: r.omitted, ...(r.withheld.length ? { withheld: r.withheld } : {}) };
    }
    return {
      ...(forms ? { managedForms: forms } : {}), ...(dashboards ? { managedDashboards: dashboards } : {}), ...(rules ? { managedRules: rules } : {}),
      ...(bpfs ? { managedBpfs: bpfs } : {}), ...(viewsResult ? { managedViews: viewsResult } : {}), ...(chartsResult ? { managedCharts: chartsResult } : {}),
      ...configurationResults, ...(settled ? { managedFragments: settled } : {}),
    };
  }
  return Object.freeze({ port, staging, refusal: () => refusal, results });
}
const CONFIGURATION_RESULTS = Object.freeze({ environmentVariables: 'managedEnvironmentVariables', connectionReferences: 'managedConnectionReferences', customApis: 'managedCustomApis', duplicateDetectionRules: 'managedDuplicateDetectionRules' });

/**
 * One run of `app.read` for the app `selection` names.
 * @returns {Promise<{ envelope: object, failure: object | null, treeDue: boolean, managed: object | null }>}
 */
async function runOnce({ env, outDir, prior, selection, input, http, reading, onWarning, stderr, managed: makeManaged = null }) {
  // A fresh restore for each run: a run refused for another app restored nothing, and the run opened again restores afresh.
  const managed = makeManaged ? makeManaged() : null;
  const staging = createNodeStaging({
    outDir,
    environment: dataverseOrigin(env),
    appUniqueName: selection.uniqueName,
    warn: (line) => stderr.write(line),
    priorSpec: priorHeld(prior),
    ...(managed ? { managed: managed.staging } : {}),
    // The baseline names the app as the spec read names it - its saved layer's unique name, the layer the whole read came from - not
    // as the run was opened for (the name it was given, compared without case). A draft app is named this way too: its published
    // projection has no name, and a baseline stamped with none is one the next build refuses (deployed-baseline.js readBaseline).
    writeBaseline: (dir, spec, options) => writeBaseline(dir, spec, { ...options, appUniqueName: (spec && spec.app && spec.app.uniqueName) || options.appUniqueName }),
  });
  let treeDue = false;
  const port = Object.freeze({
    purposes: staging.port.purposes,
    limits: staging.port.limits,
    async open(request) {
      const session = await staging.port.open(request);
      return Object.freeze({
        ...session,
        write(key, bytes) {
          if (typeof key === 'string' && key.startsWith('pages/')) treeDue = true;
          return session.write(key, bytes);
        },
      });
    },
  });
  const invocation = {
    ...localInvocation(env, {
      sources: replayed(prior.answer),
      sdk: vendoredSdk(),
      http,
      ...hostPorts(),
      staging: port,
      compiler: vendoredCompiler(),
    }, { app: selection, reading }),
    // The managed restore, only on a managed download: a plain run's invocation is exactly what it was.
    ...(managed ? { managed: managed.port } : {}),
  };
  // This plugin's version as the download validated the spec with it before the read moved onto the engine: as the contract compares
  // it ('9oops' as 9), and an unknown one (unreadable, empty) as one that meets no floor the download writes, its refusal then worded
  // with the version as it stands (SPEC_INVALID below). The engine takes no value that is not a version, and without one it would
  // refuse the whole read before anything was read (host/app-spec.js enginePluginVersion).
  const engine = createNodeEngine({ profile: 'local', capabilities: [], env: process.env, pluginVersion: enginePluginVersion() });
  const envelope = await engine.run({ op: 'app.read', input: { app: input.app, ...input.options } }, { invocation, onWarning });
  return { envelope, failure: staging.failure(), treeDue, managed };
}

/**
 * The download's read and publication, through the engine. Answers `[ok, payload]` for emitResult, or throws what the command line threw.
 * @param {object} options
 * @param {string} options.env           the environment URL
 * @param {string} options.appArg        the app as the command line was given it
 * @param {string} options.outDir        the output folder, resolved
 * @param {object} options.prior         capturePrior(outDir)
 * @param {{ languageCode?: number, allowLossy: boolean, resetPageKeys: boolean, includeCapabilities: boolean, includeManaged?: boolean }} options.options
 * @param {string} [options.managedManifestFile] with `includeManaged`, the binding store the restore proves from
 * @param {Function} [options.connections] with `includeManaged`, the environment's connections (tests); else read as a build reads them; `options.callerId` likewise answers the account's id (signInCheck)
 * @param {{ request: Function, getToken?: Function }} [options.transport] a caller's transport (tests); else the Node socket
 * @param {object} [options.tokens] with a transport, a tokens port to sign with instead of its getToken (tests only)
 * @param {object} [options.source] without a transport, the command's token source the sign-in check read through (signInCheck)
 * @param {{ write: (text: string) => void }} options.stderr
 */
async function readForDownload({ env, appArg, outDir, prior, options, managedManifestFile, connections, callerId, transport, tokens, source: signedIn, stderr }) {
  if (options.includeManaged === true) managedParts(); // a direct caller meets a damaged managed module before the stale stages go
  const specOnDisk = path.join(outDir, SPEC);
  let socket = null;
  // The command's token source, shared by every run it opens: ONE token memo for the command (host/node/engine-node-tokens.js), each run
  // opened on it (`openRun`) so its first read of the environment signs with the token the command already holds while it is good.
  const source = transport ? tokens : signedIn || commandTokens();
  const openRun = () => { if (source && typeof source.openRun === 'function') source.openRun(); };
  if (!transport) {
    // Every run the command opens signs as the principal the command's first token was issued to - the sign-in probe's, read from
    // its own claims (host/node/engine-node-tokens.js `reuseProcessToken`): a token the Azure CLI then hands out for another account
    // faults the run's session, so nothing more is sent and nothing is published.
    socket = nodeEngineHttp(env, source);
  }
  // One http port per run over a caller's transport, whose token reads keep the run's count; request-http.js loads for it alone, before staging.
  const { requestHttp, requestReading } = transport ? require('./request-http.js') : {};
  const httpOfRun = () => { openRun(); return socket || requestHttp(transport, tokens ? { tokens } : {}); };
  // How the older route's client read that socket, so the run reads, waits and resends as it did (engine/transport/legacy-request.js takeReading).
  const reading = transport ? requestReading(transport, { answerLimits: LOCAL_ANSWER_LIMITS }) : SOCKET_READING;
  const onWarning = warningPrinter({ outDir, capture: prior.capture, seen: prior.seen, write: (text) => stderr.write(text) });
  const includeManaged = options.includeManaged === true;
  const input = { app: appArg, options: { ...(options.languageCode === undefined ? {} : { languageCode: options.languageCode }), allowLossy: options.allowLossy, resetPageKeys: options.resetPageKeys, includeCapabilities: options.includeCapabilities, ...(includeManaged ? { includeManaged: true } : {}) } };
  const managed = includeManaged ? () => managedRestore({ env, file: managedManifestFile, outDir, connections, callerId, write: (text) => stderr.write(text) }) : null;
  // Before this download stages anything: the staging folders a stopped download left in <out> (page-tree-swap.js removeStalePageStages).
  removeStalePageStages(outDir, { probe: probeProcess, clock: createNodeClock() });
  let ran = await runOnce({ env, outDir, prior, selection: { uniqueName: appArg }, input, http: httpOfRun(), reading, onWarning, stderr, managed });
  const other = !ran.envelope.ok && ran.envelope.error.details && ran.envelope.error.details.selection === 'other-app' ? ran.envelope.error.details : null;
  if (other && typeof other.uniqueName === 'string') {
    // The first run announced a display-name match the moment its lookup found the app (operations/app-read.js); the run opened again
    // for that app finds it by the same name and would say so again, after its repeated reads. The maker is told once, when it was found.
    const told = displayNameResolved(appArg, other.uniqueName);
    let repeated = false;
    const onceTold = (warning) => { if (warning === told && !repeated) { repeated = true; return; } onWarning(warning); };
    ran = await runOnce({ env, outDir, prior, selection: { uniqueName: other.uniqueName, ...(typeof other.appId === 'string' ? { appId: other.appId } : {}) }, input, http: httpOfRun(), reading, onWarning: onceTold, stderr, managed });
  }
  const { envelope } = ran;
  // The managed restore's own refusal (a store that is not this app's, or cannot be read) ended the run's session failed: the
  // command line answers it as it did, not as the run's failure.
  const restoreRefused = ran.managed && ran.managed.refusal();
  if (restoreRefused) return [false, restoreRefused];
  if (ran.failure && ran.failure.step === 'checks' && ran.failure.subject === 'prior-spec') return [false, priorChangedRefusal(specOnDisk)];
  if (ran.failure && ran.failure.step === 'checks' && ran.failure.subject === 'managed-store') {
    const e = ran.failure.error;
    return [false, { ok: false, code: e && e.code, error: `${(e && e.message) || e}. Nothing was written.` }];
  }
  if (ran.failure && ran.failure.step === 'checks' && ran.failure.subject === 'managed-fragments') {
    const e = ran.failure.error;
    return [false, { ok: false, code: (e && e.code) || 'managed-fragments-unwritable', error: (e && e.message) || String(e) }];
  }
  const failed = publicationError(ran.failure, { outDir, specOnDisk, treeDue: ran.treeDue });
  if (failed) throw failed;
  if (envelope.ok) {
    const { publication: _published, ...result } = envelope.result;
    if (!ran.managed) return [true, { ok: true, ...result, spec: specOnDisk }];
    // The managed keys go where the command line put them: after everything else, before the field security profiles.
    const { fieldSecurityProfiles, ...rest } = result;
    return [true, { ok: true, ...rest, spec: specOnDisk, ...ran.managed.results(), ...(fieldSecurityProfiles ? { fieldSecurityProfiles } : {}) }];
  }
  const { error } = envelope;
  const details = error.details || {};
  if (details.code === 'navigation-language-unknown') {
    return [false, { ok: false, code: 'navigation-language-unknown', error: navigationLanguageRefusal(details.unresolved, specOnDisk) }];
  }
  if (error.code === 'SPEC_INVALID') return [false, { ok: false, error: 'downloaded App Spec failed validation', errors: ownVersionWords(details.errors) }];
  if (details.read && typeof details.read === 'object') {
    const read = { ...details.read };
    if (typeof read.error === 'string') read.error = read.error.split(`the page keys in ${SPEC} `).join(`the page keys in ${specOnDisk} `);
    return [false, read];
  }
  if (Object.prototype.hasOwnProperty.call(details, 'droppedSubareas')) {
    stderr.write(`ERROR: ${error.message}\nPass --allow-lossy-download to write the partial spec anyway.\n`);
    return [false, { ok: false, error: error.message, ...details }];
  }
  if (error.code === 'IDENTITY_CHANGED') return [false, { ok: false, code: 'IDENTITY_CHANGED', error: error.message }];
  const words = outcomeWords(error, { outDir, specOnDisk });
  if (error.cause !== undefined) throw words ? withSequel(thrownAgain(error), words) : thrownAgain(error);
  return [false, { ok: false, error: words ? `${error.message.replace(/\.\s*$/, '')}. ${words}` : error.message }];
}

// The command line's route (download-model-app.js main). Every download reads through `app.read`; the managed download
// (--include-managed) too, its restore made inside the run's own read session (managedRestore). There is no other route: the
// older read's seam is gone, and download-engine-route.test.js fails on any file that names it again.
//
// The seams only the older read took: its SDK, its client and its reads. Handed to a run that takes the engine's route, a double
// would be ignored and the run would go out on the real socket instead of the test's, so it is refused by name, and a test says
// which route it means rather than reaching a network by accident. `connections` is the one a managed run still takes: the
// environment's connections are its restore's own read (managedRestore), and a plain run, which never reads them, refuses it.
const REFUSED_DOUBLES = Object.freeze(['makeDownloadSdk', 'makeGenpageSdk', 'runDownload', 'validateAppSpec', 'httpClient', 'createHttpClient', 'createMakerSdk', 'createNodeWorkspaceStorage', 'mkdtempSync', 'rmSync', 'connections']);
const MANAGED_SEAMS = Object.freeze(['connections']);

/**
 * The engine route's start, before sign-in: refuse an older-route double, then read the earlier spec ONCE (capturePrior). The
 * language it pins comes from that read, and the run reads the same answer (a link or a hard link pins nothing and is not read
 * through). A spec that is there and cannot be read refuses the run here, through io, and answers null: nothing was sent.
 */
async function engineRoutePrior(deps, outDir, io, { managed = false } = {}) {
  if (managed) managedParts(); // a damaged managed module fails the run before the refused doubles and the earlier spec
  const ignored = REFUSED_DOUBLES.filter((name) => deps[name] !== undefined && !(managed && MANAGED_SEAMS.includes(name)));
  if (ignored.length) throw new Error(`download main: ${ignored.join(', ')} ${ignored.length === 1 ? 'is a double' : 'are doubles'} of the older read's parts, which this run does not take; hand the run a transport`);
  const prior = await capturePrior(outDir);
  if (!prior.refusal) return prior;
  io.emitResult(false, prior.refusal);
  return null;
}

/**
 * The download's sign-in check (host/dataverse-auth.js preflightAuth, a WhoAmI), answering `{ auth, source, callerId }`; `callerId()` is the account's id the check read, or that of one more check when it read none. On the engine route over
 * the Node socket the check reads its token, and the fresh one a 401 asks for, through the command's token source (commandSignIn), made
 * here so the check's token is the command's first and pins the principal every run then signs as: the Azure CLI handing out another
 * account's token on that 401 stops the command here, with nothing more sent - where the check used to accept that token and the
 * download went on as that account. The older route, and a caller's transport, keep the check as every other command runs it. The run's modules load while the token is read (node/engine-node-tokens.js signInLoading).
 */
async function signInCheck({ io, env, transport, engineRoute }) {
  const signIn = !engineRoute ? null : io.preflightAuth === preflightAuth ? await signInLoading(env, () => { prepareNodeRun('app.read'); vendoredSdk(); }) : commandSignIn({ env: process.env });
  const options = { identityOnSuccess: false, ...(signIn ? { getToken: signIn.getToken, transport: { ...transport, getToken: signIn.getToken } } : { transport }) };
  const check = async () => { const auth = await io.preflightAuth(env, options), changed = signIn && signIn.changed(); return changed ? { ok: false, code: 'IDENTITY_CHANGED', error: changed } : auth; };
  const auth = await check();
  return { auth, source: signIn && signIn.source, callerId: async () => auth.userId || (await check()).userId };
}

/** The engine route's end: read (readForDownload), its lines still queued handed on (drain-writes.js), then the run's last writes, the result and the exit, with no turn of the event loop between them (host/output-redaction.js). */
async function downloadThroughEngine({ io, ...read }) {
  const answered = await readForDownload({ ...read, stderr: io.stderr }); if (io.stderr.writableLength) await require('./drain-writes.js').drainWrites(io.stderr);
  makeWritesBlocking(process.stdout, io.stderr);
  io.emitResult(...answered);
}

module.exports = { capturePrior, readForDownload, engineRoutePrior, signInCheck, downloadThroughEngine, REFUSED_DOUBLES };
