'use strict';
// A collection read page by page. A few readers read a collection's first page with one `get` and judge that answer their own way
// (verify's role associations, engine/features/app/app-roles.js appRoleIdsFor; the download's typed-column projections,
// engine/features/tables/download-column-options.js). They kept that page alone, so a row the service put on a later page - behind
// `@odata.nextLink` - was read as missing. Each still reads and judges its first page itself; foldPages reads the rest, and KEEPS what
// it read: a later page it cannot read (a link it will not follow, a page that repeats, a refusal, a connection cut after the client's
// own retries, a page that is no list, too many pages) ends the read with every row folded so far and a reason the list is incomplete
// - never an error that would throw the rows already read away, and never a shorter list passed off as whole. Each caller says what an
// incomplete list means for it (a WARNING in a download; verify accepts a role it saw and says it could not read the rest of the list
// for one it did not). A first page that answers no link reads exactly as before: nothing more is sent.
//
// FOLDED, not gathered: each page is handed to the caller row by row and let go before the next one is asked for, so a read holds one
// page and what the caller kept of the pages before - not every row of every page. Holding a page is a matter of what is still
// reachable while the next request is out: the caller folds its first page (foldPage) and clears its own reference to the answer
// before it calls foldPages, and foldPages clears its reference to each later answer, folding the rows in foldPage's frame, before it
// sends the next request. Every page is read: a caller cannot stop early, since an unread page could hold a row that fails the read.
//
// The ORDER of requests is the gathering read's: one `await` per page, on the request itself, in the frame the gathering read awaited
// it in (the caller's for the first page, foldPages' for each later one), and nothing else awaited. A download reads several lists at
// once, and the turn a read sends its next request on decides which list's request goes first; a helper awaited per page would take a
// turn more and reorder the requests, although each list sent the same ones.
//
// A row the caller cannot fold (its `each` throws - a name that cannot be made a string, as JSON can answer one) does not end the
// read: deferredFold keeps the first such error, folds no row after it, and the read goes on to its last page. So a read that fails
// on a row sends the requests it sent when it gathered every page before it looked at one, and the caller throws the error
// (`failed`, `error`) where it threw it then.
//
// SHORTENED: a caller that keeps a few rows it can name (the download's authored columns, engine/features/tables/download-column-options.js)
// may give a read of its own that asks the service for those rows alone (`shorter`). It is asked only when the first page names a page
// after it, and only once that link has passed every check below, so a list of one page sends what it always sent and a link that would
// end the read ends it the same way. It answers true when it has folded every row the caller keeps: then the pages after the first are
// not read, and a session's chain is told that the link it was given is let go (`release`), as an issued page left unread is a fault
// otherwise (transport/continuation-chain.js). Any other answer means it folded nothing, and the read follows the link it was given as if
// nothing had been asked: what the shorter read could not have is reported only if the pages do not have it either. It reads through a
// reader of its own, so the link stays this chain's to follow.
//
// A link is response-controlled, and the engine signs every request it sends, so every link must name the collection the first page
// was read from, under the same Web API root - the exact origin and `/api/data/v9.N`, then the same path segments; only the query
// differs (the service's `$skiptoken`) - by the lexical rule the read-only session judges a continuation by
// (engine/support/continuation-link.js sameCollection). That and a repeat are checked here BEFORE anything is sent, whichever client
// follows it: the SDK's own getAbsolute only checks the origin, and a session's chain (transport/continuation-chain.js) refuses a link
// it did not issue by faulting the whole session. The first page's own URL counts as seen, so a link back to it is a repeat. A session's
// chain also answers its read policy's rules for a URL (refusalOf), asked here too, so a link the session would refuse is never sent.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api#page-results
const { collectionOf, sameCollection } = require('../support/continuation-link.js');
const { diagnosticText } = require('../contract/token-shapes.js');

// How many pages one read may take, the first included - the limit the theme read's pager has (engine/gates/theme-read.js MAX_PAGES).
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
 * Folds the rows of one page (`body.value`, a list the caller has checked) in the service's order, and answers the page's own
 * `@odata.nextLink` (undefined on the last page). Synchronous, and in a frame of its own, so nothing that walked the page outlives it.
 * @param {{ value: any[] }} body
 * @param {(row: any) => void} fold
 */
