'use strict';
// The model-apps engine: one entry point for every host (the CLI shims, the one-process dispatcher, a hosted service).
//
//   const engine = createEngine({ profile: 'hosting', environment, url, pluginVersion, rollout: { 'declared:forms': true, ... } });
//   engine.describe()                         -> what this host may do, under this profile, with these capabilities
//   await engine.run({ op, input }, { onWarning }) -> { ok, op, result, warnings, error?, policyNotices? }
//
// A host hands the engine ONE capability object. Each member below is read once, by name, in this order, before createEngine returns;
// a member the engine does not name is never read. Absent is undefined or null:
//   profile            required: the name of a registered profile (below);
//   diagnostics        'safe' (the default) or 'full' - thrown text and causes as they are, for the `local` profile only;
//   rollout            the feature and rollout flags, copied and frozen;
//   sdk                the maker SDK's { SdkError, toSafeError };
//   url, pluginVersion the engine services (below): the URL service, and the version that is the `facts` service;
//   legacy, files, environment, external, browser, compiler, journal
//                      the scripts-side delegates and the capabilities (CAPABILITIES): an object or a function each;
//   tokens, redact     the token source of credentialed runs, and the host's own redactor (a function, without effects) of what
//                      any run hands back or tells: taken as the engine is made, asked in addition to the engine's rule, never
//                      in its place, so a host may hand none (redaction.js);
//   inputs             the local host's LocalInputs (engine/support/local-inputs.js).
// The port members (legacy ... redact) are taken through support/required-ports.js takePorts, each held whole: a member that is not a
// callable function or an object other than a list (a revoked Proxy, an array, a primitive) is one PORT_MISSING TypeError, thrown
// here, naming every such member.
// An operation is offered, and runs, only when the members it declares are present: a run that needs an absent one is refused by
// name - CAPABILITY_UNAVAILABLE with details.capability, SERVICE_UNAVAILABLE with details.service - before any effect, and before
// anything handed with the run (an option or input getter beyond the request's own snapshot) is read. What is taken is
// held by the engine, so no run reads the host's object again. A port's methods are pinned inside each run (bindings.js), only those
// the running operation calls: composing reads, and loads, nothing that an operation which never runs would need.
// The delegates are a member like any other here, under `local` too: an operation that declares legacy members is neither offered
// nor run without `legacy`. No registered operation declares one now; app.plan runs in the engine over the build's `files` port
// (contract/app-plan-ports.js), so without `files` it is neither offered nor run.
// Two consequences of that order, both intended:
//   - an ACCESSOR inside a request's input is INVALID_INPUT at admission, before the capability gate: the input's shape is checked
//     first, from its own descriptors, so the getter never runs (a request is plain data);
//   - a capability member whose GETTER throws while the object is taken propagates the host's own error, as it is - the provider's
//     fault, not a typed refusal listing every bad member - and a capability's METHOD is bound lazily, at the first run that calls
//     it (bindings.js), so a method that is missing or throws is that run's answer, not createEngine's.
// A raw Dataverse request (`dataverse.request`) is on when the host hands `environment` - its `origin()` and its
// `request(request, { tokens })` - and the `url` service; there is no separate `http` or `dataverse` member. Its `hosting` cell is
// `off`: it sends any method a caller names, so a hosted call is refused NOT_ENABLED_IN_PROFILE by that cell before any port is read.
//
// The two-argument form `createEngine(ports, { profile, capabilities, rollout, diagnostics, sdk, services, ownedInputs })` is the
// earlier call, adapted here, at the boundary, to the same composition: `capabilities` names the ports the host supplies (inert
// metadata, so the engine never looks a capability up on them), and its ports are read inside each run, as its pins require. Which
// form a call is depends on how many arguments it was given: any second argument, `undefined` too, makes it the earlier pair.
//
// The ENGINE SERVICES (services.js; `services` in the two-argument form) are given once and shared by every run: `url`, a URL port
// ({ parse(text) } answering WHATWG facts, engine/ports/url.js), and `facts: { pluginVersion }`, the running plugin's version.
// An operation that needs one the host did not give is refused by name (SERVICE_UNAVAILABLE) and not offered by describe(); one that
// needs none (spec.render's app and doc views) runs without them. A misshapen service, or a version the contract would not compare,
// throws at construction.
// What pinning a service guarantees is METHOD IDENTITY, not behaviour: the `parse` checked at construction is the one every run
// calls, and each answer is checked to be consistent facts, but whether the answers are right is the host's. Its parser must be
// deterministic, synchronous, bounded, and free of caller state and I/O - the engine cannot check that, and relies on it.
// The URL verdict is the same on every host except where conformant parsers legitimately differ. The engine settles one such class
// itself (an ACE `xn--` label that does not decode is refused, engine/contract/punycode-label.js), but not whether a label that
// decodes is valid IDNA: that depends on the parser's Unicode tables, so for local runs the verdict is Node's, as it always was. A host
// with another parser must reproduce engine/support/url-facts.corpus.json. A host with NO parser (a bare V8 isolate has no URL global)
// hands the engine's own: `createEngineUrl()` answers a url port over support/url-parse.js, which answers http and https URLs as
// Node does and refuses (SUPPORT_URL_OUTSIDE_GRAMMAR) the classes on which conformant parsers differ - IDNA, IPv6, other schemes.
// It is loaded only when asked for, so a host that brings its own parser (the command line brings Node's) never loads it.
// A native run's SDK connection is handed the SDK's four host functions made from this host's ports (transport/sdk-host.js: the URL
// parser, randomUUID, now and sleep), so the SDK reads no global for them; they are loaded when a native run opens, through EMBEDDING
// below. The command line does not come through this entry (scripts/host/engine-node-core.js makes its engine with the internal
// factory) and keeps the SDK's own functions: its recorded runs hold the GUIDs the SDK's own randomUUID draws. Its apply's two build
// bases and its page backend opt in to the digest alone (transport/sdk-facade.js `hostHash`, over transport/sdk-host-digest.js).
//
// `profile` is the NAME of a registered profile (engine/profiles/index.js: `local` or `hosting`), and nothing else: a profile is
// the policy of an execution and state-trust boundary, so a host chooses which boundary it is, and cannot hand in cells of its
// own. The engine itself is built in create-with-profile.js, which documents the rules engine code keeps and the run order.

