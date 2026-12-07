'use strict';
// The model-apps engine: one entry point for every host (the CLI shims, the one-process dispatcher, a hosted service).
//
//   const engine = createEngine({ profile: 'hosting', environment, url, pluginVersion, rollout: { 'declared:forms': true, … } });
//   engine.describe()                         → what this host may do, under this profile, with these capabilities
//   await engine.run({ op, input }, { onWarning }) → { ok, op, result, warnings, error?, policyNotices? }
//
// A host hands the engine ONE capability object. Each member below is read once, by name, in this order, before createEngine returns;
// a member the engine does not name is never read. Absent is undefined or null:
//   profile            required: the name of a registered profile (below);
//   diagnostics        'safe' (the default) or 'full' — thrown text and causes as they are, for the `local` profile only;
//   rollout            the feature and rollout flags, copied and frozen;
//   sdk                the maker SDK's { SdkError, toSafeError };
//   url, pluginVersion the engine services (below): the URL service, and the version that is the `facts` service;
//   legacy, files, environment, external, browser, compiler, journal
//                      the scripts-side delegates and the capabilities (CAPABILITIES): an object or a function each;
//   tokens, redact     the token source and the token scrubber of credentialed runs;
//   inputs             the local host's LocalInputs (engine/support/local-inputs.js).
// The port members (legacy … redact) are taken through support/required-ports.js takePorts, each held whole: a member that is not a
// callable function or an object other than a list (a revoked Proxy, an array, a primitive) is one PORT_MISSING TypeError, thrown
// here, naming every such member.
// An operation is offered, and runs, only when the members it declares are present: a run that needs an absent one is refused by
// name — CAPABILITY_UNAVAILABLE with details.capability, SERVICE_UNAVAILABLE with details.service — before any effect, and before
// anything handed with the run (an option or input getter beyond the request's own snapshot) is read. What is taken is
// held by the engine, so no run reads the host's object again. A port's methods are pinned inside each run (bindings.js), only those
// the running operation calls: composing reads, and loads, nothing that an operation which never runs would need.
// The delegates are a member like any other here, under `local` too: an operation that declares legacy members is neither offered
// nor run without `legacy`. No registered operation declares one now; app.plan runs in the engine over the build's `files` port
// (contract/app-plan-ports.js), so without `files` it is neither offered nor run.
// Two consequences of that order, both intended:
//   - an ACCESSOR inside a request's input is INVALID_INPUT at admission, before the capability gate: the input's shape is checked
//     first, from its own descriptors, so the getter never runs (a request is plain data);
//   - a capability member whose GETTER throws while the object is taken propagates the host's own error, as it is — the provider's
//     fault, not a typed refusal listing every bad member — and a capability's METHOD is bound lazily, at the first run that calls
//     it (bindings.js), so a method that is missing or throws is that run's answer, not createEngine's.
// A raw Dataverse request (`dataverse.request`) is on when the host hands `environment` — its `origin()` and its
// `request(request, { tokens })` — and the `url` service; there is no separate `http` or `dataverse` member. Its `hosting` cell is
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
// deterministic, synchronous, bounded, and free of caller state and I/O — the engine cannot check that, and relies on it.
// The URL verdict is the same on every host except where conformant parsers legitimately differ. The engine settles one such class
// itself (an ACE `xn--` label that does not decode is refused, engine/contract/punycode-label.js), but not whether a label that
// decodes is valid IDNA: that depends on the parser's Unicode tables, so for local runs the verdict is Node's, as it always was. A host
// with another parser must reproduce engine/support/url-facts.corpus.json, or the engine must bring its own parser, before any
// operation that judges URLs is routed to it.
//
// `profile` is the NAME of a registered profile (engine/profiles/index.js: `local` or `hosting`), and nothing else: a profile is
// the policy of an execution and state-trust boundary, so a host chooses which boundary it is, and cannot hand in cells of its
// own. The engine itself is built in create-with-profile.js, which documents the rules engine code keeps and the run order.

const { createEngineWithProfile, CAPABILITIES } = require('./create-with-profile.js');
const { LEGACY, BY_PRESENCE } = require('./policy.js');
const { CODES } = require('./errors.js');
const PROFILES = require('./profiles/index.js');

// The capability object's port members, in the order they are read: the delegates, the capabilities, then the credential ports.
const PORT_MEMBERS = Object.freeze([LEGACY, ...CAPABILITIES, 'tokens', 'redact']);
const CREDENTIALS = Object.freeze(['tokens', 'redact']);
const absent = (value) => value === undefined || value === null;

function profileNamed(requested) {
  if (typeof requested !== 'string' || !Object.prototype.hasOwnProperty.call(PROFILES, requested)) {
    throw new TypeError(`createEngine: unknown profile ${JSON.stringify(typeof requested === 'object' && requested !== null ? '(an object)' : requested)} — pass the name of a registered profile (known: ${Object.keys(PROFILES).join(', ')})`);
  }
  return PROFILES[requested];
}

// The one object, taken: every member read once, here, by name. The holder the runs read their ports from is the engine's own frozen
// object, and the capability names are the members present — one source, so the names and the ports cannot disagree. The port
// members go through the one port check (support/required-ports.js takePorts, each HELD whole): a revoked Proxy, a list or a
// primitive is a PORT_MISSING naming every such member, here, rather than a failure inside a run. The check is loaded only for a
// host that hands a port, so an engine composed for the views alone loads no more than it did.
function takeCapabilities(host) {
  const member = (name) => (host !== null && typeof host === 'object' ? host[name] : undefined);
  const present = (name) => { const value = member(name); return absent(value) ? undefined : value; };
  const profile = profileNamed(member('profile'));
  const diagnostics = present('diagnostics');
  const rollout = member('rollout');
  const sdk = present('sdk');
  const url = member('url');
  const pluginVersion = member('pluginVersion');
  const given = {};
  for (const name of PORT_MEMBERS) {
    const port = member(name);
    if (!absent(port)) given[name] = port;
  }
  const names = Object.keys(given);
  const ports = names.length === 0 ? Object.freeze({}) : (() => {
    const { takePorts, HELD } = require('./support/required-ports.js');
    return takePorts('createEngine', given, Object.fromEntries(names.map((name) => [name, HELD])));
  })();
  const ownedInputs = present('inputs');
  const capabilities = names.filter((name) => !CREDENTIALS.includes(name));
  const services = { ...(absent(url) ? {} : { url }), ...(pluginVersion === undefined ? {} : { facts: { pluginVersion } }) };
  return { ports, profile, options: { diagnostics, rollout, sdk, capabilities, services, ownedInputs, [BY_PRESENCE]: true } };
}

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
    return createEngineWithProfile(taken.ports, taken.profile, taken.options);
  }
  const profile = profileNamed(legacyOptions && legacyOptions.profile);
  const { profile: named, ...rest } = legacyOptions;
  return createEngineWithProfile(host, profile, rest);
}

module.exports = { createEngine, CAPABILITIES, CODES, PROFILES };
