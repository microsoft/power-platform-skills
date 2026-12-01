'use strict';

// Which build host runs this invocation (the engine host for an apply, the plan host for a plan or preview), and what the engine host is told. build-model-app.js runBuildCommand calls both once, at its
// entrance: never at import and never inside the retry loop, so the host cannot change between attempts.
// The spec's predicates are taken from the engine's own contract modules (the library modules of the same names re-export these very
// functions), so nothing here reaches the Node host.
const { normalizePageSource } = require('../../engine/contract/app-spec.js');
const { PHASES } = require('../../engine/support/stages.js');
const { usesCommandStates } = require('../../engine/contract/command-state-contract.js');
const { usesConfiguration } = require('../../engine/contract/configuration-artifacts.js');
const { keepPrimary } = require('../../engine/support/keep-primary.js');
const { requirePorts } = require('../../engine/support/required-ports.js');

const refused = (why) => Object.assign(new Error(`the build was not run: ${why}.`), { code: 'build-host-refused' });

// The host is chosen from the invocation alone, and nothing else (no environment variable, no setting): an apply without a push preview
// runs on the engine host (host/engine-build-host.js), and a plan or a preview (no --apply) on the plan host, which reads through one
// read-only session of the engine's transport (host/build-plan-host.js). There is no other build host and so no choice between routes: an
// apply asking for a push preview — which the command line refuses before it gets here — is refused here too, before the sign-in check,
// rather than run anywhere. `engine` and `plan` load their host lazily, so only the one chosen is required.
// A caller that names a host (`input.host`, read once) may only name the engine host by identity, for an apply: anything else — a copy,
// a look-alike, a host loaded over another socket — is refused, so no caller can hand the command a host of its own.
function buildHostOf(input, { engine, plan }) {
  if (Object.prototype.hasOwnProperty.call(input, 'host')) {
    const host = input.host;
    if (!host || host !== engine()) throw refused('the input names a build host that is not the engine build host');
    if (!isEngineApply(input.opts || {})) throw refused('the engine build host runs an apply only; an unnamed plan or preview runs on the plan host');
    return host;
  }
  const opts = input.opts || {};
  if (isEngineApply(opts)) return engine();
  if (opts.apply !== true) return plan();
  throw refused('an apply cannot also preview its push; run the preview without --apply first');
}
function isEngineApply(opts) {
  return opts.apply === true && opts.previewPush !== true;
}

// EngineInput: the invocation's facts, the roles the engine's root reserves before it opens any view, the gates it makes, the entry pair's
// sealer and the two bootstrap reads. A role is reserved for every spec that can need it, never fewer: the translation export for an
// explicit verify or an apply that can verify implemented pages, and the connections for any spec with configuration rows (where
// connection references live) or pages (whose readiness can need them). Nothing the command holds (its client, transport, runner or
// loaders) is part of it.
function engineInput({ env, spec, workspaceDir, authoringLanguageCode, throttle, opts, seal, gates, bootstrap }) {
  const pagesVerifiable = opts.apply === true && (opts.phases || PHASES).includes('pages')
    && (spec.pages || []).some((p) => { const s = normalizePageSource(p); return s && s.kind === 'tsx' && s.codeFile; });
  return Object.freeze({
    route: 'engine', env, spec, workspaceDir, authoringLanguageCode, throttle, persistent: opts.apply === true, apply: opts.apply, previewPush: opts.previewPush === true,
    roles: Object.freeze({ commandState: usesCommandStates(spec), translationExport: Boolean(opts.verify) || pagesVerifiable, connectivity: usesConfiguration(spec) || (spec.pages || []).length > 0 }),
    workflow: gates.workflow() ? 'deferred' : 'off', managed: Boolean(gates.managed()), seal, bootstrap: onceEach(bootstrap),
    configuration: configurationCarrier(opts),
  });
}

// The validated adopt / retire tokens (Sets) and deployment bindings (readDeploymentBindings: Maps of `{value}` / `{connectionId}` keyed by
// lower-case name, plus its `errors`) copied once into frozen arrays and entries: the engine is handed what was checked, never the command's
// options or the Sets and Maps it still holds, and no diagnostic list. The engine's side rebuilds each lookup into a Map
// (build-protected-hookup.js lookupsOf); the token lists are read as lists (managed-create-context.js protectedConfigurationFor).
const frozenEntries = (map, field) => { if (!(map instanceof Map)) throw refused('its deployment bindings were not read into their two lookups'); return Object.freeze([...map].map(([key, v]) => Object.freeze([key, Object.freeze({ [field]: v[field] })]))); };
function configurationCarrier({ configurationApprovals = [], configurationRetirements = [], configurationBindings: b }) {
  const bindings = b ? Object.freeze({ environmentVariables: frozenEntries(b.environmentVariables, 'value'), connectionReferences: frozenEntries(b.connectionReferences, 'connectionId') }) : null;
  return Object.freeze({ approvals: Object.freeze([...configurationApprovals]), retirements: Object.freeze([...configurationRetirements]), bindings });
}

