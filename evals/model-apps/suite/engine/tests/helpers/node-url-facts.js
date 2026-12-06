'use strict';
// Node's WHATWG URL (https://url.spec.whatwg.org/) wrapped to the engine's url-facts contract (engine/support/url-facts.js): the
// facts of the parsed URL as eleven strings, or null where `new URL` throws. It lives here, in the tests, because the engine may not
// use URL; a host gives the engine its own parse, and engine/support/url-facts.corpus.json is what that parse is checked against.

function nodeUrlFacts(text, base) {
  let url;
  try {
    url = base === undefined ? new URL(text) : new URL(text, base);
  } catch {
    return null;
  }
  return {
    href: url.href,
    origin: url.origin,
    protocol: url.protocol,
    username: url.username,
    password: url.password,
    host: url.host,
    hostname: url.hostname,
    port: url.port,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
  };
}

// The engine services a test host gives (engine/services.js), as the command line gives them: this parser and a plugin version.
const SERVICES = Object.freeze({ url: Object.freeze({ parse: nodeUrlFacts }), facts: Object.freeze({ pluginVersion: '2.25.0' }) });

module.exports = { nodeUrlFacts, SERVICES };
