'use strict';
// The capability object a host hands the engine, taken: every member read once, by name (engine/index.js says what each is). Its own
// module so that the two composers of an engine read a host's object the same way: the public entry (index.js createEngine), and
// the command line's host (scripts/host/engine-node-core.js), which makes its engine through the internal factory.

const { CAPABILITIES } = require('./create-with-profile.js');
const { LEGACY, BY_PRESENCE } = require('./policy.js');
const PROFILES = require('./profiles/index.js');

// The capability object's port members, in the order they are read: the delegates, the capabilities, then the credential ports.
const PORT_MEMBERS = Object.freeze([LEGACY, ...CAPABILITIES, 'tokens', 'redact']);
const CREDENTIALS = Object.freeze(['tokens', 'redact']);
const absent = (value) => value === undefined || value === null;

function profileNamed(requested) {
  if (typeof requested !== 'string' || !Object.prototype.hasOwnProperty.call(PROFILES, requested)) {
    throw new TypeError(`createEngine: unknown profile ${JSON.stringify(typeof requested === 'object' && requested !== null ? '(an object)' : requested)} \u2014 pass the name of a registered profile (known: ${Object.keys(PROFILES).join(', ')})`);
  }
  return PROFILES[requested];
}

// The one object, taken: every member read once, here, by name. The holder the runs read their ports from is the engine's own frozen
// object, and the capability names are the members present - one source, so the names and the ports cannot disagree. The port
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

module.exports = { takeCapabilities, profileNamed };