const { createEngineWithProfile, CAPABILITIES, checkedOperation: checkedDescriptor } = require('./create-with-profile.js');
const { CODES } = require('./errors.js');
const PROFILES = require('./profiles/index.js');
const { takeCapabilities, profileNamed } = require('./capability-object.js');

// What this entry hands the internal factory beside a host's capability object (create-with-profile.js `internal`): the SDK host
// adapter, loaded only once a native run opens; the early check of an authoring operation, loaded only under a profile that refuses
// part of an App Spec; the operations a hosted engine runs from a file of their own; the reads of its sample-data plan, loaded once
// that plan runs; and the words and places of its findings, loaded at the first run of a hosted engine. The command line does not come through here, so it can load none of them. No `redaction`: an embedding host's runs are read by the engine's own rule.
const EMBEDDING = Object.freeze({ sdkHost: (views) => require('./transport/sdk-host.js').sdkHostFunctions(views), earlyCheck: () => require('./contract/unsupported-items.js'), hosted: () => require('./hosted-operations.js'), planReads: () => require('./transport/data-plan-reads.js'), findings: () => require('./contract/finding-rules.js') });

/**
 * @param {object} host - the capability object (above); in the two-argument form, the ports
 * @param {{ profile: string, capabilities?: string[], rollout?: Record<string, boolean>, diagnostics?: 'safe'|'full', sdk?: object,
 *   services?: { url?: { parse: (text: string) => object }, facts?: { pluginVersion?: string|null } } }} [legacyOptions] - the
 *   two-argument form's options
 */
function createEngine(host, legacyOptions) {
  // The form is the number of arguments given, never a value: a call with a second argument, even `undefined`, is the earlier pair.
  if (arguments.length < 2) {
    const taken = takeCapabilities(host);
    return createEngineWithProfile(taken.ports, taken.profile, taken.options, EMBEDDING);
  }
  const profile = profileNamed(legacyOptions && legacyOptions.profile);
  const { profile: named, ...rest } = legacyOptions;
  return createEngineWithProfile(host, profile, rest, EMBEDDING);
}

/**
 * The engine's own URL parser as a `url` port ({ parse(text, base?) }, engine/ports/url.js), for a host with none of its own.
 * @returns {Readonly<{ parse(text: string, base?: string): object | null }>}
 */
function createEngineUrl() {
  // Required here, not at the top: a host that brings its own parser never loads this one.
  return require('./support/url-parse.js').createEngineUrl();
}

/**
 * A host's preflight for a batch: it names several operations before it runs any, and each is checked before the first runs.
 * `true` once the operation's DESCRIPTOR loaded and passed the full check (create-with-profile.js checkedOperation, the registry's
 * lookup) - no registry object is returned on success, as a host that held one could change what a later run reads; `undefined` for
 * an id that is not registered (an inherited name such as `constructor` too). It confirms the descriptor only: not that the profile or
 * the host's capabilities authorize the operation, that its implementation loads, or that a run of it would succeed. A descriptor that
 * cannot be loaded, or is defective, throws the original error, synchronously: like composition, this is outside a run, so a run's
 * rule for its answers (redaction.js finish) does not apply.
 * @param {string} id
 * @returns {true | undefined}
 */
function checkedOperation(id) {
  // A host does not say its profile here, so an operation a hosted engine runs from a file of its own has both checked.
  return checkedDescriptor(id) && checkedDescriptor(id, EMBEDDING.hosted()) ? true : undefined;
}

module.exports = { createEngine, createEngineUrl, CAPABILITIES, CODES, PROFILES, checkedOperation };
