'use strict';
// The engine services: what an operation may need beyond its input and its ports, given ONCE by the host, at construction
// (createEngine's `services` option), and shared by every run of the instance. They carry no caller's state:
//   url   — the host's synchronous WHATWG URL parser (ports/url.js), for the App Spec contract's URL rules;
//   facts — facts about the running plugin: `pluginVersion`, which a spec's `minimumPluginVersion` is judged against;
//   utf8  — OPTIONAL, and never required or described: the host's own decoder, `decodeReplace(bytes)`, answering the text
//           engine/support/utf8.js decodes in its REPLACE mode (Buffer#toString('utf8')). The engine uses it where it decodes a
//           whole earlier spec (read/prior-snapshot.js): the runtime builds that text as one string, where the engine's own decoder
//           needs about twice its size while it builds it. A host without one is run exactly the same, decoded by the engine.
//
// An operation DECLARES the services it needs (`services`), and those an input adds (`conditionalServices`: spec.render's form view
// validates the spec, its app and doc views do not). A run that needs a service the host did not give is refused at admission, by
// name (SERVICE_UNAVAILABLE), before anything is dispatched. It is not run with the service missing: the contract would then answer
// ordinary spec findings ("must be an http(s) URL", "the manifest version could not be read"), telling the caller its spec is wrong
// when it is the host that cannot judge it.
//
// What pinning a service guarantees is method identity, not behaviour: the `parse` checked at construction is the one every run
// calls, and each answer is checked against the facts support/url-facts.js defines. That the answers are right is the host's: its
// parser must be deterministic, synchronous, bounded, and free of caller state and I/O.

const { CODES, engineError } = require('./errors.js');
const { isPluginVersion } = require('./contract/app-spec.js');
const { takeUrl, contractParse } = require('./ports/url.js');

const SERVICES = Object.freeze(['url', 'facts']);

/**
 * Read the `services` option once: the parser through the port taker, which keeps the one `parse` it checked, and the version as the
 * string it is — so a host that changes its objects afterwards changes nothing this engine answers. A service that is given but
 * misshapen is the host's programming error, thrown here (as a bad option is) rather than found on a run. A version of null or
 * undefined is a version the host could not read: the `facts` service is then absent, never a version the contract compares.
 * @returns {Readonly<{ available: ReadonlyArray<string>, facts: Readonly<{ pluginVersion: string|null, parseUrl?: Function }> }>}
 */
function readServices(services) {
  if (services === undefined) return Object.freeze({ available: Object.freeze([]), facts: Object.freeze({ pluginVersion: null, parseUrl: undefined, decodeReplace: undefined }) });
  if (!services || typeof services !== 'object') throw new TypeError('createEngine: services must be an object ({ url, facts, utf8? })');
  const { url, facts, utf8 } = services;
  let parseUrl;
  if (url !== undefined) {
    const taken = takeUrl(url);
    if (taken.problems.length) throw new TypeError(`createEngine: services.url must be a URL port with a parse method (${taken.problems.map((p) => p.code).join(', ')})`);
    parseUrl = contractParse(taken.port);
  }
  let pluginVersion = null;
  if (facts !== undefined) {
    if (!facts || typeof facts !== 'object') throw new TypeError('createEngine: services.facts must be an object');
    const version = facts.pluginVersion;
    // The contract's own rule for a version (app-spec.js isPluginVersion), so a version it would compare oddly ('3oops') is refused
    // here rather than judged against a spec's minimum.
    if (version !== undefined && version !== null && !isPluginVersion(version)) {
      throw new TypeError('createEngine: services.facts.pluginVersion must be a plugin version (digits and dots, an optional -/+ suffix)');
    }
    pluginVersion = typeof version === 'string' ? version : null;
  }
  const decodeReplace = utf8 === undefined ? undefined : takeDecoder(utf8);
  const available = SERVICES.filter((name) => (name === 'url' ? parseUrl !== undefined : pluginVersion !== null));
  return Object.freeze({ available: Object.freeze(available), facts: Object.freeze({ pluginVersion, parseUrl, decodeReplace }) });
}

// The `utf8` service's one method, read once and bound as the url port's `parse` is, so a host that replaces it afterwards changes
// nothing; an answer that is not a string is the host's defect, thrown where the text is asked for.
function takeDecoder(utf8) {
  const method = utf8 && typeof utf8 === 'object' ? utf8.decodeReplace : undefined;
  if (typeof method !== 'function') throw new TypeError('createEngine: services.utf8 must be an object with a decodeReplace(bytes) method');
  return (bytes) => {
    const text = Reflect.apply(method, utf8, [bytes]);
    if (typeof text !== 'string') throw new TypeError('the utf8 service answered a decode that is not a string');
    return text;
  };
}

const declared = (op) => op.services.length > 0 || op.conditionalServices.length > 0;

/** The services an admitted input needs: the operation's own, then each input-dependent one whose condition holds. */
function requiredServices(op, input) {
  const all = [...op.services, ...op.conditionalServices.filter((c) => c.applies(input)).flatMap((c) => c.services)];
  return SERVICES.filter((name) => all.includes(name));
}

/** The refusal for the first service `input` needs that is not in `available`, or null. */
function serviceRefusal(op, input, available) {
  const missing = requiredServices(op, input).find((name) => !available.includes(name));
  if (missing === undefined) return null;
  return engineError(CODES.SERVICE_UNAVAILABLE, serviceMessage(op.id, missing), { details: { operation: op.id, service: missing } });
}

const serviceMessage = (opId, service) => `operation '${opId}' needs the '${service}' engine service, which this host did not supply`;

/**
 * For describe(): whether the operation is offered at all (its own services are given), and the input-dependent services it lacks,
 * listed only when one is missing — so a host with every service is described as before services were declared.
 */
function describeServices(op, available) {
  if (!op.services.every((name) => available.includes(name))) return null;
  const missingServices = op.conditionalServices.flatMap(({ services, when }) => SERVICES.filter((name) => services.includes(name) && !available.includes(name))
    .map((service) => ({ service, when })));
  return missingServices.length ? { missingServices } : {};
}

/** Load-time check of the registry's declarations: a service an operation names must be one the engine knows. */
function assertServiceDeclarations(operations) {
  for (const op of operations) {
    const named = [...op.services, ...op.conditionalServices.flatMap((c) => c.services)];
    const unknown = named.filter((name) => !SERVICES.includes(name));
    if (unknown.length) throw new TypeError(`operation '${op.id}': unknown engine service(s) ${unknown.join(', ')} (known: ${SERVICES.join(', ')})`);
  }
}

module.exports = { SERVICES, readServices, requiredServices, serviceRefusal, serviceMessage, describeServices, declared, assertServiceDeclarations };
