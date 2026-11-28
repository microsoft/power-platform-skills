'use strict';
// The model-apps engine: one entry point for every host (the CLI shims, the one-process dispatcher, a hosted service).
//
//   const engine = createEngine(ports, { profile: 'local', capabilities: ['files'], rollout: { 'declared:forms': true, … }, diagnostics: 'safe' });
//   engine.describe()                         → what this host may do, under this profile, with these capabilities
//   await engine.run({ op, input }, { onWarning }) → { ok, op, result, warnings, error?, policyNotices? }
//
// `capabilities` names the optional capabilities among the ports (CAPABILITIES) the host supplies: inert metadata, so the engine never
// looks a capability up on the ports themselves. `diagnostics: 'full'` (thrown text and causes as they are) is for the `local` profile
// only; under any other profile every answer is a safe projection.
//
// `services` are the ENGINE SERVICES (services.js), given once and shared by every run: `url`, a URL port ({ parse(text) } answering
// WHATWG facts, engine/ports/url.js), and `facts: { pluginVersion }`, the running plugin's version. An operation that needs one the
// host did not give is refused by name (SERVICE_UNAVAILABLE) and not offered by describe(); one that needs none (spec.render's app
// and doc views) runs without them. A misshapen service, or a version the contract would not compare, throws at construction.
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
const { CODES } = require('./errors.js');
const PROFILES = require('./profiles/index.js');

/**
 * @param {object} ports
 * @param {{ profile: string, capabilities?: string[], rollout?: Record<string, boolean>, diagnostics?: 'safe'|'full', sdk?: object,
 *   services?: { url?: { parse: (text: string) => object }, facts?: { pluginVersion?: string|null } } }} options
 */
function createEngine(ports, options) {
  const requested = options && options.profile;
  if (typeof requested !== 'string' || !Object.prototype.hasOwnProperty.call(PROFILES, requested)) {
    throw new TypeError(`createEngine: unknown profile ${JSON.stringify(typeof requested === 'object' && requested !== null ? '(an object)' : requested)} — pass the name of a registered profile (known: ${Object.keys(PROFILES).join(', ')})`);
  }
  const { profile, ...rest } = options;
  return createEngineWithProfile(ports, PROFILES[requested], rest);
}

module.exports = { createEngine, CAPABILITIES, CODES, PROFILES };
