'use strict';
// The pages AFTER a first page a caller read itself. A few readers read a collection's first page with one `get` and judge that
// answer their own way (verify's role associations, engine/features/app/app-roles.js appRoleIdsFor; the download's typed-column
// projections, engine/features/tables/download-column-options.js). They kept that page alone, so a row the service put on a later
// page — behind `@odata.nextLink` — was read as missing. laterPages reads the rest, and KEEPS what it read: a later page it cannot
// read (a link it will not follow, a page that repeats, a refusal, a connection cut after the client's own retries, a page that is
// no list, too many pages) ends the read with every row read so far and a reason the list is incomplete — never an error that would
// throw the rows already read away, and never a shorter list passed off as whole. Each caller says what an incomplete list means for
// it (a WARNING in a download; verify accepts a role it saw and says it could not read the rest of the list for one it did not).
// A first page that answers no link reads exactly as before: nothing more is sent.
//
// A link is response-controlled, and the engine signs every request it sends, so every link must name the collection the first page
// was read from, under the same Web API root — the exact origin and `/api/data/v9.N`, then the same path segments; only the query
// differs (the service's `$skiptoken`) — by the lexical rule the read-only session judges a continuation by
// (engine/support/continuation-link.js sameCollection). That and a repeat are checked here BEFORE anything is sent, whichever client
// follows it: the SDK's own getAbsolute only checks the origin, and a session's chain (transport/continuation-chain.js) refuses a link
// it did not issue by faulting the whole session. The first page's own URL counts as seen, so a link back to it is a repeat. A session's
// chain also answers its read policy's rules for a URL (refusalOf), asked here too, so a link the session would refuse is never sent.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api#page-results
const { collectionOf, sameCollection } = require('../support/continuation-link.js');
const { diagnosticText } = require('../contract/token-shapes.js');

// How many pages one read may take, the first included — the limit the theme read's pager has (engine/gates/theme-read.js MAX_PAGES).
// At the service's default of 5,000 rows a page that is far beyond any app's role list or a table's columns; it is here so a service
// that answered a new link on every page could not keep a read going for ever.
const MAX_PAGES = 40;

const reasonOf = (error) => diagnosticText((error && error.message) || error || 'read failed').slice(0, 200);

// The first page's URL and the origin it is under: `https://contoso.crm.dynamics.com/api/data/v9.0/<path>` ->
// { origin: 'https://contoso.crm.dynamics.com', url } (the origin is the URL up to the first '/' after `//`; collectionOf then requires
// the API root right after it). Null when the reader builds no URL (a fake without apiUrl) or one under no API root: then no link is
// followed, rather than one that cannot be placed.
function firstPageOf(reader, path) {
  if (typeof reader.apiUrl !== 'function') return null;
  let url;
  try { url = reader.apiUrl(path); } catch { return null; }
  const host = typeof url === 'string' ? url.indexOf('//') : -1;
  const at = host > 0 ? url.indexOf('/', host + 2) : -1;
  if (at < 0) return null;
  const origin = url.slice(0, at);
  return collectionOf(url, origin) ? { origin, url } : null;
}

/**
 * The rows of the pages after the first, and whether they are all of them: `{ rows, incomplete }`, `incomplete` null when the read
 * reached a page with no `@odata.nextLink`, otherwise why it stopped (`<label>: <reason>`). `rows` holds every row of every later page
 * that was read, whether or not the read reached the end. `reader` is the one the first page was read with (a read-only session's
 * `chain()` when it offers one, so every page is one logical call); a chain's `release()` is called when the read stops early, as a
 * pager that says it stopped (transport/read-only-session.js). Never throws for a page it could not read.
 * @param {{ get: Function, getAbsolute?: Function, apiUrl?: Function, release?: Function, refusalOf?: Function }} reader
 * @param {string} path the first page's path below the API root, as it was read
 * @param {*} firstBody the first page's answer body
 * @param {string} label what is being read, for a message
 * @returns {Promise<{ rows: any[], incomplete: string | null }>}
 */
async function laterPages(reader, path, firstBody, label) {
  const rows = [];
  const body = firstBody && typeof firstBody === 'object' ? firstBody : {};
  let next = body['@odata.nextLink'];
  if (next === undefined) return { rows, incomplete: null };
  const stop = (why) => {
    if (typeof reader.release === 'function') reader.release();
    return { rows, incomplete: `${label}: ${why}` };
  };
  if (typeof next !== 'string' || !next) return stop('malformed @odata.nextLink');
  const first = firstPageOf(reader, path);
  if (!first) return stop('no Web API root to follow @odata.nextLink within');
  const seen = new Set([first.url]);
  const root = collectionOf(first.url, first.origin).root;
  for (let page = 2; ; page += 1) {
    if (typeof next !== 'string' || !next) return stop('malformed @odata.nextLink');
    // The continuation the platform gives is ABSOLUTE and on the same origin:
    //   "@odata.nextLink": "https://contoso.crm.dynamics.com/api/data/v9.0/appmodules(<id>)/appmoduleroles_association?$select=roleid&$skiptoken=..."
    // sent as it is (getAbsolute: the SDK client's `get` would put the API root in front of it). A relative one is sent as `get`
    // resolves it, below the reader's root, and judged as that URL.
    const absolute = /^https?:/i.test(next);
    let url;
    try { url = absolute ? next : reader.apiUrl(next); } catch { url = null; }
    const parts = collectionOf(url, first.origin);
    if (!parts || parts.root !== root) return stop('@odata.nextLink is outside the Web API root');
    if (!sameCollection(first.url, url, first.origin, () => false)) return stop('@odata.nextLink names another collection than the one it pages');
    if (seen.has(url)) return stop('repeated @odata.nextLink');
    if (page > MAX_PAGES) return stop(`needed more than ${MAX_PAGES} pages`);
    // A read-only session refuses a link its policy does not admit (a query option no read sends, such as `$count`; an encoded or
    // repeated option name; a character no read's URL carries) by faulting the whole session, which the rows already read could not
    // outlive. Its chain answers the same rules as a pure check (refusalOf), so such a link ends the read here, nothing sent.
    const refusal = typeof reader.refusalOf === 'function' ? reader.refusalOf(url) : null;
    if (refusal) return stop(diagnosticText(`@odata.nextLink is not a read this session sends (${refusal})`).slice(0, 200));
    seen.add(url);
    let response;
    try {
      response = absolute && typeof reader.getAbsolute === 'function' ? await reader.getAbsolute(next) : await reader.get(next);
    } catch (error) {
      return stop(reasonOf(error));
    }
    if (!response || response.status < 200 || response.status >= 300) {
      // The platform's own words, as the SDK reports its reads: { "error": { "code": "0x80040220", "message": "The user is not a member of the organization." } }
      const errorBody = response && response.body;
      const reason = errorBody && errorBody.error && typeof errorBody.error.message === 'string' ? `: ${errorBody.error.message}` : '';
      return stop(diagnosticText(`HTTP ${response && response.status}${reason}`).slice(0, 200));
    }
    const pageBody = response.body;
    if (!pageBody || !Array.isArray(pageBody.value)) return stop('no readable result set');
    rows.push(...pageBody.value);
    next = pageBody['@odata.nextLink'];
    if (next === undefined) return { rows, incomplete: null };
  }
}

// The reader a paged read reads every page with: a read-only session's declared chain when the client offers one (its pages are one
// logical call, and a next link is followed only as its own page issued it), otherwise the client itself.
function pagedReader(client) {
  return typeof client.chain === 'function' ? client.chain() : client;
}

module.exports = { laterPages, pagedReader, MAX_PAGES };