// The bootstrap reads are made once for the invocation, whoever asks first (the root as it is made, the changed-only flow's identity checks,
// the body's language readers): each later call is handed the same promise, so no request is sent twice and every reader sees one answer.
// The command's sign-in check and its authoring-language read are the only requests the engine route sends on the command's own transport
// (build-model-app.js runBuildCommand): they run before the root exists, and the root is made from their answers, so no lease can carry them.
// The live identity is the sign-in check's own answer (engineBootstrap) and the provisioned languages are the one bootstrap read; nothing
// else on that route is read on the command's transport.
const once = (read) => { let made; return () => (made || (made = Promise.resolve().then(read))); };
function onceEach(reads) {
  return Object.freeze(Object.fromEntries(Object.entries(reads).map(([key, read]) => [key, once(read)])));
}

// The engine route's bootstrap, kept from the sign-in check (lib/dataverse-auth.js preflightAuth): the check sends its WhoAmI through
// `request`, and `whoAmI()` answers what that request answered, headers included (a claims challenge is worded from them), or rejects
// with what it rejected with. So the identity is sent for once per build, and a check that could not reach the environment stays failed
// rather than being retried behind the maker's back. A check that sent nothing leaves nothing to answer from: that is a refusal, never a
// read of its own.
// The provisioned languages are read on the first need of any reader (the authoring-language check, which runs before the root exists,
// then the body's localized-label check and dashboard tile captions), once for the invocation, a failed read staying failed: never a
// read for a reader that does not ask.
function engineBootstrap(request, provisionedLanguages) {
  let kept;
  return Object.freeze({
    request: (...args) => { const sent = request(...args); if (!kept) kept = sent; return sent; },
    bootstrap: Object.freeze({
      whoAmI: async () => { if (!kept) throw refused('the sign-in check sent no identity read for the engine route to answer from'); return kept; },
      provisionedLanguages: once(provisionedLanguages),
    }),
  });
}

// The command's net around everything after a host's construction is made: `ok(r)` ends it with the outcome, `thrown(error)` ends it with
// the error and hands back that error to throw. It is ended once: a throw out of `ok` (the end itself failing) reaches `thrown`, which then
// ends nothing more and hands it back as it is. When the work threw, a failure to end is recorded on the work's error (`settleFailure`),
// never in its place.
// On the engine host the net is also the run's one completion path (`closing`, `complete`): the journal it hands the build keeps the entry
// the build closes it with, and the root's end (Built.settle) runs once, from the build where its result must be known before consent is
// used (`complete`, with the changed-only flow's Before) or else from here; only then does the journal close. The plan host never asks
// for either: a plan has no root to end and closes its journal where the build closes it.
// `report` is the host's report port (engine/support/keep-primary.js): where a failure to end goes when the work's error cannot carry it.
// It is required here, as the net is made, rather than first needed in the middle of a failing end.
function settleNet(built, ports) {
  requirePorts('settleNet', ports, { report: null });
  const { report } = ports;
  let ended = false;
  let completion = null;
  return Object.freeze({
    closing(journal) {
      completion = endThenClose(built, journal, report);
      return completion.journal;
    },
    complete: (outcome, before) => completion.complete(outcome, before),
    async ok(r) {
      ended = true;
      if (completion) r = await completion.complete({ r, thrown: null });
      return built.settleOuter({ r, thrown: null });
    },
    async thrown(error) {
      if (completion) await completion.complete({ r: null, thrown: { error } });
      if (ended) return error;
      ended = true;
      try {
        await built.settleOuter({ r: null, thrown: { error } });
      } catch (secondary) {
        keepPrimary(error, 'settleFailure', secondary, report);
      }
      return error;
    },
  });
}

const ROOT_END_FAILED = 'root-end-failed';
const said = (e) => String((e && e.message) || e);

