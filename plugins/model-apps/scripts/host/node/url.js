'use strict';
// The `url` port for a Node host (engine/ports/url.js defines it): Node's WHATWG URL (https://url.spec.whatwg.org/), reduced to
// the eleven facts engine/support/url-facts.js defines, or null where the URL Standard says parsing fails. Conformance is
// engine/support/url-facts.corpus.json, which scripts/tests/host-node-conformance.test.js runs against this parse.

/**
 * @param {string} text
 * @param {string} [base]
 */
function parse(text, base) {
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

const createNodeUrl = () => Object.freeze({ parse });

module.exports = { createNodeUrl, parse };
