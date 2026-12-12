'use strict';
// The Dataverse environment origin and the Web API URL under it: pure checks of text, shared by authentication (host/dataverse-auth.js, which
// requests a token only for such an origin and builds every request URL with them) and every caller that validates an environment URL before
// anything is sent. They live in a module of their own, below authentication and the HTTP client layered over it, so neither has to be loaded
// for a check that sends nothing; host/dataverse-auth.js re-exports them for the callers that take them from there.
// The origin check is the engine's, engine/contract/dataverse-origin.js, re-exported here unchanged; the Web API URL check stays,
// because it reads the path with Node's URL parser.
const { dataverseOrigin, requireDataverseOrigin } = require('../../engine/contract/dataverse-origin.js');

// Every path handed to `dataverseRequest` must stay under this root. `dataverse-request.js` is an
// escape hatch an agent drives with free text, so a path such as "../../../XRMServices/..." must not
// reach another endpoint with the user's token. The origin cannot move: the validated origin is
// followed by `/api/...`, so everything the caller adds is path, query or fragment (an absolute URL
// passed as the path stays text under the root). The path can move, in two places:
//   1. The client. `makeRequest` sends the WHATWG-parsed `pathname`, and the parser resolves `.` and
//      `..` segments, their percent-encoded spellings (`%2e%2e`, `.%2E`) and, for https, `\` as `/`.
//      See https://url.spec.whatwg.org/#double-dot-path-segment
//   2. The server. Measured on a live environment: Dataverse decodes `%2F` and `%5C` (either case)
//      into separators once, then resolves dot segments again:
//        "..%2Fv9.0%2FWhoAmI"  -> served /api/data/v9.0/WhoAmI (200)
//        "..%5Cv9.0%5CWhoAmI"  -> served /api/data/v9.0/WhoAmI (200)
//        "%252e%252e/..."        -> 404 (decoded once only)
//      `%u002f`, an overlong `%c0%af` and a fullwidth solidus were not read as separators, and a `..`
//      followed by `%00`, `%09`, `%20` or `;` was not read as `..` (400 or 404, never the parent).
// So both readings are checked. A leading slash stays allowed: Dataverse answers
// `/api/data/v9.2//WhoAmI` like `/api/data/v9.2/WhoAmI`. A query is not checked, because no
// endpoint resolves dot segments inside one.
const WEB_API_ROOT = '/api/data/v9.2/';

/**
 * The request URL for a path under the Dataverse Web API root; throws when the path, as the client
 * sends it or as the server then decodes it, would leave that root.
 * @param {string} origin - a value returned by requireDataverseOrigin
 * @param {string} apiPath - e.g. "EntityDefinitions(LogicalName='account')"
 * @returns {string} e.g. "https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions(LogicalName='account')"
 */
function webApiUrl(origin, apiPath) {
  if (typeof apiPath !== 'string') {
    throw new Error(`A Dataverse Web API path must be text (got ${apiPath === null ? 'null' : typeof apiPath}).`);
  }
  const url = `${origin}${WEB_API_ROOT}${apiPath}`;
  const sent = new URL(url);
  const served = new URL(origin + sent.pathname.replace(/%2f|%5c/gi, '/')).pathname;
  const escaped = !sent.pathname.startsWith(WEB_API_ROOT) ? sent.pathname
    : !served.startsWith(WEB_API_ROOT) ? served
      : null;
  if (escaped !== null) {
    throw new Error(
      `The path '${apiPath}' leaves the Dataverse Web API root ${WEB_API_ROOT} (it resolves to '${escaped}'). `
        + `Pass a path relative to that root, for example "EntityDefinitions(LogicalName='account')". `
        + "A '..' segment cannot step out of it, whether written plainly, percent-encoded (%2e%2e) or "
        + 'joined by an encoded slash (%2F, %5C).'
    );
  }
  return url;
}

/**
 * The path a request to `url` sends after the Web API root, or null when it is not under it: Node's URL parser resolves dot
 * segments (`%2e` spellings too) and keeps other escapes as written, and makeRequest sends that `pathname`. The raw request's send rule tells the exempt
 * AddSolutionComponent action by it (engine/transport/answer-evidence.js isExempt), so a spelling is read as it goes on the wire.
 * @param {string} url - e.g. "https://contoso.crm.dynamics.com/api/data/v9.2/accounts"
 * @returns {string|null} e.g. "accounts"
 */
function webApiRest(url) {
  const sent = new URL(url).pathname;
  return sent.startsWith(WEB_API_ROOT) ? sent.slice(WEB_API_ROOT.length) : null;
}

module.exports = { dataverseOrigin, requireDataverseOrigin, webApiUrl, webApiRest };