function foldPage(body, fold) {
  for (const row of body.value) fold(row);
  return body['@odata.nextLink'];
}

// The first page's `@odata.nextLink`, as the gathering read took it from a body that may be no object: undefined then.
function nextLinkOf(body) {
  return body && typeof body === 'object' ? body['@odata.nextLink'] : undefined;
}

/**
 * The fold a read of a whole list folds every row through: `each` is the caller's fold of one row. The first error `each` throws is
 * kept (`failed`, `error`), no row after it is folded, and the read goes on (see the header) for the caller to throw it once the last
 * page is read. `fold` itself never throws.
 * @param {(row: any) => void} each
 * @returns {{ fold: (row: any) => void, failed: boolean, error: any }}
 */
function deferredFold(each) {
  const folder = { fold: null, failed: false, error: undefined };
  folder.fold = (row) => {
    if (folder.failed) return;
    try {
      each(row);
    } catch (error) {
      folder.failed = true;
      folder.error = error;
    }
  };
  return folder;
}

/**
 * Folds the rows of the pages after the first, in the service's order, from the first page's link, and answers whether they were all
 * of them: null when the read reached a page with no `@odata.nextLink`, otherwise why it stopped (`<label>: <reason>`). Every row of
 * every later page read was handed to `fold` either way. `link` is the first page's `@odata.nextLink` (undefined: there is none), and
 * `reader` the one the first page was read with (a read-only session's `chain()` when it offers one, so every page is one logical
 * call); a chain's `release()` is called when the read stops with a link unread, as a pager that says it stopped
 * (transport/read-only-session.js). Never throws for a page it could not read; an error `fold` throws is the caller's.
 * @param {{ get: Function, getAbsolute?: Function, apiUrl?: Function, release?: Function, refusalOf?: Function }} reader
 * @param {string} path the first page's path below the API root, as it was read
 * @param {*} link the first page's `@odata.nextLink`
 * @param {string} label what is being read, for a message
 * @param {(row: any) => void} fold
 * @param {(() => Promise<boolean>) | null} [shorter] folds every row the caller keeps of the pages after the first and answers true, or
 *   folds none and answers false; never rejects (see SHORTENED)
 * @returns {Promise<string | null>}
 */
async function foldPages(reader, path, link, label, fold, shorter = null) {
  if (link === undefined) return null;
  const stop = (why) => {
    if (typeof reader.release === 'function') reader.release();
    return `${label}: ${why}`;
  };
  if (typeof link !== 'string' || !link) return stop('malformed @odata.nextLink');
  const first = firstPageOf(reader, path);
  if (!first) return stop('no Web API root to follow @odata.nextLink within');
  const seen = new Set([first.url]);
  const root = collectionOf(first.url, first.origin).root;
  let next = link;
  let response;
  let body;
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
    if (page === 2 && shorter !== null && await shorter()) {
      if (typeof reader.release === 'function') reader.release();
      return null;
    }
    // The request is awaited here, as the gathering read awaited it (see the header: no other turn per page), and the answer is
    // cleared before the next one is sent: `response` once its body is taken, `body` once foldPage has folded its rows and answered
    // its link. Both live outside the loop, so a register of the iteration before cannot still hold a page while this one waits.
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
    body = response.body;
    response = undefined;
    if (!body || !Array.isArray(body.value)) return stop('no readable result set');
    try {
      next = foldPage(body, fold);
    } catch (error) {
      if (typeof reader.release === 'function') reader.release();
      throw error;
    }
    body = undefined;
    if (next === undefined) return null;
  }
}

// The reader a paged read reads every page with: a read-only session's declared chain when the client offers one (its pages are one
// logical call, and a next link is followed only as its own page issued it), otherwise the client itself.
function pagedReader(client) {
  return typeof client.chain === 'function' ? client.chain() : client;
}

module.exports = { foldPages, foldPage, nextLinkOf, deferredFold, pagedReader, MAX_PAGES };
