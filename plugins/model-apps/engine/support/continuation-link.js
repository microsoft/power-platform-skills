'use strict';
// Whether a continuation link names the collection the page that answered it was read from - compared LEXICALLY, on the text,
// before anything is decoded. Shared by the read-only session's continuation chains (transport/continuation-chain.js) and the
// theme gate's page check (gates/theme-read.js pageAfter), so both judge a link by one rule:
//   the pinned origin            exactly (`https://contoso.crm.dynamics.com`, as the run pinned it)
//   the API root                 exactly (`/api/data/v9.2`; another version is another API)
//   every path segment           exactly - a bound Function, a key, a navigation property included - but the FIRST one when it is
//                                a plain name the caller folds (an entity set it admits), compared in any case as the Web API
//                                resolves an entity set's name
//   the query                    never: the service puts its own `$skiptoken` on the options it continues
// A path that carries a percent-encoding, a backslash, whitespace, a fragment, or an empty, '.' or '..' segment is no collection's:
// an encoded separator or a dot segment is never an alias of another path.
//   collectionOf('https://contoso.crm.dynamics.com/api/data/v9.0/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=a', origin)
//     -> { root: '/api/data/v9.0', segments: ['appmodules', 'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'], query: '$select=a' }
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api#page-results

const API_ROOT = /^\/api\/data\/v9\.\d+$/;
const NEVER_IN_PATH = /[%\\\s#]/;
const SET_NAME = /^[A-Za-z][A-Za-z0-9_]*$/; // which of these is folded is the caller's list (`folds`)

/** The parts of `url` a collection is compared by, or null when it is not a URL under the API root of `origin`. */
function collectionOf(url, origin) {
  if (typeof url !== 'string' || typeof origin !== 'string' || !url.startsWith(`${origin}/`)) return null;
  const rest = url.slice(origin.length);
  const question = rest.indexOf('?');
  const path = question < 0 ? rest : rest.slice(0, question);
  if (NEVER_IN_PATH.test(path)) return null;
  // ['', 'api', 'data', 'v9.2', <segment>, ...]
  const parts = path.split('/');
  if (parts.length < 5 || parts[0] !== '') return null;
  const root = `/${parts[1]}/${parts[2]}/${parts[3]}`;
  if (!API_ROOT.test(root)) return null;
  const segments = parts.slice(4);
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  return { root, segments, query: question < 0 ? '' : rest.slice(question + 1) };
}

/**
 * Whether `link` names, lexically, the collection `from` was read from, on the same API root of `origin`.
 * @param {string} from the URL of the page that answered the link
 * @param {string} link the URL the link would be followed as
 * @param {string} origin the pinned origin
 * @param {(lowerCaseName: string) => boolean} folds whether a first segment of that (lower-cased) name is compared in any case
 */
function sameCollection(from, link, origin, folds) {
  const a = collectionOf(from, origin);
  const b = collectionOf(link, origin);
  if (!a || !b || a.root !== b.root || a.segments.length !== b.segments.length) return false;
  return a.segments.every((segment, i) => segment === b.segments[i]
    || (i === 0 && SET_NAME.test(segment) && SET_NAME.test(b.segments[i]) && segment.toLowerCase() === b.segments[i].toLowerCase() && folds(segment.toLowerCase()) === true));
}

module.exports = { collectionOf, sameCollection };
