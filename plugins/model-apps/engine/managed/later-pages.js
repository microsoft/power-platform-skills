'use strict';
// The pages AFTER a first page a caller read itself. A few readers read a collection's first page with one `get` and judge that
// answer their own way (verify's role associations, engine/features/app/app-roles.js appRoleIdsFor; the download's typed-column
// projections, engine/features/tables/download-column-options.js). They kept that page alone, so a row the service put on a later
// page — behind `@odata.nextLink` — was read as missing. laterPages hands the rest to collectionRows
// (engine/managed/app-components.js), the plugin's one reader of a paged collection: a refusal, an answer that is no list, a link
// that is no link and a page that repeats are each an error, never a shorter list. A first page that answers no link reads exactly
// as before: nothing more is sent.
//
// A link is response-controlled, and the engine signs every request it sends, so every link must stay under the Web API root the
// first page was read from — the exact origin and `/api/data/v9.N` — by the lexical rule the read-only session judges a continuation
// by (engine/support/continuation-link.js collectionOf). Checked here before anything is sent, whichever client follows it: the
// SDK's own getAbsolute only checks the origin, and a session's chain (transport/continuation-chain.js) checks more, never less.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api#page-results
const { collectionRows } = require('./app-components.js');
const { collectionOf } = require('../support/continuation-link.js');

function pagingError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// The Web API root the reader's request for `path` goes to: `https://contoso.crm.dynamics.com/api/data/v9.0/<path>` ->
// { origin: 'https://contoso.crm.dynamics.com', root: '/api/data/v9.0' } (the origin is the URL up to the first '/' after `//`;
// collectionOf then requires the API root right after it). Null when the reader builds no URL (a fake without apiUrl) or one under no
// API root: then no link is followed, rather than one that cannot be placed.
function apiRootOf(reader, path) {
  if (typeof reader.apiUrl !== 'function') return null;
  const url = reader.apiUrl(path);
  const host = typeof url === 'string' ? url.indexOf('//') : -1;
  const at = host > 0 ? url.indexOf('/', host + 2) : -1;
  if (at < 0) return null;
  const origin = url.slice(0, at);
  const parts = collectionOf(url, origin);
  return parts ? { origin, root: parts.root } : null;
}

/**
 * The rows of the pages after the first: [] when `firstBody` answers no `@odata.nextLink`, otherwise every later page's rows, read
 * through collectionRows with `reader` — the one the first page was read with (a read-only session's `chain()` when it offers one, so
 * every page is one logical call). Throws an error with `code` (collectionRows' default unless given) on a malformed link, a reader
 * whose root cannot be placed, a link outside that root, and on everything collectionRows refuses.
 * @param {{ get: Function, getAbsolute?: Function, apiUrl?: Function }} reader
 * @param {string} path the first page's path below the API root, as it was read
 * @param {*} firstBody the first page's answer body
 * @param {string} label what is being read, for a message
 */
async function laterPages(reader, path, firstBody, label, { code = 'APP_COMPONENTS_UNVERIFIED' } = {}) {
  const body = firstBody && typeof firstBody === 'object' ? firstBody : {};
  const next = body['@odata.nextLink'];
  if (next === undefined) return [];
  if (typeof next !== 'string' || !next) throw pagingError(code, `${label}: malformed @odata.nextLink`);
  const within = apiRootOf(reader, path);
  if (!within) throw pagingError(code, `${label}: no Web API root to follow @odata.nextLink within`);
  // An absolute link is sent as it is (getAbsolute); a relative one as `get` resolves it, below the reader's root.
  const inside = (link, absolute) => {
    const parts = collectionOf(absolute ? link : reader.apiUrl(link), within.origin);
    if (!parts || parts.root !== within.root) throw pagingError(code, `${label}: @odata.nextLink is outside the Web API root`);
  };
  // The reader as collectionRows uses it, each read checked first. No `chain` on it: collectionRows reads through it as it is.
  const guarded = {
    apiUrl: (...args) => reader.apiUrl(...args),
    get: async (link, ...rest) => { inside(link, false); return reader.get(link, ...rest); },
  };
  if (typeof reader.getAbsolute === 'function') guarded.getAbsolute = async (link, ...rest) => { inside(link, true); return reader.getAbsolute(link, ...rest); };
  return collectionRows(guarded, next, label, { code });
}

// The reader a paged read reads every page with: a read-only session's declared chain when the client offers one (its pages are one
// logical call, and a next link is followed only as its own page issued it), otherwise the client itself.
function pagedReader(client) {
  return typeof client.chain === 'function' ? client.chain() : client;
}

module.exports = { laterPages, pagedReader };
