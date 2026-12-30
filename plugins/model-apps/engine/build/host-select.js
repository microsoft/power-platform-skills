'use strict';

// Which build host runs this invocation (the engine host for an apply, the plan host for a plan or preview), and what the engine host is told. build-model-app.js runBuildCommand calls both once, at its
// entrance: never at import and never inside the retry loop, so the host cannot change between attempts.
// The spec's predicates are taken from the engine's own contract modules (the library modules of the same names re-export these very
// functions), so nothing here reaches the Node host.
const { normalizePageSource } = require('../contract/app-spec.js');
const { PHASES } = require('../support/stages.js');
const { usesCommandStates } = require('../contract/command-state-contract.js');
const { usesConfiguration } = require('../contract/configuration-artifacts.js');
// The command's net and the run's one completion path are the root's end, so they live beside it (root-settle.js); the build command
// takes them from here with the selection, as it always has.
const { settleNet } = require('./root-settle.js');

const refused = (why) => Object.assign(new Error(`the build was not run: ${why}.`), { code: 'build-host-refused' });

// The host is chosen from the invocation alone, and nothing else (no environment variable, no setting): an apply without a push preview
// runs on the engine host (host/engine-build-host.js), and a plan or a preview (no --apply) on the plan host, which reads through one
// read-only session of the engine's transport (host/build-plan-host.js). There is no other build host and so no choice between routes: an
// apply asking for a push preview - which the command line refuses before it gets here - is refused here too, before the sign-in check,
// rather than run anywhere. `engine` and `plan` load their host lazily, so only the one chosen is required.
// A caller that names a host (`input.host`, read once) may only name the engine host by identity, for an apply: anything else - a copy,
// a look-alike, a host loaded over another socket - is refused, so no caller can hand the command a host of its own.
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
function engineInput({ env, spec, workspaceDir, authoringLanguageCode, throttle, opts, seal, gates, bootstrap, tokens, getToken }) {
  const pagesVerifiable = opts.apply === true && (opts.phases || PHASES).includes('pages')
    && (spec.pages || []).some((p) => { const s = normalizePageSource(p); return s && s.kind === 'tsx' && s.codeFile; });
  return Object.freeze({
    route: 'engine', env, spec, workspaceDir, authoringLanguageCode, throttle, persistent: opts.apply === true, apply: opts.apply, previewPush: opts.previewPush === true,
    roles: Object.freeze({ commandState: usesCommandStates(spec), translationExport: Boolean(opts.verify) || pagesVerifiable, connectivity: usesConfiguration(spec) || (spec.pages || []).length > 0 }),
    workflow: gates.workflow() ? 'deferred' : 'off', managed: Boolean(gates.managed()), seal, bootstrap: onceEach(bootstrap),
    configuration: configurationCarrier(opts),
    // An operation's own tokens (engine/build/apply-run.js), which the write root signs with in place of the process's sign-in: a
    // member only when there are some. The command line's run has a token reader instead, the one its reads before the root asked.
    ...(tokens ? { tokens } : {}),
    ...(getToken ? { getToken } : {}),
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
// The command's sign-in check, its authoring-language read and, for a spec that grants, the grant admission's reads are the only requests
// the engine route sends on the command's own transport (build-model-app.js runBuildCommand, build/apply-run.js): they run before the root
// exists, and the admission must decide before the workspace is opened, so no lease can carry them. The admission only reads (GET): no
// write capability is handed to it (build/grant-admission.js). The live identity is the sign-in check's own answer (engineBootstrap) and the
// provisioned languages are the one bootstrap read; nothing else on that route is read on the command's transport.
const once = (read) => { let made; return () => (made || (made = Promise.resolve().then(read))); };
function onceEach(reads) {
  return Object.freeze(Object.fromEntries(Object.entries(reads).map(([key, read]) => [key, once(read)])));
}

// The engine route's bootstrap, kept from the sign-in check (host/dataverse-auth.js preflightAuth): the check sends its WhoAmI through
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

module.exports = { buildHostOf, engineInput, engineBootstrap, settleNet };
