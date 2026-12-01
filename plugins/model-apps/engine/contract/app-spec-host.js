'use strict';
// The App Spec contract (./app-spec.js) with the two facts it cannot know by itself handed in by the host that runs it: this
// plugin's own version and a URL parser. hostAppSpec answers what scripts/lib/app-spec.js exported beside the contract, with the
// same names and the same answers, so the Node binding there is hostAppSpec over Node's answers, and a host without Node hands its own.
//
// It is not part of ./app-spec.js: the library binding spreads that module's exports, and every key added there would be a new
// export of the binding.
const contract = require('./app-spec.js');
const { requiredPort } = require('../support/required-port.js');

/**
 * @param {{ readPluginVersion: () => string|null, parseUrl: (text: string) => object }} ports
 *   readPluginVersion  this plugin's own manifest version: a string, or null when no manifest holds one. Read once per host, on the
 *                      first question that needs it (a spec that declares no minimum never asks).
 *   parseUrl           the WHATWG URL parser (text -> URL; throws on a text that is no URL), as the contract's URL rules take it.
 */
function hostAppSpec(ports) {
  // Both ports are checked when the host is made, before the manifest is read: without parseUrl the contract's URL rules would
  // answer every URL "unsafe" (isSafeHttpUrl false) — a missing port read as a refused URL — and without readPluginVersion a spec
  // with a minimum would fail only when first validated.
  const { readPluginVersion: readPort, parseUrl: parsePort } = ports || {};
  const readPluginVersion = requiredPort('hostAppSpec', 'readPluginVersion', readPort);
  const parseUrl = requiredPort('hostAppSpec', 'parseUrl', parsePort);

  // The plugin's own version, for the `minimumPluginVersion` capability gate.
  //
  // Cached, and NULL when the manifest cannot be read. The contract decides what that means, and it is
  // not "satisfied": `validateAppSpec` REJECTS a spec that declares a minimum when the version is
  // unknown, because "we could not read our own version" must not wave an incompatible install
  // through to the write path. A spec that declares NO minimum never consults this at all (the fact
  // below is a getter, read only then), so an unreadable manifest cannot break an existing spec.
  let cachedPluginVersion;
  function pluginVersion() {
    if (cachedPluginVersion !== undefined) return cachedPluginVersion;
    // Cached only once the port has answered: a port that throws leaves nothing cached, so the next question asks it again rather
    // than reading a stale null. (The Node binding's read catches every failure itself and answers null, so it never throws.)
    const version = readPluginVersion();
    cachedPluginVersion = typeof version === 'string' ? version : null;
    return cachedPluginVersion;
  }

  // The version as the engine may be handed it: this plugin's own when the contract reads it as a version, else NULL — unknown, as
  // when the manifest cannot be read. A readable manifest whose version is empty or not a version ("not-a-version") is no version the
  // engine could compare (createEngine refuses it as a construction error, engine/services.js), so a host that hands it on must treat it
  // as unknown or hand on comparablePluginVersion; pluginVersion itself keeps the value, because the command line's own validation words
  // its refusal with it.
  function usablePluginVersion() {
    const version = pluginVersion();
    return contract.isPluginVersion(version) ? version : null;
  }

  // The version as the contract's own floor check compares this plugin's (compareVersions: the digits before any '-'/'+', each dotted
  // part read by parseInt, a part that is no number read as 0), in a form the engine takes: '9oops' compares as 9 and 'not-a-version' as
  // 0, so the engine is handed '9' and '0' and judges a `minimumPluginVersion` exactly as validateAppSpec does with the value as it
  // stands. NULL only when the contract would say the version could not be read (no manifest, no version in it, or an empty one).
  // Each part is handed on as the DIGITS parseInt reads (after the whitespace it skips), never as the Number it makes: a Number's text
  // is no version once the digits are too many ('1000000000000000000000oops' reads as 1e21, written '1e+21'; 310 digits read as
  // Infinity), and the engine refuses such a version when it is built. The digits are read back by the same parseInt, so the engine
  // compares the very Numbers validateAppSpec compares (1e21, Infinity) and reaches the same verdict.
  const PARSE_INT_DIGITS = /^\s*(\d+)/;
  function comparablePluginVersion() {
    const version = pluginVersion();
    if (contract.isPluginVersion(version)) return version;
    if (typeof version !== 'string' || version === '') return null;
    return version.split(/[-+]/)[0].split('.').map((part) => {
      const digits = PARSE_INT_DIGITS.exec(part);
      return digits ? digits[1] : '0';
    }).join('.');
  }

  // The version a Node host hands the engine for this plugin's own: comparablePluginVersion, or — when that is unknown — '0'. A spec that
  // declares a minimum is then refused exactly when validateAppSpec refuses it with the version as it stands (an unknown version meets no
  // minimum, and '0' meets none above 0.0.0: every floor the download writes is 2.13.0 or more), and its refusal is put back in that
  // version's own words by ownVersionWords. The engine takes no unknown version: without one it has no 'facts' service at all, and an
  // operation that validates a spec would refuse to run before reading anything. The stand-in fails closed: '0' is below every real floor
  // (0.0.1 and up), so an unreadable manifest passes only a degenerate "0.0.0" floor, which no version can fail.
  const UNKNOWN_AS_COMPARED = '0';
  function enginePluginVersion() {
    return comparablePluginVersion() || UNKNOWN_AS_COMPARED;
  }

  // The engine's refusals of a spec's minimum, made with enginePluginVersion, in the words validateAppSpec gives them with this plugin's
  // version as it stands, e.g. "… but the running plugin is 0. …" → "… but this plugin's own manifest version could not be read, …"
  // (unreadable or empty) or "… but the running plugin is not-a-version. …". Every other error is kept as it is, in its place.
  const FLOOR_REFUSAL = /^this spec requires model-apps (\S+) or newer, but the running plugin is (\S+?)\. /;
  function ownVersionWords(errors) {
    const handed = enginePluginVersion();
    if (!Array.isArray(errors) || pluginVersion() === handed) return errors;
    return errors.map((error) => {
      const refused = typeof error === 'string' && FLOOR_REFUSAL.exec(error);
      if (!refused || refused[2] !== handed) return error;
      const lead = `this spec requires model-apps ${refused[1]} or newer, but `;
      const own = validateAppSpec({ minimumPluginVersion: refused[1] }, { profile: 'structural' }).errors.find((text) => text.startsWith(lead));
      return own || error;
    });
  }

  const facts = Object.freeze({
    get pluginVersion() { return pluginVersion(); },
    parseUrl,
  });

  function validateAppSpec(spec, opts) {
    return contract.validateAppSpec(spec, opts, facts);
  }

  return {
    validateAppSpec,
    pluginVersion,
    usablePluginVersion,
    comparablePluginVersion,
    enginePluginVersion,
    ownVersionWords,
    facts,
    isSafeHttpUrl: (u) => contract.isSafeHttpUrl(u, parseUrl),
  };
}

module.exports = { hostAppSpec };
