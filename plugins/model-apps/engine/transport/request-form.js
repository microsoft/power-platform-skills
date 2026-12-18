'use strict';
// The form a request takes on the wire, from what a caller gave: its headers as Node's request client writes them, and its
// target without a fragment. Pure, with no port: the transport (legacy-request.js) makes each port call with them, and the gate
// (engine/gates/request-snapshot.js) holds a prepared port call to the request it decided by the same two readings, so both
// read a request one way.
//
// Node's request client (http.request) writes the headers of an options object by `setHeader` per own key: a name repeated in
// another case is ONE header (the last value, at the first name's position, with the last spelling), a list is that many
// lines of one name, an empty list is none, and a caller's Content-Length is replaced by the one Node frames the body with.
// See https://nodejs.org/api/http.html#requestsetheadername-value.

// The caller's headers as Node's request client writes them from the same object (above): [spelling, values] in the
// order the names first appear, Content-Length left out.
function requestHeaders(source) {
  const byName = new Map();
  for (const key of Object.keys(source || {})) {
    const value = source[key];
    byName.set(key.toLowerCase(), [key, Array.isArray(value) ? value.map(String) : [String(value)]]);
  }
  const headers = {};
  for (const [lower, [name, values]] of byName) {
    if (lower === 'content-length' || values.length === 0) continue;
    headers[name] = values.length === 1 ? values[0] : values;
  }
  return headers;
}

// The URL as a request is sent to it: without its fragment. A fragment never goes on the wire — makeRequest sent the parsed path
// and query, and Node's own request client does the same with a URL — while the port refuses a URL that carries one (it is not
// a request target). In the URL Standard the first '#' always starts the fragment, whatever follows it, so cutting there is the
// parser's own reading. See https://url.spec.whatwg.org/#url-parsing (fragment state) and
// https://www.rfc-editor.org/rfc/rfc9110#section-7.1 (the target is the path and query).
function requestTarget(url) {
  const hash = url.indexOf('#');
  return hash < 0 ? url : url.slice(0, hash);
}

module.exports = { requestHeaders, requestTarget };