// The engine route's completion: the root's end, once, then the journal's close with what the end left. An end that failed (a `failed`
// status, or a settle that rejected) turns a closing success into a halt at the end and is recorded beside a closing halt (`endFailure`), and
// on a thrown error (`settleFailure`), never in their place.
// It is the END that is kept, not the first completion's result: a changed-only apply completes twice, the inner build first (with the
// flow's Before) and then the command with the flow's own result, which adds the flow's decision or replaces the inner success by a refusal
// (lib/changed-only-flow.js). Every completion joins the one end and hears its OWN result as that end left it: unchanged after a clean
// end; after a failed one a failure that keeps its details (a refusal keeps its own code) with the one end beside it, so no consent is
// used and no deployed baseline is written for it (build-model-app.js persists after this). A thrown completion keeps its own value.
// A run that threw past every close of its journal closes it here with what stopped it; one that never closed it and ended well leaves it.
// A root ends a run that threw as `failed` with that run's own error (engine/gates/write-root.js: a primary given fails the end), so
// only another error, or a clean-up step that failed beside it, is a failure of the end itself. A falsy throw reaches the end wrapped, with
// the value as the wrapper's own cause (build-root-settle.js primaryOf), so that wrapper is the run's own error too.
const runsOwn = (error, thrown) => !!thrown && (error === thrown.error
  || (!thrown.error && error instanceof Error && Object.prototype.hasOwnProperty.call(error, 'cause') && error.cause === thrown.error));
const threw = (value) => (value ? said(value) : `the build threw a falsy value (${typeof value === 'string' ? JSON.stringify(value) : String(value)})`);

// Every clean-up step that failed is part of the end's failure: the end's own error is only the first of them when the run had none.
function endFailureOf(settled, thrown) {
  if (!settled || settled.status !== 'failed') return null;
  const own = runsOwn(settled.error, thrown);
  const steps = settled.cleanup || [];
  const errors = [...(own ? [] : [settled.error]), ...steps.map((s) => s && s.error)].filter((e, i, all) => e && all.indexOf(e) === i);
  if (!errors.length) return own && !steps.length ? null : new Error('the run could not be ended');
  return errors.length === 1 ? errors[0] : new AggregateError(errors, errors.map(said).join('; '));
}

function endThenClose(built, journal, report) {
  let entry = null;
  let ending = null;
  const carried = new Map();
  const held = journal && Object.freeze({ path: journal.path, statusPath: journal.statusPath, record: (e) => journal.record(e), close: (e) => { if (!entry) entry = e; } });
  const closing = (failure, thrown) => {
    const error = thrown && thrown.error;
    if (!entry && thrown) return { status: 'halt', phase: (error && error.phase) || 'end', code: error ? error.code : undefined, message: threw(error), ...(failure ? { endFailure: said(failure) } : {}) };
    if (!failure) return entry;
    if (entry && entry.status === 'halt') return { ...entry, endFailure: said(failure) };
    return { ...entry, status: 'halt', phase: 'end', code: ROOT_END_FAILED, message: said(failure) };
  };
  // A secondary failure is recorded on a thrown value once: the first completion that threw records it before the journal closes, and the
  // same value handed in again (net.thrown after a thrown completion) must not report it a second time.
  const carry = (error, secondary) => {
    const seen = carried.get(error) || new Set();
    if (seen.has(secondary)) return;
    carried.set(error, seen.add(secondary));
    keepPrimary(error, 'settleFailure', secondary, report);
  };
  // The one end, run with the first completion's outcome and Before: its failure is classified against the primary it actually ran with.
  // What it keeps is frozen and holds no caller's result, so nothing a later completion is handed can be another's envelope.
  const end = async ({ r, thrown }, before) => {
    let settled;
    try {
      settled = await built.settle(thrown ? { r: null, thrown } : { r, thrown: null }, before);
    } catch (error) {
      settled = Object.freeze({ status: 'failed', error, cleanup: Object.freeze([]) });
    }
    const failure = endFailureOf(settled, thrown);
    if (thrown && failure) carry(thrown.error, failure);
    const last = journal && closing(failure, thrown);
    if (last) journal.close(last);
    return Object.freeze({ settled, failure, failed: !!failure || !!(settled && settled.status === 'failed') });
  };
  const complete = async ({ r, thrown }, before) => {
    if (!ending) ending = end({ r, thrown }, before);
    let decided;
    try {
      decided = await ending;
    } catch (error) {
      // The end's own bookkeeping failed (the journal could not be closed): a thrown completion keeps its value with this beside it.
      if (!thrown) throw error;
      carry(thrown.error, error);
      return r;
    }
    if (thrown) {
      if (decided.failure) carry(thrown.error, decided.failure);
      return r;
    }
    if (!decided.failed) return r;
    // As the root's settleOuter (build-root-settle.js) fails a result whose end failed: a fresh envelope for each completion.
    return r && r.ok === false ? { ...r, rootEnd: decided.settled } : { ...(r || {}), ok: false, code: ROOT_END_FAILED, rootEnd: decided.settled };
  };
  return Object.freeze({ journal: held, complete });
}

module.exports = { buildHostOf, engineInput, engineBootstrap, settleNet };
