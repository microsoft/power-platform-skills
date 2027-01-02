'use strict';

// The engine route's part of the build command's deps (build-model-app.js runBuildCommand): each service-bound step it wires runs inside
// a lease of the run's own root (Built.withAttempt), never over an SDK the command holds. Ambient runs never load this module's
// answers into their deps; the ambient route keeps today's deps exactly.
//
//   attempt  each build attempt: the body runs over this lease's sealed operations through the entry pair's `run`, so nothing the
//            command holds can stand in for them, and with the lease's command-state client; collision discovery runs in a lease of
//            its own kind 'attempt' before the first one. It is the only one: the command holds no provision SDK on this route, so the
//            build's own unleased discovery is never reached.
//   pre      the changed-only flow's live identity read (inLease), before the flow decides anything.
//   post     the inline verify, over the lease's provision SDK, isolated reader and command-state client, and the run's readers (verifyReaders);
//            and a final halt's settlement (settleHalt), over the lease's provision and base SDKs, in a lease of its own.
//
// And the end (complete): the run's root ends once, from the build once it applied (handing the root the changed-only flow's Before, which
// the root runs in the lease it ends with) or from the command's outer net; the journal the build closes is held until then.
//
// The page backend of either comes from the lease (Lease.genpage, a registered task of the root sending through the run's publication
// gate). An attempt's body disposes of it where its pages phase ends, before it releases the app's pages lock, as the build disposes the
// one it makes itself (host/sdk-build.js pagesPhase); the attempt disposes of it only when its body did not. The verify's is disposed after it.
//
// Made over a host (createApplyDeps); the text below is the module's as it was, kept at its indent inside the factory. It reads one
// thing through its host, taken by engineBuildDeps before it reads its arguments (portsOnUse), so a host that hands it wrongly is
// refused typed PORT_MISSING with nothing wired: keepPrimary(primary, key, secondary), which keeps a run's first failure and records a
// later one beside it (scripts/host/keep-primary.js on Node, reporting to stderr).

const { withoutRootOwned, BUILD_ENTRY_CODES } = require('./entry-pair.js');
const { encodeBase64 } = require('../support/base64.js');
const { portsOnUse } = require('../support/required-ports.js');

const HOST = Object.freeze({ keepPrimary: null });

// What the command reads from an ambient construction that an engine Built does not have: the engine's SDKs live in its leases.
const ENGINE_MADE = Object.freeze({ cleanup() {} });

