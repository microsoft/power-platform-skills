'use strict';
// What the App Spec contract (engine/contract/) cannot know by itself and Node supplies: the facts a call passes in.
// The contract reads no file and touches no host global, so it runs unchanged where neither exists (a bare V8 context);
// these are Node's answers.

// The WHATWG URL parser (text -> URL; throws on a text that is no URL). The contract's URL rules (an iframe tile's or a sitemap
// subarea's http(s) URL, a page binding's dataset) are decided by the parser a browser uses, so it is passed in, not re-written.
// See: https://nodejs.org/api/url.html#the-whatwg-url-api
const parseUrl = (text) => new URL(text);

// The same parser as the engine's `url` port (engine/ports/url.js): the eleven facts engine/support/url-facts.js defines, or
// null where the URL Standard says parsing fails (where `new URL(text, base)` throws). Code here that makes an engine module with
// Node's answers (the HTTP client, sdk-http-client.js) passes it, since nothing under scripts/lib may require scripts/host/node;
// scripts/host/node/url.js is the host's own copy of the parse. Both answer engine/support/url-facts.corpus.json
// (scripts/tests/host-node-conformance.test.js), so they cannot drift apart.
function parseUrlFacts(text, base) {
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

module.exports = { parseUrl, parseUrlFacts };