function createApplyDeps(host) {
const take = portsOnUse('createApplyDeps', host, HOST);

// The inline verify's readers on this route beyond the lease's own:
//   themeRunFor              the lease's own (build-root-leases.js): one fresh verification state per post lease, over the reads port of
//                            the root's 'provision' run, carrying over only the apps whose theme set the build left `unknown` - never the
//                            memberships the build proved, since the verify must prove them again after the apply (a record taken out of
//                            the solution since would otherwise read as live). It answers only the lease's own provision SDK and the
//                            live theme readers the lease handed the verify; a lease without it (not a post lease) hands none, so the
//                            theme check says the theme is unknown before it reads any of the theme;
//   translationExportClient  the lease's translation export reader (build-root-leases.js translationExport, which a lease has when its
//                            root reserved the role), shaped as the one request host/translation-labels.js reads: the reader answers the
//                            export's archive bytes, the action answers that archive in base64. A lease without the reader hands none, and
//                            the captions it would check stay unverified; they are never exported through the provision SDK instead;
//   isolateOnly(reader)      a dashboard's tiles are read only through the lease's isolate: over a lease with none, the verify reader's
//                            dashboardComponents refuses before it reads anything, as its declared readers do, so the dashboard is
//                            unverified rather than read through the shared SDK (verify-model-app.js readerFor falls back to it for tests).
function verifyReaders(lease = {}) {
  const translationExportClient = typeof lease.translationExport === 'function' ? Object.freeze({
    post: async (_path, body) => ({ status: 200, headers: {}, body: { ExportTranslationFile: encodeBase64(await lease.translationExport(body.SolutionName)) } }),
  }) : undefined;
  const isolateOnly = (reader) => (lease.isolatedReader ? reader
    : Object.assign(reader, { dashboardComponents: async () => { throw new Error('the dashboard reader needs an isolated reader'); } }));
  return Object.freeze({ themeRunFor: typeof lease.themeRunFor === 'function' ? lease.themeRunFor : () => undefined, translationExportClient, isolateOnly });
}

// Page work on this route has only the lease's backend: a lease that has none to hand, or hands none, refuses the work (typed) rather
// than let the body make one over the environment (host/sdk-build.js pagesPhase does when handed none).
async function leasedGenpage(lease) {
  const genpage = typeof lease.genpage === 'function' ? await lease.genpage() : undefined;
  if (genpage && typeof genpage.dispose === 'function') return genpage;
  throw Object.assign(new TypeError('the build was not run: the run\'s lease handed no page backend for the page work'), { code: BUILD_ENTRY_CODES.REFUSED });
}

// The page backend is disposed however the work ends. A disposal that fails after the work failed is recorded on the work's error
// (`disposeFailure`), never in its place; after a success it is the error.
// `handOver`: the work is handed a backend whose dispose() is this disposal, so the work may dispose of it earlier (an attempt's pages
// phase does), with what it left reported then; it is one disposal either way, never asked again - a rejection included, which the work
// that saw it answers for.
async function withGenpage(keepPrimary, lease, wanted, disposed, fn, { handOver = false } = {}) {
  const leased = wanted ? await leasedGenpage(lease) : undefined;
  let disposal = null;
  const dispose = () => disposal || (disposal = leased.dispose().then((left) => { disposed(left); return left; }));
  const genpage = leased && handOver ? Object.freeze({ ...leased, dispose }) : leased;
  let result;
  try {
    result = await fn(genpage);
  } catch (error) {
    if (leased && !disposal) await dispose().catch((secondary) => keepPrimary(error, 'disposeFailure', secondary));
    throw error;
  }
  if (leased) await dispose();
  return result;
}

// Whether a final halt's settlement has anything to send (build-model-app.js, the halt after the last attempt): an owed publish the
// barrier let through (a target is `[type, id, names]`, host/sdk-build.js settleOwedPublishes), the saved-layer reads that say what a
// build that stopped before its publish phase still holds unpublished (`tables`, read only when there is a warning to say it with), or
// a name column length no attempt tried (host/entity-provision.js settleOwedLengths; a halt records a length debt only for a table
// whose spec asks a length). Zero owed publishes is not nothing to send: the saved-layer reads are sent all the same.
const owes = ({ owed, tables, lengths, warn }) => (Array.isArray(owed) && owed.some((t) => Array.isArray(t) && t[0] && t[1]))
  || (typeof warn === 'function' && Array.isArray(tables) && tables.length > 0)
  || (Array.isArray(lengths) && lengths.some((d) => d && typeof d === 'object' && typeof d.table === 'string' && d.tried !== true));

// `run` is the invocation's entry pair's (engine/build/entry-pair.js createEngineEntry), kept in the command's closure; `verifyOver(spec, lease,
// genpage, verifyOpts, readers)` is the command's own verify over a lease's readers and the run's (verifyReaders); `disposed(result)` reports what a page backend left on disk.
function engineBuildDeps(built, run, given) {
  const { keepPrimary } = take('keepPrimary');
  const { opts, bootstrap = {}, discoverOpDiffState, verifyOver, disposed, journal, complete } = given;
  // Any attempt whose phases include pages may work them, even with no page declared: an existing app's pages phase removes the live
  // pages the spec no longer declares.
  const pages = (o) => !o.phases || o.phases.includes('pages');
  // The first lease that fails to open is final for the root (build-root.js withAttempt): its work never ran, and the root refuses every
  // later lease. So that failure ends the build as it is: never retried however transient it looks (`transient: false` on the error that
  // carries it, host/retry-policy.js judgeFailure), since a retry would ask a root that refuses it and report only that refusal. The carrier keeps
  // the original's own fields (its phase, status, next step) for whatever reports it; a transient status among them is safe, since an
  // explicit `transient: false` decides before any status is read.
  // The carriers of those refusals are kept (`unopened`), so a halt that is one settles nothing (settleHalt): a failure inside a lease
  // that opened is not one.
  const unopened = new WeakSet();
  const leased = (kind, work) => {
    let opened = false;
    return built.withAttempt(kind, (lease) => { opened = true; return work(lease); }).catch((error) => {
      if (opened) throw error;
      const own = error !== null && typeof error === 'object' ? Object.fromEntries(Object.entries(error).filter(([key]) => key !== 'cause')) : {};
      const carrier = Object.assign(new Error(String((error && error.message) || error), { cause: error }), own, { transient: false });
      unopened.add(carrier);
      throw carrier;
    });
  };
  return Object.freeze({
    // The provisioned languages are the entry's bootstrap read (EngineInput.bootstrap, read once for the invocation, on first need), not a read of the
    // command's own; and the command hands no socket for a page backend (the lease's is the only one, above).
    provisionedLanguages: bootstrap.provisionedLanguages, transport: undefined,
    // `whoAmI`: what the sign-in check's WhoAmI was answered, for sample rows without a key (features/tables/unkeyed-sample-rows.js identityReader), so that it is not sent again
    // for them. It joins the options here, on the engine's side of the runner: on the command's own `opts` every host port they are handed to would be handed it too.
    // The command rows' client is the lease's alone (undefined when the lease has none): the command holds no client on this route.
    runBuild: (s, o) => leased('attempt', (lease) => withGenpage(keepPrimary, lease, pages(o), disposed,
      (genpage) => run(s, Object.freeze({ ...withoutRootOwned(o), whoAmI: async () => (await bootstrap.whoAmI()).data, commandStateClient: lease.commandStateClient, ...(genpage ? { genpage } : {}) }), lease.ops), { handOver: true })),
    ...(opts.checkCollisions !== false ? { discoverOpDiffState: (s) => leased('attempt', (lease) => discoverOpDiffState(s, lease.provisionSdk, { workspaceDir: opts.workspaceDir, environment: opts.env })) } : {}),
    verify: (s, verifyOpts) => leased('post', (lease) => withGenpage(keepPrimary, lease, true, disposed, (genpage) => verifyOver(s, lease, genpage, verifyOpts, verifyReaders(lease)))),
    // The changed-only flow's live identity (build-model-app.js resolveLiveIdentity): read(provisionSdk) over the lease it is handed (a Before
    // runs in the root's own), else in a 'pre' lease of its own.
    inLease: (read, lease) => (lease ? read(lease.provisionSdk) : leased('pre', (opened) => read(opened.provisionSdk))),
    // A final halt's settlement, once, after the last attempt and before the root ends: the command's own steps, in today's order -
    // `publish(provisionSdk)` the owed publishes and saved-layer reads, `withheld()` what the barrier withheld, `lengths(sdk,
    // provisionSdk)` the owed name column lengths - in one post lease whose SDKs they are handed and do not keep. No lease is asked when
    // `due` owes nothing (owes, above), or when `halt` is a lease the root refused to open, since that root refuses every later lease. A
    // root that refuses this one (its end begun, or it is closed or failed) runs none of it and is not asked again: `halted` stays the
    // error the command throws, carrying the refusal as `settlementFailure`, and what was owed stays for the next build, which publishes
    // the same views and forms again and sets the same lengths. What was withheld is said whatever became of the lease.
    settleHalt: async (halt, halted, due, { publish, withheld, lengths }) => {
      let said = false;
      const say = () => { if (!said) { said = true; withheld(); } };
      try {
        if (!unopened.has(halt) && owes(due)) await leased('post', async (lease) => { await publish(lease.provisionSdk); say(); await lengths(lease.sdk, lease.provisionSdk); });
      } catch (error) {
        keepPrimary(halted, 'settlementFailure', error);
        if (typeof due.warn === 'function') due.warn(`the build stopped and did not settle what it still owed (${(error && error.message) || error}): the build is idempotent, so the next run settles it`);
      } finally { say(); }
    },
    // The run's one completion path (engine/build/root-settle.js settleNet): the journal the build closes is held until the root has ended.
    journal, complete,
  });
}

return Object.freeze({ engineBuildDeps, withoutRootOwned, verifyReaders });
}

module.exports = { createApplyDeps, ENGINE_MADE, HOST };
